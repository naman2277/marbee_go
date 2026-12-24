-- =============================================================================
-- 213 — Forms: consent box above the button, brand and privacy policy, subscriptions, audiences (D-097). Run after 211.
-- =============================================================================
--  form_brand             brand name and privacy policy, once per workspace, used by all its forms
--  form_find              also returns the brand and the names of the chosen subscriptions
--  form__consent          several subscriptions per box; global consent when every channel was agreed to
--  form__run_steps        new step: puts the person on the chosen fixed audiences
--  consent withdrawn      switches global consent off again
-- Re-runnable. Run it again if 210 is ever run again (210 holds the older version of these three functions).
-- Rollback: run 210 again (then 212, if it had run), then these lines:
--ROLLBACK DROP TRIGGER IF EXISTS consent_ledger_global_off ON public.consent_ledger; DROP FUNCTION IF EXISTS public.consent_ledger_global_off();
--ROLLBACK DROP TABLE IF EXISTS public.form_brand;
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.form_brand (
  tenant_id UUID PRIMARY KEY REFERENCES public.tenants(id) ON DELETE CASCADE,
  name TEXT CHECK (name IS NULL OR length(name) <= 120),                       -- empty: the name of the workspace
  policy_text TEXT CHECK (policy_text IS NULL OR length(policy_text) <= 30000),
  policy_url TEXT CHECK (policy_url IS NULL OR policy_url ~* '^https?://' AND length(policy_url) <= 500),
  updated_by UUID DEFAULT auth.uid(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.form_brand ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS form_brand_read ON public.form_brand;
CREATE POLICY form_brand_read ON public.form_brand FOR SELECT TO authenticated USING (tenant_id IN (SELECT public.user_tenant_ids()));
DROP POLICY IF EXISTS form_brand_add ON public.form_brand;
CREATE POLICY form_brand_add ON public.form_brand FOR INSERT TO authenticated WITH CHECK (public.user_has_permission(tenant_id, 'content.manage'));
DROP POLICY IF EXISTS form_brand_change ON public.form_brand;
CREATE POLICY form_brand_change ON public.form_brand FOR UPDATE TO authenticated USING (public.user_has_permission(tenant_id, 'content.manage')) WITH CHECK (public.user_has_permission(tenant_id, 'content.manage'));
REVOKE ALL ON public.form_brand FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.form_brand TO authenticated;
GRANT ALL ON public.form_brand TO service_role;

CREATE OR REPLACE FUNCTION public.form_find(p_ref JSONB)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f public.forms; v_id UUID; v_tenant UUID; v_count INT := NULL; v_max INT;
BEGIN
  BEGIN v_id := nullif(p_ref ->> 'form_id', '')::uuid; v_tenant := nullif(p_ref ->> 'tenant_id', '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN RETURN NULL; END;
  IF v_id IS NOT NULL THEN SELECT * INTO f FROM public.forms x WHERE x.id = v_id;
  ELSE SELECT * INTO f FROM public.forms x WHERE x.tenant_id = v_tenant AND x.slug = p_ref ->> 'slug' AND x.environment = coalesce(nullif(p_ref ->> 'environment', ''), 'production');
  END IF;
  IF f.id IS NULL THEN RETURN NULL; END IF;
  v_max := CASE WHEN f.settings ->> 'max_submissions' ~ '^\d{1,8}$' THEN (f.settings ->> 'max_submissions')::int END;
  IF v_max > 0 THEN SELECT count(*) INTO v_count FROM (SELECT 1 FROM public.form_submissions s WHERE s.form_id = f.id LIMIT v_max) x; END IF;
  RETURN to_jsonb(f) || jsonb_build_object('tenant_active', EXISTS (SELECT 1 FROM public.tenants t WHERE t.id = f.tenant_id AND t.status = 'active'),
    'full', coalesce(v_max > 0 AND v_count >= v_max, FALSE),
    'brand', (SELECT jsonb_build_object('name', coalesce(nullif(btrim(b.name), ''), t.name), 'policy_text', b.policy_text, 'policy_url', b.policy_url,
        'services', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name) ORDER BY s.name), '[]') FROM public.information_services s
          WHERE s.tenant_id = f.tenant_id AND s.environment = f.environment AND s.status = 'active' AND coalesce(f.settings #> '{consent_box,service_ids}', '[]') ? s.id::text))
      FROM public.tenants t LEFT JOIN public.form_brand b ON b.tenant_id = t.id WHERE t.id = f.tenant_id));
END $$;

-- As in 210, and: several subscriptions, channels without an address are left out, global consent.
CREATE OR REPLACE FUNCTION public.form__consent(f public.forms, p_submission UUID, p_customer UUID, p_consents JSONB, p_who JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c JSONB; ch TEXT; no BOOLEAN; held JSONB := '[]'; s public.information_services; cu public.customers; k TEXT; addr TEXT; sid TEXT; missed BOOLEAN;
  mail_ok BOOLEAN; phone_ok BOOLEAN; same BOOLEAN; t_mail TEXT := public.pref__norm('email', p_who ->> 'email'); t_phone TEXT := public.pref__norm('phone', p_who ->> 'mobile');
BEGIN
  SELECT * INTO cu FROM public.customers WHERE id = p_customer;
  mail_ok := coalesce(t_mail = public.pref__norm('email', cu.email), FALSE);
  phone_ok := coalesce(t_phone = public.pref__norm('phone', cu.mobile), FALSE);
  FOR c IN SELECT * FROM jsonb_array_elements(coalesce(p_consents, '[]')) LOOP
    CONTINUE WHEN c ->> 'given' <> 'true';
    missed := FALSE;
    FOR ch IN SELECT x FROM jsonb_array_elements_text(CASE WHEN jsonb_array_length(coalesce(c -> 'channels', '[]')) > 0 THEN c -> 'channels' ELSE '[null]' END) x LOOP
      same := CASE WHEN ch = 'email' THEN mail_ok WHEN ch IN ('sms', 'whatsapp', 'rcs') THEN phone_ok ELSE mail_ok OR phone_ok END;
      no := ch IS NOT NULL AND c ->> 'purpose' = 'marketing' AND (NOT same OR public.form__opted_out(f.tenant_id, f.environment, p_customer, ch));
      k := CASE WHEN ch IN ('sms', 'whatsapp', 'rcs') OR (ch IS DISTINCT FROM 'email' AND t_mail IS NULL) THEN 'phone' ELSE 'email' END;
      addr := CASE k WHEN 'phone' THEN t_phone ELSE t_mail END;   -- the address that was typed: that is what was agreed to
      -- Nothing was typed for this channel (no phone number, say): there is nothing to allow.
      IF addr IS NULL AND ch IN ('email', 'sms', 'whatsapp', 'rcs') THEN missed := TRUE; CONTINUE; END IF;
      INSERT INTO public.consent_ledger (tenant_id, environment, customer_id, contact_type, contact_masked, contact_hash, channel, action, purpose, source, source_id, consent_version, metadata)
      VALUES (f.tenant_id, f.environment, p_customer, CASE WHEN addr IS NOT NULL THEN k END, public.pref__mask(k, addr), md5(f.tenant_id::text || ':' || addr), ch, 'opt_in',
        CASE WHEN c ->> 'purpose' IN ('marketing', 'transactional') THEN c ->> 'purpose' END, 'form', p_submission::text, (c ->> 'version')::int,
        jsonb_strip_nulls(jsonb_build_object('form_id', f.id, 'form_name', f.name, 'field', c ->> 'field', 'text', left(c ->> 'text', 2000), 'notice_url', c ->> 'notice_url', 'applied', NOT no, 'why_not', CASE WHEN no THEN CASE WHEN same THEN 'opted_out' ELSE 'other_address' END END)));
      IF no THEN held := held || to_jsonb(ch); missed := TRUE;
      ELSIF c ->> 'purpose' = 'marketing' AND ch IN ('email', 'sms', 'whatsapp', 'web_push') THEN
        EXECUTE format('UPDATE public.customers SET %1$I = TRUE WHERE id = $1 AND NOT %1$I', 'consent_' || ch) USING p_customer;
      END IF;
    END LOOP;
    -- "Global consent" lets every channel through, so it needs a yes to every channel, for addresses that are this customer's.
    IF c ->> 'purpose' = 'marketing' AND NOT missed AND c -> 'channels' @> '["email", "sms", "whatsapp", "web_push"]' THEN
      UPDATE public.customers SET global_consent = TRUE WHERE id = p_customer AND NOT global_consent;
    END IF;
    FOR sid IN SELECT DISTINCT x FROM jsonb_array_elements_text(coalesce(c -> 'service_ids', '[]') || CASE WHEN coalesce(c ->> 'service_id', '') <> '' THEN jsonb_build_array(c ->> 'service_id') ELSE '[]' END) x WHERE x ~* '^[0-9a-f-]{36}$' LOOP
      SELECT * INTO s FROM public.information_services x WHERE x.id = sid::uuid AND x.tenant_id = f.tenant_id AND x.environment = f.environment AND x.status = 'active';
      IF FOUND THEN
        same := CASE WHEN s.channel = 'email' THEN mail_ok WHEN s.channel IN ('sms', 'whatsapp', 'rcs') THEN phone_ok ELSE mail_ok OR phone_ok END;
        IF NOT same OR public.form__opted_out(f.tenant_id, f.environment, p_customer, s.channel)
           OR EXISTS (SELECT 1 FROM public.service_subscriptions x WHERE x.service_id = s.id AND x.customer_id = p_customer AND x.status = 'unsubscribed') THEN held := held || to_jsonb(s.name);
        ELSE PERFORM public.sub__subscribe(s, ARRAY[p_customer], 'form'); END IF;
      END IF;
    END LOOP;
  END LOOP;
  RETURN held;
END $$;

-- As in 210, and the step "audience".
CREATE OR REPLACE FUNCTION public.form__run_steps(p_submission UUID, p JSONB, p_state JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  sub public.form_submissions; f public.forms; st TEXT; r JSONB; who UUID; v_lead UUID; aud TEXT;
  done JSONB := coalesce(p_state -> 'done', '[]'); failed JSONB := '{}'; person JSONB := coalesce(p_state -> 'customer', '{}'); own JSONB := p_state -> 'own_row'; held JSONB := coalesce(p_state -> 'held', '[]');
BEGIN
  SELECT * INTO sub FROM public.form_submissions WHERE id = p_submission;
  SELECT * INTO f FROM public.forms WHERE id = sub.form_id;
  IF f.id IS NULL THEN RETURN p_state; END IF;
  who := sub.customer_id;
  FOREACH st IN ARRAY ARRAY['customer', 'own_table', 'consent', 'audience', 'lead', 'event', 'notice'] LOOP
    CONTINUE WHEN done ? st;
    -- What is stored coded is never kept in plain text for a later try: say so, never call it done.
    IF p -> 'sealed' ? st THEN failed := failed || jsonb_build_object(st, 'The answers for this are encrypted, so Marbee cannot repeat it by itself. Please add it by hand.'); CONTINUE; END IF;
    BEGIN
      IF st = 'customer' THEN
        person := public.form__customer(f, p);
        who := (person ->> 'customer_id')::uuid;
        IF who IS NOT NULL THEN
          UPDATE public.form_submissions SET customer_id = who WHERE id = p_submission;
          UPDATE public.leads SET customer_id = who WHERE customer_id IS NULL AND id IN (SELECT a.lead_id FROM public.lead_activities a WHERE a.submission_id = p_submission);
        END IF;
      ELSIF st = 'own_table' THEN own := public.form__own_table(f, p);
      ELSIF st = 'consent' THEN
        IF failed ? 'customer' THEN CONTINUE; END IF;   -- waits for the customer
        IF who IS NOT NULL THEN held := public.form__consent(f, p_submission, who, p -> 'consents', p -> 'customer'); END IF;
      ELSIF st = 'audience' THEN
        IF failed ? 'customer' OR NOT p ? 'customer' THEN CONTINUE; END IF;   -- waits for the customer
        IF who IS NOT NULL AND jsonb_typeof(f.settings #> '{audiences,ids}') = 'array' AND (coalesce(f.settings #>> '{audiences,only_consented}', 'false') <> 'true'
            OR EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(p -> 'consents', '[]')) x WHERE x ->> 'given' = 'true' AND x ->> 'purpose' = 'marketing')) THEN
          FOR aud IN SELECT DISTINCT x FROM jsonb_array_elements_text(f.settings #> '{audiences,ids}') x LIMIT 20 LOOP
            -- Only fixed lists of this workspace. One that was deleted since is left out.
            IF public.journey__fixed_audience(f.tenant_id, f.environment, aud) = 'static' THEN PERFORM public.journey__list_change(aud::uuid, who, TRUE); END IF;
          END LOOP;
        END IF;
      ELSIF st = 'lead' THEN
        IF coalesce(p #>> '{lead,enabled}', 'false') = 'true' THEN
          v_lead := public.lead__from_form(p_submission, who, p -> 'lead', person, held);
        END IF;
      ELSIF st = 'event' THEN
        IF failed ? 'customer' THEN CONTINUE; END IF;
        IF who IS NOT NULL THEN
          INSERT INTO public.events (tenant_id, environment, event_type, customer_id, source, properties)
          VALUES (f.tenant_id, f.environment, 'form_submitted', who, 'form', jsonb_build_object('form_id', f.id, 'form_name', f.name, 'submission_id', p_submission));
        END IF;
      ELSIF st = 'notice' THEN
        -- No personal data in the notice; not more than one per form in ten minutes.
        IF coalesce(f.settings ->> 'notify_on_submission', 'true') <> 'false' AND NOT EXISTS (SELECT 1 FROM public.notifications n
            WHERE n.tenant_id = f.tenant_id AND n.environment = f.environment AND n.action_url = '/content/forms/' || f.id || '?tab=responses' AND n.created_at > now() - interval '10 minutes') THEN
          INSERT INTO public.notifications (tenant_id, environment, title, message, category, action_url, action_label)
          VALUES (f.tenant_id, f.environment, 'New form response', 'New responses on "' || left(f.name, 100) || '"', 'system', '/content/forms/' || f.id || '?tab=responses', 'View responses');
        END IF;
      END IF;
      done := done || to_jsonb(st);
    EXCEPTION WHEN others THEN
      RAISE WARNING 'form step % for %: %', st, p_submission, SQLERRM;
      failed := failed || jsonb_build_object(st, left(SQLERRM, 200));
      IF st = 'customer' THEN who := sub.customer_id; person := '{}'; END IF;
    END;
  END LOOP;
  RETURN jsonb_build_object('customer', person, 'done', done, 'failed', failed, 'held', held, 'at', now()) || CASE WHEN own IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('own_row', own) END;
END $$;

-- Somebody who says no to a channel has not agreed to everything any more.
CREATE OR REPLACE FUNCTION public.consent_ledger_global_off()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE public.customers SET global_consent = FALSE WHERE id = NEW.customer_id AND global_consent;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS consent_ledger_global_off ON public.consent_ledger;
CREATE TRIGGER consent_ledger_global_off AFTER INSERT ON public.consent_ledger FOR EACH ROW
  WHEN (NEW.customer_id IS NOT NULL AND NEW.action = 'opt_out' AND NEW.service_id IS NULL AND NEW.purpose IS DISTINCT FROM 'transactional') EXECUTE FUNCTION public.consent_ledger_global_off();

DO $$ DECLARE r RECORD; BEGIN
  FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('form_find', 'form__consent', 'form__run_steps', 'consent_ledger_global_off') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', r.sig);
  END LOOP;
END $$;
