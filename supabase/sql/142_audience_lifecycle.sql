-- =============================================================================
-- MARBEE — Audience lifecycle on the server (D-054, increment 3)
-- Run AFTER 141_audience_rollups.sql (safe to re-run).
--
-- What this adds:
--   • audience_refresh(id): recount an audience on the server and keep its member list
--     (cohort_members) in step — new members added, people who no longer match removed —
--     with a refresh-log row (added / removed / time taken). Replaces the browser recount
--     for audiences on customer profiles.
--   • A refresh job every 5 minutes (pg_cron) that runs the audiences whose schedule is due.
--     The schedule is the one the app already stores in audiences.refresh_cron (same rules
--     as the browser scheduler it replaces; times are India time).
--   • audience_members_for(...): service only. The member ids of a saved audience for the
--     workflow worker (Read Audience) and other server code. Dynamic audiences are
--     refreshed first when their list is older than the caller's max age; static audiences
--     return their latest snapshot.
--
-- Security:
--   • audience_refresh needs customers.read in the audience's workspace (the same people
--     who can already refresh from the Audience screen). Nobody learns whether another
--     workspace's audience exists: the error is the same.
--   • The refresh internals, the job and audience_members_for are not callable by
--     signed-in users or anon. cohort_members stays read-only for users (sql/140).
-- =============================================================================

ALTER TABLE public.audiences
  ADD COLUMN IF NOT EXISTS members_refreshed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS refresh_attempted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS refresh_error TEXT;

ALTER TABLE public.audience_refresh_logs
  ADD COLUMN IF NOT EXISTS added INTEGER,
  ADD COLUMN IF NOT EXISTS removed INTEGER;

CREATE INDEX IF NOT EXISTS idx_cohort_members_cohort ON public.cohort_members (cohort_id, customer_id);

-- ---------------------------------------------------------------------------
-- Is a stored schedule due? Port of isScheduleDue (apps/web/src/lib/audience-schedule.ts).
-- Clock times are India time (the browser scheduler used the viewer's clock).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.audience__hhmm(p TEXT, p_default TEXT)
RETURNS INTERVAL LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN COALESCE(p, p_default) ~ '^\d{1,2}:\d{2}$'
     AND split_part(COALESCE(p, p_default), ':', 1)::int < 24 AND split_part(COALESCE(p, p_default), ':', 2)::int < 60
    THEN make_interval(hours => split_part(COALESCE(p, p_default), ':', 1)::int,
                       mins  => split_part(COALESCE(p, p_default), ':', 2)::int)
    ELSE make_interval(hours => split_part(p_default, ':', 1)::int, mins => split_part(p_default, ':', 2)::int)
  END
$$;

CREATE OR REPLACE FUNCTION public.audience__schedule_due(p_stored TEXT, p_last TIMESTAMPTZ, p_now TIMESTAMPTZ DEFAULT now())
RETURNS BOOLEAN LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE
  s JSONB; freq TEXT; mins NUMERIC; times TEXT[]; t TEXT; target TIMESTAMP;
  ln TIMESTAMP := p_now AT TIME ZONE 'Asia/Kolkata';
  ll TIMESTAMP := p_last AT TIME ZONE 'Asia/Kolkata';
  dflt TEXT;
BEGIN
  IF p_stored IS NULL OR p_stored = '' THEN RETURN FALSE; END IF;
  IF left(p_stored, 5) = '@sch:' THEN
    BEGIN s := substr(p_stored, 6)::jsonb; EXCEPTION WHEN others THEN s := NULL; END;
  ELSE
    s := (CASE p_stored
      WHEN '*/5 * * * *'  THEN '{"frequency":"every_n_minutes","intervalMinutes":5}'
      WHEN '*/10 * * * *' THEN '{"frequency":"every_n_minutes","intervalMinutes":10}'
      WHEN '*/15 * * * *' THEN '{"frequency":"every_n_minutes","intervalMinutes":15}'
      WHEN '*/20 * * * *' THEN '{"frequency":"every_n_minutes","intervalMinutes":20}'
      WHEN '*/30 * * * *' THEN '{"frequency":"every_n_minutes","intervalMinutes":30}'
      WHEN '*/45 * * * *' THEN '{"frequency":"every_n_minutes","intervalMinutes":45}'
      WHEN '0 * * * *'    THEN '{"frequency":"hourly","minute":0}'
      WHEN '0 */6 * * *'  THEN '{"frequency":"every_n_minutes","intervalMinutes":360}'
      WHEN '0 2 * * *'    THEN '{"frequency":"daily","time":"02:00"}'
      WHEN '0 3 * * 1'    THEN '{"frequency":"weekly","daysOfWeek":[1],"time":"03:00"}'
    END)::jsonb;
  END IF;

  -- Unknown schedule: hourly, like the browser.
  IF s IS NULL OR jsonb_typeof(s) <> 'object' THEN
    RETURN p_last IS NULL OR p_now - p_last >= interval '1 hour';
  END IF;

  freq := s ->> 'frequency';
  IF freq = 'every_n_minutes' THEN
    mins := greatest(5, COALESCE(public.audience_num(s ->> 'intervalMinutes'), 15));
    RETURN p_last IS NULL OR p_now - p_last >= make_interval(mins => mins::int);
  ELSIF freq = 'hourly' THEN
    RETURN p_last IS NULL OR p_now - p_last >= interval '1 hour';
  ELSIF freq NOT IN ('daily', 'multi_daily', 'weekly', 'monthly', 'yearly') THEN
    RETURN FALSE;  -- manual or unknown
  END IF;

  -- Day filters (checked against today, India time).
  IF freq = 'weekly' AND NOT (extract(dow FROM ln)::int = ANY (
       COALESCE(NULLIF(ARRAY(SELECT public.audience_num(x)::int FROM jsonb_array_elements_text(
         CASE WHEN jsonb_typeof(s -> 'daysOfWeek') = 'array' THEN s -> 'daysOfWeek' ELSE '[]'::jsonb END) x
         WHERE public.audience_num(x) IS NOT NULL), '{}'), ARRAY[1]))) THEN
    RETURN FALSE;
  END IF;
  IF freq = 'monthly' AND extract(day FROM ln)::int <> COALESCE(public.audience_num(s ->> 'dayOfMonth'), 1) THEN
    RETURN FALSE;
  END IF;
  IF freq = 'yearly' AND (extract(month FROM ln)::int <> COALESCE(public.audience_num(s ->> 'month'), 1)
                       OR extract(day FROM ln)::int <> COALESCE(public.audience_num(s ->> 'dayOfMonth'), 1)) THEN
    RETURN FALSE;
  END IF;

  dflt := CASE WHEN freq = 'daily' THEN '00:00' ELSE '09:00' END;
  IF freq = 'multi_daily' THEN
    times := ARRAY(SELECT x FROM jsonb_array_elements_text(
               CASE WHEN jsonb_typeof(s -> 'times') = 'array' THEN s -> 'times' ELSE '[]'::jsonb END) x);
    IF COALESCE(array_length(times, 1), 0) = 0 THEN times := ARRAY['09:00']; END IF;
  ELSE
    times := ARRAY[COALESCE(s ->> 'time', dflt)];
  END IF;

  FOREACH t IN ARRAY times LOOP
    target := date_trunc('day', ln) + public.audience__hhmm(t, dflt);
    IF ln >= target AND (p_last IS NULL OR ll < target) THEN RETURN TRUE; END IF;
  END LOOP;
  RETURN FALSE;
END $$;

-- ---------------------------------------------------------------------------
-- Recount one audience and bring cohort_members in step (internal).
-- Returns {ok, count, previous, added, removed, ms} or {ok:false, error:{code, message}}.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.audience__materialize(p_audience_id UUID, p_triggered_by TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  a RECORD; pred TEXT; n BIGINT; v_added BIGINT; v_removed BIGINT; msg TEXT; code TEXT; ms INT;
  t0 TIMESTAMPTZ := clock_timestamp();
BEGIN
  -- The row lock serialises two refreshes of the same audience.
  SELECT id, tenant_id, environment, slug, member_count INTO a
  FROM public.audiences WHERE id = p_audience_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', FALSE, 'error', jsonb_build_object('code', 'AUD_UNKNOWN_AUDIENCE',
      'message', 'That audience does not exist'));
  END IF;

  BEGIN
    pred := public.audience_compile(jsonb_build_object('audience_id', a.id), a.tenant_id, a.environment);
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    GET STACKED DIAGNOSTICS msg = MESSAGE_TEXT;
    code := split_part(msg, ':', 1);
    msg := trim(substr(msg, position(':' IN msg) + 1));
    UPDATE public.audiences SET refresh_attempted_at = now(), refresh_error = msg WHERE id = a.id;
    INSERT INTO public.audience_refresh_logs (audience_id, member_count, previous_count, status, triggered_by, message, duration_ms)
    VALUES (a.id, a.member_count, a.member_count, 'failed', p_triggered_by, msg,
            round(extract(epoch FROM clock_timestamp() - t0) * 1000));
    RETURN jsonb_build_object('ok', FALSE, 'error', jsonb_build_object('code', code, 'message', msg));
  END;

  EXECUTE
    'WITH want AS (' || public.audience__select(pred) || '),
          del AS (DELETE FROM public.cohort_members m WHERE m.cohort_id = $3
                    AND NOT EXISTS (SELECT 1 FROM want w WHERE w.id = m.customer_id) RETURNING 1),
          ins AS (INSERT INTO public.cohort_members (cohort_id, cohort_slug, tenant_id, environment, customer_id)
                    SELECT $3, $4, $1, $2, w.id FROM want w
                    ON CONFLICT (cohort_id, customer_id) DO NOTHING RETURNING 1)
     SELECT (SELECT count(*) FROM want), (SELECT count(*) FROM ins), (SELECT count(*) FROM del)'
  INTO n, v_added, v_removed USING a.tenant_id, a.environment, a.id, a.slug;

  ms := round(extract(epoch FROM clock_timestamp() - t0) * 1000);
  UPDATE public.audiences
  SET member_count = n, last_refreshed_at = now(), members_refreshed_at = now(),
      refresh_attempted_at = now(), refresh_error = NULL
  WHERE id = a.id;
  INSERT INTO public.audience_refresh_logs
    (audience_id, member_count, previous_count, status, triggered_by, message, duration_ms, added, removed)
  VALUES (a.id, n, a.member_count, 'completed', p_triggered_by,
          CASE WHEN v_added = 0 AND v_removed = 0 THEN 'No change'
               ELSE format('+%s joined, -%s left', v_added, v_removed) END,
          ms, v_added, v_removed);

  RETURN jsonb_build_object('ok', TRUE, 'count', n, 'previous', a.member_count,
    'added', v_added, 'removed', v_removed, 'ms', ms);
END $$;

-- ---------------------------------------------------------------------------
-- App RPC: refresh now (the Refresh buttons). customers.read in that workspace.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.audience_refresh(p_audience_id UUID, p_triggered_by TEXT DEFAULT 'manual')
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_tenant UUID;
BEGIN
  SELECT tenant_id INTO v_tenant FROM public.audiences WHERE id = p_audience_id;
  IF v_tenant IS NULL OR NOT public.user_has_permission(v_tenant, 'customers.read') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'You need permission to view customers in this workspace';
  END IF;
  RETURN public.audience__materialize(p_audience_id,
    CASE WHEN p_triggered_by IN ('manual', 'auto') THEN p_triggered_by ELSE 'manual' END);
END $$;

-- Can the server refresh audiences on this schema? (customer profiles only, for now)
CREATE OR REPLACE FUNCTION public.audience__server_schema(p_tenant UUID, p_env TEXT, p_slug TEXT)
RETURNS BOOLEAN LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT COALESCE(p_slug, 'customer') IN ('customer', 'customers') OR EXISTS (
    SELECT 1 FROM public.schema_definitions s
    WHERE s.tenant_id = p_tenant AND s.environment = p_env AND s.slug = p_slug AND s.table_name = 'customers')
$$;

-- ---------------------------------------------------------------------------
-- The refresh job (pg_cron, every 5 minutes; service only). Runs up to p_max due
-- audiences, at most one per workspace per run, least recently refreshed first. A failing
-- audience waits for its next scheduled time (refresh_attempted_at) instead of retrying
-- every run.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.audience_refresh_due(p_max INT DEFAULT 5)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r RECORD; res JSONB; done INT := 0; failed INT := 0; msg TEXT;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('marbee_audience_refresh_due')) THEN
    RETURN jsonb_build_object('skipped', 'another run is in progress');
  END IF;
  FOR r IN
    SELECT d.id FROM (
      SELECT DISTINCT ON (a.tenant_id, a.environment) a.id,
             COALESCE(GREATEST(a.last_refreshed_at, a.refresh_attempted_at), '-infinity'::timestamptz) AS last_at
      FROM public.audiences a
      WHERE a.auto_refresh
        AND COALESCE(a.status, 'active') IN ('active', 'ready', 'published')
        AND public.audience__server_schema(a.tenant_id, a.environment, a.schema_slug)
        AND public.audience__schedule_due(a.refresh_cron, GREATEST(a.last_refreshed_at, a.refresh_attempted_at))
      ORDER BY a.tenant_id, a.environment, COALESCE(GREATEST(a.last_refreshed_at, a.refresh_attempted_at), '-infinity'::timestamptz)
    ) d
    ORDER BY d.last_at
    LIMIT greatest(1, least(COALESCE(p_max, 5), 50))
  LOOP
    BEGIN
      res := public.audience__materialize(r.id, 'scheduled');
      IF (res ->> 'ok')::boolean THEN done := done + 1; ELSE failed := failed + 1; END IF;
    EXCEPTION WHEN others THEN
      GET STACKED DIAGNOSTICS msg = MESSAGE_TEXT;
      failed := failed + 1;
      UPDATE public.audiences SET refresh_attempted_at = now(), refresh_error = left(msg, 500) WHERE id = r.id;
    END;
  END LOOP;
  RETURN jsonb_build_object('refreshed', done, 'failed', failed);
END $$;

-- ---------------------------------------------------------------------------
-- Service only: member ids of a saved audience, for the workflow worker and other server
-- code. Dynamic: the kept list, refreshed first when older than p_max_age_minutes (0 =
-- always refresh). Static: the latest snapshot (or the current members when it has none).
-- People deleted, merged or globally excluded since are always left out.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.audience_members_for(
  p_tenant_id UUID, p_environment TEXT, p_audience_id UUID,
  p_max_age_minutes INT DEFAULT 60, p_limit INT DEFAULT 250000)
RETURNS SETOF UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a RECORD; res JSONB; lim INT := greatest(1, least(COALESCE(p_limit, 250000), 1000000));
BEGIN
  IF p_tenant_id IS NULL OR p_environment IS NULL OR p_environment NOT IN ('production', 'staging', 'development') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Tenant and environment are required';
  END IF;
  SELECT id, cohort_type, members_refreshed_at INTO a FROM public.audiences
  WHERE id = p_audience_id AND tenant_id = p_tenant_id AND environment = p_environment;
  IF NOT FOUND THEN
    PERFORM public.audience__err('AUD_UNKNOWN_AUDIENCE', 'That audience does not exist in this workspace');
  END IF;

  IF a.cohort_type = 'static' AND EXISTS (SELECT 1 FROM public.cohort_snapshots s WHERE s.cohort_id = a.id AND s.tenant_id = p_tenant_id) THEN
    RETURN QUERY
      SELECT u.id FROM (
        SELECT s.member_ids FROM public.cohort_snapshots s
        WHERE s.cohort_id = a.id AND s.tenant_id = p_tenant_id ORDER BY s.captured_at DESC LIMIT 1) snap,
        unnest(snap.member_ids) WITH ORDINALITY AS u(id, ord)
      JOIN public.customers c ON c.id = u.id AND c.tenant_id = p_tenant_id AND c.environment = p_environment
      WHERE c.deleted_at IS NULL AND c.status <> 'merged'
        AND NOT EXISTS (SELECT 1 FROM public.exclusions x WHERE x.tenant_id = p_tenant_id AND x.environment = p_environment
          AND x.customer_id = c.id AND x.channel IS NULL AND x.start_date <= current_date
          AND (x.end_date IS NULL OR x.end_date >= current_date))
      ORDER BY u.ord LIMIT lim;
    RETURN;
  END IF;

  IF a.members_refreshed_at IS NULL OR COALESCE(p_max_age_minutes, 60) <= 0
     OR a.members_refreshed_at < now() - make_interval(mins => COALESCE(p_max_age_minutes, 60)) THEN
    res := public.audience__materialize(a.id, 'workflow');
    IF NOT (res ->> 'ok')::boolean THEN
      PERFORM public.audience__err(res -> 'error' ->> 'code', res -> 'error' ->> 'message');
    END IF;
  END IF;

  RETURN QUERY
    SELECT m.customer_id FROM public.cohort_members m
    JOIN public.customers c ON c.id = m.customer_id
    WHERE m.cohort_id = a.id AND c.tenant_id = p_tenant_id AND c.environment = p_environment
      AND c.deleted_at IS NULL AND c.status <> 'merged'
      AND NOT EXISTS (SELECT 1 FROM public.exclusions x WHERE x.tenant_id = p_tenant_id AND x.environment = p_environment
        AND x.customer_id = c.id AND x.channel IS NULL AND x.start_date <= current_date
        AND (x.end_date IS NULL OR x.end_date >= current_date))
    ORDER BY m.customer_id LIMIT lim;
END $$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
DO $g$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.audience__hhmm(text, text)',
    'public.audience__schedule_due(text, timestamptz, timestamptz)',
    'public.audience__materialize(uuid, text)',
    'public.audience__server_schema(uuid, text, text)',
    'public.audience_refresh_due(integer)',
    'public.audience_members_for(uuid, text, uuid, integer, integer)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM authenticated', f);
  END LOOP;
  REVOKE ALL ON FUNCTION public.audience_refresh(uuid, text) FROM PUBLIC;
  REVOKE ALL ON FUNCTION public.audience_refresh(uuid, text) FROM anon;
  GRANT EXECUTE ON FUNCTION public.audience_refresh(uuid, text) TO authenticated;
  GRANT EXECUTE ON FUNCTION public.audience_refresh_due(integer) TO service_role;
  GRANT EXECUTE ON FUNCTION public.audience_members_for(uuid, text, uuid, integer, integer) TO service_role;
END
$g$;

-- ---------------------------------------------------------------------------
-- Cron: due audiences every 5 minutes.
-- ---------------------------------------------------------------------------
DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE NOTICE 'pg_cron not installed: schedule public.audience_refresh_due() every 5 minutes yourself.';
    RETURN;
  END IF;
  PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'marbee_audience_refresh';
  PERFORM cron.schedule('marbee_audience_refresh', '*/5 * * * *', 'SELECT public.audience_refresh_due(5)');
END
$do$;

-- =============================================================================
-- ROLLBACK (run by hand if needed)
-- =============================================================================
-- SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'marbee_audience_refresh';
-- DROP FUNCTION IF EXISTS public.audience_members_for(uuid, text, uuid, integer, integer);
-- DROP FUNCTION IF EXISTS public.audience_refresh_due(integer);
-- DROP FUNCTION IF EXISTS public.audience_refresh(uuid, text);
-- DROP FUNCTION IF EXISTS public.audience__materialize(uuid, text);
-- DROP FUNCTION IF EXISTS public.audience__server_schema(uuid, text, text);
-- DROP FUNCTION IF EXISTS public.audience__schedule_due(text, timestamptz, timestamptz);
-- DROP FUNCTION IF EXISTS public.audience__hhmm(text, text);
-- The added columns (audiences.members_refreshed_at / refresh_attempted_at / refresh_error,
-- audience_refresh_logs.added / removed) and idx_cohort_members_cohort are harmless to keep.
-- The browser scheduler in the app still works without this script for non-customer schemas;
-- an app build from this branch falls back to the browser recount when audience_refresh is missing.
