-- 184 · Journey report (D-087). Run once, after 181. Safe to run again.
-- Reads only. Adds one function for the Report page and one index for messages of a journey.
-- Rollback: DROP FUNCTION IF EXISTS public.journey_report(UUID, INT);  DROP INDEX IF EXISTS public.idx_engagement_journey (only if script v2/53 was never run).

-- The same index as v2/53 makes, for projects without that layer.
CREATE INDEX IF NOT EXISTS idx_engagement_journey ON public.engagement_log (journey_id, "timestamp" DESC) WHERE journey_id IS NOT NULL;

-- Counts cover everybody who entered in the last p_days days. Times, paths and reasons come from the newest 5,000 of them
-- ("sample"), so the report stays quick with millions of people.
CREATE OR REPLACE FUNCTION public.journey_report(p_journey_id UUID, p_days INT DEFAULT 30)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  j public.journeys := public.journey__allowed(p_journey_id, 'journeys.read'); r public.journey_runtime;
  d INT := least(greatest(coalesce(p_days, 30), 1), 365); tz TEXT; since TIMESTAMPTZ; ids UUID[]; res JSONB; x JSONB;
BEGIN
  SELECT * INTO r FROM public.journey_runtime WHERE journey_id = j.id;
  IF NOT FOUND THEN RETURN jsonb_build_object('state', 'draft'); END IF;
  tz := coalesce(r.timezone, 'UTC');
  since := (date_trunc('day', now() AT TIME ZONE tz) - make_interval(days => d - 1)) AT TIME ZONE tz;
  ids := ARRAY(SELECT i.id FROM public.journey_instances i WHERE i.journey_id = j.id AND i.published_version_id IS NOT NULL AND i.entered_at >= since ORDER BY i.entered_at DESC, i.id LIMIT 5000);
  res := jsonb_build_object('state', CASE WHEN r.stopping AND r.state = 'closed' THEN 'stopping' ELSE r.state END, 'days', d, 'since', since, 'timezone', tz, 'sample', cardinality(ids));

  -- people, by the day they entered
  WITH v AS MATERIALIZED (
    SELECT (i.entered_at AT TIME ZONE tz)::date AS day, i.published_version_id AS ver, i.status, i.customer_id IS NOT NULL AS known, i.goal_reached_at IS NOT NULL AS goal, count(*) AS n
    FROM public.journey_instances i WHERE i.journey_id = j.id AND i.published_version_id IS NOT NULL AND i.entered_at >= since GROUP BY 1, 2, 3, 4, 5),
  f AS (SELECT v.*, CASE WHEN status = 'completed' THEN n ELSE 0 END AS done, CASE WHEN status IN ('exited', 'failed') THEN n ELSE 0 END AS lost,
          CASE WHEN status IN ('entered', 'active', 'waiting') THEN n ELSE 0 END AS inside, CASE WHEN goal THEN n ELSE 0 END AS won FROM v)
  SELECT jsonb_build_object(
    'people', (SELECT jsonb_build_object('entered', coalesce(sum(n), 0), 'completed', coalesce(sum(done), 0), 'inside', coalesce(sum(inside), 0), 'goal', coalesce(sum(won), 0),
      'exited', coalesce(sum(n) FILTER (WHERE status = 'exited'), 0), 'failed', coalesce(sum(n) FILTER (WHERE status = 'failed'), 0), 'anonymous', coalesce(sum(n) FILTER (WHERE NOT known), 0)) FROM f),
    'daily', (SELECT coalesce(jsonb_agg(jsonb_build_object('day', g.day::date, 'entered', coalesce(q.n, 0), 'completed', coalesce(q.done, 0), 'left', coalesce(q.lost, 0), 'goal', coalesce(q.won, 0)) ORDER BY g.day), '[]')
      FROM generate_series((since AT TIME ZONE tz)::date, (now() AT TIME ZONE tz)::date, interval '1 day') g(day)
      LEFT JOIN (SELECT day, sum(n) AS n, sum(done) AS done, sum(lost) AS lost, sum(won) AS won FROM f GROUP BY 1) q ON q.day = g.day::date),
    'versions', (SELECT coalesce(jsonb_agg(jsonb_build_object('version_no', p.version_no, 'entered', q.n, 'completed', q.done, 'left', q.lost, 'inside', q.inside, 'goal', q.won) ORDER BY p.version_no DESC), '[]')
      FROM (SELECT ver, sum(n) AS n, sum(done) AS done, sum(lost) AS lost, sum(inside) AS inside, sum(won) AS won FROM f GROUP BY 1) q JOIN public.journey_published_versions p ON p.id = q.ver)) INTO x;
  res := res || x;

  -- names of all steps, also of older versions (the newest name wins)
  SELECT coalesce(jsonb_object_agg(z.id, z.v), '{}') INTO x FROM (SELECT DISTINCT ON (n.key) n.key AS id, jsonb_build_object('label', n.value ->> 'label', 'type', n.value ->> 'type', 'version_no', p.version_no) AS v
    FROM public.journey_published_versions p CROSS JOIN LATERAL jsonb_each(p.graph -> 'nodes') n WHERE p.journey_id = j.id ORDER BY n.key, p.version_no DESC) z;
  res := res || jsonb_build_object('steps', x);

  -- where people are at this moment and when they go on (everybody, whenever they entered)
  SELECT coalesce(jsonb_object_agg(z.node, to_jsonb(z) - 'node'), '{}') INTO x FROM (
    SELECT i.current_node_id AS node, count(*) AS n, min(i.step_entered_at) AS oldest, count(*) FILTER (WHERE i.attempts > 0) AS retrying,
      count(*) FILTER (WHERE i.next_run_at <= now()) AS due, count(*) FILTER (WHERE i.next_run_at > now() AND i.next_run_at <= now() + interval '1 hour') AS hour,
      count(*) FILTER (WHERE i.next_run_at > now() + interval '1 hour' AND i.next_run_at <= now() + interval '1 day') AS day, count(*) FILTER (WHERE i.next_run_at > now() + interval '1 day') AS later
    FROM public.journey_instances i WHERE i.journey_id = j.id AND i.published_version_id IS NOT NULL AND i.status IN ('entered', 'active', 'waiting') AND i.current_node_id IS NOT NULL GROUP BY 1) z;
  res := res || jsonb_build_object('now', x);

  -- how long a visit takes
  SELECT jsonb_build_object('median', percentile_cont(0.5) WITHIN GROUP (ORDER BY s) FILTER (WHERE k = 'c'), 'p90', percentile_cont(0.9) WITHIN GROUP (ORDER BY s) FILTER (WHERE k = 'c'),
      'goal_median', percentile_cont(0.5) WITHIN GROUP (ORDER BY s) FILTER (WHERE k = 'g')) INTO x
  FROM (SELECT 'c' AS k, extract(epoch FROM i.completed_at - i.entered_at)::float8 AS s FROM public.journey_instances i WHERE i.id = ANY (ids) AND i.status = 'completed'
        UNION ALL SELECT 'g', extract(epoch FROM i.goal_reached_at - i.entered_at)::float8 FROM public.journey_instances i WHERE i.id = ANY (ids) AND i.goal_reached_at IS NOT NULL) z;
  res := res || jsonb_build_object('duration', x);

  -- per step: time spent, exits taken, reasons
  WITH h AS MATERIALIZED (SELECT s.instance_id, s.node_id, s.event, s.at, s.details ->> 'out' AS out, left(coalesce(s.details ->> 'why', s.details ->> 'reason', s.details ->> 'error'), 200) AS why, left(s.details ->> 'would_skip', 200) AS would_skip
                          FROM public.journey_step_history s WHERE s.instance_id = ANY (ids) AND s.node_id IS NOT NULL),
  t AS (SELECT node_id, extract(epoch FROM max(at) FILTER (WHERE event IN ('passed', 'exited', 'failed')) - min(at))::float8 AS s FROM h GROUP BY instance_id, node_id)
  SELECT jsonb_build_object(
    'times', (SELECT coalesce(jsonb_object_agg(q.node_id, jsonb_build_object('median', q.m, 'p90', q.p)), '{}') FROM (SELECT node_id, percentile_cont(0.5) WITHIN GROUP (ORDER BY s) AS m, percentile_cont(0.9) WITHIN GROUP (ORDER BY s) AS p FROM t WHERE s IS NOT NULL GROUP BY 1) q),
    'paths', (SELECT coalesce(jsonb_agg(to_jsonb(q) ORDER BY q.node, q.n DESC), '[]') FROM (SELECT h.node_id AS node, h.out, count(*) AS n, count(i.goal_reached_at) AS goal, count(*) FILTER (WHERE i.status = 'completed') AS completed
        FROM h JOIN public.journey_instances i ON i.id = h.instance_id WHERE h.event = 'passed' AND h.out IS NOT NULL AND h.out <> 'next' GROUP BY 1, 2) q),
    'problems', (SELECT coalesce(jsonb_agg(to_jsonb(q) ORDER BY q.n DESC), '[]') FROM (SELECT h.node_id AS node, h.event, h.why, count(*) AS n FROM h WHERE h.event IN ('skipped', 'failed', 'retry', 'exited') AND h.why IS NOT NULL
        GROUP BY 1, 2, 3
        UNION ALL SELECT h.node_id, 'would_skip', h.would_skip, count(*) FROM h WHERE h.event = 'queued' AND h.would_skip IS NOT NULL GROUP BY 1, 3  -- recording only (D-088)
        ORDER BY 4 DESC LIMIT 20) q)) INTO x;
  res := res || x;

  -- messages: by day, by hour of the day
  WITH g AS MATERIALIZED (SELECT date_trunc('hour', l."timestamp" AT TIME ZONE tz) AS h, l.event, count(DISTINCT l.message_id) AS n FROM public.engagement_log l
    WHERE l.journey_id = j.id AND l.tenant_id = j.tenant_id AND l."timestamp" >= since AND l.event IN ('delivered', 'opened', 'clicked', 'failed') GROUP BY 1, 2)
  SELECT jsonb_build_object(
    'message_days', (SELECT coalesce(jsonb_object_agg(q.day, jsonb_build_object('delivered', q.d, 'clicked', q.c, 'failed', q.f)), '{}') FROM (SELECT h::date AS day, coalesce(sum(n) FILTER (WHERE event = 'delivered'), 0) AS d,
        coalesce(sum(n) FILTER (WHERE event = 'clicked'), 0) AS c, coalesce(sum(n) FILTER (WHERE event = 'failed'), 0) AS f FROM g GROUP BY 1) q),
    'click_hours', (SELECT jsonb_agg(coalesce(q.n, 0) ORDER BY u.h) FROM generate_series(0, 23) u(h) LEFT JOIN (SELECT extract(hour FROM h)::int AS h, sum(n) AS n FROM g WHERE event = 'clicked' GROUP BY 1) q ON q.h = u.h)) INTO x;
  res := res || x;

  -- browsers of the newest 20,000 message results
  WITH m AS (SELECT l.event, l.message_id, l.metadata ->> 'subscriber_id' AS s FROM public.engagement_log l WHERE l.journey_id = j.id AND l.tenant_id = j.tenant_id AND l."timestamp" >= since AND l.event IN ('delivered', 'clicked')
               ORDER BY l."timestamp" DESC LIMIT 20000)
  SELECT coalesce(jsonb_agg(to_jsonb(q) ORDER BY q.delivered DESC), '[]') INTO x FROM (
    SELECT coalesce(nullif(concat_ws(' on ', nullif(w.browser, ''), nullif(w.os, '')), ''), 'Unknown') AS name, count(DISTINCT m.message_id) FILTER (WHERE m.event = 'delivered') AS delivered, count(DISTINCT m.message_id) FILTER (WHERE m.event = 'clicked') AS clicked
    FROM m LEFT JOIN public.web_push_subscribers w ON w.id::text = m.s AND w.tenant_id = j.tenant_id GROUP BY 1 ORDER BY 2 DESC LIMIT 8) q;
  res := res || jsonb_build_object('browsers', x);

  -- AI, webhook and offer calls
  SELECT coalesce(jsonb_object_agg(q.node_id, to_jsonb(q) - 'node_id'), '{}') INTO x FROM (
    SELECT k.node_id, count(*) AS calls, count(*) FILTER (WHERE k.status = 'done') AS done, count(*) FILTER (WHERE k.status = 'failed') AS failed, count(*) FILTER (WHERE k.status IN ('queued', 'running')) AS open,
      count(*) FILTER (WHERE k.attempts > 1) AS retried, avg(extract(epoch FROM k.finished_at - k.created_at)) FILTER (WHERE k.status = 'done') AS seconds, left(max(k.error) FILTER (WHERE k.status = 'failed'), 200) AS last_error
    FROM public.journey_tasks k WHERE k.journey_id = j.id AND k.created_at >= since GROUP BY 1) q;
  RETURN res || jsonb_build_object('calls', x);
END $$;

REVOKE ALL ON FUNCTION public.journey_report(UUID, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.journey_report(UUID, INT) TO authenticated, service_role;
NOTIFY pgrst, 'reload schema';
