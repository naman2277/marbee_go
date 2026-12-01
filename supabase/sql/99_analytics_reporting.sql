-- =============================================================================
-- 99 — ANALYTICS REPORTING (D-027). Re-runnable. Additive: three functions, no
-- table changes. Works on the core schema alone; the v2 scale layer (v2/60)
-- later swaps analytics_engagement_daily to read the daily rollups.
--
-- Fixes (audit: docs/cpo/status/analytics-audit-2026-11-27.md):
--   * Days are counted in the workspace's reporting time zone
--     (tenants.settings->>'timezone', default 'Asia/Kolkata', D-007), not UTC
--     and not the viewer's browser.
--   * "Engaged" = unique messages opened or clicked (one message counts once).
--   * Counting happens on the server: the browser used to download raw rows,
--     which PostgREST silently capped at 1,000.
--
-- Security: all three functions are SECURITY INVOKER, so the caller's RLS on
-- tenants / engagement_log applies; the two read functions also refuse a
-- workspace the caller is not a member of. Signed-out (anon) callers have no
-- EXECUTE.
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
-- Unique messages opened or clicked per channel in [p_from, p_to). Internal helper
-- for analytics_engagement_daily (SECURITY INVOKER: the caller's RLS applies).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._analytics_engaged_unique(
  p_tenant_id uuid, p_environment text, p_from timestamptz, p_to timestamptz
)
RETURNS jsonb
LANGUAGE sql STABLE
SET search_path = public
AS $$
  SELECT coalesce(jsonb_object_agg(x.channel, x.n), '{}'::jsonb)
  FROM (
    SELECT coalesce(nullif(e.channel, ''), 'unknown') AS channel, count(DISTINCT e.message_id) AS n
    FROM public.engagement_log e
    WHERE e.tenant_id = p_tenant_id
      AND e.environment = p_environment
      AND e.event IN ('opened', 'clicked')
      AND e."timestamp" >= p_from
      AND e."timestamp" <  p_to
    GROUP BY 1
  ) x;
$$;
REVOKE ALL ON FUNCTION public._analytics_engaged_unique(uuid, text, timestamptz, timestamptz) FROM PUBLIC;
DO $$ BEGIN EXECUTE 'REVOKE ALL ON FUNCTION public._analytics_engaged_unique(uuid, text, timestamptz, timestamptz) FROM anon';
EXCEPTION WHEN undefined_object THEN NULL; END $$;
GRANT EXECUTE ON FUNCTION public._analytics_engaged_unique(uuid, text, timestamptz, timestamptz) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Home + Insights. Per-day, per-channel counts for the last 2 × p_days local
-- days (current period + the one before it, for deltas), counted straight from
-- engagement_log (index: tenant_id, environment, timestamp). When the v2 scale
-- layer is applied, v2/60 replaces this body with a read of the daily rollups;
-- the result shape is identical.
-- Returns {"timezone", "today", "from", "rows": [...]}; days with no activity are absent.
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
      FROM (
        SELECT s.day, s.channel,
               count(*) FILTER (WHERE s.event = 'sent')         AS sent,
               count(*) FILTER (WHERE s.event = 'delivered')    AS delivered,
               count(*) FILTER (WHERE s.event = 'failed')       AS failed,
               count(*) FILTER (WHERE s.event = 'opened')       AS opened,
               count(*) FILTER (WHERE s.event = 'clicked')      AS clicked,
               count(DISTINCT s.message_id) FILTER (WHERE s.event IN ('opened', 'clicked')) AS engaged,
               count(*) FILTER (WHERE s.event = 'unsubscribed') AS unsubscribed,
               count(*) FILTER (WHERE s.event = 'converted')    AS converted
        FROM (
          SELECT (e."timestamp" AT TIME ZONE v_tz)::date AS day,
                 coalesce(nullif(e.channel, ''), 'unknown') AS channel,
                 e.event, e.message_id
          FROM public.engagement_log e
          WHERE e.tenant_id = p_tenant_id
            AND e.environment = p_environment
            AND e."timestamp" >= (v_from::timestamp AT TIME ZONE v_tz)
            AND e."timestamp" <  ((v_today + 1)::timestamp AT TIME ZONE v_tz)
        ) s
        GROUP BY s.day, s.channel
      ) r), '[]'::jsonb));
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

DO $$ BEGIN RAISE NOTICE '99 complete: analytics_timezone, analytics_engagement_daily, campaign_engagement_summary, _analytics_engaged_unique.'; END $$;
