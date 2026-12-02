-- =============================================================================
-- 100 · Two older bugs found by the DBA-audit smoke test on dev (2026-12-02)
--
-- 1. Forms that save into customers and map a field to `customers.name` can't submit:
--    sql/21 dropped that column (first_name / last_name replaced it), but the demo
--    "Contact Us" forms seeded by sql/13 (and any form copied from them) still map
--    `name -> name`. form-submit then fails with "Could not find the 'name' column of
--    'customers'". Fix: point those mappings at `first_name`. If a form already maps
--    something to first_name, the stale `name` entry is dropped instead.
--    Only forms whose storage target is `customer` (the same rule form-submit uses),
--    and only while customers.name really doesn't exist.
--    Rollback: none needed. The old mapping pointed at a column that no longer exists,
--    so it never worked; the NOTICE lists every form changed.
--
-- 2. rtm_usage_summary() (sql/51) always errored with "structure of query does not
--    match function result type": SUM() of a bigint column returns numeric, while the
--    function promises bigint, so the Real-Time Messaging overview totals stayed at 0.
--    Fix: same function, same signature and grants, with ::bigint casts.
--    supersedes 51 (body copied from 51:429-447; only the casts changed).
--    Rollback: re-run the CREATE OR REPLACE block from 51 (restores the broken version).
--
-- Safe to re-run. Test: supabase/tests/sql/100_fix_form_name_mapping_and_rtm_usage.test.mjs
-- =============================================================================

-- 1. Form field mappings: customers.name -> customers.first_name --------------------
DO $$
DECLARE
  v_ids uuid[];
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'customers' AND column_name = 'name') THEN
    RAISE NOTICE '100: customers.name exists here — form mappings left alone';
    RETURN;
  END IF;

  WITH target AS (
    SELECT f.id, f.schema_mapping
    FROM public.forms f
    WHERE jsonb_typeof(f.schema_mapping -> 'field_mappings') = 'array'
      -- same rule as form-submit getStorageTarget()
      AND coalesce(
            nullif(f.schema_mapping ->> 'storage_target', ''),
            CASE WHEN nullif(f.schema_mapping ->> 'target_schema_slug', '') IS NOT NULL THEN 'schema' END,
            'customer') = 'customer'
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(f.schema_mapping -> 'field_mappings') m
                  WHERE m ->> 'schema_field' = 'name')
  ), fixed AS (
    SELECT t.id,
           jsonb_set(t.schema_mapping, '{field_mappings}', coalesce((
             SELECT jsonb_agg(CASE WHEN e.m ->> 'schema_field' = 'name'
                                   THEN jsonb_set(e.m, '{schema_field}', '"first_name"')
                                   ELSE e.m END ORDER BY e.o)
             FROM jsonb_array_elements(t.schema_mapping -> 'field_mappings') WITH ORDINALITY e(m, o)
             WHERE NOT (e.m ->> 'schema_field' = 'name'
                        AND EXISTS (SELECT 1 FROM jsonb_array_elements(t.schema_mapping -> 'field_mappings') x
                                    WHERE x ->> 'schema_field' = 'first_name'))
           ), '[]'::jsonb)) AS mapping
    FROM target t
  ), upd AS (
    UPDATE public.forms f
    SET schema_mapping = fixed.mapping, updated_at = now()
    FROM fixed
    WHERE f.id = fixed.id
    RETURNING f.id
  )
  SELECT array_agg(id) INTO v_ids FROM upd;

  RAISE NOTICE '100: % form mapping(s) changed name -> first_name: %', coalesce(array_length(v_ids, 1), 0), v_ids;
END $$;

-- 2. rtm_usage_summary: bigint totals ----------------------------------------------
CREATE OR REPLACE FUNCTION public.rtm_usage_summary(p_tenant_id UUID, p_environment TEXT, p_days INT DEFAULT 7)
RETURNS TABLE (day DATE, accepted BIGINT, sent BIGINT, delivered BIGINT, failed BIGINT, suppressed BIGINT, credits BIGINT)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  PERFORM public.require_permission(p_tenant_id, 'journeys.read');
  RETURN QUERY
  SELECT g.day::DATE,
         COALESCE(sum(u.accepted), 0)::BIGINT, COALESCE(sum(u.sent), 0)::BIGINT, COALESCE(sum(u.delivered), 0)::BIGINT,
         COALESCE(sum(u.failed), 0)::BIGINT, COALESCE(sum(u.suppressed), 0)::BIGINT, COALESCE(sum(u.credits), 0)::BIGINT
  FROM generate_series(CURRENT_DATE - (LEAST(GREATEST(p_days,1),90) - 1), CURRENT_DATE, INTERVAL '1 day') g(day)
  LEFT JOIN public.rtm_usage_daily u
    ON u.day = g.day::DATE
   AND u.tenant_id = p_tenant_id
   AND u.environment = COALESCE(NULLIF(p_environment, ''), 'production')
  GROUP BY g.day
  ORDER BY g.day;
END;
$$;
-- Same grants as 51 + 99 (CREATE OR REPLACE keeps them; restated per 12-database-standards §5.4).
REVOKE ALL ON FUNCTION public.rtm_usage_summary(UUID, TEXT, INT) FROM PUBLIC;
DO $$ BEGIN EXECUTE 'REVOKE ALL ON FUNCTION public.rtm_usage_summary(UUID, TEXT, INT) FROM anon';
EXCEPTION WHEN undefined_object THEN NULL; END $$;
GRANT EXECUTE ON FUNCTION public.rtm_usage_summary(UUID, TEXT, INT) TO authenticated, service_role;
