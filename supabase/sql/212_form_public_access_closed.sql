-- =============================================================================
-- 212 — Closes the old public doors to forms and responses (D-091). Run LAST: after 211, the new form-submit function
-- and the new app. Before that, public form pages of the old app would stop working.
-- =============================================================================
-- Before: anybody with the public key could list every published form of every workspace with all its settings, and add
-- rows to form_submissions without any check. Now visitors reach a form only through the form-submit function.
-- Also: changing forms needs "Manage content"; reading responses needs "View customer data"; nobody adds or changes a
-- response directly (the app deletes through form_responses_delete).
-- Re-runnable. Run it again if 14, 58 (v2) or 01 is ever run again.
-- Rollback (opens the doors again):
--ROLLBACK CREATE POLICY "forms_public_read" ON public.forms FOR SELECT TO anon USING (status = 'published');
--ROLLBACK CREATE POLICY "form_submissions_public_insert" ON public.form_submissions FOR INSERT TO anon WITH CHECK (form_id IN (SELECT id FROM public.forms WHERE status = 'published'));
--ROLLBACK GRANT SELECT ON public.forms TO anon; GRANT INSERT ON public.form_submissions TO anon;
--ROLLBACK DROP POLICY IF EXISTS forms_member_read ON public.forms; DROP POLICY IF EXISTS forms_editor_insert ON public.forms; DROP POLICY IF EXISTS forms_editor_update ON public.forms; DROP POLICY IF EXISTS forms_editor_delete ON public.forms; DROP POLICY IF EXISTS form_submissions_member_read ON public.form_submissions;
--ROLLBACK CREATE POLICY "forms_tenant_access" ON public.forms FOR ALL USING (tenant_id IN (SELECT public.user_tenant_ids()));
--ROLLBACK CREATE POLICY "form_submissions_tenant_access" ON public.form_submissions FOR ALL USING (tenant_id IN (SELECT public.user_tenant_ids()));
--ROLLBACK GRANT ALL ON public.forms, public.form_submissions TO authenticated;
-- =============================================================================

DO $$ DECLARE r RECORD; BEGIN
  -- Every older policy, whatever it was called.
  FOR r IN SELECT policyname, tablename FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('forms', 'form_submissions') LOOP
    EXECUTE format('DROP POLICY %I ON public.%I', r.policyname, r.tablename);
  END LOOP;
END $$;

ALTER TABLE public.forms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.form_submissions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.forms, public.form_submissions FROM anon;
REVOKE ALL ON public.form_submissions FROM authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.forms TO authenticated;
GRANT SELECT ON public.form_submissions TO authenticated;

CREATE POLICY forms_member_read ON public.forms FOR SELECT TO authenticated USING (tenant_id IN (SELECT public.user_tenant_ids()));
CREATE POLICY forms_editor_insert ON public.forms FOR INSERT TO authenticated WITH CHECK (public.user_has_permission(tenant_id, 'content.manage'));
CREATE POLICY forms_editor_update ON public.forms FOR UPDATE TO authenticated USING (public.user_has_permission(tenant_id, 'content.manage')) WITH CHECK (public.user_has_permission(tenant_id, 'content.manage'));
CREATE POLICY forms_editor_delete ON public.forms FOR DELETE TO authenticated USING (public.user_has_permission(tenant_id, 'content.manage'));
CREATE POLICY form_submissions_member_read ON public.form_submissions FOR SELECT TO authenticated USING (public.user_has_permission(tenant_id, 'customers.read'));

-- Check: both must be false.
SELECT has_table_privilege('anon', 'public.forms', 'SELECT') AS visitors_can_list_forms, has_table_privilege('anon', 'public.form_submissions', 'INSERT') AS visitors_can_add_rows;
