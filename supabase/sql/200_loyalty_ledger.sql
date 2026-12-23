-- =============================================================================
-- 200 · Loyalty: points ledger, tiers, safe permissions (D-075)
--
-- * loyalty_points_ledger: every change of points. A member's balance is always the sum of the entries.
--   Earn (purchases or by hand), redeem, expire, refund reversal, correction. Repeating a call changes nothing.
-- * Tiers go up and down. Two loyalty members can be joined in customer_merge (sql/175).
-- * Security: a member of a workspace could write points directly, whatever their role; enrol_customer_loyalty accepted a
--   customer of another workspace; upsert_loyalty_offer (sql/62) had lost its permission check. All closed here.
--
-- Needs: 47, 48, 62, 66, 67, 141, 175. Safe to re-run.
-- Jobs: loyalty_tick() every 10 minutes (created below when pg_cron is present).
-- Rollback (points history is lost, balances stay):
--   SELECT cron.unschedule('marbee-loyalty-tick');
--   DROP TABLE public.loyalty_points_ledger CASCADE;
--   DROP FUNCTION public.loyalty__post, public.loyalty__retier, public.loyalty_points_change, public.loyalty_tick,
--     public.loyalty_enroll, public.loyalty_tiers_save, public.loyalty_program_settings_save, public.loyalty_members_list,
--     public.loyalty_overview, public.loyalty__ledger_guard;
--   then run the CREATE OR REPLACE FUNCTION parts of 48 (the whole file cannot run twice), 62_offers_extended_fields + 66 (upsert_loyalty_offer) and 175 (customer_merge) again,
--   DROP FUNCTION public.loyalty__combine; and GRANT ALL ON the loyalty_* tables TO authenticated (not advised).
-- =============================================================================

-- Who is calling: a signed-in person needs the permission; server code (service role, jobs) has no user.
CREATE OR REPLACE FUNCTION public.loyalty__guard(p_tenant UUID, p_env TEXT, p_perm TEXT)
RETURNS VOID LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_tenant IS NULL THEN RAISE EXCEPTION 'workspace is required' USING ERRCODE = 'check_violation'; END IF;
  IF p_env IS NULL OR p_env NOT IN ('production', 'staging', 'development') THEN
    RAISE EXCEPTION 'invalid environment' USING ERRCODE = 'check_violation';
  END IF;
  IF auth.uid() IS NOT NULL THEN
    IF NOT public.user_has_tenant_access(p_tenant) OR NOT public.user_has_permission(p_tenant, p_perm) THEN
      RAISE EXCEPTION 'You do not have permission to do this in this workspace' USING ERRCODE = '42501';
    END IF;
  ELSIF current_setting('role', true) IN ('authenticated', 'anon') THEN
    RAISE EXCEPTION 'Sign in first' USING ERRCODE = '42501';
  END IF;
END $$;

-- ---- Ledger --------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.loyalty_points_ledger (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment     TEXT NOT NULL,
  program_id      UUID NOT NULL REFERENCES public.loyalty_programs(id) ON DELETE CASCADE,
  member_id       UUID NOT NULL REFERENCES public.loyalty_members(id) ON DELETE CASCADE,
  customer_id     UUID NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  entry_type      TEXT NOT NULL CHECK (entry_type IN ('opening', 'earn', 'bonus', 'redeem', 'redeem_return', 'expire',
                                                      'refund_reversal', 'adjust', 'merge', 'tier')),
  points          INT NOT NULL,                 -- + or −; the balance is the sum
  qualifying      INT NOT NULL DEFAULT 0,       -- counts towards lifetime points and tiers (purchases and their refunds)
  remaining       INT NOT NULL DEFAULT 0 CHECK (remaining >= 0),   -- unspent part of a credit; used oldest first
  balance_after   INT NOT NULL,
  expires_at      TIMESTAMPTZ,
  reference       TEXT,                         -- order number
  reason          TEXT,
  metadata        JSONB NOT NULL DEFAULT '{}',
  idempotency_key TEXT NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 300),
  created_by      UUID,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, environment, idempotency_key),
  CHECK (points <> 0 OR qualifying <> 0 OR entry_type IN ('merge', 'tier'))
);
CREATE INDEX IF NOT EXISTS idx_lpl_member ON public.loyalty_points_ledger (member_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_lpl_customer ON public.loyalty_points_ledger (customer_id);
CREATE INDEX IF NOT EXISTS idx_lpl_open ON public.loyalty_points_ledger (expires_at) WHERE remaining > 0 AND expires_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_lpl_reference ON public.loyalty_points_ledger (tenant_id, environment, reference) WHERE reference IS NOT NULL;

-- History cannot be rewritten: only the unspent part, and whose it is (a merge), may change.
CREATE OR REPLACE FUNCTION public.loyalty__ledger_guard() RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF (to_jsonb(NEW) - 'remaining' - 'member_id' - 'customer_id') IS DISTINCT FROM (to_jsonb(OLD) - 'remaining' - 'member_id' - 'customer_id') THEN
    RAISE EXCEPTION 'The points history cannot be changed; add a correction instead';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS loyalty_ledger_guard ON public.loyalty_points_ledger;
CREATE TRIGGER loyalty_ledger_guard BEFORE UPDATE ON public.loyalty_points_ledger FOR EACH ROW EXECUTE FUNCTION public.loyalty__ledger_guard();

-- Balances from before the ledger become its first entry.
INSERT INTO public.loyalty_points_ledger (tenant_id, environment, program_id, member_id, customer_id, entry_type, points, qualifying,
  remaining, balance_after, reason, idempotency_key, created_at)
SELECT m.tenant_id, m.environment, m.program_id, m.id, m.customer_id, 'opening', m.points_balance, m.lifetime_points,
  greatest(m.points_balance, 0), m.points_balance, 'Balance before the points history started', 'opening:' || m.id, m.enrolled_at
FROM public.loyalty_members m
WHERE (m.points_balance <> 0 OR m.lifetime_points <> 0)
  AND NOT EXISTS (SELECT 1 FROM public.loyalty_points_ledger l WHERE l.member_id = m.id)
ON CONFLICT DO NOTHING;

-- ---- Access --------------------------------------------------------------------------------------------
ALTER TABLE public.loyalty_points_ledger ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS loyalty_points_ledger_read ON public.loyalty_points_ledger;
CREATE POLICY loyalty_points_ledger_read ON public.loyalty_points_ledger FOR SELECT
  USING (tenant_id IN (SELECT public.user_tenant_ids()) AND public.user_has_permission(tenant_id, 'loyalty.read'));
REVOKE ALL ON public.loyalty_points_ledger FROM anon, authenticated;
GRANT SELECT ON public.loyalty_points_ledger TO authenticated;
GRANT ALL ON public.loyalty_points_ledger TO service_role;

-- Programs, tiers and members: read for the workspace, written by functions only.
REVOKE ALL ON public.loyalty_programs, public.loyalty_tiers, public.loyalty_members, public.loyalty_offers,
  public.offer_decision_policies, public.offer_policy_links, public.offer_decision_log FROM anon, authenticated;
GRANT SELECT ON public.loyalty_programs, public.loyalty_tiers, public.loyalty_members, public.loyalty_offers,
  public.offer_decision_policies, public.offer_policy_links, public.offer_decision_log TO authenticated;
-- Offers: the list screen changes the status and deletes directly; both need the permission, counters cannot be touched.
GRANT DELETE ON public.loyalty_offers TO authenticated;
GRANT UPDATE (status, updated_at) ON public.loyalty_offers TO authenticated;
DROP POLICY IF EXISTS "loyalty_offers_tenant" ON public.loyalty_offers;
DROP POLICY IF EXISTS loyalty_offers_read ON public.loyalty_offers;
CREATE POLICY loyalty_offers_read ON public.loyalty_offers FOR SELECT USING (tenant_id IN (SELECT public.user_tenant_ids()));
DROP POLICY IF EXISTS loyalty_offers_update ON public.loyalty_offers;
CREATE POLICY loyalty_offers_update ON public.loyalty_offers FOR UPDATE
  USING (public.user_has_permission(tenant_id, 'loyalty.write'))
  WITH CHECK (public.user_has_permission(tenant_id, 'loyalty.write') AND (status <> 'active' OR public.user_has_permission(tenant_id, 'loyalty.publish')));
DROP POLICY IF EXISTS loyalty_offers_delete ON public.loyalty_offers;
CREATE POLICY loyalty_offers_delete ON public.loyalty_offers FOR DELETE USING (public.user_has_permission(tenant_id, 'loyalty.write'));

-- ---- Offer save: permission back, audience limit kept, unknown channel no longer an error ---------------
ALTER TABLE public.loyalty_offers ADD COLUMN IF NOT EXISTS cost_per_use NUMERIC(12, 2) CHECK (cost_per_use IS NULL OR cost_per_use >= 0);
ALTER TABLE public.loyalty_offers ADD COLUMN IF NOT EXISTS max_per_customer INT CHECK (max_per_customer IS NULL OR max_per_customer > 0);

DO $$ DECLARE r RECORD; BEGIN   -- one version only
  FOR r IN SELECT oid::regprocedure AS f FROM pg_proc WHERE proname = 'upsert_loyalty_offer' AND pronamespace = 'public'::regnamespace LOOP
    EXECUTE 'DROP FUNCTION ' || r.f;
  END LOOP;
END $$;
CREATE FUNCTION public.upsert_loyalty_offer(p_tenant_id UUID, p_environment TEXT, p_id UUID DEFAULT NULL, p_payload JSONB DEFAULT '{}')
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE o public.loyalty_offers%ROWTYPE; p JSONB; v_col TEXT;
  v_allowed TEXT[] := ARRAY['program_id', 'name', 'slug', 'description', 'offer_type', 'offer_value', 'max_discount', 'min_purchase', 'channel',
    'placement', 'status', 'priority', 'stacking_mode', 'starts_at', 'ends_at', 'budget_total', 'max_redemptions', 'frequency_cap_hours',
    'audience_id', 'required_tier_slug', 'eligibility_rules', 'personalization', 'tags', 'expected_lift', 'margin_impact', 'propensity_weight',
    'image_url', 'thumbnail_url', 'terms_and_conditions', 'cta_params', 'redemption_type', 'redemption_instructions', 'target_industry',
    'cost_per_use', 'max_per_customer'];
  v_required TEXT[] := ARRAY['name', 'slug', 'offer_type', 'offer_value', 'channel', 'placement', 'status', 'priority', 'stacking_mode',
    'eligibility_rules', 'personalization', 'tags', 'expected_lift', 'margin_impact', 'propensity_weight', 'cta_params', 'redemption_type'];
BEGIN
  PERFORM public.loyalty__guard(p_tenant_id, p_environment, 'loyalty.write');
  IF jsonb_typeof(p_payload) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'The offer is not valid' USING ERRCODE = 'check_violation'; END IF;
  IF p_id IS NOT NULL THEN
    SELECT * INTO o FROM public.loyalty_offers WHERE id = p_id AND tenant_id = p_tenant_id AND environment = p_environment FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Offer not found' USING ERRCODE = 'P0002'; END IF;
  END IF;
  -- Only known fields; a missing or empty required field keeps its value (or the default for a new offer).
  SELECT coalesce(jsonb_object_agg(key, value), '{}') INTO p FROM jsonb_each(p_payload)
  WHERE key = ANY (v_allowed) AND NOT (key = ANY (v_required) AND value = 'null'::jsonb);
  IF p ->> 'required_tier_slug' = '' THEN p := p || '{"required_tier_slug": null}'; END IF;
  IF p_id IS NULL THEN
    o := jsonb_populate_record(NULL::public.loyalty_offers, jsonb_build_object('id', gen_random_uuid(), 'tenant_id', p_tenant_id,
      'environment', p_environment, 'offer_type', 'discount_percent', 'offer_value', 0, 'channel', 'any', 'placement', 'any', 'status', 'draft',
      'priority', 50, 'stacking_mode', 'exclusive', 'budget_spent', 0, 'redemption_count', 0, 'eligibility_rules', '[]'::jsonb,
      'personalization', '{}'::jsonb, 'tags', '[]'::jsonb, 'expected_lift', 0, 'margin_impact', 0, 'propensity_weight', 1, 'cta_params', '[]'::jsonb,
      'redemption_type', 'auto', 'created_at', now(), 'updated_at', now(), 'budget_reserved', 0, 'reserved_count', 0));
  END IF;
  o := jsonb_populate_record(o, p);
  o.name := btrim(o.name); o.slug := lower(btrim(o.slug)); o.updated_at := now();
  IF coalesce(o.name, '') = '' OR coalesce(o.slug, '') = '' THEN RAISE EXCEPTION 'Give the offer a name' USING ERRCODE = 'check_violation'; END IF;
  IF o.offer_value < 0 OR (o.offer_type = 'discount_percent' AND o.offer_value > 100) THEN
    RAISE EXCEPTION 'The discount must be between 0 and 100%%' USING ERRCODE = 'check_violation'; END IF;
  IF NOT (o.offer_value < 1000000000 AND coalesce(o.max_discount, 0) BETWEEN 0 AND 999999999 AND coalesce(o.min_purchase, 0) BETWEEN 0 AND 999999999 AND coalesce(o.budget_total, 0) BETWEEN 0 AND 99999999999      -- also refuses "NaN", which counts as larger than any number
      AND coalesce(o.cost_per_use, 0) BETWEEN 0 AND 999999999 AND coalesce(o.max_redemptions, 0) >= 0 AND coalesce(o.max_per_customer, 1) >= 1) THEN
    RAISE EXCEPTION 'Amounts and limits of the offer must be normal numbers of 0 or more' USING ERRCODE = 'check_violation'; END IF;
  IF o.ends_at <= o.starts_at THEN RAISE EXCEPTION 'The end date must be after the start date' USING ERRCODE = 'check_violation'; END IF;
  IF o.status = 'active' THEN PERFORM public.loyalty__guard(p_tenant_id, p_environment, 'loyalty.publish'); END IF;
  IF o.program_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.loyalty_programs x WHERE x.id = o.program_id AND x.tenant_id = p_tenant_id) THEN
    RAISE EXCEPTION 'Program not found' USING ERRCODE = 'P0002'; END IF;
  IF p_id IS NULL THEN
    INSERT INTO public.loyalty_offers SELECT o.*;
  ELSE
    SELECT string_agg(format('%1$I = ($1).%1$I', c), ', ') INTO v_col FROM unnest(v_allowed || 'updated_at'::text) c;
    EXECUTE 'UPDATE public.loyalty_offers SET ' || v_col || ' WHERE id = $2' USING o, p_id;
  END IF;
  RETURN o.id;
END $$;

-- ---- Copy of loyalty data on the customer: count members only when one joins or leaves -------------------
CREATE OR REPLACE FUNCTION public.sync_customer_loyalty_flags() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE m public.loyalty_members%ROWTYPE; was INT := 0; is_now INT := 0;
BEGIN
  IF TG_OP <> 'INSERT' THEN was := (OLD.status = 'active')::int; END IF;
  IF TG_OP <> 'DELETE' THEN is_now := (NEW.status = 'active')::int; m := NEW; END IF;
  IF was <> is_now THEN
    UPDATE public.loyalty_programs SET member_count = greatest(member_count + is_now - was, 0) WHERE id = coalesce(NEW.program_id, OLD.program_id);
  END IF;
  IF TG_OP = 'DELETE' OR (TG_OP = 'UPDATE' AND NEW.customer_id <> OLD.customer_id) THEN
    -- the customer who no longer has this membership may still have another one
    UPDATE public.customers c SET loyalty_member = coalesce(x.status = 'active', FALSE), loyalty_program_id = x.program_id, loyalty_program_name = x.pname,
      loyalty_tier_slug = x.tslug, loyalty_tier_name = x.tname, loyalty_points_balance = coalesce(x.points_balance, 0),
      loyalty_lifetime_points = coalesce(x.lifetime_points, 0), loyalty_status = x.status, loyalty_enrolled_at = x.enrolled_at
    FROM (SELECT 1) one LEFT JOIN LATERAL (SELECT lm.*, p.name AS pname, t.slug AS tslug, t.name AS tname FROM public.loyalty_members lm
      JOIN public.loyalty_programs p ON p.id = lm.program_id LEFT JOIN public.loyalty_tiers t ON t.id = lm.tier_id
      WHERE lm.customer_id = OLD.customer_id AND lm.id <> OLD.id ORDER BY lm.enrolled_at LIMIT 1) x ON TRUE
    WHERE c.id = OLD.customer_id;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  END IF;
  UPDATE public.customers c SET loyalty_member = m.status = 'active', loyalty_program_id = m.program_id, loyalty_program_name = p.name,
    loyalty_tier_slug = t.slug, loyalty_tier_name = t.name, loyalty_points_balance = m.points_balance,
    loyalty_lifetime_points = m.lifetime_points, loyalty_status = m.status, loyalty_enrolled_at = m.enrolled_at
  FROM public.loyalty_programs p LEFT JOIN public.loyalty_tiers t ON t.id = m.tier_id
  WHERE c.id = m.customer_id AND c.tenant_id = m.tenant_id AND p.id = m.program_id;
  RETURN NEW;
END $$;

-- ---- The only way points change --------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.loyalty__post(
  p_member UUID, p_type TEXT, p_points INT, p_key TEXT, p_qualifying INT DEFAULT 0, p_reference TEXT DEFAULT NULL,
  p_expires TIMESTAMPTZ DEFAULT NULL, p_reason TEXT DEFAULT NULL, p_meta JSONB DEFAULT '{}', p_lot UUID DEFAULT NULL)
RETURNS public.loyalty_points_ledger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE m public.loyalty_members%ROWTYPE; l public.loyalty_points_ledger%ROWTYPE; v_after INT;
BEGIN
  SELECT * INTO m FROM public.loyalty_members WHERE id = p_member FOR UPDATE;      -- one change at a time per member
  IF NOT FOUND THEN RAISE EXCEPTION 'Loyalty member not found' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO l FROM public.loyalty_points_ledger WHERE tenant_id = m.tenant_id AND environment = m.environment AND idempotency_key = p_key;
  IF FOUND THEN
    IF l.member_id <> m.id OR l.entry_type <> p_type OR l.points <> p_points THEN
      RAISE EXCEPTION 'This request key was already used for a different change' USING ERRCODE = '23505';
    END IF;
    RETURN l;
  END IF;
  IF p_type IN ('earn', 'bonus', 'redeem') AND m.status <> 'active' THEN
    RAISE EXCEPTION 'This membership is not active' USING ERRCODE = 'check_violation'; END IF;
  IF p_type IN ('redeem') AND m.points_balance + p_points < 0 THEN
    RAISE EXCEPTION 'Not enough points: % available', greatest(m.points_balance, 0) USING ERRCODE = 'check_violation'; END IF;
  v_after := m.points_balance + p_points;

  IF p_points < 0 THEN        -- use up the oldest points first (a given credit before the others)
    WITH open AS (
      SELECT x.id, x.remaining, coalesce(sum(x.remaining) OVER (ORDER BY (x.id = p_lot) DESC NULLS LAST, x.expires_at NULLS LAST, x.created_at, x.id
        ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS before
      FROM public.loyalty_points_ledger x WHERE x.member_id = m.id AND x.remaining > 0)
    UPDATE public.loyalty_points_ledger x SET remaining = x.remaining - least(o.remaining, -p_points - o.before)
    FROM open o WHERE x.id = o.id AND o.before < -p_points;
  END IF;

  INSERT INTO public.loyalty_points_ledger (tenant_id, environment, program_id, member_id, customer_id, entry_type, points, qualifying, remaining,
    balance_after, expires_at, reference, reason, metadata, idempotency_key, created_by)
  VALUES (m.tenant_id, m.environment, m.program_id, m.id, m.customer_id, p_type, p_points, p_qualifying,
    CASE WHEN p_points > 0 THEN greatest(least(p_points, v_after), 0) ELSE 0 END,     -- a debt from a refund is paid first
    v_after, CASE WHEN p_points > 0 THEN p_expires END, left(p_reference, 200), left(p_reason, 500), coalesce(p_meta, '{}'), p_key, auth.uid())
  RETURNING * INTO l;
  UPDATE public.loyalty_members SET points_balance = v_after, lifetime_points = lifetime_points + p_qualifying,
    last_activity_at = CASE WHEN p_type IN ('expire', 'tier') THEN last_activity_at ELSE now() END WHERE id = m.id;
  IF p_qualifying <> 0 THEN PERFORM public.loyalty__retier(m.program_id, m.id); END IF;
  RETURN l;
END $$;

-- Tier = the highest one whose points are reached. Lifetime points, or those of the last N days if the program says so.
CREATE OR REPLACE FUNCTION public.loyalty__retier(p_program UUID, p_member UUID DEFAULT NULL)
RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_days INT; n INT;
BEGIN
  SELECT nullif(settings ->> 'tier_window_days', '')::int INTO v_days FROM public.loyalty_programs WHERE id = p_program;
  WITH basis AS (
    SELECT m.id, m.tier_id, CASE WHEN v_days IS NULL THEN m.lifetime_points ELSE coalesce((SELECT sum(l.qualifying) FROM public.loyalty_points_ledger l
      WHERE l.member_id = m.id AND l.created_at > now() - make_interval(days => v_days)), 0) END AS pts
    FROM public.loyalty_members m WHERE m.program_id = p_program AND (p_member IS NULL OR m.id = p_member)
  ), want AS (
    SELECT b.id, b.tier_id AS old, (SELECT t.id FROM public.loyalty_tiers t WHERE t.program_id = p_program AND t.min_points <= greatest(b.pts, 0)
      ORDER BY t.min_points DESC, t.sort_order DESC LIMIT 1) AS new FROM basis b
  ), upd AS (
    UPDATE public.loyalty_members m SET tier_id = w.new FROM want w WHERE m.id = w.id AND w.new IS DISTINCT FROM w.old
    RETURNING m.*, w.old AS old_tier
  )
  INSERT INTO public.loyalty_points_ledger (tenant_id, environment, program_id, member_id, customer_id, entry_type, points, balance_after, reason, metadata, idempotency_key, created_by)
  SELECT u.tenant_id, u.environment, u.program_id, u.id, u.customer_id, 'tier', 0, u.points_balance,
    CASE WHEN a.name IS NULL THEN 'Tier set to ' || coalesce(b.name, 'none') ELSE 'Tier changed from ' || a.name || ' to ' || coalesce(b.name, 'none') END,
    jsonb_build_object('from', a.slug, 'to', b.slug), 'tier:' || gen_random_uuid(), auth.uid()
  FROM upd u LEFT JOIN public.loyalty_tiers a ON a.id = u.old_tier LEFT JOIN public.loyalty_tiers b ON b.id = u.tier_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

CREATE OR REPLACE FUNCTION public.loyalty__expiry(p_program UUID) RETURNS TIMESTAMPTZ
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT now() + make_interval(days => nullif(settings ->> 'points_expiry_days', '')::int) FROM public.loyalty_programs WHERE id = p_program;
$$;

-- By hand or from server code: give, redeem, take back a redemption, or correct. The key makes a repeat harmless.
CREATE OR REPLACE FUNCTION public.loyalty_points_change(
  p_tenant_id UUID, p_environment TEXT, p_member_id UUID, p_action TEXT, p_points INT, p_key TEXT, p_reason TEXT DEFAULT NULL, p_reference TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE m public.loyalty_members%ROWTYPE; l public.loyalty_points_ledger%ROWTYPE; r public.loyalty_points_ledger%ROWTYPE; v_points INT; v_type TEXT;
BEGIN
  PERFORM public.loyalty__guard(p_tenant_id, p_environment, 'loyalty.write');
  SELECT * INTO m FROM public.loyalty_members WHERE id = p_member_id AND tenant_id = p_tenant_id AND environment = p_environment;
  IF NOT FOUND THEN RAISE EXCEPTION 'Loyalty member not found' USING ERRCODE = 'P0002'; END IF;
  IF coalesce(btrim(p_key), '') = '' THEN RAISE EXCEPTION 'a request key is required' USING ERRCODE = 'check_violation'; END IF;
  IF p_action NOT IN ('earn', 'bonus', 'redeem', 'redeem_return', 'adjust') THEN RAISE EXCEPTION 'unknown action' USING ERRCODE = 'check_violation'; END IF;
  IF p_points IS NULL OR p_points = 0 OR abs(p_points::bigint) > 10000000 OR (p_action <> 'adjust' AND p_points < 0) THEN
    RAISE EXCEPTION 'Enter a number of points' USING ERRCODE = 'check_violation'; END IF;
  IF p_action = 'adjust' AND coalesce(btrim(p_reason), '') = '' THEN RAISE EXCEPTION 'Say why the points are corrected' USING ERRCODE = 'check_violation'; END IF;
  v_type := p_action; v_points := CASE WHEN p_action = 'redeem' THEN -p_points ELSE p_points END;
  IF p_action = 'redeem_return' THEN     -- at most what was redeemed under that reference
    PERFORM 1 FROM public.loyalty_members WHERE id = m.id FOR UPDATE;
    IF NOT EXISTS (SELECT 1 FROM public.loyalty_points_ledger WHERE tenant_id = p_tenant_id AND environment = p_environment AND idempotency_key = 'hand:' || p_key)
       AND p_points > (SELECT coalesce(-sum(x.points), 0) FROM public.loyalty_points_ledger x
         WHERE x.member_id = m.id AND x.reference = p_reference AND x.entry_type IN ('redeem', 'redeem_return')) THEN
      RAISE EXCEPTION 'More points than were redeemed for this order' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  l := public.loyalty__post(m.id, v_type, v_points, 'hand:' || p_key, CASE WHEN p_action = 'earn' THEN v_points ELSE 0 END, p_reference,
    public.loyalty__expiry(m.program_id), p_reason);
  SELECT * INTO m FROM public.loyalty_members WHERE id = m.id;
  RETURN jsonb_build_object('entry_id', l.id, 'points', l.points, 'balance', m.points_balance, 'lifetime', m.lifetime_points, 'tier_id', m.tier_id);
END $$;

-- ---- Purchases, refunds, expiry (job) ----------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.loyalty__order_ref(p JSONB, p_event UUID) RETURNS TEXT LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT coalesce(nullif(btrim(p ->> 'order_id'), ''), nullif(btrim(p ->> 'orderId'), ''), nullif(btrim(p ->> 'order_number'), ''),
    nullif(btrim(p ->> 'transaction_id'), ''), 'event ' || p_event);
$$;

-- An order amount from an event. Impossible values (negative, or a billion and more) are "unknown": one bad row must never stop a job for everyone.
CREATE OR REPLACE FUNCTION public.loyalty__amount(p TEXT) RETURNS NUMERIC LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN public.audience_num(p) >= 0 AND public.audience_num(p) < 1000000000 THEN public.audience_num(p) END;
$$;
-- The refund amount: nothing said = NULL (the whole order). Some shops send it as a negative number.
CREATE OR REPLACE FUNCTION public.loyalty__refund_amount(p JSONB, p_prop TEXT) RETURNS NUMERIC LANGUAGE sql IMMUTABLE AS $$
  SELECT abs(public.audience_num(coalesce(p ->> p_prop, p ->> 'refund_amount', p ->> 'amount')));
$$;
CREATE OR REPLACE FUNCTION public.loyalty__order_code(p JSONB) RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT nullif(upper(btrim(coalesce(p ->> 'coupon_code', p ->> 'discount_code', p ->> 'voucher_code', p ->> 'promo_code', p ->> 'coupon'))), '');
$$;

CREATE OR REPLACE FUNCTION public.loyalty_tick(p_max INT DEFAULT 5000) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r RECORD; n_earn INT := 0; n_back INT := 0; n_exp INT := 0; n_tier INT := 0; n_fail INT := 0; v INT;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('loyalty_tick')) THEN RETURN jsonb_build_object('skipped', 'already running'); END IF;
  -- Earn: purchases of active members since they joined. Looks back 35 days, so a purchase linked to its customer later still counts.
  FOR r IN
    SELECT m.id AS member, e.id AS event, public.loyalty__order_ref(e.properties, e.id) AS ref, amt.a,
           floor(amt.a * p.earn_rate * coalesce(t.points_multiplier, 1)) AS pts, p.id AS program, e.timestamp AS at
    FROM public.loyalty_programs p
    JOIN public.audience_semantic_roles s ON s.tenant_id = p.tenant_id AND s.environment = p.environment AND s.role = 'purchase' AND s.amount_property IS NOT NULL
    JOIN public.events e ON e.tenant_id = p.tenant_id AND e.environment = p.environment AND e.event_type = s.event_type
      AND e.timestamp > now() - interval '35 days' AND e.timestamp <= now() AND e.customer_id IS NOT NULL
    JOIN public.loyalty_members m ON m.program_id = p.id AND m.customer_id = e.customer_id AND m.status = 'active' AND e.timestamp >= m.enrolled_at
    LEFT JOIN public.loyalty_tiers t ON t.id = m.tier_id
    CROSS JOIN LATERAL (SELECT public.loyalty__amount(e.properties ->> s.amount_property) AS a) amt
    WHERE p.status = 'active' AND (p.settings ->> 'auto_earn')::boolean IS TRUE AND floor(amt.a * p.earn_rate * coalesce(t.points_multiplier, 1)) BETWEEN 1 AND 10000000
      AND NOT EXISTS (SELECT 1 FROM public.loyalty_points_ledger l WHERE l.tenant_id = p.tenant_id AND l.environment = p.environment
        AND l.idempotency_key = 'order:' || p.id || ':' || public.loyalty__order_ref(e.properties, e.id))
    ORDER BY e.timestamp LIMIT p_max
  LOOP
    BEGIN
      PERFORM public.loyalty__post(r.member, 'earn', r.pts::int, 'order:' || r.program || ':' || r.ref, r.pts::int, r.ref,
        public.loyalty__expiry(r.program), 'Purchase', jsonb_build_object('amount', r.a, 'event_id', r.event));
      n_earn := n_earn + 1;
    EXCEPTION WHEN unique_violation OR check_violation THEN n_fail := n_fail + 1;   -- the same order sent twice in one batch
    END;
  END LOOP;
  -- Refunds: take back the order's points in proportion; without an amount, all of them.
  FOR r IN
    SELECT l.id AS lot, l.member_id AS member, l.points AS earned, l.qualifying > 0 AS counts, l.program_id AS program, e.id AS event, 'refund:' || l.id || ':' || rf.id AS key, l.reference AS ref,
           (l.metadata ->> 'amount')::numeric AS paid, rf.back
    FROM public.audience_semantic_roles s
    JOIN public.events e ON e.tenant_id = s.tenant_id AND e.environment = s.environment AND e.event_type = s.event_type AND e.timestamp > now() - interval '120 days'
    JOIN public.loyalty_points_ledger l ON l.tenant_id = s.tenant_id AND l.environment = s.environment AND (l.entry_type = 'earn' OR (l.entry_type = 'bonus' AND l.metadata ? 'decision_id'))
      AND l.reference = public.loyalty__order_ref(e.properties, e.id)
    CROSS JOIN LATERAL (SELECT public.loyalty__refund_amount(e.properties, s.amount_property) AS back, coalesce(nullif(btrim(e.properties ->> 'refund_id'), ''), nullif(btrim(e.properties ->> 'refundId'), ''), e.id::text) AS id) rf      -- the same refund sent twice is one refund
    WHERE s.role = 'refund' AND coalesce(rf.back, 1) > 0 AND NOT EXISTS (SELECT 1 FROM public.loyalty_points_ledger x WHERE x.tenant_id = s.tenant_id AND x.environment = s.environment
      AND x.idempotency_key = 'refund:' || l.id || ':' || rf.id)
    ORDER BY e.timestamp LIMIT p_max
  LOOP
    PERFORM 1 FROM public.loyalty_members WHERE id = r.member FOR UPDATE;
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.loyalty_points_ledger x WHERE x.member_id = r.member AND x.idempotency_key = r.key);
    SELECT r.earned + coalesce(sum(x.points), 0) INTO v FROM public.loyalty_points_ledger x
    WHERE x.member_id = r.member AND x.entry_type = 'refund_reversal' AND x.metadata ->> 'earn_id' = r.lot::text;
    v := least(v, CASE WHEN r.back IS NULL OR coalesce(r.paid, 0) <= 0 THEN r.earned ELSE ceil(r.earned * least(r.back / r.paid, 1))::int END);
    CONTINUE WHEN v <= 0;
    PERFORM public.loyalty__post(r.member, 'refund_reversal', -v, r.key, CASE WHEN r.counts THEN -v ELSE 0 END, r.ref, NULL, 'Refund', jsonb_build_object('earn_id', r.lot, 'event_id', r.event), r.lot);
    n_back := n_back + 1;
  END LOOP;
  -- Expiry
  FOR r IN SELECT l.id, l.member_id, l.remaining FROM public.loyalty_points_ledger l WHERE l.remaining > 0 AND l.expires_at <= now() ORDER BY l.expires_at LIMIT p_max LOOP
    PERFORM 1 FROM public.loyalty_members WHERE id = r.member_id FOR UPDATE;
    SELECT remaining INTO v FROM public.loyalty_points_ledger WHERE id = r.id;     -- may have been spent a moment ago
    CONTINUE WHEN v <= 0;
    PERFORM public.loyalty__post(r.member_id, 'expire', -v, 'expire:' || r.id, 0, NULL, NULL, 'Points expired', '{}', r.id);
    n_exp := n_exp + 1;
  END LOOP;
  -- Tiers that depend on a period can drop without any new entry.
  FOR r IN SELECT id FROM public.loyalty_programs WHERE status = 'active' AND nullif(settings ->> 'tier_window_days', '') IS NOT NULL LOOP
    n_tier := n_tier + public.loyalty__retier(r.id);
  END LOOP;
  RETURN jsonb_build_object('earned', n_earn, 'refunds', n_back, 'expired', n_exp, 'tiers', n_tier, 'repeats', n_fail);
END $$;

-- ---- Enrol ------------------------------------------------------------------------------------------------
-- p_customer_ids NULL = everyone (p_scope 'all') or everyone who has bought ('buyers').
CREATE OR REPLACE FUNCTION public.loyalty_enroll(p_tenant_id UUID, p_environment TEXT, p_program_id UUID, p_customer_ids UUID[] DEFAULT NULL, p_scope TEXT DEFAULT 'buyers')
RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n INT;
BEGIN
  PERFORM public.loyalty__guard(p_tenant_id, p_environment, 'loyalty.write');
  IF NOT EXISTS (SELECT 1 FROM public.loyalty_programs WHERE id = p_program_id AND tenant_id = p_tenant_id AND environment = p_environment) THEN
    RAISE EXCEPTION 'Program not found in this workspace' USING ERRCODE = 'P0002'; END IF;
  IF p_customer_ids IS NOT NULL AND EXISTS (SELECT 1 FROM unnest(p_customer_ids) x WHERE NOT EXISTS (SELECT 1 FROM public.customers c
      WHERE c.id = x AND c.tenant_id = p_tenant_id AND c.environment = p_environment AND c.deleted_at IS NULL)) THEN
    RAISE EXCEPTION 'Customer not found in this workspace' USING ERRCODE = 'P0002'; END IF;
  INSERT INTO public.loyalty_members (tenant_id, environment, program_id, customer_id, tier_id, status)
  SELECT p_tenant_id, p_environment, p_program_id, c.id,
    (SELECT t.id FROM public.loyalty_tiers t WHERE t.program_id = p_program_id AND t.min_points <= 0 ORDER BY t.min_points DESC, t.sort_order DESC LIMIT 1), 'active'
  FROM public.customers c
  WHERE c.tenant_id = p_tenant_id AND c.environment = p_environment AND c.deleted_at IS NULL AND c.status <> 'merged'
    AND (c.id = ANY (p_customer_ids) OR (p_customer_ids IS NULL AND (p_scope = 'all' OR EXISTS (SELECT 1 FROM public.customer_metrics cm
      WHERE cm.tenant_id = p_tenant_id AND cm.environment = p_environment AND cm.customer_id = c.id AND cm.orders > 0))))
  ON CONFLICT (program_id, customer_id) DO UPDATE SET status = 'active' WHERE loyalty_members.status = 'churned';   -- suspended stays suspended
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
CREATE OR REPLACE FUNCTION public.enroll_customer_loyalty(p_tenant_id UUID, p_environment TEXT, p_customer_id UUID, p_program_id UUID)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.loyalty_enroll(p_tenant_id, coalesce(nullif(p_environment, ''), 'production'), p_program_id, ARRAY[p_customer_id]);
  RETURN (SELECT id FROM public.loyalty_members WHERE program_id = p_program_id AND customer_id = p_customer_id);
END $$;

CREATE OR REPLACE FUNCTION public.loyalty_member_set_status(p_tenant_id UUID, p_environment TEXT, p_member_id UUID, p_status TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.loyalty__guard(p_tenant_id, p_environment, 'loyalty.write');
  UPDATE public.loyalty_members SET status = p_status WHERE id = p_member_id AND tenant_id = p_tenant_id AND environment = p_environment;
  IF NOT FOUND THEN RAISE EXCEPTION 'Loyalty member not found' USING ERRCODE = 'P0002'; END IF;
END $$;

-- ---- Program settings and tiers ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.loyalty_program_settings_save(p_tenant_id UUID, p_environment TEXT, p_program_id UUID, p_settings JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s JSONB; k TEXT; v TEXT;
BEGIN
  PERFORM public.loyalty__guard(p_tenant_id, p_environment, 'loyalty.write');
  IF jsonb_typeof(p_settings) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'settings are not valid' USING ERRCODE = 'check_violation'; END IF;
  FOREACH k IN ARRAY ARRAY['points_expiry_days', 'tier_window_days'] LOOP
    v := nullif(p_settings ->> k, '');
    IF v IS NOT NULL AND (v !~ '^\d{1,4}$' OR v::int < 1) THEN RAISE EXCEPTION 'Days must be a whole number from 1 to 9999' USING ERRCODE = 'check_violation'; END IF;
  END LOOP;
  v := nullif(p_settings ->> 'point_value', '');
  IF v IS NOT NULL AND (v !~ '^\d{1,6}(\.\d{1,4})?$') THEN RAISE EXCEPTION 'The value of a point must be a positive amount' USING ERRCODE = 'check_violation'; END IF;
  UPDATE public.loyalty_programs SET settings = settings || jsonb_build_object(
      'auto_earn', coalesce((p_settings ->> 'auto_earn')::boolean, FALSE), 'points_expiry_days', nullif(p_settings ->> 'points_expiry_days', '')::int,
      'tier_window_days', nullif(p_settings ->> 'tier_window_days', '')::int, 'point_value', v::numeric), updated_at = now()
  WHERE id = p_program_id AND tenant_id = p_tenant_id AND environment = p_environment RETURNING settings INTO s;
  IF NOT FOUND THEN RAISE EXCEPTION 'Program not found' USING ERRCODE = 'P0002'; END IF;
  PERFORM public.loyalty__retier(p_program_id);
  RETURN s;
END $$;

-- The whole tier list at once: [{id?, name, min_points, points_multiplier, color, benefits}]
CREATE OR REPLACE FUNCTION public.loyalty_tiers_save(p_tenant_id UUID, p_environment TEXT, p_program_id UUID, p_tiers JSONB)
RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t JSONB; i INT := 0; keep UUID[] := '{}'; v UUID; prev INT := -1; v_min INT;
BEGIN
  PERFORM public.loyalty__guard(p_tenant_id, p_environment, 'loyalty.write');
  PERFORM 1 FROM public.loyalty_programs WHERE id = p_program_id AND tenant_id = p_tenant_id AND environment = p_environment FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Program not found' USING ERRCODE = 'P0002'; END IF;
  IF jsonb_typeof(p_tiers) IS DISTINCT FROM 'array' OR jsonb_array_length(p_tiers) NOT BETWEEN 1 AND 12 THEN
    RAISE EXCEPTION 'Add 1 to 12 tiers' USING ERRCODE = 'check_violation'; END IF;
  FOR t IN SELECT x FROM jsonb_array_elements(p_tiers) x ORDER BY (x ->> 'min_points')::int LOOP
    i := i + 1; v_min := (t ->> 'min_points')::int;
    IF coalesce(btrim(t ->> 'name'), '') = '' OR v_min IS NULL OR (i = 1 AND v_min <> 0) OR v_min <= prev
       OR coalesce((t ->> 'points_multiplier')::numeric, 1) NOT BETWEEN 0 AND 100 THEN
      RAISE EXCEPTION 'Every tier needs a name and its own number of points; the first one starts at 0' USING ERRCODE = 'check_violation'; END IF;
    prev := v_min; v := NULL;
    UPDATE public.loyalty_tiers SET name = btrim(t ->> 'name'), min_points = v_min, points_multiplier = coalesce((t ->> 'points_multiplier')::numeric, 1),
      color = coalesce(t ->> 'color', color), benefits = coalesce(t -> 'benefits', benefits), sort_order = i
    WHERE id = nullif(t ->> 'id', '')::uuid AND program_id = p_program_id RETURNING id INTO v;
    IF v IS NULL THEN
      INSERT INTO public.loyalty_tiers (program_id, tenant_id, environment, name, slug, min_points, points_multiplier, color, benefits, sort_order)
      VALUES (p_program_id, p_tenant_id, p_environment, btrim(t ->> 'name'),
        coalesce(nullif(btrim(regexp_replace(lower(t ->> 'name'), '[^a-z0-9]+', '-', 'g'), '-'), ''), 'tier-' || i), v_min,
        coalesce((t ->> 'points_multiplier')::numeric, 1), coalesce(t ->> 'color', '#94a3b8'), coalesce(t -> 'benefits', '[]'), i)
      ON CONFLICT (program_id, slug) DO UPDATE SET name = EXCLUDED.name, min_points = EXCLUDED.min_points, points_multiplier = EXCLUDED.points_multiplier,
        color = EXCLUDED.color, benefits = EXCLUDED.benefits, sort_order = EXCLUDED.sort_order RETURNING id INTO v;
    END IF;
    keep := keep || v;
  END LOOP;
  IF (SELECT count(DISTINCT x) FROM unnest(keep) x) <> i THEN RAISE EXCEPTION 'Two tiers have the same name' USING ERRCODE = 'check_violation'; END IF;
  DELETE FROM public.loyalty_tiers WHERE program_id = p_program_id AND NOT id = ANY (keep);
  PERFORM public.loyalty__retier(p_program_id);
  RETURN i;
END $$;

-- ---- Reading -------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.loyalty_members_list(p_tenant_id UUID, p_environment TEXT, p_program_id UUID, p_search TEXT DEFAULT NULL,
  p_tier UUID DEFAULT NULL, p_page INT DEFAULT 1, p_page_size INT DEFAULT 25)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s TEXT := nullif(btrim(p_search), ''); sz INT := least(greatest(coalesce(p_page_size, 25), 1), 100); r JSONB;
BEGIN
  PERFORM public.loyalty__guard(p_tenant_id, p_environment, 'loyalty.read');
  s := '%' || replace(replace(replace(s, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  WITH hit AS (
    SELECT m.*, c.email, c.mobile, btrim(concat_ws(' ', c.first_name, c.last_name)) AS name, t.name AS tier, t.color
    FROM public.loyalty_members m JOIN public.customers c ON c.id = m.customer_id LEFT JOIN public.loyalty_tiers t ON t.id = m.tier_id
    WHERE m.tenant_id = p_tenant_id AND m.environment = p_environment AND m.program_id = p_program_id AND (p_tier IS NULL OR m.tier_id = p_tier)
      AND (s IS NULL OR c.email ILIKE s OR c.mobile ILIKE s OR concat_ws(' ', c.first_name, c.last_name) ILIKE s)
  ), page AS (SELECT * FROM hit ORDER BY enrolled_at DESC, id LIMIT sz OFFSET (greatest(coalesce(p_page, 1), 1) - 1) * sz)
  SELECT jsonb_build_object('total', (SELECT count(*) FROM hit), 'rows', coalesce((SELECT jsonb_agg(jsonb_build_object('id', p.id, 'customer_id', p.customer_id,
    'name', nullif(p.name, ''), 'email', p.email, 'mobile', p.mobile, 'tier', p.tier, 'tier_color', p.color, 'balance', p.points_balance, 'lifetime', p.lifetime_points,
    'status', p.status, 'enrolled_at', p.enrolled_at, 'last_activity_at', p.last_activity_at,
    'expiring_30d', (SELECT coalesce(sum(l.remaining), 0) FROM public.loyalty_points_ledger l WHERE l.member_id = p.id AND l.remaining > 0 AND l.expires_at < now() + interval '30 days'))
    ORDER BY p.enrolled_at DESC, p.id) FROM page p), '[]')) INTO r;
  RETURN r;
END $$;

CREATE OR REPLACE FUNCTION public.loyalty_overview(p_tenant_id UUID, p_environment TEXT)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.loyalty__guard(p_tenant_id, p_environment, 'loyalty.read');
  RETURN (SELECT jsonb_build_object(
    'programs_live', (SELECT count(*) FROM public.loyalty_programs p WHERE p.tenant_id = p_tenant_id AND p.environment = p_environment AND p.status = 'active'),
    'members', (SELECT count(*) FROM public.loyalty_members m WHERE m.tenant_id = p_tenant_id AND m.environment = p_environment AND m.status = 'active'),
    'points_open', (SELECT coalesce(sum(greatest(m.points_balance, 0)), 0) FROM public.loyalty_members m WHERE m.tenant_id = p_tenant_id AND m.environment = p_environment),
    'offers_live', (SELECT count(*) FROM public.loyalty_offers o WHERE o.tenant_id = p_tenant_id AND o.environment = p_environment AND o.status = 'active'
      AND (o.ends_at IS NULL OR o.ends_at > now())),
    'earned_30d', coalesce(sum(l.points) FILTER (WHERE l.entry_type IN ('earn', 'bonus')), 0),
    'redeemed_30d', coalesce(-sum(l.points) FILTER (WHERE l.entry_type IN ('redeem', 'redeem_return')), 0),
    'expired_30d', coalesce(-sum(l.points) FILTER (WHERE l.entry_type = 'expire'), 0))
  FROM public.loyalty_points_ledger l WHERE l.tenant_id = p_tenant_id AND l.environment = p_environment AND l.created_at > now() - interval '30 days');
END $$;

-- ---- Merging two members (customer_merge, sql/175) --------------------------------------------------------------
-- Points and lifetime points are added; every entry keeps its date and expiry. Suspended wins over active.
CREATE OR REPLACE FUNCTION public.loyalty__combine(p_tenant UUID, p_env TEXT, p_master UUID, p_dup UUID)
RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r RECORD; v_bal INT; n INT := 0;
BEGIN
  FOR r IN SELECT a.id AS keep, b.id AS gone, b.points_balance AS pts, b.lifetime_points AS life, b.status AS st, b.enrolled_at AS since, a.program_id
    FROM public.loyalty_members a JOIN public.loyalty_members b ON b.program_id = a.program_id AND b.customer_id = p_dup
    WHERE a.customer_id = p_master AND a.tenant_id = p_tenant AND a.environment = p_env ORDER BY a.id
  LOOP
    PERFORM 1 FROM public.loyalty_members WHERE id IN (r.keep, r.gone) ORDER BY id FOR UPDATE;
    UPDATE public.loyalty_points_ledger SET member_id = r.keep, customer_id = p_master WHERE member_id = r.gone;
    UPDATE public.loyalty_members SET points_balance = points_balance + r.pts, lifetime_points = lifetime_points + r.life, enrolled_at = least(enrolled_at, r.since),
      status = CASE WHEN 'suspended' IN (status, r.st) THEN 'suspended' WHEN 'active' IN (status, r.st) THEN 'active' ELSE status END
    WHERE id = r.keep RETURNING points_balance INTO v_bal;
    DELETE FROM public.loyalty_members WHERE id = r.gone;
    -- One had a debt: the other's points pay it, oldest first.
    WITH open AS (SELECT x.id, x.remaining, sum(x.remaining) OVER () - greatest(v_bal, 0) AS over_by,
        coalesce(sum(x.remaining) OVER (ORDER BY x.expires_at NULLS LAST, x.created_at, x.id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS before
      FROM public.loyalty_points_ledger x WHERE x.member_id = r.keep AND x.remaining > 0)
    UPDATE public.loyalty_points_ledger x SET remaining = x.remaining - least(o.remaining, o.over_by - o.before)::int FROM open o WHERE x.id = o.id AND o.before < o.over_by;
    INSERT INTO public.loyalty_points_ledger (tenant_id, environment, program_id, member_id, customer_id, entry_type, points, balance_after, reason, metadata, idempotency_key, created_by)
    VALUES (p_tenant, p_env, r.program_id, r.keep, p_master, 'merge', 0, v_bal, 'Joined with a duplicate profile: ' || r.pts || ' points added',
      jsonb_build_object('merged_customer', p_dup, 'points', r.pts), 'merge:' || r.gone, auth.uid());
    PERFORM public.loyalty__retier(r.program_id, r.keep);
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;
DO $$   -- add the call to customer_merge; the rest of that function stays as it is
DECLARE d TEXT := pg_get_functiondef('public.customer_merge(uuid, text, uuid, uuid[])'::regprocedure); a TEXT := 'moved := ''{}'';';
BEGIN
  IF position('loyalty__combine' IN d) = 0 THEN
    IF (length(d) - length(replace(d, a, ''))) / length(a) <> 1 THEN RAISE EXCEPTION '200: customer_merge is not the version of sql/175; run 175 first'; END IF;
    EXECUTE replace(d, a, a || E'\n    PERFORM public.loyalty__combine(p_tenant_id, p_environment, p_master_id, dup);   -- sql/200');
  END IF;
END $$;

-- ---- Grants ---------------------------------------------------------------------------------------------------
DO $$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY['loyalty__guard(uuid,text,text)', 'loyalty__post(uuid,text,int,text,int,text,timestamptz,text,jsonb,uuid)', 'loyalty__retier(uuid,uuid)',
    'loyalty__expiry(uuid)', 'loyalty__order_ref(jsonb,uuid)', 'loyalty__order_code(jsonb)', 'loyalty__amount(text)', 'loyalty__refund_amount(jsonb,text)', 'loyalty__combine(uuid,text,uuid,uuid)', 'loyalty__ledger_guard()', 'loyalty_tick(int)', 'sync_customer_loyalty_flags()',
    'loyalty_points_change(uuid,text,uuid,text,int,text,text,text)', 'loyalty_enroll(uuid,text,uuid,uuid[],text)', 'enroll_customer_loyalty(uuid,text,uuid,uuid)',
    'loyalty_member_set_status(uuid,text,uuid,text)', 'loyalty_program_settings_save(uuid,text,uuid,jsonb)', 'loyalty_tiers_save(uuid,text,uuid,jsonb)',
    'loyalty_members_list(uuid,text,uuid,text,uuid,int,int)', 'loyalty_overview(uuid,text)', 'upsert_loyalty_offer(uuid,text,uuid,jsonb)',
    'list_loyalty_programs(uuid,text)', 'list_loyalty_offers(uuid,text)', 'list_offer_decision_policies(uuid,text)',
    'upsert_loyalty_program(uuid,text,uuid,text,text,text,text,numeric,text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
    IF f !~ '^(loyalty__|loyalty_tick|sync_)' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated', f); END IF;
  END LOOP;
END $$;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('marbee-loyalty-tick', '*/10 * * * *', 'SELECT public.loyalty_tick()');
  END IF;
END $$;
