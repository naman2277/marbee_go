-- 121 · Form and file triggers start published workflows (fix, D-055)
--
-- sql/72 (form trigger) and sql/119 (file trigger) only queued runs for workflows with data_jobs.status = 'active'.
-- A started workflow's status is 'published' (dev on 2026-12-13: all 4 started workflows), so neither trigger
-- ever fired. Found during the live test of File Arrival. The worker already treats pipeline_status = 'started'
-- as the switch; the triggers now accept 'published' as well as 'active' (paused, draft and archived still never fire).
--
-- Safe to re-run. Rollback: re-run the two functions from sql/119.
-- Check after running (should return 2):
--   SELECT count(*) FROM pg_proc WHERE proname IN ('enqueue_file_trigger_runs','enqueue_form_trigger_runs')
--     AND prosrc LIKE '%IN (''active'', ''published'')%';

CREATE OR REPLACE FUNCTION public.enqueue_file_trigger_runs()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_job     record;
  v_node    jsonb;
  v_cfg     jsonb;
  v_folder  text;
  v_payload jsonb;
BEGIN
  -- Only files stored inside their own workspace start workflows.
  IF NEW.storage_path NOT LIKE NEW.tenant_id::text || '/%' THEN RETURN NEW; END IF;

  v_payload := jsonb_build_object(
    'event_type', 'file_arrival',
    '_file', jsonb_build_object(
      'file_id', NEW.id, 'name', NEW.name, 'folder', NEW.folder, 'size', NEW.size,
      'mime_type', NEW.mime_type, 'uploaded_at', NEW.uploaded_at));

  FOR v_job IN
    SELECT j.id, j.workflow_json
      FROM public.data_jobs j
     WHERE j.tenant_id = NEW.tenant_id
       AND j.environment = NEW.environment
       AND j.status IN ('active', 'published')  -- started workflows are 'published'; was = 'active' only
       AND j.pipeline_status = 'started'
       AND jsonb_typeof(j.workflow_json -> 'nodes') = 'array'
  LOOP
    FOR v_node IN SELECT * FROM jsonb_array_elements(v_job.workflow_json -> 'nodes') LOOP
      IF v_node -> 'data' ->> 'stepType' = 'trigger_file'
         AND COALESCE(v_node -> 'data' ->> 'disabled', 'false') <> 'true' THEN
        v_cfg := COALESCE(v_node -> 'data' -> 'config', '{}'::jsonb);
        -- Folder as the Files module stores it: leading slash, no trailing slash ('/' for the root).
        v_folder := '/' || btrim(COALESCE(v_cfg ->> 'watch_folder', ''), '/ ');
        IF v_folder = NEW.folder
           AND public.file_name_matches(NEW.name, v_cfg ->> 'file_name_type', v_cfg ->> 'file_name_pattern') THEN
          BEGIN
            PERFORM public.enqueue_event_pipeline_run(v_job.id, 'file', v_payload);
          EXCEPTION WHEN OTHERS THEN
            -- Never block the upload because one workflow could not be queued.
            RAISE WARNING 'file trigger: workflow % not queued: %', v_job.id, SQLERRM;
          END;
          EXIT; -- one run per workflow per file
        END IF;
      END IF;
    END LOOP;
  END LOOP;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.enqueue_form_trigger_runs()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_job     record;
  v_node    jsonb;
  v_form    text;
  v_payload jsonb;
BEGIN
  v_payload := jsonb_build_object(
    'event_type',    'form_submission',
    'form_id',       NEW.form_id,
    'submission_id', NEW.id,
    'data',          COALESCE(NEW.data, '{}'::jsonb),
    'submitted_at',  NEW.created_at);

  FOR v_job IN
    SELECT j.id, j.workflow_json
      FROM public.data_jobs j
     WHERE j.tenant_id = NEW.tenant_id
       AND j.status IN ('active', 'published')  -- started workflows are 'published'; was = 'active' only
       AND j.pipeline_status = 'started'
       AND jsonb_typeof(j.workflow_json -> 'nodes') = 'array'
  LOOP
    FOR v_node IN SELECT * FROM jsonb_array_elements(v_job.workflow_json -> 'nodes') LOOP
      IF v_node -> 'data' ->> 'stepType' = 'trigger_form'
         AND COALESCE(v_node -> 'data' ->> 'disabled', 'false') <> 'true' THEN
        v_form := COALESCE(v_node -> 'data' -> 'config' ->> 'form_id', '');
        IF v_form = '' OR v_form = NEW.form_id::text THEN
          BEGIN
            PERFORM public.enqueue_event_pipeline_run(v_job.id, 'form', v_payload);
          EXCEPTION WHEN OTHERS THEN
            -- Never block the submission because one workflow could not be queued.
            RAISE WARNING 'form trigger: workflow % not queued: %', v_job.id, SQLERRM;
          END;
          EXIT;
        END IF;
      END IF;
    END LOOP;
  END LOOP;
  RETURN NEW;
END;
$$;
