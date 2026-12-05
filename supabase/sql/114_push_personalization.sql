-- =============================================================================
-- MARBEE — 114 · Web Push personalisation in campaigns (D-035)
-- Run after 111 and 113. Re-runnable. Adds one column and functions; replaces campaign_delivery_dispatch (111)
-- and configure_campaign_send_step (113). No data changes.
--
-- Tokens in a Send step's title, body and click link (not icon / image):
--   {{first_name}}           a column of the rows reaching the step; {{first_name|there}} has a fallback
--   {{system.today}}         the send date, e.g. 5 Dec 2026; {{system.today+7}} adds days, {{system.today-3}} goes back
--   {{system.weekday}} {{system.month}} {{system.year}} {{system.time}}
-- Same grammar as supabase/functions/_shared/push-personalization.ts.
--
-- Flow:
--   prepare (pipeline-run-worker) — saves each recipient's values of the used columns on its
--     customer_delivery_log row (campaign_delivery_set_personalization), only those columns, only non-empty;
--   Send now (campaign_delivery_dispatch) — queues the push as before, then fills the tokens of each queued
--     outbox row from that recipient's values and the send time (in the step's time zone), and clears the saved
--     values of every recipient it has handled. Values in a link are percent-encoded.
--
-- Security: the set function is service_role only and writes only rows of a delivery being prepared. Render
-- functions are pure (no table access). Saved values are tenant-scoped like the rest of customer_delivery_log
-- and are cleared at send. A value can never inject a token: filling is one left-to-right pass.
-- Rollback: re-run the dispatch block of sql/111 and all of sql/113, then
--   DROP FUNCTION public.campaign_delivery_set_personalization(UUID, JSONB);
--   DROP FUNCTION public.push_render_content(JSONB, JSONB, TEXT, TEXT);
--   DROP FUNCTION public.push_render_text(TEXT, JSONB, TEXT, BOOLEAN);
--   DROP FUNCTION public.push_token_check(TEXT);
--   DROP FUNCTION public.push_url_encode(TEXT);
--   ALTER TABLE public.customer_delivery_log DROP COLUMN IF EXISTS personalization;
-- =============================================================================

-- ---- 1. Per-recipient values ---------------------------------------------------------
ALTER TABLE public.customer_delivery_log ADD COLUMN IF NOT EXISTS personalization JSONB;

CREATE OR REPLACE FUNCTION public.campaign_delivery_set_personalization(p_delivery_id UUID, p_rows JSONB)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_d RECORD;
  n   INTEGER;
BEGIN
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows) > 5000 THEN
    RAISE EXCEPTION 'rows must be an array of at most 5,000' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO v_d FROM public.deliveries WHERE id = p_delivery_id AND kind = 'campaign';
  IF NOT FOUND OR v_d.status <> 'preparing' THEN
    RAISE EXCEPTION 'delivery is not being prepared' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.customer_delivery_log l
  SET personalization = r.v
  FROM jsonb_to_recordset(p_rows) AS r(c UUID, s UUID, v JSONB)
  WHERE l.delivery_id = v_d.id AND l.tenant_id = v_d.tenant_id
    AND jsonb_typeof(r.v) = 'object' AND length(r.v::text) <= 8000
    AND ((r.c IS NOT NULL AND l.subscriber_id IS NULL AND l.customer_id = r.c)
      OR (r.s IS NOT NULL AND l.subscriber_id = r.s));
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION public.campaign_delivery_set_personalization(UUID, JSONB) FROM PUBLIC;
DO $$ BEGIN EXECUTE 'REVOKE ALL ON FUNCTION public.campaign_delivery_set_personalization(UUID, JSONB) FROM anon, authenticated';
EXCEPTION WHEN undefined_object THEN NULL; END $$;
GRANT EXECUTE ON FUNCTION public.campaign_delivery_set_personalization(UUID, JSONB) TO service_role;

-- ---- 2. Filling tokens -----------------------------------------------------------------
-- Percent-encoding for values placed in a link (RFC 3986 unreserved characters are kept).
CREATE OR REPLACE FUNCTION public.push_url_encode(p TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT coalesce(string_agg(
           CASE WHEN b BETWEEN 48 AND 57 OR b BETWEEN 65 AND 90 OR b BETWEEN 97 AND 122 OR b IN (45, 46, 95, 126)
                THEN chr(b) ELSE '%' || upper(lpad(to_hex(b), 2, '0')) END, '' ORDER BY i), '')
  FROM (SELECT i, get_byte(convert_to(coalesce(p, ''), 'UTF8'), i) AS b
        FROM generate_series(0, octet_length(convert_to(coalesce(p, ''), 'UTF8')) - 1) i) x;
$$;

-- One left-to-right pass: a filled value is never read again for tokens. p_tz must be a valid time zone
-- (callers check it once). Unknown system tokens become empty (the editors refuse them anyway).
CREATE OR REPLACE FUNCTION public.push_render_text(p_text TEXT, p_vars JSONB, p_tz TEXT, p_encode BOOLEAN DEFAULT FALSE)
RETURNS TEXT
LANGUAGE plpgsql
STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  c_re   CONSTANT TEXT := '(\{\{\s*([A-Za-z_][A-Za-z0-9_.]{0,63})\s*(?:([+-])\s*([0-9]{1,4}))?\s*(?:\|([^{}|]{0,100}))?\}\})';
  v_rest TEXT := p_text;
  v_out  TEXT := '';
  v_now  TIMESTAMP;
  v_day  DATE;
  v_name TEXT;
  v_val  TEXT;
  v_pos  INTEGER;
  m      TEXT[];
BEGIN
  IF p_text IS NULL OR position('{{' IN p_text) = 0 THEN
    RETURN p_text;
  END IF;
  v_now := timezone(coalesce(nullif(p_tz, ''), 'UTC'), now());
  LOOP
    m := regexp_match(v_rest, c_re);
    EXIT WHEN m IS NULL;
    v_name := lower(m[2]);
    IF v_name LIKE 'system.%' THEN
      v_day := v_now::date + CASE WHEN v_name = 'system.today' AND m[3] IS NOT NULL
                                  THEN (CASE WHEN m[3] = '-' THEN -1 ELSE 1 END) * least(m[4]::int, 3650) ELSE 0 END;
      v_val := CASE v_name
                 WHEN 'system.today'   THEN to_char(v_day, 'FMDD Mon YYYY')
                 WHEN 'system.weekday' THEN to_char(v_day, 'FMDay')
                 WHEN 'system.month'   THEN to_char(v_day, 'FMMonth')
                 WHEN 'system.year'    THEN to_char(v_day, 'YYYY')
                 WHEN 'system.time'    THEN to_char(v_now, 'HH24:MI')
                 ELSE '' END;
    ELSE
      v_val := btrim(coalesce(p_vars->>m[2], ''));
    END IF;
    IF v_val = '' THEN v_val := btrim(coalesce(m[5], '')); END IF;
    IF p_encode THEN v_val := public.push_url_encode(v_val); END IF;
    v_pos := position(m[1] IN v_rest);
    v_out := v_out || left(v_rest, v_pos - 1) || v_val;
    v_rest := substr(v_rest, v_pos + length(m[1]));
  END LOOP;
  RETURN v_out || v_rest;
END;
$$;

-- The content a device receives. A title that fills to nothing falls back to p_fallback_title; a link that is
-- no longer http(s) is dropped. The time-zone key is removed (it also marks an outbox row as not yet filled).
CREATE OR REPLACE FUNCTION public.push_render_content(p_content JSONB, p_vars JSONB, p_tz TEXT, p_fallback_title TEXT)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_c     JSONB := coalesce(p_content, '{}') - 'personalization_tz';
  v_vars  JSONB := CASE WHEN jsonb_typeof(p_vars) = 'object' THEN p_vars ELSE '{}' END;
  v_title TEXT;
  v_url   TEXT;
BEGIN
  v_title := left(btrim(coalesce(public.push_render_text(v_c->>'title', v_vars, p_tz), '')), 200);
  IF v_title = '' THEN v_title := left(coalesce(nullif(btrim(p_fallback_title), ''), 'Notification'), 200); END IF;
  v_c := jsonb_set(v_c, '{title}', to_jsonb(v_title));
  IF v_c ? 'body' THEN
    v_c := jsonb_set(v_c, '{body}', to_jsonb(left(coalesce(public.push_render_text(v_c->>'body', v_vars, p_tz), ''), 1000)));
  END IF;
  IF v_c ? 'click_url' THEN
    v_url := public.push_render_text(v_c->>'click_url', v_vars, p_tz, TRUE);
    v_c := CASE WHEN v_url ~* '^https?://\S' AND length(v_url) <= 2000 THEN jsonb_set(v_c, '{click_url}', to_jsonb(v_url))
                ELSE v_c - 'click_url' END;
  END IF;
  RETURN v_c;
END;
$$;

-- Editor-side check of a text's tokens: NULL when fine, else the problem. Returns the column names in p_columns.
CREATE OR REPLACE FUNCTION public.push_token_check(p_text TEXT, OUT problem TEXT, OUT columns TEXT[])
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  c_re CONSTANT TEXT := '\{\{\s*([A-Za-z_][A-Za-z0-9_.]{0,63})\s*(?:([+-])\s*([0-9]{1,4}))?\s*(?:\|([^{}|]{0,100}))?\}\}';
  m    TEXT[];
  v_n  TEXT;
BEGIN
  columns := '{}';
  IF p_text IS NULL OR p_text = '' THEN RETURN; END IF;
  IF regexp_replace(p_text, c_re, '', 'g') ~ '\{\{|\}\}' THEN
    problem := 'A personalisation token is not closed or not valid. Tokens look like {{first_name}}.';
    RETURN;
  END IF;
  FOR m IN SELECT regexp_matches(p_text, c_re, 'g') LOOP
    v_n := lower(m[1]);
    IF v_n LIKE 'system.%' THEN
      IF v_n NOT IN ('system.today', 'system.weekday', 'system.month', 'system.year', 'system.time') THEN
        problem := format('{{%s}} is not a system value', m[1]); RETURN;
      END IF;
      IF m[2] IS NOT NULL AND (v_n <> 'system.today' OR m[3]::int > 3650) THEN
        problem := 'Only {{system.today}} can add or subtract days, at most 3,650'; RETURN;
      END IF;
    ELSE
      IF m[2] IS NOT NULL THEN problem := format('{{%s}} cannot add or subtract days', m[1]); RETURN; END IF;
      IF NOT m[1] = ANY (columns) THEN columns := columns || m[1]; END IF;
    END IF;
  END LOOP;
END;
$$;

-- ---- 3. Send now: fill each queued push -------------------------------------------------
CREATE OR REPLACE FUNCTION public.campaign_delivery_dispatch(p_delivery_id UUID, p_max INTEGER DEFAULT 5000)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_d      RECORD;
  v_key    TEXT;
  v_ids    UUID[];
  v_subs   UUID[];
  v_result JSONB := '{}';
  v_today  DATE := CURRENT_DATE;
  v_capped INTEGER := 0;
  v_tz     TEXT;
BEGIN
  SELECT * INTO v_d FROM public.deliveries WHERE id = p_delivery_id AND kind = 'campaign' FOR UPDATE;
  IF NOT FOUND OR v_d.status <> 'sending' THEN
    RETURN jsonb_build_object('skipped', TRUE);
  END IF;
  v_key := 'cdlv:' || v_d.id::text;

  SELECT array_agg(customer_id) INTO v_ids FROM (
    SELECT customer_id FROM public.customer_delivery_log
    WHERE delivery_id = v_d.id AND status = 'pending' AND subscriber_id IS NULL AND customer_id IS NOT NULL
    ORDER BY customer_id
    LIMIT greatest(least(coalesce(p_max, 5000), 50000), 1)
  ) x;
  SELECT array_agg(subscriber_id) INTO v_subs FROM (
    SELECT subscriber_id FROM public.customer_delivery_log
    WHERE delivery_id = v_d.id AND status = 'pending' AND subscriber_id IS NOT NULL
    ORDER BY subscriber_id
    LIMIT 1000
  ) x;

  IF v_ids IS NOT NULL OR v_subs IS NOT NULL THEN
    IF NOT public.tenant_is_active(v_d.tenant_id) THEN
      RETURN jsonb_build_object('held', 'workspace suspended');   -- picked up again by the tick once active
    END IF;
    v_result := public.enqueue_web_push_internal(
      v_d.tenant_id, v_d.environment, coalesce(v_ids, '{}'::UUID[]), coalesce(v_subs, '{}'::UUID[]), v_d.content, v_key,
      v_d.campaign_id, v_d.delivery_key, v_d.name, v_d.provider_id);   -- NULL = the environment default channel
    v_capped := coalesce((v_result->>'capped')::int, 0);

    -- Personalisation (114): fill each newly queued push from its recipient's saved values. Same transaction
    -- as the queueing, so the push-worker never sees an unfilled row.
    IF v_d.content ? 'personalization_tz' THEN
      v_tz := v_d.content->>'personalization_tz';
      IF v_tz IS NULL OR NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = v_tz) THEN v_tz := 'UTC'; END IF;
      UPDATE public.web_push_outbox o
      SET content = public.push_render_content(o.content, l.personalization, v_tz, v_d.name), updated_at = NOW()
      FROM public.customer_delivery_log l
      WHERE o.tenant_id = v_d.tenant_id AND o.environment = v_d.environment AND o.idempotency_key = v_key
        AND o.status = 'queued' AND o.content ? 'personalization_tz'
        AND l.delivery_id = v_d.id AND l.tenant_id = v_d.tenant_id
        AND ((l.subscriber_id IS NULL AND l.customer_id = o.customer_id) OR l.subscriber_id = o.subscriber_id);
      -- Devices with no saved values (no recipient row matched): fallbacks and system values only.
      UPDATE public.web_push_outbox o
      SET content = public.push_render_content(o.content, '{}'::jsonb, v_tz, v_d.name), updated_at = NOW()
      WHERE o.tenant_id = v_d.tenant_id AND o.environment = v_d.environment AND o.idempotency_key = v_key
        AND o.status = 'queued' AND o.content ? 'personalization_tz';
    END IF;
  END IF;

  IF v_ids IS NOT NULL THEN
    -- Queued (at least one device of theirs is in the outbox under this delivery's key).
    UPDATE public.customer_delivery_log l
    SET status = 'sending', reason = 'Queued', updated_at = NOW()
    WHERE l.delivery_id = v_d.id AND l.status = 'pending' AND l.subscriber_id IS NULL AND l.customer_id = ANY (v_ids)
      AND EXISTS (SELECT 1 FROM public.web_push_outbox o
                  WHERE o.tenant_id = v_d.tenant_id AND o.environment = v_d.environment
                    AND o.idempotency_key = v_key AND o.customer_id = l.customer_id);

    -- Not queued: say why.
    UPDATE public.customer_delivery_log l
    SET status = 'failed', updated_at = NOW(),
        reason = CASE
          WHEN EXISTS (SELECT 1 FROM public.exclusions e
                       WHERE e.tenant_id = v_d.tenant_id AND e.customer_id = l.customer_id
                         AND (e.channel IS NULL OR e.channel = 'web_push')
                         AND e.start_date <= v_today AND (e.end_date IS NULL OR e.end_date >= v_today))
            THEN 'Excluded before sending'
          WHEN NOT EXISTS (SELECT 1 FROM public.web_push_subscribers s
                           WHERE s.tenant_id = v_d.tenant_id AND s.environment = v_d.environment
                             AND s.customer_id = l.customer_id AND s.subscription_status = 'active')
           AND NOT EXISTS (SELECT 1 FROM public.customer_identities ci
                           JOIN public.web_push_subscribers s
                             ON s.tenant_id = ci.tenant_id AND s.environment = ci.environment AND s.ecid IS NOT NULL
                            AND (ci.ecid = s.ecid OR ci.anonymous_id = s.ecid)
                           WHERE ci.tenant_id = v_d.tenant_id AND ci.environment = v_d.environment
                             AND ci.customer_id = l.customer_id AND s.subscription_status = 'active')
            THEN 'No active Web Push device at send time'
          WHEN v_capped > 0 THEN 'Daily Web Push limit reached'
          ELSE 'Device already received this delivery'
        END,
        rule = 'Send time check'
    WHERE l.delivery_id = v_d.id AND l.status = 'pending' AND l.subscriber_id IS NULL AND l.customer_id = ANY (v_ids);
  END IF;

  IF v_subs IS NOT NULL THEN
    UPDATE public.customer_delivery_log l
    SET status = 'sending', reason = 'Queued', updated_at = NOW()
    WHERE l.delivery_id = v_d.id AND l.status = 'pending' AND l.subscriber_id = ANY (v_subs)
      AND EXISTS (SELECT 1 FROM public.web_push_outbox o
                  WHERE o.tenant_id = v_d.tenant_id AND o.environment = v_d.environment
                    AND o.idempotency_key = v_key AND o.subscriber_id = l.subscriber_id);

    UPDATE public.customer_delivery_log l
    SET status = 'failed', updated_at = NOW(),
        reason = CASE
          WHEN NOT EXISTS (SELECT 1 FROM public.web_push_subscribers s
                           WHERE s.id = l.subscriber_id AND s.subscription_status = 'active'
                             AND coalesce(s.permission_status, 'granted') = 'granted')
            THEN 'Browser unsubscribed before sending'
          WHEN v_capped > 0 THEN 'Daily Web Push limit reached'
          ELSE 'Device already received this delivery'
        END,
        rule = 'Send time check'
    WHERE l.delivery_id = v_d.id AND l.status = 'pending' AND l.subscriber_id = ANY (v_subs);
  END IF;

  -- Saved personalisation values are only needed until a recipient is queued (or failed): clear them.
  IF v_d.content ? 'personalization_tz' THEN
    UPDATE public.customer_delivery_log
    SET personalization = NULL
    WHERE delivery_id = v_d.id AND tenant_id = v_d.tenant_id AND status <> 'pending' AND personalization IS NOT NULL;
  END IF;

  -- Finished: nobody left to queue and nothing in flight.
  IF NOT EXISTS (SELECT 1 FROM public.customer_delivery_log WHERE delivery_id = v_d.id AND status = 'pending')
     AND NOT EXISTS (SELECT 1 FROM public.web_push_outbox o
                     WHERE o.tenant_id = v_d.tenant_id AND o.environment = v_d.environment
                       AND o.idempotency_key = v_key AND o.status IN ('queued', 'sending')) THEN
    UPDATE public.deliveries SET status = 'sent', completed_at = NOW() WHERE id = v_d.id;
  END IF;

  RETURN v_result || jsonb_build_object('customers', coalesce(cardinality(v_ids), 0), 'devices', coalesce(cardinality(v_subs), 0));
END;
$$;
REVOKE ALL ON FUNCTION public.campaign_delivery_dispatch(UUID, INTEGER) FROM PUBLIC;
DO $$ BEGIN EXECUTE 'REVOKE ALL ON FUNCTION public.campaign_delivery_dispatch(UUID, INTEGER) FROM anon, authenticated';
EXCEPTION WHEN undefined_object THEN NULL; END $$;
GRANT EXECUTE ON FUNCTION public.campaign_delivery_dispatch(UUID, INTEGER) TO service_role;

-- ---- 4. Configure the step from the campaign: tokens allowed (replaces 113) -----------------
CREATE OR REPLACE FUNCTION public.configure_campaign_send_step(
  p_job_id      UUID,
  p_node_id     TEXT,
  p_label       TEXT,
  p_config      JSONB,
  p_delivery_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_job      RECORD;
  v_d        RECORD;
  v_c        JSONB := coalesce(p_config, '{}');
  v_title    TEXT := btrim(coalesce(p_config->>'title', ''));
  v_body     TEXT := btrim(coalesce(p_config->>'body', ''));
  v_url      TEXT := btrim(coalesce(p_config->>'url', ''));
  v_icon     TEXT := btrim(coalesce(p_config->>'icon', ''));
  v_image    TEXT := btrim(coalesce(p_config->>'image', ''));
  v_prov     TEXT := btrim(coalesce(p_config->>'provider_id', ''));
  v_tpl      TEXT := btrim(coalesce(p_config->>'content_template_id', ''));
  v_label    TEXT := left(btrim(coalesce(p_label, '')), 120);
  v_ch_name  TEXT := '';
  v_ch_status TEXT := '';
  v_patch    JSONB;
  v_idx      INTEGER;
  v_fmt      TEXT;
  v_newcfg   JSONB;
  v_updated  BOOLEAN := FALSE;
  v_tz       TEXT := btrim(coalesce(p_config->>'personalization_tz', ''));
  v_chk      RECORD;
  v_cols     TEXT[] := '{}';
  v_tokens   BOOLEAN;
  v_missing  TEXT[];
  v_note     TEXT;
  v_ready    BOOLEAN := FALSE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sign in first' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF jsonb_typeof(v_c) <> 'object' THEN
    RAISE EXCEPTION 'config must be an object' USING ERRCODE = 'check_violation';
  END IF;
  SELECT id, tenant_id, environment, campaign_id, workflow_json INTO v_job FROM public.data_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND OR v_job.campaign_id IS NULL THEN
    RAISE EXCEPTION 'Only a campaign workflow can be configured here' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT public.user_has_permission(v_job.tenant_id, 'journeys.write') THEN
    RAISE EXCEPTION 'You do not have permission to edit campaigns in this workspace' USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Validation (same rules as the Send step in the worker).
  IF v_title = '' THEN RAISE EXCEPTION 'The push needs a title' USING ERRCODE = 'check_violation'; END IF;
  IF length(v_title) > 200 OR length(v_body) > 1000 THEN
    RAISE EXCEPTION 'Title is limited to 200 characters and body to 1,000' USING ERRCODE = 'check_violation';
  END IF;
  IF (v_url <> '' AND v_url !~* '^https?://\S') OR (v_icon <> '' AND v_icon !~* '^https?://\S') OR (v_image <> '' AND v_image !~* '^https?://\S') THEN
    RAISE EXCEPTION 'Links and images must start with http:// or https://' USING ERRCODE = 'check_violation';
  END IF;
  IF length(v_url) > 2000 OR length(v_icon) > 2000 OR length(v_image) > 2000 THEN
    RAISE EXCEPTION 'Links are limited to 2,000 characters' USING ERRCODE = 'check_violation';
  END IF;
  -- Personalisation (114): tokens in title, body and link only.
  IF position('{{' IN v_icon || v_image) > 0 THEN
    RAISE EXCEPTION 'Personalisation is not allowed in the icon or image link' USING ERRCODE = 'check_violation';
  END IF;
  FOR v_chk IN SELECT * FROM unnest(ARRAY[v_title, v_body, v_url]) t, LATERAL public.push_token_check(t) LOOP
    IF v_chk.problem IS NOT NULL THEN
      RAISE EXCEPTION '%', v_chk.problem USING ERRCODE = 'check_violation';
    END IF;
    v_cols := v_cols || ARRAY(SELECT x FROM unnest(v_chk.columns) x WHERE NOT x = ANY (v_cols));
  END LOOP;
  v_tokens := position('{{' IN v_title || v_body || v_url) > 0;
  IF v_tz = '' THEN v_tz := 'UTC'; END IF;
  IF length(v_tz) > 64 OR NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = v_tz) THEN
    RAISE EXCEPTION 'Unknown time zone "%"', left(v_tz, 64) USING ERRCODE = 'check_violation';
  END IF;
  IF v_prov <> '' THEN
    IF v_prov !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'The Web Push channel is not valid. Pick it again.' USING ERRCODE = 'check_violation';
    END IF;
    SELECT name, status INTO v_ch_name, v_ch_status FROM public.channel_providers
    WHERE id = v_prov::uuid AND tenant_id = v_job.tenant_id AND environment = v_job.environment AND channel = 'web_push';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'That Web Push channel does not exist in this workspace' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF v_tpl <> '' AND v_tpl !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'The template is not valid. Pick it again.' USING ERRCODE = 'check_violation';
  END IF;

  -- Only the Web Push step's own keys are written.
  v_patch := jsonb_build_object(
    'provider', 'web',
    'provider_id', v_prov,
    'provider_name', CASE WHEN v_prov = '' THEN '' ELSE coalesce(v_ch_name, '') END,
    'content_template_id', v_tpl,
    'template_name', CASE WHEN v_tpl = '' THEN '' ELSE left(btrim(coalesce(p_config->>'template_name', '')), 200) END,
    'title', v_title, 'body', v_body, 'url', v_url, 'icon', v_icon, 'image', v_image,
    'personalization_tz', v_tz);

  -- 1. The step in its workflow (canvas format: nodes[].data; older format: steps[]).
  SELECT (e.ord - 1)::int INTO v_idx
  FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_job.workflow_json->'nodes') = 'array' THEN v_job.workflow_json->'nodes' ELSE '[]' END)
       WITH ORDINALITY e(n, ord)
  WHERE e.n->>'id' = p_node_id LIMIT 1;
  IF v_idx IS NOT NULL THEN
    v_fmt := 'nodes';
    IF coalesce(v_job.workflow_json->'nodes'->v_idx->'data'->>'stepType', v_job.workflow_json->'nodes'->v_idx->>'type') <> 'action_push' THEN
      RAISE EXCEPTION 'That step is not a Web Push step' USING ERRCODE = 'check_violation';
    END IF;
    v_newcfg := coalesce(v_job.workflow_json->'nodes'->v_idx->'data'->'config', '{}') || v_patch;
    UPDATE public.data_jobs
    SET workflow_json = jsonb_set(
          jsonb_set(workflow_json, ARRAY['nodes', v_idx::text, 'data', 'config'], v_newcfg, TRUE),
          ARRAY['nodes', v_idx::text, 'data', 'label'],
          to_jsonb(CASE WHEN v_label = '' THEN coalesce(workflow_json->'nodes'->v_idx->'data'->>'label', 'Web Push') ELSE v_label END), TRUE),
        updated_at = NOW()
    WHERE id = v_job.id;
  ELSE
    SELECT (e.ord - 1)::int INTO v_idx
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_job.workflow_json->'steps') = 'array' THEN v_job.workflow_json->'steps' ELSE '[]' END)
         WITH ORDINALITY e(n, ord)
    WHERE e.n->>'id' = p_node_id LIMIT 1;
    IF v_idx IS NULL THEN
      RAISE EXCEPTION 'This Send step is no longer in its workflow' USING ERRCODE = 'check_violation';
    END IF;
    IF v_job.workflow_json->'steps'->v_idx->>'type' <> 'action_push' THEN
      RAISE EXCEPTION 'That step is not a Web Push step' USING ERRCODE = 'check_violation';
    END IF;
    v_fmt := 'steps';
    v_newcfg := coalesce(v_job.workflow_json->'steps'->v_idx->'config', '{}') || v_patch;
    UPDATE public.data_jobs
    SET workflow_json = jsonb_set(
          jsonb_set(workflow_json, ARRAY['steps', v_idx::text, 'config'], v_newcfg, TRUE),
          ARRAY['steps', v_idx::text, 'label'],
          to_jsonb(CASE WHEN v_label = '' THEN coalesce(workflow_json->'steps'->v_idx->>'label', 'Web Push') ELSE v_label END), TRUE),
        updated_at = NOW()
    WHERE id = v_job.id;
  END IF;

  -- 2. A Ready delivery of this step sends the new message, through the new channel.
  IF p_delivery_id IS NOT NULL THEN
    SELECT * INTO v_d FROM public.deliveries
    WHERE id = p_delivery_id AND kind = 'campaign' AND job_id = v_job.id AND node_id = p_node_id AND tenant_id = v_job.tenant_id
    FOR UPDATE;
    -- A Ready delivery saved the values of the columns its message used when it was prepared; a column added
    -- now has no values, so the delivery keeps its message and the step change waits for the next run.
    v_ready := FOUND AND v_d.status = 'ready';
    IF v_ready THEN
      v_missing := ARRAY(SELECT x FROM unnest(v_cols) x
                         WHERE NOT x = ANY (ARRAY(SELECT jsonb_array_elements_text(
                           CASE WHEN jsonb_typeof(v_d.stats->'personalization_columns') = 'array' THEN v_d.stats->'personalization_columns' ELSE '[]' END))));
      IF cardinality(v_missing) > 0 THEN
        v_note := format('The ready delivery keeps its message: it was prepared without %s. Run the workflow again to prepare a delivery with the new message.',
                         array_to_string(ARRAY(SELECT '{{' || x || '}}' FROM unnest(v_missing) x), ', '));
      END IF;
    END IF;
    IF v_ready AND v_note IS NULL THEN
      IF v_prov <> '' AND v_ch_status IS DISTINCT FROM 'active' THEN
        RAISE EXCEPTION 'The Web Push channel "%" is disabled. Enable it in Channels or pick another.', v_ch_name USING ERRCODE = 'check_violation';
      END IF;
      UPDATE public.deliveries
      SET content = jsonb_strip_nulls(jsonb_build_object(
            'title', v_title, 'body', v_body,
            'click_url', nullif(v_url, ''), 'icon_url', nullif(v_icon, ''), 'image_url', nullif(v_image, ''),
            'personalization_tz', CASE WHEN v_tokens THEN v_tz END)),
          content_snapshot = CASE WHEN content_snapshot IS NULL THEN NULL
                                  ELSE jsonb_set(content_snapshot, '{node,config}', v_newcfg, TRUE) END,
          provider_id = CASE WHEN v_prov = '' THEN
                          (SELECT id FROM public.channel_providers
                           WHERE tenant_id = v_job.tenant_id AND environment = v_job.environment AND channel = 'web_push' AND is_default
                           LIMIT 1)
                        ELSE v_prov::uuid END,
          stats = (coalesce(stats, '{}') - 'template_id' - 'template_name')
                  || jsonb_build_object('channel_name', CASE WHEN v_prov = '' THEN coalesce(
                       (SELECT name FROM public.channel_providers
                        WHERE tenant_id = v_job.tenant_id AND environment = v_job.environment AND channel = 'web_push' AND is_default LIMIT 1),
                       'Default Web Push channel') ELSE v_ch_name END)
                  || CASE WHEN v_tpl = '' THEN '{}'::jsonb
                          ELSE jsonb_build_object('template_id', v_tpl, 'template_name', v_patch->>'template_name') END,
          name = CASE WHEN v_label = '' THEN name ELSE v_label END
      WHERE id = v_d.id;
      v_updated := TRUE;
    END IF;
  END IF;

  -- 3. Approvals of this step no longer cover it.
  DELETE FROM public.campaign_approvals WHERE journey_id = v_job.campaign_id AND delivery_key = v_job.id::text || ':' || p_node_id;

  INSERT INTO public.audit_logs (tenant_id, environment, user_id, action, resource_type, resource_id, metadata)
  VALUES (v_job.tenant_id, v_job.environment, auth.uid(), 'update', 'journey', v_job.campaign_id,
          jsonb_build_object('summary', format('Configured the Web Push step "%s"%s; it needs approval again',
                                               coalesce(nullif(v_label, ''), 'Web Push'),
                                               CASE WHEN v_updated THEN ' and its ready delivery' ELSE '' END),
                             'job_id', v_job.id, 'node_id', p_node_id, 'delivery_id', p_delivery_id));
  RETURN jsonb_strip_nulls(jsonb_build_object('step', 'updated', 'delivery_updated', v_updated, 'approval', 'pending', 'note', v_note));
END;
$$;
REVOKE ALL ON FUNCTION public.configure_campaign_send_step(UUID, TEXT, TEXT, JSONB, UUID) FROM PUBLIC;
DO $$ BEGIN EXECUTE 'REVOKE ALL ON FUNCTION public.configure_campaign_send_step(UUID, TEXT, TEXT, JSONB, UUID) FROM anon';
EXCEPTION WHEN undefined_object THEN NULL; END $$;
GRANT EXECUTE ON FUNCTION public.configure_campaign_send_step(UUID, TEXT, TEXT, JSONB, UUID) TO authenticated;

-- Render functions are internal helpers.
REVOKE ALL ON FUNCTION public.push_url_encode(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.push_render_text(TEXT, JSONB, TEXT, BOOLEAN) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.push_render_content(JSONB, JSONB, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.push_token_check(TEXT) FROM PUBLIC;
DO $$ BEGIN
  EXECUTE 'REVOKE ALL ON FUNCTION public.push_url_encode(TEXT) FROM anon, authenticated';
  EXECUTE 'REVOKE ALL ON FUNCTION public.push_render_text(TEXT, JSONB, TEXT, BOOLEAN) FROM anon, authenticated';
  EXECUTE 'REVOKE ALL ON FUNCTION public.push_render_content(JSONB, JSONB, TEXT, TEXT) FROM anon, authenticated';
  EXECUTE 'REVOKE ALL ON FUNCTION public.push_token_check(TEXT) FROM anon, authenticated';
EXCEPTION WHEN undefined_object THEN NULL; END $$;

-- Check (one row): expect has_column, fills_name, encodes_link, has_dispatch_fill all TRUE and bad_token not null.
SELECT
  EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'customer_delivery_log' AND column_name = 'personalization') AS has_column,
  public.push_render_text('Hi {{first_name|there}}, {{city|your city}}', '{"first_name":"Asha"}', 'UTC') = 'Hi Asha, your city' AS fills_name,
  public.push_render_text('https://x.co/?n={{n}}', '{"n":"a b&c"}', 'UTC', TRUE) = 'https://x.co/?n=a%20b%26c' AS encodes_link,
  public.push_render_text('{{system.today+1}}', '{}', 'UTC') = to_char(timezone('UTC', now())::date + 1, 'FMDD Mon YYYY') AS adds_days,
  position('push_render_content' IN pg_get_functiondef('public.campaign_delivery_dispatch(uuid, integer)'::regprocedure)) > 0 AS has_dispatch_fill,
  (public.push_token_check('Hi {{system.tomorrow}}')).problem AS bad_token;
