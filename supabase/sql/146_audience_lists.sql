-- =============================================================================
-- MARBEE — Build an audience from a list (CSV / Excel) (D-054 addendum, D-055)
-- Run AFTER 145_audience_size_trend.sql (safe to re-run).
--
-- The browser reads the file and sends ONLY the chosen identifier column, in batches; the file itself is
-- never uploaded or stored. Two ways:
--   • match = true  — identifiers (email / mobile / customer ID) are matched to customers in this workspace on
--     the server. Other mapped columns (name, city, …: a fixed whitelist) update the matched profiles (non-empty
--     values; email / mobile only fill an empty one) and, when asked, people not found are created as new
--     customer profiles (email or mobile lists only). The audience's members are the matched customers; it works
--     everywhere a saved audience does. Each refresh also matches rows not found before. Consent is never set.
--   • match = false — the list is kept as it is (email, mobile, push token, device ID or other). Its size is
--     the number of rows; no customer profiles are created, nobody becomes a customer member, and it cannot be
--     used to send messages.
--
-- New: tables audience_lists, audience_list_members (read-only to the app, by RLS; values need
-- customers.read to see); RPCs audience_list_create / audience_list_add / audience_list_finish (need
-- customers.write). audiences.creation_mode gains 'list'. audience_compile (from 143) and
-- audience__materialize (from 142) are redefined with one list branch each, otherwise unchanged.
-- Sheet columns the user ticks ("keep in audience", at most 20) are kept per row as attrs and shown in the
-- member preview (both ways); they are list data, not profile fields.
-- Limits: 50,000 rows a list, 1,000 values a call, 512 characters a value, 500 per kept column value.
-- An import does NOT give consent: sends still need consent per channel.
-- =============================================================================

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'audiences_creation_mode_check') THEN
    ALTER TABLE public.audiences DROP CONSTRAINT audiences_creation_mode_check;
  END IF;
  ALTER TABLE public.audiences ADD CONSTRAINT audiences_creation_mode_check
    CHECK (creation_mode IN ('diy', 'ai', 'template', 'agent', 'list'));
END $$;

CREATE TABLE IF NOT EXISTS public.audience_lists (
  audience_id UUID PRIMARY KEY REFERENCES public.audiences(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment TEXT NOT NULL,
  id_kind TEXT NOT NULL CHECK (id_kind IN ('email', 'mobile', 'customer_id', 'push_token', 'device_id', 'other')),
  match BOOLEAN NOT NULL,
  file_name TEXT CHECK (file_name IS NULL OR length(file_name) <= 200),
  rows_sent INT NOT NULL DEFAULT 0,
  rows_invalid INT NOT NULL DEFAULT 0,
  create_profiles BOOLEAN NOT NULL DEFAULT FALSE,
  update_profiles BOOLEAN NOT NULL DEFAULT FALSE,
  profiles_created INT NOT NULL DEFAULT 0,
  profiles_updated INT NOT NULL DEFAULT 0,
  attr_columns TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(attr_columns) <= 20),
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (NOT match OR id_kind IN ('email', 'mobile', 'customer_id'))
);
CREATE INDEX IF NOT EXISTS idx_audience_lists_tenant ON public.audience_lists (tenant_id, environment);

CREATE TABLE IF NOT EXISTS public.audience_list_members (
  audience_id UUID NOT NULL REFERENCES public.audience_lists(audience_id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment TEXT NOT NULL,
  identifier TEXT NOT NULL CHECK (length(identifier) BETWEEN 1 AND 512),
  customer_id UUID REFERENCES public.customers(id) ON DELETE SET NULL,
  profile JSONB CHECK (profile IS NULL OR length(profile::text) <= 4096),  -- mapped fields until applied, then cleared
  attrs JSONB CHECK (attrs IS NULL OR length(attrs::text) <= 12288),       -- kept sheet columns
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (audience_id, identifier)
);
ALTER TABLE public.audience_lists ADD COLUMN IF NOT EXISTS create_profiles BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE public.audience_lists ADD COLUMN IF NOT EXISTS update_profiles BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE public.audience_lists ADD COLUMN IF NOT EXISTS profiles_created INT NOT NULL DEFAULT 0;
ALTER TABLE public.audience_lists ADD COLUMN IF NOT EXISTS profiles_updated INT NOT NULL DEFAULT 0;
ALTER TABLE public.audience_list_members ADD COLUMN IF NOT EXISTS profile JSONB;
ALTER TABLE public.audience_list_members ADD COLUMN IF NOT EXISTS attrs JSONB;
ALTER TABLE public.audience_lists ADD COLUMN IF NOT EXISTS attr_columns TEXT[] NOT NULL DEFAULT '{}';
CREATE INDEX IF NOT EXISTS idx_audience_list_members_customer ON public.audience_list_members (audience_id, customer_id) WHERE customer_id IS NOT NULL;

ALTER TABLE public.audience_lists ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audience_list_members ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS audience_lists_read ON public.audience_lists;
CREATE POLICY audience_lists_read ON public.audience_lists FOR SELECT
  USING (tenant_id IN (SELECT public.user_tenant_ids()));
DROP POLICY IF EXISTS audience_list_members_read ON public.audience_list_members;
CREATE POLICY audience_list_members_read ON public.audience_list_members FOR SELECT
  USING (public.user_has_permission(tenant_id, 'customers.read'));
REVOKE ALL ON public.audience_lists, public.audience_list_members FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.audience_lists, public.audience_list_members TO authenticated;

-- ---------------------------------------------------------------------------
-- Normalise one value for a kind; NULL when it is not valid.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.audience__list_norm(p_kind TEXT, p_value TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE
    WHEN v IS NULL OR v = '' OR length(v) > 512 THEN NULL
    WHEN p_kind = 'email' THEN CASE WHEN lower(v) ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' AND length(v) <= 254 THEN lower(v) END
    WHEN p_kind = 'mobile' THEN CASE WHEN length(regexp_replace(v, '\D', '', 'g')) BETWEEN 7 AND 15
                                     AND v ~ '^[+0-9 ()./-]+$' THEN regexp_replace(v, '\D', '', 'g') END
    WHEN p_kind IN ('customer_id', 'device_id', 'other') THEN CASE WHEN length(v) <= 256 THEN v END
    WHEN p_kind = 'push_token' THEN v
  END
  FROM (SELECT btrim(p_value) AS v) x
$$;

-- ---------------------------------------------------------------------------
-- Keep only whitelisted profile fields, trimmed and validated (internal). NULL when nothing is left.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.audience__list_profile(p JSONB)
RETURNS JSONB LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
DECLARE v_out JSONB := '{}'::jsonb; k TEXT; v TEXT; d DATE;
BEGIN
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN RETURN NULL; END IF;
  FOREACH k IN ARRAY ARRAY['first_name', 'last_name', 'email', 'mobile', 'city', 'state', 'country', 'pincode', 'gender', 'dob'] LOOP
    v := btrim(COALESCE(p ->> k, ''));
    CONTINUE WHEN v = '' OR length(v) > 200;
    IF k = 'email' THEN v := public.audience__list_norm('email', v);
    ELSIF k = 'mobile' THEN v := public.audience__list_norm('mobile', v);
    ELSIF k = 'dob' THEN
      BEGIN d := v::date; v := CASE WHEN d BETWEEN DATE '1900-01-01' AND current_date THEN d::text END;
      EXCEPTION WHEN others THEN v := NULL; END;
    END IF;
    IF v IS NOT NULL THEN v_out := v_out || jsonb_build_object(k, v); END IF;
  END LOOP;
  RETURN NULLIF(v_out, '{}'::jsonb);
END $$;

-- ---------------------------------------------------------------------------
-- Apply mapped fields: update matched profiles, create the ones not found (internal).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.audience__list_apply_profiles(p_audience_id UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE l RECORD; v_upd INT := 0; v_new INT := 0;
BEGIN
  SELECT * INTO l FROM public.audience_lists WHERE audience_id = p_audience_id;
  IF NOT FOUND OR NOT l.match THEN RETURN; END IF;
  PERFORM public.audience__list_match(p_audience_id);

  IF l.update_profiles THEN
    WITH u AS (
      UPDATE public.customers c SET
        first_name = COALESCE(m.profile ->> 'first_name', c.first_name),
        last_name  = COALESCE(m.profile ->> 'last_name', c.last_name),
        city       = COALESCE(m.profile ->> 'city', c.city),
        state      = COALESCE(m.profile ->> 'state', c.state),
        country    = COALESCE(m.profile ->> 'country', c.country),
        pincode    = COALESCE(m.profile ->> 'pincode', c.pincode),
        gender     = COALESCE(m.profile ->> 'gender', c.gender),
        dob        = COALESCE((m.profile ->> 'dob')::date, c.dob),
        mobile     = COALESCE(c.mobile, m.profile ->> 'mobile'),
        email      = CASE WHEN c.email IS NULL AND m.profile ? 'email' AND NOT EXISTS (
                       SELECT 1 FROM public.customers o WHERE o.tenant_id = c.tenant_id AND o.environment = c.environment
                         AND o.email = m.profile ->> 'email')
                       -- only an email no other row of this list carries (two rows could otherwise claim it at once)
                       AND (SELECT count(*) FROM public.audience_list_members m2
                            WHERE m2.audience_id = p_audience_id AND m2.profile ->> 'email' = m.profile ->> 'email') = 1
                     THEN m.profile ->> 'email' ELSE c.email END
      FROM public.audience_list_members m
      WHERE m.audience_id = p_audience_id AND m.customer_id = c.id AND m.profile IS NOT NULL
        AND c.tenant_id = l.tenant_id AND c.environment = l.environment
      RETURNING 1)
    SELECT count(*) INTO v_upd FROM u;
  END IF;

  IF l.create_profiles AND l.id_kind IN ('email', 'mobile') THEN
    WITH ins AS (
      INSERT INTO public.customers (tenant_id, environment, email, mobile, first_name, last_name, city, state, country, pincode, gender, dob, status)
      SELECT DISTINCT ON (CASE WHEN l.id_kind = 'email' THEN m.identifier ELSE right(m.identifier, 10) END)
             l.tenant_id, l.environment,
             CASE WHEN l.id_kind = 'email' THEN m.identifier ELSE m.profile ->> 'email' END,
             CASE WHEN l.id_kind = 'mobile' THEN m.identifier ELSE m.profile ->> 'mobile' END,
             m.profile ->> 'first_name', m.profile ->> 'last_name', m.profile ->> 'city', m.profile ->> 'state',
             m.profile ->> 'country', m.profile ->> 'pincode', m.profile ->> 'gender', (m.profile ->> 'dob')::date, 'active'
      FROM public.audience_list_members m
      WHERE m.audience_id = p_audience_id AND m.customer_id IS NULL
      ON CONFLICT DO NOTHING
      RETURNING 1)
    SELECT count(*) INTO v_new FROM ins;
    PERFORM public.audience__list_match(p_audience_id);
  END IF;

  UPDATE public.audience_list_members SET profile = NULL WHERE audience_id = p_audience_id AND profile IS NOT NULL;
  UPDATE public.audience_lists SET profiles_created = profiles_created + v_new, profiles_updated = profiles_updated + v_upd
  WHERE audience_id = p_audience_id;
END $$;

-- ---------------------------------------------------------------------------
-- Match a list's unmatched rows to customers of its workspace (internal).
-- Mobile numbers match on their last 10 digits; customer ID is Marbee's ID or the external ID.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.audience__list_match(p_audience_id UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE l RECORD;
BEGIN
  SELECT * INTO l FROM public.audience_lists WHERE audience_id = p_audience_id;
  IF NOT FOUND OR NOT l.match THEN RETURN; END IF;
  IF l.id_kind = 'email' THEN
    UPDATE public.audience_list_members m SET customer_id = c.id
    FROM public.customers c
    WHERE m.audience_id = p_audience_id AND m.customer_id IS NULL
      AND c.tenant_id = l.tenant_id AND c.environment = l.environment AND c.deleted_at IS NULL AND c.status <> 'merged'
      AND c.email = m.identifier;  -- emails are stored lower-case (sql/92)
  ELSIF l.id_kind = 'mobile' THEN
    UPDATE public.audience_list_members m SET customer_id = c.id
    FROM public.customers c
    WHERE m.audience_id = p_audience_id AND m.customer_id IS NULL
      AND c.tenant_id = l.tenant_id AND c.environment = l.environment AND c.deleted_at IS NULL AND c.status <> 'merged'
      AND c.mobile IS NOT NULL AND right(regexp_replace(c.mobile, '\D', '', 'g'), 10) = right(m.identifier, 10);
  ELSE
    UPDATE public.audience_list_members m SET customer_id = c.id
    FROM public.customers c
    WHERE m.audience_id = p_audience_id AND m.customer_id IS NULL
      AND c.tenant_id = l.tenant_id AND c.environment = l.environment AND c.deleted_at IS NULL AND c.status <> 'merged'
      AND c.id::text = m.identifier;
    UPDATE public.audience_list_members m SET customer_id = c.id
    FROM public.customer_identities ci JOIN public.customers c ON c.id = ci.customer_id
    WHERE m.audience_id = p_audience_id AND m.customer_id IS NULL
      AND ci.tenant_id = l.tenant_id AND ci.environment = l.environment AND ci.external_id = m.identifier
      AND c.tenant_id = l.tenant_id AND c.deleted_at IS NULL AND c.status <> 'merged';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- App RPC: start a list audience. Returns its id. p_create_profiles: create customers for values not found
-- (email / mobile lists); p_update_profiles: update matched profiles with the mapped columns.
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.audience_list_create(uuid, text, text, text, text, boolean, text);
DROP FUNCTION IF EXISTS public.audience_list_create(uuid, text, text, text, text, boolean, text, boolean, boolean);
DROP FUNCTION IF EXISTS public.audience_list_add(uuid, text[]);
DROP FUNCTION IF EXISTS public.audience_list_add(uuid, text[], jsonb);
CREATE OR REPLACE FUNCTION public.audience_list_create(
  p_tenant_id UUID, p_environment TEXT, p_name TEXT, p_description TEXT,
  p_id_kind TEXT, p_match BOOLEAN, p_file_name TEXT DEFAULT NULL,
  p_create_profiles BOOLEAN DEFAULT FALSE, p_update_profiles BOOLEAN DEFAULT FALSE,
  p_attr_columns TEXT[] DEFAULT NULL)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_id UUID; v_name TEXT := btrim(COALESCE(p_name, '')); v_slug TEXT;
BEGIN
  IF p_tenant_id IS NULL OR NOT public.user_has_permission(p_tenant_id, 'customers.write') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'You need permission to edit customers in this workspace';
  END IF;
  IF p_environment IS NULL OR p_environment NOT IN ('production', 'staging', 'development') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Unknown environment';
  END IF;
  IF length(v_name) NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Give the audience a name (up to 120 characters)';
  END IF;
  IF p_id_kind IS NULL OR p_id_kind NOT IN ('email', 'mobile', 'customer_id', 'push_token', 'device_id', 'other')
     OR (COALESCE(p_match, FALSE) AND p_id_kind NOT IN ('email', 'mobile', 'customer_id')) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Matching works on email, mobile or customer ID';
  END IF;
  IF cardinality(COALESCE(p_attr_columns, '{}')) > 20
     OR EXISTS (SELECT 1 FROM unnest(p_attr_columns) c WHERE c IS NULL OR length(btrim(c)) NOT BETWEEN 1 AND 80) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Keep at most 20 columns, each named in up to 80 characters';
  END IF;
  v_slug := left(COALESCE(NULLIF(trim(both '-' FROM regexp_replace(lower(v_name), '[^a-z0-9]+', '-', 'g')), ''), 'list'), 48)
            || '-' || substr(md5(gen_random_uuid()::text), 1, 6);
  INSERT INTO public.audiences (tenant_id, environment, name, slug, description, schema_slug, creation_mode, member_count, status)
  VALUES (p_tenant_id, p_environment, v_name, v_slug, left(NULLIF(btrim(COALESCE(p_description, '')), ''), 500),
          'customer', 'list', 0, 'active')
  RETURNING id INTO v_id;
  UPDATE public.audiences SET cohort_type = 'static' WHERE id = v_id;
  INSERT INTO public.audience_lists (audience_id, tenant_id, environment, id_kind, match, file_name, created_by,
                                     create_profiles, update_profiles, attr_columns)
  VALUES (v_id, p_tenant_id, p_environment, p_id_kind, COALESCE(p_match, FALSE), left(p_file_name, 200), auth.uid(),
          COALESCE(p_match, FALSE) AND COALESCE(p_create_profiles, FALSE) AND p_id_kind IN ('email', 'mobile'),
          COALESCE(p_match, FALSE) AND COALESCE(p_update_profiles, FALSE),
          COALESCE((SELECT array_agg(DISTINCT btrim(c)) FROM unnest(p_attr_columns) c), '{}'));
  RETURN v_id;
END $$;

-- ---------------------------------------------------------------------------
-- App RPC: add up to 1,000 values to a list. Invalid values are counted, not stored; repeats are skipped.
-- p_profiles (matched lists only): an array as long as p_values with each row's mapped fields (or null).
-- p_attrs: an array as long as p_values with each row's kept sheet columns (or null); only the list's
-- attr_columns are kept, values up to 500 characters.
-- Returns {added, duplicates, invalid, total}.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.audience_list_add(p_audience_id UUID, p_values TEXT[], p_profiles JSONB DEFAULT NULL, p_attrs JSONB DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE l RECORD; v_sent INT := COALESCE(cardinality(p_values), 0); v_valid INT; v_added INT; v_total INT;
BEGIN
  SELECT * INTO l FROM public.audience_lists WHERE audience_id = p_audience_id FOR UPDATE;  -- one import step at a time
  IF NOT FOUND OR NOT public.user_has_permission(l.tenant_id, 'customers.write') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'You need permission to edit customers in this workspace';
  END IF;
  IF v_sent > 1000 THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Send at most 1,000 values at a time'; END IF;
  SELECT count(*) INTO v_total FROM public.audience_list_members WHERE audience_id = p_audience_id;

  IF p_profiles IS NOT NULL AND (jsonb_typeof(p_profiles) <> 'array' OR jsonb_array_length(p_profiles) <> v_sent) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Profiles must match the values one to one';
  END IF;
  IF p_attrs IS NOT NULL AND (jsonb_typeof(p_attrs) <> 'array' OR jsonb_array_length(p_attrs) <> v_sent) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Columns must match the values one to one';
  END IF;
  SELECT count(*) FILTER (WHERE v IS NOT NULL),
         count(DISTINCT v) FILTER (WHERE v IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM public.audience_list_members m WHERE m.audience_id = p_audience_id AND m.identifier = v))
  INTO v_valid, v_added
  FROM (SELECT public.audience__list_norm(l.id_kind, x) AS v FROM unnest(p_values) x) n;
  IF v_total + v_added > 50000 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'A list can have at most 50,000 rows';
  END IF;
  INSERT INTO public.audience_list_members (audience_id, tenant_id, environment, identifier, profile, attrs)
  SELECT DISTINCT ON (v) p_audience_id, l.tenant_id, l.environment, v,
         CASE WHEN l.match AND (l.update_profiles OR l.create_profiles) THEN public.audience__list_profile(p_profiles -> (o::int - 1)) END,
         (SELECT NULLIF(jsonb_object_agg(e.key, left(e.value #>> '{}', 500)), '{}'::jsonb)
            FROM jsonb_each(CASE WHEN jsonb_typeof(p_attrs -> (o::int - 1)) = 'object' THEN p_attrs -> (o::int - 1) END) e
           WHERE e.key = ANY (l.attr_columns) AND jsonb_typeof(e.value) IN ('string', 'number', 'boolean')
             AND btrim(e.value #>> '{}') <> '')
  FROM (SELECT public.audience__list_norm(l.id_kind, x) AS v, o FROM unnest(p_values) WITH ORDINALITY AS u(x, o)) n
  WHERE v IS NOT NULL
  ORDER BY v, o
  ON CONFLICT (audience_id, identifier) DO NOTHING;
  GET DIAGNOSTICS v_added = ROW_COUNT;
  UPDATE public.audience_lists SET rows_sent = rows_sent + v_sent, rows_invalid = rows_invalid + (v_sent - v_valid)
  WHERE audience_id = p_audience_id;
  RETURN jsonb_build_object('added', v_added, 'duplicates', v_valid - v_added, 'invalid', v_sent - v_valid,
                            'total', v_total + v_added);
END $$;

-- ---------------------------------------------------------------------------
-- App RPC: finish an import — match and count. Returns {ok, count, rows, matched, invalid, unmatched:[...]}
-- (unmatched: the list's own values that matched nobody, at most 50,000; only for matched lists).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.audience_list_finish(p_audience_id UUID)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE l RECORD; res JSONB; v_rows INT; v_matched INT; v_unmatched JSONB := '[]'::jsonb;
BEGIN
  SELECT * INTO l FROM public.audience_lists WHERE audience_id = p_audience_id FOR UPDATE;  -- one import step at a time
  IF NOT FOUND OR NOT public.user_has_permission(l.tenant_id, 'customers.write') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'You need permission to edit customers in this workspace';
  END IF;
  PERFORM public.audience__list_apply_profiles(p_audience_id);
  SELECT * INTO l FROM public.audience_lists WHERE audience_id = p_audience_id;
  res := public.audience__materialize(p_audience_id, 'manual');
  SELECT count(*), count(customer_id) INTO v_rows, v_matched FROM public.audience_list_members WHERE audience_id = p_audience_id;
  IF l.match THEN
    SELECT COALESCE(jsonb_agg(identifier ORDER BY identifier), '[]'::jsonb) INTO v_unmatched
    FROM public.audience_list_members WHERE audience_id = p_audience_id AND customer_id IS NULL;
  END IF;
  RETURN jsonb_build_object('ok', COALESCE((res ->> 'ok')::boolean, FALSE), 'count', COALESCE((res ->> 'count')::int, 0),
    'rows', v_rows, 'matched', v_matched, 'invalid', l.rows_invalid,
    'created', l.profiles_created, 'updated', l.profiles_updated, 'unmatched', v_unmatched, 'error', res -> 'error');
END $$;

-- ---------------------------------------------------------------------------
-- Engine: list branch in audience_compile (otherwise as in 143) and audience__materialize (as in 142).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.audience_compile(p_def JSONB, p_tenant UUID, p_env TEXT)
RETURNS TEXT LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE
  aud RECORD; v_slug TEXT; pred TEXT; q TEXT; nodes INT; aid UUID;
BEGIN
  IF p_def IS NULL OR jsonb_typeof(p_def) <> 'object' THEN PERFORM public.audience__err('AUD_DEFINITION', 'No audience definition'); END IF;
  IF length(p_def::text) > 65536 THEN PERFORM public.audience__err('AUD_LIMIT', 'The audience definition is too large'); END IF;

  IF p_def ? 'audience_id' THEN
    BEGIN aid := (p_def ->> 'audience_id')::uuid; EXCEPTION WHEN others THEN aid := NULL; END;
    SELECT a.ir_json, a.filter_json, a.schema_slug, a.quick_search INTO aud
    FROM public.audiences a WHERE a.id = aid AND a.tenant_id = p_tenant AND a.environment = p_env;
    IF NOT FOUND THEN PERFORM public.audience__err('AUD_UNKNOWN_AUDIENCE', 'That audience does not exist in this workspace'); END IF;
    -- An imported list: its members are the customers its rows were matched to (sql/146).
    IF EXISTS (SELECT 1 FROM public.audience_lists l WHERE l.audience_id = aid) THEN
      RETURN format('EXISTS (SELECT 1 FROM public.audience_list_members lm WHERE lm.audience_id = %L AND lm.customer_id = c.id)', aid);
    END IF;
    IF jsonb_typeof(aud.ir_json -> 'root') = 'object' THEN
      RETURN public.audience_compile(aud.ir_json, p_tenant, p_env);
    END IF;
    RETURN public.audience_compile(jsonb_build_object('filter', aud.filter_json, 'schema_slug', aud.schema_slug,
                                                      'quick_search', COALESCE(aud.quick_search, '')), p_tenant, p_env);
  END IF;

  v_slug := COALESCE(p_def ->> 'schemaSlug', p_def ->> 'schema_slug', 'customer');
  IF v_slug NOT IN ('customer', 'customers') AND NOT EXISTS (
    SELECT 1 FROM public.schema_definitions s
    WHERE s.tenant_id = p_tenant AND s.environment = p_env AND s.slug = v_slug AND s.table_name = 'customers') THEN
    PERFORM public.audience__err('AUD_SCHEMA_UNSUPPORTED', 'Audiences on this schema are not available on the server yet');
  END IF;

  IF p_def ? 'root' THEN
    SELECT count(*) INTO nodes FROM jsonb_path_query(p_def -> 'root', 'strict $.**.kind');
    IF nodes > 61 THEN PERFORM public.audience__err('AUD_LIMIT', 'An audience can have at most 60 rules'); END IF;
    IF p_def -> 'root' ->> 'kind' <> 'group' THEN PERFORM public.audience__err('AUD_DEFINITION', 'The top of an audience must be a group'); END IF;
    RETURN public.audience__node(p_def -> 'root', 1, p_tenant, p_env);
  END IF;

  IF p_def ? 'filter' THEN
    SELECT count(*) INTO nodes FROM jsonb_path_query(p_def -> 'filter', 'strict $.**.type');
    IF nodes > 61 THEN PERFORM public.audience__err('AUD_LIMIT', 'An audience can have at most 60 rules'); END IF;
    pred := public.audience__legacy_root(p_def -> 'filter', p_tenant, p_env);
    q := trim(COALESCE(p_def ->> 'quick_search', ''));
    IF q <> '' THEN
      IF length(q) > 200 THEN PERFORM public.audience__err('AUD_VALUE', 'Quick search is at most 200 characters'); END IF;
      pred := format('(%s AND lower(concat_ws('' '', c.first_name, c.last_name, c.email, c.mobile, c.city, c.state, c.country)) LIKE %L ESCAPE ''\'')',
                     pred, '%' || replace(replace(replace(lower(q), '\', '\\'), '%', '\%'), '_', '\_') || '%');
    END IF;
    RETURN pred;
  END IF;

  PERFORM public.audience__err('AUD_DEFINITION', 'Unrecognised audience definition');
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.audience__materialize(p_audience_id UUID, p_triggered_by TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  a RECORD; lst RECORD; pred TEXT; n BIGINT; v_added BIGINT; v_removed BIGINT; msg TEXT; code TEXT; ms INT;
  t0 TIMESTAMPTZ := clock_timestamp();
BEGIN
  -- The row lock serialises two refreshes of the same audience.
  SELECT id, tenant_id, environment, slug, member_count INTO a
  FROM public.audiences WHERE id = p_audience_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', FALSE, 'error', jsonb_build_object('code', 'AUD_UNKNOWN_AUDIENCE',
      'message', 'That audience does not exist'));
  END IF;

  -- Imported lists (sql/146): match rows not yet matched (new customers may have arrived); a list kept
  -- without matching counts its rows and has no customer members.
  SELECT * INTO lst FROM public.audience_lists WHERE audience_id = a.id;
  IF FOUND THEN
    IF lst.match THEN
      PERFORM public.audience__list_match(a.id);
    ELSE
      SELECT count(*) INTO n FROM public.audience_list_members WHERE audience_id = a.id;
      DELETE FROM public.cohort_members WHERE cohort_id = a.id;
      ms := round(extract(epoch FROM clock_timestamp() - t0) * 1000);
      UPDATE public.audiences SET member_count = n, last_refreshed_at = now(), members_refreshed_at = now(),
        refresh_attempted_at = now(), refresh_error = NULL WHERE id = a.id;
      INSERT INTO public.audience_refresh_logs (audience_id, member_count, previous_count, status, triggered_by, message, duration_ms, added, removed)
      VALUES (a.id, n, a.member_count, 'completed', p_triggered_by, 'List rows', ms, 0, 0);
      RETURN jsonb_build_object('ok', TRUE, 'count', n, 'previous', a.member_count, 'added', 0, 'removed', 0, 'ms', ms);
    END IF;
  END IF;

  BEGIN
    pred := public.audience_compile(jsonb_build_object('audience_id', a.id), a.tenant_id, a.environment);
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    GET STACKED DIAGNOSTICS msg = MESSAGE_TEXT;
    code := split_part(msg, ':', 1);
    msg := trim(substr(msg, position(':' IN msg) + 1));
    UPDATE public.audiences SET refresh_attempted_at = now(), refresh_error = msg WHERE id = a.id;
    INSERT INTO public.audience_refresh_logs (audience_id, member_count, previous_count, status, triggered_by, message, duration_ms)
    VALUES (a.id, a.member_count, a.member_count, 'failed', p_triggered_by, msg,
            round(extract(epoch FROM clock_timestamp() - t0) * 1000));
    RETURN jsonb_build_object('ok', FALSE, 'error', jsonb_build_object('code', code, 'message', msg));
  END;

  EXECUTE
    'WITH want AS (' || public.audience__select(pred) || '),
          del AS (DELETE FROM public.cohort_members m WHERE m.cohort_id = $3
                    AND NOT EXISTS (SELECT 1 FROM want w WHERE w.id = m.customer_id) RETURNING 1),
          ins AS (INSERT INTO public.cohort_members (cohort_id, cohort_slug, tenant_id, environment, customer_id)
                    SELECT $3, $4, $1, $2, w.id FROM want w
                    ON CONFLICT (cohort_id, customer_id) DO NOTHING RETURNING 1)
     SELECT (SELECT count(*) FROM want), (SELECT count(*) FROM ins), (SELECT count(*) FROM del)'
  INTO n, v_added, v_removed USING a.tenant_id, a.environment, a.id, a.slug;

  ms := round(extract(epoch FROM clock_timestamp() - t0) * 1000);
  UPDATE public.audiences
  SET member_count = n, last_refreshed_at = now(), members_refreshed_at = now(),
      refresh_attempted_at = now(), refresh_error = NULL
  WHERE id = a.id;
  INSERT INTO public.audience_refresh_logs
    (audience_id, member_count, previous_count, status, triggered_by, message, duration_ms, added, removed)
  VALUES (a.id, n, a.member_count, 'completed', p_triggered_by,
          CASE WHEN v_added = 0 AND v_removed = 0 THEN 'No change'
               ELSE format('+%s joined, -%s left', v_added, v_removed) END,
          ms, v_added, v_removed);

  RETURN jsonb_build_object('ok', TRUE, 'count', n, 'previous', a.member_count,
    'added', v_added, 'removed', v_removed, 'ms', ms);
END $$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
DO $g$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.audience__list_norm(text, text)',
    'public.audience__list_match(uuid)',
    'public.audience__list_profile(jsonb)',
    'public.audience__list_apply_profiles(uuid)',
    'public.audience_list_create(uuid, text, text, text, text, boolean, text, boolean, boolean, text[])',
    'public.audience_list_add(uuid, text[], jsonb, jsonb)',
    'public.audience_list_finish(uuid)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM authenticated', f);  -- helpers stay internal; the three RPCs are granted back below
  END LOOP;
  GRANT EXECUTE ON FUNCTION public.audience_list_create(uuid, text, text, text, text, boolean, text, boolean, boolean, text[]) TO authenticated;
  GRANT EXECUTE ON FUNCTION public.audience_list_add(uuid, text[], jsonb, jsonb) TO authenticated;
  GRANT EXECUTE ON FUNCTION public.audience_list_finish(uuid) TO authenticated;
END $g$;

-- =============================================================================
-- ROLLBACK (run by hand if needed; list audiences keep their name but lose their members):
-- DROP FUNCTION IF EXISTS public.audience_list_finish(uuid);
-- DROP FUNCTION IF EXISTS public.audience_list_add(uuid, text[], jsonb, jsonb);
-- DROP FUNCTION IF EXISTS public.audience_list_create(uuid, text, text, text, text, boolean, text, boolean, boolean, text[]);
-- DROP FUNCTION IF EXISTS public.audience__list_apply_profiles(uuid);
-- DROP FUNCTION IF EXISTS public.audience__list_profile(jsonb);
-- (Customer profiles created or updated by imports stay; they are ordinary customers.)
-- Re-run 142_audience_lifecycle.sql and 143_audience_rule_rows.sql (restores materialize / compile), then:
-- DROP FUNCTION IF EXISTS public.audience__list_match(uuid);
-- DROP FUNCTION IF EXISTS public.audience__list_norm(text, text);
-- DROP TABLE IF EXISTS public.audience_list_members; DROP TABLE IF EXISTS public.audience_lists;
-- =============================================================================
