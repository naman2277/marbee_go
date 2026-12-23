-- =============================================================================
-- 175 — Identity resolution: one person, one profile (D-069). Run after 174.
-- =============================================================================
-- Before this, customer_identities was read by push, campaigns and the 360 view but nothing wrote to it.
--
--   identity_link(...)   (server only) "this browser belongs to this customer". Finds the customer by
--                        Marbee id → your own id (external_id) → email → mobile, saves the link, and
--                        stitches what the browser did before: push devices, events, website visits.
--   identity_attach()    trigger: whatever a linked browser does next lands on the customer by itself.
--   customer_merge(...)  joins duplicate profiles in one transaction. Opt-outs are kept, a copy of the
--                        removed profile is kept in customer_merges.
--   identity_reviews     possible duplicates and unclear matches, for a person to decide. Never auto-merged.
--
-- Trust: a link needs proof. Only the brand's own server (secret API key, `identify` function) can link. A
-- visitor typing someone's email never links, or they would get that person's notifications.
-- Shared browser: the last verified sign-in owns the push device; past activity stays with who did it.
--
-- Re-runnable. If the v2 partitioning script (v2/53) is run later, run this one again: it rebuilds tables.
-- Rollback: DROP TRIGGER identity_attach ON events, web_analytics_events, web_analytics_sessions,
-- web_push_subscribers; drop the functions above. Links already saved are harmless.
-- =============================================================================

ALTER TABLE public.customer_identities
  ADD COLUMN IF NOT EXISTS verified BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now();
CREATE UNIQUE INDEX IF NOT EXISTS uq_identity_anonymous
  ON public.customer_identities (tenant_id, environment, anonymous_id) WHERE anonymous_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.identity_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment TEXT NOT NULL,
  customer_a UUID NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  customer_b UUID NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  reason TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (customer_a, customer_b),
  CHECK (customer_a < customer_b)
);
CREATE TABLE IF NOT EXISTS public.customer_merges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment TEXT NOT NULL,
  master_id UUID NOT NULL,
  merged_id UUID NOT NULL,
  merged_profile JSONB NOT NULL,
  moved JSONB NOT NULL DEFAULT '{}',
  merged_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_customer_merges_master ON public.customer_merges (tenant_id, master_id);
ALTER TABLE public.identity_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_merges ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS identity_reviews_read ON public.identity_reviews;
CREATE POLICY identity_reviews_read ON public.identity_reviews FOR SELECT TO authenticated USING (public.user_has_permission(tenant_id, 'customers.read'));
DROP POLICY IF EXISTS customer_merges_read ON public.customer_merges;
CREATE POLICY customer_merges_read ON public.customer_merges FOR SELECT TO authenticated USING (public.user_has_permission(tenant_id, 'customers.read'));
REVOKE ALL ON public.identity_reviews, public.customer_merges FROM anon, authenticated;
GRANT SELECT ON public.identity_reviews, public.customer_merges TO authenticated;
GRANT ALL ON public.identity_reviews, public.customer_merges TO service_role;

-- Anonymous activity waiting for its owner.
CREATE INDEX IF NOT EXISTS idx_events_anonymous ON public.events (tenant_id, environment, anonymous_id) WHERE anonymous_id IS NOT NULL AND customer_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_events_ecid_open ON public.events (tenant_id, environment, ecid) WHERE ecid IS NOT NULL AND customer_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_wae_anonymous ON public.web_analytics_events (tenant_id, environment, anonymous_id) WHERE customer_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_was_anonymous ON public.web_analytics_sessions (tenant_id, environment, anonymous_id) WHERE customer_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_wps_ecid_all ON public.web_push_subscribers (tenant_id, environment, ecid) WHERE ecid IS NOT NULL;

-- ---- who does this browser belong to ---------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.identity_owner(p_tenant UUID, p_env TEXT, p_anonymous_id TEXT)
RETURNS UUID LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT ci.customer_id FROM public.customer_identities ci
  WHERE ci.tenant_id = p_tenant AND ci.environment = p_env AND ci.anonymous_id = p_anonymous_id AND ci.customer_id IS NOT NULL
$$;

CREATE OR REPLACE FUNCTION public.identity_attach()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE j JSONB := to_jsonb(NEW); v TEXT;
BEGIN
  -- Events from the website SDK use a public key: a customer id sent with one proves nothing.
  IF TG_TABLE_NAME LIKE 'events%' AND j ->> 'source' = 'sdk' THEN NEW.customer_id := NULL; END IF;
  IF NEW.customer_id IS NULL THEN
    FOREACH v IN ARRAY ARRAY[j ->> 'anonymous_id', j ->> 'ecid'] LOOP
      IF v IS NOT NULL AND NEW.customer_id IS NULL THEN
        NEW.customer_id := public.identity_owner(NEW.tenant_id, NEW.environment, v);
      END IF;
    END LOOP;
  END IF;
  RETURN NEW;
END $$;

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['events', 'web_analytics_events', 'web_analytics_sessions', 'web_push_subscribers'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS identity_attach ON public.%I', t);
    EXECUTE format('CREATE TRIGGER identity_attach BEFORE INSERT ON public.%I FOR EACH ROW EXECUTE FUNCTION public.identity_attach()', t);
  END LOOP;
END $$;

-- ---- link a browser to a customer ------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.identity_link(
  p_tenant_id UUID, p_environment TEXT, p_ref JSONB, p_anonymous_id TEXT DEFAULT NULL, p_source TEXT DEFAULT 'api')
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_ext TEXT := left(nullif(btrim(p_ref ->> 'external_id'), ''), 200);
  v_email TEXT := lower(nullif(btrim(p_ref ->> 'email'), ''));
  v_digits TEXT := nullif(regexp_replace(coalesce(p_ref ->> 'mobile', ''), '\D', '', 'g'), '');
  ids UUID[]; v UUID; how TEXT; k TEXT; v_prev UUID; v_uid UUID;
  n_dev INT := 0; n_ev INT := 0; n_web INT := 0; n INT;
BEGIN
  IF p_ref IS NULL OR jsonb_typeof(p_ref) <> 'object' THEN RAISE EXCEPTION 'who is the customer?' USING ERRCODE = 'check_violation'; END IF;
  IF p_anonymous_id IS NOT NULL AND p_anonymous_id !~ '^[A-Za-z0-9_.-]{8,200}$' THEN
    RAISE EXCEPTION 'anonymous_id is not valid' USING ERRCODE = 'check_violation';
  END IF;
  BEGIN v_uid := nullif(p_ref ->> 'customer_id', '')::uuid; EXCEPTION WHEN others THEN v_uid := NULL; END;

  -- Strongest first. The first one that finds exactly one customer decides; a weaker one that points to
  -- somebody else is written down as a possible duplicate, never merged by itself.
  FOREACH k IN ARRAY ARRAY['customer_id', 'external_id', 'email', 'mobile'] LOOP
    ids := NULL;
    IF k = 'customer_id' AND v_uid IS NOT NULL THEN
      SELECT array_agg(c.id) INTO ids FROM public.customers c
      WHERE c.id = v_uid AND c.tenant_id = p_tenant_id AND c.environment = p_environment AND c.deleted_at IS NULL;
      -- An id that is not a customer here is a mistake: do not guess from the rest.
      IF ids IS NULL THEN RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_found'); END IF;
    ELSIF k = 'external_id' AND v_ext IS NOT NULL THEN
      SELECT array_agg(DISTINCT c.id) INTO ids FROM public.customer_identities ci JOIN public.customers c ON c.id = ci.customer_id
      WHERE ci.tenant_id = p_tenant_id AND ci.environment = p_environment AND ci.external_id = v_ext AND c.deleted_at IS NULL;
    ELSIF k = 'email' AND v_email IS NOT NULL THEN
      SELECT array_agg(c.id) INTO ids FROM public.customers c
      WHERE c.tenant_id = p_tenant_id AND c.environment = p_environment AND c.email = v_email AND c.deleted_at IS NULL;
    ELSIF k = 'mobile' AND length(v_digits) >= 7 THEN
      SELECT array_agg(c.id) INTO ids FROM public.customers c
      WHERE c.tenant_id = p_tenant_id AND c.environment = p_environment AND c.mobile IN (v_digits, '+' || v_digits, btrim(p_ref ->> 'mobile')) AND c.deleted_at IS NULL;
    END IF;
    CONTINUE WHEN ids IS NULL;
    IF v IS NULL AND cardinality(ids) = 1 THEN v := ids[1]; how := k;
    ELSIF v IS NULL THEN
      INSERT INTO public.identity_reviews (tenant_id, environment, customer_a, customer_b, reason)
      SELECT p_tenant_id, p_environment, least(ids[1], x), greatest(ids[1], x), 'same_' || k FROM unnest(ids[2:20]) x
      ON CONFLICT DO NOTHING;
      RETURN jsonb_build_object('ok', FALSE, 'reason', 'ambiguous', 'matched_by', k, 'matches', cardinality(ids));
    ELSE
      INSERT INTO public.identity_reviews (tenant_id, environment, customer_a, customer_b, reason)
      SELECT p_tenant_id, p_environment, least(v, x), greatest(v, x), 'same_' || k FROM unnest(ids[1:20]) x WHERE x <> v
      ON CONFLICT DO NOTHING;
    END IF;
  END LOOP;
  IF v IS NULL THEN RETURN jsonb_build_object('ok', FALSE, 'reason', 'not_found'); END IF;

  -- Remember the brand's own id, so next time it is enough by itself.
  IF v_ext IS NOT NULL AND how <> 'external_id' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('identity:' || p_tenant_id || p_environment || ':ext:' || v_ext, 0));
    IF NOT EXISTS (SELECT 1 FROM public.customer_identities ci WHERE ci.tenant_id = p_tenant_id AND ci.environment = p_environment
                     AND ci.external_id = v_ext AND ci.customer_id IS NOT NULL) THEN
      INSERT INTO public.customer_identities (tenant_id, environment, customer_id, external_id, source, identity_type, verified)
      VALUES (p_tenant_id, p_environment, v, v_ext, left(p_source, 50), 'known', TRUE);
    END IF;
  END IF;

  IF p_anonymous_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('identity:' || p_tenant_id || p_environment || ':' || p_anonymous_id, 0));
    v_prev := public.identity_owner(p_tenant_id, p_environment, p_anonymous_id);
    INSERT INTO public.customer_identities (tenant_id, environment, customer_id, anonymous_id, source, identity_type, verified)
    VALUES (p_tenant_id, p_environment, v, p_anonymous_id, left(p_source, 50), 'known', TRUE)
    ON CONFLICT (tenant_id, environment, anonymous_id) WHERE anonymous_id IS NOT NULL
    DO UPDATE SET customer_id = EXCLUDED.customer_id, source = EXCLUDED.source, identity_type = 'known', verified = TRUE, last_seen_at = now();

    UPDATE public.web_push_subscribers SET customer_id = v
    WHERE tenant_id = p_tenant_id AND environment = p_environment AND ecid = p_anonymous_id AND customer_id IS DISTINCT FROM v;
    GET DIAGNOSTICS n_dev = ROW_COUNT;
    UPDATE public.events SET customer_id = v
    WHERE tenant_id = p_tenant_id AND environment = p_environment AND customer_id IS NULL AND anonymous_id = p_anonymous_id;
    GET DIAGNOSTICS n_ev = ROW_COUNT;
    UPDATE public.events SET customer_id = v
    WHERE tenant_id = p_tenant_id AND environment = p_environment AND customer_id IS NULL AND ecid = p_anonymous_id;
    GET DIAGNOSTICS n = ROW_COUNT; n_ev := n_ev + n;
    UPDATE public.web_analytics_events SET customer_id = v
    WHERE tenant_id = p_tenant_id AND environment = p_environment AND customer_id IS NULL AND anonymous_id = p_anonymous_id;
    GET DIAGNOSTICS n_web = ROW_COUNT;
    UPDATE public.web_analytics_sessions SET customer_id = v
    WHERE tenant_id = p_tenant_id AND environment = p_environment AND customer_id IS NULL AND anonymous_id = p_anonymous_id;
  END IF;

  RETURN jsonb_build_object('ok', TRUE, 'customer_id', v, 'matched_by', how,
    'moved_from_other', v_prev IS NOT NULL AND v_prev <> v,
    'stitched', jsonb_build_object('devices', n_dev, 'events', n_ev, 'website_events', n_web));
END $$;

-- ---- join duplicate profiles -----------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.customer_merge(p_tenant_id UUID, p_environment TEXT, p_master_id UUID, p_duplicate_ids UUID[])
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  dup UUID; m JSONB; d JSONB; t RECORD; r RECORD; n INT; moved JSONB; done INT := 0; sets TEXT;
  -- Rebuilt by their own jobs, or a second copy adds nothing: a clash may drop the duplicate's row.
  droppable TEXT[] := ARRAY['customer_metrics', 'cohort_members', 'subscription_members', 'identity_reviews'];
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.user_has_permission(p_tenant_id, 'customers.write') THEN
    RAISE EXCEPTION 'You need permission to change customers in this workspace' USING ERRCODE = '42501';
  END IF;
  IF cardinality(p_duplicate_ids) > 100 THEN RAISE EXCEPTION 'at most 100 profiles at a time' USING ERRCODE = 'check_violation'; END IF;
  -- Locks both sides, in one order, so two merges cannot cross.
  PERFORM 1 FROM public.customers c WHERE c.id = p_master_id OR c.id = ANY (p_duplicate_ids) ORDER BY c.id FOR UPDATE;
  IF NOT EXISTS (SELECT 1 FROM public.customers c WHERE c.id = p_master_id AND c.tenant_id = p_tenant_id AND c.environment = p_environment AND c.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'The profile to keep does not exist in this workspace' USING ERRCODE = 'P0002';
  END IF;

  FOREACH dup IN ARRAY coalesce(p_duplicate_ids, '{}') LOOP
    CONTINUE WHEN dup IS NULL OR dup = p_master_id;
    SELECT to_jsonb(c) INTO d FROM public.customers c WHERE c.id = dup AND c.tenant_id = p_tenant_id AND c.environment = p_environment;
    IF d IS NULL THEN RAISE EXCEPTION 'A profile to merge does not exist in this workspace' USING ERRCODE = 'P0002'; END IF;
    moved := '{}';
    DELETE FROM public.identity_reviews WHERE (customer_a, customer_b) = (least(dup, p_master_id), greatest(dup, p_master_id));

    -- Same event on the same day for both: add them up.
    INSERT INTO public.customer_activity_daily AS a (tenant_id, environment, customer_id, event_type, day, cnt, amount_sum)
    SELECT x.tenant_id, x.environment, p_master_id, x.event_type, x.day, x.cnt, x.amount_sum FROM public.customer_activity_daily x WHERE x.customer_id = dup
    ON CONFLICT (tenant_id, environment, customer_id, event_type, day) DO UPDATE SET cnt = a.cnt + EXCLUDED.cnt, amount_sum = a.amount_sum + EXCLUDED.amount_sum;
    DELETE FROM public.customer_activity_daily WHERE customer_id = dup;

    -- Every table that points at a customer, found from the database itself so a new one is never forgotten.
    FOR t IN
      SELECT DISTINCT cl.relname AS tbl, at.attname AS col
      FROM pg_class cl JOIN pg_attribute at ON at.attrelid = cl.oid AND at.attnum > 0 AND NOT at.attisdropped AND at.atttypid = 'uuid'::regtype
      WHERE cl.relnamespace = 'public'::regnamespace AND cl.relkind IN ('r', 'p') AND NOT cl.relispartition
        AND cl.relname NOT IN ('customers', 'customer_merges', 'customer_activity_daily') AND cl.relname NOT LIKE '%\_v1\_backup'
        AND (at.attname ~ '(^|_)customer_id$' OR EXISTS (
          SELECT 1 FROM pg_constraint k WHERE k.conrelid = cl.oid AND k.contype = 'f' AND k.confrelid = 'public.customers'::regclass AND k.conkey = ARRAY[at.attnum]))
      ORDER BY 1, 2
    LOOP
      BEGIN
        EXECUTE format('UPDATE public.%I SET %I = $1 WHERE %I = $2', t.tbl, t.col, t.col) USING p_master_id, dup;
        GET DIAGNOSTICS n = ROW_COUNT;
      EXCEPTION WHEN unique_violation OR check_violation THEN
        n := 0;
        FOR r IN EXECUTE format('SELECT tableoid AS o, ctid AS c FROM public.%I WHERE %I = $1', t.tbl, t.col) USING dup LOOP
          BEGIN
            EXECUTE format('UPDATE public.%I SET %I = $1 WHERE tableoid = $2 AND ctid = $3', t.tbl, t.col) USING p_master_id, r.o, r.c;
            n := n + 1;
          EXCEPTION WHEN unique_violation OR check_violation THEN
            IF NOT t.tbl = ANY (droppable) THEN
              RAISE EXCEPTION 'Both profiles have their own record in "%". Combine those first, then merge.', replace(t.tbl, '_', ' ') USING ERRCODE = '23505';
            END IF;
          END;
        END LOOP;
      END;
      IF n > 0 THEN moved := moved || jsonb_build_object(t.tbl, coalesce((moved ->> t.tbl)::int, 0) + n); END IF;
    END LOOP;

    INSERT INTO public.customer_merges (tenant_id, environment, master_id, merged_id, merged_profile, moved, merged_by)
    VALUES (p_tenant_id, p_environment, p_master_id, dup, d, moved, auth.uid());
    DELETE FROM public.customers WHERE id = dup;

    -- Fill what the kept profile is missing. Consent is never switched on by a merge.
    SELECT to_jsonb(c) INTO m FROM public.customers c WHERE c.id = p_master_id;
    SELECT string_agg(format('%1$I = (jsonb_populate_record(NULL::public.customers, $1)).%1$I', a.attname), ', ') INTO sets
    FROM pg_attribute a
    WHERE a.attrelid = 'public.customers'::regclass AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''
      AND a.attname NOT IN ('id', 'tenant_id', 'environment', 'status', 'created_at', 'updated_at', 'deleted_at', 'global_consent') AND a.attname NOT LIKE 'consent\_%'
      AND coalesce(m ->> a.attname, '') IN ('', '{}') AND coalesce(d ->> a.attname, '') NOT IN ('', '{}');
    IF sets IS NOT NULL THEN EXECUTE 'UPDATE public.customers SET ' || sets || ' WHERE id = $2' USING d, p_master_id; END IF;
    UPDATE public.customers SET created_at = least(created_at, (d ->> 'created_at')::timestamptz) WHERE id = p_master_id;
    done := done + 1;
  END LOOP;
  RETURN jsonb_build_object('ok', TRUE, 'merged', done);
END $$;

DO $$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.identity_owner(uuid, text, text)', 'public.identity_attach()',
    'public.identity_link(uuid, text, jsonb, text, text)', 'public.customer_merge(uuid, text, uuid, uuid[])'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon, authenticated', f);
  END LOOP;
  GRANT EXECUTE ON FUNCTION public.identity_owner(uuid, text, text), public.identity_link(uuid, text, jsonb, text, text) TO service_role;
  GRANT EXECUTE ON FUNCTION public.customer_merge(uuid, text, uuid, uuid[]) TO authenticated, service_role;
END $$;

NOTIFY pgrst, 'reload schema';
