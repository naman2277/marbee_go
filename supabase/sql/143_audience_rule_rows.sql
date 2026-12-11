-- =============================================================================
-- MARBEE — Audience builder rows for engine rules (D-054, increment 4)
-- Run AFTER 142_audience_lifecycle.sql (safe to re-run).
--
-- Today's builder (filter_json) gains rows that carry an engine rule:
--   { "type": "condition", "left": { "kind": "rule", "rule": <IR rule> }, "operator": "equals",
--     "right": { "kind": "literal", "value": "true" } }
-- where <IR rule> is one of (validated by the same compiler as the cohort IR, sql/140):
--   • event      — did / didn't do an event, at least N times, in a time window;
--   • cohort     — is / isn't in another saved audience (its last refreshed member list);
--   • reachable  — can be messaged on email / sms / whatsapp / web_push.
-- Anything else is refused. The row's join (and / or / except) works as for every row.
--
-- Changes: audience__legacy_node / audience__legacy_root take the workspace (rules need it
-- for audience lookups); audience_compile is redefined to pass it (otherwise as in 140).
-- The old internal signatures are dropped. No table changes; no new grants to users.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.audience__legacy_node(n JSONB, p_depth INT, p_tenant UUID, p_env TEXT)
RETURNS TEXT LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE nid TEXT := left(COALESCE(n ->> 'id', ''), 64); fld RECORD; op TEXT; parts TEXT[]; ch JSONB; lg TEXT; res TEXT; r JSONB;
BEGIN
  IF p_depth > 6 THEN PERFORM public.audience__err('AUD_LIMIT', 'Groups can be nested at most 6 levels deep', nid); END IF;
  IF n ->> 'type' = 'group' THEN
    FOR ch IN SELECT * FROM jsonb_array_elements(COALESCE(n -> 'children', '[]'::jsonb)) LOOP
      IF public.audience__legacy_active(ch) THEN parts := parts || public.audience__legacy_node(ch, p_depth + 1, p_tenant, p_env); END IF;
    END LOOP;
    IF parts IS NULL THEN RETURN 'TRUE'; END IF;
    lg := COALESCE(n ->> 'logic', 'and');
    res := '(' || array_to_string(parts, CASE WHEN lg = 'or' THEN ' OR ' ELSE ' AND ' END) || ')';
    RETURN CASE WHEN lg IN ('not', 'except') THEN 'NOT ' || res ELSE res END;
  END IF;
  IF n ->> 'type' <> 'condition' THEN PERFORM public.audience__err('AUD_DEFINITION', 'Unknown rule', nid); END IF;
  -- A builder row that carries an engine rule (did / didn't do an event in a window, in / not in
  -- another audience, reachable on a channel). The row's operator and value are ignored.
  IF n -> 'left' ->> 'kind' = 'rule' THEN
    r := n -> 'left' -> 'rule';
    IF r IS NULL OR jsonb_typeof(r) <> 'object' OR COALESCE(r ->> 'kind', '') NOT IN ('event', 'cohort', 'reachable') THEN
      PERFORM public.audience__err('AUD_UNSUPPORTED', 'This kind of rule is not available in the builder', nid);
    END IF;
    RETURN public.audience__node(r || jsonb_build_object('id', COALESCE(r ->> 'id', nid)), p_depth, p_tenant, p_env);
  END IF;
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

CREATE OR REPLACE FUNCTION public.audience__legacy_root(p_root JSONB, p_tenant UUID, p_env TEXT)
RETURNS TEXT LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE ch JSONB; j TEXT; v TEXT; res TEXT;
BEGIN
  IF p_root IS NULL OR jsonb_typeof(p_root -> 'children') <> 'array' THEN RETURN 'TRUE'; END IF;
  FOR ch IN SELECT * FROM jsonb_array_elements(p_root -> 'children') LOOP
    CONTINUE WHEN NOT public.audience__legacy_active(ch);
    v := public.audience__legacy_node(ch, 2, p_tenant, p_env);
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
    pred := public.audience__legacy_root(p_def -> 'filter', p_tenant, p_env);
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

DROP FUNCTION IF EXISTS public.audience__legacy_root(jsonb);
DROP FUNCTION IF EXISTS public.audience__legacy_node(jsonb, integer);

DO $g$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.audience__legacy_node(jsonb, integer, uuid, text)',
    'public.audience__legacy_root(jsonb, uuid, text)',
    'public.audience_compile(jsonb, uuid, text)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM authenticated', f);
  END LOOP;
END
$g$;

-- =============================================================================
-- ROLLBACK (run by hand if needed): re-run 140_audience_engine_core.sql (restores the
-- 2-argument legacy functions and audience_compile), then 141 (restores audience_fields),
-- then drop the new signatures:
-- DROP FUNCTION IF EXISTS public.audience__legacy_root(jsonb, uuid, text);
-- DROP FUNCTION IF EXISTS public.audience__legacy_node(jsonb, integer, uuid, text);
-- =============================================================================
