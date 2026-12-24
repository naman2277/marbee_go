-- =============================================================================
-- 214 — Forms: findings of the acceptance test (D-099). Run after 210, 211 and 213. Needs 91 (tenant_is_active).
-- =============================================================================
--  form_find              forms of a trial workspace work; only a suspended workspace is closed
--  form__opted_out        a yes to order messages no longer cancels a no to advertising
--  lead__from_form        "Agreed to marketing" only when the permission was really switched on
--  form_file_add          unsent files: a limit in megabytes per visitor address and per form, and no address takes all of it
--  form__forget           deleting a response also deletes its "form_submitted" event
--  form_attempt           typing mistakes and the first half of the human check do not use up the limit of an office
-- Re-runnable, changes no stored answers. Run it again if 210, 211 or 213 is ever run again (they hold older versions).
-- Rollback: run 210, 211 and 213 again (then 212, if it had run), then these lines:
--ROLLBACK DROP FUNCTION IF EXISTS public.lead__marketing(UUID, UUID);
--ROLLBACK DROP INDEX IF EXISTS public.idx_form_files_net; DROP INDEX IF EXISTS public.idx_data_job_runs_form; DROP INDEX IF EXISTS public.idx_events_form_response;
-- =============================================================================

DO $$ BEGIN
  IF to_regprocedure('public.form_save(jsonb)') IS NULL OR to_regprocedure('public.lead__from_form(uuid,uuid,jsonb,jsonb,jsonb)') IS NULL OR to_regclass('public.form_brand') IS NULL OR to_regprocedure('public.tenant_is_active(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Please run 91, 210, 211 and 213 first';
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_form_files_net ON public.form_files (ip, created_at) WHERE submission_id IS NULL;
-- Deleting a response looks for its copies by its id, inside JSON.
CREATE INDEX IF NOT EXISTS idx_data_job_runs_form ON public.data_job_runs ((trigger_payload ->> 'submission_id')) WHERE trigger_source = 'form';
CREATE INDEX IF NOT EXISTS idx_events_form_response ON public.events ((properties ->> 'submission_id')) WHERE event_type = 'form_submitted';

-- As in 213, and: trial workspaces too.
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
  RETURN to_jsonb(f) || jsonb_build_object('tenant_active', public.tenant_is_active(f.tenant_id),
    'full', coalesce(v_max > 0 AND v_count >= v_max, FALSE),
    'brand', (SELECT jsonb_build_object('name', coalesce(nullif(btrim(b.name), ''), t.name), 'policy_text', b.policy_text, 'policy_url', b.policy_url,
        'services', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name) ORDER BY s.name), '[]') FROM public.information_services s
          WHERE s.tenant_id = f.tenant_id AND s.environment = f.environment AND s.status = 'active' AND coalesce(f.settings #> '{consent_box,service_ids}', '[]') ? s.id::text))
      FROM public.tenants t LEFT JOIN public.form_brand b ON b.tenant_id = t.id WHERE t.id = f.tenant_id));
END $$;

-- As in 210, and: a yes to order messages does not count here.
CREATE OR REPLACE FUNCTION public.form__opted_out(p_tenant UUID, p_env TEXT, p_customer UUID, p_channel TEXT)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.customers c JOIN public.suppressions s ON s.tenant_id = p_tenant AND s.environment = p_env
      AND s.channel IN (p_channel, '*') AND (s.expires_at IS NULL OR s.expires_at > now())
      AND ((s.address_type = 'email' AND s.address_norm = public.pref__norm('email', c.email)) OR (s.address_type = 'phone' AND s.address_norm = public.pref__norm('phone', c.mobile)))
      WHERE c.id = p_customer)
    OR EXISTS (SELECT 1 FROM public.exclusions x WHERE x.tenant_id = p_tenant AND x.environment = p_env AND x.customer_id = p_customer
      AND (x.channel IS NULL OR x.channel = p_channel) AND x.source IN ('regulatory', 'unsubscribe') AND (x.end_date IS NULL OR x.end_date >= current_date))
    OR coalesce((SELECT l.action IN ('opt_out', 'unsubscribe') FROM public.consent_ledger l WHERE l.customer_id = p_customer AND l.tenant_id = p_tenant
      AND l.environment = p_env AND l.channel IN (p_channel, '*') AND l.metadata ->> 'applied' IS DISTINCT FROM 'false'
      AND NOT (l.purpose IS NOT DISTINCT FROM 'transactional' AND l.action NOT IN ('opt_out', 'unsubscribe'))   -- a yes to order messages is no yes to advertising
      ORDER BY l.created_at DESC, l.id LIMIT 1), FALSE);
$$;

-- Did this response really switch on a marketing permission of this customer?
CREATE OR REPLACE FUNCTION public.lead__marketing(p_submission UUID, p_customer UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.consent_ledger l WHERE l.customer_id = p_customer AND l.source = 'form' AND l.source_id = p_submission::text
    AND l.action = 'opt_in' AND l.purpose = 'marketing' AND l.metadata ->> 'applied' = 'true');
$$;

-- As in 211, and: v_ok.
CREATE OR REPLACE FUNCTION public.lead__from_form(p_submission UUID, p_customer UUID, p_lead JSONB, p_person JSONB, p_held JSONB)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  s public.form_submissions; l public.leads; v_form TEXT; is_new BOOLEAN := FALSE; v_ok BOOLEAN;
  v_email TEXT := lower(nullif(left(btrim(p_lead ->> 'email'), 320), '')); v_phone TEXT := left(public.form__phone(p_lead ->> 'phone'), 40);
BEGIN
  SELECT * INTO s FROM public.form_submissions WHERE id = p_submission;
  SELECT name INTO v_form FROM public.forms WHERE id = s.form_id;
  -- Agreed means: it was switched on. A permission that was held back (said no before, somebody else's address) does not count.
  -- Without a customer nothing could hold it back; when the customer is not clear, or not saved yet, wait.
  v_ok := coalesce((p_lead ->> 'marketing_ok')::boolean, FALSE) AND CASE WHEN p_customer IS NOT NULL THEN public.lead__marketing(p_submission, p_customer) ELSE coalesce(p_person ->> 'state' = 'none', FALSE) END;
  PERFORM pg_advisory_xact_lock(hashtextextended('lead:' || s.tenant_id || s.environment || coalesce(p_customer::text, v_email, v_phone, p_submission::text), 0));
  IF coalesce(p_customer::text, v_email, v_phone) IS NOT NULL THEN
    SELECT * INTO l FROM public.leads x WHERE x.tenant_id = s.tenant_id AND x.environment = s.environment AND x.stage NOT IN ('won', 'lost')
      AND (x.customer_id = p_customer OR (x.email = v_email AND (x.customer_id IS NULL OR p_customer IS NULL)) OR (v_email IS NULL AND x.phone = v_phone AND (x.customer_id IS NULL OR p_customer IS NULL)))
    ORDER BY (x.customer_id = p_customer) DESC NULLS LAST, x.created_at LIMIT 1 FOR UPDATE;
  END IF;
  IF l.id IS NULL THEN
    is_new := TRUE;
    INSERT INTO public.leads (tenant_id, environment, customer_id, form_id, name, email, phone, company, responses, marketing_ok, suggestions)
    VALUES (s.tenant_id, s.environment, p_customer, s.form_id, nullif(left(btrim(p_lead ->> 'name'), 200), ''), v_email, v_phone, nullif(left(btrim(p_lead ->> 'company'), 200), ''),
      1, v_ok, coalesce(p_person -> 'differs', '{}')) RETURNING * INTO l;
    PERFORM public.lead__log(l, 'created', NULL, jsonb_build_object('form', v_form));
  ELSE
    UPDATE public.leads x SET customer_id = coalesce(x.customer_id, p_customer), name = coalesce(x.name, nullif(left(btrim(p_lead ->> 'name'), 200), '')), email = coalesce(x.email, v_email),
      phone = coalesce(x.phone, v_phone), company = coalesce(x.company, nullif(left(btrim(p_lead ->> 'company'), 200), '')), responses = x.responses + 1,
      marketing_ok = x.marketing_ok OR v_ok, suggestions = x.suggestions || coalesce(p_person -> 'differs', '{}'),
      last_activity_at = now(), updated_at = now() WHERE x.id = l.id RETURNING * INTO l;
  END IF;
  PERFORM public.lead__log(l, 'response', NULL, jsonb_strip_nulls(jsonb_build_object('form', v_form, 'submission_id', p_submission,
    'differs', nullif(coalesce(p_person -> 'differs', '{}'), '{}'), 'filled', nullif(coalesce(p_person -> 'filled', '[]'), '[]'), 'held', nullif(coalesce(p_held, '[]'), '[]'),
    'unclear', CASE WHEN p_person ->> 'state' = 'unclear' THEN TRUE END)));
  PERFORM public.lead__score(l.id);
  RETURN l.id;
END $$;

-- As in 213, and: a lead that was made before the consent step worked.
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
        -- A second try: the lead was made before it was known whether the permission counts.
        IF who IS NOT NULL AND done ? 'lead' AND public.lead__marketing(p_submission, who) THEN
          FOR v_lead IN UPDATE public.leads l SET marketing_ok = TRUE, updated_at = now() WHERE NOT l.marketing_ok AND l.id IN (SELECT a.lead_id FROM public.lead_activities a WHERE a.submission_id = p_submission) RETURNING l.id LOOP
            PERFORM public.lead__score(v_lead);
          END LOOP;
        END IF;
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

-- As in 210, and: the event.
CREATE OR REPLACE FUNCTION public.form__forget(p_ids UUID[])
RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n INT; v_forms UUID[]; v_events UUID[];
BEGIN
  SELECT array_agg(DISTINCT form_id) INTO v_forms FROM public.form_submissions WHERE id = ANY (p_ids);
  IF v_forms IS NULL THEN RETURN 0; END IF;
  -- The event "form_submitted" on the customer names the form and this response: it goes as well.
  WITH gone AS (DELETE FROM public.events e USING public.form_submissions s WHERE s.id = ANY (p_ids) AND e.event_type = 'form_submitted' AND e.properties ->> 'submission_id' = s.id::text
      AND e.tenant_id = s.tenant_id AND e.environment = s.environment AND e.source = 'form' RETURNING e.id) SELECT coalesce(array_agg(id), '{}') INTO v_events FROM gone;
  IF to_regclass('public.journey_event_inbox') IS NOT NULL THEN DELETE FROM public.journey_event_inbox WHERE event_id = ANY (p_ids || v_events); END IF;
  UPDATE public.data_job_runs r SET trigger_payload = r.trigger_payload - 'data' || '{"data":{}}'
  WHERE r.trigger_source = 'form' AND r.trigger_payload ->> 'submission_id' = ANY (p_ids::text[]) AND r.tenant_id IN (SELECT f.tenant_id FROM public.forms f WHERE f.id = ANY (v_forms));
  IF to_regclass('public.lead_activities') IS NOT NULL THEN
    -- Answers that were copied to a lead: the ones still offered there, and the ones in its history.
    UPDATE public.leads l SET suggestions = l.suggestions - ARRAY(SELECT d.key FROM public.lead_activities a, jsonb_each(a.detail -> 'differs') d
        WHERE a.lead_id = l.id AND a.submission_id = ANY (p_ids) AND l.suggestions -> d.key = d.value)
      WHERE l.id IN (SELECT a.lead_id FROM public.lead_activities a WHERE a.submission_id = ANY (p_ids) AND a.detail ? 'differs');
    UPDATE public.lead_activities SET detail = detail - 'differs' WHERE submission_id = ANY (p_ids) AND detail ? 'differs';
  END IF;
  DELETE FROM public.form_submissions WHERE id = ANY (p_ids);   -- files go to the trash list, retries go too
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- Counts this try and says which limit it broke. One visitor's tries wait for each other, so the count is exact.
-- Many people can share one address (office, college, mobile network). So the limit counts responses and wrong human checks;
-- mistakes in answers and the first half of a human check only count towards five times that number.
CREATE OR REPLACE FUNCTION public.form_attempt(p_form_id UUID, p_ip TEXT, p_minute INT, p_hour INT, p_day INT, p_form_minute INT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_id UUID; m INT; h INT; d INT; am INT; ah INT; ad INT; v_all INT; v_limit TEXT;
  harmless CONSTANT TEXT[] := ARRAY['answers', 'session', 'too_fast', 'sign_in', 'captcha_needed', 'captcha_expired', 'captcha_setup', 'captcha_down', 'consent_changed', 'files'];
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('form-attempt:' || p_form_id || ':' || p_ip, 0));
  IF NOT EXISTS (SELECT 1 FROM public.forms WHERE id = p_form_id) THEN RETURN jsonb_build_object('limited', 'missing'); END IF;
  SELECT 1 + count(*) FILTER (WHERE x.real AND x.at > now() - interval '1 minute'), 1 + count(*) FILTER (WHERE x.real AND x.at > now() - interval '1 hour'), 1 + count(*) FILTER (WHERE x.real),
         1 + count(*) FILTER (WHERE x.at > now() - interval '1 minute'), 1 + count(*) FILTER (WHERE x.at > now() - interval '1 hour'), 1 + count(*)
    INTO m, h, d, am, ah, ad
    FROM (SELECT a.created_at AS at, coalesce(a.result, '') <> ALL (harmless) AS real FROM public.form_submission_attempts a
      WHERE a.form_id = p_form_id AND a.ip = left(p_ip, 80) AND a.created_at > now() - interval '1 day' AND a.result IS DISTINCT FROM 'limit') x;
  -- No trusted address: everybody would share one counter, so only the form's own limit counts.
  IF p_ip <> 'unknown' THEN
    v_limit := CASE WHEN p_minute > 0 AND (m > p_minute OR am > p_minute * 5) THEN 'minute' WHEN p_hour > 0 AND (h > p_hour OR ah > p_hour * 5) THEN 'hour' WHEN p_day > 0 AND (d > p_day OR ad > p_day * 5) THEN 'day' END;
  END IF;
  IF v_limit IS NULL AND p_form_minute > 0 THEN
    -- Only tries that got somewhere: junk from one place must not close the form for everybody.
    SELECT count(*) INTO v_all FROM (SELECT 1 FROM public.form_submission_attempts a WHERE a.form_id = p_form_id AND a.created_at > now() - interval '1 minute'
      AND coalesce(a.result, '') <> ALL (harmless || ARRAY['limit', 'robot', 'origin', 'blocked']) LIMIT p_form_minute) x;
    IF v_all >= p_form_minute THEN v_limit := 'form'; END IF;
  END IF;
  -- Refused tries: one line a minute per visitor is enough for the report, so a flood does not fill the table.
  IF v_limit IS NULL OR NOT EXISTS (SELECT 1 FROM public.form_submission_attempts a WHERE a.form_id = p_form_id AND a.ip = left(p_ip, 80) AND a.result = 'limit' AND a.created_at > now() - interval '1 minute') THEN
    INSERT INTO public.form_submission_attempts (form_id, tenant_id, environment, ip, fingerprint, result)
    SELECT f.id, f.tenant_id, f.environment, left(p_ip, 80), '', CASE WHEN v_limit IS NOT NULL THEN 'limit' END FROM public.forms f WHERE f.id = p_form_id RETURNING id INTO v_id;
  END IF;
  RETURN jsonb_build_object('id', v_id, 'limited', v_limit, 'hour', ah);
END $$;

-- Called before the file is stored. NULL: too many files that were never sent. Files of sent forms do not count; unsent ones
-- are deleted after a day. Per opened form 40 files an hour; per address 60 files an hour on one form and 200 MB a day on all;
-- per form 1,000 files an hour and 1 GB a day. The second half of that gigabyte is shared out: at most 20 MB for each address,
-- so a few greedy ones cannot close the form for everybody.
CREATE OR REPLACE FUNCTION public.form_file_add(p JSONB)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  MB CONSTANT BIGINT := 1048576; f public.forms; v_ip TEXT := coalesce(nullif(p ->> 'ip', ''), 'unknown'); v_size BIGINT := (p ->> 'size_bytes')::bigint; v_id UUID;
  all_hour INT; all_bytes BIGINT; mine INT; net_hour INT; net_here BIGINT; net_bytes BIGINT;
BEGIN
  SELECT * INTO f FROM public.forms WHERE id = (p ->> 'form_id')::uuid;
  IF f.id IS NULL OR v_size IS NULL OR v_size < 0 THEN RETURN NULL; END IF;
  -- Many files at the same moment are counted one after the other. Always in this order, so nobody waits in a circle.
  PERFORM pg_advisory_xact_lock(hashtextextended('form-files-net:' || v_ip, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('form-files:' || f.id, 0));
  SELECT count(*) FILTER (WHERE x.fresh), coalesce(sum(x.size_bytes), 0), count(*) FILTER (WHERE x.fresh AND x.token_key = p ->> 'token_key'),
         count(*) FILTER (WHERE x.fresh AND x.ip = v_ip), coalesce(sum(x.size_bytes) FILTER (WHERE x.ip = v_ip), 0)
    INTO all_hour, all_bytes, mine, net_hour, net_here
    FROM (SELECT k.size_bytes, k.token_key, k.ip, k.created_at > now() - interval '1 hour' AS fresh FROM public.form_files k WHERE k.form_id = f.id AND k.submission_id IS NULL AND k.created_at > now() - interval '1 day') x;
  IF mine >= 40 OR all_hour >= 1000 OR all_bytes + v_size > 1024 * MB THEN RETURN NULL; END IF;
  IF v_ip = 'unknown' THEN   -- everybody without a known address shares the first half
    IF all_bytes + v_size > 512 * MB THEN RETURN NULL; END IF;
  ELSE
    SELECT coalesce(sum(k.size_bytes), 0) INTO net_bytes FROM public.form_files k WHERE k.ip = v_ip AND k.submission_id IS NULL AND k.created_at > now() - interval '1 day';
    IF net_hour >= 60 OR net_bytes + v_size > 200 * MB OR (all_bytes + v_size > 512 * MB AND net_here + v_size > 20 * MB) THEN RETURN NULL; END IF;
  END IF;
  INSERT INTO public.form_files (id, tenant_id, environment, form_id, field_name, file_name, mime, size_bytes, path, token_key, ip)
  VALUES ((p ->> 'id')::uuid, f.tenant_id, f.environment, f.id, p ->> 'field_name', left(p ->> 'file_name', 200), p ->> 'mime', v_size::int, p ->> 'path', p ->> 'token_key', v_ip) RETURNING id INTO v_id;
  RETURN v_id;
END $$;

DO $$ DECLARE r RECORD; BEGIN
  FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
      AND p.proname IN ('form_find', 'form__opted_out', 'lead__marketing', 'lead__from_form', 'form__run_steps', 'form__forget', 'form_attempt', 'form_file_add') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', r.sig);
  END LOOP;
END $$;
