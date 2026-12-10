-- =============================================================================
-- MARBEE — 101 · Campaign send gate (D-029 Phase B)
-- Run after 98 (and 99/100 if you have them; this script does not depend on them).
-- Re-runnable.
--
-- Makes a campaign workflow's Web Push step really send, but only when:
--   1. someone with the `journeys.publish` permission approved the delivery's CONTENT and TARGETING
--      (stored here in campaign_approvals, writable only through set_campaign_approval), and the
--      worker finds the graph it executes identical to the approved snapshot; and
--   2. the run was started by start_campaign_send (Send now / Schedule, same permission). Runs a member
--      inserts directly, and runs the pipeline schedule cron starts, never send (recurring campaign sends
--      need their own approved frequency — later; members can edit data_jobs.schedule_cron)
--      (data_job_runs.send_authorization can only be set server-side).
--
-- Approvals used to live in journeys.settings.campaign.approvals (any member could write them).
-- That JSON is no longer trusted; the app reads approvals from this table once it exists.
-- =============================================================================

-- ---- 1. Approvals ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.campaign_approvals (
  journey_id      UUID NOT NULL REFERENCES public.journeys(id) ON DELETE CASCADE,
  delivery_key    TEXT NOT NULL,                       -- '<data_jobs.id>:<node id>'
  kind            TEXT NOT NULL CHECK (kind IN ('content', 'targeting')),
  tenant_id       UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment     TEXT NOT NULL,
  job_id          UUID NOT NULL REFERENCES public.data_jobs(id) ON DELETE CASCADE,
  node_id         TEXT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('approved', 'rejected')),
  snapshot        JSONB,                               -- what was approved (see pipeline-run-worker/approval.ts)
  note            TEXT,
  decided_by      UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  decided_by_name TEXT,
  decided_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (journey_id, delivery_key, kind)
);
CREATE INDEX IF NOT EXISTS idx_campaign_approvals_job ON public.campaign_approvals (job_id);
CREATE INDEX IF NOT EXISTS idx_campaign_approvals_tenant ON public.campaign_approvals (tenant_id, environment);

ALTER TABLE public.campaign_approvals ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "campaign_approvals_member_read" ON public.campaign_approvals;
CREATE POLICY "campaign_approvals_member_read" ON public.campaign_approvals FOR SELECT
  USING (tenant_id IN (SELECT public.user_tenant_ids()));
-- No write policies: writes go through set_campaign_approval only.
REVOKE ALL ON public.campaign_approvals FROM anon, authenticated;
GRANT SELECT ON public.campaign_approvals TO authenticated;
GRANT ALL ON public.campaign_approvals TO service_role;

CREATE OR REPLACE FUNCTION public.set_campaign_approval(
  p_journey_id   UUID,
  p_delivery_key TEXT,
  p_kind         TEXT,
  p_status       TEXT,
  p_snapshot     JSONB DEFAULT NULL,
  p_note         TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_journey RECORD;
  v_job_id  UUID;
  v_node    TEXT;
  v_name    TEXT;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sign in to approve' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('content', 'targeting') THEN
    RAISE EXCEPTION 'kind must be content or targeting' USING ERRCODE = 'check_violation';
  END IF;
  IF p_status IS NULL OR p_status NOT IN ('approved', 'rejected', 'pending') THEN
    RAISE EXCEPTION 'status must be approved, rejected or pending' USING ERRCODE = 'check_violation';
  END IF;

  SELECT id, tenant_id, environment INTO v_journey FROM public.journeys WHERE id = p_journey_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Campaign not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF NOT public.user_has_permission(v_journey.tenant_id, 'journeys.publish') THEN
    RAISE EXCEPTION 'You do not have permission to approve sends in this workspace' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_delivery_key IS NULL
     OR p_delivery_key !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}:.{1,200}$' THEN
    RAISE EXCEPTION 'invalid delivery key' USING ERRCODE = 'check_violation';
  END IF;
  v_job_id := split_part(p_delivery_key, ':', 1)::UUID;
  v_node := substr(p_delivery_key, 38);
  IF NOT EXISTS (
    SELECT 1 FROM public.data_jobs
    WHERE id = v_job_id AND campaign_id = p_journey_id AND tenant_id = v_journey.tenant_id
  ) THEN
    RAISE EXCEPTION 'This workflow is not part of the campaign' USING ERRCODE = 'check_violation';
  END IF;

  IF p_status = 'pending' THEN
    -- Undo. Targeting depends on the content, so undoing the content resets both.
    DELETE FROM public.campaign_approvals
    WHERE journey_id = p_journey_id AND delivery_key = p_delivery_key
      AND (kind = p_kind OR p_kind = 'content');
    RETURN jsonb_build_object('status', 'pending');
  END IF;

  IF p_status = 'approved' THEN
    IF p_snapshot IS NULL OR jsonb_typeof(p_snapshot) <> 'object' THEN
      RAISE EXCEPTION 'approval snapshot is required' USING ERRCODE = 'check_violation';
    END IF;
    IF p_kind = 'targeting' AND NOT EXISTS (
      SELECT 1 FROM public.campaign_approvals
      WHERE journey_id = p_journey_id AND delivery_key = p_delivery_key AND kind = 'content' AND status = 'approved'
    ) THEN
      RAISE EXCEPTION 'Approve the content first' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF p_snapshot IS NOT NULL AND length(p_snapshot::text) > 200000 THEN
    RAISE EXCEPTION 'approval snapshot is too large' USING ERRCODE = 'check_violation';
  END IF;

  SELECT left(coalesce(nullif(btrim(u.raw_user_meta_data->>'full_name'), ''), u.email), 120)
  INTO v_name FROM auth.users u WHERE u.id = auth.uid();

  INSERT INTO public.campaign_approvals
    (journey_id, delivery_key, kind, tenant_id, environment, job_id, node_id, status, snapshot, note,
     decided_by, decided_by_name, decided_at)
  VALUES
    (p_journey_id, p_delivery_key, p_kind, v_journey.tenant_id, v_journey.environment, v_job_id, v_node, p_status,
     CASE WHEN p_status = 'approved' THEN p_snapshot END, left(p_note, 500), auth.uid(), v_name, NOW())
  ON CONFLICT (journey_id, delivery_key, kind) DO UPDATE
    SET status = EXCLUDED.status, snapshot = EXCLUDED.snapshot, note = EXCLUDED.note,
        decided_by = EXCLUDED.decided_by, decided_by_name = EXCLUDED.decided_by_name, decided_at = NOW();

  RETURN jsonb_build_object('status', p_status, 'by', v_name, 'at', NOW());
END;
$$;
REVOKE ALL ON FUNCTION public.set_campaign_approval(UUID, TEXT, TEXT, TEXT, JSONB, TEXT) FROM PUBLIC;
DO $$ BEGIN EXECUTE 'REVOKE ALL ON FUNCTION public.set_campaign_approval(UUID, TEXT, TEXT, TEXT, JSONB, TEXT) FROM anon';
EXCEPTION WHEN undefined_object THEN NULL; END $$;
GRANT EXECUTE ON FUNCTION public.set_campaign_approval(UUID, TEXT, TEXT, TEXT, JSONB, TEXT) TO authenticated;

-- ---- 2. Send authorization on runs ---------------------------------------------
ALTER TABLE public.data_job_runs
  ADD COLUMN IF NOT EXISTS send_authorization JSONB,      -- set server-side only (trigger below)
  ADD COLUMN IF NOT EXISTS scheduled_for TIMESTAMPTZ;     -- status 'scheduled' until then

CREATE INDEX IF NOT EXISTS idx_data_job_runs_scheduled
  ON public.data_job_runs (scheduled_for) WHERE status = 'scheduled';

-- Members can insert and update runs (RLS data_job_runs_tenant_access), so the browser must never be
-- able to grant itself a send. current_user is 'authenticated'/'anon' for direct API writes and the
-- function owner inside SECURITY DEFINER functions (start_campaign_send). Only start_campaign_send sets it.
CREATE OR REPLACE FUNCTION public.protect_run_send_authorization()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    IF TG_OP = 'INSERT' THEN
      NEW.send_authorization := NULL;
      IF NEW.status = 'scheduled' THEN NEW.status := 'queued'; END IF;
    ELSE
      NEW.send_authorization := OLD.send_authorization;
      IF OLD.send_authorization IS NOT NULL AND (
           NEW.job_id, NEW.tenant_id, NEW.environment, NEW.version_id, NEW.run_mode,
           NEW.until_node_id, NEW.from_node_id, NEW.scheduled_for
         ) IS DISTINCT FROM (
           OLD.job_id, OLD.tenant_id, OLD.environment, OLD.version_id, OLD.run_mode,
           OLD.until_node_id, OLD.from_node_id, OLD.scheduled_for
         ) THEN
        RAISE EXCEPTION 'A campaign send cannot be changed, only cancelled' USING ERRCODE = 'insufficient_privilege';
      END IF;
      -- The browser may only cancel a send. Re-queueing it (e.g. a finished run back to queued) would send again.
      IF OLD.send_authorization IS NOT NULL AND NEW.status IS DISTINCT FROM OLD.status AND NEW.status <> 'canceled' THEN
        RAISE EXCEPTION 'A campaign send can only be cancelled' USING ERRCODE = 'insufficient_privilege';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_run_send_authorization ON public.data_job_runs;
CREATE TRIGGER trg_protect_run_send_authorization
  BEFORE INSERT OR UPDATE ON public.data_job_runs
  FOR EACH ROW EXECUTE FUNCTION public.protect_run_send_authorization();

-- ---- 3. Send now / Schedule ----------------------------------------------------
CREATE OR REPLACE FUNCTION public.start_campaign_send(
  p_job_id  UUID,
  p_send_at TIMESTAMPTZ DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_job      RECORD;
  v_journey  RECORD;
  v_ver      RECORD;
  v_later    BOOLEAN := p_send_at IS NOT NULL AND p_send_at > NOW() + INTERVAL '1 minute';
  v_run_id   UUID;
  v_status   TEXT;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sign in to send' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT id, tenant_id, environment, campaign_id, workflow_json INTO v_job FROM public.data_jobs WHERE id = p_job_id;
  IF NOT FOUND OR v_job.campaign_id IS NULL THEN
    RAISE EXCEPTION 'Only a campaign workflow can be sent from a campaign' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT public.user_has_permission(v_job.tenant_id, 'journeys.publish') THEN
    RAISE EXCEPTION 'You do not have permission to send in this workspace' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT public.tenant_is_active(v_job.tenant_id) THEN
    RAISE EXCEPTION 'This workspace is suspended' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT id, status, ends_at, settings INTO v_journey
  FROM public.journeys WHERE id = v_job.campaign_id AND tenant_id = v_job.tenant_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Campaign not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_journey.status IN ('archived', 'paused') OR (v_journey.settings->'campaign'->>'cancelled_at') IS NOT NULL THEN
    RAISE EXCEPTION 'This campaign is % and cannot send', CASE WHEN v_journey.status IN ('archived', 'paused') THEN v_journey.status ELSE 'cancelled' END
      USING ERRCODE = 'check_violation';
  END IF;
  IF p_send_at IS NOT NULL AND (p_send_at < NOW() - INTERVAL '5 minutes' OR p_send_at > NOW() + INTERVAL '90 days') THEN
    RAISE EXCEPTION 'Pick a send time within the next 90 days' USING ERRCODE = 'check_violation';
  END IF;
  IF v_journey.ends_at IS NOT NULL AND v_journey.ends_at < coalesce(p_send_at, NOW()) THEN
    RAISE EXCEPTION 'The campaign ends before that time. Extend the end date first.' USING ERRCODE = 'check_violation';
  END IF;

  IF EXISTS (SELECT 1 FROM public.campaign_approvals WHERE job_id = p_job_id AND journey_id = v_journey.id AND status = 'rejected') THEN
    RAISE EXCEPTION 'A delivery in this workflow was rejected' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.campaign_approvals c
    WHERE c.job_id = p_job_id AND c.journey_id = v_journey.id AND c.kind = 'targeting' AND c.status = 'approved'
      AND EXISTS (SELECT 1 FROM public.campaign_approvals x
                  WHERE x.journey_id = c.journey_id AND x.delivery_key = c.delivery_key AND x.kind = 'content' AND x.status = 'approved')
  ) THEN
    RAISE EXCEPTION 'Approve the content and the targeting first' USING ERRCODE = 'check_violation';
  END IF;
  -- One send at a time per workflow: serialise concurrent clicks before checking.
  PERFORM pg_advisory_xact_lock(hashtextextended('campaign_send:' || p_job_id::text, 0));
  IF EXISTS (
    SELECT 1 FROM public.data_job_runs
    WHERE job_id = p_job_id AND send_authorization IS NOT NULL AND status IN ('queued', 'running', 'waiting', 'scheduled')
  ) THEN
    RAISE EXCEPTION 'A send for this workflow is already queued or scheduled' USING ERRCODE = 'unique_violation';
  END IF;

  -- Pin the run to a version equal to the workflow as it is now (publish one if it changed).
  SELECT id, version_number, snapshot INTO v_ver FROM public.data_job_versions
  WHERE job_id = p_job_id ORDER BY version_number DESC LIMIT 1;
  IF NOT FOUND OR (v_ver.snapshot->'graph') IS DISTINCT FROM v_job.workflow_json THEN
    PERFORM public.publish_data_job_version(p_job_id, 'Published for a campaign send');
    SELECT id, version_number, snapshot INTO v_ver FROM public.data_job_versions
    WHERE job_id = p_job_id ORDER BY version_number DESC LIMIT 1;
  END IF;

  v_status := CASE WHEN v_later THEN 'scheduled' ELSE 'queued' END;
  INSERT INTO public.data_job_runs
    (job_id, tenant_id, environment, version_id, version_number, status, trigger_source, run_mode,
     triggered_by, scheduled_for, send_authorization, records_processed, records_failed)
  VALUES
    (p_job_id, v_job.tenant_id, v_job.environment, v_ver.id, v_ver.version_number, v_status, 'manual', 'full',
     auth.uid(), CASE WHEN v_later THEN p_send_at END,
     jsonb_build_object('kind', CASE WHEN v_later THEN 'scheduled_send' ELSE 'send_now' END, 'by', auth.uid(), 'at', NOW()),
     0, 0)
  RETURNING id INTO v_run_id;

  UPDATE public.journeys SET status = 'published', updated_at = NOW()
  WHERE id = v_journey.id AND status NOT IN ('published', 'archived', 'paused');

  RETURN jsonb_build_object('run_id', v_run_id, 'status', v_status, 'scheduled_for', CASE WHEN v_later THEN p_send_at END);
END;
$$;
REVOKE ALL ON FUNCTION public.start_campaign_send(UUID, TIMESTAMPTZ) FROM PUBLIC;
DO $$ BEGIN EXECUTE 'REVOKE ALL ON FUNCTION public.start_campaign_send(UUID, TIMESTAMPTZ) FROM anon';
EXCEPTION WHEN undefined_object THEN NULL; END $$;
GRANT EXECUTE ON FUNCTION public.start_campaign_send(UUID, TIMESTAMPTZ) TO authenticated;

-- ---- 4. Release scheduled sends when due (cron, every minute) -------------------
CREATE OR REPLACE FUNCTION public.release_scheduled_campaign_sends()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE n INTEGER;
BEGIN
  UPDATE public.data_job_runs
  SET status = 'queued', queued_at = NOW(), started_at = NOW()
  WHERE status = 'scheduled' AND scheduled_for <= NOW();
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION public.release_scheduled_campaign_sends() FROM PUBLIC;
DO $$ BEGIN EXECUTE 'REVOKE ALL ON FUNCTION public.release_scheduled_campaign_sends() FROM anon, authenticated';
EXCEPTION WHEN undefined_object THEN NULL; END $$;
GRANT EXECUTE ON FUNCTION public.release_scheduled_campaign_sends() TO service_role;

DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE NOTICE 'pg_cron not installed — schedule public.release_scheduled_campaign_sends() every minute yourself.';
    RETURN;
  END IF;
  PERFORM cron.unschedule(jobname) FROM cron.job WHERE jobname = 'marbee_campaign_send_release';
  PERFORM cron.schedule('marbee_campaign_send_release', '* * * * *',
    $job$SELECT public.release_scheduled_campaign_sends();$job$);
END
$do$;

-- Scheduled sends become 'queued' here; the existing sweep (sql/61, marbee_pipeline_run_sweep) then calls the
-- worker. That sweep needs the Vault secrets pipeline_worker_url and pipeline_worker_key:
--   select name from vault.decrypted_secrets where name in ('pipeline_worker_url', 'pipeline_worker_key');  -- 2 rows

-- ---- Verify ---------------------------------------------------------------------
-- select count(*) from public.campaign_approvals;                         -- 0 on first run
-- select tgname from pg_trigger where tgname = 'trg_protect_run_send_authorization';
-- select jobname, schedule from cron.job where jobname = 'marbee_campaign_send_release';
