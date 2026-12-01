-- =============================================================================
-- 99 · DBA audit 2026-11 fixes (docs/cpo/db/2026-11-dba-audit.md, D-027)
--   Part A — close SECURITY DEFINER functions to the public key   (DBA-01..03)
--   Part B — indexes for foreign keys and tenant filters            (DBA-08)
-- Originally drafted as 97/98; renumbered after main used 97/98 for Web Push broadcasts.
-- Runs after 01–98, so it also covers the definer functions 97/98 (broadcasts) created.
-- Tests: supabase/tests/sql/99_dba_function_grants.test.mjs, 99_dba_fk_tenant_indexes.test.mjs
-- =============================================================================

-- ============================== PART A ======================================

-- =============================================================================
-- Part A · close SECURITY DEFINER functions to the public key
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
-- Safe to re-run. Run after 01–98. Test: supabase/tests/sql/99_dba_function_grants.test.mjs
-- Rollback (copy-paste): see the ROLLBACK block at the end of Part A.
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
  RAISE NOTICE '99: anon EXECUTE removed from % SECURITY DEFINER functions', v_n;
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
      RAISE NOTICE '99: % not found — skipped', f;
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

-- ============================== PART B ======================================
-- =============================================================================
-- Part B · indexes for foreign keys and tenant filters
-- Finding DBA-08 in docs/cpo/db/2026-11-dba-audit.md.
--
-- Why: Postgres does not index the referencing side of a foreign key. Without one,
-- every DELETE/UPDATE of the parent row (customer deletion, workspace deletion, journey
-- version clean-up …) scans the whole child table, and joins on those columns are
-- sequential scans. Tables whose tenant_id is not the leading column of any index make
-- every RLS check (`tenant_id IN (SELECT user_tenant_ids())`) a full scan.
--
-- Scope: only the gaps that remain AFTER v2/54 (computed with
-- `node supabase/tests/sql/schema_lint.mjs --v2`), so nothing here duplicates v2/54.
-- Left out on purpose: created_by/published_by → auth.users (users are rarely deleted),
-- the unused decision-engine tables (DBA-12), *_v1_backup tables.
--
-- Additive only. An index is created only when no existing index already starts with
-- the same columns, so it is safe on a live database that has ad-hoc indexes, and safe
-- to re-run. A plain CREATE INDEX blocks writes on its table while it builds, so it is
-- only used on small tables (default: under 100,000 rows AND under 100 MB; override with
-- SET marbee.index_build_max_rows / marbee.index_build_max_bytes). For a bigger table the
-- index is NOT built here: a NOTICE prints the exact
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS … ;
-- statement to run on its own (SQL Editor, one statement per run — CONCURRENTLY cannot run
-- inside a transaction or DO block). Re-running 99 afterwards finds the index and skips it.
-- Rollback: DROP INDEX IF EXISTS public.<name>; for any index listed below (no data impact).
-- Test: supabase/tests/sql/99_dba_fk_tenant_indexes.test.mjs
-- =============================================================================

CREATE OR REPLACE FUNCTION public._dba_ensure_index(p_table text, p_cols text[])
RETURNS text
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_rel regclass := to_regclass('public.' || p_table);
  v_name text;
  v_collist text;
  v_keys int2[];
BEGIN
  IF v_rel IS NULL THEN RETURN NULL; END IF;
  -- (tenant_id, environment) on a table without environment → just tenant_id
  IF array_length(p_cols, 1) > 1 AND NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = v_rel
       AND a.attname = p_cols[array_length(p_cols, 1)] AND NOT a.attisdropped) THEN
    p_cols := p_cols[1:array_length(p_cols, 1) - 1];
  END IF;
  SELECT array_agg(a.attnum ORDER BY x.ord) INTO v_keys
  FROM unnest(p_cols) WITH ORDINALITY x(col, ord)
  JOIN pg_attribute a ON a.attrelid = v_rel AND a.attname = x.col AND NOT a.attisdropped;
  IF v_keys IS NULL OR array_length(v_keys, 1) <> array_length(p_cols, 1) THEN
    RAISE NOTICE '99: %.% — column missing, skipped', p_table, p_cols;
    RETURN NULL;
  END IF;
  -- Already covered by an index whose leading columns are exactly these?
  IF EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = v_rel
             AND (i.indkey::int2[])[0:array_length(v_keys, 1) - 1] = v_keys) THEN
    RETURN NULL;
  END IF;
  v_name := left('idx_' || p_table || '_' || array_to_string(p_cols, '_'), 63);
  v_collist := (SELECT string_agg(quote_ident(c), ', ') FROM unnest(p_cols) c);
  -- Big table: don't block its writes inside this transaction — hand over a concurrent build.
  IF (SELECT c.reltuples FROM pg_class c WHERE c.oid = v_rel)
       > coalesce(nullif(current_setting('marbee.index_build_max_rows', true), '')::float8, 100000)
     OR pg_total_relation_size(v_rel)
       > coalesce(nullif(current_setting('marbee.index_build_max_bytes', true), '')::bigint, 104857600) THEN
    RAISE NOTICE '99: % is large — index not built here. Run on its own: CREATE INDEX CONCURRENTLY IF NOT EXISTS % ON public.% (%);',
      p_table, quote_ident(v_name), quote_ident(p_table), v_collist;
    RETURN 'deferred:' || v_name;
  END IF;
  EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON public.%I (%s)', v_name, p_table, v_collist);
  RETURN v_name;
END;
$$;
REVOKE ALL ON FUNCTION public._dba_ensure_index(text, text[]) FROM PUBLIC;
DO $$ BEGIN EXECUTE 'REVOKE ALL ON FUNCTION public._dba_ensure_index(text, text[]) FROM anon, authenticated';
EXCEPTION WHEN undefined_object THEN NULL; END $$;

DO $$
DECLARE
  r record;
  v text;
  v_made text[] := '{}';
BEGIN
  FOR r IN SELECT * FROM (VALUES
    -- tenant filter (RLS) — (tenant_id, environment) where the table has environment
    ('autonomous_agent_tasks',          ARRAY['tenant_id','environment']),
    ('cohort_snapshots',                ARRAY['tenant_id','environment']),
    ('connector_test_logs',             ARRAY['tenant_id','environment']),
    ('data_quality_rules',              ARRAY['tenant_id','environment']),
    ('data_quality_runs',               ARRAY['tenant_id','environment']),
    ('journey_workflow_runs',           ARRAY['tenant_id','environment']),
    ('loyalty_tiers',                   ARRAY['tenant_id','environment']),
    ('mb_chatbot_captured_data',        ARRAY['tenant_id','environment']),
    ('mb_chatbot_cta_events',           ARRAY['tenant_id','environment']),
    ('mb_chatbot_ctas',                 ARRAY['tenant_id','environment']),
    ('mb_chatbot_data_processing_queue',ARRAY['tenant_id','environment']),
    ('mb_chatbot_field_mappings',       ARRAY['tenant_id','environment']),
    ('mb_chatbot_fields',               ARRAY['tenant_id','environment']),
    ('mb_chatbot_knowledge_sources',    ARRAY['tenant_id','environment']),
    ('mb_chatbot_sessions',             ARRAY['tenant_id','environment']),
    ('mb_chatbot_validation_failures',  ARRAY['tenant_id','environment']),
    ('mb_chatbot_versions',             ARRAY['tenant_id','environment']),
    ('quarantine_records',              ARRAY['tenant_id','environment']),
    ('real_time_triggers',              ARRAY['tenant_id','environment']),
    ('service_subscription_events',     ARRAY['tenant_id','environment']),
    ('service_subscriptions',           ARRAY['tenant_id','environment']),
    ('voice_agents',                    ARRAY['tenant_id','environment']),
    -- foreign keys (child side)
    ('connector_links',                 ARRAY['source_connector_id']),
    ('connector_links',                 ARRAY['target_connector_id']),
    ('coupon_codes',                    ARRAY['claimed_by_customer_id']),
    ('data_job_runs',                   ARRAY['version_id']),
    ('data_job_runs',                   ARRAY['resumed_from']),
    ('email_senders',                   ARRAY['domain_id']),
    ('exclusions',                      ARRAY['customer_id']),
    ('form_challenge_nonces',           ARRAY['form_id']),
    ('journey_instances',               ARRAY['version_id']),
    ('journey_workflow_runs',           ARRAY['version_id']),
    ('journeys',                        ARRAY['current_version_id']),
    ('loyalty_members',                 ARRAY['tier_id']),
    ('loyalty_offers',                  ARRAY['program_id']),
    ('mb_chatbot_captured_data',        ARRAY['field_id']),
    ('mb_chatbot_captured_data',        ARRAY['source_message_id']),
    ('mb_chatbot_conversations',        ARRAY['chatbot_version_id']),
    ('mb_chatbot_cta_events',           ARRAY['cta_id']),
    ('mb_chatbot_sessions',             ARRAY['conversation_id']),
    ('mb_chatbot_validation_failures',  ARRAY['conversation_id']),
    ('mb_chatbots',                     ARRAY['llm_provider_id']),
    ('mb_chatbots',                     ARRAY['published_version_id']),
    ('mb_chatbots',                     ARRAY['target_schema_id']),
    ('offer_decision_log',              ARRAY['policy_id']),
    ('offer_decision_log',              ARRAY['winner_offer_id']),
    ('offer_decision_policies',         ARRAY['fallback_offer_id']),
    ('offer_policy_links',              ARRAY['offer_id']),
    ('quarantine_records',              ARRAY['run_id']),
    ('schema_fields',                   ARRAY['references_schema_id']),
    ('service_subscription_events',     ARRAY['subscription_id']),
    ('tenant_invites',                  ARRAY['role_id']),
    ('tenant_users',                    ARRAY['role_id']),
    ('web_analytics_sessions',          ARRAY['customer_id']),
    ('web_push_outbox',                 ARRAY['customer_id']),
    ('web_push_outbox',                 ARRAY['subscriber_id'])
  ) AS t(tbl, cols)
  LOOP
    v := public._dba_ensure_index(r.tbl, r.cols);
    IF v IS NOT NULL THEN v_made := v_made || v; END IF;
  END LOOP;
  RAISE NOTICE '99: created or deferred % index(es): %', coalesce(array_length(v_made, 1), 0), v_made;
END $$;

DROP FUNCTION public._dba_ensure_index(text, text[]);
