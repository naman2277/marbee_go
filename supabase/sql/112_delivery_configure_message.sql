-- =============================================================================
-- MARBEE — 112 · Configure the message of a prepared delivery (D-034)
-- Run after 105 (and 101). Re-runnable. Adds one function; no data changes.
--
-- "Configure message" on a delivery that is Ready edits, in one transaction:
--   1. the Send step in its workflow (data_jobs.workflow_json) — so the next run sends the same message;
--   2. the prepared delivery's content and content snapshot — so Send now sends exactly what was configured;
--   3. resets the content (and targeting) approval of that step — the new message must be approved again.
-- Snapshot rule: the new snapshot is the old one with the same fields patched into node.config, which is
-- what the app computes from the patched workflow when someone approves (campaign-approval-snapshot.ts).
--
-- Security: SECURITY DEFINER; caller needs journeys.write in the delivery's workspace; tenant comes from the
-- delivery row, never from the caller. Only http(s) links; no {{personalisation}} (push has none yet).
-- Rollback: DROP FUNCTION public.update_campaign_delivery_content(UUID, JSONB);
-- =============================================================================

CREATE OR REPLACE FUNCTION public.update_campaign_delivery_content(p_delivery_id UUID, p_content JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_d      RECORD;
  v_job    RECORD;
  v_title  TEXT := btrim(coalesce(p_content->>'title', ''));
  v_body   TEXT := btrim(coalesce(p_content->>'body', ''));
  v_url    TEXT := btrim(coalesce(p_content->>'click_url', ''));
  v_icon   TEXT := btrim(coalesce(p_content->>'icon_url', ''));
  v_image  TEXT := btrim(coalesce(p_content->>'image_url', ''));
  v_patch  JSONB;
  v_new    JSONB;
  v_idx    INTEGER;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sign in first' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_content IS NULL OR jsonb_typeof(p_content) <> 'object' THEN
    RAISE EXCEPTION 'content is required' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO v_d FROM public.deliveries WHERE id = p_delivery_id AND kind = 'campaign' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Delivery not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF NOT public.user_has_permission(v_d.tenant_id, 'journeys.write') THEN
    RAISE EXCEPTION 'You do not have permission to edit campaigns in this workspace' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_d.status <> 'ready' THEN
    RAISE EXCEPTION 'Only a delivery that is ready to send can be changed (this one is %)', v_d.status USING ERRCODE = 'check_violation';
  END IF;

  -- Validation (same rules as the Send step in the worker).
  IF v_title = '' THEN RAISE EXCEPTION 'The push needs a title' USING ERRCODE = 'check_violation'; END IF;
  IF length(v_title) > 200 OR length(v_body) > 1000 THEN
    RAISE EXCEPTION 'Title is limited to 200 characters and body to 1,000' USING ERRCODE = 'check_violation';
  END IF;
  IF (v_url <> '' AND v_url !~* '^https?://') OR (v_icon <> '' AND v_icon !~* '^https?://') OR (v_image <> '' AND v_image !~* '^https?://') THEN
    RAISE EXCEPTION 'Links and images must start with http:// or https://' USING ERRCODE = 'check_violation';
  END IF;
  IF length(v_url) > 2000 OR length(v_icon) > 2000 OR length(v_image) > 2000 THEN
    RAISE EXCEPTION 'Links are limited to 2,000 characters' USING ERRCODE = 'check_violation';
  END IF;
  IF position('{{' IN v_title || v_body || v_url || v_icon || v_image) > 0 THEN
    RAISE EXCEPTION 'Personalisation like {{first_name}} is not supported in push yet' USING ERRCODE = 'check_violation';
  END IF;

  -- 1. The Send step in its workflow (canvas format: nodes[].data.config; older format: steps[].config).
  SELECT id, workflow_json INTO v_job FROM public.data_jobs
  WHERE id = v_d.job_id AND tenant_id = v_d.tenant_id AND campaign_id = v_d.campaign_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The workflow of this delivery no longer exists' USING ERRCODE = 'check_violation';
  END IF;
  v_patch := jsonb_build_object('title', v_title, 'body', v_body, 'url', v_url, 'icon', v_icon, 'image', v_image);

  SELECT (e.ord - 1)::int INTO v_idx
  FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_job.workflow_json->'nodes') = 'array' THEN v_job.workflow_json->'nodes' ELSE '[]' END)
       WITH ORDINALITY e(n, ord)
  WHERE e.n->>'id' = v_d.node_id LIMIT 1;
  IF v_idx IS NOT NULL THEN
    UPDATE public.data_jobs
    SET workflow_json = jsonb_set(workflow_json, ARRAY['nodes', v_idx::text, 'data', 'config'],
          coalesce(workflow_json->'nodes'->v_idx->'data'->'config', '{}') || v_patch, TRUE),
        updated_at = NOW()
    WHERE id = v_job.id;
  ELSE
    SELECT (e.ord - 1)::int INTO v_idx
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_job.workflow_json->'steps') = 'array' THEN v_job.workflow_json->'steps' ELSE '[]' END)
         WITH ORDINALITY e(n, ord)
    WHERE e.n->>'id' = v_d.node_id LIMIT 1;
    IF v_idx IS NULL THEN
      RAISE EXCEPTION 'This Send step is no longer in its workflow. Run the workflow again.' USING ERRCODE = 'check_violation';
    END IF;
    UPDATE public.data_jobs
    SET workflow_json = jsonb_set(workflow_json, ARRAY['steps', v_idx::text, 'config'],
          coalesce(workflow_json->'steps'->v_idx->'config', '{}') || v_patch, TRUE),
        updated_at = NOW()
    WHERE id = v_job.id;
  END IF;

  -- 2. The prepared delivery: what Send now sends, and the snapshot an approval must match.
  v_new := jsonb_strip_nulls(jsonb_build_object(
    'title', v_title, 'body', v_body,
    'click_url', nullif(v_url, ''), 'icon_url', nullif(v_icon, ''), 'image_url', nullif(v_image, '')));
  UPDATE public.deliveries
  SET content = v_new,
      content_snapshot = CASE WHEN content_snapshot IS NULL THEN NULL
                              ELSE jsonb_set(content_snapshot, '{node,config}', coalesce(content_snapshot->'node'->'config', '{}') || v_patch, TRUE) END
  WHERE id = v_d.id;

  -- 3. The old approval no longer covers this message.
  DELETE FROM public.campaign_approvals WHERE journey_id = v_d.campaign_id AND delivery_key = v_d.delivery_key;

  INSERT INTO public.audit_logs (tenant_id, environment, user_id, action, resource_type, resource_id, metadata)
  VALUES (v_d.tenant_id, v_d.environment, auth.uid(), 'update', 'journey', v_d.campaign_id,
          jsonb_build_object('summary', format('Changed the message of delivery "%s"; it needs approval again', coalesce(v_d.name, 'Web Push')),
                             'delivery_id', v_d.id, 'job_id', v_d.job_id, 'node_id', v_d.node_id));
  RETURN jsonb_build_object('status', 'ready', 'content', v_new, 'approval', 'pending');
END;
$$;
REVOKE ALL ON FUNCTION public.update_campaign_delivery_content(UUID, JSONB) FROM PUBLIC;
DO $$ BEGIN EXECUTE 'REVOKE ALL ON FUNCTION public.update_campaign_delivery_content(UUID, JSONB) FROM anon';
EXCEPTION WHEN undefined_object THEN NULL; END $$;
GRANT EXECUTE ON FUNCTION public.update_campaign_delivery_content(UUID, JSONB) TO authenticated;

-- Check (one row): the function exists.
SELECT to_regprocedure('public.update_campaign_delivery_content(uuid, jsonb)') IS NOT NULL AS has_configure_message;
