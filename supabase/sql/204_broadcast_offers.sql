-- =============================================================================
-- 204 · Offers and vouchers in Web Push broadcasts (D-075)
--
-- web_push_offer_broadcast_send(…, p_offer): the same broadcast as before (sql/97), but each known customer gets an offer chosen by a decision policy,
-- or one fixed offer, with their own voucher code in the text. Normal broadcasts are untouched.
--   p_offer { "mode": "engine" | "fixed", "policy_slug", "offer_id", "without_offer": "skip" | "plain", "plain": { "title", "body" } }
-- Tokens (title, body, link): {{offer_name}} {{offer_text}} {{offer_value}} {{voucher_code}} {{voucher_expires}} {{first_name}}, each with {{x|instead}}.
--   A customer whose offer cannot fill a token without "instead" counts as "without an offer": nobody receives an empty code.
-- The offers are chosen when it is sent; for a scheduled one 20 minutes before, so budgets and customers are up to date. Large audiences are
-- prepared in parts, every minute. Control group and anonymous devices = "without an offer".
-- decision_message_link / decision_message_sync: which message carried which decision, for shown and clicked. Also for journeys and campaigns.
-- Needs: 95, 97, 114, 176, 200-203. Safe to re-run. Checked with PGlite, one connection; parallel sending is a check on dev.
-- Rollback: SELECT cron.unschedule('marbee-offer-broadcast'); SELECT cron.unschedule('marbee-decision-messages'); DROP TRIGGER offer_broadcast_stopped ON public.web_push_broadcasts;
--   DROP FUNCTION public.web_push_offer_broadcast_send, public.web_push_offer_preview, public.web_push_offer__prepare, public.web_push_offer_tick, public.web_push_offer__stopped,
--     public.web_push_offer__check, public.web_push_offer__vars, public.decision_message_link, public.decision_message_sync;
--   DROP TABLE public.web_push_offer_targets, public.decision_messages; ALTER TABLE public.web_push_broadcasts DROP COLUMN offer, DROP COLUMN offer_state;
-- =============================================================================

ALTER TABLE public.web_push_broadcasts ADD COLUMN IF NOT EXISTS offer JSONB,
  ADD COLUMN IF NOT EXISTS offer_state TEXT CHECK (offer_state IN ('preparing', 'ready', 'stopped'));
CREATE INDEX IF NOT EXISTS idx_wpb_offer_open ON public.web_push_broadcasts (created_at) WHERE offer_state = 'preparing';

CREATE TABLE IF NOT EXISTS public.web_push_offer_targets (       -- who still has to be prepared; emptied while sending
  broadcast_id  UUID NOT NULL REFERENCES public.web_push_broadcasts(id) ON DELETE CASCADE,
  subscriber_id UUID NOT NULL,
  customer_id   UUID,
  PRIMARY KEY (broadcast_id, subscriber_id)
);
CREATE INDEX IF NOT EXISTS idx_wpot_customer ON public.web_push_offer_targets (broadcast_id, customer_id);
CREATE TABLE IF NOT EXISTS public.decision_messages (
  message_id  TEXT NOT NULL,
  tenant_id   UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  decision_id UUID NOT NULL REFERENCES public.customer_decisions(id) ON DELETE CASCADE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, message_id)
);
CREATE INDEX IF NOT EXISTS idx_dm_decision ON public.decision_messages (decision_id);
CREATE INDEX IF NOT EXISTS idx_dm_created ON public.decision_messages (created_at);
DO $$ DECLARE t TEXT; BEGIN
  FOREACH t IN ARRAY ARRAY['web_push_offer_targets', 'decision_messages'] LOOP      -- server only: no policy, no grants for people
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t); EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t); EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
  END LOOP;
END $$;

-- What is wrong with this broadcast? NULL = nothing.
CREATE OR REPLACE FUNCTION public.web_push_offer__check(p_tenant UUID, p_env TEXT, p_offer JSONB, p_content JSONB, p_live BOOLEAN) RETURNS TEXT LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_text TEXT := concat_ws(' ', p_content ->> 'title', p_content ->> 'body', p_content ->> 'click_url'); v_t TEXT; v_pol public.offer_decision_policies%ROWTYPE;
BEGIN
  IF jsonb_typeof(p_offer) IS DISTINCT FROM 'object' OR coalesce(p_offer ->> 'mode', '') NOT IN ('engine', 'fixed') OR coalesce(p_offer ->> 'without_offer', 'skip') NOT IN ('skip', 'plain') THEN RETURN 'The offer settings are not valid'; END IF;
  IF p_offer ->> 'mode' = 'engine' OR coalesce(p_offer ->> 'policy_slug', '') <> '' THEN
    SELECT * INTO v_pol FROM public.offer_decision_policies WHERE tenant_id = p_tenant AND environment = p_env AND slug = p_offer ->> 'policy_slug';
    IF v_pol.id IS NULL THEN RETURN 'Choose a decision policy'; END IF; IF p_live AND v_pol.status <> 'active' THEN RETURN format('The decision policy "%s" is not live', v_pol.name); END IF;
  END IF;
  IF p_offer ->> 'mode' = 'fixed' AND NOT EXISTS (SELECT 1 FROM public.loyalty_offers o WHERE o.id::text = p_offer ->> 'offer_id' AND o.tenant_id = p_tenant AND o.environment = p_env AND (NOT p_live OR o.status = 'active')) THEN RETURN 'Choose a live offer'; END IF;
  IF (p_content - 'title' - 'body' - 'click_url')::text ~ '\{\{' THEN RETURN 'Offer details can be used in the title, the text and the link only'; END IF;
  FOR v_t IN SELECT lower(x[1]) FROM regexp_matches(v_text, '\{\{\s*([^}|\s]*)', 'g') x LOOP
    IF v_t NOT IN ('offer_name', 'offer_text', 'offer_value', 'voucher_code', 'voucher_expires', 'first_name') THEN RETURN format('"{{%s}}" is not known. Use offer_name, offer_text, offer_value, voucher_code, voucher_expires or first_name', left(v_t, 40)); END IF;
  END LOOP;
  IF v_text ~* '\{\{\s*first_name\s*\}\}' THEN RETURN 'Write what to use when a name is unknown, for example {{first_name|there}}'; END IF;
  IF p_offer ->> 'without_offer' = 'plain' THEN
    IF coalesce(btrim(p_offer #>> '{plain,title}'), '') = '' THEN RETURN 'Write a title for customers without an offer'; END IF;
    IF (p_offer -> 'plain')::text ~ '\{\{' THEN RETURN 'The message without an offer is the same for everyone: remove the {{…}} parts'; END IF;
  END IF;
  RETURN NULL;
END $$;

-- The values for one customer; NULL when a token without "instead" would stay empty.
CREATE OR REPLACE FUNCTION public.web_push_offer__vars(p_content JSONB, p_name TEXT, p_text TEXT, p_value NUMERIC, p_code TEXT, p_until TIMESTAMPTZ, p_first TEXT, p_tz TEXT) RETURNS JSONB LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE v JSONB := jsonb_strip_nulls(jsonb_build_object('offer_name', p_name, 'offer_text', p_text, 'offer_value', trim_scale(p_value)::text, 'voucher_code', p_code, 'voucher_expires', to_char(timezone(coalesce(nullif(p_tz, ''), 'UTC'), p_until), 'FMDD Mon YYYY'), 'first_name', nullif(btrim(p_first), '')));
BEGIN
  -- a token may be written in capitals
  SELECT v || coalesce(jsonb_object_agg(x[1], v -> lower(x[1])), '{}') INTO v FROM regexp_matches(concat_ws(' ', p_content ->> 'title', p_content ->> 'body', p_content ->> 'click_url'), '\{\{\s*([A-Za-z_]+)', 'g') x WHERE v ? lower(x[1]);
  IF EXISTS (SELECT 1 FROM regexp_matches(concat_ws(' ', p_content ->> 'title', p_content ->> 'body', p_content ->> 'click_url'), '\{\{\s*([A-Za-z_]+)\s*\}\}', 'g') x WHERE NOT v ? lower(x[1])) THEN RETURN NULL; END IF;
  RETURN v;
END $$;

-- Prepares the next part of one broadcast: decide, write the texts, queue. Returns how many customers are left.
CREATE OR REPLACE FUNCTION public.web_push_offer__prepare(p_id UUID, p_size INT DEFAULT 2000) RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE b public.web_push_broadcasts%ROWTYPE; v_ids UUID[]; v_key TEXT := 'broadcast:' || p_id; v_plain JSONB; v_tz TEXT; v_left INT; r JSONB; r2 JSONB := '{}'; v_total JSONB; v_with INT := 0; v_ctl INT := 0; v_anon BOOLEAN;
BEGIN
  SELECT * INTO b FROM public.web_push_broadcasts WHERE id = p_id AND offer_state = 'preparing' FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN 0; END IF;
  IF b.cancelled_at IS NOT NULL OR NOT public.tenant_is_active(b.tenant_id) THEN
    DELETE FROM public.web_push_offer_targets WHERE broadcast_id = p_id; UPDATE public.web_push_broadcasts SET offer_state = 'stopped', result = result - 'preparing' WHERE id = p_id; RETURN 0; END IF;
  v_tz := coalesce(b.content ->> 'personalization_tz', 'Asia/Kolkata');
  v_ids := ARRAY(SELECT DISTINCT t.customer_id FROM public.web_push_offer_targets t WHERE t.broadcast_id = p_id AND t.customer_id IS NOT NULL ORDER BY 1 LIMIT p_size);
  v_anon := cardinality(v_ids) = 0;           -- known customers first, then the anonymous devices in one go
  CREATE TEMP TABLE IF NOT EXISTS pg_temp._wo_d (customer_id UUID PRIMARY KEY, decision_id UUID, vars JSONB, is_control BOOLEAN) ON COMMIT DROP; TRUNCATE pg_temp._wo_d;
  CREATE TEMP TABLE IF NOT EXISTS pg_temp._wp_targets (subscriber_id UUID PRIMARY KEY, customer_id UUID, excluded BOOLEAN, fresh BOOLEAN) ON COMMIT DROP;
  IF NOT v_anon THEN
    INSERT INTO pg_temp._wo_d SELECT d.customer_id, d.decision_id, CASE WHEN d.offer_id IS NOT NULL THEN public.web_push_offer__vars(b.content, d.offer_name, d.offer_text, d.offer_value, d.voucher_code, d.voucher_expires_at, c.first_name, v_tz) END, d.is_control
      FROM public.decide_actions(b.tenant_id, b.environment, nullif(b.offer ->> 'policy_slug', ''), v_ids, jsonb_strip_nulls(jsonb_build_object('channel', 'web_push', 'only_offers', true, 'send_at', b.scheduled_at, 'offer_id', CASE WHEN b.offer ->> 'mode' = 'fixed' THEN b.offer ->> 'offer_id' END)), v_key) d
      JOIN public.customers c ON c.id = d.customer_id;
    TRUNCATE pg_temp._wp_targets;
    INSERT INTO pg_temp._wp_targets SELECT t.subscriber_id, t.customer_id, FALSE, TRUE FROM public.web_push_offer_targets t JOIN pg_temp._wo_d d ON d.customer_id = t.customer_id WHERE t.broadcast_id = p_id AND d.vars IS NOT NULL;
    r := public.web_push_enqueue_targets(b.tenant_id, b.environment, b.content, v_key, NULL, p_id::text, b.name, NULL, b.scheduled_at);
    -- the text of each customer (same transaction: nothing can leave before this)
    UPDATE public.web_push_outbox o SET content = public.push_render_content(b.content, d.vars, v_tz, b.name) FROM pg_temp._wo_d d
      WHERE o.tenant_id = b.tenant_id AND o.environment = b.environment AND o.idempotency_key = v_key AND o.customer_id = d.customer_id AND d.vars IS NOT NULL AND o.status = 'queued' AND o.delivery_id = p_id::text;
    INSERT INTO public.decision_messages (message_id, tenant_id, decision_id) SELECT o.message_id::text, b.tenant_id, d.decision_id FROM public.web_push_outbox o JOIN pg_temp._wo_d d ON d.customer_id = o.customer_id AND d.vars IS NOT NULL
      WHERE o.tenant_id = b.tenant_id AND o.environment = b.environment AND o.idempotency_key = v_key AND o.status = 'queued' ON CONFLICT DO NOTHING;
    -- chosen, but nothing can be sent (daily limit, or a token that would stay empty): give budget and code back
    PERFORM public.decision__release(b.tenant_id, b.environment, ARRAY(SELECT d.decision_id FROM pg_temp._wo_d d JOIN public.customer_decisions x ON x.id = d.decision_id AND x.arm <> 'none' WHERE NOT EXISTS (SELECT 1 FROM public.decision_messages m WHERE m.decision_id = d.decision_id)), NULL);
    SELECT count(*) FILTER (WHERE EXISTS (SELECT 1 FROM public.decision_messages m WHERE m.decision_id = d.decision_id)), count(*) FILTER (WHERE is_control) INTO v_with, v_ctl FROM pg_temp._wo_d d;
  END IF;
  IF b.offer ->> 'without_offer' = 'plain' THEN
    v_plain := (b.content - 'body') || jsonb_strip_nulls(jsonb_build_object('title', left(b.offer #>> '{plain,title}', 200), 'body', left(b.offer #>> '{plain,body}', 1000)));
    IF v_plain ->> 'click_url' ~ '\{\{' THEN v_plain := v_plain - 'click_url'; END IF;
    TRUNCATE pg_temp._wp_targets;
    INSERT INTO pg_temp._wp_targets SELECT t.subscriber_id, t.customer_id, FALSE, TRUE FROM public.web_push_offer_targets t WHERE t.broadcast_id = p_id
      AND ((v_anon AND t.customer_id IS NULL) OR (NOT v_anon AND t.customer_id = ANY (v_ids) AND NOT EXISTS (SELECT 1 FROM pg_temp._wo_d d WHERE d.customer_id = t.customer_id AND d.vars IS NOT NULL)));
    r2 := public.web_push_enqueue_targets(b.tenant_id, b.environment, v_plain, v_key, NULL, p_id::text, b.name, NULL, b.scheduled_at);
  END IF;
  DELETE FROM public.web_push_offer_targets t WHERE t.broadcast_id = p_id AND (CASE WHEN v_anon THEN t.customer_id IS NULL ELSE t.customer_id = ANY (v_ids) END);
  SELECT count(DISTINCT coalesce(customer_id, subscriber_id)) INTO v_left FROM public.web_push_offer_targets WHERE broadcast_id = p_id;
  v_total := b.result;
  v_total := v_total || jsonb_build_object('queued', coalesce((v_total ->> 'queued')::int, 0) + coalesce((r ->> 'queued')::int, 0) + coalesce((r2 ->> 'queued')::int, 0),
    'excluded', coalesce((v_total ->> 'excluded')::int, 0) + coalesce((r ->> 'excluded')::int, 0) + coalesce((r2 ->> 'excluded')::int, 0), 'capped', coalesce((v_total ->> 'capped')::int, 0) + coalesce((r ->> 'capped')::int, 0) + coalesce((r2 ->> 'capped')::int, 0),
    'with_offer', coalesce((v_total ->> 'with_offer')::int, 0) + v_with, 'without_offer', coalesce((v_total ->> 'without_offer')::int, 0) + coalesce(cardinality(v_ids), 0) - v_with, 'control', coalesce((v_total ->> 'control')::int, 0) + v_ctl);
  UPDATE public.web_push_broadcasts SET result = CASE WHEN v_left = 0 THEN v_total - 'preparing' ELSE v_total END, offer_state = CASE WHEN v_left = 0 THEN 'ready' ELSE 'preparing' END WHERE id = p_id;
  RETURN v_left;
END $$;

-- Every minute. One broadcast that fails never blocks the others.
CREATE OR REPLACE FUNCTION public.web_push_offer_tick(p_seconds INT DEFAULT 40) RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r RECORD; n INT := 0; v_left INT; v_end TIMESTAMPTZ := clock_timestamp() + make_interval(secs => p_seconds);
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('web_push_offer_tick')) THEN RETURN 0; END IF;
  FOR r IN SELECT id FROM public.web_push_broadcasts WHERE offer_state = 'preparing' AND (scheduled_at IS NULL OR scheduled_at <= now() + interval '20 minutes') ORDER BY coalesce((result ->> 'tries')::int, 0), coalesce(scheduled_at, created_at) LIMIT 20 LOOP
    BEGIN
      LOOP v_left := public.web_push_offer__prepare(r.id); n := n + 1; EXIT WHEN v_left = 0 OR clock_timestamp() > v_end; END LOOP;
    EXCEPTION WHEN OTHERS THEN       -- for example: the policy was paused. Tried again for half an hour, then stopped with the reason.
      UPDATE public.web_push_broadcasts SET result = result || jsonb_build_object('problem', left(SQLERRM, 300), 'tries', coalesce((result ->> 'tries')::int, 0) + 1) WHERE id = r.id;
      UPDATE public.web_push_broadcasts SET offer_state = 'stopped', cancelled_at = coalesce(cancelled_at, now()), result = result - 'preparing' WHERE id = r.id AND (result ->> 'tries')::int >= 30;
    END;
    EXIT WHEN clock_timestamp() > v_end;
  END LOOP;
  RETURN n;
END $$;

CREATE OR REPLACE FUNCTION public.web_push_offer_broadcast_send(p_tenant_id UUID, p_environment TEXT, p_client_key UUID, p_name TEXT, p_content JSONB, p_audience JSONB, p_offer JSONB, p_filter JSONB DEFAULT '{}', p_scheduled_at TIMESTAMPTZ DEFAULT NULL, p_folder_path TEXT DEFAULT '/')
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_id UUID; b public.web_push_broadcasts%ROWTYPE; v_name TEXT := left(btrim(coalesce(p_name, '')), 120); v_bad TEXT; n_dev INT; n_ex INT; n_c INT;
BEGIN
  IF auth.uid() IS NULL OR NOT public.user_has_permission(p_tenant_id, 'journeys.publish') OR NOT public.user_has_permission(p_tenant_id, 'offers.decide') THEN RAISE EXCEPTION 'You do not have permission to send offers in this workspace' USING ERRCODE = 'insufficient_privilege'; END IF;
  PERFORM public.loyalty__guard(p_tenant_id, p_environment, 'offers.decide');
  IF p_client_key IS NULL THEN RAISE EXCEPTION 'client key is required' USING ERRCODE = 'check_violation'; END IF;
  IF v_name = '' THEN RAISE EXCEPTION 'broadcast name is required' USING ERRCODE = 'check_violation'; END IF;
  IF jsonb_typeof(p_content) IS DISTINCT FROM 'object' OR coalesce(btrim(p_content ->> 'title'), '') = '' THEN RAISE EXCEPTION 'push title is required' USING ERRCODE = 'check_violation'; END IF;
  IF length(p_content::text) > 8000 OR length(p_offer::text) > 4000 THEN RAISE EXCEPTION 'push content is too large (max 8 KB)' USING ERRCODE = 'check_violation'; END IF;
  IF p_scheduled_at > now() + interval '90 days' THEN RAISE EXCEPTION 'schedule at most 90 days ahead' USING ERRCODE = 'check_violation'; END IF;
  IF NOT public.tenant_is_active(p_tenant_id) THEN RAISE EXCEPTION 'This workspace is suspended' USING ERRCODE = 'insufficient_privilege'; END IF;
  SELECT * INTO b FROM public.web_push_broadcasts WHERE tenant_id = p_tenant_id AND client_key = p_client_key;
  IF FOUND THEN RETURN b.result || jsonb_build_object('broadcast_id', b.id, 'already_sent', true); END IF;
  v_bad := public.web_push_offer__check(p_tenant_id, p_environment, p_offer, p_content, TRUE);
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION '%', v_bad USING ERRCODE = 'check_violation'; END IF;
  INSERT INTO public.web_push_broadcasts (tenant_id, environment, client_key, name, content, audience, scheduled_at, created_by, folder_path, offer, offer_state)
    VALUES (p_tenant_id, p_environment, p_client_key, v_name, p_content, coalesce(p_audience, '{}'), CASE WHEN p_scheduled_at > now() THEN p_scheduled_at END, auth.uid(), public.web_push_folder_norm(p_folder_path), p_offer, 'preparing') RETURNING id INTO v_id;
  n_dev := public.web_push_fill_broadcast_targets(p_tenant_id, p_environment, p_filter, NULL);
  INSERT INTO public.web_push_offer_targets SELECT v_id, t.subscriber_id, t.customer_id FROM pg_temp._wp_targets t WHERE NOT t.excluded AND (t.customer_id IS NOT NULL OR p_offer ->> 'without_offer' = 'plain');
  SELECT count(*) FILTER (WHERE excluded), count(DISTINCT customer_id) INTO n_ex, n_c FROM pg_temp._wp_targets;
  UPDATE public.web_push_broadcasts SET result = jsonb_build_object('devices', n_dev, 'excluded', n_ex, 'queued', 0, 'capped', 0, 'preparing', true) WHERE id = v_id;
  IF p_scheduled_at IS NULL OR p_scheduled_at <= now() THEN
    IF n_c <= 500 THEN WHILE public.web_push_offer__prepare(v_id, 500) > 0 LOOP END LOOP; END IF;      -- small: at once. Larger: the job, within a minute
  END IF;
  SELECT * INTO b FROM public.web_push_broadcasts WHERE id = v_id;
  RETURN b.result || jsonb_build_object('broadcast_id', v_id, 'already_sent', false);
END $$;

-- What would happen? Up to 100 known customers of the audience; nothing is sent, reserved or recorded. Names of customers are not returned.
CREATE OR REPLACE FUNCTION public.web_push_offer_preview(p_tenant_id UUID, p_environment TEXT, p_content JSONB, p_offer JSONB, p_filter JSONB DEFAULT '{}') RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_bad TEXT; v_ids UUID[]; j JSONB;
BEGIN
  PERFORM public.loyalty__guard(p_tenant_id, p_environment, 'loyalty.read');
  IF NOT public.user_has_permission(p_tenant_id, 'customers.read') AND auth.uid() IS NOT NULL THEN RAISE EXCEPTION 'You do not have permission to see customers' USING ERRCODE = 'insufficient_privilege'; END IF;
  v_bad := public.web_push_offer__check(p_tenant_id, p_environment, p_offer, p_content, FALSE); IF v_bad IS NOT NULL THEN RETURN jsonb_build_object('problem', v_bad); END IF;
  PERFORM public.web_push_fill_broadcast_targets(p_tenant_id, p_environment, p_filter, NULL);
  v_ids := ARRAY(SELECT x.customer_id FROM (SELECT DISTINCT t.customer_id FROM pg_temp._wp_targets t WHERE t.customer_id IS NOT NULL AND NOT t.excluded) x ORDER BY md5(x.customer_id::text) LIMIT 100);
  IF cardinality(v_ids) = 0 THEN RETURN '{"checked": 0, "with_offer": 0, "control": 0, "offers": [], "reasons": [], "examples": []}'; END IF;
  WITH d AS (SELECT d.*, CASE WHEN d.offer_id IS NOT NULL THEN public.web_push_offer__vars(p_content, d.offer_name, d.offer_text, d.offer_value, CASE WHEN o.voucher_campaign_id IS NOT NULL THEN coalesce(d.voucher_code, 'YOURCODE') END, CASE WHEN o.voucher_campaign_id IS NOT NULL THEN now() + interval '14 days' END, 'Asha', 'Asia/Kolkata') END AS vars
      FROM public.decide_actions(p_tenant_id, p_environment, nullif(p_offer ->> 'policy_slug', ''), v_ids, jsonb_strip_nulls(jsonb_build_object('channel', 'web_push', 'only_offers', true, 'offer_id', CASE WHEN p_offer ->> 'mode' = 'fixed' THEN p_offer ->> 'offer_id' END)), NULL, TRUE) d LEFT JOIN public.loyalty_offers o ON o.id = d.offer_id)
  SELECT jsonb_build_object('checked', count(*), 'with_offer', count(*) FILTER (WHERE vars IS NOT NULL), 'control', count(*) FILTER (WHERE is_control), 'empty_token', count(*) FILTER (WHERE offer_id IS NOT NULL AND vars IS NULL),
    'offers', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.n DESC), '[]') FROM (SELECT offer_name AS name, count(*) AS n FROM d WHERE vars IS NOT NULL GROUP BY 1) x),
    'reasons', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.n DESC), '[]') FROM (SELECT reason_text AS text, count(*) AS n FROM d WHERE offer_id IS NULL GROUP BY 1) x),
    'examples', (SELECT coalesce(jsonb_agg(public.push_render_content(p_content, x.vars, 'Asia/Kolkata', 'Notification')), '[]') FROM (SELECT DISTINCT ON (offer_name) vars FROM d WHERE vars IS NOT NULL ORDER BY offer_name LIMIT 3) x)) INTO j FROM d;
  RETURN j;
END $$;

-- Cancelled or deleted: what has not gone out gives its budget and code back. If nothing went out, the whole broadcast never counts in results.
CREATE OR REPLACE FUNCTION public.web_push_offer__stopped() RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_key TEXT := 'broadcast:' || OLD.id;
BEGIN
  IF OLD.offer IS NULL OR (TG_OP = 'UPDATE' AND (OLD.cancelled_at IS NOT NULL OR NEW.cancelled_at IS NULL)) THEN RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END; END IF;
  DELETE FROM public.web_push_offer_targets WHERE broadcast_id = OLD.id;
  IF EXISTS (SELECT 1 FROM public.web_push_outbox o WHERE o.tenant_id = OLD.tenant_id AND o.delivery_id = OLD.id::text AND o.status IN ('sending', 'delivered')) THEN
    PERFORM public.decision__release(OLD.tenant_id, OLD.environment, ARRAY(SELECT m.decision_id FROM public.web_push_outbox o JOIN public.decision_messages m ON m.tenant_id = o.tenant_id AND m.message_id = o.message_id::text
      WHERE o.tenant_id = OLD.tenant_id AND o.delivery_id = OLD.id::text GROUP BY 1 HAVING bool_and(o.status = 'skipped')), NULL);
  ELSE PERFORM public.decision__release(OLD.tenant_id, OLD.environment, NULL, v_key);
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  NEW.offer_state := 'stopped'; NEW.result := NEW.result - 'preparing'; RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS offer_broadcast_stopped ON public.web_push_broadcasts;
CREATE TRIGGER offer_broadcast_stopped BEFORE DELETE OR UPDATE OF cancelled_at ON public.web_push_broadcasts FOR EACH ROW EXECUTE FUNCTION public.web_push_offer__stopped();

-- ---- Which message carried which decision ------------------------------------------------------------------------
-- For the server code of campaigns and journeys: [{ "message_id": …, "decision_id": … }], at most 5,000.
CREATE OR REPLACE FUNCTION public.decision_message_link(p_tenant_id UUID, p_environment TEXT, p_rows JSONB) RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n INT;
BEGIN
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rows) > 5000 THEN RAISE EXCEPTION 'rows must be a list of at most 5,000' USING ERRCODE = 'check_violation'; END IF;
  INSERT INTO public.decision_messages (message_id, tenant_id, decision_id) SELECT left(r.message_id, 200), p_tenant_id, d.id FROM jsonb_to_recordset(p_rows) AS r(message_id TEXT, decision_id UUID)
    JOIN public.customer_decisions d ON d.id = r.decision_id AND d.tenant_id = p_tenant_id AND d.environment = p_environment WHERE coalesce(r.message_id, '') <> '' ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT; RETURN n;
END $$;

CREATE OR REPLACE FUNCTION public.decision_message_sync(p_since INTERVAL DEFAULT interval '2 hours') RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n INT; r RECORD;
BEGIN
  -- Campaign workflows: the Decision Engine step decides with the key 'run:<run>:<step>'; the messages of that run carry those offers.
  FOR r IN SELECT d.run_id, d.tenant_id, d.environment, bool_and(d.status IN ('sent', 'cancelled', 'failed') AND coalesce(d.completed_at, d.created_at) < now() - interval '10 minutes') AS done FROM public.deliveries d
      WHERE d.run_id IS NOT NULL AND d.created_at > now() - interval '45 days' AND EXISTS (SELECT 1 FROM public.customer_decisions x WHERE x.tenant_id = d.tenant_id AND x.environment = d.environment AND x.request_key LIKE 'run:' || d.run_id || ':%' AND x.status = 'reserved') GROUP BY 1, 2, 3 LIMIT 200 LOOP
    INSERT INTO public.decision_messages (message_id, tenant_id, decision_id)
      SELECT DISTINCT ON (l.message_id) l.message_id, r.tenant_id, x.id FROM public.deliveries d JOIN public.customer_delivery_log l ON l.delivery_id = d.id AND l.message_id IS NOT NULL
        JOIN public.customer_decisions x ON x.tenant_id = r.tenant_id AND x.environment = r.environment AND x.request_key LIKE 'run:' || r.run_id || ':%' AND x.customer_id = l.customer_id AND x.arm <> 'none'
      WHERE d.run_id = r.run_id AND d.tenant_id = r.tenant_id ORDER BY l.message_id, x.decided_at DESC ON CONFLICT DO NOTHING;
    IF r.done THEN       -- every message of the run is finished: offers that no message carried give budget and code back
      PERFORM public.decision__release(r.tenant_id, r.environment, ARRAY(SELECT x.id FROM public.customer_decisions x WHERE x.tenant_id = r.tenant_id AND x.environment = r.environment AND x.request_key LIKE 'run:' || r.run_id || ':%' AND x.status = 'reserved' AND x.arm <> 'none'
        AND NOT EXISTS (SELECT 1 FROM public.decision_messages m WHERE m.decision_id = x.id)), NULL);
    END IF;
  END LOOP;
  WITH e AS (SELECT m.decision_id, min(e.timestamp) FILTER (WHERE e.event IN ('delivered', 'opened', 'clicked')) AS shown, min(e.timestamp) FILTER (WHERE e.event = 'clicked') AS clicked
      FROM (SELECT DISTINCT tenant_id FROM public.decision_messages WHERE created_at > now() - interval '45 days') t JOIN public.engagement_log e ON e.tenant_id = t.tenant_id AND e.timestamp > now() - p_since
      JOIN public.decision_messages m ON m.tenant_id = e.tenant_id AND m.message_id = e.message_id WHERE e.event IN ('delivered', 'opened', 'clicked') GROUP BY 1)
  UPDATE public.customer_decisions d SET shown_at = least(d.shown_at, e.shown), clicked_at = least(d.clicked_at, e.clicked), status = CASE WHEN d.status = 'reserved' THEN 'confirmed' ELSE d.status END
  FROM e WHERE d.id = e.decision_id AND ((d.shown_at, d.clicked_at) IS DISTINCT FROM (least(d.shown_at, e.shown), least(d.clicked_at, e.clicked)) OR d.status = 'reserved');
  GET DIAGNOSTICS n = ROW_COUNT;
  DELETE FROM public.decision_messages WHERE created_at < now() - interval '180 days';
  RETURN n;
END $$;

DO $$
DECLARE f RECORD;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname AS n FROM pg_proc p JOIN pg_namespace s ON s.oid = p.pronamespace WHERE s.nspname = 'public'
      AND p.proname IN ('web_push_offer__check', 'web_push_offer__vars', 'web_push_offer__prepare', 'web_push_offer_tick', 'web_push_offer_broadcast_send', 'web_push_offer_preview', 'web_push_offer__stopped', 'decision_message_link', 'decision_message_sync') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig); EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
    IF f.n IN ('web_push_offer_broadcast_send', 'web_push_offer_preview') THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig); END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('marbee-offer-broadcast', '* * * * *', 'SELECT public.web_push_offer_tick()');
    PERFORM cron.schedule('marbee-decision-messages', '*/10 * * * *', 'SELECT public.decision_message_sync()');
  END IF;
END $$;
