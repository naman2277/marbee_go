-- =============================================================================
-- 210 — Forms: safe saving, files, consent, retention, person export and erase (D-091..D-093). Run after 209.
-- =============================================================================
-- What the form-submit function calls (service key only):
--   form_find              the stored form behind a link or an id
--   form_attempt           limits per visitor and per form; form_attempt_result notes how it ended
--   form_nonce_use         a human check can be used by one opened form only
--   form_token_used        was this opened form sent before?
--   form_file_add          one uploaded file, not yet part of a response
--   form_save              one response, in one go. The response is always kept; customer, own table, lead, event,
--                          consent and notice are separate steps. A failed step is noted and tried again (form_retry_failed).
-- What the app calls (signed in, permission checked inside):
--   forms_stats, form_responses, form_responses_delete, form_delete, form_security_report, form_person_export, form_person_erase
-- Nightly: form_retention_run. Every 5 minutes: form_retry_failed. Hourly: form_files_sweep_kick (removes deleted files).
-- Run 211 right after this one: the lead step needs it (until then it is noted and tried again).
-- Additive and re-runnable. Old forms and responses stay as they are.
-- Rollback (leads need 211's rollback first; keeps all responses, loses file records and the retry list):
--ROLLBACK SELECT cron.unschedule(jobname) FROM cron.job WHERE jobname IN ('form-retry-failed','form-retention','form-files-sweep');
--ROLLBACK DROP TRIGGER IF EXISTS trg_journey_form_lead_late ON public.form_submissions;
--ROLLBACK DROP TRIGGER IF EXISTS form_files_trash ON public.form_files; DROP TRIGGER IF EXISTS form_keep_home ON public.forms;
--ROLLBACK DROP FUNCTION IF EXISTS public.form_find(JSONB), public.form_attempt(UUID, TEXT, INT, INT, INT, INT), public.form_attempt_result(UUID, TEXT, JSONB), public.form_nonce_use(TEXT, UUID, TIMESTAMPTZ, TEXT), public.form_token_used(UUID, TEXT), public.form_file_add(JSONB), public.form_save(JSONB), public.form_retry_failed(INT), public.form_retention_run(INT), public.form_files_expired(INT), public.form_files_forget(TEXT[]);
--ROLLBACK DROP FUNCTION IF EXISTS public.forms_stats(UUID, TEXT), public.form_responses(UUID, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, INT, INT), public.form_responses_delete(UUID, UUID[]), public.form_security_report(UUID), public.form_person_export(UUID, TEXT, JSONB), public.form_person_erase(UUID, TEXT, JSONB);
--ROLLBACK DROP FUNCTION IF EXISTS public.form__run_steps(UUID, JSONB, JSONB), public.form__customer(public.forms, JSONB), public.form__own_table(public.forms, JSONB), public.form__consent(public.forms, UUID, UUID, JSONB, JSONB), public.form__own_rows(UUID[], BOOLEAN), public.form__keep_home(), public.form_files_sweep_kick(), public.form_delete(UUID), public.form__opted_out(UUID, TEXT, UUID, TEXT), public.form__forget(UUID[]), public.form__person_rows(UUID, TEXT, JSONB), public.form__cast(TEXT, TEXT), public.form__phone(TEXT), public.form_files_to_trash();
--ROLLBACK DROP POLICY IF EXISTS "form_files_member_read" ON storage.objects;
--ROLLBACK DROP TABLE IF EXISTS public.form_files, public.form_files_trash, public.form_save_retries;
--ROLLBACK ALTER TABLE public.form_submissions DROP COLUMN IF EXISTS token_key, DROP COLUMN IF EXISTS fingerprint, DROP COLUMN IF EXISTS person_key, DROP COLUMN IF EXISTS form_version, DROP COLUMN IF EXISTS consents, DROP COLUMN IF EXISTS meta, DROP COLUMN IF EXISTS steps;
--ROLLBACK ALTER TABLE public.form_submission_attempts DROP COLUMN IF EXISTS result;
--ROLLBACK ALTER TABLE public.form_challenge_nonces DROP COLUMN IF EXISTS holder;
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------
ALTER TABLE public.form_submissions
  ADD COLUMN IF NOT EXISTS token_key TEXT,                                -- one opened form = at most one response
  ADD COLUMN IF NOT EXISTS fingerprint TEXT,                              -- same answers again (coded)
  ADD COLUMN IF NOT EXISTS person_key TEXT,                               -- same email or phone again (coded)
  ADD COLUMN IF NOT EXISTS form_version INT,
  ADD COLUMN IF NOT EXISTS consents JSONB NOT NULL DEFAULT '[]'::jsonb,   -- what was agreed to, with the exact text
  ADD COLUMN IF NOT EXISTS meta JSONB NOT NULL DEFAULT '{}'::jsonb,       -- page and campaign; never an IP address
  ADD COLUMN IF NOT EXISTS steps JSONB NOT NULL DEFAULT '{}'::jsonb;      -- customer / lead / event ...: done, failed, none
CREATE UNIQUE INDEX IF NOT EXISTS uq_form_submissions_token ON public.form_submissions (form_id, token_key) WHERE token_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_form_submissions_page ON public.form_submissions (form_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_form_submissions_same ON public.form_submissions (form_id, fingerprint, created_at DESC) WHERE fingerprint IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_form_submissions_person ON public.form_submissions (form_id, person_key) WHERE person_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_form_submissions_customer ON public.form_submissions (customer_id) WHERE customer_id IS NOT NULL;

ALTER TABLE public.form_submission_attempts ADD COLUMN IF NOT EXISTS result TEXT;
ALTER TABLE public.form_challenge_nonces ADD COLUMN IF NOT EXISTS holder TEXT;
ALTER TABLE public.form_submission_attempts ALTER COLUMN fingerprint SET DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_form_attempts_form ON public.form_submission_attempts (form_id, created_at DESC);

-- A form never moves to another workspace or environment: its responses would go with it.
CREATE OR REPLACE FUNCTION public.form__keep_home()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.environment IS DISTINCT FROM OLD.environment THEN
    RAISE EXCEPTION 'A form cannot be moved to another workspace or environment' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS form_keep_home ON public.forms;
CREATE TRIGGER form_keep_home BEFORE UPDATE ON public.forms FOR EACH ROW EXECUTE FUNCTION public.form__keep_home();

CREATE TABLE IF NOT EXISTS public.form_files (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment TEXT NOT NULL,
  form_id UUID NOT NULL REFERENCES public.forms(id) ON DELETE CASCADE,
  submission_id UUID REFERENCES public.form_submissions(id) ON DELETE CASCADE,   -- NULL until the form is sent
  field_name TEXT NOT NULL,
  file_name TEXT NOT NULL CHECK (length(file_name) <= 200),
  mime TEXT NOT NULL,
  size_bytes INT NOT NULL,
  path TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Until the form is sent: which opened form and which network (a code) it came from, to limit uploads.
ALTER TABLE public.form_files ADD COLUMN IF NOT EXISTS token_key TEXT;
ALTER TABLE public.form_files ADD COLUMN IF NOT EXISTS ip TEXT;
CREATE INDEX IF NOT EXISTS idx_form_files_unsent ON public.form_files (form_id, created_at) WHERE submission_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_form_files_submission ON public.form_files (submission_id) WHERE submission_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_form_files_open ON public.form_files (created_at) WHERE submission_id IS NULL;
ALTER TABLE public.form_files ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS form_files_read ON public.form_files;
CREATE POLICY form_files_read ON public.form_files FOR SELECT TO authenticated USING (public.user_has_permission(tenant_id, 'customers.read'));
REVOKE ALL ON public.form_files FROM anon, authenticated;
GRANT SELECT ON public.form_files TO authenticated;

-- A stored file can only be removed through the storage service, so its address waits here for the function.
CREATE TABLE IF NOT EXISTS public.form_files_trash (path TEXT PRIMARY KEY, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
ALTER TABLE public.form_files_trash ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.form_files_trash FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.form_files_to_trash()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO public.form_files_trash (path) VALUES (OLD.path) ON CONFLICT DO NOTHING;
  RETURN OLD;
END $$;
DROP TRIGGER IF EXISTS form_files_trash ON public.form_files;
CREATE TRIGGER form_files_trash AFTER DELETE ON public.form_files FOR EACH ROW EXECUTE FUNCTION public.form_files_to_trash();

-- What still has to be done for a response. Holds no answer that the form stores coded.
CREATE TABLE IF NOT EXISTS public.form_save_retries (
  submission_id UUID PRIMARY KEY REFERENCES public.form_submissions(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment TEXT NOT NULL,
  payload JSONB NOT NULL,
  attempts INT NOT NULL DEFAULT 0,
  next_at TIMESTAMPTZ NOT NULL DEFAULT now() + interval '1 minute',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_form_save_retries_next ON public.form_save_retries (next_at);
ALTER TABLE public.form_save_retries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.form_save_retries FROM anon, authenticated;

-- Private bucket for visitors' files: only the function writes; people who may see customer data can read.
INSERT INTO storage.buckets (id, name, public, file_size_limit) VALUES ('form-files', 'form-files', FALSE, 10485760)
ON CONFLICT (id) DO UPDATE SET public = FALSE, file_size_limit = EXCLUDED.file_size_limit;
DROP POLICY IF EXISTS "form_files_member_read" ON storage.objects;
CREATE POLICY "form_files_member_read" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'form-files' AND EXISTS (SELECT 1 FROM public.form_files f WHERE f.path = name AND public.user_has_permission(f.tenant_id, 'customers.read')));

-- ---------------------------------------------------------------------------
-- 2. Small helpers for the function
-- ---------------------------------------------------------------------------
-- By id, or by the parts of a link. The link only finds the form; everything after this uses the stored row.
CREATE OR REPLACE FUNCTION public.form_find(p_ref JSONB)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f public.forms; v_id UUID; v_tenant UUID; v_count INT := NULL; v_max INT;
BEGIN
  BEGIN v_id := nullif(p_ref ->> 'form_id', '')::uuid; v_tenant := nullif(p_ref ->> 'tenant_id', '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN RETURN NULL; END;
  IF v_id IS NOT NULL THEN SELECT * INTO f FROM public.forms x WHERE x.id = v_id;
  ELSE SELECT * INTO f FROM public.forms x WHERE x.tenant_id = v_tenant AND x.slug = p_ref ->> 'slug' AND x.environment = coalesce(nullif(p_ref ->> 'environment', ''), 'production');
  END IF;
  IF f.id IS NULL THEN RETURN NULL; END IF;
  v_max := CASE WHEN f.settings ->> 'max_submissions' ~ '^\d{1,8}$' THEN (f.settings ->> 'max_submissions')::int END;
  IF v_max > 0 THEN SELECT count(*) INTO v_count FROM (SELECT 1 FROM public.form_submissions s WHERE s.form_id = f.id LIMIT v_max) x; END IF;
  RETURN to_jsonb(f) || jsonb_build_object('tenant_active', EXISTS (SELECT 1 FROM public.tenants t WHERE t.id = f.tenant_id AND t.status = 'active'),
    'full', coalesce(v_max > 0 AND v_count >= v_max, FALSE));
END $$;

-- Counts this try and says which limit it broke. One visitor's tries wait for each other, so the count is exact.
CREATE OR REPLACE FUNCTION public.form_attempt(p_form_id UUID, p_ip TEXT, p_minute INT, p_hour INT, p_day INT, p_form_minute INT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_id UUID; m INT; h INT; d INT; v_all INT; v_limit TEXT;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('form-attempt:' || p_form_id || ':' || p_ip, 0));
  IF NOT EXISTS (SELECT 1 FROM public.forms WHERE id = p_form_id) THEN RETURN jsonb_build_object('limited', 'missing'); END IF;
  SELECT 1 + count(*) FILTER (WHERE a.created_at > now() - interval '1 minute'), 1 + count(*) FILTER (WHERE a.created_at > now() - interval '1 hour'), 1 + count(*)
    INTO m, h, d FROM public.form_submission_attempts a WHERE a.form_id = p_form_id AND a.ip = left(p_ip, 80) AND a.created_at > now() - interval '1 day' AND a.result IS DISTINCT FROM 'limit';
  -- No trusted address: everybody would share one counter, so only the form's own limit counts.
  IF p_ip <> 'unknown' THEN
    v_limit := CASE WHEN p_minute > 0 AND m > p_minute THEN 'minute' WHEN p_hour > 0 AND h > p_hour THEN 'hour' WHEN p_day > 0 AND d > p_day THEN 'day' END;
  END IF;
  IF v_limit IS NULL AND p_form_minute > 0 THEN
    -- Only tries that got somewhere: junk from one place must not close the form for everybody.
    SELECT count(*) INTO v_all FROM (SELECT 1 FROM public.form_submission_attempts a WHERE a.form_id = p_form_id AND a.created_at > now() - interval '1 minute'
      AND coalesce(a.result, '') NOT IN ('limit', 'session', 'answers', 'robot', 'too_fast', 'origin', 'blocked', 'sign_in') LIMIT p_form_minute) x;
    IF v_all >= p_form_minute THEN v_limit := 'form'; END IF;
  END IF;
  -- Refused tries: one line a minute per visitor is enough for the report, so a flood does not fill the table.
  IF v_limit IS NULL OR NOT EXISTS (SELECT 1 FROM public.form_submission_attempts a WHERE a.form_id = p_form_id AND a.ip = left(p_ip, 80) AND a.result = 'limit' AND a.created_at > now() - interval '1 minute') THEN
    INSERT INTO public.form_submission_attempts (form_id, tenant_id, environment, ip, fingerprint, result)
    SELECT f.id, f.tenant_id, f.environment, left(p_ip, 80), '', CASE WHEN v_limit IS NOT NULL THEN 'limit' END FROM public.forms f WHERE f.id = p_form_id RETURNING id INTO v_id;
  END IF;
  RETURN jsonb_build_object('id', v_id, 'limited', v_limit, 'hour', h);
END $$;

CREATE OR REPLACE FUNCTION public.form_attempt_result(p_id UUID, p_result TEXT, p_flagged JSONB DEFAULT NULL)
RETURNS VOID LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE public.form_submission_attempts SET result = left(p_result, 40), flagged = coalesce(p_flagged, flagged) WHERE id = p_id;
$$;

-- One check belongs to the opened form that used it first: TRUE for that one (also when it sends again), FALSE for others.
CREATE OR REPLACE FUNCTION public.form_nonce_use(p_nonce TEXT, p_form_id UUID, p_expires TIMESTAMPTZ, p_holder TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO public.form_challenge_nonces (nonce, form_id, expires_at, holder) VALUES (p_nonce, p_form_id, p_expires, p_holder) ON CONFLICT DO NOTHING;
  RETURN (SELECT n.holder = p_holder FROM public.form_challenge_nonces n WHERE n.nonce = p_nonce);
END $$;

-- The response that this opened form already became, if any.
CREATE OR REPLACE FUNCTION public.form_token_used(p_form_id UUID, p_token TEXT)
RETURNS UUID LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT s.id FROM public.form_submissions s WHERE s.form_id = p_form_id AND s.token_key = p_token;
$$;

-- Called before the file is stored. NULL: too many files that were never sent (per opened form, per network, per form).
CREATE OR REPLACE FUNCTION public.form_file_add(p JSONB)
RETURNS UUID LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO public.form_files (id, tenant_id, environment, form_id, field_name, file_name, mime, size_bytes, path, token_key, ip)
  SELECT (p ->> 'id')::uuid, f.tenant_id, f.environment, f.id, p ->> 'field_name', left(p ->> 'file_name', 200), p ->> 'mime', (p ->> 'size_bytes')::int, p ->> 'path', p ->> 'token_key', p ->> 'ip'
  FROM public.forms f, LATERAL (SELECT count(*) AS n, count(*) FILTER (WHERE k.token_key = p ->> 'token_key') AS mine, count(*) FILTER (WHERE k.ip = p ->> 'ip' AND k.ip <> 'unknown') AS net
    FROM (SELECT x.token_key, x.ip FROM public.form_files x WHERE x.form_id = f.id AND x.submission_id IS NULL AND x.created_at > now() - interval '1 hour' LIMIT 1000) k) c
  WHERE f.id = (p ->> 'form_id')::uuid AND c.n < 1000 AND c.mine < 40 AND c.net < 100 RETURNING id;
$$;

-- Files to remove from storage: uploads never sent within a day, and files of deleted responses.
CREATE OR REPLACE FUNCTION public.form_files_expired(p_limit INT DEFAULT 50)
RETURNS SETOF TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  DELETE FROM public.form_files WHERE id IN (SELECT id FROM public.form_files WHERE submission_id IS NULL AND created_at < now() - interval '1 day' ORDER BY created_at LIMIT p_limit);
  RETURN QUERY SELECT t.path FROM public.form_files_trash t ORDER BY t.created_at LIMIT p_limit;
END $$;
CREATE OR REPLACE FUNCTION public.form_files_forget(p_paths TEXT[])
RETURNS VOID LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$ DELETE FROM public.form_files_trash WHERE path = ANY (p_paths); $$;

-- ---------------------------------------------------------------------------
-- 3. The steps after a response
-- ---------------------------------------------------------------------------
-- A text as the column's own type, or NULL when it does not fit (the answer stays in the response).
CREATE OR REPLACE FUNCTION public.form__cast(p_value TEXT, p_type TEXT)
RETURNS JSONB LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE r JSONB;
BEGIN
  EXECUTE format('SELECT to_jsonb($1::%s)', p_type) INTO r USING p_value;
  RETURN r;
EXCEPTION WHEN data_exception OR invalid_text_representation OR datetime_field_overflow OR feature_not_supported THEN RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.form__cast(TEXT, TEXT) FROM PUBLIC, anon, authenticated;

-- One way to write a phone number: digits, with + when it was given (or 00).
CREATE OR REPLACE FUNCTION public.form__phone(p TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN length(d) < 7 THEN nullif(btrim(p), '') WHEN btrim(p) LIKE '+%' THEN '+' || d WHEN d LIKE '00%' THEN '+' || substr(d, 3) ELSE d END FROM (SELECT regexp_replace(coalesce(p, ''), '\D', '', 'g') AS d) x;
$$;

-- Did this person say no to this channel before? A form anybody can fill in must not undo that.
CREATE OR REPLACE FUNCTION public.form__opted_out(p_tenant UUID, p_env TEXT, p_customer UUID, p_channel TEXT)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.customers c JOIN public.suppressions s ON s.tenant_id = p_tenant AND s.environment = p_env
      AND s.channel IN (p_channel, '*') AND (s.expires_at IS NULL OR s.expires_at > now())
      AND ((s.address_type = 'email' AND s.address_norm = public.pref__norm('email', c.email)) OR (s.address_type = 'phone' AND s.address_norm = public.pref__norm('phone', c.mobile)))
      WHERE c.id = p_customer)
    OR EXISTS (SELECT 1 FROM public.exclusions x WHERE x.tenant_id = p_tenant AND x.environment = p_env AND x.customer_id = p_customer
      AND (x.channel IS NULL OR x.channel = p_channel) AND x.source IN ('regulatory', 'unsubscribe') AND (x.end_date IS NULL OR x.end_date >= current_date))
    OR coalesce((SELECT l.action IN ('opt_out', 'unsubscribe') FROM public.consent_ledger l WHERE l.customer_id = p_customer AND l.tenant_id = p_tenant
      AND l.environment = p_env AND l.channel IN (p_channel, '*') AND l.metadata ->> 'applied' IS DISTINCT FROM 'false' ORDER BY l.created_at DESC, l.id LIMIT 1), FALSE);
$$;

-- Finds or adds the customer. A known person is never overwritten: only empty details that are not contact details or
-- consent are filled; everything that differs is returned, to be shown on the lead.
CREATE OR REPLACE FUNCTION public.form__customer(f public.forms, p JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  who JSONB := p -> 'customer'; ref JSONB; link JSONB; v UUID; k TEXT; t TEXT; val JSONB; cur JSONB;
  vals JSONB := '{}'; fill JSONB := '{}'; differs JSONB := '{}'; mk TEXT := coalesce(p ->> 'match_key', 'email_or_mobile');
  locked CONSTANT TEXT[] := ARRAY['id','tenant_id','environment','created_at','updated_at','deleted_at','status','source','global_consent'];
BEGIN
  IF who IS NULL OR jsonb_typeof(who) <> 'object' THEN RETURN jsonb_build_object('state', 'none'); END IF;
  IF who ? 'mobile' THEN who := who || jsonb_build_object('mobile', public.form__phone(who ->> 'mobile')); END IF;
  ref := jsonb_strip_nulls(jsonb_build_object('email', CASE WHEN mk <> 'mobile' THEN nullif(who ->> 'email', '') END, 'mobile', CASE WHEN mk <> 'email' THEN nullif(who ->> 'mobile', '') END));
  IF ref = '{}' THEN RETURN jsonb_build_object('state', 'none'); END IF;
  -- Two forms at the same moment for the same new person: one customer.
  PERFORM pg_advisory_xact_lock(hashtextextended('form-person:' || f.tenant_id || f.environment || lower(coalesce(ref ->> 'email', regexp_replace(ref ->> 'mobile', '\D', '', 'g'))), 0));

  FOR k IN SELECT jsonb_object_keys(who) LOOP
    CONTINUE WHEN k = ANY (locked) OR k ~ '^(consent_|loyalty_)' OR nullif(who ->> k, '') IS NULL;
    SELECT format_type(a.atttypid, a.atttypmod) INTO t FROM pg_attribute a WHERE a.attrelid = 'public.customers'::regclass AND a.attname = k AND a.attnum > 0 AND NOT a.attisdropped;
    CONTINUE WHEN t IS NULL;
    val := public.form__cast(who ->> k, t);
    IF val IS NOT NULL AND val <> 'null' THEN vals := vals || jsonb_build_object(k, val); END IF;
  END LOOP;

  link := public.identity_link(f.tenant_id, f.environment, ref, NULL, 'form');
  IF link ->> 'reason' = 'ambiguous' THEN RETURN jsonb_build_object('state', 'unclear'); END IF;
  v := (link ->> 'customer_id')::uuid;

  IF v IS NULL THEN
    vals := vals || jsonb_build_object('tenant_id', f.tenant_id, 'environment', f.environment, 'status', 'active');
    IF EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = 'public.customers'::regclass AND a.attname = 'source' AND NOT a.attisdropped) THEN vals := vals || '{"source":"form"}'; END IF;
    EXECUTE format('INSERT INTO public.customers (%1$s) SELECT %1$s FROM jsonb_populate_record(NULL::public.customers, $1) RETURNING id',
      (SELECT string_agg(quote_ident(x), ', ') FROM jsonb_object_keys(vals) x)) INTO v USING vals;
    RETURN jsonb_build_object('state', 'created', 'customer_id', v);
  END IF;

  SELECT to_jsonb(c) INTO cur FROM public.customers c WHERE c.id = v FOR UPDATE;
  FOR k, val IN SELECT * FROM jsonb_each(vals) LOOP
    IF nullif(cur ->> k, '') IS NULL AND k NOT IN ('email', 'mobile', 'mobile_country_code') THEN fill := fill || jsonb_build_object(k, val);
    ELSIF k = 'mobile' AND public.form__phone(cur ->> k) = val #>> '{}' THEN CONTINUE;
    ELSIF lower(btrim(coalesce(cur ->> k, ''))) <> lower(btrim(val #>> '{}')) THEN IF NOT coalesce(p -> 'coded_keys', '[]') ? k THEN differs := differs || jsonb_build_object(k, val); END IF; END IF;
  END LOOP;
  IF fill <> '{}' THEN
    EXECUTE format('UPDATE public.customers c SET %s FROM jsonb_populate_record(NULL::public.customers, $1) n WHERE c.id = $2',
      (SELECT string_agg(format('%1$I = n.%1$I', x), ', ') FROM jsonb_object_keys(fill) x)) USING fill, v;
  END IF;
  RETURN jsonb_build_object('state', 'known', 'customer_id', v, 'matched_by', link ->> 'matched_by', 'filled', (SELECT coalesce(jsonb_agg(x), '[]') FROM jsonb_object_keys(fill) x), 'differs', differs);
END $$;

-- One row in the brand's own table (schema mapping). Only cs_ tables that belong to this workspace.
CREATE OR REPLACE FUNCTION public.form__own_table(f public.forms, p JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_table TEXT; k TEXT; t TEXT; val JSONB; vals JSONB := '{}'; v_row TEXT;
BEGIN
  IF coalesce(p #>> '{own_table,slug}', '') = '' OR coalesce(p #> '{own_table,record}', '{}') = '{}' THEN RETURN NULL; END IF;
  SELECT s.table_name INTO v_table FROM public.schema_definitions s
  WHERE s.tenant_id = f.tenant_id AND s.environment = f.environment AND s.slug = p #>> '{own_table,slug}' AND s.status = 'published' AND s.table_name ~ '^cs_[a-z0-9_]+$';
  IF v_table IS NULL OR to_regclass('public.' || quote_ident(v_table)) IS NULL THEN RAISE EXCEPTION 'The table this form saves to is not published'; END IF;
  FOR k, val IN SELECT * FROM jsonb_each(p #> '{own_table,record}') LOOP
    CONTINUE WHEN k IN ('id', 'tenant_id', 'environment', 'created_at', 'updated_at');
    SELECT format_type(a.atttypid, a.atttypmod) INTO t FROM pg_attribute a WHERE a.attrelid = ('public.' || quote_ident(v_table))::regclass AND a.attname = k AND a.attnum > 0 AND NOT a.attisdropped;
    CONTINUE WHEN t IS NULL;
    val := public.form__cast(val #>> '{}', t);
    IF val IS NOT NULL AND val <> 'null' THEN vals := vals || jsonb_build_object(k, val); END IF;
  END LOOP;
  vals := vals || jsonb_build_object('tenant_id', f.tenant_id, 'environment', f.environment);
  EXECUTE format('INSERT INTO public.%1$I (%2$s) SELECT %2$s FROM jsonb_populate_record(NULL::public.%1$I, $1) RETURNING id::text', v_table, (SELECT string_agg(quote_ident(x), ', ') FROM jsonb_object_keys(vals) x)) INTO v_row USING vals;
  RETURN jsonb_build_object('table', v_table, 'id', v_row);   -- so that this row can be found again when the person asks
END $$;

-- The rows that these responses made in the brand's own tables; p_erase deletes them.
CREATE OR REPLACE FUNCTION public.form__own_rows(p_ids UUID[], p_erase BOOLEAN)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r RECORD; x JSONB; out JSONB := '[]';
BEGIN
  FOR r IN SELECT s.tenant_id, d.table_name, s.steps #>> '{own_row,id}' AS id FROM public.form_submissions s JOIN public.schema_definitions d ON d.tenant_id = s.tenant_id AND d.environment = s.environment AND d.table_name = s.steps #>> '{own_row,table}'
    WHERE s.id = ANY (p_ids) AND d.table_name ~ '^cs_[a-z0-9_]+$' AND to_regclass('public.' || quote_ident(d.table_name)) IS NOT NULL LOOP
    x := NULL;
    IF p_erase THEN EXECUTE format('DELETE FROM public.%1$I t WHERE t.id::text = $1 AND t.tenant_id = $2 RETURNING to_jsonb(t)', r.table_name) INTO x USING r.id, r.tenant_id;
    ELSE EXECUTE format('SELECT to_jsonb(t) FROM public.%1$I t WHERE t.id::text = $1 AND t.tenant_id = $2', r.table_name) INTO x USING r.id, r.tenant_id; END IF;
    IF x IS NOT NULL THEN out := out || jsonb_build_object('table', r.table_name, 'row', x - 'tenant_id'); END IF;
  END LOOP;
  RETURN out;
END $$;

-- Each agreed channel becomes one line in the consent ledger, with the text the visitor saw. The customer's channel is
-- switched on for marketing unless the person said no before, or the address typed here is not the one we have for this
-- customer (anybody can type somebody else's email): then the line says applied = false and the lead shows it.
CREATE OR REPLACE FUNCTION public.form__consent(f public.forms, p_submission UUID, p_customer UUID, p_consents JSONB, p_who JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c JSONB; ch TEXT; no BOOLEAN; held JSONB := '[]'; s public.information_services; cu public.customers; k TEXT; addr TEXT;
  mail_ok BOOLEAN; phone_ok BOOLEAN; same BOOLEAN; t_mail TEXT := public.pref__norm('email', p_who ->> 'email'); t_phone TEXT := public.pref__norm('phone', p_who ->> 'mobile');
BEGIN
  SELECT * INTO cu FROM public.customers WHERE id = p_customer;
  mail_ok := coalesce(t_mail = public.pref__norm('email', cu.email), FALSE);
  phone_ok := coalesce(t_phone = public.pref__norm('phone', cu.mobile), FALSE);
  FOR c IN SELECT * FROM jsonb_array_elements(coalesce(p_consents, '[]')) LOOP
    CONTINUE WHEN c ->> 'given' <> 'true';
    FOR ch IN SELECT x FROM jsonb_array_elements_text(CASE WHEN jsonb_array_length(coalesce(c -> 'channels', '[]')) > 0 THEN c -> 'channels' ELSE '[null]' END) x LOOP
      same := CASE WHEN ch = 'email' THEN mail_ok WHEN ch IN ('sms', 'whatsapp', 'rcs') THEN phone_ok ELSE mail_ok OR phone_ok END;
      no := ch IS NOT NULL AND c ->> 'purpose' = 'marketing' AND (NOT same OR public.form__opted_out(f.tenant_id, f.environment, p_customer, ch));
      k := CASE WHEN ch IN ('sms', 'whatsapp', 'rcs') OR (ch IS DISTINCT FROM 'email' AND t_mail IS NULL) THEN 'phone' ELSE 'email' END;
      addr := CASE k WHEN 'phone' THEN t_phone ELSE t_mail END;   -- the address that was typed: that is what was agreed to
      INSERT INTO public.consent_ledger (tenant_id, environment, customer_id, contact_type, contact_masked, contact_hash, channel, action, purpose, source, source_id, consent_version, metadata)
      VALUES (f.tenant_id, f.environment, p_customer, CASE WHEN addr IS NOT NULL THEN k END, public.pref__mask(k, addr), md5(f.tenant_id::text || ':' || addr), ch, 'opt_in',
        CASE WHEN c ->> 'purpose' IN ('marketing', 'transactional') THEN c ->> 'purpose' END, 'form', p_submission::text, (c ->> 'version')::int,
        jsonb_strip_nulls(jsonb_build_object('form_id', f.id, 'form_name', f.name, 'field', c ->> 'field', 'text', left(c ->> 'text', 2000), 'notice_url', c ->> 'notice_url', 'applied', NOT no, 'why_not', CASE WHEN no THEN CASE WHEN same THEN 'opted_out' ELSE 'other_address' END END)));
      IF no THEN held := held || to_jsonb(ch);
      ELSIF c ->> 'purpose' = 'marketing' AND ch IN ('email', 'sms', 'whatsapp', 'web_push') THEN
        EXECUTE format('UPDATE public.customers SET %1$I = TRUE WHERE id = $1 AND NOT %1$I', 'consent_' || ch) USING p_customer;
      END IF;
    END LOOP;
    IF coalesce(c ->> 'service_id', '') <> '' THEN
      SELECT * INTO s FROM public.information_services x WHERE x.id = (c ->> 'service_id')::uuid AND x.tenant_id = f.tenant_id AND x.environment = f.environment AND x.status = 'active';
      IF FOUND THEN
        same := CASE WHEN s.channel = 'email' THEN mail_ok WHEN s.channel IN ('sms', 'whatsapp', 'rcs') THEN phone_ok ELSE mail_ok OR phone_ok END;
        IF NOT same OR public.form__opted_out(f.tenant_id, f.environment, p_customer, s.channel)
           OR EXISTS (SELECT 1 FROM public.service_subscriptions x WHERE x.service_id = s.id AND x.customer_id = p_customer AND x.status = 'unsubscribed') THEN held := held || to_jsonb(s.name);
        ELSE PERFORM public.sub__subscribe(s, ARRAY[p_customer], 'form'); END IF;
      END IF;
    END IF;
  END LOOP;
  RETURN held;
END $$;

-- Runs every step that is not done yet. Each one stands alone: an error undoes only that step and is noted.
-- p_state: {"customer":{...}, "done":["customer","event"]}. Returns the same, updated, with "failed": {"lead":"reason"}.
CREATE OR REPLACE FUNCTION public.form__run_steps(p_submission UUID, p JSONB, p_state JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  sub public.form_submissions; f public.forms; st TEXT; r JSONB; who UUID; v_lead UUID;
  done JSONB := coalesce(p_state -> 'done', '[]'); failed JSONB := '{}'; person JSONB := coalesce(p_state -> 'customer', '{}'); own JSONB := p_state -> 'own_row'; held JSONB := coalesce(p_state -> 'held', '[]');
BEGIN
  SELECT * INTO sub FROM public.form_submissions WHERE id = p_submission;
  SELECT * INTO f FROM public.forms WHERE id = sub.form_id;
  IF f.id IS NULL THEN RETURN p_state; END IF;
  who := sub.customer_id;
  FOREACH st IN ARRAY ARRAY['customer', 'own_table', 'consent', 'lead', 'event', 'notice'] LOOP
    CONTINUE WHEN done ? st;
    -- What is stored coded is never kept in plain text for a later try: say so, never call it done.
    IF p -> 'sealed' ? st THEN failed := failed || jsonb_build_object(st, 'The answers for this are encrypted, so Marbee cannot repeat it by itself. Please add it by hand.'); CONTINUE; END IF;
    BEGIN
      IF st = 'customer' THEN
        person := public.form__customer(f, p);
        who := (person ->> 'customer_id')::uuid;
        IF who IS NOT NULL THEN
          UPDATE public.form_submissions SET customer_id = who WHERE id = p_submission;
          UPDATE public.leads SET customer_id = who WHERE customer_id IS NULL AND id IN (SELECT a.lead_id FROM public.lead_activities a WHERE a.submission_id = p_submission);
        END IF;
      ELSIF st = 'own_table' THEN own := public.form__own_table(f, p);
      ELSIF st = 'consent' THEN
        IF failed ? 'customer' THEN CONTINUE; END IF;   -- waits for the customer
        IF who IS NOT NULL THEN held := public.form__consent(f, p_submission, who, p -> 'consents', p -> 'customer'); END IF;
      ELSIF st = 'lead' THEN
        IF coalesce(p #>> '{lead,enabled}', 'false') = 'true' THEN
          v_lead := public.lead__from_form(p_submission, who, p -> 'lead', person, held);
        END IF;
      ELSIF st = 'event' THEN
        IF failed ? 'customer' THEN CONTINUE; END IF;
        IF who IS NOT NULL THEN
          INSERT INTO public.events (tenant_id, environment, event_type, customer_id, source, properties)
          VALUES (f.tenant_id, f.environment, 'form_submitted', who, 'form', jsonb_build_object('form_id', f.id, 'form_name', f.name, 'submission_id', p_submission));
        END IF;
      ELSIF st = 'notice' THEN
        -- No personal data in the notice; not more than one per form in ten minutes.
        IF coalesce(f.settings ->> 'notify_on_submission', 'true') <> 'false' AND NOT EXISTS (SELECT 1 FROM public.notifications n
            WHERE n.tenant_id = f.tenant_id AND n.environment = f.environment AND n.action_url = '/content/forms/' || f.id || '?tab=responses' AND n.created_at > now() - interval '10 minutes') THEN
          INSERT INTO public.notifications (tenant_id, environment, title, message, category, action_url, action_label)
          VALUES (f.tenant_id, f.environment, 'New form response', 'New responses on "' || left(f.name, 100) || '"', 'system', '/content/forms/' || f.id || '?tab=responses', 'View responses');
        END IF;
      END IF;
      done := done || to_jsonb(st);
    EXCEPTION WHEN others THEN
      RAISE WARNING 'form step % for %: %', st, p_submission, SQLERRM;
      failed := failed || jsonb_build_object(st, left(SQLERRM, 200));
      IF st = 'customer' THEN who := sub.customer_id; person := '{}'; END IF;
    END;
  END LOOP;
  RETURN jsonb_build_object('customer', person, 'done', done, 'failed', failed, 'held', held, 'at', now()) || CASE WHEN own IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('own_row', own) END;
END $$;

-- ---------------------------------------------------------------------------
-- 4. Save one response
-- ---------------------------------------------------------------------------
-- p: form_id, token_key, data (checked and, where asked, coded), version, consents, customer, match_key, own_table, lead, files,
--    fingerprint, duplicate_minutes, person_key, one_per_person, meta, coded_keys (customer columns that are stored coded)
CREATE OR REPLACE FUNCTION public.form_save(p JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  f public.forms; v UUID := gen_random_uuid(); v_old UUID; v_token TEXT := nullif(p ->> 'token_key', ''); v_max INT; n INT; v_files UUID[];
  state JSONB; person JSONB := '{}'; who UUID; first_failed TEXT; safe JSONB;
BEGIN
  IF v_token IS NULL THEN RAISE EXCEPTION 'token_key is required'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('form-token:' || v_token, 0));
  SELECT id INTO v_old FROM public.form_submissions WHERE form_id = (p ->> 'form_id')::uuid AND token_key = v_token;
  IF v_old IS NOT NULL THEN RETURN jsonb_build_object('ok', TRUE, 'submission_id', v_old, 'again', TRUE); END IF;

  SELECT * INTO f FROM public.forms WHERE id = (p ->> 'form_id')::uuid AND status = 'published';
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_published'); END IF;

  v_max := CASE WHEN f.settings ->> 'max_submissions' ~ '^\d{1,8}$' THEN (f.settings ->> 'max_submissions')::int END;
  -- Only a form with such a limit makes visitors wait for each other.
  IF v_max > 0 OR p ->> 'one_per_person' = 'true' OR coalesce((p ->> 'duplicate_minutes')::numeric, 0) > 0 THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('form-limit:' || f.id, 0));
  END IF;
  IF v_max > 0 THEN
    SELECT count(*) INTO n FROM (SELECT 1 FROM public.form_submissions s WHERE s.form_id = f.id LIMIT v_max) x;
    IF n >= v_max THEN RETURN jsonb_build_object('ok', FALSE, 'reason', 'full'); END IF;
  END IF;
  IF p ->> 'one_per_person' = 'true' AND nullif(p ->> 'person_key', '') IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.form_submissions s WHERE s.form_id = f.id AND s.person_key = p ->> 'person_key') THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'already_answered');
  END IF;
  IF coalesce((p ->> 'duplicate_minutes')::numeric, 0) > 0 AND EXISTS (SELECT 1 FROM public.form_submissions s WHERE s.form_id = f.id AND s.fingerprint = p ->> 'fingerprint'
      AND s.created_at > now() - make_interval(mins => least((p ->> 'duplicate_minutes')::numeric, 43200)::int)) THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'duplicate');
  END IF;

  SELECT coalesce(array_agg(x::uuid), '{}') INTO v_files FROM jsonb_array_elements_text(coalesce(p -> 'files', '[]')) x;
  IF cardinality(v_files) > 0 THEN
    SELECT count(*) INTO n FROM (SELECT 1 FROM public.form_files WHERE id = ANY (v_files) AND form_id = f.id AND submission_id IS NULL
      AND (p -> 'file_fields' IS NULL OR field_name = p -> 'file_fields' ->> id::text) FOR UPDATE) x;   -- checked for the question it was chosen for
    IF n <> cardinality(v_files) THEN RETURN jsonb_build_object('ok', FALSE, 'reason', 'files'); END IF;
  END IF;

  -- The customer first, so pipelines and journeys that listen to the new response already know the person.
  BEGIN
    person := public.form__customer(f, p); who := (person ->> 'customer_id')::uuid;
  EXCEPTION WHEN others THEN RAISE WARNING 'form step customer: %', SQLERRM; first_failed := left(SQLERRM, 200); person := '{}'; who := NULL; END;

  INSERT INTO public.form_submissions (id, form_id, tenant_id, environment, customer_id, data, token_key, fingerprint, person_key, form_version, consents, meta)
  VALUES (v, f.id, f.tenant_id, f.environment, who, coalesce(p -> 'data', '{}'), v_token, p ->> 'fingerprint', p ->> 'person_key', (p ->> 'version')::int, coalesce(p -> 'consents', '[]'), coalesce(p -> 'meta', '{}'));
  IF cardinality(v_files) > 0 THEN
    UPDATE public.form_files SET submission_id = v, ip = NULL, token_key = NULL WHERE id = ANY (v_files);
    -- People read names, not ids.
    UPDATE public.form_submissions SET data = data || (SELECT jsonb_object_agg(x.field_name, x.names) FROM (SELECT k.field_name, jsonb_agg(k.file_name ORDER BY k.created_at) AS names FROM public.form_files k WHERE k.submission_id = v GROUP BY k.field_name) x) WHERE id = v;
  END IF;

  state := public.form__run_steps(v, CASE WHEN first_failed IS NULL THEN p ELSE p - 'customer' END, jsonb_build_object('customer', person, 'done', CASE WHEN first_failed IS NULL THEN '["customer"]'::jsonb ELSE '[]' END));
  IF first_failed IS NOT NULL THEN
    state := jsonb_set(state, '{failed}', (state -> 'failed') || jsonb_build_object('customer', first_failed));
    -- Consent, event and lead belong to the person, so they run again with the customer.
    state := jsonb_set(state, '{done}', (state -> 'done') - 'customer' - 'consent' - 'event');
  END IF;
  UPDATE public.form_submissions SET steps = state WHERE id = v;
  IF state -> 'failed' <> '{}' THEN
    safe := p - 'data' - 'coded_keys';
    IF p ? 'coded_keys' THEN
      safe := jsonb_set(safe, '{customer}', coalesce(p -> 'customer', '{}') - ARRAY(SELECT jsonb_array_elements_text(p -> 'coded_keys')));
      safe := safe - 'own_table' || jsonb_build_object('sealed', (CASE WHEN p #> '{own_table,record}' IS NOT NULL AND NOT state -> 'done' ? 'own_table' THEN '["own_table"]'::jsonb ELSE '[]' END)
        || CASE WHEN coalesce(p #>> '{customer,email}', p #>> '{customer,mobile}') IS NOT NULL AND coalesce(safe #>> '{customer,email}', safe #>> '{customer,mobile}') IS NULL AND NOT state -> 'done' ? 'customer' THEN '["customer"]'::jsonb ELSE '[]' END);
      safe := jsonb_set(safe, '{lead}', coalesce(p -> 'lead', '{}') - ARRAY(SELECT jsonb_array_elements_text(coalesce(p -> 'coded_lead_keys', '[]'))));
    END IF;
    INSERT INTO public.form_save_retries (submission_id, tenant_id, environment, payload) VALUES (v, f.tenant_id, f.environment, safe) ON CONFLICT DO NOTHING;
  END IF;
  RETURN jsonb_build_object('ok', TRUE, 'submission_id', v, 'failed', (SELECT coalesce(jsonb_agg(x), '[]') FROM jsonb_object_keys(state -> 'failed') x));
END $$;

-- A response whose customer was found later still starts its journey. The inbox takes each response once.
DROP TRIGGER IF EXISTS trg_journey_form_lead_late ON public.form_submissions;
DO $$ BEGIN
  IF to_regprocedure('public.journey_capture_form()') IS NOT NULL THEN
    CREATE TRIGGER trg_journey_form_lead_late AFTER UPDATE OF customer_id ON public.form_submissions FOR EACH ROW
      WHEN (OLD.customer_id IS NULL AND NEW.customer_id IS NOT NULL AND NEW.token_key IS NOT NULL) EXECUTE FUNCTION public.journey_capture_form();
  END IF;
END $$;

-- 1, 5, 25 minutes, 2 hours, 10 hours. After five tries it stays "failed" on the response for a person to see.
CREATE OR REPLACE FUNCTION public.form_retry_failed(p_limit INT DEFAULT 200)
RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r public.form_save_retries; state JSONB; n INT := 0;
BEGIN
  FOR r IN SELECT * FROM public.form_save_retries WHERE next_at <= now() ORDER BY next_at LIMIT p_limit FOR UPDATE SKIP LOCKED LOOP
    SELECT s.steps INTO state FROM public.form_submissions s WHERE s.id = r.submission_id;
    state := public.form__run_steps(r.submission_id, r.payload, state);
    UPDATE public.form_submissions SET steps = state WHERE id = r.submission_id;
    IF state -> 'failed' = '{}' OR r.attempts >= 4 THEN DELETE FROM public.form_save_retries WHERE submission_id = r.submission_id;
    ELSE UPDATE public.form_save_retries SET attempts = r.attempts + 1, next_at = now() + make_interval(mins => (5 ^ (r.attempts + 1))::int) WHERE submission_id = r.submission_id; END IF;
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;

-- ---------------------------------------------------------------------------
-- 5. Forget: responses and every copy of their answers
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.form__forget(p_ids UUID[])
RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n INT; v_forms UUID[];
BEGIN
  SELECT array_agg(DISTINCT form_id) INTO v_forms FROM public.form_submissions WHERE id = ANY (p_ids);
  IF v_forms IS NULL THEN RETURN 0; END IF;
  IF to_regclass('public.journey_event_inbox') IS NOT NULL THEN DELETE FROM public.journey_event_inbox WHERE event_id = ANY (p_ids); END IF;
  UPDATE public.data_job_runs r SET trigger_payload = r.trigger_payload - 'data' || '{"data":{}}'
  WHERE r.trigger_source = 'form' AND r.trigger_payload ->> 'submission_id' = ANY (p_ids::text[]) AND r.tenant_id IN (SELECT f.tenant_id FROM public.forms f WHERE f.id = ANY (v_forms));
  IF to_regclass('public.lead_activities') IS NOT NULL THEN
    -- Answers that were copied to a lead: the ones still offered there, and the ones in its history.
    UPDATE public.leads l SET suggestions = l.suggestions - ARRAY(SELECT d.key FROM public.lead_activities a, jsonb_each(a.detail -> 'differs') d
        WHERE a.lead_id = l.id AND a.submission_id = ANY (p_ids) AND l.suggestions -> d.key = d.value)
      WHERE l.id IN (SELECT a.lead_id FROM public.lead_activities a WHERE a.submission_id = ANY (p_ids) AND a.detail ? 'differs');
    UPDATE public.lead_activities SET detail = detail - 'differs' WHERE submission_id = ANY (p_ids) AND detail ? 'differs';
  END IF;
  DELETE FROM public.form_submissions WHERE id = ANY (p_ids);   -- files go to the trash list, retries go too
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

CREATE OR REPLACE FUNCTION public.form_retention_run(p_batch INT DEFAULT 5000)
RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f RECORD; n INT := 0; v INT;
BEGIN
  FOR f IN SELECT x.id, (x.settings ->> 'retention_days')::int AS days FROM public.forms x WHERE x.settings ->> 'retention_days' ~ '^[1-9]\d{0,4}$' LOOP
    FOR i IN 1..20 LOOP
      v := public.form__forget(ARRAY(SELECT s.id FROM public.form_submissions s WHERE s.form_id = f.id AND s.created_at < now() - make_interval(days => f.days) ORDER BY s.created_at LIMIT p_batch));
      n := n + v; EXIT WHEN v < p_batch;
    END LOOP;
  END LOOP;
  RETURN n;
END $$;

-- Asks the form function to remove deleted files from storage. The app asks too, right after somebody deletes; the address
-- of the project is taken from the push worker's (sql/95). Without it the files go with the next visitor or deletion.
CREATE OR REPLACE FUNCTION public.form_files_sweep_kick()
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_url TEXT;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.form_files_trash) AND NOT EXISTS (SELECT 1 FROM public.form_files WHERE submission_id IS NULL AND created_at < now() - interval '1 day') THEN RETURN FALSE; END IF;
  IF to_regclass('vault.decrypted_secrets') IS NULL OR to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') IS NULL THEN RETURN FALSE; END IF;
  EXECUTE $q$SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'push_worker_url'$q$ INTO v_url;
  IF v_url IS NULL OR v_url !~ '^https://[^/]+/functions/v1/' THEN RETURN FALSE; END IF;
  EXECUTE 'SELECT net.http_post(url := $1, body := $2, headers := $3, timeout_milliseconds := 60000)'
    USING regexp_replace(v_url, '/functions/v1/.*$', '/functions/v1/form-submit'), '{"action":"sweep"}'::jsonb, '{"Content-Type":"application/json"}'::jsonb;
  RETURN TRUE;
END $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('form-files-sweep', '25 * * * *', 'SELECT public.form_files_sweep_kick()');
    PERFORM cron.schedule('form-retry-failed', '*/5 * * * *', 'SELECT public.form_retry_failed()');
    PERFORM cron.schedule('form-retention', '40 20 * * *', 'SELECT public.form_retention_run()');
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 6. For the app
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.forms_stats(p_tenant_id UUID, p_environment TEXT)
RETURNS TABLE (form_id UUID, responses BIGINT, last_7_days BIGINT, last_at TIMESTAMPTZ)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL OR p_tenant_id NOT IN (SELECT public.user_tenant_ids()) THEN RAISE EXCEPTION 'Permission denied' USING ERRCODE = '42501'; END IF;
  RETURN QUERY SELECT s.form_id, count(*), count(*) FILTER (WHERE s.created_at > now() - interval '7 days'), max(s.created_at)
    FROM public.form_submissions s JOIN public.forms f ON f.id = s.form_id AND f.tenant_id = s.tenant_id
    WHERE f.tenant_id = p_tenant_id AND f.environment = p_environment GROUP BY s.form_id;
END $$;

-- One page of responses, newest first, with the count of all that match.
CREATE OR REPLACE FUNCTION public.form_responses(p_form_id UUID, p_search TEXT DEFAULT NULL, p_from TIMESTAMPTZ DEFAULT NULL, p_to TIMESTAMPTZ DEFAULT NULL, p_limit INT DEFAULT 50, p_offset INT DEFAULT 0)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_tenant UUID; q TEXT := '%' || replace(replace(replace(btrim(coalesce(p_search, '')), '\', '\\'), '%', '\%'), '_', '\_') || '%'; n BIGINT; r JSONB;
BEGIN
  SELECT tenant_id INTO v_tenant FROM public.forms WHERE id = p_form_id;
  IF v_tenant IS NULL OR auth.uid() IS NULL OR NOT public.user_has_permission(v_tenant, 'customers.read') THEN RAISE EXCEPTION 'You need permission to view customer data' USING ERRCODE = '42501'; END IF;
  SELECT count(*) INTO n FROM public.form_submissions s WHERE s.form_id = p_form_id AND s.tenant_id = v_tenant AND (p_from IS NULL OR s.created_at >= p_from) AND (p_to IS NULL OR s.created_at < p_to)
    AND (q = '%%' OR EXISTS (SELECT 1 FROM jsonb_each_text(s.data) d WHERE d.value NOT LIKE 'mbe1.%' AND d.value ILIKE q));
  SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.created_at DESC, x.id DESC), '[]') INTO r FROM (
    SELECT s.id, s.form_id, s.tenant_id, s.environment, s.customer_id, s.data, s.created_at, s.consents, s.meta, s.steps, s.form_version,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('id', k.id, 'field', k.field_name, 'name', k.file_name, 'size', k.size_bytes, 'mime', k.mime, 'path', k.path)), '[]') FROM public.form_files k WHERE k.submission_id = s.id) AS files
    FROM public.form_submissions s WHERE s.form_id = p_form_id AND s.tenant_id = v_tenant AND (p_from IS NULL OR s.created_at >= p_from) AND (p_to IS NULL OR s.created_at < p_to)
      AND (q = '%%' OR EXISTS (SELECT 1 FROM jsonb_each_text(s.data) d WHERE d.value NOT LIKE 'mbe1.%' AND d.value ILIKE q))
    ORDER BY s.created_at DESC, s.id DESC LIMIT least(greatest(p_limit, 1), 1000) OFFSET greatest(p_offset, 0)) x;
  RETURN jsonb_build_object('total', n, 'rows', r);
END $$;

CREATE OR REPLACE FUNCTION public.form_responses_delete(p_form_id UUID, p_ids UUID[])
RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_tenant UUID;
BEGIN
  SELECT tenant_id INTO v_tenant FROM public.forms WHERE id = p_form_id;
  IF v_tenant IS NULL OR auth.uid() IS NULL OR NOT public.user_has_permission(v_tenant, 'customers.write') THEN RAISE EXCEPTION 'You need permission to change customer data' USING ERRCODE = '42501'; END IF;
  RETURN public.form__forget(ARRAY(SELECT s.id FROM public.form_submissions s WHERE s.form_id = p_form_id AND s.tenant_id = v_tenant AND s.id = ANY (p_ids[1:1000])));
END $$;

-- A form with its responses, files and copies. Responses are customer data, so they need that permission as well.
CREATE OR REPLACE FUNCTION public.form_delete(p_form_id UUID)
RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_tenant UUID; n INT := 0; v INT;
BEGIN
  SELECT tenant_id INTO v_tenant FROM public.forms WHERE id = p_form_id FOR UPDATE;
  IF v_tenant IS NULL OR auth.uid() IS NULL OR NOT public.user_has_permission(v_tenant, 'content.manage') THEN RAISE EXCEPTION 'You need permission to change content' USING ERRCODE = '42501'; END IF;
  IF EXISTS (SELECT 1 FROM public.form_submissions WHERE form_id = p_form_id) AND NOT public.user_has_permission(v_tenant, 'customers.write') THEN
    RAISE EXCEPTION 'This form has responses. Deleting them needs permission to change customer data' USING ERRCODE = '42501'; END IF;
  LOOP
    v := public.form__forget(ARRAY(SELECT s.id FROM public.form_submissions s WHERE s.form_id = p_form_id LIMIT 5000));
    n := n + v; EXIT WHEN v = 0;
  END LOOP;
  DELETE FROM public.forms WHERE id = p_form_id;
  RETURN n;
END $$;

-- What was refused in the last 7 days, by reason.
CREATE OR REPLACE FUNCTION public.form_security_report(p_form_id UUID)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_tenant UUID;
BEGIN
  SELECT tenant_id INTO v_tenant FROM public.forms WHERE id = p_form_id;
  IF v_tenant IS NULL OR auth.uid() IS NULL OR v_tenant NOT IN (SELECT public.user_tenant_ids()) THEN RAISE EXCEPTION 'Permission denied' USING ERRCODE = '42501'; END IF;
  RETURN (SELECT coalesce(jsonb_object_agg(x.result, x.n), '{}') FROM (SELECT coalesce(a.result, 'unknown') AS result, count(*) AS n FROM public.form_submission_attempts a
    WHERE a.form_id = p_form_id AND a.created_at > now() - interval '7 days' GROUP BY 1) x);
END $$;

-- Responses of one person in a workspace: linked to the customer, or an answer equal to the email or phone.
CREATE OR REPLACE FUNCTION public.form__person_rows(p_tenant_id UUID, p_environment TEXT, p_ref JSONB)
RETURNS UUID[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH who AS (SELECT CASE WHEN p_ref ->> 'customer_id' ~ '^[0-9a-f-]{36}$' THEN (p_ref ->> 'customer_id')::uuid END AS id, lower(nullif(btrim(p_ref ->> 'email'), '')) AS email,
      CASE WHEN length(regexp_replace(coalesce(p_ref ->> 'mobile', ''), '\D', '', 'g')) >= 7 THEN regexp_replace(p_ref ->> 'mobile', '\D', '', 'g') END AS mobile),
  known AS (SELECT c.id FROM public.customers c, who WHERE c.tenant_id = p_tenant_id AND c.environment = p_environment AND (c.id = who.id OR c.email = who.email OR c.mobile IN (who.mobile, '+' || who.mobile)))
  SELECT array_agg(s.id) FROM public.form_submissions s, who WHERE s.tenant_id = p_tenant_id AND s.environment = p_environment
    AND (s.customer_id IN (SELECT id FROM known) OR EXISTS (SELECT 1 FROM jsonb_each_text(s.data) d WHERE (who.email IS NOT NULL AND lower(btrim(d.value)) = who.email)
      OR (who.mobile IS NOT NULL AND length(d.value) < 30 AND d.value ~ '^[+0-9 ()./-]+$' AND regexp_replace(d.value, '\D', '', 'g') = who.mobile)));
$$;

CREATE OR REPLACE FUNCTION public.form_person_export(p_tenant_id UUID, p_environment TEXT, p_ref JSONB)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE ids UUID[];
BEGIN
  IF auth.uid() IS NULL OR NOT public.user_has_permission(p_tenant_id, 'customers.read') THEN RAISE EXCEPTION 'You need permission to view customer data' USING ERRCODE = '42501'; END IF;
  ids := public.form__person_rows(p_tenant_id, p_environment, p_ref);
  RETURN jsonb_build_object('made_at', now(), 'responses', (SELECT coalesce(jsonb_agg(jsonb_build_object('form', f.name, 'sent_at', s.created_at, 'answers', s.data, 'consents', s.consents, 'source', s.meta,
      'files', (SELECT coalesce(jsonb_agg(k.file_name), '[]') FROM public.form_files k WHERE k.submission_id = s.id)) ORDER BY s.created_at), '[]')
      FROM public.form_submissions s JOIN public.forms f ON f.id = s.form_id WHERE s.id = ANY (ids)),
    'own_tables', public.form__own_rows(coalesce(ids, '{}'), FALSE),
    'leads', CASE WHEN to_regprocedure('public.leads__person(uuid,text,jsonb,uuid[],boolean)') IS NOT NULL THEN public.leads__person(p_tenant_id, p_environment, p_ref, ids, FALSE) ELSE '[]' END);
END $$;

-- Deletes the person's responses, files and leads. The customer profile and the consent ledger (proof, contact masked) stay.
CREATE OR REPLACE FUNCTION public.form_person_erase(p_tenant_id UUID, p_environment TEXT, p_ref JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE ids UUID[]; l JSONB := '0'; n_files INT; own JSONB;
BEGIN
  IF auth.uid() IS NULL OR NOT public.user_has_permission(p_tenant_id, 'customers.write') THEN RAISE EXCEPTION 'You need permission to change customer data' USING ERRCODE = '42501'; END IF;
  ids := coalesce(public.form__person_rows(p_tenant_id, p_environment, p_ref), '{}');
  SELECT count(*) INTO n_files FROM public.form_files WHERE submission_id = ANY (ids);
  IF to_regprocedure('public.leads__person(uuid,text,jsonb,uuid[],boolean)') IS NOT NULL THEN l := public.leads__person(p_tenant_id, p_environment, p_ref, ids, TRUE); END IF;
  own := public.form__own_rows(ids, TRUE);
  RETURN jsonb_build_object('responses', public.form__forget(ids), 'files', n_files, 'leads', l, 'own_rows', jsonb_array_length(own));
END $$;

-- ---------------------------------------------------------------------------
-- 7. Who may call what
-- ---------------------------------------------------------------------------
DO $$ DECLARE r RECORD; BEGIN
  FOR r IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN
    ('form_find','form_attempt','form_attempt_result','form_nonce_use','form_token_used','form_file_add','form_files_expired','form_files_forget','form_save','form_retry_failed','form_retention_run','form_files_to_trash',
     'form__cast','form__phone','form__opted_out','form__customer','form__own_table','form__consent','form__run_steps','form__forget','form__person_rows','form__own_rows','form__keep_home','form_files_sweep_kick','form_delete',
     'forms_stats','form_responses','form_responses_delete','form_security_report','form_person_export','form_person_erase') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %s', r.sig, CASE WHEN r.proname IN ('form_delete','forms_stats','form_responses','form_responses_delete','form_security_report','form_person_export','form_person_erase') THEN 'authenticated' ELSE 'service_role' END);
  END LOOP;
END $$;
