-- =============================================================================
-- 140 · Audience engine core (D-054, increment 1)
--
-- One server engine for audiences. A definition (cohort IR, or a legacy filter tree from
-- today's Audience builder, or a saved audience id) is compiled INSIDE Postgres into one
-- predicate over public.customers and counted / listed here. Nothing outside this file
-- ever sends SQL text:
--   • identifiers come only from the real columns of public.customers (information_schema)
--     plus a fixed list of calculated fields defined below — an unknown field is an error;
--   • values are always quoted with quote_literal() and cast to the column's type;
--   • operators, units and condition kinds are fixed lists — anything else is an error;
--   • tenant and environment are bind parameters ($1, $2) of the compiled query, never text;
--   • the public RPCs check user_has_permission(tenant, 'customers.read') first.
-- Every member set excludes deleted and merged profiles and people on the workspace-wide
-- exclusion list (channel IS NULL, active today).
--
-- Also: cohort_members becomes read-only for signed-in users (only the server writes it:
-- the workflow Audience step today, scheduled refresh in 142).
--
-- Safe to re-run. Run after 01–136. Rollback: bottom of file.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- Errors carry a stable code ("AUD_…: message") and the IR node id in DETAIL.
CREATE OR REPLACE FUNCTION public.audience__err(p_code TEXT, p_msg TEXT, p_node TEXT DEFAULT NULL)
RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = p_code || ': ' || p_msg, DETAIL = COALESCE(p_node, '');
END $$;

-- Text → numeric, or NULL when it is not a plain number (never raises).
CREATE OR REPLACE FUNCTION public.audience_num(p TEXT)
RETURNS NUMERIC LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN p ~ '^\s*-?\d{1,18}(\.\d{1,12})?\s*$' THEN trim(p)::numeric END
$$;

-- A JSON scalar as text (strings, numbers, booleans); NULL for anything else.
CREATE OR REPLACE FUNCTION public.audience__scalar(v JSONB)
RETURNS TEXT LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE s TEXT;
BEGIN
  IF v IS NULL THEN RETURN NULL; END IF;
  s := CASE jsonb_typeof(v) WHEN 'string' THEN v #>> '{}' WHEN 'number' THEN v::text WHEN 'boolean' THEN v::text END;
  IF s IS NOT NULL AND length(s) > 500 THEN PERFORM public.audience__err('AUD_VALUE', 'Values can be at most 500 characters'); END IF;
  RETURN s;
END $$;

-- A typed SQL literal for one value.
CREATE OR REPLACE FUNCTION public.audience__lit(p_type TEXT, v JSONB, p_node TEXT DEFAULT NULL)
RETURNS TEXT LANGUAGE plpgsql STABLE AS $$
DECLARE s TEXT := public.audience__scalar(v); n NUMERIC; t TIMESTAMPTZ; d DATE; u UUID;
BEGIN
  IF s IS NULL OR (s = '' AND p_type <> 'text') THEN
    PERFORM public.audience__err('AUD_VALUE', 'A value is required', p_node);
  END IF;
  CASE p_type
    WHEN 'text' THEN RETURN quote_literal(lower(s));
    WHEN 'number' THEN
      n := public.audience_num(s);
      IF n IS NULL THEN PERFORM public.audience__err('AUD_VALUE', format('"%s" is not a number', left(s, 40)), p_node); END IF;
      RETURN quote_literal(n::text) || '::numeric';
    WHEN 'boolean' THEN
      IF lower(s) IN ('true', '1', 'yes', 'y', 't') THEN RETURN 'TRUE'; END IF;
      IF lower(s) IN ('false', '0', 'no', 'n', 'f') THEN RETURN 'FALSE'; END IF;
      PERFORM public.audience__err('AUD_VALUE', format('"%s" is not true or false', left(s, 40)), p_node);
    WHEN 'date' THEN
      BEGIN d := s::date; EXCEPTION WHEN others THEN
        PERFORM public.audience__err('AUD_VALUE', format('"%s" is not a date', left(s, 40)), p_node); END;
      RETURN quote_literal(d::text) || '::date';
    WHEN 'timestamp' THEN
      BEGIN t := s::timestamptz; EXCEPTION WHEN others THEN
        PERFORM public.audience__err('AUD_VALUE', format('"%s" is not a date', left(s, 40)), p_node); END;
      RETURN quote_literal(to_char(t AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) || '::timestamptz';
    WHEN 'uuid' THEN
      BEGIN u := s::uuid; EXCEPTION WHEN others THEN
        PERFORM public.audience__err('AUD_VALUE', format('"%s" is not an id', left(s, 40)), p_node); END;
      RETURN quote_literal(u::text) || '::uuid';
    ELSE PERFORM public.audience__err('AUD_FIELD_TYPE', 'This field type cannot be filtered', p_node);
  END CASE;
  RETURN NULL;
END $$;

-- "interval 'N unit'" for a validated count and unit.
CREATE OR REPLACE FUNCTION public.audience__interval(p_value JSONB, p_unit TEXT, p_node TEXT DEFAULT NULL)
RETURNS TEXT LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE n NUMERIC := public.audience_num(public.audience__scalar(p_value));
BEGIN
  IF p_unit IS NULL OR p_unit NOT IN ('minute', 'hour', 'day', 'week', 'month', 'year') THEN
    PERFORM public.audience__err('AUD_WINDOW', 'Unknown time unit', p_node);
  END IF;
  IF n IS NULL OR n <> trunc(n) OR n < 0 OR n > 100000 THEN
    PERFORM public.audience__err('AUD_WINDOW', 'Time amounts must be whole numbers from 0 to 100000', p_node);
  END IF;
  RETURN format('interval %L', n::bigint || ' ' || p_unit);
END $$;

-- A time window as a predicate on p_col, or NULL for "all time".
CREATE OR REPLACE FUNCTION public.audience__window(w JSONB, p_col TEXT, p_node TEXT DEFAULT NULL)
RETURNS TEXT LANGUAGE plpgsql STABLE AS $$
DECLARE k TEXT := w ->> 'kind'; u TEXT := w ->> 'unit';
BEGIN
  IF w IS NULL OR jsonb_typeof(w) <> 'object' OR k IS NULL OR k = 'all_time' THEN RETURN NULL; END IF;
  CASE k
    WHEN 'last' THEN
      RETURN format('%s >= now() - %s', p_col, public.audience__interval(w -> 'value', u, p_node));
    WHEN 'this', 'previous' THEN
      IF u IS NULL OR u NOT IN ('day', 'week', 'month', 'quarter', 'year') THEN
        PERFORM public.audience__err('AUD_WINDOW', 'Unknown calendar unit', p_node);
      END IF;
      IF k = 'this' THEN RETURN format('%s >= date_trunc(%L, now())', p_col, u); END IF;
      RETURN format('(%1$s >= date_trunc(%2$L, now()) - interval %3$L AND %1$s < date_trunc(%2$L, now()))',
                    p_col, u, '1 ' || u);
    WHEN 'before' THEN RETURN format('%s < %s', p_col, public.audience__lit('timestamp', w -> 'date', p_node));
    WHEN 'after' THEN RETURN format('%s >= %s', p_col, public.audience__lit('timestamp', w -> 'date', p_node));
    WHEN 'between' THEN
      RETURN format('(%1$s >= %2$s AND %1$s < %3$s)', p_col,
                    public.audience__lit('timestamp', w -> 'start', p_node),
                    public.audience__lit('timestamp', w -> 'end', p_node));
    ELSE PERFORM public.audience__err('AUD_WINDOW', 'Unknown time window', p_node);
  END CASE;
  RETURN NULL;
END $$;

-- ---------------------------------------------------------------------------
-- Field whitelist: the real columns of public.customers + calculated fields.
-- Calculated fields replace the ones today's Audience screen adds in the browser
-- (lib/audiences.ts) — computed here over all data, not a sample. $1/$2 = tenant/env.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.audience_fields()
RETURNS TABLE (key TEXT, dtype TEXT, expr TEXT, calculated BOOLEAN)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT col.column_name::text,
         CASE
           WHEN col.data_type IN ('text', 'character varying', 'character') THEN 'text'
           WHEN col.data_type IN ('integer', 'bigint', 'smallint', 'numeric', 'real', 'double precision') THEN 'number'
           WHEN col.data_type = 'boolean' THEN 'boolean'
           WHEN col.data_type = 'date' THEN 'date'
           WHEN col.data_type LIKE 'timestamp%' THEN 'timestamp'
           WHEN col.data_type = 'uuid' THEN 'uuid'
         END,
         'c.' || quote_ident(col.column_name),
         FALSE
  FROM information_schema.columns col
  WHERE col.table_schema = 'public' AND col.table_name = 'customers'
    AND col.column_name NOT IN ('tenant_id', 'environment', 'deleted_at')
    AND (col.data_type IN ('text', 'character varying', 'character', 'integer', 'bigint', 'smallint', 'numeric',
                           'real', 'double precision', 'boolean', 'date', 'uuid')
         OR col.data_type LIKE 'timestamp%')
  UNION ALL
  SELECT v.key, v.dtype, v.expr, TRUE FROM (VALUES
    ('events_7d_count', 'number',
     '(SELECT count(*) FROM public.events e WHERE e.tenant_id = $1 AND e.environment = $2 AND e.customer_id = c.id AND e.timestamp >= now() - interval ''7 days'')'),
    ('last_event_at', 'timestamp',
     '(SELECT max(e.timestamp) FROM public.events e WHERE e.tenant_id = $1 AND e.environment = $2 AND e.customer_id = c.id)'),
    ('last_event_name', 'text',
     '(SELECT e.event_type FROM public.events e WHERE e.tenant_id = $1 AND e.environment = $2 AND e.customer_id = c.id ORDER BY e.timestamp DESC LIMIT 1)'),
    ('event_names', 'text',
     '(SELECT string_agg(DISTINCT e.event_type, '', '') FROM public.events e WHERE e.tenant_id = $1 AND e.environment = $2 AND e.customer_id = c.id)'),
    ('is_email_reachable', 'boolean', '(c.email IS NOT NULL AND position(''@'' in c.email) > 0)'),
    ('is_sms_reachable', 'boolean', '(length(regexp_replace(COALESCE(c.mobile, ''''), ''\D'', '''', ''g'')) >= 7)'),
    ('is_push_subscribed', 'boolean',
     'EXISTS (SELECT 1 FROM public.web_push_subscribers w WHERE w.tenant_id = $1 AND w.environment = $2 AND w.customer_id = c.id AND w.subscription_status = ''active'' AND COALESCE(w.permission_status, ''granted'') = ''granted'')'),
    ('deliveries_received_7d_count', 'number',
     '(SELECT count(*) FROM public.engagement_log g WHERE g.customer_id = c.id AND g.tenant_id = $1 AND g.environment = $2 AND g.timestamp >= now() - interval ''7 days'')'),
    ('deliveries_received_30d_count', 'number',
     '(SELECT count(*) FROM public.engagement_log g WHERE g.customer_id = c.id AND g.tenant_id = $1 AND g.environment = $2 AND g.timestamp >= now() - interval ''30 days'')'),
    ('email_opened_7d', 'boolean',
     'EXISTS (SELECT 1 FROM public.engagement_log g WHERE g.customer_id = c.id AND g.tenant_id = $1 AND g.environment = $2 AND g.event = ''opened'' AND g.timestamp >= now() - interval ''7 days'')'),
    ('email_clicked_7d', 'boolean',
     'EXISTS (SELECT 1 FROM public.engagement_log g WHERE g.customer_id = c.id AND g.tenant_id = $1 AND g.environment = $2 AND g.event = ''clicked'' AND g.timestamp >= now() - interval ''7 days'')'),
    ('last_delivery_at', 'timestamp',
     '(SELECT max(g.timestamp) FROM public.engagement_log g WHERE g.customer_id = c.id AND g.tenant_id = $1 AND g.environment = $2)'),
    ('last_delivery_channel', 'text',
     '(SELECT g.channel FROM public.engagement_log g WHERE g.customer_id = c.id AND g.tenant_id = $1 AND g.environment = $2 ORDER BY g.timestamp DESC LIMIT 1)'),
    ('last_delivery_status', 'text',
     '(SELECT g.event FROM public.engagement_log g WHERE g.customer_id = c.id AND g.tenant_id = $1 AND g.environment = $2 ORDER BY g.timestamp DESC LIMIT 1)'),
    ('last_delivery_code', 'text',
     '(SELECT COALESCE(g.metadata->>''delivery_code'', g.metadata->>''code'') FROM public.engagement_log g WHERE g.customer_id = c.id AND g.tenant_id = $1 AND g.environment = $2 ORDER BY g.timestamp DESC LIMIT 1)'),
    ('delivery_code', 'text',
     '(SELECT string_agg(DISTINCT COALESCE(g.metadata->>''delivery_code'', g.metadata->>''code''), '', '') FROM public.engagement_log g WHERE g.customer_id = c.id AND g.tenant_id = $1 AND g.environment = $2)'),
    ('received_delivery_codes', 'text',
     '(SELECT string_agg(DISTINCT COALESCE(g.metadata->>''delivery_code'', g.metadata->>''code''), '', '') FROM public.engagement_log g WHERE g.customer_id = c.id AND g.tenant_id = $1 AND g.environment = $2)')
  ) AS v (key, dtype, expr);
$$;

-- ---------------------------------------------------------------------------
-- One comparison. p_n carries operator / value / value2 / values / unit / window.
-- p_legacy = today's builder semantics (an empty field never matches "not equals").
-- Every predicate is two-valued (COALESCE … FALSE) so NOT and "except" behave.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.audience__pred(p_lhs TEXT, p_type TEXT, p_n JSONB, p_legacy BOOLEAN, p_node TEXT)
RETURNS TEXT LANGUAGE plpgsql STABLE AS $$
DECLARE
  op TEXT := COALESCE(p_n ->> 'operator', 'equals');
  l TEXT := CASE WHEN p_type = 'text' THEN format('lower(%s)', p_lhs) ELSE p_lhs END;
  s TEXT; pat TEXT; items TEXT[]; it JSONB; w TEXT; a TEXT; b TEXT;
BEGIN
  -- a relative window on a date field replaces the literal
  IF p_type IN ('date', 'timestamp') AND jsonb_typeof(p_n -> 'window') = 'object'
     AND op NOT IN ('is_set', 'is_not_set') AND (p_n -> 'window' ->> 'kind') IS DISTINCT FROM 'all_time' THEN
    w := public.audience__window(p_n -> 'window', p_lhs, p_node);
    RETURN format('COALESCE((%s), FALSE)', w);
  END IF;

  CASE op
    WHEN 'is_set' THEN
      RETURN CASE WHEN p_type = 'text' THEN format('(%1$s IS NOT NULL AND %1$s <> '''')', p_lhs)
                  ELSE format('(%s IS NOT NULL)', p_lhs) END;
    WHEN 'is_not_set' THEN
      RETURN CASE WHEN p_type = 'text' THEN format('(%1$s IS NULL OR %1$s = '''')', p_lhs)
                  ELSE format('(%s IS NULL)', p_lhs) END;
    WHEN 'is_true' THEN
      IF p_type <> 'boolean' THEN PERFORM public.audience__err('AUD_OPERATOR', '"is true" needs a yes/no field', p_node); END IF;
      RETURN format('(%s IS TRUE)', p_lhs);
    WHEN 'is_false' THEN
      IF p_type <> 'boolean' THEN PERFORM public.audience__err('AUD_OPERATOR', '"is false" needs a yes/no field', p_node); END IF;
      RETURN format('(%s IS NOT TRUE)', p_lhs);
    WHEN 'contains', 'not_contains', 'starts_with', 'ends_with' THEN
      s := public.audience__scalar(p_n -> 'value');
      IF s IS NULL OR s = '' THEN PERFORM public.audience__err('AUD_VALUE', 'A value is required', p_node); END IF;
      s := replace(replace(replace(lower(s), '\', '\\'), '%', '\%'), '_', '\_');
      pat := CASE op WHEN 'starts_with' THEN s || '%' WHEN 'ends_with' THEN '%' || s ELSE '%' || s || '%' END;
      RETURN format('(%s lower(COALESCE(%s::text, '''')) LIKE %L ESCAPE ''\'')',
                    CASE WHEN op = 'not_contains' THEN 'NOT' ELSE '' END, p_lhs, pat);
    WHEN 'equals' THEN
      IF p_type IN ('date') OR (p_type = 'timestamp' AND NOT p_legacy) THEN
        RETURN format('COALESCE((%s)::date = (%s)::date, FALSE)', p_lhs, public.audience__lit('date', p_n -> 'value', p_node));
      END IF;
      RETURN format('COALESCE(%s = %s, FALSE)', l, public.audience__lit(p_type, p_n -> 'value', p_node));
    WHEN 'not_equals' THEN
      a := public.audience__lit(p_type, p_n -> 'value', p_node);
      IF p_legacy THEN RETURN format('COALESCE(%s <> %s, FALSE)', l, a); END IF;
      RETURN format('(%1$s IS NULL OR %1$s <> %2$s)', l, a);
    WHEN 'gt', 'gte', 'lt', 'lte' THEN
      RETURN format('COALESCE(%s %s %s, FALSE)', l,
                    CASE op WHEN 'gt' THEN '>' WHEN 'gte' THEN '>=' WHEN 'lt' THEN '<' ELSE '<=' END,
                    public.audience__lit(p_type, p_n -> 'value', p_node));
    WHEN 'between' THEN
      a := public.audience__lit(p_type, p_n -> 'value', p_node);
      b := public.audience__lit(p_type, p_n -> 'value2', p_node);
      RETURN format('COALESCE(%1$s >= %2$s AND %1$s <= %3$s, FALSE)', l, a, b);
    WHEN 'in', 'not_in' THEN
      IF jsonb_typeof(p_n -> 'values') <> 'array' OR jsonb_array_length(p_n -> 'values') = 0 THEN
        PERFORM public.audience__err('AUD_VALUE', 'Pick at least one value', p_node);
      END IF;
      IF jsonb_array_length(p_n -> 'values') > 500 THEN
        PERFORM public.audience__err('AUD_VALUE', 'At most 500 values in a list', p_node);
      END IF;
      FOR it IN SELECT * FROM jsonb_array_elements(p_n -> 'values') LOOP
        items := items || public.audience__lit(p_type, it, p_node);
      END LOOP;
      IF op = 'in' THEN RETURN format('COALESCE(%s IN (%s), FALSE)', l, array_to_string(items, ', ')); END IF;
      RETURN format('(%1$s IS NULL OR %1$s NOT IN (%2$s))', l, array_to_string(items, ', '));
    WHEN 'in_last', 'in_next' THEN
      IF p_type NOT IN ('date', 'timestamp') THEN PERFORM public.audience__err('AUD_OPERATOR', 'Needs a date field', p_node); END IF;
      w := public.audience__interval(p_n -> 'value', COALESCE(p_n ->> 'unit', 'day'), p_node);
      IF op = 'in_last' THEN RETURN format('COALESCE(%1$s >= now() - %2$s AND %1$s <= now(), FALSE)', p_lhs, w); END IF;
      RETURN format('COALESCE(%1$s >= now() AND %1$s <= now() + %2$s, FALSE)', p_lhs, w);
    WHEN 'anniversary_in' THEN
      -- birthday / signup anniversary: this month (unit = month) or within the next N days (wraps over New Year)
      IF p_type NOT IN ('date', 'timestamp') THEN PERFORM public.audience__err('AUD_OPERATOR', 'Needs a date field', p_node); END IF;
      IF COALESCE(p_n ->> 'unit', 'day') = 'month' THEN
        RETURN format('COALESCE(extract(month from %s) = extract(month from now()), FALSE)', p_lhs);
      END IF;
      w := public.audience__interval(p_n -> 'value', 'day', p_node);
      RETURN format('COALESCE(CASE WHEN to_char(now() + %2$s, ''MMDD'') >= to_char(now(), ''MMDD'')
        THEN to_char(%1$s, ''MMDD'') BETWEEN to_char(now(), ''MMDD'') AND to_char(now() + %2$s, ''MMDD'')
        ELSE to_char(%1$s, ''MMDD'') >= to_char(now(), ''MMDD'') OR to_char(%1$s, ''MMDD'') <= to_char(now() + %2$s, ''MMDD'') END, FALSE)',
        p_lhs, w);
    ELSE
      PERFORM public.audience__err('AUD_OPERATOR', format('Unknown operator "%s"', left(op, 40)), p_node);
  END CASE;
  RETURN NULL;
END $$;

-- Look up one whitelisted field.
CREATE OR REPLACE FUNCTION public.audience__field(p_key TEXT, p_node TEXT, OUT dtype TEXT, OUT expr TEXT)
LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
BEGIN
  SELECT f.dtype, f.expr INTO dtype, expr FROM public.audience_fields() f WHERE f.key = p_key;
  IF expr IS NULL THEN
    PERFORM public.audience__err('AUD_UNKNOWN_FIELD', format('Unknown field "%s"', left(COALESCE(p_key, ''), 64)), p_node);
  END IF;
END $$;

-- Reachability on one channel (consent + contact + not excluded for that channel).
CREATE OR REPLACE FUNCTION public.audience__reach(p_channel TEXT, p_node TEXT DEFAULT NULL)
RETURNS TEXT LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE excl TEXT := format(
  'NOT EXISTS (SELECT 1 FROM public.exclusions x WHERE x.tenant_id = $1 AND x.environment = $2 AND x.customer_id = c.id
     AND x.channel = %L AND x.start_date <= current_date AND (x.end_date IS NULL OR x.end_date >= current_date))', p_channel);
BEGIN
  CASE p_channel
    WHEN 'email' THEN RETURN format('(c.email IS NOT NULL AND position(''@'' in c.email) > 0 AND c.consent_email AND %s)', excl);
    WHEN 'sms' THEN RETURN format('(length(regexp_replace(COALESCE(c.mobile, ''''), ''\D'', '''', ''g'')) >= 7 AND c.consent_sms AND %s)', excl);
    WHEN 'whatsapp' THEN RETURN format('(length(regexp_replace(COALESCE(c.mobile, ''''), ''\D'', '''', ''g'')) >= 7 AND c.consent_whatsapp AND %s)', excl);
    WHEN 'web_push' THEN RETURN format('(EXISTS (SELECT 1 FROM public.web_push_subscribers w WHERE w.tenant_id = $1 AND w.environment = $2
      AND w.customer_id = c.id AND w.subscription_status = ''active'' AND COALESCE(w.permission_status, ''granted'') = ''granted'') AND %s)', excl);
    ELSE PERFORM public.audience__err('AUD_CHANNEL', 'Channel must be email, sms, whatsapp or web_push', p_node);
  END CASE;
  RETURN NULL;
END $$;

-- Event property filters: e.properties->>'key' <op> value (numbers when the operator is numeric).
CREATE OR REPLACE FUNCTION public.audience__event_filters(p_filters JSONB, p_node TEXT)
RETURNS TEXT LANGUAGE plpgsql STABLE AS $$
DECLARE f JSONB; k TEXT; op TEXT; parts TEXT[];
BEGIN
  IF p_filters IS NULL OR jsonb_typeof(p_filters) <> 'array' THEN RETURN ''; END IF;
  IF jsonb_array_length(p_filters) > 10 THEN PERFORM public.audience__err('AUD_LIMIT', 'At most 10 event filters', p_node); END IF;
  FOR f IN SELECT * FROM jsonb_array_elements(p_filters) LOOP
    k := f ->> 'property';
    IF k IS NULL OR k !~ '^[A-Za-z0-9_.:\- ]{1,64}$' THEN
      PERFORM public.audience__err('AUD_UNKNOWN_FIELD', 'Event property names use letters, digits, _ . : - and spaces', p_node);
    END IF;
    op := COALESCE(f ->> 'operator', 'equals');
    parts := parts || public.audience__pred(
      CASE WHEN op IN ('gt', 'gte', 'lt', 'lte', 'between') THEN format('public.audience_num(e.properties->>%L)', k)
           ELSE format('(e.properties->>%L)', k) END,
      CASE WHEN op IN ('gt', 'gte', 'lt', 'lte', 'between') THEN 'number' ELSE 'text' END,
      f, FALSE, p_node);
  END LOOP;
  RETURN COALESCE(' AND ' || array_to_string(parts, ' AND '), '');
END $$;

-- ---------------------------------------------------------------------------
-- IR node → predicate (recursive). Tenant/env are used only for lookups.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.audience__node(n JSONB, p_depth INT, p_tenant UUID, p_env TEXT)
RETURNS TEXT LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE
  k TEXT := n ->> 'kind'; nid TEXT := left(COALESCE(n ->> 'id', ''), 64);
  parts TEXT[]; child JSONB; op TEXT; res TEXT; fld RECORD;
  base TEXT; win TEXT; agg JSONB; aggk TEXT; aggexpr TEXT; cmp TEXT; cop TEXT; v1 TEXT; v2 TEXT; ev TEXT; occ TEXT; prop TEXT;
  cid UUID;
BEGIN
  IF n IS NULL OR jsonb_typeof(n) <> 'object' THEN PERFORM public.audience__err('AUD_DEFINITION', 'Each rule must be an object'); END IF;
  IF p_depth > 6 THEN PERFORM public.audience__err('AUD_LIMIT', 'Groups can be nested at most 6 levels deep', nid); END IF;

  IF k = 'group' THEN
    op := COALESCE(n ->> 'operator', 'and');
    IF op NOT IN ('and', 'or') THEN PERFORM public.audience__err('AUD_OPERATOR', 'Groups join with and / or', nid); END IF;
    IF jsonb_typeof(n -> 'children') = 'array' THEN
      FOR child IN SELECT * FROM jsonb_array_elements(n -> 'children') LOOP
        parts := parts || public.audience__node(child, p_depth + 1, p_tenant, p_env);
      END LOOP;
    END IF;
    res := CASE WHEN parts IS NULL THEN 'TRUE' ELSE '(' || array_to_string(parts, CASE op WHEN 'or' THEN ' OR ' ELSE ' AND ' END) || ')' END;
    RETURN CASE WHEN (n ->> 'negate') = 'true' THEN 'NOT ' || res ELSE res END;
  END IF;

  IF k = 'property' THEN
    SELECT * INTO fld FROM public.audience__field(n ->> 'property', nid);
    RETURN public.audience__pred(fld.expr, fld.dtype, n, FALSE, nid);
  END IF;

  IF k = 'reachable' THEN
    RETURN public.audience__reach(n ->> 'channel', nid);
  END IF;

  IF k = 'cohort' THEN
    BEGIN cid := NULLIF(n ->> 'cohortId', '')::uuid; EXCEPTION WHEN others THEN cid := NULL; END;
    IF cid IS NULL THEN
      SELECT a.id INTO cid FROM public.audiences a
      WHERE a.tenant_id = p_tenant AND a.environment = p_env AND a.slug = n ->> 'cohortSlug';
    ELSE
      SELECT a.id INTO cid FROM public.audiences a WHERE a.id = cid AND a.tenant_id = p_tenant AND a.environment = p_env;
    END IF;
    IF cid IS NULL THEN PERFORM public.audience__err('AUD_UNKNOWN_AUDIENCE', 'That audience does not exist in this workspace', nid); END IF;
    RETURN format('%s EXISTS (SELECT 1 FROM public.cohort_members m WHERE m.cohort_id = %L AND m.customer_id = c.id)',
                  CASE WHEN (n ->> 'member') = 'false' THEN 'NOT' ELSE '' END, cid);
  END IF;

  IF k = 'event' THEN
    ev := n ->> 'event';
    IF ev IS NULL OR length(ev) = 0 OR length(ev) > 200 THEN PERFORM public.audience__err('AUD_VALUE', 'Pick an event', nid); END IF;
    base := format('FROM public.events e WHERE e.tenant_id = $1 AND e.environment = $2 AND e.customer_id = c.id AND e.event_type = %L', ev)
            || public.audience__event_filters(n -> 'filters', nid);
    win := public.audience__window(n -> 'window', 'e.timestamp', nid);
    occ := COALESCE(n ->> 'occurrence', 'any');

    IF COALESCE(n ->> 'performed', 'did') = 'did_not' THEN
      RETURN format('NOT EXISTS (SELECT 1 %s%s)', base, COALESCE(' AND ' || win, ''));
    END IF;
    IF occ IN ('first', 'last') THEN
      -- the first / last time they ever did it falls inside the window
      RETURN format('COALESCE((SELECT %s FROM (SELECT %s(e.timestamp) AS t %s) z), FALSE)',
                    COALESCE(public.audience__window(n -> 'window', 'z.t', nid), 'z.t IS NOT NULL'),
                    CASE occ WHEN 'first' THEN 'min' ELSE 'max' END, base);
    END IF;

    agg := COALESCE(n -> 'aggregation', '{"kind":"count"}'::jsonb);
    aggk := COALESCE(agg ->> 'kind', 'count');
    IF aggk IN ('sum', 'avg', 'min', 'max') THEN
      prop := agg ->> 'property';
      IF prop IS NULL OR prop !~ '^[A-Za-z0-9_.:\- ]{1,64}$' THEN PERFORM public.audience__err('AUD_UNKNOWN_FIELD', 'Pick the event property to add up', nid); END IF;
      aggexpr := format('COALESCE(%s(public.audience_num(e.properties->>%L)), 0)', aggk, prop);
    ELSIF aggk = 'distinct_days' THEN aggexpr := 'count(DISTINCT (e.timestamp AT TIME ZONE ''Asia/Kolkata'')::date)';
    ELSIF aggk = 'count' THEN aggexpr := 'count(*)';
    ELSE PERFORM public.audience__err('AUD_OPERATOR', 'Unknown aggregation', nid);
    END IF;

    cop := COALESCE(n ->> 'operator', 'count_gte');
    v1 := public.audience__lit('number', COALESCE(n -> 'value', '1'::jsonb), nid);
    cmp := CASE cop WHEN 'count_gte' THEN '>=' WHEN 'count_gt' THEN '>' WHEN 'count_lte' THEN '<=' WHEN 'count_lt' THEN '<'
                    WHEN 'count_eq' THEN '=' WHEN 'count_between' THEN 'BETWEEN' END;
    IF cmp IS NULL THEN PERFORM public.audience__err('AUD_OPERATOR', format('Unknown count operator "%s"', left(cop, 40)), nid); END IF;
    IF cop = 'count_between' THEN
      v2 := public.audience__lit('number', n -> 'value2', nid);
      v1 := v1 || ' AND ' || v2;
    END IF;
    -- "did it at least once" → a cheap EXISTS
    IF aggk = 'count' AND cop = 'count_gte' AND public.audience_num(public.audience__scalar(COALESCE(n -> 'value', '1'::jsonb))) = 1 THEN
      RETURN format('EXISTS (SELECT 1 %s%s)', base, COALESCE(' AND ' || win, ''));
    END IF;
    RETURN format('COALESCE((SELECT %s %s%s) %s %s, FALSE)', aggexpr, base, COALESCE(' AND ' || win, ''), cmp, v1);
  END IF;

  IF k IN ('metric', 'sequence', 'retention', 'relative_event', 'account_rollup') THEN
    PERFORM public.audience__err('AUD_UNSUPPORTED',
      format('"%s" rules are not available on the server yet', k), nid);
  END IF;
  PERFORM public.audience__err('AUD_DEFINITION', format('Unknown rule kind "%s"', left(COALESCE(k, ''), 40)), nid);
  RETURN NULL;
END $$;

-- ---------------------------------------------------------------------------
-- Today's builder (filter_json): rules fold left to right with their own join
-- (and / or / not / except) at the top level; nested groups apply their logic to
-- every child. Rules without a value are skipped, as in the browser.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.audience__legacy_active(n JSONB)
RETURNS BOOLEAN LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE ch JSONB;
BEGIN
  IF n ->> 'type' = 'group' THEN
    IF jsonb_typeof(n -> 'children') <> 'array' THEN RETURN FALSE; END IF;
    FOR ch IN SELECT * FROM jsonb_array_elements(n -> 'children') LOOP
      IF public.audience__legacy_active(ch) THEN RETURN TRUE; END IF;
    END LOOP;
    RETURN FALSE;
  END IF;
  IF n ->> 'operator' IN ('is_empty', 'is_not_empty') THEN RETURN TRUE; END IF;
  IF n -> 'right' ->> 'kind' = 'literal' THEN RETURN length(trim(COALESCE(n -> 'right' ->> 'value', ''))) > 0; END IF;
  IF n -> 'right' ->> 'kind' = 'field' THEN RETURN length(COALESCE(n -> 'right' ->> 'field', '')) > 0; END IF;
  RETURN TRUE;
END $$;

CREATE OR REPLACE FUNCTION public.audience__legacy_node(n JSONB, p_depth INT)
RETURNS TEXT LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE nid TEXT := left(COALESCE(n ->> 'id', ''), 64); fld RECORD; op TEXT; parts TEXT[]; ch JSONB; lg TEXT; res TEXT;
BEGIN
  IF p_depth > 6 THEN PERFORM public.audience__err('AUD_LIMIT', 'Groups can be nested at most 6 levels deep', nid); END IF;
  IF n ->> 'type' = 'group' THEN
    FOR ch IN SELECT * FROM jsonb_array_elements(COALESCE(n -> 'children', '[]'::jsonb)) LOOP
      IF public.audience__legacy_active(ch) THEN parts := parts || public.audience__legacy_node(ch, p_depth + 1); END IF;
    END LOOP;
    IF parts IS NULL THEN RETURN 'TRUE'; END IF;
    lg := COALESCE(n ->> 'logic', 'and');
    res := '(' || array_to_string(parts, CASE WHEN lg = 'or' THEN ' OR ' ELSE ' AND ' END) || ')';
    RETURN CASE WHEN lg IN ('not', 'except') THEN 'NOT ' || res ELSE res END;
  END IF;
  IF n ->> 'type' <> 'condition' THEN PERFORM public.audience__err('AUD_DEFINITION', 'Unknown rule', nid); END IF;
  IF n -> 'left' ->> 'kind' <> 'field' OR n -> 'right' ->> 'kind' NOT IN ('literal')
     AND n ->> 'operator' NOT IN ('is_empty', 'is_not_empty') THEN
    PERFORM public.audience__err('AUD_UNSUPPORTED', 'Rules that use formulas or compare two fields are not available on the server yet', nid);
  END IF;
  SELECT * INTO fld FROM public.audience__field(n -> 'left' ->> 'field', nid);
  op := CASE n ->> 'operator' WHEN 'is_empty' THEN 'is_not_set' WHEN 'is_not_empty' THEN 'is_set' ELSE n ->> 'operator' END;
  IF op NOT IN ('contains', 'not_contains', 'equals', 'not_equals', 'starts_with', 'ends_with', 'gt', 'gte', 'lt', 'lte', 'is_set', 'is_not_set') THEN
    PERFORM public.audience__err('AUD_OPERATOR', 'Unknown operator', nid);
  END IF;
  RETURN public.audience__pred(fld.expr, fld.dtype,
    jsonb_build_object('operator', op, 'value', COALESCE(n -> 'right' -> 'value', '""'::jsonb)), TRUE, nid);
END $$;

CREATE OR REPLACE FUNCTION public.audience__legacy_root(p_root JSONB)
RETURNS TEXT LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE ch JSONB; j TEXT; v TEXT; res TEXT;
BEGIN
  IF p_root IS NULL OR jsonb_typeof(p_root -> 'children') <> 'array' THEN RETURN 'TRUE'; END IF;
  FOR ch IN SELECT * FROM jsonb_array_elements(p_root -> 'children') LOOP
    CONTINUE WHEN NOT public.audience__legacy_active(ch);
    v := public.audience__legacy_node(ch, 2);
    j := COALESCE(ch ->> 'join', 'and');
    IF res IS NULL THEN
      res := CASE WHEN j IN ('not', 'except') THEN 'NOT ' || v ELSE v END;
    ELSIF j = 'or' THEN res := '(' || res || ' OR ' || v || ')';
    ELSIF j IN ('not', 'except') THEN res := '(' || res || ' AND NOT ' || v || ')';
    ELSE res := '(' || res || ' AND ' || v || ')';
    END IF;
  END LOOP;
  RETURN COALESCE(res, 'TRUE');
END $$;

-- ---------------------------------------------------------------------------
-- Entry point: definition → predicate on alias c (with $1 tenant, $2 environment).
-- Accepted definitions:
--   • cohort IR            {"version":1,"schemaSlug":"customer","root":{"kind":"group",…}}
--   • today's builder      {"filter": <filter_json>, "schema_slug": "customer", "quick_search": "…"}
--   • a saved audience     {"audience_id": "<uuid>"}   (ir_json if it has a root, else filter_json)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.audience_compile(p_def JSONB, p_tenant UUID, p_env TEXT)
RETURNS TEXT LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE
  aud RECORD; v_slug TEXT; pred TEXT; q TEXT; nodes INT; aid UUID;
BEGIN
  IF p_def IS NULL OR jsonb_typeof(p_def) <> 'object' THEN PERFORM public.audience__err('AUD_DEFINITION', 'No audience definition'); END IF;
  IF length(p_def::text) > 65536 THEN PERFORM public.audience__err('AUD_LIMIT', 'The audience definition is too large'); END IF;

  IF p_def ? 'audience_id' THEN
    BEGIN aid := (p_def ->> 'audience_id')::uuid; EXCEPTION WHEN others THEN aid := NULL; END;
    SELECT a.ir_json, a.filter_json, a.schema_slug, a.quick_search INTO aud
    FROM public.audiences a WHERE a.id = aid AND a.tenant_id = p_tenant AND a.environment = p_env;
    IF NOT FOUND THEN PERFORM public.audience__err('AUD_UNKNOWN_AUDIENCE', 'That audience does not exist in this workspace'); END IF;
    IF jsonb_typeof(aud.ir_json -> 'root') = 'object' THEN
      RETURN public.audience_compile(aud.ir_json, p_tenant, p_env);
    END IF;
    RETURN public.audience_compile(jsonb_build_object('filter', aud.filter_json, 'schema_slug', aud.schema_slug,
                                                      'quick_search', COALESCE(aud.quick_search, '')), p_tenant, p_env);
  END IF;

  v_slug := COALESCE(p_def ->> 'schemaSlug', p_def ->> 'schema_slug', 'customer');
  IF v_slug NOT IN ('customer', 'customers') AND NOT EXISTS (
    SELECT 1 FROM public.schema_definitions s
    WHERE s.tenant_id = p_tenant AND s.environment = p_env AND s.slug = v_slug AND s.table_name = 'customers') THEN
    PERFORM public.audience__err('AUD_SCHEMA_UNSUPPORTED', 'Audiences on this schema are not available on the server yet');
  END IF;

  IF p_def ? 'root' THEN
    SELECT count(*) INTO nodes FROM jsonb_path_query(p_def -> 'root', 'strict $.**.kind');
    IF nodes > 61 THEN PERFORM public.audience__err('AUD_LIMIT', 'An audience can have at most 60 rules'); END IF;
    IF p_def -> 'root' ->> 'kind' <> 'group' THEN PERFORM public.audience__err('AUD_DEFINITION', 'The top of an audience must be a group'); END IF;
    RETURN public.audience__node(p_def -> 'root', 1, p_tenant, p_env);
  END IF;

  IF p_def ? 'filter' THEN
    SELECT count(*) INTO nodes FROM jsonb_path_query(p_def -> 'filter', 'strict $.**.type');
    IF nodes > 61 THEN PERFORM public.audience__err('AUD_LIMIT', 'An audience can have at most 60 rules'); END IF;
    pred := public.audience__legacy_root(p_def -> 'filter');
    q := trim(COALESCE(p_def ->> 'quick_search', ''));
    IF q <> '' THEN
      IF length(q) > 200 THEN PERFORM public.audience__err('AUD_VALUE', 'Quick search is at most 200 characters'); END IF;
      pred := format('(%s AND lower(concat_ws('' '', c.first_name, c.last_name, c.email, c.mobile, c.city, c.state, c.country)) LIKE %L ESCAPE ''\'')',
                     pred, '%' || replace(replace(replace(lower(q), '\', '\\'), '%', '\%'), '_', '\_') || '%');
    END IF;
    RETURN pred;
  END IF;

  PERFORM public.audience__err('AUD_DEFINITION', 'Unrecognised audience definition');
  RETURN NULL;
END $$;

-- The full member query (display and execution). Optional page sample ($3 = percent).
CREATE OR REPLACE FUNCTION public.audience__select(p_pred TEXT, p_sample BOOLEAN DEFAULT FALSE)
RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT 'SELECT c.id FROM public.customers c'
      || CASE WHEN p_sample THEN ' TABLESAMPLE SYSTEM ($3) REPEATABLE (7)' ELSE '' END
      || E'\nWHERE c.tenant_id = $1 AND c.environment = $2 AND c.deleted_at IS NULL AND c.status <> ''merged'''
      || E'\n  AND NOT EXISTS (SELECT 1 FROM public.exclusions x WHERE x.tenant_id = $1 AND x.environment = $2 AND x.customer_id = c.id'
      || ' AND x.channel IS NULL AND x.start_date <= current_date AND (x.end_date IS NULL OR x.end_date >= current_date))'
      || E'\n  AND ' || p_pred
$$;

-- Count: exact when the workspace is small or the rules are profile-only; otherwise a
-- page sample of about 50,000 profiles scaled up, with a 95% margin.
CREATE OR REPLACE FUNCTION public.audience__count(p_tenant UUID, p_env TEXT, p_pred TEXT, p_exact_limit BIGINT DEFAULT 300000)
RETURNS JSONB LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE total BIGINT; hit BIGINT; sbase BIGINT; shit BIGINT; pct NUMERIC; p NUMERIC;
BEGIN
  EXECUTE 'SELECT count(*) FROM (' || public.audience__select('TRUE') || ') q' INTO total USING p_tenant, p_env;
  IF total <= p_exact_limit OR position('SELECT' IN p_pred) = 0 THEN
    EXECUTE 'SELECT count(*) FROM (' || public.audience__select(p_pred) || ') q' INTO hit USING p_tenant, p_env;
    RETURN jsonb_build_object('count', hit, 'exact', TRUE, 'margin', 0, 'total', total);
  END IF;
  pct := greatest(0.01, least(100, round(50000.0 * 100 / total, 4)));
  EXECUTE 'SELECT count(*) FROM (' || public.audience__select('TRUE', TRUE) || ') q' INTO sbase USING p_tenant, p_env, pct;
  EXECUTE 'SELECT count(*) FROM (' || public.audience__select(p_pred, TRUE) || ') q' INTO shit USING p_tenant, p_env, pct;
  IF sbase = 0 THEN
    EXECUTE 'SELECT count(*) FROM (' || public.audience__select(p_pred) || ') q' INTO hit USING p_tenant, p_env;
    RETURN jsonb_build_object('count', hit, 'exact', TRUE, 'margin', 0, 'total', total);
  END IF;
  p := shit::numeric / sbase;
  RETURN jsonb_build_object('count', round(p * total), 'exact', FALSE,
    'margin', round(1.96 * sqrt(p * (1 - p) / sbase) * total), 'total', total, 'sampled', sbase);
END $$;

CREATE OR REPLACE FUNCTION public.audience__check(p_tenant UUID, p_env TEXT)
RETURNS VOID LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
BEGIN
  IF p_env IS NULL OR p_env NOT IN ('production', 'staging', 'development') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid environment';
  END IF;
  IF p_tenant IS NULL OR NOT public.user_has_permission(p_tenant, 'customers.read') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'You need permission to view customers in this workspace';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- Public RPCs (signed-in users with customers.read in that workspace)
-- ---------------------------------------------------------------------------

-- Size, sample members and reachability for a definition. Rule problems come back as
-- {"ok": false, "error": {"code", "message", "node_id"}} instead of an exception.
CREATE OR REPLACE FUNCTION public.audience_preview(
  p_tenant_id UUID, p_environment TEXT, p_definition JSONB,
  p_sample_size INT DEFAULT 10, p_include_reach BOOLEAN DEFAULT TRUE)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE pred TEXT; cnt JSONB; sample JSONB; reach JSONB := '{}'::jsonb; ch TEXT; t0 TIMESTAMPTZ := clock_timestamp();
        msg TEXT; det TEXT;
BEGIN
  PERFORM public.audience__check(p_tenant_id, p_environment);
  BEGIN
    pred := public.audience_compile(p_definition, p_tenant_id, p_environment);
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    GET STACKED DIAGNOSTICS msg = MESSAGE_TEXT, det = PG_EXCEPTION_DETAIL;
    RETURN jsonb_build_object('ok', FALSE, 'error', jsonb_build_object(
      'code', split_part(msg, ':', 1), 'message', trim(substr(msg, position(':' IN msg) + 1)), 'node_id', NULLIF(det, '')));
  END;
  cnt := public.audience__count(p_tenant_id, p_environment, pred);
  EXECUTE format(
    'SELECT COALESCE(jsonb_agg(jsonb_build_object(''id'', s.id, ''first_name'', s.first_name, ''last_name'', s.last_name,
       ''email'', s.email, ''mobile'', s.mobile, ''city'', s.city, ''created_at'', s.created_at)), ''[]''::jsonb)
     FROM (SELECT c2.* FROM public.customers c2 WHERE c2.id IN (%s) ORDER BY c2.updated_at DESC LIMIT %s) s',
    public.audience__select(pred), greatest(0, least(COALESCE(p_sample_size, 10), 50)))
  INTO sample USING p_tenant_id, p_environment;
  IF p_include_reach THEN
    FOREACH ch IN ARRAY ARRAY['email', 'sms', 'whatsapp', 'web_push'] LOOP
      reach := reach || jsonb_build_object(ch, public.audience__count(p_tenant_id, p_environment,
                 '(' || pred || ' AND ' || public.audience__reach(ch) || ')') -> 'count');
    END LOOP;
  END IF;
  RETURN jsonb_build_object('ok', TRUE, 'count', cnt -> 'count', 'exact', cnt -> 'exact', 'margin', cnt -> 'margin',
    'total_profiles', cnt -> 'total', 'sample', sample, 'reachable', reach,
    'ms', round(extract(epoch FROM clock_timestamp() - t0) * 1000));
END $$;

-- Check a definition without counting.
CREATE OR REPLACE FUNCTION public.audience_validate(p_tenant_id UUID, p_environment TEXT, p_definition JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE msg TEXT; det TEXT;
BEGIN
  PERFORM public.audience__check(p_tenant_id, p_environment);
  PERFORM public.audience_compile(p_definition, p_tenant_id, p_environment);
  RETURN jsonb_build_object('ok', TRUE);
EXCEPTION WHEN SQLSTATE 'P0001' THEN
  GET STACKED DIAGNOSTICS msg = MESSAGE_TEXT, det = PG_EXCEPTION_DETAIL;
  RETURN jsonb_build_object('ok', FALSE, 'error', jsonb_build_object(
    'code', split_part(msg, ':', 1), 'message', trim(substr(msg, position(':' IN msg) + 1)), 'node_id', NULLIF(det, '')));
END $$;

-- The compiled query, for "Show SQL" (display only; nothing executes text sent back here).
CREATE OR REPLACE FUNCTION public.audience_sql_preview(p_tenant_id UUID, p_environment TEXT, p_definition JSONB)
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.audience__check(p_tenant_id, p_environment);
  RETURN public.audience__select(public.audience_compile(p_definition, p_tenant_id, p_environment));
END $$;

-- Fields the engine can filter on (for pickers and the AI catalog).
CREATE OR REPLACE FUNCTION public.audience_field_catalog(p_tenant_id UUID, p_environment TEXT)
RETURNS TABLE (key TEXT, dtype TEXT, calculated BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.audience__check(p_tenant_id, p_environment);
  RETURN QUERY SELECT f.key, f.dtype, f.calculated FROM public.audience_fields() f ORDER BY f.calculated, f.key;
END $$;

-- ---------------------------------------------------------------------------
-- Service only: member ids for the workflow worker and other server code.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.audience_member_ids(
  p_tenant_id UUID, p_environment TEXT, p_definition JSONB, p_limit INT DEFAULT 250000)
RETURNS SETOF UUID LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_tenant_id IS NULL OR p_environment NOT IN ('production', 'staging', 'development') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Tenant and environment are required';
  END IF;
  RETURN QUERY EXECUTE public.audience__select(public.audience_compile(p_definition, p_tenant_id, p_environment))
    || format(' LIMIT %s', greatest(1, least(COALESCE(p_limit, 250000), 1000000)))
    USING p_tenant_id, p_environment;
END $$;

-- ---------------------------------------------------------------------------
-- Grants. Helpers are internal; anon gets nothing (REVOKE FROM PUBLIC is not enough on
-- Supabase — DBA-01).
-- ---------------------------------------------------------------------------
DO $$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.audience__err(text, text, text)', 'public.audience__scalar(jsonb)', 'public.audience__lit(text, jsonb, text)',
    'public.audience__interval(jsonb, text, text)', 'public.audience__window(jsonb, text, text)', 'public.audience_fields()',
    'public.audience__pred(text, text, jsonb, boolean, text)', 'public.audience__field(text, text)',
    'public.audience__reach(text, text)', 'public.audience__event_filters(jsonb, text)',
    'public.audience__node(jsonb, integer, uuid, text)', 'public.audience__legacy_active(jsonb)',
    'public.audience__legacy_node(jsonb, integer)', 'public.audience__legacy_root(jsonb)',
    'public.audience_compile(jsonb, uuid, text)', 'public.audience__select(text, boolean)',
    'public.audience__count(uuid, text, text, bigint)', 'public.audience__check(uuid, text)',
    'public.audience_member_ids(uuid, text, jsonb, integer)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM authenticated', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'public.audience_preview(uuid, text, jsonb, integer, boolean)', 'public.audience_validate(uuid, text, jsonb)',
    'public.audience_sql_preview(uuid, text, jsonb)', 'public.audience_field_catalog(uuid, text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
  GRANT EXECUTE ON FUNCTION public.audience_member_ids(uuid, text, jsonb, integer) TO service_role;
  -- audience_num is used inside compiled queries run by the definer functions only.
  REVOKE ALL ON FUNCTION public.audience_num(text) FROM PUBLIC;
  REVOKE ALL ON FUNCTION public.audience_num(text) FROM anon;
END $$;

-- ---------------------------------------------------------------------------
-- cohort_members: read-only for signed-in users. Writes come from the server only
-- (workflow Audience step with the service role; scheduled refresh in 142).
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "cohort_members_tenant_access" ON public.cohort_members;
DROP POLICY IF EXISTS "cohort_members_tenant_read" ON public.cohort_members;
CREATE POLICY "cohort_members_tenant_read" ON public.cohort_members FOR SELECT
  USING (tenant_id IN (SELECT public.user_tenant_ids()));
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.cohort_members FROM authenticated;
REVOKE ALL ON public.cohort_members FROM anon;
GRANT SELECT ON public.cohort_members TO authenticated;

-- =============================================================================
-- ROLLBACK (copy into the SQL Editor; not run by the pipeline)
-- -----------------------------------------------------------------------------
-- DROP FUNCTION IF EXISTS public.audience_preview(uuid, text, jsonb, integer, boolean);
-- DROP FUNCTION IF EXISTS public.audience_validate(uuid, text, jsonb);
-- DROP FUNCTION IF EXISTS public.audience_sql_preview(uuid, text, jsonb);
-- DROP FUNCTION IF EXISTS public.audience_field_catalog(uuid, text);
-- DROP FUNCTION IF EXISTS public.audience_member_ids(uuid, text, jsonb, integer);
-- DROP FUNCTION IF EXISTS public.audience__count(uuid, text, text, bigint);
-- DROP FUNCTION IF EXISTS public.audience__check(uuid, text);
-- DROP FUNCTION IF EXISTS public.audience__select(text, boolean);
-- DROP FUNCTION IF EXISTS public.audience_compile(jsonb, uuid, text);
-- DROP FUNCTION IF EXISTS public.audience__legacy_root(jsonb);
-- DROP FUNCTION IF EXISTS public.audience__legacy_node(jsonb, integer);
-- DROP FUNCTION IF EXISTS public.audience__legacy_active(jsonb);
-- DROP FUNCTION IF EXISTS public.audience__node(jsonb, integer, uuid, text);
-- DROP FUNCTION IF EXISTS public.audience__event_filters(jsonb, text);
-- DROP FUNCTION IF EXISTS public.audience__reach(text, text);
-- DROP FUNCTION IF EXISTS public.audience__field(text, text);
-- DROP FUNCTION IF EXISTS public.audience__pred(text, text, jsonb, boolean, text);
-- DROP FUNCTION IF EXISTS public.audience_fields();
-- DROP FUNCTION IF EXISTS public.audience__window(jsonb, text, text);
-- DROP FUNCTION IF EXISTS public.audience__interval(jsonb, text, text);
-- DROP FUNCTION IF EXISTS public.audience__lit(text, jsonb, text);
-- DROP FUNCTION IF EXISTS public.audience__scalar(jsonb);
-- DROP FUNCTION IF EXISTS public.audience_num(text);
-- DROP FUNCTION IF EXISTS public.audience__err(text, text, text);
-- -- cohort_members back to the sql/64 policy:
-- DROP POLICY IF EXISTS "cohort_members_tenant_read" ON public.cohort_members;
-- CREATE POLICY "cohort_members_tenant_access" ON public.cohort_members FOR ALL
--   USING (tenant_id IN (SELECT public.user_tenant_ids()));
-- GRANT ALL ON public.cohort_members TO authenticated;
-- =============================================================================
