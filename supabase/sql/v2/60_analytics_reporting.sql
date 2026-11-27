-- =============================================================================
-- MARBEE v2 — PART 60: ANALYTICS REPORTING FIXES
-- Run AFTER 55 (rollups). Re-runnable. Additive: one new column, three functions,
-- refresh_rollups() and the mv_command_center_today view are replaced in place.
--
-- Fixes (audit 2026-11-27, see docs/cpo/status/analytics-audit-2026-11-27.md, D-026):
--   A1  Rollup days were UTC days, the dashboard used local days: in India every
--       bar was shifted one day and "today" was missing from Insights. Days are
--       now counted in the workspace's reporting time zone
--       (tenants.settings->>'timezone', default 'Asia/Kolkata', D-007).
--   A2  "Engaged" added opens and clicks, so one message opened and clicked
--       counted twice (rates above 100% possible). New column `engaged` = unique
--       messages opened or clicked.
--   A3  The browser downloaded raw engagement rows and counted them; PostgREST
--       returns at most 1,000 rows, so busy days and campaign reports were
--       silently capped. Two read functions now aggregate on the server:
--         analytics_engagement_daily()   Home + Insights
--         campaign_engagement_summary()  Campaigns list + campaign Reports
--
-- Deploy order (runbook: docs/cpo/runbooks/analytics-v2-60.md):
--   1. Apply THIS script before deploying the app from this branch: the new
--      screens read only these functions and show an error without them.
--   2. Needs v2/55 (rollup tables). If the v2 phase stops at 58 (partitioned-table
--      storage parameters, DBA fix pending), paste this file alone in the SQL editor.
--   3. Run off-peak: the last step re-counts 400 days of rollups in one
--      transaction while the 2-minute marbee_refresh_rollups cron waits behind it.
--
-- Security: both read functions are SECURITY INVOKER, so the caller's RLS on
-- rollup_engagement_daily / engagement_log decides what they see. They also
-- refuse a tenant the caller is not a member of (no silent empty result).
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Reporting time zone of a workspace. Invalid or missing -> 'Asia/Kolkata'.
-- SECURITY INVOKER: an app user can only read their own tenant row (RLS).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.analytics_timezone(p_tenant_id uuid)
RETURNS text
LANGUAGE sql STABLE
SET search_path = public
AS $$
  SELECT coalesce(
    (SELECT n.name FROM public.tenants t
       JOIN pg_catalog.pg_timezone_names n ON n.name = nullif(t.settings->>'timezone', '')
      WHERE t.id = p_tenant_id
      LIMIT 1),
    'Asia/Kolkata');
$$;
REVOKE ALL ON FUNCTION public.analytics_timezone(uuid) FROM PUBLIC;
DO $$ BEGIN EXECUTE 'REVOKE ALL ON FUNCTION public.analytics_timezone(uuid) FROM anon';
EXCEPTION WHEN undefined_object THEN NULL; END $$;
GRANT EXECUTE ON FUNCTION public.analytics_timezone(uuid) TO authenticated, service_role;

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
BEGIN
  IF p_tenant_id IS NULL OR NOT (p_tenant_id IN (SELECT public.user_tenant_ids())) THEN
    RAISE EXCEPTION 'Not a member of this workspace' USING ERRCODE = '42501';
  END IF;
  v_tz    := public.analytics_timezone(p_tenant_id);
  v_today := (now() AT TIME ZONE v_tz)::date;
  v_from  := v_today - (2 * v_days - 1);

  RETURN jsonb_build_object(
    'timezone', v_tz,
    'today', v_today,
    'from', v_from,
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
-- A3b: Campaign reports. Engagement for up to 500 campaigns (journeys), counted
-- on the server: one row per campaign × channel × local day × event, with the
-- total events, unique messages and summed revenue (converted rows whose
-- metadata.revenue is a number). A row belongs to the campaign_id if that is in
-- the list, else to the journey_id.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.campaign_engagement_summary(
  p_tenant_id uuid,
  p_environment text,
  p_campaign_ids uuid[]
)
RETURNS TABLE (campaign_id uuid, channel text, day date, event text, events bigint, messages bigint, revenue numeric)
LANGUAGE plpgsql STABLE
SET search_path = public
AS $$
DECLARE
  v_tz text;
BEGIN
  IF p_tenant_id IS NULL OR NOT (p_tenant_id IN (SELECT public.user_tenant_ids())) THEN
    RAISE EXCEPTION 'Not a member of this workspace' USING ERRCODE = '42501';
  END IF;
  IF coalesce(array_length(p_campaign_ids, 1), 0) = 0 THEN RETURN; END IF;
  IF array_length(p_campaign_ids, 1) > 500 THEN
    RAISE EXCEPTION 'At most 500 campaigns per request' USING ERRCODE = '22023';
  END IF;
  v_tz := public.analytics_timezone(p_tenant_id);

  RETURN QUERY
  SELECT s.cid, s.ch, s.d, s.ev,
         count(*)::bigint,
         count(DISTINCT s.message_id)::bigint,
         coalesce(sum(s.rev), 0)::numeric
  FROM (
    SELECT CASE WHEN e.campaign_id = ANY (p_campaign_ids) THEN e.campaign_id ELSE e.journey_id END AS cid,
           coalesce(nullif(e.channel, ''), 'unknown') AS ch,
           (e."timestamp" AT TIME ZONE v_tz)::date AS d,
           e.event AS ev,
           e.message_id,
           CASE WHEN e.event = 'converted' AND (e.metadata->>'revenue') ~ '^-?[0-9]+(\.[0-9]+)?$'
                THEN (e.metadata->>'revenue')::numeric END AS rev
    FROM public.engagement_log e
    WHERE e.tenant_id = p_tenant_id
      AND e.environment = p_environment
      AND (e.campaign_id = ANY (p_campaign_ids) OR e.journey_id = ANY (p_campaign_ids))
  ) s
  GROUP BY s.cid, s.ch, s.d, s.ev;
END;
$$;
REVOKE ALL ON FUNCTION public.campaign_engagement_summary(uuid, text, uuid[]) FROM PUBLIC;
DO $$ BEGIN EXECUTE 'REVOKE ALL ON FUNCTION public.campaign_engagement_summary(uuid, text, uuid[]) FROM anon';
EXCEPTION WHEN undefined_object THEN NULL; END $$;
GRANT EXECUTE ON FUNCTION public.campaign_engagement_summary(uuid, text, uuid[]) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Re-count the last 400 days in the new time-zone days (older rollup rows,
-- beyond engagement_log's 13-month retention, are left as they are).
-- ---------------------------------------------------------------------------
DELETE FROM public.rollup_engagement_daily WHERE day >= (now() - interval '400 days')::date;
DELETE FROM public.rollup_events_daily     WHERE day >= (now() - interval '400 days')::date;
DELETE FROM public.rollup_journey_daily    WHERE day >= (now() - interval '400 days')::date;
SELECT public.refresh_rollups(now() - interval '400 days');

DO $$ BEGIN RAISE NOTICE 'v2/60 complete: rollups in workspace time zone, unique engaged, server-side analytics reads.'; END $$;
