-- =============================================================================
-- MARBEE — 233 · Unsubscribe page and preference centre (D-106, phase 3 of D-056). Safe to run again. Changes no existing row.
--
--   preference_pages    texts, look and choices of the two public pages, one row per workspace and environment
--   preference_link_keys  the secret that signs personal links, one per workspace; only the server can read it
--   preference_events   who opened a link, who confirmed, and what changed
--   pref_page / pref_unsubscribe / pref_undo / pref_save   used only by the edge function "preference-centre" (service role)
--   preference_pages_save / preference_activity / preference_link_target   used by signed-in members
--
-- An unsubscribe here stops MARKETING messages on that channel: consent off, a row in exclusions (source preference_page, so a
-- later import cannot switch it on again) and a line in the consent ledger. Receipts and passwords still arrive.
-- Needs: 150, 151, 175, 213, 215.
-- ROLLBACK (choices people made stay in customers, exclusions and consent_ledger):
--   DROP FUNCTION IF EXISTS public.pref_link_key(uuid), public.pref__person(uuid, text, uuid), public.pref__services(public.customers, jsonb),
--     public.pref__channels(public.customers, jsonb), public.pref__set_channel(public.customers, text, boolean, jsonb), public.pref__set_service(public.customers, uuid, boolean),
--     public.pref__log(public.customers, jsonb, text, jsonb), public.pref_page(jsonb), public.pref_unsubscribe(jsonb), public.pref_undo(jsonb), public.pref_save(jsonb),
--     public.preference_pages_save(uuid, text, jsonb, jsonb, jsonb), public.preference_activity(uuid, text, text, text, int, int), public.preference_link_target(uuid, text, text, boolean);
--   DROP TABLE IF EXISTS public.preference_events, public.preference_link_keys, public.preference_pages;
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.preference_pages (
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment TEXT NOT NULL DEFAULT 'production' CHECK (environment IN ('production', 'staging', 'development')),
  brand JSONB NOT NULL DEFAULT '{}'::jsonb,
  unsubscribe JSONB NOT NULL DEFAULT '{}'::jsonb,
  centre JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by UUID,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, environment)
);
ALTER TABLE public.preference_pages ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS preference_pages_read ON public.preference_pages;
CREATE POLICY preference_pages_read ON public.preference_pages FOR SELECT TO authenticated USING (tenant_id IN (SELECT public.user_tenant_ids()));
REVOKE ALL ON public.preference_pages FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.preference_pages TO authenticated;
GRANT ALL ON public.preference_pages TO service_role;

CREATE TABLE IF NOT EXISTS public.preference_link_keys (
  tenant_id UUID PRIMARY KEY REFERENCES public.tenants(id) ON DELETE CASCADE,
  key TEXT NOT NULL DEFAULT replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.preference_link_keys ENABLE ROW LEVEL SECURITY;   -- no policy: members cannot read it
REVOKE ALL ON public.preference_link_keys FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.preference_link_keys TO service_role;

CREATE TABLE IF NOT EXISTS public.preference_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment TEXT NOT NULL,
  customer_id UUID REFERENCES public.customers(id) ON DELETE SET NULL,
  page TEXT NOT NULL CHECK (page IN ('unsubscribe', 'centre', 'one_click')),
  action TEXT NOT NULL CHECK (action IN ('opened', 'unsubscribed', 'undone', 'saved')),
  channel TEXT,
  service_id UUID REFERENCES public.information_services(id) ON DELETE SET NULL,
  source_type TEXT,
  source_id TEXT,
  changes JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip_hash TEXT,
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_preference_events_tenant ON public.preference_events (tenant_id, environment, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_preference_events_customer ON public.preference_events (customer_id, created_at DESC) WHERE customer_id IS NOT NULL;
ALTER TABLE public.preference_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS preference_events_read ON public.preference_events;
CREATE POLICY preference_events_read ON public.preference_events FOR SELECT TO authenticated USING (public.user_has_permission(tenant_id, 'customers.read'));
REVOKE ALL ON public.preference_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.preference_events TO authenticated;
GRANT ALL ON public.preference_events TO service_role;

-- ---- helpers -------------------------------------------------------------------------------------------------------

/* The workspace's signing key; made at first use. */
CREATE OR REPLACE FUNCTION public.pref_link_key(p_tenant UUID)
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE k TEXT;
BEGIN
  SELECT key INTO k FROM public.preference_link_keys WHERE tenant_id = p_tenant;
  IF k IS NULL AND EXISTS (SELECT 1 FROM public.tenants WHERE id = p_tenant) THEN
    INSERT INTO public.preference_link_keys (tenant_id) VALUES (p_tenant) ON CONFLICT DO NOTHING;
    SELECT key INTO k FROM public.preference_link_keys WHERE tenant_id = p_tenant;
  END IF;
  RETURN k;
END $$;

/* The customer of a link, also after profiles were merged. Locks the row, so two clicks cannot cross. */
CREATE OR REPLACE FUNCTION public.pref__person(p_tenant UUID, p_env TEXT, p_customer UUID)
RETURNS public.customers LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE cu public.customers; v_id UUID := p_customer; v_next UUID;
BEGIN
  FOR i IN 1..5 LOOP
    v_next := NULL;
    SELECT master_id INTO v_next FROM public.customer_merges
     WHERE tenant_id = p_tenant AND environment = p_env AND merged_id = v_id ORDER BY created_at DESC LIMIT 1;
    EXIT WHEN v_next IS NULL;
    v_id := v_next;
  END LOOP;
  SELECT * INTO cu FROM public.customers
   WHERE id = v_id AND tenant_id = p_tenant AND environment = p_env AND deleted_at IS NULL AND status <> 'merged' FOR UPDATE;
  RETURN cu;
END $$;

/* The channels a person can switch: only those with an address. locked: only the company can open it again. */
CREATE OR REPLACE FUNCTION public.pref__channels(cu public.customers, p_centre JSONB)
RETURNS JSONB LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('channel', x.ch, 'on', x.consent AND NOT x.own AND NOT x.locked, 'locked', x.locked, 'address', public.pref__mask(x.kind, x.addr)) ORDER BY x.o), '[]')
  FROM (
    SELECT v.ch, v.o, v.kind, v.consent,
      CASE v.kind WHEN 'email' THEN public.pref__norm('email', cu.email) WHEN 'phone' THEN public.pref__norm('phone', cu.mobile) END AS addr,
      EXISTS (SELECT 1 FROM public.exclusions e WHERE e.customer_id = cu.id AND e.tenant_id = cu.tenant_id AND e.environment = cu.environment
        AND e.channel = v.ch AND e.source = 'preference_page' AND (e.end_date IS NULL OR e.end_date >= current_date)) AS own,
      EXISTS (SELECT 1 FROM public.exclusions e WHERE e.customer_id = cu.id AND e.tenant_id = cu.tenant_id AND e.environment = cu.environment
        AND (e.channel IS NULL OR e.channel = v.ch) AND e.source <> 'preference_page' AND e.start_date <= current_date AND (e.end_date IS NULL OR e.end_date >= current_date))
      OR EXISTS (SELECT 1 FROM public.suppressions s WHERE s.tenant_id = cu.tenant_id AND s.environment = cu.environment AND s.channel IN (v.ch, '*')
        AND (s.expires_at IS NULL OR s.expires_at > now())
        AND ((s.address_type = 'email' AND v.kind = 'email' AND s.address_norm = public.pref__norm('email', cu.email))
          OR (s.address_type = 'phone' AND v.kind = 'phone' AND s.address_norm = public.pref__norm('phone', cu.mobile)))) AS locked
    FROM (VALUES ('email', 1, 'email', cu.consent_email), ('sms', 2, 'phone', cu.consent_sms), ('whatsapp', 3, 'phone', cu.consent_whatsapp),
                 ('web_push', 4, 'device', TRUE)) v(ch, o, kind, consent)
    WHERE coalesce(p_centre -> 'channels', '["email","sms","whatsapp","web_push"]') ? v.ch) x
  WHERE CASE x.kind WHEN 'device' THEN EXISTS (SELECT 1 FROM public.web_push_subscribers w WHERE w.tenant_id = cu.tenant_id AND w.environment = cu.environment
      AND w.customer_id = cu.id AND w.subscription_status = 'active') ELSE x.addr IS NOT NULL END
$$;

/* The subscriptions this person sees: shown to everyone, or when the conditions are true for them. One they already have is always
   shown, so they can always stop it. A condition that can no longer be read hides the service. */
CREATE OR REPLACE FUNCTION public.pref__services(cu public.customers, p_centre JSONB)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s RECORD; r JSONB; v_show TEXT; v_ok BOOLEAN; v_pred TEXT; out JSONB := '[]';
BEGIN
  FOR s IN SELECT i.id, i.name, i.description, i.channel, coalesce(x.status IN ('active', 'pending') AND (x.expires_at IS NULL OR x.expires_at > now()), FALSE) AS subscribed
             FROM public.information_services i LEFT JOIN public.service_subscriptions x ON x.service_id = i.id AND x.customer_id = cu.id
            WHERE i.tenant_id = cu.tenant_id AND i.environment = cu.environment AND i.status = 'active' AND i.purpose = 'marketing'
            ORDER BY i.name LOOP
    SELECT x INTO r FROM jsonb_array_elements(coalesce(p_centre -> 'services', '[]')) x WHERE x ->> 'id' = s.id::text LIMIT 1;
    v_show := coalesce(r ->> 'show', CASE WHEN p_centre ->> 'new_services' = 'hidden' THEN 'hidden' ELSE 'all' END);
    v_ok := v_show = 'all';
    IF v_show = 'conditions' THEN
      v_pred := public.pref__rule_predicate('profile_condition', r);
      IF v_pred IS NOT NULL THEN
        EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.customers c WHERE c.id = $1 AND $2::text IS NULL AND $3::timestamptz IS NOT NULL AND %s)', v_pred)
          INTO v_ok USING cu.id, NULL::text, now();
      END IF;
    END IF;
    IF v_ok OR s.subscribed THEN
      out := out || jsonb_build_object('id', s.id, 'name', s.name, 'description', s.description, 'channel', s.channel, 'on', s.subscribed);
    END IF;
  END LOOP;
  RETURN out;
END $$;

/* Switches marketing on one channel on or off. Returns true when something changed. */
CREATE OR REPLACE FUNCTION public.pref__set_channel(cu public.customers, p_channel TEXT, p_on BOOLEAN, p JSONB)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE now_on BOOLEAN; is_locked BOOLEAN; k TEXT := CASE p_channel WHEN 'email' THEN 'email' WHEN 'web_push' THEN NULL ELSE 'phone' END; addr TEXT;
BEGIN
  IF p_channel NOT IN ('email', 'sms', 'whatsapp', 'web_push') THEN RETURN FALSE; END IF;
  SELECT (x ->> 'on')::boolean, (x ->> 'locked')::boolean INTO now_on, is_locked
    FROM jsonb_array_elements(public.pref__channels(cu, jsonb_build_object('channels', jsonb_build_array(p_channel)))) x;
  IF p_on AND (now_on IS NULL OR now_on OR is_locked) THEN RETURN FALSE; END IF;
  IF NOT p_on AND EXISTS (SELECT 1 FROM public.exclusions e WHERE e.customer_id = cu.id AND e.tenant_id = cu.tenant_id AND e.environment = cu.environment
       AND e.channel = p_channel AND e.source = 'preference_page' AND e.end_date IS NULL) THEN RETURN FALSE; END IF;
  IF p_on THEN
    DELETE FROM public.exclusions WHERE customer_id = cu.id AND tenant_id = cu.tenant_id AND environment = cu.environment AND channel = p_channel AND source = 'preference_page';
  ELSE
    INSERT INTO public.exclusions (tenant_id, environment, customer_id, channel, reason, source)
    VALUES (cu.tenant_id, cu.environment, cu.id, p_channel, 'The customer unsubscribed', 'preference_page');
  END IF;
  EXECUTE format('UPDATE public.customers SET %1$I = $2 WHERE id = $1 AND %1$I IS DISTINCT FROM $2', 'consent_' || p_channel) USING cu.id, p_on;
  addr := CASE k WHEN 'email' THEN public.pref__norm('email', cu.email) WHEN 'phone' THEN public.pref__norm('phone', cu.mobile) END;
  INSERT INTO public.consent_ledger (tenant_id, environment, customer_id, contact_type, contact_masked, contact_hash, channel, action, purpose, source, source_id, ip_hash, user_agent, metadata)
  VALUES (cu.tenant_id, cu.environment, cu.id, CASE WHEN addr IS NOT NULL THEN k END, public.pref__mask(k, addr), md5(cu.tenant_id::text || ':' || addr), p_channel,
    CASE WHEN p_on THEN 'opt_in' ELSE 'opt_out' END, 'marketing', CASE p ->> 'page' WHEN 'one_click' THEN 'list_unsubscribe' ELSE 'preference_page' END,
    p ->> 'source_id', p ->> 'ip_hash', left(p ->> 'user_agent', 300), jsonb_strip_nulls(jsonb_build_object('page', p ->> 'page', 'sent_with', p ->> 'source_type', 'reason', left(p ->> 'reason', 200))));
  RETURN TRUE;
END $$;

/* Subscribes to or stops one service. The person came with their own link, so an email service needs no second confirmation. */
CREATE OR REPLACE FUNCTION public.pref__set_service(cu public.customers, p_service UUID, p_on BOOLEAN)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s public.information_services; v_sub UUID;
BEGIN
  SELECT * INTO s FROM public.information_services WHERE id = p_service AND tenant_id = cu.tenant_id AND environment = cu.environment AND status = 'active' AND purpose = 'marketing';
  IF NOT FOUND THEN RETURN FALSE; END IF;
  IF p_on THEN
    IF EXISTS (SELECT 1 FROM public.service_subscriptions WHERE service_id = s.id AND customer_id = cu.id AND status = 'active') THEN RETURN FALSE; END IF;
    PERFORM public.sub__subscribe(s, ARRAY[cu.id], 'link');
    IF s.channel = 'email' THEN
      UPDATE public.service_subscriptions SET status = 'active', confirmed_at = now() WHERE service_id = s.id AND customer_id = cu.id AND status = 'pending' RETURNING id INTO v_sub;
      IF v_sub IS NOT NULL THEN
        INSERT INTO public.service_subscription_events (tenant_id, environment, service_id, subscription_id, customer_id, event_type, source) VALUES (s.tenant_id, s.environment, s.id, v_sub, cu.id, 'confirm', 'link');
      END IF;
    END IF;
  ELSE
    UPDATE public.service_subscriptions SET status = 'unsubscribed', unsubscribed_at = now() WHERE service_id = s.id AND customer_id = cu.id AND status IN ('active', 'pending') RETURNING id INTO v_sub;
    IF v_sub IS NULL THEN RETURN FALSE; END IF;
    INSERT INTO public.service_subscription_events (tenant_id, environment, service_id, subscription_id, customer_id, event_type, source) VALUES (s.tenant_id, s.environment, s.id, v_sub, cu.id, 'unsubscribe', 'link');
  END IF;
  PERFORM public.sub__recount(s.id);
  RETURN TRUE;
END $$;

CREATE OR REPLACE FUNCTION public.pref__log(cu public.customers, p JSONB, p_action TEXT, p_changes JSONB)
RETURNS VOID LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO public.preference_events (tenant_id, environment, customer_id, page, action, channel, service_id, source_type, source_id, changes, ip_hash, user_agent)
  SELECT cu.tenant_id, cu.environment, cu.id, p ->> 'page', p_action, p ->> 'channel', (SELECT id FROM public.information_services WHERE id::text = p ->> 'service_id' AND tenant_id = cu.tenant_id),
         left(p ->> 'source_type', 40), left(p ->> 'source_id', 100), coalesce(p_changes, '{}'), p ->> 'ip_hash', left(p ->> 'user_agent', 300)
  -- a page opened again and again within ten minutes is one visit
  WHERE p_action <> 'opened' OR NOT EXISTS (SELECT 1 FROM public.preference_events e WHERE e.customer_id = cu.id AND e.action = 'opened' AND e.page = p ->> 'page'
    AND e.source_id IS NOT DISTINCT FROM left(p ->> 'source_id', 100) AND e.created_at > now() - interval '10 minutes')
$$;

-- ---- the public pages (called by the edge function with the content of a checked link) --------------------------------
-- p: tenant_id, environment, customer_id, email_code, channel, service_id, source_type, source_id, page, test, ip_hash, user_agent

/* Everything one page shows. email_code: the address the link was sent to; when the profile has another address now, or the link
   is old, the person can still unsubscribe but does not see the profile. */
CREATE OR REPLACE FUNCTION public.pref_page(p JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE cu public.customers; pg public.preference_pages; v_name TEXT; v_svc JSONB; v_same BOOLEAN; v_ch TEXT := coalesce(p ->> 'channel', 'email'); v_f TEXT; v_fields JSONB := '[]'; o JSONB;
BEGIN
  cu := public.pref__person((p ->> 'tenant_id')::uuid, p ->> 'environment', (p ->> 'customer_id')::uuid);
  SELECT name INTO v_name FROM public.tenants WHERE id = (p ->> 'tenant_id')::uuid;
  SELECT * INTO pg FROM public.preference_pages WHERE tenant_id = (p ->> 'tenant_id')::uuid AND environment = p ->> 'environment';
  o := jsonb_build_object('company', v_name, 'brand', coalesce(pg.brand, '{}'), 'unsubscribe', coalesce(pg.unsubscribe, '{}'),
    'centre', coalesce(pg.centre, '{}') - 'services' - 'new_services', 'channel', v_ch, 'test', p ->> 'test' = 'true');
  IF cu.id IS NULL THEN RETURN o || '{"found": false}'; END IF;
  v_same := coalesce(p ->> 'email_code', '') = '' OR coalesce(left(md5(cu.tenant_id::text || ':' || public.pref__norm('email', cu.email)), 12) = p ->> 'email_code', FALSE);
  SELECT jsonb_build_object('id', id, 'name', name) INTO v_svc FROM public.information_services
   WHERE id::text = p ->> 'service_id' AND tenant_id = cu.tenant_id AND environment = cu.environment AND status = 'active' AND purpose = 'marketing';
  o := o || jsonb_build_object('found', TRUE, 'same_address', v_same, 'service', v_svc,
    'address', CASE WHEN v_ch IN ('sms', 'whatsapp') THEN public.pref__mask('phone', public.pref__norm('phone', cu.mobile)) ELSE public.pref__mask('email', public.pref__norm('email', cu.email)) END,
    'subscribed', coalesce((SELECT (x ->> 'on')::boolean FROM jsonb_array_elements(public.pref__channels(cu, jsonb_build_object('channels', jsonb_build_array(v_ch)))) x), FALSE));
  IF p ->> 'page' = 'centre' AND v_same AND p ->> 'old' IS DISTINCT FROM 'true' THEN
    FOR v_f IN SELECT x FROM jsonb_array_elements_text(coalesce(pg.centre -> 'fields', '["first_name","last_name"]')) x WHERE x IN ('first_name', 'last_name', 'city', 'state', 'country', 'pincode') LOOP
      v_fields := v_fields || jsonb_build_object('field', v_f, 'value', coalesce(to_jsonb(cu) ->> v_f, ''));
    END LOOP;
    o := o || jsonb_build_object('channels', public.pref__channels(cu, coalesce(pg.centre, '{}')), 'services', public.pref__services(cu, coalesce(pg.centre, '{}')), 'fields', v_fields);
  END IF;
  IF p ->> 'test' IS DISTINCT FROM 'true' THEN PERFORM public.pref__log(cu, p, 'opened', NULL); END IF;
  RETURN o;
END $$;

/* p + scope ('all' or 'service'), reason, typed_email. */
CREATE OR REPLACE FUNCTION public.pref_unsubscribe(p JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE cu public.customers; pg public.preference_pages; v_ch TEXT := coalesce(p ->> 'channel', 'email'); s UUID; v_stopped JSONB := '[]'; v_changed BOOLEAN := FALSE;
BEGIN
  cu := public.pref__person((p ->> 'tenant_id')::uuid, p ->> 'environment', (p ->> 'customer_id')::uuid);
  IF cu.id IS NULL THEN RETURN '{"ok": true, "found": false}'; END IF;     -- nobody left to write to
  SELECT * INTO pg FROM public.preference_pages WHERE tenant_id = cu.tenant_id AND environment = cu.environment;
  -- The mail app's own button cannot type anything.
  IF p ->> 'page' <> 'one_click' AND v_ch = 'email' AND pg.unsubscribe ->> 'ask_email' = 'true'
     AND public.pref__norm('email', p ->> 'typed_email') IS DISTINCT FROM public.pref__norm('email', cu.email) THEN
    RETURN '{"ok": false, "code": "other_email"}';
  END IF;
  IF p ->> 'test' = 'true' THEN RETURN '{"ok": true, "test": true}'; END IF;
  IF p ->> 'scope' = 'service' AND p ->> 'service_id' IS NOT NULL THEN
    v_changed := public.pref__set_service(cu, (p ->> 'service_id')::uuid, FALSE);
    IF v_changed THEN v_stopped := jsonb_build_array(p ->> 'service_id'); END IF;
  ELSE
    v_changed := public.pref__set_channel(cu, v_ch, FALSE, p);
    FOR s IN SELECT i.id FROM public.information_services i JOIN public.service_subscriptions x ON x.service_id = i.id AND x.customer_id = cu.id AND x.status IN ('active', 'pending')
              WHERE i.tenant_id = cu.tenant_id AND i.environment = cu.environment AND i.channel = v_ch AND i.purpose = 'marketing' ORDER BY i.id LOOP
      IF public.pref__set_service(cu, s, FALSE) THEN v_stopped := v_stopped || to_jsonb(s); END IF;
    END LOOP;
  END IF;
  IF v_changed OR v_stopped <> '[]' THEN
    PERFORM public.pref__log(cu, p, 'unsubscribed', jsonb_strip_nulls(jsonb_build_object('scope', coalesce(p ->> 'scope', 'all'), 'services', v_stopped, 'reason', nullif(left(btrim(p ->> 'reason'), 200), ''))));
  END IF;
  RETURN '{"ok": true, "found": true}';
END $$;

/* "That was a mistake": puts back what this person's last unsubscribe stopped, for one day. */
CREATE OR REPLACE FUNCTION public.pref_undo(p JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE cu public.customers; e public.preference_events; s TEXT;
BEGIN
  IF p ->> 'test' = 'true' THEN RETURN '{"ok": true, "test": true}'; END IF;
  cu := public.pref__person((p ->> 'tenant_id')::uuid, p ->> 'environment', (p ->> 'customer_id')::uuid);
  IF cu.id IS NULL THEN RETURN '{"ok": false, "code": "nothing"}'; END IF;
  SELECT * INTO e FROM public.preference_events WHERE customer_id = cu.id AND action <> 'opened' ORDER BY created_at DESC, id LIMIT 1;
  IF e.action IS DISTINCT FROM 'unsubscribed' OR e.created_at < now() - interval '1 day' THEN RETURN '{"ok": false, "code": "nothing"}'; END IF;
  IF e.changes ->> 'scope' <> 'service' THEN PERFORM public.pref__set_channel(cu, coalesce(e.channel, 'email'), TRUE, p); END IF;
  FOR s IN SELECT jsonb_array_elements_text(coalesce(e.changes -> 'services', '[]')) LOOP PERFORM public.pref__set_service(cu, s::uuid, TRUE); END LOOP;
  PERFORM public.pref__log(cu, p || jsonb_build_object('channel', e.channel), 'undone', NULL);
  RETURN '{"ok": true}';
END $$;

/* p + choices: { channels: {email: true}, services: {<id>: false}, fields: {first_name: "…"}, all_off: true }.
   Only what the workspace shows on the page can be changed; anything else is ignored. */
CREATE OR REPLACE FUNCTION public.pref_save(p JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE cu public.customers; pg public.preference_pages; w JSONB := coalesce(p -> 'choices', '{}'); x JSONB; v_on BOOLEAN; v_txt TEXT; v_f TEXT;
  on_ JSONB := '[]'; off_ JSONB := '[]'; v_fields JSONB := '[]'; shown JSONB; svcs JSONB;
BEGIN
  cu := public.pref__person((p ->> 'tenant_id')::uuid, p ->> 'environment', (p ->> 'customer_id')::uuid);
  IF cu.id IS NULL OR p ->> 'old' = 'true' OR (coalesce(p ->> 'email_code', '') <> ''
     AND left(md5(cu.tenant_id::text || ':' || public.pref__norm('email', cu.email)), 12) IS DISTINCT FROM p ->> 'email_code') THEN
    RETURN '{"ok": false, "code": "old_link"}';
  END IF;
  IF p ->> 'test' = 'true' THEN RETURN '{"ok": true, "test": true}'; END IF;
  SELECT * INTO pg FROM public.preference_pages WHERE tenant_id = cu.tenant_id AND environment = cu.environment;
  shown := public.pref__channels(cu, coalesce(pg.centre, '{}')); svcs := public.pref__services(cu, coalesce(pg.centre, '{}'));
  IF w ->> 'all_off' = 'true' THEN   -- everything, also what the page does not show
    shown := public.pref__channels(cu, '{}');
    SELECT coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'name', i.name, 'channel', i.channel, 'on', TRUE)), '[]') INTO svcs FROM public.information_services i
      JOIN public.service_subscriptions t ON t.service_id = i.id AND t.customer_id = cu.id AND t.status IN ('active', 'pending')
      WHERE i.tenant_id = cu.tenant_id AND i.environment = cu.environment AND i.purpose = 'marketing' AND i.status = 'active';
  END IF;
  FOR x IN SELECT * FROM jsonb_array_elements(shown) LOOP
    v_on := CASE WHEN w ->> 'all_off' = 'true' THEN FALSE ELSE CASE w #>> ARRAY['channels', x ->> 'channel'] WHEN 'true' THEN TRUE WHEN 'false' THEN FALSE END END;
    CONTINUE WHEN v_on IS NULL OR v_on = (x ->> 'on')::boolean AND w ->> 'all_off' IS DISTINCT FROM 'true';
    IF public.pref__set_channel(cu, x ->> 'channel', v_on, p) THEN IF v_on THEN on_ := on_ || (x -> 'channel'); ELSE off_ := off_ || (x -> 'channel'); END IF; END IF;
  END LOOP;
  FOR x IN SELECT * FROM jsonb_array_elements(svcs) LOOP
    v_on := CASE WHEN w ->> 'all_off' = 'true' THEN FALSE ELSE CASE w #>> ARRAY['services', x ->> 'id'] WHEN 'true' THEN TRUE WHEN 'false' THEN FALSE END END;
    CONTINUE WHEN v_on IS NULL OR v_on = (x ->> 'on')::boolean;
    IF public.pref__set_service(cu, (x ->> 'id')::uuid, v_on) THEN
      IF v_on THEN on_ := on_ || (x -> 'name'); ELSE off_ := off_ || (x -> 'name'); END IF;
      -- Asking for a newsletter is a yes to its channel, unless the person switched that channel off on the same page.
      IF v_on AND w #>> ARRAY['channels', x ->> 'channel'] IS DISTINCT FROM 'false' AND NOT on_ @> jsonb_build_array(x -> 'channel') AND public.pref__set_channel(cu, x ->> 'channel', TRUE, p) THEN on_ := on_ || (x -> 'channel'); END IF;
    END IF;
  END LOOP;
  FOR v_f IN SELECT f FROM jsonb_array_elements_text(coalesce(pg.centre -> 'fields', '["first_name","last_name"]')) f WHERE f IN ('first_name', 'last_name', 'city', 'state', 'country', 'pincode') LOOP
    CONTINUE WHEN jsonb_typeof(w #> ARRAY['fields', v_f]) IS DISTINCT FROM 'string';
    v_txt := nullif(btrim(left(regexp_replace(w #>> ARRAY['fields', v_f], '[<>[:cntrl:]]', '', 'g'), 100)), '');
    CONTINUE WHEN v_txt IS NOT DISTINCT FROM nullif(btrim(to_jsonb(cu) ->> v_f), '');
    EXECUTE format('UPDATE public.customers SET %I = $2 WHERE id = $1', v_f) USING cu.id, v_txt;
    v_fields := v_fields || to_jsonb(v_f);
  END LOOP;
  IF on_ <> '[]' OR off_ <> '[]' OR v_fields <> '[]' THEN PERFORM public.pref__log(cu, p, 'saved', jsonb_build_object('on', on_, 'off', off_, 'fields', v_fields)); END IF;
  RETURN jsonb_build_object('ok', TRUE, 'changed', on_ <> '[]' OR off_ <> '[]' OR v_fields <> '[]');
END $$;

-- ---- for signed-in members ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.preference_pages_save(p_tenant_id UUID, p_environment TEXT, p_brand JSONB, p_unsubscribe JSONB, p_centre JSONB)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r JSONB; k TEXT;
BEGIN
  IF auth.uid() IS NULL OR NOT public.user_has_permission(p_tenant_id, 'content.manage') THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'You need the content.manage permission for this'; END IF;
  IF p_environment IS NULL OR p_environment NOT IN ('production', 'staging', 'development') THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Unknown environment'; END IF;
  IF jsonb_typeof(p_brand) IS DISTINCT FROM 'object' OR jsonb_typeof(p_unsubscribe) IS DISTINCT FROM 'object' OR jsonb_typeof(p_centre) IS DISTINCT FROM 'object'
     OR length(p_brand::text) > 4000 OR length(p_unsubscribe::text) > 10000 OR length(p_centre::text) > 200000 THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'The page is too long or not complete'; END IF;
  FOREACH k IN ARRAY ARRAY['logo_url', 'privacy_url'] LOOP
    IF coalesce(p_brand ->> k, '') <> '' AND p_brand ->> k !~* '^https://[^\s"''<>]+$' THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Web addresses must start with https://'; END IF;
  END LOOP;
  IF coalesce(p_brand ->> 'color', '') <> '' AND p_brand ->> 'color' !~ '^#[0-9a-fA-F]{6}$' THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'The colour must look like #4f46e5'; END IF;
  IF (p_centre ? 'services' AND jsonb_typeof(p_centre -> 'services') <> 'array') OR (p_centre ? 'channels' AND jsonb_typeof(p_centre -> 'channels') <> 'array') OR (p_centre ? 'fields' AND jsonb_typeof(p_centre -> 'fields') <> 'array') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'The page is not complete'; END IF;
  FOR r IN SELECT * FROM jsonb_array_elements(coalesce(p_centre -> 'services', '[]')) LOOP
    IF r ->> 'show' IS NULL OR r ->> 'show' NOT IN ('all', 'conditions', 'hidden') OR NOT EXISTS (SELECT 1 FROM public.information_services s WHERE s.id::text = r ->> 'id' AND s.tenant_id = p_tenant_id AND s.environment = p_environment) THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'A subscription in the list was not found. Reload the page'; END IF;
    IF r ->> 'show' = 'conditions' AND public.pref__rule_predicate('profile_condition', r) IS NULL THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Complete the conditions of every subscription'; END IF;
  END LOOP;
  INSERT INTO public.preference_pages AS t (tenant_id, environment, brand, unsubscribe, centre, updated_by) VALUES (p_tenant_id, p_environment, p_brand, p_unsubscribe, p_centre, auth.uid())
  ON CONFLICT (tenant_id, environment) DO UPDATE SET brand = EXCLUDED.brand, unsubscribe = EXCLUDED.unsubscribe, centre = EXCLUDED.centre, updated_by = EXCLUDED.updated_by, updated_at = now();
END $$;

CREATE OR REPLACE FUNCTION public.preference_activity(p_tenant_id UUID, p_environment TEXT, p_action TEXT DEFAULT NULL, p_search TEXT DEFAULT NULL, p_limit INT DEFAULT 50, p_offset INT DEFAULT 0)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_like TEXT := '%' || replace(replace(replace(lower(btrim(p_search)), '\', '\\'), '%', '\%'), '_', '\_') || '%';
BEGIN
  IF auth.uid() IS NULL OR NOT public.user_has_permission(p_tenant_id, 'customers.read') THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'You need the customers.read permission for this'; END IF;
  RETURN jsonb_build_object(
    'counts', (SELECT coalesce(jsonb_object_agg(a, n), '{}') FROM (SELECT action a, count(DISTINCT customer_id) n FROM public.preference_events
      WHERE tenant_id = p_tenant_id AND environment = p_environment AND created_at > now() - interval '30 days' GROUP BY action) y),
    'rows', (SELECT coalesce(jsonb_agg(to_jsonb(z)), '[]') FROM (
      SELECT e.id, e.customer_id, coalesce(nullif(btrim(concat_ws(' ', c.first_name, c.last_name)), ''), c.email, 'Deleted customer') AS name, c.email, e.page, e.action, e.channel,
             (SELECT s.name FROM public.information_services s WHERE s.id = e.service_id) AS service, e.source_type, e.source_id, e.changes, e.created_at
        FROM public.preference_events e LEFT JOIN public.customers c ON c.id = e.customer_id
       WHERE e.tenant_id = p_tenant_id AND e.environment = p_environment AND (p_action IS NULL OR e.action = p_action)
         AND (coalesce(btrim(p_search), '') = '' OR lower(c.email) LIKE v_like OR lower(concat_ws(' ', c.first_name, c.last_name)) LIKE v_like)
       ORDER BY e.created_at DESC, e.id LIMIT least(greatest(p_limit, 1), 200) OFFSET greatest(p_offset, 0)) z));
END $$;

/* Finds the person for "Get a link". A test link only shows the page (customers.read); a real one can change consent (customers.write). */
CREATE OR REPLACE FUNCTION public.preference_link_target(p_tenant_id UUID, p_environment TEXT, p_email TEXT, p_test BOOLEAN)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE cu public.customers;
BEGIN
  IF auth.uid() IS NULL OR NOT public.user_has_permission(p_tenant_id, CASE WHEN p_test IS TRUE THEN 'customers.read' ELSE 'customers.write' END) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'You do not have permission to make this link'; END IF;
  SELECT * INTO cu FROM public.customers WHERE tenant_id = p_tenant_id AND environment = p_environment AND lower(email) = public.pref__norm('email', p_email) AND deleted_at IS NULL AND status <> 'merged' ORDER BY created_at LIMIT 1;
  IF cu.id IS NULL THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('customer_id', cu.id, 'email_code', left(md5(cu.tenant_id::text || ':' || public.pref__norm('email', cu.email)), 12));
END $$;

DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN SELECT p.oid::regprocedure AS sig, p.proname IN ('preference_pages_save', 'preference_activity', 'preference_link_target') AS member FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public' AND p.proname IN ('pref_link_key', 'pref__person', 'pref__services', 'pref__channels', 'pref__set_channel', 'pref__set_service', 'pref__log', 'pref_page', 'pref_unsubscribe', 'pref_undo', 'pref_save',
              'preference_pages_save', 'preference_activity', 'preference_link_target') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %s', r.sig, CASE WHEN r.member THEN 'authenticated, service_role' ELSE 'service_role' END);
  END LOOP;
END $$;
