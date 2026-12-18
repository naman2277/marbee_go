-- 152 · File Arrival options: built file names, "same file name" repeats, files already in the folder.
--
-- Until now File Arrival (sql/119) only reacted to a file uploaded while the workflow was Started; a file
-- already in the folder was never picked up. New settings on the trigger_file step (all optional; a step
-- saved before this script behaves exactly as before):
--   file_name_type   'template'  a built name: text + date pieces + *, e.g. Customer_Daily_Load_{today:DDMMYYYY}
--   name_tz          time zone for the date pieces (default Asia/Kolkata)
--   include_existing 'true'      on Start, also queue matching files already in the folder (up to 200)
--   repeat_mode      'once' | 'times' | 'always' (missing = always, the old behaviour)
--   repeat_max       for 'times': how many runs one file name may start (1-1000)
-- A file (the same Files entry) never starts the same workflow twice. Failed or stopped runs do not count
-- towards repeat_mode, so a failed file can be uploaded again.
--
-- Mirrors supabase/functions/_shared/file-name-template.ts (keep both in step). Re-runnable. No table or data
-- changes; rollback at the bottom.

-- ---- 1. Built file names ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.file_name_format_date(p_date date, p_format text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  f   text := COALESCE(p_format, '');
  i   int := 1;
  out text := '';
  rest text;
BEGIN
  WHILE i <= length(f) LOOP
    rest := substr(f, i);
    IF rest LIKE 'YYYY%' THEN out := out || to_char(p_date, 'YYYY'); i := i + 4;
    ELSIF rest LIKE 'MMMM%' THEN out := out || to_char(p_date, 'FMMonth'); i := i + 4;
    ELSIF rest LIKE 'MMM%' THEN out := out || to_char(p_date, 'Mon'); i := i + 3;
    ELSIF rest LIKE 'YY%' THEN out := out || to_char(p_date, 'YY'); i := i + 2;
    ELSIF rest LIKE 'MM%' THEN out := out || to_char(p_date, 'MM'); i := i + 2;
    ELSIF rest LIKE 'DD%' THEN out := out || to_char(p_date, 'DD'); i := i + 2;
    ELSE out := out || substr(f, i, 1); i := i + 1;
    END IF;
  END LOOP;
  RETURN out;
END;
$$;

CREATE OR REPLACE FUNCTION public.file_name_template_resolve(p_pattern text, p_tz text DEFAULT NULL, p_now timestamptz DEFAULT now())
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_today  date;
  v_out    text := '';
  v_rest   text := COALESCE(p_pattern, '');
  v_m      text[];
  v_inner  text;
  v_source text;
  v_format text;
  v_date   date;
  v_off    text[];
  v_pos    int;
BEGIN
  BEGIN
    v_today := (p_now AT TIME ZONE COALESCE(NULLIF(btrim(p_tz), ''), 'Asia/Kolkata'))::date;
  EXCEPTION WHEN OTHERS THEN
    v_today := (p_now AT TIME ZONE 'Asia/Kolkata')::date;  -- unknown time zone: India time
  END;

  LOOP
    v_m := regexp_match(v_rest, '\{([^{}]{1,40})\}');
    EXIT WHEN v_m IS NULL;
    v_pos := strpos(v_rest, '{' || v_m[1] || '}');
    v_out := v_out || substr(v_rest, 1, v_pos - 1);
    v_rest := substr(v_rest, v_pos + length(v_m[1]) + 2);
    v_inner := v_m[1];
    IF strpos(v_inner, ':') > 0 THEN
      v_source := lower(btrim(split_part(v_inner, ':', 1)));
      v_format := btrim(substr(v_inner, strpos(v_inner, ':') + 1));
    ELSE
      v_source := 'today';
      v_format := btrim(v_inner);
    END IF;
    v_off := regexp_match(v_source, '^today\s*([+-])\s*(\d{1,4})$');
    v_date := CASE
      WHEN v_source IN ('', 'today') THEN v_today
      WHEN v_source = 'yesterday' THEN v_today - 1
      WHEN v_source = 'tomorrow' THEN v_today + 1
      WHEN v_off IS NOT NULL THEN v_today + (CASE WHEN v_off[1] = '-' THEN -1 ELSE 1 END) * least(v_off[2]::int, 3660)
      WHEN v_source = 'month_start' THEN date_trunc('month', v_today)::date
      WHEN v_source = 'month_end' THEN (date_trunc('month', v_today) + interval '1 month - 1 day')::date
      WHEN v_source = 'last_month_start' THEN (date_trunc('month', v_today) - interval '1 month')::date
      WHEN v_source = 'last_month_end' THEN (date_trunc('month', v_today) - interval '1 day')::date
      ELSE NULL END;
    IF v_date IS NULL OR v_format = '' OR v_format !~ '(YYYY|YY|MM|DD)' THEN
      v_out := v_out || '{' || v_inner || '}';     -- not understood: kept as typed
    ELSE
      v_out := v_out || public.file_name_format_date(v_date, v_format);
    END IF;
  END LOOP;
  RETURN v_out || v_rest;
END;
$$;

-- Same as sql/119 for the old name types; 'template' added. The 3-argument form stays for existing callers.
CREATE OR REPLACE FUNCTION public.file_name_matches(p_name text, p_type text, p_pattern text, p_tz text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  n  text := lower(COALESCE(p_name, ''));
  p  text;
  re text;
BEGIN
  IF COALESCE(btrim(p_type), '') <> 'template' THEN
    RETURN public.file_name_matches(p_name, p_type, p_pattern);
  END IF;
  p := lower(public.file_name_template_resolve(btrim(COALESCE(p_pattern, '')), p_tz));
  IF p = '' THEN RETURN TRUE; END IF;
  re := '^' || replace(regexp_replace(p, '([.+?^${}()|\[\]\\])', '\\\1', 'g'), '*', '.*') || '$';
  RETURN n ~ re OR regexp_replace(n, '\.[^.]+$', '') ~ re;
END;
$$;

-- ---- 2. Offer one file to one workflow ------------------------------------------------------
-- Internal (upload trigger and Start scan). Returns the queued run, or NULL when the file does not match,
-- already started this workflow, or its name has used up its repeats.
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
                AND trigger_payload -> '_file' ->> 'file_id' = p_file.id::text) THEN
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

-- ---- 3. Upload trigger (sql/119 §5) now goes through the offer -----------------------------
CREATE OR REPLACE FUNCTION public.enqueue_file_trigger_runs()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_job    record;
  v_node   jsonb;
  v_cfg    jsonb;
  v_folder text;
BEGIN
  IF NEW.storage_path NOT LIKE NEW.tenant_id::text || '/%' THEN RETURN NEW; END IF;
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
        v_folder := '/' || btrim(COALESCE(v_cfg ->> 'watch_folder', ''), '/ ');
        IF v_folder = NEW.folder THEN
          BEGIN
            PERFORM public.file_trigger_offer(v_job.id, v_cfg, NEW);
          EXCEPTION WHEN OTHERS THEN
            RAISE WARNING 'file trigger: workflow % not queued: %', v_job.id, SQLERRM;  -- never block the upload
          END;
          EXIT; -- one File Arrival step per workflow
        END IF;
      END IF;
    END LOOP;
  END LOOP;
  RETURN NEW;
END;
$$;

-- ---- 4. On Start: files already in the folder ----------------------------------------------
CREATE OR REPLACE FUNCTION public.file_trigger_scan_on_start()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_node   jsonb;
  v_cfg    jsonb;
  v_folder text;
  v_file   public.file_entries;
BEGIN
  IF NEW.pipeline_status IS DISTINCT FROM 'started' OR OLD.pipeline_status IS NOT DISTINCT FROM 'started'
     OR NEW.status IS DISTINCT FROM 'active' OR jsonb_typeof(NEW.workflow_json -> 'nodes') IS DISTINCT FROM 'array' THEN
    RETURN NEW;
  END IF;
  FOR v_node IN SELECT * FROM jsonb_array_elements(NEW.workflow_json -> 'nodes') LOOP
    IF v_node -> 'data' ->> 'stepType' = 'trigger_file'
       AND COALESCE(v_node -> 'data' ->> 'disabled', 'false') <> 'true' THEN
      v_cfg := COALESCE(v_node -> 'data' -> 'config', '{}'::jsonb);
      IF COALESCE(v_cfg ->> 'include_existing', 'false') = 'true' THEN
        v_folder := '/' || btrim(COALESCE(v_cfg ->> 'watch_folder', ''), '/ ');
        FOR v_file IN
          SELECT * FROM public.file_entries
           WHERE tenant_id = NEW.tenant_id AND environment = NEW.environment AND folder = v_folder
           ORDER BY uploaded_at, id
           LIMIT 200
        LOOP
          BEGIN
            PERFORM public.file_trigger_offer(NEW.id, v_cfg, v_file);
          EXCEPTION WHEN OTHERS THEN
            RAISE WARNING 'file trigger: % not queued for workflow %: %', v_file.name, NEW.id, SQLERRM;  -- never block Start
          END;
        END LOOP;
      END IF;
      EXIT;
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_data_job_file_scan_on_start ON public.data_jobs;
CREATE TRIGGER trg_data_job_file_scan_on_start
  AFTER UPDATE OF pipeline_status ON public.data_jobs
  FOR EACH ROW
  EXECUTE FUNCTION public.file_trigger_scan_on_start();

-- ---- Rollback (run by hand) ------------------------------------------------------------------
-- DROP TRIGGER IF EXISTS trg_data_job_file_scan_on_start ON public.data_jobs;
-- DROP FUNCTION IF EXISTS public.file_trigger_scan_on_start();
-- Then re-run section 5 of supabase/sql/119_file_workflows.sql (the old upload trigger function), and:
-- DROP FUNCTION IF EXISTS public.file_trigger_offer(uuid, jsonb, public.file_entries);
-- DROP FUNCTION IF EXISTS public.file_name_matches(text, text, text, text);
-- DROP FUNCTION IF EXISTS public.file_name_template_resolve(text, text, timestamptz);
-- DROP FUNCTION IF EXISTS public.file_name_format_date(date, text);
