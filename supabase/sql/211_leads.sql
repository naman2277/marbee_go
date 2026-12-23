-- =============================================================================
-- 211 — Leads: list, board, detail (D-093, D-094). Run after 210.
-- =============================================================================
-- A lead is one person to follow up. One open lead per person: a second form adds to the open lead; after Won or Lost
-- a new response opens a new lead. Stages: new, contacted, qualified, proposal, won, lost.
-- The score (0-100) is a simple open sum; its parts are stored next to it.
-- Read needs customers.read, change needs customers.write. All changes go through the functions here, which write the timeline.
-- Additive and re-runnable. Rollback (loses leads, never responses):
--ROLLBACK DROP FUNCTION IF EXISTS public.lead__from_form(UUID, UUID, JSONB, JSONB, JSONB), public.lead__score(UUID), public.leads__person(UUID, TEXT, JSONB, UUID[], BOOLEAN), public.lead__log(public.leads, TEXT, TEXT, JSONB);
--ROLLBACK DROP FUNCTION IF EXISTS public.leads_page(UUID, TEXT, JSONB, INT, INT), public.leads_summary(UUID, TEXT, JSONB), public.lead_detail(UUID), public.leads_update(UUID[], JSONB), public.lead_note(UUID, TEXT), public.lead_create(UUID, TEXT, JSONB), public.leads_delete(UUID[]), public.lead_apply_detail(UUID, TEXT, BOOLEAN), public.lead_members(UUID);
--ROLLBACK DROP TABLE IF EXISTS public.lead_activities, public.leads;
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.leads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment TEXT NOT NULL DEFAULT 'production',
  customer_id UUID REFERENCES public.customers(id) ON DELETE SET NULL,
  form_id UUID REFERENCES public.forms(id) ON DELETE SET NULL,          -- where it came from first
  source TEXT NOT NULL DEFAULT 'form' CHECK (source IN ('form', 'manual')),
  name TEXT, email TEXT, phone TEXT, company TEXT,
  stage TEXT NOT NULL DEFAULT 'new' CHECK (stage IN ('new', 'contacted', 'qualified', 'proposal', 'won', 'lost')),
  lost_reason TEXT CHECK (length(lost_reason) <= 300),
  owner_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  score INT NOT NULL DEFAULT 0,
  score_parts JSONB NOT NULL DEFAULT '[]'::jsonb,
  responses INT NOT NULL DEFAULT 0,
  marketing_ok BOOLEAN NOT NULL DEFAULT FALSE,
  suggestions JSONB NOT NULL DEFAULT '{}'::jsonb,                       -- answers that differ from the customer's profile
  stage_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_activity_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_leads_list ON public.leads (tenant_id, environment, last_activity_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_leads_stage ON public.leads (tenant_id, environment, stage, last_activity_at DESC);
CREATE INDEX IF NOT EXISTS idx_leads_customer ON public.leads (customer_id) WHERE customer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_leads_email ON public.leads (tenant_id, environment, email) WHERE email IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_leads_phone ON public.leads (tenant_id, environment, phone) WHERE phone IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_leads_owner ON public.leads (tenant_id, environment, owner_id) WHERE owner_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_leads_form ON public.leads (form_id) WHERE form_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.lead_activities (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  lead_id UUID NOT NULL REFERENCES public.leads(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('created', 'response', 'stage', 'owner', 'note', 'profile')),
  body TEXT CHECK (length(body) <= 5000),
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  submission_id UUID REFERENCES public.form_submissions(id) ON DELETE SET NULL,
  actor_id UUID, actor_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_lead_activities_lead ON public.lead_activities (lead_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_lead_activities_submission ON public.lead_activities (submission_id) WHERE submission_id IS NOT NULL;

ALTER TABLE public.leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lead_activities ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS leads_read ON public.leads;
CREATE POLICY leads_read ON public.leads FOR SELECT TO authenticated USING (public.user_has_permission(tenant_id, 'customers.read'));
DROP POLICY IF EXISTS lead_activities_read ON public.lead_activities;
CREATE POLICY lead_activities_read ON public.lead_activities FOR SELECT TO authenticated USING (public.user_has_permission(tenant_id, 'customers.read'));
REVOKE ALL ON public.leads, public.lead_activities FROM anon, authenticated;
GRANT SELECT ON public.leads, public.lead_activities TO authenticated;

-- ---------------------------------------------------------------------------
-- Inside
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.lead__log(l public.leads, p_kind TEXT, p_body TEXT, p_detail JSONB)
RETURNS VOID LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO public.lead_activities (lead_id, tenant_id, environment, kind, body, detail, submission_id, actor_id, actor_name)
  VALUES (l.id, l.tenant_id, l.environment, p_kind, p_body, coalesce(p_detail, '{}') - 'submission_id', (p_detail ->> 'submission_id')::uuid, auth.uid(),
    (SELECT coalesce(nullif(u.raw_user_meta_data ->> 'name', ''), nullif(u.raw_user_meta_data ->> 'full_name', ''), split_part(u.email, '@', 1)) FROM auth.users u WHERE u.id = auth.uid()));
$$;

CREATE OR REPLACE FUNCTION public.lead__score(p_lead UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE l public.leads; parts JSONB; older BOOLEAN;
BEGIN
  SELECT * INTO l FROM public.leads WHERE id = p_lead;
  SELECT EXISTS (SELECT 1 FROM public.customers c WHERE c.id = l.customer_id AND c.created_at < l.created_at - interval '1 minute') INTO older;
  SELECT coalesce(jsonb_agg(jsonb_build_object('label', x.label, 'points', x.points)), '[]') INTO parts FROM (VALUES
    ('Has an email', 20, l.email IS NOT NULL), ('Has a phone number', 20, l.phone IS NOT NULL), ('Gave a company', 10, l.company IS NOT NULL),
    ('Agreed to marketing', 20, l.marketing_ok), ('Sent more than one response', 15, l.responses > 1), ('Was already a customer', 15, older)) x(label, points, yes) WHERE x.yes;
  UPDATE public.leads SET score_parts = parts, score = (SELECT coalesce(sum((x ->> 'points')::int), 0) FROM jsonb_array_elements(parts) x) WHERE id = p_lead;
END $$;

-- Called by form_save. p_lead: name, email, phone, company, marketing_ok.
CREATE OR REPLACE FUNCTION public.lead__from_form(p_submission UUID, p_customer UUID, p_lead JSONB, p_person JSONB, p_held JSONB)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  s public.form_submissions; l public.leads; v_form TEXT; is_new BOOLEAN := FALSE;
  v_email TEXT := lower(nullif(left(btrim(p_lead ->> 'email'), 320), '')); v_phone TEXT := left(public.form__phone(p_lead ->> 'phone'), 40);
BEGIN
  SELECT * INTO s FROM public.form_submissions WHERE id = p_submission;
  SELECT name INTO v_form FROM public.forms WHERE id = s.form_id;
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
      1, coalesce((p_lead ->> 'marketing_ok')::boolean, FALSE), coalesce(p_person -> 'differs', '{}')) RETURNING * INTO l;
    PERFORM public.lead__log(l, 'created', NULL, jsonb_build_object('form', v_form));
  ELSE
    UPDATE public.leads x SET customer_id = coalesce(x.customer_id, p_customer), name = coalesce(x.name, nullif(left(btrim(p_lead ->> 'name'), 200), '')), email = coalesce(x.email, v_email),
      phone = coalesce(x.phone, v_phone), company = coalesce(x.company, nullif(left(btrim(p_lead ->> 'company'), 200), '')), responses = x.responses + 1,
      marketing_ok = x.marketing_ok OR coalesce((p_lead ->> 'marketing_ok')::boolean, FALSE), suggestions = x.suggestions || coalesce(p_person -> 'differs', '{}'),
      last_activity_at = now(), updated_at = now() WHERE x.id = l.id RETURNING * INTO l;
  END IF;
  PERFORM public.lead__log(l, 'response', NULL, jsonb_strip_nulls(jsonb_build_object('form', v_form, 'submission_id', p_submission,
    'differs', nullif(coalesce(p_person -> 'differs', '{}'), '{}'), 'filled', nullif(coalesce(p_person -> 'filled', '[]'), '[]'), 'held', nullif(coalesce(p_held, '[]'), '[]'),
    'unclear', CASE WHEN p_person ->> 'state' = 'unclear' THEN TRUE END)));
  PERFORM public.lead__score(l.id);
  RETURN l.id;
END $$;

-- For person export (p_erase = false: the leads) and erase (true: how many were deleted).
CREATE OR REPLACE FUNCTION public.leads__person(p_tenant_id UUID, p_environment TEXT, p_ref JSONB, p_submissions UUID[], p_erase BOOLEAN)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE ids UUID[]; r JSONB; v_digits TEXT := regexp_replace(coalesce(p_ref ->> 'mobile', ''), '\D', '', 'g');
BEGIN
  SELECT array_agg(l.id) INTO ids FROM public.leads l WHERE l.tenant_id = p_tenant_id AND l.environment = p_environment AND (l.customer_id::text = p_ref ->> 'customer_id' OR l.email = lower(btrim(p_ref ->> 'email'))
    OR (length(v_digits) >= 7 AND regexp_replace(coalesce(l.phone, ''), '\D', '', 'g') = v_digits)
    -- A response found by its answers may sit on a lead of its own; a lead shared with others' responses is not theirs.
    OR (EXISTS (SELECT 1 FROM public.lead_activities a WHERE a.lead_id = l.id AND a.submission_id = ANY (p_submissions))
        AND NOT EXISTS (SELECT 1 FROM public.lead_activities a WHERE a.lead_id = l.id AND a.kind = 'response' AND a.submission_id IS NOT NULL AND a.submission_id <> ALL (coalesce(p_submissions, '{}')))));
  IF p_erase THEN DELETE FROM public.leads WHERE id = ANY (ids); RETURN to_jsonb(coalesce(cardinality(ids), 0)); END IF;
  SELECT coalesce(jsonb_agg((to_jsonb(l) - 'tenant_id' - 'owner_id') || jsonb_build_object('timeline', (SELECT coalesce(jsonb_agg(jsonb_build_object('kind', a.kind, 'text', a.body, 'detail', a.detail, 'at', a.created_at) ORDER BY a.id), '[]')
    FROM public.lead_activities a WHERE a.lead_id = l.id))), '[]') INTO r FROM public.leads l WHERE l.id = ANY (ids);
  RETURN r;
END $$;

-- ---------------------------------------------------------------------------
-- For the app
-- ---------------------------------------------------------------------------
-- p_filter: search, stage (text or list), owner_id ('none' = nobody), form_id, from, to, min_score, sort (recent|newest|score|name)
CREATE OR REPLACE FUNCTION public.leads_page(p_tenant_id UUID, p_environment TEXT, p_filter JSONB DEFAULT '{}', p_limit INT DEFAULT 50, p_offset INT DEFAULT 0)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE w TEXT := 'l.tenant_id = $1 AND l.environment = $2'; o TEXT; n BIGINT; r JSONB; q TEXT;
BEGIN
  IF auth.uid() IS NULL OR NOT public.user_has_permission(p_tenant_id, 'customers.read') THEN RAISE EXCEPTION 'You need permission to view customer data' USING ERRCODE = '42501'; END IF;
  q := nullif(btrim(p_filter ->> 'search'), '');
  IF q IS NOT NULL THEN w := w || ' AND (l.name ILIKE $4 OR l.email ILIKE $4 OR l.phone ILIKE $4 OR l.company ILIKE $4)'; END IF;
  IF jsonb_typeof(p_filter -> 'stage') = 'array' AND p_filter -> 'stage' <> '[]' THEN w := w || ' AND l.stage IN (SELECT jsonb_array_elements_text($3 -> ''stage''))';
  ELSIF nullif(p_filter ->> 'stage', '') IS NOT NULL AND jsonb_typeof(p_filter -> 'stage') = 'string' THEN w := w || ' AND l.stage = $3 ->> ''stage'''; END IF;
  IF p_filter ->> 'owner_id' = 'none' THEN w := w || ' AND l.owner_id IS NULL'; ELSIF nullif(p_filter ->> 'owner_id', '') IS NOT NULL THEN w := w || ' AND l.owner_id = ($3 ->> ''owner_id'')::uuid'; END IF;
  IF nullif(p_filter ->> 'form_id', '') IS NOT NULL THEN w := w || ' AND l.form_id = ($3 ->> ''form_id'')::uuid'; END IF;
  IF nullif(p_filter ->> 'from', '') IS NOT NULL THEN w := w || ' AND l.created_at >= ($3 ->> ''from'')::timestamptz'; END IF;
  IF nullif(p_filter ->> 'to', '') IS NOT NULL THEN w := w || ' AND l.created_at < ($3 ->> ''to'')::timestamptz'; END IF;
  IF nullif(p_filter ->> 'min_score', '') IS NOT NULL THEN w := w || ' AND l.score >= ($3 ->> ''min_score'')::int'; END IF;
  o := CASE p_filter ->> 'sort' WHEN 'newest' THEN 'l.created_at DESC' WHEN 'score' THEN 'l.score DESC, l.last_activity_at DESC' WHEN 'name' THEN 'lower(l.name) NULLS LAST' ELSE 'l.last_activity_at DESC' END || ', l.id DESC';
  q := '%' || replace(replace(replace(coalesce(q, ''), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  EXECUTE 'SELECT count(*) FROM public.leads l WHERE ' || w INTO n USING p_tenant_id, p_environment, p_filter, q;
  EXECUTE format('SELECT coalesce(jsonb_agg(x.j ORDER BY x.rn), ''[]'') FROM (SELECT row_number() OVER (ORDER BY %1$s) AS rn, to_jsonb(l) || jsonb_build_object(''form_name'', (SELECT f.name FROM public.forms f WHERE f.id = l.form_id)) AS j
    FROM public.leads l WHERE %2$s ORDER BY %1$s LIMIT %3$s OFFSET %4$s) x', o, w, least(greatest(p_limit, 1), 1000), greatest(p_offset, 0)) INTO r USING p_tenant_id, p_environment, p_filter, q;
  RETURN jsonb_build_object('total', n, 'rows', r);
END $$;

CREATE OR REPLACE FUNCTION public.leads_summary(p_tenant_id UUID, p_environment TEXT, p_filter JSONB DEFAULT '{}')
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.user_has_permission(p_tenant_id, 'customers.read') THEN RAISE EXCEPTION 'You need permission to view customer data' USING ERRCODE = '42501'; END IF;
  RETURN (SELECT jsonb_build_object('stages', coalesce(jsonb_object_agg(x.stage, x.n), '{}'), 'total', coalesce(sum(x.n), 0), 'last_7_days', coalesce(sum(x.fresh), 0), 'no_owner', coalesce(sum(x.free), 0))
    FROM (SELECT l.stage, count(*) AS n, count(*) FILTER (WHERE l.created_at > now() - interval '7 days') AS fresh, count(*) FILTER (WHERE l.owner_id IS NULL AND l.stage NOT IN ('won', 'lost')) AS free
      FROM public.leads l WHERE l.tenant_id = p_tenant_id AND l.environment = p_environment AND (nullif(p_filter ->> 'form_id', '') IS NULL OR l.form_id = (p_filter ->> 'form_id')::uuid) GROUP BY l.stage) x);
END $$;

CREATE OR REPLACE FUNCTION public.lead_detail(p_id UUID)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE l public.leads;
BEGIN
  SELECT * INTO l FROM public.leads WHERE id = p_id;
  IF l.id IS NULL OR auth.uid() IS NULL OR NOT public.user_has_permission(l.tenant_id, 'customers.read') THEN RETURN NULL; END IF;
  RETURN to_jsonb(l) || jsonb_build_object('form_name', (SELECT f.name FROM public.forms f WHERE f.id = l.form_id),
    'customer', (SELECT jsonb_build_object('id', c.id, 'first_name', c.first_name, 'last_name', c.last_name, 'email', c.email, 'mobile', c.mobile, 'consent_email', c.consent_email, 'consent_sms', c.consent_sms,
        'consent_whatsapp', c.consent_whatsapp, 'consent_web_push', c.consent_web_push) FROM public.customers c WHERE c.id = l.customer_id),
    'activities', (SELECT coalesce(jsonb_agg(to_jsonb(a) - 'tenant_id' ORDER BY a.created_at DESC, a.id DESC), '[]') FROM (SELECT * FROM public.lead_activities x WHERE x.lead_id = l.id ORDER BY x.created_at DESC, x.id DESC LIMIT 200) a),
    'answers', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'form_id', s.form_id, 'form_name', f.name, 'fields', f.fields, 'encryption', f.settings -> 'encryption', 'data', s.data, 'consents', s.consents, 'meta', s.meta, 'at', s.created_at,
        'files', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', k.id, 'field', k.field_name, 'name', k.file_name, 'size', k.size_bytes, 'path', k.path)), '[]') FROM public.form_files k WHERE k.submission_id = s.id)) ORDER BY s.created_at DESC), '[]')
      FROM (SELECT DISTINCT submission_id FROM public.lead_activities x WHERE x.lead_id = l.id AND x.submission_id IS NOT NULL ORDER BY submission_id LIMIT 50) i
      JOIN public.form_submissions s ON s.id = i.submission_id JOIN public.forms f ON f.id = s.form_id));
END $$;

-- People who can own a lead in this workspace.
CREATE OR REPLACE FUNCTION public.lead_members(p_tenant_id UUID)
RETURNS TABLE (user_id UUID, name TEXT) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.user_has_permission(p_tenant_id, 'customers.read') THEN RAISE EXCEPTION 'You need permission to view customer data' USING ERRCODE = '42501'; END IF;
  RETURN QUERY SELECT u.id, coalesce(nullif(u.raw_user_meta_data ->> 'name', ''), nullif(u.raw_user_meta_data ->> 'full_name', ''), split_part(u.email, '@', 1))::text
    FROM public.tenant_users t JOIN auth.users u ON u.id = t.user_id WHERE t.tenant_id = p_tenant_id AND t.status = 'active' ORDER BY 2;
END $$;

-- p_patch: stage, lost_reason, owner_id ('' = nobody), name, email, phone, company. Only what is in the patch changes.
CREATE OR REPLACE FUNCTION public.leads_update(p_ids UUID[], p_patch JSONB)
RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE l public.leads; n INT := 0; v_owner UUID; v_stage TEXT := p_patch ->> 'stage'; v_name TEXT;
BEGIN
  IF cardinality(p_ids) > 1000 THEN RAISE EXCEPTION 'At most 1,000 leads at once' USING ERRCODE = '22023'; END IF;
  IF v_stage IS NOT NULL AND v_stage NOT IN ('new', 'contacted', 'qualified', 'proposal', 'won', 'lost') THEN RAISE EXCEPTION 'Unknown stage' USING ERRCODE = '22023'; END IF;
  IF nullif(btrim(p_patch ->> 'email'), '') IS NOT NULL AND btrim(p_patch ->> 'email') !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' THEN RAISE EXCEPTION 'This is not an email address' USING ERRCODE = '22023'; END IF;
  FOR l IN SELECT * FROM public.leads WHERE id = ANY (p_ids) ORDER BY id FOR UPDATE LOOP
    IF auth.uid() IS NULL OR NOT public.user_has_permission(l.tenant_id, 'customers.write') THEN RAISE EXCEPTION 'You need permission to change customer data' USING ERRCODE = '42501'; END IF;
    IF p_patch ? 'owner_id' THEN
      v_owner := nullif(p_patch ->> 'owner_id', '')::uuid;
      IF v_owner IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.tenant_users t WHERE t.tenant_id = l.tenant_id AND t.user_id = v_owner AND t.status = 'active') THEN RAISE EXCEPTION 'This person is not in the workspace' USING ERRCODE = '22023'; END IF;
      IF v_owner IS DISTINCT FROM l.owner_id THEN
        SELECT m.name INTO v_name FROM public.lead_members(l.tenant_id) m WHERE m.user_id = v_owner;
        PERFORM public.lead__log(l, 'owner', NULL, jsonb_build_object('to', v_name));
        IF v_owner IS NOT NULL AND v_owner <> auth.uid() THEN
          INSERT INTO public.notifications (tenant_id, environment, title, message, category, action_url, action_label, recipient_user_id)
          VALUES (l.tenant_id, l.environment, 'A lead is yours now', 'You are the owner of a lead', 'system', '/leads/' || l.id, 'Open lead', v_owner);
        END IF;
      END IF;
    ELSE v_owner := l.owner_id; END IF;
    -- One open lead per person, also when an old one is opened again.
    IF l.stage IN ('won', 'lost') AND v_stage NOT IN ('won', 'lost') AND EXISTS (SELECT 1 FROM public.leads x WHERE x.tenant_id = l.tenant_id AND x.environment = l.environment AND x.id <> l.id AND x.stage NOT IN ('won', 'lost')
        AND (x.customer_id = l.customer_id OR x.email = l.email OR (l.email IS NULL AND x.phone = l.phone))) THEN
      RAISE EXCEPTION 'This person already has an open lead. Please work on that one' USING ERRCODE = '23505'; END IF;
    IF v_stage IS NOT NULL AND v_stage <> l.stage THEN PERFORM public.lead__log(l, 'stage', CASE WHEN v_stage = 'lost' THEN left(p_patch ->> 'lost_reason', 300) END, jsonb_build_object('from', l.stage, 'to', v_stage)); END IF;
    UPDATE public.leads x SET owner_id = v_owner, stage = coalesce(v_stage, x.stage), stage_at = CASE WHEN v_stage IS NOT NULL AND v_stage <> x.stage THEN now() ELSE x.stage_at END,
      lost_reason = CASE WHEN coalesce(v_stage, x.stage) <> 'lost' THEN NULL WHEN p_patch ? 'lost_reason' THEN nullif(left(btrim(p_patch ->> 'lost_reason'), 300), '') ELSE x.lost_reason END,
      name = CASE WHEN p_patch ? 'name' THEN nullif(left(btrim(p_patch ->> 'name'), 200), '') ELSE x.name END,
      email = CASE WHEN p_patch ? 'email' THEN lower(nullif(left(btrim(p_patch ->> 'email'), 320), '')) ELSE x.email END,
      phone = CASE WHEN p_patch ? 'phone' THEN left(public.form__phone(p_patch ->> 'phone'), 40) ELSE x.phone END,
      company = CASE WHEN p_patch ? 'company' THEN nullif(left(btrim(p_patch ->> 'company'), 200), '') ELSE x.company END,
      last_activity_at = now(), updated_at = now() WHERE x.id = l.id;
    PERFORM public.lead__score(l.id);
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;

CREATE OR REPLACE FUNCTION public.lead_note(p_id UUID, p_text TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE l public.leads;
BEGIN
  SELECT * INTO l FROM public.leads WHERE id = p_id;
  IF l.id IS NULL OR auth.uid() IS NULL OR NOT public.user_has_permission(l.tenant_id, 'customers.write') THEN RAISE EXCEPTION 'You need permission to change customer data' USING ERRCODE = '42501'; END IF;
  IF length(btrim(coalesce(p_text, ''))) NOT BETWEEN 1 AND 5000 THEN RAISE EXCEPTION 'Write a note of 1 to 5,000 characters' USING ERRCODE = '22023'; END IF;
  PERFORM public.lead__log(l, 'note', btrim(p_text), '{}');
  UPDATE public.leads SET last_activity_at = now(), updated_at = now() WHERE id = p_id;
END $$;

CREATE OR REPLACE FUNCTION public.lead_create(p_tenant_id UUID, p_environment TEXT, p JSONB)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE l public.leads; v_email TEXT := lower(nullif(left(btrim(p ->> 'email'), 320), '')); v_phone TEXT := left(public.form__phone(p ->> 'phone'), 40); who UUID; ids UUID[];
BEGIN
  IF auth.uid() IS NULL OR NOT public.user_has_permission(p_tenant_id, 'customers.write') THEN RAISE EXCEPTION 'You need permission to change customer data' USING ERRCODE = '42501'; END IF;
  IF p_environment NOT IN ('production', 'staging', 'development') THEN RAISE EXCEPTION 'Unknown environment' USING ERRCODE = '22023'; END IF;
  IF coalesce(nullif(btrim(p ->> 'name'), ''), v_email, v_phone) IS NULL THEN RAISE EXCEPTION 'Give a name, an email or a phone number' USING ERRCODE = '22023'; END IF;
  IF v_email IS NOT NULL AND v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' THEN RAISE EXCEPTION 'This is not an email address' USING ERRCODE = '22023'; END IF;
  -- Linked only when exactly one customer has this email.
  SELECT array_agg(c.id) INTO ids FROM public.customers c WHERE c.tenant_id = p_tenant_id AND c.environment = p_environment AND c.deleted_at IS NULL AND c.email = v_email;
  IF cardinality(ids) = 1 THEN who := ids[1]; END IF;
  IF EXISTS (SELECT 1 FROM public.leads x WHERE x.tenant_id = p_tenant_id AND x.environment = p_environment AND x.stage NOT IN ('won', 'lost') AND x.email = v_email) THEN RAISE EXCEPTION 'There is already an open lead with this email' USING ERRCODE = '23505'; END IF;
  INSERT INTO public.leads (tenant_id, environment, customer_id, source, name, email, phone, company, owner_id)
  VALUES (p_tenant_id, p_environment, who, 'manual', nullif(left(btrim(p ->> 'name'), 200), ''), v_email, v_phone, nullif(left(btrim(p ->> 'company'), 200), ''), auth.uid()) RETURNING * INTO l;
  PERFORM public.lead__log(l, 'created', NULL, '{}');
  PERFORM public.lead__score(l.id);
  RETURN l.id;
END $$;

CREATE OR REPLACE FUNCTION public.leads_delete(p_ids UUID[])
RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n INT;
BEGIN
  IF auth.uid() IS NULL OR EXISTS (SELECT 1 FROM (SELECT DISTINCT tenant_id FROM public.leads WHERE id = ANY (p_ids)) t WHERE NOT public.user_has_permission(t.tenant_id, 'customers.write')) THEN
    RAISE EXCEPTION 'You need permission to change customer data' USING ERRCODE = '42501'; END IF;
  DELETE FROM public.leads WHERE id = ANY (p_ids[1:1000]);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- A person decides that an answer which differs from the profile is right. p_use = FALSE keeps the profile as it is.
CREATE OR REPLACE FUNCTION public.lead_apply_detail(p_id UUID, p_field TEXT, p_use BOOLEAN DEFAULT TRUE)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE l public.leads; val JSONB;
BEGIN
  SELECT * INTO l FROM public.leads WHERE id = p_id FOR UPDATE;
  IF l.id IS NULL OR auth.uid() IS NULL OR NOT public.user_has_permission(l.tenant_id, 'customers.write') THEN RAISE EXCEPTION 'You need permission to change customer data' USING ERRCODE = '42501'; END IF;
  val := l.suggestions -> p_field;
  IF val IS NULL THEN RETURN; END IF;
  IF p_use THEN
    IF p_field IN ('id', 'tenant_id', 'environment', 'status', 'source', 'global_consent') OR p_field ~ '^(consent_|loyalty_)' OR l.customer_id IS NULL THEN RAISE EXCEPTION 'This detail cannot be changed here' USING ERRCODE = '22023'; END IF;
    BEGIN
      EXECUTE format('UPDATE public.customers c SET %1$I = n.%1$I FROM jsonb_populate_record(NULL::public.customers, $1) n WHERE c.id = $2 AND c.tenant_id = $3', p_field) USING jsonb_build_object(p_field, val), l.customer_id, l.tenant_id;
    EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'Another customer already has this %', p_field USING ERRCODE = '23505'; END;
  END IF;
  UPDATE public.leads SET suggestions = suggestions - p_field, updated_at = now() WHERE id = p_id;
  PERFORM public.lead__log(l, 'profile', NULL, jsonb_build_object('field', p_field, 'used', p_use));
END $$;

DO $$ DECLARE r RECORD; BEGIN
  FOR r IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN
    ('lead__log','lead__score','lead__from_form','leads__person','leads_page','leads_summary','lead_detail','lead_members','leads_update','lead_note','lead_create','leads_delete','lead_apply_detail') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %s', r.sig, CASE WHEN r.proname ~ '__' THEN 'service_role' ELSE 'authenticated' END);
  END LOOP;
END $$;
