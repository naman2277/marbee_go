-- =============================================================================
-- 182 · Only campaign editors can change campaigns (SEC-27, second half; D-073)
--
-- Script 01 lets every member of a workspace, also view-only ones, create, edit and delete campaigns through the API.
-- After this script, creating, changing and deleting rows of journeys, journey_versions and journey_folders needs the
-- permission journeys.write in that workspace. Reading does not change. Sending and approving keep their own check
-- (journeys.publish). Edge functions use the service role and are not affected.
--
-- The rules are restrictive: they are added on top of the existing policies and can only take rights away. They have
-- their own names, so running 181 again does not remove them. Works with or without 181.
--
-- Run after 181. Re-runnable. No data changes.
-- Before running: Settings > Access: everybody who works on campaigns needs a role with "Edit journeys".
--
-- ROLLBACK:
--ROLLBACK DO $p$ DECLARE p RECORD; BEGIN
--ROLLBACK   FOR p IN SELECT tablename, policyname FROM pg_policies WHERE schemaname = 'public' AND policyname LIKE 'campaign\_edit\_%' LOOP
--ROLLBACK     EXECUTE format('DROP POLICY %I ON public.%I', p.policyname, p.tablename); END LOOP;
--ROLLBACK END $p$;
-- =============================================================================

DO $$
DECLARE p RECORD; t TEXT; v_may TEXT;
BEGIN
  FOR p IN SELECT tablename, policyname FROM pg_policies WHERE schemaname = 'public' AND policyname LIKE 'campaign\_edit\_%' LOOP
    EXECUTE format('DROP POLICY %I ON public.%I', p.policyname, p.tablename);
  END LOOP;

  FOREACH t IN ARRAY ARRAY['journeys', 'journey_versions', 'journey_folders'] LOOP
    -- A version belongs to the workspace of its journey.
    v_may := CASE WHEN t = 'journey_versions'
      THEN 'EXISTS (SELECT 1 FROM public.journeys j WHERE j.id = journey_id AND public.user_has_permission(j.tenant_id, ''journeys.write''))'
      ELSE 'public.user_has_permission(tenant_id, ''journeys.write'')' END;
    EXECUTE format('CREATE POLICY campaign_edit_insert ON public.%I AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (%s)', t, v_may);
    EXECUTE format('CREATE POLICY campaign_edit_update ON public.%I AS RESTRICTIVE FOR UPDATE TO authenticated USING (%s) WITH CHECK (%s)', t, v_may, v_may);
    EXECUTE format('CREATE POLICY campaign_edit_delete ON public.%I AS RESTRICTIVE FOR DELETE TO authenticated USING (%s)', t, v_may);
  END LOOP;
END $$;

-- Check (one row): edit_rules must be 9. members_who_lose_editing lists, per workspace, how many active members could
-- change campaigns until now and no longer can. Give them a role with "Edit journeys" if they should.
SELECT
  (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND policyname LIKE 'campaign\_edit\_%' AND permissive = 'RESTRICTIVE') AS edit_rules,
  (SELECT COALESCE(jsonb_object_agg(x.slug, x.n), '{}') FROM (
     SELECT t.slug, count(*) AS n
     FROM public.tenant_users tu JOIN public.tenants t ON t.id = tu.tenant_id JOIN public.roles r ON r.id = tu.role_id
     WHERE tu.status = 'active' AND r.slug <> 'tenant_admin' AND NOT EXISTS (
       SELECT 1 FROM public.role_permissions rp JOIN public.permissions pm ON pm.id = rp.permission_id
       WHERE rp.role_id = tu.role_id AND pm.slug = 'journeys.write')
     GROUP BY t.slug) x) AS members_who_lose_editing;
