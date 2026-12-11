-- =============================================================================
-- 141 · Audience rollups, purchase roles and RFM (D-054, increment 2)
--
-- What it adds
--   audience_semantic_roles   which event is a "purchase" (and its amount property) for each workspace;
--                             auto-detected from event names, confirmable later in Settings.
--   customer_activity_daily   events per customer per event per day (India time), with an amount sum.
--                             Filled by a cron job every 10 minutes from a watermark; the last 2 days
--                             are re-counted each run so late events land.
--   customer_metrics          per customer: orders, revenue, AOV, first / last purchase, R / F / M scores
--                             (quintiles inside the workspace), RFM segment, lifecycle stage, last seen,
--                             active days and an engagement score. Recomputed nightly and on demand.
--   audience fields           the metrics above become fields in the audience engine (sql/140), so the
--                             existing rule builder can use them: "RFM segment is Champions",
--                             "Days since last purchase more than 90", "Lifecycle stage is At risk".
--
-- Security: the three tables are read-only for workspace members (RLS); only SECURITY DEFINER
-- functions write them. The on-demand refresh needs customers.write in that workspace.
--
-- Needs: 01 (events, customers), 37 (user_has_permission, user_tenant_ids), 140 (audience engine).
-- Safe to re-run. Rollback: commented block at the bottom of this file.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.audience_semantic_roles (
  tenant_id         UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment       TEXT NOT NULL,
  role              TEXT NOT NULL CHECK (role IN ('purchase', 'add_to_cart', 'checkout_started', 'product_viewed',
                                                  'session_start', 'refund')),
  event_type        TEXT NOT NULL CHECK (length(event_type) BETWEEN 1 AND 200),
  amount_property   TEXT CHECK (amount_property IS NULL OR amount_property ~ '^[A-Za-z0-9_.:\- ]{1,64}$'),
  category_property TEXT CHECK (category_property IS NULL OR category_property ~ '^[A-Za-z0-9_.:\- ]{1,64}$'),
  confirmed         BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, environment, role)
);

CREATE TABLE IF NOT EXISTS public.customer_activity_daily (
  tenant_id   UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment TEXT NOT NULL,
  customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  event_type  TEXT NOT NULL,
  day         DATE NOT NULL,              -- Asia/Kolkata calendar day
  cnt         INT NOT NULL,
  amount_sum  NUMERIC NOT NULL DEFAULT 0, -- purchase amount (purchase role) for that day
  PRIMARY KEY (tenant_id, environment, customer_id, event_type, day)
);
CREATE INDEX IF NOT EXISTS idx_cad_type_day ON public.customer_activity_daily (tenant_id, environment, event_type, day);
CREATE INDEX IF NOT EXISTS idx_cad_day ON public.customer_activity_daily (tenant_id, environment, day);

CREATE TABLE IF NOT EXISTS public.customer_metrics (
  tenant_id         UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment       TEXT NOT NULL,
  customer_id       UUID NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  orders            INT NOT NULL DEFAULT 0,
  revenue           NUMERIC NOT NULL DEFAULT 0,
  aov               NUMERIC,
  first_purchase_at DATE,
  last_purchase_at  DATE,
  r_score           SMALLINT,
  f_score           SMALLINT,
  m_score           SMALLINT,
  rfm_segment       TEXT NOT NULL DEFAULT 'No purchase',
  lifecycle_stage   TEXT NOT NULL DEFAULT 'Prospect',
  last_seen_at      DATE,
  active_days_30d   INT NOT NULL DEFAULT 0,
  engagement_score  SMALLINT NOT NULL DEFAULT 0,
  computed_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, environment, customer_id)
);
CREATE INDEX IF NOT EXISTS idx_cm_segment ON public.customer_metrics (tenant_id, environment, rfm_segment);

-- One row per job: how far the daily rollup has read.
CREATE TABLE IF NOT EXISTS public.audience_rollup_state (
  job         TEXT PRIMARY KEY,
  watermark   DATE,
  last_run_at TIMESTAMPTZ,
  last_rows   INT
);

ALTER TABLE public.audience_semantic_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_activity_daily ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_metrics ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audience_rollup_state ENABLE ROW LEVEL SECURITY;  -- no policy: service only

DROP POLICY IF EXISTS "audience_semantic_roles_read" ON public.audience_semantic_roles;
CREATE POLICY "audience_semantic_roles_read" ON public.audience_semantic_roles FOR SELECT
  USING (tenant_id IN (SELECT public.user_tenant_ids()));
DROP POLICY IF EXISTS "customer_activity_daily_read" ON public.customer_activity_daily;
CREATE POLICY "customer_activity_daily_read" ON public.customer_activity_daily FOR SELECT
  USING (tenant_id IN (SELECT public.user_tenant_ids()));
DROP POLICY IF EXISTS "customer_metrics_read" ON public.customer_metrics;
CREATE POLICY "customer_metrics_read" ON public.customer_metrics FOR SELECT
  USING (tenant_id IN (SELECT public.user_tenant_ids()));

REVOKE ALL ON public.audience_semantic_roles, public.customer_activity_daily, public.customer_metrics,
              public.audience_rollup_state FROM anon, authenticated;
GRANT SELECT ON public.audience_semantic_roles, public.customer_activity_daily, public.customer_metrics TO authenticated;

-- ---------------------------------------------------------------------------
-- Purchase roles: detect from event names (never overwrites a confirmed role)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.audience__detect_roles(p_tenant UUID, p_env TEXT)
RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r RECORD; n INT := 0; amt TEXT; cat TEXT;
BEGIN
  FOR r IN
    WITH names AS (
      SELECT e.event_type, count(*) AS c
      FROM public.events e
      WHERE e.tenant_id = p_tenant AND e.environment = p_env AND e.timestamp >= now() - interval '180 days'
      GROUP BY e.event_type
    ), scored AS (
      SELECT x.role, n.event_type, n.c,
             row_number() OVER (PARTITION BY x.role ORDER BY x.prio, n.c DESC) AS rn
      FROM names n
      JOIN (VALUES
        ('purchase', 1, '^(purchase|purchased|order|order[ _]?(placed|completed|created|confirmed)|checkout[ _]?(success|completed))$'),
        ('purchase', 2, '(purchase|order[ _]?(placed|completed|confirmed)|payment[ _]?success)'),
        ('add_to_cart', 1, '(add[ _]?to[ _]?cart|added[ _]?to[ _]?cart|cart[ _]?add)'),
        ('checkout_started', 1, '(checkout[ _]?(started|initiated|begin)|begin[ _]?checkout)'),
        ('product_viewed', 1, '(product[ _]?view(ed)?|view[ _]?(item|product))'),
        ('session_start', 1, '(session[ _]?start(ed)?|app[ _]?open(ed)?|page[ _]?view)'),
        ('refund', 1, '(refund(ed)?|order[ _]?refunded|return[ _]?completed)')
      ) AS x (role, prio, pat) ON lower(n.event_type) ~ x.pat
    )
    SELECT role, event_type FROM scored WHERE rn = 1
  LOOP
    amt := NULL; cat := NULL;
    IF r.role = 'purchase' THEN
      -- the most common numeric property among the usual names
      SELECT k INTO amt FROM (
        SELECT k, count(*) AS c FROM public.events e,
             unnest(ARRAY['revenue', 'total', 'amount', 'order_total', 'value', 'price', 'grand_total']) AS k
        WHERE e.tenant_id = p_tenant AND e.environment = p_env AND e.event_type = r.event_type
          AND e.timestamp >= now() - interval '180 days'
          AND public.audience_num(e.properties ->> k) IS NOT NULL
        GROUP BY k ORDER BY count(*) DESC LIMIT 1) z;
      SELECT k INTO cat FROM (
        SELECT k, count(*) AS c FROM public.events e, unnest(ARRAY['category', 'product_category', 'brand']) AS k
        WHERE e.tenant_id = p_tenant AND e.environment = p_env AND e.event_type = r.event_type
          AND e.timestamp >= now() - interval '180 days' AND COALESCE(e.properties ->> k, '') <> ''
        GROUP BY k ORDER BY count(*) DESC LIMIT 1) z;
    END IF;
    INSERT INTO public.audience_semantic_roles AS s (tenant_id, environment, role, event_type, amount_property, category_property)
    VALUES (p_tenant, p_env, r.role, r.event_type, amt, cat)
    ON CONFLICT (tenant_id, environment, role) DO UPDATE
      SET event_type = EXCLUDED.event_type, amount_property = EXCLUDED.amount_property,
          category_property = EXCLUDED.category_property, updated_at = now()
      WHERE NOT s.confirmed;
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;

-- Set (and confirm) a role by hand. customers.write in that workspace.
CREATE OR REPLACE FUNCTION public.audience_set_role(
  p_tenant_id UUID, p_environment TEXT, p_role TEXT, p_event_type TEXT,
  p_amount_property TEXT DEFAULT NULL, p_category_property TEXT DEFAULT NULL)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_environment IS NULL OR p_environment NOT IN ('production', 'staging', 'development') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid environment';
  END IF;
  IF p_tenant_id IS NULL OR NOT public.user_has_permission(p_tenant_id, 'customers.write') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'You need permission to edit customers in this workspace';
  END IF;
  INSERT INTO public.audience_semantic_roles (tenant_id, environment, role, event_type, amount_property, category_property, confirmed)
  VALUES (p_tenant_id, p_environment, p_role, p_event_type, NULLIF(p_amount_property, ''), NULLIF(p_category_property, ''), TRUE)
  ON CONFLICT (tenant_id, environment, role) DO UPDATE
    SET event_type = EXCLUDED.event_type, amount_property = EXCLUDED.amount_property,
        category_property = EXCLUDED.category_property, confirmed = TRUE, updated_at = now();
END $$;

-- ---------------------------------------------------------------------------
-- Daily rollup. Re-counts whole days from p_from (India time) for one workspace,
-- or for every workspace when p_tenant is NULL. Returns rows written.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.audience__rollup_days(p_from DATE, p_to DATE, p_tenant UUID DEFAULT NULL, p_env TEXT DEFAULT NULL)
RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t0 TIMESTAMPTZ := (p_from::timestamp AT TIME ZONE 'Asia/Kolkata');
        t1 TIMESTAMPTZ := ((p_to + 1)::timestamp AT TIME ZONE 'Asia/Kolkata');
        n INT;
BEGIN
  DELETE FROM public.customer_activity_daily d
  WHERE d.day BETWEEN p_from AND p_to
    AND (p_tenant IS NULL OR (d.tenant_id = p_tenant AND d.environment = p_env));

  INSERT INTO public.customer_activity_daily (tenant_id, environment, customer_id, event_type, day, cnt, amount_sum)
  SELECT e.tenant_id, e.environment, e.customer_id, e.event_type,
         (e.timestamp AT TIME ZONE 'Asia/Kolkata')::date,
         count(*),
         COALESCE(sum(public.audience_num(e.properties ->> r.amount_property)) FILTER (WHERE r.role IS NOT NULL), 0)
  FROM public.events e
  JOIN public.customers c ON c.id = e.customer_id           -- skip events of deleted profiles
  LEFT JOIN public.audience_semantic_roles r
    ON r.tenant_id = e.tenant_id AND r.environment = e.environment AND r.role = 'purchase'
   AND r.event_type = e.event_type AND r.amount_property IS NOT NULL
  WHERE e.customer_id IS NOT NULL AND e.timestamp >= t0 AND e.timestamp < t1
    AND (p_tenant IS NULL OR (e.tenant_id = p_tenant AND e.environment = p_env))
  GROUP BY 1, 2, 3, 4, 5;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- Cron entry point: from the watermark (minus 2 days for late events) up to at most
-- p_max_days days, so a first backfill is spread over several runs.
CREATE OR REPLACE FUNCTION public.audience_rollup_tick(p_max_days INT DEFAULT 31)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE wm DATE; d_from DATE; d_to DATE; today DATE := (now() AT TIME ZONE 'Asia/Kolkata')::date; n INT;
BEGIN
  -- one run at a time
  IF NOT pg_try_advisory_xact_lock(hashtext('audience_rollup_tick')) THEN
    RETURN jsonb_build_object('skipped', 'already running');
  END IF;
  SELECT watermark INTO wm FROM public.audience_rollup_state WHERE job = 'activity_daily';
  IF wm IS NULL THEN
    SELECT (min(e.timestamp) AT TIME ZONE 'Asia/Kolkata')::date INTO wm FROM public.events e WHERE e.customer_id IS NOT NULL;
    IF wm IS NULL THEN RETURN jsonb_build_object('rows', 0, 'note', 'no events yet'); END IF;
    d_from := wm;
  ELSE
    d_from := wm - 2;
  END IF;
  d_to := least(today, d_from + greatest(1, COALESCE(p_max_days, 31)) - 1);
  n := public.audience__rollup_days(d_from, d_to);
  INSERT INTO public.audience_rollup_state (job, watermark, last_run_at, last_rows)
  VALUES ('activity_daily', d_to, now(), n)
  ON CONFLICT (job) DO UPDATE SET watermark = EXCLUDED.watermark, last_run_at = EXCLUDED.last_run_at, last_rows = EXCLUDED.last_rows;
  RETURN jsonb_build_object('from', d_from, 'to', d_to, 'rows', n, 'caught_up', d_to = today);
END $$;

-- ---------------------------------------------------------------------------
-- Customer metrics for one workspace (from the daily rollup + purchase role).
-- Lifecycle (buyers): New = one order in the last 30 days; Active ≤ 90 days since the
-- last order; At risk 91–180; Lapsed 181–365; Churned > 365. Non-buyers: Prospect.
-- Engagement score 0–100 = active days in the last 30, capped at 15 days.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.audience__refresh_metrics(p_tenant UUID, p_env TEXT)
RETURNS INT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE today DATE := (now() AT TIME ZONE 'Asia/Kolkata')::date; buy TEXT; n INT;
BEGIN
  SELECT r.event_type INTO buy FROM public.audience_semantic_roles r
  WHERE r.tenant_id = p_tenant AND r.environment = p_env AND r.role = 'purchase';

  DELETE FROM public.customer_metrics m WHERE m.tenant_id = p_tenant AND m.environment = p_env;

  INSERT INTO public.customer_metrics (tenant_id, environment, customer_id, orders, revenue, aov, first_purchase_at,
    last_purchase_at, r_score, f_score, m_score, rfm_segment, lifecycle_stage, last_seen_at, active_days_30d,
    engagement_score, computed_at)
  WITH act AS (
    SELECT d.customer_id,
           max(d.day) AS last_seen,
           count(DISTINCT d.day) FILTER (WHERE d.day > today - 30) AS days30,
           COALESCE(sum(d.cnt) FILTER (WHERE d.event_type = buy), 0)::int AS orders,
           COALESCE(sum(d.amount_sum) FILTER (WHERE d.event_type = buy), 0) AS revenue,
           min(d.day) FILTER (WHERE d.event_type = buy) AS first_buy,
           max(d.day) FILTER (WHERE d.event_type = buy) AS last_buy,
           COALESCE(sum(d.cnt) FILTER (WHERE d.event_type = buy AND d.day > today - 30), 0) AS orders30
    FROM public.customer_activity_daily d
    WHERE d.tenant_id = p_tenant AND d.environment = p_env
    GROUP BY d.customer_id
  ), scored AS (
    SELECT a.*,
           CASE WHEN a.orders > 0 THEN ntile(5) OVER (PARTITION BY (a.orders > 0) ORDER BY a.last_buy, a.customer_id) END AS r,
           CASE WHEN a.orders > 0 THEN ntile(5) OVER (PARTITION BY (a.orders > 0) ORDER BY a.orders, a.customer_id) END AS f,
           CASE WHEN a.orders > 0 THEN ntile(5) OVER (PARTITION BY (a.orders > 0) ORDER BY a.revenue, a.customer_id) END AS m
    FROM act a
  )
  SELECT p_tenant, p_env, s.customer_id, s.orders, s.revenue,
         CASE WHEN s.orders > 0 THEN round(s.revenue / s.orders, 2) END,
         s.first_buy, s.last_buy, s.r, s.f, s.m,
         CASE
           WHEN s.orders = 0 THEN 'No purchase'
           WHEN s.r = 5 AND s.f >= 4 THEN 'Champions'
           WHEN s.r BETWEEN 3 AND 4 AND s.f >= 4 THEN 'Loyal'
           WHEN s.r <= 2 AND s.f = 5 THEN 'Can''t lose them'
           WHEN s.r <= 2 AND s.f BETWEEN 3 AND 4 THEN 'At risk'
           WHEN s.r = 1 AND s.f = 1 THEN 'Lost'
           WHEN s.r <= 2 AND s.f <= 2 THEN 'Hibernating'
           WHEN s.r = 3 AND s.f <= 2 THEN 'About to sleep'
           WHEN s.r = 3 AND s.f = 3 THEN 'Need attention'
           WHEN s.r = 5 AND s.f = 1 THEN 'New customers'
           WHEN s.r = 4 AND s.f = 1 THEN 'Promising'
           ELSE 'Potential loyalists'                       -- r 4–5, f 2–3
         END,
         CASE
           WHEN s.orders = 0 THEN 'Prospect'
           WHEN s.orders = 1 AND s.first_buy > today - 30 THEN 'New'
           WHEN today - s.last_buy <= 90 THEN 'Active'
           WHEN today - s.last_buy <= 180 THEN 'At risk'
           WHEN today - s.last_buy <= 365 THEN 'Lapsed'
           ELSE 'Churned'
         END,
         s.last_seen, s.days30, round(100.0 * least(s.days30, 15) / 15)::smallint, now()
  FROM scored s
  JOIN public.customers c ON c.id = s.customer_id AND c.tenant_id = p_tenant AND c.environment = p_env;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- Nightly: detect roles (unconfirmed only) and recompute metrics for every workspace with activity.
CREATE OR REPLACE FUNCTION public.audience_metrics_nightly()
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE w RECORD; done INT := 0; failed INT := 0;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('audience_metrics_nightly')) THEN
    RETURN jsonb_build_object('skipped', 'already running');
  END IF;
  FOR w IN SELECT DISTINCT d.tenant_id, d.environment FROM public.customer_activity_daily d LOOP
    BEGIN
      PERFORM public.audience__detect_roles(w.tenant_id, w.environment);
      PERFORM public.audience__refresh_metrics(w.tenant_id, w.environment);
      done := done + 1;
    EXCEPTION WHEN others THEN
      failed := failed + 1;   -- one bad workspace never blocks the rest
      RAISE WARNING 'audience metrics failed for %/%: %', w.tenant_id, w.environment, SQLERRM;
    END;
  END LOOP;
  RETURN jsonb_build_object('workspaces', done, 'failed', failed);
END $$;

-- On demand from the app ("Recalculate now"): customers.write. Re-counts the last 2 days for this
-- workspace first so fresh purchases show.
CREATE OR REPLACE FUNCTION public.audience_metrics_refresh(p_tenant_id UUID, p_environment TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE today DATE := (now() AT TIME ZONE 'Asia/Kolkata')::date; roles INT; n INT;
BEGIN
  IF p_environment IS NULL OR p_environment NOT IN ('production', 'staging', 'development') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid environment';
  END IF;
  IF p_tenant_id IS NULL OR NOT public.user_has_permission(p_tenant_id, 'customers.write') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'You need permission to edit customers in this workspace';
  END IF;
  roles := public.audience__detect_roles(p_tenant_id, p_environment);
  PERFORM public.audience__rollup_days(today - 2, today, p_tenant_id, p_environment);
  n := public.audience__refresh_metrics(p_tenant_id, p_environment);
  RETURN jsonb_build_object('customers', n, 'roles', roles);
END $$;

-- ---------------------------------------------------------------------------
-- Audience fields: the 140 list plus the metrics. (Replaces 140's function.)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.audience_fields()
RETURNS TABLE (key TEXT, dtype TEXT, expr TEXT, calculated BOOLEAN)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT col.column_name::text,
         CASE
           WHEN col.data_type IN ('text', 'character varying', 'character') THEN 'text'
           WHEN col.data_type IN ('integer', 'bigint', 'smallint', 'numeric', 'real', 'double precision') THEN 'number'
           WHEN col.data_type = 'boolean' THEN 'boolean'
           WHEN col.data_type = 'date' THEN 'date'
           WHEN col.data_type LIKE 'timestamp%' THEN 'timestamp'
           WHEN col.data_type = 'uuid' THEN 'uuid'
         END,
         'c.' || quote_ident(col.column_name),
         FALSE
  FROM information_schema.columns col
  WHERE col.table_schema = 'public' AND col.table_name = 'customers'
    AND col.column_name NOT IN ('tenant_id', 'environment', 'deleted_at')
    AND (col.data_type IN ('text', 'character varying', 'character', 'integer', 'bigint', 'smallint', 'numeric',
                           'real', 'double precision', 'boolean', 'date', 'uuid')
         OR col.data_type LIKE 'timestamp%')
  UNION ALL
  SELECT v.key, v.dtype, v.expr, TRUE FROM (VALUES
    ('events_7d_count', 'number',
     '(SELECT count(*) FROM public.events e WHERE e.tenant_id = $1 AND e.environment = $2 AND e.customer_id = c.id AND e.timestamp >= now() - interval ''7 days'')'),
    ('last_event_at', 'timestamp',
     '(SELECT max(e.timestamp) FROM public.events e WHERE e.tenant_id = $1 AND e.environment = $2 AND e.customer_id = c.id)'),
    ('last_event_name', 'text',
     '(SELECT e.event_type FROM public.events e WHERE e.tenant_id = $1 AND e.environment = $2 AND e.customer_id = c.id ORDER BY e.timestamp DESC LIMIT 1)'),
    ('event_names', 'text',
     '(SELECT string_agg(DISTINCT e.event_type, '', '') FROM public.events e WHERE e.tenant_id = $1 AND e.environment = $2 AND e.customer_id = c.id)'),
    ('is_email_reachable', 'boolean', '(c.email IS NOT NULL AND position(''@'' in c.email) > 0)'),
    ('is_sms_reachable', 'boolean', '(length(regexp_replace(COALESCE(c.mobile, ''''), ''\D'', '''', ''g'')) >= 7)'),
    ('is_push_subscribed', 'boolean',
     'EXISTS (SELECT 1 FROM public.web_push_subscribers w WHERE w.tenant_id = $1 AND w.environment = $2 AND w.customer_id = c.id AND w.subscription_status = ''active'' AND COALESCE(w.permission_status, ''granted'') = ''granted'')'),
    ('deliveries_received_7d_count', 'number',
     '(SELECT count(*) FROM public.engagement_log g WHERE g.customer_id = c.id AND g.tenant_id = $1 AND g.environment = $2 AND g.timestamp >= now() - interval ''7 days'')'),
    ('deliveries_received_30d_count', 'number',
     '(SELECT count(*) FROM public.engagement_log g WHERE g.customer_id = c.id AND g.tenant_id = $1 AND g.environment = $2 AND g.timestamp >= now() - interval ''30 days'')'),
    ('email_opened_7d', 'boolean',
     'EXISTS (SELECT 1 FROM public.engagement_log g WHERE g.customer_id = c.id AND g.tenant_id = $1 AND g.environment = $2 AND g.event = ''opened'' AND g.timestamp >= now() - interval ''7 days'')'),
    ('email_clicked_7d', 'boolean',
     'EXISTS (SELECT 1 FROM public.engagement_log g WHERE g.customer_id = c.id AND g.tenant_id = $1 AND g.environment = $2 AND g.event = ''clicked'' AND g.timestamp >= now() - interval ''7 days'')'),
    ('last_delivery_at', 'timestamp',
     '(SELECT max(g.timestamp) FROM public.engagement_log g WHERE g.customer_id = c.id AND g.tenant_id = $1 AND g.environment = $2)'),
    ('last_delivery_channel', 'text',
     '(SELECT g.channel FROM public.engagement_log g WHERE g.customer_id = c.id AND g.tenant_id = $1 AND g.environment = $2 ORDER BY g.timestamp DESC LIMIT 1)'),
    ('last_delivery_status', 'text',
     '(SELECT g.event FROM public.engagement_log g WHERE g.customer_id = c.id AND g.tenant_id = $1 AND g.environment = $2 ORDER BY g.timestamp DESC LIMIT 1)'),
    ('last_delivery_code', 'text',
     '(SELECT COALESCE(g.metadata->>''delivery_code'', g.metadata->>''code'') FROM public.engagement_log g WHERE g.customer_id = c.id AND g.tenant_id = $1 AND g.environment = $2 ORDER BY g.timestamp DESC LIMIT 1)'),
    ('delivery_code', 'text',
     '(SELECT string_agg(DISTINCT COALESCE(g.metadata->>''delivery_code'', g.metadata->>''code''), '', '') FROM public.engagement_log g WHERE g.customer_id = c.id AND g.tenant_id = $1 AND g.environment = $2)'),
    ('received_delivery_codes', 'text',
     '(SELECT string_agg(DISTINCT COALESCE(g.metadata->>''delivery_code'', g.metadata->>''code''), '', '') FROM public.engagement_log g WHERE g.customer_id = c.id AND g.tenant_id = $1 AND g.environment = $2)')
,
    -- metrics (customer_metrics, sql/141). Profiles without a row count as no purchase / Prospect.
    ('orders_count', 'number',
     'COALESCE((SELECT m.orders FROM public.customer_metrics m WHERE m.tenant_id = $1 AND m.environment = $2 AND m.customer_id = c.id), 0)'),
    ('revenue_total', 'number',
     'COALESCE((SELECT m.revenue FROM public.customer_metrics m WHERE m.tenant_id = $1 AND m.environment = $2 AND m.customer_id = c.id), 0)'),
    ('average_order_value', 'number',
     '(SELECT m.aov FROM public.customer_metrics m WHERE m.tenant_id = $1 AND m.environment = $2 AND m.customer_id = c.id)'),
    ('first_purchase_at', 'date',
     '(SELECT m.first_purchase_at FROM public.customer_metrics m WHERE m.tenant_id = $1 AND m.environment = $2 AND m.customer_id = c.id)'),
    ('last_purchase_at', 'date',
     '(SELECT m.last_purchase_at FROM public.customer_metrics m WHERE m.tenant_id = $1 AND m.environment = $2 AND m.customer_id = c.id)'),
    ('days_since_last_purchase', 'number',
     '((now() AT TIME ZONE ''Asia/Kolkata'')::date - (SELECT m.last_purchase_at FROM public.customer_metrics m WHERE m.tenant_id = $1 AND m.environment = $2 AND m.customer_id = c.id))'),
    ('rfm_recency_score', 'number',
     '(SELECT m.r_score FROM public.customer_metrics m WHERE m.tenant_id = $1 AND m.environment = $2 AND m.customer_id = c.id)'),
    ('rfm_frequency_score', 'number',
     '(SELECT m.f_score FROM public.customer_metrics m WHERE m.tenant_id = $1 AND m.environment = $2 AND m.customer_id = c.id)'),
    ('rfm_monetary_score', 'number',
     '(SELECT m.m_score FROM public.customer_metrics m WHERE m.tenant_id = $1 AND m.environment = $2 AND m.customer_id = c.id)'),
    ('rfm_segment', 'text',
     'COALESCE((SELECT m.rfm_segment FROM public.customer_metrics m WHERE m.tenant_id = $1 AND m.environment = $2 AND m.customer_id = c.id), ''No purchase'')'),
    ('lifecycle_stage', 'text',
     'COALESCE((SELECT m.lifecycle_stage FROM public.customer_metrics m WHERE m.tenant_id = $1 AND m.environment = $2 AND m.customer_id = c.id), ''Prospect'')'),
    ('last_seen_at', 'date',
     '(SELECT m.last_seen_at FROM public.customer_metrics m WHERE m.tenant_id = $1 AND m.environment = $2 AND m.customer_id = c.id)'),
    ('active_days_30d', 'number',
     'COALESCE((SELECT m.active_days_30d FROM public.customer_metrics m WHERE m.tenant_id = $1 AND m.environment = $2 AND m.customer_id = c.id), 0)'),
    ('engagement_score', 'number',
     'COALESCE((SELECT m.engagement_score FROM public.customer_metrics m WHERE m.tenant_id = $1 AND m.environment = $2 AND m.customer_id = c.id), 0)')
  ) AS v (key, dtype, expr);
$$;

-- ---------------------------------------------------------------------------
-- Grants. Writers are internal or service-only; the two app RPCs check permissions.
-- ---------------------------------------------------------------------------
DO $g$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.audience__detect_roles(uuid, text)',
    'public.audience__rollup_days(date, date, uuid, text)',
    'public.audience__refresh_metrics(uuid, text)',
    'public.audience_rollup_tick(integer)',
    'public.audience_metrics_nightly()',
    'public.audience_fields()'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM authenticated', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'public.audience_set_role(uuid, text, text, text, text, text)',
    'public.audience_metrics_refresh(uuid, text)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
  GRANT EXECUTE ON FUNCTION public.audience_rollup_tick(integer) TO service_role;
  GRANT EXECUTE ON FUNCTION public.audience_metrics_nightly() TO service_role;
END
$g$;

-- ---------------------------------------------------------------------------
-- Cron: rollup every 10 minutes, metrics nightly at 02:40 IST (21:10 UTC).
-- ---------------------------------------------------------------------------
DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE NOTICE 'pg_cron not installed: schedule public.audience_rollup_tick() (every 10 min) and public.audience_metrics_nightly() (daily) yourself.';
    RETURN;
  END IF;
  PERFORM cron.unschedule(jobname) FROM cron.job WHERE jobname IN ('marbee_audience_rollup', 'marbee_audience_metrics');
  PERFORM cron.schedule('marbee_audience_rollup', '*/10 * * * *', $job$SELECT public.audience_rollup_tick();$job$);
  PERFORM cron.schedule('marbee_audience_metrics', '10 21 * * *', $job$SELECT public.audience_metrics_nightly();$job$);
END
$do$;

-- =============================================================================
-- Rollback (run by hand; not part of the apply chain). Re-run 140 afterwards to restore
-- its audience_fields() without the metric fields.
-- -----------------------------------------------------------------------------
-- DO $$ BEGIN
--   IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
--     PERFORM cron.unschedule(jobname) FROM cron.job WHERE jobname IN ('marbee_audience_rollup', 'marbee_audience_metrics');
--   END IF;
-- END $$;
-- DROP FUNCTION IF EXISTS public.audience_metrics_refresh(uuid, text);
-- DROP FUNCTION IF EXISTS public.audience_metrics_nightly();
-- DROP FUNCTION IF EXISTS public.audience__refresh_metrics(uuid, text);
-- DROP FUNCTION IF EXISTS public.audience_rollup_tick(integer);
-- DROP FUNCTION IF EXISTS public.audience__rollup_days(date, date, uuid, text);
-- DROP FUNCTION IF EXISTS public.audience_set_role(uuid, text, text, text, text, text);
-- DROP FUNCTION IF EXISTS public.audience__detect_roles(uuid, text);
-- DROP TABLE IF EXISTS public.customer_metrics;
-- DROP TABLE IF EXISTS public.customer_activity_daily;
-- DROP TABLE IF EXISTS public.audience_semantic_roles;
-- DROP TABLE IF EXISTS public.audience_rollup_state;
-- (then paste audience_fields() from 140_audience_engine_core.sql)
-- =============================================================================
