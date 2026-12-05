-- =============================================================================
-- MARBEE — 110 · Campaign delivery recipients: only known customers of the workspace
-- Run after 105. Re-runnable. Replaces one function; no data changes.
--
-- campaign_delivery_add_recipients inserted every id it was given. One id that is not a customer
-- (a device id, a customer deleted since the audience was read) failed the whole delivery on the
-- customer_delivery_log → customers foreign key. Now ids that are not customers of the delivery's
-- workspace are skipped (also stops a wrong id from ever pointing at another workspace's customer).
-- Returns the number of recipients added, as before.
-- Rollback: re-run the campaign_delivery_add_recipients block of sql/105.
-- =============================================================================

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
  SELECT v_d.tenant_id, v_d.environment, cu.id, v_d.id, v_d.journey_id, v_d.campaign_id, 'web_push', 'firebase',
         'pending', 'Waiting for Send now', NOW()
  FROM (SELECT DISTINCT unnest(p_customer_ids) AS c) x
  JOIN public.customers cu ON cu.id = x.c AND cu.tenant_id = v_d.tenant_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;

-- Check (one row): the function now joins customers.
SELECT position('JOIN public.customers' IN pg_get_functiondef('public.campaign_delivery_add_recipients(uuid, uuid[])'::regprocedure)) > 0
  AS only_known_customers;
