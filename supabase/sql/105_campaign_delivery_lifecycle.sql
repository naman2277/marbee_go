-- =============================================================================
-- MARBEE — 105 · Campaign delivery lifecycle (D-030)
-- Run after 101 (campaign send gate). Works with or without the v2 scale layer (52–59).
-- Re-runnable.
--
-- A campaign workflow run that reaches a Web Push Send step no longer sends. It PREPARES a delivery:
--   preparing   — one customer_delivery_log row per person, status 'pending' ("Pending confirmation")
--   suppressing — rows that fail a rule become 'excluded' with a reason and the rule
--   ready       — waits for a person with journeys.publish to press Send now
--   sending     — send_campaign_delivery queued it in the push outbox (key 'cdlv:<delivery id>')
--   sent        — nothing left to queue or in flight
--   cancelled   — cancelled while ready
-- Per-person rows end 'sent' (reason "Sent") or 'failed' (reason = why), driven by the outbox (trigger below).
-- Spec: docs/cpo/specs/2026-12-03-delivery-lifecycle.md
-- =============================================================================

-- ---- 1. deliveries: one row per (run, Send step) -------------------------------
ALTER TABLE public.deliveries
  ADD COLUMN IF NOT EXISTS kind              TEXT,
  ADD COLUMN IF NOT EXISTS run_id            UUID,
  ADD COLUMN IF NOT EXISTS job_id            UUID,
  ADD COLUMN IF NOT EXISTS node_id           TEXT,
  ADD COLUMN IF NOT EXISTS delivery_key      TEXT,        -- '<data_jobs.id>:<node id>' (campaign_approvals key)
  ADD COLUMN IF NOT EXISTS name              TEXT,
  ADD COLUMN IF NOT EXISTS content           JSONB,       -- what is sent (title, body, icon_url, image_url, click_url)
  ADD COLUMN IF NOT EXISTS content_snapshot  JSONB,       -- approvalSnapshot(graph, node, 'content') at preparation
  ADD COLUMN IF NOT EXISTS ready_at          TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS confirmed_by      UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS confirmed_by_name TEXT,
  ADD COLUMN IF NOT EXISTS confirmed_at      TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancelled_by_name TEXT,
  ADD COLUMN IF NOT EXISTS cancelled_at      TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS error             TEXT,
  ADD COLUMN IF NOT EXISTS provider_id       UUID REFERENCES public.channel_providers(id) ON DELETE SET NULL;  -- Web Push channel picked on the Send step

CREATE UNIQUE INDEX IF NOT EXISTS uq_deliveries_run_node ON public.deliveries (run_id, node_id) WHERE run_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_deliveries_campaign_created ON public.deliveries (campaign_id, created_at DESC) WHERE kind = 'campaign';
CREATE INDEX IF NOT EXISTS idx_deliveries_sending ON public.deliveries (status) WHERE kind = 'campaign' AND status = 'sending';

-- Members read deliveries; only the server writes them (nothing in the app writes this table).
REVOKE INSERT, UPDATE, DELETE ON public.deliveries FROM anon, authenticated;
GRANT SELECT ON public.deliveries TO authenticated;
GRANT ALL ON public.deliveries TO service_role;

-- ---- 2. customer_delivery_log: reason, rule, updated_at; delivery rows are server-only ----
ALTER TABLE public.customer_delivery_log
  ADD COLUMN IF NOT EXISTS reason     TEXT,
  ADD COLUMN IF NOT EXISTS rule       TEXT,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_cdl_delivery_status ON public.customer_delivery_log (delivery_id, status) WHERE delivery_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_cdl_delivery_customer ON public.customer_delivery_log (delivery_id, customer_id) WHERE delivery_id IS NOT NULL;

-- Members may write the log (the older browser journey runner inserts rows without a delivery), so RLS
-- alone cannot protect campaign deliveries. Rows that belong to a delivery can only be written by the
-- server: current_user is 'authenticated'/'anon' for direct API writes and the owner inside SECURITY
-- DEFINER functions, 'service_role' for the workers.
CREATE OR REPLACE FUNCTION public.protect_delivery_log_rows()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    IF (TG_OP IN ('UPDATE', 'DELETE') AND OLD.delivery_id IS NOT NULL)
       OR (TG_OP IN ('INSERT', 'UPDATE') AND NEW.delivery_id IS NOT NULL) THEN
      RAISE EXCEPTION 'Delivery records are written by the server only' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_delivery_log_rows ON public.customer_delivery_log;
CREATE TRIGGER trg_protect_delivery_log_rows
  BEFORE INSERT OR UPDATE OR DELETE ON public.customer_delivery_log
  FOR EACH ROW EXECUTE FUNCTION public.protect_delivery_log_rows();

-- ---- 3. Preparation (pipeline-run-worker, service_role only) --------------------

DROP FUNCTION IF EXISTS public.campaign_delivery_begin(UUID, TEXT, UUID, UUID, TEXT, TEXT, JSONB, JSONB, JSONB);  -- earlier draft of 105

-- Creates the delivery for (run, step), or restarts an unfinished preparation of it (a retried step).
-- A delivery already ready/sending/sent/cancelled is returned as is: a retry never prepares or sends twice.
CREATE OR REPLACE FUNCTION public.campaign_delivery_begin(
  p_tenant_id        UUID,
  p_environment      TEXT,
  p_run_id           UUID,
  p_job_id           UUID,
  p_node_id          TEXT,
  p_name             TEXT,
  p_content          JSONB,
  p_content_snapshot JSONB,
  p_stats            JSONB DEFAULT '{}',
  p_provider_id      UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_campaign UUID;
  v_d        RECORD;
BEGIN
  IF p_tenant_id IS NULL OR p_run_id IS NULL OR p_job_id IS NULL OR coalesce(p_node_id, '') = '' THEN
    RAISE EXCEPTION 'tenant, run, job and node are required' USING ERRCODE = 'check_violation';
  END IF;
  SELECT campaign_id INTO v_campaign FROM public.data_jobs WHERE id = p_job_id AND tenant_id = p_tenant_id;
  IF v_campaign IS NULL THEN
    RAISE EXCEPTION 'This workflow is not part of a campaign' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.data_job_runs WHERE id = p_run_id AND job_id = p_job_id AND tenant_id = p_tenant_id) THEN
    RAISE EXCEPTION 'run does not belong to this workflow' USING ERRCODE = 'check_violation';
  END IF;

  IF p_provider_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.channel_providers
    WHERE id = p_provider_id AND tenant_id = p_tenant_id AND environment = p_environment AND channel = 'web_push') THEN
    RAISE EXCEPTION 'That Web Push channel is not part of this workspace' USING ERRCODE = 'check_violation';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('campaign_delivery:' || p_run_id::text || ':' || p_node_id, 0));
  SELECT id, status INTO v_d FROM public.deliveries WHERE run_id = p_run_id AND node_id = p_node_id FOR UPDATE;

  IF FOUND THEN
    -- 'failed' = an earlier attempt of this step could not finish preparing: start again.
    IF v_d.status NOT IN ('preparing', 'suppressing', 'failed') THEN
      RETURN jsonb_build_object('id', v_d.id, 'status', v_d.status, 'existing', TRUE);
    END IF;
    DELETE FROM public.customer_delivery_log WHERE delivery_id = v_d.id;
    UPDATE public.deliveries
    SET status = 'preparing', name = left(p_name, 200), content = p_content, content_snapshot = p_content_snapshot,
        stats = coalesce(p_stats, '{}'), provider_id = p_provider_id, started_at = NOW(), completed_at = NULL, error = NULL
    WHERE id = v_d.id;
    RETURN jsonb_build_object('id', v_d.id, 'status', 'preparing', 'restarted', TRUE);
  END IF;

  INSERT INTO public.deliveries
    (tenant_id, environment, campaign_id, journey_id, channel, provider, status, stats, kind, run_id, job_id, node_id,
     delivery_key, name, content, content_snapshot, provider_id, started_at)
  VALUES
    (p_tenant_id, p_environment, v_campaign, v_campaign, 'web_push', 'firebase', 'preparing', coalesce(p_stats, '{}'),
     'campaign', p_run_id, p_job_id, p_node_id, p_job_id::text || ':' || p_node_id, left(p_name, 200), p_content,
     p_content_snapshot, p_provider_id, NOW())
  RETURNING id INTO v_d;
  RETURN jsonb_build_object('id', v_d.id, 'status', 'preparing');
END;
$$;

-- Inserts one 'pending' row per customer (≤ 10,000 per call; the worker sends distinct ids).
CREATE OR REPLACE FUNCTION public.campaign_delivery_add_recipients(p_delivery_id UUID, p_customer_ids UUID[])
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_d RECORD;
  n   INTEGER;
BEGIN
  IF cardinality(coalesce(p_customer_ids, '{}')) > 10000 THEN
    RAISE EXCEPTION 'at most 10,000 recipients per call' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO v_d FROM public.deliveries WHERE id = p_delivery_id AND kind = 'campaign';
  IF NOT FOUND OR v_d.status <> 'preparing' THEN
    RAISE EXCEPTION 'delivery is not being prepared' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO public.customer_delivery_log
    (tenant_id, environment, customer_id, delivery_id, journey_id, campaign_id, channel, provider, status, reason, updated_at)
  SELECT v_d.tenant_id, v_d.environment, c, v_d.id, v_d.journey_id, v_d.campaign_id, 'web_push', 'firebase',
         'pending', 'Waiting for Send now', NOW()
  FROM (SELECT DISTINCT unnest(p_customer_ids) AS c) x
  WHERE c IS NOT NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;

-- preparing → suppressing (so the dashboard shows the step while rules are applied).
CREATE OR REPLACE FUNCTION public.campaign_delivery_mark_suppressing(p_delivery_id UUID)
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  UPDATE public.deliveries SET status = 'suppressing'
  WHERE id = p_delivery_id AND kind = 'campaign' AND status = 'preparing';
$$;

-- Applies the suppression rules (same rules the push outbox enforces), then marks the delivery ready.
-- Order: exclusion list → customer deleted/merged/missing → no active Web Push subscription.
CREATE OR REPLACE FUNCTION public.campaign_delivery_suppress(p_delivery_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_d        RECORD;
  v_today    DATE := CURRENT_DATE;
  n_targeted INTEGER;
  n_excluded INTEGER;
BEGIN
  SELECT * INTO v_d FROM public.deliveries WHERE id = p_delivery_id AND kind = 'campaign' FOR UPDATE;
  IF NOT FOUND OR v_d.status NOT IN ('preparing', 'suppressing') THEN
    RAISE EXCEPTION 'delivery is not being prepared' USING ERRCODE = 'check_violation';
  END IF;

  -- 1. Exclusion list (Web Push or all channels, active today). The rule shows the exclusion's own reason.
  UPDATE public.customer_delivery_log l
  SET status = 'excluded', reason = 'On exclusion list', rule = left(coalesce(nullif(btrim(e.reason), ''), 'Exclusion list'), 200), updated_at = NOW()
  FROM (
    SELECT DISTINCT ON (x.customer_id) x.customer_id, x.reason
    FROM public.exclusions x
    WHERE x.tenant_id = v_d.tenant_id
      AND (x.channel IS NULL OR x.channel = 'web_push')
      AND x.start_date <= v_today AND (x.end_date IS NULL OR x.end_date >= v_today)
    ORDER BY x.customer_id, x.created_at DESC
  ) e
  WHERE l.delivery_id = v_d.id AND l.status = 'pending' AND l.customer_id = e.customer_id;

  -- 2. Customer deleted, merged into another profile, or not a customer of this workspace.
  UPDATE public.customer_delivery_log l
  SET status = 'excluded', reason = 'Customer deleted, merged or missing', rule = 'Customer profile', updated_at = NOW()
  WHERE l.delivery_id = v_d.id AND l.status = 'pending'
    AND NOT EXISTS (
      SELECT 1 FROM public.customers c
      WHERE c.id = l.customer_id AND c.tenant_id = v_d.tenant_id AND c.deleted_at IS NULL AND c.status <> 'merged');

  -- 3. No active, granted browser subscription (linked directly or through an ecid / anonymous id).
  UPDATE public.customer_delivery_log l
  SET status = 'excluded', reason = 'No active Web Push subscription', rule = 'Channel reachability', updated_at = NOW()
  WHERE l.delivery_id = v_d.id AND l.status = 'pending'
    AND NOT EXISTS (
      SELECT 1 FROM public.web_push_subscribers s
      WHERE s.tenant_id = v_d.tenant_id AND s.environment = v_d.environment AND s.customer_id = l.customer_id
        AND s.subscription_status = 'active' AND coalesce(s.permission_status, 'granted') = 'granted')
    AND NOT EXISTS (
      SELECT 1 FROM public.customer_identities ci
      JOIN public.web_push_subscribers s
        ON s.tenant_id = ci.tenant_id AND s.environment = ci.environment AND s.ecid IS NOT NULL
       AND (ci.ecid = s.ecid OR ci.anonymous_id = s.ecid)
      WHERE ci.tenant_id = v_d.tenant_id AND ci.environment = v_d.environment AND ci.customer_id = l.customer_id
        AND s.subscription_status = 'active' AND coalesce(s.permission_status, 'granted') = 'granted');

  SELECT count(*), count(*) FILTER (WHERE status = 'excluded') INTO n_targeted, n_excluded
  FROM public.customer_delivery_log WHERE delivery_id = v_d.id;

  UPDATE public.deliveries
  SET status = 'ready', ready_at = NOW(),
      stats = coalesce(stats, '{}') || jsonb_build_object('targeted', n_targeted, 'excluded', n_excluded, 'targetable', n_targeted - n_excluded)
  WHERE id = v_d.id;

  RETURN jsonb_build_object('targeted', n_targeted, 'excluded', n_excluded, 'targetable', n_targeted - n_excluded);
END;
$$;

-- A preparation that cannot finish (e.g. the audience is too large): recorded on the delivery.
CREATE OR REPLACE FUNCTION public.campaign_delivery_fail(p_delivery_id UUID, p_error TEXT)
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  UPDATE public.deliveries SET status = 'failed', error = left(p_error, 500), completed_at = NOW()
  WHERE id = p_delivery_id AND kind = 'campaign' AND status IN ('preparing', 'suppressing');
$$;

DO $$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.campaign_delivery_begin(UUID, TEXT, UUID, UUID, TEXT, TEXT, JSONB, JSONB, JSONB, UUID)',
    'public.campaign_delivery_add_recipients(UUID, UUID[])',
    'public.campaign_delivery_mark_suppressing(UUID)',
    'public.campaign_delivery_suppress(UUID)',
    'public.campaign_delivery_fail(UUID, TEXT)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    BEGIN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon, authenticated', f);
    EXCEPTION WHEN undefined_object THEN NULL;
    END;
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $$;

-- ---- 4. Dispatch: queue pending people in the push outbox -----------------------
-- Called by Send now (first 5,000) and by the cron tick (the rest). Serialised per delivery by the row lock.
CREATE OR REPLACE FUNCTION public.campaign_delivery_dispatch(p_delivery_id UUID, p_max INTEGER DEFAULT 5000)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_d      RECORD;
  v_key    TEXT;
  v_ids    UUID[];
  v_result JSONB := '{}';
  v_today  DATE := CURRENT_DATE;
  v_capped INTEGER := 0;
BEGIN
  SELECT * INTO v_d FROM public.deliveries WHERE id = p_delivery_id AND kind = 'campaign' FOR UPDATE;
  IF NOT FOUND OR v_d.status <> 'sending' THEN
    RETURN jsonb_build_object('skipped', TRUE);
  END IF;
  v_key := 'cdlv:' || v_d.id::text;

  SELECT array_agg(customer_id) INTO v_ids FROM (
    SELECT customer_id FROM public.customer_delivery_log
    WHERE delivery_id = v_d.id AND status = 'pending'
    ORDER BY customer_id
    LIMIT greatest(least(coalesce(p_max, 5000), 50000), 1)
  ) x;

  IF v_ids IS NOT NULL THEN
    IF NOT public.tenant_is_active(v_d.tenant_id) THEN
      RETURN jsonb_build_object('held', 'workspace suspended');   -- picked up again by the tick once active
    END IF;
    v_result := public.enqueue_web_push_internal(
      v_d.tenant_id, v_d.environment, v_ids, '{}'::UUID[], v_d.content, v_key,
      v_d.campaign_id, v_d.delivery_key, v_d.name, v_d.provider_id);   -- NULL = the environment default channel
    v_capped := coalesce((v_result->>'capped')::int, 0);

    -- Queued (at least one device of theirs is in the outbox under this delivery's key).
    UPDATE public.customer_delivery_log l
    SET status = 'sending', reason = 'Queued', updated_at = NOW()
    WHERE l.delivery_id = v_d.id AND l.status = 'pending' AND l.customer_id = ANY (v_ids)
      AND EXISTS (SELECT 1 FROM public.web_push_outbox o
                  WHERE o.tenant_id = v_d.tenant_id AND o.environment = v_d.environment
                    AND o.idempotency_key = v_key AND o.customer_id = l.customer_id);

    -- Not queued: say why.
    UPDATE public.customer_delivery_log l
    SET status = 'failed', updated_at = NOW(),
        reason = CASE
          WHEN EXISTS (SELECT 1 FROM public.exclusions e
                       WHERE e.tenant_id = v_d.tenant_id AND e.customer_id = l.customer_id
                         AND (e.channel IS NULL OR e.channel = 'web_push')
                         AND e.start_date <= v_today AND (e.end_date IS NULL OR e.end_date >= v_today))
            THEN 'Excluded before sending'
          WHEN NOT EXISTS (SELECT 1 FROM public.web_push_subscribers s
                           WHERE s.tenant_id = v_d.tenant_id AND s.environment = v_d.environment
                             AND s.customer_id = l.customer_id AND s.subscription_status = 'active')
           AND NOT EXISTS (SELECT 1 FROM public.customer_identities ci
                           JOIN public.web_push_subscribers s
                             ON s.tenant_id = ci.tenant_id AND s.environment = ci.environment AND s.ecid IS NOT NULL
                            AND (ci.ecid = s.ecid OR ci.anonymous_id = s.ecid)
                           WHERE ci.tenant_id = v_d.tenant_id AND ci.environment = v_d.environment
                             AND ci.customer_id = l.customer_id AND s.subscription_status = 'active')
            THEN 'No active Web Push device at send time'
          WHEN v_capped > 0 THEN 'Daily Web Push limit reached'
          ELSE 'Device already received this delivery'
        END,
        rule = 'Send time check'
    WHERE l.delivery_id = v_d.id AND l.status = 'pending' AND l.customer_id = ANY (v_ids);
  END IF;

  -- Finished: nobody left to queue and nothing in flight.
  IF NOT EXISTS (SELECT 1 FROM public.customer_delivery_log WHERE delivery_id = v_d.id AND status = 'pending')
     AND NOT EXISTS (SELECT 1 FROM public.web_push_outbox o
                     WHERE o.tenant_id = v_d.tenant_id AND o.environment = v_d.environment
                       AND o.idempotency_key = v_key AND o.status IN ('queued', 'sending')) THEN
    UPDATE public.deliveries SET status = 'sent', completed_at = NOW() WHERE id = v_d.id;
  END IF;

  RETURN v_result || jsonb_build_object('customers', coalesce(cardinality(v_ids), 0));
END;
$$;
REVOKE ALL ON FUNCTION public.campaign_delivery_dispatch(UUID, INTEGER) FROM PUBLIC;
DO $$ BEGIN EXECUTE 'REVOKE ALL ON FUNCTION public.campaign_delivery_dispatch(UUID, INTEGER) FROM anon, authenticated';
EXCEPTION WHEN undefined_object THEN NULL; END $$;
GRANT EXECUTE ON FUNCTION public.campaign_delivery_dispatch(UUID, INTEGER) TO service_role;

-- Cron, every minute: queue the rest of sending deliveries and close the finished ones.
CREATE OR REPLACE FUNCTION public.campaign_delivery_tick()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  r RECORD;
  n INTEGER := 0;
BEGIN
  FOR r IN SELECT id FROM public.deliveries WHERE kind = 'campaign' AND status = 'sending' ORDER BY confirmed_at LIMIT 20 LOOP
    BEGIN
      PERFORM public.campaign_delivery_dispatch(r.id, 20000);
      n := n + 1;
    EXCEPTION WHEN others THEN
      RAISE WARNING 'campaign delivery % dispatch failed: %', r.id, SQLERRM;   -- retried next minute
    END;
  END LOOP;
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION public.campaign_delivery_tick() FROM PUBLIC;
DO $$ BEGIN EXECUTE 'REVOKE ALL ON FUNCTION public.campaign_delivery_tick() FROM anon, authenticated';
EXCEPTION WHEN undefined_object THEN NULL; END $$;
GRANT EXECUTE ON FUNCTION public.campaign_delivery_tick() TO service_role;

DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE NOTICE 'pg_cron not installed — schedule public.campaign_delivery_tick() every minute yourself.';
    RETURN;
  END IF;
  PERFORM cron.unschedule(jobname) FROM cron.job WHERE jobname = 'marbee_campaign_delivery_tick';
  PERFORM cron.schedule('marbee_campaign_delivery_tick', '* * * * *', $job$SELECT public.campaign_delivery_tick();$job$);
END
$do$;

-- ---- 5. Outbox results → the person's row ----------------------------------------
CREATE OR REPLACE FUNCTION public.campaign_delivery_outbox_result()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_id  UUID;
  v_err TEXT := coalesce(NEW.last_error, '');
BEGIN
  BEGIN
    v_id := substr(NEW.idempotency_key, 6, 36)::uuid;
  EXCEPTION WHEN others THEN
    RETURN NEW;
  END;
  IF NEW.customer_id IS NULL THEN RETURN NEW; END IF;

  IF NEW.status = 'delivered' THEN
    UPDATE public.customer_delivery_log
    SET status = 'sent', reason = 'Sent', rule = NULL, error_code = NULL, message_id = NEW.message_id::text, updated_at = NOW()
    WHERE delivery_id = v_id AND customer_id = NEW.customer_id AND status <> 'sent';
  ELSE
    -- Another device of the same person may already have it: then they stay 'sent'.
    UPDATE public.customer_delivery_log
    SET status = 'failed', message_id = NEW.message_id::text, error_code = left(nullif(v_err, ''), 200), updated_at = NOW(),
        rule = 'Push service',
        reason = CASE
          WHEN v_err ILIKE '%no longer active%' THEN 'Browser unsubscribed before sending'
          WHEN v_err ILIKE '%customer excluded%' THEN 'Excluded before sending'
          WHEN v_err ~* '(invalid|unregistered|not.?found|expired|410|404|token)' THEN 'Browser subscription expired'
          WHEN v_err = '' THEN 'Push service did not accept it'
          ELSE left('Push service error: ' || v_err, 200)
        END
    WHERE delivery_id = v_id AND customer_id = NEW.customer_id AND status <> 'sent';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_campaign_delivery_outbox_result ON public.web_push_outbox;
CREATE TRIGGER trg_campaign_delivery_outbox_result
  AFTER UPDATE OF status ON public.web_push_outbox
  FOR EACH ROW
  WHEN (NEW.idempotency_key LIKE 'cdlv:%' AND NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('delivered', 'failed', 'skipped'))
  EXECUTE FUNCTION public.campaign_delivery_outbox_result();

-- ---- 6. Send now / Cancel (app, needs journeys.publish) ---------------------------
CREATE OR REPLACE FUNCTION public.send_campaign_delivery(p_delivery_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_d       RECORD;
  v_journey RECORD;
  v_name    TEXT;
  v_n       INTEGER;
  v_first   JSONB;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sign in to send' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO v_d FROM public.deliveries WHERE id = p_delivery_id AND kind = 'campaign' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Delivery not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF NOT public.user_has_permission(v_d.tenant_id, 'journeys.publish') THEN
    RAISE EXCEPTION 'You do not have permission to send in this workspace' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT public.tenant_is_active(v_d.tenant_id) THEN
    RAISE EXCEPTION 'This workspace is suspended' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_d.status <> 'ready' THEN
    RAISE EXCEPTION 'This delivery is % and cannot be sent', replace(v_d.status, '_', ' ') USING ERRCODE = 'check_violation';
  END IF;

  SELECT id, status, ends_at, settings INTO v_journey FROM public.journeys WHERE id = v_d.campaign_id AND tenant_id = v_d.tenant_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Campaign not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_journey.status IN ('archived', 'paused') OR (v_journey.settings->'campaign'->>'cancelled_at') IS NOT NULL THEN
    RAISE EXCEPTION 'This campaign is % and cannot send', CASE WHEN v_journey.status IN ('archived', 'paused') THEN v_journey.status ELSE 'cancelled' END
      USING ERRCODE = 'check_violation';
  END IF;
  IF v_journey.ends_at IS NOT NULL AND v_journey.ends_at < NOW() THEN
    RAISE EXCEPTION 'The campaign has ended. Extend the end date first.' USING ERRCODE = 'check_violation';
  END IF;

  IF EXISTS (SELECT 1 FROM public.campaign_approvals
             WHERE journey_id = v_d.campaign_id AND delivery_key = v_d.delivery_key AND status = 'rejected') THEN
    RAISE EXCEPTION 'The content of this delivery was rejected' USING ERRCODE = 'check_violation';
  END IF;
  IF v_d.content_snapshot IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.campaign_approvals
    WHERE journey_id = v_d.campaign_id AND delivery_key = v_d.delivery_key AND kind = 'content'
      AND status = 'approved' AND snapshot = v_d.content_snapshot) THEN
    RAISE EXCEPTION 'Approve the content of this delivery first (or approve it again: it changed after approval)'
      USING ERRCODE = 'check_violation';
  END IF;

  -- The channel picked on the step must still exist and be enabled (otherwise the push would fail or fall back).
  IF v_d.provider_id IS NULL AND (v_d.stats ? 'channel_name') THEN
    RAISE EXCEPTION 'The Web Push channel "%" was deleted. Pick another channel on the step and run the workflow again.', v_d.stats->>'channel_name'
      USING ERRCODE = 'check_violation';
  END IF;
  IF v_d.provider_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.channel_providers WHERE id = v_d.provider_id AND tenant_id = v_d.tenant_id AND status = 'active') THEN
    RAISE EXCEPTION 'The Web Push channel "%" is disabled. Enable it in Channels first.', coalesce(v_d.stats->>'channel_name', 'Web Push')
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT count(*) INTO v_n FROM public.customer_delivery_log WHERE delivery_id = v_d.id AND status = 'pending';
  SELECT left(coalesce(nullif(btrim(u.raw_user_meta_data->>'full_name'), ''), u.email), 120)
  INTO v_name FROM auth.users u WHERE u.id = auth.uid();

  UPDATE public.deliveries
  SET status = 'sending', confirmed_by = auth.uid(), confirmed_by_name = v_name, confirmed_at = NOW()
  WHERE id = v_d.id;
  UPDATE public.journeys SET status = 'published', updated_at = NOW()
  WHERE id = v_d.campaign_id AND status NOT IN ('published', 'archived', 'paused');

  INSERT INTO public.audit_logs (tenant_id, environment, user_id, action, resource_type, resource_id, metadata)
  VALUES (v_d.tenant_id, v_d.environment, auth.uid(), 'send', 'journey', v_d.campaign_id,
          jsonb_build_object('summary', format('Sent delivery "%s" to %s people', coalesce(v_d.name, 'Web Push'), v_n),
                             'delivery_id', v_d.id, 'targetable', v_n));

  v_first := public.campaign_delivery_dispatch(v_d.id, 5000);
  RETURN jsonb_build_object('status', 'sending', 'targetable', v_n, 'queued_now', v_first);
END;
$$;
REVOKE ALL ON FUNCTION public.send_campaign_delivery(UUID) FROM PUBLIC;
DO $$ BEGIN EXECUTE 'REVOKE ALL ON FUNCTION public.send_campaign_delivery(UUID) FROM anon';
EXCEPTION WHEN undefined_object THEN NULL; END $$;
GRANT EXECUTE ON FUNCTION public.send_campaign_delivery(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.cancel_campaign_delivery(p_delivery_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_d    RECORD;
  v_name TEXT;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sign in first' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO v_d FROM public.deliveries WHERE id = p_delivery_id AND kind = 'campaign' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Delivery not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF NOT public.user_has_permission(v_d.tenant_id, 'journeys.publish') THEN
    RAISE EXCEPTION 'You do not have permission to cancel sends in this workspace' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_d.status <> 'ready' THEN
    RAISE EXCEPTION 'Only a delivery that is ready to send can be cancelled' USING ERRCODE = 'check_violation';
  END IF;
  SELECT left(coalesce(nullif(btrim(u.raw_user_meta_data->>'full_name'), ''), u.email), 120)
  INTO v_name FROM auth.users u WHERE u.id = auth.uid();

  UPDATE public.customer_delivery_log SET status = 'cancelled', reason = 'Delivery cancelled', updated_at = NOW()
  WHERE delivery_id = v_d.id AND status = 'pending';
  UPDATE public.deliveries SET status = 'cancelled', cancelled_by_name = v_name, cancelled_at = NOW(), completed_at = NOW()
  WHERE id = v_d.id;
  INSERT INTO public.audit_logs (tenant_id, environment, user_id, action, resource_type, resource_id, metadata)
  VALUES (v_d.tenant_id, v_d.environment, auth.uid(), 'cancel', 'journey', v_d.campaign_id,
          jsonb_build_object('summary', format('Cancelled delivery "%s"', coalesce(v_d.name, 'Web Push')), 'delivery_id', v_d.id));
  RETURN jsonb_build_object('status', 'cancelled');
END;
$$;
REVOKE ALL ON FUNCTION public.cancel_campaign_delivery(UUID) FROM PUBLIC;
DO $$ BEGIN EXECUTE 'REVOKE ALL ON FUNCTION public.cancel_campaign_delivery(UUID) FROM anon';
EXCEPTION WHEN undefined_object THEN NULL; END $$;
GRANT EXECUTE ON FUNCTION public.cancel_campaign_delivery(UUID) TO authenticated;

-- ---- 7. Reads (SECURITY INVOKER: normal tenant RLS applies) ------------------------
CREATE OR REPLACE FUNCTION public.campaign_delivery_counts(p_delivery_ids UUID[])
RETURNS TABLE (delivery_id UUID, status TEXT, reason TEXT, rule TEXT, n BIGINT)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  SELECT l.delivery_id, l.status,
         CASE WHEN l.status IN ('excluded', 'failed') THEN l.reason END,
         CASE WHEN l.status = 'excluded' THEN l.rule END,
         count(*)
  FROM public.customer_delivery_log l
  WHERE l.delivery_id = ANY (p_delivery_ids[1:200])
  GROUP BY 1, 2, 3, 4;
$$;

-- p_view: 'targetable' (everything not excluded) | 'excluded'. Customer columns come from the customers row.
CREATE OR REPLACE FUNCTION public.campaign_delivery_recipients(
  p_delivery_id UUID,
  p_view        TEXT DEFAULT 'targetable',
  p_status      TEXT DEFAULT NULL,
  p_reason      TEXT DEFAULT NULL,
  p_search      TEXT DEFAULT NULL,
  p_limit       INTEGER DEFAULT 50,
  p_offset      INTEGER DEFAULT 0
)
RETURNS TABLE (
  log_id UUID, customer_id UUID, status TEXT, reason TEXT, rule TEXT, message_id TEXT,
  updated_at TIMESTAMPTZ, customer JSONB, total BIGINT
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  SELECT l.id, l.customer_id, l.status, l.reason, l.rule, l.message_id, coalesce(l.updated_at, l."timestamp"),
         CASE WHEN c.id IS NULL THEN NULL
              ELSE to_jsonb(c) - 'tenant_id' - 'environment' - 'deleted_at' - 'location' END,
         count(*) OVER ()
  FROM public.customer_delivery_log l
  LEFT JOIN public.customers c ON c.id = l.customer_id AND c.tenant_id = l.tenant_id
  WHERE l.delivery_id = p_delivery_id
    AND CASE WHEN p_view = 'excluded' THEN l.status = 'excluded' ELSE l.status <> 'excluded' END
    AND (p_status IS NULL OR l.status = p_status)
    AND (p_reason IS NULL OR l.reason = p_reason)
    AND (coalesce(btrim(p_search), '') = ''
         OR l.customer_id::text = btrim(p_search)
         OR c.email ILIKE '%' || btrim(p_search) || '%'
         OR c.mobile ILIKE '%' || btrim(p_search) || '%'
         OR (coalesce(c.first_name, '') || ' ' || coalesce(c.last_name, '')) ILIKE '%' || btrim(p_search) || '%')
  ORDER BY l.customer_id
  LIMIT greatest(least(coalesce(p_limit, 50), 200), 1)
  OFFSET greatest(coalesce(p_offset, 0), 0);
$$;

REVOKE ALL ON FUNCTION public.campaign_delivery_counts(UUID[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.campaign_delivery_recipients(UUID, TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.campaign_delivery_counts(UUID[]) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.campaign_delivery_recipients(UUID, TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER) TO authenticated, service_role;

-- ---- 8. Run now / Schedule run: a run only prepares now, so no approvals are needed to start one ----
-- Replaces the 101 version (which required content + targeting approval). Content approval is checked at Send now.
CREATE OR REPLACE FUNCTION public.start_campaign_send(
  p_job_id  UUID,
  p_send_at TIMESTAMPTZ DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_job      RECORD;
  v_journey  RECORD;
  v_ver      RECORD;
  v_later    BOOLEAN := p_send_at IS NOT NULL AND p_send_at > NOW() + INTERVAL '1 minute';
  v_run_id   UUID;
  v_status   TEXT;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sign in to run' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT id, tenant_id, environment, campaign_id, workflow_json INTO v_job FROM public.data_jobs WHERE id = p_job_id;
  IF NOT FOUND OR v_job.campaign_id IS NULL THEN
    RAISE EXCEPTION 'Only a campaign workflow can be run from a campaign' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT public.user_has_permission(v_job.tenant_id, 'journeys.publish') THEN
    RAISE EXCEPTION 'You do not have permission to run campaigns in this workspace' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT public.tenant_is_active(v_job.tenant_id) THEN
    RAISE EXCEPTION 'This workspace is suspended' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT id, status, ends_at, settings INTO v_journey
  FROM public.journeys WHERE id = v_job.campaign_id AND tenant_id = v_job.tenant_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Campaign not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_journey.status IN ('archived', 'paused') OR (v_journey.settings->'campaign'->>'cancelled_at') IS NOT NULL THEN
    RAISE EXCEPTION 'This campaign is % and cannot run', CASE WHEN v_journey.status IN ('archived', 'paused') THEN v_journey.status ELSE 'cancelled' END
      USING ERRCODE = 'check_violation';
  END IF;
  IF p_send_at IS NOT NULL AND (p_send_at < NOW() - INTERVAL '5 minutes' OR p_send_at > NOW() + INTERVAL '90 days') THEN
    RAISE EXCEPTION 'Pick a time within the next 90 days' USING ERRCODE = 'check_violation';
  END IF;
  IF v_journey.ends_at IS NOT NULL AND v_journey.ends_at < coalesce(p_send_at, NOW()) THEN
    RAISE EXCEPTION 'The campaign ends before that time. Extend the end date first.' USING ERRCODE = 'check_violation';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('campaign_send:' || p_job_id::text, 0));
  IF EXISTS (
    SELECT 1 FROM public.data_job_runs
    WHERE job_id = p_job_id AND send_authorization IS NOT NULL AND status IN ('queued', 'running', 'waiting', 'scheduled')
  ) THEN
    RAISE EXCEPTION 'A run of this workflow is already queued or scheduled' USING ERRCODE = 'unique_violation';
  END IF;

  SELECT id, version_number, snapshot INTO v_ver FROM public.data_job_versions
  WHERE job_id = p_job_id ORDER BY version_number DESC LIMIT 1;
  IF NOT FOUND OR (v_ver.snapshot->'graph') IS DISTINCT FROM v_job.workflow_json THEN
    PERFORM public.publish_data_job_version(p_job_id, 'Published for a campaign run');
    SELECT id, version_number, snapshot INTO v_ver FROM public.data_job_versions
    WHERE job_id = p_job_id ORDER BY version_number DESC LIMIT 1;
  END IF;

  v_status := CASE WHEN v_later THEN 'scheduled' ELSE 'queued' END;
  INSERT INTO public.data_job_runs
    (job_id, tenant_id, environment, version_id, version_number, status, trigger_source, run_mode,
     triggered_by, scheduled_for, send_authorization, records_processed, records_failed)
  VALUES
    (p_job_id, v_job.tenant_id, v_job.environment, v_ver.id, v_ver.version_number, v_status, 'manual', 'full',
     auth.uid(), CASE WHEN v_later THEN p_send_at END,
     jsonb_build_object('kind', CASE WHEN v_later THEN 'scheduled_run' ELSE 'run_now' END, 'by', auth.uid(), 'at', NOW()),
     0, 0)
  RETURNING id INTO v_run_id;

  RETURN jsonb_build_object('run_id', v_run_id, 'status', v_status, 'scheduled_for', CASE WHEN v_later THEN p_send_at END);
END;
$$;
REVOKE ALL ON FUNCTION public.start_campaign_send(UUID, TIMESTAMPTZ) FROM PUBLIC;
DO $$ BEGIN EXECUTE 'REVOKE ALL ON FUNCTION public.start_campaign_send(UUID, TIMESTAMPTZ) FROM anon';
EXCEPTION WHEN undefined_object THEN NULL; END $$;
GRANT EXECUTE ON FUNCTION public.start_campaign_send(UUID, TIMESTAMPTZ) TO authenticated;

-- ---- Verify ---------------------------------------------------------------------
-- select column_name from information_schema.columns where table_name = 'deliveries' and column_name in ('kind','run_id','content_snapshot');  -- 3 rows
-- select tgname from pg_trigger where tgname in ('trg_protect_delivery_log_rows', 'trg_campaign_delivery_outbox_result');            -- 2+ rows
-- select jobname from cron.job where jobname = 'marbee_campaign_delivery_tick';                                                      -- 1 row
-- select has_table_privilege('authenticated', 'public.deliveries', 'UPDATE');                                                        -- false
