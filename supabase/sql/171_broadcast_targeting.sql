-- =============================================================================
-- 171 — Broadcast targeting: who a campaign can reach, as a waterfall. Run after 146 and 170.
-- =============================================================================
-- Counts only: nothing here sends a message or changes a customer. Rules are compiled by the
-- audience engine (140/146), so a number here and on the Audience page follow the same rules.
--
-- Targeting (the "audience" of a broadcast draft):
--   { "kind": "all" }
--   { "kind": "audience", "audienceId": "…" }
--   { "kind": "custom",   "conditions": { engine group of customer-field rules } }
--   + "exclusions": [ { "kind": "received" | "clicked" | "opted_out",
--                       "channels": ["email", …]  (empty = any channel),
--                       "window": { engine time window } } ]        (not used by opted_out)
--
-- Always removed, whatever the caller sends: the do-not-contact list, customers without contact
-- details for the channel, and customers who are opted out of (or never opted in to) the channel.
-- RCS has no consent of its own: it uses the SMS consent and the RCS or SMS exclusions.
--
-- Re-runnable. Rollback: DROP FUNCTION public.broadcast_targeting_count(uuid, text, text, jsonb),
--   public.broadcast_audience_options(uuid, text), public.broadcast__exclusion(jsonb, text),
--   public.broadcast__channels(jsonb, text); DROP INDEX public.idx_engagement_hits_customer;
-- =============================================================================

-- "Clicked in the last …" also looks at repeat clicks (115), by customer.
CREATE INDEX IF NOT EXISTS idx_engagement_hits_customer
  ON public.engagement_hits (customer_id, occurred_at DESC) WHERE customer_id IS NOT NULL;

-- Selected channels as a SQL array literal, or NULL for "any channel".
CREATE OR REPLACE FUNCTION public.broadcast__channels(p JSONB, p_node TEXT)
RETURNS TEXT LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
DECLARE ch TEXT; items TEXT[];
BEGIN
  IF p IS NULL OR jsonb_typeof(p) = 'null' THEN RETURN NULL; END IF;
  IF jsonb_typeof(p) <> 'array' OR jsonb_array_length(p) > 10 THEN
    PERFORM public.audience__err('AUD_CHANNEL', 'Channels must be a list', p_node);
  END IF;
  FOR ch IN SELECT jsonb_array_elements_text(p) LOOP
    IF ch IS NULL OR ch NOT IN ('web_push', 'email', 'whatsapp', 'sms', 'rcs') THEN
      PERFORM public.audience__err('AUD_CHANNEL', 'Unknown channel', p_node);
    END IF;
    items := items || quote_literal(ch);
  END LOOP;
  IF items IS NULL THEN RETURN NULL; END IF;
  RETURN 'ARRAY[' || array_to_string(items, ', ') || ']::text[]';
END $$;

-- One exclusion → predicate that is TRUE for customers to remove.
CREATE OR REPLACE FUNCTION public.broadcast__exclusion(x JSONB, p_node TEXT)
RETURNS TEXT LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE k TEXT := x ->> 'kind'; chans TEXT; win TEXT; hits TEXT;
BEGIN
  IF x IS NULL OR jsonb_typeof(x) <> 'object' THEN PERFORM public.audience__err('AUD_DEFINITION', 'Each exclusion must be an object', p_node); END IF;
  chans := public.broadcast__channels(x -> 'channels', p_node);

  IF k = 'received' THEN
    win := public.audience__window(x -> 'window', 'g."timestamp"', p_node);
    RETURN 'EXISTS (SELECT 1 FROM public.engagement_log g WHERE g.customer_id = c.id AND g.tenant_id = $1 AND g.environment = $2'
      || ' AND g.event IN (''sent'', ''delivered'', ''opened'', ''clicked'')'
      || COALESCE(' AND g.channel = ANY (' || chans || ')', '') || COALESCE(' AND ' || win, '') || ')';
  END IF;

  IF k = 'clicked' THEN
    win := public.audience__window(x -> 'window', 'g."timestamp"', p_node);
    hits := public.audience__window(x -> 'window', 'h.occurred_at', p_node);
    RETURN '(EXISTS (SELECT 1 FROM public.engagement_log g WHERE g.customer_id = c.id AND g.tenant_id = $1 AND g.environment = $2'
      || ' AND g.event = ''clicked''' || COALESCE(' AND g.channel = ANY (' || chans || ')', '') || COALESCE(' AND ' || win, '') || ')'
      || ' OR EXISTS (SELECT 1 FROM public.engagement_hits h WHERE h.customer_id = c.id AND h.tenant_id = $1 AND h.environment = $2'
      || ' AND h.event = ''clicked''' || COALESCE(' AND h.channel = ANY (' || chans || ')', '') || COALESCE(' AND ' || hits, '') || '))';
  END IF;

  -- An explicit opt-out on any of the channels: a channel exclusion or a recorded unsubscribe.
  IF k = 'opted_out' THEN
    RETURN '(EXISTS (SELECT 1 FROM public.exclusions x WHERE x.customer_id = c.id AND x.tenant_id = $1 AND x.environment = $2'
      || ' AND x.channel IS NOT NULL AND x.start_date <= current_date AND (x.end_date IS NULL OR x.end_date >= current_date)'
      || COALESCE(' AND x.channel = ANY (' || chans || ')', '') || ')'
      || ' OR EXISTS (SELECT 1 FROM public.engagement_log g WHERE g.customer_id = c.id AND g.tenant_id = $1 AND g.environment = $2'
      || ' AND g.event = ''unsubscribed''' || COALESCE(' AND g.channel = ANY (' || chans || ')', '') || '))';
  END IF;

  PERFORM public.audience__err('AUD_DEFINITION', 'Unknown exclusion', p_node);
  RETURN NULL;
END $$;

-- The waterfall. Rule problems come back as {"ok": false, "error": {code, message, node_id}}.
-- Each customer is counted at the first step that removes them, so the steps always add up.
CREATE OR REPLACE FUNCTION public.broadcast_targeting_count(
  p_tenant_id UUID, p_environment TEXT, p_channel TEXT, p_targeting JSONB)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  k TEXT := COALESCE(p_targeting ->> 'kind', 'all');
  incl TEXT := 'TRUE'; contact TEXT; consent TEXT; own TEXT; steps TEXT; xs JSONB; x JSONB; i INT := 0; aid UUID;
  profiles BIGINT; pct NUMERIC := 100; sampled BOOLEAN := FALSE; scale NUMERIC := 1; sbase BIGINT;
  counts JSONB; msg TEXT; det TEXT; total BIGINT := 0; removed JSONB := '[]'::jsonb;
  active TEXT := 'x.tenant_id = $1 AND x.environment = $2 AND x.customer_id = c.id AND x.start_date <= current_date AND (x.end_date IS NULL OR x.end_date >= current_date)';
  base TEXT := ' WHERE c.tenant_id = $1 AND c.environment = $2 AND c.deleted_at IS NULL AND c.status <> ''merged''';
BEGIN
  PERFORM public.audience__check(p_tenant_id, p_environment);
  BEGIN
    IF p_targeting IS NOT NULL AND (jsonb_typeof(p_targeting) <> 'object' OR length(p_targeting::text) > 65536) THEN
      PERFORM public.audience__err('AUD_DEFINITION', 'The targeting is not valid');
    END IF;
    CASE p_channel
      WHEN 'email' THEN
        contact := '(c.email IS NOT NULL AND position(''@'' in c.email) > 0)'; consent := 'c.consent_email'; own := '''email''';
      WHEN 'sms' THEN consent := 'c.consent_sms'; own := '''sms''';
      WHEN 'whatsapp' THEN consent := 'c.consent_whatsapp'; own := '''whatsapp''';
      WHEN 'rcs' THEN consent := 'c.consent_sms'; own := '''rcs'', ''sms''';
      ELSE PERFORM public.audience__err('AUD_CHANNEL', 'Channel must be email, sms, whatsapp or rcs');
    END CASE;
    contact := COALESCE(contact, '(length(regexp_replace(COALESCE(c.mobile, ''''), ''\D'', '''', ''g'')) >= 7)');

    IF k = 'audience' THEN
      BEGIN aid := (p_targeting ->> 'audienceId')::uuid; EXCEPTION WHEN others THEN aid := NULL; END;
      IF aid IS NULL THEN PERFORM public.audience__err('AUD_UNKNOWN_AUDIENCE', 'Pick an audience'); END IF;
      IF EXISTS (SELECT 1 FROM public.audience_lists l WHERE l.audience_id = aid AND l.tenant_id = p_tenant_id AND NOT l.match) THEN
        PERFORM public.audience__err('AUD_SCHEMA_UNSUPPORTED', 'This list is not matched to customer profiles, so it cannot be targeted');
      END IF;
      incl := public.audience_compile(jsonb_build_object('audience_id', aid), p_tenant_id, p_environment);
    ELSIF k = 'custom' THEN
      IF COALESCE(jsonb_typeof(p_targeting -> 'conditions' -> 'children'), '') <> 'array'
         OR jsonb_array_length(p_targeting -> 'conditions' -> 'children') = 0 THEN
        PERFORM public.audience__err('AUD_DEFINITION', 'Add at least one condition');
      END IF;
      incl := public.audience_compile(jsonb_build_object('schemaSlug', 'customer', 'root', p_targeting -> 'conditions'), p_tenant_id, p_environment);
    ELSIF k <> 'all' THEN
      PERFORM public.audience__err('AUD_DEFINITION', 'Unknown targeting');
    END IF;

    steps := format('CASE WHEN EXISTS (SELECT 1 FROM public.exclusions x WHERE %1$s AND x.channel IS NULL) THEN 1 WHEN NOT %2$s THEN 2'
      || ' WHEN %3$s IS NOT TRUE OR EXISTS (SELECT 1 FROM public.exclusions x WHERE %1$s AND x.channel IN (%4$s)) THEN 3',
      active, contact, consent, own);
    xs := COALESCE(p_targeting -> 'exclusions', '[]'::jsonb);
    IF jsonb_typeof(xs) <> 'array' OR jsonb_array_length(xs) > 10 THEN
      PERFORM public.audience__err('AUD_LIMIT', 'Add at most 10 exclusions');
    END IF;
    FOR x IN SELECT * FROM jsonb_array_elements(xs) LOOP
      i := i + 1;
      steps := steps || ' WHEN ' || public.broadcast__exclusion(x, 'exclusion:' || (i - 1)) || ' THEN ' || (10 + i);
    END LOOP;
    steps := steps || ' ELSE 0 END';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    GET STACKED DIAGNOSTICS msg = MESSAGE_TEXT, det = PG_EXCEPTION_DETAIL;
    RETURN jsonb_build_object('ok', FALSE, 'error', jsonb_build_object(
      'code', split_part(msg, ':', 1), 'message', trim(substr(msg, position(':' IN msg) + 1)), 'node_id', NULLIF(det, '')));
  END;

  -- Exact up to 300,000 profiles; above that a page sample of about 50,000, scaled up (as in 140).
  EXECUTE 'SELECT count(*) FROM public.customers c' || base INTO profiles USING p_tenant_id, p_environment;
  IF profiles > 300000 THEN
    pct := greatest(0.01, least(100, round(50000.0 * 100 / profiles, 4)));
    EXECUTE 'SELECT count(*) FROM public.customers c TABLESAMPLE SYSTEM ($3) REPEATABLE (7)' || base
      INTO sbase USING p_tenant_id, p_environment, pct;
    IF sbase > 0 THEN sampled := TRUE; scale := profiles::numeric / sbase; END IF;
  END IF;

  EXECUTE 'SELECT COALESCE(jsonb_object_agg(s.step, s.n), ''{}''::jsonb) FROM (SELECT ' || steps || ' AS step, count(*) AS n FROM public.customers c'
    || CASE WHEN sampled THEN ' TABLESAMPLE SYSTEM ($3) REPEATABLE (7)' ELSE '' END
    || base || ' AND (' || incl || ') GROUP BY 1) s'
  INTO counts USING p_tenant_id, p_environment, pct;

  -- Round every step first, then add up, so the waterfall adds up when sampled too.
  SELECT COALESCE(jsonb_object_agg(key, round(value::numeric * scale)), '{}'::jsonb), COALESCE(sum(round(value::numeric * scale)), 0)
  INTO counts, total FROM jsonb_each_text(counts);
  FOR n IN 1..i LOOP
    removed := removed || COALESCE(counts -> (10 + n)::text, '0'::jsonb);
  END LOOP;
  RETURN jsonb_build_object('ok', TRUE, 'exact', NOT sampled, 'total', total,
    'blocked', COALESCE(counts -> '1', '0'::jsonb), 'no_contact', COALESCE(counts -> '2', '0'::jsonb),
    'opted_out', COALESCE(counts -> '3', '0'::jsonb), 'excluded', removed,
    'targetable', COALESCE(counts -> '0', '0'::jsonb));
END $$;

-- Audiences a campaign may use: only those made of customer profiles.
CREATE OR REPLACE FUNCTION public.broadcast_audience_options(p_tenant_id UUID, p_environment TEXT)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE res JSONB;
BEGIN
  PERFORM public.audience__check(p_tenant_id, p_environment);
  WITH a AS (
    SELECT a.id, a.name, a.member_count,
      CASE WHEN l.audience_id IS NOT NULL THEN l.match
           ELSE a.schema_slug IN ('customer', 'customers') OR EXISTS (
             SELECT 1 FROM public.schema_definitions s WHERE s.tenant_id = a.tenant_id AND s.environment = a.environment
               AND s.slug = a.schema_slug AND s.table_name = 'customers') END AS linked
    FROM public.audiences a LEFT JOIN public.audience_lists l ON l.audience_id = a.id
    WHERE a.tenant_id = p_tenant_id AND a.environment = p_environment AND a.status <> 'archived')
  SELECT jsonb_build_object(
    'audiences', COALESCE(jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'members', a.member_count) ORDER BY lower(a.name)) FILTER (WHERE a.linked), '[]'::jsonb),
    'hidden', count(*) FILTER (WHERE NOT a.linked))
  INTO res FROM a;
  RETURN res;
END $$;

DO $$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.broadcast__channels(jsonb, text)', 'public.broadcast__exclusion(jsonb, text)',
    'public.broadcast_targeting_count(uuid, text, text, jsonb)', 'public.broadcast_audience_options(uuid, text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon, authenticated', f);
  END LOOP;
  GRANT EXECUTE ON FUNCTION public.broadcast_targeting_count(uuid, text, text, jsonb) TO authenticated;
  GRANT EXECUTE ON FUNCTION public.broadcast_audience_options(uuid, text) TO authenticated;
END $$;

NOTIFY pgrst, 'reload schema';
