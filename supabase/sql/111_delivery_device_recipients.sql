-- =============================================================================
-- MARBEE — 111 · Campaign deliveries reach anonymous Web Push devices (D-034)
-- Run after 105 and 110. Re-runnable. Adds one column; replaces 6 functions; no data changes.
--
-- A browser that allows push gets a token before anyone logs in, so most Web Push subscribers have no
-- customer profile. Until now a campaign delivery held one row per CUSTOMER, so a workflow that
-- targeted web_push_subscribers reached only the few devices linked to a customer.
-- Now a delivery row is either
--   - a customer   (customer_id set, subscriber_id NULL)  → all of that person's active devices, or
--   - a device     (customer_id NULL, subscriber_id set)  → that one anonymous browser.
-- Device rows follow the same lifecycle: pending → excluded | sending → sent | failed | cancelled.
--
-- Changed:
--   customer_delivery_log.subscriber_id                      new column (+ index)
--   campaign_delivery_add_devices(delivery, subscriber ids)   new: adds anonymous devices of the workspace
--   campaign_delivery_suppress                               customer rules apply to customer rows only;
--                                                            device rows: device still active and granted
--   campaign_delivery_dispatch                               queues customer rows and device rows
--   campaign_delivery_outbox_result                          writes the result to the device row too
--   campaign_delivery_recipients                             returns subscriber_id + device details (DROP + CREATE:
--                                                            the return type changed)
-- Security: new function is service_role only and checks the device belongs to the delivery's workspace and
-- environment; the read stays SECURITY INVOKER (tenant RLS) and never returns the push token.
-- Rollback: re-run the matching blocks of sql/105 (and 110 for add_recipients); the column can stay.
-- =============================================================================

-- ---- 1. Column ------------------------------------------------------------------
ALTER TABLE public.customer_delivery_log ADD COLUMN IF NOT EXISTS subscriber_id UUID;
CREATE INDEX IF NOT EXISTS idx_cdl_delivery_subscriber
  ON public.customer_delivery_log (delivery_id, subscriber_id) WHERE subscriber_id IS NOT NULL;

-- ---- 2. Add anonymous devices -----------------------------------------------------
-- Only active devices of the delivery's workspace + environment that have NO customer of their own
-- (a device linked to a customer is reached through that customer's row). Returns the number added.
CREATE OR REPLACE FUNCTION public.campaign_delivery_add_devices(p_delivery_id UUID, p_subscriber_ids UUID[])
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_d RECORD;
  n   INTEGER;
BEGIN
  IF cardinality(coalesce(p_subscriber_ids, '{}')) > 10000 THEN
    RAISE EXCEPTION 'at most 10,000 devices per call' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO v_d FROM public.deliveries WHERE id = p_delivery_id AND kind = 'campaign';
  IF NOT FOUND OR v_d.status <> 'preparing' THEN
    RAISE EXCEPTION 'delivery is not being prepared' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO public.customer_delivery_log
    (tenant_id, environment, customer_id, subscriber_id, delivery_id, journey_id, campaign_id, channel, provider, status, reason, updated_at)
  SELECT v_d.tenant_id, v_d.environment, NULL, s.id, v_d.id, v_d.journey_id, v_d.campaign_id, 'web_push', 'firebase',
         'pending', 'Waiting for Send now', NOW()
  FROM (SELECT DISTINCT unnest(p_subscriber_ids) AS sid) x
  JOIN public.web_push_subscribers s
    ON s.id = x.sid AND s.tenant_id = v_d.tenant_id AND s.environment = v_d.environment AND s.customer_id IS NULL
  WHERE NOT EXISTS (SELECT 1 FROM public.customer_delivery_log l WHERE l.delivery_id = v_d.id AND l.subscriber_id = s.id);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION public.campaign_delivery_add_devices(UUID, UUID[]) FROM PUBLIC;
DO $$ BEGIN EXECUTE 'REVOKE ALL ON FUNCTION public.campaign_delivery_add_devices(UUID, UUID[]) FROM anon, authenticated';
EXCEPTION WHEN undefined_object THEN NULL; END $$;
GRANT EXECUTE ON FUNCTION public.campaign_delivery_add_devices(UUID, UUID[]) TO service_role;

-- ---- 3. Suppress: customer rules on customer rows, reachability on device rows --------------
CREATE OR REPLACE FUNCTION public.campaign_delivery_suppress(p_delivery_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_d        RECORD;
  v_today    DATE := CURRENT_DATE;
  n_targeted INTEGER;
  n_excluded INTEGER;
BEGIN
  SELECT * INTO v_d FROM public.deliveries WHERE id = p_delivery_id AND kind = 'campaign' FOR UPDATE;
  IF NOT FOUND OR v_d.status NOT IN ('preparing', 'suppressing') THEN
    RAISE EXCEPTION 'delivery is not being prepared' USING ERRCODE = 'check_violation';
  END IF;

  -- 1. Exclusion list (Web Push or all channels, active today). The rule shows the exclusion's own reason.
  UPDATE public.customer_delivery_log l
  SET status = 'excluded', reason = 'On exclusion list', rule = left(coalesce(nullif(btrim(e.reason), ''), 'Exclusion list'), 200), updated_at = NOW()
  FROM (
    SELECT DISTINCT ON (x.customer_id) x.customer_id, x.reason
    FROM public.exclusions x
    WHERE x.tenant_id = v_d.tenant_id
      AND (x.channel IS NULL OR x.channel = 'web_push')
      AND x.start_date <= v_today AND (x.end_date IS NULL OR x.end_date >= v_today)
    ORDER BY x.customer_id, x.created_at DESC
  ) e
  WHERE l.delivery_id = v_d.id AND l.status = 'pending' AND l.customer_id IS NOT NULL AND l.customer_id = e.customer_id;

  -- 2. Customer deleted, merged into another profile, or not a customer of this workspace (customer rows only).
  UPDATE public.customer_delivery_log l
  SET status = 'excluded', reason = 'Customer deleted, merged or missing', rule = 'Customer profile', updated_at = NOW()
  WHERE l.delivery_id = v_d.id AND l.status = 'pending' AND l.subscriber_id IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM public.customers c
      WHERE c.id = l.customer_id AND c.tenant_id = v_d.tenant_id AND c.deleted_at IS NULL AND c.status <> 'merged');

  -- 3a. Customer rows: no active, granted browser subscription (linked directly or through an ecid / anonymous id).
  UPDATE public.customer_delivery_log l
  SET status = 'excluded', reason = 'No active Web Push subscription', rule = 'Channel reachability', updated_at = NOW()
  WHERE l.delivery_id = v_d.id AND l.status = 'pending' AND l.subscriber_id IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM public.web_push_subscribers s
      WHERE s.tenant_id = v_d.tenant_id AND s.environment = v_d.environment AND s.customer_id = l.customer_id
        AND s.subscription_status = 'active' AND coalesce(s.permission_status, 'granted') = 'granted')
    AND NOT EXISTS (
      SELECT 1 FROM public.customer_identities ci
      JOIN public.web_push_subscribers s
        ON s.tenant_id = ci.tenant_id AND s.environment = ci.environment AND s.ecid IS NOT NULL
       AND (ci.ecid = s.ecid OR ci.anonymous_id = s.ecid)
      WHERE ci.tenant_id = v_d.tenant_id AND ci.environment = v_d.environment AND ci.customer_id = l.customer_id
        AND s.subscription_status = 'active' AND coalesce(s.permission_status, 'granted') = 'granted');

  -- 3b. Device rows: the browser unsubscribed, its token expired, or push permission was revoked.
  UPDATE public.customer_delivery_log l
  SET status = 'excluded', reason = 'Browser unsubscribed or token expired', rule = 'Channel reachability', updated_at = NOW()
  WHERE l.delivery_id = v_d.id AND l.status = 'pending' AND l.subscriber_id IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM public.web_push_subscribers s
      WHERE s.id = l.subscriber_id AND s.tenant_id = v_d.tenant_id AND s.environment = v_d.environment
        AND s.subscription_status = 'active' AND coalesce(s.permission_status, 'granted') = 'granted');

  SELECT count(*), count(*) FILTER (WHERE status = 'excluded') INTO n_targeted, n_excluded
  FROM public.customer_delivery_log WHERE delivery_id = v_d.id;

  UPDATE public.deliveries
  SET status = 'ready', ready_at = NOW(),
      stats = coalesce(stats, '{}') || jsonb_build_object('targeted', n_targeted, 'excluded', n_excluded, 'targetable', n_targeted - n_excluded)
  WHERE id = v_d.id;

  RETURN jsonb_build_object('targeted', n_targeted, 'excluded', n_excluded, 'targetable', n_targeted - n_excluded);
END;
$$;

-- ---- 4. Dispatch: queue pending customers and pending devices -----------------------
-- enqueue_web_push_internal takes up to 1,000 devices per call, so devices go in batches of 1,000.
CREATE OR REPLACE FUNCTION public.campaign_delivery_dispatch(p_delivery_id UUID, p_max INTEGER DEFAULT 5000)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_d      RECORD;
  v_key    TEXT;
  v_ids    UUID[];
  v_subs   UUID[];
  v_result JSONB := '{}';
  v_today  DATE := CURRENT_DATE;
  v_capped INTEGER := 0;
BEGIN
  SELECT * INTO v_d FROM public.deliveries WHERE id = p_delivery_id AND kind = 'campaign' FOR UPDATE;
  IF NOT FOUND OR v_d.status <> 'sending' THEN
    RETURN jsonb_build_object('skipped', TRUE);
  END IF;
  v_key := 'cdlv:' || v_d.id::text;

  SELECT array_agg(customer_id) INTO v_ids FROM (
    SELECT customer_id FROM public.customer_delivery_log
    WHERE delivery_id = v_d.id AND status = 'pending' AND subscriber_id IS NULL AND customer_id IS NOT NULL
    ORDER BY customer_id
    LIMIT greatest(least(coalesce(p_max, 5000), 50000), 1)
  ) x;
  SELECT array_agg(subscriber_id) INTO v_subs FROM (
    SELECT subscriber_id FROM public.customer_delivery_log
    WHERE delivery_id = v_d.id AND status = 'pending' AND subscriber_id IS NOT NULL
    ORDER BY subscriber_id
    LIMIT 1000
  ) x;

  IF v_ids IS NOT NULL OR v_subs IS NOT NULL THEN
    IF NOT public.tenant_is_active(v_d.tenant_id) THEN
      RETURN jsonb_build_object('held', 'workspace suspended');   -- picked up again by the tick once active
    END IF;
    v_result := public.enqueue_web_push_internal(
      v_d.tenant_id, v_d.environment, coalesce(v_ids, '{}'::UUID[]), coalesce(v_subs, '{}'::UUID[]), v_d.content, v_key,
      v_d.campaign_id, v_d.delivery_key, v_d.name, v_d.provider_id);   -- NULL = the environment default channel
    v_capped := coalesce((v_result->>'capped')::int, 0);
  END IF;

  IF v_ids IS NOT NULL THEN
    -- Queued (at least one device of theirs is in the outbox under this delivery's key).
    UPDATE public.customer_delivery_log l
    SET status = 'sending', reason = 'Queued', updated_at = NOW()
    WHERE l.delivery_id = v_d.id AND l.status = 'pending' AND l.subscriber_id IS NULL AND l.customer_id = ANY (v_ids)
      AND EXISTS (SELECT 1 FROM public.web_push_outbox o
                  WHERE o.tenant_id = v_d.tenant_id AND o.environment = v_d.environment
                    AND o.idempotency_key = v_key AND o.customer_id = l.customer_id);

    -- Not queued: say why.
    UPDATE public.customer_delivery_log l
    SET status = 'failed', updated_at = NOW(),
        reason = CASE
          WHEN EXISTS (SELECT 1 FROM public.exclusions e
                       WHERE e.tenant_id = v_d.tenant_id AND e.customer_id = l.customer_id
                         AND (e.channel IS NULL OR e.channel = 'web_push')
                         AND e.start_date <= v_today AND (e.end_date IS NULL OR e.end_date >= v_today))
            THEN 'Excluded before sending'
          WHEN NOT EXISTS (SELECT 1 FROM public.web_push_subscribers s
                           WHERE s.tenant_id = v_d.tenant_id AND s.environment = v_d.environment
                             AND s.customer_id = l.customer_id AND s.subscription_status = 'active')
           AND NOT EXISTS (SELECT 1 FROM public.customer_identities ci
                           JOIN public.web_push_subscribers s
                             ON s.tenant_id = ci.tenant_id AND s.environment = ci.environment AND s.ecid IS NOT NULL
                            AND (ci.ecid = s.ecid OR ci.anonymous_id = s.ecid)
                           WHERE ci.tenant_id = v_d.tenant_id AND ci.environment = v_d.environment
                             AND ci.customer_id = l.customer_id AND s.subscription_status = 'active')
            THEN 'No active Web Push device at send time'
          WHEN v_capped > 0 THEN 'Daily Web Push limit reached'
          ELSE 'Device already received this delivery'
        END,
        rule = 'Send time check'
    WHERE l.delivery_id = v_d.id AND l.status = 'pending' AND l.subscriber_id IS NULL AND l.customer_id = ANY (v_ids);
  END IF;

  IF v_subs IS NOT NULL THEN
    UPDATE public.customer_delivery_log l
    SET status = 'sending', reason = 'Queued', updated_at = NOW()
    WHERE l.delivery_id = v_d.id AND l.status = 'pending' AND l.subscriber_id = ANY (v_subs)
      AND EXISTS (SELECT 1 FROM public.web_push_outbox o
                  WHERE o.tenant_id = v_d.tenant_id AND o.environment = v_d.environment
                    AND o.idempotency_key = v_key AND o.subscriber_id = l.subscriber_id);

    UPDATE public.customer_delivery_log l
    SET status = 'failed', updated_at = NOW(),
        reason = CASE
          WHEN NOT EXISTS (SELECT 1 FROM public.web_push_subscribers s
                           WHERE s.id = l.subscriber_id AND s.subscription_status = 'active'
                             AND coalesce(s.permission_status, 'granted') = 'granted')
            THEN 'Browser unsubscribed before sending'
          WHEN v_capped > 0 THEN 'Daily Web Push limit reached'
          ELSE 'Device already received this delivery'
        END,
        rule = 'Send time check'
    WHERE l.delivery_id = v_d.id AND l.status = 'pending' AND l.subscriber_id = ANY (v_subs);
  END IF;

  -- Finished: nobody left to queue and nothing in flight.
  IF NOT EXISTS (SELECT 1 FROM public.customer_delivery_log WHERE delivery_id = v_d.id AND status = 'pending')
     AND NOT EXISTS (SELECT 1 FROM public.web_push_outbox o
                     WHERE o.tenant_id = v_d.tenant_id AND o.environment = v_d.environment
                       AND o.idempotency_key = v_key AND o.status IN ('queued', 'sending')) THEN
    UPDATE public.deliveries SET status = 'sent', completed_at = NOW() WHERE id = v_d.id;
  END IF;

  RETURN v_result || jsonb_build_object('customers', coalesce(cardinality(v_ids), 0), 'devices', coalesce(cardinality(v_subs), 0));
END;
$$;
REVOKE ALL ON FUNCTION public.campaign_delivery_dispatch(UUID, INTEGER) FROM PUBLIC;
DO $$ BEGIN EXECUTE 'REVOKE ALL ON FUNCTION public.campaign_delivery_dispatch(UUID, INTEGER) FROM anon, authenticated';
EXCEPTION WHEN undefined_object THEN NULL; END $$;
GRANT EXECUTE ON FUNCTION public.campaign_delivery_dispatch(UUID, INTEGER) TO service_role;

-- ---- 5. Outbox results → the customer's row and/or the device's row --------------------
CREATE OR REPLACE FUNCTION public.campaign_delivery_outbox_result()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_id     UUID;
  v_err    TEXT := coalesce(NEW.last_error, '');
  v_reason TEXT;
BEGIN
  BEGIN
    v_id := substr(NEW.idempotency_key, 6, 36)::uuid;
  EXCEPTION WHEN others THEN
    RETURN NEW;
  END;

  IF NEW.status = 'delivered' THEN
    UPDATE public.customer_delivery_log
    SET status = 'sent', reason = 'Sent', rule = NULL, error_code = NULL, message_id = NEW.message_id::text, updated_at = NOW()
    WHERE delivery_id = v_id AND status <> 'sent'
      AND ((NEW.customer_id IS NOT NULL AND customer_id = NEW.customer_id AND subscriber_id IS NULL)
           OR subscriber_id = NEW.subscriber_id);
  ELSE
    v_reason := CASE
      WHEN v_err ILIKE '%no longer active%' THEN 'Browser unsubscribed before sending'
      WHEN v_err ILIKE '%customer excluded%' THEN 'Excluded before sending'
      WHEN v_err ~* '(invalid|unregistered|not.?found|expired|410|404|token)' THEN 'Browser subscription expired'
      WHEN v_err = '' THEN 'Push service did not accept it'
      ELSE left('Push service error: ' || v_err, 200)
    END;
    -- Another device of the same person may already have it: then they stay 'sent'.
    UPDATE public.customer_delivery_log
    SET status = 'failed', message_id = NEW.message_id::text, error_code = left(nullif(v_err, ''), 200), updated_at = NOW(),
        rule = 'Push service', reason = v_reason
    WHERE delivery_id = v_id AND status <> 'sent'
      AND ((NEW.customer_id IS NOT NULL AND customer_id = NEW.customer_id AND subscriber_id IS NULL)
           OR subscriber_id = NEW.subscriber_id);
  END IF;
  RETURN NEW;
END;
$$;
-- The trigger from sql/105 (trg_campaign_delivery_outbox_result) keeps calling this function.

-- ---- 6. Recipients read: customer columns, or device details for a device row ---------------
DROP FUNCTION IF EXISTS public.campaign_delivery_recipients(UUID, TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER);
CREATE FUNCTION public.campaign_delivery_recipients(
  p_delivery_id UUID,
  p_view        TEXT DEFAULT 'targetable',
  p_status      TEXT DEFAULT NULL,
  p_reason      TEXT DEFAULT NULL,
  p_search      TEXT DEFAULT NULL,
  p_limit       INTEGER DEFAULT 50,
  p_offset      INTEGER DEFAULT 0
)
RETURNS TABLE (
  log_id UUID, customer_id UUID, subscriber_id UUID, status TEXT, reason TEXT, rule TEXT, message_id TEXT,
  updated_at TIMESTAMPTZ, customer JSONB, device JSONB, total BIGINT
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  SELECT l.id, l.customer_id, l.subscriber_id, l.status, l.reason, l.rule, l.message_id, coalesce(l.updated_at, l."timestamp"),
         CASE WHEN c.id IS NULL THEN NULL
              ELSE to_jsonb(c) - 'tenant_id' - 'environment' - 'deleted_at' - 'location' END,
         CASE WHEN s.id IS NULL THEN NULL
              ELSE jsonb_build_object('browser', s.browser, 'os', s.os, 'device', s.device, 'ecid', s.ecid,
                                      'site_id', s.site_id, 'last_seen', s.last_seen, 'subscribed_at', s.created_at) END,
         count(*) OVER ()
  FROM public.customer_delivery_log l
  LEFT JOIN public.customers c ON c.id = l.customer_id AND c.tenant_id = l.tenant_id
  LEFT JOIN public.web_push_subscribers s ON s.id = l.subscriber_id AND s.tenant_id = l.tenant_id
  WHERE l.delivery_id = p_delivery_id
    AND CASE WHEN p_view = 'excluded' THEN l.status = 'excluded' ELSE l.status <> 'excluded' END
    AND (p_status IS NULL OR l.status = p_status)
    AND (p_reason IS NULL OR l.reason = p_reason)
    AND (coalesce(btrim(p_search), '') = ''
         OR l.customer_id::text = btrim(p_search)
         OR l.subscriber_id::text = btrim(p_search)
         OR s.ecid ILIKE '%' || btrim(p_search) || '%'
         OR s.browser ILIKE '%' || btrim(p_search) || '%'
         OR c.email ILIKE '%' || btrim(p_search) || '%'
         OR c.mobile ILIKE '%' || btrim(p_search) || '%'
         OR (coalesce(c.first_name, '') || ' ' || coalesce(c.last_name, '')) ILIKE '%' || btrim(p_search) || '%')
  ORDER BY l.customer_id NULLS LAST, l.subscriber_id
  LIMIT greatest(least(coalesce(p_limit, 50), 200), 1)
  OFFSET greatest(coalesce(p_offset, 0), 0);
$$;
REVOKE ALL ON FUNCTION public.campaign_delivery_recipients(UUID, TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.campaign_delivery_recipients(UUID, TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER) TO authenticated, service_role;

-- Check (one row, all true).
SELECT
  EXISTS (SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'customer_delivery_log' AND column_name = 'subscriber_id') AS has_subscriber_column,
  to_regprocedure('public.campaign_delivery_add_devices(uuid, uuid[])') IS NOT NULL AS has_add_devices,
  position('subscriber_id' IN pg_get_functiondef('public.campaign_delivery_dispatch(uuid, integer)'::regprocedure)) > 0 AS dispatch_sends_devices;
