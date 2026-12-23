-- =============================================================================
-- 180 — A merged profile's old id, email and mobile still find the person (D-071). Run after 179.
-- =============================================================================
--   identity_link      as 175, plus: when no customer has that id / email / mobile, it looks at merged profiles and
--                      follows them to the one that was kept. A customer who has the value today always wins.
--   customer_after_insert_merged   a form, import or API call that creates a customer with a merged profile's email
--                      or mobile: the new profile and the kept one go to Possible duplicates (179). Nothing is merged.
-- Reads customer_merges, so it also works for merges made before this script.
-- Re-runnable. Running 175 again brings back the old identity_link: run this one after it.
-- Rollback: DROP TRIGGER customer_after_insert_merged ON public.customers; then run 175 and 179 again.
-- =============================================================================

CREATE INDEX IF NOT EXISTS idx_customer_merges_merged ON public.customer_merges (merged_id);
CREATE INDEX IF NOT EXISTS idx_customer_merges_email ON public.customer_merges (tenant_id, environment, (merged_profile ->> 'email'));
CREATE INDEX IF NOT EXISTS idx_customer_merges_mobile ON public.customer_merges (tenant_id, environment, (merged_profile ->> 'mobile'));

-- The customers that merged profiles with this id / email / mobile ended up in; NULL when none is left.
-- Follows a chain: A merged into B, B later merged into C.
CREATE OR REPLACE FUNCTION public.identity__merged_into(p_tenant UUID, p_env TEXT, p_kind TEXT, p_values TEXT[])
RETURNS UUID[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH RECURSIVE start AS (
    SELECT m.master_id FROM public.customer_merges m WHERE p_kind = 'id' AND m.merged_id::text = ANY (p_values) AND m.tenant_id = p_tenant AND m.environment = p_env
    UNION SELECT m.master_id FROM public.customer_merges m WHERE p_kind = 'email' AND m.tenant_id = p_tenant AND m.environment = p_env AND m.merged_profile ->> 'email' = ANY (p_values)
    UNION SELECT m.master_id FROM public.customer_merges m WHERE p_kind = 'mobile' AND m.tenant_id = p_tenant AND m.environment = p_env AND m.merged_profile ->> 'mobile' = ANY (p_values)
  ), chain AS (
    SELECT master_id AS id FROM start
    UNION -- not UNION ALL: a loop ends by itself
    SELECT m.master_id FROM chain JOIN public.customer_merges m ON m.merged_id = chain.id AND m.tenant_id = p_tenant AND m.environment = p_env
  )
  SELECT array_agg(c.id ORDER BY c.id) FROM chain JOIN public.customers c ON c.id = chain.id AND c.tenant_id = p_tenant AND c.environment = p_env AND c.deleted_at IS NULL
$$;

CREATE OR REPLACE FUNCTION public.identity_link(
  p_tenant_id UUID, p_environment TEXT, p_ref JSONB, p_anonymous_id TEXT DEFAULT NULL, p_source TEXT DEFAULT 'api')
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_ext TEXT := left(nullif(btrim(p_ref ->> 'external_id'), ''), 200);
  v_email TEXT := lower(nullif(btrim(p_ref ->> 'email'), ''));
  v_digits TEXT := nullif(regexp_replace(coalesce(p_ref ->> 'mobile', ''), '\D', '', 'g'), '');
  ids UUID[]; v UUID; how TEXT; k TEXT; v_prev UUID; v_uid UUID;
  n_dev INT := 0; n_ev INT := 0; n_web INT := 0; n INT;
BEGIN
  IF p_ref IS NULL OR jsonb_typeof(p_ref) <> 'object' THEN RAISE EXCEPTION 'who is the customer?' USING ERRCODE = 'check_violation'; END IF;
  IF p_anonymous_id IS NOT NULL AND p_anonymous_id !~ '^[A-Za-z0-9_.-]{8,200}$' THEN
    RAISE EXCEPTION 'anonymous_id is not valid' USING ERRCODE = 'check_violation';
  END IF;
  BEGIN v_uid := nullif(p_ref ->> 'customer_id', '')::uuid; EXCEPTION WHEN others THEN v_uid := NULL; END;

  -- Strongest first. The first one that finds exactly one customer decides; a weaker one that points to
  -- somebody else is written down as a possible duplicate, never merged by itself.
  FOREACH k IN ARRAY ARRAY['customer_id', 'external_id', 'email', 'mobile'] LOOP
    ids := NULL;
    IF k = 'customer_id' AND v_uid IS NOT NULL THEN
      SELECT array_agg(c.id) INTO ids FROM public.customers c
      WHERE c.id = v_uid AND c.tenant_id = p_tenant_id AND c.environment = p_environment AND c.deleted_at IS NULL;
      IF ids IS NULL THEN ids := public.identity__merged_into(p_tenant_id, p_environment, 'id', ARRAY[v_uid::text]); END IF;
      -- An id that is not a customer here is a mistake: do not guess from the rest.
      IF ids IS NULL THEN RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_found'); END IF;
    ELSIF k = 'external_id' AND v_ext IS NOT NULL THEN
      SELECT array_agg(DISTINCT c.id) INTO ids FROM public.customer_identities ci JOIN public.customers c ON c.id = ci.customer_id
      WHERE ci.tenant_id = p_tenant_id AND ci.environment = p_environment AND ci.external_id = v_ext AND c.deleted_at IS NULL;
    ELSIF k = 'email' AND v_email IS NOT NULL THEN
      SELECT array_agg(c.id) INTO ids FROM public.customers c
      WHERE c.tenant_id = p_tenant_id AND c.environment = p_environment AND c.email = v_email AND c.deleted_at IS NULL;
      IF ids IS NULL THEN ids := public.identity__merged_into(p_tenant_id, p_environment, 'email', ARRAY[v_email]); END IF;
    ELSIF k = 'mobile' AND length(v_digits) >= 7 THEN
      SELECT array_agg(c.id) INTO ids FROM public.customers c
      WHERE c.tenant_id = p_tenant_id AND c.environment = p_environment AND c.mobile IN (v_digits, '+' || v_digits, btrim(p_ref ->> 'mobile')) AND c.deleted_at IS NULL;
      IF ids IS NULL THEN ids := public.identity__merged_into(p_tenant_id, p_environment, 'mobile', ARRAY[v_digits, '+' || v_digits, btrim(p_ref ->> 'mobile')]); END IF;
    END IF;
    CONTINUE WHEN ids IS NULL;
    IF v IS NULL AND cardinality(ids) = 1 THEN v := ids[1]; how := k;
    ELSIF v IS NULL THEN
      INSERT INTO public.identity_reviews (tenant_id, environment, customer_a, customer_b, reason)
      SELECT p_tenant_id, p_environment, least(ids[1], x), greatest(ids[1], x), 'same_' || k FROM unnest(ids[2:20]) x
      ON CONFLICT DO NOTHING;
      RETURN jsonb_build_object('ok', FALSE, 'reason', 'ambiguous', 'matched_by', k, 'matches', cardinality(ids));
    ELSE
      INSERT INTO public.identity_reviews (tenant_id, environment, customer_a, customer_b, reason)
      SELECT p_tenant_id, p_environment, least(v, x), greatest(v, x), 'same_' || k FROM unnest(ids[1:20]) x WHERE x <> v
      ON CONFLICT DO NOTHING;
    END IF;
  END LOOP;
  IF v IS NULL THEN RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_found'); END IF;

  -- Remember the brand's own id, so next time it is enough by itself.
  IF v_ext IS NOT NULL AND how <> 'external_id' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('identity:' || p_tenant_id || p_environment || ':ext:' || v_ext, 0));
    IF NOT EXISTS (SELECT 1 FROM public.customer_identities ci WHERE ci.tenant_id = p_tenant_id AND ci.environment = p_environment
                     AND ci.external_id = v_ext AND ci.customer_id IS NOT NULL) THEN
      INSERT INTO public.customer_identities (tenant_id, environment, customer_id, external_id, source, identity_type, verified)
      VALUES (p_tenant_id, p_environment, v, v_ext, left(p_source, 50), 'known', TRUE);
    END IF;
  END IF;

  IF p_anonymous_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('identity:' || p_tenant_id || p_environment || ':' || p_anonymous_id, 0));
    v_prev := public.identity_owner(p_tenant_id, p_environment, p_anonymous_id);
    INSERT INTO public.customer_identities (tenant_id, environment, customer_id, anonymous_id, source, identity_type, verified)
    VALUES (p_tenant_id, p_environment, v, p_anonymous_id, left(p_source, 50), 'known', TRUE)
    ON CONFLICT (tenant_id, environment, anonymous_id) WHERE anonymous_id IS NOT NULL
    DO UPDATE SET customer_id = EXCLUDED.customer_id, source = EXCLUDED.source, identity_type = 'known', verified = TRUE, last_seen_at = now();

    UPDATE public.web_push_subscribers SET customer_id = v
    WHERE tenant_id = p_tenant_id AND environment = p_environment AND ecid = p_anonymous_id AND customer_id IS DISTINCT FROM v;
    GET DIAGNOSTICS n_dev = ROW_COUNT;
    UPDATE public.events SET customer_id = v
    WHERE tenant_id = p_tenant_id AND environment = p_environment AND customer_id IS NULL AND anonymous_id = p_anonymous_id;
    GET DIAGNOSTICS n_ev = ROW_COUNT;
    UPDATE public.events SET customer_id = v
    WHERE tenant_id = p_tenant_id AND environment = p_environment AND customer_id IS NULL AND ecid = p_anonymous_id;
    GET DIAGNOSTICS n = ROW_COUNT; n_ev := n_ev + n;
    UPDATE public.web_analytics_events SET customer_id = v
    WHERE tenant_id = p_tenant_id AND environment = p_environment AND customer_id IS NULL AND anonymous_id = p_anonymous_id;
    GET DIAGNOSTICS n_web = ROW_COUNT;
    UPDATE public.web_analytics_sessions SET customer_id = v
    WHERE tenant_id = p_tenant_id AND environment = p_environment AND customer_id IS NULL AND anonymous_id = p_anonymous_id;
  END IF;

  RETURN jsonb_build_object('ok', TRUE, 'customer_id', v, 'matched_by', how,
    'moved_from_other', v_prev IS NOT NULL AND v_prev <> v,
    'stitched', jsonb_build_object('devices', n_dev, 'events', n_ev, 'website_events', n_web));
END $$;

-- One statement for a whole import, not one call per row.
CREATE OR REPLACE FUNCTION public.customer_after_insert_merged()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO public.identity_reviews (tenant_id, environment, customer_a, customer_b, reason)
  SELECT DISTINCT ON (least(x.id, k), greatest(x.id, k)) x.tenant_id, x.environment, least(x.id, k), greatest(x.id, k), x.reason
  FROM (
    SELECT n.id, n.tenant_id, n.environment, m.merged_id, 'merged_email' AS reason FROM new_rows n
    JOIN public.customer_merges m ON m.tenant_id = n.tenant_id AND m.environment = n.environment AND m.merged_profile ->> 'email' = n.email
    UNION ALL
    SELECT n.id, n.tenant_id, n.environment, m.merged_id, 'merged_mobile' FROM new_rows n
    JOIN public.customer_merges m ON m.tenant_id = n.tenant_id AND m.environment = n.environment AND m.merged_profile ->> 'mobile' = n.mobile
  ) x CROSS JOIN LATERAL unnest(public.identity__merged_into(x.tenant_id, x.environment, 'id', ARRAY[x.merged_id::text])) k
  WHERE k <> x.id
  ORDER BY least(x.id, k), greatest(x.id, k), x.reason
  ON CONFLICT (customer_a, customer_b) DO NOTHING;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS customer_after_insert_merged ON public.customers;
CREATE TRIGGER customer_after_insert_merged AFTER INSERT ON public.customers
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.customer_after_insert_merged();

REVOKE ALL ON FUNCTION public.identity__merged_into(uuid, text, text, text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.customer_after_insert_merged() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.identity_link(uuid, text, jsonb, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.identity_link(uuid, text, jsonb, text, text) TO service_role;
NOTIFY pgrst, 'reload schema';
