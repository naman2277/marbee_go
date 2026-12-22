-- =============================================================================
-- 203 · Decision engine: results, learning and measuring (D-075)
--
-- Every hour   decision_learn_tick():  which decisions led to an order -> bonus points and costs of offers without a code ->
--              results per customer stage and action (older results count less, half-life 45 days).
-- Every night  decision_train_tick():  a model of who buys anyway, tested on the newest decisions; used only if it is better.
-- decision_results(): the Results screen. The effect of the engine = people given an action minus the control group.
--
-- "Unknown" stays unknown: without purchase events after the window, a decision has no result (never "did not buy").
-- Needs: 141 (purchase role), 200, 201, 202. Safe to re-run.
-- Rollback: SELECT cron.unschedule('marbee-decision-learn'); SELECT cron.unschedule('marbee-decision-train');
--   DROP FUNCTION public.decision_learn_tick, public.decision_train_tick, public.decision_results, public.decision__train, public.decision__solve, public.decision__rebuild_stats;
--   DROP TRIGGER decision_holdout_changed ON public.offer_decision_policies; DROP FUNCTION public.decision__holdout_changed;
--   ALTER TABLE public.offer_decision_policies DROP COLUMN holdout_since;  TRUNCATE public.decision_stats, public.decision_models;   (the engine then uses its starting assumptions)
-- =============================================================================

ALTER TABLE public.customer_decisions ADD COLUMN IF NOT EXISTS used_order TEXT;
CREATE INDEX IF NOT EXISTS idx_cd_learn ON public.customer_decisions (tenant_id, environment, decided_at) WHERE outcome IS NOT NULL;

-- A different size of the control group starts a new comparison: mixing the two would give a false result.
ALTER TABLE public.offer_decision_policies ADD COLUMN IF NOT EXISTS holdout_since TIMESTAMPTZ NOT NULL DEFAULT now();
CREATE OR REPLACE FUNCTION public.decision__holdout_changed() RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.settings ->> 'holdout_percent' IS DISTINCT FROM OLD.settings ->> 'holdout_percent' THEN NEW.holdout_since := now(); END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS decision_holdout_changed ON public.offer_decision_policies;
CREATE TRIGGER decision_holdout_changed BEFORE UPDATE OF settings ON public.offer_decision_policies FOR EACH ROW EXECUTE FUNCTION public.decision__holdout_changed();

-- Results that can be compared: people who were given an action, and people left alone by chance (control group, or a random "nothing").
CREATE OR REPLACE FUNCTION public.decision__rebuild_stats(p_tenant UUID, p_env TEXT, p_now TIMESTAMPTZ) RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n INT;
BEGIN
  -- Fair comparison: who got an offer may differ from who was left alone (points only go to members; regular buyers often need no offer). Orders after an
  -- action are therefore corrected by how often the same sort of customer (stage, member, usual pace) orders without one.
  -- Several decisions for one customer in one week count as one.
  PERFORM pg_advisory_xact_lock(hashtext('decision_stats:' || p_tenant || p_env));
  DELETE FROM public.decision_stats WHERE tenant_id = p_tenant AND environment = p_env;
  INSERT INTO public.decision_stats (tenant_id, environment, stage, arm, kind, trials, successes, updated_at)
  WITH d AS (SELECT d.stage, d.arm, d.kind, (d.converted_at <= d.decided_at + interval '7 days') IS TRUE AS hit,
      coalesce(d.features ->> 'member', '') || width_bucket(coalesce((d.features ->> 'usual_rate')::float8, -1), ARRAY[0, 0.05, 0.12]::float8[]) AS sort,
      power(0.5::float8, extract(epoch FROM p_now - d.decided_at)::float8 / (45 * 86400)) / count(*) OVER (PARTITION BY d.customer_id, d.arm, floor(extract(epoch FROM d.decided_at) / 604800)) AS w
  FROM public.customer_decisions d
  WHERE d.tenant_id = p_tenant AND d.environment = p_env AND d.outcome IS NOT NULL AND d.status <> 'void' AND d.policy_id IS NOT NULL AND d.decided_at > p_now - interval '1 year'
    AND (d.arm <> 'none' OR d.is_control OR d.explored OR d.probability < 0.9999)),
  st AS (SELECT stage, sum(w * hit::int) / sum(w) AS r FROM d WHERE arm = 'none' GROUP BY 1),
  so AS (SELECT d.stage, d.sort, (sum(d.w * d.hit::int) + 20 * min(st.r)) / (sum(d.w) + 20) AS r FROM d JOIN st USING (stage) WHERE d.arm = 'none' GROUP BY 1, 2)
  SELECT p_tenant, p_env, d.stage, d.arm, CASE WHEN d.arm = 'none' THEN 'none' ELSE min(d.kind) END, sum(d.w),
    least(sum(d.w * d.hit::int * CASE WHEN d.arm = 'none' OR coalesce(so.r, 0) <= 0 THEN 1 ELSE least(greatest(st.r / so.r, 0.33), 3) END), sum(d.w)), p_now
  FROM d LEFT JOIN st USING (stage) LEFT JOIN so ON so.stage = d.stage AND so.sort = d.sort GROUP BY d.stage, d.arm;
  GET DIAGNOSTICS n = ROW_COUNT; RETURN n;
END $$;

CREATE OR REPLACE FUNCTION public.decision_learn_tick(p_max INT DEFAULT 50000, p_now TIMESTAMPTZ DEFAULT now()) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE w RECORD; r RECORD; v_last TIMESTAMPTZ; n INT; n_done INT := 0; n_used INT := 0; n_fail INT := 0; n_stats INT := 0; v_member UUID; v_offers UUID[];
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('decision_learn_tick')) THEN RETURN '{"busy": true}'; END IF;
  FOR w IN SELECT DISTINCT d.tenant_id AS t, d.environment AS e FROM public.customer_decisions d WHERE d.decided_at > p_now - interval '1 year' LOOP
    v_offers := '{}';
    -- 1. An order after an offer without a code: the promise is kept (bonus points) and becomes real cost. One order earns the newest
    --    discount and the newest points offer, never two of the same sort.
    FOR r IN
      SELECT * FROM (SELECT DISTINCT ON (d.id) d.id, d.decided_at, d.kind, d.customer_id, d.offer_id, d.held_cost, o.offer_type, o.offer_value, o.name, o.program_id, x.ref, x.at, x.a
      FROM public.customer_decisions d JOIN public.loyalty_offers o ON o.id = d.offer_id AND o.voucher_campaign_id IS NULL
      CROSS JOIN LATERAL (SELECT public.loyalty__order_ref(e.properties, e.id) AS ref, e.timestamp AS at, public.loyalty__amount(e.properties ->> s.amount_property) AS a, public.loyalty__order_code(e.properties) AS code
        FROM public.audience_semantic_roles s JOIN public.events e ON e.tenant_id = s.tenant_id AND e.environment = s.environment AND e.event_type = s.event_type
        WHERE s.tenant_id = w.t AND s.environment = w.e AND s.role = 'purchase' AND e.customer_id = d.customer_id AND e.timestamp > d.decided_at AND e.timestamp <= least(p_now, coalesce(d.expires_at, p_now))) x
      WHERE d.tenant_id = w.t AND d.environment = w.e AND d.arm <> 'none' AND d.used_order IS NULL AND d.redemption_id IS NULL
        AND (d.status IN ('reserved', 'confirmed') OR (d.status = 'expired' AND d.expires_at > p_now - interval '3 days'))
        AND (coalesce(o.min_purchase, 0) = 0 OR x.a >= o.min_purchase)
        AND NOT EXISTS (SELECT 1 FROM public.customer_decisions y WHERE y.customer_id = d.customer_id AND y.used_order = x.ref AND y.kind = d.kind)
        AND NOT (d.kind = 'discount' AND (EXISTS (SELECT 1 FROM public.voucher_redemptions v WHERE v.tenant_id = w.t AND v.environment = w.e AND v.order_ref = x.ref AND v.reversed_at IS NULL)      -- that order already used a voucher
          OR EXISTS (SELECT 1 FROM public.coupon_codes v WHERE v.tenant_id = w.t AND v.environment = w.e AND upper(v.code) = x.code)
          OR EXISTS (SELECT 1 FROM public.coupon_campaigns v WHERE v.tenant_id = w.t AND v.environment = w.e AND v.is_generic AND upper(v.code_pattern) = x.code)))
      ORDER BY d.id, x.at LIMIT p_max) z ORDER BY z.decided_at DESC, z.id
    LOOP
      BEGIN
        CONTINUE WHEN EXISTS (SELECT 1 FROM public.customer_decisions y WHERE y.customer_id = r.customer_id AND y.used_order = r.ref AND y.kind = r.kind);
        IF r.offer_type = 'points_bonus' THEN
          SELECT m.id INTO v_member FROM public.loyalty_members m WHERE m.tenant_id = w.t AND m.environment = w.e AND m.customer_id = r.customer_id AND m.status = 'active' AND (r.program_id IS NULL OR m.program_id = r.program_id) ORDER BY m.enrolled_at LIMIT 1;
          CONTINUE WHEN v_member IS NULL;
          PERFORM public.loyalty__post(v_member, 'bonus', round(r.offer_value)::int, 'decision:' || r.id, 0, r.ref, (SELECT public.loyalty__expiry(m.program_id) FROM public.loyalty_members m WHERE m.id = v_member),
            'Offer: ' || r.name, jsonb_build_object('decision_id', r.id, 'amount', r.a));
        END IF;
        UPDATE public.customer_decisions SET status = 'redeemed', used_order = r.ref, converted_at = coalesce(converted_at, r.at), revenue = coalesce(revenue, r.a) WHERE id = r.id;
        UPDATE public.loyalty_offers SET budget_spent = budget_spent + coalesce(r.held_cost, 0), redemption_count = redemption_count + 1 WHERE id = r.offer_id;
        v_offers := v_offers || r.offer_id; n_used := n_used + 1;
      EXCEPTION WHEN check_violation OR unique_violation OR no_data_found THEN n_fail := n_fail + 1;
      END;
    END LOOP;
    PERFORM public.decision__recount(w.t, ARRAY(SELECT DISTINCT unnest(v_offers)));

    -- 2. The window is over: was there an order? Only when purchases have kept arriving after it.
    SELECT max(l.at) INTO v_last FROM public.audience_semantic_roles s CROSS JOIN LATERAL
      (SELECT e.timestamp AS at FROM public.events e WHERE e.tenant_id = w.t AND e.environment = w.e AND e.event_type = s.event_type AND e.timestamp <= p_now ORDER BY e.timestamp DESC LIMIT 1) l
      WHERE s.tenant_id = w.t AND s.environment = w.e AND s.role = 'purchase';
    n := 0;
    IF v_last IS NOT NULL THEN
      WITH due AS (SELECT d.id, d.customer_id, d.decided_at, d.window_days FROM public.customer_decisions d
          WHERE d.tenant_id = w.t AND d.environment = w.e AND d.outcome IS NULL AND d.status <> 'void' AND (d.arm <> 'none' OR d.is_control OR d.explored OR d.probability < 0.9999)
            AND d.decided_at + make_interval(days => greatest(d.window_days, 7)) < least(v_last, p_now - interval '6 hours') AND d.decided_at > p_now - interval '120 days' ORDER BY d.decided_at LIMIT p_max),
      found AS (SELECT due.id, x.first, x.total FROM due CROSS JOIN LATERAL (
          SELECT min(e.timestamp) AS first, sum(public.loyalty__amount(e.properties ->> s.amount_property)) FILTER (WHERE e.timestamp <= due.decided_at + make_interval(days => due.window_days)) AS total
          FROM public.audience_semantic_roles s JOIN public.events e ON e.tenant_id = s.tenant_id AND e.environment = s.environment AND e.event_type = s.event_type
          WHERE s.tenant_id = w.t AND s.environment = w.e AND s.role = 'purchase' AND e.customer_id = due.customer_id AND e.timestamp > due.decided_at AND e.timestamp <= due.decided_at + make_interval(days => greatest(due.window_days, 7))) x)
      UPDATE public.customer_decisions d SET outcome_at = p_now, converted_at = f.first, revenue = f.total,      -- purchase events only, the same source for both groups
        outcome = coalesce(f.first <= d.decided_at + make_interval(days => d.window_days), FALSE)
      FROM found f WHERE d.id = f.id;
      GET DIAGNOSTICS n = ROW_COUNT; n_done := n_done + n;
    END IF;
    -- 3. Learn
    IF n > 0 OR EXISTS (SELECT 1 FROM public.decision_stats s WHERE s.tenant_id = w.t AND s.environment = w.e AND s.updated_at < p_now - interval '1 day') THEN
      n_stats := n_stats + public.decision__rebuild_stats(w.t, w.e, p_now); END IF;
  END LOOP;
  RETURN jsonb_build_object('finished', n_done, 'used', n_used, 'failed', n_fail, 'stats', n_stats);
END $$;

-- ---- Training: who buys anyway ---------------------------------------------------------------------------------
-- Solves A x = b (row by row in one array).
CREATE OR REPLACE FUNCTION public.decision__solve(a DOUBLE PRECISION[], b DOUBLE PRECISION[], n INT) RETURNS DOUBLE PRECISION[] LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
DECLARE i INT; j INT; m INT; f DOUBLE PRECISION; x DOUBLE PRECISION[] := b;
BEGIN      -- the matrix is symmetric with a positive diagonal (ridge), so no row swaps are needed
  FOR i IN 1..n LOOP
    FOR m IN i + 1..n LOOP
      f := a[(m - 1) * n + i] / a[(i - 1) * n + i]; CONTINUE WHEN f = 0;
      FOR j IN i..n LOOP a[(m - 1) * n + j] := a[(m - 1) * n + j] - f * a[(i - 1) * n + j]; END LOOP;
      x[m] := x[m] - f * x[i];
    END LOOP;
  END LOOP;
  FOR i IN REVERSE n..1 LOOP
    FOR j IN i + 1..n LOOP x[i] := x[i] - a[(i - 1) * n + j] * x[j]; END LOOP;
    x[i] := x[i] / a[(i - 1) * n + i];
  END LOOP;
  RETURN x;
END $$;

-- Logistic regression on all comparable decisions. Numbers 1-19 describe the customer, 20-22 say which kind of action they got; the engine uses
-- only 1-19, so the model answers "would they buy without an action?". Trained on the oldest 80%, tested on the newest 20%.
CREATE OR REPLACE FUNCTION public.decision__train(p_tenant UUID, p_env TEXT, p_now TIMESTAMPTZ) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE d CONSTANT INT := 22; n INT; pos INT; ctl INT; cut INT; w DOUBLE PRECISION[]; h DOUBLE PRECISION[]; g DOUBLE PRECISION[]; m JSONB; v_new DOUBLE PRECISION; v_old DOUBLE PRECISION; v_cal DOUBLE PRECISION; v_act public.decision_models%ROWTYPE; v_actll DOUBLE PRECISION; v_actcal DOUBLE PRECISION; v_stage DOUBLE PRECISION; v_ctl DOUBLE PRECISION; v_pos INT; v_ver INT; v_good BOOLEAN;
BEGIN
  CREATE TEMP TABLE IF NOT EXISTS pg_temp._dt_r (id INT PRIMARY KEY, y DOUBLE PRECISION, old DOUBLE PRECISION, stage TEXT, x DOUBLE PRECISION[]) ON COMMIT DROP;
  CREATE TEMP TABLE IF NOT EXISTS pg_temp._dt_x (id INT, j INT, x DOUBLE PRECISION) ON COMMIT DROP;
  TRUNCATE pg_temp._dt_r, pg_temp._dt_x;
  INSERT INTO pg_temp._dt_r
  SELECT row_number() OVER (ORDER BY q.decided_at, q.id), (q.converted_at IS NOT NULL AND q.converted_at <= q.decided_at + interval '7 days')::int, least(greatest(1 - power(1 - coalesce(CASE WHEN q.arm = 'none' THEN q.chance_without ELSE q.chance_with END, 0.03), 7.0 / q.window_days), 0.0005), 0.95), q.stage,      -- the chance the engine used then, back to 7 days
    public.decision__vector(q.features, q.stage, CASE WHEN q.arm = 'none' THEN 0 ELSE (q.features ->> 'depth')::float8 END) || ARRAY[(q.arm <> 'none' AND q.kind = 'discount')::int, (q.arm <> 'none' AND q.kind = 'points')::int, (q.arm <> 'none' AND q.kind = 'nudge')::int]::float8[]
  FROM (SELECT c.* FROM public.customer_decisions c WHERE c.tenant_id = p_tenant AND c.environment = p_env AND c.outcome IS NOT NULL AND c.status <> 'void' AND c.policy_id IS NOT NULL AND c.features IS NOT NULL
      AND (c.arm <> 'none' OR c.is_control OR c.explored OR c.probability < 0.9999) AND c.decided_at BETWEEN p_now - interval '180 days' AND p_now ORDER BY c.decided_at DESC LIMIT 8000) q;
  SELECT count(*), coalesce(sum(y), 0), count(*) FILTER (WHERE x[20] + x[21] + x[22] = 0) INTO n, pos, ctl FROM pg_temp._dt_r;
  m := jsonb_build_object('finished', n, 'orders', pos, 'control', ctl);
  IF n < 500 OR pos < 150 OR ctl < 50 THEN RETURN m || '{"status": "not_enough_data"}'; END IF;
  cut := floor(n * 0.8);
  INSERT INTO pg_temp._dt_x SELECT r.id, u.j, u.v FROM pg_temp._dt_r r CROSS JOIN LATERAL unnest(r.x) WITH ORDINALITY u(v, j) WHERE r.id <= cut AND u.v <> 0;
  ANALYZE pg_temp._dt_x;
  w := array_fill(0::float8, ARRAY[d]); w[1] := ln(greatest(pos, 1)::float8 / greatest(n - pos, 1));
  FOR it IN 1..8 LOOP
    WITH p AS (SELECT r.id, r.y, public.decision__score(w, r.x) AS p FROM pg_temp._dt_r r WHERE r.id <= cut),
    hh AS (SELECT a.j AS a, b.j AS b, sum(a.x * b.x * p.p * (1 - p.p)) AS v FROM pg_temp._dt_x a JOIN pg_temp._dt_x b ON b.id = a.id AND b.j >= a.j JOIN p ON p.id = a.id GROUP BY 1, 2),
    gg AS (SELECT a.j, sum(a.x * (p.y - p.p)) AS v FROM pg_temp._dt_x a JOIN p ON p.id = a.id GROUP BY 1)
    SELECT (SELECT array_agg(coalesce(hh.v, 0) + CASE WHEN i = j THEN CASE WHEN i = 1 THEN 0.01 ELSE 1 END ELSE 0 END ORDER BY i, j) FROM generate_series(1, d) i CROSS JOIN generate_series(1, d) j LEFT JOIN hh ON hh.a = least(i, j) AND hh.b = greatest(i, j)),
           (SELECT array_agg(coalesce(gg.v, 0) - CASE WHEN i = 1 THEN 0 ELSE w[i] END ORDER BY i) FROM generate_series(1, d) i LEFT JOIN gg ON gg.j = i) INTO h, g;
    g := public.decision__solve(h, g, d);
    w := ARRAY(SELECT w[i] + least(greatest(g[i], -3), 3) FROM generate_series(1, d) i ORDER BY i);
    EXIT WHEN (SELECT max(abs(v)) FROM unnest(g) v) < 0.01;
  END LOOP;
  SELECT * INTO v_act FROM public.decision_models WHERE tenant_id = p_tenant AND environment = p_env AND kind = 'none' AND status = 'active';
  WITH s AS (SELECT stage, (sum(y) + 1) / (count(*) + 20) AS p FROM pg_temp._dt_r WHERE id <= cut GROUP BY stage),
  t AS (SELECT r.y, r.old, least(greatest(public.decision__score(w, r.x), 0.0005), 0.95) AS new, least(greatest(public.decision__score(v_act.weights, r.x), 0.0005), 0.95) AS act, coalesce(s.p, 0.05) AS st, r.x[20] + r.x[21] + r.x[22] = 0 AS alone FROM pg_temp._dt_r r LEFT JOIN s USING (stage) WHERE r.id > cut)
  SELECT -avg(y * ln(new) + (1 - y) * ln(1 - new)), -avg(y * ln(old) + (1 - y) * ln(1 - old)), avg(new) / nullif(avg(y), 0), -avg(y * ln(act) + (1 - y) * ln(1 - act)), avg(act) / nullif(avg(y), 0), -avg(y * ln(st) + (1 - y) * ln(1 - st)),
    abs(sum(new - y) FILTER (WHERE alone)) / sqrt(greatest(sum(new) FILTER (WHERE alone), 1)), sum(y)
    INTO v_new, v_old, v_cal, v_actll, v_actcal, v_stage, v_ctl, v_pos FROM t;
  m := m || jsonb_build_object('tested', n - cut, 'error_new', round(v_new::numeric, 5), 'error_before', round(v_old::numeric, 5), 'calibration', round(v_cal::numeric, 3));
  -- at least 1% better than what the engine used, and than the plain rate per stage; its chances must be right on average, also for people left
  -- alone (off by at most two standard errors); and 30 orders in the test
  v_good := v_new <= 0.99 * v_old AND v_new <= v_stage AND v_cal BETWEEN 0.8 AND 1.25 AND coalesce(v_ctl, 0) <= 2 AND v_pos >= 30;
  IF v_act.id IS NOT NULL AND (v_good OR v_actll > 1.01 * v_stage OR coalesce(v_actcal, 0) NOT BETWEEN 0.67 AND 1.5) THEN UPDATE public.decision_models SET status = 'retired', metrics = metrics || jsonb_build_object('retired_at', p_now, 'last_calibration', round(v_actcal::numeric, 3)) WHERE id = v_act.id; END IF;
  SELECT coalesce(max(version), 0) + 1 INTO v_ver FROM public.decision_models WHERE tenant_id = p_tenant AND environment = p_env AND kind = 'none';
  INSERT INTO public.decision_models (tenant_id, environment, kind, version, status, weights, metrics, trained_at) VALUES (p_tenant, p_env, 'none', v_ver, CASE WHEN v_good THEN 'active' ELSE 'rejected' END, w, m, p_now);
  DELETE FROM public.decision_models WHERE tenant_id = p_tenant AND environment = p_env AND status <> 'active' AND version < v_ver - 60;
  RETURN m || jsonb_build_object('status', CASE WHEN v_good THEN 'active' ELSE 'rejected' END);
END $$;

CREATE OR REPLACE FUNCTION public.decision_train_tick(p_now TIMESTAMPTZ DEFAULT now()) RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r RECORD; n INT := 0;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('decision_train_tick')) THEN RETURN 0; END IF;
  FOR r IN SELECT d.tenant_id AS t, d.environment AS e FROM public.customer_decisions d WHERE d.outcome IS NOT NULL AND d.outcome_at > p_now - interval '2 days' GROUP BY 1, 2 LOOP
    BEGIN IF public.decision__train(r.t, r.e, p_now) ->> 'status' = 'active' THEN n := n + 1; END IF;
    EXCEPTION WHEN OTHERS THEN RAISE WARNING 'decision training failed for %: %', r.t, SQLERRM; END;     -- one workspace never stops the others
  END LOOP;
  RETURN n;
END $$;

-- ---- The Results screen ----------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.decision_results(p_tenant_id UUID, p_environment TEXT, p_policy_id UUID DEFAULT NULL, p_days INT DEFAULT 90) RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_from TIMESTAMPTZ := now() - make_interval(days => least(greatest(coalesce(p_days, 90), 1), 365)); j JSONB; u RECORD; v_ok BOOLEAN; v_last TIMESTAMPTZ; v_role BOOLEAN; v_model JSONB;
BEGIN
  PERFORM public.loyalty__guard(p_tenant_id, p_environment, 'loyalty.read');
  SELECT jsonb_build_object('decisions', count(*), 'given', count(*) FILTER (WHERE d.arm <> 'none'), 'nothing', count(*) FILTER (WHERE d.arm = 'none' AND NOT d.is_control), 'control', count(*) FILTER (WHERE d.is_control),
      'used', count(*) FILTER (WHERE d.status = 'redeemed'), 'cost', round(coalesce(sum(coalesce(vr.discount, d.held_cost)) FILTER (WHERE d.status = 'redeemed'), 0), 2), 'waiting', count(*) FILTER (WHERE d.outcome IS NULL AND (d.arm <> 'none' OR d.is_control))) INTO j
    FROM public.customer_decisions d LEFT JOIN public.voucher_redemptions vr ON vr.id = d.redemption_id
    WHERE d.tenant_id = p_tenant_id AND d.environment = p_environment AND d.decided_at >= v_from AND d.status <> 'void' AND (p_policy_id IS NULL OR d.policy_id = p_policy_id);
  j := j || jsonb_build_object('actions', (SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY a.given DESC), '[]') FROM (
      SELECT CASE d.arm WHEN 'tier_nudge' THEN 'Remind: close to the next tier' WHEN 'expiry_nudge' THEN 'Remind: points expire soon' ELSE coalesce(min(o.name), 'Deleted offer') END AS name, count(*) AS given, count(d.shown_at) AS shown, count(d.clicked_at) AS clicked,
        count(*) FILTER (WHERE d.status = 'redeemed') AS used, count(d.outcome) AS finished, count(*) FILTER (WHERE d.outcome) AS ordered
      FROM public.customer_decisions d LEFT JOIN public.loyalty_offers o ON o.id = d.offer_id WHERE d.tenant_id = p_tenant_id AND d.environment = p_environment AND d.decided_at >= v_from AND d.status <> 'void' AND d.arm <> 'none' AND (p_policy_id IS NULL OR d.policy_id = p_policy_id)
      GROUP BY d.arm ORDER BY 2 DESC LIMIT 50) a));

  -- The effect. One person counts once (their first decision in the period), also if they got several actions. Everyone chosen counts, also when the
  -- message did not arrive. Policies are compared one by one and then added up, because their control groups can have different sizes.
  WITH first AS (SELECT DISTINCT ON (d.policy_id, d.customer_id) d.policy_id, d.is_control, d.outcome, CASE WHEN d.outcome THEN coalesce(d.revenue, 0) ELSE 0 END::float8 AS money, us.cost::float8 AS cost
      FROM public.customer_decisions d JOIN public.offer_decision_policies p ON p.id = d.policy_id
      CROSS JOIN LATERAL (SELECT coalesce(sum(coalesce(vr.discount, y.held_cost)), 0) AS cost FROM public.customer_decisions y LEFT JOIN public.voucher_redemptions vr ON vr.id = y.redemption_id      -- every offer used in that time, not only this one
        WHERE y.customer_id = d.customer_id AND y.tenant_id = d.tenant_id AND y.status = 'redeemed' AND coalesce(vr.created_at, y.converted_at) > d.decided_at AND coalesce(vr.created_at, y.converted_at) <= d.decided_at + make_interval(days => d.window_days)) us
      WHERE d.tenant_id = p_tenant_id AND d.environment = p_environment AND d.decided_at >= greatest(v_from, p.holdout_since) AND d.status <> 'void' AND (d.arm <> 'none' OR d.is_control) AND (p_policy_id IS NULL OR d.policy_id = p_policy_id)
      ORDER BY d.policy_id, d.customer_id, d.decided_at),
  g AS (SELECT policy_id, count(*) FILTER (WHERE NOT is_control)::float8 AS n1, count(*) FILTER (WHERE is_control)::float8 AS n0, count(*) FILTER (WHERE outcome AND NOT is_control)::float8 AS x1, count(*) FILTER (WHERE outcome AND is_control)::float8 AS x0,
      avg(money - cost) FILTER (WHERE NOT is_control) AS m1, avg(money) FILTER (WHERE is_control) AS m0, coalesce(var_samp(money - cost) FILTER (WHERE NOT is_control), 0) AS v1, coalesce(var_samp(money) FILTER (WHERE is_control), 0) AS v0
    FROM first WHERE outcome IS NOT NULL GROUP BY policy_id),
  s AS (SELECT *, n1 / sum(n1) OVER () AS w, (x1 + 1) / (n1 + 2) AS q1, (x0 + 1) / (n0 + 2) AS q0 FROM g WHERE n1 >= 20 AND n0 >= 20)
  SELECT coalesce(sum(n1), 0) AS n1, coalesce(sum(n0), 0) AS n0, coalesce(sum(x1), 0) AS x1, coalesce(sum(x0), 0) AS x0, sum(w * x1 / n1) AS r1, sum(w * x0 / n0) AS r0, sqrt(sum(w * w * (q1 * (1 - q1) / n1 + q0 * (1 - q0) / n0))) AS se,
    sum(w * (m1 - m0)) AS md, sqrt(sum(w * w * (v1 / n1 + v0 / n0))) AS mse INTO u FROM s;
  -- The verdict asks for more than the 95% range (2.8 standard errors): people look every week, and would otherwise see a false effect once in five times.
  v_ok := u.n1 >= 100 AND u.n0 >= 100 AND u.x1 >= 5 AND u.x0 >= 5;
  j := j || jsonb_build_object('effect', jsonb_build_object('enough', v_ok, 'given_people', u.n1, 'control_people', u.n0, 'given_orders', u.x1, 'control_orders', u.x0) || CASE WHEN v_ok THEN jsonb_build_object(
      'given_rate', round(u.r1::numeric, 5), 'control_rate', round(u.r0::numeric, 5), 'difference', round((u.r1 - u.r0)::numeric, 5), 'low', round((u.r1 - u.r0 - 1.96 * u.se)::numeric, 5), 'high', round((u.r1 - u.r0 + 1.96 * u.se)::numeric, 5),
      'verdict', CASE WHEN u.r1 - u.r0 - 2.8 * u.se > 0 THEN 'better' WHEN u.r1 - u.r0 + 2.8 * u.se < 0 THEN 'worse' ELSE 'unclear' END,
      'money', round(u.md::numeric, 2), 'money_low', round((u.md - 1.96 * u.mse)::numeric, 2), 'money_high', round((u.md + 1.96 * u.mse)::numeric, 2)) ELSE '{}' END);

  SELECT count(*) > 0, max(l.at) INTO v_role, v_last FROM public.audience_semantic_roles s LEFT JOIN LATERAL
    (SELECT e.timestamp AS at FROM public.events e WHERE e.tenant_id = p_tenant_id AND e.environment = p_environment AND e.event_type = s.event_type AND e.timestamp <= now() ORDER BY e.timestamp DESC LIMIT 1) l ON TRUE
    WHERE s.tenant_id = p_tenant_id AND s.environment = p_environment AND s.role = 'purchase';
  SELECT jsonb_build_object('status', m.status, 'trained_at', m.trained_at, 'metrics', m.metrics) INTO v_model FROM public.decision_models m WHERE m.tenant_id = p_tenant_id AND m.environment = p_environment AND m.kind = 'none' ORDER BY (m.status = 'active') DESC, m.version DESC LIMIT 1;
  RETURN j || jsonb_build_object('health', jsonb_build_object('purchase_role', v_role, 'last_purchase_at', v_last, 'model', v_model,
    'finished', (SELECT count(*) FROM public.customer_decisions d WHERE d.tenant_id = p_tenant_id AND d.environment = p_environment AND d.outcome IS NOT NULL AND d.decided_at > now() - interval '180 days'),
    'learned', (SELECT coalesce(sum(trials), 0) >= 20 FROM public.decision_stats s WHERE s.tenant_id = p_tenant_id AND s.environment = p_environment AND s.arm = 'none'),
    'no_control', (SELECT count(*) FROM public.offer_decision_policies p WHERE p.tenant_id = p_tenant_id AND p.environment = p_environment AND p.status = 'active' AND coalesce(p.settings ->> 'holdout_percent', '0')::numeric = 0 AND (p_policy_id IS NULL OR p.id = p_policy_id))));
END $$;

DO $$
DECLARE f RECORD;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname AS n FROM pg_proc p JOIN pg_namespace s ON s.oid = p.pronamespace WHERE s.nspname = 'public'
      AND p.proname IN ('decision__holdout_changed', 'decision__rebuild_stats', 'decision_learn_tick', 'decision__solve', 'decision__train', 'decision_train_tick', 'decision_results') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
  END LOOP;
  GRANT EXECUTE ON FUNCTION public.decision_results(UUID, TEXT, UUID, INT) TO authenticated;
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('marbee-decision-learn', '23 * * * *', 'SELECT public.decision_learn_tick()');
    PERFORM cron.schedule('marbee-decision-train', '40 21 * * *', 'SELECT public.decision_train_tick()');
  END IF;
END $$;
