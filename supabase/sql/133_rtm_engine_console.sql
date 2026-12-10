-- =============================================================================
-- MARBEE — 133 · RTM engine: console RPCs (D-045, spec §6.3)
--
-- Every function: SECURITY DEFINER, require_permission() on the workspace passed in, and every row it touches
-- is filtered by that tenant_id. Permissions:
--   journeys.read     dashboard, registry, templates, mappings, activity (payload MASKED)
--   customers.read    additionally see full payloads and personalised content in event details
--   journeys.write    edit registry, templates (drafts), mappings, sources
--   journeys.publish  submit/approve templates, activate templates, retry events, send test events
--   api_keys.manage   create / revoke source API keys
--   settings.manage   allow self-approval of templates (small teams)
-- Maker–checker: a version cannot be approved by the member who submitted it, unless the workspace setting
-- tenants.settings.rtm_allow_self_approval = true (decision D, D-045).
--
-- Re-runnable. Run after 132.
-- Rollback: DROP FUNCTION each rtm_* function created below (names listed in the grants block at the end).
-- =============================================================================

-- ---------------------------------------------------------------------------- dashboard
CREATE OR REPLACE FUNCTION public.rtm_overview(p_tenant_id UUID, p_environment TEXT, p_from TIMESTAMPTZ, p_to TIMESTAMPTZ DEFAULT NOW())
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE v_env TEXT := coalesce(nullif(p_environment, ''), 'production'); v_from TIMESTAMPTZ; v_to TIMESTAMPTZ; r JSONB;
BEGIN
  PERFORM public.require_permission(p_tenant_id, 'journeys.read');
  v_from := date_trunc('hour', coalesce(p_from, NOW() - INTERVAL '24 hours'));
  v_to := coalesce(p_to, NOW());
  IF v_to - v_from > INTERVAL '93 days' THEN v_from := v_to - INTERVAL '93 days'; END IF;
  WITH s AS (
    SELECT * FROM public.rtm_stats_hourly
    WHERE tenant_id = p_tenant_id AND environment = v_env AND hour >= v_from AND hour <= v_to
  )
  SELECT jsonb_build_object(
    'from', v_from, 'to', v_to,
    'totals', (SELECT jsonb_build_object(
        'received', coalesce(sum(received), 0), 'rejected', coalesce(sum(rejected), 0),
        'processed', coalesce(sum(processed), 0), 'no_mapping', coalesce(sum(no_mapping), 0),
        'dead_letter', coalesce(sum(dead_letter), 0)) FROM s WHERE channel = ''),
    'messages', (SELECT jsonb_build_object(
        'dispatched', coalesce(sum(dispatched), 0), 'queued', coalesce(sum(queued), 0), 'delivered', coalesce(sum(delivered), 0),
        'failed', coalesce(sum(failed), 0), 'suppressed', coalesce(sum(suppressed), 0), 'skipped', coalesce(sum(skipped), 0)) FROM s WHERE channel <> ''),
    'pending', jsonb_build_object(
        'events', (SELECT count(*) FROM public.rtm_events WHERE tenant_id = p_tenant_id AND environment = v_env
                    AND status IN ('RECEIVED', 'PROCESSING') AND received_at >= v_from),
        'messages', (SELECT count(*) FROM public.rtm_dispatches WHERE tenant_id = p_tenant_id AND environment = v_env
                      AND status IN ('QUEUED', 'SENT') AND created_at >= v_from)),
    'by_channel', coalesce((SELECT jsonb_agg(x ORDER BY x->>'channel') FROM (
        SELECT jsonb_build_object('channel', channel, 'queued', sum(queued), 'delivered', sum(delivered), 'failed', sum(failed),
          'suppressed', sum(suppressed)) AS x FROM s WHERE channel <> '' GROUP BY channel) q), '[]'::JSONB),
    'by_event', coalesce((SELECT jsonb_agg(x ORDER BY (x->>'received')::bigint DESC) FROM (
        SELECT jsonb_build_object('event_name', event_name,
          'received', sum(received) FILTER (WHERE channel = ''), 'rejected', sum(rejected) FILTER (WHERE channel = ''),
          'queued', sum(queued) FILTER (WHERE channel <> ''), 'delivered', sum(delivered) FILTER (WHERE channel <> ''),
          'failed', sum(failed) FILTER (WHERE channel <> '')) AS x
        FROM s GROUP BY event_name) q), '[]'::JSONB),
    'series', coalesce((SELECT jsonb_agg(x ORDER BY x->>'hour') FROM (
        SELECT jsonb_build_object('hour', hour, 'received', sum(received), 'rejected', sum(rejected),
          'queued', sum(queued), 'delivered', sum(delivered), 'failed', sum(failed)) AS x
        FROM s GROUP BY hour) q), '[]'::JSONB)
  ) INTO r;
  RETURN r;
END;
$$;

-- Per-event traffic over time (Overview "by event" + the trend line on each event card).
-- p_bucket: 'hour' | 'day' (days cut in p_tz, e.g. 'Asia/Kolkata'). Points are sparse: buckets without traffic are omitted.
-- Returns [{ event_name, totals: {received, rejected, queued, delivered, failed}, points: [{ t, received, rejected, delivered, failed }] }]
CREATE OR REPLACE FUNCTION public.rtm_event_trends(
  p_tenant_id UUID, p_environment TEXT, p_from TIMESTAMPTZ, p_to TIMESTAMPTZ DEFAULT NOW(),
  p_bucket TEXT DEFAULT 'hour', p_event_name TEXT DEFAULT NULL, p_tz TEXT DEFAULT 'UTC'
)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_env TEXT := coalesce(nullif(p_environment, ''), 'production'); v_from TIMESTAMPTZ; v_to TIMESTAMPTZ;
  v_day BOOLEAN := coalesce(p_bucket, 'hour') = 'day'; v_tz TEXT := coalesce(nullif(p_tz, ''), 'UTC');
BEGIN
  PERFORM public.require_permission(p_tenant_id, 'journeys.read');
  IF coalesce(p_bucket, 'hour') NOT IN ('hour', 'day') THEN RAISE EXCEPTION 'Bucket must be hour or day' USING ERRCODE = '22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = v_tz) THEN v_tz := 'UTC'; END IF;
  v_to := coalesce(p_to, NOW());
  v_from := date_trunc('hour', coalesce(p_from, v_to - INTERVAL '24 hours'));
  IF v_to - v_from > INTERVAL '93 days' THEN v_from := v_to - INTERVAL '93 days'; END IF;
  RETURN coalesce((
    SELECT jsonb_agg(ev ORDER BY (ev->'totals'->>'received')::bigint DESC, ev->>'event_name') FROM (
      SELECT jsonb_build_object('event_name', b.event_name,
        'totals', jsonb_build_object('received', sum(b.received), 'rejected', sum(b.rejected), 'queued', sum(b.queued),
                                     'delivered', sum(b.delivered), 'failed', sum(b.failed)),
        'points', jsonb_agg(jsonb_build_object('t', b.t, 'received', b.received, 'rejected', b.rejected,
                                               'delivered', b.delivered, 'failed', b.failed) ORDER BY b.t)) AS ev
      FROM (
        SELECT h.event_name,
               CASE WHEN v_day THEN (date_trunc('day', h.hour AT TIME ZONE v_tz) AT TIME ZONE v_tz) ELSE h.hour END AS t,
               sum(h.received) FILTER (WHERE h.channel = '') AS received, sum(h.rejected) FILTER (WHERE h.channel = '') AS rejected,
               coalesce(sum(h.queued) FILTER (WHERE h.channel <> ''), 0) AS queued,
               coalesce(sum(h.delivered) FILTER (WHERE h.channel <> ''), 0) AS delivered,
               coalesce(sum(h.failed) FILTER (WHERE h.channel <> ''), 0) AS failed
        FROM public.rtm_stats_hourly h
        WHERE h.tenant_id = p_tenant_id AND h.environment = v_env AND h.hour >= v_from AND h.hour <= v_to
          AND (nullif(p_event_name, '') IS NULL OR h.event_name = p_event_name)
        GROUP BY 1, 2
      ) b
      GROUP BY b.event_name
    ) q), '[]'::JSONB);
END;
$$;

-- Activity "conditions" on payload fields: [{ path: 'booking.amount', op: eq|neq|contains|gt|gte|lt|lte|exists|not_exists, value }].
-- All must match. Text compares are case-insensitive; gt/lt compare as numbers (non-numbers never match).
CREATE OR REPLACE FUNCTION public._rtm_payload_match(p_payload JSONB, p_conds JSONB)
RETURNS BOOLEAN
LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp
AS $$
DECLARE c JSONB; v TEXT; want TEXT; op TEXT; vn NUMERIC; wn NUMERIC;
BEGIN
  IF p_conds IS NULL OR jsonb_typeof(p_conds) <> 'array' OR jsonb_array_length(p_conds) = 0 THEN RETURN TRUE; END IF;
  IF p_payload IS NULL THEN RETURN FALSE; END IF;
  FOR c IN SELECT x FROM jsonb_array_elements(p_conds) x LOOP
    op := c->>'op'; want := coalesce(c->>'value', '');
    IF op IS NULL OR op NOT IN ('eq', 'neq', 'contains', 'gt', 'gte', 'lt', 'lte', 'exists', 'not_exists') THEN
      RAISE EXCEPTION 'Unknown filter operator %', coalesce(op, '(none)') USING ERRCODE = '22023';
    END IF;
    IF coalesce(c->>'path', '') !~ '^[A-Za-z0-9_]{1,64}(\.[A-Za-z0-9_]{1,64}){0,7}$' THEN
      RAISE EXCEPTION 'Invalid payload field in filter' USING ERRCODE = '22023';
    END IF;
    v := p_payload #>> string_to_array(c->>'path', '.');
    IF op = 'exists' THEN IF v IS NULL THEN RETURN FALSE; END IF; CONTINUE; END IF;
    IF op = 'not_exists' THEN IF v IS NOT NULL THEN RETURN FALSE; END IF; CONTINUE; END IF;
    IF v IS NULL THEN RETURN FALSE; END IF;
    IF op IN ('gt', 'gte', 'lt', 'lte') THEN
      -- plain decimals only: '6E203' is a flight number, not 6×10^203
      IF v !~ '^\s*-?[0-9]+(\.[0-9]+)?\s*$' OR want !~ '^\s*-?[0-9]+(\.[0-9]+)?\s*$' THEN RETURN FALSE; END IF;
      vn := v::numeric; wn := want::numeric;
      IF NOT (CASE op WHEN 'gt' THEN vn > wn WHEN 'gte' THEN vn >= wn WHEN 'lt' THEN vn < wn ELSE vn <= wn END) THEN RETURN FALSE; END IF;
    ELSIF op = 'eq' THEN IF lower(v) <> lower(want) THEN RETURN FALSE; END IF;
    ELSIF op = 'neq' THEN IF lower(v) = lower(want) THEN RETURN FALSE; END IF;
    ELSIF op = 'contains' THEN IF strpos(lower(v), lower(want)) = 0 THEN RETURN FALSE; END IF;
    END IF;
  END LOOP;
  RETURN TRUE;
END;
$$;

-- ---------------------------------------------------------------------------- registry
CREATE OR REPLACE FUNCTION public.rtm_event_type_list(p_tenant_id UUID, p_environment TEXT)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE v_env TEXT := coalesce(nullif(p_environment, ''), 'production');
BEGIN
  PERFORM public.require_permission(p_tenant_id, 'journeys.read');
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'id', et.id, 'event_name', et.event_name, 'display_name', et.display_name, 'description', et.description,
      'category', et.category, 'payload_schema', et.payload_schema, 'supported_channels', et.supported_channels,
      'status', et.status, 'created_at', et.created_at, 'updated_at', et.updated_at,
      'mapping_count', (SELECT count(*) FROM public.rtm_event_mappings m WHERE m.event_type_id = et.id),
      'active_mapping_count', (SELECT count(*) FROM public.rtm_event_mappings m WHERE m.event_type_id = et.id AND m.status = 'active'),
      'received_7d', (SELECT coalesce(sum(received), 0) FROM public.rtm_stats_hourly h
                      WHERE h.tenant_id = p_tenant_id AND h.environment = v_env AND h.event_name = et.event_name
                        AND h.channel = '' AND h.hour >= NOW() - INTERVAL '7 days')
    ) ORDER BY et.event_name)
    FROM public.rtm_event_types et WHERE et.tenant_id = p_tenant_id AND et.environment = v_env), '[]'::JSONB);
END;
$$;

CREATE OR REPLACE FUNCTION public.rtm_event_type_save(
  p_tenant_id UUID, p_environment TEXT, p_id UUID, p_event_name TEXT, p_display_name TEXT, p_description TEXT,
  p_category TEXT, p_payload_schema JSONB, p_supported_channels TEXT[], p_status TEXT
)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_env TEXT := coalesce(nullif(p_environment, ''), 'production');
  v_id UUID := p_id; f JSONB; v_paths TEXT[] := '{}'; v_path TEXT;
BEGIN
  PERFORM public.require_permission(p_tenant_id, 'journeys.write');
  IF coalesce(p_event_name, '') !~ '^[A-Z][A-Z0-9_]{2,63}$' THEN
    RAISE EXCEPTION 'Event name must be UPPER_SNAKE_CASE, 3–64 characters (e.g. FLIGHT_BOOKING_CONFIRMED)' USING ERRCODE = 'check_violation';
  END IF;
  IF p_payload_schema IS NULL OR jsonb_typeof(p_payload_schema) <> 'array' OR jsonb_array_length(p_payload_schema) > 200 THEN
    RAISE EXCEPTION 'Payload schema must be a list of at most 200 fields' USING ERRCODE = 'check_violation';
  END IF;
  FOR f IN SELECT * FROM jsonb_array_elements(p_payload_schema) LOOP
    v_path := f->>'path';
    IF coalesce(v_path, '') !~ '^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z0-9_]+){0,7}$' THEN
      RAISE EXCEPTION 'Invalid field path "%"', coalesce(v_path, '') USING ERRCODE = 'check_violation';
    END IF;
    IF v_path = ANY (v_paths) THEN RAISE EXCEPTION 'Field % is listed twice', v_path USING ERRCODE = 'check_violation'; END IF;
    v_paths := v_paths || v_path;
    IF coalesce(f->>'type', '') NOT IN ('string', 'number', 'integer', 'boolean', 'date', 'datetime', 'time', 'email', 'phone', 'url', 'object', 'array') THEN
      RAISE EXCEPTION 'Field %: unknown type "%"', v_path, coalesce(f->>'type', '') USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
  IF p_supported_channels IS NULL OR cardinality(p_supported_channels) = 0
     OR NOT p_supported_channels <@ ARRAY['web_push', 'email', 'sms', 'whatsapp', 'rcs', 'app_push'] THEN
    RAISE EXCEPTION 'Pick at least one supported channel' USING ERRCODE = 'check_violation';
  END IF;

  IF v_id IS NULL THEN
    INSERT INTO public.rtm_event_types (tenant_id, environment, event_name, display_name, description, category,
      payload_schema, supported_channels, status, created_by, updated_by)
    VALUES (p_tenant_id, v_env, p_event_name, btrim(p_display_name), nullif(btrim(coalesce(p_description, '')), ''),
      coalesce(nullif(p_category, ''), 'general'), p_payload_schema, p_supported_channels, coalesce(nullif(p_status, ''), 'active'),
      auth.uid(), auth.uid())
    RETURNING id INTO v_id;
    PERFORM public._rtm_audit(p_tenant_id, 'create', 'event_type', v_id, jsonb_build_object('event_name', p_event_name));
  ELSE
    UPDATE public.rtm_event_types SET event_name = p_event_name, display_name = btrim(p_display_name),
      description = nullif(btrim(coalesce(p_description, '')), ''), category = coalesce(nullif(p_category, ''), 'general'),
      payload_schema = p_payload_schema, supported_channels = p_supported_channels,
      status = coalesce(nullif(p_status, ''), status), updated_by = auth.uid()
    WHERE id = v_id AND tenant_id = p_tenant_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Event not found'; END IF;
    PERFORM public._rtm_audit(p_tenant_id, 'update', 'event_type', v_id, jsonb_build_object('event_name', p_event_name, 'status', p_status));
  END IF;
  RETURN v_id;
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION 'An event called % already exists in this environment', p_event_name USING ERRCODE = 'unique_violation';
END;
$$;

CREATE OR REPLACE FUNCTION public.rtm_event_type_delete(p_tenant_id UUID, p_id UUID)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE v_name TEXT;
BEGIN
  PERFORM public.require_permission(p_tenant_id, 'journeys.write');
  DELETE FROM public.rtm_event_types WHERE id = p_id AND tenant_id = p_tenant_id RETURNING event_name INTO v_name;
  IF NOT FOUND THEN RAISE EXCEPTION 'Event not found'; END IF;
  PERFORM public._rtm_audit(p_tenant_id, 'delete', 'event_type', p_id, jsonb_build_object('event_name', v_name));
END;
$$;

-- ---------------------------------------------------------------------------- templates
CREATE OR REPLACE FUNCTION public._rtm_version_json(v public.rtm_template_versions)
RETURNS JSONB LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object('id', v.id, 'template_id', v.template_id, 'version', v.version, 'content', v.content,
    'settings', v.settings, 'variables', v.variables, 'approval_status', v.approval_status, 'change_note', v.change_note,
    'created_by', v.created_by, 'created_by_email', (SELECT email FROM auth.users u WHERE u.id = v.created_by),
    'created_at', v.created_at, 'submitted_by', v.submitted_by,
    'submitted_by_email', (SELECT email FROM auth.users u WHERE u.id = v.submitted_by), 'submitted_at', v.submitted_at,
    'reviewed_by', v.reviewed_by, 'reviewed_by_email', (SELECT email FROM auth.users u WHERE u.id = v.reviewed_by),
    'reviewed_at', v.reviewed_at, 'review_note', v.review_note);
$$;

CREATE OR REPLACE FUNCTION public.rtm_template_list(p_tenant_id UUID, p_environment TEXT)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE v_env TEXT := coalesce(nullif(p_environment, ''), 'production');
BEGIN
  PERFORM public.require_permission(p_tenant_id, 'journeys.read');
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'id', t.id, 'name', t.name, 'description', t.description, 'channel', t.channel, 'category', t.category,
      'status', t.status, 'latest_version', t.latest_version, 'updated_at', t.updated_at,
      'approved_version', (SELECT public._rtm_version_json(v) FROM public.rtm_template_versions v WHERE v.id = t.approved_version_id),
      'latest', (SELECT public._rtm_version_json(v) FROM public.rtm_template_versions v WHERE v.template_id = t.id ORDER BY v.version DESC LIMIT 1),
      'events', coalesce((SELECT jsonb_agg(jsonb_build_object('mapping_id', m.id, 'event_name', et.event_name, 'status', m.status) ORDER BY et.event_name)
                          FROM public.rtm_event_mappings m JOIN public.rtm_event_types et ON et.id = m.event_type_id
                          WHERE m.template_id = t.id), '[]'::JSONB)
    ) ORDER BY t.name)
    FROM public.rtm_delivery_templates t WHERE t.tenant_id = p_tenant_id AND t.environment = v_env), '[]'::JSONB);
END;
$$;

CREATE OR REPLACE FUNCTION public.rtm_template_get(p_tenant_id UUID, p_id UUID)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE r JSONB;
BEGIN
  PERFORM public.require_permission(p_tenant_id, 'journeys.read');
  SELECT jsonb_build_object('id', t.id, 'name', t.name, 'description', t.description, 'channel', t.channel,
      'category', t.category, 'status', t.status, 'approved_version_id', t.approved_version_id, 'latest_version', t.latest_version,
      'environment', t.environment,
      'versions', coalesce((SELECT jsonb_agg(public._rtm_version_json(v) ORDER BY v.version DESC)
                            FROM public.rtm_template_versions v WHERE v.template_id = t.id), '[]'::JSONB),
      'self_approval', coalesce((SELECT (settings->>'rtm_allow_self_approval')::boolean FROM public.tenants WHERE id = p_tenant_id), FALSE))
  INTO r FROM public.rtm_delivery_templates t WHERE t.id = p_id AND t.tenant_id = p_tenant_id;
  IF r IS NULL THEN RAISE EXCEPTION 'Template not found'; END IF;
  RETURN r;
END;
$$;

-- Save = create the template if new; update the latest version if it is still a draft, else start a new draft version.
CREATE OR REPLACE FUNCTION public.rtm_template_save(
  p_tenant_id UUID, p_environment TEXT, p_id UUID, p_name TEXT, p_description TEXT, p_channel TEXT, p_category TEXT,
  p_content JSONB, p_settings JSONB, p_variables JSONB, p_change_note TEXT
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_env TEXT := coalesce(nullif(p_environment, ''), 'production');
  v_id UUID := p_id; t public.rtm_delivery_templates%ROWTYPE; v_latest public.rtm_template_versions%ROWTYPE; v_ver_id UUID; v_ver INT;
BEGIN
  PERFORM public.require_permission(p_tenant_id, 'journeys.write');
  IF p_content IS NULL OR jsonb_typeof(p_content) <> 'object' OR length(p_content::text) > 65536 THEN
    RAISE EXCEPTION 'Template content must be an object under 64 KB' USING ERRCODE = 'check_violation';
  END IF;
  IF p_settings IS NOT NULL AND jsonb_typeof(p_settings) <> 'object' THEN RAISE EXCEPTION 'Invalid settings'; END IF;
  IF p_variables IS NOT NULL AND jsonb_typeof(p_variables) <> 'array' THEN RAISE EXCEPTION 'Invalid variables'; END IF;

  IF v_id IS NULL THEN
    INSERT INTO public.rtm_delivery_templates (tenant_id, environment, name, description, channel, category, status, created_by)
    VALUES (p_tenant_id, v_env, btrim(p_name), nullif(btrim(coalesce(p_description, '')), ''), p_channel,
      coalesce(nullif(p_category, ''), 'transactional'), 'inactive', auth.uid())
    RETURNING * INTO t;
    v_id := t.id;
    PERFORM public._rtm_audit(p_tenant_id, 'create', 'template', v_id, jsonb_build_object('name', p_name, 'channel', p_channel));
  ELSE
    SELECT * INTO t FROM public.rtm_delivery_templates WHERE id = v_id AND tenant_id = p_tenant_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Template not found'; END IF;
    IF p_channel IS DISTINCT FROM t.channel THEN
      RAISE EXCEPTION 'A template''s channel cannot change; create a new template' USING ERRCODE = 'check_violation';
    END IF;
    -- Category decides consent enforcement (marketing needs opt-in) and is not part of the approved version, so it
    -- is locked once any version has been approved: otherwise an editor could turn a live marketing template into
    -- "transactional" and skip consent without a second member's approval (maker–checker bypass).
    IF nullif(p_category, '') IS NOT NULL AND p_category IS DISTINCT FROM t.category
       AND (t.approved_version_id IS NOT NULL OR EXISTS (SELECT 1 FROM public.rtm_template_versions
             WHERE template_id = v_id AND approval_status IN ('approved', 'superseded'))) THEN
      RAISE EXCEPTION 'The type (transactional / marketing) of an approved template cannot change; create a new template'
        USING ERRCODE = 'check_violation';
    END IF;
    UPDATE public.rtm_delivery_templates SET name = btrim(p_name), description = nullif(btrim(coalesce(p_description, '')), ''),
      category = coalesce(nullif(p_category, ''), category)
    WHERE id = v_id;
  END IF;

  SELECT * INTO v_latest FROM public.rtm_template_versions WHERE template_id = v_id ORDER BY version DESC LIMIT 1;
  IF FOUND AND v_latest.approval_status = 'draft' THEN
    UPDATE public.rtm_template_versions SET content = p_content, settings = coalesce(p_settings, '{}'::JSONB),
      variables = coalesce(p_variables, '[]'::JSONB), change_note = nullif(btrim(coalesce(p_change_note, '')), '')
    WHERE id = v_latest.id;
    v_ver_id := v_latest.id; v_ver := v_latest.version;
  ELSE
    v_ver := coalesce(v_latest.version, 0) + 1;
    INSERT INTO public.rtm_template_versions (tenant_id, template_id, version, content, settings, variables, change_note, created_by)
    VALUES (p_tenant_id, v_id, v_ver, p_content, coalesce(p_settings, '{}'::JSONB), coalesce(p_variables, '[]'::JSONB),
      nullif(btrim(coalesce(p_change_note, '')), ''), auth.uid())
    RETURNING id INTO v_ver_id;
    UPDATE public.rtm_delivery_templates SET latest_version = v_ver WHERE id = v_id;
  END IF;
  RETURN jsonb_build_object('template_id', v_id, 'version_id', v_ver_id, 'version', v_ver);
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION 'A template called "%" already exists in this environment', p_name USING ERRCODE = 'unique_violation';
END;
$$;

CREATE OR REPLACE FUNCTION public.rtm_template_submit(p_tenant_id UUID, p_version_id UUID)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM public.require_permission(p_tenant_id, 'journeys.write');
  UPDATE public.rtm_template_versions SET approval_status = 'pending', submitted_by = auth.uid(), submitted_at = NOW()
  WHERE id = p_version_id AND tenant_id = p_tenant_id AND approval_status IN ('draft', 'rejected');
  IF NOT FOUND THEN RAISE EXCEPTION 'Only a draft or rejected version can be submitted'; END IF;
  PERFORM public._rtm_audit(p_tenant_id, 'submit', 'template_version', p_version_id, '{}'::JSONB);
END;
$$;

CREATE OR REPLACE FUNCTION public.rtm_template_review(p_tenant_id UUID, p_version_id UUID, p_approve BOOLEAN, p_note TEXT)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE v public.rtm_template_versions%ROWTYPE; v_self BOOLEAN;
BEGIN
  PERFORM public.require_permission(p_tenant_id, 'journeys.publish');
  SELECT * INTO v FROM public.rtm_template_versions WHERE id = p_version_id AND tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND OR v.approval_status <> 'pending' THEN RAISE EXCEPTION 'Only a version waiting for approval can be reviewed'; END IF;
  SELECT coalesce((settings->>'rtm_allow_self_approval')::boolean, FALSE) INTO v_self FROM public.tenants WHERE id = p_tenant_id;
  IF p_approve AND v.submitted_by = auth.uid() AND NOT v_self THEN
    RAISE EXCEPTION 'Another member must approve this version (maker–checker). An admin can allow self-approval in RTM settings.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_approve THEN
    UPDATE public.rtm_template_versions SET approval_status = 'superseded'
    WHERE template_id = v.template_id AND approval_status = 'approved';
    UPDATE public.rtm_template_versions SET approval_status = 'approved', reviewed_by = auth.uid(), reviewed_at = NOW(),
      review_note = nullif(btrim(coalesce(p_note, '')), '') WHERE id = v.id;
    UPDATE public.rtm_delivery_templates SET approved_version_id = v.id WHERE id = v.template_id;
  ELSE
    UPDATE public.rtm_template_versions SET approval_status = 'rejected', reviewed_by = auth.uid(), reviewed_at = NOW(),
      review_note = nullif(btrim(coalesce(p_note, '')), '') WHERE id = v.id;
  END IF;
  PERFORM public._rtm_audit(p_tenant_id, CASE WHEN p_approve THEN 'approve' ELSE 'reject' END, 'template_version', v.id,
    jsonb_build_object('template_id', v.template_id, 'version', v.version, 'note', p_note));
END;
$$;

CREATE OR REPLACE FUNCTION public.rtm_template_set_status(p_tenant_id UUID, p_id UUID, p_status TEXT)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE t public.rtm_delivery_templates%ROWTYPE;
BEGIN
  IF p_status NOT IN ('active', 'inactive') THEN RAISE EXCEPTION 'Invalid status'; END IF;
  PERFORM public.require_permission(p_tenant_id, CASE WHEN p_status = 'active' THEN 'journeys.publish' ELSE 'journeys.write' END);
  SELECT * INTO t FROM public.rtm_delivery_templates WHERE id = p_id AND tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Template not found'; END IF;
  IF p_status = 'active' AND t.approved_version_id IS NULL THEN
    RAISE EXCEPTION 'Approve a version before activating this template' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.rtm_delivery_templates SET status = p_status WHERE id = p_id;
  PERFORM public._rtm_audit(p_tenant_id, 'set_status', 'template', p_id, jsonb_build_object('status', p_status));
END;
$$;

CREATE OR REPLACE FUNCTION public.rtm_template_delete(p_tenant_id UUID, p_id UUID)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE v_name TEXT;
BEGIN
  PERFORM public.require_permission(p_tenant_id, 'journeys.write');
  -- approved_version_id → versions FK would block the cascade order; clear it first.
  UPDATE public.rtm_delivery_templates SET approved_version_id = NULL WHERE id = p_id AND tenant_id = p_tenant_id RETURNING name INTO v_name;
  IF NOT FOUND THEN RAISE EXCEPTION 'Template not found'; END IF;
  DELETE FROM public.rtm_delivery_templates WHERE id = p_id AND tenant_id = p_tenant_id;
  PERFORM public._rtm_audit(p_tenant_id, 'delete', 'template', p_id, jsonb_build_object('name', v_name));
END;
$$;

-- ---------------------------------------------------------------------------- mappings
CREATE OR REPLACE FUNCTION public.rtm_mapping_list(p_tenant_id UUID, p_environment TEXT)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM public.require_permission(p_tenant_id, 'journeys.read');
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object('id', m.id, 'event_type_id', m.event_type_id, 'event_name', et.event_name,
      'template_id', m.template_id, 'template_name', t.name, 'channel', t.channel, 'template_status', t.status,
      'approved', t.approved_version_id IS NOT NULL, 'priority', m.priority, 'condition', m.condition, 'status', m.status,
      'updated_at', m.updated_at) ORDER BY et.event_name, m.priority, t.name)
    FROM public.rtm_event_mappings m
    JOIN public.rtm_event_types et ON et.id = m.event_type_id
    JOIN public.rtm_delivery_templates t ON t.id = m.template_id
    WHERE m.tenant_id = p_tenant_id AND m.environment = coalesce(nullif(p_environment, ''), 'production')), '[]'::JSONB);
END;
$$;

CREATE OR REPLACE FUNCTION public.rtm_mapping_save(
  p_tenant_id UUID, p_environment TEXT, p_id UUID, p_event_type_id UUID, p_template_id UUID, p_priority INT, p_condition JSONB, p_status TEXT
)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE v_env TEXT := coalesce(nullif(p_environment, ''), 'production'); v_id UUID := p_id; r JSONB;
BEGIN
  PERFORM public.require_permission(p_tenant_id, 'journeys.write');
  IF NOT EXISTS (SELECT 1 FROM public.rtm_event_types WHERE id = p_event_type_id AND tenant_id = p_tenant_id AND environment = v_env) THEN
    RAISE EXCEPTION 'Event not found in this environment';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.rtm_delivery_templates WHERE id = p_template_id AND tenant_id = p_tenant_id AND environment = v_env) THEN
    RAISE EXCEPTION 'Template not found in this environment';
  END IF;
  IF p_condition IS NOT NULL THEN
    IF jsonb_typeof(p_condition) <> 'object' OR jsonb_typeof(p_condition->'rules') <> 'array' OR length(p_condition::text) > 8000 THEN
      RAISE EXCEPTION 'Condition must be { match, rules: [...] }' USING ERRCODE = 'check_violation';
    END IF;
    FOR r IN SELECT * FROM jsonb_array_elements(p_condition->'rules') LOOP
      IF coalesce(r->>'op', '') NOT IN ('eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'in', 'exists', 'not_exists')
         OR coalesce(r->>'path', '') !~ '^[A-Za-z_][A-Za-z0-9_.]{0,200}$' THEN
        RAISE EXCEPTION 'Invalid condition rule %', r::text USING ERRCODE = 'check_violation';
      END IF;
    END LOOP;
    IF jsonb_array_length(p_condition->'rules') = 0 THEN p_condition := NULL; END IF;
  END IF;
  IF v_id IS NULL THEN
    INSERT INTO public.rtm_event_mappings (tenant_id, environment, event_type_id, template_id, priority, condition, status, created_by)
    VALUES (p_tenant_id, v_env, p_event_type_id, p_template_id, coalesce(p_priority, 100), p_condition, coalesce(nullif(p_status, ''), 'active'), auth.uid())
    RETURNING id INTO v_id;
  ELSE
    UPDATE public.rtm_event_mappings SET event_type_id = p_event_type_id, template_id = p_template_id,
      priority = coalesce(p_priority, 100), condition = p_condition, status = coalesce(nullif(p_status, ''), status)
    WHERE id = v_id AND tenant_id = p_tenant_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Mapping not found'; END IF;
  END IF;
  PERFORM public._rtm_audit(p_tenant_id, CASE WHEN p_id IS NULL THEN 'create' ELSE 'update' END, 'mapping', v_id,
    jsonb_build_object('event_type_id', p_event_type_id, 'template_id', p_template_id, 'status', p_status, 'priority', p_priority));
  RETURN v_id;
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION 'This template is already mapped to this event' USING ERRCODE = 'unique_violation';
END;
$$;

CREATE OR REPLACE FUNCTION public.rtm_mapping_delete(p_tenant_id UUID, p_id UUID)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM public.require_permission(p_tenant_id, 'journeys.write');
  DELETE FROM public.rtm_event_mappings WHERE id = p_id AND tenant_id = p_tenant_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Mapping not found'; END IF;
  PERFORM public._rtm_audit(p_tenant_id, 'delete', 'mapping', p_id, '{}'::JSONB);
END;
$$;

-- ---------------------------------------------------------------------------- sources + keys
CREATE OR REPLACE FUNCTION public.rtm_source_list(p_tenant_id UUID, p_environment TEXT)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM public.require_permission(p_tenant_id, 'journeys.read');
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object('id', s.id, 'code', s.code, 'name', s.name, 'description', s.description,
      'status', s.status, 'allowed_events', s.allowed_events, 'rate_per_second', s.rate_per_second, 'daily_limit', s.daily_limit,
      'created_at', s.created_at,
      'keys', coalesce((SELECT jsonb_agg(jsonb_build_object('id', k.id, 'label', k.label, 'key_prefix', k.key_prefix,
                         'created_at', k.created_at, 'last_used_at', k.last_used_at, 'expires_at', k.expires_at,
                         'revoked_at', k.revoked_at) ORDER BY k.created_at DESC)
                       FROM public.rtm_source_keys k WHERE k.source_id = s.id), '[]'::JSONB)
    ) ORDER BY s.code)
    FROM public.rtm_sources s WHERE s.tenant_id = p_tenant_id AND s.environment = coalesce(nullif(p_environment, ''), 'production')), '[]'::JSONB);
END;
$$;

CREATE OR REPLACE FUNCTION public.rtm_source_save(
  p_tenant_id UUID, p_environment TEXT, p_id UUID, p_code TEXT, p_name TEXT, p_description TEXT, p_status TEXT, p_allowed_events TEXT[]
)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE v_id UUID := p_id;
BEGIN
  PERFORM public.require_permission(p_tenant_id, 'journeys.write');
  IF coalesce(p_code, '') !~ '^[A-Z][A-Z0-9_]{1,63}$' THEN
    RAISE EXCEPTION 'Source code must be UPPER_SNAKE_CASE (e.g. INDIGO_WEBSITE)' USING ERRCODE = 'check_violation';
  END IF;
  IF p_allowed_events IS NOT NULL AND cardinality(p_allowed_events) = 0 THEN p_allowed_events := NULL; END IF;
  IF v_id IS NULL THEN
    INSERT INTO public.rtm_sources (tenant_id, environment, code, name, description, status, allowed_events, created_by)
    VALUES (p_tenant_id, coalesce(nullif(p_environment, ''), 'production'), p_code, btrim(p_name),
      nullif(btrim(coalesce(p_description, '')), ''), coalesce(nullif(p_status, ''), 'active'), p_allowed_events, auth.uid())
    RETURNING id INTO v_id;
  ELSE
    UPDATE public.rtm_sources SET code = p_code, name = btrim(p_name), description = nullif(btrim(coalesce(p_description, '')), ''),
      status = coalesce(nullif(p_status, ''), status), allowed_events = p_allowed_events
    WHERE id = v_id AND tenant_id = p_tenant_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Source not found'; END IF;
  END IF;
  PERFORM public._rtm_audit(p_tenant_id, CASE WHEN p_id IS NULL THEN 'create' ELSE 'update' END, 'source', v_id,
    jsonb_build_object('code', p_code, 'status', p_status));
  RETURN v_id;
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION 'A source called % already exists in this environment', p_code USING ERRCODE = 'unique_violation';
END;
$$;

-- Returns the raw key ONCE. Only its SHA-256 is stored.
CREATE OR REPLACE FUNCTION public.rtm_key_create(p_tenant_id UUID, p_source_id UUID, p_label TEXT, p_expires_at TIMESTAMPTZ DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions, pg_temp
AS $$
DECLARE s public.rtm_sources%ROWTYPE; v_raw TEXT; v_id UUID; v_prefix TEXT;
BEGIN
  PERFORM public.require_permission(p_tenant_id, 'api_keys.manage');
  SELECT * INTO s FROM public.rtm_sources WHERE id = p_source_id AND tenant_id = p_tenant_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Source not found'; END IF;
  IF p_expires_at IS NOT NULL AND p_expires_at <= NOW() THEN RAISE EXCEPTION 'Expiry must be in the future'; END IF;
  IF (SELECT count(*) FROM public.rtm_source_keys WHERE source_id = s.id AND revoked_at IS NULL) >= 5 THEN
    RAISE EXCEPTION 'A source can have at most 5 active keys; revoke one first';
  END IF;
  v_prefix := CASE WHEN s.environment = 'production' THEN 'mrb_live_' ELSE 'mrb_test_' END;
  -- 30 random bytes (240 bits) from pgcrypto, URL-safe base64 (40 characters).
  v_raw := v_prefix || translate(rtrim(encode(gen_random_bytes(30), 'base64'), '='), '+/', '-_');
  INSERT INTO public.rtm_source_keys (tenant_id, environment, source_id, label, key_prefix, key_hash, created_by, expires_at)
  VALUES (p_tenant_id, s.environment, s.id, coalesce(nullif(btrim(coalesce(p_label, '')), ''), 'Key'), left(v_raw, 15),
    encode(sha256(convert_to(v_raw, 'UTF8')), 'hex'), auth.uid(), p_expires_at)
  RETURNING id INTO v_id;
  PERFORM public._rtm_audit(p_tenant_id, 'create', 'source_key', v_id, jsonb_build_object('source', s.code, 'prefix', left(v_raw, 15)));
  RETURN jsonb_build_object('id', v_id, 'key', v_raw, 'key_prefix', left(v_raw, 15));
END;
$$;

CREATE OR REPLACE FUNCTION public.rtm_key_revoke(p_tenant_id UUID, p_key_id UUID)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM public.require_permission(p_tenant_id, 'api_keys.manage');
  UPDATE public.rtm_source_keys SET revoked_at = NOW(), revoked_by = auth.uid()
  WHERE id = p_key_id AND tenant_id = p_tenant_id AND revoked_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Key not found or already revoked'; END IF;
  PERFORM public._rtm_audit(p_tenant_id, 'revoke', 'source_key', p_key_id, '{}'::JSONB);
END;
$$;

-- ---------------------------------------------------------------------------- activity
-- p_filters: { status, event_name, source_code, channel, message_status, error_code, search (eventId / referenceId / customerId),
--              from, to, failed_only, is_test, conditions: [{ path, op, value }] on payload fields (needs customers.read) }
CREATE OR REPLACE FUNCTION public.rtm_event_list(
  p_tenant_id UUID, p_environment TEXT, p_filters JSONB DEFAULT '{}'::JSONB,
  p_before_at TIMESTAMPTZ DEFAULT NULL, p_before_id UUID DEFAULT NULL, p_limit INT DEFAULT 50
)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_env TEXT := coalesce(nullif(p_environment, ''), 'production'); f JSONB := coalesce(p_filters, '{}'::JSONB);
  v_search TEXT := nullif(btrim(coalesce(f->>'search', '')), ''); v_ref UUID; v_lim INT := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_from TIMESTAMPTZ; v_to TIMESTAMPTZ;
BEGIN
  PERFORM public.require_permission(p_tenant_id, 'journeys.read');
  IF jsonb_typeof(f->'conditions') = 'array' AND jsonb_array_length(f->'conditions') > 0 THEN
    IF jsonb_array_length(f->'conditions') > 10 THEN RAISE EXCEPTION 'At most 10 conditions' USING ERRCODE = '22023'; END IF;
    -- payload values can be personal data: filtering on them would let a member without access probe them
    IF NOT public.user_has_permission(p_tenant_id, 'customers.read') THEN
      RAISE EXCEPTION 'Filtering on payload fields needs the View customers permission' USING ERRCODE = '42501';
    END IF;
  END IF;
  BEGIN v_from := (f->>'from')::timestamptz; EXCEPTION WHEN others THEN v_from := NULL; END;
  BEGIN v_to := (f->>'to')::timestamptz; EXCEPTION WHEN others THEN v_to := NULL; END;
  IF v_search ~ '^rtm_evt_[0-9a-f]{32}$' THEN
    v_ref := (substr(v_search, 9, 8) || '-' || substr(v_search, 17, 4) || '-' || substr(v_search, 21, 4) || '-' ||
              substr(v_search, 25, 4) || '-' || substr(v_search, 29, 12))::uuid;
  END IF;
  RETURN coalesce((
    SELECT jsonb_agg(row ORDER BY (row->>'received_at')::timestamptz DESC, row->>'id' DESC) FROM (
      SELECT jsonb_build_object('id', e.id, 'reference_id', public._rtm_ref(e.id), 'received_at', e.received_at,
        'event_name', e.event_name, 'external_event_id', e.external_event_id, 'source_code', e.source_code,
        'customer_ref', CASE WHEN length(e.customer_ref) > 6 THEN '…' || right(e.customer_ref, 4) ELSE e.customer_ref END,
        'status', e.status, 'error_code', e.error_code, 'is_test', e.is_test, 'attempts', e.attempts, 'completed_at', e.completed_at,
        'dispatches', coalesce((SELECT jsonb_agg(jsonb_build_object('template_name', d.template_name, 'channel', d.channel,
                                  'status', d.status, 'error_code', d.error_code) ORDER BY d.template_name)
                                FROM public.rtm_dispatches d WHERE d.event_id = e.id AND d.created_at = e.received_at), '[]'::JSONB)
      ) AS row
      FROM public.rtm_events e
      WHERE e.tenant_id = p_tenant_id AND e.environment = v_env
        AND (v_from IS NULL OR e.received_at >= v_from) AND (v_to IS NULL OR e.received_at <= v_to)
        AND (p_before_at IS NULL OR (e.received_at, e.id) < (p_before_at, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
        AND (nullif(f->>'status', '') IS NULL OR e.status = f->>'status')
        AND (NOT coalesce((f->>'failed_only')::boolean, FALSE) OR e.status IN ('FAILED', 'PARTIAL', 'DEAD_LETTER', 'REJECTED', 'NO_MAPPING'))
        AND (nullif(f->>'event_name', '') IS NULL OR e.event_name = f->>'event_name')
        AND (nullif(f->>'source_code', '') IS NULL OR e.source_code = f->>'source_code')
        AND (nullif(f->>'error_code', '') IS NULL OR e.error_code = f->>'error_code'
             OR EXISTS (SELECT 1 FROM public.rtm_dispatches d WHERE d.event_id = e.id AND d.created_at = e.received_at AND d.error_code = f->>'error_code'))
        AND (f->>'is_test' IS NULL OR e.is_test = (f->>'is_test')::boolean)
        AND (nullif(f->>'channel', '') IS NULL OR EXISTS (SELECT 1 FROM public.rtm_dispatches d
               WHERE d.event_id = e.id AND d.created_at = e.received_at AND d.channel = f->>'channel'))
        AND (v_search IS NULL OR e.id = v_ref OR e.external_event_id = v_search OR e.customer_ref = v_search)
        AND (nullif(f->>'message_status', '') IS NULL OR EXISTS (SELECT 1 FROM public.rtm_dispatches d
               WHERE d.event_id = e.id AND d.created_at = e.received_at AND d.status = f->>'message_status'))
        AND (jsonb_typeof(f->'conditions') IS DISTINCT FROM 'array' OR public._rtm_payload_match(e.payload, f->'conditions'))
      ORDER BY e.received_at DESC, e.id DESC
      LIMIT v_lim
    ) q), '[]'::JSONB);
END;
$$;

CREATE OR REPLACE FUNCTION public.rtm_event_get(p_tenant_id UUID, p_event_id UUID)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE e public.rtm_events%ROWTYPE; v_pii BOOLEAN; r JSONB;
BEGIN
  PERFORM public.require_permission(p_tenant_id, 'journeys.read');
  v_pii := public.user_has_permission(p_tenant_id, 'customers.read');
  SELECT * INTO e FROM public.rtm_events WHERE id = p_event_id AND tenant_id = p_tenant_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Event not found'; END IF;
  SELECT jsonb_build_object(
    'id', e.id, 'reference_id', public._rtm_ref(e.id), 'received_at', e.received_at, 'environment', e.environment,
    'event_name', e.event_name, 'event_type_id', e.event_type_id, 'external_event_id', e.external_event_id,
    'source_code', e.source_code, 'customer_ref', e.customer_ref, 'customer_id', CASE WHEN v_pii THEN e.customer_id END,
    'event_ts', e.event_ts, 'status', e.status, 'error_code', e.error_code, 'error_detail', e.error_detail,
    'validation', e.validation, 'attempts', e.attempts, 'next_attempt_at', e.next_attempt_at, 'is_test', e.is_test,
    'history', e.history, 'completed_at', e.completed_at, 'can_see_pii', v_pii,
    'payload', CASE WHEN v_pii THEN e.payload END, 'payload_masked', e.payload_masked, 'payload_retained', e.payload IS NOT NULL,
    'dispatches', coalesce((SELECT jsonb_agg(jsonb_build_object('id', d.id, 'mapping_id', d.mapping_id, 'template_id', d.template_id,
        'template_name', d.template_name, 'template_version', d.template_version, 'channel', d.channel, 'category', d.category,
        'status', d.status, 'error_code', d.error_code, 'error_detail', d.error_detail, 'recipient_label', d.recipient_label,
        'rendered', CASE WHEN v_pii THEN d.rendered END, 'provider', d.provider, 'provider_ref', d.provider_ref,
        'provider_response', d.provider_response, 'history', d.history, 'queued_at', d.queued_at, 'sent_at', d.sent_at,
        'delivered_at', d.delivered_at, 'failed_at', d.failed_at) ORDER BY d.template_name)
      FROM public.rtm_dispatches d WHERE d.event_id = e.id AND d.created_at = e.received_at), '[]'::JSONB)
  ) INTO r;
  RETURN r;
END;
$$;

-- Failed events grouped by error code (Failed & Retry screen).
CREATE OR REPLACE FUNCTION public.rtm_failure_summary(p_tenant_id UUID, p_environment TEXT, p_since TIMESTAMPTZ DEFAULT NOW() - INTERVAL '7 days')
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE v_env TEXT := coalesce(nullif(p_environment, ''), 'production');
BEGIN
  PERFORM public.require_permission(p_tenant_id, 'journeys.read');
  RETURN jsonb_build_object(
    'events', coalesce((SELECT jsonb_agg(jsonb_build_object('status', status, 'error_code', error_code, 'count', n) ORDER BY n DESC) FROM (
        SELECT status, error_code, count(*) n FROM public.rtm_events
        WHERE tenant_id = p_tenant_id AND environment = v_env AND received_at >= p_since
          AND status IN ('FAILED', 'PARTIAL', 'DEAD_LETTER', 'REJECTED', 'NO_MAPPING')
        GROUP BY status, error_code) q), '[]'::JSONB),
    'messages', coalesce((SELECT jsonb_agg(jsonb_build_object('status', status, 'error_code', error_code, 'channel', channel, 'count', n) ORDER BY n DESC) FROM (
        SELECT status, error_code, channel, count(*) n FROM public.rtm_dispatches
        WHERE tenant_id = p_tenant_id AND environment = v_env AND created_at >= p_since AND status IN ('FAILED', 'SUPPRESSED', 'DEAD_LETTER')
        GROUP BY status, error_code, channel) q), '[]'::JSONB));
END;
$$;

-- Retry failed / partial / dead-lettered events. Messages already handed to a channel are never resent.
CREATE OR REPLACE FUNCTION public.rtm_retry_events(p_tenant_id UUID, p_event_ids UUID[])
RETURNS INT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE r RECORD; n INT := 0; v_who TEXT;
BEGIN
  PERFORM public.require_permission(p_tenant_id, 'journeys.publish');
  IF p_event_ids IS NULL OR cardinality(p_event_ids) = 0 OR cardinality(p_event_ids) > 500 THEN
    RAISE EXCEPTION 'Pick between 1 and 500 events';
  END IF;
  SELECT email INTO v_who FROM auth.users WHERE id = auth.uid();
  FOR r IN
    WITH old AS (
      SELECT id, received_at, status AS old_status FROM public.rtm_events
      WHERE tenant_id = p_tenant_id AND id = ANY (p_event_ids) AND status IN ('FAILED', 'PARTIAL', 'DEAD_LETTER')
        AND event_type_id IS NOT NULL
      FOR UPDATE
    )
    UPDATE public.rtm_events ev SET status = 'RECEIVED', attempts = 0, next_attempt_at = NOW(), lease_until = NULL, completed_at = NULL,
      history = ev.history || jsonb_build_array(jsonb_build_object('stage', 'RETRY_REQUESTED', 'at', NOW(), 'detail', 'by ' || coalesce(v_who, 'a member')))
    FROM old WHERE ev.id = old.id AND ev.received_at = old.received_at
    RETURNING ev.tenant_id, ev.environment, ev.received_at, ev.event_name, old.old_status
  LOOP
    n := n + 1;
    -- The event leaves its final state: take it out of the processed / dead-letter counts.
    PERFORM public._rtm_stat(r.tenant_id, r.environment, r.received_at, r.event_name, '', 'processed', -1);
    IF r.old_status = 'DEAD_LETTER' THEN
      PERFORM public._rtm_stat(r.tenant_id, r.environment, r.received_at, r.event_name, '', 'dead_letter', -1);
    END IF;
  END LOOP;
  IF n > 0 THEN
    PERFORM public._rtm_audit(p_tenant_id, 'retry', 'events', NULL, jsonb_build_object('count', n));
    PERFORM public.rtm_worker_kick();
  END IF;
  RETURN n;
END;
$$;

-- Console "Send test event": same acceptance path as the API, source = console, flagged is_test.
CREATE OR REPLACE FUNCTION public.rtm_console_accept(p_tenant_id UUID, p_environment TEXT, p_envelope JSONB, p_masked JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM public.require_permission(p_tenant_id, 'journeys.publish');
  IF NOT public.tenant_is_active(p_tenant_id) THEN RAISE EXCEPTION 'This workspace is suspended'; END IF;
  IF p_envelope IS NULL OR jsonb_typeof(p_envelope) <> 'object' OR coalesce(p_envelope->>'eventName', '') !~ '^[A-Z][A-Z0-9_]{2,63}$'
     OR jsonb_typeof(p_envelope->'payload') <> 'object' OR length(p_envelope::text) > 65536 THEN
    RAISE EXCEPTION 'Invalid test event' USING ERRCODE = 'check_violation';
  END IF;
  RETURN public._rtm_accept(p_tenant_id, coalesce(nullif(p_environment, ''), 'production'), NULL, 'CONSOLE_TEST', NULL,
    p_envelope - 'source', p_masked, TRUE);
END;
$$;

CREATE OR REPLACE FUNCTION public.rtm_channel_status(p_tenant_id UUID, p_environment TEXT)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE v_env TEXT := coalesce(nullif(p_environment, ''), 'production');
BEGIN
  PERFORM public.require_permission(p_tenant_id, 'journeys.read');
  RETURN jsonb_build_object(
    'web_push', jsonb_build_object('live', TRUE,
      'provider_configured', EXISTS (SELECT 1 FROM public.channel_providers WHERE tenant_id = p_tenant_id AND environment = v_env
                                       AND channel = 'web_push' AND status = 'active'),
      'active_devices', (SELECT count(*) FROM public.web_push_subscribers WHERE tenant_id = p_tenant_id AND environment = v_env
                           AND subscription_status = 'active'),
      'daily_cap', public.web_push_daily_cap(p_tenant_id)),
    'email', jsonb_build_object('live', FALSE), 'sms', jsonb_build_object('live', FALSE),
    'whatsapp', jsonb_build_object('live', FALSE), 'rcs', jsonb_build_object('live', FALSE), 'app_push', jsonb_build_object('live', FALSE),
    'self_approval', coalesce((SELECT (settings->>'rtm_allow_self_approval')::boolean FROM public.tenants WHERE id = p_tenant_id), FALSE));
END;
$$;

CREATE OR REPLACE FUNCTION public.rtm_set_self_approval(p_tenant_id UUID, p_allow BOOLEAN)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM public.require_permission(p_tenant_id, 'settings.manage');
  UPDATE public.tenants SET settings = coalesce(settings, '{}'::JSONB) || jsonb_build_object('rtm_allow_self_approval', coalesce(p_allow, FALSE))
  WHERE id = p_tenant_id;
  PERFORM public._rtm_audit(p_tenant_id, 'set_self_approval', 'workspace', p_tenant_id, jsonb_build_object('allow', p_allow));
END;
$$;

CREATE OR REPLACE FUNCTION public.rtm_audit_list(p_tenant_id UUID, p_limit INT DEFAULT 100)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM public.require_permission(p_tenant_id, 'journeys.read');
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('at', a.at, 'actor', (SELECT email FROM auth.users u WHERE u.id = a.actor),
      'action', a.action, 'entity', a.entity, 'entity_id', a.entity_id, 'detail', a.detail) ORDER BY a.at DESC)
    FROM (SELECT * FROM public.rtm_audit_log WHERE tenant_id = p_tenant_id ORDER BY at DESC LIMIT least(greatest(coalesce(p_limit, 100), 1), 500)) a), '[]'::JSONB);
END;
$$;

-- ---------------------------------------------------------------------------- grants
DO $$
DECLARE f TEXT;
BEGIN
  REVOKE ALL ON FUNCTION public._rtm_version_json(public.rtm_template_versions) FROM PUBLIC;
  REVOKE ALL ON FUNCTION public._rtm_payload_match(JSONB, JSONB) FROM PUBLIC;
  BEGIN EXECUTE 'REVOKE ALL ON FUNCTION public._rtm_payload_match(JSONB, JSONB) FROM anon, authenticated';
  EXCEPTION WHEN undefined_object THEN NULL; END;
  BEGIN EXECUTE 'REVOKE ALL ON FUNCTION public._rtm_version_json(public.rtm_template_versions) FROM anon, authenticated';
  EXCEPTION WHEN undefined_object THEN NULL; END;
  FOREACH f IN ARRAY ARRAY[
    'public.rtm_overview(UUID, TEXT, TIMESTAMPTZ, TIMESTAMPTZ)', 'public.rtm_event_type_list(UUID, TEXT)',
    'public.rtm_event_trends(UUID, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, TEXT, TEXT)',
    'public.rtm_event_type_save(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, JSONB, TEXT[], TEXT)', 'public.rtm_event_type_delete(UUID, UUID)',
    'public.rtm_template_list(UUID, TEXT)', 'public.rtm_template_get(UUID, UUID)',
    'public.rtm_template_save(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, JSONB, JSONB, JSONB, TEXT)',
    'public.rtm_template_submit(UUID, UUID)', 'public.rtm_template_review(UUID, UUID, BOOLEAN, TEXT)',
    'public.rtm_template_set_status(UUID, UUID, TEXT)', 'public.rtm_template_delete(UUID, UUID)',
    'public.rtm_mapping_list(UUID, TEXT)', 'public.rtm_mapping_save(UUID, TEXT, UUID, UUID, UUID, INT, JSONB, TEXT)',
    'public.rtm_mapping_delete(UUID, UUID)', 'public.rtm_source_list(UUID, TEXT)',
    'public.rtm_source_save(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT[])', 'public.rtm_key_create(UUID, UUID, TEXT, TIMESTAMPTZ)',
    'public.rtm_key_revoke(UUID, UUID)', 'public.rtm_event_list(UUID, TEXT, JSONB, TIMESTAMPTZ, UUID, INT)',
    'public.rtm_event_get(UUID, UUID)', 'public.rtm_failure_summary(UUID, TEXT, TIMESTAMPTZ)', 'public.rtm_retry_events(UUID, UUID[])',
    'public.rtm_console_accept(UUID, TEXT, JSONB, JSONB)', 'public.rtm_channel_status(UUID, TEXT)',
    'public.rtm_set_self_approval(UUID, BOOLEAN)', 'public.rtm_audit_list(UUID, INT)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    BEGIN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon', f);
    EXCEPTION WHEN undefined_object THEN NULL; END;
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f);
  END LOOP;
END $$;
