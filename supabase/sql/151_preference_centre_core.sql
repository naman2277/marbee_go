-- =============================================================================
-- MARBEE — 151 · Preference centre core (D-056, phase 1). Run after 150. Re-runnable, additive.
--
--   * information_services: purpose (marketing / transactional) + versioned consent text
--   * consent_ledger: append-only record of every opt-in / opt-out (service history mirrored + back-filled)
--   * suppressions: address-level "never message" list (email / phone / domain / token), legal entries locked
--   * suppression_rules: tenant rules stored as data (recent bounce, frequency cap, domain block, profile conditions)
--   * eligibility_check_internal / eligibility_check: THE one eligibility decision, fixed precedence:
--       1 suppressed (legal opt-out or list) / profile inactive / hard opt-out exclusion  → blocks every purpose
--       2 no usable address on the channel                                                → blocks every purpose
--       3 marketing only: other exclusions, channel consent, service subscription
--       4 tenant rules in order (marketing-only unless the rule says "all")
--   * Subscriptions' Reachable counts (150) now use it; campaign delivery prep runs it in SHADOW mode
--     (records what it would exclude) until tenants.settings->>'eligibility_v2' = 'enforce'.
-- Rollback at the bottom.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Services: purpose + consent text version
-- ---------------------------------------------------------------------------
ALTER TABLE public.information_services ADD COLUMN IF NOT EXISTS purpose TEXT NOT NULL DEFAULT 'marketing';
ALTER TABLE public.information_services ADD COLUMN IF NOT EXISTS consent_text TEXT;
ALTER TABLE public.information_services ADD COLUMN IF NOT EXISTS consent_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE public.information_services DROP CONSTRAINT IF EXISTS information_services_purpose_check;
ALTER TABLE public.information_services ADD CONSTRAINT information_services_purpose_check CHECK (purpose IN ('marketing', 'transactional'));
ALTER TABLE public.information_services DROP CONSTRAINT IF EXISTS information_services_channel_check;
ALTER TABLE public.information_services ADD CONSTRAINT information_services_channel_check
  CHECK (channel IN ('email', 'sms', 'web_push', 'whatsapp', 'rcs', 'mobile_app'));
GRANT UPDATE (purpose, consent_text) ON public.information_services TO authenticated;

CREATE OR REPLACE FUNCTION public.information_services_consent_version()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.consent_text IS DISTINCT FROM OLD.consent_text THEN
    NEW.consent_version := OLD.consent_version + 1;
  ELSE
    NEW.consent_version := OLD.consent_version;   -- never set by hand
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS information_services_consent_version ON public.information_services;
CREATE TRIGGER information_services_consent_version BEFORE UPDATE ON public.information_services
  FOR EACH ROW EXECUTE FUNCTION public.information_services_consent_version();

-- ---------------------------------------------------------------------------
-- Address normalisation (one place)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.pref__norm(p_type TEXT, p_value TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN p_value IS NULL THEN NULL
    WHEN p_type = 'email' THEN CASE WHEN lower(btrim(p_value)) ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' AND length(p_value) <= 254 THEN lower(btrim(p_value)) END
    WHEN p_type = 'phone' THEN CASE WHEN length(regexp_replace(p_value, '\D', '', 'g')) BETWEEN 7 AND 15
                                    THEN right(regexp_replace(p_value, '\D', '', 'g'), 10) END
    WHEN p_type = 'domain' THEN CASE WHEN lower(regexp_replace(btrim(p_value), '^(@|www\.)', '')) ~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$'
                                     THEN lower(regexp_replace(btrim(p_value), '^(@|www\.)', '')) END
    WHEN p_type = 'token' THEN NULLIF(left(btrim(p_value), 4096), '')
  END
$$;

CREATE OR REPLACE FUNCTION public.pref__mask(p_type TEXT, p_value TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN p_value IS NULL THEN NULL
    WHEN p_type = 'email' THEN left(p_value, 1) || '***@' || split_part(p_value, '@', 2)
    WHEN p_type = 'phone' THEN '******' || right(p_value, 4)
    WHEN p_type = 'token' THEN left(p_value, 8) || '…'
    ELSE p_value END
$$;

-- ---------------------------------------------------------------------------
-- Consent ledger (append-only)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.consent_ledger (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment TEXT NOT NULL DEFAULT 'production',
  customer_id UUID REFERENCES public.customers(id) ON DELETE SET NULL,
  contact_type TEXT CHECK (contact_type IS NULL OR contact_type IN ('email', 'phone', 'domain', 'token')),
  contact_masked TEXT,
  contact_hash TEXT,
  service_id UUID REFERENCES public.information_services(id) ON DELETE SET NULL,
  channel TEXT,
  action TEXT NOT NULL CHECK (action IN ('subscribe', 'resubscribe', 'unsubscribe', 'confirm', 'expire', 'opt_out', 'opt_in')),
  purpose TEXT CHECK (purpose IS NULL OR purpose IN ('marketing', 'transactional')),
  source TEXT NOT NULL,
  source_id TEXT,
  consent_version INTEGER,
  ip_hash TEXT,
  user_agent TEXT,
  actor_id UUID,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_consent_ledger_customer ON public.consent_ledger (customer_id, created_at DESC) WHERE customer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_consent_ledger_tenant ON public.consent_ledger (tenant_id, environment, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_consent_ledger_service_event ON public.consent_ledger ((metadata ->> 'service_event_id'))
  WHERE metadata ? 'service_event_id';

ALTER TABLE public.consent_ledger ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS consent_ledger_read ON public.consent_ledger;
CREATE POLICY consent_ledger_read ON public.consent_ledger FOR SELECT
  USING (public.user_has_permission(tenant_id, 'customers.read'));
REVOKE ALL ON public.consent_ledger FROM anon;
REVOKE ALL ON public.consent_ledger FROM authenticated;
GRANT SELECT ON public.consent_ledger TO authenticated;

-- Append-only, even for the owner. Allowed: FK clean-up when a customer / service is deleted (SET NULL) and
-- rows going with their deleted workspace.
CREATE OR REPLACE FUNCTION public.consent_ledger_append_only()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM public.tenants WHERE id = OLD.tenant_id) THEN RETURN OLD; END IF;
  ELSIF (to_jsonb(NEW) - 'customer_id' - 'service_id') = (to_jsonb(OLD) - 'customer_id' - 'service_id')
        AND (NEW.customer_id IS NULL OR NEW.customer_id = OLD.customer_id)
        AND (NEW.service_id IS NULL OR NEW.service_id = OLD.service_id) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'The consent ledger is append-only';
END $$;
DROP TRIGGER IF EXISTS consent_ledger_append_only ON public.consent_ledger;
CREATE TRIGGER consent_ledger_append_only BEFORE UPDATE OR DELETE ON public.consent_ledger
  FOR EACH ROW EXECUTE FUNCTION public.consent_ledger_append_only();

-- Every service event (150's server functions) lands in the ledger with the service's purpose + consent version.
CREATE OR REPLACE FUNCTION public.consent_ledger_from_service_event()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO public.consent_ledger (tenant_id, environment, customer_id, service_id, channel, action, purpose, source,
    source_id, consent_version, actor_id, metadata, created_at)
  SELECT NEW.tenant_id, NEW.environment, NEW.customer_id, NEW.service_id, s.channel, NEW.event_type, s.purpose, NEW.source,
         NEW.subscription_id::text, s.consent_version, NEW.actor_id,
         jsonb_build_object('service_event_id', NEW.id::text), NEW.created_at
    FROM public.information_services s WHERE s.id = NEW.service_id
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS consent_ledger_from_service_event ON public.service_subscription_events;
CREATE TRIGGER consent_ledger_from_service_event AFTER INSERT ON public.service_subscription_events
  FOR EACH ROW EXECUTE FUNCTION public.consent_ledger_from_service_event();

-- Back-fill history written before this script (idempotent).
INSERT INTO public.consent_ledger (tenant_id, environment, customer_id, service_id, channel, action, purpose, source,
  source_id, consent_version, actor_id, metadata, created_at)
SELECT e.tenant_id, e.environment, e.customer_id, e.service_id, s.channel, e.event_type, s.purpose, e.source,
       e.subscription_id::text, NULL, e.actor_id, jsonb_build_object('service_event_id', e.id::text, 'backfilled', true), e.created_at
  FROM public.service_subscription_events e JOIN public.information_services s ON s.id = e.service_id
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------
-- Suppressions (current state, one row per address)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.suppressions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment TEXT NOT NULL DEFAULT 'production',
  channel TEXT NOT NULL CHECK (channel IN ('email', 'sms', 'whatsapp', 'rcs', 'web_push', '*')),
  address_type TEXT NOT NULL CHECK (address_type IN ('email', 'phone', 'domain', 'token')),
  address_norm TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('unsubscribe', 'hard_bounce', 'complaint', 'invalid_token', 'provider_opt_out',
                                         'inbound_stop', 'manual', 'import', 'dnd')),
  legal BOOLEAN NOT NULL DEFAULT FALSE,
  source TEXT NOT NULL DEFAULT 'manual',
  provider TEXT,
  customer_id UUID REFERENCES public.customers(id) ON DELETE SET NULL,
  note TEXT CHECK (note IS NULL OR length(note) <= 500),
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ,
  UNIQUE (tenant_id, environment, channel, address_type, address_norm)
);
CREATE INDEX IF NOT EXISTS idx_suppressions_lookup ON public.suppressions (tenant_id, environment, address_type, address_norm);
CREATE INDEX IF NOT EXISTS idx_suppressions_recent ON public.suppressions (tenant_id, environment, created_at DESC);
ALTER TABLE public.suppressions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS suppressions_read ON public.suppressions;
CREATE POLICY suppressions_read ON public.suppressions FOR SELECT
  USING (public.user_has_permission(tenant_id, 'customers.read'));
REVOKE ALL ON public.suppressions FROM anon;
REVOKE ALL ON public.suppressions FROM authenticated;
GRANT SELECT ON public.suppressions TO authenticated;

-- ---------------------------------------------------------------------------
-- Suppression rules (data, not code)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.suppression_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment TEXT NOT NULL DEFAULT 'production',
  name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  kind TEXT NOT NULL CHECK (kind IN ('recent_bounce', 'frequency_cap', 'domain_block', 'field_equals', 'profile_condition')),
  params JSONB NOT NULL DEFAULT '{}'::jsonb,
  applies_to TEXT NOT NULL DEFAULT 'marketing' CHECK (applies_to IN ('marketing', 'all')),
  channels TEXT[] NOT NULL DEFAULT '{}',
  position INTEGER NOT NULL DEFAULT 0,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_suppression_rules_tenant ON public.suppression_rules (tenant_id, environment, position);
-- Re-runs on a table created by an earlier draft pick up the profile_condition kind.
ALTER TABLE public.suppression_rules DROP CONSTRAINT IF EXISTS suppression_rules_kind_check;
ALTER TABLE public.suppression_rules ADD CONSTRAINT suppression_rules_kind_check
  CHECK (kind IN ('recent_bounce', 'frequency_cap', 'domain_block', 'field_equals', 'profile_condition'));
ALTER TABLE public.suppression_rules ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS suppression_rules_read ON public.suppression_rules;
CREATE POLICY suppression_rules_read ON public.suppression_rules FOR SELECT
  USING (public.user_has_permission(tenant_id, 'customers.read'));
REVOKE ALL ON public.suppression_rules FROM anon;
REVOKE ALL ON public.suppression_rules FROM authenticated;
GRANT SELECT ON public.suppression_rules TO authenticated;

INSERT INTO public.permissions (slug, name, description, category)
VALUES ('suppressions.export', 'Export suppressions', 'Download the full suppression list with contact details', 'customers')
ON CONFLICT (slug) DO NOTHING;

-- Customer delivery log: why the one check excluded someone (and, in shadow mode, would have).
ALTER TABLE public.customer_delivery_log ADD COLUMN IF NOT EXISTS reason_code TEXT;
ALTER TABLE public.customer_delivery_log ADD COLUMN IF NOT EXISTS shadow_reason_code TEXT;

-- ---------------------------------------------------------------------------
-- THE eligibility check
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.eligibility_reason_label(p_code TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_code
    WHEN 'profile_inactive' THEN 'Profile deleted, merged or inactive'
    WHEN 'opted_out' THEN 'Opted out'
    WHEN 'unsubscribe' THEN 'Unsubscribed (address)'
    WHEN 'hard_bounce' THEN 'Hard bounce'
    WHEN 'complaint' THEN 'Spam complaint'
    WHEN 'invalid_token' THEN 'Invalid or expired token'
    WHEN 'provider_opt_out' THEN 'Opted out at the provider'
    WHEN 'inbound_stop' THEN 'Replied STOP'
    WHEN 'manual' THEN 'On suppression list'
    WHEN 'import' THEN 'On imported suppression list'
    WHEN 'dnd' THEN 'Do-not-disturb registry'
    WHEN 'no_contact' THEN 'No usable address on this channel'
    WHEN 'excluded' THEN 'On exclusion list'
    WHEN 'no_consent' THEN 'No consent for this channel'
    WHEN 'not_subscribed' THEN 'Not subscribed to this service'
    WHEN 'rule' THEN 'Suppression rule'
    ELSE p_code END
$$;

-- ---------------------------------------------------------------------------
-- Profile-condition rules. Any profile column can be tested except the internal keys; custom fields
-- published on the profile schema are real customers columns, so they appear automatically.
-- pref__field_kind: the column's value family (text / number / date / datetime / boolean / json), NULL if not allowed.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.pref__field_kind(p_field TEXT)
RETURNS TEXT LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT CASE
           WHEN t LIKE '%[]' THEN 'text'
           WHEN t IN ('smallint', 'integer', 'bigint', 'real', 'double precision') OR t LIKE 'numeric%' THEN 'number'
           WHEN t = 'date' THEN 'date'
           WHEN t LIKE 'timestamp%' THEN 'datetime'
           WHEN t = 'boolean' THEN 'boolean'
           WHEN t IN ('json', 'jsonb') THEN 'json'
           ELSE 'text' END
    FROM (SELECT format_type(a.atttypid, a.atttypmod) AS t
            FROM pg_attribute a
           WHERE a.attrelid = 'public.customers'::regclass AND a.attname = p_field
             AND a.attnum > 0 AND NOT a.attisdropped
             AND p_field NOT IN ('id', 'tenant_id', 'environment')) x;
$$;

-- Fields the rule editor offers (members only; column names are not tenant data).
CREATE OR REPLACE FUNCTION public.suppression_rule_fields()
RETURNS TABLE (field TEXT, kind TEXT) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT a.attname::text, public.pref__field_kind(a.attname::text)
    FROM pg_attribute a
   WHERE auth.uid() IS NOT NULL AND a.attrelid = 'public.customers'::regclass AND a.attnum > 0 AND NOT a.attisdropped
     AND a.attname NOT IN ('id', 'tenant_id', 'environment')
   ORDER BY a.attnum;
$$;

-- Builds the SQL test for a field_equals / profile_condition rule, against alias c (customers) and $3 (check time).
-- NULL when the params are invalid: save refuses, the check skips the rule. The field must be a real allowed
-- column and goes through %I; every value is cast-checked here and goes through %L, so params cannot inject SQL.
-- profile_condition params: { match: all|any, conditions: [{ field, op, value?, value2?, values? }] } (1–10).
CREATE OR REPLACE FUNCTION public.pref__rule_predicate(p_kind TEXT, p_params JSONB)
RETURNS TEXT LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE
  v_conds JSONB; v_match TEXT; c JSONB; v_field TEXT; v_op TEXT; v_kind TEXT; v_col TEXT; v_txt TEXT;
  v_val TEXT; v_val2 TEXT; v_vals TEXT[]; v_empty TEXT; v_p TEXT; v_parts TEXT[] := '{}'; v_n INT;
BEGIN
  IF p_kind = 'field_equals' THEN
    v_conds := jsonb_build_array(jsonb_build_object('field', p_params ->> 'field', 'op', 'equals', 'value', p_params ->> 'value'));
    v_match := 'all';
  ELSIF p_kind = 'profile_condition' THEN
    v_conds := p_params -> 'conditions'; v_match := COALESCE(p_params ->> 'match', 'all');
  ELSE
    RETURN NULL;
  END IF;
  IF jsonb_typeof(v_conds) IS DISTINCT FROM 'array' OR jsonb_array_length(v_conds) NOT BETWEEN 1 AND 10
     OR v_match NOT IN ('all', 'any') THEN
    RETURN NULL;
  END IF;
  FOR c IN SELECT x FROM jsonb_array_elements(v_conds) x LOOP
    IF jsonb_typeof(c) IS DISTINCT FROM 'object' THEN RETURN NULL; END IF;
    v_field := c ->> 'field'; v_op := c ->> 'op';
    v_kind := public.pref__field_kind(v_field);
    IF v_kind IS NULL OR v_op IS NULL THEN RETURN NULL; END IF;
    v_col := format('c.%I', v_field);
    v_txt := format('lower(btrim(%s::text))', v_col);
    v_val := NULLIF(btrim(c ->> 'value'), ''); v_val2 := NULLIF(btrim(c ->> 'value2'), '');
    v_vals := NULL;
    IF jsonb_typeof(c -> 'values') = 'array' THEN
      SELECT array_agg(DISTINCT lower(btrim(x))) INTO v_vals FROM jsonb_array_elements_text(c -> 'values') x WHERE btrim(x) <> '';
      IF v_vals IS NULL OR cardinality(v_vals) > 500 OR EXISTS (SELECT 1 FROM unnest(v_vals) x WHERE length(x) > 500) THEN RETURN NULL; END IF;
    END IF;
    IF length(v_val) > 500 OR length(v_val2) > 500 THEN RETURN NULL; END IF;
    v_empty := CASE v_kind
      WHEN 'text' THEN format('(%s IS NULL OR btrim(%s::text) = '''')', v_col, v_col)
      WHEN 'json' THEN format('(%s IS NULL OR %s::text IN (''{}'', ''[]'', ''null'', ''""''))', v_col, v_col)
      ELSE format('(%s IS NULL)', v_col) END;
    v_p := NULL;
    IF v_op = 'is_empty' THEN v_p := v_empty;
    ELSIF v_op = 'not_empty' THEN v_p := format('NOT %s', v_empty);
    ELSIF v_kind IN ('text', 'json') THEN
      v_p := CASE
        WHEN v_op IN ('in', 'not_in') AND v_vals IS NULL THEN NULL
        WHEN v_op = 'in' THEN format('%s = ANY(%L::text[])', v_txt, v_vals)
        WHEN v_op = 'not_in' THEN format('NOT COALESCE(%s = ANY(%L::text[]), FALSE)', v_txt, v_vals)
        WHEN v_val IS NULL THEN NULL
        WHEN v_op = 'equals' THEN format('%s = %L', v_txt, lower(v_val))
        WHEN v_op = 'not_equals' THEN format('%s IS DISTINCT FROM %L', v_txt, lower(v_val))
        WHEN v_op = 'contains' THEN format('strpos(%s, %L) > 0', v_txt, lower(v_val))
        WHEN v_op = 'not_contains' THEN format('NOT COALESCE(strpos(%s, %L) > 0, FALSE)', v_txt, lower(v_val))
        WHEN v_op = 'starts_with' THEN format('left(%s, %s) = %L', v_txt, length(v_val), lower(v_val))
        WHEN v_op = 'ends_with' THEN format('right(%s, %s) = %L', v_txt, length(v_val), lower(v_val))
        ELSE NULL END;
    ELSIF v_kind = 'number' THEN
      IF v_op IN ('in', 'not_in') THEN
        IF v_vals IS NULL THEN RETURN NULL; END IF;
        PERFORM v_vals::numeric[];
        v_p := format(CASE v_op WHEN 'in' THEN '%s::numeric = ANY(%L::numeric[])' ELSE 'NOT COALESCE(%s::numeric = ANY(%L::numeric[]), FALSE)' END, v_col, v_vals);
      ELSIF v_val IS NOT NULL THEN
        PERFORM v_val::numeric;
        v_p := CASE v_op
          WHEN 'equals' THEN format('%s::numeric = %L::numeric', v_col, v_val)
          WHEN 'not_equals' THEN format('%s::numeric IS DISTINCT FROM %L::numeric', v_col, v_val)
          WHEN 'gt' THEN format('%s::numeric > %L::numeric', v_col, v_val)
          WHEN 'gte' THEN format('%s::numeric >= %L::numeric', v_col, v_val)
          WHEN 'lt' THEN format('%s::numeric < %L::numeric', v_col, v_val)
          WHEN 'lte' THEN format('%s::numeric <= %L::numeric', v_col, v_val)
          WHEN 'between' THEN CASE WHEN v_val2 IS NOT NULL AND v_val::numeric <= v_val2::numeric
            THEN format('%s::numeric BETWEEN %L::numeric AND %L::numeric', v_col, v_val, v_val2) END
          ELSE NULL END;
      END IF;
    ELSIF v_kind IN ('date', 'datetime') THEN
      IF v_op IN ('within_last_days', 'more_than_days_ago', 'within_next_days') THEN
        v_n := v_val::int;
        IF v_n IS NULL OR v_n NOT BETWEEN 1 AND 36500 THEN RETURN NULL; END IF;
        v_p := CASE
          WHEN v_kind = 'date' AND v_op = 'within_last_days' THEN format('%s BETWEEN $3::date - %s AND $3::date', v_col, v_n)
          WHEN v_kind = 'date' AND v_op = 'within_next_days' THEN format('%s BETWEEN $3::date AND $3::date + %s', v_col, v_n)
          WHEN v_kind = 'date' THEN format('%s < $3::date - %s', v_col, v_n)
          WHEN v_op = 'within_last_days' THEN format('%s::timestamptz BETWEEN $3 - make_interval(days => %s) AND $3', v_col, v_n)
          WHEN v_op = 'within_next_days' THEN format('%s::timestamptz BETWEEN $3 AND $3 + make_interval(days => %s)', v_col, v_n)
          ELSE format('%s::timestamptz < $3 - make_interval(days => %s)', v_col, v_n) END;
      ELSIF v_val IS NOT NULL THEN
        PERFORM v_val::date;
        v_p := CASE v_op
          WHEN 'equals' THEN format('%s::date = %L::date', v_col, v_val)
          WHEN 'not_equals' THEN format('%s::date IS DISTINCT FROM %L::date', v_col, v_val)
          WHEN 'before' THEN format('%s::date < %L::date', v_col, v_val)
          WHEN 'after' THEN format('%s::date > %L::date', v_col, v_val)
          WHEN 'between' THEN CASE WHEN v_val2 IS NOT NULL AND v_val::date <= v_val2::date
            THEN format('%s::date BETWEEN %L::date AND %L::date', v_col, v_val, v_val2) END
          ELSE NULL END;
      END IF;
    ELSIF v_kind = 'boolean' THEN
      v_p := CASE v_op WHEN 'is_true' THEN format('%s IS TRUE', v_col) WHEN 'is_false' THEN format('%s IS FALSE', v_col) ELSE NULL END;
    END IF;
    IF v_p IS NULL THEN RETURN NULL; END IF;
    v_parts := v_parts || ('(' || v_p || ')');
  END LOOP;
  RETURN '(' || array_to_string(v_parts, CASE v_match WHEN 'all' THEN ' AND ' ELSE ' OR ' END) || ')';
EXCEPTION WHEN data_exception THEN
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.eligibility_check_internal(
  p_tenant_id UUID, p_environment TEXT, p_channel TEXT, p_purpose TEXT, p_service_id UUID,
  p_customer_ids UUID[], p_at TIMESTAMPTZ DEFAULT NULL)
RETURNS TABLE (customer_id UUID, eligible BOOLEAN, reason_code TEXT, layer TEXT, rule_id UUID, detail TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_at TIMESTAMPTZ := COALESCE(p_at, now());
  v_today DATE := (COALESCE(p_at, now()))::date;
  r public.suppression_rules;
  v_n INT; v_days INT; v_field TEXT; v_domains TEXT[]; v_pred TEXT;
BEGIN
  IF p_tenant_id IS NULL OR p_environment NOT IN ('production', 'staging', 'development') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Tenant and environment are required';
  END IF;
  IF p_channel NOT IN ('email', 'sms', 'whatsapp', 'rcs', 'web_push') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Channel must be email, sms, whatsapp, rcs or web_push';
  END IF;
  IF p_purpose NOT IN ('marketing', 'transactional') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Purpose must be marketing or transactional';
  END IF;
  IF COALESCE(cardinality(p_customer_ids), 0) > 500000 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'At most 500,000 profiles per check';
  END IF;
  IF p_service_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.information_services s
      WHERE s.id = p_service_id AND s.tenant_id = p_tenant_id AND s.environment = p_environment) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Service not found in this workspace';
  END IF;

  CREATE TEMP TABLE IF NOT EXISTS elig_tmp (
    customer_id UUID PRIMARY KEY, email TEXT, phone TEXT, domain TEXT,
    reason TEXT, layer TEXT, rule_id UUID, detail TEXT) ON COMMIT DROP;
  TRUNCATE elig_tmp;

  INSERT INTO elig_tmp (customer_id, email, phone, domain, reason, layer)
  SELECT i.id, public.pref__norm('email', c.email), public.pref__norm('phone', c.mobile),
         split_part(public.pref__norm('email', c.email), '@', 2),
         CASE WHEN c.id IS NULL OR c.deleted_at IS NOT NULL OR c.status <> 'active' THEN 'profile_inactive' END,
         CASE WHEN c.id IS NULL OR c.deleted_at IS NOT NULL OR c.status <> 'active' THEN 'legal' END
    FROM (SELECT DISTINCT unnest(p_customer_ids) AS id) i
    LEFT JOIN public.customers c ON c.id = i.id AND c.tenant_id = p_tenant_id AND c.environment = p_environment
   WHERE i.id IS NOT NULL;

  -- 1a. Suppressed address (legal opt-outs first, then list entries). Blocks every purpose.
  UPDATE elig_tmp t SET reason = s.reason, layer = CASE WHEN s.legal THEN 'legal' ELSE 'list' END
    FROM (
      SELECT DISTINCT ON (t2.customer_id) t2.customer_id, x.reason, x.legal
        FROM elig_tmp t2 JOIN public.suppressions x
          ON x.tenant_id = p_tenant_id AND x.environment = p_environment
         AND x.channel IN (p_channel, '*') AND (x.expires_at IS NULL OR x.expires_at > v_at)
         AND ((x.address_type = 'email' AND x.address_norm = t2.email)
           OR (x.address_type = 'phone' AND x.address_norm = t2.phone)
           OR (x.address_type = 'domain' AND t2.domain <> '' AND (x.address_norm = t2.domain OR t2.domain LIKE '%.' || x.address_norm)))
       WHERE t2.reason IS NULL
       ORDER BY t2.customer_id, x.legal DESC, x.created_at) s
   WHERE t.customer_id = s.customer_id;

  -- 1b. Hard opt-out on the exclusion list (source regulatory / unsubscribe). Blocks every purpose.
  UPDATE elig_tmp t SET reason = 'opted_out', layer = 'legal'
   WHERE t.reason IS NULL AND EXISTS (SELECT 1 FROM public.exclusions x
     WHERE x.tenant_id = p_tenant_id AND x.environment = p_environment AND x.customer_id = t.customer_id
       AND (x.channel IS NULL OR x.channel = p_channel) AND x.source IN ('regulatory', 'unsubscribe')
       AND x.start_date <= v_today AND (x.end_date IS NULL OR x.end_date >= v_today));

  -- 2. Usable address on the channel.
  UPDATE elig_tmp t SET reason = 'no_contact', layer = 'address'
   WHERE t.reason IS NULL AND CASE p_channel
     WHEN 'email' THEN t.email IS NULL
     WHEN 'web_push' THEN NOT EXISTS (SELECT 1 FROM public.web_push_subscribers w
         WHERE w.tenant_id = p_tenant_id AND w.environment = p_environment AND w.customer_id = t.customer_id
           AND w.subscription_status = 'active' AND COALESCE(w.permission_status, 'granted') = 'granted')
       AND NOT EXISTS (SELECT 1 FROM public.customer_identities ci
         JOIN public.web_push_subscribers w ON w.tenant_id = ci.tenant_id AND w.environment = ci.environment
          AND w.ecid IS NOT NULL AND (ci.ecid = w.ecid OR ci.anonymous_id = w.ecid)
         WHERE ci.tenant_id = p_tenant_id AND ci.environment = p_environment AND ci.customer_id = t.customer_id
           AND w.subscription_status = 'active' AND COALESCE(w.permission_status, 'granted') = 'granted')
     ELSE t.phone IS NULL END;

  IF p_purpose = 'marketing' THEN
    -- 3a. Other exclusions (marketing only).
    UPDATE elig_tmp t SET reason = 'excluded', layer = 'purpose', detail = x.reason
      FROM (SELECT DISTINCT ON (e.customer_id) e.customer_id, e.reason FROM public.exclusions e
        WHERE e.tenant_id = p_tenant_id AND e.environment = p_environment
          AND e.customer_id IN (SELECT t2.customer_id FROM elig_tmp t2 WHERE t2.reason IS NULL)
          AND (e.channel IS NULL OR e.channel = p_channel)
          AND e.start_date <= v_today AND (e.end_date IS NULL OR e.end_date >= v_today)
        ORDER BY e.customer_id, e.created_at DESC) x
     WHERE t.customer_id = x.customer_id AND t.reason IS NULL;
    -- 3b. Channel consent. A granted browser permission is the opt-in for web push (D-026).
    UPDATE elig_tmp t SET reason = 'no_consent', layer = 'purpose'
      FROM public.customers c
     WHERE t.reason IS NULL AND c.id = t.customer_id AND p_channel <> 'web_push'
       AND NOT CASE p_channel WHEN 'email' THEN c.consent_email WHEN 'whatsapp' THEN c.consent_whatsapp ELSE c.consent_sms END;
    -- 3c. Subscribed to the named service.
    IF p_service_id IS NOT NULL THEN
      UPDATE elig_tmp t SET reason = 'not_subscribed', layer = 'purpose'
       WHERE t.reason IS NULL AND NOT EXISTS (SELECT 1 FROM public.service_subscriptions x
         WHERE x.service_id = p_service_id AND x.customer_id = t.customer_id AND x.status = 'active');
    END IF;
  END IF;

  -- 4. Tenant rules, in order; the first rule that matches is the reason.
  FOR r IN SELECT * FROM public.suppression_rules q
            WHERE q.tenant_id = p_tenant_id AND q.environment = p_environment AND q.enabled
              AND (q.applies_to = 'all' OR p_purpose = 'marketing')
              AND (cardinality(q.channels) = 0 OR p_channel = ANY (q.channels))
            ORDER BY q.position, q.created_at LOOP
    IF r.kind = 'recent_bounce' THEN
      v_days := (r.params ->> 'days')::int;
      UPDATE elig_tmp t SET reason = 'rule', layer = 'rule', rule_id = r.id, detail = r.name
       WHERE t.reason IS NULL AND EXISTS (SELECT 1 FROM public.engagement_log e
         WHERE e.tenant_id = p_tenant_id AND e.customer_id = t.customer_id AND e.channel = p_channel
           AND e.event = 'failed' AND e.timestamp >= v_at - make_interval(days => v_days));
    ELSIF r.kind = 'frequency_cap' THEN
      v_n := (r.params ->> 'max')::int; v_days := (r.params ->> 'days')::int;
      -- Messages, not devices (D-088): the delivery log has one web push row per device, so web push is counted from the
      -- outbox, where one message to one person has one key. That also counts messages still in the queue.
      -- The outbox keeps 30 days; for a longer window, older deliveries of one journey or send in the same hour count as one.
      UPDATE elig_tmp t SET reason = 'rule', layer = 'rule', rule_id = r.id, detail = r.name
       WHERE t.reason IS NULL AND
         CASE WHEN COALESCE(r.params ->> 'scope', 'channel') = 'all' OR p_channel <> 'web_push' THEN
           (SELECT count(*) FROM public.customer_delivery_log l
             WHERE l.customer_id = t.customer_id AND l."timestamp" >= v_at - make_interval(days => v_days)
               AND l.status NOT IN ('pending', 'excluded', 'failed', 'cancelled') AND l.channel <> 'web_push'
               AND (COALESCE(r.params ->> 'scope', 'channel') = 'all' OR l.channel = p_channel)) ELSE 0 END
         + CASE WHEN COALESCE(r.params ->> 'scope', 'channel') = 'all' OR p_channel = 'web_push' THEN
           (SELECT count(DISTINCT o.idempotency_key) FROM public.web_push_outbox o
             WHERE o.customer_id = t.customer_id AND o.tenant_id = p_tenant_id AND o.environment = p_environment
               AND o.created_at >= v_at - make_interval(days => least(v_days, 30)) AND o.status IN ('queued', 'sending', 'delivered'))
           -- Real-time messages are sent directly (channel-send): they are in the log only.
           + (SELECT count(*) FROM public.customer_delivery_log l
               WHERE l.customer_id = t.customer_id AND l.channel = 'web_push' AND l.delivery_id IS NULL AND l.status = 'delivered'
                 AND l."timestamp" >= v_at - make_interval(days => least(v_days, 30))
                 AND NOT EXISTS (SELECT 1 FROM public.web_push_outbox o WHERE o.customer_id = l.customer_id AND o.message_id::text = l.message_id))
           + CASE WHEN v_days > 30 THEN
             (SELECT count(DISTINCT (l.journey_id, date_trunc('hour', l."timestamp"))) FROM public.customer_delivery_log l
               WHERE l.customer_id = t.customer_id AND l.channel = 'web_push' AND l.delivery_id IS NULL AND l.status = 'delivered'
                 AND l."timestamp" >= v_at - make_interval(days => v_days) AND l."timestamp" < v_at - interval '30 days') ELSE 0 END
           ELSE 0 END >= v_n;
    ELSIF r.kind = 'domain_block' THEN
      SELECT array_agg(public.pref__norm('domain', d)) INTO v_domains FROM jsonb_array_elements_text(r.params -> 'domains') d;
      UPDATE elig_tmp t SET reason = 'rule', layer = 'rule', rule_id = r.id, detail = r.name
       WHERE t.reason IS NULL AND t.domain <> '' AND EXISTS (SELECT 1 FROM unnest(v_domains) d
         WHERE d IS NOT NULL AND (t.domain = d OR t.domain LIKE '%.' || d));
    ELSIF r.kind IN ('field_equals', 'profile_condition') THEN
      -- A rule whose field was dropped since it was saved builds no predicate and is skipped, not fatal.
      v_pred := public.pref__rule_predicate(r.kind, r.params);
      IF v_pred IS NOT NULL THEN
        EXECUTE format('UPDATE elig_tmp t SET reason = ''rule'', layer = ''rule'', rule_id = $1, detail = $2
           FROM public.customers c WHERE t.reason IS NULL AND c.id = t.customer_id AND %s', v_pred)
          USING r.id, r.name, v_at;
      END IF;
    END IF;
  END LOOP;

  RETURN QUERY SELECT t.customer_id, t.reason IS NULL, t.reason, t.layer, t.rule_id, t.detail FROM elig_tmp t;
END $$;

-- Member-facing wrapper (customers.read on the workspace).
CREATE OR REPLACE FUNCTION public.eligibility_check(
  p_tenant_id UUID, p_environment TEXT, p_channel TEXT, p_purpose TEXT, p_service_id UUID, p_customer_ids UUID[])
RETURNS TABLE (customer_id UUID, eligible BOOLEAN, reason_code TEXT, layer TEXT, rule_id UUID, detail TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.user_has_permission(p_tenant_id, 'customers.read') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Permission denied: customers.read';
  END IF;
  IF COALESCE(cardinality(p_customer_ids), 0) > 1000 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'At most 1,000 profiles per call';
  END IF;
  RETURN QUERY SELECT * FROM public.eligibility_check_internal(p_tenant_id, p_environment, p_channel, p_purpose, p_service_id, p_customer_ids, NULL);
END $$;


-- Workspace-wide counts by reason for one channel + purpose (rule preview). Capped at 200k profiles.
CREATE OR REPLACE FUNCTION public.eligibility_summary(p_tenant_id UUID, p_environment TEXT, p_channel TEXT, p_purpose TEXT DEFAULT 'marketing')
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_ids UUID[];
BEGIN
  IF auth.uid() IS NULL OR NOT public.user_has_permission(p_tenant_id, 'customers.read') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Permission denied: customers.read';
  END IF;
  SELECT array_agg(id) INTO v_ids FROM (SELECT id FROM public.customers
    WHERE tenant_id = p_tenant_id AND environment = p_environment AND deleted_at IS NULL LIMIT 200000) z;
  CREATE TEMP TABLE IF NOT EXISTS elig_sum_tmp (customer_id UUID, eligible BOOLEAN, reason_code TEXT, layer TEXT, rule_id UUID, detail TEXT) ON COMMIT DROP;
  TRUNCATE elig_sum_tmp;
  INSERT INTO elig_sum_tmp SELECT * FROM public.eligibility_check_internal(p_tenant_id, p_environment, p_channel, p_purpose, NULL, COALESCE(v_ids, '{}'), NULL);
  RETURN jsonb_build_object(
    'checked', (SELECT count(*) FROM elig_sum_tmp),
    'eligible', (SELECT count(*) FROM elig_sum_tmp WHERE eligible),
    'reasons', COALESCE((SELECT jsonb_object_agg(reason_code, n) FROM (SELECT reason_code, count(*) AS n FROM elig_sum_tmp
                 WHERE reason_code IS NOT NULL AND reason_code <> 'rule' GROUP BY 1) a), '{}'::jsonb),
    'rules', COALESCE((SELECT jsonb_object_agg(rule_id::text, n) FROM (SELECT rule_id, count(*) AS n FROM elig_sum_tmp
                 WHERE rule_id IS NOT NULL GROUP BY 1) b), '{}'::jsonb));
END $$;

-- ---------------------------------------------------------------------------
-- Subscriptions' Reachable now comes from the one check (replaces 150's per-row reach rule)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sub__reachable(s public.information_services, p_ids UUID[])
RETURNS TABLE (customer_id UUID, eligible BOOLEAN, reason_code TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF s.channel NOT IN ('email', 'sms', 'whatsapp', 'rcs', 'web_push') THEN
    RETURN QUERY SELECT u, FALSE, 'channel_not_live'::text FROM unnest(p_ids) u;
    RETURN;
  END IF;
  RETURN QUERY SELECT e.customer_id, e.eligible, e.reason_code
    FROM public.eligibility_check_internal(s.tenant_id, s.environment, s.channel, s.purpose, NULL, p_ids, NULL) e;
END $$;

CREATE OR REPLACE FUNCTION public.sub_services_overview(p_tenant_id UUID, p_environment TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s public.information_services;
BEGIN
  IF auth.uid() IS NULL OR NOT public.user_has_permission(p_tenant_id, 'customers.read') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Permission denied: customers.read';
  END IF;
  CREATE TEMP TABLE IF NOT EXISTS sub_reach_tmp (service_id UUID PRIMARY KEY, reachable BIGINT) ON COMMIT DROP;
  TRUNCATE sub_reach_tmp;
  FOR s IN SELECT * FROM public.information_services WHERE tenant_id = p_tenant_id AND environment = p_environment LOOP
    INSERT INTO sub_reach_tmp SELECT s.id, count(*) FILTER (WHERE r.eligible)
      FROM public.sub__reachable(s, ARRAY(SELECT x.customer_id FROM public.service_subscriptions x
                                           WHERE x.service_id = s.id AND x.status = 'active')) r;
  END LOOP;
  RETURN COALESCE((
    SELECT jsonb_agg(to_jsonb(s2) || jsonb_build_object(
      'active', COALESCE(k.active, 0), 'pending', COALESCE(k.pending, 0),
      'unsubscribed', COALESCE(k.unsub, 0), 'expired', COALESCE(k.expired, 0),
      'reachable', COALESCE(rt.reachable, 0), 'joined_30d', COALESCE(k.joined, 0), 'left_30d', COALESCE(k.left_, 0))
      ORDER BY s2.updated_at DESC)
    FROM public.information_services s2
    LEFT JOIN sub_reach_tmp rt ON rt.service_id = s2.id
    LEFT JOIN LATERAL (
      SELECT count(*) FILTER (WHERE x.status = 'active') AS active,
             count(*) FILTER (WHERE x.status = 'pending') AS pending,
             count(*) FILTER (WHERE x.status = 'unsubscribed') AS unsub,
             count(*) FILTER (WHERE x.status = 'expired') AS expired,
             count(*) FILTER (WHERE x.status IN ('active', 'pending') AND x.subscribed_at >= now() - interval '30 days') AS joined,
             count(*) FILTER (WHERE x.status IN ('unsubscribed', 'expired')
                              AND COALESCE(x.unsubscribed_at, x.expires_at, x.updated_at) >= now() - interval '30 days') AS left_
        FROM public.service_subscriptions x WHERE x.service_id = s2.id) k ON TRUE
    WHERE s2.tenant_id = p_tenant_id AND s2.environment = p_environment), '[]'::jsonb);
END $$;

CREATE OR REPLACE FUNCTION public.sub_service_stats(p_service_id UUID, p_days INT DEFAULT 30)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s public.information_services := public.sub__service(p_service_id, 'customers.read');
  v_days INT := greatest(7, least(COALESCE(p_days, 30), 365));
  v JSONB;
BEGIN
  CREATE TEMP TABLE IF NOT EXISTS sub_stat_tmp (customer_id UUID, eligible BOOLEAN, reason_code TEXT) ON COMMIT DROP;
  TRUNCATE sub_stat_tmp;
  INSERT INTO sub_stat_tmp SELECT * FROM public.sub__reachable(s, ARRAY(SELECT x.customer_id FROM public.service_subscriptions x
                                                                          WHERE x.service_id = s.id AND x.status = 'active'));
  SELECT jsonb_build_object(
    'active', count(*) FILTER (WHERE x.status = 'active'),
    'pending', count(*) FILTER (WHERE x.status = 'pending'),
    'unsubscribed', count(*) FILTER (WHERE x.status = 'unsubscribed'),
    'expired', count(*) FILTER (WHERE x.status = 'expired'),
    'reachable', (SELECT count(*) FROM sub_stat_tmp WHERE eligible),
    'expiring_7d', count(*) FILTER (WHERE x.status = 'active' AND x.expires_at < now() + interval '7 days'))
    INTO v FROM public.service_subscriptions x WHERE x.service_id = s.id;

  RETURN v || jsonb_build_object(
    'days', v_days,
    'purpose', s.purpose,
    'trend', (SELECT COALESCE(jsonb_agg(jsonb_build_object('day', d::date,
        'joined', COALESCE(e.joined, 0), 'left', COALESCE(e.left_, 0)) ORDER BY d), '[]'::jsonb)
      FROM generate_series(current_date - (v_days - 1), current_date, interval '1 day') d
      LEFT JOIN (SELECT created_at::date AS day,
                        count(*) FILTER (WHERE event_type IN ('subscribe', 'resubscribe')) AS joined,
                        count(*) FILTER (WHERE event_type IN ('unsubscribe', 'expire')) AS left_
                   FROM public.service_subscription_events
                  WHERE service_id = s.id AND created_at >= current_date - (v_days - 1)
                  GROUP BY 1) e ON e.day = d::date),
    'sources', (SELECT COALESCE(jsonb_object_agg(source, n), '{}'::jsonb) FROM (
        SELECT source, count(*) AS n FROM public.service_subscriptions
         WHERE service_id = s.id AND status = 'active' GROUP BY source) z),
    'unreachable', (SELECT COALESCE(jsonb_object_agg(reason_code, n), '{}'::jsonb) FROM (
        SELECT reason_code, count(*) AS n FROM sub_stat_tmp WHERE NOT eligible GROUP BY 1) z));
END $$;

CREATE OR REPLACE FUNCTION public.sub_members(
  p_service_id UUID, p_search TEXT DEFAULT NULL, p_status TEXT DEFAULT NULL, p_limit INT DEFAULT 50, p_offset INT DEFAULT 0)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s public.information_services := public.sub__service(p_service_id, 'customers.read');
  v_q TEXT := NULLIF(btrim(COALESCE(p_search, '')), '');
  v_lim INT := greatest(1, least(COALESCE(p_limit, 50), 200));
  v_off INT := greatest(0, COALESCE(p_offset, 0));
  v_total BIGINT;
BEGIN
  IF p_status IS NOT NULL AND p_status NOT IN ('active', 'pending', 'unsubscribed', 'expired') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid status';
  END IF;
  CREATE TEMP TABLE IF NOT EXISTS sub_page_tmp (id UUID, customer_id UUID, status TEXT, source TEXT, subscribed_at TIMESTAMPTZ,
    confirmed_at TIMESTAMPTZ, unsubscribed_at TIMESTAMPTZ, expires_at TIMESTAMPTZ, email TEXT, mobile TEXT,
    first_name TEXT, last_name TEXT) ON COMMIT DROP;
  TRUNCATE sub_page_tmp;
  SELECT count(*) INTO v_total
    FROM public.service_subscriptions x LEFT JOIN public.customers c ON c.id = x.customer_id
   WHERE x.service_id = s.id AND (p_status IS NULL OR x.status = p_status)
     AND (v_q IS NULL OR c.email ILIKE '%' || v_q || '%' OR c.mobile ILIKE '%' || v_q || '%'
          OR (COALESCE(c.first_name, '') || ' ' || COALESCE(c.last_name, '')) ILIKE '%' || v_q || '%');
  INSERT INTO sub_page_tmp
  SELECT x.id, x.customer_id, x.status, x.source, x.subscribed_at, x.confirmed_at, x.unsubscribed_at, x.expires_at,
         c.email, c.mobile, c.first_name, c.last_name
    FROM public.service_subscriptions x LEFT JOIN public.customers c ON c.id = x.customer_id
   WHERE x.service_id = s.id AND (p_status IS NULL OR x.status = p_status)
     AND (v_q IS NULL OR c.email ILIKE '%' || v_q || '%' OR c.mobile ILIKE '%' || v_q || '%'
          OR (COALESCE(c.first_name, '') || ' ' || COALESCE(c.last_name, '')) ILIKE '%' || v_q || '%')
   ORDER BY x.subscribed_at DESC, x.id LIMIT v_lim OFFSET v_off;
  RETURN jsonb_build_object('total', v_total, 'rows', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'id', p.id, 'customer_id', p.customer_id, 'status', p.status, 'source', p.source,
      'subscribed_at', p.subscribed_at, 'confirmed_at', p.confirmed_at, 'unsubscribed_at', p.unsubscribed_at,
      'expires_at', p.expires_at, 'email', p.email, 'mobile', p.mobile, 'first_name', p.first_name, 'last_name', p.last_name,
      'reachable', p.status = 'active' AND COALESCE(r.eligible, FALSE),
      'reason', CASE WHEN p.status = 'active' THEN r.reason_code END) ORDER BY p.subscribed_at DESC, p.id)
    FROM sub_page_tmp p
    LEFT JOIN public.sub__reachable(s, ARRAY(SELECT customer_id FROM sub_page_tmp WHERE status = 'active')) r
      ON r.customer_id = p.customer_id), '[]'::jsonb));
END $$;

-- ---------------------------------------------------------------------------
-- Suppression hub (one list of everyone who must not be messaged, and why)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.suppression_hub(
  p_tenant_id UUID, p_environment TEXT, p_channel TEXT DEFAULT NULL, p_reason TEXT DEFAULT NULL, p_search TEXT DEFAULT NULL,
  p_limit INT DEFAULT 50, p_offset INT DEFAULT 0, p_export BOOLEAN DEFAULT FALSE)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_q TEXT := NULLIF(lower(btrim(COALESCE(p_search, ''))), '');
  v_lim INT;
  v_today DATE := current_date;
BEGIN
  IF auth.uid() IS NULL OR NOT public.user_has_permission(p_tenant_id, 'customers.read') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Permission denied: customers.read';
  END IF;
  IF p_export AND NOT public.user_has_permission(p_tenant_id, 'suppressions.export') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Permission denied: suppressions.export';
  END IF;
  v_lim := CASE WHEN p_export THEN 50000 ELSE greatest(1, least(COALESCE(p_limit, 50), 200)) END;
  RETURN (
    WITH hub AS (
      SELECT s.id, 'address'::text AS kind, s.channel, s.address_type AS contact_type, s.address_norm AS contact,
             s.customer_id, s.reason, s.source, s.provider AS detail, s.legal, NOT s.legal AS removable, s.created_at AS since, s.expires_at
        FROM public.suppressions s WHERE s.tenant_id = p_tenant_id AND s.environment = p_environment
      UNION ALL
      SELECT x.id, 'profile', COALESCE(x.channel, '*'), 'profile', COALESCE(c.email, c.mobile, x.customer_id::text),
             x.customer_id, CASE WHEN x.source IN ('regulatory', 'unsubscribe') THEN 'opted_out' ELSE 'excluded' END,
             x.source, x.reason, x.source IN ('regulatory', 'unsubscribe'), FALSE, x.created_at, x.end_date::timestamptz
        FROM public.exclusions x LEFT JOIN public.customers c ON c.id = x.customer_id
       WHERE x.tenant_id = p_tenant_id AND x.environment = p_environment
         AND x.start_date <= v_today AND (x.end_date IS NULL OR x.end_date >= v_today)
      UNION ALL
      SELECT w.id, 'device', 'web_push', 'token', COALESCE(w.browser, 'Browser') || ' · ' || COALESCE(public.pref__mask('token', w.fcm_token), ''),
             w.customer_id, CASE WHEN w.subscription_status = 'invalid' THEN 'invalid_token' ELSE 'push_unsubscribed' END,
             'web_push', NULL, FALSE, FALSE, COALESCE(w.token_invalidated_at, w.last_seen, w.created_at), NULL::timestamptz
        FROM public.web_push_subscribers w
       WHERE w.tenant_id = p_tenant_id AND w.environment = p_environment AND w.subscription_status IN ('inactive', 'invalid')
      UNION ALL
      SELECT x.id, 'service', sv.channel, 'profile', COALESCE(c.email, c.mobile, x.customer_id::text),
             x.customer_id, 'service_unsubscribe', x.source, sv.name, FALSE, FALSE, COALESCE(x.unsubscribed_at, x.updated_at), NULL::timestamptz
        FROM public.service_subscriptions x
        JOIN public.information_services sv ON sv.id = x.service_id
        LEFT JOIN public.customers c ON c.id = x.customer_id
       WHERE x.tenant_id = p_tenant_id AND x.environment = p_environment AND x.status = 'unsubscribed'
    ), f AS (
      SELECT * FROM hub
       WHERE (p_channel IS NULL OR channel = p_channel OR channel = '*')
         AND (p_reason IS NULL OR reason = p_reason)
         AND (v_q IS NULL OR lower(contact) LIKE '%' || v_q || '%' OR lower(COALESCE(detail, '')) LIKE '%' || v_q || '%')
    )
    SELECT jsonb_build_object(
      'total', (SELECT count(*) FROM f),
      'summary', (SELECT COALESCE(jsonb_object_agg(reason, n), '{}'::jsonb) FROM (SELECT reason, count(*) AS n FROM hub GROUP BY 1) z),
      'rows', COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.since DESC, p.id)
        FROM (SELECT * FROM f ORDER BY since DESC, id LIMIT v_lim OFFSET greatest(0, COALESCE(p_offset, 0))) p), '[]'::jsonb)));
END $$;

-- Add a list of addresses (manual / import). One ledger row per new entry.
CREATE OR REPLACE FUNCTION public.suppression_add(
  p_tenant_id UUID, p_environment TEXT, p_channel TEXT, p_address_type TEXT, p_values TEXT[],
  p_reason TEXT DEFAULT 'manual', p_note TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_valid INT; v_added INT; v_total INT := COALESCE(cardinality(p_values), 0); v_distinct INT;
BEGIN
  IF auth.uid() IS NULL OR NOT public.user_has_permission(p_tenant_id, 'customers.write') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Permission denied: customers.write';
  END IF;
  IF p_environment NOT IN ('production', 'staging', 'development') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid environment';
  END IF;
  IF p_channel NOT IN ('email', 'sms', 'whatsapp', 'rcs', 'web_push', '*') OR p_address_type NOT IN ('email', 'phone', 'domain') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid channel or address type';
  END IF;
  IF p_reason NOT IN ('manual', 'import') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Only manual or import entries can be added here';
  END IF;
  IF v_total > 50000 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'At most 50,000 values per call';
  END IF;
  SELECT count(DISTINCT public.pref__norm(p_address_type, u)), count(DISTINCT u)
    INTO v_valid, v_distinct FROM unnest(p_values) u;
  WITH ok AS (
    SELECT DISTINCT public.pref__norm(p_address_type, u) AS n FROM unnest(p_values) u WHERE public.pref__norm(p_address_type, u) IS NOT NULL),
  ins AS (
    INSERT INTO public.suppressions (tenant_id, environment, channel, address_type, address_norm, reason, legal, source, note, created_by, customer_id)
    SELECT p_tenant_id, p_environment, p_channel, p_address_type, ok.n, p_reason, FALSE, p_reason, left(p_note, 500), auth.uid(),
           (SELECT c.id FROM public.customers c WHERE c.tenant_id = p_tenant_id AND c.environment = p_environment AND c.deleted_at IS NULL
              AND ((p_address_type = 'email' AND lower(c.email) = ok.n)
                OR (p_address_type = 'phone' AND public.pref__norm('phone', c.mobile) = ok.n)) LIMIT 1)
      FROM ok
    ON CONFLICT (tenant_id, environment, channel, address_type, address_norm) DO NOTHING
    RETURNING customer_id, address_norm),
  led AS (
    INSERT INTO public.consent_ledger (tenant_id, environment, customer_id, contact_type, contact_masked, contact_hash, channel,
      action, source, actor_id)
    SELECT p_tenant_id, p_environment, ins.customer_id, p_address_type, public.pref__mask(p_address_type, ins.address_norm),
           md5(p_tenant_id::text || ':' || ins.address_norm), p_channel, 'opt_out', p_reason, auth.uid() FROM ins
    RETURNING 1)
  SELECT count(*) INTO v_added FROM led;
  RETURN jsonb_build_object('added', v_added, 'duplicates', v_valid - v_added,
    'invalid', v_distinct - (SELECT count(DISTINCT u) FROM unnest(p_values) u WHERE public.pref__norm(p_address_type, u) IS NOT NULL),
    'repeated', v_total - v_distinct);
END $$;

-- Remove a manual / import entry. Legal opt-outs cannot be removed.
CREATE OR REPLACE FUNCTION public.suppression_remove(p_id UUID)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s public.suppressions;
BEGIN
  SELECT * INTO s FROM public.suppressions WHERE id = p_id;
  IF NOT FOUND OR auth.uid() IS NULL OR NOT public.user_has_permission(s.tenant_id, 'customers.write') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Suppression not found or permission denied';
  END IF;
  IF s.legal OR s.reason NOT IN ('manual', 'import') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Legal opt-outs cannot be removed';
  END IF;
  DELETE FROM public.suppressions WHERE id = p_id;
  INSERT INTO public.consent_ledger (tenant_id, environment, customer_id, contact_type, contact_masked, contact_hash, channel,
    action, source, actor_id, metadata)
  VALUES (s.tenant_id, s.environment, s.customer_id, s.address_type, public.pref__mask(s.address_type, s.address_norm),
          md5(s.tenant_id::text || ':' || s.address_norm), s.channel, 'opt_in', 'manual', auth.uid(),
          jsonb_build_object('removed_suppression', s.reason));
  RETURN TRUE;
END $$;

-- ---------------------------------------------------------------------------
-- Rules: save (validated per kind) / delete / reorder
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.suppression_rule_save(
  p_tenant_id UUID, p_environment TEXT, p_id UUID, p_name TEXT, p_kind TEXT, p_params JSONB,
  p_applies_to TEXT DEFAULT 'marketing', p_channels TEXT[] DEFAULT '{}', p_enabled BOOLEAN DEFAULT TRUE)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_id UUID; v_params JSONB; v_n INT; v_d INT; v_field TEXT; v_doms JSONB; v_conds JSONB; v_bad BOOLEAN := FALSE;
BEGIN
  IF auth.uid() IS NULL OR NOT public.user_has_permission(p_tenant_id, 'customers.write') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Permission denied: customers.write';
  END IF;
  IF p_environment NOT IN ('production', 'staging', 'development') OR length(btrim(COALESCE(p_name, ''))) NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'A name (1–120 characters) is required';
  END IF;
  IF p_applies_to NOT IN ('marketing', 'all') OR EXISTS (SELECT 1 FROM unnest(COALESCE(p_channels, '{}')) c
       WHERE c NOT IN ('email', 'sms', 'whatsapp', 'rcs', 'web_push')) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid audience or channels';
  END IF;
  BEGIN
    IF p_kind = 'recent_bounce' THEN
      v_d := (p_params ->> 'days')::int;
      v_bad := v_d IS NULL OR v_d NOT BETWEEN 1 AND 365;
      v_params := jsonb_build_object('days', v_d);
    ELSIF p_kind = 'frequency_cap' THEN
      v_n := (p_params ->> 'max')::int; v_d := (p_params ->> 'days')::int;
      v_bad := v_n IS NULL OR v_n NOT BETWEEN 1 AND 100 OR v_d IS NULL OR v_d NOT BETWEEN 1 AND 90
               OR COALESCE(p_params ->> 'scope', 'channel') NOT IN ('channel', 'all');
      v_params := jsonb_build_object('max', v_n, 'days', v_d, 'scope', COALESCE(p_params ->> 'scope', 'channel'));
    ELSIF p_kind = 'domain_block' THEN
      IF jsonb_typeof(p_params -> 'domains') <> 'array' THEN v_bad := TRUE;
      ELSE
        SELECT jsonb_agg(DISTINCT public.pref__norm('domain', d)) INTO v_doms FROM jsonb_array_elements_text(p_params -> 'domains') d;
        v_bad := v_doms IS NULL OR jsonb_array_length(v_doms) NOT BETWEEN 1 AND 200 OR v_doms @> '[null]'::jsonb;
        v_params := jsonb_build_object('domains', v_doms);
      END IF;
    ELSIF p_kind = 'field_equals' THEN
      v_field := p_params ->> 'field';
      v_bad := v_field IS NULL OR v_field !~ '^[a-z_][a-z0-9_]{0,62}$' OR v_field IN ('id', 'tenant_id', 'environment')
               OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'customers' AND column_name = v_field)
               OR length(COALESCE(p_params ->> 'value', '')) NOT BETWEEN 1 AND 200;
      v_params := jsonb_build_object('field', v_field, 'value', p_params ->> 'value');
    ELSIF p_kind = 'profile_condition' THEN
      SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('field', x ->> 'field', 'op', x ->> 'op',
               'value', x ->> 'value', 'value2', x ->> 'value2', 'values', CASE WHEN jsonb_typeof(x -> 'values') = 'array' THEN x -> 'values' END)))
        INTO v_conds
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_params -> 'conditions') = 'array' THEN p_params -> 'conditions' ELSE '[]'::jsonb END) x
       WHERE jsonb_typeof(x) = 'object';
      v_params := jsonb_build_object('match', COALESCE(p_params ->> 'match', 'all'), 'conditions', COALESCE(v_conds, '[]'::jsonb));
      v_bad := public.pref__rule_predicate(p_kind, v_params) IS NULL
               OR jsonb_array_length(COALESCE(v_conds, '[]'::jsonb)) <> jsonb_array_length(COALESCE(p_params -> 'conditions', '[]'::jsonb));
    ELSE
      v_bad := TRUE;
    END IF;
  EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range OR invalid_parameter_value THEN
    v_bad := TRUE;
  END;
  IF v_bad THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid rule settings for ' || COALESCE(p_kind, 'rule');
  END IF;
  IF p_id IS NULL THEN
    INSERT INTO public.suppression_rules (tenant_id, environment, name, kind, params, applies_to, channels, enabled, position, created_by)
    VALUES (p_tenant_id, p_environment, btrim(p_name), p_kind, v_params, p_applies_to, COALESCE(p_channels, '{}'), COALESCE(p_enabled, TRUE),
            COALESCE((SELECT max(position) + 1 FROM public.suppression_rules WHERE tenant_id = p_tenant_id AND environment = p_environment), 0),
            auth.uid())
    RETURNING id INTO v_id;
  ELSE
    UPDATE public.suppression_rules SET name = btrim(p_name), kind = p_kind, params = v_params, applies_to = p_applies_to,
           channels = COALESCE(p_channels, '{}'), enabled = COALESCE(p_enabled, TRUE), updated_at = now()
     WHERE id = p_id AND tenant_id = p_tenant_id AND environment = p_environment
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Rule not found'; END IF;
  END IF;
  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION public.suppression_rule_delete(p_id UUID)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_t UUID;
BEGIN
  SELECT tenant_id INTO v_t FROM public.suppression_rules WHERE id = p_id;
  IF v_t IS NULL OR auth.uid() IS NULL OR NOT public.user_has_permission(v_t, 'customers.write') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Rule not found or permission denied';
  END IF;
  DELETE FROM public.suppression_rules WHERE id = p_id;
  RETURN TRUE;
END $$;

CREATE OR REPLACE FUNCTION public.suppression_rule_reorder(p_tenant_id UUID, p_environment TEXT, p_ids UUID[])
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.user_has_permission(p_tenant_id, 'customers.write') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Permission denied: customers.write';
  END IF;
  UPDATE public.suppression_rules r SET position = o.ord - 1, updated_at = now()
    FROM unnest(p_ids) WITH ORDINALITY o(id, ord)
   WHERE r.id = o.id AND r.tenant_id = p_tenant_id AND r.environment = p_environment;
END $$;

-- Consent log for one profile (Customer 360).
CREATE OR REPLACE FUNCTION public.consent_log(p_customer_id UUID, p_limit INT DEFAULT 50)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_t UUID;
BEGIN
  SELECT tenant_id INTO v_t FROM public.customers WHERE id = p_customer_id;
  IF v_t IS NULL OR auth.uid() IS NULL OR NOT public.user_has_permission(v_t, 'customers.read') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Profile not found or permission denied';
  END IF;
  RETURN COALESCE((SELECT jsonb_agg(jsonb_build_object('id', l.id, 'action', l.action, 'channel', l.channel, 'purpose', l.purpose,
      'source', l.source, 'source_id', l.source_id, 'consent_version', l.consent_version, 'service', s.name,
      'contact', l.contact_masked, 'created_at', l.created_at) ORDER BY l.created_at DESC)
    FROM (SELECT * FROM public.consent_ledger WHERE customer_id = p_customer_id
           ORDER BY created_at DESC LIMIT greatest(1, least(COALESCE(p_limit, 50), 200))) l
    LEFT JOIN public.information_services s ON s.id = l.service_id), '[]'::jsonb);
END $$;

-- ---------------------------------------------------------------------------
-- Campaign delivery preparation: run the one check after the existing steps.
-- Shadow (default): record what it WOULD exclude in shadow_reason_code; sends are unchanged.
-- Enforce (tenants.settings->>'eligibility_v2' = 'enforce'): also exclude them, with the reason.
-- ---------------------------------------------------------------------------
DO $rn$
BEGIN
  IF to_regprocedure('public.campaign_delivery_suppress_v1(uuid)') IS NULL
     AND to_regprocedure('public.campaign_delivery_suppress(uuid)') IS NOT NULL THEN
    ALTER FUNCTION public.campaign_delivery_suppress(uuid) RENAME TO campaign_delivery_suppress_v1;
  END IF;
END
$rn$;

CREATE OR REPLACE FUNCTION public.campaign_delivery_suppress(p_delivery_id UUID)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  r JSONB; v_d RECORD; v_mode TEXT; v_channel TEXT; n_targeted INT; n_excluded INT; n_shadow INT;
BEGIN
  r := public.campaign_delivery_suppress_v1(p_delivery_id);
  SELECT d.tenant_id, d.environment, d.channel, COALESCE(t.settings ->> 'eligibility_v2', 'shadow') AS mode INTO v_d
    FROM public.deliveries d JOIN public.tenants t ON t.id = d.tenant_id WHERE d.id = p_delivery_id;
  v_mode := CASE WHEN v_d.mode = 'enforce' THEN 'enforce' ELSE 'shadow' END;
  v_channel := CASE WHEN v_d.channel IN ('email', 'sms', 'whatsapp', 'rcs', 'web_push') THEN v_d.channel ELSE 'web_push' END;

  UPDATE public.customer_delivery_log SET reason_code = CASE reason
      WHEN 'On exclusion list' THEN 'excluded'
      WHEN 'Customer deleted, merged or missing' THEN 'profile_inactive'
      WHEN 'No active Web Push subscription' THEN 'no_contact'
      WHEN 'Browser unsubscribed or token expired' THEN 'invalid_token'
      ELSE 'other' END
   WHERE delivery_id = p_delivery_id AND status = 'excluded' AND reason_code IS NULL;

  CREATE TEMP TABLE IF NOT EXISTS deliv_elig_tmp (customer_id UUID, eligible BOOLEAN, reason_code TEXT, layer TEXT, rule_id UUID, detail TEXT) ON COMMIT DROP;
  TRUNCATE deliv_elig_tmp;
  INSERT INTO deliv_elig_tmp SELECT * FROM public.eligibility_check_internal(v_d.tenant_id, v_d.environment, v_channel, 'marketing', NULL,
      ARRAY(SELECT DISTINCT x.customer_id FROM public.customer_delivery_log x
             WHERE x.delivery_id = p_delivery_id AND x.subscriber_id IS NULL AND x.customer_id IS NOT NULL), NULL);
  UPDATE public.customer_delivery_log l SET shadow_reason_code = e.reason_code
    FROM deliv_elig_tmp e
   WHERE l.delivery_id = p_delivery_id AND l.subscriber_id IS NULL AND l.customer_id = e.customer_id;

  SELECT count(*) INTO n_shadow FROM public.customer_delivery_log
   WHERE delivery_id = p_delivery_id AND status = 'pending' AND shadow_reason_code IS NOT NULL;

  IF v_mode = 'enforce' AND n_shadow > 0 THEN
    UPDATE public.customer_delivery_log l
       SET status = 'excluded', reason_code = l.shadow_reason_code, updated_at = now(),
           reason = left(public.eligibility_reason_label(l.shadow_reason_code), 200),
           rule = left(COALESCE(e.detail, 'Eligibility check'), 200)
      FROM deliv_elig_tmp e
     WHERE l.delivery_id = p_delivery_id AND l.status = 'pending' AND l.shadow_reason_code IS NOT NULL AND e.customer_id = l.customer_id;
    SELECT count(*), count(*) FILTER (WHERE status = 'excluded') INTO n_targeted, n_excluded
      FROM public.customer_delivery_log WHERE delivery_id = p_delivery_id;
    UPDATE public.deliveries SET stats = COALESCE(stats, '{}') || jsonb_build_object('targeted', n_targeted, 'excluded', n_excluded,
           'targetable', n_targeted - n_excluded) WHERE id = p_delivery_id;
    r := jsonb_build_object('targeted', n_targeted, 'excluded', n_excluded, 'targetable', n_targeted - n_excluded);
  END IF;

  UPDATE public.deliveries SET stats = COALESCE(stats, '{}') || jsonb_build_object('eligibility_mode', v_mode, 'shadow_would_exclude', n_shadow)
   WHERE id = p_delivery_id;
  RETURN r || jsonb_build_object('eligibility_mode', v_mode, 'shadow_would_exclude', n_shadow);
END $$;

-- What the one check said about each delivery (both modes), for the delivery report. RLS applies (invoker).
-- Recording only ('shadow', the default) or Blocking ('enforce') for campaigns and journeys (D-088). Real-time messages always block.
CREATE OR REPLACE FUNCTION public.eligibility_mode(p_tenant_id UUID)
RETURNS TEXT LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT COALESCE(public.user_has_permission(p_tenant_id, 'customers.read'), FALSE) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Permission denied: customers.read';
  END IF;
  RETURN (SELECT CASE WHEN t.settings ->> 'eligibility_v2' = 'enforce' THEN 'enforce' ELSE 'shadow' END FROM public.tenants t WHERE t.id = p_tenant_id);
END $$;

CREATE OR REPLACE FUNCTION public.eligibility_mode_set(p_tenant_id UUID, p_mode TEXT)
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_old TEXT;
BEGIN
  IF auth.uid() IS NULL OR NOT COALESCE(public.user_has_permission(p_tenant_id, 'settings.manage'), FALSE) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Permission denied: settings.manage';
  END IF;
  IF p_mode IS NULL OR p_mode NOT IN ('shadow', 'enforce') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Mode must be shadow or enforce';
  END IF;
  SELECT COALESCE(t.settings ->> 'eligibility_v2', 'shadow') INTO v_old FROM public.tenants t WHERE t.id = p_tenant_id FOR UPDATE;
  IF v_old IS DISTINCT FROM p_mode THEN
    UPDATE public.tenants SET settings = COALESCE(settings, '{}'::jsonb) || jsonb_build_object('eligibility_v2', p_mode) WHERE id = p_tenant_id;
    INSERT INTO public.audit_logs (tenant_id, environment, user_id, action, resource_type, resource_id, metadata)
    VALUES (p_tenant_id, 'production', auth.uid(), 'update', 'eligibility_mode', p_tenant_id, jsonb_build_object('from', v_old, 'to', p_mode));
  END IF;
  RETURN p_mode;
END $$;

CREATE OR REPLACE FUNCTION public.campaign_delivery_eligibility(p_delivery_ids UUID[])
RETURNS TABLE (delivery_id UUID, reason_code TEXT, enforced BOOLEAN, n BIGINT)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public, pg_temp AS $$
  SELECT l.delivery_id, COALESCE(l.reason_code, l.shadow_reason_code), l.status = 'excluded', count(*)
    FROM public.customer_delivery_log l
   WHERE l.delivery_id = ANY (p_delivery_ids[1:200])
     AND (l.status = 'excluded' OR l.shadow_reason_code IS NOT NULL)
   GROUP BY 1, 2, 3
$$;

-- ---------------------------------------------------------------------------
-- Grants. anon gets nothing (DBA-01).
-- ---------------------------------------------------------------------------
DO $g$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.eligibility_check_internal(uuid, text, text, text, uuid, uuid[], timestamptz)',
    'public.sub__reachable(public.information_services, uuid[])',
    'public.consent_ledger_from_service_event()', 'public.consent_ledger_append_only()',
    'public.information_services_consent_version()',
    'public.pref__field_kind(text)', 'public.pref__rule_predicate(text, jsonb)',
    'public.campaign_delivery_suppress(uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM authenticated', f);
  END LOOP;
  IF to_regprocedure('public.campaign_delivery_suppress_v1(uuid)') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.campaign_delivery_suppress_v1(uuid) FROM PUBLIC;
    REVOKE ALL ON FUNCTION public.campaign_delivery_suppress_v1(uuid) FROM anon;
    REVOKE ALL ON FUNCTION public.campaign_delivery_suppress_v1(uuid) FROM authenticated;
  END IF;
  FOREACH f IN ARRAY ARRAY[
    'public.eligibility_check(uuid, text, text, text, uuid, uuid[])', 'public.eligibility_summary(uuid, text, text, text)',
    'public.eligibility_mode(uuid)', 'public.eligibility_mode_set(uuid, text)',
    'public.sub_services_overview(uuid, text)', 'public.sub_service_stats(uuid, integer)',
    'public.sub_members(uuid, text, text, integer, integer)',
    'public.suppression_hub(uuid, text, text, text, text, integer, integer, boolean)',
    'public.suppression_add(uuid, text, text, text, text[], text, text)', 'public.suppression_remove(uuid)',
    'public.suppression_rule_save(uuid, text, uuid, text, text, jsonb, text, text[], boolean)',
    'public.suppression_rule_delete(uuid)', 'public.suppression_rule_reorder(uuid, text, uuid[])',
    'public.consent_log(uuid, integer)', 'public.campaign_delivery_eligibility(uuid[])',
    'public.eligibility_reason_label(text)', 'public.suppression_rule_fields()', 'public.pref__norm(text, text)', 'public.pref__mask(text, text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION public.eligibility_check_internal(uuid, text, text, text, uuid, uuid[], timestamptz) TO service_role;
    GRANT EXECUTE ON FUNCTION public.campaign_delivery_suppress(uuid) TO service_role;
    IF to_regprocedure('public.campaign_delivery_suppress_v1(uuid)') IS NOT NULL THEN
      GRANT EXECUTE ON FUNCTION public.campaign_delivery_suppress_v1(uuid) TO service_role;
    END IF;
  END IF;
END
$g$;

-- =============================================================================
-- Rollback (by hand; not part of the apply chain). Data in older tables is untouched.
-- DROP FUNCTION public.campaign_delivery_suppress(uuid);
-- ALTER FUNCTION public.campaign_delivery_suppress_v1(uuid) RENAME TO campaign_delivery_suppress;
--   (then re-run its GRANT/REVOKE lines from 105/111)
-- DROP FUNCTION IF EXISTS public.suppression_rule_fields(), public.pref__rule_predicate(text, jsonb), public.pref__field_kind(text);
-- DROP FUNCTION IF EXISTS public.eligibility_mode(uuid), public.eligibility_mode_set(uuid, text);
-- DROP FUNCTION IF EXISTS public.campaign_delivery_eligibility(uuid[]), public.consent_log(uuid, integer),
--   public.suppression_rule_reorder(uuid, text, uuid[]), public.suppression_rule_delete(uuid),
--   public.suppression_rule_save(uuid, text, uuid, text, text, jsonb, text, text[], boolean), public.suppression_remove(uuid),
--   public.suppression_add(uuid, text, text, text, text[], text, text),
--   public.suppression_hub(uuid, text, text, text, text, integer, integer, boolean), public.eligibility_summary(uuid, text, text, text),
--   public.eligibility_check(uuid, text, text, text, uuid, uuid[]);
-- Re-run 150 (restores sub_services_overview / sub_service_stats / sub_members), then:
-- DROP FUNCTION IF EXISTS public.sub__reachable(public.information_services, uuid[]),
--   public.eligibility_check_internal(uuid, text, text, text, uuid, uuid[], timestamptz);
-- DROP TRIGGER IF EXISTS consent_ledger_from_service_event ON public.service_subscription_events;
-- DROP TRIGGER IF EXISTS information_services_consent_version ON public.information_services;
-- New tables (consent_ledger, suppressions, suppression_rules) can stay; drop only after exporting them.
-- =============================================================================
