-- =============================================================================
-- MARBEE — 130 · RTM engine: configuration (D-045, spec docs/cpo/specs/2026-12-rtm-engine.md §6.1)
--
-- Source systems + their API keys, the event registry, delivery templates with immutable versions and
-- maker–checker approval, event → template mappings, and an audit log of every configuration change.
--
-- Security model
--   * Every table has tenant_id and RLS. Members may SELECT their workspace's configuration (RLS policy),
--     EXCEPT API keys (no grant at all — listed through an RPC that never returns the hash).
--   * No INSERT/UPDATE/DELETE grants for authenticated: all writes go through permission-checked RPCs (sql/133).
--   * API keys are stored as SHA-256 hex of a ≥ 238-bit random secret; the raw key is shown once.
--
-- Additive only (the sql/51 rtm_* tables are untouched). Re-runnable. Run after 01–98.
-- Rollback (drops only what this script adds; run 134 → 130 rollbacks in reverse order):
--   DROP TABLE IF EXISTS public.rtm_audit_log, public.rtm_event_mappings, public.rtm_template_versions,
--     public.rtm_delivery_templates, public.rtm_event_types, public.rtm_source_keys, public.rtm_sources CASCADE;
--   DROP FUNCTION IF EXISTS public.rtm_template_versions_guard(), public._rtm_audit(UUID, TEXT, TEXT, UUID, JSONB);
-- =============================================================================

-- ---- 1. Source systems ------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.rtm_sources (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment     TEXT NOT NULL DEFAULT 'production' CHECK (environment IN ('production', 'staging', 'development')),
  code            TEXT NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_]{1,63}$'),
  name            TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  description     TEXT CHECK (description IS NULL OR length(description) <= 1000),
  status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  allowed_events  TEXT[],                       -- NULL = every registered event
  rate_per_second INT NOT NULL DEFAULT 50 CHECK (rate_per_second BETWEEN 1 AND 2000),
  daily_limit     INT NOT NULL DEFAULT 1000000 CHECK (daily_limit BETWEEN 1 AND 50000000),
  created_by      UUID,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, environment, code)
);

CREATE TABLE IF NOT EXISTS public.rtm_source_keys (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment  TEXT NOT NULL,
  source_id    UUID NOT NULL REFERENCES public.rtm_sources(id) ON DELETE CASCADE,
  label        TEXT NOT NULL DEFAULT 'Key' CHECK (length(label) BETWEEN 1 AND 80),
  key_prefix   TEXT NOT NULL,                   -- e.g. mrb_live_a1B2c3 (safe to show)
  key_hash     TEXT NOT NULL UNIQUE CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  created_by   UUID,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_used_at TIMESTAMPTZ,
  expires_at   TIMESTAMPTZ,
  revoked_at   TIMESTAMPTZ,
  revoked_by   UUID
);
CREATE INDEX IF NOT EXISTS idx_rtm_source_keys_source ON public.rtm_source_keys (source_id);
CREATE INDEX IF NOT EXISTS idx_rtm_source_keys_tenant ON public.rtm_source_keys (tenant_id);

-- ---- 2. Event registry ------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.rtm_event_types (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment        TEXT NOT NULL DEFAULT 'production' CHECK (environment IN ('production', 'staging', 'development')),
  event_name         TEXT NOT NULL CHECK (event_name ~ '^[A-Z][A-Z0-9_]{2,63}$'),
  display_name       TEXT NOT NULL CHECK (length(btrim(display_name)) BETWEEN 1 AND 120),
  description        TEXT CHECK (description IS NULL OR length(description) <= 2000),
  category           TEXT NOT NULL DEFAULT 'general' CHECK (category ~ '^[a-z][a-z0-9_]{1,39}$'),
  -- [{ "path": "booking.pnr", "type": "string", "required": true, "pii": false, "description": "", "example": "PNR1" }]
  payload_schema     JSONB NOT NULL DEFAULT '[]'::JSONB CHECK (jsonb_typeof(payload_schema) = 'array'),
  supported_channels TEXT[] NOT NULL DEFAULT ARRAY['web_push'],
  status             TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_by         UUID,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by         UUID,
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, environment, event_name)
);

-- ---- 3. Delivery templates + immutable versions -----------------------------------------------
CREATE TABLE IF NOT EXISTS public.rtm_delivery_templates (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment         TEXT NOT NULL DEFAULT 'production' CHECK (environment IN ('production', 'staging', 'development')),
  name                TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  description         TEXT CHECK (description IS NULL OR length(description) <= 2000),
  channel             TEXT NOT NULL CHECK (channel IN ('web_push', 'email', 'sms', 'whatsapp', 'rcs', 'app_push')),
  category            TEXT NOT NULL DEFAULT 'transactional' CHECK (category IN ('transactional', 'marketing')),
  status              TEXT NOT NULL DEFAULT 'inactive' CHECK (status IN ('active', 'inactive')),
  approved_version_id UUID,
  latest_version      INT NOT NULL DEFAULT 0,
  created_by          UUID,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_rtm_templates_name
  ON public.rtm_delivery_templates (tenant_id, environment, lower(name));

CREATE TABLE IF NOT EXISTS public.rtm_template_versions (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  template_id     UUID NOT NULL REFERENCES public.rtm_delivery_templates(id) ON DELETE CASCADE,
  version         INT NOT NULL CHECK (version >= 1),
  content         JSONB NOT NULL CHECK (jsonb_typeof(content) = 'object' AND length(content::text) <= 65536),
  -- { "timezone": "Asia/Kolkata", "locale": "en-IN", "enrich_profile": true,
  --   "recipient_limit": { "max": 5, "window_seconds": 3600 } }
  settings        JSONB NOT NULL DEFAULT '{}'::JSONB CHECK (jsonb_typeof(settings) = 'object'),
  -- [{ "path": "customerName", "required": true, "fields": ["title"] }]  (computed by the editor; informational)
  variables       JSONB NOT NULL DEFAULT '[]'::JSONB CHECK (jsonb_typeof(variables) = 'array'),
  approval_status TEXT NOT NULL DEFAULT 'draft'
                  CHECK (approval_status IN ('draft', 'pending', 'approved', 'rejected', 'superseded')),
  change_note     TEXT CHECK (change_note IS NULL OR length(change_note) <= 500),
  created_by      UUID,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  submitted_by    UUID,
  submitted_at    TIMESTAMPTZ,
  reviewed_by     UUID,
  reviewed_at     TIMESTAMPTZ,
  review_note     TEXT CHECK (review_note IS NULL OR length(review_note) <= 500),
  UNIQUE (template_id, version)
);
CREATE INDEX IF NOT EXISTS idx_rtm_template_versions_tenant ON public.rtm_template_versions (tenant_id, approval_status);

DO $$ BEGIN
  ALTER TABLE public.rtm_delivery_templates
    ADD CONSTRAINT rtm_delivery_templates_approved_fk
    FOREIGN KEY (approved_version_id) REFERENCES public.rtm_template_versions(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- A version is editable only while it is a draft. Approval facts can only move forward.
CREATE OR REPLACE FUNCTION public.rtm_template_versions_guard()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.template_id <> OLD.template_id OR NEW.tenant_id <> OLD.tenant_id OR NEW.version <> OLD.version THEN
      RAISE EXCEPTION 'Template version identity cannot change' USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.approval_status <> 'draft'
       AND (NEW.content IS DISTINCT FROM OLD.content OR NEW.settings IS DISTINCT FROM OLD.settings) THEN
      RAISE EXCEPTION 'A submitted template version cannot be edited; create a new version'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.rtm_template_versions_guard() FROM PUBLIC;
DROP TRIGGER IF EXISTS rtm_template_versions_guard ON public.rtm_template_versions;
CREATE TRIGGER rtm_template_versions_guard BEFORE UPDATE ON public.rtm_template_versions
  FOR EACH ROW EXECUTE FUNCTION public.rtm_template_versions_guard();

-- ---- 4. Event → template mappings --------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.rtm_event_mappings (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment   TEXT NOT NULL,
  event_type_id UUID NOT NULL REFERENCES public.rtm_event_types(id) ON DELETE CASCADE,
  template_id   UUID NOT NULL REFERENCES public.rtm_delivery_templates(id) ON DELETE CASCADE,
  priority      INT NOT NULL DEFAULT 100 CHECK (priority BETWEEN 0 AND 10000),
  -- { "match": "all"|"any", "rules": [{ "path": "origin", "op": "eq", "value": "DEL" }] }  NULL = always
  condition     JSONB CHECK (condition IS NULL OR jsonb_typeof(condition) = 'object'),
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_by    UUID,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (event_type_id, template_id)
);
CREATE INDEX IF NOT EXISTS idx_rtm_event_mappings_template ON public.rtm_event_mappings (template_id);
CREATE INDEX IF NOT EXISTS idx_rtm_event_mappings_tenant ON public.rtm_event_mappings (tenant_id);

-- ---- 5. Audit log ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.rtm_audit_log (
  id        BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  actor     UUID,
  action    TEXT NOT NULL,
  entity    TEXT NOT NULL,
  entity_id UUID,
  detail    JSONB NOT NULL DEFAULT '{}'::JSONB,
  at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_rtm_audit_tenant ON public.rtm_audit_log (tenant_id, at DESC);

CREATE OR REPLACE FUNCTION public._rtm_audit(p_tenant_id UUID, p_action TEXT, p_entity TEXT, p_entity_id UUID, p_detail JSONB DEFAULT '{}'::JSONB)
RETURNS VOID LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO public.rtm_audit_log (tenant_id, actor, action, entity, entity_id, detail)
  VALUES (p_tenant_id, auth.uid(), p_action, p_entity, p_entity_id, coalesce(p_detail, '{}'::JSONB));
$$;
REVOKE ALL ON FUNCTION public._rtm_audit(UUID, TEXT, TEXT, UUID, JSONB) FROM PUBLIC;
DO $$ BEGIN EXECUTE 'REVOKE ALL ON FUNCTION public._rtm_audit(UUID, TEXT, TEXT, UUID, JSONB) FROM anon, authenticated';
EXCEPTION WHEN undefined_object THEN NULL; END $$;

-- ---- 6. updated_at -----------------------------------------------------------------------------
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['rtm_sources', 'rtm_event_types', 'rtm_delivery_templates', 'rtm_event_mappings'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', t || '_updated_at', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.set_updated_at()', t || '_updated_at', t);
  END LOOP;
END $$;

-- ---- 7. RLS + grants ---------------------------------------------------------------------------
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['rtm_sources', 'rtm_source_keys', 'rtm_event_types', 'rtm_delivery_templates',
                           'rtm_template_versions', 'rtm_event_mappings', 'rtm_audit_log'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_member_read', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (tenant_id IN (SELECT public.user_tenant_ids()))', t || '_member_read', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC', t);
    BEGIN
      EXECUTE format('REVOKE ALL ON public.%I FROM anon, authenticated', t);
    EXCEPTION WHEN undefined_object THEN NULL; END;
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
  END LOOP;
  -- Members may read configuration directly (RLS-scoped). Never keys or the audit log (RPCs only).
  BEGIN
    GRANT SELECT ON public.rtm_sources, public.rtm_event_types, public.rtm_delivery_templates,
                    public.rtm_template_versions, public.rtm_event_mappings TO authenticated;
  EXCEPTION WHEN undefined_object THEN NULL; END;
END $$;
