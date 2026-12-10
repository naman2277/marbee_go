-- =============================================================================
-- MARBEE — 136 · RTM engine: direct contacts in the request (D-045 addendum, spec §2 / §5.2)
--
-- Real-time messages do not need a customer record. The request may carry, next to payload:
--   email   → email templates mapped to the event go there
--   mobile  → WhatsApp / SMS / RCS templates go there
--   token   → Web Push goes to exactly that browser (the token the Marbee SDK registered in this workspace)
-- Each channel uses the request's contact first, then a matched customer's. Never creates a customer (decision C).
--   * If a customer matches (customerId, email, mobile, or the token's linked device) its exclusions and
--     marketing consent apply as before. A bare push token is the browser's own opt-in, like Web Push broadcasts.
--   * Only Web Push sends today (others stay CHANNEL_NOT_CONFIGURED, now after a recipient check).
--   * The token is looked up only inside the caller's workspace + environment (tenant from the key).
--   * Contacts are personal data: stored in rtm_events.contact, cleared with the payload after 30 days; screens
--     show the masked recipient label only. The token is never available to templates.
--   * Per-recipient limits count by customer, or by device when there is no customer (rtm_dispatches.recipient_key).
-- Web Push itself is untouched (frozen, D-023): enqueue_web_push_internal already accepts subscriber ids.
--
-- Additive + re-runnable. Run after 130–135. Replaces 4 functions from 132 (same signatures and grants).
-- Rollback: re-run 132 (restores the 4 functions), then
--   ALTER TABLE public.rtm_events DROP COLUMN IF EXISTS contact;
--   ALTER TABLE public.rtm_dispatches DROP COLUMN IF EXISTS recipient_key;
-- =============================================================================

ALTER TABLE public.rtm_events ADD COLUMN IF NOT EXISTS contact JSONB;   -- {email?, mobile?, token?}; nulled after 30 days
ALTER TABLE public.rtm_dispatches ADD COLUMN IF NOT EXISTS recipient_key TEXT;   -- 'wp:<subscriber>' when no customer
CREATE INDEX IF NOT EXISTS idx_rtm_dispatches_recipient_key
  ON public.rtm_dispatches (tenant_id, template_id, recipient_key, created_at DESC) WHERE recipient_key IS NOT NULL;

-- ---- accept: store the contacts --------------------------------------------------------------------------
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
  -- Direct contacts (validated by validateEnvelope in the function; capped again here).
  v_contact JSONB := nullif(jsonb_strip_nulls(jsonb_build_object(
    'email',  CASE WHEN length(p_envelope->>'email') BETWEEN 3 AND 320 THEN lower(btrim(p_envelope->>'email')) END,
    'mobile', CASE WHEN length(p_envelope->>'mobile') BETWEEN 6 AND 24 THEN btrim(p_envelope->>'mobile') END,
    'token',  CASE WHEN length(p_envelope->>'token') BETWEEN 20 AND 4096 THEN btrim(p_envelope->>'token') END)), '{}'::JSONB);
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
    external_event_id, customer_ref, event_ts, locale, payload, contact, payload_masked, status, next_attempt_at, is_test, history)
  VALUES (v_id, v_now, p_tenant_id, p_environment, p_source_id, p_source_code, v_et.id, v_name, v_ext,
    p_envelope->>'customerId', v_ts, p_envelope->>'locale', p_envelope->'payload', v_contact, p_masked, 'RECEIVED', v_now, p_is_test,
    jsonb_build_array(jsonb_build_object('stage', 'RECEIVED', 'at', v_now),
                      jsonb_build_object('stage', 'VALIDATED', 'at', v_now)));
  PERFORM public._rtm_stat(p_tenant_id, p_environment, v_now, v_name, '', 'received');

  RETURN jsonb_build_object('http', 202, 'success', TRUE, 'status', 'ACCEPTED', 'eventId', coalesce(v_ext, public._rtm_ref(v_id)),
    'referenceId', public._rtm_ref(v_id), 'receivedAt', v_now, 'message', 'Event received successfully',
    'process', TRUE, 'event_uuid', v_id);
END;
$$;

-- ---- claim: resolve the customer from request contacts too; hand the contacts to the worker ------------------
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
    -- Request email / mobile win over payload ones. Never creates a customer (decision C).
    v_cust := public._rtm_resolve_customer(e.tenant_id, e.environment, e.customer_ref,
      coalesce(e.payload, '{}'::JSONB) || coalesce(jsonb_strip_nulls(jsonb_build_object('email', e.contact->>'email', 'mobile', e.contact->>'mobile')), '{}'::JSONB));
    -- A push token whose device is linked to a customer gives us that customer (consent + exclusions apply).
    IF v_cust IS NULL AND e.contact ? 'token' THEN
      SELECT s.customer_id INTO v_cust FROM public.web_push_subscribers s
      JOIN public.customers c ON c.id = s.customer_id AND c.deleted_at IS NULL
      WHERE s.tenant_id = e.tenant_id AND s.environment = e.environment AND s.fcm_token = e.contact->>'token';
    END IF;
    SELECT jsonb_build_object(
      'event', jsonb_build_object('id', e.id, 'received_at', e.received_at, 'tenant_id', e.tenant_id, 'environment', e.environment,
        'event_name', e.event_name, 'external_event_id', e.external_event_id, 'customer_ref', e.customer_ref,
        'event_ts', e.event_ts, 'locale', e.locale, 'payload', coalesce(e.payload, '{}'::JSONB), 'source_code', e.source_code,
        'is_test', e.is_test, 'attempts', e.attempts, 'contact', e.contact),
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

-- ---- record: pick each channel's recipient ---------------------------------------------------------------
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
  v_email TEXT; v_mobile TEXT; v_token TEXT; v_sub UUID; v_rkey TEXT;
BEGIN
  SELECT * INTO e FROM public.rtm_events WHERE id = p_event_id AND status = 'PROCESSING' AND attempts = p_attempt FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', FALSE, 'reason', 'lease_lost'); END IF;

  -- The worker resolves nothing from the body: the customer is the one claim resolved (re-checked here).
  IF p_result ? 'customer_id' AND nullif(p_result->>'customer_id', '') IS NOT NULL THEN
    SELECT id INTO v_cust FROM public.customers
    WHERE id = (p_result->>'customer_id')::uuid AND tenant_id = e.tenant_id AND environment = e.environment AND deleted_at IS NULL;
  END IF;

  -- Who each channel goes to: the request's own contacts first, then the matched customer's.
  v_token := e.contact->>'token';
  SELECT coalesce(e.contact->>'email', c.email), coalesce(e.contact->>'mobile', c.mobile) INTO v_email, v_mobile
  FROM (SELECT 1) one LEFT JOIN public.customers c ON c.id = v_cust;
  IF v_token IS NOT NULL THEN
    SELECT s.id INTO v_sub FROM public.web_push_subscribers s
    WHERE s.tenant_id = e.tenant_id AND s.environment = e.environment AND s.fcm_token = v_token
      AND s.subscription_status = 'active' AND coalesce(s.permission_status, 'granted') = 'granted';
  END IF;
  -- Per-recipient limit key when there is no customer (the device itself).
  v_rkey := CASE WHEN v_cust IS NULL AND v_sub IS NOT NULL THEN 'wp:' || v_sub END;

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
    ELSIF d->>'channel' = 'web_push' AND v_token IS NOT NULL AND v_sub IS NULL THEN
      v_status := 'FAILED'; v_code := 'NO_ENDPOINT';
      v_detail := 'This push token is not registered, or no longer active, in this workspace';
    ELSIF d->>'channel' = 'web_push' AND v_token IS NULL AND v_cust IS NULL THEN
      v_status := 'FAILED'; v_code := 'RECIPIENT_NOT_FOUND';
      v_detail := 'No push token in the request and no customer matches customerId / email / mobile';
    ELSIF d->>'channel' = 'email' AND v_email IS NULL THEN
      v_status := 'FAILED'; v_code := 'RECIPIENT_NOT_FOUND'; v_detail := 'No email in the request or on a matching customer';
    ELSIF d->>'channel' IN ('sms', 'whatsapp', 'rcs') AND v_mobile IS NULL THEN
      v_status := 'FAILED'; v_code := 'RECIPIENT_NOT_FOUND'; v_detail := 'No mobile in the request or on a matching customer';
    ELSIF d->>'channel' <> 'web_push' THEN v_status := 'FAILED'; v_code := 'CHANNEL_NOT_CONFIGURED';
      v_detail := (d->>'channel') || ' sending is not available yet';
    ELSIF v_cust IS NOT NULL AND EXISTS (SELECT 1 FROM public.exclusions x
                  WHERE x.tenant_id = e.tenant_id AND x.customer_id = v_cust AND (x.channel IS NULL OR x.channel = d->>'channel')
                    AND x.source IN ('regulatory', 'unsubscribe') AND x.start_date <= v_today
                    AND (x.end_date IS NULL OR x.end_date >= v_today)) THEN
      v_status := 'SUPPRESSED'; v_code := 'SUPPRESSED'; v_detail := 'Customer unsubscribed or is on a regulatory exclusion list';
    ELSE
      -- Marketing: a known customer needs channel consent. A bare push token (no customer) is the browser's own
      -- opt-in to this site's notifications, as for Web Push broadcasts.
      IF d->>'category' = 'marketing' AND v_cust IS NOT NULL THEN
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
        WHERE tenant_id = e.tenant_id AND template_id = (d->>'template_id')::uuid
          AND ((v_cust IS NOT NULL AND customer_id = v_cust) OR (v_cust IS NULL AND recipient_key = v_rkey))
          AND status IN ('QUEUED', 'SENT', 'DELIVERED') AND created_at >= NOW() - make_interval(secs => v_limit_win);
        IF v_recent >= v_limit_max THEN
          v_status := 'SUPPRESSED'; v_code := 'RATE_LIMITED_RECIPIENT';
          v_detail := v_recent || ' sent to this recipient in the last ' || v_limit_win || ' s (limit ' || v_limit_max || ')';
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
        rendered = d->'rendered', customer_id = v_cust, recipient_key = v_rkey,
        recipient_label = coalesce(left(d->>'recipient_label', 120), recipient_label), updated_at = NOW(), failed_at = NULL, queued_at = NULL, sent_at = NULL,
        provider_response = NULL,
        history = history || jsonb_build_array(jsonb_build_object('stage', 'RETRY', 'at', NOW()))
      WHERE id = v_disp_id AND created_at = e.received_at;
    ELSE
      INSERT INTO public.rtm_dispatches (created_at, event_id, tenant_id, environment, mapping_id, template_id, template_version_id,
        template_name, template_version, channel, category, customer_id, recipient_key, recipient_label, rendered, status, error_code, error_detail, history)
      VALUES (e.received_at, e.id, e.tenant_id, e.environment, (d->>'mapping_id')::uuid, nullif(d->>'template_id', '')::uuid,
        nullif(d->>'template_version_id', '')::uuid, d->>'template_name', nullif(d->>'template_version', '')::int, d->>'channel',
        d->>'category', v_cust, v_rkey, left(d->>'recipient_label', 120), d->'rendered', coalesce(v_status, 'QUEUED'), v_code, v_detail,
        CASE WHEN d->>'action' = 'send' THEN jsonb_build_array(jsonb_build_object('stage', 'PERSONALIZED', 'at', NOW())) ELSE '[]'::JSONB END)
      RETURNING id INTO v_disp_id;
    END IF;
    PERFORM public._rtm_stat(e.tenant_id, e.environment, e.received_at, e.event_name, d->>'channel', 'dispatched');

    IF v_status IS NULL THEN
      -- Hand to Web Push (frozen public server API, unchanged). Idempotent per (send key, device).
      -- With a token: that device only. Otherwise: every active device of the customer.
      BEGIN
        v_res := public.enqueue_web_push_internal(e.tenant_id, e.environment,
          CASE WHEN v_sub IS NULL THEN ARRAY[v_cust] END, CASE WHEN v_sub IS NOT NULL THEN ARRAY[v_sub] END, d->'rendered',
          'rtm:' || e.id || ':' || (d->>'mapping_id'), NULL, 'rtm:' || v_disp_id, left(d->>'template_name', 200), NULL);
        v_resp := v_res;
        IF coalesce((v_res->>'queued')::int, 0) > 0 OR coalesce((v_res->>'duplicate')::int, 0) > 0 THEN
          v_status := 'QUEUED';
        ELSIF coalesce((v_res->>'devices')::int, 0) = 0 THEN
          v_status := 'FAILED'; v_code := 'NO_ENDPOINT'; v_detail := CASE WHEN v_sub IS NOT NULL THEN 'This device can no longer receive Web Push' ELSE 'Customer has no active, permitted web push device' END;
        ELSIF coalesce((v_res->>'excluded')::int, 0) >= coalesce((v_res->>'devices')::int, 0) THEN
          v_status := 'SUPPRESSED'; v_code := 'SUPPRESSED'; v_detail := 'Recipient is on the Web Push exclusion list';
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

-- ---- housekeeping: contacts cleared with the payload ------------------------------------------------------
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
  -- Full payloads and direct contacts kept 30 days (masked copy + masked recipient label stay).
  UPDATE public.rtm_events SET payload = NULL, contact = NULL
  WHERE (id, received_at) IN (SELECT id, received_at FROM public.rtm_events
                              WHERE received_at < NOW() - INTERVAL '30 days' AND (payload IS NOT NULL OR contact IS NOT NULL) LIMIT 20000);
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
