-- =============================================================================
-- MARBEE — 109 · Scheduled runs start on the next tick (D-032 Phase 1)
-- Run after 108. Re-runnable. Replaces one function; no data changes.
--
-- sweep_queued_pipeline_runs() only kicked runs queued more than 2 minutes ago (a fallback for runs
-- whose browser "kick" failed). Runs queued by the schedule tick have no browser kick, so a 09:00
-- campaign started ~09:03. Now runs with trigger_source = 'schedule' are kicked at once; others keep
-- the 2-minute grace so the browser's own kick is not doubled.
-- Same body as sql/91 otherwise (lease recovery, Vault secrets, suspended workspaces held).
-- Rollback: re-run the sweep_queued_pipeline_runs block of sql/91.
--
-- Not scheduled here on purpose: resume_waiting_pipeline_runs (Wait steps). A resumed run does not yet
-- restore the records it was carrying (Phase 1 "Wait/Batch save state"); it is scheduled with that fix.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.sweep_queued_pipeline_runs()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public, vault
AS $$
DECLARE
  v_url  text;
  v_key  text;
  v_run  record;
  v_n    integer := 0;
BEGIN
  IF to_regprocedure('public.recover_stale_pipeline_runs(integer)') IS NOT NULL THEN
    PERFORM public.recover_stale_pipeline_runs(900);
  END IF;
  IF to_regclass('vault.decrypted_secrets') IS NULL THEN
    RAISE NOTICE 'vault not available — configure the worker URL/key, skipping';
    RETURN 0;
  END IF;

  SELECT decrypted_secret INTO v_url FROM vault.decrypted_secrets WHERE name = 'pipeline_worker_url';
  SELECT decrypted_secret INTO v_key FROM vault.decrypted_secrets WHERE name = 'pipeline_worker_key';
  IF v_url IS NULL OR v_key IS NULL THEN
    RAISE NOTICE 'pipeline_worker_url / pipeline_worker_key not set in Vault, skipping';
    RETURN 0;
  END IF;

  FOR v_run IN
    SELECT r.id FROM public.data_job_runs r
    WHERE r.status = 'queued'
      AND (r.trigger_source = 'schedule' OR r.queued_at < now() - interval '2 minutes')
      -- Held runs of suspended workspaces must not fill the batch and starve others.
      AND public.tenant_is_active(r.tenant_id)
    ORDER BY r.queued_at
    LIMIT 25
  LOOP
    PERFORM net.http_post(
      url     := v_url,
      headers := jsonb_build_object('Content-Type', 'application/json',
                                    'Authorization', 'Bearer ' || v_key),
      body    := jsonb_build_object('run_id', v_run.id)
    );
    v_n := v_n + 1;
  END LOOP;

  RETURN v_n;
END;
$$;

REVOKE ALL ON FUNCTION public.sweep_queued_pipeline_runs() FROM PUBLIC;
DO $$
BEGIN
  EXECUTE 'REVOKE ALL ON FUNCTION public.sweep_queued_pipeline_runs() FROM anon, authenticated';
EXCEPTION WHEN undefined_object THEN NULL;
END $$;
GRANT EXECUTE ON FUNCTION public.sweep_queued_pipeline_runs() TO service_role;

-- Check (one row): every Marbee cron job and whether it is active.
SELECT jsonb_agg(jsonb_build_object('job', jobname, 'active', active) ORDER BY jobname) AS marbee_cron_jobs
  FROM cron.job WHERE jobname LIKE 'marbee%';
