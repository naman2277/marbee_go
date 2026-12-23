-- =============================================================================
-- 202 · Decision engine: one engine for offers, vouchers, loyalty nudges and "do nothing" (D-075)
--
-- decide_actions(tenant, environment, policy, customers[], context, request key, preview) — up to 5,000 customers a call.
--   collect -> hard rules -> predict -> rank by expected gain -> explore -> reserve budget, stock and code -> log
-- Spec: docs/cpo/specs/2026-12-decision-engine.md. How others call it: docs/cpo/specs/2026-12-decision-integration.md.
--
-- Nothing is made up: a missing value is null ("unknown"). Gender, age and similar are never read.
-- Needs: 47, 64 (cohort_members), 95 (push subscribers), 141 (customer_metrics), 200, 201. Safe to re-run.
-- Job: decision_expire_tick() every 10 minutes gives unused budget and codes back.
-- Rollback: SELECT cron.unschedule('marbee-decision-expire'); DROP TABLE public.customer_decisions, public.decision_stats, public.decision_models CASCADE;
--   DROP FUNCTION public.decide_actions, public.decision__run (and the other decision__* / decision_* functions listed at the bottom);
--   UPDATE public.loyalty_offers SET budget_reserved = 0, reserved_count = 0;      (nothing is promised any more)
--   GRANT EXECUTE ON FUNCTION public.decide_best_offer(uuid,text,text,uuid,jsonb), public.upsert_offer_decision_policy(uuid,text,uuid,text,text,text,text,text,text,text,uuid,jsonb,uuid[]) TO authenticated;
--   Older engine tables, only if an old screen needs them: GRANT ALL ON public.decision_items, public.decision_placements, public.decision_policies, public.decision_guardrails, public.decision_events TO authenticated;
-- =============================================================================

-- ---- Policies (same table as before, so workflows keep their policy) ---------------------------------------
ALTER TABLE public.offer_decision_policies
  ADD COLUMN IF NOT EXISTS goal TEXT NOT NULL DEFAULT 'margin' CHECK (goal IN ('margin', 'revenue', 'orders')),
  ADD COLUMN IF NOT EXISTS allowed_actions TEXT[] NOT NULL DEFAULT ARRAY['offer', 'voucher', 'points_bonus', 'tier_nudge', 'expiry_nudge'],
  ADD COLUMN IF NOT EXISTS holdout_salt TEXT NOT NULL DEFAULT gen_random_uuid()::text;   -- never changes: keeps the control group stable
-- Profit cannot be worked out without a margin. Older policies without one count sales minus the cost of the offer, and now say so.
UPDATE public.offer_decision_policies SET goal = 'revenue' WHERE goal = 'margin' AND status <> 'draft' AND nullif(settings ->> 'margin_pct', '') IS NULL;
ALTER TABLE public.loyalty_offers
  ADD COLUMN IF NOT EXISTS budget_reserved NUMERIC(14, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS reserved_count INT NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS public.decision_models (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment  TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('none', 'discount', 'points', 'nudge')),
  version      INT NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('active', 'retired', 'rejected')),
  weights      DOUBLE PRECISION[] NOT NULL,
  metrics      JSONB NOT NULL DEFAULT '{}',
  trained_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, environment, kind, version)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_decision_models_active ON public.decision_models (tenant_id, environment, kind) WHERE status = 'active';

-- Results per customer stage and action; older results weigh less (rebuilt by sql/203).
CREATE TABLE IF NOT EXISTS public.decision_stats (
  tenant_id   UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment TEXT NOT NULL,
  stage       TEXT NOT NULL,
  arm         TEXT NOT NULL,       -- none | offer:<id> | tier_nudge | expiry_nudge
  kind        TEXT NOT NULL,
  trials      DOUBLE PRECISION NOT NULL,
  successes   DOUBLE PRECISION NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, environment, stage, arm)
);

CREATE TABLE IF NOT EXISTS public.customer_decisions (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment     TEXT NOT NULL,
  policy_id       UUID REFERENCES public.offer_decision_policies(id) ON DELETE SET NULL,
  customer_id     UUID NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  request_key     TEXT NOT NULL,
  dedupe_key      TEXT NOT NULL,                 -- request key + customer at the time; survives a merge
  decided_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  action          TEXT NOT NULL CHECK (action IN ('offer', 'voucher', 'points_bonus', 'tier_nudge', 'expiry_nudge', 'none')),
  arm             TEXT NOT NULL,                 -- what was given
  intended_arm    TEXT NOT NULL,                 -- what would have been given (differs only in the control group)
  kind            TEXT NOT NULL,                 -- of the intended arm
  offer_id        UUID REFERENCES public.loyalty_offers(id) ON DELETE SET NULL,
  voucher_code_id UUID REFERENCES public.coupon_codes(id) ON DELETE SET NULL,
  channel         TEXT,
  is_control      BOOLEAN NOT NULL DEFAULT FALSE,
  explored        BOOLEAN NOT NULL DEFAULT FALSE,
  probability     DOUBLE PRECISION NOT NULL,     -- the chance with which this action was chosen
  reason          TEXT NOT NULL,
  level           TEXT NOT NULL CHECK (level IN ('rules', 'early_data', 'model')),
  confidence      DOUBLE PRECISION,
  chance_without  DOUBLE PRECISION,
  chance_with     DOUBLE PRECISION,
  expected_gain   NUMERIC(14, 2),
  order_value     NUMERIC(14, 2),
  stage           TEXT NOT NULL,
  features        JSONB,                         -- as known at that moment
  rejected        JSONB,                         -- { arm: reason code }
  held_cost       NUMERIC(14, 2) NOT NULL DEFAULT 0,
  status          TEXT NOT NULL CHECK (status IN ('reserved', 'confirmed', 'redeemed', 'released', 'expired', 'replaced', 'void', 'done')),
  expires_at      TIMESTAMPTZ,
  window_days     INT NOT NULL DEFAULT 7,
  shown_at        TIMESTAMPTZ,
  clicked_at      TIMESTAMPTZ,
  converted_at    TIMESTAMPTZ,
  revenue         NUMERIC(14, 2),
  outcome         BOOLEAN,                       -- set once the window has passed
  outcome_at      TIMESTAMPTZ,
  redemption_id   UUID,
  used_order      TEXT,                          -- the order that earned an offer without a code (one offer per order)
  UNIQUE (tenant_id, environment, dedupe_key)
);
CREATE INDEX IF NOT EXISTS idx_cd_customer ON public.customer_decisions (customer_id, decided_at DESC);
CREATE INDEX IF NOT EXISTS idx_cd_policy ON public.customer_decisions (policy_id, decided_at DESC);
CREATE INDEX IF NOT EXISTS idx_cd_request ON public.customer_decisions (tenant_id, environment, request_key);
CREATE INDEX IF NOT EXISTS idx_cd_open ON public.customer_decisions (expires_at) WHERE status IN ('reserved', 'confirmed');
CREATE INDEX IF NOT EXISTS idx_cd_outcome ON public.customer_decisions (tenant_id, environment, decided_at) WHERE outcome IS NULL;
CREATE INDEX IF NOT EXISTS idx_cd_offer_open ON public.customer_decisions (offer_id) WHERE status IN ('reserved', 'confirmed');
CREATE INDEX IF NOT EXISTS idx_cd_voucher ON public.customer_decisions (voucher_code_id) WHERE voucher_code_id IS NOT NULL;

DO $$ DECLARE t TEXT; BEGIN
  FOREACH t IN ARRAY ARRAY['decision_models', 'decision_stats', 'customer_decisions'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_read', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT USING (tenant_id IN (SELECT public.user_tenant_ids()) AND public.user_has_permission(tenant_id, ''loyalty.read''))', t || '_read', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
  END LOOP;
END $$;

-- (No SET search_path here: they run as the caller, use built-ins only, and Postgres can then inline them. It halves the time of a batch.)
-- ---- Small pure helpers ------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.decision__num(p JSONB, p_key TEXT, p_default NUMERIC, p_min NUMERIC, p_max NUMERIC) RETURNS NUMERIC
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p ->> p_key ~ '^-?\d{1,12}(\.\d{1,6})?$' THEN least(greatest((p ->> p_key)::numeric, p_min), p_max) ELSE p_default END;
$$;

-- A fixed number 0..9999 per customer and policy.
CREATE OR REPLACE FUNCTION public.decision__bucket(p_salt TEXT, p_customer UUID) RETURNS INT LANGUAGE sql IMMUTABLE AS $$
  SELECT (('x' || substr(md5(p_salt || ':' || p_customer::text), 1, 8))::bit(32)::bigint % 10000)::int;
$$;

CREATE OR REPLACE FUNCTION public.decision__stage(p_orders INT, p_days INT, p_gap NUMERIC) RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p_orders IS NULL THEN 'unknown' WHEN p_orders = 0 THEN 'prospect'
    WHEN p_days > 365 THEN 'lost' WHEN p_days > 180 THEN 'lapsed' WHEN p_days > 90 THEN 'at_risk'
    WHEN p_orders >= 4 AND p_days > 30 AND p_days > 3 * p_gap THEN 'at_risk'         -- silent for three times their usual gap
    WHEN p_orders = 1 AND p_days <= 30 THEN 'new' WHEN p_orders >= 4 THEN 'loyal' ELSE 'active' END;
$$;

-- STARTING ASSUMPTIONS, not data. Chance of an order in 7 days without any action, and how much an action can raise it.
-- They only decide until the workspace has its own results (sql/203), and every such decision says so.
CREATE OR REPLACE FUNCTION public.decision__prior_rate(p_stage TEXT, p_days INT) RETURNS DOUBLE PRECISION LANGUAGE sql IMMUTABLE AS $$
  SELECT 1 - power(1 - CASE p_stage WHEN 'prospect' THEN 0.02 WHEN 'new' THEN 0.08 WHEN 'active' THEN 0.10 WHEN 'loyal' THEN 0.18 WHEN 'at_risk' THEN 0.04
    WHEN 'lapsed' THEN 0.015 WHEN 'lost' THEN 0.008 ELSE 0.03 END::double precision, p_days / 7.0);
$$;
CREATE OR REPLACE FUNCTION public.decision__prior_lift(p_stage TEXT, p_kind TEXT, p_depth DOUBLE PRECISION, p_discount_share DOUBLE PRECISION, p_orders INT)
RETURNS DOUBLE PRECISION LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_kind
    WHEN 'nudge' THEN 0.35
    WHEN 'points' THEN CASE p_stage WHEN 'loyal' THEN 0.35 WHEN 'active' THEN 0.45 WHEN 'at_risk' THEN 0.7 ELSE 0.5 END * (1 - exp(-greatest(p_depth, 0) / 0.05))
    ELSE CASE p_stage WHEN 'prospect' THEN 1.2 WHEN 'new' THEN 0.5 WHEN 'active' THEN 0.25 WHEN 'loyal' THEN 0.08 WHEN 'at_risk' THEN 1.2 WHEN 'lapsed' THEN 1.5
        WHEN 'lost' THEN 1.0 ELSE 0.6 END * (1 - exp(-greatest(p_depth, 0) / 0.10))
      * CASE WHEN p_orders >= 3 AND p_discount_share >= 0.6 THEN 1.4 WHEN p_orders >= 4 AND p_discount_share = 0 THEN 0.5 ELSE 1 END
  END;
$$;

-- Numbers for the trained model, from the stored features only.
CREATE OR REPLACE FUNCTION public.decision__vector(f JSONB, p_stage TEXT, p_depth DOUBLE PRECISION) RETURNS DOUBLE PRECISION[] LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY[1, (f ->> 'orders' IS NOT NULL)::int, ln(1 + coalesce((f ->> 'orders')::float8, 0)), ln(1 + coalesce((f ->> 'days_since_order')::float8, 0)) / 6,
    ln(1 + coalesce((f ->> 'order_value')::float8, 0)) / 10, coalesce((f ->> 'active_days_30')::float8, 0) / 30, ln(1 + coalesce((f ->> 'days_known')::float8, 0)) / 7,
    coalesce((f ->> 'member')::boolean, FALSE)::int, coalesce((f ->> 'discount_share')::float8, 0), least(coalesce((f ->> 'actions_30d')::float8, 0), 10) / 10,
    coalesce((f ->> 'usual_rate')::float8, 0), coalesce(p_depth, 0) * 5,
    (p_stage = 'prospect')::int, (p_stage = 'new')::int, (p_stage = 'active')::int, (p_stage = 'loyal')::int, (p_stage = 'at_risk')::int, (p_stage = 'lapsed')::int, (p_stage = 'lost')::int]::double precision[];
$$;
CREATE OR REPLACE FUNCTION public.decision__score(w DOUBLE PRECISION[], x DOUBLE PRECISION[]) RETURNS DOUBLE PRECISION LANGUAGE sql IMMUTABLE AS $$
  SELECT 1 / (1 + exp(-least(greatest(sum(a * b), -30), 30))) FROM unnest(w, x) AS u(a, b);
$$;
-- Everything is learned for 7 days, and turned into the policy's own window here.
CREATE OR REPLACE FUNCTION public.decision__window(p DOUBLE PRECISION, p_days INT) RETURNS DOUBLE PRECISION LANGUAGE sql IMMUTABLE AS $$ SELECT 1 - power(1 - p, p_days / 7.0::float8) $$;
CREATE OR REPLACE FUNCTION public.decision__phi(z DOUBLE PRECISION) RETURNS DOUBLE PRECISION LANGUAGE sql IMMUTABLE AS $$
  SELECT 1 / (1 + exp(-1.7 * least(greatest(z, -15), 15)));      -- normal curve, close enough for a label
$$;

-- An offer's own rules: [{ "match": "all" | "any" }, { field, operator, value }, …]. NULL = the engine cannot read it (not given).
CREATE OR REPLACE FUNCTION public.decision__rules_ok(p_rules JSONB, c JSONB) RETURNS BOOLEAN LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE r JSONB; any_mode BOOLEAN := FALSE; n INT := 0; hit INT := 0; ok BOOLEAN; a TEXT; b TEXT; op TEXT; fld TEXT;
BEGIN
  IF p_rules IS NULL OR p_rules = '[]'::jsonb OR p_rules = '{}'::jsonb THEN RETURN TRUE; END IF;
  IF jsonb_typeof(p_rules) <> 'array' THEN RETURN NULL; END IF;
  FOR r IN SELECT * FROM jsonb_array_elements(p_rules) LOOP
    IF jsonb_typeof(r) <> 'object' THEN RETURN NULL; END IF;
    IF r ? 'match' THEN any_mode := r ->> 'match' = 'any'; CONTINUE; END IF;
    fld := r ->> 'field'; op := r ->> 'operator'; b := coalesce(r ->> 'value', '');
    IF fld IS NULL OR NOT c ? fld THEN RETURN NULL; END IF;
    n := n + 1; a := nullif(c ->> fld, '');
    IF op NOT IN ('is_set', 'is_not_set', 'is_true', 'is_false', 'eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains') THEN RETURN NULL; END IF;
    IF op = 'is_set' THEN ok := a IS NOT NULL;
    ELSIF op = 'is_not_set' THEN ok := a IS NULL;
    ELSIF a IS NULL THEN ok := FALSE;
    ELSIF op = 'is_true' THEN ok := a = 'true';
    ELSIF op = 'is_false' THEN ok := a = 'false';
    ELSIF fld IN ('loyalty_points', 'lifetime_points') THEN
      IF b !~ '^\s*-?\d+(\.\d+)?\s*$' THEN RETURN NULL; END IF;
      ok := CASE op WHEN 'eq' THEN a::numeric = b::numeric WHEN 'neq' THEN a::numeric <> b::numeric WHEN 'gt' THEN a::numeric > b::numeric WHEN 'gte' THEN a::numeric >= b::numeric
        WHEN 'lt' THEN a::numeric < b::numeric WHEN 'lte' THEN a::numeric <= b::numeric END;
    ELSIF fld = 'created_at' THEN
      BEGIN ok := CASE WHEN op IN ('gte', 'gt') THEN a::timestamptz >= b::timestamptz WHEN op IN ('lte', 'lt') THEN a::timestamptz <= b::timestamptz END;
      EXCEPTION WHEN others THEN RETURN NULL; END;
    ELSE ok := CASE op WHEN 'eq' THEN lower(a) = lower(btrim(b)) WHEN 'neq' THEN lower(a) <> lower(btrim(b)) WHEN 'contains' THEN position(lower(btrim(b)) IN lower(a)) > 0 END;
    END IF;
    IF ok IS NULL THEN RETURN NULL; END IF;
    hit := hit + ok::int;
  END LOOP;
  RETURN n = 0 OR (any_mode AND hit > 0) OR (NOT any_mode AND hit = n);
END $$;

-- Plain words for every reason code.
CREATE OR REPLACE FUNCTION public.decision__why(p_code TEXT) RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_code
    WHEN 'best' THEN 'It is expected to earn the most compared with leaving this customer alone'
    WHEN 'explore' THEN 'Tried on purpose, within safe limits, to learn whether it works'
    WHEN 'fixed' THEN 'You chose this offer, and the customer may receive it'
    WHEN 'nothing_better' THEN 'No action is expected to earn more than it costs; this customer is best left alone'
    WHEN 'no_options' THEN 'No action passed the rules for this customer'
    WHEN 'control' THEN 'This customer is in the control group, which receives nothing so that results can be measured'
    WHEN 'customer_missing' THEN 'The customer was not found, was deleted, or was merged into another profile'
    WHEN 'opted_out' THEN 'The customer is on the do-not-contact list'
    WHEN 'no_consent' THEN 'The customer has not agreed to messages on this channel, or has no address or device for it'
    WHEN 'no_channel' THEN 'The customer cannot be reached on any channel: no permission, address or device'
    WHEN 'too_many' THEN 'The customer already received the maximum number of actions in this period'
    WHEN 'too_soon' THEN 'The last action was too recent'
    WHEN 'just_bought' THEN 'The customer bought recently, so no discount'
    WHEN 'not_live' THEN 'The offer is not live' WHEN 'not_started' THEN 'The offer has not started yet' WHEN 'ended' THEN 'The offer has ended'
    WHEN 'not_allowed' THEN 'The policy does not allow this type of action'
    WHEN 'other_channel' THEN 'The offer is for another channel' WHEN 'other_place' THEN 'The offer is for another place'
    WHEN 'budget' THEN 'The offer''s budget is used or held for other customers' WHEN 'stock' THEN 'All uses of this offer are taken or held for other customers'
    WHEN 'voucher_not_live' THEN 'The voucher is not live' WHEN 'voucher_stock' THEN 'There are no voucher codes left'
    WHEN 'customer_limit' THEN 'The customer has used this offer as often as allowed' WHEN 'offer_too_soon' THEN 'The customer had this offer too recently'
    WHEN 'audience' THEN 'The customer is not in the offer''s audience' WHEN 'tier' THEN 'The offer is for another loyalty tier'
    WHEN 'members_only' THEN 'The offer is for active loyalty members' WHEN 'rules' THEN 'The customer does not match the offer''s rules'
    WHEN 'rules_unreadable' THEN 'The offer''s rules use a field the engine does not use, such as gender, or cannot be read'
    WHEN 'cart' THEN 'The cart is below the offer''s minimum' WHEN 'cost_unknown' THEN 'The cost of the offer is unknown: set its cost per use, or the typical order value in the policy'
    WHEN 'margin' THEN 'The offer would leave less margin than the policy allows'
    WHEN 'less_gain' THEN 'Expected to earn less than the chosen action' WHEN 'loss' THEN 'Expected to cost more than it brings in' WHEN 'unsure' THEN 'It may help, but the results so far are not clear enough'
    ELSE p_code END;
$$;

-- ---- The engine --------------------------------------------------------------------------------------------------------
-- Leaves one row per customer in pg_temp._dc_c. p_live: reserve and record. p_now: the moment (tests, replays).
CREATE OR REPLACE FUNCTION public.decision__run(p_tenant UUID, p_env TEXT, p_policy UUID, p_customers UUID[], p_ctx JSONB, p_live BOOLEAN, p_key TEXT, p_now TIMESTAMPTZ DEFAULT now())
RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  pol public.offer_decision_policies%ROWTYPE; s JSONB := '{}'; ctx JSONB := coalesce(p_ctx, '{}');
  v_ch TEXT := coalesce(nullif(lower(btrim(ctx ->> 'channel')), ''), 'any'); v_place TEXT; v_fixed UUID := nullif(ctx ->> 'offer_id', '')::uuid;
  v_msg TEXT[] := ARRAY['web_push', 'email', 'whatsapp', 'sms', 'rcs'];
  v_buy TEXT; v_amt TEXT; v_aov NUMERIC; v_typical NUMERIC; v_margin NUMERIC; v_floor NUMERIC; v_ship NUMERIC; v_eps DOUBLE PRECISION; v_hold NUMERIC; v_win INT; v_keep INT;
  v_max INT; v_period INT; v_gap NUMERIC; v_cool INT; v_mingain NUMERIC; v_goal TEXT := 'margin'; v_acts TEXT[]; v_links BOOLEAN := FALSE;
  v_models JSONB; r RECORD; n INT; v_round INT := 0; k CONSTANT DOUBLE PRECISION := 40;
BEGIN
  p_customers := array_remove(p_customers, NULL);
  IF coalesce(cardinality(p_customers), 0) = 0 THEN RETURN 0; END IF;
  IF cardinality(p_customers) > 5000 THEN RAISE EXCEPTION 'at most 5,000 customers at a time' USING ERRCODE = 'check_violation'; END IF;
  IF p_policy IS NOT NULL THEN
    SELECT * INTO pol FROM public.offer_decision_policies WHERE id = p_policy AND tenant_id = p_tenant AND environment = p_env;
    IF NOT FOUND THEN RAISE EXCEPTION 'Decision policy not found in this workspace' USING ERRCODE = 'P0002'; END IF;
    s := coalesce(pol.settings, '{}'); v_goal := pol.goal;
    SELECT EXISTS (SELECT 1 FROM public.offer_policy_links WHERE policy_id = pol.id) INTO v_links;
  ELSIF v_fixed IS NULL THEN RAISE EXCEPTION 'Choose a decision policy or an offer' USING ERRCODE = 'check_violation';
  END IF;
  IF v_ch = 'any' THEN v_ch := coalesce(nullif(lower(pol.channel), ''), 'any'); END IF;
  IF v_ch IN ('all', 'journey') THEN v_ch := 'any'; ELSIF v_ch = 'push' THEN v_ch := 'web_push'; END IF;
  IF NOT (v_ch = 'any' OR v_ch = ANY (v_msg) OR v_ch IN ('web', 'website', 'landing_page', 'pwa', 'app', 'in_app', 'form', 'pos')) THEN      -- a misspelled channel would skip the permission check
    RAISE EXCEPTION 'The channel "%" is not known', left(v_ch, 40) USING ERRCODE = 'check_violation'; END IF;
  v_place := coalesce(nullif(nullif(lower(ctx ->> 'placement'), ''), 'any'), nullif(lower(pol.placement), ''), 'any');
  v_acts := coalesce(pol.allowed_actions, ARRAY['offer', 'voucher', 'points_bonus']);
  IF ctx ->> 'only_offers' = 'true' THEN v_acts := ARRAY(SELECT unnest(v_acts) EXCEPT SELECT unnest(ARRAY['tier_nudge', 'expiry_nudge'])); END IF;    -- a message about an offer cannot carry a reminder
  v_typical := decision__num(s, 'typical_order_value', NULL, 1, 100000000); v_margin := decision__num(s, 'margin_pct', NULL, 1, 100) / 100;
  v_floor := decision__num(s, 'min_margin_pct', NULL, 0, 100) / 100; v_ship := decision__num(s, 'shipping_cost', NULL, 0, 1000000);
  v_eps := decision__num(s, 'exploration_rate', CASE WHEN p_policy IS NULL THEN 0 ELSE 0.1 END, 0, 0.2); v_hold := decision__num(s, 'holdout_percent', 0, 0, 50);
  v_win := decision__num(s, 'window_days', 7, 1, 60); v_keep := decision__num(s, 'reserve_days', 14, 1, 180);
  v_max := decision__num(s, 'max_actions', NULL, 1, 1000); v_period := decision__num(s, 'period_days', 30, 1, 365);
  v_gap := decision__num(s, 'min_gap_hours', decision__num(s, 'frequency_cap_hours', 0, 0, 8760), 0, 8760); v_cool := decision__num(s, 'cooldown_days', 0, 0, 365);
  v_mingain := decision__num(s, 'min_gain', 0, 0, 1000000);
  IF NOT p_live THEN v_eps := 0; END IF;

  CREATE TEMP TABLE IF NOT EXISTS pg_temp._dc_c (customer_id UUID PRIMARY KEY, pos INT, decision_id UUID, repeat BOOLEAN DEFAULT FALSE, blocked TEXT, reach TEXT[], best TEXT, cart NUMERIC,
    profile JSONB, f JSONB, stage TEXT, orders INT, share DOUBLE PRECISION, ov NUMERIC, v NUMERIC, usual DOUBLE PRECISION, p0 DOUBLE PRECISION, base DOUBLE PRECISION, n0 DOUBLE PRECISION, member_program UUID, tier TEXT,
    point_value NUMERIC, to_next INT, next_tier TEXT, next_span INT, expiring INT, control BOOLEAN, u DOUBLE PRECISION, arm TEXT, intended TEXT, prob DOUBLE PRECISION, explored BOOLEAN DEFAULT FALSE, reason TEXT,
    code_id UUID, code TEXT, code_expires TIMESTAMPTZ, settled BOOLEAN DEFAULT FALSE) ON COMMIT DROP;
  CREATE TEMP TABLE IF NOT EXISTS pg_temp._dc_o (id UUID PRIMARY KEY, o public.loyalty_offers, problem TEXT, budget_room NUMERIC, count_room INT, per_customer INT) ON COMMIT DROP;
  CREATE TEMP TABLE IF NOT EXISTS pg_temp._dc_a (customer_id UUID, arm TEXT, action TEXT, kind TEXT, offer_id UUID, channel TEXT, cost NUMERIC, depth DOUBLE PRECISION, priority INT, problem TEXT,
    p1 DOUBLE PRECISION, ev DOUBLE PRECISION, sd DOUBLE PRECISION, n_data DOUBLE PRECISION, model BOOLEAN DEFAULT FALSE, ts DOUBLE PRECISION, PRIMARY KEY (customer_id, arm)) ON COMMIT DROP;
  TRUNCATE pg_temp._dc_c, pg_temp._dc_o, pg_temp._dc_a;

  -- One decision at a time per customer: limits also hold when two requests arrive together. Same order for everyone: customers, offers, vouchers.
  IF p_live THEN PERFORM 1 FROM public.customers c WHERE c.id = ANY (p_customers) AND c.tenant_id = p_tenant ORDER BY c.id FOR NO KEY UPDATE; END IF;

  SELECT x.event_type, x.amount_property INTO v_buy, v_amt FROM public.audience_semantic_roles x WHERE x.tenant_id = p_tenant AND x.environment = p_env AND x.role = 'purchase';
  SELECT round(sum(revenue) / nullif(sum(orders), 0), 2) INTO v_aov FROM public.customer_metrics WHERE tenant_id = p_tenant AND environment = p_env AND orders > 0 AND revenue > 0 AND revenue <= 9999999999
    AND (SELECT count(*) FROM (SELECT 1 FROM public.customer_metrics WHERE tenant_id = p_tenant AND environment = p_env AND orders > 0 AND revenue > 0 LIMIT 20) z) >= 20;
  v_aov := coalesce(v_aov, v_typical);

  -- 1. What is known about each customer, at p_now.
  INSERT INTO pg_temp._dc_c (customer_id, pos, blocked, reach, best, cart, profile, f, stage, orders, share, ov, usual, member_program, tier, point_value, to_next, next_tier, next_span, expiring, control, u)
  SELECT x.id, x.pos,
    CASE WHEN c.id IS NULL OR c.deleted_at IS NOT NULL OR c.status IN ('merged', 'deleted') THEN 'customer_missing'
      WHEN ex.all_channels THEN 'opted_out'
      WHEN v_ch = ANY (v_msg) AND NOT v_ch = ANY (ch.reach) THEN 'no_consent'
      WHEN v_ch = 'any' AND cardinality(ch.reach) = 0 THEN 'no_channel'
      WHEN had.n >= v_max THEN 'too_many'
      WHEN v_gap > 0 AND had.last > p_now - v_gap * interval '1 hour' THEN 'too_soon' END,
    ch.reach, CASE WHEN v_ch <> 'any' THEN v_ch ELSE bc.best END, crt.cart,
    jsonb_build_object('city', c.city, 'state', c.state, 'country', c.country, 'pincode', c.pincode, 'status', c.status, 'email', c.email, 'mobile', c.mobile, 'created_at', c.created_at,
      'consent_email', c.consent_email, 'consent_sms', c.consent_sms, 'consent_whatsapp', c.consent_whatsapp, 'loyalty_points', lm.points_balance, 'lifetime_points', lm.lifetime_points, 'loyalty_status', lm.status),
    jsonb_strip_nulls(jsonb_build_object('orders', b.orders, 'revenue', b.revenue, 'days_since_order', b.days, 'order_value', CASE WHEN b.orders > 0 AND b.revenue > 0 THEN round(b.revenue / b.orders, 2) END,
      'usual_gap_days', round(b.gap), 'usual_rate', round(b.usual::numeric, 4), 'active_days_30', m.active_days_30d, 'days_known', greatest(p_now::date - c.created_at::date, 0), 'member', lm.id IS NOT NULL,
      'tier', lm.tier_name, 'points', lm.points_balance, 'points_to_next_tier', lm.to_next, 'next_tier', lm.next_name, 'points_expiring_30d', nullif(lm.expiring, 0),
      'discount_share', CASE WHEN b.orders > 0 THEN round(least(vr.n::numeric / b.orders, 1), 2) END, 'actions_30d', had.n30, 'cart', crt.cart, 'data_until', m.computed_at)),
    decision__stage(b.orders, b.days, b.gap), b.orders, CASE WHEN b.orders > 0 THEN least(vr.n::float8 / b.orders, 1) END,
    -- order value: the cart, or the customer's own average pulled towards the workspace's (as if three more orders)
    coalesce(crt.cart, CASE WHEN b.orders > 0 AND b.revenue > 0 THEN CASE WHEN v_aov IS NULL THEN b.revenue / b.orders ELSE (b.revenue + 3 * v_aov) / (b.orders + 3) END ELSE v_aov END),
    b.usual, lm.program_id, lm.tier_slug, lm.point_value, lm.to_next, lm.next_name, lm.span, lm.expiring,
    v_hold > 0 AND decision__bucket(pol.holdout_salt, x.id) < v_hold * 100, random()
  FROM (SELECT i AS id, min(o)::int AS pos FROM unnest(p_customers) WITH ORDINALITY u(i, o) GROUP BY i) x
  LEFT JOIN public.customers c ON c.id = x.id AND c.tenant_id = p_tenant AND c.environment = p_env
  LEFT JOIN public.customer_metrics m ON m.tenant_id = p_tenant AND m.environment = p_env AND m.customer_id = c.id
  CROSS JOIN LATERAL (SELECT CASE WHEN jsonb_typeof(ctx -> 'carts') = 'object' THEN decision__num(ctx -> 'carts', x.id::text, NULL, 0, 100000000) ELSE decision__num(ctx, 'cart_value', NULL, 0, 100000000) END AS cart) crt
  LEFT JOIN LATERAL (SELECT count(*)::int AS n, coalesce(sum(public.loyalty__amount(e.properties ->> v_amt)), 0) AS amt, max(e.timestamp) AS last FROM public.events e      -- orders after the last nightly count
    WHERE v_buy IS NOT NULL AND e.tenant_id = p_tenant AND e.environment = p_env AND e.customer_id = c.id AND e.event_type = v_buy AND e.timestamp > coalesce(m.computed_at, p_now - interval '3 days') AND e.timestamp <= p_now) nw ON TRUE
  CROSS JOIN LATERAL (SELECT CASE WHEN m.customer_id IS NOT NULL OR nw.n > 0 THEN coalesce(m.orders, 0) + nw.n END AS orders, CASE WHEN m.revenue BETWEEN 0 AND 9999999999 THEN m.revenue ELSE 0 END + nw.amt AS revenue,
    p_now::date - greatest(m.last_purchase_at, nw.last::date) AS days, coalesce(m.first_purchase_at, nw.last::date) AS first, greatest(m.last_purchase_at, nw.last::date) AS last) b0
  CROSS JOIN LATERAL (SELECT b0.orders, b0.revenue, b0.days, CASE WHEN b0.orders >= 2 AND b0.last > b0.first THEN (b0.last - b0.first)::numeric / (b0.orders - 1) END AS gap) b1
  CROSS JOIN LATERAL (SELECT b1.*, CASE WHEN b1.gap IS NOT NULL THEN (1 - exp(-7 / greatest(b1.gap, 1)::float8)) * exp(-greatest(b1.days - 2 * b1.gap, 0)::float8 / greatest(2 * b1.gap, 1)::float8) END AS usual) b
  LEFT JOIN LATERAL (SELECT bool_or(e.channel IS NULL) AS all_channels, array_agg(e.channel) AS off FROM public.exclusions e WHERE e.tenant_id = p_tenant AND e.customer_id = c.id
    AND e.start_date <= p_now::date AND (e.end_date IS NULL OR e.end_date >= p_now::date)) ex ON TRUE
  CROSS JOIN LATERAL (SELECT array_remove(ARRAY[
      CASE WHEN EXISTS (SELECT 1 FROM public.web_push_subscribers w WHERE w.tenant_id = p_tenant AND w.environment = p_env AND w.customer_id = c.id AND w.subscription_status = 'active' AND coalesce(w.permission_status, 'granted') = 'granted') THEN 'web_push' END,
      CASE WHEN c.consent_email AND position('@' IN coalesce(c.email, '')) > 0 THEN 'email' END,
      CASE WHEN c.consent_whatsapp AND length(regexp_replace(coalesce(c.mobile, ''), '\D', '', 'g')) >= 7 THEN 'whatsapp' END,
      CASE WHEN c.consent_sms AND length(regexp_replace(coalesce(c.mobile, ''), '\D', '', 'g')) >= 7 THEN 'sms' END,
      CASE WHEN c.consent_sms AND NOT 'sms' = ANY (coalesce(ex.off, '{}')) AND length(regexp_replace(coalesce(c.mobile, ''), '\D', '', 'g')) >= 7 THEN 'rcs' END], NULL) AS r0) r0
  CROSS JOIN LATERAL (SELECT coalesce(array_agg(y ORDER BY i), '{}') AS reach FROM unnest(r0.r0) WITH ORDINALITY z(y, i) WHERE NOT y = ANY (coalesce(array_remove(ex.off, NULL), '{}'))) ch
  LEFT JOIN LATERAL (SELECT y AS best FROM unnest(ch.reach) WITH ORDINALITY z(y, i) LEFT JOIN LATERAL (SELECT count(*) FILTER (WHERE g.event = 'clicked') AS c, count(*) FILTER (WHERE g.event = 'delivered') AS d
      FROM public.engagement_log g WHERE g.customer_id = c.id AND g.channel = y AND g.timestamp > p_now - interval '90 days') h ON TRUE
    WHERE v_ch = 'any' ORDER BY (h.c + 1.0) / (h.d + 20) DESC, i LIMIT 1) bc ON TRUE
  LEFT JOIN LATERAL (SELECT count(*) FILTER (WHERE d.decided_at > p_now - make_interval(days => v_period))::int AS n, count(*) FILTER (WHERE d.decided_at > p_now - interval '30 days')::int AS n30, max(d.decided_at) AS last
    FROM public.customer_decisions d WHERE d.customer_id = c.id AND d.arm <> 'none' AND d.status NOT IN ('released', 'void') AND d.decided_at > p_now - make_interval(days => greatest(v_period, 30, ceil(v_gap / 24)::int)) AND d.decided_at <= p_now) had ON TRUE
  LEFT JOIN LATERAL (SELECT count(*) AS n FROM public.voucher_redemptions v WHERE v.customer_id = c.id AND v.reversed_at IS NULL AND v.created_at <= p_now) vr ON TRUE
  LEFT JOIN LATERAL (SELECT l.*, t.slug AS tier_slug, t.name AS tier_name, decision__num(p.settings, 'point_value', NULL, 0, 1000000) AS point_value, nt.min_points - bs.pts AS to_next, nt.name AS next_name,
      nt.min_points - coalesce(t.min_points, 0) AS span, (SELECT coalesce(sum(y.remaining), 0)::int FROM public.loyalty_points_ledger y WHERE y.member_id = l.id AND y.remaining > 0 AND y.expires_at > p_now AND y.expires_at <= p_now + interval '30 days') AS expiring
    FROM public.loyalty_members l JOIN public.loyalty_programs p ON p.id = l.program_id AND p.status = 'active' LEFT JOIN public.loyalty_tiers t ON t.id = l.tier_id
    CROSS JOIN LATERAL (SELECT CASE WHEN nullif(p.settings ->> 'tier_window_days', '') IS NULL THEN l.lifetime_points ELSE (SELECT coalesce(sum(y.qualifying), 0)::int FROM public.loyalty_points_ledger y
      WHERE y.member_id = l.id AND y.created_at > p_now - make_interval(days => (p.settings ->> 'tier_window_days')::int)) END AS pts) bs
    LEFT JOIN LATERAL (SELECT z.* FROM public.loyalty_tiers z WHERE z.program_id = p.id AND z.min_points > bs.pts ORDER BY z.min_points LIMIT 1) nt ON TRUE
    WHERE l.customer_id = c.id AND l.status = 'active' ORDER BY l.enrolled_at LIMIT 1) lm ON TRUE;

  -- The same request again: the first answer stands.
  IF p_live THEN
    UPDATE pg_temp._dc_c x SET repeat = TRUE, settled = TRUE, decision_id = d.id FROM public.customer_decisions d
    WHERE d.tenant_id = p_tenant AND d.environment = p_env AND d.dedupe_key = p_key || ':' || x.customer_id;
  END IF;

  -- 2. Offers, and what stops each one for everybody. Locked first when something can run out.
  IF p_live THEN
    PERFORM 1 FROM public.loyalty_offers o WHERE o.tenant_id = p_tenant AND o.environment = p_env AND o.status = 'active' AND (o.budget_total IS NOT NULL OR o.max_redemptions IS NOT NULL OR o.voucher_campaign_id IS NOT NULL)
      AND (o.id = v_fixed OR (v_fixed IS NULL AND (NOT v_links OR EXISTS (SELECT 1 FROM public.offer_policy_links l WHERE l.policy_id = pol.id AND l.offer_id = o.id)))) ORDER BY o.id FOR UPDATE;
    PERFORM 1 FROM public.coupon_campaigns k JOIN public.loyalty_offers o ON o.voucher_campaign_id = k.id WHERE o.tenant_id = p_tenant AND o.environment = p_env AND o.status = 'active'
      AND (o.id = v_fixed OR (v_fixed IS NULL AND (NOT v_links OR EXISTS (SELECT 1 FROM public.offer_policy_links l WHERE l.policy_id = pol.id AND l.offer_id = o.id)))) ORDER BY k.id FOR UPDATE OF k;
  END IF;
  INSERT INTO pg_temp._dc_o (id, o, problem, budget_room, count_room, per_customer)
  SELECT o.id, o,
    CASE WHEN o.ends_at < greatest(p_now, coalesce((ctx ->> 'send_at')::timestamptz, p_now)) OR o.status = 'expired' THEN 'ended' WHEN o.starts_at > p_now OR o.status = 'scheduled' THEN 'not_started' WHEN o.status <> 'active' THEN 'not_live'
      WHEN NOT (CASE WHEN o.offer_type IN ('points_bonus', 'tier_upgrade') THEN 'points_bonus' WHEN o.voucher_campaign_id IS NOT NULL THEN 'voucher' ELSE 'offer' END = ANY (v_acts)) THEN 'not_allowed'
      WHEN v_place <> 'any' AND o.placement NOT IN ('any', v_place) THEN 'other_place'
      WHEN o.voucher_campaign_id IS NOT NULL AND (k.id IS NULL OR k.status <> 'active' OR k.starts_at > p_now OR k.expires_at <= p_now) THEN 'voucher_not_live'
      WHEN least(o.budget_total - o.budget_spent, vb.room) - o.budget_reserved <= 0 THEN 'budget' WHEN o.max_redemptions - o.redemption_count - o.reserved_count <= 0 THEN 'stock'
      WHEN vs.room <= 0 THEN 'voucher_stock' END,
    least(o.budget_total - o.budget_spent, vb.room) - o.budget_reserved, least(o.max_redemptions - o.redemption_count - o.reserved_count, vs.room), least(o.max_per_customer, CASE WHEN k.id IS NOT NULL THEN k.max_redemptions_per_customer END)
  FROM public.loyalty_offers o LEFT JOIN public.coupon_campaigns k ON k.id = o.voucher_campaign_id
  LEFT JOIN LATERAL (SELECT least(CASE WHEN k.code_source = 'uploaded' AND NOT k.is_generic THEN (SELECT count(*) FROM public.coupon_codes d WHERE d.campaign_id = k.id AND NOT d.is_claimed AND NOT d.is_redeemed AND d.voided_at IS NULL) END,
      CASE WHEN k.max_total_redemptions IS NOT NULL THEN k.max_total_redemptions - CASE WHEN k.is_generic THEN (SELECT count(*) FROM public.voucher_redemptions v WHERE v.campaign_id = k.id AND v.reversed_at IS NULL)
        ELSE (SELECT count(*) FROM public.coupon_codes d WHERE d.campaign_id = k.id AND d.voided_at IS NULL AND (d.is_redeemed OR (d.is_claimed AND (d.expires_at IS NULL OR d.expires_at > p_now)))) END END)::int AS room) vs ON k.id IS NOT NULL
  LEFT JOIN LATERAL (SELECT k.budget_cap - coalesce(sum(v.discount), 0) AS room FROM public.voucher_redemptions v WHERE v.campaign_id = k.id AND v.reversed_at IS NULL) vb ON k.budget_cap IS NOT NULL      -- the voucher's own budget
  WHERE o.tenant_id = p_tenant AND o.environment = p_env AND CASE WHEN v_fixed IS NOT NULL THEN o.id = v_fixed
    WHEN v_links THEN EXISTS (SELECT 1 FROM public.offer_policy_links l WHERE l.policy_id = pol.id AND l.offer_id = o.id) ELSE o.status IN ('active', 'scheduled') END;
  IF v_fixed IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pg_temp._dc_o) THEN RAISE EXCEPTION 'Offer not found in this workspace' USING ERRCODE = 'P0002'; END IF;

  -- 3. Every customer × offer, with cost and the first rule that stops it.
  INSERT INTO pg_temp._dc_a (customer_id, arm, action, kind, offer_id, channel, cost, depth, priority, problem)
  SELECT c.customer_id, 'offer:' || w.id, CASE WHEN (w.o).offer_type IN ('points_bonus', 'tier_upgrade') THEN 'points_bonus' WHEN (w.o).voucher_campaign_id IS NOT NULL THEN 'voucher' ELSE 'offer' END, kd.kind, w.id,
    CASE WHEN v_ch = 'any' AND oc.ch <> 'any' THEN oc.ch ELSE c.best END, m.cost, CASE WHEN spend.ov > 0 THEN (m.cost / spend.ov)::float8 END, (w.o).priority,
    CASE WHEN w.problem IS NOT NULL THEN w.problem
      WHEN oc.ch <> 'any' AND ((v_ch <> 'any' AND oc.ch <> v_ch AND NOT (v_ch IN ('web', 'website') AND oc.ch IN ('web', 'website'))) OR (v_ch = 'any' AND oc.ch = ANY (v_msg) AND NOT oc.ch = ANY (c.reach))) THEN 'other_channel'
      WHEN kd.kind = 'points' AND c.member_program IS NULL THEN 'members_only'
      WHEN (w.o).program_id IS NOT NULL AND kd.kind = 'points' AND (w.o).program_id <> c.member_program THEN 'members_only'
      WHEN nullif((w.o).required_tier_slug, '') IS NOT NULL AND lower((w.o).required_tier_slug) IS DISTINCT FROM lower(c.tier) THEN 'tier'
      WHEN (w.o).audience_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.cohort_members cm WHERE cm.tenant_id = p_tenant AND cm.cohort_id = (w.o).audience_id AND cm.customer_id = c.customer_id) THEN 'audience'
      WHEN ru.ok IS NULL THEN 'rules_unreadable' WHEN NOT ru.ok THEN 'rules'
      WHEN c.cart IS NOT NULL AND c.cart < greatest((w.o).min_purchase, k.min_cart_value) THEN 'cart'
      WHEN v_cool > 0 AND kd.kind = 'discount' AND (c.f ->> 'days_since_order')::int < v_cool THEN 'just_bought'
      WHEN w.per_customer IS NOT NULL AND (SELECT count(*) FROM public.customer_decisions d WHERE d.customer_id = c.customer_id AND d.offer_id = w.id AND d.status = 'redeemed')
        >= w.per_customer THEN 'customer_limit'
      WHEN (w.o).voucher_campaign_id IS NOT NULL AND (SELECT count(*) FROM public.voucher_redemptions v WHERE v.campaign_id = (w.o).voucher_campaign_id AND v.customer_id = c.customer_id AND v.reversed_at IS NULL) >= w.per_customer THEN 'customer_limit'
      WHEN (w.o).frequency_cap_hours > 0 AND EXISTS (SELECT 1 FROM public.customer_decisions d WHERE d.customer_id = c.customer_id AND d.offer_id = w.id AND d.arm <> 'none' AND d.status NOT IN ('released', 'void')
        AND d.decided_at > p_now - make_interval(hours => (w.o).frequency_cap_hours) AND d.decided_at <= p_now) THEN 'offer_too_soon'
      WHEN m.cost IS NULL OR (spend.ov IS NULL AND v_fixed IS NULL) THEN 'cost_unknown'
      WHEN v_floor IS NOT NULL AND (v_margin IS NULL OR spend.ov IS NULL) THEN 'cost_unknown'
      WHEN v_floor IS NOT NULL AND v_margin - m.cost / spend.ov < v_floor THEN 'margin'
      WHEN w.budget_room IS NOT NULL AND m.cost > w.budget_room THEN 'budget' END
  FROM pg_temp._dc_c c CROSS JOIN pg_temp._dc_o w LEFT JOIN public.coupon_campaigns k ON k.id = (w.o).voucher_campaign_id
  CROSS JOIN LATERAL (SELECT CASE (w.o).channel WHEN 'push' THEN 'web_push' WHEN 'all' THEN 'any' WHEN 'journey' THEN 'any' ELSE (w.o).channel END AS ch) oc
  CROSS JOIN LATERAL (SELECT CASE WHEN (w.o).offer_type IN ('points_bonus', 'tier_upgrade') THEN 'points' ELSE 'discount' END AS kind) kd
  CROSS JOIN LATERAL (SELECT CASE WHEN c.cart IS NULL THEN greatest(c.ov, CASE WHEN c.ov IS NOT NULL THEN greatest((w.o).min_purchase, k.min_cart_value) END) ELSE c.ov END AS ov) spend
  CROSS JOIN LATERAL (SELECT decision__rules_ok((w.o).eligibility_rules, c.profile) AS ok) ru
  CROSS JOIN LATERAL (SELECT round(CASE
      WHEN (w.o).offer_type = 'discount_percent' THEN least(spend.ov * (w.o).offer_value / 100, (w.o).max_discount)
      WHEN (w.o).cost_per_use IS NOT NULL THEN (w.o).cost_per_use
      WHEN (w.o).offer_type = 'discount_fixed' THEN least((w.o).offer_value, spend.ov)
      WHEN (w.o).offer_type = 'free_shipping' THEN v_ship
      WHEN (w.o).offer_type = 'points_bonus' THEN (w.o).offer_value * c.point_value END, 2) AS cost) m
  WHERE c.blocked IS NULL AND NOT c.settled;

  IF v_fixed IS NULL THEN     -- loyalty reminders cost nothing
    INSERT INTO pg_temp._dc_a (customer_id, arm, action, kind, channel, cost, depth, priority)
    SELECT c.customer_id, x.arm, x.arm, 'nudge', c.best, 0, 0, 50 FROM pg_temp._dc_c c CROSS JOIN LATERAL (VALUES
      ('tier_nudge', c.to_next > 0 AND c.to_next <= 0.2 * c.next_span), ('expiry_nudge', c.expiring > 0)) x(arm, ok)
    WHERE c.blocked IS NULL AND NOT c.settled AND x.ok AND x.arm = ANY (v_acts);
  END IF;

  -- 4. Chance of an order without and with the action.
  SELECT coalesce(jsonb_object_agg(kind, to_jsonb(weights)), '{}') INTO v_models FROM public.decision_models WHERE tenant_id = p_tenant AND environment = p_env AND status = 'active';
  UPDATE pg_temp._dc_c c SET n0 = st.t, base = (decision__prior_rate(c.stage, 7) * st.k0 + st.s) / (st.k0 + st.t),      -- the assumption fades fast: otherwise it would look like an effect of the offers
    v = CASE WHEN v_goal = 'margin' THEN c.ov * coalesce(v_margin, 1) ELSE c.ov END
  FROM pg_temp._dc_c y LEFT JOIN public.decision_stats d ON d.tenant_id = p_tenant AND d.environment = p_env AND d.stage = y.stage AND d.arm = 'none'
  CROSS JOIN LATERAL (SELECT coalesce(d.trials, 0) AS t, coalesce(d.successes, 0) AS s, k * k / (k + coalesce(d.trials, 0)) AS k0) st WHERE y.customer_id = c.customer_id;
  UPDATE pg_temp._dc_c c SET p0 = least(greatest(CASE
      WHEN v_models ? 'none' THEN decision__score(ARRAY(SELECT jsonb_array_elements_text(v_models -> 'none')::float8), decision__vector(c.f, c.stage, 0))
      WHEN c.usual IS NOT NULL THEN c.base + (c.usual - c.base) * (c.orders / (c.orders + 3.0)) * (200 / (200 + c.n0)) ELSE c.base END, 0.0005), 0.9) WHERE TRUE;      -- Supabase refuses an UPDATE without WHERE
  UPDATE pg_temp._dc_a a SET n_data = z.n, model = v_models ? 'none', p1 = decision__window(least(z.p1, 0.95), v_win), ev = decision__window(least(z.p1, 0.95), v_win) * z.net - decision__window(c.p0, v_win) * c.v,
    sd = z.sd * z.net * v_win / 7.0 * power(1 - least(z.p1, 0.95), v_win / 7.0 - 1)
  FROM pg_temp._dc_a a2 JOIN pg_temp._dc_c c ON c.customer_id = a2.customer_id LEFT JOIN pg_temp._dc_o w ON w.id = a2.offer_id
  LEFT JOIN LATERAL (SELECT z.t * q0.w AS t, z.s * q0.w AS s, z.kt * q0.w AS kt, z.ks * q0.w AS ks
    FROM (SELECT coalesce(sum(d.trials) FILTER (WHERE d.arm = a2.arm), 0) AS t, coalesce(sum(d.successes) FILTER (WHERE d.arm = a2.arm), 0) AS s,
      coalesce(sum(d.trials) FILTER (WHERE d.arm <> a2.arm), 0) AS kt, coalesce(sum(d.successes) FILTER (WHERE d.arm <> a2.arm), 0) AS ks
      FROM public.decision_stats d WHERE d.tenant_id = p_tenant AND d.environment = p_env AND d.stage = c.stage AND d.kind = a2.kind) z
    CROSS JOIN LATERAL (SELECT least(1, 10 * c.n0 / greatest(z.t + z.kt, 1)) AS w) q0) d ON TRUE   -- results count only as far as there is a control group to compare with
  CROSS JOIN LATERAL (SELECT decision__prior_lift(c.stage, a2.kind, a2.depth, c.share, c.orders) * CASE WHEN (w.o).offer_type = 'free_shipping' THEN 1.15 ELSE 1 END
      * CASE WHEN c.cart IS NULL AND (w.o).min_purchase > c.ov THEN 0.5 ELSE 1 END AS lift, least(d.kt * 0.1, k) AS kw) q
  CROSS JOIN LATERAL (SELECT (c.base * (1 + q.lift) * k + CASE WHEN d.kt > 0 THEN d.ks / d.kt * q.kw ELSE 0 END + d.s) / (k + q.kw + d.t) AS rate, k + q.kw + d.t AS nn, d.t + d.kt AS n) po
  CROSS JOIN LATERAL (SELECT po.n, c.p0 * po.rate / c.base AS p1,        -- the trained model says who buys anyway; the effect of an action comes only from the comparison with the control group
      c.p0 / c.base * sqrt(po.rate * (1 - least(po.rate, 0.99)) / (po.nn + 1) + power(po.rate / c.base * (1 - k / po.nn), 2) * c.base * (1 - c.base) / (k + c.n0 + 1)) AS sd, (c.v - CASE WHEN v_goal = 'orders' THEN 0 ELSE a2.cost END)::float8 AS net) z
  WHERE a.customer_id = a2.customer_id AND a.arm = a2.arm AND a.problem IS NULL;

  -- 5 and 6. Choose; when an offer runs out, the customers with the least to gain choose again.
  UPDATE pg_temp._dc_c SET settled = TRUE, arm = 'none', intended = 'none', reason = blocked, prob = 1 WHERE blocked IS NOT NULL AND NOT settled;
  LOOP
    v_round := v_round + 1;
    UPDATE pg_temp._dc_c c SET intended = g.arm, reason = g.reason, prob = 1, explored = FALSE
    FROM (SELECT c2.customer_id, coalesce(b.arm, 'none') AS arm, CASE WHEN b.arm IS NOT NULL THEN CASE WHEN v_fixed IS NULL THEN 'best' ELSE 'fixed' END WHEN any_ok.ok THEN 'nothing_better' ELSE 'no_options' END AS reason
      FROM pg_temp._dc_c c2 LEFT JOIN LATERAL (SELECT a.arm FROM pg_temp._dc_a a WHERE a.customer_id = c2.customer_id AND a.problem IS NULL AND (v_fixed IS NOT NULL OR a.ev > v_mingain + least(1, c2.n0 / 200) * coalesce(a.sd, 0)) ORDER BY a.ev DESC NULLS LAST, a.priority DESC, a.arm LIMIT 1) b ON TRUE
      CROSS JOIN LATERAL (SELECT EXISTS (SELECT 1 FROM pg_temp._dc_a a WHERE a.customer_id = c2.customer_id AND a.problem IS NULL) AS ok) any_ok WHERE NOT c2.settled) g
    WHERE c.customer_id = g.customer_id;
    IF v_eps > 0 AND v_fixed IS NULL THEN
      -- Thompson sampling: in 20 draws of what each action might really be worth, how often is it the best? (each action keeps a small share)
      WITH safe AS (SELECT a.customer_id, a.arm, a.ev, a.sd FROM pg_temp._dc_a a JOIN pg_temp._dc_c c USING (customer_id) WHERE NOT c.settled AND a.problem IS NULL AND a.ev > -0.01 * c.ov
          UNION ALL SELECT c.customer_id, 'none', v_mingain::float8, 0 FROM pg_temp._dc_c c WHERE NOT c.settled),
      draws AS (SELECT s1.customer_id, s1.arm, row_number() OVER (PARTITION BY s1.customer_id, g ORDER BY s1.ev + s1.sd * sqrt(-2 * ln(1 - random())) * cos(2 * pi() * random()) DESC) AS rk FROM safe s1 CROSS JOIN generate_series(1, 20) g),
      won AS (SELECT customer_id, arm, count(*) FILTER (WHERE rk = 1) AS w FROM draws GROUP BY 1, 2),
      mix AS (SELECT w.customer_id, w.arm, (1 - v_eps) * (w.arm = c.intended)::int + v_eps * (w.w + 0.5) / (20 + 0.5 * count(*) OVER (PARTITION BY w.customer_id)) AS p, c.u, c.intended FROM won w JOIN pg_temp._dc_c c USING (customer_id)),
      cum AS (SELECT m.*, sum(p) OVER (PARTITION BY customer_id ORDER BY (arm = intended) DESC, arm) AS hi FROM mix m),
      pick AS (SELECT DISTINCT ON (customer_id) customer_id, arm, p FROM cum WHERE hi >= u * 0.999999999 ORDER BY customer_id, hi)
      UPDATE pg_temp._dc_c c SET prob = p.p, explored = p.arm <> c.intended, reason = CASE WHEN p.arm = c.intended THEN c.reason ELSE 'explore' END, intended = p.arm
      FROM pick p WHERE p.customer_id = c.customer_id AND NOT c.settled;
    END IF;
    n := 0;      -- the control group stands in the same queue without using anything up, so both groups are cut off at the same point
    WITH want AS (SELECT c.customer_id, a.arm, w.budget_room, w.count_room, coalesce(sum(a.cost) FILTER (WHERE NOT c.control) OVER o, 0) + CASE WHEN c.control THEN a.cost ELSE 0 END AS cost_sum, count(*) FILTER (WHERE NOT c.control) OVER o + c.control::int AS cnt
        FROM pg_temp._dc_c c JOIN pg_temp._dc_a a ON a.customer_id = c.customer_id AND a.arm = c.intended JOIN pg_temp._dc_o w ON w.id = a.offer_id
        WHERE NOT c.settled AND (w.budget_room IS NOT NULL OR w.count_room IS NOT NULL) WINDOW o AS (PARTITION BY a.offer_id ORDER BY a.ev DESC NULLS LAST, c.customer_id ROWS UNBOUNDED PRECEDING)),
    out_of AS (UPDATE pg_temp._dc_a a SET problem = CASE WHEN w.cost_sum > w.budget_room THEN 'budget' ELSE 'stock' END FROM want w
      WHERE a.customer_id = w.customer_id AND a.arm = w.arm AND (w.cost_sum > w.budget_room OR w.cnt > w.count_room) RETURNING a.customer_id)
    SELECT count(*) INTO n FROM out_of;
    -- settle those who got their choice and take it off the room
    UPDATE pg_temp._dc_c c SET settled = TRUE, arm = CASE WHEN c.control THEN 'none' ELSE c.intended END, reason = CASE WHEN c.control AND c.intended <> 'none' THEN 'control' ELSE c.reason END
    WHERE NOT c.settled AND NOT EXISTS (SELECT 1 FROM pg_temp._dc_a a WHERE a.customer_id = c.customer_id AND a.arm = c.intended AND a.problem IS NOT NULL);
    EXIT WHEN n = 0;
    UPDATE pg_temp._dc_o w SET budget_room = w.budget_room - u.cost, count_room = w.count_room - u.n
    FROM (SELECT a.offer_id, sum(a.cost) AS cost, count(*)::int AS n FROM pg_temp._dc_c c JOIN pg_temp._dc_a a ON a.customer_id = c.customer_id AND a.arm = c.arm WHERE c.settled AND c.pos > 0 GROUP BY 1) u
    WHERE w.id = u.offer_id;
    UPDATE pg_temp._dc_c SET pos = -abs(pos) WHERE settled AND pos > 0;
    IF v_round > 200 THEN RAISE EXCEPTION 'decision engine: did not settle'; END IF;
  END LOOP;

  -- The customer's own voucher code (same code if they still have an unused one).
  IF p_live THEN FOR r IN SELECT w.id, (w.o).voucher_campaign_id AS camp, array_agg(c.customer_id ORDER BY c.customer_id) AS who FROM pg_temp._dc_c c JOIN pg_temp._dc_o w ON c.arm = 'offer:' || w.id
      WHERE (w.o).voucher_campaign_id IS NOT NULL AND NOT c.repeat GROUP BY w.id, (w.o).voucher_campaign_id ORDER BY 2 LOOP
    UPDATE pg_temp._dc_c c SET code_id = i.code_id, code = i.code, code_expires = i.expires_at, arm = CASE WHEN i.code IS NULL THEN 'none' ELSE c.arm END,
      intended = CASE WHEN i.code IS NULL THEN 'none' ELSE c.intended END, reason = CASE WHEN i.code IS NOT NULL THEN c.reason WHEN i.problem IN ('customer_limit', 'voucher_not_live') THEN i.problem ELSE 'voucher_stock' END
    FROM public.voucher__issue(p_tenant, p_env, r.camp, r.who, p_key, jsonb_build_object('offer_id', r.id, 'request', p_key)) i WHERE i.customer_id = c.customer_id;
  END LOOP; END IF;

  CREATE TEMP TABLE IF NOT EXISTS pg_temp._dc_r (LIKE public.customer_decisions) ON COMMIT DROP;
  TRUNCATE pg_temp._dc_r;
  INSERT INTO pg_temp._dc_r (id, tenant_id, environment, policy_id, customer_id, request_key, dedupe_key, decided_at, action, arm, intended_arm, kind, offer_id, voucher_code_id, channel, is_control, explored,
      probability, reason, level, confidence, chance_without, chance_with, expected_gain, order_value, stage, features, rejected, held_cost, status, expires_at, window_days)
    SELECT gen_random_uuid(), p_tenant, p_env, p_policy, c.customer_id, coalesce(p_key, 'preview'), coalesce(p_key, 'preview') || ':' || c.customer_id, p_now, CASE WHEN c.arm = 'none' THEN 'none' ELSE a.action END, c.arm, c.intended, coalesce(a.kind, 'none'),
      CASE WHEN c.arm <> 'none' THEN a.offer_id END, c.code_id, coalesce(a.channel, c.best), c.control AND c.intended <> 'none', c.explored, c.prob, c.reason,
      CASE WHEN c.blocked IS NOT NULL THEN 'rules' WHEN a.model OR (a.arm IS NULL AND v_models ? 'none') THEN 'model' WHEN coalesce(a.n_data, c.n0) >= 20 THEN 'early_data' ELSE 'rules' END,
      CASE WHEN a.sd > 0 THEN decision__phi(a.ev / a.sd) WHEN a.arm IS NULL THEN (SELECT 1 - decision__phi(z.ev / z.sd) FROM pg_temp._dc_a z WHERE z.customer_id = c.customer_id AND z.problem IS NULL AND z.sd > 0 ORDER BY z.ev DESC LIMIT 1) END, decision__window(c.p0, v_win), a.p1, round(a.ev::numeric, 2), round(c.ov, 2), c.stage,
      c.f || CASE WHEN a.depth IS NOT NULL THEN jsonb_build_object('depth', round(a.depth::numeric, 4)) ELSE '{}' END,
      (SELECT jsonb_object_agg(z.arm, coalesce(z.problem, CASE WHEN z.ev <= v_mingain THEN 'loss' WHEN c.intended = 'none' AND NOT c.explored THEN 'unsure' ELSE 'less_gain' END)) FROM pg_temp._dc_a z WHERE z.customer_id = c.customer_id AND z.arm <> c.intended),
      CASE WHEN c.arm <> 'none' THEN coalesce(a.cost, 0) ELSE 0 END, CASE WHEN c.arm = 'none' THEN 'done' ELSE 'reserved' END,
      CASE WHEN c.arm <> 'none' THEN CASE WHEN c.code_id IS NOT NULL THEN c.code_expires      -- the hold lasts as long as the customer's own code can be used (NULL = no end)
        ELSE least(c.code_expires, (w.o).ends_at, greatest(p_now, coalesce((ctx ->> 'send_at')::timestamptz, p_now)) + make_interval(days => v_keep)) END END, v_win
    FROM pg_temp._dc_c c LEFT JOIN pg_temp._dc_a a ON a.customer_id = c.customer_id AND a.arm = c.intended LEFT JOIN pg_temp._dc_o w ON w.id = a.offer_id
    WHERE NOT c.repeat;
  IF NOT p_live THEN RETURN (SELECT count(*) FROM pg_temp._dc_c); END IF;

  -- A newer action with the same offer takes over what the older one held.
  UPDATE public.customer_decisions d SET status = 'replaced' FROM pg_temp._dc_c c WHERE d.customer_id = c.customer_id AND NOT c.repeat AND c.arm LIKE 'offer:%' AND d.arm = c.arm AND d.status IN ('reserved', 'confirmed');

  INSERT INTO public.customer_decisions SELECT * FROM pg_temp._dc_r WHERE reason <> 'customer_missing';
  UPDATE pg_temp._dc_c c SET decision_id = d.id FROM pg_temp._dc_r d WHERE d.customer_id = c.customer_id AND d.reason <> 'customer_missing';
  PERFORM public.decision__recount(p_tenant, ARRAY(SELECT DISTINCT a.offer_id FROM pg_temp._dc_c c JOIN pg_temp._dc_a a ON a.customer_id = c.customer_id AND a.arm = c.arm WHERE a.offer_id IS NOT NULL AND NOT c.repeat));
  RETURN (SELECT count(*) FROM pg_temp._dc_c);
END $$;

-- What an offer has promised but not spent = its open decisions. Always counted again, so it cannot drift.
CREATE OR REPLACE FUNCTION public.decision__recount(p_tenant UUID, p_offers UUID[]) RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF coalesce(cardinality(p_offers), 0) = 0 THEN RETURN; END IF;
  PERFORM 1 FROM public.loyalty_offers WHERE id = ANY (p_offers) AND tenant_id = p_tenant ORDER BY id FOR UPDATE;
  UPDATE public.loyalty_offers o SET budget_reserved = x.cost, reserved_count = x.n
  FROM (SELECT i AS id, coalesce(sum(d.held_cost), 0) AS cost, count(d.id)::int AS n FROM unnest(p_offers) i LEFT JOIN public.customer_decisions d ON d.offer_id = i AND d.status IN ('reserved', 'confirmed') GROUP BY i) x
  WHERE o.id = x.id AND o.tenant_id = p_tenant AND (o.budget_reserved, o.reserved_count) IS DISTINCT FROM (x.cost, x.n);
END $$;

-- ---- Words -----------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.decision__offer_text(o public.loyalty_offers) RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE o.offer_type WHEN 'discount_percent' THEN trim_scale(o.offer_value) || '% off' WHEN 'discount_fixed' THEN '₹' || trim_scale(o.offer_value) || ' off' WHEN 'cashback' THEN '₹' || trim_scale(o.offer_value) || ' cashback'
    WHEN 'free_shipping' THEN 'Free shipping' WHEN 'points_bonus' THEN trim_scale(o.offer_value) || ' bonus points' WHEN 'bogo' THEN 'Buy one, get one' WHEN 'tier_upgrade' THEN 'Tier upgrade' ELSE o.name END;
$$;

-- One decision in full, for people and for programs.
CREATE OR REPLACE FUNCTION public.decision__shape(d public.customer_decisions) RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE o public.loyalty_offers%ROWTYPE; i public.loyalty_offers%ROWTYPE; f JSONB := coalesce(d.features, '{}'); why TEXT[] := '{}'; v_code public.coupon_codes%ROWTYPE;
BEGIN
  SELECT * INTO o FROM public.loyalty_offers WHERE id = d.offer_id;
  IF d.intended_arm LIKE 'offer:%' THEN SELECT * INTO i FROM public.loyalty_offers WHERE id = substr(d.intended_arm, 7)::uuid AND tenant_id = d.tenant_id; END IF;
  SELECT * INTO v_code FROM public.coupon_codes WHERE id = d.voucher_code_id AND d.status NOT IN ('released', 'void');
  why := array_remove(ARRAY[
    CASE WHEN d.reason = 'customer_missing' THEN NULL WHEN f ->> 'orders' IS NULL THEN 'Purchase history is unknown' WHEN f ->> 'orders' = '0' THEN 'Has not bought yet'
      ELSE (f ->> 'orders') || CASE f ->> 'orders' WHEN '1' THEN ' order' ELSE ' orders' END || coalesce(', the last one ' || (f ->> 'days_since_order') || ' days ago', '') END,
    'Usually buys about every ' || (f ->> 'usual_gap_days') || ' days',
    CASE WHEN (f ->> 'orders')::int >= 3 AND (f ->> 'discount_share')::numeric >= 0.6 THEN 'Mostly buys with a voucher' WHEN (f ->> 'orders')::int >= 4 AND (f ->> 'discount_share')::numeric = 0 THEN 'Buys without vouchers' END,
    CASE WHEN d.intended_arm = 'tier_nudge' THEN 'Needs ' || (f ->> 'points_to_next_tier') || ' more points to reach ' || (f ->> 'next_tier') END,
    CASE WHEN d.intended_arm = 'expiry_nudge' THEN (f ->> 'points_expiring_30d') || ' points expire within 30 days' END], NULL);
  RETURN jsonb_build_object('decision_id', d.id, 'customer_id', d.customer_id, 'decided_at', d.decided_at, 'policy_id', d.policy_id, 'action', d.action, 'arm', d.arm,
    'title', CASE d.action WHEN 'none' THEN 'Do nothing' WHEN 'tier_nudge' THEN 'Remind: close to the next tier' WHEN 'expiry_nudge' THEN 'Remind: points expire soon' ELSE coalesce(o.name, 'Offer deleted') END,
    'offer', CASE WHEN o.id IS NOT NULL THEN jsonb_build_object('id', o.id, 'name', o.name, 'slug', o.slug, 'type', o.offer_type, 'value', o.offer_value, 'text', decision__offer_text(o), 'ends_at', o.ends_at, 'needs_voucher', o.voucher_campaign_id IS NOT NULL) END,
    'voucher_code', v_code.code, 'voucher_expires_at', v_code.expires_at, 'channel', d.channel, 'reason', d.reason, 'reason_text', decision__why(d.reason), 'facts', to_jsonb(why),
    'level', d.level, 'level_text', CASE d.level WHEN 'model' THEN 'From a model trained on this workspace''s own results' WHEN 'early_data' THEN 'From early results in this workspace, combined with starting assumptions'
      ELSE 'From rules and starting assumptions: this workspace has no results yet' END,
    'confidence', round(d.confidence::numeric, 2), 'chance_without', round(d.chance_without::numeric, 4), 'chance_with', round(d.chance_with::numeric, 4), 'expected_gain', d.expected_gain, 'order_value', d.order_value,
    'window_days', d.window_days, 'probability', round(d.probability::numeric, 4), 'explored', d.explored, 'is_control', d.is_control, 'intended', CASE WHEN d.is_control THEN coalesce(i.name, d.intended_arm) END,
    'stage', d.stage, 'known', f, 'status', d.status, 'revenue', d.revenue, 'outcome', d.outcome,
    'others', coalesce((SELECT jsonb_agg(jsonb_build_object('arm', r.key, 'name', coalesce(w.name, CASE r.key WHEN 'tier_nudge' THEN 'Remind: close to the next tier' WHEN 'expiry_nudge' THEN 'Remind: points expire soon' ELSE 'Offer deleted' END),
        'reason', r.value, 'reason_text', decision__why(r.value)) ORDER BY w.priority DESC NULLS LAST, w.name)
      FROM jsonb_each_text(coalesce(d.rejected, '{}')) r LEFT JOIN public.loyalty_offers w ON r.key = 'offer:' || w.id AND w.tenant_id = d.tenant_id), '[]'));
END $$;

-- ---- What others call -------------------------------------------------------------------------------------------
-- p_policy: slug of an active policy; or NULL with context.offer_id for one fixed offer (hard rules only).
-- context: channel, placement, cart_value, carts {customer: value}, offer_id, send_at.
-- p_request_key: the same key gives the same answer, whatever changed since. Not needed for a preview.
CREATE OR REPLACE FUNCTION public.decision__open(p_tenant UUID, p_env TEXT, p_policy TEXT, p_context JSONB, p_key TEXT, p_preview BOOLEAN) RETURNS UUID
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v public.offer_decision_policies%ROWTYPE;
BEGIN
  PERFORM public.loyalty__guard(p_tenant, p_env, CASE WHEN p_preview THEN 'loyalty.read' ELSE 'offers.decide' END);
  IF NOT p_preview AND coalesce(btrim(p_key), '') = '' THEN RAISE EXCEPTION 'A request key is needed' USING ERRCODE = 'check_violation'; END IF;
  IF length(p_key) > 200 THEN RAISE EXCEPTION 'The request key is too long' USING ERRCODE = 'check_violation'; END IF;
  IF jsonb_typeof(coalesce(p_context, '{}')) <> 'object' THEN RAISE EXCEPTION 'The context is not valid' USING ERRCODE = 'check_violation'; END IF;
  IF p_policy IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO v FROM public.offer_decision_policies WHERE tenant_id = p_tenant AND environment = p_env AND slug = lower(btrim(p_policy));
  IF NOT FOUND THEN RAISE EXCEPTION 'Decision policy "%" not found', p_policy USING ERRCODE = 'P0002'; END IF;
  IF v.status <> 'active' AND NOT p_preview THEN RAISE EXCEPTION 'The decision policy "%" is not live', v.name USING ERRCODE = 'check_violation'; END IF;
  RETURN v.id;
END $$;

CREATE OR REPLACE FUNCTION public.decide_actions(p_tenant_id UUID, p_environment TEXT, p_policy TEXT, p_customer_ids UUID[], p_context JSONB DEFAULT '{}', p_request_key TEXT DEFAULT NULL, p_preview BOOLEAN DEFAULT FALSE)
RETURNS TABLE (customer_id UUID, decision_id UUID, action TEXT, offer_id UUID, offer_name TEXT, offer_type TEXT, offer_value NUMERIC, offer_text TEXT, voucher_code TEXT, voucher_expires_at TIMESTAMPTZ,
  channel TEXT, reason TEXT, reason_text TEXT, level TEXT, expected_gain NUMERIC, is_control BOOLEAN, status TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
#variable_conflict use_column
DECLARE v_policy UUID := public.decision__open(p_tenant_id, p_environment, p_policy, p_context, p_request_key, p_preview);
BEGIN
  IF coalesce(cardinality(array_remove(p_customer_ids, NULL)), 0) = 0 THEN RETURN; END IF;
  PERFORM public.decision__run(p_tenant_id, p_environment, v_policy, p_customer_ids, p_context, NOT p_preview, btrim(p_request_key));
  RETURN QUERY
  WITH r AS (SELECT * FROM pg_temp._dc_r UNION ALL SELECT d.* FROM pg_temp._dc_c c JOIN public.customer_decisions d ON d.id = c.decision_id WHERE c.repeat)
  SELECT r.customer_id, CASE WHEN p_preview OR r.reason = 'customer_missing' THEN NULL ELSE r.id END, r.action, r.offer_id, o.name, o.offer_type, o.offer_value, CASE WHEN o.id IS NOT NULL THEN decision__offer_text(o) END,
    coalesce(k.code, CASE WHEN NOT p_preview AND g.is_generic AND r.status NOT IN ('released', 'void') THEN g.code_pattern END), coalesce(k.expires_at, g.expires_at), r.channel, r.reason, decision__why(r.reason), r.level, r.expected_gain, r.is_control, r.status
  FROM r LEFT JOIN public.loyalty_offers o ON o.id = r.offer_id LEFT JOIN public.coupon_campaigns g ON g.id = o.voucher_campaign_id LEFT JOIN public.coupon_codes k ON k.id = r.voucher_code_id AND r.status NOT IN ('released', 'void');
END $$;

CREATE OR REPLACE FUNCTION public.decide_action(p_tenant_id UUID, p_environment TEXT, p_policy TEXT, p_customer_id UUID, p_context JSONB DEFAULT '{}', p_request_key TEXT DEFAULT NULL, p_preview BOOLEAN DEFAULT FALSE)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_policy UUID := public.decision__open(p_tenant_id, p_environment, p_policy, p_context, p_request_key, p_preview); v_c UUID := p_customer_id; d public.customer_decisions%ROWTYPE; j JSONB;
BEGIN
  IF p_customer_id IS NULL THEN RAISE EXCEPTION 'Choose a customer' USING ERRCODE = 'check_violation'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.customers c WHERE c.id = v_c AND c.tenant_id = p_tenant_id AND c.environment = p_environment AND c.deleted_at IS NULL AND c.status <> 'merged') THEN
    v_c := coalesce((public.identity__merged_into(p_tenant_id, p_environment, 'id', ARRAY[v_c::text]))[1], v_c);        -- an old id still finds the kept customer
  END IF;
  PERFORM public.decision__run(p_tenant_id, p_environment, v_policy, ARRAY[v_c], p_context, NOT p_preview, btrim(p_request_key));
  SELECT x.* INTO d FROM (SELECT * FROM pg_temp._dc_r UNION ALL SELECT y.* FROM pg_temp._dc_c c JOIN public.customer_decisions y ON y.id = c.decision_id WHERE c.repeat) x LIMIT 1;
  j := public.decision__shape(d);
  RETURN CASE WHEN p_preview OR d.reason = 'customer_missing' THEN j || '{"decision_id": null}' ELSE j END || jsonb_build_object('preview', p_preview);
END $$;

-- The message went out. Not required, but it makes the results more exact.
CREATE OR REPLACE FUNCTION public.decision_confirm(p_tenant_id UUID, p_environment TEXT, p_decision_ids UUID[] DEFAULT NULL, p_request_key TEXT DEFAULT NULL)
RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n INT;
BEGIN
  PERFORM public.loyalty__guard(p_tenant_id, p_environment, 'offers.decide');
  UPDATE public.customer_decisions SET status = 'confirmed' WHERE tenant_id = p_tenant_id AND environment = p_environment AND status = 'reserved' AND (id = ANY (p_decision_ids) OR request_key = p_request_key);
  GET DIAGNOSTICS n = ROW_COUNT; RETURN n;
END $$;

-- The action will not happen: give budget, stock and the unused code back. With a request key: undo the whole request (it never counts in results).
CREATE OR REPLACE FUNCTION public.decision_release(p_tenant_id UUID, p_environment TEXT, p_decision_ids UUID[] DEFAULT NULL, p_request_key TEXT DEFAULT NULL)
RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.loyalty__guard(p_tenant_id, p_environment, 'offers.decide');
  RETURN public.decision__release(p_tenant_id, p_environment, p_decision_ids, p_request_key);
END $$;
CREATE OR REPLACE FUNCTION public.decision__release(p_tenant_id UUID, p_environment TEXT, p_decision_ids UUID[], p_request_key TEXT)
RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_offers UUID[]; v_codes UUID[]; n INT;
BEGIN
  -- offers, then vouchers, then decisions: the same order as everywhere else
  SELECT array_agg(DISTINCT offer_id) INTO v_offers FROM public.customer_decisions WHERE tenant_id = p_tenant_id AND environment = p_environment AND (id = ANY (p_decision_ids) OR request_key = p_request_key) AND offer_id IS NOT NULL;
  PERFORM 1 FROM public.loyalty_offers WHERE id = ANY (v_offers) ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.coupon_campaigns k JOIN public.loyalty_offers o ON o.voucher_campaign_id = k.id WHERE o.id = ANY (v_offers) ORDER BY k.id FOR UPDATE OF k;
  WITH u AS (UPDATE public.customer_decisions SET status = CASE WHEN p_request_key IS NOT NULL THEN 'void' ELSE 'released' END
    WHERE tenant_id = p_tenant_id AND environment = p_environment AND (id = ANY (p_decision_ids) OR request_key = p_request_key) AND (status IN ('reserved', 'confirmed', 'replaced') OR (p_request_key IS NOT NULL AND status = 'done')) RETURNING voucher_code_id)
  SELECT count(*), array_agg(voucher_code_id) FILTER (WHERE voucher_code_id IS NOT NULL) INTO n, v_codes FROM u;
  UPDATE public.coupon_codes k SET voided_at = now() WHERE k.id = ANY (v_codes) AND NOT k.is_redeemed AND k.voided_at IS NULL
    AND EXISTS (SELECT 1 FROM public.customer_decisions d WHERE d.voucher_code_id = k.id AND k.issue_key = d.dedupe_key AND d.status IN ('released', 'void'))
    AND NOT EXISTS (SELECT 1 FROM public.customer_decisions d WHERE d.voucher_code_id = k.id AND d.status NOT IN ('released', 'void'));
  -- Codes from the shop's own list go back to the list when no customer has seen them; Marbee's own codes are simply cancelled.
  WITH back AS (UPDATE public.coupon_codes k SET voided_at = NULL, is_claimed = FALSE, claimed_by_customer_id = NULL, claimed_at = NULL, issue_key = NULL, issued_for = '{}', expires_at = NULL FROM public.coupon_campaigns c
    WHERE k.id = ANY (v_codes) AND c.id = k.campaign_id AND c.code_source = 'uploaded' AND k.voided_at IS NOT NULL AND NOT k.is_redeemed
      AND NOT EXISTS (SELECT 1 FROM public.customer_decisions d WHERE d.voucher_code_id = k.id AND (d.shown_at IS NOT NULL OR d.status NOT IN ('released', 'void'))) RETURNING k.id)
  UPDATE public.customer_decisions d SET voucher_code_id = NULL FROM back WHERE d.voucher_code_id = back.id;
  -- An older promise of the same offer that this one had taken over is valid again (the customer still has it).
  UPDATE public.customer_decisions o SET status = 'confirmed', held_cost = least(o.held_cost, q.held) FROM (      -- not more than was held a moment ago: the rest may be promised to others
    SELECT DISTINCT ON (r.customer_id, r.arm) p.id, r.held_cost AS held FROM public.customer_decisions r JOIN public.customer_decisions p ON p.customer_id = r.customer_id AND p.arm = r.arm AND p.status = 'replaced' AND coalesce(p.expires_at > now(), TRUE)
    WHERE r.tenant_id = p_tenant_id AND r.environment = p_environment AND (r.id = ANY (p_decision_ids) OR r.request_key = p_request_key) AND r.status IN ('released', 'void') AND r.arm LIKE 'offer:%'
      AND NOT EXISTS (SELECT 1 FROM public.customer_decisions z WHERE z.customer_id = r.customer_id AND z.arm = r.arm AND z.status IN ('reserved', 'confirmed')) ORDER BY r.customer_id, r.arm, p.decided_at DESC) q WHERE o.id = q.id;
  PERFORM public.decision__recount(p_tenant_id, v_offers);
  RETURN n;
END $$;

-- Shown or clicked: first time counts.
CREATE OR REPLACE FUNCTION public.decision_track(p_tenant_id UUID, p_environment TEXT, p_decision_id UUID, p_event TEXT, p_at TIMESTAMPTZ DEFAULT now())
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.loyalty__guard(p_tenant_id, p_environment, 'offers.decide');
  IF p_event NOT IN ('shown', 'clicked') THEN RAISE EXCEPTION 'The event is "shown" or "clicked"' USING ERRCODE = 'check_violation'; END IF;
  UPDATE public.customer_decisions SET shown_at = least(shown_at, p_at), clicked_at = CASE WHEN p_event = 'clicked' THEN least(clicked_at, p_at) ELSE clicked_at END, status = CASE WHEN status = 'reserved' THEN 'confirmed' ELSE status END
  WHERE id = p_decision_id AND tenant_id = p_tenant_id AND environment = p_environment AND action <> 'none' AND status NOT IN ('released', 'void');
  RETURN FOUND;
END $$;

-- A voucher was used (or its order cancelled): the promise becomes real cost, or goes back.
CREATE OR REPLACE FUNCTION public.decision__on_redemption() RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_offer UUID; d public.customer_decisions%ROWTYPE; v_cost NUMERIC;
BEGIN
  SELECT id INTO v_offer FROM public.loyalty_offers WHERE voucher_campaign_id = NEW.campaign_id;
  IF v_offer IS NULL THEN RETURN NULL; END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT * INTO d FROM public.customer_decisions x WHERE x.offer_id = v_offer AND x.arm <> 'none' AND x.status IN ('reserved', 'confirmed', 'expired')
      AND (x.voucher_code_id = NEW.code_id OR (NEW.code_id IS NULL AND x.voucher_code_id IS NULL AND x.customer_id = NEW.customer_id)) ORDER BY x.decided_at DESC LIMIT 1 FOR UPDATE;
    UPDATE public.customer_decisions SET status = 'redeemed', redemption_id = NEW.id,       converted_at = CASE WHEN NEW.customer_id IS DISTINCT FROM d.customer_id AND NEW.customer_id IS NOT NULL THEN converted_at ELSE coalesce(converted_at, NEW.created_at) END,      -- someone else used the code: a cost, not an order of this customer
      revenue = CASE WHEN NEW.customer_id IS DISTINCT FROM d.customer_id AND NEW.customer_id IS NOT NULL THEN revenue ELSE coalesce(NEW.cart_value, revenue) END WHERE id = d.id;
    v_cost := coalesce(NEW.discount, d.held_cost, 0);
    UPDATE public.loyalty_offers SET budget_spent = budget_spent + v_cost, redemption_count = redemption_count + 1 WHERE id = v_offer;
  ELSIF OLD.reversed_at IS NULL AND NEW.reversed_at IS NOT NULL THEN
    SELECT * INTO d FROM public.customer_decisions x WHERE x.redemption_id = NEW.id FOR UPDATE;
    UPDATE public.customer_decisions SET status = CASE WHEN coalesce(expires_at > now(), TRUE) AND outcome IS NULL THEN 'confirmed' ELSE 'expired' END, redemption_id = NULL, converted_at = CASE WHEN outcome IS NOT NULL THEN converted_at END, revenue = CASE WHEN outcome IS NOT NULL THEN revenue END WHERE id = d.id;      -- a finished result stays: refunds of the control group are not seen either
    v_cost := coalesce(NEW.discount, d.held_cost, 0);
    UPDATE public.loyalty_offers SET budget_spent = greatest(budget_spent - v_cost, 0), redemption_count = greatest(redemption_count - 1, 0) WHERE id = v_offer;
  ELSE RETURN NULL;
  END IF;
  PERFORM public.decision__recount(NEW.tenant_id, ARRAY[v_offer]);
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS decision_on_redemption ON public.voucher_redemptions;
CREATE TRIGGER decision_on_redemption AFTER INSERT OR UPDATE OF reversed_at ON public.voucher_redemptions FOR EACH ROW EXECUTE FUNCTION public.decision__on_redemption();

-- Every 10 minutes: promises past their date are given back. Personal details in old decisions are removed after 180 days.
CREATE OR REPLACE FUNCTION public.decision_expire_tick(p_max INT DEFAULT 20000) RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r RECORD; n INT := 0;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('decision_expire_tick')) THEN RETURN 0; END IF;
  FOR r IN WITH due AS (SELECT id FROM public.customer_decisions WHERE status IN ('reserved', 'confirmed') AND expires_at <= now() ORDER BY expires_at LIMIT p_max FOR UPDATE SKIP LOCKED),
      u AS (UPDATE public.customer_decisions d SET status = 'expired' FROM due WHERE d.id = due.id RETURNING d.tenant_id, d.offer_id)
    SELECT tenant_id, array_agg(DISTINCT offer_id) FILTER (WHERE offer_id IS NOT NULL) AS offers, count(*) AS c FROM u GROUP BY 1 LOOP
    PERFORM public.decision__recount(r.tenant_id, r.offers); n := n + r.c;
  END LOOP;
  FOR r IN SELECT o.tenant_id, array_agg(o.id) AS offers FROM public.loyalty_offers o WHERE (o.reserved_count > 0 OR o.budget_reserved > 0)      -- a customer was deleted for good
      AND o.reserved_count <> (SELECT count(*) FROM public.customer_decisions d WHERE d.offer_id = o.id AND d.status IN ('reserved', 'confirmed')) GROUP BY 1 LOOP
    PERFORM public.decision__recount(r.tenant_id, r.offers);
  END LOOP;
  UPDATE public.customer_decisions SET features = NULL, rejected = NULL WHERE id IN (SELECT id FROM public.customer_decisions WHERE features IS NOT NULL AND decided_at < now() - interval '180 days' LIMIT p_max);
  RETURN n;
END $$;

-- ---- Policies and lists for the screens ------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.decision_policy_save(p_tenant_id UUID, p_environment TEXT, p_id UUID, p_payload JSONB)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE o public.offer_decision_policies%ROWTYPE; s JSONB; v_ids UUID[]; k TEXT; v_num NUMERIC; v_new BOOLEAN := p_id IS NULL;
  lim CONSTANT JSONB := '{"exploration_rate":[0,0.2],"holdout_percent":[0,50],"typical_order_value":[1,100000000],"margin_pct":[1,100],"min_margin_pct":[0,100],"shipping_cost":[0,1000000],"max_actions":[1,1000],"period_days":[1,365],"min_gap_hours":[0,8760],"cooldown_days":[0,365],"window_days":[1,60],"reserve_days":[1,180],"min_gain":[0,1000000]}';
BEGIN
  PERFORM public.loyalty__guard(p_tenant_id, p_environment, 'loyalty.write');
  IF jsonb_typeof(p_payload) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'The policy is not valid' USING ERRCODE = 'check_violation'; END IF;
  IF NOT v_new THEN
    SELECT * INTO o FROM public.offer_decision_policies WHERE id = p_id AND tenant_id = p_tenant_id AND environment = p_environment FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Policy not found' USING ERRCODE = 'P0002'; END IF;
  ELSE o.status := 'draft'; o.channel := 'any'; o.placement := 'any'; o.goal := 'margin'; o.allowed_actions := ARRAY['offer', 'voucher', 'points_bonus', 'tier_nudge', 'expiry_nudge']; o.settings := '{}'; END IF;
  o.name := btrim(coalesce(p_payload ->> 'name', o.name)); o.slug := coalesce(nullif(btrim(regexp_replace(lower(coalesce(p_payload ->> 'slug', o.slug, o.name)), '[^a-z0-9]+', '-', 'g'), '-'), ''), 'policy-' || substr(gen_random_uuid()::text, 1, 8));
  o.description := CASE WHEN p_payload ? 'description' THEN nullif(btrim(p_payload ->> 'description'), '') ELSE o.description END;
  o.goal := coalesce(p_payload ->> 'goal', o.goal); o.channel := coalesce(nullif(p_payload ->> 'channel', ''), o.channel); o.placement := coalesce(nullif(p_payload ->> 'placement', ''), o.placement);
  IF jsonb_typeof(p_payload -> 'allowed_actions') = 'array' THEN o.allowed_actions := ARRAY(SELECT jsonb_array_elements_text(p_payload -> 'allowed_actions')); END IF;
  IF coalesce(length(o.name), 0) NOT BETWEEN 1 AND 120 THEN RAISE EXCEPTION 'Give the policy a name (up to 120 characters)' USING ERRCODE = 'check_violation'; END IF;
  IF NOT o.allowed_actions <@ ARRAY['offer', 'voucher', 'points_bonus', 'tier_nudge', 'expiry_nudge'] OR cardinality(o.allowed_actions) = 0 THEN RAISE EXCEPTION 'Choose at least one action' USING ERRCODE = 'check_violation'; END IF;
  IF o.goal NOT IN ('margin', 'revenue', 'orders') THEN RAISE EXCEPTION 'The goal is not valid' USING ERRCODE = 'check_violation'; END IF;
  s := coalesce(o.settings, '{}');
  FOR k IN SELECT jsonb_object_keys(coalesce(p_payload -> 'settings', '{}')) LOOP
    IF NOT lim ? k THEN RAISE EXCEPTION 'Unknown setting "%"', k USING ERRCODE = 'check_violation'; END IF;
    IF nullif(p_payload -> 'settings' ->> k, '') IS NULL THEN s := s - k; CONTINUE; END IF;
    v_num := public.audience_num(p_payload -> 'settings' ->> k);
    IF v_num IS NULL OR v_num < (lim -> k ->> 0)::numeric OR v_num > (lim -> k ->> 1)::numeric THEN RAISE EXCEPTION 'The setting "%" must be between % and %', replace(k, '_', ' '), lim -> k ->> 0, lim -> k ->> 1 USING ERRCODE = 'check_violation'; END IF;
    s := s || jsonb_build_object(k, v_num);
  END LOOP;
  IF s ? 'min_gap_hours' THEN s := s - 'frequency_cap_hours'; END IF;
  IF p_payload ->> 'status' IS NOT NULL AND p_payload ->> 'status' <> o.status THEN
    IF p_payload ->> 'status' NOT IN ('draft', 'active', 'paused') THEN RAISE EXCEPTION 'The status is not valid' USING ERRCODE = 'check_violation'; END IF;
    IF p_payload ->> 'status' = 'active' THEN PERFORM public.loyalty__guard(p_tenant_id, p_environment, 'loyalty.publish'); END IF;
    o.status := p_payload ->> 'status';
  END IF;
  IF o.status = 'active' AND o.goal = 'margin' AND NOT s ? 'margin_pct' THEN RAISE EXCEPTION 'Fill in the margin on an order, or choose another goal: without it the engine cannot work out a profit' USING ERRCODE = 'check_violation'; END IF;
  IF p_payload ? 'offer_ids' THEN
    v_ids := ARRAY(SELECT DISTINCT jsonb_array_elements_text(coalesce(nullif(p_payload -> 'offer_ids', 'null'), '[]'))::uuid);
    IF (SELECT count(*) FROM public.loyalty_offers WHERE id = ANY (v_ids) AND tenant_id = p_tenant_id AND environment = p_environment) <> cardinality(v_ids) THEN RAISE EXCEPTION 'An offer was not found in this workspace' USING ERRCODE = 'P0002'; END IF;
  END IF;
  BEGIN
    IF v_new THEN
      INSERT INTO public.offer_decision_policies (tenant_id, environment, name, slug, description, status, channel, placement, settings, goal, allowed_actions)
      VALUES (p_tenant_id, p_environment, o.name, o.slug, o.description, o.status, o.channel, o.placement, s, o.goal, o.allowed_actions) RETURNING id INTO o.id;
    ELSE UPDATE public.offer_decision_policies SET name = o.name, slug = o.slug, description = o.description, status = o.status, channel = o.channel, placement = o.placement, settings = s, goal = o.goal, allowed_actions = o.allowed_actions, updated_at = now() WHERE id = o.id;
    END IF;
  EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'A policy with this name already exists' USING ERRCODE = 'unique_violation'; END;
  IF v_ids IS NOT NULL THEN
    DELETE FROM public.offer_policy_links WHERE policy_id = o.id;
    INSERT INTO public.offer_policy_links (policy_id, offer_id) SELECT o.id, unnest(v_ids);
  END IF;
  RETURN o.id;
END $$;

CREATE OR REPLACE FUNCTION public.decision_policy_delete(p_tenant_id UUID, p_environment TEXT, p_id UUID) RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.loyalty__guard(p_tenant_id, p_environment, 'loyalty.write');
  IF EXISTS (SELECT 1 FROM public.offer_decision_policies WHERE id = p_id AND tenant_id = p_tenant_id AND status = 'active') THEN RAISE EXCEPTION 'Pause the policy before you delete it' USING ERRCODE = 'check_violation'; END IF;
  DELETE FROM public.offer_decision_policies WHERE id = p_id AND tenant_id = p_tenant_id AND environment = p_environment;
  IF NOT FOUND THEN RAISE EXCEPTION 'Policy not found' USING ERRCODE = 'P0002'; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.decision_policies_list(p_tenant_id UUID, p_environment TEXT) RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.loyalty__guard(p_tenant_id, p_environment, 'loyalty.read');
  RETURN (SELECT coalesce(jsonb_agg(to_jsonb(p) - 'holdout_salt' || jsonb_build_object('offer_ids', coalesce((SELECT jsonb_agg(l.offer_id) FROM public.offer_policy_links l WHERE l.policy_id = p.id), '[]'),
      'decisions_30d', (SELECT count(*) FROM public.customer_decisions d WHERE d.policy_id = p.id AND d.decided_at > now() - interval '30 days' AND d.status <> 'void')) ORDER BY p.created_at), '[]')
    FROM public.offer_decision_policies p WHERE p.tenant_id = p_tenant_id AND p.environment = p_environment);
END $$;

-- The latest decisions, for one customer or for a policy.
CREATE OR REPLACE FUNCTION public.decisions_list(p_tenant_id UUID, p_environment TEXT, p_customer_id UUID DEFAULT NULL, p_policy_id UUID DEFAULT NULL, p_limit INT DEFAULT 20)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.loyalty__guard(p_tenant_id, p_environment, 'loyalty.read');
  RETURN (SELECT coalesce(jsonb_agg(public.decision__shape(x.d) || jsonb_build_object('customer', coalesce(nullif(btrim(concat_ws(' ', c.first_name, c.last_name)), ''), c.email, c.mobile, 'Unknown')) ORDER BY (x.d).decided_at DESC), '[]')
    FROM (SELECT d FROM public.customer_decisions d WHERE d.tenant_id = p_tenant_id AND d.environment = p_environment AND (p_customer_id IS NULL OR d.customer_id = p_customer_id) AND (p_policy_id IS NULL OR d.policy_id = p_policy_id)
      ORDER BY d.decided_at DESC LIMIT least(greatest(coalesce(p_limit, 20), 1), 100)) x JOIN public.customers c ON c.id = (x.d).customer_id);
END $$;

DO $$
DECLARE f RECORD;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname AS n FROM pg_proc p JOIN pg_namespace s ON s.oid = p.pronamespace WHERE s.nspname = 'public'
      AND p.proname IN ('decision__num', 'decision__bucket', 'decision__stage', 'decision__prior_rate', 'decision__prior_lift', 'decision__vector', 'decision__score', 'decision__window', 'decision__phi', 'decision__rules_ok', 'decision__why', 'decision__run',
        'decision__recount', 'decision__release', 'decision__offer_text', 'decision__shape', 'decision__open', 'decide_actions', 'decide_action', 'decision_confirm', 'decision_release', 'decision_track', 'decision__on_redemption', 'decision_expire_tick',
        'decision_policy_save', 'decision_policy_delete', 'decision_policies_list', 'decisions_list') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
    IF f.n !~ '^decision__' AND f.n <> 'decision_expire_tick' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig); END IF;
  END LOOP;
  -- Tables of the older engines: nobody writes them from the browser any more (their rules only looked at the workspace, not at the person's permissions).
  FOR f IN SELECT c.oid::regclass AS sig FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace WHERE s.nspname = 'public' AND c.relkind IN ('r', 'p')
      AND c.relname IN ('decision_items', 'decision_placements', 'decision_policies', 'decision_guardrails', 'decision_traces', 'decision_events', 'decision_model_versions', 'decision_traces_v3', 'decision_feature_snapshots', 'decision_outcomes', 'decision_rfm_snapshots') LOOP
    EXECUTE format('REVOKE ALL ON %s FROM anon, authenticated', f.sig);
    EXECUTE format('GRANT SELECT ON %s TO authenticated', f.sig);
  END LOOP;
  -- The three older engines: closed for the browser. Kept for the workflow step until its new version is deployed.
  FOR f IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace s ON s.oid = p.pronamespace WHERE s.nspname = 'public'
      AND p.proname IN ('decide_best_offer', 'decide_next_best', 'decide_next_best_v3', 'upsert_offer_decision_policy') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN PERFORM cron.schedule('marbee-decision-expire', '8-59/10 * * * *', 'SELECT public.decision_expire_tick()'); END IF;
END $$;
