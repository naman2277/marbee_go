-- 216: a customer added by a form shows which form, the way a chatbot already does ("form:Webinar", "chatbot:Workflow Bot") (D-105).
--
-- 1. form__customer is the function of 210 with one change: the source holds the form's name. Like for a chatbot, it is the name
--    the form had when the customer was added; renaming the form later does not change it.
-- 2. Customers that were added by a form before now get the name of the first form they answered. Only the source changes.
-- 3. An index, so the customer list opens quickly when it is sorted by creation date.
-- Needs: 80, 210. Safe to run again.
-- ROLLBACK: run the form__customer part of 210 again; UPDATE public.customers SET source = 'form' WHERE source LIKE 'form:%';
--           DROP INDEX IF EXISTS public.idx_customers_created;

CREATE OR REPLACE FUNCTION public.form__customer(f public.forms, p JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  who JSONB := p -> 'customer'; ref JSONB; link JSONB; v UUID; k TEXT; t TEXT; val JSONB; cur JSONB;
  vals JSONB := '{}'; fill JSONB := '{}'; differs JSONB := '{}'; mk TEXT := coalesce(p ->> 'match_key', 'email_or_mobile');
  locked CONSTANT TEXT[] := ARRAY['id','tenant_id','environment','created_at','updated_at','deleted_at','status','source','global_consent'];
BEGIN
  IF who IS NULL OR jsonb_typeof(who) <> 'object' THEN RETURN jsonb_build_object('state', 'none'); END IF;
  IF who ? 'mobile' THEN who := who || jsonb_build_object('mobile', public.form__phone(who ->> 'mobile')); END IF;
  ref := jsonb_strip_nulls(jsonb_build_object('email', CASE WHEN mk <> 'mobile' THEN nullif(who ->> 'email', '') END, 'mobile', CASE WHEN mk <> 'email' THEN nullif(who ->> 'mobile', '') END));
  IF ref = '{}' THEN RETURN jsonb_build_object('state', 'none'); END IF;
  -- Two forms at the same moment for the same new person: one customer.
  PERFORM pg_advisory_xact_lock(hashtextextended('form-person:' || f.tenant_id || f.environment || lower(coalesce(ref ->> 'email', regexp_replace(ref ->> 'mobile', '\D', '', 'g'))), 0));

  FOR k IN SELECT jsonb_object_keys(who) LOOP
    CONTINUE WHEN k = ANY (locked) OR k ~ '^(consent_|loyalty_)' OR nullif(who ->> k, '') IS NULL;
    SELECT format_type(a.atttypid, a.atttypmod) INTO t FROM pg_attribute a WHERE a.attrelid = 'public.customers'::regclass AND a.attname = k AND a.attnum > 0 AND NOT a.attisdropped;
    CONTINUE WHEN t IS NULL;
    val := public.form__cast(who ->> k, t);
    IF val IS NOT NULL AND val <> 'null' THEN vals := vals || jsonb_build_object(k, val); END IF;
  END LOOP;

  link := public.identity_link(f.tenant_id, f.environment, ref, NULL, 'form');
  IF link ->> 'reason' = 'ambiguous' THEN RETURN jsonb_build_object('state', 'unclear'); END IF;
  v := (link ->> 'customer_id')::uuid;

  IF v IS NULL THEN
    vals := vals || jsonb_build_object('tenant_id', f.tenant_id, 'environment', f.environment, 'status', 'active');
    IF EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = 'public.customers'::regclass AND a.attname = 'source' AND NOT a.attisdropped) THEN vals := vals || jsonb_build_object('source', 'form:' || f.name); END IF;
    EXECUTE format('INSERT INTO public.customers (%1$s) SELECT %1$s FROM jsonb_populate_record(NULL::public.customers, $1) RETURNING id',
      (SELECT string_agg(quote_ident(x), ', ') FROM jsonb_object_keys(vals) x)) INTO v USING vals;
    RETURN jsonb_build_object('state', 'created', 'customer_id', v);
  END IF;

  SELECT to_jsonb(c) INTO cur FROM public.customers c WHERE c.id = v FOR UPDATE;
  FOR k, val IN SELECT * FROM jsonb_each(vals) LOOP
    IF nullif(cur ->> k, '') IS NULL AND k NOT IN ('email', 'mobile', 'mobile_country_code') THEN fill := fill || jsonb_build_object(k, val);
    ELSIF k = 'mobile' AND public.form__phone(cur ->> k) = val #>> '{}' THEN CONTINUE;
    ELSIF lower(btrim(coalesce(cur ->> k, ''))) <> lower(btrim(val #>> '{}')) THEN IF NOT coalesce(p -> 'coded_keys', '[]') ? k THEN differs := differs || jsonb_build_object(k, val); END IF; END IF;
  END LOOP;
  IF fill <> '{}' THEN
    EXECUTE format('UPDATE public.customers c SET %s FROM jsonb_populate_record(NULL::public.customers, $1) n WHERE c.id = $2',
      (SELECT string_agg(format('%1$I = n.%1$I', x), ', ') FROM jsonb_object_keys(fill) x)) USING fill, v;
  END IF;
  RETURN jsonb_build_object('state', 'known', 'customer_id', v, 'matched_by', link ->> 'matched_by', 'filled', (SELECT coalesce(jsonb_agg(x), '[]') FROM jsonb_object_keys(fill) x), 'differs', differs);
END $$;
REVOKE ALL ON FUNCTION public.form__customer(public.forms, JSONB) FROM PUBLIC, anon, authenticated;

UPDATE public.customers c SET source = 'form:' || x.name
FROM (SELECT DISTINCT ON (s.customer_id) s.customer_id, f.tenant_id, f.environment, f.name FROM public.form_submissions s JOIN public.forms f ON f.id = s.form_id
      WHERE s.customer_id IS NOT NULL ORDER BY s.customer_id, s.created_at, s.id) x
WHERE c.id = x.customer_id AND c.tenant_id = x.tenant_id AND c.environment = x.environment AND c.source = 'form';

CREATE INDEX IF NOT EXISTS idx_customers_created ON public.customers (tenant_id, environment, created_at DESC, id);

-- Check: how many customers each source has.
SELECT coalesce(source, '(none)') AS source, count(*) AS customers FROM public.customers GROUP BY 1 ORDER BY 2 DESC LIMIT 20;
