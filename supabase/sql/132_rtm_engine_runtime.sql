-- =============================================================================
-- MARBEE — 132 · RTM engine: runtime (D-045, spec §5)
--
-- Server-only functions (service_role; revoked from PUBLIC, anon and authenticated):
--   rtm_ingest_event(key_hash, envelope, masked)   API call → auth, rate limits, idempotency, registry + payload
--                                                  checks, insert the event (RECEIVED) — ONE round trip.
--   rtm_claim_events(limit, event_id)              lease due events (SKIP LOCKED) and return everything the
--                                                  worker needs: event, registry entry, mappings, templates, customer.
--   rtm_record_processing(event_id, attempt, res)  store the worker's plan, run eligibility (consent, exclusions,
--                                                  per-customer limit) and hand each message to its channel
--                                                  (Web Push: enqueue_web_push_internal, frozen API, D-023).
--   rtm_fail_event(event_id, attempt, …)           retry with exponential backoff, then DEAD_LETTER.
--   rtm_sync_deliveries(limit)                     Web Push outbox outcome → dispatch SENT / DELIVERED / FAILED.
--   rtm_worker_tick() / rtm_housekeeping()         pg_cron: every 10 s / daily.
--
-- Idempotency: (workspace, source, eventId) in rtm_idempotency_keys; each message's send key is
-- 'rtm:<event id>:<mapping id>' into the idempotent Web Push outbox, so a crash or retry never sends twice.
--
-- Needs: 95/96 (Web Push outbox), 91 (tenant_is_active), 130, 131. Vault secrets rtm_worker_url +
-- rtm_worker_key for the cron kick (without them the cron still syncs deliveries; it just can't start workers).
-- Re-runnable.
-- Rollback:
--   SELECT cron.unschedule(jobname) FROM cron.job WHERE jobname IN ('marbee_rtm_tick', 'marbee_rtm_housekeeping');
--   DROP FUNCTION IF EXISTS public.rtm_ingest_event(TEXT, JSONB, JSONB), public._rtm_accept(UUID, TEXT, UUID, TEXT, TEXT[], JSONB, JSONB, BOOLEAN),
--     public._rtm_validate_payload(JSONB, JSONB), public._rtm_value_error(JSONB, TEXT), public._rtm_rate_hit(TEXT, TIMESTAMPTZ, INT),
--     public._rtm_resolve_customer(UUID, TEXT, TEXT, JSONB), public.rtm_claim_events(INT, UUID),
--     public.rtm_record_processing(UUID, INT, JSONB), public.rtm_fail_event(UUID, INT, TEXT, TEXT, BOOLEAN),
--     public.rtm_sync_deliveries(INT), public.rtm_worker_kick(), public.rtm_worker_tick(), public.rtm_housekeeping(),
--     public._rtm_ref(UUID), public._rtm_finish_event(UUID, TIMESTAMPTZ);
-- =============================================================================

CREATE OR REPLACE FUNCTION public._rtm_ref(p_id UUID)
RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$ SELECT 'rtm_evt_' || replace(p_id::text, '-', '') $$;

-- ---- payload validation (mirror of validate.ts validatePayload; same messages) -------------------
CREATE OR REPLACE FUNCTION public._rtm_value_error(p_v JSONB, p_type TEXT)
RETURNS TEXT
LANGUAGE plpgsql IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE s TEXT; m TEXT[];
BEGIN
  IF jsonb_typeof(p_v) = 'string' THEN s := p_v #>> '{}'; END IF;
  CASE p_type
    WHEN 'string' THEN RETURN CASE WHEN s IS NOT NULL THEN NULL ELSE 'must be text' END;
    WHEN 'number' THEN RETURN CASE WHEN jsonb_typeof(p_v) = 'number' THEN NULL ELSE 'must be a number' END;
    WHEN 'integer' THEN RETURN CASE WHEN jsonb_typeof(p_v) = 'number' AND (p_v #>> '{}')::numeric = trunc((p_v #>> '{}')::numeric) THEN NULL ELSE 'must be a whole number' END;
    WHEN 'boolean' THEN RETURN CASE WHEN jsonb_typeof(p_v) = 'boolean' THEN NULL ELSE 'must be true or false' END;
    WHEN 'object' THEN RETURN CASE WHEN jsonb_typeof(p_v) = 'object' THEN NULL ELSE 'must be an object' END;
    WHEN 'array' THEN RETURN CASE WHEN jsonb_typeof(p_v) = 'array' THEN NULL ELSE 'must be a list' END;
    WHEN 'email' THEN RETURN CASE WHEN s ~ '^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$' THEN NULL ELSE 'must be an email address' END;
    WHEN 'phone' THEN RETURN CASE WHEN s ~ '^\+?[0-9][0-9 ()-]{5,19}$' AND length(regexp_replace(s, '\D', '', 'g')) >= 6 THEN NULL ELSE 'must be a phone number' END;
    WHEN 'url' THEN RETURN CASE WHEN s ~* '^https?://[^\s]+$' THEN NULL ELSE 'must be an http(s) link' END;
    WHEN 'time' THEN
      m := regexp_match(coalesce(s, ''), '^(\d{1,2}):(\d{2})(?::(\d{2}))?$');
      RETURN CASE WHEN m IS NOT NULL AND m[1]::int < 24 AND m[2]::int < 60 THEN NULL ELSE 'must be a time like 08:30' END;
    WHEN 'date' THEN
      IF coalesce(s, '') !~ '^\d{4}-\d{2}-\d{2}$' THEN RETURN 'must be a date like 2026-12-15'; END IF;
      BEGIN
        IF to_char(s::date, 'YYYY-MM-DD') <> s THEN RETURN 'is not a real date'; END IF;
      EXCEPTION WHEN others THEN RETURN 'is not a real date';
      END;
      RETURN NULL;
    WHEN 'datetime' THEN
      IF coalesce(s, '') !~ '^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}' THEN RETURN 'must be an ISO date-time'; END IF;
      BEGIN PERFORM s::timestamptz; EXCEPTION WHEN others THEN RETURN 'must be an ISO date-time'; END;
      RETURN NULL;
    ELSE RETURN NULL;
  END CASE;
END;
$$;

CREATE OR REPLACE FUNCTION public._rtm_validate_payload(p_schema JSONB, p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE f JSONB; v JSONB; p TEXT; e TEXT; out JSONB := '[]'::JSONB;
BEGIN
  FOR f IN SELECT * FROM jsonb_array_elements(coalesce(p_schema, '[]'::JSONB)) LOOP
    p := f->>'path';
    CONTINUE WHEN p IS NULL OR p = '';
    v := p_payload #> string_to_array(p, '.');
    IF v IS NULL OR jsonb_typeof(v) = 'null' OR (jsonb_typeof(v) = 'string' AND btrim(v #>> '{}') = '') THEN
      IF coalesce((f->>'required')::boolean, FALSE) THEN
        out := out || jsonb_build_array(jsonb_build_object('field', 'payload.' || p, 'message', p || ' is required'));
      END IF;
      CONTINUE;
    END IF;
    e := public._rtm_value_error(v, f->>'type');
    IF e IS NOT NULL THEN
      out := out || jsonb_build_array(jsonb_build_object('field', 'payload.' || p, 'message', p || ' ' || e));
    END IF;
  END LOOP;
  RETURN out;
END;
$$;

-- ---- rate windows --------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._rtm_rate_hit(p_scope TEXT, p_window TIMESTAMPTZ, p_limit INT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE n INT;
BEGIN
  INSERT INTO public.rtm_rate_windows AS w (scope, window_start, count) VALUES (p_scope, p_window, 1)
  ON CONFLICT (scope, window_start) DO UPDATE SET count = w.count + 1
  RETURNING count INTO n;
  RETURN n <= p_limit;
END;
$$;

-- ---- customer resolution ---------------------------------------------------------------------------
-- customerId → (1) a Marbee customer id in this workspace, (2) customer_identities.external_id,
-- (3) payload email / mobile. Never creates a customer (decision C, D-045).
CREATE OR REPLACE FUNCTION public._rtm_resolve_customer(p_tenant_id UUID, p_environment TEXT, p_ref TEXT, p_payload JSONB)
RETURNS UUID
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE v UUID; em TEXT; mob TEXT;
BEGIN
  IF p_ref IS NOT NULL THEN
    IF p_ref ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      SELECT id INTO v FROM public.customers
      WHERE id = p_ref::uuid AND tenant_id = p_tenant_id AND environment = p_environment AND deleted_at IS NULL;
      IF v IS NOT NULL THEN RETURN v; END IF;
    END IF;
    SELECT ci.customer_id INTO v FROM public.customer_identities ci
    JOIN public.customers c ON c.id = ci.customer_id AND c.deleted_at IS NULL
    WHERE ci.tenant_id = p_tenant_id AND ci.environment = p_environment AND ci.external_id = p_ref
    ORDER BY ci.created_at DESC LIMIT 1;
    IF v IS NOT NULL THEN RETURN v; END IF;
  END IF;
  em := lower(btrim(coalesce(p_payload->>'email', p_payload #>> '{customer,email}')));
  IF em IS NOT NULL AND em <> '' THEN
    SELECT id INTO v FROM public.customers
    WHERE tenant_id = p_tenant_id AND environment = p_environment AND email = em AND deleted_at IS NULL
    ORDER BY created_at LIMIT 1;
    IF v IS NOT NULL THEN RETURN v; END IF;
  END IF;
  mob := btrim(coalesce(p_payload->>'mobile', p_payload->>'phone', p_payload #>> '{customer,mobile}'));
  IF mob IS NOT NULL AND mob <> '' THEN
    SELECT id INTO v FROM public.customers
    WHERE tenant_id = p_tenant_id AND environment = p_environment AND deleted_at IS NULL
      AND (mobile = mob OR regexp_replace(mobile, '\D', '', 'g') = regexp_replace(mob, '\D', '', 'g'))
    ORDER BY created_at LIMIT 1;
  END IF;
  RETURN v;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_customer_identities_external
  ON public.customer_identities (tenant_id, environment, external_id) WHERE external_id IS NOT NULL;

-- ---- accept (shared by the API and the console's "Send test event") ----------------------------------
CREATE OR REPLACE FUNCTION public._rtm_accept(
  p_tenant_id UUID, p_environment TEXT, p_source_id UUID, p_source_code TEXT, p_allowed_events TEXT[],
  p_envelope JSONB, p_masked JSONB, p_is_test BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_name TEXT := p_envelope->>'eventName';
  v_ext  TEXT := nullif(p_envelope->>'eventId', '');
  v_srckey TEXT := coalesce(p_source_id::text, 'console');
  v_id UUID := gen_random_uuid();
  v_now TIMESTAMPTZ := clock_timestamp();
  v_et public.rtm_event_types%ROWTYPE;
  v_errs JSONB;
  v_code TEXT;
  v_dup RECORD;
  v_ts TIMESTAMPTZ;
  v_got INT;
BEGIN
  -- Duplicate? (only ACCEPTED events reserve an eventId, so a rejected call can be fixed and resent)
  IF v_ext IS NOT NULL THEN
    SELECT event_id, event_received_at INTO v_dup FROM public.rtm_idempotency_keys
    WHERE tenant_id = p_tenant_id AND source_key = v_srckey AND event_key = v_ext AND expires_at > NOW();
    IF FOUND THEN
      RETURN jsonb_build_object('http', 200, 'success', TRUE, 'status', 'DUPLICATE', 'eventId', v_ext,
        'referenceId', public._rtm_ref(v_dup.event_id), 'receivedAt', v_dup.event_received_at,
        'message', 'Event already received; not processed again', 'process', FALSE);
    END IF;
  END IF;

  SELECT * INTO v_et FROM public.rtm_event_types
  WHERE tenant_id = p_tenant_id AND environment = p_environment AND event_name = v_name;
  IF NOT FOUND THEN v_code := 'EVENT_UNKNOWN';
  ELSIF v_et.status <> 'active' THEN v_code := 'EVENT_INACTIVE';
  ELSIF p_allowed_events IS NOT NULL AND NOT (v_name = ANY (p_allowed_events)) THEN v_code := 'EVENT_NOT_ALLOWED_FOR_SOURCE';
  ELSE
    v_errs := public._rtm_validate_payload(v_et.payload_schema, coalesce(p_envelope->'payload', '{}'::JSONB));
    IF jsonb_array_length(v_errs) > 0 THEN v_code := 'PAYLOAD_INVALID'; END IF;
  END IF;

  BEGIN v_ts := (p_envelope->>'timestamp')::timestamptz; EXCEPTION WHEN others THEN v_ts := NULL; END;

  IF v_code IS NOT NULL THEN
    INSERT INTO public.rtm_events (id, received_at, tenant_id, environment, source_id, source_code, event_type_id, event_name,
      external_event_id, customer_ref, event_ts, locale, payload, payload_masked, status, error_code, error_detail, validation,
      is_test, history, completed_at)
    VALUES (v_id, v_now, p_tenant_id, p_environment, p_source_id, p_source_code, v_et.id, v_name, v_ext,
      p_envelope->>'customerId', v_ts, p_envelope->>'locale', NULL, p_masked, 'REJECTED', v_code,
      CASE v_code WHEN 'EVENT_UNKNOWN' THEN v_name || ' is not in the event registry'
                  WHEN 'EVENT_INACTIVE' THEN v_name || ' is inactive in the event registry'
                  WHEN 'EVENT_NOT_ALLOWED_FOR_SOURCE' THEN coalesce(p_source_code, 'This source') || ' may not send ' || v_name
                  ELSE 'Payload failed validation for ' || v_name END,
      v_errs, p_is_test,
      jsonb_build_array(jsonb_build_object('stage', 'RECEIVED', 'at', v_now),
                        jsonb_build_object('stage', 'REJECTED', 'at', v_now, 'detail', v_code)),
      v_now);
    PERFORM public._rtm_stat(p_tenant_id, p_environment, v_now, v_name, '', 'rejected');
    RETURN jsonb_build_object('http', CASE WHEN v_code = 'EVENT_NOT_ALLOWED_FOR_SOURCE' THEN 403 ELSE 422 END,
      'success', FALSE, 'status', 'REJECTED', 'eventId', v_ext, 'referenceId', public._rtm_ref(v_id),
      'error', jsonb_build_object('code', v_code, 'retryable', FALSE, 'fields', coalesce(v_errs, '[]'::JSONB),
        'message', CASE v_code WHEN 'EVENT_UNKNOWN' THEN v_name || ' is not in the event registry'
                               WHEN 'EVENT_INACTIVE' THEN v_name || ' is inactive in the event registry'
                               WHEN 'EVENT_NOT_ALLOWED_FOR_SOURCE' THEN coalesce(p_source_code, 'This source') || ' may not send ' || v_name
                               ELSE 'Payload failed validation for ' || v_name END),
      'process', FALSE);
  END IF;

  -- Reserve the eventId first; a concurrent duplicate loses here and gets the winner's reference.
  IF v_ext IS NOT NULL THEN
    INSERT INTO public.rtm_idempotency_keys AS k (tenant_id, source_key, event_key, event_id, event_received_at)
    VALUES (p_tenant_id, v_srckey, v_ext, v_id, v_now)
    ON CONFLICT (tenant_id, source_key, event_key) DO UPDATE
      SET event_id = EXCLUDED.event_id, event_received_at = EXCLUDED.event_received_at, expires_at = EXCLUDED.expires_at
      WHERE k.expires_at <= NOW();
    GET DIAGNOSTICS v_got = ROW_COUNT;
    IF v_got = 0 THEN
      SELECT event_id, event_received_at INTO v_dup FROM public.rtm_idempotency_keys
      WHERE tenant_id = p_tenant_id AND source_key = v_srckey AND event_key = v_ext;
      RETURN jsonb_build_object('http', 200, 'success', TRUE, 'status', 'DUPLICATE', 'eventId', v_ext,
        'referenceId', public._rtm_ref(v_dup.event_id), 'receivedAt', v_dup.event_received_at,
        'message', 'Event already received; not processed again', 'process', FALSE);
    END IF;
  END IF;

  INSERT INTO public.rtm_events (id, received_at, tenant_id, environment, source_id, source_code, event_type_id, event_name,
    external_event_id, customer_ref, event_ts, locale, payload, payload_masked, status, next_attempt_at, is_test, history)
  VALUES (v_id, v_now, p_tenant_id, p_environment, p_source_id, p_source_code, v_et.id, v_name, v_ext,
    p_envelope->>'customerId', v_ts, p_envelope->>'locale', p_envelope->'payload', p_masked, 'RECEIVED', v_now, p_is_test,
    jsonb_build_array(jsonb_build_object('stage', 'RECEIVED', 'at', v_now),
                      jsonb_build_object('stage', 'VALIDATED', 'at', v_now)));
  PERFORM public._rtm_stat(p_tenant_id, p_environment, v_now, v_name, '', 'received');

  RETURN jsonb_build_object('http', 202, 'success', TRUE, 'status', 'ACCEPTED', 'eventId', coalesce(v_ext, public._rtm_ref(v_id)),
    'referenceId', public._rtm_ref(v_id), 'receivedAt', v_now, 'message', 'Event received successfully',
    'process', TRUE, 'event_uuid', v_id);
END;
$$;

-- ---- API entry point ----------------------------------------------------------------------------------
-- p_key_hash = SHA-256 hex of the presented key (the edge function hashes; the raw key never reaches SQL).
-- p_envelope has already passed validateEnvelope() in the edge function; p_masked is its masked payload.
CREATE OR REPLACE FUNCTION public.rtm_ingest_event(p_key_hash TEXT, p_envelope JSONB, p_masked JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  k RECORD;
  v_now TIMESTAMPTZ := clock_timestamp();
  v_day TIMESTAMPTZ := date_trunc('day', v_now AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  v_tenant_cap INT;
  v_retry INT;
BEGIN
  IF p_key_hash IS NULL OR p_key_hash !~ '^[0-9a-f]{64}$' OR p_envelope IS NULL OR jsonb_typeof(p_envelope) <> 'object' THEN
    RETURN jsonb_build_object('http', 401, 'success', FALSE, 'error', jsonb_build_object('code', 'UNAUTHORIZED',
      'message', 'Missing, invalid, expired or revoked API key', 'retryable', FALSE));
  END IF;

  SELECT sk.id AS key_id, sk.tenant_id, sk.environment, sk.last_used_at, s.id AS source_id, s.code, s.status,
         s.allowed_events, s.rate_per_second, s.daily_limit
  INTO k
  FROM public.rtm_source_keys sk JOIN public.rtm_sources s ON s.id = sk.source_id
  WHERE sk.key_hash = p_key_hash AND sk.revoked_at IS NULL AND (sk.expires_at IS NULL OR sk.expires_at > v_now);
  IF NOT FOUND THEN
    RETURN jsonb_build_object('http', 401, 'success', FALSE, 'error', jsonb_build_object('code', 'UNAUTHORIZED',
      'message', 'Missing, invalid, expired or revoked API key', 'retryable', FALSE));
  END IF;
  IF NOT public.tenant_is_active(k.tenant_id) THEN
    RETURN jsonb_build_object('http', 403, 'success', FALSE, 'error', jsonb_build_object('code', 'WORKSPACE_SUSPENDED',
      'message', 'This workspace is suspended', 'retryable', FALSE));
  END IF;
  IF k.status <> 'active' THEN
    RETURN jsonb_build_object('http', 403, 'success', FALSE, 'error', jsonb_build_object('code', 'SOURCE_INACTIVE',
      'message', 'This source system is disabled', 'retryable', FALSE));
  END IF;
  IF nullif(p_envelope->>'source', '') IS NOT NULL AND p_envelope->>'source' <> k.code THEN
    RETURN jsonb_build_object('http', 403, 'success', FALSE, 'error', jsonb_build_object('code', 'SOURCE_MISMATCH',
      'message', 'source does not match the API key (this key belongs to ' || k.code || ')', 'retryable', FALSE));
  END IF;

  -- At most one write per key per minute for last_used_at (keeps the hot path cheap).
  IF k.last_used_at IS NULL OR k.last_used_at < v_now - INTERVAL '1 minute' THEN
    UPDATE public.rtm_source_keys SET last_used_at = v_now WHERE id = k.key_id;
  END IF;

  -- Rate limits: per source per second, per source per day, per workspace per day.
  IF NOT public._rtm_rate_hit('src:' || k.source_id || ':s', date_trunc('second', v_now), k.rate_per_second) THEN
    RETURN jsonb_build_object('http', 429, 'success', FALSE, 'retry_after', 1, 'error', jsonb_build_object(
      'code', 'RATE_LIMITED', 'message', 'Source limit of ' || k.rate_per_second || ' events/second reached', 'retryable', TRUE));
  END IF;
  v_retry := greatest(1, extract(epoch FROM (v_day + INTERVAL '1 day') - v_now)::int);
  IF NOT public._rtm_rate_hit('src:' || k.source_id || ':d', v_day, k.daily_limit) THEN
    RETURN jsonb_build_object('http', 429, 'success', FALSE, 'retry_after', v_retry, 'error', jsonb_build_object(
      'code', 'DAILY_LIMIT_REACHED', 'message', 'Daily limit of ' || k.daily_limit || ' events reached for this source', 'retryable', TRUE));
  END IF;
  SELECT coalesce(CASE WHEN (t.settings->>'rtm_daily_cap') ~ '^\d{1,9}$' THEN (t.settings->>'rtm_daily_cap')::int END, 500000)
    INTO v_tenant_cap FROM public.tenants t WHERE t.id = k.tenant_id;
  IF NOT public._rtm_rate_hit('ten:' || k.tenant_id || ':d', v_day, v_tenant_cap) THEN
    RETURN jsonb_build_object('http', 429, 'success', FALSE, 'retry_after', v_retry, 'error', jsonb_build_object(
      'code', 'DAILY_LIMIT_REACHED', 'message', 'Workspace daily limit of ' || v_tenant_cap || ' events reached', 'retryable', TRUE));
  END IF;

  RETURN public._rtm_accept(k.tenant_id, k.environment, k.source_id, k.code, k.allowed_events, p_envelope, p_masked, FALSE)
    || jsonb_build_object('tenant_id', k.tenant_id, 'environment', k.environment, 'source_id', k.source_id);
END;
$$;

-- ---- claim ------------------------------------------------------------------------------------------------
-- Lease due events and return the worker's full context, one JSON object per event.
CREATE OR REPLACE FUNCTION public.rtm_claim_events(p_limit INT DEFAULT 20, p_event_id UUID DEFAULT NULL)
RETURNS SETOF JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  e public.rtm_events%ROWTYPE;
  v_cust UUID;
  v_ctx JSONB;
BEGIN
  -- Workers that died 5 times on the same event: stop retrying it.
  FOR e IN
    UPDATE public.rtm_events SET status = 'DEAD_LETTER', error_code = 'ENGINE_ERROR', lease_until = NULL,
      error_detail = 'Processing stopped repeatedly (5 attempts)', completed_at = NOW(),
      history = history || jsonb_build_array(jsonb_build_object('stage', 'DEAD_LETTER', 'at', NOW(), 'detail', 'ENGINE_ERROR'))
    WHERE status = 'PROCESSING' AND lease_until < NOW() AND attempts >= 5
      AND (p_event_id IS NULL OR id = p_event_id)
    RETURNING *
  LOOP
    PERFORM public._rtm_stat(e.tenant_id, e.environment, e.received_at, e.event_name, '', 'dead_letter');
    PERFORM public._rtm_stat(e.tenant_id, e.environment, e.received_at, e.event_name, '', 'processed');
  END LOOP;

  FOR e IN
    WITH c AS (
      SELECT id, received_at FROM public.rtm_events
      WHERE ((status = 'RECEIVED' AND next_attempt_at <= NOW()) OR (status = 'PROCESSING' AND lease_until < NOW()))
        AND (p_event_id IS NULL OR id = p_event_id)
      ORDER BY next_attempt_at
      LIMIT least(greatest(coalesce(p_limit, 20), 1), 200)
      FOR UPDATE SKIP LOCKED
    )
    UPDATE public.rtm_events ev SET status = 'PROCESSING', lease_until = NOW() + INTERVAL '60 seconds', attempts = ev.attempts + 1
    FROM c WHERE ev.id = c.id AND ev.received_at = c.received_at
    RETURNING ev.*
  LOOP
    IF NOT public.tenant_is_active(e.tenant_id) THEN
      UPDATE public.rtm_events SET status = 'FAILED', error_code = 'WORKSPACE_SUSPENDED', error_detail = 'This workspace is suspended',
        lease_until = NULL, completed_at = NOW()
      WHERE id = e.id AND received_at = e.received_at;
      PERFORM public._rtm_stat(e.tenant_id, e.environment, e.received_at, e.event_name, '', 'processed');
      CONTINUE;
    END IF;
    v_cust := public._rtm_resolve_customer(e.tenant_id, e.environment, e.customer_ref, coalesce(e.payload, '{}'::JSONB));
    SELECT jsonb_build_object(
      'event', jsonb_build_object('id', e.id, 'received_at', e.received_at, 'tenant_id', e.tenant_id, 'environment', e.environment,
        'event_name', e.event_name, 'external_event_id', e.external_event_id, 'customer_ref', e.customer_ref,
        'event_ts', e.event_ts, 'locale', e.locale, 'payload', coalesce(e.payload, '{}'::JSONB), 'source_code', e.source_code,
        'is_test', e.is_test, 'attempts', e.attempts),
      'event_type', (SELECT jsonb_build_object('id', et.id, 'status', et.status, 'payload_schema', et.payload_schema)
                     FROM public.rtm_event_types et WHERE et.id = e.event_type_id),
      'mappings', coalesce((SELECT jsonb_agg(jsonb_build_object('id', m.id, 'template_id', m.template_id, 'priority', m.priority,
                              'status', m.status, 'condition', m.condition) ORDER BY m.priority, m.id)
                            FROM public.rtm_event_mappings m WHERE m.event_type_id = e.event_type_id AND m.tenant_id = e.tenant_id), '[]'::JSONB),
      'templates', coalesce((SELECT jsonb_object_agg(t.id, jsonb_build_object('id', t.id, 'name', t.name, 'channel', t.channel,
                              'category', t.category, 'status', t.status,
                              'approved_version', (SELECT jsonb_build_object('id', v.id, 'version', v.version, 'content', v.content, 'settings', v.settings)
                                                   FROM public.rtm_template_versions v
                                                   WHERE v.id = t.approved_version_id AND v.approval_status = 'approved')))
                             FROM public.rtm_delivery_templates t
                             WHERE t.tenant_id = e.tenant_id
                               AND t.id IN (SELECT m.template_id FROM public.rtm_event_mappings m WHERE m.event_type_id = e.event_type_id)), '{}'::JSONB),
      'customer', (SELECT jsonb_build_object('id', c.id, 'first_name', c.first_name, 'last_name', c.last_name,
                     'full_name', nullif(btrim(concat_ws(' ', c.first_name, c.last_name)), ''), 'email', c.email, 'mobile', c.mobile,
                     'city', c.city, 'country', c.country)
                   FROM public.customers c WHERE c.id = v_cust)
    ) INTO v_ctx;
    RETURN NEXT v_ctx;
  END LOOP;
END;
$$;

-- ---- finish: derive the event's status from its dispatches -------------------------------------------------
CREATE OR REPLACE FUNCTION public._rtm_finish_event(p_event_id UUID, p_received_at TIMESTAMPTZ)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE n_ok INT; n_bad INT; n_all INT; v_status TEXT; v_first RECORD;
BEGIN
  -- SUPPRESSED (unsubscribed / no consent / frequency limit) is a correct decision, not a failure: like SKIPPED
  -- it never makes the event FAILED or PARTIAL (a retry could not change it). Only FAILED / DEAD_LETTER do.
  SELECT count(*) FILTER (WHERE status IN ('QUEUED', 'SENT', 'DELIVERED')),
         count(*) FILTER (WHERE status IN ('FAILED', 'DEAD_LETTER')), count(*)
  INTO n_ok, n_bad, n_all
  FROM public.rtm_dispatches WHERE event_id = p_event_id AND created_at = p_received_at;
  v_status := CASE WHEN n_ok > 0 AND n_bad = 0 THEN 'COMPLETED' WHEN n_ok > 0 THEN 'PARTIAL'
                   WHEN n_bad > 0 THEN 'FAILED' ELSE 'COMPLETED' END;
  SELECT error_code, error_detail INTO v_first FROM public.rtm_dispatches
  WHERE event_id = p_event_id AND created_at = p_received_at AND status IN ('FAILED', 'DEAD_LETTER')
  ORDER BY updated_at LIMIT 1;
  UPDATE public.rtm_events SET status = v_status, dispatch_count = n_all, lease_until = NULL, next_attempt_at = NULL,
    completed_at = NOW(),
    error_code = CASE WHEN v_status IN ('FAILED', 'PARTIAL') THEN v_first.error_code END,
    error_detail = CASE WHEN v_status IN ('FAILED', 'PARTIAL') THEN v_first.error_detail END,
    history = history || jsonb_build_array(jsonb_build_object('stage', v_status, 'at', NOW(),
      'detail', n_ok || ' queued, ' || n_bad || ' not sent, ' || (n_all - n_ok - n_bad) || ' skipped'))
  WHERE id = p_event_id AND received_at = p_received_at;
  RETURN v_status;
END;
$$;

-- ---- record the worker's result ----------------------------------------------------------------------------
-- p_result: { outcome: 'DISPATCH'|'NO_MAPPING'|'EVENT_INACTIVE'|'PAYLOAD_INVALID', detail?, payload_masked?, customer_id?,
--             stages: [{stage, detail}], dispatches: [{ mapping_id, template_id, template_version_id, template_name,
--             template_version, channel, category, action: 'send'|'skip'|'fail', code?, detail?, rendered?,
--             recipient_label?, recipient_limit?: {max, window_seconds} }] }
CREATE OR REPLACE FUNCTION public.rtm_record_processing(p_event_id UUID, p_attempt INT, p_result JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  e public.rtm_events%ROWTYPE;
  d JSONB;
  st JSONB;
  v_cust UUID;
  v_disp_id UUID;
  v_existing_id UUID; v_existing_status TEXT; v_existing_queued TIMESTAMPTZ;
  v_status TEXT; v_code TEXT; v_detail TEXT; v_resp JSONB; v_res JSONB;
  v_consent BOOLEAN;
  v_limit_max INT; v_limit_win INT; v_recent INT;
  v_hist JSONB;
  v_out JSONB := '[]'::JSONB;
  v_final TEXT;
  v_today DATE := CURRENT_DATE;
BEGIN
  SELECT * INTO e FROM public.rtm_events WHERE id = p_event_id AND status = 'PROCESSING' AND attempts = p_attempt FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', FALSE, 'reason', 'lease_lost'); END IF;

  -- The worker resolves nothing from the body: the customer is the one claim resolved (re-checked here).
  IF p_result ? 'customer_id' AND nullif(p_result->>'customer_id', '') IS NOT NULL THEN
    SELECT id INTO v_cust FROM public.customers
    WHERE id = (p_result->>'customer_id')::uuid AND tenant_id = e.tenant_id AND environment = e.environment AND deleted_at IS NULL;
  END IF;

  v_hist := e.history;
  FOR st IN SELECT * FROM jsonb_array_elements(coalesce(p_result->'stages', '[]'::JSONB)) LOOP
    v_hist := v_hist || jsonb_build_array(jsonb_build_object('stage', st->>'stage', 'at', NOW(), 'detail', st->>'detail'));
  END LOOP;
  UPDATE public.rtm_events SET customer_id = v_cust, history = v_hist,
    payload_masked = CASE WHEN jsonb_typeof(p_result->'payload_masked') = 'object' THEN p_result->'payload_masked' ELSE payload_masked END
  WHERE id = e.id AND received_at = e.received_at;

  IF p_result->>'outcome' IN ('NO_MAPPING', 'EVENT_INACTIVE', 'PAYLOAD_INVALID') THEN
    UPDATE public.rtm_events SET status = CASE WHEN p_result->>'outcome' = 'NO_MAPPING' THEN 'NO_MAPPING' ELSE 'FAILED' END,
      error_code = p_result->>'outcome', error_detail = left(p_result->>'detail', 1000), lease_until = NULL, next_attempt_at = NULL,
      validation = CASE WHEN jsonb_typeof(p_result->'validation') = 'array' THEN p_result->'validation' END,
      completed_at = NOW(),
      history = history || jsonb_build_array(jsonb_build_object('stage', CASE WHEN p_result->>'outcome' = 'NO_MAPPING' THEN 'NO_MAPPING' ELSE 'FAILED' END,
        'at', NOW(), 'detail', p_result->>'outcome'))
    WHERE id = e.id AND received_at = e.received_at;
    PERFORM public._rtm_stat(e.tenant_id, e.environment, e.received_at, e.event_name, '', 'processed');
    IF p_result->>'outcome' = 'NO_MAPPING' THEN
      PERFORM public._rtm_stat(e.tenant_id, e.environment, e.received_at, e.event_name, '', 'no_mapping');
    END IF;
    RETURN jsonb_build_object('ok', TRUE, 'status', CASE WHEN p_result->>'outcome' = 'NO_MAPPING' THEN 'NO_MAPPING' ELSE 'FAILED' END);
  END IF;

  FOR d IN SELECT * FROM jsonb_array_elements(coalesce(p_result->'dispatches', '[]'::JSONB)) LOOP
    -- A message already handed to its channel (or deliberately skipped) is never redone on a retry.
    v_existing_id := NULL; v_existing_status := NULL; v_existing_queued := NULL;
    SELECT id, status, queued_at INTO v_existing_id, v_existing_status, v_existing_queued FROM public.rtm_dispatches
    WHERE event_id = e.id AND created_at = e.received_at AND mapping_id = (d->>'mapping_id')::uuid;
    IF v_existing_id IS NOT NULL AND v_existing_status NOT IN ('FAILED', 'DEAD_LETTER') THEN
      v_out := v_out || jsonb_build_array(jsonb_build_object('mapping_id', d->>'mapping_id', 'status', v_existing_status, 'kept', TRUE));
      CONTINUE;
    END IF;

    v_status := NULL; v_code := nullif(d->>'code', ''); v_detail := left(d->>'detail', 1000); v_resp := NULL;
    IF d->>'action' = 'skip' THEN v_status := 'SKIPPED';
    ELSIF d->>'action' = 'fail' THEN v_status := 'FAILED';
    ELSIF d->>'channel' <> 'web_push' THEN v_status := 'FAILED'; v_code := 'CHANNEL_NOT_CONFIGURED';
      v_detail := (d->>'channel') || ' sending is not available yet';
    ELSIF v_cust IS NULL THEN v_status := 'FAILED'; v_code := 'RECIPIENT_NOT_FOUND';
      v_detail := 'No customer in this workspace matches customerId / email / mobile';
    ELSIF EXISTS (SELECT 1 FROM public.exclusions x
                  WHERE x.tenant_id = e.tenant_id AND x.customer_id = v_cust AND (x.channel IS NULL OR x.channel = d->>'channel')
                    AND x.source IN ('regulatory', 'unsubscribe') AND x.start_date <= v_today
                    AND (x.end_date IS NULL OR x.end_date >= v_today)) THEN
      v_status := 'SUPPRESSED'; v_code := 'SUPPRESSED'; v_detail := 'Customer unsubscribed or is on a regulatory exclusion list';
    ELSE
      IF d->>'category' = 'marketing' THEN
        SELECT CASE d->>'channel' WHEN 'web_push' THEN c.consent_web_push WHEN 'email' THEN c.consent_email
                 WHEN 'sms' THEN c.consent_sms WHEN 'whatsapp' THEN c.consent_whatsapp ELSE FALSE END OR c.global_consent
          INTO v_consent FROM public.customers c WHERE c.id = v_cust;
        IF NOT coalesce(v_consent, FALSE) THEN
          v_status := 'SUPPRESSED'; v_code := 'CONSENT_MISSING'; v_detail := 'Marketing template and no consent for this channel';
        END IF;
      END IF;
      v_limit_max := CASE WHEN (d #>> '{recipient_limit,max}') ~ '^\d{1,6}$' THEN (d #>> '{recipient_limit,max}')::int END;
      v_limit_win := CASE WHEN (d #>> '{recipient_limit,window_seconds}') ~ '^\d{1,8}$' THEN (d #>> '{recipient_limit,window_seconds}')::int END;
      IF v_status IS NULL AND v_limit_max > 0 AND v_limit_win > 0 THEN
        SELECT count(*) INTO v_recent FROM public.rtm_dispatches
        WHERE tenant_id = e.tenant_id AND template_id = (d->>'template_id')::uuid AND customer_id = v_cust
          AND status IN ('QUEUED', 'SENT', 'DELIVERED') AND created_at >= NOW() - make_interval(secs => v_limit_win);
        IF v_recent >= v_limit_max THEN
          v_status := 'SUPPRESSED'; v_code := 'RATE_LIMITED_RECIPIENT';
          v_detail := v_recent || ' sent to this customer in the last ' || v_limit_win || ' s (limit ' || v_limit_max || ')';
        END IF;
      END IF;
    END IF;

    -- Write (or reset) the dispatch row first so the channel can reference its id.
    IF v_existing_id IS NOT NULL THEN
      v_disp_id := v_existing_id;
      -- Redoing a failed message: take its old outcome out of the stats first.
      PERFORM public._rtm_stat(e.tenant_id, e.environment, e.received_at, e.event_name, d->>'channel', 'dispatched', -1);
      PERFORM public._rtm_stat(e.tenant_id, e.environment, e.received_at, e.event_name, d->>'channel', 'failed', -1);
      IF v_existing_queued IS NOT NULL THEN
        PERFORM public._rtm_stat(e.tenant_id, e.environment, e.received_at, e.event_name, d->>'channel', 'queued', -1);
      END IF;
      UPDATE public.rtm_dispatches SET status = coalesce(v_status, 'QUEUED'), error_code = v_code, error_detail = v_detail,
        template_version_id = (d->>'template_version_id')::uuid, template_version = (d->>'template_version')::int,
        rendered = d->'rendered', customer_id = v_cust, updated_at = NOW(), failed_at = NULL, queued_at = NULL, sent_at = NULL,
        provider_response = NULL,
        history = history || jsonb_build_array(jsonb_build_object('stage', 'RETRY', 'at', NOW()))
      WHERE id = v_disp_id AND created_at = e.received_at;
    ELSE
      INSERT INTO public.rtm_dispatches (created_at, event_id, tenant_id, environment, mapping_id, template_id, template_version_id,
        template_name, template_version, channel, category, customer_id, recipient_label, rendered, status, error_code, error_detail, history)
      VALUES (e.received_at, e.id, e.tenant_id, e.environment, (d->>'mapping_id')::uuid, nullif(d->>'template_id', '')::uuid,
        nullif(d->>'template_version_id', '')::uuid, d->>'template_name', nullif(d->>'template_version', '')::int, d->>'channel',
        d->>'category', v_cust, left(d->>'recipient_label', 120), d->'rendered', coalesce(v_status, 'QUEUED'), v_code, v_detail,
        CASE WHEN d->>'action' = 'send' THEN jsonb_build_array(jsonb_build_object('stage', 'PERSONALIZED', 'at', NOW())) ELSE '[]'::JSONB END)
      RETURNING id INTO v_disp_id;
    END IF;
    PERFORM public._rtm_stat(e.tenant_id, e.environment, e.received_at, e.event_name, d->>'channel', 'dispatched');

    IF v_status IS NULL THEN
      -- Hand to Web Push (frozen public server API). Idempotent per (send key, device).
      BEGIN
        v_res := public.enqueue_web_push_internal(e.tenant_id, e.environment, ARRAY[v_cust], NULL, d->'rendered',
          'rtm:' || e.id || ':' || (d->>'mapping_id'), NULL, 'rtm:' || v_disp_id, left(d->>'template_name', 200), NULL);
        v_resp := v_res;
        IF coalesce((v_res->>'queued')::int, 0) > 0 OR coalesce((v_res->>'duplicate')::int, 0) > 0 THEN
          v_status := 'QUEUED';
        ELSIF coalesce((v_res->>'devices')::int, 0) = 0 THEN
          v_status := 'FAILED'; v_code := 'NO_ENDPOINT'; v_detail := 'Customer has no active, permitted web push device';
        ELSIF coalesce((v_res->>'excluded')::int, 0) >= coalesce((v_res->>'devices')::int, 0) THEN
          v_status := 'SUPPRESSED'; v_code := 'SUPPRESSED'; v_detail := 'Customer is on the Web Push exclusion list';
        ELSIF coalesce((v_res->>'capped')::int, 0) > 0 THEN
          v_status := 'FAILED'; v_code := 'CHANNEL_DAILY_CAP'; v_detail := 'Workspace Web Push daily cap reached';
        ELSE
          v_status := 'FAILED'; v_code := 'PROVIDER_REJECTED'; v_detail := 'Web Push queued nothing';
        END IF;
      EXCEPTION WHEN others THEN
        v_status := 'FAILED'; v_code := 'PROVIDER_ERROR'; v_detail := left(SQLERRM, 500);
      END;
      UPDATE public.rtm_dispatches SET status = v_status, error_code = v_code, error_detail = v_detail, provider = 'web_push_fcm',
        provider_ref = 'rtm:' || v_disp_id, provider_response = v_resp,
        queued_at = CASE WHEN v_status = 'QUEUED' THEN NOW() END,
        failed_at = CASE WHEN v_status = 'FAILED' THEN NOW() END, updated_at = NOW(),
        history = history || jsonb_build_array(jsonb_build_object('stage', v_status, 'at', NOW(), 'detail', coalesce(v_detail, v_code)))
      WHERE id = v_disp_id AND created_at = e.received_at;
    ELSE
      UPDATE public.rtm_dispatches SET failed_at = CASE WHEN v_status = 'FAILED' THEN NOW() END,
        history = history || jsonb_build_array(jsonb_build_object('stage', v_status, 'at', NOW(), 'detail', coalesce(v_detail, v_code)))
      WHERE id = v_disp_id AND created_at = e.received_at;
    END IF;

    PERFORM public._rtm_stat(e.tenant_id, e.environment, e.received_at, e.event_name, d->>'channel',
      CASE v_status WHEN 'QUEUED' THEN 'queued' WHEN 'SUPPRESSED' THEN 'suppressed' WHEN 'SKIPPED' THEN 'skipped' ELSE 'failed' END);
    v_out := v_out || jsonb_build_array(jsonb_build_object('mapping_id', d->>'mapping_id', 'dispatch_id', v_disp_id,
      'status', v_status, 'code', v_code));
  END LOOP;

  v_final := public._rtm_finish_event(e.id, e.received_at);
  PERFORM public._rtm_stat(e.tenant_id, e.environment, e.received_at, e.event_name, '', 'processed');
  RETURN jsonb_build_object('ok', TRUE, 'status', v_final, 'dispatches', v_out);
END;
$$;

-- ---- failure with retry / dead-letter ----------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rtm_fail_event(p_event_id UUID, p_attempt INT, p_code TEXT, p_detail TEXT, p_retryable BOOLEAN)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE e public.rtm_events%ROWTYPE; v_delay INT;
BEGIN
  SELECT * INTO e FROM public.rtm_events WHERE id = p_event_id AND status = 'PROCESSING' AND attempts = p_attempt FOR UPDATE;
  IF NOT FOUND THEN RETURN 'lease_lost'; END IF;
  IF coalesce(p_retryable, FALSE) AND e.attempts < 5 THEN
    v_delay := least(30 * power(2, greatest(e.attempts - 1, 0))::int, 480);
    v_delay := (v_delay * (0.8 + random() * 0.4))::int;
    UPDATE public.rtm_events SET status = 'RECEIVED', lease_until = NULL, next_attempt_at = NOW() + make_interval(secs => v_delay),
      error_code = left(p_code, 60), error_detail = left(p_detail, 1000),
      history = history || jsonb_build_array(jsonb_build_object('stage', 'RETRY_SCHEDULED', 'at', NOW(),
        'detail', left(p_code, 60) || ' — attempt ' || e.attempts || ' of 5, next in ' || v_delay || ' s'))
    WHERE id = e.id AND received_at = e.received_at;
    RETURN 'retry';
  END IF;
  UPDATE public.rtm_events SET status = 'DEAD_LETTER', lease_until = NULL, next_attempt_at = NULL, completed_at = NOW(),
    error_code = left(p_code, 60), error_detail = left(p_detail, 1000),
    history = history || jsonb_build_array(jsonb_build_object('stage', 'DEAD_LETTER', 'at', NOW(), 'detail', left(p_code, 60)))
  WHERE id = e.id AND received_at = e.received_at;
  PERFORM public._rtm_stat(e.tenant_id, e.environment, e.received_at, e.event_name, '', 'dead_letter');
  PERFORM public._rtm_stat(e.tenant_id, e.environment, e.received_at, e.event_name, '', 'processed');
  RETURN 'dead_letter';
END;
$$;

-- ---- delivery tracking (Web Push outbox → dispatch) ---------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rtm_sync_deliveries(p_limit INT DEFAULT 500)
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  d RECORD; o RECORD; v_new TEXT; v_code TEXT; v_detail TEXT; v_name TEXT; n INT := 0;
BEGIN
  FOR d IN
    SELECT id, created_at, tenant_id, environment, event_id, channel, status, queued_at
    FROM public.rtm_dispatches
    WHERE status IN ('QUEUED', 'SENT') AND channel = 'web_push'
    ORDER BY updated_at
    LIMIT least(greatest(coalesce(p_limit, 500), 1), 5000)
    FOR UPDATE SKIP LOCKED
  LOOP
    SELECT count(*) AS total,
           count(*) FILTER (WHERE status = 'delivered') AS delivered,
           count(*) FILTER (WHERE status IN ('failed', 'skipped')) AS failed,
           count(*) FILTER (WHERE status = 'sending') AS sending,
           max(sent_at) AS sent_at,
           (array_agg(last_error ORDER BY updated_at DESC) FILTER (WHERE last_error IS NOT NULL))[1] AS last_error
    INTO o FROM public.web_push_outbox
    WHERE tenant_id = d.tenant_id AND delivery_id = 'rtm:' || d.id;

    v_new := d.status; v_code := NULL; v_detail := NULL;
    IF o.delivered > 0 THEN v_new := 'DELIVERED';
    ELSIF o.total > 0 AND o.failed = o.total THEN
      v_new := 'FAILED'; v_code := 'PROVIDER_REJECTED'; v_detail := coalesce(o.last_error, 'Every device failed');
    ELSIF o.sending > 0 THEN v_new := 'SENT';
    END IF;
    IF v_new IN ('QUEUED', 'SENT') AND d.queued_at < NOW() - INTERVAL '24 hours' THEN
      v_new := 'FAILED'; v_code := 'DELIVERY_TIMEOUT'; v_detail := 'No final delivery status within 24 hours';
    END IF;

    UPDATE public.rtm_dispatches SET
      status = v_new, error_code = coalesce(v_code, error_code), error_detail = coalesce(v_detail, error_detail),
      provider_response = coalesce(provider_response, '{}'::JSONB) || jsonb_build_object('devices', o.total,
        'devices_delivered', o.delivered, 'devices_failed', o.failed, 'last_error', o.last_error),
      sent_at = CASE WHEN v_new IN ('SENT', 'DELIVERED') THEN coalesce(sent_at, o.sent_at, NOW()) ELSE sent_at END,
      delivered_at = CASE WHEN v_new = 'DELIVERED' THEN coalesce(o.sent_at, NOW()) ELSE delivered_at END,
      failed_at = CASE WHEN v_new = 'FAILED' THEN NOW() ELSE failed_at END,
      history = CASE WHEN v_new <> d.status THEN history || jsonb_build_array(jsonb_build_object('stage', v_new, 'at', NOW(),
                  'detail', CASE v_new WHEN 'DELIVERED' THEN 'Accepted by Firebase for ' || o.delivered || ' of ' || o.total || ' device(s)'
                                       WHEN 'SENT' THEN 'Sending to ' || o.total || ' device(s)' ELSE v_detail END))
                ELSE history END,
      updated_at = NOW()
    WHERE id = d.id AND created_at = d.created_at;

    IF v_new <> d.status AND v_new IN ('DELIVERED', 'FAILED') THEN
      SELECT event_name INTO v_name FROM public.rtm_events WHERE id = d.event_id AND received_at = d.created_at;
      PERFORM public._rtm_stat(d.tenant_id, d.environment, d.created_at, coalesce(v_name, '?'), d.channel,
        CASE v_new WHEN 'DELIVERED' THEN 'delivered' ELSE 'failed' END);
      n := n + 1;
    END IF;
  END LOOP;
  RETURN n;
END;
$$;

-- ---- worker kick + cron ---------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rtm_worker_kick()
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE v_url TEXT; v_key TEXT;
BEGIN
  IF to_regclass('vault.decrypted_secrets') IS NULL OR to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') IS NULL THEN
    RETURN FALSE;
  END IF;
  EXECUTE $q$SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'rtm_worker_url'$q$ INTO v_url;
  EXECUTE $q$SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'rtm_worker_key'$q$ INTO v_key;
  IF v_url IS NULL OR v_key IS NULL THEN RETURN FALSE; END IF;
  EXECUTE 'SELECT net.http_post(url := $1, body := $2, headers := $3, timeout_milliseconds := 60000)'
    USING v_url, '{"action":"work"}'::jsonb,
          jsonb_build_object('Content-Type', 'application/json', 'X-Rtm-Worker-Key', v_key);
  RETURN TRUE;
EXCEPTION WHEN others THEN
  RAISE NOTICE 'rtm_worker_kick skipped: %', SQLERRM;
  RETURN FALSE;
END;
$$;

CREATE OR REPLACE FUNCTION public.rtm_worker_tick()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE v_synced INT; v_kicked BOOLEAN := FALSE;
BEGIN
  v_synced := public.rtm_sync_deliveries(500);
  IF EXISTS (SELECT 1 FROM public.rtm_events
             WHERE (status = 'RECEIVED' AND next_attempt_at <= NOW()) OR (status = 'PROCESSING' AND lease_until < NOW())) THEN
    v_kicked := public.rtm_worker_kick();
  END IF;
  RETURN jsonb_build_object('synced', v_synced, 'kicked', v_kicked);
END;
$$;

CREATE OR REPLACE FUNCTION public.rtm_housekeeping()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE v_made INT; v_idem INT; v_rate INT; v_payload INT; v_dropped INT := 0; part RECORD; v_cut DATE;
BEGIN
  v_made := public.rtm_ensure_partitions(1, 3);
  DELETE FROM public.rtm_idempotency_keys WHERE ctid IN (SELECT ctid FROM public.rtm_idempotency_keys WHERE expires_at < NOW() LIMIT 50000);
  GET DIAGNOSTICS v_idem = ROW_COUNT;
  DELETE FROM public.rtm_rate_windows WHERE ctid IN (SELECT ctid FROM public.rtm_rate_windows WHERE window_start < NOW() - INTERVAL '2 days' LIMIT 50000);
  GET DIAGNOSTICS v_rate = ROW_COUNT;
  -- Full payloads kept 30 days (masked copy stays).
  UPDATE public.rtm_events SET payload = NULL
  WHERE (id, received_at) IN (SELECT id, received_at FROM public.rtm_events
                              WHERE received_at < NOW() - INTERVAL '30 days' AND payload IS NOT NULL LIMIT 20000);
  GET DIAGNOSTICS v_payload = ROW_COUNT;
  -- Metadata kept 13 months: drop whole monthly partitions.
  v_cut := (date_trunc('month', NOW() AT TIME ZONE 'UTC') - INTERVAL '13 months')::DATE;
  FOR part IN
    SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid JOIN pg_class p ON p.oid = i.inhparent
    WHERE p.relname IN ('rtm_events', 'rtm_dispatches') AND c.relname ~ '_\d{6}$'
      AND to_date(right(c.relname, 6), 'YYYYMM') < v_cut
  LOOP
    EXECUTE format('DROP TABLE public.%I', part.relname);
    v_dropped := v_dropped + 1;
  END LOOP;
  DELETE FROM public.rtm_stats_hourly WHERE hour < NOW() - INTERVAL '13 months';
  RETURN jsonb_build_object('partitions_made', v_made, 'idempotency_swept', v_idem, 'rate_swept', v_rate,
    'payloads_cleared', v_payload, 'partitions_dropped', v_dropped);
END;
$$;

-- ---- API status lookup: GET /v1/events/{eventId | referenceId} ----------------------------------------------
-- Same key auth as ingest; returns status only (no payload, no personalised content, no recipient details).
CREATE OR REPLACE FUNCTION public.rtm_api_event_status(p_key_hash TEXT, p_ref TEXT)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE k RECORD; e public.rtm_events%ROWTYPE; v_id UUID;
BEGIN
  SELECT sk.tenant_id, sk.environment INTO k
  FROM public.rtm_source_keys sk JOIN public.rtm_sources s ON s.id = sk.source_id
  WHERE p_key_hash ~ '^[0-9a-f]{64}$' AND sk.key_hash = p_key_hash AND sk.revoked_at IS NULL
    AND (sk.expires_at IS NULL OR sk.expires_at > NOW()) AND s.status = 'active';
  IF NOT FOUND THEN
    RETURN jsonb_build_object('http', 401, 'success', FALSE, 'error', jsonb_build_object('code', 'UNAUTHORIZED',
      'message', 'Missing, invalid, expired or revoked API key', 'retryable', FALSE));
  END IF;
  IF coalesce(p_ref, '') ~ '^rtm_evt_[0-9a-f]{32}$' THEN
    v_id := (substr(p_ref, 9, 8) || '-' || substr(p_ref, 17, 4) || '-' || substr(p_ref, 21, 4) || '-' ||
             substr(p_ref, 25, 4) || '-' || substr(p_ref, 29, 12))::uuid;
    SELECT * INTO e FROM public.rtm_events WHERE id = v_id AND tenant_id = k.tenant_id AND environment = k.environment LIMIT 1;
  END IF;
  IF e.id IS NULL AND length(coalesce(p_ref, '')) BETWEEN 1 AND 128 THEN
    SELECT * INTO e FROM public.rtm_events WHERE tenant_id = k.tenant_id AND environment = k.environment AND external_event_id = p_ref
    ORDER BY (status <> 'REJECTED') DESC, received_at DESC LIMIT 1;
  END IF;
  IF e.id IS NULL THEN
    RETURN jsonb_build_object('http', 404, 'success', FALSE, 'error', jsonb_build_object('code', 'NOT_FOUND',
      'message', 'No event with this eventId or referenceId', 'retryable', FALSE));
  END IF;
  RETURN jsonb_build_object('http', 200, 'success', TRUE, 'referenceId', public._rtm_ref(e.id), 'eventId', e.external_event_id,
    'eventName', e.event_name, 'status', e.status, 'receivedAt', e.received_at, 'completedAt', e.completed_at,
    'error', CASE WHEN e.error_code IS NOT NULL THEN jsonb_build_object('code', e.error_code, 'message', e.error_detail) END,
    'messages', coalesce((SELECT jsonb_agg(jsonb_build_object('template', d.template_name, 'channel', d.channel, 'status', d.status,
        'errorCode', d.error_code, 'queuedAt', d.queued_at, 'deliveredAt', d.delivered_at) ORDER BY d.template_name)
      FROM public.rtm_dispatches d WHERE d.event_id = e.id AND d.created_at = e.received_at), '[]'::JSONB));
END;
$$;

-- ---- grants: service role only --------------------------------------------------------------------------------
DO $$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public._rtm_ref(UUID)', 'public._rtm_value_error(JSONB, TEXT)', 'public._rtm_validate_payload(JSONB, JSONB)',
    'public._rtm_rate_hit(TEXT, TIMESTAMPTZ, INT)', 'public._rtm_resolve_customer(UUID, TEXT, TEXT, JSONB)',
    'public._rtm_accept(UUID, TEXT, UUID, TEXT, TEXT[], JSONB, JSONB, BOOLEAN)', 'public.rtm_ingest_event(TEXT, JSONB, JSONB)', 'public.rtm_api_event_status(TEXT, TEXT)',
    'public.rtm_claim_events(INT, UUID)', 'public._rtm_finish_event(UUID, TIMESTAMPTZ)',
    'public.rtm_record_processing(UUID, INT, JSONB)', 'public.rtm_fail_event(UUID, INT, TEXT, TEXT, BOOLEAN)',
    'public.rtm_sync_deliveries(INT)', 'public.rtm_worker_kick()', 'public.rtm_worker_tick()', 'public.rtm_housekeeping()'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    BEGIN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon, authenticated', f);
    EXCEPTION WHEN undefined_object THEN NULL; END;
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $$;

-- ---- cron -------------------------------------------------------------------------------------------------------
DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE NOTICE 'pg_cron not installed — schedule public.rtm_worker_tick() (every 10 s) and public.rtm_housekeeping() (daily) yourself.';
    RETURN;
  END IF;
  PERFORM cron.unschedule(jobname) FROM cron.job WHERE jobname IN ('marbee_rtm_tick', 'marbee_rtm_housekeeping');
  BEGIN
    PERFORM cron.schedule('marbee_rtm_tick', '10 seconds', $job$SELECT public.rtm_worker_tick();$job$);
  EXCEPTION WHEN others THEN
    -- Older pg_cron without second-level schedules: every minute (the API's fast path still processes at once).
    PERFORM cron.schedule('marbee_rtm_tick', '* * * * *', $job$SELECT public.rtm_worker_tick();$job$);
  END;
  PERFORM cron.schedule('marbee_rtm_housekeeping', '23 3 * * *', $job$SELECT public.rtm_housekeeping();$job$);
END
$do$;
