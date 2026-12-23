-- 206: Store links that can be shown again, and "Mark as given" for codes in stock (D-080). Run after 205. Safe to run again.
--
-- 1. The key of a store link is now also kept encrypted in Supabase Vault, so a person who may publish can see the link again.
--    The table still holds only its hash, and the store app still checks only the hash. Without Vault everything works as in 205 (shown once).
--    Links made before this script cannot be shown: only their hash exists. They keep working.
-- 2. Codes in stock can be marked as given out by hand, one, several or all of a voucher.
--
-- ROLLBACK: DROP FUNCTION public.voucher_store_link(uuid,text,uuid); DROP FUNCTION public.voucher_codes_mark_given(uuid,text,uuid,text[]);
--   DELETE FROM vault.secrets WHERE id IN (SELECT key_secret FROM public.voucher_stores);
--   DROP TRIGGER trg_voucher_store_forget ON public.voucher_stores; DROP FUNCTION public.voucher__store_forget(); then run 205 again.
--   (the column key_secret can stay)

ALTER TABLE public.voucher_stores ADD COLUMN IF NOT EXISTS key_secret UUID;      -- id in Vault, never the key itself

-- Puts the key in Vault and answers its id. NULL = no Vault here.
CREATE OR REPLACE FUNCTION public.voucher__store_keep(p_store UUID, p_secret UUID, p_key TEXT) RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_id UUID;
BEGIN
  IF to_regclass('vault.decrypted_secrets') IS NULL THEN RETURN NULL; END IF;
  IF p_secret IS NOT NULL THEN EXECUTE 'DELETE FROM vault.secrets WHERE id = $1' USING p_secret; END IF;
  EXECUTE 'SELECT vault.create_secret($1, $2, $3)' INTO v_id USING p_key, 'voucher_store_' || p_store || '_' || left(gen_random_uuid()::text, 8), 'Store app link';
  RETURN v_id;
EXCEPTION WHEN insufficient_privilege OR undefined_function OR undefined_table THEN RETURN NULL;      -- the link still works; it is shown once
END $$;

CREATE OR REPLACE FUNCTION public.voucher__store_forget() RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.key_secret IS NOT NULL AND to_regclass('vault.secrets') IS NOT NULL THEN
    BEGIN EXECUTE 'DELETE FROM vault.secrets WHERE id = $1' USING OLD.key_secret; EXCEPTION WHEN insufficient_privilege THEN NULL; END;      -- never stops the deletion of a workspace
  END IF;
  RETURN OLD;
END $$;
DROP TRIGGER IF EXISTS trg_voucher_store_forget ON public.voucher_stores;
CREATE TRIGGER trg_voucher_store_forget AFTER DELETE ON public.voucher_stores FOR EACH ROW EXECUTE FUNCTION public.voucher__store_forget();

-- As in 205, and keeps the key in Vault. Changing the name or turning a store on or off never changes its link.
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
  IF v_key IS NOT NULL THEN UPDATE public.voucher_stores SET key_secret = public.voucher__store_keep(v_id, key_secret, v_key) WHERE id = v_id; END IF;
  RETURN jsonb_build_object('id', v_id, 'key', v_key);
END $$;

-- The key of a store's link, for people who may publish. NULL = made before this script, or no Vault.
CREATE OR REPLACE FUNCTION public.voucher_store_link(p_tenant_id UUID, p_environment TEXT, p_id UUID)
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s public.voucher_stores%ROWTYPE; v_key TEXT;
BEGIN
  PERFORM public.loyalty__guard(p_tenant_id, p_environment, 'loyalty.publish');
  SELECT * INTO s FROM public.voucher_stores WHERE id = p_id AND tenant_id = p_tenant_id AND environment = p_environment;
  IF NOT FOUND THEN RAISE EXCEPTION 'Store not found' USING ERRCODE = 'P0002'; END IF;
  IF s.key_secret IS NULL OR to_regclass('vault.decrypted_secrets') IS NULL THEN RETURN NULL; END IF;
  EXECUTE 'SELECT decrypted_secret FROM vault.decrypted_secrets WHERE id = $1' INTO v_key USING s.key_secret;
  IF encode(sha256(convert_to(v_key, 'UTF8')), 'hex') = s.key_hash THEN RETURN v_key; END IF;      -- never a link that does not work
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.voucher_stores_list(p_tenant_id UUID, p_environment TEXT)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.loyalty__guard(p_tenant_id, p_environment, 'loyalty.read');
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'active', s.active, 'last_used_at', s.last_used_at, 'created_at', s.created_at, 'can_show', s.key_secret IS NOT NULL,
      'used', (SELECT count(*) FROM public.voucher_redemptions r WHERE r.store_id = s.id AND r.reversed_at IS NULL)) ORDER BY s.created_at), '[]')
    FROM public.voucher_stores s WHERE s.tenant_id = p_tenant_id AND s.environment = p_environment);
END $$;

-- p_codes empty = every code in stock. Answers how many changed. Codes that are given, used or withdrawn stay as they are.
CREATE OR REPLACE FUNCTION public.voucher_codes_mark_given(p_tenant_id UUID, p_environment TEXT, p_campaign_id UUID, p_codes TEXT[] DEFAULT NULL)
RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n INT;
BEGIN
  PERFORM public.loyalty__guard(p_tenant_id, p_environment, 'loyalty.write');
  PERFORM 1 FROM public.coupon_campaigns WHERE id = p_campaign_id AND tenant_id = p_tenant_id AND environment = p_environment FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Voucher campaign not found' USING ERRCODE = 'P0002'; END IF;
  UPDATE public.coupon_codes SET is_claimed = TRUE, claimed_at = now()
  WHERE campaign_id = p_campaign_id AND tenant_id = p_tenant_id AND environment = p_environment AND NOT is_claimed AND NOT is_redeemed AND voided_at IS NULL
    AND (p_codes IS NULL OR upper(code) IN (SELECT upper(btrim(x)) FROM unnest(p_codes) x));
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

DO $$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY['voucher__store_keep(uuid,uuid,text)', 'voucher__store_forget()', 'voucher_store_save(uuid,text,uuid,text,boolean,boolean)', 'voucher_store_link(uuid,text,uuid)',
    'voucher_stores_list(uuid,text)', 'voucher_codes_mark_given(uuid,text,uuid,text[])'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
    IF f !~ '^voucher__' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated', f); END IF;
  END LOOP;
END $$;
