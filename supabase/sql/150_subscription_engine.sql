-- =============================================================================
-- MARBEE — 150 · Subscription engine (D-055). Run after 146. Re-runnable, additive.
--
-- Moves information-service subscriptions onto tenant- and permission-checked server functions:
--   * reads need customers.read, changes need customers.write (was: any member, any change);
--   * subscription rows and their history are written ONLY by these functions — the browser can no
--     longer insert/edit/delete them, and the actor comes from auth.uid(), not the client;
--   * bulk subscribe is one set-based statement (customers, pasted emails/mobiles/IDs, or an audience);
--   * every count is computed here, including "reachable" = subscribed + channel consent + contact +
--     not excluded + live profile (same rules as the audience engine's reach, plus global exclusions);
--   * expiry runs daily on pg_cron.
-- No data is changed or deleted. Rollback at the bottom.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Schema (additive)
-- ---------------------------------------------------------------------------
ALTER TABLE public.service_subscription_events ADD COLUMN IF NOT EXISTS actor_id UUID;

ALTER TABLE public.service_subscriptions DROP CONSTRAINT IF EXISTS service_subscriptions_source_check;
ALTER TABLE public.service_subscriptions ADD CONSTRAINT service_subscriptions_source_check
  CHECK (source IN ('manual', 'import', 'form', 'workflow', 'link', 'audience', 'api'));

CREATE INDEX IF NOT EXISTS idx_service_subscriptions_expiry
  ON public.service_subscriptions (expires_at) WHERE status IN ('active', 'pending') AND expires_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_service_subscriptions_tenant_service
  ON public.service_subscriptions (tenant_id, service_id, status);

-- ---------------------------------------------------------------------------
-- Policies: read with customers.read; services edited with customers.write;
-- subscriptions + events are server-written only.
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "information_services_tenant_access" ON public.information_services;
DROP POLICY IF EXISTS information_services_read ON public.information_services;
DROP POLICY IF EXISTS information_services_insert ON public.information_services;
DROP POLICY IF EXISTS information_services_update ON public.information_services;
DROP POLICY IF EXISTS information_services_delete ON public.information_services;
CREATE POLICY information_services_read ON public.information_services FOR SELECT
  USING (public.user_has_permission(tenant_id, 'customers.read'));
CREATE POLICY information_services_insert ON public.information_services FOR INSERT
  WITH CHECK (public.user_has_permission(tenant_id, 'customers.write'));
CREATE POLICY information_services_update ON public.information_services FOR UPDATE
  USING (public.user_has_permission(tenant_id, 'customers.write'))
  WITH CHECK (public.user_has_permission(tenant_id, 'customers.write'));
CREATE POLICY information_services_delete ON public.information_services FOR DELETE
  USING (public.user_has_permission(tenant_id, 'customers.write'));
REVOKE ALL ON public.information_services FROM anon;
REVOKE ALL ON public.information_services FROM authenticated;
GRANT SELECT, INSERT, DELETE ON public.information_services TO authenticated;
-- subscriber_count is server-maintained: members may update every other column.
GRANT UPDATE (name, slug, description, channel, delivery_mode, confirmation_mode, send_subscribe_confirmation,
  send_unsubscribe_confirmation, subscribe_template, unsubscribe_template, unlimited, validity_value,
  validity_unit, status) ON public.information_services TO authenticated;

DROP POLICY IF EXISTS "service_subscriptions_tenant_access" ON public.service_subscriptions;
DROP POLICY IF EXISTS service_subscriptions_read ON public.service_subscriptions;
CREATE POLICY service_subscriptions_read ON public.service_subscriptions FOR SELECT
  USING (public.user_has_permission(tenant_id, 'customers.read'));
REVOKE ALL ON public.service_subscriptions FROM anon;
REVOKE ALL ON public.service_subscriptions FROM authenticated;
GRANT SELECT ON public.service_subscriptions TO authenticated;

DROP POLICY IF EXISTS "service_subscription_events_tenant_access" ON public.service_subscription_events;
DROP POLICY IF EXISTS service_subscription_events_read ON public.service_subscription_events;
CREATE POLICY service_subscription_events_read ON public.service_subscription_events FOR SELECT
  USING (public.user_has_permission(tenant_id, 'customers.read'));
REVOKE ALL ON public.service_subscription_events FROM anon;
REVOKE ALL ON public.service_subscription_events FROM authenticated;
GRANT SELECT ON public.service_subscription_events TO authenticated;

-- ---------------------------------------------------------------------------
-- Helpers (internal)
-- ---------------------------------------------------------------------------

-- Why a profile can't be messaged on a channel; NULL = reachable.
CREATE OR REPLACE FUNCTION public.sub__reach_reason(p_channel TEXT, c public.customers)
RETURNS TEXT LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT CASE
    WHEN c.id IS NULL OR c.deleted_at IS NOT NULL OR c.status <> 'active' THEN 'inactive'
    WHEN EXISTS (SELECT 1 FROM public.exclusions x WHERE x.tenant_id = c.tenant_id AND x.environment = c.environment
                 AND x.customer_id = c.id AND (x.channel IS NULL OR x.channel = p_channel)
                 AND x.start_date <= current_date AND (x.end_date IS NULL OR x.end_date >= current_date)) THEN 'excluded'
    WHEN p_channel = 'email' AND (c.email IS NULL OR position('@' in c.email) = 0) THEN 'no_contact'
    WHEN p_channel IN ('sms', 'whatsapp') AND length(regexp_replace(COALESCE(c.mobile, ''), '\D', '', 'g')) < 7 THEN 'no_contact'
    WHEN p_channel = 'email' AND NOT c.consent_email THEN 'no_consent'
    WHEN p_channel = 'sms' AND NOT c.consent_sms THEN 'no_consent'
    WHEN p_channel = 'whatsapp' AND NOT c.consent_whatsapp THEN 'no_consent'
    WHEN p_channel = 'web_push' AND NOT EXISTS (SELECT 1 FROM public.web_push_subscribers w
           WHERE w.tenant_id = c.tenant_id AND w.environment = c.environment AND w.customer_id = c.id
             AND w.subscription_status = 'active') THEN 'no_contact'
    WHEN p_channel = 'mobile_app' THEN 'channel_not_live'
    ELSE NULL
  END
$$;

-- Load a service and check the caller's permission on its workspace. Raises when missing or denied
-- (same message for both, so ids from other workspaces reveal nothing).
CREATE OR REPLACE FUNCTION public.sub__service(p_service_id UUID, p_perm TEXT)
RETURNS public.information_services LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s public.information_services;
BEGIN
  SELECT * INTO s FROM public.information_services WHERE id = p_service_id;
  IF NOT FOUND OR auth.uid() IS NULL OR NOT public.user_has_permission(s.tenant_id, p_perm) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Service not found or permission denied';
  END IF;
  RETURN s;
END $$;

CREATE OR REPLACE FUNCTION public.sub__recount(p_service_id UUID)
RETURNS INTEGER LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE public.information_services s
     SET subscriber_count = (SELECT count(*) FROM public.service_subscriptions x WHERE x.service_id = s.id AND x.status = 'active')
   WHERE s.id = p_service_id
  RETURNING subscriber_count
$$;

-- Set-based subscribe of customer ids (already filtered to the service's workspace by callers or here).
CREATE OR REPLACE FUNCTION public.sub__subscribe(s public.information_services, p_ids UUID[], p_source TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_pending BOOLEAN := s.confirmation_mode = 'double_opt_in';
  v_expires TIMESTAMPTZ := CASE WHEN s.unlimited OR s.validity_value IS NULL THEN NULL
    WHEN s.validity_unit = 'months' THEN now() + make_interval(months => s.validity_value)
    ELSE now() + make_interval(days => s.validity_value) END;
  v_new INT := 0; v_re INT := 0; v_valid INT := 0;
BEGIN
  IF s.status <> 'active' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Service is archived';
  END IF;
  IF p_source IS NULL OR p_source NOT IN ('manual', 'import', 'form', 'workflow', 'link', 'audience', 'api') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid source';
  END IF;
  IF COALESCE(cardinality(p_ids), 0) > 250000 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'At most 250,000 profiles per call';
  END IF;

  CREATE TEMP TABLE IF NOT EXISTS sub_tmp_ids (customer_id UUID PRIMARY KEY, prev TEXT) ON COMMIT DROP;
  TRUNCATE sub_tmp_ids;
  INSERT INTO sub_tmp_ids (customer_id, prev)
  SELECT c.id, x.status
    FROM (SELECT DISTINCT unnest(p_ids) AS id) i
    JOIN public.customers c ON c.id = i.id AND c.tenant_id = s.tenant_id AND c.environment = s.environment
         AND c.deleted_at IS NULL AND c.status = 'active'
    LEFT JOIN public.service_subscriptions x ON x.service_id = s.id AND x.customer_id = c.id;
  GET DIAGNOSTICS v_valid = ROW_COUNT;
  -- already active, or already pending awaiting confirmation: nothing to do
  DELETE FROM sub_tmp_ids WHERE prev = 'active' OR (prev = 'pending' AND v_pending);

  INSERT INTO public.service_subscriptions AS t (tenant_id, environment, service_id, customer_id, status, source,
    subscribed_at, confirmed_at, unsubscribed_at, expires_at)
  SELECT s.tenant_id, s.environment, s.id, customer_id, CASE WHEN v_pending THEN 'pending' ELSE 'active' END, p_source,
         now(), CASE WHEN v_pending THEN NULL ELSE now() END, NULL, v_expires
    FROM sub_tmp_ids
  ON CONFLICT (service_id, customer_id) DO UPDATE
    SET status = EXCLUDED.status, source = EXCLUDED.source, subscribed_at = EXCLUDED.subscribed_at,
        confirmed_at = EXCLUDED.confirmed_at, unsubscribed_at = NULL, expires_at = EXCLUDED.expires_at;

  INSERT INTO public.service_subscription_events (tenant_id, environment, service_id, subscription_id, customer_id,
    event_type, source, actor_id, actor_email, metadata)
  SELECT s.tenant_id, s.environment, s.id, x.id, t.customer_id,
         CASE WHEN t.prev IN ('unsubscribed', 'expired') THEN 'resubscribe' ELSE 'subscribe' END,
         p_source, auth.uid(), (SELECT email FROM auth.users WHERE id = auth.uid()),
         jsonb_build_object('confirmation_mode', s.confirmation_mode, 'status', x.status)
    FROM sub_tmp_ids t JOIN public.service_subscriptions x ON x.service_id = s.id AND x.customer_id = t.customer_id;

  SELECT count(*) FILTER (WHERE prev IS NULL OR prev = 'pending'), count(*) FILTER (WHERE prev IN ('unsubscribed', 'expired'))
    INTO v_new, v_re FROM sub_tmp_ids;
  PERFORM public.sub__recount(s.id);
  RETURN jsonb_build_object('added', v_new, 'resubscribed', v_re,
    'already', v_valid - v_new - v_re, 'skipped', (SELECT count(DISTINCT u) FROM unnest(p_ids) u) - v_valid,
    'status', CASE WHEN v_pending THEN 'pending' ELSE 'active' END);
END $$;

-- ---------------------------------------------------------------------------
-- Public API (authenticated)
-- ---------------------------------------------------------------------------

-- Every service in a workspace with its counts, in one query.
CREATE OR REPLACE FUNCTION public.sub_services_overview(p_tenant_id UUID, p_environment TEXT)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.user_has_permission(p_tenant_id, 'customers.read') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Permission denied: customers.read';
  END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(to_jsonb(s) || jsonb_build_object(
      'active', COALESCE(k.active, 0), 'pending', COALESCE(k.pending, 0),
      'unsubscribed', COALESCE(k.unsub, 0), 'expired', COALESCE(k.expired, 0),
      'reachable', COALESCE(k.reachable, 0), 'joined_30d', COALESCE(k.joined, 0), 'left_30d', COALESCE(k.left_, 0))
      ORDER BY s.updated_at DESC)
    FROM public.information_services s
    LEFT JOIN LATERAL (
      SELECT count(*) FILTER (WHERE x.status = 'active') AS active,
             count(*) FILTER (WHERE x.status = 'pending') AS pending,
             count(*) FILTER (WHERE x.status = 'unsubscribed') AS unsub,
             count(*) FILTER (WHERE x.status = 'expired') AS expired,
             count(*) FILTER (WHERE x.status = 'active' AND public.sub__reach_reason(s.channel, c) IS NULL) AS reachable,
             count(*) FILTER (WHERE x.status IN ('active', 'pending') AND x.subscribed_at >= now() - interval '30 days') AS joined,
             count(*) FILTER (WHERE x.status IN ('unsubscribed', 'expired')
                              AND COALESCE(x.unsubscribed_at, x.expires_at, x.updated_at) >= now() - interval '30 days') AS left_
        FROM public.service_subscriptions x LEFT JOIN public.customers c ON c.id = x.customer_id
       WHERE x.service_id = s.id) k ON TRUE
    WHERE s.tenant_id = p_tenant_id AND s.environment = p_environment), '[]'::jsonb);
END $$;

-- KPIs, daily trend, sources and reachability reasons for one service.
CREATE OR REPLACE FUNCTION public.sub_service_stats(p_service_id UUID, p_days INT DEFAULT 30)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s public.information_services := public.sub__service(p_service_id, 'customers.read');
  v_days INT := greatest(7, least(COALESCE(p_days, 30), 365));
  v JSONB;
BEGIN
  SELECT jsonb_build_object(
    'active', count(*) FILTER (WHERE x.status = 'active'),
    'pending', count(*) FILTER (WHERE x.status = 'pending'),
    'unsubscribed', count(*) FILTER (WHERE x.status = 'unsubscribed'),
    'expired', count(*) FILTER (WHERE x.status = 'expired'),
    'reachable', count(*) FILTER (WHERE x.status = 'active' AND public.sub__reach_reason(s.channel, c) IS NULL),
    'expiring_7d', count(*) FILTER (WHERE x.status = 'active' AND x.expires_at < now() + interval '7 days'))
    INTO v
    FROM public.service_subscriptions x LEFT JOIN public.customers c ON c.id = x.customer_id
   WHERE x.service_id = s.id;

  RETURN v || jsonb_build_object(
    'days', v_days,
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
    'unreachable', (SELECT COALESCE(jsonb_object_agg(reason, n), '{}'::jsonb) FROM (
        SELECT public.sub__reach_reason(s.channel, c) AS reason, count(*) AS n
          FROM public.service_subscriptions x LEFT JOIN public.customers c ON c.id = x.customer_id
         WHERE x.service_id = s.id AND x.status = 'active' GROUP BY 1) z WHERE reason IS NOT NULL));
END $$;

-- Paged members with reachability.
CREATE OR REPLACE FUNCTION public.sub_members(
  p_service_id UUID, p_search TEXT DEFAULT NULL, p_status TEXT DEFAULT NULL, p_limit INT DEFAULT 50, p_offset INT DEFAULT 0)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s public.information_services := public.sub__service(p_service_id, 'customers.read');
  v_q TEXT := NULLIF(btrim(COALESCE(p_search, '')), '');
  v_lim INT := greatest(1, least(COALESCE(p_limit, 50), 200));
  v_off INT := greatest(0, COALESCE(p_offset, 0));
BEGIN
  IF p_status IS NOT NULL AND p_status NOT IN ('active', 'pending', 'unsubscribed', 'expired') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid status';
  END IF;
  RETURN (
    WITH m AS (
      SELECT x.*, c.email, c.mobile, c.first_name, c.last_name, public.sub__reach_reason(s.channel, c) AS reason
        FROM public.service_subscriptions x LEFT JOIN public.customers c ON c.id = x.customer_id
       WHERE x.service_id = s.id AND (p_status IS NULL OR x.status = p_status)
         AND (v_q IS NULL OR c.email ILIKE '%' || v_q || '%' OR c.mobile ILIKE '%' || v_q || '%'
              OR (COALESCE(c.first_name, '') || ' ' || COALESCE(c.last_name, '')) ILIKE '%' || v_q || '%'))
    SELECT jsonb_build_object('total', (SELECT count(*) FROM m),
      'rows', COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'id', id, 'customer_id', customer_id, 'status', status, 'source', source,
          'subscribed_at', subscribed_at, 'confirmed_at', confirmed_at, 'unsubscribed_at', unsubscribed_at,
          'expires_at', expires_at, 'email', email, 'mobile', mobile, 'first_name', first_name, 'last_name', last_name,
          'reachable', reason IS NULL AND status = 'active', 'reason', reason) ORDER BY subscribed_at DESC, id)
        FROM (SELECT * FROM m ORDER BY subscribed_at DESC, id LIMIT v_lim OFFSET v_off) p), '[]'::jsonb)));
END $$;

CREATE OR REPLACE FUNCTION public.sub_subscribe(p_service_id UUID, p_customer_ids UUID[], p_source TEXT DEFAULT 'manual')
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  RETURN public.sub__subscribe(public.sub__service(p_service_id, 'customers.write'), p_customer_ids, p_source);
END $$;

-- Paste a list of emails / mobiles / customer ids; matched only inside the service's workspace.
CREATE OR REPLACE FUNCTION public.sub_subscribe_contacts(p_service_id UUID, p_values TEXT[], p_kind TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s public.information_services := public.sub__service(p_service_id, 'customers.write');
  v_ids UUID[]; v_vals TEXT[]; r JSONB;
BEGIN
  IF p_kind NOT IN ('email', 'mobile', 'customer_id') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Match by email, mobile or customer_id';
  END IF;
  IF COALESCE(cardinality(p_values), 0) > 50000 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'At most 50,000 values per paste';
  END IF;
  SELECT array_agg(DISTINCT v) INTO v_vals FROM (
    SELECT CASE p_kind WHEN 'email' THEN lower(btrim(u))
                       WHEN 'mobile' THEN right(regexp_replace(u, '\D', '', 'g'), 10)
                       ELSE btrim(u) END AS v
      FROM unnest(p_values) u) z WHERE v IS NOT NULL AND v <> '';
  SELECT array_agg(DISTINCT c.id) INTO v_ids FROM public.customers c
   WHERE c.tenant_id = s.tenant_id AND c.environment = s.environment AND c.deleted_at IS NULL AND c.status = 'active'
     AND CASE p_kind
       WHEN 'email' THEN lower(c.email) = ANY (v_vals)
       WHEN 'mobile' THEN length(regexp_replace(COALESCE(c.mobile, ''), '\D', '', 'g')) >= 7
                          AND right(regexp_replace(c.mobile, '\D', '', 'g'), 10) = ANY (v_vals)
       ELSE c.id::text = ANY (v_vals) END;
  r := public.sub__subscribe(s, COALESCE(v_ids, '{}'), 'import');
  RETURN r || jsonb_build_object('values', COALESCE(cardinality(v_vals), 0), 'matched', COALESCE(cardinality(v_ids), 0));
END $$;

-- Subscribe the current members of an audience in the same workspace.
CREATE OR REPLACE FUNCTION public.sub_subscribe_audience(p_service_id UUID, p_audience_id UUID)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s public.information_services := public.sub__service(p_service_id, 'customers.write');
  a public.audiences; v_ids UUID[];
BEGIN
  SELECT * INTO a FROM public.audiences WHERE id = p_audience_id AND tenant_id = s.tenant_id AND environment = s.environment;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Audience not found in this workspace';
  END IF;
  SELECT array_agg(id) INTO v_ids FROM public.audience_member_ids(s.tenant_id, s.environment, jsonb_build_object('audience_id', a.id), 250001) id;
  -- One more than the limit is asked for, so a larger audience is refused instead of partly subscribed.
  IF cardinality(v_ids) > 250000 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'This audience has more than 250,000 members. Nobody was subscribed; split it into smaller audiences.';
  END IF;
  RETURN public.sub__subscribe(s, COALESCE(v_ids, '{}'), 'audience') || jsonb_build_object('audience', a.name);
END $$;

CREATE OR REPLACE FUNCTION public.sub_unsubscribe(p_service_id UUID, p_subscription_ids UUID[], p_source TEXT DEFAULT 'manual')
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s public.information_services := public.sub__service(p_service_id, 'customers.write'); n INT;
BEGIN
  WITH u AS (
    UPDATE public.service_subscriptions x SET status = 'unsubscribed', unsubscribed_at = now()
     WHERE x.service_id = s.id AND x.id = ANY (p_subscription_ids) AND x.status IN ('active', 'pending')
    RETURNING x.id, x.customer_id),
  e AS (
    INSERT INTO public.service_subscription_events (tenant_id, environment, service_id, subscription_id, customer_id,
      event_type, source, actor_id, actor_email)
    SELECT s.tenant_id, s.environment, s.id, u.id, u.customer_id, 'unsubscribe', COALESCE(p_source, 'manual'),
           auth.uid(), (SELECT email FROM auth.users WHERE id = auth.uid()) FROM u
    RETURNING 1)
  SELECT count(*) INTO n FROM e;
  PERFORM public.sub__recount(s.id);
  RETURN n;
END $$;

CREATE OR REPLACE FUNCTION public.sub_confirm(p_service_id UUID, p_subscription_ids UUID[])
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s public.information_services := public.sub__service(p_service_id, 'customers.write'); n INT;
BEGIN
  WITH u AS (
    UPDATE public.service_subscriptions x SET status = 'active', confirmed_at = now()
     WHERE x.service_id = s.id AND x.id = ANY (p_subscription_ids) AND x.status = 'pending'
    RETURNING x.id, x.customer_id),
  e AS (
    INSERT INTO public.service_subscription_events (tenant_id, environment, service_id, subscription_id, customer_id,
      event_type, source, actor_id, actor_email)
    SELECT s.tenant_id, s.environment, s.id, u.id, u.customer_id, 'confirm', 'manual',
           auth.uid(), (SELECT email FROM auth.users WHERE id = auth.uid()) FROM u
    RETURNING 1)
  SELECT count(*) INTO n FROM e;
  PERFORM public.sub__recount(s.id);
  RETURN n;
END $$;

-- Paged, append-only history.
CREATE OR REPLACE FUNCTION public.sub_events(p_service_id UUID, p_limit INT DEFAULT 50, p_offset INT DEFAULT 0)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s public.information_services := public.sub__service(p_service_id, 'customers.read');
BEGIN
  RETURN jsonb_build_object(
    'total', (SELECT count(*) FROM public.service_subscription_events WHERE service_id = s.id),
    'rows', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', e.id, 'event_type', e.event_type, 'source', e.source,
        'actor_email', e.actor_email, 'created_at', e.created_at, 'customer_id', e.customer_id,
        'email', c.email, 'mobile', c.mobile, 'first_name', c.first_name, 'last_name', c.last_name)
        ORDER BY e.created_at DESC, e.id)
      FROM (SELECT * FROM public.service_subscription_events WHERE service_id = s.id
             ORDER BY created_at DESC, id
             LIMIT greatest(1, least(COALESCE(p_limit, 50), 200)) OFFSET greatest(0, COALESCE(p_offset, 0))) e
      LEFT JOIN public.customers c ON c.id = e.customer_id), '[]'::jsonb));
END $$;

-- Daily job: active/pending subscriptions past expires_at become expired (server only).
CREATE OR REPLACE FUNCTION public.sub_expire_due()
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n INT; sid UUID;
BEGIN
  CREATE TEMP TABLE IF NOT EXISTS sub_tmp_exp (id UUID, service_id UUID) ON COMMIT DROP;
  TRUNCATE sub_tmp_exp;
  WITH u AS (
    UPDATE public.service_subscriptions x SET status = 'expired'
     WHERE x.status IN ('active', 'pending') AND x.expires_at IS NOT NULL AND x.expires_at <= now()
    RETURNING x.id, x.service_id, x.tenant_id, x.environment, x.customer_id),
  e AS (
    INSERT INTO public.service_subscription_events (tenant_id, environment, service_id, subscription_id, customer_id,
      event_type, source)
    SELECT tenant_id, environment, service_id, id, customer_id, 'expire', 'system' FROM u
    RETURNING service_id, subscription_id)
  INSERT INTO sub_tmp_exp SELECT subscription_id, service_id FROM e;
  SELECT count(*) INTO n FROM sub_tmp_exp;
  FOR sid IN SELECT DISTINCT service_id FROM sub_tmp_exp LOOP
    PERFORM public.sub__recount(sid);
  END LOOP;
  RETURN n;
END $$;

-- The legacy recount stays callable but now checks the caller's workspace.
CREATE OR REPLACE FUNCTION public.refresh_service_subscriber_count(p_service_id UUID)
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.sub__service(p_service_id, 'customers.read');
  RETURN public.sub__recount(p_service_id);
END $$;

-- ---------------------------------------------------------------------------
-- Grants. anon gets nothing (REVOKE FROM PUBLIC is not enough on Supabase — DBA-01).
-- ---------------------------------------------------------------------------
DO $g$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.sub__reach_reason(text, public.customers)', 'public.sub__service(uuid, text)', 'public.sub__recount(uuid)',
    'public.sub__subscribe(public.information_services, uuid[], text)', 'public.sub_expire_due()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM authenticated', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'public.sub_services_overview(uuid, text)', 'public.sub_service_stats(uuid, integer)',
    'public.sub_members(uuid, text, text, integer, integer)', 'public.sub_subscribe(uuid, uuid[], text)',
    'public.sub_subscribe_contacts(uuid, text[], text)', 'public.sub_subscribe_audience(uuid, uuid)',
    'public.sub_unsubscribe(uuid, uuid[], text)', 'public.sub_confirm(uuid, uuid[])',
    'public.sub_events(uuid, integer, integer)', 'public.refresh_service_subscriber_count(uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION public.sub_expire_due() TO service_role;
  END IF;
END
$g$;

-- ---------------------------------------------------------------------------
-- Cron: expire daily at 00:30 IST (19:00 UTC).
-- ---------------------------------------------------------------------------
DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE NOTICE 'pg_cron not installed: schedule public.sub_expire_due() daily yourself.';
    RETURN;
  END IF;
  PERFORM cron.unschedule(jobname) FROM cron.job WHERE jobname = 'marbee_subscription_expiry';
  PERFORM cron.schedule('marbee_subscription_expiry', '0 19 * * *', $job$SELECT public.sub_expire_due();$job$);
END
$do$;

-- =============================================================================
-- Rollback (run by hand; not part of the apply chain). Data is untouched.
-- SELECT cron.unschedule('marbee_subscription_expiry');
-- DROP FUNCTION IF EXISTS public.sub_services_overview(uuid, text), public.sub_service_stats(uuid, integer),
--   public.sub_members(uuid, text, text, integer, integer), public.sub_subscribe(uuid, uuid[], text),
--   public.sub_subscribe_contacts(uuid, text[], text), public.sub_subscribe_audience(uuid, uuid),
--   public.sub_unsubscribe(uuid, uuid[], text), public.sub_confirm(uuid, uuid[]), public.sub_events(uuid, integer, integer),
--   public.sub_expire_due(), public.sub__subscribe(public.information_services, uuid[], text),
--   public.sub__recount(uuid), public.sub__reach_reason(text, public.customers);
-- Then re-run supabase/sql/29_subscriptions.sql's policy + GRANT + refresh function blocks
-- (lines "ALTER TABLE ... ENABLE ROW LEVEL SECURITY" through "GRANT EXECUTE ... refresh_service_subscriber_count"),
-- drop the new policies (information_services_read/insert/update/delete, service_subscriptions_read,
-- service_subscription_events_read) and the old web code works again.
-- sub__service is left in place by the above if refresh_service_subscriber_count still uses it; drop it after.
-- =============================================================================
