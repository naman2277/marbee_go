-- =============================================================================
-- P01 · PROPOSED (needs founder verdict) — drop 5 redundant indexes   [DBA-09]
-- Each one repeats the columns of a UNIQUE constraint on the same table, so every
-- insert/update pays for two identical B-trees and the planner never needs the second.
--   idx_schema_versions_schema      (08:39)  = schema_versions_schema_id_version_number_key
--   idx_tenant_invites_token        (37:154) = tenant_invites_token_key
--   idx_data_job_versions_job       (60:120) = data_job_versions_job_id_version_number_key
--   idx_global_variables_name       (62:43)  = global_variables_tenant_id_environment_name_key
--   idx_mb_chatbot_versions_bot     (75:128) = mb_chatbot_versions_chatbot_id_version_number_key
-- (The DESC on version_number does not matter: a B-tree is read backwards for ORDER BY … DESC.)
-- Guard: each DROP runs only if the covering UNIQUE index still exists.
-- Rollback: re-run the CREATE INDEX line from the script named above (no data impact).
-- Test: supabase/tests/sql/P01_drop_redundant_indexes.test.mjs
-- =============================================================================
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('idx_schema_versions_schema',  'schema_versions_schema_id_version_number_key'),
    ('idx_tenant_invites_token',    'tenant_invites_token_key'),
    ('idx_data_job_versions_job',   'data_job_versions_job_id_version_number_key'),
    ('idx_global_variables_name',   'global_variables_tenant_id_environment_name_key'),
    ('idx_mb_chatbot_versions_bot', 'mb_chatbot_versions_chatbot_id_version_number_key')
  ) AS t(redundant, keeper)
  LOOP
    IF to_regclass('public.' || r.keeper) IS NOT NULL THEN
      EXECUTE format('DROP INDEX IF EXISTS public.%I', r.redundant);
    ELSE
      RAISE NOTICE 'P01: keeper % missing — % kept', r.keeper, r.redundant;
    END IF;
  END LOOP;
END $$;
