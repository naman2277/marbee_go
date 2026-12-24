-- =============================================================================
-- 230 · Only template editors can change templates (D-100)
--
-- Script 33 lets every member of a workspace, also view-only ones, create, edit and delete content templates through
-- the API. After this script, creating, changing and deleting a template needs the permission content.manage ("Manage
-- content") in that workspace. Workspace admins and marketing managers have it. Reading does not change, so everybody
-- can still open templates and use them in a campaign, broadcast or journey.
--
-- The rules are restrictive: they are added on top of the existing policy and can only take rights away. Edge functions
-- use the service role and are not affected. The app works before and after this script.
--
-- Run after 33 and 37. Re-runnable. No data changes.
-- Before running: Settings > Access: everybody who edits templates needs a role with "Manage content".
--
-- ROLLBACK:
--ROLLBACK DROP POLICY IF EXISTS template_edit_insert ON public.content_templates;
--ROLLBACK DROP POLICY IF EXISTS template_edit_update ON public.content_templates;
--ROLLBACK DROP POLICY IF EXISTS template_edit_delete ON public.content_templates;
-- =============================================================================

DROP POLICY IF EXISTS template_edit_insert ON public.content_templates;
DROP POLICY IF EXISTS template_edit_update ON public.content_templates;
DROP POLICY IF EXISTS template_edit_delete ON public.content_templates;

CREATE POLICY template_edit_insert ON public.content_templates AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (public.user_has_permission(tenant_id, 'content.manage'));
CREATE POLICY template_edit_update ON public.content_templates AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (public.user_has_permission(tenant_id, 'content.manage')) WITH CHECK (public.user_has_permission(tenant_id, 'content.manage'));
CREATE POLICY template_edit_delete ON public.content_templates AS RESTRICTIVE FOR DELETE TO authenticated
  USING (public.user_has_permission(tenant_id, 'content.manage'));

-- Check (one row): edit_rules must be 3. members_who_lose_editing lists, per workspace, how many active members could
-- change templates until now and no longer can. Give them a role with "Manage content" if they should.
SELECT
  (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'content_templates'
     AND policyname LIKE 'template\_edit\_%' AND permissive = 'RESTRICTIVE') AS edit_rules,
  (SELECT COALESCE(jsonb_object_agg(x.slug, x.n), '{}') FROM (
     SELECT t.slug, count(*) AS n
     FROM public.tenant_users tu JOIN public.tenants t ON t.id = tu.tenant_id JOIN public.roles r ON r.id = tu.role_id
     WHERE tu.status = 'active' AND r.slug <> 'tenant_admin' AND NOT EXISTS (
       SELECT 1 FROM public.role_permissions rp JOIN public.permissions pm ON pm.id = rp.permission_id
       WHERE rp.role_id = tu.role_id AND pm.slug = 'content.manage')
     GROUP BY t.slug) x) AS members_who_lose_editing;
