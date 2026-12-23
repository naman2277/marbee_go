-- =============================================================================
-- 183 · Four ways to start a journey (D-083)
--
--   Audience Entry   people who are in an audience, and people who join it later (read again every 15 minutes)
--   Event Trigger    an event happens (script 181, unchanged)
--   Form Lead        somebody submits a live Marbee form
--   Chatbot Lead     somebody gives their details to a live Marbee chatbot
--
-- A form or chatbot reaches the engine as an event of its own: 'marbee.form:<id>' and 'marbee.chatbot:<id>'. Only forms and
-- chatbots a journey listens to are written down, and only when the person is known as a customer.
--
-- Forms: script 14 lets the public key add rows to form_submissions with any customer id. Such rows do NOT start a journey;
-- only submissions that the form-submit function accepted (it checks the form, spam and the person) do.
-- Chatbots: a chat is finished when the visitor ends it. Visitors often just close the page, so chats of chatbots that a
-- journey listens to are finished here once they were silent for the chatbot's own time-out. That also saves their details.
--
-- Replaces journey__check_step and journey__next_entry of 181: run this again after running 181 again.
-- Run after 181. Re-runnable. No data changes when it runs. No function to deploy.
--
-- ROLLBACK (journeys that start from a form or chatbot get nobody new; then run 181 again for its two functions):
--ROLLBACK DROP TRIGGER IF EXISTS trg_journey_form_lead ON public.form_submissions;
--ROLLBACK DROP TRIGGER IF EXISTS trg_journey_chatbot_lead ON public.mb_chatbot_conversations;
--ROLLBACK DROP TRIGGER IF EXISTS trg_journey_chatbot_saved ON public.mb_chatbot_captured_data;
--ROLLBACK DO $r$ BEGIN PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'marbee_journey_chats'; EXCEPTION WHEN others THEN NULL; END $r$;
--ROLLBACK DROP FUNCTION IF EXISTS public.journey_capture_form(), public.journey_capture_chatbot(), public.journey__close_silent_chats(INT), public.journey__chat_lead(UUID), public.journey__save_chat_person(UUID);
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Forms
-- ---------------------------------------------------------------------------
-- Never raises: saving a form must not depend on journeys.
CREATE OR REPLACE FUNCTION public.journey_capture_form()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE f RECORD; props JSONB;
BEGIN
  IF NEW.customer_id IS NULL OR coalesce(current_setting('role', TRUE), '') IN ('anon', 'authenticated') THEN RETURN NULL; END IF;
  SELECT x.tenant_id, x.environment INTO f FROM public.forms x WHERE x.id = NEW.form_id AND x.tenant_id = NEW.tenant_id AND x.status = 'published';
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM public.journey_listeners l WHERE l.tenant_id = f.tenant_id AND l.environment = f.environment AND l.event_type = 'marbee.form:' || NEW.form_id) THEN RETURN NULL; END IF;
  -- Answers with several choices become one text. Encrypted answers stay out of journeys.
  SELECT coalesce(jsonb_object_agg(d.key, CASE WHEN jsonb_typeof(d.value) = 'array' THEN to_jsonb((SELECT string_agg(i, ', ') FROM jsonb_array_elements_text(d.value) i)) ELSE d.value END), '{}') INTO props
  FROM jsonb_each(CASE WHEN jsonb_typeof(NEW.data) = 'object' THEN NEW.data ELSE '{}' END) d WHERE d.value #>> '{}' NOT LIKE 'mbe1.%';
  INSERT INTO public.journey_event_inbox (tenant_id, environment, customer_id, event_type, event_id, properties, at)
  VALUES (f.tenant_id, f.environment, NEW.customer_id, 'marbee.form:' || NEW.form_id, NEW.id, CASE WHEN length(props::text) < 32000 THEN props ELSE '{}' END, now())
  ON CONFLICT (event_id) DO NOTHING;
  RETURN NULL;
EXCEPTION WHEN others THEN RAISE WARNING 'journey_capture_form: %', SQLERRM; RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_journey_form_lead ON public.form_submissions;
CREATE TRIGGER trg_journey_form_lead AFTER INSERT ON public.form_submissions FOR EACH ROW EXECUTE FUNCTION public.journey_capture_form();

-- ---------------------------------------------------------------------------
-- 2. Chatbots
-- ---------------------------------------------------------------------------
-- One finished chat. The person is saved as a customer by script 80 or, a moment later, by the chatbot function, so this is
-- asked both when the chat ends and when its details are marked as saved. One chat starts a journey once.
CREATE OR REPLACE FUNCTION public.journey__chat_lead(p_conversation UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v RECORD; props JSONB; ref JSONB; who UUID;
BEGIN
  SELECT x.tenant_id, x.environment, c.customer_id, 'marbee.chatbot:' || x.id AS ev INTO v FROM public.mb_chatbot_conversations c JOIN public.mb_chatbots x ON x.id = c.chatbot_id AND x.tenant_id = c.tenant_id
  WHERE c.id = p_conversation AND c.status = 'completed' AND x.status = 'published';
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM public.journey_listeners l WHERE l.tenant_id = v.tenant_id AND l.environment = v.environment AND l.event_type = v.ev) THEN RETURN; END IF;
  SELECT jsonb_object_agg(d.field_name, d.v),
         jsonb_strip_nulls(jsonb_build_object('email', min(d.v) FILTER (WHERE d.data_type = 'email' OR lower(d.field_name) = 'email'),
                                              'mobile', min(d.v) FILTER (WHERE d.data_type = 'phone' OR lower(d.field_name) IN ('mobile', 'phone'))))
  INTO props, ref
  FROM (SELECT c.field_name, c.data_type, coalesce(nullif(btrim(c.normalized_value), ''), btrim(c.field_value)) AS v FROM public.mb_chatbot_captured_data c WHERE c.conversation_id = p_conversation) d WHERE d.v <> '';
  IF props IS NULL THEN RETURN; END IF;  -- they only chatted
  who := v.customer_id;
  IF who IS NULL AND ref <> '{}' THEN who := (public.identity_link(v.tenant_id, v.environment, ref, NULL, 'chatbot') ->> 'customer_id')::uuid; END IF;
  IF who IS NULL OR EXISTS (SELECT 1 FROM public.journey_instances i WHERE i.customer_id = who AND i.entry_event_id = p_conversation) THEN RETURN; END IF;
  INSERT INTO public.journey_event_inbox (tenant_id, environment, customer_id, event_type, event_id, properties, at)
  VALUES (v.tenant_id, v.environment, who, v.ev, p_conversation, CASE WHEN length(props::text) < 32000 THEN props ELSE '{}' END, now())
  ON CONFLICT (event_id) DO NOTHING;
END $$;

-- Never raises: a chat must not depend on journeys.
CREATE OR REPLACE FUNCTION public.journey_capture_chatbot()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.journey__chat_lead((CASE WHEN TG_TABLE_NAME = 'mb_chatbot_captured_data' THEN to_jsonb(NEW) ->> 'conversation_id' ELSE to_jsonb(NEW) ->> 'id' END)::uuid);
  RETURN NULL;
EXCEPTION WHEN others THEN RAISE WARNING 'journey_capture_chatbot: %', SQLERRM; RETURN NULL;
END $$;
-- Triggers run in order of name: this one after trg_chatbot_schema_mapping_on_complete (80).
DROP TRIGGER IF EXISTS trg_journey_chatbot_lead ON public.mb_chatbot_conversations;
CREATE TRIGGER trg_journey_chatbot_lead AFTER UPDATE OF status ON public.mb_chatbot_conversations FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status AND NEW.status = 'completed') EXECUTE FUNCTION public.journey_capture_chatbot();
DROP TRIGGER IF EXISTS trg_journey_chatbot_saved ON public.mb_chatbot_captured_data;
CREATE TRIGGER trg_journey_chatbot_saved AFTER UPDATE OF mapped_status ON public.mb_chatbot_captured_data FOR EACH ROW
  WHEN (OLD.mapped_status IS DISTINCT FROM NEW.mapped_status AND NEW.mapped_status = 'mapped') EXECUTE FUNCTION public.journey_capture_chatbot();

-- Save somebody new from a chat that was finished here. Script 80 cannot add a new customer (it inserts a row without an id) and
-- the chatbot function, which can, does not run for these chats. Only chatbots that save to customers and may add people.
CREATE OR REPLACE FUNCTION public.journey__save_chat_person(p_conversation UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE b RECORD; vals JSONB; cols TEXT;
BEGIN
  SELECT x.* INTO b FROM public.mb_chatbot_conversations c JOIN public.mb_chatbots x ON x.id = c.chatbot_id JOIN public.schema_definitions s ON s.id = x.target_schema_id
  WHERE c.id = p_conversation AND s.table_name = 'customers' AND s.status NOT IN ('draft', 'archived') AND coalesce(x.insert_mode, 'upsert') <> 'update';
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM public.mb_chatbot_captured_data d WHERE d.conversation_id = p_conversation AND d.mapped_status = 'failed') THEN RETURN; END IF;
  SELECT jsonb_object_agg(m.target_field, m.v) INTO vals FROM (
    SELECT f.target_field, public.chatbot_apply_transform(f.transformation, d.field_value, coalesce(f.transformation_config, '{}')) AS v
    FROM public.mb_chatbot_field_mappings f JOIN public.mb_chatbot_captured_data d ON d.conversation_id = p_conversation AND d.field_name = f.source_field_key WHERE f.chatbot_id = b.id) m
  WHERE m.v <> '' AND m.target_field NOT IN ('id', 'tenant_id', 'environment', 'source', 'status', 'deleted_at', 'created_at', 'updated_at')
    AND EXISTS (SELECT 1 FROM information_schema.columns i WHERE i.table_schema = 'public' AND i.table_name = 'customers' AND i.column_name = m.target_field AND i.is_generated = 'NEVER');
  IF coalesce(vals ->> 'email', vals ->> 'mobile') IS NULL
     OR public.identity_link(b.tenant_id, b.environment, jsonb_strip_nulls(jsonb_build_object('email', vals ->> 'email', 'mobile', vals ->> 'mobile')), NULL, 'chatbot') ->> 'reason' IS DISTINCT FROM 'not_found' THEN RETURN; END IF;
  vals := vals || jsonb_build_object('tenant_id', b.tenant_id, 'environment', b.environment, 'source', 'chatbot:' || b.name);
  SELECT string_agg(quote_ident(k), ', ') INTO cols FROM jsonb_object_keys(vals) k;
  EXECUTE format('INSERT INTO public.customers (%s) SELECT %s FROM jsonb_populate_record(NULL::public.customers, $1)', cols, cols) USING vals;
  UPDATE public.mb_chatbot_captured_data SET mapped_status = 'mapped', updated_at = now() WHERE conversation_id = p_conversation AND mapped_status = 'failed';
END $$;

-- Finish chats with details whose visitor went away. Their session ran out at the same moment, so nobody can write in them any more.
CREATE OR REPLACE FUNCTION public.journey__close_silent_chats(p_limit INT DEFAULT 200)
RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v RECORD; n INT := 0;
BEGIN
  FOR v IN
    SELECT c.id FROM (SELECT DISTINCT l.tenant_id, l.environment, l.event_type FROM public.journey_listeners l WHERE l.event_type LIKE 'marbee.chatbot:%') l
    JOIN public.mb_chatbots b ON l.event_type = 'marbee.chatbot:' || b.id AND b.tenant_id = l.tenant_id AND b.environment = l.environment AND b.status = 'published'
    JOIN public.mb_chatbot_conversations c ON c.chatbot_id = b.id AND c.status = 'active'
    WHERE c.last_message_at < now() - make_interval(mins => greatest(coalesce(b.conversation_timeout_minutes, 30), 5)) AND c.last_message_at > now() - interval '24 hours'
      AND EXISTS (SELECT 1 FROM public.mb_chatbot_captured_data d WHERE d.conversation_id = c.id)
    ORDER BY c.last_message_at LIMIT p_limit FOR UPDATE OF c SKIP LOCKED
  LOOP
    BEGIN
      UPDATE public.mb_chatbot_conversations SET status = 'completed', closed_reason = 'idle_timeout', ended_at = now(), updated_at = now() WHERE id = v.id;
      PERFORM public.journey__save_chat_person(v.id);
      n := n + 1;
    EXCEPTION WHEN others THEN RAISE WARNING 'journey__close_silent_chats %: %', v.id, SQLERRM;
    END;
  END LOOP;
  RETURN n;
END $$;

REVOKE ALL ON FUNCTION public.journey_capture_form(), public.journey_capture_chatbot(), public.journey__chat_lead(UUID), public.journey__save_chat_person(UUID), public.journey__close_silent_chats(INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.journey__close_silent_chats(INT) TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Audience: as people join
-- ---------------------------------------------------------------------------
-- As in 181, plus schedule.joins.
CREATE OR REPLACE FUNCTION public.journey__next_entry(p_entry JSONB, p_tz TEXT, p_after TIMESTAMPTZ)
RETURNS TIMESTAMPTZ LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE s JSONB := coalesce(p_entry -> 'schedule', '{}'); m TEXT := coalesce(s ->> 'repeat', 'once'); t TEXT := coalesce(s ->> 'time', '09:00');
  dom INT; mon DATE; r TIMESTAMPTZ;
BEGIN
  CASE m
    WHEN 'hourly' THEN
      -- "As people join": at once when published or started, then every 15 minutes. now() stands still inside a transaction,
      -- so p_after = now() means a reading just happened (or the journey was resumed).
      IF s ->> 'joins' = 'true' THEN RETURN CASE WHEN p_after = now() THEN date_trunc('minute', p_after) + interval '15 minutes' ELSE p_after + interval '1 second' END; END IF;
      RETURN date_trunc('hour', p_after) + interval '1 hour';
    WHEN 'daily' THEN RETURN public.journey__next_time(t, '{}', p_tz, p_after);
    WHEN 'weekly' THEN RETURN public.journey__next_time(t, ARRAY(SELECT jsonb_array_elements_text(coalesce(s -> 'days', '[1]'))::int), p_tz, p_after);
    WHEN 'monthly' THEN
      dom := least(greatest(coalesce((s ->> 'day')::int, 1), 1), 28);
      mon := date_trunc('month', p_after AT TIME ZONE p_tz)::date;
      FOR i IN 0..2 LOOP
        r := (((mon + make_interval(months => i))::date + (dom - 1)) + t::time) AT TIME ZONE p_tz;
        IF r > p_after THEN RETURN r; END IF;
      END LOOP;
      RETURN NULL;
    ELSE RETURN NULL;
  END CASE;
END $$;

-- ---------------------------------------------------------------------------
-- 4. Checks before publishing
-- ---------------------------------------------------------------------------
-- As in 181, plus the start step.
CREATE OR REPLACE FUNCTION public.journey__check_step(p_tenant UUID, p_env TEXT, p_type TEXT, c JSONB, p_nodes JSONB)
RETURNS TEXT[] LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE e TEXT[] := '{}'; k TEXT; x JSONB; n NUMERIC; tok RECORD; pid TEXT; kind TEXT; a RECORD;
BEGIN
  CASE p_type
    WHEN 'send_web_push' THEN
      IF btrim(coalesce(c ->> 'title', '')) = '' THEN e := e || 'Write a title for the message'::text; END IF;
      FOREACH k IN ARRAY ARRAY['title', 'body', 'url'] LOOP
        SELECT * INTO tok FROM public.push_token_check(c ->> k);
        IF tok.problem IS NOT NULL THEN e := e || tok.problem; END IF;
      END LOOP;
      IF coalesce(c ->> 'url', '') <> '' AND c ->> 'url' !~* '^https?://' THEN e := e || 'The link must start with https://'::text; END IF;
      IF concat(c ->> 'icon', c ->> 'image', c ->> 'badge', c ->> 'actions') LIKE '%{{%' THEN e := e || 'Personalisation works in the title, text and link only'::text; END IF;
      IF length(c::text) > 7000 THEN e := e || 'The message is too long'::text; END IF;
      pid := coalesce(c ->> 'provider_id', '');
      IF NOT EXISTS (SELECT 1 FROM public.channel_providers p WHERE p.tenant_id = p_tenant AND p.environment = p_env AND p.channel = 'web_push'
                       AND coalesce(p.status, 'active') = 'active' AND CASE WHEN pid = '' THEN p.is_default ELSE p.id::text = pid END) THEN
        e := e || CASE WHEN pid = '' THEN 'Connect a Web Push channel in Settings > Channels and make it the default, or pick one here' ELSE 'The Web Push channel picked here is switched off or was removed' END;
      END IF;
    WHEN 'entry' THEN
      IF c ->> 'kind' = 'event' AND c ->> 'source' = 'form' THEN
        SELECT f.name, f.status, f.schema_mapping AS m INTO a FROM public.forms f WHERE 'marbee.form:' || f.id = c ->> 'event_type' AND f.tenant_id = p_tenant AND f.environment = p_env;
        IF NOT FOUND THEN e := e || 'Choose the form'::text;
        ELSIF a.status <> 'published' THEN e := e || format('The form "%s" is not live. Publish the form first', a.name);
        ELSIF coalesce(a.m ->> 'storage_target', CASE WHEN coalesce(a.m ->> 'target_schema_slug', '') <> '' THEN 'schema' ELSE 'customer' END) = 'schema' AND coalesce(a.m ->> 'upsert_customer', '') <> 'true' THEN
          e := e || format('The form "%s" does not save people as customers, so nobody could enter. Switch on "Link to Customer 360" in the form', a.name); END IF;
      ELSIF c ->> 'kind' = 'event' AND c ->> 'source' = 'chatbot' THEN
        SELECT b.name, b.status, b.enable_data_capture AS m INTO a FROM public.mb_chatbots b WHERE 'marbee.chatbot:' || b.id = c ->> 'event_type' AND b.tenant_id = p_tenant AND b.environment = p_env;
        IF NOT FOUND THEN e := e || 'Choose the chatbot'::text;
        ELSIF a.status <> 'published' THEN e := e || format('The chatbot "%s" is not live. Publish the chatbot first', a.name);
        ELSIF NOT a.m THEN e := e || format('The chatbot "%s" does not collect details. Switch on data capture in the chatbot', a.name); END IF;
      ELSIF coalesce(c ->> 'kind', 'audience') = 'audience' AND c -> 'schedule' ->> 'joins' = 'true' AND c ->> 'reentry' = 'always' THEN
        -- Everybody still in the audience would start again right after finishing.
        e := e || 'People enter when they join, so choose "Never" or "Yes, after some days" for entering again'::text;
      END IF;
    WHEN 'wait' THEN
      IF public.journey__interval(c ->> 'value', c ->> 'unit') IS NULL OR (c ->> 'value')::int < 1 THEN e := e || 'Choose how long to wait (a whole number, 1 or more)'::text;
      ELSIF public.journey__interval(c ->> 'value', c ->> 'unit') > interval '366 days' THEN e := e || 'A wait can be at most one year'::text; END IF;
    WHEN 'wait_until' THEN
      IF c ->> 'mode' = 'time' THEN
        IF coalesce(c ->> 'time', '') !~ '^([01]\d|2[0-3]):[0-5]\d$' THEN e := e || 'Choose a time of day'::text; END IF;
        IF c ? 'days' AND c -> 'days' <> 'null' AND NOT public.journey__days_ok(c -> 'days') THEN e := e || 'Choose the weekdays again'::text; END IF;
      ELSIF public.journey__local_ts(c ->> 'at', 'UTC') IS NULL THEN e := e || 'Choose a date and time'::text; END IF;
    WHEN 'wait_event' THEN
      IF coalesce(c ->> 'source', 'event') NOT IN ('event', 'message') THEN e := e || 'Choose what to wait for'::text;
      ELSIF c ->> 'source' = 'message' THEN
        IF coalesce(p_nodes #>> ARRAY[c ->> 'message_node_id', 'type'], '') <> 'send_web_push' THEN e := e || 'Choose which message to wait for'::text; END IF;
      ELSIF btrim(coalesce(c ->> 'event_type', '')) = '' THEN e := e || 'Choose the event to wait for'::text;
      ELSIF NOT public.journey__rules_ok(c -> 'rules') THEN e := e || 'Every rule needs a detail of the event and a comparison'::text; END IF;
      IF public.journey__interval(c ->> 'timeout_value', c ->> 'timeout_unit') IS NULL OR (c ->> 'timeout_value')::int < 1 THEN e := e || 'Choose how long to wait at most'::text;
      ELSIF public.journey__interval(c ->> 'timeout_value', c ->> 'timeout_unit') > interval '366 days' THEN e := e || 'A wait can be at most one year'::text; END IF;
    WHEN 'condition' THEN
      CASE coalesce(c ->> 'check', 'profile')
        WHEN 'profile' THEN
          IF jsonb_typeof(c -> 'root' -> 'children') IS DISTINCT FROM 'array' OR jsonb_array_length(c -> 'root' -> 'children') = 0 THEN e := e || 'Add at least one rule'::text;
          ELSE
            BEGIN PERFORM public.audience_compile(jsonb_build_object('schemaSlug', 'customer', 'root', c -> 'root'), p_tenant, p_env);
            EXCEPTION WHEN others THEN e := e || regexp_replace(split_part(SQLERRM, E'\n', 1), '^AUD_[A-Z_]+:\s*', ''); END;
          END IF;
        WHEN 'audience' THEN
          IF public.journey__fixed_audience(p_tenant, p_env, c ->> 'audience_id') = 'none' THEN e := e || 'Choose an audience'::text;
          ELSE
            BEGIN PERFORM public.audience_compile(jsonb_build_object('audience_id', c ->> 'audience_id'), p_tenant, p_env);
            EXCEPTION WHEN others THEN e := e || regexp_replace(split_part(SQLERRM, E'\n', 1), '^AUD_[A-Z_]+:\s*', ''); END;
          END IF;
        WHEN 'event' THEN
          IF btrim(coalesce(c ->> 'event_type', '')) = '' THEN e := e || 'Choose an event'::text; END IF;
          IF NOT public.journey__rules_ok(c -> 'rules') THEN e := e || 'Every rule needs a detail of the event and a comparison'::text; END IF;
          IF c ->> 'since' = 'days' AND NOT (coalesce(c ->> 'days', '') ~ '^\d{1,3}$' AND (c ->> 'days')::int BETWEEN 1 AND 365) THEN e := e || 'Choose a number of days, 1 to 365'::text; END IF;
        WHEN 'message' THEN
          IF coalesce(p_nodes #>> ARRAY[c ->> 'message_node_id', 'type'], '') <> 'send_web_push' THEN e := e || 'Choose which message to check'::text; END IF;
        WHEN 'value' THEN
          IF btrim(coalesce(c ->> 'field', '')) = '' THEN e := e || 'Choose a journey value'::text; END IF;
          IF NOT public.journey__is_op(c ->> 'operator') THEN e := e || 'Choose how to compare the value'::text;
          ELSIF c ->> 'operator' NOT IN ('is_set', 'is_not_set') AND btrim(coalesce(c ->> 'value', '')) = '' THEN e := e || 'Write the value to compare with'::text; END IF;
        WHEN 'reachable' THEN NULL;
        ELSE e := e || 'Choose what to check'::text;
      END CASE;
    WHEN 'split_ab', 'split_random' THEN
      IF jsonb_typeof(c -> 'paths') IS DISTINCT FROM 'array' OR jsonb_array_length(c -> 'paths') NOT BETWEEN 2 AND 5 THEN e := e || 'Use 2 to 5 paths'::text;
      ELSE
        n := 0;
        FOR x IN SELECT * FROM jsonb_array_elements(c -> 'paths') LOOP
          IF coalesce(x ->> 'weight', '') !~ '^\d{1,3}$' OR (x ->> 'weight')::int < 1 THEN e := e || 'Every path needs a share of at least 1%'::text; EXIT; END IF;
          n := n + (x ->> 'weight')::int;
        END LOOP;
        IF cardinality(e) = 0 AND n <> 100 THEN e := e || format('The shares add up to %s%%. They must add up to 100%%', n); END IF;
        IF (SELECT count(DISTINCT y ->> 'id') FROM jsonb_array_elements(c -> 'paths') y) <> jsonb_array_length(c -> 'paths') THEN e := e || 'Two paths have the same id'::text; END IF;
        IF EXISTS (SELECT 1 FROM jsonb_array_elements(c -> 'paths') y WHERE btrim(coalesce(y ->> 'id', '')) = '') THEN e := e || 'A path has no id. Delete it and add it again'::text; END IF;
      END IF;
    WHEN 'webhook' THEN
      IF coalesce(c ->> 'url', '') !~* '^https://\S+$' THEN e := e || 'The address must start with https://'::text; END IF;
      FOREACH k IN ARRAY ARRAY['headers', 'query_params'] LOOP
        IF btrim(coalesce(c ->> k, '')) <> '' AND jsonb_typeof(c -> k) = 'string' THEN
          BEGIN IF jsonb_typeof((c ->> k)::jsonb) <> 'object' THEN RAISE EXCEPTION 'x'; END IF;
          EXCEPTION WHEN others THEN e := e || CASE k WHEN 'headers' THEN 'Headers must be valid JSON'::text ELSE 'Query params must be valid JSON' END; END;
        END IF;
      END LOOP;
    WHEN 'ai_generate' THEN
      IF btrim(coalesce(c ->> 'prompt', '')) = '' THEN e := e || 'Write the instructions for the AI'::text; END IF;
    WHEN 'ai_classify' THEN
      IF cardinality(public.journey__outs('ai_classify', c)) NOT BETWEEN 4 AND 12 THEN e := e || 'List 2 to 10 labels, one per line'::text; END IF;
      IF btrim(coalesce(c ->> 'input_field', '')) = '' THEN e := e || 'Choose the field to read'::text; END IF;
    WHEN 'best_offer' THEN
      IF c ->> 'mode' = 'fixed' THEN
        IF NOT EXISTS (SELECT 1 FROM public.loyalty_offers o WHERE o.tenant_id = p_tenant AND o.environment = p_env AND o.id::text = lower(c ->> 'offer_id') AND o.status = 'active') THEN
          e := e || 'Choose a live offer'::text; END IF;
      ELSIF NOT EXISTS (SELECT 1 FROM public.offer_decision_policies p WHERE p.tenant_id = p_tenant AND p.environment = p_env AND p.slug = c ->> 'policy_slug' AND p.status = 'active') THEN
        e := e || 'Choose an active decision policy'::text; END IF;
    WHEN 'update_profile' THEN
      IF jsonb_typeof(c -> 'fields') IS DISTINCT FROM 'array' OR jsonb_array_length(c -> 'fields') = 0 THEN e := e || 'Choose at least one profile field'::text;
      ELSE
        FOR x IN SELECT * FROM jsonb_array_elements(c -> 'fields') LOOP
          IF NOT coalesce(x ->> 'field', '') = ANY (public.journey__profile_fields()) THEN e := e || CASE WHEN coalesce(x ->> 'field', '') = '' THEN 'Choose a profile field'::text ELSE format('"%s" cannot be changed by a journey', x ->> 'field') END; END IF;
          SELECT * INTO tok FROM public.push_token_check(x ->> 'value');
          IF tok.problem IS NOT NULL THEN e := e || tok.problem; END IF;
        END LOOP;
      END IF;
    WHEN 'audience_add', 'audience_remove' THEN
      kind := public.journey__fixed_audience(p_tenant, p_env, c ->> 'audience_id');
      IF kind = 'none' THEN e := e || 'Choose an audience'::text;
      ELSIF kind <> 'static' THEN e := e || 'This audience is worked out from rules, so people cannot be added or removed by hand. Choose a fixed list'::text;
      ELSIF EXISTS (SELECT 1 FROM public.audience_lists l WHERE l.audience_id = (c ->> 'audience_id')::uuid AND NOT l.match) THEN e := e || 'This imported list is not matched to customers. Choose another fixed list'::text; END IF;
    ELSE NULL;
  END CASE;
  RETURN e;
END $$;

-- ---------------------------------------------------------------------------
-- 5. Every five minutes
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN RAISE NOTICE 'pg_cron is not installed: silent chats are not finished by themselves.'; RETURN; END IF;
  PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'marbee_journey_chats';
  PERFORM cron.schedule('marbee_journey_chats', '*/5 * * * *', 'SELECT public.journey__close_silent_chats()');
END $$;

NOTIFY pgrst, 'reload schema';
