-- =============================================================================
-- MARBEE — 115 · Delivery engagement log + sortable recipients (D-036)
-- Run after 111 (and 114). Re-runnable. Adds one table, one index, two functions; replaces
-- campaign_delivery_recipients (111) with a version that can sort. No data changes.
--
-- Engagement, generic for every channel:
--   engagement_log keeps ONE row per message per event (first open, first click) — every existing count and
--   rate reads it and is unchanged. Repeats (the same person clicking the same message again) go to the new
--   append-only engagement_hits table, recorded by the channel's tracker (push-engage today) through
--   record_engagement_repeat, which drops a repeat within 2 seconds and keeps at most 50 per message + event.
--   campaign_delivery_engagement lists a delivery's opens and clicks from both: every event, or one row per
--   person (their latest or oldest event, with how many they had).
--   A delivery's messages: its Web Push outbox rows (idempotency key cdlv:<delivery id>) and the message ids on
--   its delivery log rows — the second is how other channels plug in.
--
-- Security: engagement_hits is tenant-readable (same policy as web_push_outbox), written only by service_role.
-- Both read functions are SECURITY INVOKER: row level security of the caller applies.
-- Rollback: DROP FUNCTION public.campaign_delivery_engagement(UUID, TEXT, BOOLEAN, TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER);
--           DROP FUNCTION public.record_engagement_repeat(UUID, TEXT, TEXT, TEXT, TEXT, UUID, UUID, JSONB);
--           DROP TABLE public.engagement_hits; re-run block 6 of sql/111 (recipients).
--           The index idx_engagement_message can stay.
-- =============================================================================

-- ---- 1. Repeat engagement --------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.engagement_hits (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment TEXT NOT NULL,
  channel     TEXT NOT NULL,
  message_id  TEXT NOT NULL,
  event       TEXT NOT NULL CHECK (event IN ('opened', 'clicked')),
  customer_id UUID,
  journey_id  UUID,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  metadata    JSONB NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_engagement_hits_message ON public.engagement_hits (tenant_id, message_id, event, occurred_at DESC);

ALTER TABLE public.engagement_hits ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS engagement_hits_member_read ON public.engagement_hits;
CREATE POLICY engagement_hits_member_read ON public.engagement_hits FOR SELECT
  USING (tenant_id IN (SELECT public.user_tenant_ids()));
REVOKE ALL ON public.engagement_hits FROM PUBLIC;
DO $$ BEGIN
  EXECUTE 'REVOKE ALL ON public.engagement_hits FROM anon, authenticated';
  EXECUTE 'GRANT SELECT ON public.engagement_hits TO authenticated';
EXCEPTION WHEN undefined_object THEN NULL; END $$;
GRANT ALL ON public.engagement_hits TO service_role;

-- Looking up a message's engagement (used below and by push-engage's duplicate check).
CREATE INDEX IF NOT EXISTS idx_engagement_message ON public.engagement_log (tenant_id, message_id);

-- Called by a channel's tracker when engagement_log already has this message + event.
CREATE OR REPLACE FUNCTION public.record_engagement_repeat(
  p_tenant_id   UUID,
  p_environment TEXT,
  p_channel     TEXT,
  p_message_id  TEXT,
  p_event       TEXT,
  p_customer_id UUID,
  p_journey_id  UUID,
  p_metadata    JSONB
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_last TIMESTAMPTZ;
  v_n    INTEGER;
BEGIN
  IF p_event NOT IN ('opened', 'clicked') OR p_message_id IS NULL OR length(p_message_id) > 200 THEN
    RETURN FALSE;
  END IF;
  SELECT max(occurred_at), count(*) INTO v_last, v_n FROM public.engagement_hits
  WHERE tenant_id = p_tenant_id AND message_id = p_message_id AND event = p_event;
  -- A double-fired click, or a flood from one message: not recorded.
  IF v_n >= 50 OR (v_last IS NOT NULL AND v_last > NOW() - INTERVAL '2 seconds') THEN
    RETURN FALSE;
  END IF;
  INSERT INTO public.engagement_hits (tenant_id, environment, channel, message_id, event, customer_id, journey_id, metadata)
  VALUES (p_tenant_id, p_environment, left(coalesce(p_channel, 'unknown'), 40), p_message_id, p_event, p_customer_id, p_journey_id,
          CASE WHEN jsonb_typeof(p_metadata) = 'object' AND length(p_metadata::text) <= 4000 THEN p_metadata ELSE '{}' END);
  RETURN TRUE;
END;
$$;
REVOKE ALL ON FUNCTION public.record_engagement_repeat(UUID, TEXT, TEXT, TEXT, TEXT, UUID, UUID, JSONB) FROM PUBLIC;
DO $$ BEGIN EXECUTE 'REVOKE ALL ON FUNCTION public.record_engagement_repeat(UUID, TEXT, TEXT, TEXT, TEXT, UUID, UUID, JSONB) FROM anon, authenticated';
EXCEPTION WHEN undefined_object THEN NULL; END $$;
GRANT EXECUTE ON FUNCTION public.record_engagement_repeat(UUID, TEXT, TEXT, TEXT, TEXT, UUID, UUID, JSONB) TO service_role;

-- ---- 2. A delivery's engagement ------------------------------------------------------------
-- p_event: NULL (opens and clicks) | 'opened' | 'clicked'.  p_unique: one row per person.
-- p_pick: 'latest' | 'oldest' (which of a person's events is shown when unique).
-- p_sort: 'time' | 'event' | 'person'; p_dir: 'asc' | 'desc'.
CREATE OR REPLACE FUNCTION public.campaign_delivery_engagement(
  p_delivery_id UUID,
  p_event       TEXT DEFAULT NULL,
  p_unique      BOOLEAN DEFAULT FALSE,
  p_pick        TEXT DEFAULT 'latest',
  p_search      TEXT DEFAULT NULL,
  p_sort        TEXT DEFAULT 'time',
  p_dir         TEXT DEFAULT 'desc',
  p_limit       INTEGER DEFAULT 50,
  p_offset      INTEGER DEFAULT 0
)
RETURNS TABLE (
  event_id UUID, event TEXT, occurred_at TIMESTAMPTZ, repeat BOOLEAN, channel TEXT, message_id TEXT,
  customer_id UUID, subscriber_id UUID, customer JSONB, device JSONB, detail JSONB,
  person_events BIGINT, total BIGINT
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  WITH d AS (
    SELECT id, tenant_id, environment FROM public.deliveries WHERE id = p_delivery_id AND kind = 'campaign'
  ),
  msgs AS (
    SELECT DISTINCT ON (message_id) message_id, customer_id, subscriber_id FROM (
      SELECT o.message_id::text AS message_id, o.customer_id, o.subscriber_id, 1 AS pri
      FROM public.web_push_outbox o JOIN d ON o.tenant_id = d.tenant_id AND o.environment = d.environment
      WHERE o.idempotency_key = 'cdlv:' || d.id::text
      UNION ALL
      SELECT l.message_id, l.customer_id, l.subscriber_id, 2
      FROM public.customer_delivery_log l JOIN d ON l.delivery_id = d.id AND l.tenant_id = d.tenant_id
      WHERE l.message_id IS NOT NULL
    ) x
    ORDER BY message_id, pri
  ),
  ev AS (
    SELECT e.id, e.event, e."timestamp" AS at, FALSE AS repeat, e.channel, e.message_id, m.customer_id, m.subscriber_id, e.metadata
    FROM public.engagement_log e JOIN d ON e.tenant_id = d.tenant_id
    JOIN msgs m ON m.message_id = e.message_id
    WHERE e.event IN ('opened', 'clicked') AND (p_event IS NULL OR e.event = p_event)
    UNION ALL
    SELECT h.id, h.event, h.occurred_at, TRUE, h.channel, h.message_id, m.customer_id, m.subscriber_id, h.metadata
    FROM public.engagement_hits h JOIN d ON h.tenant_id = d.tenant_id
    JOIN msgs m ON m.message_id = h.message_id
    WHERE (p_event IS NULL OR h.event = p_event)
  ),
  people AS (
    SELECT ev.*,
           coalesce(ev.customer_id::text, 'd:' || ev.subscriber_id::text, 'm:' || ev.message_id) AS person,
           count(*) OVER (PARTITION BY coalesce(ev.customer_id::text, 'd:' || ev.subscriber_id::text, 'm:' || ev.message_id)) AS n
    FROM ev
  ),
  picked AS (
    SELECT * FROM people WHERE NOT coalesce(p_unique, FALSE)
    UNION ALL
    SELECT * FROM (
      SELECT DISTINCT ON (person) * FROM people WHERE coalesce(p_unique, FALSE)
      ORDER BY person, CASE WHEN p_pick = 'oldest' THEN at END ASC, at DESC
    ) u
  ),
  shown AS (
    SELECT p.*,
           CASE WHEN c.id IS NULL THEN NULL
                ELSE jsonb_build_object('first_name', c.first_name, 'last_name', c.last_name, 'email', c.email, 'mobile', c.mobile) END AS cust,
           CASE WHEN s.id IS NULL THEN NULL
                ELSE jsonb_build_object('browser', s.browser, 'os', s.os, 'device', s.device) END AS dev,
           coalesce(nullif(btrim(coalesce(c.first_name, '') || ' ' || coalesce(c.last_name, '')), ''), c.email, s.browser, '') AS person_name
    FROM picked p
    LEFT JOIN d ON TRUE
    LEFT JOIN public.customers c ON c.id = p.customer_id AND c.tenant_id = d.tenant_id
    LEFT JOIN public.web_push_subscribers s ON s.id = p.subscriber_id AND s.tenant_id = d.tenant_id
  )
  SELECT id, event, at, repeat, channel, message_id, customer_id, subscriber_id, cust, dev,
         jsonb_strip_nulls(jsonb_build_object(
           'click_url', metadata->>'click_url', 'action', metadata->>'clicked_action',
           'title', metadata->>'title')) AS detail,
         n, count(*) OVER ()
  FROM shown
  WHERE coalesce(btrim(p_search), '') = ''
     OR customer_id::text = btrim(p_search)
     OR subscriber_id::text = btrim(p_search)
     OR person_name ILIKE '%' || btrim(p_search) || '%'
     OR (cust->>'email') ILIKE '%' || btrim(p_search) || '%'
  ORDER BY
    CASE WHEN p_sort = 'event'  AND p_dir = 'asc'  THEN event END ASC,
    CASE WHEN p_sort = 'event'  AND p_dir <> 'asc' THEN event END DESC,
    CASE WHEN p_sort = 'person' AND p_dir = 'asc'  THEN lower(person_name) END ASC,
    CASE WHEN p_sort = 'person' AND p_dir <> 'asc' THEN lower(person_name) END DESC,
    CASE WHEN p_dir = 'asc' THEN at END ASC,
    at DESC
  LIMIT greatest(least(coalesce(p_limit, 50), 200), 1)
  OFFSET greatest(coalesce(p_offset, 0), 0);
$$;
REVOKE ALL ON FUNCTION public.campaign_delivery_engagement(UUID, TEXT, BOOLEAN, TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.campaign_delivery_engagement(UUID, TEXT, BOOLEAN, TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER) TO authenticated, service_role;

-- ---- 3. Recipients: sortable ---------------------------------------------------------------
-- p_sort: 'customer' | 'status' | 'reason' | 'updated' (default: customers first, as before); p_dir: 'asc' | 'desc'.
DROP FUNCTION IF EXISTS public.campaign_delivery_recipients(UUID, TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER);
DROP FUNCTION IF EXISTS public.campaign_delivery_recipients(UUID, TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER, TEXT, TEXT);
CREATE FUNCTION public.campaign_delivery_recipients(
  p_delivery_id UUID,
  p_view        TEXT DEFAULT 'targetable',
  p_status      TEXT DEFAULT NULL,
  p_reason      TEXT DEFAULT NULL,
  p_search      TEXT DEFAULT NULL,
  p_limit       INTEGER DEFAULT 50,
  p_offset      INTEGER DEFAULT 0,
  p_sort        TEXT DEFAULT NULL,
  p_dir         TEXT DEFAULT 'asc'
)
RETURNS TABLE (
  log_id UUID, customer_id UUID, subscriber_id UUID, status TEXT, reason TEXT, rule TEXT, message_id TEXT,
  updated_at TIMESTAMPTZ, customer JSONB, device JSONB, total BIGINT
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  SELECT id, customer_id, subscriber_id, status, reason, rule, message_id, updated_at, customer, device, total
  FROM (
    SELECT l.id, l.customer_id, l.subscriber_id, l.status, l.reason, l.rule, l.message_id,
           coalesce(l.updated_at, l."timestamp") AS updated_at,
           CASE WHEN c.id IS NULL THEN NULL
                ELSE to_jsonb(c) - 'tenant_id' - 'environment' - 'deleted_at' - 'location' END AS customer,
           CASE WHEN s.id IS NULL THEN NULL
                ELSE jsonb_build_object('browser', s.browser, 'os', s.os, 'device', s.device, 'ecid', s.ecid,
                                        'site_id', s.site_id, 'last_seen', s.last_seen, 'subscribed_at', s.created_at) END AS device,
           lower(coalesce(nullif(btrim(coalesce(c.first_name, '') || ' ' || coalesce(c.last_name, '')), ''), c.email,
                          'zzz anonymous ' || coalesce(s.browser, ''))) AS sort_name,
           count(*) OVER () AS total
    FROM public.customer_delivery_log l
    LEFT JOIN public.customers c ON c.id = l.customer_id AND c.tenant_id = l.tenant_id
    LEFT JOIN public.web_push_subscribers s ON s.id = l.subscriber_id AND s.tenant_id = l.tenant_id
    WHERE l.delivery_id = p_delivery_id
      AND CASE WHEN p_view = 'excluded' THEN l.status = 'excluded' ELSE l.status <> 'excluded' END
      AND (p_status IS NULL OR l.status = p_status)
      AND (p_reason IS NULL OR l.reason = p_reason)
      AND (coalesce(btrim(p_search), '') = ''
           OR l.customer_id::text = btrim(p_search)
           OR l.subscriber_id::text = btrim(p_search)
           OR s.ecid ILIKE '%' || btrim(p_search) || '%'
           OR s.browser ILIKE '%' || btrim(p_search) || '%'
           OR s.os ILIKE '%' || btrim(p_search) || '%'
           OR c.email ILIKE '%' || btrim(p_search) || '%'
           OR c.mobile ILIKE '%' || btrim(p_search) || '%'
           OR (coalesce(c.first_name, '') || ' ' || coalesce(c.last_name, '')) ILIKE '%' || btrim(p_search) || '%')
  ) r
  ORDER BY
    CASE WHEN p_sort = 'customer' AND p_dir = 'asc'  THEN sort_name END ASC,
    CASE WHEN p_sort = 'customer' AND p_dir <> 'asc' THEN sort_name END DESC,
    CASE WHEN p_sort = 'status'   AND p_dir = 'asc'  THEN status END ASC,
    CASE WHEN p_sort = 'status'   AND p_dir <> 'asc' THEN status END DESC,
    CASE WHEN p_sort = 'reason'   AND p_dir = 'asc'  THEN reason END ASC,
    CASE WHEN p_sort = 'reason'   AND p_dir <> 'asc' THEN reason END DESC,
    CASE WHEN p_sort = 'updated'  AND p_dir = 'asc'  THEN updated_at END ASC,
    CASE WHEN p_sort = 'updated'  AND p_dir <> 'asc' THEN updated_at END DESC,
    customer_id NULLS LAST, subscriber_id
  LIMIT greatest(least(coalesce(p_limit, 50), 200), 1)
  OFFSET greatest(coalesce(p_offset, 0), 0);
$$;
REVOKE ALL ON FUNCTION public.campaign_delivery_recipients(UUID, TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.campaign_delivery_recipients(UUID, TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER, TEXT, TEXT) TO authenticated, service_role;

-- Check (one row): expect every column TRUE.
SELECT
  to_regclass('public.engagement_hits') IS NOT NULL AS has_hits_table,
  to_regprocedure('public.record_engagement_repeat(uuid, text, text, text, text, uuid, uuid, jsonb)') IS NOT NULL AS has_repeat_fn,
  to_regprocedure('public.campaign_delivery_engagement(uuid, text, boolean, text, text, text, text, integer, integer)') IS NOT NULL AS has_engagement_fn,
  to_regprocedure('public.campaign_delivery_recipients(uuid, text, text, text, text, integer, integer, text, text)') IS NOT NULL AS has_sortable_recipients;
