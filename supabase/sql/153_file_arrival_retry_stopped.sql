-- 153 · File Arrival: a file whose earlier run failed or was stopped can run again (follow-up to 152, D-057).
--
-- In 152 a Files entry never started the same workflow twice, even when that run failed or was stopped. So after
-- stopping a test run, Start with "pick up files already in the folder" found nothing and the step kept
-- "Watching for file…". Now only queued, running, paused, waiting or finished-successfully runs count; failed,
-- canceled or stopped runs do not (the same rule 152 already used for "same file name" repeats).
-- Re-runnable. Only file_trigger_offer changes; to roll back, re-run section 2 of 152_file_arrival_options.sql.

CREATE OR REPLACE FUNCTION public.file_trigger_offer(p_job_id uuid, p_cfg jsonb, p_file public.file_entries)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_mode text := COALESCE(NULLIF(p_cfg ->> 'repeat_mode', ''), 'always');
  v_max  int;
  v_used int;
BEGIN
  IF p_file.storage_path NOT LIKE p_file.tenant_id::text || '/%' THEN RETURN NULL; END IF;
  IF NOT public.file_name_matches(p_file.name, p_cfg ->> 'file_name_type', p_cfg ->> 'file_name_pattern', p_cfg ->> 'name_tz') THEN
    RETURN NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM public.data_job_runs
              WHERE job_id = p_job_id AND trigger_source = 'file'
                AND trigger_payload -> '_file' ->> 'file_id' = p_file.id::text
                AND status NOT IN ('failed', 'cancelled', 'canceled', 'stopped')) THEN
    RETURN NULL;
  END IF;
  IF v_mode IN ('once', 'times') THEN
    v_max := CASE WHEN v_mode = 'once' THEN 1
                  ELSE least(greatest(COALESCE(NULLIF(p_cfg ->> 'repeat_max', '')::int, 1), 1), 1000) END;
    SELECT count(*) INTO v_used FROM public.data_job_runs
     WHERE job_id = p_job_id AND trigger_source = 'file'
       AND status NOT IN ('failed', 'cancelled', 'canceled', 'stopped')
       AND lower(trigger_payload -> '_file' ->> 'name') = lower(p_file.name);
    IF v_used >= v_max THEN RETURN NULL; END IF;
  END IF;
  RETURN public.enqueue_event_pipeline_run(p_job_id, 'file', jsonb_build_object(
    'event_type', 'file_arrival',
    '_file', jsonb_build_object(
      'file_id', p_file.id, 'name', p_file.name, 'folder', p_file.folder, 'size', p_file.size,
      'mime_type', p_file.mime_type, 'uploaded_at', p_file.uploaded_at)));
END;
$$;

REVOKE ALL ON FUNCTION public.file_trigger_offer(uuid, jsonb, public.file_entries) FROM PUBLIC;
DO $$
BEGIN
  EXECUTE 'REVOKE ALL ON FUNCTION public.file_trigger_offer(uuid, jsonb, public.file_entries) FROM anon, authenticated';
EXCEPTION WHEN undefined_object THEN NULL;
END $$;
