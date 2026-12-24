-- =============================================================================
-- 231 · Suppression rules chosen on a template (D-101)
--
-- A template can name suppression rules (Subscriptions > Suppression rules) in settings.suppression.rule_ids. Every
-- campaign and Web Push broadcast that uses the template leaves out the people those rules match, also when the rule is
-- switched off for the workspace and also while the workspace is on "Recording only". A template can only leave out
-- more people: opt-outs, the exclusion list and the workspace's own rules keep working exactly as before.
--
-- A campaign that uses a template also reaches one phone number or email address once per delivery, when two profiles
-- share it. (One person is already in a delivery only once.)
--
-- There is still ONE eligibility check (D-056). This script does not copy it: it adds a line to three functions that
-- already run on this project (scripts 151 and 176) and stops, changing nothing, if one of them is not as expected.
-- Templates without chosen rules behave as before. No table or data changes. No function deploy.
--
-- Run after 151, 176 and 230. Re-runnable. If 151, 173, 174 or 176 is ever run again, run this again after it.
--
-- ROLLBACK (switches it off; the added lines then do nothing):
--ROLLBACK CREATE OR REPLACE FUNCTION public.template_rules_hit(p_tenant_id UUID, p_environment TEXT, p_channel TEXT, p_template_id TEXT, p_customer_ids UUID[]) RETURNS TABLE (customer_id UUID, rule_name TEXT) LANGUAGE sql STABLE SET search_path = public, pg_temp AS 'SELECT NULL::uuid, NULL::text WHERE FALSE';
--ROLLBACK DROP FUNCTION IF EXISTS public.template_rules_ready();
--ROLLBACK CREATE OR REPLACE FUNCTION public.campaign_delivery_template_rules(p_delivery_id UUID, p_counts JSONB) RETURNS JSONB LANGUAGE sql SET search_path = public, pg_temp AS 'SELECT p_counts';
-- =============================================================================
BEGIN;

-- The rules a template names; an empty list for no template, a bad id, or another workspace's template.
CREATE OR REPLACE FUNCTION public.template_rule_ids(p_tenant_id UUID, p_environment TEXT, p_template_id TEXT)
RETURNS TEXT[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE((
    SELECT array_agg(r.id::text) FROM public.content_templates t
    JOIN public.suppression_rules r ON r.tenant_id = t.tenant_id AND r.environment = t.environment
    WHERE t.id::text = lower(p_template_id) AND t.tenant_id = p_tenant_id AND t.environment = p_environment
      AND CASE WHEN jsonb_typeof(t.settings #> '{suppression,rule_ids}') = 'array' THEN t.settings #> '{suppression,rule_ids}' ? r.id::text ELSE FALSE END), '{}')
$$;

-- Who the template's rules leave out, with the name of the first rule that matches.
CREATE OR REPLACE FUNCTION public.template_rules_hit(p_tenant_id UUID, p_environment TEXT, p_channel TEXT, p_template_id TEXT, p_customer_ids UUID[])
RETURNS TABLE (customer_id UUID, rule_name TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_ids TEXT[] := public.template_rule_ids(p_tenant_id, p_environment, p_template_id);
BEGIN
  IF cardinality(v_ids) = 0 OR COALESCE(cardinality(p_customer_ids), 0) = 0 THEN RETURN; END IF;
  -- Read by eligibility_check_internal: only these rules are looked at, whatever else applies to the person.
  PERFORM set_config('marbee.template_rules', array_to_string(v_ids, ','), TRUE);
  RETURN QUERY SELECT e.customer_id, e.detail
    FROM public.eligibility_check_internal(p_tenant_id, p_environment, p_channel, 'marketing', NULL, p_customer_ids, NULL) e
   WHERE e.layer = 'rule';
  PERFORM set_config('marbee.template_rules', '', TRUE);
END $$;

-- The last step of preparing a delivery: the template's rules, then one message per address. Returns the new counts.
CREATE OR REPLACE FUNCTION public.campaign_delivery_template_rules(p_delivery_id UUID, p_counts JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_d RECORD; v_template TEXT; n_rules INT; n_same INT := 0; n_targeted INT; n_excluded INT;
BEGIN
  SELECT d.tenant_id, d.environment, d.stats,
         CASE WHEN d.channel IN ('email', 'sms', 'whatsapp', 'rcs', 'web_push') THEN d.channel ELSE 'web_push' END AS channel
    INTO v_d FROM public.deliveries d WHERE d.id = p_delivery_id;
  v_template := v_d.stats ->> 'template_id';
  IF v_template IS NULL THEN RETURN p_counts; END IF;

  UPDATE public.customer_delivery_log l
     SET status = 'excluded', reason_code = 'rule', reason = 'Suppression rule', rule = left(h.rule_name, 200), updated_at = now()
    FROM public.template_rules_hit(v_d.tenant_id, v_d.environment, v_d.channel, v_template,
           ARRAY(SELECT DISTINCT x.customer_id FROM public.customer_delivery_log x
                  WHERE x.delivery_id = p_delivery_id AND x.status = 'pending' AND x.customer_id IS NOT NULL)) h
   WHERE l.delivery_id = p_delivery_id AND l.status = 'pending' AND l.customer_id = h.customer_id;
  GET DIAGNOSTICS n_rules = ROW_COUNT;

  IF v_d.channel <> 'web_push' THEN
    UPDATE public.customer_delivery_log l
       SET status = 'excluded', reason_code = 'other', reason = 'Same address already in this delivery', rule = 'One message per address', updated_at = now()
      FROM (SELECT x.id, row_number() OVER (PARTITION BY a.address ORDER BY c.created_at, c.id) AS nth
              FROM public.customer_delivery_log x JOIN public.customers c ON c.id = x.customer_id
             CROSS JOIN LATERAL (SELECT CASE WHEN v_d.channel = 'email' THEN public.pref__norm('email', c.email) ELSE public.pref__norm('phone', c.mobile) END AS address) a
             WHERE x.delivery_id = p_delivery_id AND x.status = 'pending' AND a.address IS NOT NULL) d
     WHERE l.delivery_id = p_delivery_id AND l.id = d.id AND d.nth > 1;
    GET DIAGNOSTICS n_same = ROW_COUNT;
  END IF;
  IF n_rules + n_same = 0 THEN RETURN p_counts; END IF;

  SELECT count(*), count(*) FILTER (WHERE status = 'excluded') INTO n_targeted, n_excluded
    FROM public.customer_delivery_log WHERE delivery_id = p_delivery_id;
  UPDATE public.deliveries SET stats = COALESCE(stats, '{}') || jsonb_build_object('targeted', n_targeted, 'excluded', n_excluded,
         'targetable', n_targeted - n_excluded, 'template_rules_excluded', n_rules + n_same) WHERE id = p_delivery_id;
  RETURN COALESCE(p_counts, '{}') || jsonb_build_object('targeted', n_targeted, 'excluded', n_excluded, 'targetable', n_targeted - n_excluded);
END $$;

-- Adds a line to a function that is already installed. Stops the whole script when the expected line is not there exactly once.
DO $patch$
DECLARE p RECORD; v_def TEXT; v_n INT;
BEGIN
  FOR p IN SELECT * FROM (VALUES
    ('public.eligibility_check_internal(uuid,text,text,text,uuid,uuid[],timestamptz)',
     '  FOR r IN SELECT * FROM public.suppression_rules q',
     '  -- 231: asked for a template''s own rules: earlier reasons do not hide them.' || E'\n' ||
     '  IF COALESCE(current_setting(''marbee.template_rules'', TRUE), '''') <> '''' THEN UPDATE elig_tmp SET reason = NULL, layer = NULL WHERE TRUE; END IF;' || E'\n' ||
     '  FOR r IN SELECT * FROM public.suppression_rules q', 'marbee.template_rules'),
    ('public.eligibility_check_internal(uuid,text,text,text,uuid,uuid[],timestamptz)',
     'AND q.environment = p_environment AND q.enabled',
     'AND q.environment = p_environment AND CASE WHEN COALESCE(current_setting(''marbee.template_rules'', TRUE), '''') = '''' THEN q.enabled ELSE q.id::text = ANY (string_to_array(current_setting(''marbee.template_rules''), '','')) END',
     'ELSE q.id::text = ANY'),
    ('public.campaign_delivery_suppress(uuid)',
     '  RETURN r || jsonb_build_object(''eligibility_mode'', v_mode, ''shadow_would_exclude'', n_shadow);',
     '  r := public.campaign_delivery_template_rules(p_delivery_id, r);  -- 231' || E'\n' ||
     '  RETURN r || jsonb_build_object(''eligibility_mode'', v_mode, ''shadow_would_exclude'', n_shadow);',
     'campaign_delivery_template_rules'),
    ('public.web_push_fill_broadcast_targets(uuid,text,jsonb,uuid[])',
     '  SELECT count(*) INTO n FROM pg_temp._wp_targets;',
     '  -- 231: the suppression rules of the template the message was started from; counted last in "removed".' || E'\n' ||
     '  IF f ? ''template_id'' THEN' || E'\n' ||
     '    DELETE FROM pg_temp._wp_targets t USING public.template_rules_hit(p_tenant_id, p_environment, ''web_push'', f->>''template_id'',' || E'\n' ||
     '      ARRAY(SELECT DISTINCT x.customer_id FROM pg_temp._wp_targets x WHERE x.customer_id IS NOT NULL AND NOT x.excluded)) h WHERE h.customer_id = t.customer_id;' || E'\n' ||
     '    GET DIAGNOSTICS n = ROW_COUNT;' || E'\n' ||
     '    INSERT INTO pg_temp._wp_bc_removed (i, n) VALUES (1000, n);' || E'\n' ||
     '  END IF;' || E'\n' ||
     '  SELECT count(*) INTO n FROM pg_temp._wp_targets;', 'template_rules_hit')
  ) AS v(fn, old_line, new_lines, mark) LOOP
    IF to_regprocedure(p.fn) IS NULL THEN RAISE EXCEPTION '% is missing: run scripts 151 and 176 first. Nothing was changed.', p.fn; END IF;
    v_def := pg_get_functiondef(to_regprocedure(p.fn));
    CONTINUE WHEN position(p.mark IN v_def) > 0;  -- already added
    v_n := (length(v_def) - length(replace(v_def, p.old_line, ''))) / length(p.old_line);
    IF v_n <> 1 THEN RAISE EXCEPTION '% is not the expected version (% matches). Nothing was changed.', p.fn, v_n; END IF;
    EXECUTE replace(v_def, p.old_line, p.new_lines);
  END LOOP;
END $patch$;

-- Lets the app say whether this script has been run.
CREATE OR REPLACE FUNCTION public.template_rules_ready() RETURNS BOOLEAN LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS 'SELECT TRUE';
REVOKE ALL ON FUNCTION public.template_rules_ready() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.template_rules_ready() TO authenticated;

-- Server only.
DO $g$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.template_rule_ids(uuid, text, text)', 'public.template_rules_hit(uuid, text, text, text, uuid[])',
    'public.campaign_delivery_template_rules(uuid, jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $g$;
COMMIT;

-- Check (one row): connected must be 3, open_to_browser must be 0.
SELECT
  (SELECT count(*) FROM (VALUES ('public.eligibility_check_internal(uuid,text,text,text,uuid,uuid[],timestamptz)', 'marbee.template_rules'),
     ('public.campaign_delivery_suppress(uuid)', 'campaign_delivery_template_rules'),
     ('public.web_push_fill_broadcast_targets(uuid,text,jsonb,uuid[])', 'template_rules_hit')) v(fn, mark)
   WHERE position(v.mark IN pg_get_functiondef(to_regprocedure(v.fn))) > 0) AS connected,
  (SELECT count(*) FROM pg_proc p WHERE p.proname IN ('template_rule_ids', 'template_rules_hit', 'campaign_delivery_template_rules')
     AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))) AS open_to_browser;
