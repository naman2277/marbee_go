-- 160 · Connectors P0 security (D-060, SEC-30). Re-runnable.
--
-- Before: any workspace member could read and change every column of public.connectors, including `config`,
-- where the settings panel could leave passwords / tokens / connection strings in plaintext. connector_runs
-- had no tenant_id.
--
-- After:
--   * Secret-looking keys never stay in connectors.config. A trigger moves them, on every insert/update, into
--     connector_private.secret_inbox (no grants to anon/authenticated: only service_role reads it). The
--     `connectors` edge function seals them with MARBEE_SECRETS_KEY into public.connector_secrets and empties the
--     inbox. Existing rows are scrubbed when this script runs.
--   * public.connector_secrets holds sealed values only; no grants to anon/authenticated (service_role only).
--     The UI sees `connectors.secret_hints` (key -> "••••1234" / "set"), never a value.
--   * RLS: members read their workspace's connectors; insert/update/delete needs connectors.manage.
--     Same for connector_links / connector_test_logs (read: member; write: connectors.manage).
--   * connector_runs gets tenant_id (backfilled, kept in sync by trigger) and direct-tenant read-only RLS for
--     members; runs are written by the service role only.

CREATE SCHEMA IF NOT EXISTS connector_private;
REVOKE ALL ON SCHEMA connector_private FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE 'REVOKE ALL ON SCHEMA connector_private FROM anon'; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE 'REVOKE ALL ON SCHEMA connector_private FROM authenticated'; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN EXECUTE 'GRANT USAGE ON SCHEMA connector_private TO service_role'; END IF;
END $$;

-- ---------------------------------------------------------------- detection
-- A key is secret-looking if its name says so, unless it only describes a secret (method, type, URL, header name…).
CREATE OR REPLACE FUNCTION public.connector_is_secret_key(p_key text)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT p_key ~* '(password|passwd|pwd|secret|token|api_?key|apikey|private_?key|passphrase|connection_?string|conn_?str|access_?key|credential|dsn|bearer|signing_?key)'
     AND p_key !~* '(_method|_type|_url|_uri|_header|_header_name|_name|_hint|_hints|_last4|_location|_in|_set|_expires_at|_field)$'
     AND p_key <> '__wizard';
$$;

-- Split a config object into (clean config, secrets found). Recurses into nested objects; arrays are kept as-is
-- (connector configs keep secrets in objects). Empty / null values are not secrets.
CREATE OR REPLACE FUNCTION public.connector_split_secrets(p_config jsonb, p_prefix text DEFAULT '')
RETURNS TABLE (clean jsonb, secrets jsonb) LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  k text; v jsonb; c jsonb := '{}'::jsonb; s jsonb := '{}'::jsonb; sub record;
BEGIN
  IF p_config IS NULL OR jsonb_typeof(p_config) <> 'object' THEN
    clean := COALESCE(p_config, '{}'::jsonb); secrets := '{}'::jsonb; RETURN NEXT; RETURN;
  END IF;
  FOR k, v IN SELECT * FROM jsonb_each(p_config) LOOP
    IF jsonb_typeof(v) = 'object' AND k <> '__wizard' THEN
      SELECT * INTO sub FROM public.connector_split_secrets(v, p_prefix || k || '.');
      c := c || jsonb_build_object(k, sub.clean);
      s := s || sub.secrets;
    ELSIF public.connector_is_secret_key(k) AND jsonb_typeof(v) NOT IN ('null', 'boolean')
          AND NOT (jsonb_typeof(v) = 'string' AND btrim(v #>> '{}') = '') THEN
      s := s || jsonb_build_object(p_prefix || k, v);
    ELSE
      c := c || jsonb_build_object(k, v);
    END IF;
  END LOOP;
  clean := c; secrets := s; RETURN NEXT;
END $$;

CREATE OR REPLACE FUNCTION public.connector_config_has_secrets(p_config jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT (SELECT secrets FROM public.connector_split_secrets(p_config)) <> '{}'::jsonb;
$$;

-- ---------------------------------------------------------------- storage
CREATE TABLE IF NOT EXISTS connector_private.secret_inbox (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  connector_id uuid NOT NULL REFERENCES public.connectors(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL,
  key_path text NOT NULL,
  value jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (connector_id, key_path)
);
ALTER TABLE connector_private.secret_inbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON connector_private.secret_inbox FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE 'GRANT SELECT, DELETE ON connector_private.secret_inbox TO service_role';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.connector_secrets (
  connector_id uuid NOT NULL REFERENCES public.connectors(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  key_path text NOT NULL,
  sealed text NOT NULL CHECK (sealed LIKE 'mbs1.%'),
  hint text NOT NULL DEFAULT 'set',
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (connector_id, key_path)
);
ALTER TABLE public.connector_secrets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.connector_secrets FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE 'REVOKE ALL ON public.connector_secrets FROM anon'; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE 'REVOKE ALL ON public.connector_secrets FROM authenticated'; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN EXECUTE 'GRANT ALL ON public.connector_secrets TO service_role'; END IF;
END $$;

ALTER TABLE public.connectors ADD COLUMN IF NOT EXISTS secret_hints jsonb NOT NULL DEFAULT '{}'::jsonb;

-- ---------------------------------------------------------------- scrub trigger
CREATE OR REPLACE FUNCTION public.connectors_scrub_secrets()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, connector_private AS $$
DECLARE r record; k text; v jsonb;
BEGIN
  SELECT * INTO r FROM public.connector_split_secrets(NEW.config);
  IF r.secrets = '{}'::jsonb THEN RETURN NEW; END IF;
  NEW.config := r.clean;
  -- Hints are set by the edge function after sealing; mark as "pending" so the UI shows the value as saved.
  FOR k, v IN SELECT * FROM jsonb_each(r.secrets) LOOP
    NEW.secret_hints := COALESCE(NEW.secret_hints, '{}'::jsonb) || jsonb_build_object(k, 'pending');
  END LOOP;
  IF TG_OP = 'INSERT' THEN
    -- The row doesn't exist yet (FK); stash the secrets in a transaction-local setting for the AFTER trigger.
    PERFORM set_config('marbee.connector_secrets_' || replace(NEW.id::text, '-', ''), r.secrets::text, true);
  ELSE
    INSERT INTO connector_private.secret_inbox (connector_id, tenant_id, key_path, value)
    SELECT NEW.id, NEW.tenant_id, e.key, e.value FROM jsonb_each(r.secrets) e
    ON CONFLICT (connector_id, key_path) DO UPDATE SET value = EXCLUDED.value, created_at = now();
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.connectors_scrub_secrets_after_insert()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, connector_private AS $$
DECLARE s text := current_setting('marbee.connector_secrets_' || replace(NEW.id::text, '-', ''), true);
BEGIN
  IF s IS NULL OR s = '' THEN RETURN NULL; END IF;
  INSERT INTO connector_private.secret_inbox (connector_id, tenant_id, key_path, value)
  SELECT NEW.id, NEW.tenant_id, e.key, e.value FROM jsonb_each(s::jsonb) e
  ON CONFLICT (connector_id, key_path) DO UPDATE SET value = EXCLUDED.value, created_at = now();
  PERFORM set_config('marbee.connector_secrets_' || replace(NEW.id::text, '-', ''), '', true);
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS trg_connectors_scrub_secrets ON public.connectors;
CREATE TRIGGER trg_connectors_scrub_secrets BEFORE INSERT OR UPDATE OF config ON public.connectors
  FOR EACH ROW EXECUTE FUNCTION public.connectors_scrub_secrets();
DROP TRIGGER IF EXISTS trg_connectors_scrub_secrets_ai ON public.connectors;
CREATE TRIGGER trg_connectors_scrub_secrets_ai AFTER INSERT ON public.connectors
  FOR EACH ROW EXECUTE FUNCTION public.connectors_scrub_secrets_after_insert();
REVOKE ALL ON FUNCTION public.connectors_scrub_secrets() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.connectors_scrub_secrets_after_insert() FROM PUBLIC;

-- Scrub what is already there (fires the UPDATE trigger).
UPDATE public.connectors SET config = config WHERE public.connector_config_has_secrets(config);

-- ---------------------------------------------------------------- RLS: connectors + links + test logs
DO $$ DECLARE t text; p record; BEGIN
  FOREACH t IN ARRAY ARRAY['connectors', 'connector_links', 'connector_test_logs'] LOOP
    FOR p IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = t LOOP
      EXECUTE format('DROP POLICY %I ON public.%I', p.policyname, t);
    END LOOP;
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (tenant_id IN (SELECT public.user_tenant_ids()))', t || '_member_read', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK (public.user_has_permission(tenant_id, %L))', t || '_manage_insert', t, 'connectors.manage');
    EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING (public.user_has_permission(tenant_id, %L)) WITH CHECK (public.user_has_permission(tenant_id, %L))', t || '_manage_update', t, 'connectors.manage', 'connectors.manage');
    EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING (public.user_has_permission(tenant_id, %L))', t || '_manage_delete', t, 'connectors.manage');
  END LOOP;
END $$;

-- ---------------------------------------------------------------- connector_runs.tenant_id
ALTER TABLE public.connector_runs ADD COLUMN IF NOT EXISTS tenant_id uuid REFERENCES public.tenants(id) ON DELETE CASCADE;
UPDATE public.connector_runs r SET tenant_id = c.tenant_id FROM public.connectors c
 WHERE c.id = r.connector_id AND r.tenant_id IS DISTINCT FROM c.tenant_id;
CREATE OR REPLACE FUNCTION public.connector_runs_set_tenant()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  SELECT tenant_id INTO NEW.tenant_id FROM public.connectors WHERE id = NEW.connector_id;
  IF NEW.tenant_id IS NULL THEN RAISE EXCEPTION 'connector_runs: unknown connector %', NEW.connector_id; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_connector_runs_set_tenant ON public.connector_runs;
CREATE TRIGGER trg_connector_runs_set_tenant BEFORE INSERT OR UPDATE OF connector_id ON public.connector_runs
  FOR EACH ROW EXECUTE FUNCTION public.connector_runs_set_tenant();
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.connector_runs WHERE tenant_id IS NULL) THEN
    ALTER TABLE public.connector_runs ALTER COLUMN tenant_id SET NOT NULL;
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_connector_runs_tenant ON public.connector_runs (tenant_id, started_at DESC);

DO $$ DECLARE p record; BEGIN
  FOR p IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'connector_runs' LOOP
    EXECUTE format('DROP POLICY %I ON public.connector_runs', p.policyname);
  END LOOP;
END $$;
ALTER TABLE public.connector_runs ENABLE ROW LEVEL SECURITY;
CREATE POLICY connector_runs_member_read ON public.connector_runs FOR SELECT TO authenticated
  USING (tenant_id IN (SELECT public.user_tenant_ids()));
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON public.connector_runs FROM authenticated';
    EXECUTE 'GRANT SELECT ON public.connector_runs TO authenticated';
  END IF;
END $$;

-- ---------------------------------------------------------------- service-role helpers for the edge function
-- Take pending plaintext secrets for sealing (the inbox rows are deleted in the same call).
CREATE OR REPLACE FUNCTION public.connector_take_secret_inbox(p_limit int DEFAULT 200)
RETURNS TABLE (connector_id uuid, tenant_id uuid, key_path text, value jsonb)
LANGUAGE sql SECURITY DEFINER SET search_path = public, connector_private AS $$
  DELETE FROM connector_private.secret_inbox i
   WHERE i.id IN (SELECT id FROM connector_private.secret_inbox ORDER BY id LIMIT GREATEST(1, LEAST(p_limit, 1000)))
  RETURNING i.connector_id, i.tenant_id, i.key_path, i.value;
$$;
-- Store a sealed value + hint (and reflect the hint on the connector row).
CREATE OR REPLACE FUNCTION public.connector_store_sealed(p_connector uuid, p_key text, p_sealed text, p_hint text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE t uuid;
BEGIN
  SELECT tenant_id INTO t FROM public.connectors WHERE id = p_connector;
  IF t IS NULL THEN RAISE EXCEPTION 'unknown connector'; END IF;
  INSERT INTO public.connector_secrets (connector_id, tenant_id, key_path, sealed, hint)
  VALUES (p_connector, t, p_key, p_sealed, COALESCE(NULLIF(p_hint, ''), 'set'))
  ON CONFLICT (connector_id, key_path) DO UPDATE SET sealed = EXCLUDED.sealed, hint = EXCLUDED.hint, updated_at = now();
  UPDATE public.connectors SET secret_hints = secret_hints || jsonb_build_object(p_key, COALESCE(NULLIF(p_hint, ''), 'set'))
   WHERE id = p_connector;
END $$;
REVOKE ALL ON FUNCTION public.connector_take_secret_inbox(int) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.connector_store_sealed(uuid, text, text, text) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.connector_take_secret_inbox(int) FROM anon';
    EXECUTE 'REVOKE ALL ON FUNCTION public.connector_store_sealed(uuid, text, text, text) FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.connector_take_secret_inbox(int) FROM authenticated';
    EXECUTE 'REVOKE ALL ON FUNCTION public.connector_store_sealed(uuid, text, text, text) FROM authenticated';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.connector_take_secret_inbox(int) TO service_role';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.connector_store_sealed(uuid, text, text, text) TO service_role';
  END IF;
END $$;
