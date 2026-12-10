-- Diagnose why queued pipeline runs are not picked up. Returns ONE row (the SQL editor shows only the
-- last result). Never shows secret values. Side effect: runs the sweep once (it kicks runs queued
-- more than 2 minutes ago, exactly as the every-minute cron job would).
-- Run section A alone first. Wait ~10 seconds. Then run section B alone and paste its single row.

-- A. Kick the sweep once by hand.
SELECT public.sweep_queued_pipeline_runs() AS runs_kicked;

-- B. (wait ~10 s, then run this block; paste the single row)
SELECT jsonb_build_object(
  'secrets', (SELECT jsonb_agg(jsonb_build_object(
                 'name', name,
                 'has_value', decrypted_secret IS NOT NULL AND length(decrypted_secret) > 0,
                 'looks_like', CASE
                   WHEN name = 'pipeline_worker_url' THEN decrypted_secret   -- a URL, not secret
                   WHEN decrypted_secret LIKE 'eyJ%' THEN 'JWT (legacy service_role style)'
                   WHEN decrypted_secret LIKE 'sb_secret_%' THEN 'sb_secret_ key (new style)'
                   ELSE 'other' END,
                 'copies', (SELECT count(*) FROM vault.decrypted_secrets s2 WHERE s2.name = s.name)))
               FROM vault.decrypted_secrets s
              WHERE name IN ('pipeline_worker_url', 'pipeline_worker_key')),
  'cron_jobs', (SELECT jsonb_agg(jsonb_build_object('job', jobname, 'schedule', schedule, 'active', active))
                  FROM cron.job WHERE jobname LIKE 'marbee_pipeline%'),
  'cron_last_runs', (SELECT jsonb_agg(x) FROM (
                       SELECT j.jobname, d.status, left(d.return_message, 200) AS message, d.start_time
                         FROM cron.job_run_details d JOIN cron.job j ON j.jobid = d.jobid
                        WHERE j.jobname LIKE 'marbee_pipeline%'
                        ORDER BY d.start_time DESC LIMIT 4) x),
  'worker_replies', (SELECT jsonb_agg(x) FROM (
                       SELECT status_code, left(content::text, 200) AS body, error_msg, created
                         FROM net._http_response ORDER BY created DESC LIMIT 5) x),
  'queued_runs', (SELECT count(*) FROM public.data_job_runs WHERE status = 'queued')
) AS diagnosis;

-- C. Which key is stored? Shows only the key's role and project ref (not the key). Expect service_role + uqffhyaftlwetqigfenp.
SELECT claims ->> 'role' AS role, claims ->> 'ref' AS project_ref
  FROM (SELECT convert_from(decode(rpad(translate(split_part(decrypted_secret, '.', 2), '-_', '+/'),
                 ((length(split_part(decrypted_secret, '.', 2)) + 3) / 4) * 4, '='), 'base64'), 'UTF8')::jsonb AS claims
          FROM vault.decrypted_secrets WHERE name = 'pipeline_worker_key') k;
