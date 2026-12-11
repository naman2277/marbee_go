-- =============================================================================
-- MARBEE — Recommended audiences (D-054, increment 6)
-- Run AFTER 143_audience_rule_rows.sql (safe to re-run).
--
-- The app keeps a set of recipes (apps/web/src/lib/audience-recipes.ts): ready audiences written as builder
-- rows, filled in with this workspace's own events (audience_semantic_roles, sql/141). This script adds:
--   • audience_recommend_stats(tenant, env, defs): counts up to 40 definitions in one call, with the revenue
--     those customers have spent (customer_metrics, sql/141) — the "₹ at stake" on each card. Each definition
--     is compiled by the same engine (sql/140–143); a bad one returns its error and the rest still count.
--   • audience_recommendation_state: which cards a workspace dismissed or turned into an audience;
--     audience_recommendation_set() writes it (any member who can view customers).
-- No AI here (tier 2 ranking is deferred); nothing runs on a schedule.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.audience_recommendation_state (
  tenant_id    UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment  TEXT NOT NULL CHECK (environment IN ('production', 'staging', 'development')),
  recipe_key   TEXT NOT NULL CHECK (recipe_key ~ '^[a-z0-9_]{1,64}$'),
  status       TEXT NOT NULL CHECK (status IN ('dismissed', 'created')),
  audience_id  UUID REFERENCES public.audiences(id) ON DELETE SET NULL,
  updated_by   UUID,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, environment, recipe_key)
);

ALTER TABLE public.audience_recommendation_state ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "audience_recommendation_state_read" ON public.audience_recommendation_state;
CREATE POLICY "audience_recommendation_state_read" ON public.audience_recommendation_state FOR SELECT
  USING (tenant_id IN (SELECT public.user_tenant_ids()));
REVOKE ALL ON public.audience_recommendation_state FROM anon, authenticated;
GRANT SELECT ON public.audience_recommendation_state TO authenticated;

-- Count many definitions at once. p_defs = [{"key": "...", "definition": {filter | root ...}}, ...]
-- → {"total_profiles": n, "has_metrics": bool, "items": [{"key", "ok", "count", "exact", "revenue"} |
--                                                         {"key", "ok": false, "error": {code, message}}]}
CREATE OR REPLACE FUNCTION public.audience_recommend_stats(p_tenant_id UUID, p_environment TEXT, p_defs JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE d JSONB; k TEXT; pred TEXT; cnt JSONB; rev NUMERIC; items JSONB := '[]'::jsonb; total BIGINT;
        has_metrics BOOLEAN; msg TEXT;
BEGIN
  PERFORM public.audience__check(p_tenant_id, p_environment);
  IF p_defs IS NULL OR jsonb_typeof(p_defs) <> 'array' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'defs must be an array';
  END IF;
  IF jsonb_array_length(p_defs) > 40 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'At most 40 definitions per call';
  END IF;
  EXECUTE 'SELECT count(*) FROM (' || public.audience__select('TRUE') || ') q' INTO total USING p_tenant_id, p_environment;
  SELECT EXISTS (SELECT 1 FROM public.customer_metrics m
                 WHERE m.tenant_id = p_tenant_id AND m.environment = p_environment AND m.orders > 0) INTO has_metrics;

  FOR d IN SELECT * FROM jsonb_array_elements(p_defs) LOOP
    k := left(COALESCE(d ->> 'key', ''), 64);
    BEGIN
      pred := public.audience_compile(d -> 'definition', p_tenant_id, p_environment);
      cnt := public.audience__count(p_tenant_id, p_environment, pred);
      rev := NULL;
      IF has_metrics AND (cnt ->> 'count')::bigint > 0 THEN
        EXECUTE 'SELECT COALESCE(sum(m.revenue), 0) FROM public.customer_metrics m
                 WHERE m.tenant_id = $1 AND m.environment = $2 AND m.customer_id IN (' || public.audience__select(pred) || ')'
          INTO rev USING p_tenant_id, p_environment;
      END IF;
      items := items || jsonb_build_object('key', k, 'ok', TRUE, 'count', cnt -> 'count', 'exact', cnt -> 'exact', 'revenue', rev);
    EXCEPTION WHEN SQLSTATE 'P0001' THEN
      GET STACKED DIAGNOSTICS msg = MESSAGE_TEXT;
      items := items || jsonb_build_object('key', k, 'ok', FALSE, 'error', jsonb_build_object(
        'code', split_part(msg, ':', 1), 'message', trim(substr(msg, position(':' IN msg) + 1))));
    END;
  END LOOP;
  RETURN jsonb_build_object('total_profiles', total, 'has_metrics', has_metrics, 'items', items);
END $$;

-- Dismiss a card, mark it created (with the audience it became), or clear it (p_status NULL).
CREATE OR REPLACE FUNCTION public.audience_recommendation_set(
  p_tenant_id UUID, p_environment TEXT, p_recipe_key TEXT, p_status TEXT, p_audience_id UUID DEFAULT NULL)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.audience__check(p_tenant_id, p_environment);
  IF p_recipe_key IS NULL OR p_recipe_key !~ '^[a-z0-9_]{1,64}$' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid recommendation key';
  END IF;
  IF p_status IS NULL THEN
    DELETE FROM public.audience_recommendation_state s
    WHERE s.tenant_id = p_tenant_id AND s.environment = p_environment AND s.recipe_key = p_recipe_key;
    RETURN;
  END IF;
  IF p_status NOT IN ('dismissed', 'created') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Status must be dismissed or created';
  END IF;
  IF p_audience_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.audiences a WHERE a.id = p_audience_id AND a.tenant_id = p_tenant_id AND a.environment = p_environment) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'That audience is not in this workspace';
  END IF;
  INSERT INTO public.audience_recommendation_state AS s (tenant_id, environment, recipe_key, status, audience_id, updated_by, updated_at)
  VALUES (p_tenant_id, p_environment, p_recipe_key, p_status, p_audience_id, auth.uid(), now())
  ON CONFLICT (tenant_id, environment, recipe_key) DO UPDATE
    SET status = EXCLUDED.status, audience_id = EXCLUDED.audience_id, updated_by = EXCLUDED.updated_by, updated_at = now();
END $$;

DO $g$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.audience_recommend_stats(uuid, text, jsonb)',
    'public.audience_recommendation_set(uuid, text, text, text, uuid)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
END
$g$;

-- =============================================================================
-- ROLLBACK (run by hand if needed):
-- DROP FUNCTION IF EXISTS public.audience_recommendation_set(uuid, text, text, text, uuid);
-- DROP FUNCTION IF EXISTS public.audience_recommend_stats(uuid, text, jsonb);
-- DROP TABLE IF EXISTS public.audience_recommendation_state;
-- =============================================================================
