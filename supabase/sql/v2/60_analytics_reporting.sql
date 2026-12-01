-- =============================================================================
-- MARBEE v2 — PART 60: ANALYTICS ON THE DAILY ROLLUPS (D-027)
-- Run AFTER v2/55 (rollup tables) and core 99 (analytics functions). Re-runnable.
--
-- Core 99 counts Home/Insights straight from engagement_log. At scale that is
-- replaced here by a read of rollup_engagement_daily, so this script:
--   * makes refresh_rollups() count days in the workspace's reporting time zone
--     (was UTC, so Indian dashboards were one day off),
--   * adds rollup column `engaged` = unique messages opened or clicked,
--   * switches analytics_engagement_daily() to the rollups (same result shape),
--   * points mv_command_center_today at the workspace's "today",
--   * re-counts the last 400 days of rollups.
--
-- Run off-peak: the re-count is one transaction while the 2-minute
-- marbee_refresh_rollups cron waits behind it. Runbook: docs/cpo/runbooks/analytics-v2-60.md.
-- Security: analytics_engagement_daily stays SECURITY INVOKER and refuses a
-- workspace the caller is not a member of; refresh_rollups is service_role only.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- A2: unique engaged messages per day/channel
-- ---------------------------------------------------------------------------
ALTER TABLE public.rollup_engagement_daily ADD COLUMN IF NOT EXISTS engaged bigint NOT NULL DEFAULT 0;

-- ---------------------------------------------------------------------------
-- A1: refresh_rollups() in the workspace time zone.
-- Re-aggregates every local day >= p_since's UTC date. The scan starts one day
-- earlier so local days that begin before UTC midnight (any +offset) are whole.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.refresh_rollups(p_since timestamptz DEFAULT now() - interval '2 days')
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_from date := (p_since AT TIME ZONE 'UTC')::date;
  v_scan timestamptz := ((p_since AT TIME ZONE 'UTC')::date - 1)::timestamp AT TIME ZONE 'UTC';
BEGIN
  -- engagement: one row per channel plus an 'all' row (grouping set)
  WITH z AS (
    SELECT t.id AS tenant_id, coalesce(n.name, 'Asia/Kolkata') AS tz
    FROM public.tenants t
    LEFT JOIN pg_catalog.pg_timezone_names n ON n.name = nullif(t.settings->>'timezone', '')
  )
  INSERT INTO public.rollup_engagement_daily AS r
    (tenant_id, environment, day, channel, sent, delivered, opened, clicked, failed, unsubscribed, converted, engaged, refreshed_at)
  SELECT tenant_id, environment, day, coalesce(channel, 'all'),
         count(*) FILTER (WHERE event = 'sent'),
         count(*) FILTER (WHERE event = 'delivered'),
         count(*) FILTER (WHERE event = 'opened'),
         count(*) FILTER (WHERE event = 'clicked'),
         count(*) FILTER (WHERE event = 'failed'),
         count(*) FILTER (WHERE event = 'unsubscribed'),
         count(*) FILTER (WHERE event = 'converted'),
         count(DISTINCT message_id) FILTER (WHERE event IN ('opened', 'clicked')),
         now()
  FROM (
    SELECT e.tenant_id, e.environment, (e."timestamp" AT TIME ZONE z.tz)::date AS day,
           coalesce(nullif(e.channel, ''), 'unknown') AS channel, e.event, e.message_id
    FROM public.engagement_log e
    JOIN z ON z.tenant_id = e.tenant_id
    WHERE e."timestamp" >= v_scan
  ) s
  WHERE day >= v_from
  GROUP BY GROUPING SETS ((tenant_id, environment, day, channel), (tenant_id, environment, day))
  ON CONFLICT (tenant_id, environment, day, channel) DO UPDATE SET
    sent = excluded.sent, delivered = excluded.delivered, opened = excluded.opened,
    clicked = excluded.clicked, failed = excluded.failed, unsubscribed = excluded.unsubscribed,
    converted = excluded.converted, engaged = excluded.engaged, refreshed_at = now();

  -- events
  WITH z AS (
    SELECT t.id AS tenant_id, coalesce(n.name, 'Asia/Kolkata') AS tz
    FROM public.tenants t
    LEFT JOIN pg_catalog.pg_timezone_names n ON n.name = nullif(t.settings->>'timezone', '')
  )
  INSERT INTO public.rollup_events_daily AS r
    (tenant_id, environment, day, event_type, event_count, actor_count, refreshed_at)
  SELECT tenant_id, environment, day, event_type, count(*), count(DISTINCT actor), now()
  FROM (
    SELECT e.tenant_id, e.environment, (e."timestamp" AT TIME ZONE z.tz)::date AS day, e.event_type,
           coalesce(e.customer_id::text, e.ecid, e.anonymous_id) AS actor
    FROM public.events e
    JOIN z ON z.tenant_id = e.tenant_id
    WHERE e."timestamp" >= v_scan
  ) s
  WHERE day >= v_from
  GROUP BY 1, 2, 3, 4
  ON CONFLICT (tenant_id, environment, day, event_type) DO UPDATE SET
    event_count = excluded.event_count, actor_count = excluded.actor_count, refreshed_at = now();

  -- journeys (entered day; terminal states counted on the entry day, as before)
  WITH z AS (
    SELECT t.id AS tenant_id, coalesce(n.name, 'Asia/Kolkata') AS tz
    FROM public.tenants t
    LEFT JOIN pg_catalog.pg_timezone_names n ON n.name = nullif(t.settings->>'timezone', '')
  )
  INSERT INTO public.rollup_journey_daily AS r
    (tenant_id, environment, day, journey_id, entered, completed, exited, failed, refreshed_at)
  SELECT tenant_id, environment, day, journey_id,
         count(*),
         count(*) FILTER (WHERE status = 'completed'),
         count(*) FILTER (WHERE status = 'exited'),
         count(*) FILTER (WHERE status = 'failed'),
         now()
  FROM (
    SELECT j.tenant_id, j.environment, (j.entered_at AT TIME ZONE z.tz)::date AS day, j.journey_id, j.status
    FROM public.journey_instances j
    JOIN z ON z.tenant_id = j.tenant_id
    WHERE j.entered_at >= v_scan
  ) s
  WHERE day >= v_from
  GROUP BY 1, 2, 3, 4
  ON CONFLICT (tenant_id, environment, day, journey_id) DO UPDATE SET
    entered = excluded.entered, completed = excluded.completed,
    exited = excluded.exited, failed = excluded.failed, refreshed_at = now();
END;
$$;
REVOKE ALL ON FUNCTION public.refresh_rollups(timestamptz) FROM PUBLIC;
DO $$ BEGIN EXECUTE 'REVOKE ALL ON FUNCTION public.refresh_rollups(timestamptz) FROM anon, authenticated';
EXCEPTION WHEN undefined_object THEN NULL; END $$;
GRANT EXECUTE ON FUNCTION public.refresh_rollups(timestamptz) TO service_role;

-- "Today" in the workspace's time zone, same columns as before.
CREATE OR REPLACE VIEW public.mv_command_center_today
WITH (security_invoker = true) AS
SELECT tenant_id,
       environment,
       sent       AS messages_sent,
       delivered  AS messages_delivered,
       engaged    AS messages_engaged,
       converted  AS conversions
FROM public.rollup_engagement_daily
WHERE channel = 'all'
  AND day = (now() AT TIME ZONE public.analytics_timezone(tenant_id))::date;
GRANT SELECT ON public.mv_command_center_today TO authenticated;

-- ---------------------------------------------------------------------------
-- A3a: Home + Insights. Per-day, per-channel counts for the last 2 × p_days
-- local days (current period + the period before it, for deltas).
-- Returns {"timezone", "today", "from", "rows": [...]}. Days with no activity
-- are simply absent; the app fills the gaps.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.analytics_engagement_daily(
  p_tenant_id uuid,
  p_environment text,
  p_days int DEFAULT 7
)
RETURNS jsonb
LANGUAGE plpgsql STABLE
SET search_path = public
AS $$
DECLARE
  v_days  int := least(greatest(coalesce(p_days, 7), 1), 366);
  v_tz    text;
  v_today date;
  v_from  date;
  v_cur   date;   -- first day of the current period
BEGIN
  IF p_tenant_id IS NULL OR NOT (p_tenant_id IN (SELECT public.user_tenant_ids())) THEN
    RAISE EXCEPTION 'Not a member of this workspace' USING ERRCODE = '42501';
  END IF;
  v_tz    := public.analytics_timezone(p_tenant_id);
  v_today := (now() AT TIME ZONE v_tz)::date;
  v_from  := v_today - (2 * v_days - 1);
  v_cur   := v_today - (v_days - 1);

  RETURN jsonb_build_object(
    'timezone', v_tz,
    'today', v_today,
    'from', v_from,
    -- Unique engaged messages per channel over each whole period. Summing daily
    -- uniques would count a message opened one day and clicked the next twice.
    'engaged_unique', jsonb_build_object(
      'current',  public._analytics_engaged_unique(p_tenant_id, p_environment, (v_cur::timestamp AT TIME ZONE v_tz), ((v_today + 1)::timestamp AT TIME ZONE v_tz)),
      'previous', public._analytics_engaged_unique(p_tenant_id, p_environment, (v_from::timestamp AT TIME ZONE v_tz), (v_cur::timestamp AT TIME ZONE v_tz))),
    'rows', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'day', r.day, 'channel', r.channel,
               'sent', r.sent, 'delivered', r.delivered, 'failed', r.failed,
               'opened', r.opened, 'clicked', r.clicked, 'engaged', r.engaged,
               'unsubscribed', r.unsubscribed, 'converted', r.converted)
             ORDER BY r.day, r.channel)
      FROM public.rollup_engagement_daily r
      WHERE r.tenant_id = p_tenant_id
        AND r.environment = p_environment
        AND r.channel <> 'all'
        AND r.day BETWEEN v_from AND v_today), '[]'::jsonb));
END;
$$;
REVOKE ALL ON FUNCTION public.analytics_engagement_daily(uuid, text, int) FROM PUBLIC;
DO $$ BEGIN EXECUTE 'REVOKE ALL ON FUNCTION public.analytics_engagement_daily(uuid, text, int) FROM anon';
EXCEPTION WHEN undefined_object THEN NULL; END $$;
GRANT EXECUTE ON FUNCTION public.analytics_engagement_daily(uuid, text, int) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Re-count the last 400 days in the new time-zone days (older rollup rows,
-- beyond engagement_log's 13-month retention, are left as they are).
-- ---------------------------------------------------------------------------
DELETE FROM public.rollup_engagement_daily WHERE day >= (now() - interval '400 days')::date;
DELETE FROM public.rollup_events_daily     WHERE day >= (now() - interval '400 days')::date;
DELETE FROM public.rollup_journey_daily    WHERE day >= (now() - interval '400 days')::date;
SELECT public.refresh_rollups(now() - interval '400 days');

DO $$ BEGIN RAISE NOTICE 'v2/60 complete: rollups in workspace time zone, unique engaged, analytics_engagement_daily reads rollups.'; END $$;
