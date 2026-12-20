-- 161 · Connectors runtime (D-060). Re-runnable. Run after 160.
--
--  1. connector_types: the Marbee-wide catalogue (15 types). "Certified" is set ONLY by certify_connector_type()
--     (service_role), after the CI suite passed and the CTO signed docs/cpo/connectors/certification-<type>.md.
--     record_suite_run() stores each CI run; a failed latest run or a newer suite shows "Re-certifying".
--  2. Health on each tenant connection (connected / attention / failing / not_tested), written ONLY by the server
--     in the same transaction as the test or run that decides it (connector_record_test, connector_finish_run).
--  3. connector_inbound_events: inbound webhook events, deduped per connector; the endpoint id resolves the
--     connector and tenant (callers can't choose them).
--  4. connector_outbox: outbound deliveries, retries with backoff, DLQ (status 'dead') and replay.
--  5. connector_jobs: sync job queue (claim with SKIP LOCKED); connector_tick() enqueues due schedules and kicks
--     the connector-worker via pg_net (Vault: connector_worker_url / connector_worker_key; no-op if missing).
--  6. connector_ingest_batch(): upserts mapped rows into the connection's published schema table, idempotent by
--     record key (ledger connector_record_keys), tenant + environment always from the connector row.

-- ---------------------------------------------------------------- 1. catalogue + certification
CREATE TABLE IF NOT EXISTS public.connector_types (
  key text PRIMARY KEY,
  name text NOT NULL,
  category text NOT NULL,
  directions text[] NOT NULL,
  phase int NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  suite_version text NOT NULL DEFAULT '1.0.0',
  certified_at timestamptz,
  certified_suite_version text,
  report_sha text,
  last_suite_run_at timestamptz,
  last_suite_passed boolean,
  last_suite_counts jsonb NOT NULL DEFAULT '{}'::jsonb,
  sort int NOT NULL DEFAULT 100
);
ALTER TABLE public.connector_types ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS connector_types_read ON public.connector_types;
CREATE POLICY connector_types_read ON public.connector_types FOR SELECT TO authenticated USING (true);
REVOKE ALL ON public.connector_types FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE 'REVOKE ALL ON public.connector_types FROM anon'; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON public.connector_types FROM authenticated';
    EXECUTE 'GRANT SELECT ON public.connector_types TO authenticated';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN EXECUTE 'GRANT ALL ON public.connector_types TO service_role'; END IF;
END $$;

INSERT INTO public.connector_types (key, name, category, directions, phase, sort) VALUES
  ('webhook_in',  'Inbound webhook',       'Webhooks & APIs', ARRAY['pull'],         1, 10),
  ('webhook_out', 'Outbound webhook',      'Webhooks & APIs', ARRAY['push'],         1, 20),
  ('rest_pull',   'REST API (pull)',       'Webhooks & APIs', ARRAY['pull'],         1, 30),
  ('rest_push',   'REST API (push)',       'Webhooks & APIs', ARRAY['push'],         1, 40),
  ('csv_upload',  'CSV / Excel upload',    'Files',           ARRAY['pull'],         1, 50),
  ('sftp',        'SFTP',                  'Files',           ARRAY['pull','push'],  2, 60),
  ('s3',          'Amazon S3 / compatible','Files',           ARRAY['pull','push'],  2, 70),
  ('database',    'PostgreSQL / MySQL',    'Databases',       ARRAY['pull'],         2, 80),
  ('google_sheets','Google Sheets',        'Productivity',    ARRAY['pull','push'],  2, 90),
  ('google_drive','Google Drive',          'Files',           ARRAY['pull'],         2, 100),
  ('shopify',     'Shopify',               'Commerce',        ARRAY['pull','push'],  3, 110),
  ('woocommerce', 'WooCommerce',           'Commerce',        ARRAY['pull','push'],  3, 120),
  ('razorpay',    'Razorpay',              'Payments',        ARRAY['pull'],         3, 130),
  ('meta_leads',  'Meta Lead Ads',         'Advertising',     ARRAY['pull'],         3, 140),
  ('zoho_crm',    'Zoho CRM',              'CRM',             ARRAY['pull','push'],  3, 150)
ON CONFLICT (key) DO UPDATE SET name = EXCLUDED.name, category = EXCLUDED.category, directions = EXCLUDED.directions,
  phase = EXCLUDED.phase, sort = EXCLUDED.sort;

CREATE OR REPLACE FUNCTION public.connector_certification_state(t public.connector_types)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN t.certified_at IS NULL THEN 'not_certified'
    WHEN t.last_suite_passed IS FALSE OR t.certified_suite_version IS DISTINCT FROM t.suite_version THEN 'recertifying'
    ELSE 'certified' END;
$$;

CREATE OR REPLACE FUNCTION public.record_suite_run(p_key text, p_suite_version text, p_passed boolean, p_counts jsonb DEFAULT '{}'::jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE public.connector_types SET last_suite_run_at = now(), last_suite_passed = p_passed,
    last_suite_counts = COALESCE(p_counts, '{}'::jsonb), suite_version = COALESCE(NULLIF(p_suite_version, ''), suite_version)
  WHERE key = p_key;
  IF NOT FOUND THEN RAISE EXCEPTION 'unknown connector type %', p_key; END IF;
END $$;

-- Certify: only after a passing latest suite run of the same version, and with the signed report's commit SHA.
CREATE OR REPLACE FUNCTION public.certify_connector_type(p_key text, p_suite_version text, p_report_sha text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE t public.connector_types;
BEGIN
  SELECT * INTO t FROM public.connector_types WHERE key = p_key FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'unknown connector type %', p_key; END IF;
  IF t.last_suite_passed IS NOT TRUE OR t.suite_version <> p_suite_version THEN
    RAISE EXCEPTION 'cannot certify %: latest suite run (v%) has not passed', p_key, t.suite_version;
  END IF;
  IF COALESCE(p_report_sha, '') !~ '^[0-9a-f]{7,40}$' THEN RAISE EXCEPTION 'report_sha must be the commit of the signed report'; END IF;
  UPDATE public.connector_types SET certified_at = now(), certified_suite_version = p_suite_version, report_sha = p_report_sha WHERE key = p_key;
  RETURN 'certified';
END $$;

-- ---------------------------------------------------------------- 2. connection health
ALTER TABLE public.connectors
  ADD COLUMN IF NOT EXISTS health text NOT NULL DEFAULT 'not_tested',
  ADD COLUMN IF NOT EXISTS health_reason text,
  ADD COLUMN IF NOT EXISTS last_test_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_test_ok boolean,
  ADD COLUMN IF NOT EXISTS last_success_at timestamptz,
  ADD COLUMN IF NOT EXISTS consecutive_failures int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS sync_cursor jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS sync_every_minutes int,
  ADD COLUMN IF NOT EXISTS next_sync_at timestamptz,
  ADD COLUMN IF NOT EXISTS inbound_endpoint_id uuid DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX IF NOT EXISTS uq_connectors_inbound_endpoint ON public.connectors (inbound_endpoint_id);
DO $$ BEGIN
  ALTER TABLE public.connectors DROP CONSTRAINT IF EXISTS connectors_direction_check;
  ALTER TABLE public.connectors ADD CONSTRAINT connectors_direction_check CHECK (direction IN ('inbound', 'outbound', 'both'));
  ALTER TABLE public.connectors DROP CONSTRAINT IF EXISTS connectors_health_check;
  ALTER TABLE public.connectors ADD CONSTRAINT connectors_health_check CHECK (health IN ('not_tested', 'connected', 'attention', 'failing'));
  ALTER TABLE public.connectors DROP CONSTRAINT IF EXISTS connectors_sync_every_check;
  ALTER TABLE public.connectors ADD CONSTRAINT connectors_sync_every_check CHECK (sync_every_minutes IS NULL OR sync_every_minutes BETWEEN 15 AND 10080);
END $$;

-- Members must not be able to set health / test results / cursors themselves (only the server decides green).
CREATE OR REPLACE FUNCTION public.connectors_protect_server_columns()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('role', true) = 'authenticated' OR current_user = 'authenticated' THEN
    IF TG_OP = 'INSERT' THEN
      NEW.health := 'not_tested'; NEW.health_reason := NULL; NEW.last_test_at := NULL; NEW.last_test_ok := NULL;
      NEW.last_success_at := NULL; NEW.consecutive_failures := 0; NEW.sync_cursor := '{}'::jsonb; NEW.secret_hints := '{}'::jsonb;
      NEW.inbound_endpoint_id := gen_random_uuid();
    ELSE
      NEW.health := OLD.health; NEW.health_reason := OLD.health_reason; NEW.last_test_at := OLD.last_test_at;
      NEW.last_test_ok := OLD.last_test_ok; NEW.last_success_at := OLD.last_success_at;
      NEW.consecutive_failures := OLD.consecutive_failures; NEW.sync_cursor := OLD.sync_cursor;
      NEW.inbound_endpoint_id := OLD.inbound_endpoint_id; NEW.tenant_id := OLD.tenant_id;
      -- secret_hints may change only through the scrub trigger (pending) — never to arbitrary text
      IF NEW.secret_hints IS DISTINCT FROM OLD.secret_hints AND NOT (NEW.config IS DISTINCT FROM OLD.config) THEN
        NEW.secret_hints := OLD.secret_hints;
      END IF;
      -- a config change invalidates the last test: back to "needs a test" (never stays green on new settings)
      IF NEW.config IS DISTINCT FROM OLD.config AND OLD.health = 'connected' THEN
        NEW.health := 'attention'; NEW.health_reason := 'Settings changed — run Test connection';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_connectors_protect ON public.connectors;
-- Named to sort before trg_connectors_scrub_secrets? No: order is alphabetical; protect runs first ("p" < "s").
CREATE TRIGGER trg_connectors_protect BEFORE INSERT OR UPDATE ON public.connectors
  FOR EACH ROW EXECUTE FUNCTION public.connectors_protect_server_columns();

ALTER TABLE public.connector_runs
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'sync',
  ADD COLUMN IF NOT EXISTS trigger text NOT NULL DEFAULT 'schedule',
  ADD COLUMN IF NOT EXISTS rows_in int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS rows_out int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS rows_rejected int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS bytes bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS error_code text,
  ADD COLUMN IF NOT EXISTS message text,
  ADD COLUMN IF NOT EXISTS drift jsonb;

-- Health rules (also documented in the spec §3).
CREATE OR REPLACE FUNCTION public.connector_health_for(p_ok boolean, p_code text, p_failures int, p_rejected int)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN p_ok AND COALESCE(p_rejected, 0) = 0 THEN 'connected'
    WHEN p_ok THEN 'attention'                                        -- partial: some rows rejected
    WHEN p_code IN ('auth', 'config', 'blocked', 'not_found') THEN 'failing'
    WHEN COALESCE(p_failures, 0) >= 3 THEN 'failing'
    ELSE 'attention' END;                                            -- transient: timeout / 429 / 5xx / network
$$;

CREATE OR REPLACE FUNCTION public.connector_record_test(p_connector uuid, p_ok boolean, p_code text, p_message text, p_checks jsonb, p_latency_ms int)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c public.connectors; h text;
BEGIN
  SELECT * INTO c FROM public.connectors WHERE id = p_connector FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'unknown connector'; END IF;
  IF p_ok THEN
    -- A passing test alone is green only if the last run did not fail (or there has been no run yet).
    h := CASE WHEN c.consecutive_failures > 0 THEN 'attention' ELSE 'connected' END;
  ELSE
    h := CASE WHEN p_code IN ('timeout', 'network', 'rate_limited', 'server') THEN 'attention' ELSE 'failing' END;
  END IF;
  UPDATE public.connectors SET last_test_at = now(), last_test_ok = p_ok, health = h,
    health_reason = CASE WHEN p_ok AND h = 'connected' THEN NULL WHEN p_ok THEN 'Test passed; last sync failed — run a sync' ELSE left(p_message, 300) END
  WHERE id = p_connector;
  INSERT INTO public.connector_test_logs (tenant_id, environment, connector_id, test_type, status, latency_ms, message, details)
  VALUES (c.tenant_id, c.environment, c.id, 'connection', CASE WHEN p_ok THEN 'success' ELSE 'failed' END, p_latency_ms, left(p_message, 500), COALESCE(p_checks, '[]'::jsonb));
  RETURN h;
END $$;

CREATE OR REPLACE FUNCTION public.connector_start_run(p_connector uuid, p_kind text, p_trigger text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r uuid;
BEGIN
  INSERT INTO public.connector_runs (connector_id, status, kind, trigger) VALUES (p_connector, 'running', COALESCE(p_kind, 'sync'), COALESCE(p_trigger, 'manual'))
  RETURNING id INTO r;
  RETURN r;
END $$;

CREATE OR REPLACE FUNCTION public.connector_finish_run(p_run uuid, p_ok boolean, p_rows_in int, p_rows_out int, p_rejected int,
  p_bytes bigint, p_code text, p_message text, p_cursor jsonb, p_errors jsonb DEFAULT '[]'::jsonb, p_drift jsonb DEFAULT NULL)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE run public.connector_runs; c public.connectors; fails int; h text; partial boolean;
BEGIN
  SELECT * INTO run FROM public.connector_runs WHERE id = p_run FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'unknown run'; END IF;
  IF run.status <> 'running' THEN RETURN NULL; END IF;  -- finishing twice is a no-op
  SELECT * INTO c FROM public.connectors WHERE id = run.connector_id FOR UPDATE;
  fails := CASE WHEN p_ok THEN 0 ELSE c.consecutive_failures + 1 END;
  partial := p_ok AND COALESCE(p_rejected, 0) > 0;
  h := public.connector_health_for(p_ok, p_code, fails, p_rejected);
  IF p_ok AND c.last_test_ok IS NOT TRUE THEN h := 'attention'; END IF;           -- never green without a passing test
  IF p_ok AND p_drift IS NOT NULL AND p_drift <> '{}'::jsonb THEN h := 'attention'; END IF;
  UPDATE public.connector_runs SET status = CASE WHEN NOT p_ok THEN 'failed' WHEN partial THEN 'partial' ELSE 'success' END,
    completed_at = now(), rows_in = COALESCE(p_rows_in, 0), rows_out = COALESCE(p_rows_out, 0), rows_rejected = COALESCE(p_rejected, 0),
    records_processed = COALESCE(p_rows_in, 0) + COALESCE(p_rows_out, 0), records_failed = COALESCE(p_rejected, 0),
    bytes = COALESCE(p_bytes, 0), error_code = p_code, message = left(p_message, 500),
    error_log = (SELECT COALESCE(jsonb_agg(e), '[]'::jsonb) FROM (SELECT e FROM jsonb_array_elements(COALESCE(p_errors, '[]'::jsonb)) e LIMIT 100) x),
    drift = p_drift
  WHERE id = p_run;
  UPDATE public.connectors SET consecutive_failures = fails, health = h,
    health_reason = CASE
      WHEN h = 'connected' THEN NULL
      WHEN NOT p_ok THEN left(COALESCE(p_message, 'Sync failed'), 300)
      WHEN c.last_test_ok IS NOT TRUE THEN 'Sync ran, but Test connection has not passed'
      WHEN p_drift IS NOT NULL AND p_drift <> '{}'::jsonb THEN 'Source columns changed — review the mapping'
      ELSE format('%s rows rejected in the last sync', p_rejected) END,
    last_success_at = CASE WHEN p_ok THEN now() ELSE last_success_at END,
    last_sync_at = now(),
    sync_cursor = CASE WHEN p_cursor IS NOT NULL THEN p_cursor ELSE sync_cursor END,
    next_sync_at = CASE WHEN sync_every_minutes IS NOT NULL
      THEN now() + make_interval(mins => sync_every_minutes * CASE WHEN p_ok THEN 1 ELSE LEAST(8, power(2, LEAST(fails, 3))::int) END) END,
    status = CASE WHEN fails >= 10 THEN 'paused' ELSE status END
  WHERE id = c.id;
  RETURN h;
END $$;

-- Effective health for display: green goes amber when the last passing test is older than 30 days.
CREATE OR REPLACE FUNCTION public.connector_effective_health(c public.connectors)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN c.health = 'connected' AND (c.last_test_at IS NULL OR c.last_test_at < now() - interval '30 days') THEN 'attention' ELSE c.health END;
$$;

-- ---------------------------------------------------------------- 3. inbound events
CREATE TABLE IF NOT EXISTS public.connector_inbound_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  connector_id uuid NOT NULL REFERENCES public.connectors(id) ON DELETE CASCADE,
  event_id text NOT NULL,
  topic text,
  payload jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  UNIQUE (connector_id, event_id)
);
CREATE INDEX IF NOT EXISTS idx_connector_inbound_tenant ON public.connector_inbound_events (tenant_id, received_at DESC);
ALTER TABLE public.connector_inbound_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS connector_inbound_member_read ON public.connector_inbound_events;
CREATE POLICY connector_inbound_member_read ON public.connector_inbound_events FOR SELECT TO authenticated
  USING (tenant_id IN (SELECT public.user_tenant_ids()));

-- Endpoint lookup for the public receiver (service role): no secret, no tenant choice by the caller.
CREATE OR REPLACE FUNCTION public.connector_endpoint(p_endpoint uuid)
RETURNS TABLE (connector_id uuid, tenant_id uuid, connector_type text, status text, config jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT c.id, c.tenant_id, c.connector_type, c.status, c.config FROM public.connectors c
  JOIN public.tenants t ON t.id = c.tenant_id
  WHERE c.inbound_endpoint_id = p_endpoint
    AND COALESCE((to_jsonb(t) ->> 'status'), 'active') NOT IN ('suspended', 'deleted');
$$;

CREATE OR REPLACE FUNCTION public.connector_record_inbound(p_endpoint uuid, p_event_id text, p_topic text, p_payload jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c record; n int;
BEGIN
  SELECT id, tenant_id INTO c FROM public.connectors WHERE inbound_endpoint_id = p_endpoint AND status = 'active';
  IF NOT FOUND THEN RAISE EXCEPTION 'unknown endpoint'; END IF;
  INSERT INTO public.connector_inbound_events (tenant_id, connector_id, event_id, topic, payload)
  VALUES (c.tenant_id, c.id, left(p_event_id, 200), left(p_topic, 100), p_payload)
  ON CONFLICT (connector_id, event_id) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n = 1 THEN
    UPDATE public.connectors SET last_sync_at = now(), last_success_at = now(),
      health = CASE WHEN last_test_ok THEN 'connected' ELSE health END,
      health_reason = CASE WHEN last_test_ok THEN NULL ELSE health_reason END, consecutive_failures = 0
    WHERE id = c.id;
    INSERT INTO public.connector_jobs (tenant_id, connector_id, kind) VALUES (c.tenant_id, c.id, 'inbound')
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN n = 1;
END $$;

-- ---------------------------------------------------------------- 4. outbox + DLQ
CREATE TABLE IF NOT EXISTS public.connector_outbox (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  connector_id uuid NOT NULL REFERENCES public.connectors(id) ON DELETE CASCADE,
  event_id text NOT NULL,
  topic text NOT NULL DEFAULT 'marbee.record',
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sending', 'delivered', 'dead')),
  attempts int NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz,
  last_status int,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz,
  UNIQUE (connector_id, event_id)
);
CREATE INDEX IF NOT EXISTS idx_connector_outbox_due ON public.connector_outbox (next_attempt_at) WHERE status IN ('queued', 'sending');
ALTER TABLE public.connector_outbox ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS connector_outbox_member_read ON public.connector_outbox;
CREATE POLICY connector_outbox_member_read ON public.connector_outbox FOR SELECT TO authenticated
  USING (tenant_id IN (SELECT public.user_tenant_ids()));

CREATE OR REPLACE FUNCTION public.connector_outbox_enqueue(p_connector uuid, p_event_id text, p_topic text, p_payload jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE t uuid; n int;
BEGIN
  SELECT tenant_id INTO t FROM public.connectors WHERE id = p_connector AND status = 'active';
  IF t IS NULL THEN RAISE EXCEPTION 'unknown or inactive connector'; END IF;
  IF octet_length(p_payload::text) > 262144 THEN RAISE EXCEPTION 'payload larger than 256 KB'; END IF;
  INSERT INTO public.connector_outbox (tenant_id, connector_id, event_id, topic, payload)
  VALUES (t, p_connector, p_event_id, COALESCE(NULLIF(p_topic, ''), 'marbee.record'), p_payload)
  ON CONFLICT (connector_id, event_id) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n = 1;
END $$;

CREATE OR REPLACE FUNCTION public.connector_outbox_claim(p_limit int DEFAULT 50)
RETURNS SETOF public.connector_outbox LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE public.connector_outbox o SET status = 'sending', locked_until = now() + interval '2 minutes'
  WHERE o.id IN (
    SELECT id FROM public.connector_outbox
    WHERE (status = 'queued' AND next_attempt_at <= now()) OR (status = 'sending' AND locked_until < now())
    ORDER BY next_attempt_at LIMIT GREATEST(1, LEAST(p_limit, 500)) FOR UPDATE SKIP LOCKED)
  RETURNING o.*;
$$;

CREATE OR REPLACE FUNCTION public.connector_outbox_complete(p_id bigint, p_outcome text, p_status int, p_error text, p_retry_ms int)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE o public.connector_outbox;
BEGIN
  SELECT * INTO o FROM public.connector_outbox WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR o.status <> 'sending' THEN RETURN; END IF;
  IF p_outcome = 'delivered' THEN
    UPDATE public.connector_outbox SET status = 'delivered', attempts = attempts + 1, last_status = p_status, last_error = NULL, delivered_at = now(), locked_until = NULL WHERE id = p_id;
    UPDATE public.connectors SET last_success_at = now(), last_sync_at = now(), consecutive_failures = 0,
      health = CASE WHEN last_test_ok THEN 'connected' ELSE 'attention' END,
      health_reason = CASE WHEN last_test_ok THEN NULL ELSE 'Delivered, but Test connection has not passed' END
    WHERE id = o.connector_id;
  ELSIF p_outcome = 'retry' THEN
    UPDATE public.connector_outbox SET status = 'queued', attempts = attempts + 1, last_status = p_status, last_error = left(p_error, 300),
      next_attempt_at = now() + make_interval(secs => GREATEST(1, LEAST(COALESCE(p_retry_ms, 60000), 3600000)) / 1000.0), locked_until = NULL WHERE id = p_id;
    UPDATE public.connectors SET health = CASE WHEN health = 'failing' THEN health ELSE 'attention' END,
      health_reason = left('Delivery retrying: ' || COALESCE(p_error, ''), 300) WHERE id = o.connector_id;
  ELSE
    UPDATE public.connector_outbox SET status = 'dead', attempts = attempts + 1, last_status = p_status, last_error = left(p_error, 300), locked_until = NULL WHERE id = p_id;
    UPDATE public.connectors SET consecutive_failures = consecutive_failures + 1, health = 'failing',
      health_reason = left('Delivery failed (in DLQ): ' || COALESCE(p_error, ''), 300) WHERE id = o.connector_id;
  END IF;
END $$;

-- Replay one dead delivery (members with connectors.manage; checked here because it's SECURITY DEFINER).
CREATE OR REPLACE FUNCTION public.connector_outbox_replay(p_id bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE o public.connector_outbox;
BEGIN
  SELECT * INTO o FROM public.connector_outbox WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not found'; END IF;
  IF auth.uid() IS NOT NULL AND NOT public.user_has_permission(o.tenant_id, 'connectors.manage') THEN RAISE EXCEPTION 'not found'; END IF;
  IF o.status <> 'dead' THEN RETURN false; END IF;
  UPDATE public.connector_outbox SET status = 'queued', attempts = 0, next_attempt_at = now(), last_error = NULL WHERE id = p_id;
  RETURN true;
END $$;

-- ---------------------------------------------------------------- 5. job queue + tick
CREATE TABLE IF NOT EXISTS public.connector_jobs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  connector_id uuid NOT NULL REFERENCES public.connectors(id) ON DELETE CASCADE,
  kind text NOT NULL DEFAULT 'sync' CHECK (kind IN ('sync', 'inbound', 'test')),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
  trigger text NOT NULL DEFAULT 'schedule',
  locked_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
-- One open job per connector and kind: double clicks / overlapping ticks never run a sync twice.
CREATE UNIQUE INDEX IF NOT EXISTS uq_connector_jobs_open ON public.connector_jobs (connector_id, kind) WHERE status IN ('queued', 'running');
ALTER TABLE public.connector_jobs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS connector_jobs_member_read ON public.connector_jobs;
CREATE POLICY connector_jobs_member_read ON public.connector_jobs FOR SELECT TO authenticated USING (tenant_id IN (SELECT public.user_tenant_ids()));

-- Manual "Sync now" (members with connectors.manage; tenant from the connector row).
CREATE OR REPLACE FUNCTION public.connector_request_sync(p_connector uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c public.connectors; n int; running int;
BEGIN
  SELECT * INTO c FROM public.connectors WHERE id = p_connector;
  IF NOT FOUND OR NOT public.user_has_permission(c.tenant_id, 'connectors.manage') THEN RAISE EXCEPTION 'not found'; END IF;
  IF c.status <> 'active' THEN RAISE EXCEPTION 'connector is %', c.status; END IF;
  SELECT count(*) INTO running FROM public.connector_jobs WHERE tenant_id = c.tenant_id AND status IN ('queued', 'running');
  IF running >= 5 THEN RAISE EXCEPTION 'too many syncs queued for this workspace (max 5)'; END IF;
  INSERT INTO public.connector_jobs (tenant_id, connector_id, kind, trigger) VALUES (c.tenant_id, c.id, 'sync', 'manual') ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n = 1;
END $$;

-- Claim jobs, at most 2 running per workspace so one tenant can't starve the others.
CREATE OR REPLACE FUNCTION public.connector_jobs_claim(p_limit int DEFAULT 5)
RETURNS SETOF public.connector_jobs LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE public.connector_jobs SET status = 'queued', locked_until = NULL WHERE status = 'running' AND locked_until < now();
  RETURN QUERY
  UPDATE public.connector_jobs j SET status = 'running', locked_until = now() + interval '3 minutes'
  WHERE j.id IN (
    SELECT q.id FROM public.connector_jobs q
    WHERE q.status = 'queued'
      AND (SELECT count(*) FROM public.connector_jobs r WHERE r.tenant_id = q.tenant_id AND r.status = 'running') < 2
    ORDER BY q.created_at LIMIT GREATEST(1, LEAST(p_limit, 20)) FOR UPDATE SKIP LOCKED)
  RETURNING j.*;
END $$;

CREATE OR REPLACE FUNCTION public.connector_jobs_finish(p_job bigint, p_ok boolean, p_requeue boolean DEFAULT false)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE public.connector_jobs SET status = CASE WHEN p_requeue THEN 'queued' WHEN p_ok THEN 'done' ELSE 'failed' END,
    locked_until = NULL, finished_at = CASE WHEN p_requeue THEN NULL ELSE now() END WHERE id = p_job;
$$;

CREATE OR REPLACE FUNCTION public.connector_worker_kick()
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_url text; v_key text;
BEGIN
  IF to_regclass('vault.decrypted_secrets') IS NULL OR to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') IS NULL THEN RETURN false; END IF;
  EXECUTE $q$SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'connector_worker_url'$q$ INTO v_url;
  EXECUTE $q$SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'connector_worker_key'$q$ INTO v_key;
  IF v_url IS NULL OR v_key IS NULL THEN RETURN false; END IF;
  EXECUTE 'SELECT net.http_post(url := $1, body := $2, headers := $3, timeout_milliseconds := 60000)'
    USING v_url, '{}'::jsonb, jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key);
  RETURN true;
EXCEPTION WHEN others THEN
  RAISE NOTICE 'connector_worker_kick skipped: %', SQLERRM;
  RETURN false;
END $$;

CREATE OR REPLACE FUNCTION public.connector_tick()
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO public.connector_jobs (tenant_id, connector_id, kind, trigger)
  SELECT c.tenant_id, c.id, 'sync', 'schedule' FROM public.connectors c
  JOIN public.connector_types t ON t.key = c.connector_type AND t.enabled
  WHERE c.status = 'active' AND c.sync_every_minutes IS NOT NULL AND COALESCE(c.next_sync_at, '-infinity') <= now()
    AND t.certified_at IS NOT NULL                       -- uncertified types: manual runs only (spec §5)
  ON CONFLICT DO NOTHING;
  DELETE FROM public.connector_jobs WHERE status IN ('done', 'failed') AND finished_at < now() - interval '14 days';
  DELETE FROM public.connector_outbox WHERE status = 'delivered' AND delivered_at < now() - interval '14 days';
  DELETE FROM public.connector_inbound_events WHERE received_at < now() - interval '7 days' AND processed_at IS NOT NULL;
  IF EXISTS (SELECT 1 FROM public.connector_jobs WHERE status = 'queued')
     OR EXISTS (SELECT 1 FROM public.connector_outbox WHERE status IN ('queued', 'sending') AND next_attempt_at <= now()) THEN
    RETURN public.connector_worker_kick();
  END IF;
  RETURN false;
END $$;

DO $do$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE NOTICE 'pg_cron not installed — schedule public.connector_tick() yourself. Skipping.';
    RETURN;
  END IF;
  PERFORM cron.unschedule(jobname) FROM cron.job WHERE jobname = 'marbee_connector_tick';
  PERFORM cron.schedule('marbee_connector_tick', '* * * * *', $job$SELECT public.connector_tick();$job$);
END $do$;

-- ---------------------------------------------------------------- 6. idempotent ingest into the mapped schema
CREATE TABLE IF NOT EXISTS public.connector_record_keys (
  connector_id uuid NOT NULL REFERENCES public.connectors(id) ON DELETE CASCADE,
  record_key text NOT NULL,
  target_table text NOT NULL,
  target_id uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (connector_id, record_key)
);
ALTER TABLE public.connector_record_keys ENABLE ROW LEVEL SECURITY; -- no policies: service role only
REVOKE ALL ON public.connector_record_keys FROM PUBLIC;

-- p_rows: [{"key": "...", "row": {...mapped columns...}}]. Returns {"inserted":n,"updated":n,"rejected":[{"key","reason"}]}.
CREATE OR REPLACE FUNCTION public.connector_ingest_batch(p_connector uuid, p_rows jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  c public.connectors; tbl text; cols text[]; item jsonb; k text; r jsonb; tid uuid; n int;
  ins int := 0; upd int := 0; rej jsonb := '[]'::jsonb; clean jsonb; setlist text; collist text; vallist text;
BEGIN
  SELECT * INTO c FROM public.connectors WHERE id = p_connector;
  IF NOT FOUND THEN RAISE EXCEPTION 'unknown connector'; END IF;
  SELECT s.table_name INTO tbl FROM public.schema_definitions s
   WHERE s.id::text = c.config ->> 'target_schema_id' AND s.tenant_id = c.tenant_id AND s.environment = c.environment AND s.status = 'published';
  IF tbl IS NULL OR tbl !~ '^cs_[a-z0-9_]+$' THEN RAISE EXCEPTION 'connector has no published target schema in its workspace'; END IF;
  SELECT array_agg(column_name::text) INTO cols FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = tbl AND column_name NOT IN ('id', 'tenant_id', 'environment', 'created_at', 'updated_at');
  IF jsonb_array_length(COALESCE(p_rows, '[]'::jsonb)) > 1000 THEN RAISE EXCEPTION 'batch larger than 1000 rows'; END IF;

  FOR item IN SELECT * FROM jsonb_array_elements(COALESCE(p_rows, '[]'::jsonb)) LOOP
    k := left(item ->> 'key', 500); r := item -> 'row';
    IF k IS NULL OR k = '' OR r IS NULL OR jsonb_typeof(r) <> 'object' THEN
      rej := rej || jsonb_build_array(jsonb_build_object('key', k, 'reason', 'missing key or row')); CONTINUE;
    END IF;
    SELECT COALESCE(jsonb_object_agg(e.key, e.value), '{}'::jsonb) INTO clean FROM jsonb_each(r) e WHERE e.key = ANY(cols);
    IF clean = '{}'::jsonb THEN
      rej := rej || jsonb_build_array(jsonb_build_object('key', k, 'reason', 'no mapped columns match the schema')); CONTINUE;
    END IF;
    SELECT string_agg(format('%I', x), ','), string_agg(format('x.%I', x), ','), string_agg(format('%I = x.%I', x, x), ',')
      INTO collist, vallist, setlist FROM jsonb_object_keys(clean) x;
    BEGIN
      tid := NULL;
      SELECT target_id INTO tid FROM public.connector_record_keys WHERE connector_id = c.id AND record_key = k AND target_table = tbl;
      IF tid IS NOT NULL THEN
        EXECUTE format('UPDATE public.%I t SET %s FROM jsonb_populate_record(NULL::public.%I, $1) x WHERE t.id = $2 AND t.tenant_id = $3 AND t.environment = $4', tbl, setlist, tbl)
          USING clean, tid, c.tenant_id, c.environment;
        GET DIAGNOSTICS n = ROW_COUNT;
        IF n = 1 THEN upd := upd + 1; ELSE tid := NULL; END IF;   -- target row deleted since → insert again
      END IF;
      IF tid IS NULL THEN
        EXECUTE format('INSERT INTO public.%I (tenant_id, environment, %s) SELECT $2, $3, %s FROM jsonb_populate_record(NULL::public.%I, $1) x RETURNING id', tbl, collist, vallist, tbl)
          USING clean, c.tenant_id, c.environment INTO tid;
        INSERT INTO public.connector_record_keys (connector_id, record_key, target_table, target_id) VALUES (c.id, k, tbl, tid)
        ON CONFLICT (connector_id, record_key) DO UPDATE SET target_id = EXCLUDED.target_id, target_table = EXCLUDED.target_table, updated_at = now();
        ins := ins + 1;
      END IF;
    EXCEPTION WHEN others THEN
      rej := rej || jsonb_build_array(jsonb_build_object('key', k, 'reason', left(SQLERRM, 200)));
    END;
  END LOOP;
  RETURN jsonb_build_object('inserted', ins, 'updated', upd, 'rejected', rej);
END $$;

-- ---------------------------------------------------------------- grants
DO $$ DECLARE f text; BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.record_suite_run(text, text, boolean, jsonb)', 'public.certify_connector_type(text, text, text)',
    'public.connector_record_test(uuid, boolean, text, text, jsonb, int)', 'public.connector_start_run(uuid, text, text)',
    'public.connector_finish_run(uuid, boolean, int, int, int, bigint, text, text, jsonb, jsonb, jsonb)',
    'public.connector_endpoint(uuid)', 'public.connector_record_inbound(uuid, text, text, jsonb)',
    'public.connector_outbox_enqueue(uuid, text, text, jsonb)', 'public.connector_outbox_claim(int)',
    'public.connector_outbox_complete(bigint, text, int, text, int)', 'public.connector_jobs_claim(int)',
    'public.connector_jobs_finish(bigint, boolean, boolean)', 'public.connector_worker_kick()', 'public.connector_tick()',
    'public.connector_ingest_batch(uuid, jsonb)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon', f); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('REVOKE ALL ON FUNCTION %s FROM authenticated', f); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f); END IF;
  END LOOP;
  -- Member-callable (each checks connectors.manage inside):
  FOREACH f IN ARRAY ARRAY['public.connector_outbox_replay(bigint)', 'public.connector_request_sync(uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon', f); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f); END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'GRANT SELECT ON public.connector_inbound_events, public.connector_outbox, public.connector_jobs TO authenticated';
    EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON public.connector_inbound_events, public.connector_outbox, public.connector_jobs FROM authenticated';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE 'GRANT ALL ON public.connector_inbound_events, public.connector_outbox, public.connector_jobs, public.connector_record_keys TO service_role';
  END IF;
END $$;
