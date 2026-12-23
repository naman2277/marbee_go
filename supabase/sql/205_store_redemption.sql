-- =============================================================================
-- 205 · Vouchers in a store: add codes, mark a code as used, a web app for the counter (D-079)
--
-- * voucher_codes_add: type, paste, upload or generate codes for a voucher. Codes you print yourself can be marked as handed out.
-- * voucher_mark_used: a person in Marbee marks one code as used, with or without an order number.
-- * voucher_stores: one secret link per store. Only the hash of its key is kept, so the link is shown once.
-- * store_redeem / store_open: called only by the edge function "store-redeem", which passes the key. The workspace comes from the key.
-- A voucher works in a store only when "Allow use in store" is on (coupon_campaigns.onsite_allowed).
--
-- Needs: 200, 201. Safe to re-run.
-- Rollback: DROP FUNCTION public.voucher_codes_add, public.voucher_mark_used, public.voucher__use, public.voucher_onsite_set, public.voucher_store_save,
--     public.voucher_stores_list, public.store_open, public.store_redeem;
--   DROP TABLE public.voucher_stores CASCADE;   (the columns onsite_allowed and store_id can stay)
-- =============================================================================
ALTER TABLE public.coupon_campaigns ADD COLUMN IF NOT EXISTS onsite_allowed BOOLEAN;      -- empty = no

CREATE TABLE IF NOT EXISTS public.voucher_stores (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment  TEXT NOT NULL,
  name         TEXT NOT NULL,
  key_hash     TEXT NOT NULL UNIQUE,
  active       BOOLEAN NOT NULL DEFAULT TRUE,
  wrong_codes  INT NOT NULL DEFAULT 0,          -- codes that do not exist, in the current 15 minutes
  wrong_since  TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ,
  created_by   UUID,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_voucher_stores_tenant ON public.voucher_stores (tenant_id, environment);
ALTER TABLE public.voucher_stores ENABLE ROW LEVEL SECURITY;      -- no policy: the app reads it through voucher_stores_list, without the hash
REVOKE ALL ON public.voucher_stores FROM anon, authenticated;
GRANT ALL ON public.voucher_stores TO service_role;

ALTER TABLE public.voucher_redemptions ADD COLUMN IF NOT EXISTS store_id UUID REFERENCES public.voucher_stores(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_voucher_red_store ON public.voucher_redemptions (store_id) WHERE store_id IS NOT NULL;
ALTER TABLE public.voucher_redemptions DROP CONSTRAINT IF EXISTS voucher_redemptions_source_check;
ALTER TABLE public.voucher_redemptions ADD CONSTRAINT voucher_redemptions_source_check CHECK (source IN ('hand', 'event', 'store'));

-- ---- Codes ------------------------------------------------------------------------------------------------------
-- p_codes: your own codes. p_count: Marbee makes that many. p_handed_out: you give them out yourself (print, leaflet), so they work at once
-- and the decision engine does not give them to anyone.
CREATE OR REPLACE FUNCTION public.voucher_codes_add(p_tenant_id UUID, p_environment TEXT, p_campaign_id UUID, p_codes TEXT[] DEFAULT NULL, p_count INT DEFAULT 0, p_handed_out BOOLEAN DEFAULT FALSE)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE k public.coupon_campaigns%ROWTYPE; v_new TEXT[] := '{}'; v_more TEXT[]; bad INT := 0; good INT := 0; v_try INT := 0; v_out BOOLEAN := coalesce(p_handed_out, FALSE); v_n INT := coalesce(p_count, 0);
BEGIN
  PERFORM public.loyalty__guard(p_tenant_id, p_environment, 'loyalty.write');
  IF coalesce(cardinality(p_codes), 0) > 10000 OR v_n > 10000 THEN RAISE EXCEPTION 'at most 10,000 codes at a time' USING ERRCODE = 'check_violation'; END IF;
  IF v_n < 0 THEN RAISE EXCEPTION 'The number of codes must be 1 or more' USING ERRCODE = 'check_violation'; END IF;
  SELECT * INTO k FROM public.coupon_campaigns WHERE id = p_campaign_id AND tenant_id = p_tenant_id AND environment = p_environment FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Voucher campaign not found' USING ERRCODE = 'P0002'; END IF;
  IF k.is_generic THEN RAISE EXCEPTION 'This voucher has one shared code. It does not take a list of codes.' USING ERRCODE = 'check_violation'; END IF;
  IF cardinality(p_codes) > 0 THEN
    SELECT count(*) FILTER (WHERE btrim(x) !~ '^[A-Za-z0-9_-]{4,64}$'), count(*) FILTER (WHERE btrim(x) ~ '^[A-Za-z0-9_-]{4,64}$') INTO bad, good FROM unnest(p_codes) x WHERE btrim(coalesce(x, '')) <> '';
    WITH made AS (INSERT INTO public.coupon_codes (campaign_id, tenant_id, environment, code, is_claimed, claimed_at)
      SELECT k.id, p_tenant_id, p_environment, min(btrim(x)), v_out, CASE WHEN v_out THEN now() END FROM unnest(p_codes) x WHERE btrim(x) ~ '^[A-Za-z0-9_-]{4,64}$'
        -- a code that is the shared code of another voucher would be ambiguous at the counter
        AND NOT EXISTS (SELECT 1 FROM public.coupon_campaigns g WHERE g.tenant_id = p_tenant_id AND g.environment = p_environment AND g.is_generic AND upper(g.code_pattern) = upper(btrim(x)))
      GROUP BY upper(btrim(x)) ON CONFLICT DO NOTHING RETURNING code)
    SELECT coalesce(array_agg(code), '{}') INTO v_new FROM made;
    good := good - cardinality(v_new);
  END IF;
  WHILE v_n > 0 AND v_try < 5 LOOP
    v_try := v_try + 1;
    WITH made AS (INSERT INTO public.coupon_codes (campaign_id, tenant_id, environment, code, is_claimed, claimed_at)
      SELECT k.id, p_tenant_id, p_environment, public.voucher__code(k.code_pattern), v_out, CASE WHEN v_out THEN now() END FROM generate_series(1, v_n) ON CONFLICT DO NOTHING RETURNING code)
    SELECT coalesce(array_agg(code), '{}') INTO v_more FROM made;
    v_new := v_new || v_more; v_n := v_n - cardinality(v_more);
  END LOOP;
  UPDATE public.coupon_campaigns SET total_codes_generated = (SELECT count(*) FROM public.coupon_codes WHERE campaign_id = k.id AND voided_at IS NULL) WHERE id = k.id;
  RETURN jsonb_build_object('added', cardinality(v_new), 'already_there', good, 'not_valid', bad, 'codes', to_jsonb(v_new));
END $$;

-- ---- Use ---------------------------------------------------------------------------------------------------------
-- voucher__redeem (201) decides. Around it: a use that was undone can be entered again with the same order number.
CREATE OR REPLACE FUNCTION public.voucher__use(p_tenant UUID, p_env TEXT, p_code TEXT, p_order TEXT, p_cart NUMERIC, p_source TEXT, p_store UUID)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_code TEXT := upper(btrim(p_code)); v_ref TEXT := btrim(p_order); v_c UUID; v_old UUID; v_free UUID; r JSONB;
BEGIN
  SELECT x.campaign_id INTO v_c FROM public.coupon_codes x WHERE x.tenant_id = p_tenant AND x.environment = p_env AND upper(x.code) = v_code;
  IF v_c IS NOT NULL THEN
    PERFORM 1 FROM public.loyalty_offers WHERE voucher_campaign_id = v_c FOR UPDATE;      -- same order of locks as the decision engine
    PERFORM 1 FROM public.coupon_campaigns WHERE id = v_c FOR UPDATE;
    SELECT x.id INTO v_old FROM public.voucher_redemptions x JOIN public.coupon_codes d ON d.id = x.code_id WHERE x.campaign_id = v_c AND x.code = v_code AND x.order_ref = v_ref AND x.reversed_at IS NOT NULL AND NOT d.is_redeemed;
    IF v_old IS NOT NULL THEN UPDATE public.voucher_redemptions SET order_ref = v_ref || ' (undone ' || left(id::text, 8) || ')' WHERE id = v_old; END IF;
    IF p_source = 'hand' THEN      -- a person marks a code that nobody was given yet: it is handed out at this moment
      UPDATE public.coupon_codes SET is_claimed = TRUE, claimed_at = now() WHERE campaign_id = v_c AND upper(code) = v_code AND NOT is_claimed AND voided_at IS NULL RETURNING id INTO v_free;
    END IF;
  END IF;
  r := public.voucher__redeem(p_tenant, p_env, v_code, v_ref, p_cart, NULL, p_source);
  IF (r ->> 'ok')::boolean THEN
    IF p_store IS NOT NULL AND NOT coalesce((r ->> 'repeat')::boolean, FALSE) THEN UPDATE public.voucher_redemptions SET store_id = p_store WHERE id = (r ->> 'redemption_id')::uuid; END IF;
  ELSE      -- refused: put back what was prepared
    IF v_old IS NOT NULL THEN UPDATE public.voucher_redemptions SET order_ref = v_ref WHERE id = v_old; END IF;
    IF v_free IS NOT NULL THEN UPDATE public.coupon_codes SET is_claimed = FALSE, claimed_at = NULL WHERE id = v_free; END IF;
  END IF;
  RETURN r;
END $$;

CREATE OR REPLACE FUNCTION public.voucher_mark_used(p_tenant_id UUID, p_environment TEXT, p_code TEXT, p_order_ref TEXT DEFAULT NULL, p_cart_value NUMERIC DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_ref TEXT := nullif(btrim(p_order_ref), '');
BEGIN
  PERFORM public.loyalty__guard(p_tenant_id, p_environment, 'loyalty.write');
  IF p_cart_value NOT BETWEEN 0 AND 999999999 THEN RAISE EXCEPTION 'The order value must be a normal number of 0 or more' USING ERRCODE = 'check_violation'; END IF;
  IF length(v_ref) > 100 THEN RAISE EXCEPTION 'The order number is too long' USING ERRCODE = 'check_violation'; END IF;
  IF v_ref IS NULL AND NOT EXISTS (SELECT 1 FROM public.coupon_codes WHERE tenant_id = p_tenant_id AND environment = p_environment AND upper(code) = upper(btrim(p_code)))
    AND EXISTS (SELECT 1 FROM public.coupon_campaigns WHERE tenant_id = p_tenant_id AND environment = p_environment AND is_generic AND upper(code_pattern) = upper(btrim(p_code))) THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'order_needed', 'message', 'Everyone uses this code, so an order number is needed'); END IF;
  RETURN public.voucher__use(p_tenant_id, p_environment, p_code, coalesce(v_ref, 'no order number'), p_cart_value, 'hand', NULL);
END $$;

CREATE OR REPLACE FUNCTION public.voucher_onsite_set(p_tenant_id UUID, p_environment TEXT, p_campaign_id UUID, p_allowed BOOLEAN)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.loyalty__guard(p_tenant_id, p_environment, 'loyalty.write');
  UPDATE public.coupon_campaigns SET onsite_allowed = coalesce(p_allowed, FALSE), updated_at = now() WHERE id = p_campaign_id AND tenant_id = p_tenant_id AND environment = p_environment;
  IF NOT FOUND THEN RAISE EXCEPTION 'Voucher campaign not found' USING ERRCODE = 'P0002'; END IF;
END $$;

-- ---- Stores ------------------------------------------------------------------------------------------------------
-- Creates a store (p_id empty), renames it, turns it on or off, or makes a new link. "key" is in the answer only when a link was made.
CREATE OR REPLACE FUNCTION public.voucher_store_save(p_tenant_id UUID, p_environment TEXT, p_id UUID, p_name TEXT, p_active BOOLEAN DEFAULT TRUE, p_new_link BOOLEAN DEFAULT FALSE)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_id UUID := p_id; v_name TEXT := left(btrim(coalesce(p_name, '')), 80); v_key TEXT;
BEGIN
  PERFORM public.loyalty__guard(p_tenant_id, p_environment, 'loyalty.publish');
  IF v_name = '' THEN RAISE EXCEPTION 'Give the store a name' USING ERRCODE = 'check_violation'; END IF;
  IF p_id IS NULL OR p_new_link THEN v_key := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''); END IF;      -- 244 random bits
  IF p_id IS NULL THEN
    INSERT INTO public.voucher_stores (tenant_id, environment, name, key_hash, active, created_by) VALUES (p_tenant_id, p_environment, v_name, encode(sha256(convert_to(v_key, 'UTF8')), 'hex'), coalesce(p_active, TRUE), auth.uid()) RETURNING id INTO v_id;
  ELSE
    UPDATE public.voucher_stores SET name = v_name, active = coalesce(p_active, active), key_hash = coalesce(encode(sha256(convert_to(v_key, 'UTF8')), 'hex'), key_hash),
      wrong_codes = CASE WHEN v_key IS NULL THEN wrong_codes ELSE 0 END WHERE id = p_id AND tenant_id = p_tenant_id AND environment = p_environment;
    IF NOT FOUND THEN RAISE EXCEPTION 'Store not found' USING ERRCODE = 'P0002'; END IF;
  END IF;
  RETURN jsonb_build_object('id', v_id, 'key', v_key);
END $$;

CREATE OR REPLACE FUNCTION public.voucher_stores_list(p_tenant_id UUID, p_environment TEXT)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.loyalty__guard(p_tenant_id, p_environment, 'loyalty.read');
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'active', s.active, 'last_used_at', s.last_used_at, 'created_at', s.created_at,
      'used', (SELECT count(*) FROM public.voucher_redemptions r WHERE r.store_id = s.id AND r.reversed_at IS NULL)) ORDER BY s.created_at), '[]')
    FROM public.voucher_stores s WHERE s.tenant_id = p_tenant_id AND s.environment = p_environment);
END $$;

-- What the web app at the counter shows first. NULL = the link does not work.
CREATE OR REPLACE FUNCTION public.store_open(p_key TEXT) RETURNS JSONB LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object('store', s.name, 'brand', t.name) FROM public.voucher_stores s JOIN public.tenants t ON t.id = s.tenant_id
  WHERE s.key_hash = encode(sha256(convert_to(p_key, 'UTF8')), 'hex') AND s.active AND public.tenant_is_active(t.id);
$$;

-- The answer holds nothing about the customer.
CREATE OR REPLACE FUNCTION public.store_redeem(p_key TEXT, p_code TEXT, p_order_ref TEXT, p_cart_value NUMERIC DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s public.voucher_stores%ROWTYPE; k public.coupon_campaigns%ROWTYPE; v_code TEXT := upper(btrim(coalesce(p_code, ''))); v_ref TEXT := btrim(coalesce(p_order_ref, '')); r JSONB;
BEGIN
  IF public.store_open(p_key) IS NULL THEN RETURN jsonb_build_object('ok', FALSE, 'reason', 'link', 'message', 'This link does not work any more. Ask for a new one.'); END IF;
  SELECT * INTO s FROM public.voucher_stores WHERE key_hash = encode(sha256(convert_to(p_key, 'UTF8')), 'hex') FOR UPDATE;
  IF s.wrong_since > now() - interval '15 minutes' AND s.wrong_codes >= 30 THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'wait', 'message', 'Too many codes that do not exist. Try again in 15 minutes.'); END IF;
  IF v_ref = '' OR length(v_ref) > 100 THEN RETURN jsonb_build_object('ok', FALSE, 'reason', 'order_needed', 'message', 'Enter the order number (up to 100 characters)'); END IF;
  IF v_code = '' OR length(v_code) > 64 THEN RETURN jsonb_build_object('ok', FALSE, 'reason', 'code_needed', 'message', 'Scan or type the voucher code'); END IF;
  IF p_cart_value NOT BETWEEN 0 AND 999999999 THEN RETURN jsonb_build_object('ok', FALSE, 'reason', 'amount', 'message', 'The order amount is not a normal number'); END IF;
  SELECT c.* INTO k FROM public.coupon_codes d JOIN public.coupon_campaigns c ON c.id = d.campaign_id WHERE d.tenant_id = s.tenant_id AND d.environment = s.environment AND upper(d.code) = v_code;
  IF k.id IS NULL THEN SELECT * INTO k FROM public.coupon_campaigns c WHERE c.tenant_id = s.tenant_id AND c.environment = s.environment AND c.is_generic AND upper(c.code_pattern) = v_code
    ORDER BY (c.status = 'active') DESC, c.created_at DESC LIMIT 1; END IF;
  IF k.id IS NULL THEN
    UPDATE public.voucher_stores SET wrong_codes = CASE WHEN wrong_since > now() - interval '15 minutes' THEN wrong_codes + 1 ELSE 1 END,
      wrong_since = CASE WHEN wrong_since > now() - interval '15 minutes' THEN wrong_since ELSE now() END WHERE id = s.id;
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'unknown', 'message', 'This code does not exist');
  END IF;
  IF NOT coalesce(k.onsite_allowed, FALSE) THEN RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_in_store', 'message', 'This voucher cannot be used in a store'); END IF;
  IF p_cart_value IS NULL AND k.min_cart_value > 0 THEN
    RETURN jsonb_build_object('ok', FALSE, 'reason', 'amount_needed', 'message', 'Enter the order amount. This voucher needs an order of ' || trim_scale(k.min_cart_value) || ' or more.'); END IF;
  r := public.voucher__use(s.tenant_id, s.environment, v_code, v_ref, p_cart_value, 'store', s.id);
  UPDATE public.voucher_stores SET last_used_at = now() WHERE id = s.id;
  IF NOT (r ->> 'ok')::boolean THEN RETURN jsonb_build_object('ok', FALSE, 'reason', r ->> 'reason', 'message', coalesce(r ->> 'message', 'This code cannot be used')); END IF;
  RETURN jsonb_build_object('ok', TRUE, 'repeat', coalesce((r ->> 'repeat')::boolean, FALSE), 'voucher', k.name, 'code', v_code, 'order', v_ref, 'discount', r -> 'discount',
    'discount_type', k.discount_type, 'discount_value', k.discount_value, 'max_discount', k.max_discount_cap);
END $$;

DO $$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY['voucher__use(uuid,text,text,text,numeric,text,uuid)', 'store_open(text)', 'store_redeem(text,text,text,numeric)',
    'voucher_codes_add(uuid,text,uuid,text[],int,boolean)', 'voucher_mark_used(uuid,text,text,text,numeric)', 'voucher_onsite_set(uuid,text,uuid,boolean)',
    'voucher_store_save(uuid,text,uuid,text,boolean,boolean)', 'voucher_stores_list(uuid,text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
    IF f !~ '^(voucher__|store_)' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated', f); END IF;
  END LOOP;
END $$;
