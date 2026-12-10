-- =============================================================================
-- MARBEE — 131 · RTM engine: event + dispatch logs, idempotency, rate windows, hourly stats (D-045)
--
-- rtm_events     one row per API call that reached the engine (accepted or rejected). The row IS the queue
--                item: status RECEIVED + next_attempt_at = due; PROCESSING + lease_until = claimed.
-- rtm_dispatches one row per (event, mapped template). Created with created_at = the event's received_at, so
--                (event_id, mapping_id, created_at) is a real unique key on the partitioned table.
-- Both are RANGE-partitioned by month (rtm_ensure_partitions creates 1 month back … 3 ahead; a DEFAULT
-- partition catches anything outside). Idempotency lives in a small non-partitioned table because a unique
-- index on a partitioned table must include the partition key (DBA-05).
--
-- No direct access for members (RLS on, a tenant policy for defence in depth, but no GRANT): payloads hold PII
-- and are read through RPCs that mask them (sql/133).
--
-- Re-runnable. Run after 130.
-- Rollback:
--   DROP TABLE IF EXISTS public.rtm_stats_hourly, public.rtm_rate_windows, public.rtm_idempotency_keys,
--     public.rtm_dispatches, public.rtm_events CASCADE;
--   DROP FUNCTION IF EXISTS public.rtm_ensure_partitions(INT, INT), public._rtm_stat(UUID, TEXT, TIMESTAMPTZ, TEXT, TEXT, TEXT, INT);
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.rtm_events (
  id                UUID NOT NULL DEFAULT gen_random_uuid(),
  received_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  tenant_id         UUID NOT NULL,
  environment       TEXT NOT NULL,
  source_id         UUID,                 -- NULL for console test events
  source_code       TEXT,
  event_type_id     UUID,
  event_name        TEXT NOT NULL,
  external_event_id TEXT,                 -- the caller's eventId
  customer_ref      TEXT,                 -- the caller's customerId
  customer_id       UUID,                 -- resolved Marbee customer
  event_ts          TIMESTAMPTZ,
  locale            TEXT,
  payload           JSONB,                -- full payload; nulled after 30 days (retention)
  payload_masked    JSONB,
  status            TEXT NOT NULL DEFAULT 'RECEIVED'
                    CHECK (status IN ('RECEIVED', 'PROCESSING', 'COMPLETED', 'PARTIAL', 'FAILED', 'NO_MAPPING', 'REJECTED', 'DEAD_LETTER')),
  error_code        TEXT,
  error_detail      TEXT,
  validation        JSONB,                -- [{field, message}] for rejected payloads
  attempts          INT NOT NULL DEFAULT 0,
  next_attempt_at   TIMESTAMPTZ,
  lease_until       TIMESTAMPTZ,
  is_test           BOOLEAN NOT NULL DEFAULT FALSE,
  history           JSONB NOT NULL DEFAULT '[]'::JSONB,   -- [{stage, at, detail?}]
  dispatch_count    INT NOT NULL DEFAULT 0,
  completed_at      TIMESTAMPTZ,
  PRIMARY KEY (id, received_at)
) PARTITION BY RANGE (received_at);

CREATE INDEX IF NOT EXISTS idx_rtm_events_feed ON public.rtm_events (tenant_id, environment, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_rtm_events_due ON public.rtm_events (next_attempt_at)
  WHERE status IN ('RECEIVED', 'PROCESSING');
CREATE INDEX IF NOT EXISTS idx_rtm_events_external ON public.rtm_events (tenant_id, external_event_id)
  WHERE external_event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_rtm_events_status ON public.rtm_events (tenant_id, environment, status, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_rtm_events_id ON public.rtm_events (id);

CREATE TABLE IF NOT EXISTS public.rtm_dispatches (
  id                  UUID NOT NULL DEFAULT gen_random_uuid(),
  created_at          TIMESTAMPTZ NOT NULL,       -- = rtm_events.received_at of its event
  event_id            UUID NOT NULL,
  tenant_id           UUID NOT NULL,
  environment         TEXT NOT NULL,
  mapping_id          UUID NOT NULL,
  template_id         UUID,
  template_version_id UUID,
  template_name       TEXT,
  template_version    INT,
  channel             TEXT NOT NULL,
  category            TEXT,
  customer_id         UUID,
  recipient_label     TEXT,
  rendered            JSONB,
  status              TEXT NOT NULL
                      CHECK (status IN ('SKIPPED', 'FAILED', 'SUPPRESSED', 'QUEUED', 'SENT', 'DELIVERED', 'DEAD_LETTER')),
  error_code          TEXT,
  error_detail        TEXT,
  provider            TEXT,
  provider_ref        TEXT,
  provider_response   JSONB,
  history             JSONB NOT NULL DEFAULT '[]'::JSONB,
  queued_at           TIMESTAMPTZ,
  sent_at             TIMESTAMPTZ,
  delivered_at        TIMESTAMPTZ,
  failed_at           TIMESTAMPTZ,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (id, created_at),
  UNIQUE (event_id, mapping_id, created_at)
) PARTITION BY RANGE (created_at);

CREATE INDEX IF NOT EXISTS idx_rtm_dispatches_event ON public.rtm_dispatches (event_id);
CREATE INDEX IF NOT EXISTS idx_rtm_dispatches_pending ON public.rtm_dispatches (updated_at)
  WHERE status IN ('QUEUED', 'SENT');
CREATE INDEX IF NOT EXISTS idx_rtm_dispatches_tenant ON public.rtm_dispatches (tenant_id, environment, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_rtm_dispatches_recipient ON public.rtm_dispatches (tenant_id, template_id, customer_id, created_at DESC)
  WHERE customer_id IS NOT NULL;

-- Partitions: monthly, plus a DEFAULT partition so an insert can never fail for a missing month.
CREATE OR REPLACE FUNCTION public.rtm_ensure_partitions(p_months_back INT DEFAULT 1, p_months_ahead INT DEFAULT 3)
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  t TEXT; m DATE; part TEXT; made INT := 0;
BEGIN
  FOREACH t IN ARRAY ARRAY['rtm_events', 'rtm_dispatches'] LOOP
    IF to_regclass('public.' || t || '_default') IS NULL THEN
      EXECUTE format('CREATE TABLE public.%I PARTITION OF public.%I DEFAULT', t || '_default', t);
    END IF;
    FOR i IN -p_months_back .. p_months_ahead LOOP
      m := (date_trunc('month', NOW() AT TIME ZONE 'UTC') + make_interval(months => i))::DATE;
      part := t || '_' || to_char(m, 'YYYYMM');
      IF to_regclass('public.' || part) IS NULL THEN
        BEGIN
          EXECUTE format('CREATE TABLE public.%I PARTITION OF public.%I FOR VALUES FROM (%L) TO (%L)',
            part, t, (m::TEXT || ' 00:00:00+00'), ((m + INTERVAL '1 month')::DATE::TEXT || ' 00:00:00+00'));
          made := made + 1;
        EXCEPTION WHEN others THEN
          -- Rows for that month already sit in the DEFAULT partition: keep them there (still queryable).
          RAISE NOTICE 'rtm_ensure_partitions: % not created (%)', part, SQLERRM;
        END;
      END IF;
    END LOOP;
  END LOOP;
  -- Supabase's default privileges grant new public tables to anon/authenticated, and RLS is NOT inherited by
  -- partitions: lock every partition down so the PII in them is reachable only through the parent's RPCs.
  FOR part IN
    SELECT c.relname FROM pg_inherits i
    JOIN pg_class c ON c.oid = i.inhrelid JOIN pg_class p ON p.oid = i.inhparent
    JOIN pg_namespace n ON n.oid = p.relnamespace
    WHERE n.nspname = 'public' AND p.relname IN ('rtm_events', 'rtm_dispatches')
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', part);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC', part);
    BEGIN
      EXECUTE format('REVOKE ALL ON public.%I FROM anon, authenticated', part);
    EXCEPTION WHEN undefined_object THEN NULL; END;
    EXECUTE format('GRANT ALL ON public.%I TO service_role', part);
  END LOOP;
  RETURN made;
END;
$$;
REVOKE ALL ON FUNCTION public.rtm_ensure_partitions(INT, INT) FROM PUBLIC;
DO $$ BEGIN EXECUTE 'REVOKE ALL ON FUNCTION public.rtm_ensure_partitions(INT, INT) FROM anon, authenticated';
EXCEPTION WHEN undefined_object THEN NULL; END $$;
GRANT EXECUTE ON FUNCTION public.rtm_ensure_partitions(INT, INT) TO service_role;
SELECT public.rtm_ensure_partitions(1, 3);

-- ---- Idempotency: one accepted event per (workspace, source, eventId), kept 7 days -------------
CREATE TABLE IF NOT EXISTS public.rtm_idempotency_keys (
  tenant_id         UUID NOT NULL,
  source_key        TEXT NOT NULL,        -- source id, or 'console'
  event_key         TEXT NOT NULL,        -- the caller's eventId
  event_id          UUID NOT NULL,
  event_received_at TIMESTAMPTZ NOT NULL,
  expires_at        TIMESTAMPTZ NOT NULL DEFAULT NOW() + INTERVAL '7 days',
  PRIMARY KEY (tenant_id, source_key, event_key)
);
CREATE INDEX IF NOT EXISTS idx_rtm_idempotency_expires ON public.rtm_idempotency_keys (expires_at);

-- ---- Rate windows: per-source per-second, per-source per-day, per-workspace per-day -------------
CREATE TABLE IF NOT EXISTS public.rtm_rate_windows (
  scope        TEXT NOT NULL,             -- 'src:<uuid>:s' | 'src:<uuid>:d' | 'ten:<uuid>:d'
  window_start TIMESTAMPTZ NOT NULL,
  count        INT NOT NULL DEFAULT 0,
  PRIMARY KEY (scope, window_start)
);

-- ---- Hourly stats (dashboard; updated in the same transaction as every state change) -------------
CREATE TABLE IF NOT EXISTS public.rtm_stats_hourly (
  tenant_id   UUID NOT NULL,
  environment TEXT NOT NULL,
  hour        TIMESTAMPTZ NOT NULL,
  event_name  TEXT NOT NULL,
  channel     TEXT NOT NULL DEFAULT '',   -- '' = event-level counters
  received    BIGINT NOT NULL DEFAULT 0,  -- accepted by the API
  rejected    BIGINT NOT NULL DEFAULT 0,
  processed   BIGINT NOT NULL DEFAULT 0,  -- reached a final event status other than REJECTED
  no_mapping  BIGINT NOT NULL DEFAULT 0,
  dead_letter BIGINT NOT NULL DEFAULT 0,
  dispatched  BIGINT NOT NULL DEFAULT 0,  -- dispatch rows created (any status)
  queued      BIGINT NOT NULL DEFAULT 0,  -- handed to a channel
  delivered   BIGINT NOT NULL DEFAULT 0,
  failed      BIGINT NOT NULL DEFAULT 0,
  suppressed  BIGINT NOT NULL DEFAULT 0,
  skipped     BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, environment, hour, event_name, channel)
);

CREATE OR REPLACE FUNCTION public._rtm_stat(
  p_tenant_id UUID, p_environment TEXT, p_at TIMESTAMPTZ, p_event_name TEXT, p_channel TEXT, p_metric TEXT, p_n INT DEFAULT 1
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_metric NOT IN ('received', 'rejected', 'processed', 'no_mapping', 'dead_letter', 'dispatched', 'queued',
                      'delivered', 'failed', 'suppressed', 'skipped') THEN
    RAISE EXCEPTION 'unknown metric %', p_metric;
  END IF;
  EXECUTE format(
    'INSERT INTO public.rtm_stats_hourly AS s (tenant_id, environment, hour, event_name, channel, %1$I)
     VALUES ($1, $2, date_trunc(''hour'', $3), $4, coalesce($5, ''''), $6)
     ON CONFLICT (tenant_id, environment, hour, event_name, channel) DO UPDATE SET %1$I = s.%1$I + EXCLUDED.%1$I', p_metric)
  USING p_tenant_id, p_environment, p_at, p_event_name, p_channel, p_n;
END;
$$;
REVOKE ALL ON FUNCTION public._rtm_stat(UUID, TEXT, TIMESTAMPTZ, TEXT, TEXT, TEXT, INT) FROM PUBLIC;
DO $$ BEGIN EXECUTE 'REVOKE ALL ON FUNCTION public._rtm_stat(UUID, TEXT, TIMESTAMPTZ, TEXT, TEXT, TEXT, INT) FROM anon, authenticated';
EXCEPTION WHEN undefined_object THEN NULL; END $$;

-- ---- RLS: on everywhere; a tenant read policy (defence in depth) but NO grant to members --------
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['rtm_events', 'rtm_dispatches', 'rtm_idempotency_keys', 'rtm_rate_windows', 'rtm_stats_hourly'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC', t);
    BEGIN
      EXECUTE format('REVOKE ALL ON public.%I FROM anon, authenticated', t);
    EXCEPTION WHEN undefined_object THEN NULL; END;
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['rtm_events', 'rtm_dispatches', 'rtm_stats_hourly'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_member_read', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (tenant_id IN (SELECT public.user_tenant_ids()))', t || '_member_read', t);
  END LOOP;
END $$;
