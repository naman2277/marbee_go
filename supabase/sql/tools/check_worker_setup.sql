-- Read-only. Is the server runtime wired up? Changes nothing and never shows secret VALUES.
-- Run in the SQL editor; paste the four results back.

-- 1. Vault secrets the cron sweep needs (names only). Expect both rows.
SELECT name, (decrypted_secret IS NOT NULL AND length(decrypted_secret) > 0) AS has_value
  FROM vault.decrypted_secrets
 WHERE name IN ('pipeline_worker_url', 'pipeline_worker_key');

-- 2. Cron jobs. Expect marbee_pipeline_run_sweep and marbee_pipeline_schedule_tick, active.
SELECT jobname, schedule, active FROM cron.job ORDER BY jobname;

-- 3. Last 10 cron executions and whether they failed.
SELECT j.jobname, d.status, left(d.return_message, 160) AS message, d.start_time
  FROM cron.job_run_details d JOIN cron.job j ON j.jobid = d.jobid
 ORDER BY d.start_time DESC LIMIT 10;

-- 4. Worker functions present after sql/108. Expect 3 rows.
SELECT proname FROM pg_proc
 WHERE pronamespace = 'public'::regnamespace
   AND proname IN ('claim_pipeline_run', 'touch_pipeline_run', 'recover_stale_pipeline_runs');
