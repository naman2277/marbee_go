-- =============================================================================
-- 176 — Audiences on the Web Push Subscriber schema (D-069). Run after 175.
-- =============================================================================
-- An audience built on web_push_subscribers is a set of DEVICES. Rules read the subscriber's own fields; a
-- known device (175) can also be matched on its customer's fields. An anonymous device never matches a
-- customer rule, not even "is not".
--   push_audience_compile   rules → predicate over s (subscriber) and c (its customer, may be missing)
--   push_audience_stats     per audience: devices registered, devices that can receive, known customers
--   web_push_fill_broadcast_targets / web_push_audience_count   as 174, plus {"audience_id"} and push.* fields
--
-- Field keys: "push.<column>" is the subscriber; anything else is the customer field of the audience engine (140).
-- Re-runnable. Rollback: run 174 again.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.push_audience__field(p_key TEXT, p_node TEXT, OUT dtype TEXT, OUT expr TEXT)
LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
BEGIN
  SELECT CASE WHEN col.data_type LIKE 'timestamp%' THEN 'timestamp' WHEN col.data_type = 'uuid' THEN 'uuid' ELSE 'text' END, 's.' || quote_ident(col.column_name)
  INTO dtype, expr FROM information_schema.columns col
  WHERE col.table_schema = 'public' AND col.table_name = 'web_push_subscribers' AND col.column_name = p_key
    AND col.column_name IN ('id', 'customer_id', 'ecid', 'fcm_token', 'browser', 'os', 'device', 'site_id', 'permission_status',
                            'subscription_status', 'last_seen', 'token_invalidated_at', 'created_at', 'updated_at');
  IF p_key = 'customer_name' THEN dtype := 'text'; expr := 'nullif(concat_ws('' '', c.first_name, c.last_name), '''')';
  ELSIF p_key = 'customer_email' THEN dtype := 'text'; expr := 'c.email'; END IF;
  IF expr IS NULL THEN
    PERFORM public.audience__err('AUD_UNKNOWN_FIELD', format('Unknown subscriber field "%s"', left(COALESCE(p_key, ''), 64)), p_node);
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.push_audience__node(n JSONB, p_depth INT, p_tenant UUID, p_env TEXT)
RETURNS TEXT LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE nid TEXT := left(COALESCE(n ->> 'id', ''), 64); parts TEXT[]; child JSONB; op TEXT; res TEXT; fld RECORD;
BEGIN
  IF n IS NULL OR jsonb_typeof(n) <> 'object' THEN PERFORM public.audience__err('AUD_DEFINITION', 'Each rule must be an object'); END IF;
  IF p_depth > 6 THEN PERFORM public.audience__err('AUD_LIMIT', 'Groups can be nested at most 6 levels deep', nid); END IF;
  IF n ->> 'kind' = 'group' THEN
    op := COALESCE(n ->> 'operator', 'and');
    IF op NOT IN ('and', 'or') THEN PERFORM public.audience__err('AUD_OPERATOR', 'Groups join with and / or', nid); END IF;
    IF jsonb_typeof(n -> 'children') = 'array' THEN
      FOR child IN SELECT * FROM jsonb_array_elements(n -> 'children') LOOP
        parts := parts || public.push_audience__node(child, p_depth + 1, p_tenant, p_env);
      END LOOP;
    END IF;
    IF parts IS NULL THEN PERFORM public.audience__err('AUD_DEFINITION', 'A group needs at least one condition', nid); END IF;
    res := '(' || array_to_string(parts, CASE op WHEN 'or' THEN ' OR ' ELSE ' AND ' END) || ')';
    RETURN CASE WHEN (n ->> 'negate') = 'true' THEN 'NOT ' || res ELSE res END;
  END IF;
  IF n ->> 'kind' = 'property' AND left(n ->> 'property', 5) = 'push.' THEN
    SELECT * INTO fld FROM public.push_audience__field(substr(n ->> 'property', 6), nid);
    RETURN public.audience__pred(fld.expr, fld.dtype, n, FALSE, nid);
  END IF;
  RETURN '(c.id IS NOT NULL AND ' || public.audience__node(n, p_depth, p_tenant, p_env) || ')';
END $$;

-- Rules saved by the audience builder (filter_json): the same joining order as 143, on subscriber fields.
CREATE OR REPLACE FUNCTION public.push_audience__legacy(n JSONB, p_depth INT, p_tenant UUID, p_env TEXT)
RETURNS TEXT LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE nid TEXT := left(COALESCE(n ->> 'id', ''), 64); fld RECORD; op TEXT; parts TEXT[]; ch JSONB; lg TEXT; res TEXT; v JSONB; rt JSONB := n -> 'right';
BEGIN
  IF p_depth > 6 THEN PERFORM public.audience__err('AUD_LIMIT', 'Groups can be nested at most 6 levels deep', nid); END IF;
  IF n ->> 'type' = 'group' THEN
    FOR ch IN SELECT * FROM jsonb_array_elements(COALESCE(n -> 'children', '[]'::jsonb)) LOOP
      IF public.audience__legacy_active(ch) THEN parts := parts || public.push_audience__legacy(ch, p_depth + 1, p_tenant, p_env); END IF;
    END LOOP;
    IF parts IS NULL THEN RETURN 'TRUE'; END IF;
    lg := COALESCE(n ->> 'logic', 'and');
    res := '(' || array_to_string(parts, CASE WHEN lg = 'or' THEN ' OR ' ELSE ' AND ' END) || ')';
    RETURN CASE WHEN lg IN ('not', 'except') THEN 'NOT ' || res ELSE res END;
  END IF;
  IF n ->> 'type' <> 'condition' THEN PERFORM public.audience__err('AUD_DEFINITION', 'Unknown rule', nid); END IF;
  IF n -> 'left' ->> 'kind' = 'rule' THEN
    RETURN '(c.id IS NOT NULL AND ' || public.audience__legacy_node(n, p_depth, p_tenant, p_env) || ')';
  END IF;
  -- "today": GetDate(), alone or inside ToDate(...). Worked out again at every count and send.
  IF rt ->> 'kind' = 'func' AND lower(rt ->> 'name') = 'todate' AND jsonb_array_length(COALESCE(rt -> 'args', '[]'::jsonb)) = 1 THEN rt := rt -> 'args' -> 0; END IF;
  IF rt ->> 'kind' = 'func' AND lower(rt ->> 'name') = 'getdate' THEN v := to_jsonb(current_date::text);
  ELSIF rt ->> 'kind' = 'literal' THEN v := COALESCE(rt -> 'value', '""'::jsonb);
  END IF;
  op := CASE n ->> 'operator' WHEN 'is_empty' THEN 'is_not_set' WHEN 'is_not_empty' THEN 'is_set' ELSE n ->> 'operator' END;
  IF n -> 'left' ->> 'kind' IS DISTINCT FROM 'field' OR (v IS NULL AND op NOT IN ('is_set', 'is_not_set')) THEN
    PERFORM public.audience__err('AUD_UNSUPPORTED', 'Rules that use formulas or compare two fields are not available on the server yet', nid);
  END IF;
  IF op IS NULL OR op NOT IN ('contains', 'not_contains', 'equals', 'not_equals', 'starts_with', 'ends_with', 'gt', 'gte', 'lt', 'lte', 'is_set', 'is_not_set') THEN
    PERFORM public.audience__err('AUD_OPERATOR', 'Unknown operator', nid);
  END IF;
  SELECT * INTO fld FROM public.push_audience__field(n -> 'left' ->> 'field', nid);
  RETURN public.audience__pred(fld.expr, fld.dtype, jsonb_build_object('operator', op, 'value', COALESCE(v, '""'::jsonb)), TRUE, nid);
END $$;

-- p_def: {"root": <group>} or {"audience_id": <id of an audience on this schema>}.
CREATE OR REPLACE FUNCTION public.push_audience_compile(p_def JSONB, p_tenant UUID, p_env TEXT)
RETURNS TEXT LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE a RECORD; aid UUID; ch JSONB; j TEXT; v TEXT; res TEXT; nodes INT; q TEXT;
BEGIN
  IF p_def ? 'audience_id' THEN
    BEGIN aid := (p_def ->> 'audience_id')::uuid; EXCEPTION WHEN others THEN aid := NULL; END;
    SELECT x.* INTO a FROM public.audiences x WHERE x.id = aid AND x.tenant_id = p_tenant AND x.environment = p_env;
    IF NOT FOUND THEN PERFORM public.audience__err('AUD_UNKNOWN_AUDIENCE', 'That audience does not exist in this workspace'); END IF;
    IF NOT public.push_audience__is(p_tenant, p_env, a.schema_slug) OR a.creation_mode = 'list' THEN
      PERFORM public.audience__err('AUD_SCHEMA_UNSUPPORTED', 'That audience is not linked to the Web Push Subscriber schema');
    END IF;
    IF jsonb_typeof(a.ir_json -> 'root') = 'object' THEN p_def := jsonb_build_object('root', a.ir_json -> 'root');
    ELSE
      SELECT count(*) INTO nodes FROM jsonb_path_query(a.filter_json, 'strict $.**.type');
      IF nodes > 61 THEN PERFORM public.audience__err('AUD_LIMIT', 'An audience can have at most 60 rules'); END IF;
      FOR ch IN SELECT * FROM jsonb_array_elements(CASE WHEN jsonb_typeof(a.filter_json -> 'children') = 'array' THEN a.filter_json -> 'children' ELSE '[]'::jsonb END) LOOP
        CONTINUE WHEN NOT public.audience__legacy_active(ch);
        v := public.push_audience__legacy(ch, 2, p_tenant, p_env);
        j := COALESCE(ch ->> 'join', 'and');
        IF j IN ('not', 'except') THEN v := 'NOT ' || v; END IF;
        res := CASE WHEN res IS NULL THEN v ELSE '(' || res || CASE WHEN j = 'or' THEN ' OR ' ELSE ' AND ' END || v || ')' END;
      END LOOP;
      q := lower(btrim(COALESCE(a.quick_search, '')));
      IF q <> '' THEN
        res := format('(%s AND lower(concat_ws('' '', s.browser, s.os, s.device, s.site_id, c.first_name, c.last_name, c.email)) LIKE %L ESCAPE ''\'')',
          COALESCE(res, 'TRUE'), '%' || replace(replace(replace(left(q, 200), '\', '\\'), '%', '\%'), '_', '\_') || '%');
      END IF;
      RETURN COALESCE(res, 'TRUE');
    END IF;
  END IF;
  IF p_def -> 'root' ->> 'kind' IS DISTINCT FROM 'group' THEN PERFORM public.audience__err('AUD_DEFINITION', 'The top of an audience must be a group'); END IF;
  SELECT count(*) INTO nodes FROM jsonb_path_query(p_def -> 'root', 'strict $.**.kind');
  IF nodes > 61 OR length(p_def::text) > 65536 THEN PERFORM public.audience__err('AUD_LIMIT', 'An audience can have at most 60 rules'); END IF;
  RETURN public.push_audience__node(p_def -> 'root', 1, p_tenant, p_env);
END $$;

CREATE OR REPLACE FUNCTION public.push_audience__is(p_tenant UUID, p_env TEXT, p_slug TEXT)
RETURNS BOOLEAN LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT COALESCE(p_slug = 'web_push_subscriber' OR EXISTS (SELECT 1 FROM public.schema_definitions s
    WHERE s.tenant_id = p_tenant AND s.environment = p_env AND s.slug = p_slug AND s.table_name = 'web_push_subscribers'), FALSE)
$$;

-- Live numbers for every audience on this schema (or one of them). A broken rule reports its error, not a number.
CREATE OR REPLACE FUNCTION public.push_audience_stats(p_tenant_id UUID, p_environment TEXT, p_audience_id UUID DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a RECORD; r RECORD; res JSONB := '[]'; msg TEXT;
BEGIN
  PERFORM public.audience__check(p_tenant_id, p_environment);
  FOR a IN SELECT x.id, x.name FROM public.audiences x
           WHERE x.tenant_id = p_tenant_id AND x.environment = p_environment AND x.status <> 'archived' AND x.creation_mode IS DISTINCT FROM 'list'
             AND (p_audience_id IS NULL OR x.id = p_audience_id) AND public.push_audience__is(p_tenant_id, p_environment, x.schema_slug)
           ORDER BY lower(x.name) LIMIT 200 LOOP
    BEGIN
      EXECUTE 'SELECT count(*) AS devices, count(*) FILTER (WHERE s.subscription_status = ''active'' AND COALESCE(s.permission_status, ''granted'') = ''granted'') AS active,'
        || ' count(DISTINCT c.id) AS customers FROM public.web_push_subscribers s LEFT JOIN public.customers c'
        || ' ON c.id = s.customer_id AND c.tenant_id = $1 AND c.environment = $2 AND c.deleted_at IS NULL WHERE s.tenant_id = $1 AND s.environment = $2 AND ('
        || public.push_audience_compile(jsonb_build_object('audience_id', a.id), p_tenant_id, p_environment) || ')'
        INTO r USING p_tenant_id, p_environment;
      res := res || jsonb_build_object('id', a.id, 'name', a.name, 'devices', r.devices, 'active', r.active, 'customers', r.customers);
    EXCEPTION WHEN check_violation OR invalid_parameter_value OR raise_exception THEN
      GET STACKED DIAGNOSTICS msg = MESSAGE_TEXT;
      res := res || jsonb_build_object('id', a.id, 'name', a.name, 'error', regexp_replace(msg, '^AUD_\w+: ', ''));
    END;
  END LOOP;
  RETURN res;
END $$;

DO $$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.push_audience__field(text, text)', 'public.push_audience__node(jsonb, integer, uuid, text)',
    'public.push_audience__legacy(jsonb, integer, uuid, text)', 'public.push_audience_compile(jsonb, uuid, text)',
    'public.push_audience__is(uuid, text, text)', 'public.push_audience_stats(uuid, text, uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon, authenticated', f);
  END LOOP;
  GRANT EXECUTE ON FUNCTION public.push_audience_stats(uuid, text, uuid) TO authenticated;
END $$;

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

  -- A saved audience on the Web Push Subscriber schema, and / or custom conditions on the same schema (plus the
  -- linked customer's fields). Bad or empty rules raise: a send never goes wider than asked.
  IF f ? 'conditions' AND (coalesce(jsonb_typeof(f->'conditions'->'children'), '') <> 'array' OR jsonb_array_length(f->'conditions'->'children') = 0) THEN
    RAISE EXCEPTION 'add at least one condition' USING ERRCODE = 'check_violation';
  END IF;
  FOREACH v_match IN ARRAY ARRAY[
    CASE WHEN f ? 'audience_id' THEN public.push_audience_compile(jsonb_build_object('audience_id', f->'audience_id'), p_tenant_id, p_environment) END,
    CASE WHEN f ? 'conditions' THEN public.push_audience_compile(jsonb_build_object('root', f->'conditions'), p_tenant_id, p_environment) END] LOOP
    CONTINUE WHEN v_match IS NULL;
    EXECUTE 'DELETE FROM pg_temp._wp_targets t WHERE NOT EXISTS (SELECT 1 FROM public.web_push_subscribers s LEFT JOIN public.customers c'
      || ' ON c.id = t.customer_id AND c.tenant_id = $1 AND c.environment = $2 AND c.deleted_at IS NULL WHERE s.id = t.subscriber_id AND (' || v_match || '))'
      USING p_tenant_id, p_environment;
  END LOOP;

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
    'conditions', TRUE, 'push_schema', TRUE,   -- tells the app what this database applies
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
