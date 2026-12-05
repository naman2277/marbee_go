-- =============================================================================
-- MARBEE — 113 · Configure a campaign's Web Push step completely, from the campaign (D-034)
-- Run after 105 and 112. Re-runnable. Adds one function; no data changes.
--
-- "Configure message" on a campaign delivery opens the same Push editor as the workflow builder (name, channel,
-- template, title, body, link, icon, image). Saving calls configure_campaign_send_step, which in one transaction:
--   1. writes the step's name and config into its workflow (data_jobs.workflow_json) — every later run uses it;
--   2. if the delivery is Ready (prepared, not sent): updates what it will send — content, channel, template —
--      and its content snapshot, so an approval of the new step matches it;
--   3. resets the step's approvals: the new message must be approved again before Send now.
-- A delivery that is already sent (or cancelled / failed) is history: only the step changes, for the next run.
--
-- Security: SECURITY DEFINER; needs journeys.write in the workflow's workspace; tenant comes from the data_jobs row.
-- The workflow must belong to a campaign; the channel must be a Web Push channel of the same workspace + environment;
-- only http(s) links; no {{personalisation}}. Unknown config keys are ignored.
-- Rollback: DROP FUNCTION public.configure_campaign_send_step(UUID, TEXT, TEXT, JSONB, UUID);
-- =============================================================================

CREATE OR REPLACE FUNCTION public.configure_campaign_send_step(
  p_job_id      UUID,
  p_node_id     TEXT,
  p_label       TEXT,
  p_config      JSONB,
  p_delivery_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_job      RECORD;
  v_d        RECORD;
  v_c        JSONB := coalesce(p_config, '{}');
  v_title    TEXT := btrim(coalesce(p_config->>'title', ''));
  v_body     TEXT := btrim(coalesce(p_config->>'body', ''));
  v_url      TEXT := btrim(coalesce(p_config->>'url', ''));
  v_icon     TEXT := btrim(coalesce(p_config->>'icon', ''));
  v_image    TEXT := btrim(coalesce(p_config->>'image', ''));
  v_prov     TEXT := btrim(coalesce(p_config->>'provider_id', ''));
  v_tpl      TEXT := btrim(coalesce(p_config->>'content_template_id', ''));
  v_label    TEXT := left(btrim(coalesce(p_label, '')), 120);
  v_ch_name  TEXT := '';
  v_ch_status TEXT := '';
  v_patch    JSONB;
  v_idx      INTEGER;
  v_fmt      TEXT;
  v_newcfg   JSONB;
  v_updated  BOOLEAN := FALSE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sign in first' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF jsonb_typeof(v_c) <> 'object' THEN
    RAISE EXCEPTION 'config must be an object' USING ERRCODE = 'check_violation';
  END IF;
  SELECT id, tenant_id, environment, campaign_id, workflow_json INTO v_job FROM public.data_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND OR v_job.campaign_id IS NULL THEN
    RAISE EXCEPTION 'Only a campaign workflow can be configured here' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT public.user_has_permission(v_job.tenant_id, 'journeys.write') THEN
    RAISE EXCEPTION 'You do not have permission to edit campaigns in this workspace' USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Validation (same rules as the Send step in the worker).
  IF v_title = '' THEN RAISE EXCEPTION 'The push needs a title' USING ERRCODE = 'check_violation'; END IF;
  IF length(v_title) > 200 OR length(v_body) > 1000 THEN
    RAISE EXCEPTION 'Title is limited to 200 characters and body to 1,000' USING ERRCODE = 'check_violation';
  END IF;
  IF (v_url <> '' AND v_url !~* '^https?://\S') OR (v_icon <> '' AND v_icon !~* '^https?://\S') OR (v_image <> '' AND v_image !~* '^https?://\S') THEN
    RAISE EXCEPTION 'Links and images must start with http:// or https://' USING ERRCODE = 'check_violation';
  END IF;
  IF length(v_url) > 2000 OR length(v_icon) > 2000 OR length(v_image) > 2000 THEN
    RAISE EXCEPTION 'Links are limited to 2,000 characters' USING ERRCODE = 'check_violation';
  END IF;
  IF position('{{' IN v_title || v_body || v_url || v_icon || v_image) > 0 THEN
    RAISE EXCEPTION 'Personalisation like {{first_name}} is not supported in push yet' USING ERRCODE = 'check_violation';
  END IF;
  IF v_prov <> '' THEN
    IF v_prov !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'The Web Push channel is not valid. Pick it again.' USING ERRCODE = 'check_violation';
    END IF;
    SELECT name, status INTO v_ch_name, v_ch_status FROM public.channel_providers
    WHERE id = v_prov::uuid AND tenant_id = v_job.tenant_id AND environment = v_job.environment AND channel = 'web_push';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'That Web Push channel does not exist in this workspace' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF v_tpl <> '' AND v_tpl !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'The template is not valid. Pick it again.' USING ERRCODE = 'check_violation';
  END IF;

  -- Only the Web Push step's own keys are written.
  v_patch := jsonb_build_object(
    'provider', 'web',
    'provider_id', v_prov,
    'provider_name', CASE WHEN v_prov = '' THEN '' ELSE coalesce(v_ch_name, '') END,
    'content_template_id', v_tpl,
    'template_name', CASE WHEN v_tpl = '' THEN '' ELSE left(btrim(coalesce(p_config->>'template_name', '')), 200) END,
    'title', v_title, 'body', v_body, 'url', v_url, 'icon', v_icon, 'image', v_image);

  -- 1. The step in its workflow (canvas format: nodes[].data; older format: steps[]).
  SELECT (e.ord - 1)::int INTO v_idx
  FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_job.workflow_json->'nodes') = 'array' THEN v_job.workflow_json->'nodes' ELSE '[]' END)
       WITH ORDINALITY e(n, ord)
  WHERE e.n->>'id' = p_node_id LIMIT 1;
  IF v_idx IS NOT NULL THEN
    v_fmt := 'nodes';
    IF coalesce(v_job.workflow_json->'nodes'->v_idx->'data'->>'stepType', v_job.workflow_json->'nodes'->v_idx->>'type') <> 'action_push' THEN
      RAISE EXCEPTION 'That step is not a Web Push step' USING ERRCODE = 'check_violation';
    END IF;
    v_newcfg := coalesce(v_job.workflow_json->'nodes'->v_idx->'data'->'config', '{}') || v_patch;
    UPDATE public.data_jobs
    SET workflow_json = jsonb_set(
          jsonb_set(workflow_json, ARRAY['nodes', v_idx::text, 'data', 'config'], v_newcfg, TRUE),
          ARRAY['nodes', v_idx::text, 'data', 'label'],
          to_jsonb(CASE WHEN v_label = '' THEN coalesce(workflow_json->'nodes'->v_idx->'data'->>'label', 'Web Push') ELSE v_label END), TRUE),
        updated_at = NOW()
    WHERE id = v_job.id;
  ELSE
    SELECT (e.ord - 1)::int INTO v_idx
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_job.workflow_json->'steps') = 'array' THEN v_job.workflow_json->'steps' ELSE '[]' END)
         WITH ORDINALITY e(n, ord)
    WHERE e.n->>'id' = p_node_id LIMIT 1;
    IF v_idx IS NULL THEN
      RAISE EXCEPTION 'This Send step is no longer in its workflow' USING ERRCODE = 'check_violation';
    END IF;
    IF v_job.workflow_json->'steps'->v_idx->>'type' <> 'action_push' THEN
      RAISE EXCEPTION 'That step is not a Web Push step' USING ERRCODE = 'check_violation';
    END IF;
    v_fmt := 'steps';
    v_newcfg := coalesce(v_job.workflow_json->'steps'->v_idx->'config', '{}') || v_patch;
    UPDATE public.data_jobs
    SET workflow_json = jsonb_set(
          jsonb_set(workflow_json, ARRAY['steps', v_idx::text, 'config'], v_newcfg, TRUE),
          ARRAY['steps', v_idx::text, 'label'],
          to_jsonb(CASE WHEN v_label = '' THEN coalesce(workflow_json->'steps'->v_idx->>'label', 'Web Push') ELSE v_label END), TRUE),
        updated_at = NOW()
    WHERE id = v_job.id;
  END IF;

  -- 2. A Ready delivery of this step sends the new message, through the new channel.
  IF p_delivery_id IS NOT NULL THEN
    SELECT * INTO v_d FROM public.deliveries
    WHERE id = p_delivery_id AND kind = 'campaign' AND job_id = v_job.id AND node_id = p_node_id AND tenant_id = v_job.tenant_id
    FOR UPDATE;
    IF FOUND AND v_d.status = 'ready' THEN
      IF v_prov <> '' AND v_ch_status IS DISTINCT FROM 'active' THEN
        RAISE EXCEPTION 'The Web Push channel "%" is disabled. Enable it in Channels or pick another.', v_ch_name USING ERRCODE = 'check_violation';
      END IF;
      UPDATE public.deliveries
      SET content = jsonb_strip_nulls(jsonb_build_object(
            'title', v_title, 'body', v_body,
            'click_url', nullif(v_url, ''), 'icon_url', nullif(v_icon, ''), 'image_url', nullif(v_image, ''))),
          content_snapshot = CASE WHEN content_snapshot IS NULL THEN NULL
                                  ELSE jsonb_set(content_snapshot, '{node,config}', v_newcfg, TRUE) END,
          provider_id = CASE WHEN v_prov = '' THEN
                          (SELECT id FROM public.channel_providers
                           WHERE tenant_id = v_job.tenant_id AND environment = v_job.environment AND channel = 'web_push' AND is_default
                           LIMIT 1)
                        ELSE v_prov::uuid END,
          stats = (coalesce(stats, '{}') - 'template_id' - 'template_name')
                  || jsonb_build_object('channel_name', CASE WHEN v_prov = '' THEN coalesce(
                       (SELECT name FROM public.channel_providers
                        WHERE tenant_id = v_job.tenant_id AND environment = v_job.environment AND channel = 'web_push' AND is_default LIMIT 1),
                       'Default Web Push channel') ELSE v_ch_name END)
                  || CASE WHEN v_tpl = '' THEN '{}'::jsonb
                          ELSE jsonb_build_object('template_id', v_tpl, 'template_name', v_patch->>'template_name') END,
          name = CASE WHEN v_label = '' THEN name ELSE v_label END
      WHERE id = v_d.id;
      v_updated := TRUE;
    END IF;
  END IF;

  -- 3. Approvals of this step no longer cover it.
  DELETE FROM public.campaign_approvals WHERE journey_id = v_job.campaign_id AND delivery_key = v_job.id::text || ':' || p_node_id;

  INSERT INTO public.audit_logs (tenant_id, environment, user_id, action, resource_type, resource_id, metadata)
  VALUES (v_job.tenant_id, v_job.environment, auth.uid(), 'update', 'journey', v_job.campaign_id,
          jsonb_build_object('summary', format('Configured the Web Push step "%s"%s; it needs approval again',
                                               coalesce(nullif(v_label, ''), 'Web Push'),
                                               CASE WHEN v_updated THEN ' and its ready delivery' ELSE '' END),
                             'job_id', v_job.id, 'node_id', p_node_id, 'delivery_id', p_delivery_id));
  RETURN jsonb_build_object('step', 'updated', 'delivery_updated', v_updated, 'approval', 'pending');
END;
$$;
REVOKE ALL ON FUNCTION public.configure_campaign_send_step(UUID, TEXT, TEXT, JSONB, UUID) FROM PUBLIC;
DO $$ BEGIN EXECUTE 'REVOKE ALL ON FUNCTION public.configure_campaign_send_step(UUID, TEXT, TEXT, JSONB, UUID) FROM anon';
EXCEPTION WHEN undefined_object THEN NULL; END $$;
GRANT EXECUTE ON FUNCTION public.configure_campaign_send_step(UUID, TEXT, TEXT, JSONB, UUID) TO authenticated;

-- Check (one row): the function exists.
SELECT to_regprocedure('public.configure_campaign_send_step(uuid, text, text, jsonb, uuid)') IS NOT NULL AS has_configure_send_step;
