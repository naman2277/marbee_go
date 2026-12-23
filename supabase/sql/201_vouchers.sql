-- =============================================================================
-- 201 · Vouchers: one code, one customer, one use (D-075)
--
-- Uses the tables of sql/49 (coupon_campaigns, coupon_codes), which no working code wrote to before.
-- * Codes are made by Marbee (long and random) or uploaded from the brand's shop.
-- * voucher__issue gives each customer their own code; the same request again gives the same code.
-- * voucher_redeem accepts a code once. Purchase events that carry a code are read by voucher_tick().
--
-- Needs: 47, 49, 141, 200. Safe to re-run. Job: voucher_tick() every 10 minutes.
-- Rollback: SELECT cron.unschedule('marbee-voucher-tick'); DROP TABLE public.voucher_redemptions CASCADE;
--   DROP FUNCTION public.voucher__issue, public.voucher__code, public.voucher_redeem, public.voucher_redemption_reverse, public.voucher_tick,
--     public.voucher_campaign_save, public.voucher_campaign_delete, public.voucher_campaigns_list, public.voucher_codes_upload, public.voucher_codes_list;
--   ALTER TABLE public.loyalty_offers DROP COLUMN voucher_campaign_id;   (the added columns of 49 can stay)
-- =============================================================================
ALTER TABLE public.coupon_campaigns
  ADD COLUMN IF NOT EXISTS code_source TEXT NOT NULL DEFAULT 'marbee' CHECK (code_source IN ('marbee', 'uploaded')),
  ADD COLUMN IF NOT EXISTS valid_days INT CHECK (valid_days IS NULL OR valid_days BETWEEN 1 AND 3650);
ALTER TABLE public.coupon_campaigns DROP CONSTRAINT IF EXISTS coupon_campaigns_status_check;
ALTER TABLE public.coupon_campaigns ADD CONSTRAINT coupon_campaigns_status_check CHECK (status IN ('draft', 'active', 'scheduled', 'paused', 'expired', 'exhausted'));
ALTER TABLE public.coupon_codes
  ADD COLUMN IF NOT EXISTS issue_key TEXT,
  ADD COLUMN IF NOT EXISTS issued_for JSONB NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS voided_at TIMESTAMPTZ;
CREATE UNIQUE INDEX IF NOT EXISTS uq_coupon_codes_upper ON public.coupon_codes (tenant_id, environment, upper(code));
CREATE UNIQUE INDEX IF NOT EXISTS uq_coupon_codes_issue ON public.coupon_codes (tenant_id, environment, issue_key) WHERE issue_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_coupon_codes_customer ON public.coupon_codes (claimed_by_customer_id, campaign_id) WHERE claimed_by_customer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_coupon_codes_free ON public.coupon_codes (campaign_id, created_at, id) WHERE NOT is_claimed AND NOT is_redeemed AND voided_at IS NULL;

ALTER TABLE public.loyalty_offers ADD COLUMN IF NOT EXISTS voucher_campaign_id UUID REFERENCES public.coupon_campaigns(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_loyalty_offers_voucher ON public.loyalty_offers (voucher_campaign_id) WHERE voucher_campaign_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.voucher_redemptions (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment  TEXT NOT NULL,
  campaign_id  UUID NOT NULL REFERENCES public.coupon_campaigns(id) ON DELETE CASCADE,
  code_id      UUID REFERENCES public.coupon_codes(id) ON DELETE SET NULL,
  code         TEXT NOT NULL,
  customer_id  UUID REFERENCES public.customers(id) ON DELETE SET NULL,
  order_ref    TEXT NOT NULL,
  cart_value   NUMERIC(14, 2),
  discount     NUMERIC(14, 2),
  source       TEXT NOT NULL DEFAULT 'hand' CHECK (source IN ('hand', 'event')),
  problem      TEXT,          -- the shop accepted a code that Marbee would have refused (used twice, expired …)
  reversed_at  TIMESTAMPTZ,
  created_by   UUID,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, environment, campaign_id, order_ref, code)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_voucher_one_use ON public.voucher_redemptions (code_id) WHERE code_id IS NOT NULL AND reversed_at IS NULL AND problem IS NULL;
CREATE INDEX IF NOT EXISTS idx_voucher_red_customer ON public.voucher_redemptions (customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_voucher_red_campaign ON public.voucher_redemptions (campaign_id);
CREATE INDEX IF NOT EXISTS idx_voucher_red_order ON public.voucher_redemptions (tenant_id, environment, order_ref);

-- What an offer has promised to customers but not spent yet (kept by the decision engine, 202).
ALTER TABLE public.loyalty_offers ADD COLUMN IF NOT EXISTS budget_reserved NUMERIC(14, 2) NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS reserved_count INT NOT NULL DEFAULT 0;

ALTER TABLE public.voucher_redemptions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS voucher_redemptions_read ON public.voucher_redemptions;
CREATE POLICY voucher_redemptions_read ON public.voucher_redemptions FOR SELECT
  USING (tenant_id IN (SELECT public.user_tenant_ids()) AND public.user_has_permission(tenant_id, 'loyalty.read'));
DO $$ DECLARE t TEXT; BEGIN      -- codes are money: reading needs the permission, writing goes through functions
  FOREACH t IN ARRAY ARRAY['coupon_campaigns', 'coupon_codes'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON public.%I', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_read', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT USING (tenant_id IN (SELECT public.user_tenant_ids()) AND public.user_has_permission(tenant_id, ''loyalty.read''))', t || '_read', t);
  END LOOP;
END $$;
REVOKE ALL ON public.coupon_campaigns, public.coupon_codes, public.voucher_redemptions FROM anon, authenticated;
GRANT SELECT ON public.coupon_campaigns, public.coupon_codes, public.voucher_redemptions TO authenticated;
GRANT ALL ON public.coupon_campaigns, public.coupon_codes, public.voucher_redemptions TO service_role;

-- PREFIX-XXXXXXXX: 8 characters out of 32 (no 0/O, 1/I), from the random bits of a v4 uuid: about 10^12 possibilities.
CREATE OR REPLACE FUNCTION public.voucher__code(p_prefix TEXT) RETURNS TEXT LANGUAGE sql VOLATILE SET search_path = public, pg_temp AS $$
  SELECT coalesce(nullif(left(regexp_replace(upper(coalesce(p_prefix, '')), '[^A-Z0-9]', '', 'g'), 12), '') || '-', '')
    || string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', (get_byte(b, i) & 31) + 1, 1), '')
  FROM (SELECT uuid_send(gen_random_uuid()) AS b) u, unnest(ARRAY[0, 1, 2, 3, 4, 5, 9, 10]) i;
$$;

-- ---- Issue ------------------------------------------------------------------------------------------------
-- One row per customer: a code, or the reason there is none. The campaign row is locked, so limits hold with many callers.
-- A customer who still has an unused code of this campaign gets that one again.
CREATE OR REPLACE FUNCTION public.voucher__issue(p_tenant UUID, p_env TEXT, p_campaign UUID, p_customers UUID[], p_key TEXT, p_for JSONB DEFAULT '{}')
RETURNS TABLE (customer_id UUID, code_id UUID, code TEXT, expires_at TIMESTAMPTZ, problem TEXT, fresh BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
#variable_conflict use_column
DECLARE k public.coupon_campaigns%ROWTYPE; v_why TEXT; v_room BIGINT; v_exp TIMESTAMPTZ; v_need UUID[]; v_try INT := 0; v_wait INT;
BEGIN
  IF cardinality(p_customers) > 5000 THEN RAISE EXCEPTION 'at most 5,000 customers at a time' USING ERRCODE = 'check_violation'; END IF;
  SELECT * INTO k FROM public.coupon_campaigns c WHERE c.id = p_campaign AND c.tenant_id = p_tenant AND c.environment = p_env FOR UPDATE;
  v_why := CASE WHEN k.id IS NULL THEN 'voucher_missing' WHEN k.status <> 'active' THEN 'voucher_not_live' WHEN k.starts_at > now() THEN 'voucher_not_live'
    WHEN k.expires_at <= now() THEN 'voucher_expired' END;
  CREATE TEMP TABLE IF NOT EXISTS pg_temp._vc_out (customer_id UUID PRIMARY KEY, code_id UUID, code TEXT, expires_at TIMESTAMPTZ, problem TEXT, fresh BOOLEAN) ON COMMIT DROP;
  TRUNCATE pg_temp._vc_out;
  INSERT INTO pg_temp._vc_out (customer_id, problem, fresh) SELECT DISTINCT x, v_why, FALSE FROM unnest(p_customers) x JOIN public.customers c ON c.id = x AND c.tenant_id = p_tenant AND c.environment = p_env;
  -- already given for this very request (also when the campaign has ended since), or an unused one the customer still has
  UPDATE pg_temp._vc_out o SET code_id = d.id, code = d.code, expires_at = d.expires_at, problem = NULL
  FROM public.coupon_codes d WHERE d.tenant_id = p_tenant AND d.environment = p_env AND d.issue_key = p_key || ':' || o.customer_id AND d.voided_at IS NULL;
  IF v_why IS NULL AND k.is_generic THEN
    UPDATE pg_temp._vc_out o SET code = k.code_pattern, expires_at = k.expires_at, problem = CASE
      WHEN (SELECT count(*) FROM public.voucher_redemptions r WHERE r.campaign_id = k.id AND r.customer_id = o.customer_id AND r.reversed_at IS NULL) >= k.max_redemptions_per_customer THEN 'customer_limit'
      WHEN k.max_total_redemptions IS NOT NULL AND (SELECT count(*) FROM public.voucher_redemptions r WHERE r.campaign_id = k.id AND r.reversed_at IS NULL) >= k.max_total_redemptions THEN 'voucher_stock' END WHERE TRUE;      -- Supabase refuses an UPDATE without WHERE
    UPDATE pg_temp._vc_out o SET code = NULL WHERE o.problem IS NOT NULL;
  ELSIF v_why IS NULL THEN
    UPDATE pg_temp._vc_out o SET code_id = d.id, code = d.code, expires_at = d.expires_at
    FROM (SELECT DISTINCT ON (x.claimed_by_customer_id) x.* FROM public.coupon_codes x WHERE x.campaign_id = k.id AND x.claimed_by_customer_id = ANY (p_customers)
      AND NOT x.is_redeemed AND x.voided_at IS NULL AND (x.expires_at IS NULL OR x.expires_at > now()) ORDER BY x.claimed_by_customer_id, x.claimed_at DESC) d
    WHERE o.code_id IS NULL AND d.claimed_by_customer_id = o.customer_id;
    UPDATE pg_temp._vc_out o SET problem = 'customer_limit' WHERE o.code_id IS NULL
      AND (SELECT count(*) FROM public.coupon_codes x WHERE x.campaign_id = k.id AND x.claimed_by_customer_id = o.customer_id AND x.is_redeemed) >= k.max_redemptions_per_customer;
    v_exp := least(k.expires_at, now() + make_interval(days => k.valid_days));     -- least() ignores nulls
    IF k.max_total_redemptions IS NOT NULL THEN
      SELECT greatest(k.max_total_redemptions - count(*), 0) INTO v_room FROM public.coupon_codes x
      WHERE x.campaign_id = k.id AND x.voided_at IS NULL AND (x.is_redeemed OR (x.is_claimed AND (x.expires_at IS NULL OR x.expires_at > now())));
    END IF;
    SELECT array_agg(s.customer_id) INTO v_need FROM (SELECT o.customer_id FROM pg_temp._vc_out o WHERE o.code_id IS NULL AND o.problem IS NULL
      ORDER BY array_position(p_customers, o.customer_id) LIMIT v_room) s;
    -- codes waiting in stock first (uploaded, or taken back)
    WITH need AS (SELECT x AS cust, row_number() OVER () AS n FROM unnest(v_need) x),
    free AS (SELECT s.id, row_number() OVER () AS n FROM (SELECT x.id FROM public.coupon_codes x WHERE x.campaign_id = k.id AND NOT x.is_claimed AND NOT x.is_redeemed
      AND x.voided_at IS NULL ORDER BY x.created_at, x.id LIMIT coalesce(cardinality(v_need), 0)) s),
    given AS (UPDATE public.coupon_codes d SET is_claimed = TRUE, claimed_by_customer_id = need.cust, claimed_at = now(), issue_key = p_key || ':' || need.cust, issued_for = p_for, expires_at = v_exp
      FROM need JOIN free USING (n) WHERE d.id = free.id RETURNING d.*)
    UPDATE pg_temp._vc_out o SET code_id = g.id, code = g.code, expires_at = g.expires_at, fresh = TRUE FROM given g WHERE g.claimed_by_customer_id = o.customer_id;
    WHILE k.code_source = 'marbee' AND v_try < 5 LOOP
      v_try := v_try + 1;
      WITH made AS (
        INSERT INTO public.coupon_codes (campaign_id, tenant_id, environment, code, is_claimed, claimed_by_customer_id, claimed_at, issue_key, issued_for, expires_at)
        SELECT k.id, p_tenant, p_env, public.voucher__code(k.code_pattern), TRUE, o.customer_id, now(), p_key || ':' || o.customer_id, p_for, v_exp
        FROM pg_temp._vc_out o WHERE o.code_id IS NULL AND o.customer_id = ANY (v_need) ON CONFLICT DO NOTHING RETURNING *)
      UPDATE pg_temp._vc_out o SET code_id = m.id, code = m.code, expires_at = m.expires_at, fresh = TRUE FROM made m WHERE m.claimed_by_customer_id = o.customer_id;
      SELECT count(*) INTO v_wait FROM pg_temp._vc_out o WHERE o.code_id IS NULL AND o.customer_id = ANY (v_need);
      EXIT WHEN v_wait = 0;
    END LOOP;
    UPDATE pg_temp._vc_out o SET problem = 'voucher_stock' WHERE o.code_id IS NULL AND o.problem IS NULL;
    UPDATE public.coupon_campaigns SET total_codes_generated = (SELECT count(*) FROM public.coupon_codes x WHERE x.campaign_id = k.id AND x.voided_at IS NULL) WHERE id = k.id
      AND EXISTS (SELECT 1 FROM pg_temp._vc_out o WHERE o.fresh);
  END IF;
  RETURN QUERY SELECT o.customer_id, o.code_id, o.code, o.expires_at, o.problem, o.fresh FROM pg_temp._vc_out o;
END $$;

-- ---- Redeem -----------------------------------------------------------------------------------------------------
-- Returns { ok, discount } or { ok: false, reason, message }. The same code with the same order again returns the first answer.
CREATE OR REPLACE FUNCTION public.voucher__redeem(p_tenant UUID, p_env TEXT, p_code TEXT, p_order TEXT, p_cart NUMERIC, p_customer UUID, p_source TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE d public.coupon_codes%ROWTYPE; k public.coupon_campaigns%ROWTYPE; r public.voucher_redemptions%ROWTYPE; v_c UUID; v_code TEXT := upper(btrim(p_code)); v_who UUID; why TEXT; v_disc NUMERIC;
  o public.loyalty_offers%ROWTYPE; v_held NUMERIC := 0; v_holds INT := 0;
BEGIN
  IF coalesce(v_code, '') = '' OR coalesce(btrim(p_order), '') = '' THEN RAISE EXCEPTION 'A code and an order number are needed' USING ERRCODE = 'check_violation'; END IF;
  SELECT x.campaign_id INTO v_c FROM public.coupon_codes x WHERE x.tenant_id = p_tenant AND x.environment = p_env AND upper(x.code) = v_code;
  IF v_c IS NULL THEN SELECT x.id INTO v_c FROM public.coupon_campaigns x WHERE x.tenant_id = p_tenant AND x.environment = p_env AND x.is_generic AND upper(x.code_pattern) = v_code
    ORDER BY (x.status = 'active') DESC, x.created_at DESC LIMIT 1; END IF;
  IF v_c IS NULL THEN RETURN jsonb_build_object('ok', FALSE, 'reason', 'unknown', 'message', 'This code does not exist'); END IF;
  PERFORM 1 FROM public.loyalty_offers WHERE voucher_campaign_id = v_c FOR UPDATE;       -- same order of locks as the decision engine
  SELECT * INTO k FROM public.coupon_campaigns WHERE id = v_c FOR UPDATE;
  SELECT * INTO d FROM public.coupon_codes x WHERE x.tenant_id = p_tenant AND x.environment = p_env AND upper(x.code) = v_code FOR UPDATE;
  SELECT * INTO r FROM public.voucher_redemptions x WHERE x.campaign_id = v_c AND x.code = v_code AND x.order_ref = btrim(p_order);
  IF FOUND THEN RETURN jsonb_build_object('ok', r.problem IS NULL AND r.reversed_at IS NULL, 'redemption_id', r.id, 'discount', r.discount, 'repeat', TRUE, 'reason', coalesce(r.problem, CASE WHEN r.reversed_at IS NOT NULL THEN 'cancelled' END)); END IF;
  v_who := coalesce(p_customer, d.claimed_by_customer_id);
  IF v_who IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.customers c WHERE c.id = v_who AND c.tenant_id = p_tenant) THEN v_who := NULL; END IF;
  v_disc := round(CASE k.discount_type WHEN 'percentage' THEN least(p_cart * k.discount_value / 100, k.max_discount_cap) WHEN 'fixed_amount' THEN least(k.discount_value, p_cart) END, 2);
  -- The offer behind this voucher: what others were promised stays theirs. What this customer was promised is theirs to use.
  SELECT * INTO o FROM public.loyalty_offers WHERE voucher_campaign_id = v_c;
  IF o.id IS NOT NULL AND to_regclass('public.customer_decisions') IS NOT NULL THEN
    SELECT x.held_cost, 1 INTO v_held, v_holds FROM public.customer_decisions x WHERE x.offer_id = o.id AND x.arm <> 'none' AND x.status IN ('reserved', 'confirmed')
      AND (x.voucher_code_id = d.id OR (d.id IS NULL AND x.voucher_code_id IS NULL AND x.customer_id = v_who)) ORDER BY x.decided_at DESC LIMIT 1;
  END IF;
  why := CASE
    WHEN k.status IN ('draft', 'paused', 'exhausted') OR k.starts_at > now() THEN 'not_live'
    WHEN d.voided_at IS NOT NULL THEN 'cancelled'
    WHEN d.is_redeemed THEN 'already_used'
    WHEN coalesce(d.expires_at, k.expires_at) <= now() OR k.status = 'expired' THEN 'expired'
    WHEN d.id IS NOT NULL AND NOT d.is_claimed THEN 'not_issued'
    WHEN d.claimed_by_customer_id IS NOT NULL AND p_customer IS NOT NULL AND d.claimed_by_customer_id <> p_customer THEN 'other_customer'
    WHEN p_cart IS NOT NULL AND p_cart < k.min_cart_value THEN 'cart_too_small'
    WHEN v_who IS NOT NULL AND (SELECT count(*) FROM public.voucher_redemptions x WHERE x.campaign_id = v_c AND x.customer_id = v_who AND x.reversed_at IS NULL) >= k.max_redemptions_per_customer THEN 'customer_limit'
    WHEN k.max_total_redemptions IS NOT NULL AND (SELECT count(*) FROM public.voucher_redemptions x WHERE x.campaign_id = v_c AND x.reversed_at IS NULL) >= k.max_total_redemptions THEN 'used_up'
    WHEN k.budget_cap IS NOT NULL AND coalesce(v_disc, 0) + (SELECT coalesce(sum(x.discount), 0) FROM public.voucher_redemptions x WHERE x.campaign_id = v_c AND x.reversed_at IS NULL) > k.budget_cap THEN 'budget'
    WHEN o.budget_total IS NOT NULL AND coalesce(v_disc, v_held, 0) > o.budget_total - o.budget_spent - o.budget_reserved + coalesce(v_held, 0) THEN 'budget'
    WHEN o.max_redemptions IS NOT NULL AND o.max_redemptions - o.redemption_count - o.reserved_count + coalesce(v_holds, 0) <= 0 THEN 'used_up'
  END;
  IF why IS NOT NULL AND p_source <> 'event' THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', why, 'message', CASE why WHEN 'not_live' THEN 'This voucher is not live' WHEN 'cancelled' THEN 'This code was cancelled'
      WHEN 'already_used' THEN 'This code has already been used' WHEN 'expired' THEN 'This code has expired' WHEN 'not_issued' THEN 'This code was not given to a customer yet'
      WHEN 'other_customer' THEN 'This code belongs to another customer' WHEN 'cart_too_small' THEN 'The order is below the minimum of ' || k.min_cart_value
      WHEN 'customer_limit' THEN 'This customer has used this voucher as often as allowed' WHEN 'used_up' THEN 'All uses of this voucher are taken' ELSE 'The budget of this voucher is spent' END);
  END IF;
  INSERT INTO public.voucher_redemptions (tenant_id, environment, campaign_id, code_id, code, customer_id, order_ref, cart_value, discount, source, problem, created_by)
  VALUES (p_tenant, p_env, v_c, d.id, v_code, v_who, btrim(p_order), p_cart, v_disc, p_source, why, auth.uid()) RETURNING * INTO r;
  UPDATE public.coupon_codes SET is_redeemed = TRUE, redeemed_at = coalesce(redeemed_at, now()), order_id = coalesce(order_id, btrim(p_order)), discount_applied = coalesce(discount_applied, v_disc) WHERE id = d.id;
  UPDATE public.coupon_campaigns SET total_redeemed = total_redeemed + 1, revenue_generated = revenue_generated + coalesce(p_cart, 0) WHERE id = v_c;
  RETURN jsonb_build_object('ok', TRUE, 'redemption_id', r.id, 'discount', v_disc, 'repeat', FALSE);
END $$;
CREATE OR REPLACE FUNCTION public.voucher_redeem(p_tenant_id UUID, p_environment TEXT, p_code TEXT, p_order_ref TEXT, p_cart_value NUMERIC DEFAULT NULL, p_customer_id UUID DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.loyalty__guard(p_tenant_id, p_environment, 'loyalty.write');
  IF p_cart_value NOT BETWEEN 0 AND 999999999 THEN RAISE EXCEPTION 'The order value must be a normal number of 0 or more' USING ERRCODE = 'check_violation'; END IF;
  RETURN public.voucher__redeem(p_tenant_id, p_environment, p_code, p_order_ref, p_cart_value, p_customer_id, 'hand');
END $$;

-- An order was cancelled: its discount no longer counts. p_reopen lets the customer use the code again.
CREATE OR REPLACE FUNCTION public.voucher_redemption_reverse(p_tenant_id UUID, p_environment TEXT, p_redemption_id UUID, p_reopen BOOLEAN DEFAULT TRUE)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r public.voucher_redemptions%ROWTYPE;
BEGIN
  PERFORM public.loyalty__guard(p_tenant_id, p_environment, 'loyalty.write');
  SELECT * INTO r FROM public.voucher_redemptions WHERE id = p_redemption_id AND tenant_id = p_tenant_id AND environment = p_environment;
  IF NOT FOUND THEN RAISE EXCEPTION 'Redemption not found' USING ERRCODE = 'P0002'; END IF;
  PERFORM 1 FROM public.loyalty_offers WHERE voucher_campaign_id = r.campaign_id FOR UPDATE;
  PERFORM 1 FROM public.coupon_campaigns WHERE id = r.campaign_id FOR UPDATE;
  UPDATE public.voucher_redemptions SET reversed_at = now() WHERE id = r.id AND reversed_at IS NULL;
  IF NOT FOUND THEN RETURN; END IF;
  IF p_reopen THEN
    UPDATE public.coupon_codes SET is_redeemed = FALSE, redeemed_at = NULL, order_id = NULL, discount_applied = NULL WHERE id = r.code_id
      AND NOT EXISTS (SELECT 1 FROM public.voucher_redemptions x WHERE x.code_id = r.code_id AND x.reversed_at IS NULL);
  END IF;
  UPDATE public.coupon_campaigns SET total_redeemed = greatest(total_redeemed - 1, 0), revenue_generated = greatest(revenue_generated - coalesce(r.cart_value, 0), 0) WHERE id = r.campaign_id;
END $$;

CREATE OR REPLACE FUNCTION public.voucher_tick(p_max INT DEFAULT 5000) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r RECORD; n INT := 0; b INT := 0;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('voucher_tick')) THEN RETURN jsonb_build_object('skipped', 'already running'); END IF;
  FOR r IN
    SELECT e.tenant_id, e.environment, e.customer_id, cd.c AS code, public.loyalty__order_ref(e.properties, e.id) AS ref, public.loyalty__amount(e.properties ->> s.amount_property) AS amt
    FROM public.audience_semantic_roles s
    JOIN public.events e ON e.tenant_id = s.tenant_id AND e.environment = s.environment AND e.event_type = s.event_type AND e.timestamp > now() - interval '35 days'
    CROSS JOIN LATERAL (SELECT public.loyalty__order_code(e.properties) AS c) cd
    WHERE s.role = 'purchase' AND cd.c IS NOT NULL
      AND (EXISTS (SELECT 1 FROM public.coupon_codes d WHERE d.tenant_id = e.tenant_id AND d.environment = e.environment AND upper(d.code) = cd.c)
        OR EXISTS (SELECT 1 FROM public.coupon_campaigns k WHERE k.tenant_id = e.tenant_id AND k.environment = e.environment AND k.is_generic AND upper(k.code_pattern) = cd.c))
      AND NOT EXISTS (SELECT 1 FROM public.voucher_redemptions v WHERE v.tenant_id = e.tenant_id AND v.environment = e.environment AND v.code = cd.c
        AND v.order_ref = public.loyalty__order_ref(e.properties, e.id))
    ORDER BY e.timestamp LIMIT p_max
  LOOP
    PERFORM public.voucher__redeem(r.tenant_id, r.environment, r.code, r.ref, r.amt, r.customer_id, 'event');
    n := n + 1;
  END LOOP;
  FOR r IN      -- fully refunded orders
    SELECT v.id, v.tenant_id, v.environment FROM public.audience_semantic_roles s
    JOIN public.events e ON e.tenant_id = s.tenant_id AND e.environment = s.environment AND e.event_type = s.event_type AND e.timestamp > now() - interval '120 days'
    JOIN public.voucher_redemptions v ON v.tenant_id = s.tenant_id AND v.environment = s.environment AND v.order_ref = public.loyalty__order_ref(e.properties, e.id) AND v.reversed_at IS NULL
    WHERE s.role = 'refund' AND coalesce(public.loyalty__refund_amount(e.properties, s.amount_property) >= v.cart_value, public.loyalty__refund_amount(e.properties, s.amount_property) IS NULL OR public.loyalty__refund_amount(e.properties, s.amount_property) > 0) LIMIT p_max
  LOOP
    PERFORM public.voucher_redemption_reverse(r.tenant_id, r.environment, r.id, FALSE);
    b := b + 1;
  END LOOP;
  UPDATE public.coupon_campaigns SET status = 'expired', updated_at = now() WHERE status IN ('active', 'scheduled') AND expires_at <= now();
  UPDATE public.coupon_campaigns SET status = 'active', updated_at = now() WHERE status = 'scheduled' AND starts_at <= now();
  RETURN jsonb_build_object('redeemed', n, 'refunded', b);
END $$;

-- ---- Manage ---------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.voucher_campaign_save(p_tenant_id UUID, p_environment TEXT, p_id UUID, p_payload JSONB)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE k public.coupon_campaigns%ROWTYPE; old public.coupon_campaigns%ROWTYPE; p JSONB; v_offer UUID := nullif(p_payload ->> 'offer_id', '')::uuid;
BEGIN
  PERFORM public.loyalty__guard(p_tenant_id, p_environment, 'loyalty.write');
  IF p_id IS NOT NULL THEN
    SELECT * INTO old FROM public.coupon_campaigns WHERE id = p_id AND tenant_id = p_tenant_id AND environment = p_environment FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Voucher campaign not found' USING ERRCODE = 'P0002'; END IF;
    k := old;
  ELSE
    k := jsonb_populate_record(NULL::public.coupon_campaigns, jsonb_build_object('id', gen_random_uuid(), 'tenant_id', p_tenant_id, 'environment', p_environment, 'code_pattern', '',
      'is_generic', FALSE, 'discount_type', 'percentage', 'discount_value', 0, 'min_cart_value', 0, 'total_codes_generated', 0, 'total_redeemed', 0, 'max_redemptions_per_customer', 1,
      'revenue_generated', 0, 'starts_at', now(), 'status', 'active', 'tags', '[]'::jsonb, 'code_source', 'marbee', 'created_at', now(), 'updated_at', now()));
  END IF;
  SELECT coalesce(jsonb_object_agg(key, value), '{}') INTO p FROM jsonb_each(p_payload) WHERE key IN ('name', 'code_pattern', 'is_generic', 'discount_type', 'discount_value', 'min_cart_value', 'max_discount_cap',
    'max_redemptions_per_customer', 'max_total_redemptions', 'budget_cap', 'starts_at', 'expires_at', 'status', 'code_source', 'valid_days')
    AND NOT (value = 'null'::jsonb AND key IN ('name', 'code_pattern', 'is_generic', 'discount_type', 'discount_value', 'min_cart_value', 'max_redemptions_per_customer', 'starts_at', 'status', 'code_source'));
  k := jsonb_populate_record(k, p);
  k.name := btrim(coalesce(k.name, '')); k.code_pattern := upper(btrim(k.code_pattern)); k.updated_at := now();
  IF k.name = '' THEN RAISE EXCEPTION 'Give the voucher a name' USING ERRCODE = 'check_violation'; END IF;
  IF k.discount_value < 0 OR (k.discount_type = 'percentage' AND k.discount_value > 100) THEN RAISE EXCEPTION 'The discount must be between 0 and 100%%' USING ERRCODE = 'check_violation'; END IF;
  IF NOT (k.discount_value < 1000000000 AND coalesce(k.max_discount_cap, 0) BETWEEN 0 AND 999999999 AND coalesce(k.min_cart_value, 0) BETWEEN 0 AND 999999999 AND coalesce(k.budget_cap, 0) BETWEEN 0 AND 99999999999) THEN
    RAISE EXCEPTION 'Amounts must be normal numbers of 0 or more' USING ERRCODE = 'check_violation'; END IF;
  IF k.expires_at <= k.starts_at THEN RAISE EXCEPTION 'The end date must be after the start date' USING ERRCODE = 'check_violation'; END IF;
  IF k.max_redemptions_per_customer < 1 OR k.max_total_redemptions < 1 OR k.budget_cap < 0 THEN RAISE EXCEPTION 'Limits must be 1 or more' USING ERRCODE = 'check_violation'; END IF;
  IF k.is_generic AND k.code_pattern !~ '^[A-Z0-9_-]{3,40}$' THEN RAISE EXCEPTION 'The shared code needs 3 to 40 letters, digits or dashes' USING ERRCODE = 'check_violation'; END IF;
  IF p_id IS NOT NULL AND k.is_generic <> old.is_generic AND EXISTS (SELECT 1 FROM public.coupon_codes WHERE campaign_id = p_id) THEN
    RAISE EXCEPTION 'A voucher with personal codes cannot become a shared code' USING ERRCODE = 'check_violation'; END IF;
  IF v_offer IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.loyalty_offers WHERE id = v_offer AND tenant_id = p_tenant_id AND environment = p_environment) THEN
    RAISE EXCEPTION 'Offer not found' USING ERRCODE = 'P0002'; END IF;
  IF k.status = 'active' THEN PERFORM public.loyalty__guard(p_tenant_id, p_environment, 'loyalty.publish'); END IF;
  IF p_id IS NULL THEN INSERT INTO public.coupon_campaigns SELECT k.*;
  ELSE UPDATE public.coupon_campaigns SET name = k.name, code_pattern = k.code_pattern, is_generic = k.is_generic, discount_type = k.discount_type, discount_value = k.discount_value,
      min_cart_value = k.min_cart_value, max_discount_cap = k.max_discount_cap, max_redemptions_per_customer = k.max_redemptions_per_customer, max_total_redemptions = k.max_total_redemptions,
      budget_cap = k.budget_cap, starts_at = k.starts_at, expires_at = k.expires_at, status = k.status, code_source = k.code_source, valid_days = k.valid_days, updated_at = now() WHERE id = p_id;
  END IF;
  IF p_payload ? 'offer_id' THEN
    UPDATE public.loyalty_offers SET voucher_campaign_id = NULL WHERE voucher_campaign_id = k.id AND id IS DISTINCT FROM v_offer;
    UPDATE public.loyalty_offers SET voucher_campaign_id = k.id WHERE id = v_offer;
  END IF;
  RETURN k.id;
END $$;

CREATE OR REPLACE FUNCTION public.voucher_campaign_delete(p_tenant_id UUID, p_environment TEXT, p_id UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.loyalty__guard(p_tenant_id, p_environment, 'loyalty.write');
  PERFORM 1 FROM public.coupon_campaigns WHERE id = p_id AND tenant_id = p_tenant_id AND environment = p_environment FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Voucher campaign not found' USING ERRCODE = 'P0002'; END IF;
  IF EXISTS (SELECT 1 FROM public.coupon_codes WHERE campaign_id = p_id AND is_claimed AND voided_at IS NULL) OR EXISTS (SELECT 1 FROM public.voucher_redemptions WHERE campaign_id = p_id) THEN
    RAISE EXCEPTION 'Customers already have codes of this voucher. Pause it instead.' USING ERRCODE = 'check_violation'; END IF;
  DELETE FROM public.coupon_campaigns WHERE id = p_id;
END $$;

CREATE OR REPLACE FUNCTION public.voucher_codes_upload(p_tenant_id UUID, p_environment TEXT, p_campaign_id UUID, p_codes TEXT[])
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n INT; bad INT; good INT;
BEGIN
  PERFORM public.loyalty__guard(p_tenant_id, p_environment, 'loyalty.write');
  IF cardinality(p_codes) > 10000 THEN RAISE EXCEPTION 'at most 10,000 codes at a time' USING ERRCODE = 'check_violation'; END IF;
  PERFORM 1 FROM public.coupon_campaigns WHERE id = p_campaign_id AND tenant_id = p_tenant_id AND environment = p_environment AND code_source = 'uploaded' AND NOT is_generic FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This voucher does not take uploaded codes' USING ERRCODE = 'check_violation'; END IF;
  SELECT count(*) FILTER (WHERE btrim(x) !~ '^[A-Za-z0-9_-]{4,64}$'), count(*) FILTER (WHERE btrim(x) ~ '^[A-Za-z0-9_-]{4,64}$') INTO bad, good FROM unnest(p_codes) x WHERE btrim(coalesce(x, '')) <> '';
  INSERT INTO public.coupon_codes (campaign_id, tenant_id, environment, code)
  SELECT p_campaign_id, p_tenant_id, p_environment, min(btrim(x)) FROM unnest(p_codes) x WHERE btrim(x) ~ '^[A-Za-z0-9_-]{4,64}$' GROUP BY upper(btrim(x)) ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  UPDATE public.coupon_campaigns SET total_codes_generated = (SELECT count(*) FROM public.coupon_codes WHERE campaign_id = p_campaign_id AND voided_at IS NULL) WHERE id = p_campaign_id;
  RETURN jsonb_build_object('added', n, 'already_there', good - n, 'not_valid', bad);
END $$;

CREATE OR REPLACE FUNCTION public.voucher_campaigns_list(p_tenant_id UUID, p_environment TEXT)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.loyalty__guard(p_tenant_id, p_environment, 'loyalty.read');
  RETURN (SELECT coalesce(jsonb_agg(to_jsonb(k) - 'tenant_id' || jsonb_build_object('offer_id', o.id, 'offer_name', o.name, 'issued', coalesce(c.issued, 0), 'available', coalesce(c.free, 0),
      'expired_unused', coalesce(c.expired, 0), 'redeemed', coalesce(r.n, 0), 'discount', r.disc, 'revenue', r.rev, 'problems', coalesce(r.bad, 0)) ORDER BY k.created_at DESC), '[]')
    FROM public.coupon_campaigns k LEFT JOIN public.loyalty_offers o ON o.voucher_campaign_id = k.id
    LEFT JOIN LATERAL (SELECT count(*) FILTER (WHERE x.is_claimed) AS issued, count(*) FILTER (WHERE NOT x.is_claimed AND NOT x.is_redeemed) AS free,
      count(*) FILTER (WHERE x.is_claimed AND NOT x.is_redeemed AND x.expires_at <= now()) AS expired FROM public.coupon_codes x WHERE x.campaign_id = k.id AND x.voided_at IS NULL) c ON TRUE
    LEFT JOIN LATERAL (SELECT count(*) AS n, sum(x.discount) AS disc, sum(x.cart_value) AS rev, count(*) FILTER (WHERE x.problem IS NOT NULL) AS bad
      FROM public.voucher_redemptions x WHERE x.campaign_id = k.id AND x.reversed_at IS NULL) r ON TRUE
    WHERE k.tenant_id = p_tenant_id AND k.environment = p_environment);
END $$;

CREATE OR REPLACE FUNCTION public.voucher_codes_list(p_tenant_id UUID, p_environment TEXT, p_campaign_id UUID, p_search TEXT DEFAULT NULL, p_state TEXT DEFAULT NULL, p_page INT DEFAULT 1, p_page_size INT DEFAULT 25)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s TEXT := nullif(btrim(p_search), ''); sz INT := least(greatest(coalesce(p_page_size, 25), 1), 1000);
BEGIN
  PERFORM public.loyalty__guard(p_tenant_id, p_environment, 'loyalty.read');
  s := '%' || replace(replace(replace(s, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  RETURN (WITH hit AS (
    SELECT d.id, d.code, d.claimed_by_customer_id AS customer_id, coalesce(nullif(btrim(concat_ws(' ', c.first_name, c.last_name)), ''), c.email, c.mobile) AS customer, d.claimed_at, d.redeemed_at,
      d.expires_at, d.order_id, d.discount_applied, d.created_at, CASE WHEN d.is_redeemed THEN 'used' WHEN d.expires_at <= now() THEN 'expired' WHEN d.is_claimed THEN 'given' ELSE 'available' END AS state,
      (SELECT x.id FROM public.voucher_redemptions x WHERE x.code_id = d.id AND x.reversed_at IS NULL ORDER BY x.created_at LIMIT 1) AS redemption_id
    FROM public.coupon_codes d LEFT JOIN public.customers c ON c.id = d.claimed_by_customer_id
    WHERE d.campaign_id = p_campaign_id AND d.tenant_id = p_tenant_id AND d.environment = p_environment AND d.voided_at IS NULL
      AND (s IS NULL OR d.code ILIKE s OR c.email ILIKE s OR concat_ws(' ', c.first_name, c.last_name) ILIKE s))
  , f AS (SELECT * FROM hit WHERE p_state IS NULL OR state = p_state)
  SELECT jsonb_build_object('total', (SELECT count(*) FROM f), 'rows', coalesce((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.claimed_at DESC NULLS LAST, p.created_at, p.id)
    FROM (SELECT * FROM f ORDER BY claimed_at DESC NULLS LAST, created_at, id LIMIT sz OFFSET (greatest(coalesce(p_page, 1), 1) - 1) * sz) p), '[]')));
END $$;

DO $$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY['voucher__code(text)', 'voucher__issue(uuid,text,uuid,uuid[],text,jsonb)', 'voucher__redeem(uuid,text,text,text,numeric,uuid,text)', 'voucher_tick(int)',
    'voucher_redeem(uuid,text,text,text,numeric,uuid)', 'voucher_redemption_reverse(uuid,text,uuid,boolean)', 'voucher_campaign_save(uuid,text,uuid,jsonb)', 'voucher_campaign_delete(uuid,text,uuid)',
    'voucher_codes_upload(uuid,text,uuid,text[])', 'voucher_campaigns_list(uuid,text)', 'voucher_codes_list(uuid,text,uuid,text,text,int,int)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
    IF f !~ '^(voucher__|voucher_tick)' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated', f); END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('marbee-voucher-tick', '5-59/10 * * * *', 'SELECT public.voucher_tick()');
  END IF;
END $$;
