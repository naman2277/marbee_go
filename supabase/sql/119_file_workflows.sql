-- =============================================================================
-- MARBEE — 119 · File workflows + Files tenant isolation + form-trigger queue (D-049, plan D-044 S5)
-- Run after 118. Re-runnable. Needs pipeline-run-worker from the same change (File source / File Arrival).
--
-- 1. SECURITY FIX. The `files` bucket policy (sql/74) only checked the bucket id, so any signed-in user of
--    ANY workspace could read, overwrite or delete every workspace's files. Now a signed-in user can only
--    touch objects whose first folder is one of their workspaces (same rule as data-artifacts, sql/116).
--    A file_entries row must point inside its own workspace's folder (checked for new rows).
-- 2. File Arrival: a new file in Files queues a run for each Started workflow in that workspace whose
--    File Arrival step watches the folder and matches the name. trigger_source 'file' is allowed.
-- 3. Form trigger fix: a submission that arrives while the workflow is busy used to be DROPPED. Now it is
--    queued. Form and file runs of one workflow run one at a time, oldest first.
-- 4. The queue sweep starts form and file runs on the next minute (not after 2 minutes), one per workflow.
-- A workflow may hold at most 1000 waiting form/file runs; beyond that new events are not queued (a warning
-- is raised), so a flood cannot grow the queue without bound.
--
-- Rollback: re-run the policy block of sql/74 (re-opens the hole: not recommended), the function blocks of
-- sql/72 (enqueue_form_trigger_runs) and sql/109 (sweep_queued_pipeline_runs), then
--   DROP TRIGGER IF EXISTS trg_file_entry_pipeline ON public.file_entries;
--   ALTER TABLE public.file_entries DROP CONSTRAINT IF EXISTS file_entries_path_in_tenant;
-- =============================================================================

-- ---- 1. Files: tenant isolation -------------------------------------------------------------
DROP POLICY IF EXISTS "files_tenant_all"    ON storage.objects;
DROP POLICY IF EXISTS "files_tenant_read"   ON storage.objects;
DROP POLICY IF EXISTS "files_tenant_insert" ON storage.objects;
DROP POLICY IF EXISTS "files_tenant_update" ON storage.objects;
DROP POLICY IF EXISTS "files_tenant_delete" ON storage.objects;

CREATE POLICY "files_tenant_read" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'files'
         AND (storage.foldername(name))[1] IN (SELECT t::text FROM public.user_tenant_ids() AS t));
CREATE POLICY "files_tenant_insert" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'files'
              AND (storage.foldername(name))[1] IN (SELECT t::text FROM public.user_tenant_ids() AS t));
CREATE POLICY "files_tenant_update" ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'files'
         AND (storage.foldername(name))[1] IN (SELECT t::text FROM public.user_tenant_ids() AS t))
  WITH CHECK (bucket_id = 'files'
              AND (storage.foldername(name))[1] IN (SELECT t::text FROM public.user_tenant_ids() AS t));
CREATE POLICY "files_tenant_delete" ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'files'
         AND (storage.foldername(name))[1] IN (SELECT t::text FROM public.user_tenant_ids() AS t));

-- New rows must point inside their own workspace folder (NOT VALID: older rows are not re-checked).
DO $$
BEGIN
  ALTER TABLE public.file_entries
    ADD CONSTRAINT file_entries_path_in_tenant CHECK (storage_path LIKE tenant_id::text || '/%') NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- ---- 2. Run sources: add 'file' -------------------------------------------------------------
ALTER TABLE public.data_job_runs DROP CONSTRAINT IF EXISTS data_job_runs_trigger_source_check;
ALTER TABLE public.data_job_runs ADD CONSTRAINT data_job_runs_trigger_source_check
  CHECK (trigger_source IN ('manual','schedule','webhook','api','backfill','form','chat','workflow','event','file'));

CREATE INDEX IF NOT EXISTS idx_data_job_runs_job_status ON public.data_job_runs (job_id, status);

-- ---- 3. File name matching (mirrors fileNameMatches in pipeline-run-worker/file-step.ts) ----
-- Case-insensitive. static / dynamic: the name with or without its extension; dynamic fills date tokens in UTC;
-- wildcard: * is any characters. An empty pattern matches every file.
CREATE OR REPLACE FUNCTION public.file_name_matches(p_name text, p_type text, p_pattern text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  n  text := lower(COALESCE(p_name, ''));
  s  text;
  p  text := btrim(COALESCE(p_pattern, ''));
  t  text := COALESCE(NULLIF(btrim(p_type), ''), 'static');
  d  timestamp := now() AT TIME ZONE 'UTC';
  re text;
BEGIN
  IF p = '' THEN RETURN TRUE; END IF;
  s := regexp_replace(n, '\.[^.]+$', '');
  IF t = 'wildcard' THEN
    re := '^' || replace(regexp_replace(lower(p), '([.+?^${}()|\[\]\\])', '\\\1', 'g'), '*', '.*') || '$';
    RETURN n ~ re OR s ~ re;
  END IF;
  IF t = 'dynamic' THEN
    p := replace(p, '{DDMMYYYY}', to_char(d, 'DDMMYYYY'));
    p := replace(p, '{YYYYMMDD}', to_char(d, 'YYYYMMDD'));
    p := replace(p, '{YYYY}', to_char(d, 'YYYY'));
    p := replace(p, '{MM}', to_char(d, 'MM'));
    p := replace(p, '{DD}', to_char(d, 'DD'));
    p := replace(p, '{HH}', to_char(d, 'HH24'));
    p := replace(p, '{mm}', to_char(d, 'MI'));
  END IF;
  p := lower(p);
  RETURN n = p OR s = p;
END;
$$;

-- ---- 4. Queue one event run (form / file) ----------------------------------------------------
-- Internal: called by the trigger functions below. Never callable by signed-in users (it would let anyone
-- start any workflow).
CREATE OR REPLACE FUNCTION public.enqueue_event_pipeline_run(p_job_id uuid, p_source text, p_payload jsonb)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, vault, pg_temp
AS $$
DECLARE
  v_job     record;
  v_version uuid;
  v_run     uuid;
  v_url     text;
  v_key     text;
BEGIN
  IF p_source NOT IN ('form', 'file') THEN RAISE EXCEPTION 'unsupported event source %', p_source; END IF;
  SELECT id, tenant_id, environment, current_version INTO v_job FROM public.data_jobs WHERE id = p_job_id;
  IF NOT FOUND THEN RETURN NULL; END IF;

  IF (SELECT count(*) FROM public.data_job_runs
       WHERE job_id = p_job_id AND status = 'queued' AND trigger_source IN ('form', 'file')) >= 1000 THEN
    RAISE WARNING 'Workflow % already has 1000 waiting runs; this % event was not queued', p_job_id, p_source;
    RETURN NULL;
  END IF;

  SELECT id INTO v_version FROM public.data_job_versions
   WHERE job_id = p_job_id AND version_number = v_job.current_version;

  INSERT INTO public.data_job_runs
    (job_id, tenant_id, environment, version_id, version_number, status, trigger_source, run_mode, trigger_payload)
  VALUES
    (v_job.id, v_job.tenant_id, v_job.environment, v_version, NULLIF(v_job.current_version, 0),
     'queued', p_source, 'full', p_payload)
  RETURNING id INTO v_run;

  -- Start it now only when nothing of this workflow is running or waiting ahead of it; otherwise the
  -- sweep starts it in turn (one at a time, oldest first).
  IF NOT EXISTS (
       SELECT 1 FROM public.data_job_runs
        WHERE job_id = p_job_id AND id <> v_run
          AND (status = 'running' OR (status = 'queued' AND trigger_source IN ('form', 'file'))))
     AND public.tenant_is_active(v_job.tenant_id)
     AND to_regclass('vault.decrypted_secrets') IS NOT NULL THEN
    SELECT decrypted_secret INTO v_url FROM vault.decrypted_secrets WHERE name = 'pipeline_worker_url';
    SELECT decrypted_secret INTO v_key FROM vault.decrypted_secrets WHERE name = 'pipeline_worker_key';
    IF v_url IS NOT NULL AND v_key IS NOT NULL THEN
      BEGIN
        PERFORM net.http_post(
          url     := v_url,
          headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key),
          body    := jsonb_build_object('run_id', v_run));
      EXCEPTION WHEN OTHERS THEN NULL; -- the sweep starts it within a minute
      END;
    END IF;
  END IF;
  RETURN v_run;
END;
$$;

REVOKE ALL ON FUNCTION public.enqueue_event_pipeline_run(uuid, text, jsonb) FROM PUBLIC;
DO $$
BEGIN
  EXECUTE 'REVOKE ALL ON FUNCTION public.enqueue_event_pipeline_run(uuid, text, jsonb) FROM anon, authenticated';
EXCEPTION WHEN undefined_object THEN NULL;
END $$;

-- ---- 5. File Arrival trigger -----------------------------------------------------------------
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
       AND j.status = 'active'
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

DROP TRIGGER IF EXISTS trg_file_entry_pipeline ON public.file_entries;
CREATE TRIGGER trg_file_entry_pipeline
  AFTER INSERT ON public.file_entries
  FOR EACH ROW
  EXECUTE FUNCTION public.enqueue_file_trigger_runs();

-- ---- 6. Form trigger: queue instead of dropping (same matching as sql/72) -------------------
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
       AND j.status = 'active'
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
-- trg_form_submission_pipeline (sql/72) already calls this function; nothing to re-create.

-- ---- 7. Queue sweep: form/file runs start on the next minute, one per workflow --------------
-- Same body as sql/109 otherwise (lease recovery, Vault secrets, suspended workspaces held).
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
      AND public.tenant_is_active(r.tenant_id)
      AND (
        -- schedule: at once; browser-started runs: 2-minute grace so the browser's own kick is not doubled
        (r.trigger_source NOT IN ('form', 'file')
          AND (r.trigger_source = 'schedule' OR r.queued_at < now() - interval '2 minutes'))
        OR
        -- form / file: at once, but one at a time per workflow, oldest first
        (r.trigger_source IN ('form', 'file')
          AND NOT EXISTS (SELECT 1 FROM public.data_job_runs x
                           WHERE x.job_id = r.job_id AND x.status = 'running')
          AND NOT EXISTS (SELECT 1 FROM public.data_job_runs y
                           WHERE y.job_id = r.job_id AND y.status = 'queued'
                             AND y.trigger_source IN ('form', 'file')
                             AND (y.queued_at, y.id) < (r.queued_at, r.id)))
      )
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

-- ---- Checks (one row) ----------------------------------------------------------------------
SELECT
  (SELECT jsonb_agg(policyname ORDER BY policyname) FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname LIKE 'files_%')      AS files_policies,  -- expect the 4 files_tenant_* policies, no files_tenant_all
  public.file_name_matches('Daily_Import.csv', 'static', 'daily_import')                     AS static_ok,       -- true
  public.file_name_matches('orders_2026.csv', 'wildcard', 'orders_*')                        AS wildcard_ok,     -- true
  public.file_name_matches('other.csv', 'wildcard', 'orders_*')                              AS wildcard_no,     -- false
  (SELECT count(*) FROM pg_trigger WHERE tgname = 'trg_file_entry_pipeline')                 AS file_trigger,    -- 1
  has_function_privilege('authenticated', 'public.enqueue_event_pipeline_run(uuid, text, jsonb)', 'EXECUTE') AS users_can_enqueue; -- false
