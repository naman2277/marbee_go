-- =============================================================================
-- 118 · Delete a campaign delivery that never sent (D-038)
--
-- A member who may send (journeys.publish) can delete a delivery that is Ready to send, Cancelled or Failed:
-- nobody received it, so there is no send history to keep. Sending / Sent deliveries cannot be deleted (their
-- people rows are the send record, and opens / clicks point at them). Preparing / Suppressing cannot either:
-- the worker is still writing them.
--
-- Deletes the delivery's people rows (customer_delivery_log, which would otherwise be left with delivery_id NULL
-- by the ON DELETE SET NULL key) and the delivery, and writes an audit_logs row.
-- The approval of the Send step (keyed by delivery_key) is kept: it belongs to the step, not to this delivery.
--
-- Run after 105–117. Idempotent.
-- Rollback: DROP FUNCTION IF EXISTS public.delete_campaign_delivery(UUID);
-- =============================================================================

CREATE OR REPLACE FUNCTION public.delete_campaign_delivery(p_delivery_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_d    RECORD;
  v_rows INTEGER;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sign in first' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO v_d FROM public.deliveries WHERE id = p_delivery_id AND kind = 'campaign' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Delivery not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF NOT public.user_has_permission(v_d.tenant_id, 'journeys.publish') THEN
    RAISE EXCEPTION 'You do not have permission to delete deliveries in this workspace' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_d.status NOT IN ('ready', 'cancelled', 'failed') THEN
    RAISE EXCEPTION 'Only a delivery that was never sent can be deleted (it is %)', v_d.status USING ERRCODE = 'check_violation';
  END IF;

  DELETE FROM public.customer_delivery_log WHERE delivery_id = v_d.id AND tenant_id = v_d.tenant_id;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  DELETE FROM public.deliveries WHERE id = v_d.id;

  INSERT INTO public.audit_logs (tenant_id, environment, user_id, action, resource_type, resource_id, metadata)
  VALUES (v_d.tenant_id, v_d.environment, auth.uid(), 'delete', 'journey', v_d.campaign_id,
          jsonb_build_object('summary', format('Deleted delivery "%s" (%s, %s people)', coalesce(v_d.name, 'Web Push'), v_d.status, v_rows),
                             'delivery_id', v_d.id, 'run_id', v_d.run_id));
  RETURN jsonb_build_object('deleted', TRUE, 'people', v_rows);
END;
$$;
REVOKE ALL ON FUNCTION public.delete_campaign_delivery(UUID) FROM PUBLIC;
DO $$ BEGIN EXECUTE 'REVOKE ALL ON FUNCTION public.delete_campaign_delivery(UUID) FROM anon';
EXCEPTION WHEN undefined_object THEN NULL; END $$;
GRANT EXECUTE ON FUNCTION public.delete_campaign_delivery(UUID) TO authenticated;
