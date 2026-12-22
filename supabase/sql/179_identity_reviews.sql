-- =============================================================================
-- 179 — Possible duplicates: find them, compare them, decide (D-070). Run after 178.
-- =============================================================================
-- 175 saves a pair for review when a login matches two customers. This adds:
--   identity_scan(...)            looks through the customers already there: same email, same mobile,
--                                 or same full name and date of birth. It only suggests, never merges.
--   identity_review_list(...)     the pairs with both profiles side by side ('open' / 'not_same'), and past merges ('merged')
--   identity_review_decide(...)   "not the same person" (remembered, so the pair never comes back) or back to open
-- Merging itself stays customer_merge (175). Reading needs customers.read; scanning and deciding need customers.write.
-- Re-runnable. Rollback: drop the three functions and the trigger; the added columns are harmless.
-- =============================================================================

ALTER TABLE public.identity_reviews
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'open',
  ADD COLUMN IF NOT EXISTS decided_by UUID,
  ADD COLUMN IF NOT EXISTS decided_at TIMESTAMPTZ;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'identity_reviews_status_check') THEN
    ALTER TABLE public.identity_reviews ADD CONSTRAINT identity_reviews_status_check CHECK (status IN ('open', 'not_same'));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_identity_reviews_list ON public.identity_reviews (tenant_id, environment, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_customer_merges_list ON public.customer_merges (tenant_id, environment, created_at DESC);

-- A merge points the removed profile's other pairs at the kept one: keep each pair in order, so it is not lost.
CREATE OR REPLACE FUNCTION public.identity_reviews_order()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v UUID;
BEGIN
  IF NEW.customer_a > NEW.customer_b THEN v := NEW.customer_a; NEW.customer_a := NEW.customer_b; NEW.customer_b := v; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS identity_reviews_order ON public.identity_reviews;
CREATE TRIGGER identity_reviews_order BEFORE INSERT OR UPDATE ON public.identity_reviews FOR EACH ROW EXECUTE FUNCTION public.identity_reviews_order();

CREATE OR REPLACE FUNCTION public.identity__check_write(p_tenant UUID, p_env TEXT)
RETURNS VOID LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.audience__check(p_tenant, p_env);
  IF NOT public.user_has_permission(p_tenant, 'customers.write') THEN
    RAISE EXCEPTION 'You need permission to change customers in this workspace' USING ERRCODE = '42501';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.identity_scan(p_tenant_id UUID, p_environment TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n INT; v_skipped INT;
BEGIN
  PERFORM public.identity__check_write(p_tenant_id, p_environment);
  -- One scan at a time per workspace.
  PERFORM pg_advisory_xact_lock(hashtextextended('identity_scan:' || p_tenant_id || p_environment, 0));
  WITH base AS (
    SELECT c.id, c.created_at, lower(btrim(c.email)) AS email, regexp_replace(coalesce(c.mobile, ''), '\D', '', 'g') AS digits,
           lower(btrim(c.first_name)) AS fn, lower(btrim(c.last_name)) AS ln, c.dob
    FROM public.customers c WHERE c.tenant_id = p_tenant_id AND c.environment = p_environment AND c.deleted_at IS NULL
  ), keys AS (
    SELECT id, created_at, 'same_email' AS reason, 1 AS rank, email AS k FROM base WHERE email LIKE '%_@_%'
    UNION ALL
    -- With or without the country code: the last 10 digits. "0000000000" and the like are not phone numbers.
    SELECT id, created_at, 'same_mobile', 2, CASE WHEN length(digits) >= 10 THEN right(digits, 10) ELSE digits END FROM base
    WHERE length(digits) BETWEEN 7 AND 15 AND right(digits, 7) !~ '^(\d)\1{6}$'
    UNION ALL
    SELECT id, created_at, 'same_name_dob', 3, fn || '|' || ln || '|' || dob::text FROM base WHERE fn <> '' AND ln <> '' AND dob IS NOT NULL
  ), grp AS (
    SELECT k.*, count(*) OVER (PARTITION BY reason, k) AS size, row_number() OVER (PARTITION BY reason, k ORDER BY created_at, id) AS pos FROM keys k
  ), pairs AS (
    -- Small groups: every pair. Bigger ones: each against the oldest. More than 50 sharing a value is a shop or a placeholder.
    SELECT least(a.id, b.id) AS x, greatest(a.id, b.id) AS y, a.reason, a.rank
    FROM grp a JOIN grp b ON b.reason = a.reason AND b.k = a.k AND b.pos > a.pos AND (a.size <= 6 OR a.pos = 1)
    WHERE a.size BETWEEN 2 AND 50
  ), best AS (SELECT DISTINCT ON (x, y) x, y, reason, rank FROM pairs ORDER BY x, y, rank),
  added AS (
    INSERT INTO public.identity_reviews (tenant_id, environment, customer_a, customer_b, reason)
    SELECT p_tenant_id, p_environment, b.x, b.y, b.reason FROM best b
    WHERE NOT EXISTS (SELECT 1 FROM public.identity_reviews r WHERE r.customer_a = b.x AND r.customer_b = b.y)
    ORDER BY b.rank, b.x LIMIT 5000
    ON CONFLICT (customer_a, customer_b) DO NOTHING RETURNING 1
  )
  SELECT (SELECT count(*) FROM added), (SELECT count(DISTINCT (reason, k)) FROM grp WHERE size > 50) INTO n, v_skipped;
  RETURN jsonb_build_object('added', n, 'skipped_groups', v_skipped);
END $$;

-- One profile as the screen shows it. Never the whole row: a new sensitive column must not leak by itself.
CREATE OR REPLACE FUNCTION public.identity__profile(p_id UUID)
RETURNS JSONB LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object('id', c.id, 'first_name', c.first_name, 'last_name', c.last_name, 'email', c.email, 'mobile', c.mobile,
      'gender', c.gender, 'dob', c.dob, 'city', c.city, 'state', c.state, 'country', c.country, 'status', c.status, 'created_at', c.created_at,
      'loyalty_points_balance', c.loyalty_points_balance,
      'devices', (SELECT count(*) FROM public.web_push_subscribers s WHERE s.customer_id = c.id AND s.tenant_id = c.tenant_id AND s.subscription_status = 'active'),
      'browsers', (SELECT count(*) FROM public.customer_identities i WHERE i.customer_id = c.id AND i.tenant_id = c.tenant_id AND i.anonymous_id IS NOT NULL),
      'events', (SELECT count(*) FROM (SELECT 1 FROM public.events e WHERE e.customer_id = c.id AND e.tenant_id = c.tenant_id LIMIT 1000) x),
      'opt_outs', (SELECT count(*) FROM public.exclusions x WHERE x.customer_id = c.id AND x.tenant_id = c.tenant_id),
      'orders', coalesce(m.orders, 0), 'revenue', coalesce(m.revenue, 0))
  FROM public.customers c LEFT JOIN public.customer_metrics m ON m.customer_id = c.id AND m.tenant_id = c.tenant_id AND m.environment = c.environment
  WHERE c.id = p_id
$$;

CREATE OR REPLACE FUNCTION public.identity_review_list(p_tenant_id UUID, p_environment TEXT, p_status TEXT DEFAULT 'open', p_limit INT DEFAULT 10, p_offset INT DEFAULT 0)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_rows JSONB; v_total BIGINT; lim INT := LEAST(GREATEST(COALESCE(p_limit, 10), 0), 50); off INT := GREATEST(COALESCE(p_offset, 0), 0);
BEGIN
  PERFORM public.audience__check(p_tenant_id, p_environment);
  IF p_status = 'merged' THEN
    SELECT count(*) INTO v_total FROM public.customer_merges m WHERE m.tenant_id = p_tenant_id AND m.environment = p_environment;
    SELECT coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'created_at', p.created_at, 'moved', p.moved,
        'removed', jsonb_build_object('first_name', p.merged_profile -> 'first_name', 'last_name', p.merged_profile -> 'last_name', 'email', p.merged_profile -> 'email', 'mobile', p.merged_profile -> 'mobile'),
        'kept', (SELECT jsonb_build_object('id', c.id, 'first_name', c.first_name, 'last_name', c.last_name, 'email', c.email) FROM public.customers c WHERE c.id = p.master_id AND c.tenant_id = p_tenant_id))
        ORDER BY p.created_at DESC, p.id), '[]') INTO v_rows
    FROM (SELECT * FROM public.customer_merges m WHERE m.tenant_id = p_tenant_id AND m.environment = p_environment ORDER BY m.created_at DESC, m.id LIMIT lim OFFSET off) p;
  ELSIF p_status IN ('open', 'not_same') THEN
    SELECT count(*) INTO v_total FROM public.identity_reviews r WHERE r.tenant_id = p_tenant_id AND r.environment = p_environment AND r.status = p_status;
    SELECT coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'reason', p.reason, 'created_at', p.created_at, 'decided_at', p.decided_at,
        'a', public.identity__profile(p.customer_a), 'b', public.identity__profile(p.customer_b)) ORDER BY p.created_at DESC, p.id), '[]') INTO v_rows
    FROM (SELECT * FROM public.identity_reviews r WHERE r.tenant_id = p_tenant_id AND r.environment = p_environment AND r.status = p_status
          ORDER BY r.created_at DESC, r.id LIMIT lim OFFSET off) p;
  ELSE RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Unknown list';
  END IF;
  RETURN jsonb_build_object('total', v_total, 'rows', v_rows);
END $$;

CREATE OR REPLACE FUNCTION public.identity_review_decide(p_tenant_id UUID, p_environment TEXT, p_review_id UUID, p_status TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.identity__check_write(p_tenant_id, p_environment);
  IF p_status IS NULL OR p_status NOT IN ('open', 'not_same') THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Unknown decision'; END IF;
  UPDATE public.identity_reviews SET status = p_status,
    decided_by = CASE WHEN p_status = 'open' THEN NULL ELSE auth.uid() END, decided_at = CASE WHEN p_status = 'open' THEN NULL ELSE now() END
  WHERE id = p_review_id AND tenant_id = p_tenant_id AND environment = p_environment;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'This pair is no longer in the list'; END IF;
  RETURN jsonb_build_object('ok', TRUE);
END $$;

DO $$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.identity_reviews_order()', 'public.identity__check_write(uuid, text)', 'public.identity__profile(uuid)',
    'public.identity_scan(uuid, text)', 'public.identity_review_list(uuid, text, text, integer, integer)', 'public.identity_review_decide(uuid, text, uuid, text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
  END LOOP;
  GRANT EXECUTE ON FUNCTION public.identity_scan(uuid, text), public.identity_review_list(uuid, text, text, integer, integer),
    public.identity_review_decide(uuid, text, uuid, text) TO authenticated;
END $$;
NOTIFY pgrst, 'reload schema';
