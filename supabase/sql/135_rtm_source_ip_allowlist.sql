-- =============================================================================
-- MARBEE — 135 · RTM engine: per-source IP allowlist (D-045 addendum, spec docs/cpo/specs/2026-12-rtm-engine.md §5.3.1)
--
-- Defence in depth on top of the API key — never instead of it. Each source may list the IP addresses / ranges
-- (CIDR, IPv4 + IPv6) allowed to call the ingestion API with its keys.
--   * Empty list = not restricted (any IP). With entries, every other IP — and a missing/unknown IP — gets
--     403 IP_NOT_ALLOWED (fail closed).
--   * The edge function checks a ≤ 45 s in-memory copy BEFORE reading the body (rtm_source_gate); the database
--     checks again, uncached, before accepting (rtm_ingest_event_ip). So a removed IP stops at once, an added IP
--     works within a minute.
--   * Rejections are aggregated per source / hour / IP (≤ 20 distinct IPs per hour, the rest counted as '*'),
--     so a flood cannot fill the database.
--   * The caller's IP is stored on each event (rtm_events.client_ip) — it is personal data: lists show it masked,
--     only members with "Manage API keys" see full addresses (to add them), and it is cleared after 30 days.
--   * Only "Manage API keys" (workspace admins) can change a list; every change is audited with before/after.
--
-- Additive + re-runnable. Run after 130–134.
-- Rollback:
--   SELECT cron.unschedule('marbee_rtm_ip_housekeeping');
--   ALTER TABLE public.rtm_events DROP COLUMN IF EXISTS client_ip;   -- first: its default uses _rtm_ctx_ip()
--   DROP FUNCTION IF EXISTS public.rtm_ingest_event_ip(TEXT, JSONB, JSONB, TEXT), public.rtm_source_gate(TEXT),
--     public.rtm_ip_rejections_record(UUID, JSONB), public.rtm_source_network(UUID, UUID),
--     public.rtm_source_ip_rules_save(UUID, UUID, JSONB, BOOLEAN), public.rtm_ip_rejection_summary(UUID, TEXT),
--     public.rtm_ip_housekeeping(), public._rtm_ip_reject(UUID, TEXT, UUID, INET, TEXT, INT),
--     public._rtm_norm_ip(TEXT), public._rtm_mask_ip(INET), public._rtm_ctx_ip();
--   DROP TABLE IF EXISTS public.rtm_ip_rejections, public.rtm_source_ip_rules;
-- =============================================================================

-- ---- 1. Storage -------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.rtm_source_ip_rules (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment TEXT NOT NULL DEFAULT 'production',                -- copied from the source
  source_id  UUID NOT NULL REFERENCES public.rtm_sources(id) ON DELETE CASCADE,
  cidr       CIDR NOT NULL CHECK (masklen(cidr) > 0),          -- never 0.0.0.0/0 or ::/0
  label      TEXT CHECK (label IS NULL OR length(label) <= 80),
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (source_id, cidr)
);
ALTER TABLE public.rtm_source_ip_rules ADD COLUMN IF NOT EXISTS environment TEXT NOT NULL DEFAULT 'production';
CREATE INDEX IF NOT EXISTS idx_rtm_source_ip_rules_tenant ON public.rtm_source_ip_rules (tenant_id);

CREATE TABLE IF NOT EXISTS public.rtm_ip_rejections (
  tenant_id   UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment TEXT NOT NULL,
  source_id   UUID NOT NULL REFERENCES public.rtm_sources(id) ON DELETE CASCADE,
  hour        TIMESTAMPTZ NOT NULL,
  ip          TEXT NOT NULL,          -- canonical address; '' = no trusted IP; '*' = other IPs (over the per-hour cap)
  reason      TEXT NOT NULL CHECK (reason IN ('not_allowed', 'no_trusted_ip')),
  count       INT NOT NULL DEFAULT 0,
  last_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (source_id, hour, ip, reason)
);
CREATE INDEX IF NOT EXISTS idx_rtm_ip_rejections_tenant ON public.rtm_ip_rejections (tenant_id, environment, hour DESC);

-- ---- 2. Helpers -------------------------------------------------------------------------------
-- Text → host INET (IPv4-mapped IPv6 → IPv4). NULL for anything that is not a single address.
CREATE OR REPLACE FUNCTION public._rtm_norm_ip(p TEXT)
RETURNS INET LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
DECLARE v INET;
BEGIN
  IF p IS NULL OR length(btrim(p)) NOT BETWEEN 2 AND 45 OR btrim(p) !~ '^[0-9A-Fa-f:.]+$' THEN RETURN NULL; END IF;
  v := btrim(p)::inet;
  IF family(v) = 6 AND v <<= '::ffff:0.0.0.0/96'::cidr THEN v := (regexp_replace(host(v), '^::ffff:', '', 'i'))::inet; END IF;
  RETURN v;
EXCEPTION WHEN others THEN RETURN NULL;
END;
$$;

-- 203.0.113.x / 2001:db8:85a3:x
CREATE OR REPLACE FUNCTION public._rtm_mask_ip(p INET)
RETURNS TEXT LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
DECLARE h TEXT; l TEXT[]; r TEXT[]; g TEXT[];
BEGIN
  IF p IS NULL THEN RETURN NULL; END IF;
  IF family(p) = 4 THEN RETURN regexp_replace(host(p), '\.\d+$', '.x'); END IF;
  h := host(p);
  IF position('::' IN h) > 0 THEN
    l := CASE WHEN split_part(h, '::', 1) = '' THEN '{}'::TEXT[] ELSE string_to_array(split_part(h, '::', 1), ':') END;
    r := CASE WHEN split_part(h, '::', 2) = '' THEN '{}'::TEXT[] ELSE string_to_array(split_part(h, '::', 2), ':') END;
    g := l || array_fill('0'::TEXT, ARRAY[8 - cardinality(l) - cardinality(r)]) || r;
  ELSE
    g := string_to_array(h, ':');
  END IF;
  RETURN g[1] || ':' || g[2] || ':' || g[3] || ':x';
EXCEPTION WHEN others THEN RETURN 'x';
END;
$$;

-- The caller IP for the event being inserted (set per transaction by rtm_ingest_event_ip only).
CREATE OR REPLACE FUNCTION public._rtm_ctx_ip()
RETURNS INET LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
BEGIN
  RETURN nullif(current_setting('rtm.client_ip', true), '')::inet;
EXCEPTION WHEN others THEN RETURN NULL;
END;
$$;

ALTER TABLE public.rtm_events ADD COLUMN IF NOT EXISTS client_ip INET DEFAULT public._rtm_ctx_ip();
CREATE INDEX IF NOT EXISTS idx_rtm_events_source_ip ON public.rtm_events (source_id, received_at DESC) WHERE client_ip IS NOT NULL;

-- Aggregate one rejection (or a batch of `p_count`). At most 20 distinct IPs per source per hour; the rest go to '*'.
CREATE OR REPLACE FUNCTION public._rtm_ip_reject(p_tenant_id UUID, p_environment TEXT, p_source_id UUID, p_ip INET, p_reason TEXT, p_count INT DEFAULT 1)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_hour TIMESTAMPTZ := date_trunc('hour', NOW() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  v_ip TEXT := CASE WHEN p_ip IS NULL THEN '' ELSE host(p_ip) END;
BEGIN
  IF p_reason NOT IN ('not_allowed', 'no_trusted_ip') OR coalesce(p_count, 0) < 1 THEN RETURN; END IF;
  IF v_ip <> '' AND NOT EXISTS (SELECT 1 FROM public.rtm_ip_rejections WHERE source_id = p_source_id AND hour = v_hour AND ip = v_ip AND reason = p_reason)
     AND (SELECT count(*) FROM public.rtm_ip_rejections WHERE source_id = p_source_id AND hour = v_hour) >= 20 THEN
    v_ip := '*';
  END IF;
  INSERT INTO public.rtm_ip_rejections AS r (tenant_id, environment, source_id, hour, ip, reason, count, last_at)
  VALUES (p_tenant_id, p_environment, p_source_id, v_hour, v_ip, p_reason, least(p_count, 1000000), NOW())
  ON CONFLICT (source_id, hour, ip, reason) DO UPDATE SET count = least(r.count + excluded.count, 2000000000), last_at = NOW();
END;
$$;

-- ---- 3. Hot path (service role only) ----------------------------------------------------------
-- What the edge function caches: the key's source and its ranges. NULL for unknown/revoked/expired keys.
CREATE OR REPLACE FUNCTION public.rtm_source_gate(p_key_hash TEXT)
RETURNS JSONB LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object('source_id', s.id, 'tenant_id', s.tenant_id, 'environment', s.environment,
           'cidrs', coalesce((SELECT jsonb_agg(r.cidr::text ORDER BY r.cidr) FROM public.rtm_source_ip_rules r WHERE r.source_id = s.id), '[]'::JSONB))
  FROM public.rtm_source_keys sk JOIN public.rtm_sources s ON s.id = sk.source_id
  WHERE p_key_hash ~ '^[0-9a-f]{64}$' AND sk.key_hash = p_key_hash AND sk.revoked_at IS NULL
    AND (sk.expires_at IS NULL OR sk.expires_at > NOW());
$$;

-- Batched rejection counts from the edge function's in-memory aggregator. Items: [{ip, reason, count}] (≤ 50).
CREATE OR REPLACE FUNCTION public.rtm_ip_rejections_record(p_source_id UUID, p_items JSONB)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s RECORD; it JSONB; v_ip INET;
BEGIN
  SELECT id, tenant_id, environment INTO s FROM public.rtm_sources WHERE id = p_source_id;
  IF NOT FOUND OR jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN RETURN; END IF;
  FOR it IN SELECT x FROM jsonb_array_elements(p_items) WITH ORDINALITY AS t(x, n) WHERE n <= 50 LOOP
    v_ip := public._rtm_norm_ip(it->>'ip');
    -- an address that does not parse is "no trusted IP", whatever the caller labelled it
    PERFORM public._rtm_ip_reject(s.tenant_id, s.environment, s.id, v_ip,
      CASE WHEN v_ip IS NULL AND it->>'reason' IN ('not_allowed', 'no_trusted_ip') THEN 'no_trusted_ip' ELSE it->>'reason' END,
      CASE WHEN (it->>'count') ~ '^\d{1,7}$' THEN (it->>'count')::int ELSE 1 END);
  END LOOP;
END;
$$;

-- Ingest with the caller's IP: authoritative (uncached) allowlist check, then the normal ingest; the IP is stored
-- on the event via rtm_events.client_ip's default. Unknown keys get the same 401 as rtm_ingest_event.
CREATE OR REPLACE FUNCTION public.rtm_ingest_event_ip(p_key_hash TEXT, p_envelope JSONB, p_masked JSONB, p_client_ip TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE k RECORD; v_ip INET := public._rtm_norm_ip(p_client_ip);
BEGIN
  SELECT s.id, s.tenant_id, s.environment INTO k
  FROM public.rtm_source_keys sk JOIN public.rtm_sources s ON s.id = sk.source_id
  WHERE coalesce(p_key_hash, '') ~ '^[0-9a-f]{64}$' AND sk.key_hash = p_key_hash AND sk.revoked_at IS NULL
    AND (sk.expires_at IS NULL OR sk.expires_at > NOW());
  IF FOUND AND EXISTS (SELECT 1 FROM public.rtm_source_ip_rules WHERE source_id = k.id)
     AND (v_ip IS NULL OR NOT EXISTS (SELECT 1 FROM public.rtm_source_ip_rules WHERE source_id = k.id AND v_ip <<= cidr)) THEN
    PERFORM public._rtm_ip_reject(k.tenant_id, k.environment, k.id, v_ip, CASE WHEN v_ip IS NULL THEN 'no_trusted_ip' ELSE 'not_allowed' END, 1);
    RETURN jsonb_build_object('http', 403, 'success', FALSE, 'error', jsonb_build_object('code', 'IP_NOT_ALLOWED',
      'message', 'Requests from this network are not allowed for this source', 'retryable', FALSE));
  END IF;
  PERFORM set_config('rtm.client_ip', coalesce(host(v_ip), ''), true);
  RETURN public.rtm_ingest_event(p_key_hash, p_envelope, p_masked);
END;
$$;

-- ---- 4. Console (members; permission-checked) -------------------------------------------------
-- Ranges, the IPs this source used in the last 24 h (full only for "Manage API keys", masked otherwise) and rejections.
CREATE OR REPLACE FUNCTION public.rtm_source_network(p_tenant_id UUID, p_source_id UUID)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_admin BOOLEAN; v_has_rules BOOLEAN;
BEGIN
  PERFORM public.require_permission(p_tenant_id, 'journeys.read');
  IF NOT EXISTS (SELECT 1 FROM public.rtm_sources WHERE id = p_source_id AND tenant_id = p_tenant_id) THEN
    RAISE EXCEPTION 'Source not found';
  END IF;
  v_admin := public.user_has_permission(p_tenant_id, 'api_keys.manage');
  v_has_rules := EXISTS (SELECT 1 FROM public.rtm_source_ip_rules WHERE source_id = p_source_id);
  RETURN jsonb_build_object(
    'can_manage', v_admin,
    'rules', coalesce((SELECT jsonb_agg(jsonb_build_object('cidr', r.cidr::text, 'label', r.label, 'created_at', r.created_at) ORDER BY r.cidr)
                       FROM public.rtm_source_ip_rules r WHERE r.source_id = p_source_id AND r.tenant_id = p_tenant_id), '[]'::JSONB),
    'recent_ips', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'ip', CASE WHEN v_admin THEN host(x.client_ip) ELSE public._rtm_mask_ip(x.client_ip) END,
               'events', x.n, 'last_seen', x.last_seen,
               'allowed', NOT v_has_rules OR EXISTS (SELECT 1 FROM public.rtm_source_ip_rules r WHERE r.source_id = p_source_id AND x.client_ip <<= r.cidr))
             ORDER BY x.last_seen DESC)
      FROM (SELECT client_ip, count(*) AS n, max(received_at) AS last_seen FROM public.rtm_events
            WHERE tenant_id = p_tenant_id AND source_id = p_source_id AND client_ip IS NOT NULL AND received_at > NOW() - INTERVAL '24 hours'
            GROUP BY client_ip ORDER BY max(received_at) DESC LIMIT 20) x), '[]'::JSONB),
    'rejected', coalesce((
      SELECT jsonb_agg(jsonb_build_object('ip', CASE WHEN x.ip IN ('', '*') OR NOT v_admin THEN
                                                       CASE x.ip WHEN '' THEN 'unknown' WHEN '*' THEN 'other' ELSE public._rtm_mask_ip(public._rtm_norm_ip(x.ip)) END
                                                     ELSE x.ip END,
                                          'reason', x.reason, 'count', x.n, 'last_at', x.last_at) ORDER BY x.last_at DESC)
      FROM (SELECT ip, reason, sum(count)::int AS n, max(last_at) AS last_at FROM public.rtm_ip_rejections
            WHERE source_id = p_source_id AND tenant_id = p_tenant_id AND hour > NOW() - INTERVAL '24 hours'
            GROUP BY ip, reason ORDER BY max(last_at) DESC LIMIT 20) x), '[]'::JSONB));
END;
$$;

-- Replace a source's list. p_rules: [{cidr, label?}] (≤ 50). Plain IPs become /32 or /128; host bits are cleared.
-- Refused: malformed entries, /0. Needs p_confirm = TRUE when a range is wider than /16 (IPv4) or /32 (IPv6), or
-- when the new list would block an IP this source sent events from in the last 24 h. Audited with before/after.
CREATE OR REPLACE FUNCTION public.rtm_source_ip_rules_save(p_tenant_id UUID, p_source_id UUID, p_rules JSONB, p_confirm BOOLEAN DEFAULT FALSE)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  s public.rtm_sources%ROWTYPE; it JSONB; v_raw TEXT; v_c CIDR; v_label TEXT;
  v_new CIDR[] := '{}'; v_labels TEXT[] := '{}'; v_wide TEXT[] := '{}'; v_before JSONB; v_blocked TEXT[]; v_msg TEXT;
BEGIN
  PERFORM public.require_permission(p_tenant_id, 'api_keys.manage');
  SELECT * INTO s FROM public.rtm_sources WHERE id = p_source_id AND tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Source not found'; END IF;
  IF p_rules IS NULL OR jsonb_typeof(p_rules) <> 'array' THEN RAISE EXCEPTION 'Rules must be a list' USING ERRCODE = 'check_violation'; END IF;
  IF jsonb_array_length(p_rules) > 50 THEN RAISE EXCEPTION 'At most 50 IP addresses or ranges per source' USING ERRCODE = 'check_violation'; END IF;

  FOR it IN SELECT x FROM jsonb_array_elements(p_rules) x LOOP
    v_raw := btrim(coalesce(CASE jsonb_typeof(it) WHEN 'string' THEN it #>> '{}' ELSE it->>'cidr' END, ''));
    v_label := nullif(btrim(coalesce(CASE WHEN jsonb_typeof(it) = 'object' THEN it->>'label' END, '')), '');
    IF v_label IS NOT NULL AND length(v_label) > 80 THEN RAISE EXCEPTION 'A label can be at most 80 characters' USING ERRCODE = 'check_violation'; END IF;
    BEGIN
      IF v_raw = '' OR length(v_raw) > 50 OR v_raw !~ '^[0-9A-Fa-f:.]+(/\d{1,3})?$' THEN RAISE EXCEPTION 'bad'; END IF;
      v_c := network(v_raw::inet);
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'Not a valid IP address or range: %', left(v_raw, 50) USING ERRCODE = 'check_violation';
    END;
    IF family(v_c) = 6 AND v_c <<= '::ffff:0.0.0.0/96'::cidr THEN
      RAISE EXCEPTION 'Enter % as an IPv4 address or range', v_raw USING ERRCODE = 'check_violation';
    END IF;
    IF masklen(v_c) = 0 THEN
      RAISE EXCEPTION '% would allow every IP address — leave the list empty instead, or enter your own ranges', v_raw USING ERRCODE = 'check_violation';
    END IF;
    IF (family(v_c) = 4 AND masklen(v_c) < 16) OR (family(v_c) = 6 AND masklen(v_c) < 32) THEN v_wide := v_wide || v_c::text; END IF;
    IF NOT v_c = ANY (v_new) THEN v_new := v_new || v_c; v_labels := v_labels || v_label; END IF;
  END LOOP;

  -- IPs this source used in the last 24 h that the new list would block.
  IF cardinality(v_new) > 0 THEN
    SELECT array_agg(DISTINCT host(e.client_ip)) INTO v_blocked
    FROM public.rtm_events e
    WHERE e.tenant_id = p_tenant_id AND e.source_id = p_source_id AND e.client_ip IS NOT NULL
      AND e.received_at > NOW() - INTERVAL '24 hours'
      AND NOT EXISTS (SELECT 1 FROM unnest(v_new) c WHERE e.client_ip <<= c);
  END IF;

  IF NOT coalesce(p_confirm, FALSE) AND (cardinality(v_wide) > 0 OR cardinality(coalesce(v_blocked, '{}')) > 0) THEN
    v_msg := concat_ws(' ',
      CASE WHEN cardinality(v_wide) > 0 THEN 'Very wide range: ' || array_to_string(v_wide, ', ') || '.' END,
      CASE WHEN cardinality(coalesce(v_blocked, '{}')) > 0 THEN cardinality(v_blocked) || ' IP address(es) that sent events in the last 24 hours would be blocked.' END);
    RAISE EXCEPTION 'CONFIRM_REQUIRED: %', v_msg USING ERRCODE = 'check_violation';
  END IF;

  SELECT coalesce(jsonb_agg(cidr::text ORDER BY cidr), '[]'::JSONB) INTO v_before FROM public.rtm_source_ip_rules WHERE source_id = s.id;
  DELETE FROM public.rtm_source_ip_rules WHERE source_id = s.id;
  INSERT INTO public.rtm_source_ip_rules (tenant_id, environment, source_id, cidr, label, created_by)
  SELECT p_tenant_id, s.environment, s.id, c, l, auth.uid() FROM unnest(v_new, v_labels) AS u(c, l);
  PERFORM public._rtm_audit(p_tenant_id, 'update', 'source_ip_allowlist', s.id, jsonb_build_object(
    'source', s.code, 'before', v_before,
    'after', (SELECT coalesce(jsonb_agg(c::text ORDER BY c), '[]'::JSONB) FROM unnest(v_new) c),
    'confirmed', coalesce(p_confirm, FALSE)));
  RETURN jsonb_build_object('rules', (SELECT coalesce(jsonb_agg(jsonb_build_object('cidr', cidr::text, 'label', label) ORDER BY cidr), '[]'::JSONB)
                                      FROM public.rtm_source_ip_rules WHERE source_id = s.id),
                            'restricted', cardinality(v_new) > 0);
END;
$$;

-- Dashboard: per source, rejected calls in the last 24 h (IPs masked).
CREATE OR REPLACE FUNCTION public.rtm_ip_rejection_summary(p_tenant_id UUID, p_environment TEXT)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.require_permission(p_tenant_id, 'journeys.read');
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object('source_id', s.id, 'code', s.code, 'name', s.name,
             'restricted', EXISTS (SELECT 1 FROM public.rtm_source_ip_rules r WHERE r.source_id = s.id),
             'rejected_24h', coalesce(x.n, 0), 'last_rejected_at', x.last_at) ORDER BY coalesce(x.n, 0) DESC, s.code)
    FROM public.rtm_sources s
    LEFT JOIN (SELECT source_id, sum(count)::int AS n, max(last_at) AS last_at FROM public.rtm_ip_rejections
               WHERE tenant_id = p_tenant_id AND hour > NOW() - INTERVAL '24 hours' GROUP BY source_id) x ON x.source_id = s.id
    WHERE s.tenant_id = p_tenant_id AND s.environment = coalesce(nullif(p_environment, ''), 'production')), '[]'::JSONB);
END;
$$;

-- ---- 5. Retention: caller IPs on events cleared after 30 days; rejection rows kept 90 days ------
CREATE OR REPLACE FUNCTION public.rtm_ip_housekeeping()
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_ips INT; v_rej INT;
BEGIN
  UPDATE public.rtm_events SET client_ip = NULL
  WHERE (id, received_at) IN (SELECT id, received_at FROM public.rtm_events
                              WHERE received_at < NOW() - INTERVAL '30 days' AND client_ip IS NOT NULL LIMIT 20000);
  GET DIAGNOSTICS v_ips = ROW_COUNT;
  DELETE FROM public.rtm_ip_rejections WHERE hour < NOW() - INTERVAL '90 days';
  GET DIAGNOSTICS v_rej = ROW_COUNT;
  RETURN jsonb_build_object('ips_cleared', v_ips, 'rejections_swept', v_rej);
END;
$$;

-- ---- 6. RLS + grants --------------------------------------------------------------------------
ALTER TABLE public.rtm_source_ip_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rtm_ip_rejections ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS rtm_source_ip_rules_member_read ON public.rtm_source_ip_rules;
CREATE POLICY rtm_source_ip_rules_member_read ON public.rtm_source_ip_rules FOR SELECT TO authenticated
  USING (tenant_id IN (SELECT public.user_tenant_ids()));
-- rtm_ip_rejections: no policy and no grant for members (contains full IPs) — RPCs only.
REVOKE ALL ON public.rtm_source_ip_rules, public.rtm_ip_rejections FROM PUBLIC;
DO $$ BEGIN
  EXECUTE 'REVOKE ALL ON public.rtm_source_ip_rules, public.rtm_ip_rejections FROM anon, authenticated';
  EXECUTE 'GRANT SELECT ON public.rtm_source_ip_rules TO authenticated';
EXCEPTION WHEN undefined_object THEN NULL; END $$;
GRANT ALL ON public.rtm_source_ip_rules, public.rtm_ip_rejections TO service_role;

DO $$
DECLARE f TEXT;
BEGIN
  -- service role only (edge function hot path + internals)
  FOREACH f IN ARRAY ARRAY['public.rtm_source_gate(TEXT)', 'public.rtm_ingest_event_ip(TEXT, JSONB, JSONB, TEXT)',
                           'public.rtm_ip_rejections_record(UUID, JSONB)', 'public.rtm_ip_housekeeping()',
                           'public._rtm_ip_reject(UUID, TEXT, UUID, INET, TEXT, INT)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    BEGIN EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon, authenticated', f); EXCEPTION WHEN undefined_object THEN NULL; END;
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
  -- members (each checks permission inside)
  FOREACH f IN ARRAY ARRAY['public.rtm_source_network(UUID, UUID)', 'public.rtm_source_ip_rules_save(UUID, UUID, JSONB, BOOLEAN)',
                           'public.rtm_ip_rejection_summary(UUID, TEXT)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    BEGIN EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon', f); EXCEPTION WHEN undefined_object THEN NULL; END;
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f);
  END LOOP;
END $$;

-- ---- 7. cron ----------------------------------------------------------------------------------
DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE NOTICE 'pg_cron not installed — schedule public.rtm_ip_housekeeping() daily yourself.';
    RETURN;
  END IF;
  PERFORM cron.unschedule(jobname) FROM cron.job WHERE jobname = 'marbee_rtm_ip_housekeeping';
  PERFORM cron.schedule('marbee_rtm_ip_housekeeping', '37 3 * * *', $job$SELECT public.rtm_ip_housekeeping();$job$);
END
$do$;
