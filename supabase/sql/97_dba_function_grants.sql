-- =============================================================================
-- 97 · DBA audit 2026-11 — close SECURITY DEFINER functions to the public key
-- Findings DBA-01, DBA-02, DBA-03, DBA-04 in docs/cpo/db/2026-11-dba-audit.md.
--
-- Why: on Supabase every function created in `public` is EXECUTE-able by `anon` and
-- `authenticated` through the platform's default privileges, not only through PUBLIC.
-- Older scripts (38, 40, 51, 61, 63, 73, 79, 81 …) ran `GRANT … TO service_role` or
-- `REVOKE … FROM PUBLIC` and stopped there, so their "service-only" functions are
-- callable by anyone holding the public anon key via /rest/v1/rpc. The worst two
-- (link_active_tenant_user / link_provisioned_tenant_user) let an anonymous caller add
-- any user to any workspace with any of that workspace's roles.
--
-- What this does (no table data is read or changed):
--   1. Every SECURITY DEFINER function in public (except trigger functions and a short
--      allow-list the public pages and RLS policies need) stops being callable by
--      anon. Signed-in access is kept exactly where it already existed.
--   2. Functions only the server uses become service_role-only.
--   3. Five SECURITY DEFINER functions get a pinned search_path.
--   4. The anonymous direct-insert path into form_submissions (sql/14) is closed:
--      published forms go through the form-submit edge function (captcha, rate limit,
--      field encryption); the policy also let any caller file a row under another
--      workspace's tenant_id.
--
-- Safe to re-run. Run after 01–96. Test: supabase/tests/sql/97_dba_function_grants.test.mjs
-- Rollback (copy-paste): see the ROLLBACK block at the end of this file.
-- =============================================================================

-- 1. Default-deny anon on SECURITY DEFINER functions --------------------------------
--    Allow-list = what anonymous callers legitimately need:
--      * RLS helpers: policies on forms / landing_pages are evaluated for anon too
--        (policies are OR'ed), so revoking these would break public form/page reads.
--      * get_invite_by_token: the invite page is opened before the person signs in.
DO $$
DECLARE
  r record;
  v_keep text[] := ARRAY[
    'user_tenant_ids', 'user_has_permission', 'user_has_tenant_access', 'user_is_tenant_admin',
    'current_tenant_id', 'current_environment', 'current_user_role', 'get_invite_by_token'];
  v_n int := 0;
BEGIN
  FOR r IN
    SELECT p.oid, p.oid::regprocedure::text AS sig
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prosecdef AND p.prokind = 'f'
      AND p.prorettype <> 'trigger'::regtype
      AND p.proname <> ALL (v_keep)
  LOOP
    -- Keep (make explicit) any signed-in / server access that exists today, so removing
    -- the PUBLIC grant never takes access away from authenticated or service_role.
    IF has_function_privilege('authenticated', r.oid, 'EXECUTE') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', r.sig);
    END IF;
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', r.sig);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon', r.sig);
    v_n := v_n + 1;
  END LOOP;
  RAISE NOTICE '97: anon EXECUTE removed from % SECURITY DEFINER functions', v_n;
END $$;

-- 2. Server-only functions: no anon, no authenticated --------------------------------
--    Callers verified 2026-11-27: edge functions with the service-role client
--    (create-tenant-user, platform-admin, email-domains, reset-tenant-user-password,
--    rtm-ingest, _shared/rtm-process), pg_cron (runs as postgres), or other SECURITY
--    DEFINER functions / triggers (run as the owner). No browser code calls them.
DO $$
DECLARE
  f text;
  v_server_only text[] := ARRAY[
    'public.link_active_tenant_user(uuid,uuid,text,text,uuid,uuid)',            -- 40: adds a member as active
    'public.link_provisioned_tenant_user(uuid,uuid,text,text,uuid,uuid,text)',  -- 38/39: adds an invited member
    'public.user_has_permission_as(uuid,uuid,text)',                             -- 38/91: permission oracle for ANY user
    'public.rtm_bump_usage(uuid,text,uuid,text,text,bigint)',                    -- 51: writes any tenant''s usage
    'public.execute_chatbot_schema_mapping(uuid,uuid,uuid,text)',                -- 79: writes into a tenant''s schema table
    'public.process_chatbot_data_queue(integer)',                                -- 79: drains every tenant''s queue
    'public.enqueue_due_pipeline_runs()',                                        -- 61/91: cron
    'public.sweep_queued_pipeline_runs()',                                       -- 61/91: cron, calls pg_net
    'public.resume_waiting_pipeline_runs()',                                     -- 73/91: cron, calls pg_net
    'public.email_domains_recheck_tick()',                                       -- 81: cron, calls pg_net
    'public.email_sendable_domain(uuid,text)',                                   -- 81: send worker
    'public.prune_form_security_state()',                                        -- 63: cron
    'public.touch_variable_usage(uuid,text,text)'                                -- 62: no caller today
  ];
BEGIN
  FOREACH f IN ARRAY v_server_only LOOP
    IF to_regprocedure(f) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
    ELSE
      RAISE NOTICE '97: % not found — skipped', f;
    END IF;
  END LOOP;
END $$;

-- 3. Pin search_path on SECURITY DEFINER functions that lack it ----------------------
--    (a definer function with the caller's search_path can be tricked into resolving
--    an attacker-created object first). Same path Supabase sessions use by default.
DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.chatbot_process_captured_data(uuid)',
    'public.collect_web_analytics_batch(text,text,jsonb)',
    'public.execute_chatbot_schema_mapping(uuid,uuid,uuid,text)',
    'public.process_chatbot_data_queue(integer)',
    'public.trg_fn_chatbot_schema_mapping_on_complete()'
  ] LOOP
    IF to_regprocedure(f) IS NOT NULL THEN
      EXECUTE format('ALTER FUNCTION %s SET search_path = public, extensions', f);
    END IF;
  END LOOP;
END $$;

-- 4. form_submissions: no anonymous direct insert -------------------------------------
REVOKE INSERT ON public.form_submissions FROM anon;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'form_submissions'
             AND policyname = 'form_submissions_public_insert') THEN
    -- Scoped to anon (which now has no INSERT grant) so it no longer lets signed-in users
    -- of one workspace file rows under another workspace's tenant_id. Kept, not dropped,
    -- so rollback is one ALTER.
    ALTER POLICY "form_submissions_public_insert" ON public.form_submissions TO anon;
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- ROLLBACK (only if something that worked before 97 breaks; re-opens the holes):
--   ALTER POLICY "form_submissions_public_insert" ON public.form_submissions TO public;
--   GRANT INSERT ON public.form_submissions TO anon;
--   GRANT EXECUTE ON FUNCTION public.<name>(<args>) TO anon, authenticated;  -- per function
-- The search_path pins need no rollback (they match the session default).
-- -----------------------------------------------------------------------------
