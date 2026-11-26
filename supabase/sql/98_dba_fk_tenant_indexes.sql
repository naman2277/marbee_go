-- =============================================================================
-- 98 · DBA audit 2026-11 — indexes for foreign keys and tenant filters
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
-- to re-run. Tables are small today (dev dummy data) so plain CREATE INDEX is fine;
-- on a big production table run the printed statement with CONCURRENTLY instead.
-- Rollback: DROP INDEX IF EXISTS public.<name>; for any index listed below (no data impact).
-- Test: supabase/tests/sql/98_dba_fk_tenant_indexes.test.mjs
-- =============================================================================

CREATE OR REPLACE FUNCTION public._dba_ensure_index(p_table text, p_cols text[])
RETURNS text
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_rel regclass := to_regclass('public.' || p_table);
  v_name text;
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
    RAISE NOTICE '98: %.% — column missing, skipped', p_table, p_cols;
    RETURN NULL;
  END IF;
  -- Already covered by an index whose leading columns are exactly these?
  IF EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = v_rel
             AND (i.indkey::int2[])[0:array_length(v_keys, 1) - 1] = v_keys) THEN
    RETURN NULL;
  END IF;
  v_name := left('idx_' || p_table || '_' || array_to_string(p_cols, '_'), 63);
  EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON public.%I (%s)', v_name, p_table,
                 (SELECT string_agg(quote_ident(c), ', ') FROM unnest(p_cols) c));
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
  RAISE NOTICE '98: created % index(es): %', coalesce(array_length(v_made, 1), 0), v_made;
END $$;

DROP FUNCTION public._dba_ensure_index(text, text[]);
