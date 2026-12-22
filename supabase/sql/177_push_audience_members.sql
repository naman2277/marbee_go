-- =============================================================================
-- 177 — The members table of a Web Push Subscriber audience (D-069). Run after 176.
-- =============================================================================
-- One row per device: the subscriber's own columns ("push.<name>"), its known customer's profile, and that
-- customer's purchases and activity ("metrics"). Search, filters, sort and paging run here.
-- Same permission as every audience screen (customers.read). The push token is never returned whole.
-- Re-runnable. Rollback: DROP FUNCTION public.push_audience_members(uuid, text, uuid, text, jsonb, text, text, integer, integer);
--                        DROP FUNCTION public.push_audience__columns();
-- =============================================================================

-- The only columns a caller can show, filter or sort by. Aliases: s = subscriber, c = its customer (may be missing).
CREATE OR REPLACE FUNCTION public.push_audience__columns()
RETURNS TABLE (key TEXT, expr TEXT, dtype TEXT) LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT * FROM (VALUES
    ('push.browser', 's.browser', 'text'), ('push.os', 's.os', 'text'), ('push.device', 's.device', 'text'),
    ('push.site', '(SELECT w.name FROM public.web_analytics_sites w WHERE w.tenant_id = s.tenant_id AND w.environment = s.environment AND w.site_id = s.site_id LIMIT 1)', 'text'),
    ('push.can_receive', '(s.subscription_status = ''active'' AND COALESCE(s.permission_status, ''granted'') = ''granted'')', 'bool'),
    ('push.known', '(c.id IS NOT NULL)', 'bool'),
    ('push.subscription_status', 's.subscription_status', 'text'), ('push.permission_status', 's.permission_status', 'text'),
    ('push.created_at', 's.created_at', 'date'), ('push.last_seen', 's.last_seen', 'date'),
    ('push.token_invalidated_at', 's.token_invalidated_at', 'date'),
    ('push.ecid', 's.ecid', 'text'), ('push.token_end', '(''…'' || right(s.fcm_token, 8))', 'text')) v
  UNION ALL
  SELECT k, 'c.' || k, 'text' FROM unnest(ARRAY['title', 'first_name', 'middle_name', 'last_name', 'email', 'mobile', 'mobile_country_code',
    'gender', 'status', 'city', 'state', 'country', 'pincode', 'loyalty_program_name', 'loyalty_tier_name', 'loyalty_status']) k
  UNION ALL
  SELECT k, 'c.' || k, 'bool' FROM unnest(ARRAY['global_consent', 'consent_email', 'consent_sms', 'consent_whatsapp', 'consent_web_push', 'loyalty_member']) k
  UNION ALL
  SELECT k, 'c.' || k, 'date' FROM unnest(ARRAY['dob', 'created_at', 'updated_at', 'loyalty_enrolled_at']) k
  UNION ALL
  SELECT k, 'c.' || k, 'number' FROM unnest(ARRAY['loyalty_points_balance', 'loyalty_lifetime_points']) k
$$;

-- p_filters: [{"field","op","value"}], all must hold. Returns {"total", "rows": [...]}.
CREATE OR REPLACE FUNCTION public.push_audience_members(
  p_tenant_id UUID, p_environment TEXT, p_audience_id UUID, p_search TEXT DEFAULT '', p_filters JSONB DEFAULT '[]',
  p_sort TEXT DEFAULT 'push.created_at', p_dir TEXT DEFAULT 'desc', p_limit INT DEFAULT 50, p_offset INT DEFAULT 0)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE src TEXT; cond TEXT; f JSONB; col RECORD; op TEXT; v TEXT; txt TEXT; like_v TEXT; sort_expr TEXT; pairs TEXT; total BIGINT; res JSONB; w TEXT;
BEGIN
  PERFORM public.audience__check(p_tenant_id, p_environment);
  cond := '(' || public.push_audience_compile(jsonb_build_object('audience_id', p_audience_id), p_tenant_id, p_environment) || ')';

  FOREACH w IN ARRAY regexp_split_to_array(btrim(left(COALESCE(p_search, ''), 100)), '\s+') LOOP
    CONTINUE WHEN w = '';
    cond := cond || format(' AND lower(concat_ws('' '', s.browser, s.os, s.device, c.first_name, c.last_name, c.email, c.mobile, c.city)) LIKE %L ESCAPE ''\''',
      '%' || replace(replace(replace(lower(w), '\', '\\'), '%', '\%'), '_', '\_') || '%');
  END LOOP;

  IF jsonb_typeof(COALESCE(p_filters, '[]')) <> 'array' OR jsonb_array_length(COALESCE(p_filters, '[]')) > 20 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Use at most 20 filters';
  END IF;
  FOR f IN SELECT * FROM jsonb_array_elements(COALESCE(p_filters, '[]')) LOOP
    SELECT * INTO col FROM public.push_audience__columns() x WHERE x.key = f ->> 'field';
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Unknown column in a filter'; END IF;
    op := f ->> 'op'; v := left(btrim(COALESCE(f ->> 'value', '')), 200);
    txt := 'nullif(' || col.expr || '::text, '''')';
    like_v := replace(replace(replace(lower(v), '\', '\\'), '%', '\%'), '_', '\_');
    IF op IN ('is_empty', 'not_empty') AND col.dtype <> 'bool' THEN cond := cond || ' AND ' || txt || CASE op WHEN 'is_empty' THEN ' IS NULL' ELSE ' IS NOT NULL' END;
    ELSIF op IN ('is_true', 'is_false') AND col.dtype = 'bool' THEN cond := cond || ' AND ' || col.expr || CASE op WHEN 'is_true' THEN ' = TRUE' ELSE ' = FALSE' END;
    ELSIF op = 'contains' AND col.dtype = 'text' AND v <> '' THEN cond := cond || format(' AND lower(%s) LIKE %L ESCAPE ''\''', txt, '%' || like_v || '%');
    ELSIF op = 'equals' AND col.dtype = 'text' AND v <> '' THEN cond := cond || format(' AND lower(%s) = lower(%L)', txt, v);
    ELSIF op IN ('gte', 'lte') AND col.dtype = 'number' AND v ~ '^-?\d{1,15}(\.\d{1,6})?$' THEN
      cond := cond || format(' AND %s %s %L::numeric', col.expr, CASE op WHEN 'gte' THEN '>=' ELSE '<=' END, v);
    ELSIF op IN ('after', 'before') AND col.dtype = 'date' AND v ~ '^\d{4}-\d{2}-\d{2}$' THEN
      -- "on or before" includes the whole day.
      cond := cond || format(CASE op WHEN 'after' THEN ' AND %s >= %L::date' ELSE ' AND %s < %L::date + 1' END, col.expr, v);
    ELSE RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'That filter does not fit the column';
    END IF;
  END LOOP;

  IF p_sort = 'name' THEN sort_expr := 'lower(nullif(concat_ws('' '', c.first_name, c.last_name), ''''))';
  ELSE
    SELECT CASE x.dtype WHEN 'text' THEN 'lower(' || x.expr || ')' ELSE x.expr END INTO sort_expr FROM public.push_audience__columns() x WHERE x.key = p_sort;
    IF sort_expr IS NULL THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Unknown column to sort by'; END IF;
  END IF;

  src := ' FROM public.web_push_subscribers s LEFT JOIN public.customers c'
    || ' ON c.id = s.customer_id AND c.tenant_id = $1 AND c.environment = $2 AND c.deleted_at IS NULL WHERE s.tenant_id = $1 AND s.environment = $2 AND ' || cond;
  EXECUTE 'SELECT count(*)' || src INTO total USING p_tenant_id, p_environment;

  SELECT string_agg(format('jsonb_build_object(%L, %s)', x.key, x.expr), ' || ') INTO pairs FROM public.push_audience__columns() x;
  EXECUTE 'SELECT COALESCE(jsonb_agg(r.j ORDER BY r.n), ''[]'') FROM (SELECT row_number() OVER () AS n, p.j || jsonb_build_object(''metrics'', to_jsonb(m) - ''tenant_id'' - ''environment'' - ''customer_id'') AS j'
    || ' FROM (SELECT c.id AS cid, jsonb_build_object(''id'', s.id, ''customer_id'', c.id) || ' || pairs || ' AS j' || src
    || ' ORDER BY ' || sort_expr || CASE WHEN p_dir = 'asc' THEN ' ASC' ELSE ' DESC' END || ' NULLS LAST, s.id LIMIT $3 OFFSET $4) p'
    || ' LEFT JOIN LATERAL (SELECT * FROM public.customer_metrics cm WHERE cm.tenant_id = $1 AND cm.environment = $2 AND cm.customer_id = p.cid) m ON TRUE) r'
    INTO res USING p_tenant_id, p_environment, LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200), GREATEST(COALESCE(p_offset, 0), 0);
  RETURN jsonb_build_object('total', total, 'rows', res);
END $$;

REVOKE ALL ON FUNCTION public.push_audience__columns() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.push_audience_members(uuid, text, uuid, text, jsonb, text, text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.push_audience_members(uuid, text, uuid, text, jsonb, text, text, integer, integer) TO authenticated;
NOTIFY pgrst, 'reload schema';
