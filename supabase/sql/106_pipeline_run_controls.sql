-- =============================================================================
-- MARBEE — 106 · Workflow run controls: Start / Pause / Resume / Stop (D-031)
-- Run after 105. Re-runnable. Needs pipeline-run-worker from the same change.
--
-- Run status vocabulary gains 'paused':
--   queued → running → (paused ⇄ queued → running)* → succeeded | partial | failed | canceled
-- Pause is cooperative: the worker finishes the step it is running, saves what the run has produced
-- so far (storage: data-artifacts/<tenant>/<run>/pause-state.json, written by the worker only), and
-- stops before the next step. A step marked "Pause before running" (node data.pauseBefore) pauses the
-- run the same way when the run reaches it. Resume re-queues the run; the worker continues from the
-- step it paused at. Stop cancels a queued, running or paused run (a running step finishes first).
-- =============================================================================

ALTER TABLE public.data_job_runs
  ADD COLUMN IF NOT EXISTS pause_requested_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS paused_at          TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS paused_node_id     TEXT,
  ADD COLUMN IF NOT EXISTS pause_reason       TEXT;      -- 'requested' | 'step'

CREATE INDEX IF NOT EXISTS idx_data_job_runs_job_active
  ON public.data_job_runs (job_id, queued_at DESC)
  WHERE status IN ('queued', 'running', 'paused');

-- ---- Pause: a queued run pauses at once (before its first step); a running one before its next step ----
CREATE OR REPLACE FUNCTION public.pause_pipeline_run(p_run_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_run RECORD;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sign in first' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT id, tenant_id, status, pause_requested_at INTO v_run FROM public.data_job_runs WHERE id = p_run_id FOR UPDATE;
  IF NOT FOUND OR NOT public.user_has_permission(v_run.tenant_id, 'data_jobs.manage') THEN
    RAISE EXCEPTION 'Run not found, or you cannot control workflow runs here' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF v_run.status = 'queued' THEN
    UPDATE public.data_job_runs
    SET status = 'paused', paused_at = NOW(), pause_reason = 'requested', pause_requested_at = NULL
    WHERE id = p_run_id;
    RETURN jsonb_build_object('status', 'paused');
  ELSIF v_run.status = 'running' THEN
    UPDATE public.data_job_runs SET pause_requested_at = NOW() WHERE id = p_run_id;
    RETURN jsonb_build_object('status', 'pausing');
  ELSIF v_run.status = 'paused' THEN
    RETURN jsonb_build_object('status', 'paused');
  END IF;
  RAISE EXCEPTION 'This run is % and cannot be paused', v_run.status USING ERRCODE = 'check_violation';
END;
$$;

-- ---- Resume: back to the queue; the worker continues from the step it paused at ----
CREATE OR REPLACE FUNCTION public.resume_pipeline_run(p_run_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_run RECORD;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sign in first' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT id, tenant_id, status INTO v_run FROM public.data_job_runs WHERE id = p_run_id FOR UPDATE;
  IF NOT FOUND OR NOT public.user_has_permission(v_run.tenant_id, 'data_jobs.manage') THEN
    RAISE EXCEPTION 'Run not found, or you cannot control workflow runs here' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT public.tenant_is_active(v_run.tenant_id) THEN
    RAISE EXCEPTION 'This workspace is suspended' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_run.status = 'running' THEN
    -- Pause was requested but has not happened yet: just withdraw the request.
    UPDATE public.data_job_runs SET pause_requested_at = NULL WHERE id = p_run_id;
    RETURN jsonb_build_object('status', 'running');
  END IF;
  IF v_run.status <> 'paused' THEN
    RAISE EXCEPTION 'This run is % and cannot be resumed', v_run.status USING ERRCODE = 'check_violation';
  END IF;
  -- paused_node_id stays set: it tells the worker where to continue.
  UPDATE public.data_job_runs
  SET status = 'queued', pause_requested_at = NULL, worker_token = NULL
  WHERE id = p_run_id;
  RETURN jsonb_build_object('status', 'queued');
END;
$$;

-- ---- Stop: cancel a queued, running or paused run ----
CREATE OR REPLACE FUNCTION public.stop_pipeline_run(p_run_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_run RECORD;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sign in first' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT id, tenant_id, status INTO v_run FROM public.data_job_runs WHERE id = p_run_id FOR UPDATE;
  IF NOT FOUND OR NOT public.user_has_permission(v_run.tenant_id, 'data_jobs.manage') THEN
    RAISE EXCEPTION 'Run not found, or you cannot control workflow runs here' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_run.status NOT IN ('queued', 'running', 'paused', 'waiting') THEN
    RETURN jsonb_build_object('status', v_run.status);
  END IF;
  -- A running worker sees 'canceled' before its next step and stops there.
  UPDATE public.data_job_runs
  SET status = 'canceled', canceled_at = NOW(),
      completed_at = CASE WHEN v_run.status = 'running' THEN completed_at ELSE NOW() END,
      pause_requested_at = NULL
  WHERE id = p_run_id;
  UPDATE public.data_job_node_runs SET state = 'canceled', completed_at = NOW()
  WHERE run_id = p_run_id AND state IN ('queued', 'idle');
  RETURN jsonb_build_object('status', 'canceled');
END;
$$;

-- ---- Worker side (service_role): park a run at a step ----
CREATE OR REPLACE FUNCTION public.park_pipeline_run(
  p_run_id       UUID,
  p_worker_token UUID,
  p_node_id      TEXT,
  p_reason       TEXT,
  p_stats        JSONB DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE public.data_job_runs
  SET status = 'paused', paused_at = NOW(), paused_node_id = p_node_id, pause_reason = left(p_reason, 20),
      pause_requested_at = NULL, worker_token = NULL,
      stats = CASE WHEN p_stats IS NULL THEN stats ELSE coalesce(stats, '{}'::jsonb) || p_stats END
  WHERE id = p_run_id AND status = 'running' AND worker_token = p_worker_token;
  RETURN FOUND;
END;
$$;

DO $$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.pause_pipeline_run(UUID)', 'public.resume_pipeline_run(UUID)', 'public.stop_pipeline_run(UUID)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    BEGIN EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon', f); EXCEPTION WHEN undefined_object THEN NULL; END;
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f);
  END LOOP;
  EXECUTE 'REVOKE ALL ON FUNCTION public.park_pipeline_run(UUID, UUID, TEXT, TEXT, JSONB) FROM PUBLIC';
  BEGIN EXECUTE 'REVOKE ALL ON FUNCTION public.park_pipeline_run(UUID, UUID, TEXT, TEXT, JSONB) FROM anon, authenticated';
  EXCEPTION WHEN undefined_object THEN NULL; END;
  EXECUTE 'GRANT EXECUTE ON FUNCTION public.park_pipeline_run(UUID, UUID, TEXT, TEXT, JSONB) TO service_role';
END $$;

-- ---- Verify ----
-- select column_name from information_schema.columns where table_name = 'data_job_runs' and column_name like 'pause%';   -- 3 rows (+ paused_at)
-- select proname from pg_proc where proname in ('pause_pipeline_run','resume_pipeline_run','stop_pipeline_run','park_pipeline_run'); -- 4 rows
