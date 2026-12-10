-- Fix the pipeline run sweep (dev diagnosis 2026-12-05: no cron jobs; worker key not a service_role JWT).
-- Run once in the SQL editor. Never commit this file with a real key in it.
--
-- BEFORE RUNNING: replace PASTE_LEGACY_SERVICE_ROLE_KEY_HERE below with the project's legacy
-- service_role key: Dashboard → Project Settings → API Keys → "Legacy API keys" tab → service_role
-- → Reveal → copy. It starts with eyJ. Paste it between the quotes with no spaces.
-- (The worker compares it with its own SUPABASE_SERVICE_ROLE_KEY, which is that legacy key.)

DO $fix$
DECLARE
  v_key TEXT := 'PASTE_LEGACY_SERVICE_ROLE_KEY_HERE';
  v_id  UUID;
BEGIN
  v_key := btrim(v_key);
  IF v_key NOT LIKE 'eyJ%' THEN
    RAISE EXCEPTION 'That is not the legacy service_role key (it must start with eyJ). Nothing changed.';
  END IF;

  -- 1. Worker key in Vault: update it if it exists, else create it.
  SELECT id INTO v_id FROM vault.secrets WHERE name = 'pipeline_worker_key' LIMIT 1;
  IF v_id IS NULL THEN
    PERFORM vault.create_secret(v_key, 'pipeline_worker_key');
  ELSE
    PERFORM vault.update_secret(v_id, v_key);
  END IF;

  -- 2. The two every-minute jobs from sql/61 (they were never created on this project).
  PERFORM cron.unschedule(jobname) FROM cron.job WHERE jobname = 'marbee_pipeline_run_sweep';
  PERFORM cron.schedule('marbee_pipeline_run_sweep', '* * * * *',
    $job$SELECT public.sweep_queued_pipeline_runs();$job$);
  PERFORM cron.unschedule(jobname) FROM cron.job WHERE jobname = 'marbee_pipeline_schedule_tick';
  PERFORM cron.schedule('marbee_pipeline_schedule_tick', '* * * * *',
    $job$SELECT public.enqueue_due_pipeline_runs();$job$);
END
$fix$;

-- 3. Result (one row). Expect key_looks_like = JWT and two active jobs.
SELECT jsonb_build_object(
  'key_looks_like', (SELECT CASE WHEN decrypted_secret LIKE 'eyJ%' THEN 'JWT' ELSE 'other' END
                       FROM vault.decrypted_secrets WHERE name = 'pipeline_worker_key' LIMIT 1),
  'cron_jobs', (SELECT jsonb_agg(jsonb_build_object('job', jobname, 'active', active))
                  FROM cron.job WHERE jobname LIKE 'marbee_pipeline%')
) AS result;
