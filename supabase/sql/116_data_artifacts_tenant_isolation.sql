-- 116_data_artifacts_tenant_isolation.sql
-- SECURITY FIX (D-037). Run after 115. Safe to run more than once.
--
-- Problem (verified in 60_pipeline_execution_model.sql §9): the private bucket `data-artifacts` had
--   • a SELECT policy that let ANY signed-in user read EVERY object in the bucket (only the bucket id was checked), and
--   • INSERT / UPDATE policies that let any signed-in user write ANY object in it.
-- The bucket holds run previews, exports, pause states (`<tenant>/<run>/pause-state.json`, read back by the worker
-- when a paused run resumes, so a planted file would change what a resumed run sends) and, from D-037, step samples
-- (`<tenant>/samples/<job>/<step>.json`). Every object path starts with the tenant id.
--
-- Fix:
--   • reading is limited to objects whose first folder is one of the caller's tenants;
--   • the browser never writes to this bucket (only edge functions with the service role do, and the service role
--     ignores RLS), so the INSERT / UPDATE policies for signed-in users are removed.
--
-- Rollback: re-create the three old policies from 60_pipeline_execution_model.sql §9 (not recommended: that re-opens the hole).

DROP POLICY IF EXISTS "data_artifacts_tenant_read"   ON storage.objects;
DROP POLICY IF EXISTS "data_artifacts_tenant_insert" ON storage.objects;
DROP POLICY IF EXISTS "data_artifacts_tenant_update" ON storage.objects;

CREATE POLICY "data_artifacts_tenant_read" ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'data-artifacts'
    AND (storage.foldername(name))[1] IN (SELECT t::text FROM public.user_tenant_ids() AS t)
  );

-- Check (run as the founder in the SQL editor afterwards):
--   SELECT policyname, cmd FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname LIKE 'data_artifacts%';
--   -- expect exactly one row: data_artifacts_tenant_read | SELECT
