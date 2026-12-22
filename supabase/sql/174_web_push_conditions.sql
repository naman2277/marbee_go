-- =============================================================================
-- 174 — Web Push campaigns: custom conditions on customer fields (D-068). Run after 173.
-- =============================================================================
-- The filter sent by the composer may carry "conditions": a group of customer-field rules with
-- nested AND / OR, as in 171. Same two functions as 173 with that one addition; the count and
-- the send both use it. A filter without conditions behaves exactly as before.
--
-- Re-runnable. Rollback: run 173 again (the app then refuses to send with custom conditions).
-- =============================================================================

CREATE OR REPLACE FUNCTION public.web_push_fill_broadcast_targets(
  p_tenant_id UUID, p_environment TEXT, p_filter JSONB, p_customer_ids UUID[]
)
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  f          JSONB := coalesce(p_filter, '{}'::jsonb);
  v_browsers TEXT[];
  v_os       TEXT[];
  v_devices  TEXT[];
  v_sites    TEXT[];
  v_sub_days INT;
  v_act_days INT;
  v_linked   TEXT := coalesce(f->>'linked', 'any');
  v_by_customer BOOLEAN := p_customer_ids IS NOT NULL;
  xs JSONB := coalesce(f->'exclusions', '[]'::jsonb);
  v_x JSONB; v_i INT := 0; v_match TEXT; v_chans TEXT; v_win TEXT; v_hit TEXT; v_device TEXT;
  n INT;
BEGIN
  IF jsonb_typeof(f) <> 'object' THEN RAISE EXCEPTION 'audience filter must be an object' USING ERRCODE = 'check_violation'; END IF;
  IF v_linked NOT IN ('any', 'linked', 'anonymous') THEN RAISE EXCEPTION 'linked must be any, linked or anonymous' USING ERRCODE = 'check_violation'; END IF;
  IF jsonb_typeof(f->'browsers') = 'array' THEN SELECT array_agg(x) INTO v_browsers FROM jsonb_array_elements_text(f->'browsers') x; END IF;
  IF jsonb_typeof(f->'os') = 'array' THEN SELECT array_agg(x) INTO v_os FROM jsonb_array_elements_text(f->'os') x; END IF;
  IF jsonb_typeof(f->'devices') = 'array' THEN SELECT array_agg(x) INTO v_devices FROM jsonb_array_elements_text(f->'devices') x; END IF;
  IF jsonb_typeof(f->'sites') = 'array' THEN SELECT array_agg(x) INTO v_sites FROM jsonb_array_elements_text(f->'sites') x; END IF;
  IF (f->>'subscribed_within_days') ~ '^\d{1,4}$' THEN v_sub_days := (f->>'subscribed_within_days')::int; END IF;
  IF (f->>'active_within_days') ~ '^\d{1,4}$' THEN v_act_days := (f->>'active_within_days')::int; END IF;
  IF v_by_customer AND cardinality(p_customer_ids) > 500000 THEN
    RAISE EXCEPTION 'audience too large (max 500,000 customers)' USING ERRCODE = 'check_violation';
  END IF;

  CREATE TEMP TABLE IF NOT EXISTS pg_temp._wp_targets (subscriber_id UUID PRIMARY KEY, customer_id UUID, excluded BOOLEAN, fresh BOOLEAN) ON COMMIT DROP;
  TRUNCATE pg_temp._wp_targets;
  CREATE TEMP TABLE IF NOT EXISTS pg_temp._wp_bc_customers (id UUID PRIMARY KEY) ON COMMIT DROP;
  TRUNCATE pg_temp._wp_bc_customers;
  IF v_by_customer THEN
    INSERT INTO pg_temp._wp_bc_customers (id) SELECT DISTINCT c FROM unnest(p_customer_ids) c WHERE c IS NOT NULL;
  END IF;

  INSERT INTO pg_temp._wp_targets (subscriber_id, customer_id, excluded, fresh)
  SELECT DISTINCT ON (s.id) s.id, coalesce(s.customer_id, ci.customer_id), FALSE, TRUE
  FROM public.web_push_subscribers s
  LEFT JOIN public.customer_identities ci
    ON ci.tenant_id = s.tenant_id AND ci.environment = s.environment AND s.customer_id IS NULL
   AND s.ecid IS NOT NULL AND (ci.ecid = s.ecid OR ci.anonymous_id = s.ecid) AND ci.customer_id IS NOT NULL
  WHERE s.tenant_id = p_tenant_id
    AND s.environment = p_environment
    AND s.subscription_status = 'active'
    AND coalesce(s.permission_status, 'granted') = 'granted'
    AND (v_browsers IS NULL OR s.browser = ANY (v_browsers))
    AND (v_os IS NULL OR s.os = ANY (v_os))
    AND (v_devices IS NULL OR s.device = ANY (v_devices))
    AND (v_sites IS NULL OR s.site_id = ANY (v_sites))
    AND (v_sub_days IS NULL OR s.created_at >= NOW() - make_interval(days => v_sub_days))
    AND (v_act_days IS NULL OR coalesce(s.last_seen, s.created_at) >= NOW() - make_interval(days => v_act_days))
  ORDER BY s.id, ci.customer_id NULLS LAST;

  IF v_by_customer THEN
    DELETE FROM pg_temp._wp_targets t
    WHERE t.customer_id IS NULL OR NOT EXISTS (SELECT 1 FROM pg_temp._wp_bc_customers c WHERE c.id = t.customer_id);
  END IF;
  IF v_linked = 'linked' THEN DELETE FROM pg_temp._wp_targets WHERE customer_id IS NULL; END IF;
  IF v_linked = 'anonymous' THEN DELETE FROM pg_temp._wp_targets WHERE customer_id IS NOT NULL; END IF;

  -- Custom conditions on customer fields, nested AND / OR (audience engine, 140). Anonymous browsers have no
  -- customer, so they never match. Bad or empty conditions raise: a send never goes wider than asked.
  IF f ? 'conditions' THEN
    IF coalesce(jsonb_typeof(f->'conditions'->'children'), '') <> 'array' OR jsonb_array_length(f->'conditions'->'children') = 0 THEN
      RAISE EXCEPTION 'add at least one condition' USING ERRCODE = 'check_violation';
    END IF;
    v_match := public.audience_compile(jsonb_build_object('schemaSlug', 'customer', 'root', f->'conditions'), p_tenant_id, p_environment);
    EXECUTE 'DELETE FROM pg_temp._wp_targets t WHERE t.customer_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.customers c'
      || ' WHERE c.id = t.customer_id AND c.tenant_id = $1 AND c.environment = $2 AND c.deleted_at IS NULL AND (' || v_match || '))'
      USING p_tenant_id, p_environment;
  END IF;

  -- Exclusions (171 rules). Opted-out devices are marked first, so each device counts at the first step
  -- that removes it. A bad exclusion raises: a send never goes out with an exclusion ignored.
  CREATE TEMP TABLE IF NOT EXISTS pg_temp._wp_bc_removed (i INT PRIMARY KEY, n INT) ON COMMIT DROP;
  TRUNCATE pg_temp._wp_bc_removed;
  IF jsonb_typeof(xs) <> 'array' OR jsonb_array_length(xs) > 10 THEN
    RAISE EXCEPTION 'exclusions must be a list of at most 10' USING ERRCODE = 'check_violation';
  END IF;
  IF jsonb_array_length(xs) > 0 THEN
    UPDATE pg_temp._wp_targets t SET excluded = TRUE
    WHERE t.customer_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.exclusions e
      WHERE e.tenant_id = p_tenant_id AND e.customer_id = t.customer_id
        AND (e.channel IS NULL OR e.channel = 'web_push')
        AND e.start_date <= CURRENT_DATE AND (e.end_date IS NULL OR e.end_date >= CURRENT_DATE));
    FOR v_x IN SELECT * FROM jsonb_array_elements(xs) LOOP
      v_i := v_i + 1;
      -- Known customers: anything the customer received or clicked, on any of their devices.
      v_hit := 'EXISTS (SELECT 1 FROM public.customers c WHERE c.id = t.customer_id AND c.tenant_id = $1 AND c.environment = $2 AND '
        || public.broadcast__exclusion(v_x, 'exclusion:' || (v_i - 1)) || ')';
      -- Anonymous browsers have no customer: their own web pushes are matched by device.
      v_chans := public.broadcast__channels(v_x->'channels', 'exclusion:' || (v_i - 1));
      IF v_x->>'kind' IN ('received', 'clicked') AND (v_chans IS NULL OR position('''web_push''' IN v_chans) > 0) THEN
        v_device := 'SELECT 1 FROM public.engagement_log d WHERE d.channel = ''web_push'' AND d.metadata->>''subscriber_id'' = t.subscriber_id::text'
          || ' AND d.tenant_id = $1 AND d.environment = $2 AND d.event = ''delivered''';
        IF v_x->>'kind' = 'received' THEN
          v_win := public.audience__window(v_x->'window', 'd."timestamp"', 'exclusion:' || (v_i - 1));
          v_hit := v_hit || ' OR EXISTS (' || v_device || coalesce(' AND ' || v_win, '') || ')';
        ELSE
          v_hit := v_hit || ' OR EXISTS (' || v_device || ' AND (EXISTS (SELECT 1 FROM public.engagement_log g'
            || ' WHERE g.tenant_id = $1 AND g.message_id = d.message_id AND g.event = ''clicked'''
            || coalesce(' AND ' || public.audience__window(v_x->'window', 'g."timestamp"', 'exclusion:' || (v_i - 1)), '') || ')'
            || ' OR EXISTS (SELECT 1 FROM public.engagement_hits h WHERE h.tenant_id = $1 AND h.message_id = d.message_id AND h.event = ''clicked'''
            || coalesce(' AND ' || public.audience__window(v_x->'window', 'h.occurred_at', 'exclusion:' || (v_i - 1)), '') || ')))';
        END IF;
      END IF;
      EXECUTE 'DELETE FROM pg_temp._wp_targets t WHERE NOT t.excluded AND (' || v_hit || ')' USING p_tenant_id, p_environment;
      GET DIAGNOSTICS n = ROW_COUNT;
      INSERT INTO pg_temp._wp_bc_removed (i, n) VALUES (v_i, n);
    END LOOP;
  END IF;

  SELECT count(*) INTO n FROM pg_temp._wp_targets;
  RETURN n;
END;
$$;

REVOKE ALL ON FUNCTION public.web_push_fill_broadcast_targets(UUID, TEXT, JSONB, UUID[]) FROM PUBLIC;
DO $$ BEGIN EXECUTE 'REVOKE ALL ON FUNCTION public.web_push_fill_broadcast_targets(UUID, TEXT, JSONB, UUID[]) FROM anon, authenticated';
EXCEPTION WHEN undefined_object THEN NULL; END $$;
GRANT EXECUTE ON FUNCTION public.web_push_fill_broadcast_targets(UUID, TEXT, JSONB, UUID[]) TO service_role;

CREATE OR REPLACE FUNCTION public.web_push_audience_count(
  p_tenant_id UUID, p_environment TEXT, p_filter JSONB DEFAULT '{}', p_customer_ids UUID[] DEFAULT NULL,
  p_send_at TIMESTAMPTZ DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_today DATE := CURRENT_DATE;
  v_day DATE := (timezone('utc', greatest(coalesce(p_send_at, NOW()), NOW())))::date;
  n_devices INT; n_linked INT; n_excluded INT; v_cap INT; v_used INT;
BEGIN
  IF auth.uid() IS NULL OR NOT public.user_has_tenant_access(p_tenant_id) THEN
    RAISE EXCEPTION 'You do not have access to this workspace' USING ERRCODE = 'insufficient_privilege';
  END IF;
  n_devices := public.web_push_fill_broadcast_targets(p_tenant_id, p_environment, p_filter, p_customer_ids);
  SELECT count(*) FILTER (WHERE customer_id IS NOT NULL),
         count(*) FILTER (WHERE customer_id IS NOT NULL AND EXISTS (
           SELECT 1 FROM public.exclusions e
           WHERE e.tenant_id = p_tenant_id AND e.customer_id = t.customer_id
             AND (e.channel IS NULL OR e.channel = 'web_push')
             AND e.start_date <= v_today AND (e.end_date IS NULL OR e.end_date >= v_today)))
  INTO n_linked, n_excluded
  FROM pg_temp._wp_targets t;
  v_cap := coalesce(public.web_push_daily_cap(p_tenant_id), 100000);
  SELECT count(*) INTO v_used FROM public.web_push_outbox
  WHERE tenant_id = p_tenant_id AND send_on = v_day AND status <> 'skipped';
  RETURN jsonb_build_object(
    'devices', n_devices, 'linked', n_linked, 'anonymous', n_devices - n_linked,
    'excluded', n_excluded,
    'conditions', TRUE,   -- tells the app this database applies custom conditions
    -- Devices removed by each exclusion, in order (its presence tells the app exclusions are supported).
    'removed', (SELECT coalesce(jsonb_agg(r.n ORDER BY r.i), '[]'::jsonb) FROM pg_temp._wp_bc_removed r),
    'customers', (SELECT count(DISTINCT t.customer_id) FROM pg_temp._wp_targets t WHERE t.customer_id IS NOT NULL),
    'daily_cap', v_cap, 'cap_remaining', greatest(v_cap - v_used, 0));
END;
$$;

REVOKE ALL ON FUNCTION public.web_push_audience_count(UUID, TEXT, JSONB, UUID[], TIMESTAMPTZ) FROM PUBLIC;
DO $$ BEGIN EXECUTE 'REVOKE ALL ON FUNCTION public.web_push_audience_count(UUID, TEXT, JSONB, UUID[], TIMESTAMPTZ) FROM anon';
EXCEPTION WHEN undefined_object THEN NULL; END $$;
GRANT EXECUTE ON FUNCTION public.web_push_audience_count(UUID, TEXT, JSONB, UUID[], TIMESTAMPTZ) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
