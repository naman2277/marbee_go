-- =============================================================================
-- 181 · Journey engine: every customer on their own path (D-072)
-- Spec: docs/cpo/specs/2026-12-journey-engine.md
--
-- What it does
--   * journey_publish() freezes a version and makes the journey live.
--   * pg_cron calls journey_engine_run() every minute. It lets people in, moves the ones who are due and
--     queues their pushes in the same transaction (a crash undoes both or keeps both).
--   * Webhook, AI and Best offer steps become rows in journey_tasks for the journey-worker edge function.
--
-- Security: every new table has RLS and can only be read by members of the workspace. All writes go through
-- SECURITY DEFINER functions that take the workspace from the journey row and check journeys.write / .publish.
-- journey_instances can no longer be written from the browser.
--
-- Run after 180. Re-runnable. Needs pg_cron for the minute job (without it: a notice).
--
-- ROLLBACK (drafts, folders and campaigns are not touched; tested in 181_journey_ops.test.mjs):
--   SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname IN ('marbee_journey_engine', 'marbee_journey_cleanup');
--ROLLBACK DROP TRIGGER IF EXISTS journey_capture ON public.events;
--ROLLBACK DROP TRIGGER IF EXISTS journey_capture_late ON public.events;
--ROLLBACK DROP TRIGGER IF EXISTS journey_capture ON public.engagement_log;
--ROLLBACK DROP TRIGGER IF EXISTS journey_guard ON public.journeys;
--ROLLBACK DROP TRIGGER IF EXISTS journey_home_guard ON public.journeys;
--ROLLBACK DO $p$ DECLARE p RECORD; BEGIN
--ROLLBACK   FOR p IN SELECT tablename, policyname FROM pg_policies WHERE schemaname = 'public' AND policyname LIKE 'journey\_edit\_%' LOOP
--ROLLBACK     EXECUTE format('DROP POLICY %I ON public.%I', p.policyname, p.tablename); END LOOP;
--ROLLBACK END $p$;
--ROLLBACK DROP TRIGGER IF EXISTS journey_merge ON public.journey_instances;
--ROLLBACK DELETE FROM public.journey_instances WHERE published_version_id IS NOT NULL;
--ROLLBACK DROP TABLE IF EXISTS public.journey_tasks, public.journey_event_inbox, public.journey_listeners, public.journey_step_stats,
--ROLLBACK   public.journey_step_history, public.journey_audience_dirty, public.journey_engine_status, public.journey_runtime CASCADE;
--ROLLBACK DELETE FROM public.journey_instances WHERE customer_id IS NULL;
--ROLLBACK ALTER TABLE public.journey_instances DROP COLUMN IF EXISTS subscriber_id CASCADE, ALTER COLUMN customer_id SET NOT NULL;
--ROLLBACK ALTER TABLE public.journey_instances DROP COLUMN IF EXISTS published_version_id CASCADE;
--ROLLBACK DROP TABLE IF EXISTS public.journey_published_versions CASCADE;
--ROLLBACK DO $r$ DECLARE f RECORD; BEGIN
--ROLLBACK   FOR f IN SELECT p.oid::regprocedure AS s FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
--ROLLBACK     AND (p.proname LIKE 'journey\_%' OR p.proname = 'customer_journey_visits') LOOP EXECUTE format('DROP ROUTINE IF EXISTS %s CASCADE', f.s); END LOOP;
--ROLLBACK END $r$;
--   (remove "--ROLLBACK" from the lines above to run them)
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.journey_published_versions (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment  TEXT NOT NULL,
  journey_id   UUID NOT NULL REFERENCES public.journeys(id) ON DELETE CASCADE,
  version_no   INT NOT NULL,
  graph        JSONB NOT NULL,   -- what the engine runs
  canvas       JSONB NOT NULL,   -- what the person drew
  published_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_by UUID,
  UNIQUE (journey_id, version_no)
);

CREATE TABLE IF NOT EXISTS public.journey_runtime (
  journey_id      UUID PRIMARY KEY REFERENCES public.journeys(id) ON DELETE CASCADE,
  tenant_id       UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment     TEXT NOT NULL,
  state           TEXT NOT NULL CHECK (state IN ('live', 'paused', 'closed', 'stopped', 'finished')),
  resume_to       TEXT NOT NULL DEFAULT 'live' CHECK (resume_to IN ('live', 'closed')),
  live_version_id UUID REFERENCES public.journey_published_versions(id),
  version_no      INT NOT NULL DEFAULT 1,
  entry           JSONB NOT NULL DEFAULT '{}',
  timezone        TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  starts_at       TIMESTAMPTZ,
  ends_at         TIMESTAMPTZ,
  next_entry_at   TIMESTAMPTZ,
  last_entry_at   TIMESTAMPTZ,
  entered_count   BIGINT NOT NULL DEFAULT 0,
  last_error      TEXT,
  last_error_at   TIMESTAMPTZ,
  published_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  state_changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  state_changed_by UUID,
  served_at       TIMESTAMPTZ   -- when people were last moved: journeys take turns
);
-- Stopped, but people inside may finish (D-089): closed for the engine, "stopping" in the app, stopped once everybody is through.
ALTER TABLE public.journey_runtime ADD COLUMN IF NOT EXISTS stopping BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS idx_journey_runtime_tenant ON public.journey_runtime (tenant_id, environment);
CREATE INDEX IF NOT EXISTS idx_journey_runtime_entry ON public.journey_runtime (next_entry_at) WHERE state = 'live' AND next_entry_at IS NOT NULL;

ALTER TABLE public.journey_instances ALTER COLUMN version_id DROP NOT NULL;
ALTER TABLE public.journey_instances
  ADD COLUMN IF NOT EXISTS published_version_id UUID REFERENCES public.journey_published_versions(id),
  ADD COLUMN IF NOT EXISTS exclusive       BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS step_state      TEXT NOT NULL DEFAULT 'new',   -- new · wait · event · hold · task · done
  ADD COLUMN IF NOT EXISTS step_entered_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS next_run_at     TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS timeout_at      TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS attempts        INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_error      TEXT,
  ADD COLUMN IF NOT EXISTS exit_reason     TEXT,
  ADD COLUMN IF NOT EXISTS goal_reached_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS entry_event_id  UUID;

-- Web push journeys (D-086): the traveller is one push device (subscriber_id). customer_id is then the customer it is known to belong to, if any.
ALTER TABLE public.journey_instances ADD COLUMN IF NOT EXISTS subscriber_id UUID REFERENCES public.web_push_subscribers(id) ON DELETE CASCADE;
ALTER TABLE public.journey_instances ALTER COLUMN customer_id DROP NOT NULL;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'journey_instances_traveller') THEN
    ALTER TABLE public.journey_instances ADD CONSTRAINT journey_instances_traveller CHECK (customer_id IS NOT NULL OR subscriber_id IS NOT NULL);
  END IF;
  IF EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'uq_journey_active_visit' AND indexdef NOT LIKE '%subscriber_id%') THEN DROP INDEX public.uq_journey_active_visit; END IF;
END $$;

-- One active visit per person (or device) per journey, unless the journey allows more.
CREATE UNIQUE INDEX IF NOT EXISTS uq_journey_active_visit ON public.journey_instances (journey_id, customer_id)
  WHERE published_version_id IS NOT NULL AND exclusive AND subscriber_id IS NULL AND status IN ('entered', 'active', 'waiting');
CREATE UNIQUE INDEX IF NOT EXISTS uq_journey_active_device ON public.journey_instances (journey_id, subscriber_id)
  WHERE published_version_id IS NOT NULL AND exclusive AND subscriber_id IS NOT NULL AND status IN ('entered', 'active', 'waiting');
CREATE INDEX IF NOT EXISTS idx_journey_by_device ON public.journey_instances (subscriber_id, journey_id) WHERE subscriber_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_journey_due ON public.journey_instances (journey_id, next_run_at)
  WHERE published_version_id IS NOT NULL AND status IN ('entered', 'active', 'waiting');
CREATE INDEX IF NOT EXISTS idx_journey_at_step ON public.journey_instances (journey_id, current_node_id)
  WHERE published_version_id IS NOT NULL AND status IN ('entered', 'active', 'waiting');
CREATE INDEX IF NOT EXISTS idx_journey_visits ON public.journey_instances (journey_id, customer_id, entered_at DESC);
CREATE INDEX IF NOT EXISTS idx_journey_list ON public.journey_instances (journey_id, entered_at DESC, id);
CREATE INDEX IF NOT EXISTS idx_journey_by_customer ON public.journey_instances (customer_id, entered_at DESC);
CREATE INDEX IF NOT EXISTS idx_journey_by_version ON public.journey_instances (published_version_id) WHERE published_version_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.journey_step_history (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id   UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  journey_id  UUID NOT NULL,
  instance_id UUID NOT NULL REFERENCES public.journey_instances(id) ON DELETE CASCADE,
  node_id     TEXT,
  event       TEXT NOT NULL,   -- entered · passed · waiting · queued · skipped · held · retry · retried · failed · exited · completed · goal
  at          TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  details     JSONB NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_journey_history_instance ON public.journey_step_history (instance_id, id);
CREATE INDEX IF NOT EXISTS idx_journey_history_at ON public.journey_step_history USING brin (at);
CREATE INDEX IF NOT EXISTS idx_journey_history_tenant ON public.journey_step_history (tenant_id);

CREATE TABLE IF NOT EXISTS public.journey_step_stats (
  journey_id UUID NOT NULL REFERENCES public.journeys(id) ON DELETE CASCADE,
  node_id    TEXT NOT NULL,
  tenant_id  UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  entered    BIGINT NOT NULL DEFAULT 0,
  passed     BIGINT NOT NULL DEFAULT 0,
  queued     BIGINT NOT NULL DEFAULT 0,
  skipped    BIGINT NOT NULL DEFAULT 0,
  failed     BIGINT NOT NULL DEFAULT 0,
  exited     BIGINT NOT NULL DEFAULT 0,
  outs       JSONB NOT NULL DEFAULT '{}',   -- how many people took each exit
  PRIMARY KEY (journey_id, node_id)
);

CREATE TABLE IF NOT EXISTS public.journey_listeners (
  tenant_id   UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment TEXT NOT NULL,
  event_type  TEXT NOT NULL,
  journey_id  UUID NOT NULL REFERENCES public.journeys(id) ON DELETE CASCADE,
  version_id  UUID NOT NULL REFERENCES public.journey_published_versions(id) ON DELETE CASCADE,
  PRIMARY KEY (tenant_id, environment, event_type, version_id)
);
CREATE INDEX IF NOT EXISTS idx_journey_listeners_journey ON public.journey_listeners (journey_id);

CREATE TABLE IF NOT EXISTS public.journey_event_inbox (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id   UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment TEXT NOT NULL,
  customer_id UUID NOT NULL,
  event_type  TEXT NOT NULL,
  journey_id  UUID,            -- only for reactions to a journey's own message
  event_id    UUID NOT NULL,
  properties  JSONB NOT NULL DEFAULT '{}',
  at          TIMESTAMPTZ NOT NULL,
  attempts    INT NOT NULL DEFAULT 0,
  run_after   TIMESTAMPTZ NOT NULL DEFAULT now(),
  todo        UUID[],          -- a second try: only the journeys that could not handle it
  UNIQUE (event_id)
);
-- What an anonymous subscriber did: no customer, but the browser's id or the device that got the message.
ALTER TABLE public.journey_event_inbox ALTER COLUMN customer_id DROP NOT NULL;
ALTER TABLE public.journey_event_inbox ADD COLUMN IF NOT EXISTS subscriber_id UUID, ADD COLUMN IF NOT EXISTS ecid TEXT;
CREATE INDEX IF NOT EXISTS idx_journey_inbox_turn ON public.journey_event_inbox (tenant_id, id);

CREATE TABLE IF NOT EXISTS public.journey_tasks (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment TEXT NOT NULL,
  journey_id  UUID NOT NULL REFERENCES public.journeys(id) ON DELETE CASCADE,
  instance_id UUID NOT NULL REFERENCES public.journey_instances(id) ON DELETE CASCADE,
  node_id     TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('webhook', 'ai_generate', 'ai_classify', 'best_offer')),
  label       TEXT,
  config      JSONB NOT NULL,
  status      TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed', 'cancelled')),
  attempts    INT NOT NULL DEFAULT 0,
  run_after   TIMESTAMPTZ NOT NULL DEFAULT now(),
  lease_token UUID,
  lease_until TIMESTAMPTZ,
  error       TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  UNIQUE (instance_id, node_id)
);
CREATE INDEX IF NOT EXISTS idx_journey_tasks_due ON public.journey_tasks (run_after) WHERE status IN ('queued', 'running');
CREATE INDEX IF NOT EXISTS idx_journey_tasks_journey ON public.journey_tasks (journey_id);
CREATE INDEX IF NOT EXISTS idx_journey_tasks_offers ON public.journey_tasks (finished_at) WHERE kind = 'best_offer';

-- Fixed-list audiences whose saved member list must be rebuilt at the end of the minute.
CREATE TABLE IF NOT EXISTS public.journey_audience_dirty (
  audience_id UUID PRIMARY KEY REFERENCES public.audiences(id) ON DELETE CASCADE
);

-- One row: is the engine alive? enabled = FALSE is the emergency stop for every workspace.
CREATE TABLE IF NOT EXISTS public.journey_engine_status (
  id            BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
  last_started  TIMESTAMPTZ,
  last_finished TIMESTAMPTZ,
  last_work     INT NOT NULL DEFAULT 0,
  enabled       BOOLEAN NOT NULL DEFAULT TRUE
);
INSERT INTO public.journey_engine_status DEFAULT VALUES ON CONFLICT DO NOTHING;

-- Frequency caps look up one person's recent pushes.
CREATE INDEX IF NOT EXISTS idx_web_push_outbox_customer ON public.web_push_outbox (customer_id, created_at DESC) WHERE customer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_web_push_outbox_device ON public.web_push_outbox (subscriber_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- 2. Row level security: members read, nobody writes directly
-- ---------------------------------------------------------------------------
DO $$
DECLARE t TEXT; p RECORD;
BEGIN
  FOREACH t IN ARRAY ARRAY['journey_published_versions', 'journey_runtime', 'journey_step_history', 'journey_step_stats',
    'journey_listeners', 'journey_event_inbox', 'journey_tasks', 'journey_audience_dirty', 'journey_engine_status'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon, authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['journey_published_versions', 'journey_runtime', 'journey_step_history', 'journey_step_stats', 'journey_instances'] LOOP
    FOR p IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = t LOOP
      EXECUTE format('DROP POLICY %I ON public.%I', p.policyname, t);
    END LOOP;
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (tenant_id IN (SELECT public.user_tenant_ids()))', t || '_member_read', t);
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated', t);
  END LOOP;
  REVOKE INSERT, UPDATE, DELETE ON public.journey_instances FROM anon, authenticated;

  -- Drafts: only people who may edit journeys can write them. (Script 01 lets every member write.) Campaigns live in
  -- the same tables and keep their rules.
  FOR p IN SELECT tablename, policyname FROM pg_policies WHERE schemaname = 'public' AND policyname LIKE 'journey\_edit\_%' LOOP
    EXECUTE format('DROP POLICY %I ON public.%I', p.policyname, p.tablename);
  END LOOP;
  CREATE POLICY journey_edit_insert ON public.journeys AS RESTRICTIVE FOR INSERT TO authenticated
    WITH CHECK (settings ->> 'journey_type' IS NOT DISTINCT FROM 'campaign' OR public.user_has_permission(tenant_id, 'journeys.write'));
  CREATE POLICY journey_edit_update ON public.journeys AS RESTRICTIVE FOR UPDATE TO authenticated
    USING (settings ->> 'journey_type' IS NOT DISTINCT FROM 'campaign' OR public.user_has_permission(tenant_id, 'journeys.write'))
    WITH CHECK (settings ->> 'journey_type' IS NOT DISTINCT FROM 'campaign' OR public.user_has_permission(tenant_id, 'journeys.write'));
  CREATE POLICY journey_edit_delete ON public.journeys AS RESTRICTIVE FOR DELETE TO authenticated
    USING (settings ->> 'journey_type' IS NOT DISTINCT FROM 'campaign' OR public.user_has_permission(tenant_id, 'journeys.write'));
  CREATE POLICY journey_edit_insert ON public.journey_versions AS RESTRICTIVE FOR INSERT TO authenticated
    WITH CHECK (EXISTS (SELECT 1 FROM public.journeys j WHERE j.id = journey_id AND (j.settings ->> 'journey_type' IS NOT DISTINCT FROM 'campaign' OR public.user_has_permission(j.tenant_id, 'journeys.write'))));
  CREATE POLICY journey_edit_update ON public.journey_versions AS RESTRICTIVE FOR UPDATE TO authenticated
    USING (EXISTS (SELECT 1 FROM public.journeys j WHERE j.id = journey_id AND (j.settings ->> 'journey_type' IS NOT DISTINCT FROM 'campaign' OR public.user_has_permission(j.tenant_id, 'journeys.write'))))
    WITH CHECK (EXISTS (SELECT 1 FROM public.journeys j WHERE j.id = journey_id AND (j.settings ->> 'journey_type' IS NOT DISTINCT FROM 'campaign' OR public.user_has_permission(j.tenant_id, 'journeys.write'))));
  CREATE POLICY journey_edit_delete ON public.journey_versions AS RESTRICTIVE FOR DELETE TO authenticated
    USING (EXISTS (SELECT 1 FROM public.journeys j WHERE j.id = journey_id AND (j.settings ->> 'journey_type' IS NOT DISTINCT FROM 'campaign' OR public.user_has_permission(j.tenant_id, 'journeys.write'))));
END $$;

-- ---------------------------------------------------------------------------
-- 3. Small helpers
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.journey__interval(p_value TEXT, p_unit TEXT)
RETURNS INTERVAL LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN p_value ~ '^\d{1,6}$' AND p_unit IN ('minutes', 'hours', 'days', 'weeks')
              THEN (p_value || ' ' || p_unit)::interval END;
$$;

CREATE OR REPLACE FUNCTION public.journey__tz(p TEXT)
RETURNS TEXT LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT coalesce((SELECT name FROM pg_timezone_names WHERE name = p LIMIT 1), 'Asia/Kolkata');
$$;

-- A local date and time ("2026-12-24T09:00") in a time zone; NULL when it is not one.
CREATE OR REPLACE FUNCTION public.journey__local_ts(p TEXT, p_tz TEXT)
RETURNS TIMESTAMPTZ LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
BEGIN
  IF p IS NULL OR p !~ '^\d{4}-\d{2}-\d{2}' THEN RETURN NULL; END IF;
  IF p ~ '(Z|[+-]\d{2}:?\d{2})$' AND length(p) > 12 THEN RETURN p::timestamptz; END IF;
  RETURN p::timestamp AT TIME ZONE p_tz;
EXCEPTION WHEN others THEN RETURN NULL;
END $$;

-- The next time the clock shows p_time (HH:MM) on one of p_days (1 = Monday … 7), strictly after p_after.
CREATE OR REPLACE FUNCTION public.journey__next_time(p_time TEXT, p_days INT[], p_tz TEXT, p_after TIMESTAMPTZ)
RETURNS TIMESTAMPTZ LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE d DATE := (p_after AT TIME ZONE p_tz)::date; r TIMESTAMPTZ;
BEGIN
  FOR i IN 0..8 LOOP
    IF coalesce(cardinality(p_days), 0) = 0 OR extract(isodow FROM d + i)::int = ANY (p_days) THEN
      r := ((d + i) + p_time::time) AT TIME ZONE p_tz;
      IF r > p_after THEN RETURN r; END IF;
    END IF;
  END LOOP;
  RETURN NULL;
END $$;

-- When a repeating audience entry runs next, strictly after p_after. NULL = never again.
CREATE OR REPLACE FUNCTION public.journey__next_entry(p_entry JSONB, p_tz TEXT, p_after TIMESTAMPTZ)
RETURNS TIMESTAMPTZ LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE s JSONB := coalesce(p_entry -> 'schedule', '{}'); m TEXT := coalesce(s ->> 'repeat', 'once'); t TEXT := coalesce(s ->> 'time', '09:00');
  dom INT; mon DATE; r TIMESTAMPTZ;
BEGIN
  CASE m
    WHEN 'hourly' THEN RETURN date_trunc('hour', p_after) + interval '1 hour';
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

-- End of the quiet period p_at falls in, or NULL when messages may go out.
CREATE OR REPLACE FUNCTION public.journey__quiet_until(p_settings JSONB, p_tz TEXT, p_at TIMESTAMPTZ)
RETURNS TIMESTAMPTZ LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE q JSONB := p_settings -> 'quiet_hours'; l TIMESTAMP := p_at AT TIME ZONE p_tz; a TIME; b TIME; t TIME := l::time;
BEGIN
  IF q IS NULL OR (q ->> 'enabled') IS DISTINCT FROM 'true' THEN RETURN NULL; END IF;
  a := (q ->> 'start')::time; b := (q ->> 'end')::time;
  IF a = b THEN RETURN NULL; END IF;
  IF a < b THEN
    IF t >= a AND t < b THEN RETURN (l::date + b) AT TIME ZONE p_tz; END IF;
  ELSE
    IF t >= a THEN RETURN ((l::date + 1) + b) AT TIME ZONE p_tz; END IF;
    IF t < b THEN RETURN (l::date + b) AT TIME ZONE p_tz; END IF;
  END IF;
  RETURN NULL;
END $$;

-- One comparison. Numbers compare as numbers when both sides are numbers, text ignores upper/lower case.
CREATE OR REPLACE FUNCTION public.journey__compare(p_left TEXT, p_op TEXT, p_right TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
DECLARE a TEXT := lower(btrim(coalesce(p_left, ''))); b TEXT := lower(btrim(coalesce(p_right, ''))); c_num CONSTANT TEXT := '^-?\d{1,15}(\.\d{1,10})?$';
  num BOOLEAN := a ~ c_num AND b ~ c_num;
BEGIN
  RETURN CASE p_op
    WHEN 'is_set' THEN a <> ''
    WHEN 'is_not_set' THEN a = ''
    WHEN 'equals' THEN CASE WHEN num THEN a::numeric = b::numeric ELSE a = b END
    WHEN 'not_equals' THEN CASE WHEN num THEN a::numeric <> b::numeric ELSE a <> b END
    WHEN 'contains' THEN b <> '' AND position(b IN a) > 0
    WHEN 'not_contains' THEN b = '' OR position(b IN a) = 0
    WHEN 'gt' THEN num AND a::numeric > b::numeric
    WHEN 'gte' THEN num AND a::numeric >= b::numeric
    WHEN 'lt' THEN num AND a::numeric < b::numeric
    WHEN 'lte' THEN num AND a::numeric <= b::numeric
    ELSE FALSE END;
END $$;

CREATE OR REPLACE FUNCTION public.journey__is_op(p TEXT)
RETURNS BOOLEAN LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT coalesce(p IN ('is_set', 'is_not_set', 'equals', 'not_equals', 'contains', 'not_contains', 'gt', 'gte', 'lt', 'lte'), FALSE);
$$;

-- Are the rules on an event's details complete?
CREATE OR REPLACE FUNCTION public.journey__rules_ok(p_rules JSONB)
RETURNS BOOLEAN LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN p_rules IS NULL OR p_rules = 'null' THEN TRUE WHEN jsonb_typeof(p_rules) <> 'array' THEN FALSE ELSE
    (SELECT coalesce(bool_and(btrim(coalesce(x ->> 'property', '')) <> '' AND public.journey__is_op(x ->> 'operator')), TRUE) FROM jsonb_array_elements(p_rules) x) END;
$$;

-- A list of weekdays: 1 (Monday) to 7.
CREATE OR REPLACE FUNCTION public.journey__days_ok(p_days JSONB)
RETURNS BOOLEAN LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN jsonb_typeof(p_days) IS DISTINCT FROM 'array' THEN FALSE ELSE (SELECT coalesce(bool_and(x ~ '^[1-7]$'), TRUE) FROM jsonb_array_elements_text(p_days) x) END;
$$;

-- A step's name inside a message key: its id, or a short code when the id is long or has odd characters.
CREATE OR REPLACE FUNCTION public.journey__node_key(p_node TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN p_node ~ '^[A-Za-z0-9_-]{1,80}$' THEN p_node ELSE md5(p_node) END;
$$;

-- Do an event's details meet every rule? Rules: [{property, operator, value}]. "a.b" reads inside a detail.
CREATE OR REPLACE FUNCTION public.journey__event_matches(p_props JSONB, p_rules JSONB)
RETURNS BOOLEAN LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT coalesce(bool_and(public.journey__compare(
           coalesce(p_props ->> (x ->> 'property'), p_props #>> string_to_array(x ->> 'property', '.')),
           x ->> 'operator', x ->> 'value')), TRUE)
  FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_rules) = 'array' THEN p_rules ELSE '[]' END) x;
$$;

-- JSON as journey values (D-084): {"order": {"id": "A1"}, "items": [{"sku": "S"}]} under "event" becomes event.order.id, event.items.0.sku ...
-- and the objects themselves (event, event.order) as JSON, for a webhook's body. At most 100 values, 5 levels, 10 of a list; names as push tokens
-- allow them (64 characters). flattenAnswer in journey-worker/run-task.ts and flatKeys in the web app follow the same rules.
CREATE OR REPLACE FUNCTION public.journey__flat(p_name TEXT, p JSONB)
RETURNS JSONB LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  WITH RECURSIVE w(path, v, d) AS (
    SELECT p_name, p, 0 WHERE jsonb_typeof(p) = 'object'
    UNION ALL
    SELECT w.path || '.' || x.k, x.v, w.d + 1 FROM w CROSS JOIN LATERAL (
      SELECT key AS k, value AS v FROM jsonb_each(CASE WHEN jsonb_typeof(w.v) = 'object' THEN w.v ELSE '{}' END)
      UNION ALL SELECT (o - 1)::text, e FROM jsonb_array_elements(CASE WHEN jsonb_typeof(w.v) = 'array' THEN w.v ELSE '[]' END) WITH ORDINALITY z(e, o) WHERE o <= 10) x
    WHERE w.d < 5 AND x.k ~ '^[A-Za-z0-9_]{1,50}$' AND length(w.path) + 1 + length(x.k) <= 64)
  SELECT coalesce(jsonb_object_agg(path, CASE WHEN jsonb_typeof(v) IN ('object', 'array') THEN v ELSE to_jsonb(left(v #>> '{}', 1000)) END), '{}')
  FROM (SELECT path, v FROM w WHERE jsonb_typeof(v) <> 'null' AND (jsonb_typeof(v) NOT IN ('object', 'array') OR (v NOT IN ('{}', '[]') AND length(v::text) <= 4000)) ORDER BY d, path LIMIT 100) s;
$$;
-- An event's details as journey values: {"event.order_id": "A1"}.
CREATE OR REPLACE FUNCTION public.journey__event_vars(p_type TEXT, p_props JSONB)
RETURNS JSONB LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object('event.name', p_type) || public.journey__flat('event', p_props);
$$;
-- The name a step's values are kept under: {{webhook.coupon}}. The user can change it in the step.
CREATE OR REPLACE FUNCTION public.journey__save_as(p_type TEXT, p_cfg JSONB)
RETURNS TEXT LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT coalesce(nullif(btrim(p_cfg ->> 'save_as'), ''), CASE p_type WHEN 'wait_event' THEN 'waited' WHEN 'condition' THEN 'found' WHEN 'webhook' THEN 'webhook' ELSE 'split' END);
$$;
-- Add values to a visit. Together at most 300 KB: what does not fit is left out.
CREATE OR REPLACE FUNCTION public.journey__keep(p_context JSONB, p_vars JSONB)
RETURNS JSONB LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN coalesce(p_vars, '{}') = '{}' OR length(coalesce(p_context ->> 'vars', '')) + length(p_vars::text) > 300000 THEN p_context
    ELSE p_context || jsonb_build_object('vars', coalesce(p_context -> 'vars', '{}') || p_vars) END;
$$;

-- Is one person in an audience now? Fixed lists read the list; rule audiences check the rules on this person.
-- Rules as a check on c (the customer). An audience on the Web Push Subscriber schema (176) is a set of devices: a customer is in it when one
-- of their devices matches. Profile rules may use the subscriber's fields too (push.browser ...); rules in one group look at the same device.
CREATE OR REPLACE FUNCTION public.journey__push_audience(p_tenant UUID, p_env TEXT, p_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.audiences a WHERE a.id = p_id AND a.tenant_id = p_tenant AND a.environment = p_env AND public.push_audience__is(p_tenant, p_env, a.schema_slug));
$$;
CREATE OR REPLACE FUNCTION public.journey__rule(p_def JSONB, p_tenant UUID, p_env TEXT)
RETURNS TEXT LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE own TEXT := 's.customer_id = c.id AND s.tenant_id = c.tenant_id AND s.environment = c.environment';
BEGIN
  IF p_def ? 'audience_id' AND public.journey__push_audience(p_tenant, p_env, (p_def ->> 'audience_id')::uuid) THEN
    RETURN 'EXISTS (SELECT 1 FROM public.web_push_subscribers s WHERE ' || own || ' AND (' || public.push_audience_compile(p_def, p_tenant, p_env) || '))';
  ELSIF p_def ? 'root' AND jsonb_path_exists(p_def -> 'root', 'strict $.**.property ? (@ starts with "push.")', silent => TRUE) THEN
    RETURN 'EXISTS (SELECT 1 FROM (SELECT 1) z LEFT JOIN public.web_push_subscribers s ON ' || own || ' WHERE (' || public.push_audience_compile(p_def, p_tenant, p_env) || '))';
  END IF;
  RETURN public.audience_compile(p_def, p_tenant, p_env);
END $$;

CREATE OR REPLACE FUNCTION public.journey__in_audience(p_tenant UUID, p_env TEXT, p_audience UUID, p_customer UUID)
RETURNS BOOLEAN LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE kind TEXT; r BOOLEAN;
BEGIN
  SELECT cohort_type INTO kind FROM public.audiences WHERE id = p_audience AND tenant_id = p_tenant AND environment = p_env;
  IF NOT FOUND THEN RAISE EXCEPTION 'The audience used by this step no longer exists'; END IF;
  IF kind = 'static' AND NOT public.journey__push_audience(p_tenant, p_env, p_audience) THEN
    -- The same source the entry reads: the imported rows, else the saved list, else the member table.
    IF EXISTS (SELECT 1 FROM public.audience_lists l WHERE l.audience_id = p_audience) THEN
      RETURN EXISTS (SELECT 1 FROM public.audience_list_members m WHERE m.audience_id = p_audience AND m.customer_id = p_customer);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.journey_audience_dirty d WHERE d.audience_id = p_audience) THEN
      SELECT p_customer = ANY (s.member_ids) INTO r FROM public.cohort_snapshots s WHERE s.cohort_id = p_audience AND s.tenant_id = p_tenant ORDER BY s.captured_at DESC LIMIT 1;
      IF FOUND THEN RETURN coalesce(r, FALSE); END IF;
    END IF;
    RETURN EXISTS (SELECT 1 FROM public.cohort_members m WHERE m.cohort_id = p_audience AND m.customer_id = p_customer);
  END IF;
  EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.customers c WHERE c.id = $3 AND c.tenant_id = $1 AND c.environment = $2 AND '
    || public.journey__rule(jsonb_build_object('audience_id', p_audience), p_tenant, p_env) || ')' INTO r USING p_tenant, p_env, p_customer;
  RETURN r;
END $$;

-- The same questions about a visit: of a customer, or of one push device (web push journey). A rule on the customer never matches an anonymous device.
CREATE OR REPLACE FUNCTION public.journey__device_matches(p_i public.journey_instances, p_pred TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE r BOOLEAN;
BEGIN
  EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.web_push_subscribers s LEFT JOIN public.customers c ON c.id = s.customer_id AND c.tenant_id = $1 AND c.environment = $2 AND c.deleted_at IS NULL'
    || ' WHERE s.id = $3 AND s.tenant_id = $1 AND s.environment = $2 AND (' || p_pred || '))' INTO r USING p_i.tenant_id, p_i.environment, p_i.subscriber_id;
  RETURN r;
END $$;
CREATE OR REPLACE FUNCTION public.journey__visit_in(p_i public.journey_instances, p_audience UUID)
RETURNS BOOLEAN LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
BEGIN
  IF p_i.subscriber_id IS NULL THEN RETURN public.journey__in_audience(p_i.tenant_id, p_i.environment, p_audience, p_i.customer_id); END IF;
  IF public.journey__push_audience(p_i.tenant_id, p_i.environment, p_audience) THEN
    RETURN public.journey__device_matches(p_i, public.push_audience_compile(jsonb_build_object('audience_id', p_audience), p_i.tenant_id, p_i.environment));
  END IF;
  -- also for nobody: an audience that was deleted is still reported
  RETURN coalesce(public.journey__in_audience(p_i.tenant_id, p_i.environment, p_audience, p_i.customer_id), FALSE);
END $$;
-- What a push device adds to a person's values: {{push.browser}} and so on. Never its push token.
CREATE OR REPLACE FUNCTION public.journey__device_vars(s public.web_push_subscribers)
RETURNS JSONB LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN s.id IS NULL THEN '{}'::jsonb ELSE jsonb_strip_nulls(jsonb_build_object('subscriber_id', s.id, 'push.browser', s.browser, 'push.os', s.os, 'push.device', s.device, 'push.site_id', s.site_id,
    'push.created_at', s.created_at, 'push.last_seen', s.last_seen)) END;
$$;
CREATE OR REPLACE FUNCTION public.journey__device_name(p_browser TEXT, p_os TEXT, p_known BOOLEAN)
RETURNS TEXT LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN p_known THEN '' ELSE 'Anonymous: ' END || coalesce(nullif(concat_ws(' on ', nullif(p_browser, ''), nullif(p_os, '')), ''), 'web push subscriber');
$$;
-- The details of an event this person did (newest or oldest); NULL = none. An anonymous device is found by its browser id.
CREATE OR REPLACE FUNCTION public.journey__did(p_i public.journey_instances, p_ecid TEXT, p_type TEXT, p_rules JSONB, p_from TIMESTAMPTZ, p_to TIMESTAMPTZ, p_newest BOOLEAN)
RETURNS JSONB LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE x JSONB;
BEGIN
  IF p_i.customer_id IS NOT NULL THEN
    SELECT e.properties INTO x FROM public.events e WHERE e.tenant_id = p_i.tenant_id AND e.environment = p_i.environment AND e.customer_id = p_i.customer_id
      AND e.event_type = p_type AND e."timestamp" >= p_from AND e."timestamp" <= p_to AND (p_newest OR e.id IS DISTINCT FROM p_i.entry_event_id)
      AND public.journey__event_matches(e.properties, p_rules) ORDER BY CASE WHEN p_newest THEN now() - e."timestamp" ELSE e."timestamp" - p_from END LIMIT 1;
  ELSIF p_ecid IS NOT NULL THEN
    SELECT e.properties INTO x FROM public.events e WHERE e.tenant_id = p_i.tenant_id AND e.environment = p_i.environment AND e.customer_id IS NULL AND (e.ecid = p_ecid OR e.anonymous_id = p_ecid)
      AND e.event_type = p_type AND e."timestamp" >= p_from AND e."timestamp" <= p_to
      AND public.journey__event_matches(e.properties, p_rules) ORDER BY CASE WHEN p_newest THEN now() - e."timestamp" ELSE e."timestamp" - p_from END LIMIT 1;
  END IF;
  RETURN CASE WHEN FOUND THEN coalesce(x, '{}') END;
END $$;
-- What a step added to a person's values, for their path in the app. Very large answers are not written down twice.
CREATE OR REPLACE FUNCTION public.journey__added(p_before JSONB, p_after JSONB)
RETURNS JSONB LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN v IS NULL THEN '{}'::jsonb WHEN length(v::text) <= 20000 THEN jsonb_build_object('values', v) ELSE '{"values_too_large": true}' END
  FROM (SELECT jsonb_object_agg(key, value) AS v FROM jsonb_each(coalesce(p_after, '{}')) WHERE coalesce(p_before, '{}') -> key IS DISTINCT FROM value) z;
$$;
-- Did anybody open / click the message this device got? By message, because an anonymous device has no customer.
CREATE OR REPLACE FUNCTION public.journey__device_reacted(p_tenant UUID, p_context JSONB, p_node TEXT, p_reaction TEXT, p_until TIMESTAMPTZ DEFAULT 'infinity')
RETURNS BOOLEAN LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.engagement_log g
    WHERE g.tenant_id = p_tenant AND g."timestamp" <= p_until
      AND g.message_id IN (SELECT jsonb_array_elements_text(coalesce(p_context #> ARRAY['_msgs', p_node], '[]')))
      AND g.event = ANY (CASE WHEN p_reaction = 'clicked' THEN ARRAY['clicked'] ELSE ARRAY['opened', 'clicked'] END));
$$;

-- Did this person open / click the message a step sent them?
CREATE OR REPLACE FUNCTION public.journey__reacted(p_customer UUID, p_context JSONB, p_node TEXT, p_reaction TEXT, p_until TIMESTAMPTZ DEFAULT 'infinity')
RETURNS BOOLEAN LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.engagement_log g
    WHERE g.customer_id = p_customer AND g."timestamp" <= p_until
      AND g.message_id IN (SELECT jsonb_array_elements_text(coalesce(p_context #> ARRAY['_msgs', p_node], '[]')))
      AND g.event = ANY (CASE WHEN p_reaction = 'clicked' THEN ARRAY['clicked'] ELSE ARRAY['opened', 'clicked'] END));
$$;

-- ---------------------------------------------------------------------------
-- 4. From the drawing to what the engine runs, with every problem in plain words
-- ---------------------------------------------------------------------------
-- The exits of a step.
CREATE OR REPLACE FUNCTION public.journey__outs(p_type TEXT, p_cfg JSONB)
RETURNS TEXT[] LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE
    WHEN p_type = 'exit' THEN '{}'::text[]
    WHEN p_type = 'condition' THEN ARRAY['yes', 'no']
    WHEN p_type = 'wait_event' THEN ARRAY['happened', 'timeout']
    WHEN p_type IN ('webhook', 'ai_generate') THEN ARRAY['done', 'failed']
    WHEN p_type = 'best_offer' THEN ARRAY['offer', 'no_offer', 'holdout']
    WHEN p_type = 'ai_classify' THEN ARRAY(SELECT DISTINCT 'cat:' || btrim(l) FROM regexp_split_to_table(coalesce(p_cfg ->> 'categories', ''), '\r?\n') l WHERE btrim(l) <> '') || ARRAY['unsure', 'failed']
    WHEN p_type IN ('split_ab', 'split_random') THEN ARRAY(SELECT x ->> 'id' FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_cfg -> 'paths') = 'array' THEN p_cfg -> 'paths' ELSE '[]' END) x WHERE x ->> 'id' <> '')
    ELSE ARRAY['next'] END;
$$;

CREATE OR REPLACE FUNCTION public.journey__fixed_audience(p_tenant UUID, p_env TEXT, p_id TEXT)
RETURNS TEXT LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE a RECORD;
BEGIN
  IF p_id IS NULL OR p_id !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN RETURN 'none'; END IF;
  SELECT cohort_type, schema_slug INTO a FROM public.audiences WHERE id = p_id::uuid AND tenant_id = p_tenant AND environment = p_env;
  IF NOT FOUND THEN RETURN 'none'; END IF;
  RETURN CASE WHEN public.push_audience__is(p_tenant, p_env, a.schema_slug) THEN 'push' ELSE a.cohort_type END;
END $$;

-- Problems of one step's settings (empty = fine).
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
            BEGIN PERFORM public.journey__rule(jsonb_build_object('schemaSlug', 'customer', 'root', c -> 'root'), p_tenant, p_env);
            EXCEPTION WHEN others THEN e := e || regexp_replace(split_part(SQLERRM, E'\n', 1), '^AUD_[A-Z_]+:\s*', ''); END;
          END IF;
        WHEN 'audience' THEN
          IF public.journey__fixed_audience(p_tenant, p_env, c ->> 'audience_id') = 'none' THEN e := e || 'Choose an audience'::text;
          ELSE
            BEGIN PERFORM public.journey__rule(jsonb_build_object('audience_id', c ->> 'audience_id'), p_tenant, p_env);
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

-- Names a step saves its values under: usable as {{name}}, and never one that says who the person is.
CREATE OR REPLACE FUNCTION public.journey__check_names(p_type TEXT, c JSONB)
RETURNS TEXT[] LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
DECLARE e TEXT[] := '{}'; k TEXT; names TEXT[] := '{}';
BEGIN
  IF p_type IN ('wait_event', 'condition', 'webhook', 'split_ab', 'split_random') THEN
    k := public.journey__save_as(p_type, c);
    IF k !~ '^[A-Za-z][A-Za-z0-9_]{0,29}$' OR lower(k) IN ('event', 'system', 'vars', 'row', 'run', 'now', 'today') THEN
      e := e || format('"%s" cannot be used as the name for its values. Use letters, digits and _, starting with a letter', left(k, 40)); END IF;
  ELSIF p_type = 'best_offer' THEN
    IF coalesce(nullif(btrim(c ->> 'output_prefix'), ''), 'offer_') !~ '^[A-Za-z][A-Za-z0-9_]{0,29}$' THEN e := e || 'The prefix needs letters, digits and _, starting with a letter'::text; END IF;
  ELSIF p_type IN ('ai_generate', 'ai_classify') THEN
    IF p_type = 'ai_generate' AND jsonb_typeof(c -> 'outputs') = 'array' AND c -> 'outputs' <> '[]' THEN SELECT array_agg(coalesce(x ->> 'name', '')) INTO names FROM jsonb_array_elements(c -> 'outputs') x;
    ELSE names := array_remove(ARRAY[nullif(btrim(c ->> 'output_field'), ''), CASE WHEN p_type = 'ai_classify' THEN nullif(btrim(c ->> 'confidence_field'), '') END], NULL); END IF;
    FOREACH k IN ARRAY names LOOP
      IF k !~ '^[A-Za-z][A-Za-z0-9_]{0,62}$' THEN e := e || format('"%s" is not a name the answer can be saved under. Use letters, digits and _, starting with a letter', left(k, 70));
      ELSIF lower(k) IN ('id', 'customer_id', 'tenant_id', 'environment') THEN e := e || format('The answer cannot be saved as "%s". Choose another name', k); END IF;
    END LOOP;
  END IF;
  RETURN e;
END $$;

CREATE OR REPLACE FUNCTION public.journey__profile_fields()
RETURNS TEXT[] LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT ARRAY['title', 'first_name', 'middle_name', 'last_name', 'gender', 'city', 'state', 'country', 'pincode'];
$$;

-- The push exactly as the device worker expects it (same shape as campaign sends).
CREATE OR REPLACE FUNCTION public.journey__push_content(c JSONB)
RETURNS JSONB LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'title', btrim(c ->> 'title'), 'body', btrim(coalesce(c ->> 'body', '')),
    'icon_url', CASE WHEN c ->> 'icon' ~* '^https?://' THEN btrim(c ->> 'icon') END,
    'image_url', CASE WHEN c ->> 'image' ~* '^https?://' THEN btrim(c ->> 'image') END,
    'badge_url', CASE WHEN c ->> 'badge' ~* '^https?://' THEN btrim(c ->> 'badge') END,
    'click_url', CASE WHEN c ->> 'url' ~* '^https?://' THEN btrim(c ->> 'url') END,
    'require_interaction', CASE WHEN c -> 'require_interaction' = 'true' THEN TRUE END,
    'ttl_seconds', CASE WHEN c ->> 'ttl_hours' ~ '^\d{1,4}$' AND (c ->> 'ttl_hours')::int > 0 THEN least((c ->> 'ttl_hours')::int, 672) * 3600 END,
    'actions', (SELECT nullif(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('action', 'action_' || o, 'title', left(btrim(a ->> 'title'), 40),
                  'url', CASE WHEN a ->> 'url' ~* '^https?://' THEN btrim(a ->> 'url') END)) ORDER BY o), '[]')
                FROM jsonb_array_elements(CASE WHEN jsonb_typeof(c -> 'actions') = 'array' THEN c -> 'actions' ELSE '[]' END) WITH ORDINALITY z(a, o)
                WHERE o <= 2 AND btrim(coalesce(a ->> 'title', '')) <> '')));
$$;

-- {ok, errors: [{node_id, message}], warnings: [...], graph}
CREATE OR REPLACE FUNCTION public.journey__compile(p_tenant UUID, p_env TEXT, p_canvas JSONB)
RETURNS JSONB LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE
  err JSONB := '[]'; warn JSONB := '[]'; nodes JSONB := '{}'; n JSONB; ed JSONB; t TEXT; nid TEXT; cfg JSONB; outs TEXT[]; o TEXT; m TEXT;
  start_id TEXT; s JSONB := CASE WHEN jsonb_typeof(p_canvas -> 'settings') = 'object' THEN p_canvas -> 'settings' ELSE '{}' END; tz TEXT; ev JSONB := '[]'; seen TEXT[]; todo TEXT[]; cur TEXT; tgt TEXT;
  indeg JSONB := '{}'; ready TEXT[]; done INT := 0; lbl TEXT; ent JSONB; q JSONB; st TIMESTAMPTZ; en TIMESTAMPTZ;
  c_known CONSTANT TEXT[] := ARRAY['entry', 'send_web_push', 'wait', 'wait_until', 'wait_event', 'condition', 'split_ab', 'split_random', 'merge',
    'webhook', 'ai_generate', 'ai_classify', 'best_offer', 'update_profile', 'audience_add', 'audience_remove', 'exit'];
  c_off CONSTANT JSONB := '{"send_email":"Email","send_sms":"SMS","send_whatsapp":"WhatsApp","send_rcs":"RCS","send_in_app":"In-app message","send_app_push":"App push"}';
BEGIN
  IF jsonb_typeof(p_canvas -> 'nodes') IS DISTINCT FROM 'array' OR jsonb_array_length(p_canvas -> 'nodes') = 0 THEN
    RETURN jsonb_build_object('ok', FALSE, 'errors', jsonb_build_array(jsonb_build_object('node_id', NULL, 'message', 'The canvas is empty')), 'warnings', '[]'::jsonb);
  END IF;
  IF jsonb_array_length(p_canvas -> 'nodes') > 150 OR length(p_canvas::text) > 1000000 THEN
    RETURN jsonb_build_object('ok', FALSE, 'errors', jsonb_build_array(jsonb_build_object('node_id', NULL, 'message', 'A journey can have at most 150 steps')), 'warnings', '[]'::jsonb);
  END IF;

  FOR n IN SELECT * FROM jsonb_array_elements(p_canvas -> 'nodes') LOOP
    nid := n ->> 'id'; t := n -> 'data' ->> 'stepType'; cfg := CASE WHEN jsonb_typeof(n -> 'data' -> 'config') = 'object' THEN n -> 'data' -> 'config' ELSE '{}' END;
    lbl := left(coalesce(nullif(btrim(n -> 'data' ->> 'label'), ''), t), 120);
    IF nid IS NULL OR nid = '' OR nodes ? nid THEN
      err := err || jsonb_build_object('node_id', nid, 'message', 'Two steps have the same id. Delete one and add it again'); CONTINUE;
    END IF;
    IF t = 'entry' THEN
      IF start_id IS NOT NULL THEN err := err || jsonb_build_object('node_id', nid, 'message', 'A journey has one entry step. Delete this one'); END IF;
      start_id := coalesce(start_id, nid);
    END IF;
    nodes := nodes || jsonb_build_object(nid, jsonb_build_object('type', t, 'label', lbl, 'config', cfg, 'out', '{}'::jsonb));
  END LOOP;
  IF start_id IS NULL THEN
    RETURN jsonb_build_object('ok', FALSE, 'errors', err || jsonb_build_object('node_id', NULL, 'message', 'Add an entry step'), 'warnings', warn);
  END IF;

  -- Links
  FOR ed IN SELECT * FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_canvas -> 'edges') = 'array' THEN p_canvas -> 'edges' ELSE '[]' END) LOOP
    nid := ed ->> 'source'; tgt := ed ->> 'target';
    CONTINUE WHEN NOT nodes ? coalesce(nid, '') OR NOT nodes ? coalesce(tgt, '');
    outs := public.journey__outs(nodes -> nid ->> 'type', nodes -> nid -> 'config');
    o := coalesce(nullif(ed ->> 'sourceHandle', ''), outs[1]);
    CONTINUE WHEN o IS NULL OR NOT o = ANY (outs);
    IF nodes -> nid -> 'out' ? o THEN
      IF nodes -> nid -> 'out' ->> o <> tgt THEN err := err || jsonb_build_object('node_id', nid, 'message', 'One exit leads to two steps. Use a split to send people down different paths'); END IF;
      CONTINUE;
    END IF;
    IF tgt = start_id THEN err := err || jsonb_build_object('node_id', nid, 'message', 'A path cannot lead back to the entry step'); CONTINUE; END IF;
    nodes := jsonb_set(nodes, ARRAY[nid, 'out', o], to_jsonb(tgt));
  END LOOP;

  -- Steps people can reach
  seen := ARRAY[start_id]; todo := ARRAY[start_id];
  WHILE cardinality(todo) > 0 LOOP
    cur := todo[1]; todo := todo[2:];
    FOR tgt IN SELECT DISTINCT value FROM jsonb_each_text(nodes -> cur -> 'out') LOOP
      indeg := jsonb_set(indeg, ARRAY[tgt], to_jsonb(coalesce((indeg ->> tgt)::int, 0) + 1));
      IF NOT tgt = ANY (seen) THEN seen := seen || tgt; todo := todo || tgt; END IF;
    END LOOP;
  END LOOP;
  FOR nid IN SELECT jsonb_object_keys(nodes) LOOP
    IF NOT nid = ANY (seen) THEN
      warn := warn || jsonb_build_object('node_id', nid, 'message', format('"%s" is not connected, so nobody reaches it', nodes -> nid ->> 'label'));
      nodes := nodes - nid;
    END IF;
  END LOOP;
  -- No way back (every person has one position, and a step runs once per visit)
  ready := ARRAY[start_id];
  WHILE cardinality(ready) > 0 LOOP
    cur := ready[1]; ready := ready[2:]; done := done + 1;
    FOR tgt IN SELECT DISTINCT value FROM jsonb_each_text(nodes -> cur -> 'out') LOOP
      indeg := jsonb_set(indeg, ARRAY[tgt], to_jsonb((indeg ->> tgt)::int - 1));
      IF (indeg ->> tgt)::int = 0 THEN ready := ready || tgt; END IF;
    END LOOP;
  END LOOP;
  IF done < cardinality(seen) THEN err := err || jsonb_build_object('node_id', NULL, 'message', 'A path leads back to an earlier step. Journeys only move forward'); END IF;

  -- Settings
  tz := public.journey__tz(s ->> 'timezone');
  IF btrim(coalesce(s ->> 'timezone', '')) NOT IN ('', tz) THEN err := err || jsonb_build_object('node_id', NULL, 'message', 'Choose the time zone of the journey again'); END IF;
  s := s || jsonb_build_object('timezone', tz);
  q := s -> 'quiet_hours';
  IF q ->> 'enabled' = 'true' AND NOT (coalesce(q ->> 'start', '') ~ '^([01]\d|2[0-3]):[0-5]\d$' AND coalesce(q ->> 'end', '') ~ '^([01]\d|2[0-3]):[0-5]\d$') THEN
    err := err || jsonb_build_object('node_id', NULL, 'message', 'Quiet hours need a start and an end time'); END IF;
  q := s -> 'frequency_cap';
  IF q ->> 'enabled' = 'true' AND NOT (coalesce(q ->> 'count', '') ~ '^\d{1,3}$' AND (q ->> 'count')::int >= 1 AND coalesce(q ->> 'days', '') ~ '^\d{1,2}$' AND (q ->> 'days')::int BETWEEN 1 AND 30) THEN
    err := err || jsonb_build_object('node_id', NULL, 'message', 'The message limit needs a number of messages and 1 to 30 days'); END IF;
  IF coalesce(s ->> 'timeout_days', '') <> '' AND NOT (s ->> 'timeout_days' ~ '^\d{1,3}$' AND (s ->> 'timeout_days')::int >= 1) THEN
    err := err || jsonb_build_object('node_id', NULL, 'message', 'The longest time in the journey must be 1 to 999 days'); END IF;
  IF coalesce(s ->> 'exit_audience_id', '') <> '' AND public.journey__fixed_audience(p_tenant, p_env, s ->> 'exit_audience_id') = 'none' THEN
    err := err || jsonb_build_object('node_id', NULL, 'message', 'The audience in the exit rules no longer exists'); END IF;
  st := public.journey__local_ts(s ->> 'starts_at', tz); en := public.journey__local_ts(s ->> 'ends_at', tz);
  IF (btrim(coalesce(s ->> 'starts_at', '')) <> '' AND st IS NULL) OR (btrim(coalesce(s ->> 'ends_at', '')) <> '' AND en IS NULL) THEN
    err := err || jsonb_build_object('node_id', NULL, 'message', 'The start or end date is not a valid date'); END IF;
  IF en IS NOT NULL AND (en <= now() OR (st IS NOT NULL AND en <= st)) THEN
    err := err || jsonb_build_object('node_id', NULL, 'message', 'The end date must be in the future and after the start date'); END IF;
  SELECT coalesce(jsonb_agg(DISTINCT x), '[]') INTO ev FROM (
    SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(s -> 'exit_events') = 'array' THEN s -> 'exit_events' ELSE '[]' END) AS x
    UNION SELECT s -> 'goal' ->> 'event_type') y WHERE btrim(coalesce(x, '')) <> '';

  -- Entry
  ent := coalesce(nodes -> start_id -> 'config', '{}');
  IF coalesce(ent ->> 'kind', 'audience') = 'event' THEN
    IF btrim(coalesce(ent ->> 'event_type', '')) = '' THEN err := err || jsonb_build_object('node_id', start_id, 'message', 'Choose the event that lets people in');
    ELSE ev := ev || to_jsonb(ent ->> 'event_type'); END IF;
    IF NOT public.journey__rules_ok(ent -> 'rules') THEN err := err || jsonb_build_object('node_id', start_id, 'message', 'Every rule needs a detail of the event and a comparison'); END IF;
  ELSE
    IF public.journey__fixed_audience(p_tenant, p_env, ent ->> 'audience_id') = 'none' THEN
      err := err || jsonb_build_object('node_id', start_id, 'message', 'Choose the audience that enters');
    ELSE
      BEGIN PERFORM public.journey__rule(jsonb_build_object('audience_id', ent ->> 'audience_id'), p_tenant, p_env);
      EXCEPTION WHEN others THEN err := err || jsonb_build_object('node_id', start_id, 'message', regexp_replace(split_part(SQLERRM, E'\n', 1), '^AUD_[A-Z_]+:\s*', '')); END;
      IF coalesce(ent ->> 'people', 'customers') NOT IN ('customers', 'devices') THEN err := err || jsonb_build_object('node_id', start_id, 'message', 'Choose who the journey is for');
      ELSIF ent ->> 'people' = 'devices' AND NOT public.journey__push_audience(p_tenant, p_env, (ent ->> 'audience_id')::uuid) THEN
        err := err || jsonb_build_object('node_id', start_id, 'message', 'A web push journey needs an audience of web push subscribers. Choose one, or make it a journey for known customers'); END IF;
    END IF;
    IF coalesce(ent -> 'schedule' ->> 'repeat', 'once') NOT IN ('once', 'hourly', 'daily', 'weekly', 'monthly')
       OR (coalesce(ent -> 'schedule' ->> 'repeat', 'once') IN ('daily', 'weekly', 'monthly') AND coalesce(ent -> 'schedule' ->> 'time', '09:00') !~ '^([01]\d|2[0-3]):[0-5]\d$') THEN
      err := err || jsonb_build_object('node_id', start_id, 'message', 'Choose when the audience is read'); END IF;
    IF ent -> 'schedule' ->> 'repeat' = 'weekly' AND (NOT public.journey__days_ok(ent -> 'schedule' -> 'days') OR ent -> 'schedule' -> 'days' = '[]') THEN
      err := err || jsonb_build_object('node_id', start_id, 'message', 'Choose at least one weekday'); END IF;
    IF ent -> 'schedule' ->> 'repeat' = 'monthly' AND coalesce(ent -> 'schedule' ->> 'day', '1') !~ '^([1-9]|[12]\d|3[01])$' THEN
      err := err || jsonb_build_object('node_id', start_id, 'message', 'Choose a day of the month'); END IF;
  END IF;
  IF coalesce(ent ->> 'reentry', 'never') NOT IN ('never', 'always', 'days') OR (ent ->> 'reentry' = 'days' AND NOT (coalesce(ent ->> 'reentry_days', '') ~ '^\d{1,3}$' AND (ent ->> 'reentry_days')::int >= 1)) THEN
    err := err || jsonb_build_object('node_id', start_id, 'message', 'Choose after how many days a person can enter again'); END IF;
  IF coalesce(ent ->> 'max_entries', '') <> '' AND NOT (ent ->> 'max_entries' ~ '^\d{1,9}$' AND (ent ->> 'max_entries')::int >= 1) THEN
    err := err || jsonb_build_object('node_id', start_id, 'message', 'The maximum number of people must be 1 or more'); END IF;

  -- Steps
  FOR nid IN SELECT x FROM unnest(seen) x WHERE nodes ? x LOOP
    t := nodes -> nid ->> 'type'; cfg := nodes -> nid -> 'config'; lbl := nodes -> nid ->> 'label';
    IF c_off ? t THEN
      err := err || jsonb_build_object('node_id', nid, 'message', format('%s is not connected yet. Remove "%s" or use Web push instead', c_off ->> t, lbl)); CONTINUE;
    ELSIF t IS NULL OR NOT t = ANY (c_known) THEN
      err := err || jsonb_build_object('node_id', nid, 'message', format('"%s" is not a journey step any more. Remove it', lbl)); CONTINUE;
    END IF;
    FOREACH m IN ARRAY public.journey__check_step(p_tenant, p_env, t, cfg, nodes) || public.journey__check_names(t, cfg) LOOP
      err := err || jsonb_build_object('node_id', nid, 'message', format('%s: %s', lbl, m));
    END LOOP;
    -- A reaction to a message that is not sent on the way here can never come.
    IF ((t = 'wait_event' AND cfg ->> 'source' = 'message') OR (t = 'condition' AND cfg ->> 'check' = 'message')) AND nodes -> (cfg ->> 'message_node_id') ->> 'type' = 'send_web_push'
       AND NOT EXISTS (WITH RECURSIVE w(id) AS (SELECT cfg ->> 'message_node_id' UNION SELECT l.value FROM w, jsonb_each_text(nodes -> w.id -> 'out') l) SELECT 1 FROM w WHERE w.id = nid) THEN
      err := err || jsonb_build_object('node_id', nid, 'message', format('%s: the message chosen here is not sent before this step', lbl));
    END IF;
    IF t = 'wait_event' AND coalesce(cfg ->> 'source', 'event') = 'event' AND coalesce(cfg ->> 'event_type', '') <> '' THEN ev := ev || to_jsonb(cfg ->> 'event_type'); END IF;
    IF t = 'send_web_push' THEN nodes := jsonb_set(nodes, ARRAY[nid, 'config', 'content'], public.journey__push_content(cfg)); END IF;
    IF t IN ('update_profile', 'audience_add', 'audience_remove', 'best_offer') AND ent ->> 'people' = 'devices' AND coalesce(ent ->> 'kind', 'audience') <> 'event' THEN
      warn := warn || jsonb_build_object('node_id', nid, 'message', format('"%s" works on a customer profile. Anonymous subscribers skip it', lbl)); END IF;
    outs := public.journey__outs(t, cfg);
    IF t = 'entry' AND nodes -> nid -> 'out' = '{}' THEN err := err || jsonb_build_object('node_id', nid, 'message', 'Connect the entry to the first step');
    ELSIF t <> 'entry' THEN
      FOREACH o IN ARRAY outs LOOP
        CONTINUE WHEN o = 'holdout';  -- without a path of their own they take "No offer"
        IF NOT nodes -> nid -> 'out' ? o THEN
          warn := warn || jsonb_build_object('node_id', nid, 'message', CASE WHEN o = 'next' THEN format('Nothing comes after "%s": people finish the journey there', lbl)
            WHEN o = 'failed' THEN format('"%s": people for whom it fails leave the journey, because "Failed" leads nowhere', lbl)
            ELSE format('"%s": people on "%s" finish the journey, because that exit leads nowhere', lbl, coalesce(
              (SELECT x ->> 'label' FROM jsonb_array_elements(CASE WHEN jsonb_typeof(cfg -> 'paths') = 'array' THEN cfg -> 'paths' ELSE '[]' END) x WHERE x ->> 'id' = o LIMIT 1),
              CASE o WHEN 'timeout' THEN 'Timed out' WHEN 'no_offer' THEN 'No offer' ELSE initcap(regexp_replace(o, '^cat:', '')) END)) END);
        END IF;
      END LOOP;
    END IF;
  END LOOP;

  RETURN jsonb_build_object('ok', err = '[]', 'errors', err, 'warnings', warn,
    'graph', jsonb_build_object('start', start_id, 'nodes', nodes, 'settings', s, 'events', (SELECT coalesce(jsonb_agg(DISTINCT z), '[]') FROM jsonb_array_elements(ev) z)));
END $$;

-- ---------------------------------------------------------------------------
-- 5. Moving one person
-- ---------------------------------------------------------------------------
-- Why this person may not be messaged now, from the one eligibility check (D-088, script 151): Suppression hub, consent and rules. NULL = may be messaged.
-- The first person in a batch who reaches a message has the whole batch checked in one call (one call per person is about 90 times slower).
-- journey.batch = the people of this batch; journey.checked = {purpose: {customer: reason or null}}. Both last for one batch only.
-- journey.test_at = the moment a test run has reached (journey_test); empty in a live journey.
-- NULL where script 151 is not installed, and for a device without a known customer (it has no address and no profile).
CREATE OR REPLACE FUNCTION public.journey__blocked(p_i public.journey_instances, p_purpose TEXT)
RETURNS TEXT LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE c JSONB; me TEXT := p_i.customer_id::text; ids UUID[] := ARRAY[p_i.customer_id]; found JSONB;
BEGIN
  IF me IS NULL OR to_regprocedure('public.eligibility_check_internal(uuid,text,text,text,uuid,uuid[],timestamptz)') IS NULL THEN RETURN NULL; END IF;
  c := coalesce(nullif(current_setting('journey.checked', TRUE), ''), '{}')::jsonb;
  IF NOT coalesce(c -> p_purpose ? me, FALSE) THEN
    IF NOT c ? p_purpose THEN ids := ids || coalesce(nullif(current_setting('journey.batch', TRUE), ''), '{}')::uuid[]; END IF;
    SELECT jsonb_object_agg(e.customer_id, CASE WHEN e.eligible OR e.reason_code = 'no_contact' THEN NULL  -- the device was checked just before
        ELSE public.eligibility_reason_label(e.reason_code) || CASE WHEN e.reason_code = 'rule' THEN coalesce(': ' || e.detail, '') ELSE '' END END) INTO found
    FROM public.eligibility_check_internal(p_i.tenant_id, p_i.environment, 'web_push', p_purpose, NULL, ids, nullif(current_setting('journey.test_at', TRUE), '')::timestamptz) e;
    c := c || jsonb_build_object(p_purpose, coalesce(c -> p_purpose, '{}') || found);
    PERFORM set_config('journey.checked', c::text, TRUE);
  END IF;
  RETURN c -> p_purpose ->> me;
END $$;

-- Queue one push at the moment of sending. All checks happen here, not when the person entered.
-- Returns {r: queued|skipped|hold, ...}. In a test the message is written only so that later steps count it; journey_test undoes it.
CREATE OR REPLACE FUNCTION public.journey__push(p_i public.journey_instances, p_node_id TEXT, p_node JSONB, p_settings JSONB, p_vars JSONB, p_test BOOLEAN)
RETURNS JSONB LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  tz TEXT := p_settings ->> 'timezone'; cfg JSONB := p_node -> 'config'; devs UUID[]; until_at TIMESTAMPTZ; cap JSONB := p_settings -> 'frequency_cap';
  n INT; room INT; most INT; content JSONB; prov UUID; msgs TEXT[]; ikey TEXT := 'j:' || p_i.id || ':' || public.journey__node_key(p_node_id); day DATE := (timezone('utc', now()))::date;
  purpose TEXT := CASE WHEN p_node -> 'config' ->> 'purpose' = 'transactional' THEN 'transactional' ELSE 'marketing' END; no TEXT; would JSONB := '{}';
  at TIMESTAMPTZ := CASE WHEN p_test THEN coalesce(nullif(current_setting('journey.test_at', TRUE), '')::timestamptz, now()) ELSE now() END;
  -- Blocking or Recording only: one setting for campaigns and journeys (eligibility_mode_set, script 151).
  blocking BOOLEAN := coalesce((SELECT t.settings ->> 'eligibility_v2' = 'enforce' FROM public.tenants t WHERE t.id = p_i.tenant_id), FALSE)
    AND to_regprocedure('public.eligibility_check_internal(uuid,text,text,text,uuid,uuid[],timestamptz)') IS NOT NULL;
BEGIN
  -- When blocking, the check below decides for a transactional message: a marketing exclusion does not hold it back, a legal opt-out does.
  IF NOT (blocking AND purpose = 'transactional') AND EXISTS (SELECT 1 FROM public.exclusions x WHERE x.tenant_id = p_i.tenant_id AND x.environment = p_i.environment AND x.customer_id = p_i.customer_id
      AND (x.channel IS NULL OR x.channel = 'web_push') AND x.start_date <= current_date AND (x.end_date IS NULL OR x.end_date >= current_date)) THEN
    RETURN '{"r":"skipped","why":"Opted out or on the exclusion list"}';
  END IF;
  SELECT array_agg(w.id) INTO devs FROM (SELECT w.id FROM public.web_push_subscribers w
    WHERE w.tenant_id = p_i.tenant_id AND w.environment = p_i.environment AND ((p_i.subscriber_id IS NULL AND w.customer_id = p_i.customer_id) OR w.id = p_i.subscriber_id)
      AND (p_i.context -> '_devs' IS NULL OR p_i.context -> '_devs' ? w.id::text)  -- entered from an audience of devices
      AND w.subscription_status = 'active' AND coalesce(w.permission_status, 'granted') = 'granted' ORDER BY w.last_seen DESC NULLS LAST LIMIT 20) w;
  IF devs IS NULL THEN RETURN jsonb_build_object('r', 'skipped', 'why', CASE WHEN p_i.subscriber_id IS NOT NULL OR p_i.context ? '_devs' THEN 'The device they entered with does not accept web push (unsubscribed, blocked or expired)' ELSE 'No device that accepts web push' END); END IF;
  no := public.journey__blocked(p_i, purpose);
  IF no IS NOT NULL AND blocking THEN RETURN jsonb_build_object('r', 'skipped', 'why', no); END IF;
  IF no IS NOT NULL THEN would := jsonb_build_object('would_skip', no); END IF;  -- recording only: sent, with a note
  content := public.push_render_content(cfg -> 'content', p_vars, tz, p_node ->> 'label');

  IF NOT p_test THEN until_at := public.journey__quiet_until(p_settings, tz, now()); END IF;
  IF until_at IS NOT NULL THEN RETURN jsonb_build_object('r', 'hold', 'until', until_at, 'why', 'Quiet hours'); END IF;
  IF cap ->> 'enabled' = 'true' THEN
    SELECT count(DISTINCT o.idempotency_key) INTO n FROM public.web_push_outbox o
    WHERE (o.customer_id = p_i.customer_id OR (p_i.customer_id IS NULL AND o.subscriber_id = p_i.subscriber_id)) AND o.tenant_id = p_i.tenant_id AND o.environment = p_i.environment
      AND o.created_at > at - make_interval(days => (cap ->> 'days')::int) AND o.status IN ('queued', 'sending', 'delivered');
    IF n >= (cap ->> 'count')::int THEN
      RETURN jsonb_build_object('r', 'skipped', 'why', format('Message limit reached (%s in %s days)', cap ->> 'count', cap ->> 'days'));
    END IF;
  END IF;

  IF p_test THEN
    INSERT INTO public.web_push_outbox (tenant_id, environment, idempotency_key, subscriber_id, customer_id, content, journey_id, created_at)
    VALUES (p_i.tenant_id, p_i.environment, ikey, devs[1], p_i.customer_id, '{}', p_i.journey_id, at) ON CONFLICT DO NOTHING;
    PERFORM set_config('journey.checked', '', TRUE);
    RETURN jsonb_build_object('r', 'queued', 'devices', cardinality(devs), 'title', content ->> 'title', 'body', content ->> 'body', 'url', content ->> 'click_url') || would;
  END IF;

  SELECT p.id INTO prov FROM public.channel_providers p WHERE p.tenant_id = p_i.tenant_id AND p.environment = p_i.environment AND p.channel = 'web_push'
    AND coalesce(p.status, 'active') = 'active' AND CASE WHEN coalesce(cfg ->> 'provider_id', '') = '' THEN p.is_default ELSE p.id::text = cfg ->> 'provider_id' END LIMIT 1;
  IF prov IS NULL THEN RAISE EXCEPTION 'The Web Push channel is switched off or was removed'; END IF;

  -- The workspace's daily limit. Counted once per batch, under the lock every push sender uses.
  IF coalesce(current_setting('journey.push_room', TRUE), '') = '' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('web_push_cap:' || p_i.tenant_id::text, 0));
    SELECT count(*) INTO n FROM public.web_push_outbox o WHERE o.tenant_id = p_i.tenant_id AND o.send_on = day AND o.status <> 'skipped';
    room := greatest(coalesce(public.web_push_daily_cap(p_i.tenant_id), 100000) - n, 0);
  ELSE room := current_setting('journey.push_room')::int; END IF;
  IF room < cardinality(devs) THEN  -- more devices than the workspace may message in a whole day: the ones used last
    most := coalesce(public.web_push_daily_cap(p_i.tenant_id), 100000);
    IF most <= 0 THEN RETURN '{"r":"skipped","why":"The daily push limit of the workspace is 0"}'; END IF;
    devs := devs[1:most];
  END IF;
  IF room < cardinality(devs) THEN
    PERFORM set_config('journey.push_room', room::text, TRUE);
    RETURN jsonb_build_object('r', 'hold', 'until', ((day + 1)::timestamp + interval '5 minutes') AT TIME ZONE 'utc', 'why', 'Daily push limit of the workspace reached');
  END IF;

  WITH ins AS (
    INSERT INTO public.web_push_outbox (tenant_id, environment, idempotency_key, subscriber_id, customer_id, content, journey_id, delivery_id, delivery_name, provider_id, send_on)
    SELECT p_i.tenant_id, p_i.environment, ikey, d, p_i.customer_id, content, p_i.journey_id,
           'j:' || p_i.journey_id || ':' || public.journey__node_key(p_node_id), p_node ->> 'label', prov, day
    FROM unnest(devs) d
    ON CONFLICT (tenant_id, environment, idempotency_key, subscriber_id) DO NOTHING RETURNING message_id)
  SELECT array_agg(message_id::text) INTO msgs FROM ins;
  PERFORM set_config('journey.push_room', (room - coalesce(cardinality(msgs), 0))::text, TRUE);
  IF msgs IS NULL THEN  -- already queued by an earlier try
    SELECT array_agg(o.message_id::text) INTO msgs FROM public.web_push_outbox o
    WHERE o.tenant_id = p_i.tenant_id AND o.environment = p_i.environment AND o.idempotency_key = ikey;
  END IF;
  -- Another message to this person in the same batch is checked again, so message limits see this one.
  IF coalesce(current_setting('journey.checked', TRUE), '') <> '' THEN
    PERFORM set_config('journey.checked', (SELECT coalesce(jsonb_object_agg(k, v - coalesce(p_i.customer_id::text, '')), '{}')::text FROM jsonb_each(current_setting('journey.checked')::jsonb) z(k, v)), TRUE);
  END IF;
  RETURN jsonb_build_object('r', 'queued', 'devices', cardinality(msgs), 'title', content ->> 'title', 'body', content ->> 'body', 'url', content ->> 'click_url', 'msgs', to_jsonb(msgs)) || would;
END $$;

-- The messages after an offer carry it, as in campaigns (decision_message_sync, script 204): this is how the decision engine learns that the
-- offer was shown and clicked. Nothing to do where scripts 200 to 204 are not installed. Never stops a journey.
CREATE OR REPLACE FUNCTION public.journey__offer_sent(p_i public.journey_instances, p_msgs JSONB)
RETURNS VOID LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE d UUID;
BEGIN
  IF to_regclass('public.decision_messages') IS NULL OR NOT EXISTS (SELECT 1 FROM public.journey_tasks k WHERE k.instance_id = p_i.id AND k.kind = 'best_offer') THEN RETURN; END IF;
  SELECT x.id INTO d FROM public.journey_tasks k JOIN public.customer_decisions x ON x.tenant_id = p_i.tenant_id AND x.environment = p_i.environment
    AND x.request_key = 'run:' || p_i.id || ':' || k.node_id AND x.customer_id = p_i.customer_id AND x.arm <> 'none'
  WHERE k.instance_id = p_i.id AND k.kind = 'best_offer' ORDER BY x.decided_at DESC LIMIT 1;
  IF d IS NOT NULL THEN INSERT INTO public.decision_messages (message_id, tenant_id, decision_id) SELECT m, p_i.tenant_id, d FROM jsonb_array_elements_text(p_msgs) m ON CONFLICT DO NOTHING; END IF;
EXCEPTION WHEN others THEN RAISE WARNING 'journey__offer_sent: %', SQLERRM;
END $$;
-- Visits that ended without telling the person or another system about their offer: its budget and code are free again. (A visit that
-- failed can be tried again, so its offer stays until it runs out by itself.)
CREATE OR REPLACE FUNCTION public.journey__offers_back()
RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r RECORD; n INT := 0;
BEGIN
  IF to_regclass('public.decision_messages') IS NULL THEN RETURN 0; END IF;
  FOR r IN SELECT x.tenant_id, x.environment, array_agg(x.id) AS ids FROM (
      SELECT d.tenant_id, d.environment, d.id FROM public.journey_tasks k JOIN public.journey_instances i ON i.id = k.instance_id
      JOIN public.customer_decisions d ON d.tenant_id = i.tenant_id AND d.environment = i.environment AND d.request_key = 'run:' || i.id || ':' || k.node_id AND d.customer_id = i.customer_id
      WHERE k.kind = 'best_offer' AND k.finished_at > now() - interval '45 days' AND i.status IN ('completed', 'exited') AND i.completed_at > now() - interval '1 day' AND d.status = 'reserved' AND d.arm <> 'none'
        AND NOT EXISTS (SELECT 1 FROM public.decision_messages m WHERE m.decision_id = d.id)
        AND NOT EXISTS (SELECT 1 FROM public.journey_tasks w WHERE w.instance_id = i.id AND w.kind = 'webhook' AND w.attempts > 0) LIMIT 500) x GROUP BY 1, 2 LOOP
    n := n + public.decision__release(r.tenant_id, r.environment, r.ids, NULL);
  END LOOP;
  RETURN n;
EXCEPTION WHEN others THEN RAISE WARNING 'journey__offers_back: %', SQLERRM; RETURN 0;
END $$;

-- Which path of a split. A/B: the same person always gets the same one. Random: drawn fresh.
CREATE OR REPLACE FUNCTION public.journey__pick_path(p_cfg JSONB, p_type TEXT, p_node_id TEXT, p_customer UUID)
RETURNS TEXT LANGUAGE plpgsql VOLATILE SET search_path = public, pg_temp AS $$
DECLARE r NUMERIC; x JSONB; acc NUMERIC := 0; last TEXT;
BEGIN
  r := CASE WHEN p_type = 'split_ab' THEN (('x' || substr(md5(p_node_id || ':' || p_customer::text), 1, 7))::bit(28)::int % 10000) / 100.0 ELSE random() * 100 END;
  FOR x IN SELECT * FROM jsonb_array_elements(p_cfg -> 'paths') LOOP
    acc := acc + (x ->> 'weight')::numeric; last := x ->> 'id';
    IF r < acc THEN RETURN last; END IF;
  END LOOP;
  RETURN last;
END $$;

-- One person walks until they must wait or are finished. Everything that happened is returned; the caller
-- writes it down. The row is updated here (not in a test). An error keeps the person at the step for a retry.
CREATE OR REPLACE FUNCTION public.journey__walk(p_i public.journey_instances, p_g JSONB, p_test BOOLEAN DEFAULT FALSE, p_choices JSONB DEFAULT '{}')
RETURNS JSONB[] LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  i public.journey_instances := p_i; hist JSONB[] := '{}'; c public.customers%ROWTYPE; s JSONB := p_g -> 'settings'; tz TEXT := p_g -> 'settings' ->> 'timezone';
  node JSONB; t TEXT; cfg JSONB; o TEXT; nxt TEXT; det JSONB; hops INT := 0; vars JSONB; due TIMESTAMPTZ; why TEXT; r JSONB; x JSONB; k TEXT; v TEXT;
  park TEXT; msg TEXT; since TIMESTAMPTZ; late TIMESTAMPTZ := p_i.next_run_at; b BOOLEAN; aud UUID; ended TEXT; reason TEXT;
  sub public.web_push_subscribers%ROWTYPE; dv JSONB := '{}'; was JSONB;
  clock TIMESTAMPTZ := now();  -- moves over the waits in a test
BEGIN
  IF i.subscriber_id IS NULL THEN
    SELECT * INTO c FROM public.customers WHERE id = i.customer_id;
    IF NOT FOUND OR c.deleted_at IS NOT NULL OR c.status = 'merged' THEN ended := 'exited'; reason := 'Profile was deleted'; END IF;
  ELSE  -- a push device: known or not, and that can change on the way
    SELECT * INTO sub FROM public.web_push_subscribers WHERE id = i.subscriber_id AND tenant_id = i.tenant_id;
    IF NOT FOUND THEN ended := 'exited'; reason := 'The web push subscriber was deleted'; END IF;
    dv := public.journey__device_vars(sub);
    SELECT * INTO c FROM public.customers WHERE id = sub.customer_id AND tenant_id = i.tenant_id AND environment = i.environment AND status <> 'merged';
    IF c.deleted_at IS NOT NULL THEN ended := 'exited'; reason := 'Profile was deleted';
    ELSIF i.customer_id IS DISTINCT FROM c.id THEN
      i.customer_id := c.id;
      IF NOT p_test THEN UPDATE public.journey_instances SET customer_id = c.id WHERE id = i.id; END IF;
    END IF;
  END IF;
  IF ended IS NOT NULL THEN NULL;
  ELSIF i.timeout_at IS NOT NULL AND i.timeout_at <= now() AND NOT p_test THEN ended := 'exited'; reason := 'Reached the longest time allowed in the journey'; END IF;

  LOOP
    EXIT WHEN ended IS NOT NULL;
    hops := hops + 1;
    IF hops > 200 THEN RAISE EXCEPTION 'too many steps in one go'; END IF;
    node := p_g -> 'nodes' -> i.current_node_id;
    o := NULL; park := NULL; due := NULL; det := '{}'; why := NULL; was := i.context -> 'vars';

    BEGIN
      IF node IS NULL THEN RAISE EXCEPTION 'This step is missing from the version the person entered on'; END IF;
      t := node ->> 'type'; cfg := node -> 'config';
      IF coalesce(s ->> 'exit_audience_id', '') <> '' AND t <> 'entry' AND i.step_state IN ('new', 'wait', 'hold') THEN
        IF public.journey__visit_in(i, (s ->> 'exit_audience_id')::uuid) THEN ended := 'exited'; reason := 'Joined the audience in the exit rules'; END IF;
      END IF;

      IF ended IS NULL THEN
      CASE t
        WHEN 'entry', 'merge' THEN o := 'next';

        WHEN 'exit' THEN ended := 'completed'; reason := 'Reached the exit';

        WHEN 'wait' THEN
          due := i.step_entered_at + public.journey__interval(cfg ->> 'value', cfg ->> 'unit');
          IF p_test THEN o := 'next'; det := jsonb_build_object('would_wait_until', due);
          ELSIF due <= now() THEN o := 'next'; ELSE park := 'wait'; END IF;

        WHEN 'wait_until' THEN
          due := CASE WHEN cfg ->> 'mode' = 'time'
            THEN public.journey__next_time(cfg ->> 'time', ARRAY(SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(cfg -> 'days') = 'array' THEN cfg -> 'days' ELSE '[]' END)::int), tz, i.step_entered_at)
            ELSE public.journey__local_ts(cfg ->> 'at', tz) END;
          IF due IS NULL THEN RAISE EXCEPTION 'The date of this wait is not valid'; END IF;
          IF p_test THEN o := 'next'; det := jsonb_build_object('would_wait_until', greatest(due, clock));
          ELSIF due <= now() THEN o := 'next'; ELSE park := 'wait'; END IF;

        WHEN 'wait_event' THEN
          due := i.step_entered_at + public.journey__interval(cfg ->> 'timeout_value', cfg ->> 'timeout_unit');
          IF p_test THEN
            o := CASE WHEN p_choices ->> i.current_node_id = 'timeout' THEN 'timeout' ELSE 'happened' END;
            det := jsonb_build_object('assumed', TRUE, 'would_wait_until', due);
          ELSE
            IF cfg ->> 'source' = 'message' THEN
              b := CASE WHEN i.subscriber_id IS NULL THEN public.journey__reacted(i.customer_id, i.context, cfg ->> 'message_node_id', cfg ->> 'reaction', due)
                        ELSE public.journey__device_reacted(i.tenant_id, i.context, cfg ->> 'message_node_id', cfg ->> 'reaction', due) END;
            ELSE
              -- Events since the person arrived. "Arrived" goes back to when they were due (at most 15 minutes),
              -- so an event in the gap before the engine woke up is not missed.
              since := coalesce((i.context #>> ARRAY['_since', i.current_node_id])::timestamptz, i.step_entered_at);
              x := public.journey__did(i, sub.ecid, cfg ->> 'event_type', cfg -> 'rules', since, due, FALSE);
              b := x IS NOT NULL;
              IF b THEN i.context := public.journey__keep(i.context, public.journey__flat(public.journey__save_as(t, cfg), x)); END IF;
            END IF;
            IF b THEN o := 'happened'; ELSIF due <= now() THEN o := 'timeout'; ELSE park := 'event'; END IF;
          END IF;

        WHEN 'condition' THEN
          CASE coalesce(cfg ->> 'check', 'profile')
            WHEN 'profile' THEN
              IF i.subscriber_id IS NOT NULL THEN
                b := public.journey__device_matches(i, coalesce(node ->> 'pred', public.push_audience_compile(jsonb_build_object('root', cfg -> 'root'), i.tenant_id, i.environment)));
              ELSE EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.customers c WHERE c.id = $3 AND c.tenant_id = $1 AND c.environment = $2 AND '
                || coalesce(node ->> 'pred', public.journey__rule(jsonb_build_object('schemaSlug', 'customer', 'root', cfg -> 'root'), i.tenant_id, i.environment)) || ')' INTO b USING i.tenant_id, i.environment, i.customer_id; END IF;
            WHEN 'audience' THEN b := public.journey__visit_in(i, (cfg ->> 'audience_id')::uuid);
            WHEN 'reachable' THEN
              IF i.subscriber_id IS NOT NULL THEN b := sub.subscription_status = 'active' AND coalesce(sub.permission_status, 'granted') = 'granted';
              ELSE EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.customers c WHERE c.id = $3 AND ' || public.audience__reach('web_push') || ')' INTO b USING i.tenant_id, i.environment, i.customer_id; END IF;
              b := b AND NOT EXISTS (SELECT 1 FROM public.exclusions e WHERE e.tenant_id = i.tenant_id AND e.environment = i.environment AND e.customer_id = i.customer_id
                AND (e.channel IS NULL OR e.channel = 'web_push') AND e.start_date <= current_date AND (e.end_date IS NULL OR e.end_date >= current_date));
            WHEN 'event' THEN
              since := CASE WHEN cfg ->> 'since' = 'days' THEN now() - make_interval(days => (cfg ->> 'days')::int) ELSE i.entered_at END;
              x := public.journey__did(i, sub.ecid, cfg ->> 'event_type', cfg -> 'rules', since, 'infinity', TRUE);
              b := x IS NOT NULL;
              IF b THEN i.context := public.journey__keep(i.context, public.journey__flat(public.journey__save_as(t, cfg), x)); END IF;
            WHEN 'message' THEN
              b := CASE WHEN i.subscriber_id IS NULL THEN public.journey__reacted(i.customer_id, i.context, cfg ->> 'message_node_id', cfg ->> 'reaction')
                        ELSE public.journey__device_reacted(i.tenant_id, i.context, cfg ->> 'message_node_id', cfg ->> 'reaction') END;
            WHEN 'value' THEN
              b := public.journey__compare(coalesce(i.context -> 'vars' ->> (cfg ->> 'field'), to_jsonb(c) ->> (cfg ->> 'field'), dv ->> (cfg ->> 'field'), CASE WHEN cfg ->> 'field' = 'customer_id' THEN c.id::text END), cfg ->> 'operator', cfg ->> 'value');
            ELSE RAISE EXCEPTION 'This condition has no rule';
          END CASE;
          o := CASE WHEN b THEN 'yes' ELSE 'no' END;
          IF p_test AND p_choices ->> i.current_node_id IN ('yes', 'no') THEN o := p_choices ->> i.current_node_id; det := '{"assumed":true}'; END IF;

        WHEN 'split_ab', 'split_random' THEN
          o := public.journey__pick_path(cfg, t, i.current_node_id, coalesce(i.subscriber_id, i.customer_id));
          det := jsonb_build_object('path', (SELECT x2 ->> 'label' FROM jsonb_array_elements(cfg -> 'paths') x2 WHERE x2 ->> 'id' = o));
          i.context := public.journey__keep(i.context, jsonb_build_object(public.journey__save_as(t, cfg) || '.path', coalesce(nullif(det ->> 'path', ''), o)));

        WHEN 'send_web_push' THEN
          r := public.journey__push(i, i.current_node_id, node, s, coalesce(to_jsonb(c), '{}') || jsonb_build_object('customer_id', c.id) || dv || coalesce(i.context -> 'vars', '{}'), p_test);
          IF r ->> 'r' = 'hold' THEN
            due := (r ->> 'until')::timestamptz; park := 'hold'; why := r ->> 'why';
          ELSE
            o := 'next';
            IF r ? 'msgs' THEN i.context := jsonb_set(i.context, '{_msgs}', coalesce(i.context -> '_msgs', '{}') || jsonb_build_object(i.current_node_id, r -> 'msgs')); PERFORM public.journey__offer_sent(i, r -> 'msgs'); END IF;
            hist := hist || jsonb_build_object('n', i.current_node_id, 'e', r ->> 'r', 'd', r - 'r' - 'msgs' || CASE WHEN p_test THEN '{"test":true}'::jsonb ELSE '{}' END);
          END IF;

        WHEN 'webhook', 'ai_generate', 'ai_classify', 'best_offer' THEN
          IF p_test THEN
            o := coalesce(CASE WHEN p_choices ->> i.current_node_id = ANY (public.journey__outs(t, cfg)) THEN p_choices ->> i.current_node_id END, (public.journey__outs(t, cfg))[1]);
            det := '{"not_run":true}';
          ELSIF i.step_state = 'done' THEN
            r := coalesce(i.context -> '_result', '{}'); o := r ->> 'out';
            x := coalesce(r -> 'vars', '{}');
            -- The day a voucher ends, as people write it: {{voucher_expires}}, the same as in broadcasts.
            IF t = 'best_offer' THEN x := x || jsonb_build_object('voucher_expires', coalesce(to_char(timezone(tz, (x ->> 'voucher_expires_at')::timestamptz), 'FMDD Mon YYYY'), '')); END IF;
            i.context := public.journey__keep(i.context - '_result', x);
            IF r ->> 'error' IS NOT NULL THEN det := jsonb_build_object('error', r ->> 'error'); END IF;
          ELSIF t = 'best_offer' AND i.customer_id IS NULL THEN o := 'no_offer'; det := '{"why":"Offers need a known customer"}';
          ELSE
            INSERT INTO public.journey_tasks (tenant_id, environment, journey_id, instance_id, node_id, kind, label, config)
            VALUES (i.tenant_id, i.environment, i.journey_id, i.id, i.current_node_id, t, node ->> 'label', cfg) ON CONFLICT (instance_id, node_id) DO NOTHING;
            park := 'task'; due := now() + interval '1 day';
          END IF;

        WHEN 'update_profile' THEN
          IF i.customer_id IS NULL THEN
            o := 'next'; det := '{"why":"Not a known customer, so there is no profile to change"}';
          ELSE
          vars := to_jsonb(c) || jsonb_build_object('customer_id', c.id) || dv || coalesce(i.context -> 'vars', '{}'); r := '{}';
          FOR x IN SELECT * FROM jsonb_array_elements(cfg -> 'fields') LOOP
            k := x ->> 'field';
            IF NOT k = ANY (public.journey__profile_fields()) THEN RAISE EXCEPTION 'The field "%" cannot be changed by a journey', k; END IF;
            v := nullif(left(btrim(coalesce(public.push_render_text(x ->> 'value', vars, tz), '')), 500), '');
            CONTINUE WHEN v IS NULL AND x ->> 'value' LIKE '%{{%';  -- nothing to fill in: keep what we know
            r := r || jsonb_build_object(k, v);
            IF NOT p_test THEN EXECUTE format('UPDATE public.customers SET %I = $1, updated_at = now() WHERE id = $2 AND tenant_id = $3', k) USING v, i.customer_id, i.tenant_id; END IF;
          END LOOP;
          IF p_test THEN c := jsonb_populate_record(c, r); ELSE SELECT * INTO c FROM public.customers WHERE id = i.customer_id; END IF;
          o := 'next'; det := jsonb_build_object('set', r);
          END IF;

        WHEN 'audience_add', 'audience_remove' THEN
          aud := (cfg ->> 'audience_id')::uuid;
          IF public.journey__fixed_audience(i.tenant_id, i.environment, aud::text) <> 'static' THEN RAISE EXCEPTION 'The audience of this step is not a fixed list any more'; END IF;
          IF i.customer_id IS NULL THEN det := '{"why":"Not a known customer, so the audience was not changed"}';
          ELSIF NOT p_test THEN
            PERFORM public.journey__list_change(aud, i.customer_id, t = 'audience_add');
          END IF;
          o := 'next';

        ELSE RAISE EXCEPTION 'This kind of step cannot run yet';
      END CASE;
      END IF;

    EXCEPTION WHEN others THEN
      msg := left(split_part(SQLERRM, E'\n', 1), 300);
      IF p_test THEN
        hist := hist || jsonb_build_object('n', i.current_node_id, 'e', 'failed', 'd', jsonb_build_object('error', msg));
        RETURN hist;
      END IF;
      i.attempts := i.attempts + 1; i.last_error := msg;
      IF i.attempts >= 5 THEN ended := 'failed'; reason := msg;
      ELSE
        i.next_run_at := now() + (ARRAY[1, 5, 15, 60])[i.attempts] * interval '1 minute';
        hist := hist || jsonb_build_object('n', i.current_node_id, 'e', 'retry', 'd', jsonb_build_object('error', msg, 'try', i.attempts, 'next', i.next_run_at));
        UPDATE public.journey_instances SET current_node_id = i.current_node_id, step_state = i.step_state, step_entered_at = i.step_entered_at, context = i.context,
          attempts = i.attempts, last_error = i.last_error, next_run_at = i.next_run_at, status = 'waiting' WHERE id = i.id;
        RETURN hist;
      END IF;
    END;
    EXIT WHEN ended IS NOT NULL;

    IF park IS NOT NULL THEN
      IF i.step_state IS DISTINCT FROM park OR park = 'hold' THEN
        hist := hist || jsonb_build_object('n', i.current_node_id, 'e', CASE park WHEN 'hold' THEN 'held' ELSE 'waiting' END,
          'd', jsonb_strip_nulls(jsonb_build_object('until', CASE WHEN park <> 'task' THEN due END, 'why', why)));
      END IF;
      UPDATE public.journey_instances SET status = 'waiting', current_node_id = i.current_node_id, step_state = park, step_entered_at = i.step_entered_at, context = i.context,
        attempts = 0, last_error = NULL, next_run_at = least(due, i.timeout_at) WHERE id = i.id;
      RETURN hist;
    END IF;

    -- On to the next step. A test does not wait: its clock moves to the end of the wait, so message limits count what they would count then.
    IF p_test AND due > clock AND (t IN ('wait', 'wait_until') OR o = 'timeout') THEN
      clock := due; PERFORM set_config('journey.test_at', clock::text, TRUE), set_config('journey.checked', '', TRUE);
    END IF;
    IF i.context -> 'vars' IS DISTINCT FROM was THEN det := det || public.journey__added(was, i.context -> 'vars'); END IF;
    hist := hist || jsonb_build_object('n', i.current_node_id, 'e', 'passed', 'd', det || jsonb_build_object('out', o));
    nxt := coalesce(node -> 'out' ->> o, CASE WHEN o = 'holdout' THEN node -> 'out' ->> 'no_offer' END);
    IF nxt IS NULL THEN
      IF o = 'failed' AND t IN ('webhook', 'ai_generate', 'ai_classify', 'best_offer') THEN
        ended := 'failed'; reason := coalesce(det ->> 'error', 'The step failed');
        hist := hist[1:cardinality(hist) - 1];  -- counted as failed, not as passed
      ELSE ended := 'completed'; reason := 'Reached the end of the path'; END IF;
      EXIT;
    END IF;
    i.current_node_id := nxt; i.step_state := 'new'; i.attempts := 0; i.step_entered_at := CASE WHEN p_test THEN clock ELSE now() END;
    IF p_g #>> ARRAY['nodes', nxt, 'type'] = 'wait_event' THEN
      i.context := jsonb_set(i.context, '{_since}', coalesce(i.context -> '_since', '{}') || jsonb_build_object(nxt, greatest(least(coalesce(late, now()), now()), now() - interval '15 minutes')));
    END IF;
    hist := hist || jsonb_build_object('n', nxt, 'e', 'entered', 'd', '{}'::jsonb);
  END LOOP;

  hist := hist || jsonb_build_object('n', i.current_node_id, 'e', ended, 'd', jsonb_build_object('reason', reason));
  IF NOT p_test THEN
    UPDATE public.journey_instances SET status = ended, exit_reason = reason, current_node_id = i.current_node_id, step_state = 'new', step_entered_at = i.step_entered_at,
      context = i.context, attempts = i.attempts, last_error = CASE WHEN ended = 'failed' THEN reason END, next_run_at = NULL, completed_at = now() WHERE id = i.id;
    IF ended <> 'completed' THEN UPDATE public.journey_tasks SET status = 'cancelled', finished_at = now() WHERE instance_id = i.id AND status IN ('queued', 'running'); END IF;
  END IF;
  RETURN hist;
END $$;

-- Before a fixed list changes for the first time in this minute: make sure every saved member is in the member table.
CREATE OR REPLACE FUNCTION public.journey__audience_sync_in(p_audience UUID)
RETURNS VOID LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO public.journey_audience_dirty VALUES (p_audience) ON CONFLICT DO NOTHING;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM public.audience_lists l WHERE l.audience_id = p_audience) THEN RETURN; END IF;  -- imported lists have their own rows
  INSERT INTO public.cohort_members (cohort_id, cohort_slug, tenant_id, environment, customer_id)
  SELECT a.id, a.slug, a.tenant_id, a.environment, c.id
  FROM public.audiences a
  CROSS JOIN LATERAL (SELECT s.member_ids FROM public.cohort_snapshots s WHERE s.cohort_id = a.id ORDER BY s.captured_at DESC LIMIT 1) snap
  CROSS JOIN LATERAL unnest(snap.member_ids) u(id)
  JOIN public.customers c ON c.id = u.id AND c.tenant_id = a.tenant_id
  WHERE a.id = p_audience ON CONFLICT (cohort_id, customer_id) DO NOTHING;
END $$;

-- Put one person on a fixed list, or take them off. An imported list keeps its rows as the truth (sql/146), so a later
-- import or refresh keeps what a journey did.
CREATE OR REPLACE FUNCTION public.journey__list_change(p_audience UUID, p_customer UUID, p_add BOOLEAN)
RETURNS VOID LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE l public.audience_lists;
BEGIN
  PERFORM public.journey__audience_sync_in(p_audience);
  SELECT * INTO l FROM public.audience_lists WHERE audience_id = p_audience;
  IF FOUND THEN
    IF NOT l.match THEN RAISE EXCEPTION 'This list is not matched to customers, so people cannot be added or removed'; END IF;
    IF NOT p_add THEN DELETE FROM public.audience_list_members m WHERE m.audience_id = p_audience AND m.customer_id = p_customer;
    ELSIF NOT EXISTS (SELECT 1 FROM public.audience_list_members m WHERE m.audience_id = p_audience AND m.customer_id = p_customer) THEN
      INSERT INTO public.audience_list_members AS m (audience_id, tenant_id, environment, identifier, customer_id)
      SELECT p_audience, l.tenant_id, l.environment,
             coalesce(CASE l.id_kind WHEN 'email' THEN public.audience__list_norm('email', c.email) WHEN 'mobile' THEN public.audience__list_norm('mobile', c.mobile) END, c.id::text), c.id
      FROM public.customers c WHERE c.id = p_customer AND c.tenant_id = l.tenant_id
      ON CONFLICT (audience_id, identifier) DO UPDATE SET customer_id = EXCLUDED.customer_id;
    END IF;
  END IF;
  IF p_add THEN
    INSERT INTO public.cohort_members (cohort_id, cohort_slug, tenant_id, environment, customer_id)
    SELECT a.id, a.slug, a.tenant_id, a.environment, p_customer FROM public.audiences a WHERE a.id = p_audience ON CONFLICT (cohort_id, customer_id) DO NOTHING;
  ELSE DELETE FROM public.cohort_members m WHERE m.cohort_id = p_audience AND m.customer_id = p_customer; END IF;
END $$;

-- End of the minute: write the changed lists back as the saved list the rest of the app reads.
CREATE OR REPLACE FUNCTION public.journey__audience_sync_out()
RETURNS INT LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE a RECORD; ids UUID[]; n INT := 0;
BEGIN
  FOR a IN SELECT d.audience_id AS id, x.tenant_id, x.environment FROM public.journey_audience_dirty d JOIN public.audiences x ON x.id = d.audience_id FOR UPDATE OF d SKIP LOCKED LOOP
    IF EXISTS (SELECT 1 FROM public.audience_lists l WHERE l.audience_id = a.id) THEN
      UPDATE public.audiences SET member_count = (SELECT count(DISTINCT m.customer_id) FROM public.audience_list_members m WHERE m.audience_id = a.id) WHERE id = a.id;
      DELETE FROM public.journey_audience_dirty WHERE audience_id = a.id;
      n := n + 1; CONTINUE;
    END IF;
    SELECT coalesce(array_agg(m.customer_id ORDER BY m.matched_at, m.customer_id), '{}') INTO ids FROM public.cohort_members m WHERE m.cohort_id = a.id;
    UPDATE public.cohort_snapshots SET member_ids = ids, member_count = cardinality(ids), captured_at = now()
    WHERE id = (SELECT s.id FROM public.cohort_snapshots s WHERE s.cohort_id = a.id ORDER BY s.captured_at DESC LIMIT 1);
    IF NOT FOUND THEN INSERT INTO public.cohort_snapshots (cohort_id, tenant_id, environment, member_ids, member_count) VALUES (a.id, a.tenant_id, a.environment, ids, cardinality(ids)); END IF;
    UPDATE public.audiences SET member_count = cardinality(ids) WHERE id = a.id;
    DELETE FROM public.journey_audience_dirty WHERE audience_id = a.id;
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;

-- Write down what happened: one row per thing in the history, and the counters on the canvas.
-- p_rows: [{i: instance, n: step, e: event, d: details}]
CREATE OR REPLACE FUNCTION public.journey__record(p_tenant UUID, p_journey UUID, p_rows JSONB[])
RETURNS VOID LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF coalesce(cardinality(p_rows), 0) = 0 THEN RETURN; END IF;
  INSERT INTO public.journey_step_history (tenant_id, journey_id, instance_id, node_id, event, details)
  SELECT p_tenant, p_journey, (x ->> 'i')::uuid, x ->> 'n', x ->> 'e', coalesce(x -> 'd', '{}') FROM unnest(p_rows) WITH ORDINALITY u(x, o) ORDER BY o;
  INSERT INTO public.journey_step_stats AS s (journey_id, node_id, tenant_id, entered, passed, queued, skipped, failed, exited, outs)
  SELECT p_journey, n, p_tenant, coalesce(sum(c) FILTER (WHERE e = 'entered'), 0), coalesce(sum(c) FILTER (WHERE e IN ('passed', 'completed') AND counts), 0),
         coalesce(sum(c) FILTER (WHERE e = 'queued'), 0), coalesce(sum(c) FILTER (WHERE e = 'skipped'), 0), coalesce(sum(c) FILTER (WHERE e = 'failed'), 0), coalesce(sum(c) FILTER (WHERE e = 'exited'), 0),
         coalesce(jsonb_object_agg(out_id, c) FILTER (WHERE out_id IS NOT NULL), '{}')
  FROM (SELECT x ->> 'n' AS n, x ->> 'e' AS e, CASE WHEN x ->> 'e' = 'passed' THEN x -> 'd' ->> 'out' END AS out_id,
               -- "completed" right after "passed" at the last step is the same person leaving once
               NOT (x ->> 'e' = 'completed' AND x -> 'd' ->> 'reason' = 'Reached the end of the path') AS counts, count(*) AS c
        FROM unnest(p_rows) x WHERE x ->> 'n' IS NOT NULL GROUP BY 1, 2, 3, 4) z
  GROUP BY n ORDER BY n
  ON CONFLICT (journey_id, node_id) DO UPDATE SET entered = s.entered + EXCLUDED.entered, passed = s.passed + EXCLUDED.passed, queued = s.queued + EXCLUDED.queued,
    skipped = s.skipped + EXCLUDED.skipped, failed = s.failed + EXCLUDED.failed, exited = s.exited + EXCLUDED.exited,
    outs = (SELECT coalesce(jsonb_object_agg(k, coalesce((s.outs ->> k)::bigint, 0) + coalesce((EXCLUDED.outs ->> k)::bigint, 0)), '{}')
            FROM (SELECT jsonb_object_keys(s.outs || EXCLUDED.outs) k) kk);
END $$;

-- ---------------------------------------------------------------------------
-- 6. Leaving early and coming in
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.journey__leave(p_ids UUID[], p_reason TEXT)
RETURNS INT LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE r RECORD; n INT := 0;
BEGIN
  FOR r IN
    WITH u AS (UPDATE public.journey_instances SET status = 'exited', exit_reason = p_reason, completed_at = now(), next_run_at = NULL
               WHERE id = ANY (p_ids) AND status IN ('entered', 'active', 'waiting') RETURNING id, tenant_id, journey_id, current_node_id)
    SELECT tenant_id, journey_id, count(*) AS c, array_agg(id) AS ids,
           array_agg(jsonb_build_object('i', id, 'n', current_node_id, 'e', 'exited', 'd', jsonb_build_object('reason', p_reason))) AS rows
    FROM u GROUP BY 1, 2
  LOOP
    PERFORM public.journey__record(r.tenant_id, r.journey_id, r.rows);
    UPDATE public.journey_tasks SET status = 'cancelled', finished_at = now() WHERE instance_id = ANY (r.ids) AND status IN ('queued', 'running');
    n := n + r.c;
  END LOOP;
  RETURN n;
END $$;

-- Let people in. The caller holds the journey row (FOR UPDATE), so the maximum is exact.
-- p_devices: the ids are push devices (web push journey) instead of customers.
DROP FUNCTION IF EXISTS public.journey__enter(public.journey_runtime, UUID[], JSONB, UUID, TIMESTAMPTZ);
CREATE OR REPLACE FUNCTION public.journey__enter(p_r public.journey_runtime, p_ids UUID[], p_vars JSONB DEFAULT '{}', p_event UUID DEFAULT NULL, p_at TIMESTAMPTZ DEFAULT now(), p_devices BOOLEAN DEFAULT FALSE)
RETURNS INT LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  g JSONB; mode TEXT := coalesce(p_r.entry ->> 'reentry', 'never'); room BIGINT; n INT; days INT := coalesce(nullif(p_r.entry ->> 'reentry_days', '')::int, 1); st TEXT; tmo TIMESTAMPTZ;
  many BOOLEAN := coalesce(p_r.entry ->> 'parallel', '') = 'true';
BEGIN
  -- A one-time audience that is published again only lets new people in.
  IF p_event IS NULL AND p_r.last_entry_at IS NOT NULL AND coalesce(p_r.entry -> 'schedule' ->> 'repeat', 'once') = 'once' THEN mode := 'never'; END IF;
  room := coalesce(nullif(p_r.entry ->> 'max_entries', '')::bigint - (SELECT entered_count FROM public.journey_runtime WHERE journey_id = p_r.journey_id), 2000000);
  IF room <= 0 THEN RETURN 0; END IF;
  SELECT graph INTO g FROM public.journey_published_versions WHERE id = p_r.live_version_id;
  st := g ->> 'start'; tmo := now() + make_interval(days => nullif(g -> 'settings' ->> 'timeout_days', '')::int);
  WITH cand AS (SELECT z.cid, z.sid FROM (
    SELECT c.id AS cid, NULL::uuid AS sid FROM unnest(p_ids) u(id) JOIN public.customers c ON c.id = u.id AND c.tenant_id = p_r.tenant_id AND c.environment = p_r.environment
    WHERE NOT p_devices AND c.deleted_at IS NULL AND c.status <> 'merged'
      AND CASE mode WHEN 'never' THEN NOT EXISTS (SELECT 1 FROM public.journey_instances v WHERE v.journey_id = p_r.journey_id AND v.customer_id = c.id AND v.published_version_id IS NOT NULL)
                    WHEN 'days' THEN NOT EXISTS (SELECT 1 FROM public.journey_instances v WHERE v.journey_id = p_r.journey_id AND v.customer_id = c.id AND v.published_version_id IS NOT NULL
                                                   AND v.entered_at > now() - make_interval(days => days))
                    ELSE TRUE END
      AND (many OR NOT EXISTS (SELECT 1 FROM public.journey_instances v WHERE v.journey_id = p_r.journey_id AND v.customer_id = c.id AND v.published_version_id IS NOT NULL
                                 AND v.exclusive AND v.status IN ('entered', 'active', 'waiting')))  -- people inside do not use up a place
    UNION ALL
    SELECT c.id, w.id FROM unnest(p_ids) u(id) JOIN public.web_push_subscribers w ON w.id = u.id AND w.tenant_id = p_r.tenant_id AND w.environment = p_r.environment
    LEFT JOIN public.customers c ON c.id = w.customer_id AND c.tenant_id = p_r.tenant_id AND c.environment = p_r.environment AND c.deleted_at IS NULL AND c.status <> 'merged'
    WHERE p_devices
      AND NOT EXISTS (SELECT 1 FROM public.journey_instances v WHERE v.journey_id = p_r.journey_id AND v.subscriber_id = w.id AND v.published_version_id IS NOT NULL
                        AND CASE mode WHEN 'never' THEN TRUE WHEN 'days' THEN v.entered_at > now() - make_interval(days => days) OR v.status IN ('entered', 'active', 'waiting') ELSE v.status IN ('entered', 'active', 'waiting') END)) z
    LIMIT room),
  ins AS (
    INSERT INTO public.journey_instances (tenant_id, environment, journey_id, published_version_id, customer_id, subscriber_id, status, current_node_id, step_state, step_entered_at, next_run_at,
      timeout_at, exclusive, entry_event_id, context)
    SELECT p_r.tenant_id, p_r.environment, p_r.journey_id, p_r.live_version_id, cid, sid, 'active', st, 'new', now(), least(p_at, now()), tmo, NOT many, p_event,
           CASE WHEN p_vars = '{}' THEN '{}' ELSE jsonb_build_object('vars', p_vars) END FROM cand
    ON CONFLICT DO NOTHING
    RETURNING id),
  h AS (INSERT INTO public.journey_step_history (tenant_id, journey_id, instance_id, node_id, event, details)
        SELECT p_r.tenant_id, p_r.journey_id, id, st, 'entered', jsonb_strip_nulls(jsonb_build_object('event', CASE WHEN p_event IS NOT NULL THEN p_r.entry ->> 'event_type' END, 'version', p_r.version_no)) || CASE WHEN p_vars = '{}' THEN '{}' ELSE public.journey__added('{}', p_vars) END FROM ins)
  SELECT count(*) INTO n FROM ins;
  IF n > 0 THEN
    INSERT INTO public.journey_step_stats AS s (journey_id, node_id, tenant_id, entered) VALUES (p_r.journey_id, st, p_r.tenant_id, n)
    ON CONFLICT (journey_id, node_id) DO UPDATE SET entered = s.entered + n;
    UPDATE public.journey_runtime SET entered_count = entered_count + n WHERE journey_id = p_r.journey_id;
  END IF;
  RETURN n;
END $$;

-- ---------------------------------------------------------------------------
-- 7. Events in
-- ---------------------------------------------------------------------------
-- Copies only events a journey listens to. Never raises: collecting events must not depend on journeys.
CREATE OR REPLACE FUNCTION public.journey_capture_events()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO public.journey_event_inbox (tenant_id, environment, customer_id, event_type, event_id, properties, at)
  SELECT n.tenant_id, n.environment, n.customer_id, n.event_type, n.id, CASE WHEN length(n.properties::text) < 32000 THEN n.properties ELSE '{}' END, n."timestamp"
  FROM new_rows n
  WHERE n.customer_id IS NOT NULL AND n."timestamp" > now() - interval '24 hours'
    AND EXISTS (SELECT 1 FROM public.journey_listeners l WHERE l.tenant_id = n.tenant_id AND l.environment = n.environment AND l.event_type = n.event_type)
  ON CONFLICT (event_id) DO NOTHING;
  -- Anonymous visitors count only while their browser's push device is inside a web push journey.
  INSERT INTO public.journey_event_inbox (tenant_id, environment, ecid, event_type, event_id, properties, at)
  SELECT n.tenant_id, n.environment, w.ecid, n.event_type, n.id, CASE WHEN length(n.properties::text) < 32000 THEN n.properties ELSE '{}' END, n."timestamp"
  FROM new_rows n CROSS JOIN LATERAL (SELECT s.ecid FROM public.web_push_subscribers s WHERE s.tenant_id = n.tenant_id AND s.environment = n.environment AND s.ecid IN (n.ecid, n.anonymous_id)
    AND EXISTS (SELECT 1 FROM public.journey_instances i WHERE i.subscriber_id = s.id AND i.status IN ('entered', 'active', 'waiting')) LIMIT 1) w
  WHERE n.customer_id IS NULL AND n."timestamp" > now() - interval '24 hours'
    AND EXISTS (SELECT 1 FROM public.journey_listeners l WHERE l.tenant_id = n.tenant_id AND l.environment = n.environment AND l.event_type = n.event_type)
  ON CONFLICT (event_id) DO NOTHING;
  RETURN NULL;
EXCEPTION WHEN others THEN RAISE WARNING 'journey_capture_events: %', SQLERRM; RETURN NULL;
END $$;

-- An anonymous visitor became known: their recent events count from now on.
CREATE OR REPLACE FUNCTION public.journey_capture_late()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW."timestamp" > now() - interval '24 hours' AND EXISTS (SELECT 1 FROM public.journey_listeners l WHERE l.tenant_id = NEW.tenant_id AND l.environment = NEW.environment AND l.event_type = NEW.event_type) THEN
    INSERT INTO public.journey_event_inbox (tenant_id, environment, customer_id, event_type, event_id, properties, at)
    VALUES (NEW.tenant_id, NEW.environment, NEW.customer_id, NEW.event_type, NEW.id, CASE WHEN length(NEW.properties::text) < 32000 THEN NEW.properties ELSE '{}' END, NEW."timestamp")
    ON CONFLICT (event_id) DO NOTHING;
  END IF;
  RETURN NULL;
EXCEPTION WHEN others THEN RAISE WARNING 'journey_capture_late: %', SQLERRM; RETURN NULL;
END $$;

-- Opens and clicks of a journey's own messages wake the people waiting for them.
CREATE OR REPLACE FUNCTION public.journey_capture_reactions()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO public.journey_event_inbox (tenant_id, environment, customer_id, subscriber_id, event_type, journey_id, event_id, at)
  SELECT n.tenant_id, n.environment, n.customer_id, d.id, 'message.' || n.event, n.journey_id, n.id, n."timestamp" FROM new_rows n
  CROSS JOIN LATERAL (SELECT CASE WHEN n.metadata ->> 'subscriber_id' ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN (n.metadata ->> 'subscriber_id')::uuid END AS id) d
  WHERE n.journey_id IS NOT NULL AND (n.customer_id IS NOT NULL OR d.id IS NOT NULL) AND n.event IN ('opened', 'clicked')
    AND EXISTS (SELECT 1 FROM public.journey_runtime r WHERE r.journey_id = n.journey_id AND r.tenant_id = n.tenant_id)
  ON CONFLICT (event_id) DO NOTHING;
  RETURN NULL;
EXCEPTION WHEN others THEN RAISE WARNING 'journey_capture_reactions: %', SQLERRM; RETURN NULL;
END $$;

-- Also called when a journey is published: sql/v2 rebuilds these tables and drops their triggers.
CREATE OR REPLACE FUNCTION public.journey__ensure_triggers()
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.events'::regclass AND tgname = 'journey_capture') THEN
    CREATE TRIGGER journey_capture AFTER INSERT ON public.events REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.journey_capture_events();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.events'::regclass AND tgname = 'journey_capture_late') THEN
    CREATE TRIGGER journey_capture_late AFTER UPDATE OF customer_id ON public.events FOR EACH ROW
      WHEN (OLD.customer_id IS NULL AND NEW.customer_id IS NOT NULL) EXECUTE FUNCTION public.journey_capture_late();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.engagement_log'::regclass AND tgname = 'journey_capture') THEN
    CREATE TRIGGER journey_capture AFTER INSERT ON public.engagement_log REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.journey_capture_reactions();
  END IF;
END $$;
SELECT public.journey__ensure_triggers();

-- Handle up to p_limit waiting events, oldest first: leave, reach the goal, wake up, come in.
CREATE OR REPLACE FUNCTION public.journey__run_events(p_limit INT DEFAULT 300)
RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE picked BIGINT[]; e public.journey_event_inbox; evs public.journey_event_inbox[]; r public.journey_runtime; v RECORD; left_now BOOLEAN; js UUID[]; j UUID; s JSONB; n INT := 0; bad UUID[]; msg TEXT; vis UUID[];
BEGIN
  -- Workspaces take turns: the oldest events of each, so one busy workspace never holds up the others.
  WITH RECURSIVE w AS (
    (SELECT tenant_id FROM public.journey_event_inbox ORDER BY tenant_id LIMIT 1)
    UNION ALL SELECT (SELECT q.tenant_id FROM public.journey_event_inbox q WHERE q.tenant_id > w.tenant_id ORDER BY q.tenant_id LIMIT 1) FROM w WHERE w.tenant_id IS NOT NULL)
  SELECT array_agg(z.id) INTO picked FROM (
    SELECT x.id FROM w CROSS JOIN LATERAL (SELECT q.id, row_number() OVER (ORDER BY q.id) AS turn FROM (SELECT b.id FROM public.journey_event_inbox b WHERE b.tenant_id = w.tenant_id AND b.run_after <= now() ORDER BY b.id LIMIT 100) q) x
    WHERE w.tenant_id IS NOT NULL ORDER BY x.turn, x.id LIMIT p_limit) z;
  IF picked IS NULL THEN RETURN 0; END IF;
  WITH d AS (DELETE FROM public.journey_event_inbox WHERE id IN (
      SELECT id FROM public.journey_event_inbox WHERE id = ANY (picked) ORDER BY id FOR UPDATE SKIP LOCKED) RETURNING *)
  SELECT array_agg(d ORDER BY d.id) INTO evs FROM d;
  FOREACH e IN ARRAY coalesce(evs, '{}') LOOP
    n := n + 1; bad := '{}';
    BEGIN
      IF e.journey_id IS NOT NULL THEN
        UPDATE public.journey_instances SET next_run_at = now() WHERE journey_id = e.journey_id AND customer_id = e.customer_id AND published_version_id IS NOT NULL
          AND status = 'waiting' AND step_state = 'event';
        UPDATE public.journey_instances SET next_run_at = now() WHERE journey_id = e.journey_id AND subscriber_id = e.subscriber_id AND published_version_id IS NOT NULL
          AND status = 'waiting' AND step_state = 'event';
        CONTINUE;
      END IF;
      CONTINUE WHEN NOT public.tenant_is_active(e.tenant_id);
      js := ARRAY(SELECT DISTINCT l.journey_id FROM public.journey_listeners l WHERE l.tenant_id = e.tenant_id AND l.environment = e.environment AND l.event_type = e.event_type
                    AND (e.todo IS NULL OR l.journey_id = ANY (e.todo)) ORDER BY 1);
      FOREACH j IN ARRAY js LOOP
        BEGIN  -- each journey by itself: one that fails does not hold up the others, and only it tries again
        SELECT * INTO r FROM public.journey_runtime WHERE journey_id = j FOR UPDATE;
        CONTINUE WHEN NOT FOUND OR r.state IN ('stopped', 'finished');
        left_now := FALSE;
        IF e.customer_id IS NOT NULL THEN vis := ARRAY(SELECT i.id FROM public.journey_instances i WHERE i.journey_id = j AND i.customer_id = e.customer_id AND i.status IN ('entered', 'active', 'waiting'));
        ELSE vis := ARRAY(SELECT i.id FROM public.web_push_subscribers w JOIN public.journey_instances i ON i.subscriber_id = w.id AND i.journey_id = j AND i.status IN ('entered', 'active', 'waiting')
                          WHERE w.tenant_id = e.tenant_id AND w.environment = e.environment AND w.ecid = e.ecid); END IF;
        FOR v IN SELECT i.id, i.status, i.step_state, i.goal_reached_at, i.tenant_id, i.current_node_id, i.entered_at, p.graph -> 'settings' AS s
                 FROM public.journey_instances i JOIN public.journey_published_versions p ON p.id = i.published_version_id
                 WHERE i.id = ANY (vis) AND i.status IN ('entered', 'active', 'waiting') AND i.entry_event_id IS DISTINCT FROM e.event_id FOR UPDATE OF i LOOP
          CONTINUE WHEN e.at < v.entered_at - interval '15 minutes';
          s := v.s;
          IF s -> 'goal' ->> 'event_type' = e.event_type AND v.goal_reached_at IS NULL THEN
            UPDATE public.journey_instances SET goal_reached_at = now() WHERE id = v.id;
            PERFORM public.journey__record(v.tenant_id, j, ARRAY[jsonb_build_object('i', v.id, 'n', v.current_node_id, 'e', 'goal', 'd', jsonb_build_object('event', e.event_type))]);
            IF s -> 'goal' ->> 'exit' = 'true' THEN PERFORM public.journey__leave(ARRAY[v.id], 'Reached the goal'); left_now := TRUE; CONTINUE; END IF;
          END IF;
          IF coalesce(s -> 'exit_events', '[]') ? e.event_type THEN
            PERFORM public.journey__leave(ARRAY[v.id], format('Exit event: %s', e.event_type)); left_now := TRUE; CONTINUE;
          END IF;
          IF v.step_state = 'event' THEN UPDATE public.journey_instances SET next_run_at = now() WHERE id = v.id; END IF;
        END LOOP;
        IF NOT left_now AND e.customer_id IS NOT NULL AND r.state = 'live' AND r.entry ->> 'kind' = 'event' AND r.entry ->> 'event_type' = e.event_type
           AND (r.starts_at IS NULL OR r.starts_at <= now()) AND (r.ends_at IS NULL OR r.ends_at > now())
           AND public.journey__event_matches(e.properties, r.entry -> 'rules') THEN
          PERFORM public.journey__enter(r, ARRAY[e.customer_id], public.journey__event_vars(e.event_type, e.properties), e.event_id, e.at);
        END IF;
        IF e.attempts > 0 AND r.last_error LIKE 'An event could not be handled%' THEN UPDATE public.journey_runtime SET last_error = NULL WHERE journey_id = j; END IF;
        EXCEPTION WHEN others THEN
          bad := bad || j; msg := left(split_part(SQLERRM, E'\n', 1), 300);
          UPDATE public.journey_runtime SET last_error_at = now(), last_error = CASE WHEN e.attempts < 27 THEN 'An event could not be handled and is tried again: '
            ELSE 'An event could not be handled for a day and was given up: ' END || msg WHERE journey_id = j;
        END;
      END LOOP;
    EXCEPTION WHEN others THEN bad := coalesce(e.todo, '{}'); msg := SQLERRM; e.attempts := greatest(e.attempts, 0);
      IF cardinality(bad) = 0 THEN bad := NULL; END IF;  -- not one journey: the whole event again
    END;
    -- Again after 1, 5, 15 and 60 minutes, then every hour for a day.
    IF bad IS NULL OR cardinality(bad) > 0 THEN
      IF e.attempts < 27 THEN
        INSERT INTO public.journey_event_inbox (tenant_id, environment, customer_id, subscriber_id, ecid, event_type, journey_id, event_id, properties, at, attempts, run_after, todo)
        VALUES (e.tenant_id, e.environment, e.customer_id, e.subscriber_id, e.ecid, e.event_type, e.journey_id, e.event_id, e.properties, e.at, e.attempts + 1,
                now() + (ARRAY[1, 5, 15, 60])[least(e.attempts + 1, 4)] * interval '1 minute', bad) ON CONFLICT DO NOTHING;
      ELSE RAISE WARNING 'journey event % given up: %', e.event_id, msg; END IF;
    END IF;
  END LOOP;
  RETURN n;
END $$;

-- ---------------------------------------------------------------------------
-- 8. The minute
-- ---------------------------------------------------------------------------
-- One audience entry that is due.
CREATE OR REPLACE FUNCTION public.journey__run_entry()
RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r public.journey_runtime; ids UUID[]; aud UUID;
BEGIN
  SELECT * INTO r FROM public.journey_runtime q WHERE q.state = 'live' AND q.next_entry_at <= now() AND public.tenant_is_active(q.tenant_id)
  ORDER BY q.next_entry_at LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN 0; END IF;
  BEGIN
    aud := (r.entry ->> 'audience_id')::uuid;
    IF r.entry ->> 'people' = 'devices' THEN
      -- Web push journey: every device of the audience that can receive, known or anonymous. Known customers on the general exclusion list stay out.
      EXECUTE 'SELECT array_agg(z.id) FROM (SELECT s.id FROM public.web_push_subscribers s LEFT JOIN public.customers c ON c.id = s.customer_id AND c.tenant_id = $1 AND c.environment = $2'
        || ' WHERE s.tenant_id = $1 AND s.environment = $2 AND s.subscription_status = ''active'' AND coalesce(s.permission_status, ''granted'') = ''granted'' AND c.deleted_at IS NULL'
        || ' AND NOT EXISTS (SELECT 1 FROM public.exclusions x WHERE x.tenant_id = $1 AND x.environment = $2 AND x.customer_id = c.id AND x.channel IS NULL AND x.start_date <= current_date AND (x.end_date IS NULL OR x.end_date >= current_date))'
        || ' AND (' || public.push_audience_compile(jsonb_build_object('audience_id', aud), r.tenant_id, r.environment) || ') LIMIT 1000000) z' INTO ids USING r.tenant_id, r.environment;
      PERFORM public.journey__enter(r, coalesce(ids, '{}'), p_devices => TRUE);
    ELSIF public.journey__push_audience(r.tenant_id, r.environment, aud) THEN
      -- The known customers of its devices, without those on the general exclusion list (as audience_members_for).
      EXECUTE 'SELECT array_agg(c.id) FROM public.customers c WHERE c.tenant_id = $1 AND c.environment = $2 AND c.deleted_at IS NULL AND c.status <> ''merged'''
        || ' AND NOT EXISTS (SELECT 1 FROM public.exclusions x WHERE x.tenant_id = $1 AND x.environment = $2 AND x.customer_id = c.id AND x.channel IS NULL AND x.start_date <= current_date AND (x.end_date IS NULL OR x.end_date >= current_date))'
        || ' AND ' || public.journey__rule(jsonb_build_object('audience_id', aud), r.tenant_id, r.environment) INTO ids USING r.tenant_id, r.environment;
      PERFORM public.journey__enter(r, coalesce(ids, '{}'));
      -- Their messages go to the devices that matched, not to every device they have.
      EXECUTE 'UPDATE public.journey_instances i SET context = coalesce(i.context, ''{}'') || jsonb_build_object(''_devs'', d.ids) FROM (SELECT s.customer_id, jsonb_agg(s.id) AS ids'
        || ' FROM public.web_push_subscribers s JOIN public.customers c ON c.id = s.customer_id AND c.tenant_id = s.tenant_id AND c.environment = s.environment'
        || ' WHERE s.tenant_id = $1 AND s.environment = $2 AND (' || public.push_audience_compile(jsonb_build_object('audience_id', aud), r.tenant_id, r.environment) || ') GROUP BY 1) d'
        || ' WHERE i.journey_id = $3 AND i.customer_id = d.customer_id AND i.step_state = ''new'' AND i.step_entered_at = now() AND i.published_version_id IS NOT NULL' USING r.tenant_id, r.environment, r.journey_id;
    ELSE
      ids := ARRAY(SELECT public.audience_members_for(r.tenant_id, r.environment, aud, 10, 1000000));
      PERFORM public.journey__enter(r, ids);
    END IF;
    UPDATE public.journey_runtime SET last_entry_at = now(), next_entry_at = public.journey__next_entry(entry, timezone, now()), last_error = NULL WHERE journey_id = r.journey_id;
  EXCEPTION WHEN others THEN
    UPDATE public.journey_runtime SET next_entry_at = now() + interval '15 minutes', last_error_at = now(),
      last_error = 'Reading the audience failed: ' || left(regexp_replace(split_part(SQLERRM, E'\n', 1), '^AUD_[A-Z_]+:\s*', ''), 300) WHERE journey_id = r.journey_id;
  END;
  RETURN 1;
END $$;

-- Journeys with somebody due (or somebody to send away). Workspaces take turns, and so do the journeys in one:
-- first one journey of every workspace, the one that was moved longest ago; then the second; and so on.
CREATE OR REPLACE FUNCTION public.journey__due_list()
RETURNS UUID[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce(array_agg(z.journey_id ORDER BY z.turn, z.served_at NULLS FIRST, z.at), '{}') FROM (
  SELECT r.journey_id, r.served_at, d.at, row_number() OVER (PARTITION BY r.tenant_id ORDER BY r.served_at NULLS FIRST, d.at) AS turn
  FROM public.journey_runtime r
  CROSS JOIN LATERAL (SELECT i.next_run_at AS at FROM public.journey_instances i
    WHERE i.journey_id = r.journey_id AND i.published_version_id IS NOT NULL AND i.status IN ('entered', 'active', 'waiting')
      AND (i.next_run_at <= now() OR r.state = 'stopped') ORDER BY i.next_run_at LIMIT 1) d
  WHERE r.state IN ('live', 'closed', 'stopped') AND public.tenant_is_active(r.tenant_id)) z;
$$;

-- Works out the rules of the profile conditions once per batch instead of once per person.
CREATE OR REPLACE FUNCTION public.journey__with_rules(p_g JSONB, p_tenant UUID, p_env TEXT)
RETURNS JSONB LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE k TEXT; n JSONB; dev BOOLEAN := p_g #>> ARRAY['nodes', p_g ->> 'start', 'config', 'people'] = 'devices' AND coalesce(p_g #>> ARRAY['nodes', p_g ->> 'start', 'config', 'kind'], 'audience') <> 'event';
BEGIN
  FOR k, n IN SELECT key, value FROM jsonb_each(p_g -> 'nodes') WHERE value ->> 'type' = 'condition' AND coalesce(value -> 'config' ->> 'check', 'profile') = 'profile' LOOP
    BEGIN
      p_g := jsonb_set(p_g, ARRAY['nodes', k, 'pred'], to_jsonb(CASE WHEN dev THEN public.push_audience_compile(jsonb_build_object('root', n -> 'config' -> 'root'), p_tenant, p_env)
        ELSE public.journey__rule(jsonb_build_object('schemaSlug', 'customer', 'root', n -> 'config' -> 'root'), p_tenant, p_env) END));
    EXCEPTION WHEN others THEN NULL;  -- the step itself reports it, per person
    END;
  END LOOP;
  RETURN p_g;
END $$;

-- One batch of one journey.
CREATE OR REPLACE FUNCTION public.journey__batch(p_journey UUID, p_limit INT)
RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r public.journey_runtime; people public.journey_instances[]; i public.journey_instances; g JSONB; gv UUID; all_h JSONB[] := '{}'; h JSONB[]; x JSONB; ids UUID[]; msg TEXT; n INT := 0;
BEGIN
  -- Shared lock: Pause and Stop wait for this batch and nothing moves after them.
  SELECT * INTO r FROM public.journey_runtime WHERE journey_id = p_journey FOR SHARE;
  IF NOT FOUND OR r.state NOT IN ('live', 'closed', 'stopped') THEN RETURN 0; END IF;
  PERFORM set_config('journey.push_room', '', TRUE), set_config('journey.checked', '', TRUE), set_config('journey.batch', '', TRUE);

  IF r.state = 'stopped' THEN
    ids := ARRAY(SELECT id FROM public.journey_instances WHERE journey_id = p_journey AND published_version_id IS NOT NULL AND status IN ('entered', 'active', 'waiting')
                 LIMIT 2000 FOR UPDATE SKIP LOCKED);
    RETURN public.journey__leave(ids, 'Journey was stopped');
  END IF;

  SELECT array_agg(q) INTO people FROM (
    SELECT * FROM public.journey_instances WHERE journey_id = p_journey AND published_version_id IS NOT NULL AND status IN ('entered', 'active', 'waiting') AND next_run_at <= now()
    ORDER BY next_run_at LIMIT p_limit FOR UPDATE SKIP LOCKED) q;
  IF people IS NULL THEN RETURN 0; END IF;
  PERFORM set_config('journey.batch', ARRAY(SELECT DISTINCT p.customer_id FROM unnest(people) p WHERE p.customer_id IS NOT NULL)::text, TRUE);

  FOREACH i IN ARRAY people LOOP
    n := n + 1;
    IF gv IS DISTINCT FROM i.published_version_id THEN
      gv := i.published_version_id; SELECT public.journey__with_rules(graph, r.tenant_id, r.environment) INTO g FROM public.journey_published_versions WHERE id = gv;
    END IF;
    BEGIN
      h := public.journey__walk(i, g);
      FOREACH x IN ARRAY h LOOP all_h := all_h || (x || jsonb_build_object('i', i.id)); END LOOP;
    EXCEPTION WHEN others THEN  -- something outside one step: never lose the person, never block the others
      msg := left(SQLERRM, 300);
      UPDATE public.journey_instances SET attempts = attempts + 1, last_error = msg, next_run_at = now() + interval '5 minutes',
        status = CASE WHEN attempts >= 4 THEN 'failed' ELSE status END, exit_reason = CASE WHEN attempts >= 4 THEN msg END, completed_at = CASE WHEN attempts >= 4 THEN now() END WHERE id = i.id;
      all_h := all_h || jsonb_build_object('i', i.id, 'n', i.current_node_id, 'e', CASE WHEN i.attempts >= 4 THEN 'failed' ELSE 'retry' END, 'd', jsonb_build_object('error', msg));
    END;
  END LOOP;
  PERFORM public.journey__record(r.tenant_id, p_journey, all_h);
  IF r.last_error LIKE 'Moving people failed%' THEN UPDATE public.journey_runtime SET last_error = NULL WHERE journey_id = p_journey; END IF;
  RETURN n;
END $$;

-- A batch that cannot be saved is undone and shown on the journey; it never stops the other journeys.
CREATE OR REPLACE FUNCTION public.journey__run_batch(p_journey UUID, p_limit INT DEFAULT 200)
RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  RETURN public.journey__batch(p_journey, p_limit);
EXCEPTION WHEN others THEN
  UPDATE public.journey_runtime SET last_error = 'Moving people failed: ' || left(split_part(SQLERRM, E'\n', 1), 300), last_error_at = now() WHERE journey_id = p_journey;
  RETURN 0;
END $$;

-- Dates and endings.
CREATE OR REPLACE FUNCTION public.journey__housekeep()
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE public.journey_engine_status SET last_started = now() WHERE TRUE;
  UPDATE public.journey_runtime SET state = 'closed', state_changed_at = now(), next_entry_at = NULL WHERE state = 'live' AND ends_at <= now();
  WITH f AS (UPDATE public.journey_runtime r SET state = CASE WHEN r.stopping THEN 'stopped' ELSE 'finished' END, stopping = FALSE, state_changed_at = now()
  WHERE (r.state = 'closed' OR (r.state = 'live' AND r.entry ->> 'kind' IS DISTINCT FROM 'event' AND r.next_entry_at IS NULL))
    AND NOT EXISTS (SELECT 1 FROM public.journey_instances i WHERE i.journey_id = r.journey_id AND i.published_version_id IS NOT NULL AND i.status IN ('entered', 'active', 'waiting'))
  RETURNING r.journey_id, r.state)
  UPDATE public.journeys j SET status = 'archived' FROM f WHERE j.id = f.journey_id AND f.state = 'stopped';
END $$;

-- Start journey-worker for steps that call the internet. The address is the pipeline worker's with the last part changed.
CREATE OR REPLACE FUNCTION public.journey__kick_worker()
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE u TEXT; k TEXT; n INT;
BEGIN
  -- One call per 80 waiting tasks, at most 10 at once.
  SELECT ceil(count(*) / 80.0) INTO n FROM (SELECT 1 FROM public.journey_tasks WHERE status IN ('queued', 'running') AND run_after <= now() AND (status = 'queued' OR lease_until < now()) LIMIT 800) z;
  IF n = 0 THEN RETURN FALSE; END IF;
  IF to_regclass('vault.decrypted_secrets') IS NULL THEN RETURN FALSE; END IF;
  EXECUTE 'SELECT max(decrypted_secret) FILTER (WHERE name = ''pipeline_worker_url''), max(decrypted_secret) FILTER (WHERE name = ''pipeline_worker_key'')
           FROM vault.decrypted_secrets WHERE name IN (''pipeline_worker_url'', ''pipeline_worker_key'')' INTO u, k;
  IF u IS NULL OR k IS NULL THEN RETURN FALSE; END IF;
  EXECUTE format('SELECT net.http_post(url := $1, headers := $2, body := ''{}''::jsonb) FROM generate_series(1, %s)', n)
    USING regexp_replace(u, '[^/]+/?$', 'journey-worker'), jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || k);
  RETURN TRUE;
EXCEPTION WHEN others THEN RAISE WARNING 'journey worker could not be started: %', SQLERRM; RETURN FALSE;
END $$;

CREATE OR REPLACE FUNCTION public.journey__after(p_work INT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.journey__audience_sync_out();
  IF p_work > 0 THEN PERFORM public.journey__offers_back(); END IF;
  UPDATE public.journey_engine_status SET last_finished = now(), last_work = p_work WHERE TRUE;
  PERFORM public.journey__kick_worker();
  IF p_work > 0 THEN
    BEGIN PERFORM public.push_worker_top_up(); EXCEPTION WHEN others THEN RAISE WARNING 'push worker could not be started: %', SQLERRM; END;
  END IF;
END $$;

-- Called every minute by pg_cron. Saves after every batch, so a crash loses at most the batch it was in.
CREATE OR REPLACE PROCEDURE public.journey_engine_run(p_seconds INT DEFAULT 45, p_batch INT DEFAULT 200)
LANGUAGE plpgsql AS $$
DECLARE t0 TIMESTAMPTZ := clock_timestamp(); t1 TIMESTAMPTZ; total INT := 0; work INT; n INT; js UUID[]; j UUID;
BEGIN
  IF NOT (SELECT s.enabled FROM public.journey_engine_status s) THEN RETURN; END IF;
  PERFORM public.journey__housekeep(); COMMIT;
  LOOP
    work := 0; t1 := clock_timestamp();
    LOOP  -- at most a quarter of the minute, so a flood of events never holds up the people who are due
      n := public.journey__run_events(300); COMMIT; work := work + n;
      EXIT WHEN n = 0 OR clock_timestamp() - t1 > make_interval(secs => p_seconds / 4.0);
    END LOOP;
    t1 := clock_timestamp();
    LOOP
      n := public.journey__run_entry(); COMMIT; work := work + n;
      EXIT WHEN n = 0 OR clock_timestamp() - t1 > make_interval(secs => p_seconds / 4.0);
    END LOOP;
    js := public.journey__due_list();
    FOREACH j IN ARRAY js LOOP
      EXIT WHEN clock_timestamp() - t0 > make_interval(secs => p_seconds) OR NOT (SELECT s.enabled FROM public.journey_engine_status s);
      n := public.journey__run_batch(j, p_batch); COMMIT; work := work + n;
      UPDATE public.journey_runtime SET served_at = clock_timestamp() WHERE journey_id = j; COMMIT;
    END LOOP;
    total := total + work;
    EXIT WHEN work = 0 OR clock_timestamp() - t0 > make_interval(secs => p_seconds) OR NOT (SELECT s.enabled FROM public.journey_engine_status s);
  END LOOP;
  PERFORM public.journey__after(total); COMMIT;
END $$;

-- Once a day: history older than 90 days, finished tasks, listeners nobody needs, missing triggers.
CREATE OR REPLACE FUNCTION public.journey_engine_cleanup()
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE h INT; t INT; l INT; c INT;
BEGIN
  PERFORM public.journey__ensure_triggers();
  DELETE FROM public.journey_step_history WHERE id IN (
    SELECT s.id FROM public.journey_step_history s JOIN public.journey_instances i ON i.id = s.instance_id
    WHERE s.at < now() - interval '90 days' AND i.status IN ('completed', 'exited', 'failed') LIMIT 200000);
  GET DIAGNOSTICS h = ROW_COUNT;
  DELETE FROM public.journey_tasks k USING public.journey_instances i WHERE i.id = k.instance_id AND i.status IN ('completed', 'exited', 'failed') AND k.created_at < now() - interval '30 days';
  GET DIAGNOSTICS t = ROW_COUNT;
  UPDATE public.journey_instances SET context = '{}' WHERE published_version_id IS NOT NULL AND status IN ('completed', 'exited', 'failed') AND completed_at < now() - interval '90 days' AND context <> '{}';
  GET DIAGNOSTICS c = ROW_COUNT;
  DELETE FROM public.journey_listeners x USING public.journey_runtime r WHERE r.journey_id = x.journey_id AND (r.state IN ('stopped', 'finished') OR (x.version_id <> r.live_version_id
    AND NOT EXISTS (SELECT 1 FROM public.journey_instances i WHERE i.published_version_id = x.version_id AND i.status IN ('entered', 'active', 'waiting'))));
  GET DIAGNOSTICS l = ROW_COUNT;
  RETURN jsonb_build_object('history', h, 'tasks', t, 'contexts', c, 'listeners', l);
END $$;

-- ---------------------------------------------------------------------------
-- 9. Tasks for journey-worker (service role only)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.journey__finish_task(p_task UUID, p_status TEXT, p_out TEXT, p_vars JSONB, p_error TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE t public.journey_tasks;
BEGIN
  UPDATE public.journey_tasks SET status = p_status, error = left(p_error, 500), finished_at = now(), lease_until = NULL WHERE id = p_task RETURNING * INTO t;
  UPDATE public.journey_instances SET step_state = 'done', next_run_at = now(),
    context = context || jsonb_build_object('_result', jsonb_strip_nulls(jsonb_build_object('out', p_out, 'vars', coalesce(p_vars, '{}'), 'error', left(p_error, 300))))
  WHERE id = t.instance_id AND current_node_id = t.node_id AND step_state = 'task' AND status = 'waiting';
  RETURN FOUND;
END $$;

CREATE OR REPLACE FUNCTION public.journey_tasks_claim(p_limit INT DEFAULT 20, p_lease_seconds INT DEFAULT 300)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE k RECORD; res JSONB;
BEGIN
  IF NOT (SELECT s.enabled FROM public.journey_engine_status s) THEN RETURN '[]'; END IF;
  -- A worker that vanished three times: take the Failed exit.
  FOR k IN SELECT t.id, t.instance_id FROM public.journey_tasks t WHERE t.status = 'running' AND t.lease_until < now() AND t.attempts >= 3 LIMIT 100 LOOP
    PERFORM 1 FROM public.journey_instances WHERE id = k.instance_id FOR UPDATE;
    PERFORM public.journey__finish_task(k.id, 'failed', 'failed', '{}', 'No answer after 3 tries');
  END LOOP;
  -- Somebody deleted or merged since: nothing about them leaves Marbee. The engine ends their visit.
  WITH gone AS (
    UPDATE public.journey_tasks t SET status = 'cancelled', finished_at = now(), error = 'Profile was deleted' FROM public.journey_instances i JOIN public.customers c ON c.id = i.customer_id
    WHERE i.id = t.instance_id AND t.status IN ('queued', 'running') AND (c.deleted_at IS NOT NULL OR c.status = 'merged') RETURNING t.instance_id)
  UPDATE public.journey_instances i SET next_run_at = now() FROM gone WHERE i.id = gone.instance_id AND i.status = 'waiting';
  WITH pick AS (
    SELECT t.id FROM public.journey_tasks t JOIN public.journey_runtime r ON r.journey_id = t.journey_id
    WHERE t.status IN ('queued', 'running') AND t.run_after <= now() AND (t.status = 'queued' OR t.lease_until < now()) AND t.attempts < 3
      AND r.state IN ('live', 'closed') AND public.tenant_is_active(t.tenant_id)
    ORDER BY t.run_after LIMIT least(greatest(p_limit, 1), 100) FOR UPDATE OF t SKIP LOCKED),
  got AS (UPDATE public.journey_tasks t SET status = 'running', attempts = t.attempts + 1, lease_token = gen_random_uuid(), lease_until = now() + make_interval(secs => p_lease_seconds)
          FROM pick WHERE t.id = pick.id RETURNING t.*)
  SELECT jsonb_agg(jsonb_build_object('id', g.id, 'token', g.lease_token, 'tenant_id', g.tenant_id, 'environment', g.environment, 'journey_id', g.journey_id, 'instance_id', g.instance_id,
    'node_id', g.node_id, 'kind', g.kind, 'label', g.label, 'config', g.config, 'attempt', g.attempts,
    'row', coalesce(to_jsonb(c) - 'location', '{}') || jsonb_build_object('customer_id', c.id) || public.journey__device_vars(w) || coalesce(i.context -> 'vars', '{}'))) INTO res
  FROM got g JOIN public.journey_instances i ON i.id = g.instance_id LEFT JOIN public.customers c ON c.id = i.customer_id LEFT JOIN public.web_push_subscribers w ON w.id = i.subscriber_id;
  RETURN coalesce(res, '[]');
END $$;

-- p_retry: a passing problem (rate limit, service away): try again later, at most 3 times in all.
CREATE OR REPLACE FUNCTION public.journey_task_complete(p_id UUID, p_token UUID, p_out TEXT, p_vars JSONB DEFAULT '{}', p_error TEXT DEFAULT NULL, p_retry BOOLEAN DEFAULT FALSE)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t public.journey_tasks;
BEGIN
  PERFORM 1 FROM public.journey_instances i WHERE i.id = (SELECT instance_id FROM public.journey_tasks WHERE id = p_id) FOR UPDATE;
  SELECT * INTO t FROM public.journey_tasks WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR t.status <> 'running' OR t.lease_token IS DISTINCT FROM p_token THEN RETURN FALSE; END IF;  -- somebody else has it now
  IF p_retry AND t.attempts < 3 THEN
    UPDATE public.journey_tasks SET status = 'queued', run_after = now() + make_interval(mins => t.attempts * 2), error = left(p_error, 500), lease_until = NULL WHERE id = p_id;
    RETURN TRUE;
  END IF;
  IF NOT p_out = ANY (public.journey__outs(t.kind, t.config)) THEN p_error := coalesce(p_error, 'The step gave an unexpected answer'); p_out := 'failed'; END IF;
  RETURN public.journey__finish_task(p_id, CASE WHEN p_out = 'failed' THEN 'failed' ELSE 'done' END, p_out, CASE WHEN pg_column_size(p_vars) < 60000 THEN p_vars ELSE '{}' END, p_error);
END $$;

-- ---------------------------------------------------------------------------
-- 10. Guards
-- ---------------------------------------------------------------------------
-- Two profiles become one: if the kept profile is already inside, the other visit ends.
CREATE OR REPLACE FUNCTION public.journey_merge_guard()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.published_version_id IS NOT NULL AND NEW.subscriber_id IS NULL AND NEW.exclusive AND NEW.status IN ('entered', 'active', 'waiting') AND NEW.customer_id IS DISTINCT FROM OLD.customer_id
     AND EXISTS (SELECT 1 FROM public.journey_instances i WHERE i.journey_id = NEW.journey_id AND i.customer_id = NEW.customer_id AND i.id <> NEW.id
                   AND i.published_version_id IS NOT NULL AND i.subscriber_id IS NULL AND i.exclusive AND i.status IN ('entered', 'active', 'waiting')) THEN
    NEW.status := 'exited'; NEW.exit_reason := 'Merged with a profile that is already in this journey'; NEW.completed_at := now(); NEW.next_run_at := NULL;
    PERFORM public.journey__record(NEW.tenant_id, NEW.journey_id, ARRAY[jsonb_build_object('i', NEW.id, 'n', NEW.current_node_id, 'e', 'exited', 'd', jsonb_build_object('reason', NEW.exit_reason))]);
    UPDATE public.journey_tasks SET status = 'cancelled', finished_at = now() WHERE instance_id = NEW.id AND status IN ('queued', 'running');
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS journey_merge ON public.journey_instances;
CREATE TRIGGER journey_merge BEFORE UPDATE OF customer_id ON public.journey_instances FOR EACH ROW EXECUTE FUNCTION public.journey_merge_guard();

-- A journey with people inside is stopped first, then deleted.
CREATE OR REPLACE FUNCTION public.journey_delete_guard()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF (TG_OP = 'DELETE' OR (NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL))
     AND EXISTS (SELECT 1 FROM public.journey_runtime r JOIN public.tenants t ON t.id = r.tenant_id WHERE r.journey_id = OLD.id AND r.state IN ('live', 'paused', 'closed')) THEN
    RAISE EXCEPTION 'Stop the journey before deleting it' USING ERRCODE = 'check_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
DROP TRIGGER IF EXISTS journey_guard ON public.journeys;
CREATE TRIGGER journey_guard BEFORE DELETE OR UPDATE OF deleted_at ON public.journeys FOR EACH ROW EXECUTE FUNCTION public.journey_delete_guard();

-- A journey stays in its workspace and environment. Without this, a member of two workspaces could move a journey to
-- the one where they may publish, and so stop or publish it in the other. A published one cannot turn into a campaign.
CREATE OR REPLACE FUNCTION public.journey_home_guard()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR (NEW.environment IS DISTINCT FROM OLD.environment AND OLD.settings ->> 'journey_type' IS DISTINCT FROM 'campaign') THEN
    RAISE EXCEPTION 'A journey cannot move to another workspace or environment' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.settings ->> 'journey_type' = 'campaign' AND OLD.settings ->> 'journey_type' IS DISTINCT FROM 'campaign'
     AND EXISTS (SELECT 1 FROM public.journey_runtime r WHERE r.journey_id = OLD.id) THEN
    RAISE EXCEPTION 'A published journey cannot become a campaign' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS journey_home_guard ON public.journeys;
CREATE TRIGGER journey_home_guard BEFORE UPDATE OF tenant_id, environment, settings ON public.journeys FOR EACH ROW EXECUTE FUNCTION public.journey_home_guard();

-- Who did what (audit trail of the workspace).
CREATE OR REPLACE FUNCTION public.journey__audit(p_j public.journeys, p_action TEXT, p_details JSONB DEFAULT '{}')
RETURNS VOID LANGUAGE sql SET search_path = public, pg_temp AS $$
  INSERT INTO public.audit_logs (tenant_id, environment, user_id, action, resource_type, resource_id, metadata)
  VALUES (p_j.tenant_id, p_j.environment, auth.uid(), p_action, 'journey', p_j.id, jsonb_build_object('name', p_j.name) || p_details);
$$;

-- ---------------------------------------------------------------------------
-- 11. For the app
-- ---------------------------------------------------------------------------
-- The journey row, after checking the permission in ITS workspace. Same error for "not there" and "not yours".
CREATE OR REPLACE FUNCTION public.journey__allowed(p_journey UUID, p_permission TEXT)
RETURNS public.journeys LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE j public.journeys;
BEGIN
  SELECT * INTO j FROM public.journeys WHERE id = p_journey AND deleted_at IS NULL;
  IF NOT FOUND OR NOT coalesce(public.user_has_permission(j.tenant_id, p_permission), FALSE) THEN
    RAISE EXCEPTION 'This journey does not exist or you do not have permission' USING ERRCODE = '42501';
  END IF;
  IF j.settings ->> 'journey_type' = 'campaign' THEN RAISE EXCEPTION 'This is a campaign, not a journey' USING ERRCODE = 'check_violation'; END IF;
  RETURN j;
END $$;

CREATE OR REPLACE FUNCTION public.journey_check(p_journey_id UUID)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE j public.journeys := public.journey__allowed(p_journey_id, 'journeys.read');
BEGIN
  RETURN public.journey__compile(j.tenant_id, j.environment, (SELECT v.canvas_json FROM public.journey_versions v WHERE v.id = j.current_version_id AND v.journey_id = j.id)) - 'graph';
END $$;

CREATE OR REPLACE FUNCTION public.journey_publish(p_journey_id UUID)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE j public.journeys := public.journey__allowed(p_journey_id, 'journeys.publish'); cv JSONB; c JSONB; g JSONB; ent JSONB; r public.journey_runtime; v UUID; no INT; tz TEXT; st TIMESTAMPTZ; en TIMESTAMPTZ; nxt TIMESTAMPTZ;
BEGIN
  PERFORM 1 FROM public.journeys WHERE id = j.id FOR UPDATE;
  SELECT * INTO r FROM public.journey_runtime WHERE journey_id = j.id FOR UPDATE;
  IF r.state = 'stopped' AND EXISTS (SELECT 1 FROM public.journey_instances i WHERE i.journey_id = j.id AND i.published_version_id IS NOT NULL AND i.status IN ('entered', 'active', 'waiting')) THEN
    RETURN jsonb_build_object('ok', FALSE, 'errors', jsonb_build_array(jsonb_build_object('node_id', NULL, 'message', 'The journey was just stopped and people are still leaving. Try again in a minute')), 'warnings', '[]'::jsonb);
  END IF;
  SELECT x.canvas_json INTO cv FROM public.journey_versions x WHERE x.id = j.current_version_id AND x.journey_id = j.id;
  c := public.journey__compile(j.tenant_id, j.environment, cv);
  IF NOT (c ->> 'ok')::boolean THEN RETURN c - 'graph'; END IF;
  g := c -> 'graph'; ent := g #> ARRAY['nodes', g ->> 'start', 'config']; ent := ent || jsonb_build_object('kind', coalesce(ent ->> 'kind', 'audience'));
  tz := g -> 'settings' ->> 'timezone'; st := public.journey__local_ts(g -> 'settings' ->> 'starts_at', tz); en := public.journey__local_ts(g -> 'settings' ->> 'ends_at', tz);
  IF ent ->> 'kind' = 'audience' THEN
    nxt := CASE WHEN coalesce(ent -> 'schedule' ->> 'repeat', 'once') = 'once' THEN greatest(now(), coalesce(st, now()))
                ELSE public.journey__next_entry(ent, tz, greatest(now(), coalesce(st, now())) - interval '1 second') END;
  END IF;
  no := coalesce((SELECT max(version_no) FROM public.journey_published_versions WHERE journey_id = j.id), 0) + 1;
  INSERT INTO public.journey_published_versions (tenant_id, environment, journey_id, version_no, graph, canvas, published_by)
  VALUES (j.tenant_id, j.environment, j.id, no, g, cv, auth.uid()) RETURNING id INTO v;
  INSERT INTO public.journey_runtime (journey_id, tenant_id, environment, state, live_version_id, version_no, entry, timezone, starts_at, ends_at, next_entry_at, state_changed_by)
  VALUES (j.id, j.tenant_id, j.environment, 'live', v, no, ent, tz, st, en, nxt, auth.uid())
  ON CONFLICT (journey_id) DO UPDATE SET state = 'live', stopping = FALSE, resume_to = 'live', live_version_id = v, version_no = no, entry = ent, timezone = tz, starts_at = st, ends_at = en, next_entry_at = nxt,
    last_error = NULL, published_at = now(), state_changed_at = now(), state_changed_by = auth.uid(),
    -- another audience, or devices instead of customers: everybody in it may enter, also after an earlier one-time entry
    last_entry_at = CASE WHEN journey_runtime.entry ->> 'audience_id' IS NOT DISTINCT FROM ent ->> 'audience_id' AND coalesce(journey_runtime.entry ->> 'people', 'customers') = coalesce(ent ->> 'people', 'customers') THEN journey_runtime.last_entry_at END;
  INSERT INTO public.journey_listeners (tenant_id, environment, event_type, journey_id, version_id)
  SELECT j.tenant_id, j.environment, x, j.id, v FROM jsonb_array_elements_text(g -> 'events') x ON CONFLICT DO NOTHING;
  UPDATE public.journeys SET status = 'published' WHERE id = j.id;
  UPDATE public.journey_versions SET published_at = now(), published_by = auth.uid() WHERE id = j.current_version_id;
  PERFORM public.journey__ensure_triggers();
  PERFORM public.journey__audit(j, 'publish', jsonb_build_object('change', 'published', 'version', no));
  RETURN jsonb_build_object('ok', TRUE, 'version', no, 'errors', '[]'::jsonb, 'warnings', c -> 'warnings', 'next_entry_at', nxt);
END $$;

-- pause · resume · close (nobody new) · reopen · stop (everybody leaves)
CREATE OR REPLACE FUNCTION public.journey_set_state(p_journey_id UUID, p_action TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE j public.journeys := public.journey__allowed(p_journey_id, 'journeys.publish'); r public.journey_runtime; ns TEXT; nxt TIMESTAMPTZ; ending BOOLEAN; busy BOOLEAN;
BEGIN
  SELECT * INTO r FROM public.journey_runtime WHERE journey_id = j.id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Publish the journey first' USING ERRCODE = 'check_violation'; END IF;
  busy := EXISTS (SELECT 1 FROM public.journey_instances i WHERE i.journey_id = j.id AND i.published_version_id IS NOT NULL AND i.status IN ('entered', 'active', 'waiting'));
  ns := CASE
    -- finish: nobody new, people inside go on to the end, then it is stopped. Also from a pause: they could not finish otherwise.
    WHEN p_action = 'finish' AND r.state IN ('live', 'paused', 'closed') THEN CASE WHEN busy THEN 'closed' ELSE 'stopped' END
    WHEN p_action = 'pause' AND r.state IN ('live', 'closed') THEN 'paused'
    WHEN p_action = 'resume' AND r.state = 'paused' THEN r.resume_to
    WHEN p_action = 'close' AND r.state IN ('live', 'paused') THEN CASE WHEN r.state = 'paused' THEN 'paused' ELSE 'closed' END
    WHEN p_action = 'reopen' AND r.state = 'closed' AND NOT r.stopping AND (r.ends_at IS NULL OR r.ends_at > now()) THEN 'live'
    WHEN p_action = 'stop' AND r.state IN ('live', 'paused', 'closed') THEN 'stopped' END;
  IF ns IS NULL THEN RAISE EXCEPTION 'This is not possible while the journey is %', CASE WHEN r.state = 'closed' AND r.stopping THEN 'stopped' WHEN r.state = 'closed' THEN 'closed to new people' ELSE r.state END USING ERRCODE = 'check_violation'; END IF;
  ending := ns <> 'stopped' AND (p_action = 'finish' OR r.stopping);
  nxt := CASE WHEN NOT ending AND ns <> 'stopped' THEN r.next_entry_at END;
  -- Repeats missed during a pause are not caught up; the next planned one counts.
  IF ns = 'live' AND nxt < now() AND coalesce(r.entry -> 'schedule' ->> 'repeat', 'once') <> 'once' THEN nxt := public.journey__next_entry(r.entry, r.timezone, now()); END IF;
  UPDATE public.journey_runtime SET state = ns, stopping = ending, next_entry_at = nxt, state_changed_at = now(), state_changed_by = auth.uid(),
    resume_to = CASE WHEN p_action IN ('close', 'finish') THEN 'closed' WHEN p_action = 'pause' THEN CASE r.state WHEN 'closed' THEN 'closed' ELSE 'live' END WHEN p_action = 'reopen' THEN 'live' ELSE resume_to END
  WHERE journey_id = j.id;
  IF ns = 'live' THEN  -- it listens to its entry event again, whatever was cleaned up meanwhile
    INSERT INTO public.journey_listeners (tenant_id, environment, event_type, journey_id, version_id)
    SELECT v.tenant_id, v.environment, x, v.journey_id, v.id FROM public.journey_published_versions v CROSS JOIN LATERAL jsonb_array_elements_text(v.graph -> 'events') x WHERE v.id = r.live_version_id ON CONFLICT DO NOTHING;
  END IF;
  UPDATE public.journeys SET status = CASE ns WHEN 'paused' THEN 'paused' WHEN 'stopped' THEN 'archived' ELSE 'published' END WHERE id = j.id;
  IF ns = 'stopped' THEN
    UPDATE public.web_push_outbox SET status = 'skipped', last_error = 'Journey was stopped', updated_at = now()
    WHERE tenant_id = j.tenant_id AND journey_id = j.id AND status = 'queued' AND delivery_id LIKE 'j:' || j.id || ':%';
    UPDATE public.journey_tasks SET status = 'cancelled', finished_at = now() WHERE journey_id = j.id AND status = 'queued';
    -- The first 2,000 people leave at once; the engine takes out the rest, minute by minute.
    PERFORM public.journey__leave(ARRAY(SELECT i.id FROM public.journey_instances i WHERE i.journey_id = j.id AND i.published_version_id IS NOT NULL AND i.status IN ('entered', 'active', 'waiting')
                                        LIMIT 2000 FOR UPDATE SKIP LOCKED), 'Journey was stopped');
  END IF;
  PERFORM public.journey__audit(j, CASE WHEN p_action IN ('stop', 'finish') THEN 'archive' ELSE 'update' END, jsonb_build_object('change', p_action, 'state', ns));
  RETURN jsonb_build_object('ok', TRUE, 'state', CASE WHEN ending AND ns = 'closed' THEN 'stopping' ELSE ns END);
END $$;

-- Take one person out.
CREATE OR REPLACE FUNCTION public.journey_remove_customer(p_instance_id UUID)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE j public.journeys := public.journey__allowed((SELECT journey_id FROM public.journey_instances WHERE id = p_instance_id), 'journeys.publish');
BEGIN
  IF public.journey__leave(ARRAY[p_instance_id], 'Removed by hand') = 0 THEN RETURN FALSE; END IF;
  PERFORM public.journey__audit(j, 'update', jsonb_build_object('change', 'customer removed', 'visit', p_instance_id));
  RETURN TRUE;
END $$;

-- People who failed carry on from the step that failed. No ids: everybody who failed and did not come back since.
CREATE OR REPLACE FUNCTION public.journey_retry(p_journey_id UUID, p_instance_ids UUID[] DEFAULT NULL)
RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE j public.journeys := public.journey__allowed(p_journey_id, 'journeys.publish'); r public.journey_runtime; ids UUID[];
BEGIN
  SELECT * INTO r FROM public.journey_runtime WHERE journey_id = j.id FOR UPDATE;
  IF NOT FOUND OR r.state = 'stopped' THEN RAISE EXCEPTION 'The journey is not running, so nobody can be retried' USING ERRCODE = 'check_violation'; END IF;
  ids := ARRAY(SELECT z.id FROM (
    SELECT DISTINCT ON (CASE WHEN i.exclusive THEN coalesce(i.subscriber_id, i.customer_id) ELSE i.id END) i.id
    FROM public.journey_instances i LEFT JOIN public.customers c ON c.id = i.customer_id
    WHERE (i.customer_id IS NULL OR (c.deleted_at IS NULL AND c.status <> 'merged')) AND i.journey_id = j.id AND i.published_version_id IS NOT NULL AND i.status = 'failed' AND (p_instance_ids IS NULL OR i.id = ANY (p_instance_ids))
      AND NOT EXISTS (SELECT 1 FROM public.journey_instances o WHERE o.journey_id = j.id AND ((i.subscriber_id IS NULL AND o.customer_id = i.customer_id AND o.subscriber_id IS NULL) OR o.subscriber_id = i.subscriber_id) AND o.id <> i.id AND o.published_version_id IS NOT NULL AND i.exclusive
                        AND (o.status IN ('entered', 'active', 'waiting') OR (p_instance_ids IS NULL AND o.entered_at > i.entered_at)))
    ORDER BY CASE WHEN i.exclusive THEN coalesce(i.subscriber_id, i.customer_id) ELSE i.id END, i.entered_at DESC LIMIT 50000) z);
  IF cardinality(ids) = 0 THEN RETURN 0; END IF;
  -- The call that failed is made again; the ones that worked are kept.
  DELETE FROM public.journey_tasks k USING public.journey_instances i WHERE i.id = ANY (ids) AND k.instance_id = i.id AND k.node_id = i.current_node_id;
  UPDATE public.journey_step_stats s SET failed = greatest(s.failed - z.n, 0)
  FROM (SELECT i.current_node_id AS node_id, count(*) AS n FROM public.journey_instances i WHERE i.id = ANY (ids) GROUP BY 1) z WHERE s.journey_id = j.id AND s.node_id = z.node_id;
  INSERT INTO public.journey_step_history (tenant_id, journey_id, instance_id, node_id, event)
  SELECT i.tenant_id, i.journey_id, i.id, i.current_node_id, 'retried' FROM public.journey_instances i WHERE i.id = ANY (ids);
  UPDATE public.journey_instances SET status = 'waiting', step_state = 'new', attempts = 0, last_error = NULL, exit_reason = NULL, completed_at = NULL, next_run_at = now(), context = context - '_result' WHERE id = ANY (ids);
  -- Events these people may still be waiting for (cleaned up when a journey is finished).
  INSERT INTO public.journey_listeners (tenant_id, environment, event_type, journey_id, version_id)
  SELECT DISTINCT v.tenant_id, v.environment, x, v.journey_id, v.id FROM public.journey_published_versions v CROSS JOIN LATERAL jsonb_array_elements_text(v.graph -> 'events') x
  WHERE v.id = r.live_version_id OR v.id IN (SELECT i.published_version_id FROM public.journey_instances i WHERE i.id = ANY (ids)) ON CONFLICT DO NOTHING;
  IF r.state = 'finished' THEN UPDATE public.journey_runtime SET state = 'closed', next_entry_at = NULL, state_changed_at = now(), state_changed_by = auth.uid() WHERE journey_id = j.id; END IF;
  PERFORM public.journey__audit(j, 'update', jsonb_build_object('change', 'retried', 'people', cardinality(ids)));
  RETURN cardinality(ids);
END $$;

-- Walk up to 10 profiles through the draft (web push journey: 10 subscribers). Nothing is sent, called or saved.
CREATE OR REPLACE FUNCTION public.journey_test(p_journey_id UUID, p_customer_ids UUID[], p_choices JSONB DEFAULT '{}')
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE j public.journeys := public.journey__allowed(p_journey_id, 'journeys.write'); c JSONB; g JSONB; i public.journey_instances; cu RECORD; res JSONB := '[]'; vars JSONB; dev BOOLEAN; steps JSONB[];
BEGIN
  IF coalesce(cardinality(p_customer_ids), 0) NOT BETWEEN 1 AND 10 THEN RAISE EXCEPTION 'Choose 1 to 10 profiles' USING ERRCODE = 'check_violation'; END IF;
  c := public.journey__compile(j.tenant_id, j.environment, (SELECT v.canvas_json FROM public.journey_versions v WHERE v.id = j.current_version_id AND v.journey_id = j.id));
  IF NOT (c ->> 'ok')::boolean THEN RETURN c - 'graph'; END IF;
  g := c -> 'graph';
  vars := public.journey__event_vars(coalesce(g #>> ARRAY['nodes', g ->> 'start', 'config', 'event_type'], 'test'), CASE WHEN jsonb_typeof(p_choices -> '_event') = 'object' THEN p_choices -> '_event' ELSE '{}' END);
  dev := g #>> ARRAY['nodes', g ->> 'start', 'config', 'people'] = 'devices' AND coalesce(g #>> ARRAY['nodes', g ->> 'start', 'config', 'kind'], 'audience') <> 'event';
  FOR cu IN SELECT x.id AS cid, NULL::uuid AS sid, coalesce(nullif(btrim(concat_ws(' ', x.first_name, x.last_name)), ''), x.email, 'Unnamed customer') AS name FROM public.customers x
            WHERE NOT coalesce(dev, FALSE) AND x.id = ANY (p_customer_ids) AND x.tenant_id = j.tenant_id AND x.environment = j.environment AND x.deleted_at IS NULL
            UNION ALL
            SELECT x.id, w.id, coalesce(nullif(btrim(concat_ws(' ', x.first_name, x.last_name)), ''), x.email, public.journey__device_name(w.browser, w.os, x.id IS NOT NULL)) FROM public.web_push_subscribers w
            LEFT JOIN public.customers x ON x.id = w.customer_id AND x.tenant_id = j.tenant_id AND x.environment = j.environment AND x.deleted_at IS NULL
            WHERE dev AND w.id = ANY (p_customer_ids) AND w.tenant_id = j.tenant_id AND w.environment = j.environment LOOP
    i := NULL; i.id := gen_random_uuid(); i.tenant_id := j.tenant_id; i.environment := j.environment; i.journey_id := j.id; i.customer_id := cu.cid; i.subscriber_id := cu.sid; i.status := 'active';
    i.current_node_id := g ->> 'start'; i.step_state := 'new'; i.entered_at := now(); i.step_entered_at := now(); i.next_run_at := now(); i.attempts := 0; i.context := jsonb_build_object('vars', vars);
    -- Everything a test writes is undone here, always: the walk ends in an error on purpose. Only the list of steps is kept.
    BEGIN
      PERFORM set_config('journey.test_at', '', TRUE), set_config('journey.checked', '', TRUE), set_config('journey.batch', '', TRUE);
      steps := public.journey__walk(i, g, TRUE, coalesce(p_choices, '{}'));
      RAISE EXCEPTION USING ERRCODE = 'JT001', MESSAGE = 'end of the test';
    EXCEPTION WHEN SQLSTATE 'JT001' THEN NULL;
    END;
    res := res || jsonb_build_object('customer_id', cu.cid, 'id', coalesce(cu.sid, cu.cid), 'name', cu.name,
      'steps', to_jsonb(ARRAY[jsonb_build_object('n', g ->> 'start', 'e', 'entered', 'd', '{}'::jsonb)] || steps));
  END LOOP;
  RETURN jsonb_build_object('ok', TRUE, 'warnings', c -> 'warnings', 'people', res);
END $$;

-- One line per journey for the list.
CREATE OR REPLACE FUNCTION public.journey_list_stats(p_tenant_id UUID, p_environment TEXT)
RETURNS TABLE (journey_id UUID, state TEXT, version_no INT, entered BIGINT, inside BIGINT, messages BIGINT, failed BIGINT, last_error TEXT, next_entry_at TIMESTAMPTZ, published_at TIMESTAMPTZ)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE ids UUID[];
BEGIN
  IF NOT coalesce(public.user_has_permission(p_tenant_id, 'journeys.read'), FALSE) THEN RAISE EXCEPTION 'You need permission to see journeys in this workspace' USING ERRCODE = '42501'; END IF;
  ids := ARRAY(SELECT q.journey_id FROM public.journey_runtime q WHERE q.tenant_id = p_tenant_id AND q.environment = p_environment);
  RETURN QUERY  -- counted once for all journeys, not once per journey
  WITH c AS (SELECT i.journey_id, count(*) AS n FROM public.journey_instances i WHERE i.journey_id = ANY (ids) AND i.published_version_id IS NOT NULL AND i.status IN ('entered', 'active', 'waiting') GROUP BY 1),
       s AS (SELECT x.journey_id, sum(x.queued) AS q, sum(x.failed) AS f FROM public.journey_step_stats x WHERE x.journey_id = ANY (ids) GROUP BY 1)
  SELECT r.journey_id, CASE WHEN r.stopping AND r.state = 'closed' THEN 'stopping' ELSE r.state END, r.version_no, r.entered_count, coalesce(c.n, 0), coalesce(s.q, 0)::bigint, coalesce(s.f, 0)::bigint, r.last_error, r.next_entry_at, r.published_at
  FROM public.journey_runtime r LEFT JOIN c ON c.journey_id = r.journey_id LEFT JOIN s ON s.journey_id = r.journey_id WHERE r.journey_id = ANY (ids);
END $$;

-- Numbers for the canvas and the dashboard.
CREATE OR REPLACE FUNCTION public.journey_stats(p_journey_id UUID)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE j public.journeys := public.journey__allowed(p_journey_id, 'journeys.read'); r public.journey_runtime; nodes JSONB; tot JSONB; vers JSONB; reasons JSONB;
BEGIN
  SELECT * INTO r FROM public.journey_runtime WHERE journey_id = j.id;
  IF NOT FOUND THEN RETURN jsonb_build_object('state', 'draft'); END IF;
  SELECT coalesce(jsonb_object_agg(node_id, v), '{}') INTO nodes FROM (
    SELECT coalesce(s.node_id, w.node_id, m.node_id) AS node_id, jsonb_build_object('entered', coalesce(s.entered, 0), 'passed', coalesce(s.passed, 0), 'queued', coalesce(s.queued, 0), 'skipped', coalesce(s.skipped, 0),
      'failed', coalesce(s.failed, 0), 'exited', coalesce(s.exited, 0), 'outs', coalesce(s.outs, '{}'), 'waiting', coalesce(w.n, 0),
      'delivered', coalesce(m.delivered, 0), 'not_delivered', coalesce(m.failed, 0), 'opened', coalesce(m.opened, 0), 'clicked', coalesce(m.clicked, 0)) AS v
    FROM (SELECT * FROM public.journey_step_stats WHERE journey_id = j.id) s
    FULL JOIN (SELECT i.current_node_id AS node_id, count(*) AS n FROM public.journey_instances i WHERE i.journey_id = j.id AND i.published_version_id IS NOT NULL
                 AND i.status IN ('entered', 'active', 'waiting') GROUP BY 1) w ON w.node_id = s.node_id
    FULL JOIN (SELECT substr(g.metadata ->> 'delivery_id', 40) AS node_id, count(DISTINCT g.who) FILTER (WHERE g.event = 'delivered') AS delivered, count(DISTINCT g.who) FILTER (WHERE g.event = 'failed') AS failed,
                 count(DISTINCT g.who) FILTER (WHERE g.event IN ('opened', 'clicked')) AS opened, count(DISTINCT g.who) FILTER (WHERE g.event = 'clicked') AS clicked
               FROM (SELECT l.*, CASE WHEN r.entry ->> 'people' = 'devices' OR l.customer_id IS NULL THEN coalesce(l.metadata ->> 'subscriber_id', l.message_id) ELSE l.customer_id::text END AS who FROM public.engagement_log l) g WHERE g.journey_id = j.id AND g.tenant_id = j.tenant_id AND g.metadata ->> 'delivery_id' LIKE 'j:' || j.id || ':%' GROUP BY 1) m ON m.node_id = public.journey__node_key(coalesce(s.node_id, w.node_id))) z
  WHERE node_id IS NOT NULL;
  SELECT jsonb_build_object('entered', r.entered_count, 'inside', count(*) FILTER (WHERE i.status IN ('entered', 'active', 'waiting')), 'completed', count(*) FILTER (WHERE i.status = 'completed'),
    'exited', count(*) FILTER (WHERE i.status = 'exited'), 'failed', count(*) FILTER (WHERE i.status = 'failed'), 'goal', count(i.goal_reached_at),
    'retrying', count(*) FILTER (WHERE i.status = 'waiting' AND i.attempts > 0)) INTO tot
  FROM public.journey_instances i WHERE i.journey_id = j.id AND i.published_version_id IS NOT NULL;
  SELECT coalesce(jsonb_agg(jsonb_build_object('reason', q.exit_reason, 'status', q.status, 'n', q.n) ORDER BY q.n DESC), '[]') INTO reasons FROM (
    SELECT i.exit_reason, i.status, count(*) AS n FROM public.journey_instances i WHERE i.journey_id = j.id AND i.published_version_id IS NOT NULL AND i.exit_reason IS NOT NULL GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 8) q;
  SELECT coalesce(jsonb_agg(jsonb_build_object('version_no', v.version_no, 'published_at', v.published_at, 'live', v.id = r.live_version_id, 'steps', (SELECT count(*) FROM jsonb_object_keys(v.graph -> 'nodes')),
    'by', (SELECT u.email FROM auth.users u WHERE u.id = v.published_by),
    'inside', (SELECT count(*) FROM public.journey_instances i WHERE i.published_version_id = v.id AND i.status IN ('entered', 'active', 'waiting'))) ORDER BY v.version_no DESC), '[]') INTO vers
  FROM public.journey_published_versions v WHERE v.journey_id = j.id;
  RETURN jsonb_build_object('state', CASE WHEN r.stopping AND r.state = 'closed' THEN 'stopping' ELSE r.state END, 'version_no', r.version_no, 'published_at', r.published_at, 'state_changed_at', r.state_changed_at, 'starts_at', r.starts_at, 'ends_at', r.ends_at,
    'next_entry_at', r.next_entry_at, 'last_entry_at', r.last_entry_at, 'last_error', r.last_error, 'timezone', r.timezone, 'entry', r.entry, 'totals', tot, 'nodes', nodes, 'reasons', reasons, 'versions', vers,
    'draft_changed', (SELECT p.canvas FROM public.journey_published_versions p WHERE p.id = r.live_version_id) IS DISTINCT FROM (SELECT v.canvas_json FROM public.journey_versions v WHERE v.id = j.current_version_id),
    'engine_seen_at', (SELECT last_finished FROM public.journey_engine_status), 'engine_on', (SELECT enabled FROM public.journey_engine_status),
    'worker_late_minutes', (SELECT floor(extract(epoch FROM now() - min(k.run_after)) / 60) FROM public.journey_tasks k WHERE k.journey_id = j.id AND k.status = 'queued' AND k.run_after < now()));
END $$;

CREATE OR REPLACE FUNCTION public.journey_customers(p_journey_id UUID, p_status TEXT DEFAULT 'inside', p_node_id TEXT DEFAULT NULL, p_search TEXT DEFAULT NULL, p_limit INT DEFAULT 50, p_offset INT DEFAULT 0)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE j public.journeys := public.journey__allowed(p_journey_id, 'journeys.read'); st TEXT[]; rows JSONB; q TEXT := '%' || replace(replace(replace(lower(btrim(coalesce(p_search, ''))), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  lim INT := least(greatest(coalesce(p_limit, 50), 1), 200);
BEGIN
  st := CASE p_status WHEN 'inside' THEN ARRAY['entered', 'active', 'waiting'] WHEN 'completed' THEN ARRAY['completed'] WHEN 'exited' THEN ARRAY['exited'] WHEN 'failed' THEN ARRAY['failed']
        ELSE ARRAY['entered', 'active', 'waiting', 'completed', 'exited', 'failed'] END;
  SELECT coalesce(jsonb_agg(to_jsonb(z) ORDER BY z.entered_at DESC, z.id), '[]') INTO rows FROM (
    SELECT i.id, i.customer_id, coalesce(nullif(btrim(concat_ws(' ', c.first_name, c.last_name)), ''), c.email, c.mobile, CASE WHEN c.id IS NULL THEN public.journey__device_name(w.browser, w.os, FALSE) ELSE 'Unnamed customer' END) AS name,
      c.email, CASE WHEN w.id IS NOT NULL THEN public.journey__device_name(w.browser, w.os, TRUE) END AS device, i.status, i.entered_at, i.completed_at, i.next_run_at,
      i.current_node_id AS node_id, v.graph #>> ARRAY['nodes', i.current_node_id, 'label'] AS step, i.step_state, i.exit_reason, i.last_error, i.attempts, i.goal_reached_at, v.version_no
    FROM public.journey_instances i LEFT JOIN public.customers c ON c.id = i.customer_id LEFT JOIN public.web_push_subscribers w ON w.id = i.subscriber_id JOIN public.journey_published_versions v ON v.id = i.published_version_id
    WHERE i.journey_id = j.id AND i.status = ANY (st) AND (p_node_id IS NULL OR i.current_node_id = p_node_id)
      AND (q = '%%' OR lower(concat_ws(' ', c.first_name, c.last_name, c.email, c.mobile, CASE WHEN w.id IS NOT NULL THEN concat_ws(' ', CASE WHEN c.id IS NULL THEN 'anonymous' END, w.browser, 'on', w.os) END)) LIKE q ESCAPE '\')
    ORDER BY i.entered_at DESC, i.id LIMIT lim + 1 OFFSET greatest(coalesce(p_offset, 0), 0)) z;
  RETURN jsonb_build_object('rows', CASE WHEN jsonb_array_length(rows) > lim THEN rows - lim ELSE rows END, 'more', jsonb_array_length(rows) > lim);
END $$;

CREATE OR REPLACE FUNCTION public.journey__path(p_instance UUID)
RETURNS JSONB LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object('id', i.id, 'journey_id', i.journey_id, 'journey', j.name, 'customer_id', i.customer_id, 'status', i.status, 'version_no', v.version_no, 'entered_at', i.entered_at,
    'device', (SELECT jsonb_build_object('name', public.journey__device_name(w.browser, w.os, TRUE)) || public.journey__device_vars(w) FROM public.web_push_subscribers w WHERE w.id = i.subscriber_id), 'values', coalesce(i.context -> 'vars', '{}'),
    'completed_at', i.completed_at, 'next_run_at', i.next_run_at, 'step_state', i.step_state, 'exit_reason', i.exit_reason, 'last_error', i.last_error, 'goal_reached_at', i.goal_reached_at,
    'state', (SELECT r.state FROM public.journey_runtime r WHERE r.journey_id = i.journey_id),
    'node_id', i.current_node_id, 'step', v.graph #>> ARRAY['nodes', i.current_node_id, 'label'],
    'history', (SELECT coalesce(jsonb_agg(jsonb_build_object('node_id', h.node_id, 'label', v.graph #>> ARRAY['nodes', h.node_id, 'label'], 'type', v.graph #>> ARRAY['nodes', h.node_id, 'type'], 'config', CASE WHEN v.graph #>> ARRAY['nodes', h.node_id, 'type'] IN ('ai_generate', 'ai_classify', 'best_offer', 'webhook') THEN
          (SELECT jsonb_object_agg(k, y) FROM jsonb_each(v.graph #> ARRAY['nodes', h.node_id, 'config']) t(k, y) WHERE k IN ('output_field', 'outputs', 'confidence_field', 'output_prefix', 'save_as')) END,
        'event', h.event, 'at', h.at, 'details', h.details) ORDER BY h.id), '[]') FROM (SELECT * FROM public.journey_step_history WHERE instance_id = i.id ORDER BY id DESC LIMIT 500) h),
    'messages', (SELECT coalesce(jsonb_object_agg(node_id, st), '{}') FROM (
        SELECT coalesce((SELECT k FROM jsonb_object_keys(v.graph -> 'nodes') k WHERE public.journey__node_key(k) = split_part(o.idempotency_key, ':', 3) LIMIT 1), split_part(o.idempotency_key, ':', 3)) AS node_id, CASE WHEN bool_or(o.status = 'delivered') THEN 'delivered' WHEN bool_or(o.status IN ('queued', 'sending')) THEN 'queued'
          WHEN bool_or(o.status = 'failed') THEN 'failed' ELSE 'cancelled' END AS st
        FROM public.web_push_outbox o WHERE ((i.subscriber_id IS NULL AND o.customer_id = i.customer_id) OR o.subscriber_id = i.subscriber_id) AND o.idempotency_key LIKE 'j:' || i.id || ':%' GROUP BY 1) mm))
  FROM public.journey_instances i JOIN public.journeys j ON j.id = i.journey_id JOIN public.journey_published_versions v ON v.id = i.published_version_id WHERE i.id = p_instance;
$$;

CREATE OR REPLACE FUNCTION public.journey_customer_path(p_instance_id UUID)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t UUID := (SELECT tenant_id FROM public.journey_instances WHERE id = p_instance_id);
BEGIN
  IF t IS NULL OR NOT (coalesce(public.user_has_permission(t, 'journeys.read'), FALSE) OR coalesce(public.user_has_permission(t, 'customers.read'), FALSE)) THEN
    RAISE EXCEPTION 'This visit does not exist or you do not have permission' USING ERRCODE = '42501'; END IF;
  RETURN public.journey__path(p_instance_id);
END $$;

-- Every visit of one person, newest first (Customer 360).
CREATE OR REPLACE FUNCTION public.customer_journey_visits(p_customer_id UUID)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t UUID := (SELECT tenant_id FROM public.customers WHERE id = p_customer_id);
BEGIN
  IF t IS NULL OR NOT (coalesce(public.user_has_permission(t, 'journeys.read'), FALSE) OR coalesce(public.user_has_permission(t, 'customers.read'), FALSE)) THEN
    RAISE EXCEPTION 'This customer does not exist or you do not have permission' USING ERRCODE = '42501'; END IF;
  RETURN (SELECT coalesce(jsonb_agg(public.journey__path(z.id) ORDER BY z.entered_at DESC), '[]') FROM (
    SELECT i.id, i.entered_at FROM public.journey_instances i WHERE i.customer_id = p_customer_id AND i.tenant_id = t AND i.published_version_id IS NOT NULL ORDER BY i.entered_at DESC LIMIT 20) z);
END $$;

-- ---------------------------------------------------------------------------
-- 12. Who may call what
-- ---------------------------------------------------------------------------
DO $$
DECLARE f RECORD;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname, p.prokind FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
           AND (p.proname LIKE 'journey\_\_%' OR p.proname IN ('journey_capture_events', 'journey_capture_late', 'journey_capture_reactions', 'journey_merge_guard', 'journey_delete_guard', 'journey_home_guard',
             'journey_engine_run', 'journey_engine_cleanup', 'journey_tasks_claim', 'journey_task_complete', 'journey_check', 'journey_publish', 'journey_set_state', 'journey_remove_customer', 'journey_retry', 'journey_test',
             'journey_list_stats', 'journey_stats', 'journey_customers', 'journey_customer_path', 'customer_journey_visits')) LOOP
    EXECUTE format('REVOKE ALL ON %s %s FROM PUBLIC, anon, authenticated', CASE WHEN f.prokind = 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END, f.sig);
    EXECUTE format('GRANT EXECUTE ON %s %s TO service_role', CASE WHEN f.prokind = 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END, f.sig);
    IF f.proname IN ('journey_check', 'journey_publish', 'journey_set_state', 'journey_remove_customer', 'journey_retry', 'journey_test', 'journey_list_stats', 'journey_stats', 'journey_customers',
                     'journey_customer_path', 'customer_journey_visits') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig);
    END IF;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 13. Every minute, and once a day
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE NOTICE 'pg_cron is not installed: nobody moves until something runs CALL public.journey_engine_run() every minute.'; RETURN;
  END IF;
  PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname IN ('marbee_journey_engine', 'marbee_journey_cleanup');
  PERFORM cron.schedule('marbee_journey_engine', '* * * * *', 'CALL public.journey_engine_run()');
  PERFORM cron.schedule('marbee_journey_cleanup', '35 21 * * *', 'SELECT public.journey_engine_cleanup()');
END $$;

NOTIFY pgrst, 'reload schema';
