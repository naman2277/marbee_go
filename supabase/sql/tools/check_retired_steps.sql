-- Read-only. Run BEFORE redeploying pipeline-run-worker with D-032 Phase 1a.
-- Lists workflows that still have an enabled step the new worker refuses (removed or merged steps).
-- Each listed workflow must have that step replaced in the builder, or its next run will fail
-- with "… uses a step that was removed / merged into …". Changes nothing.
WITH retired(step_type) AS (
  VALUES
    ('trigger_event'), ('trigger_api'), ('source_query'), ('source_db_query'),
    ('transform_map'), ('transform_rename'), ('transform_calculate'), ('transform_expression'), ('enrich_lookup'),
    ('ai_extract'), ('ai_recommend'), ('action_crm'), ('flow_loop'), ('flow_sub_workflow'),
    ('monitor_log'), ('monitor_track'), ('monitor_profile'), ('monitor_status'), ('monitor_alert'),
    ('target'), ('target_export'), ('target_connector'), ('target_webhook'), ('target_email'),
    ('validate'), ('validate_schema'), ('validate_anomaly'), ('branch_if'),
    ('transform'), ('sql'),                                   -- legacy aliases of transform_map / source_query
    ('source_api_graphql'), ('source_storage'), ('decision_condition'), ('decision_audience'),
    ('decision_ab_test'), ('flow_parallel'), ('flow_merge')
)
SELECT j.tenant_id, j.id AS job_id, j.name, j.status, j.schedule_cron, j.campaign_id,
       string_agg(DISTINCT coalesce(n -> 'data' ->> 'stepType', n ->> 'type'), ', ') AS retired_steps
  FROM public.data_jobs j
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(j.workflow_json -> 'nodes') = 'array' THEN j.workflow_json -> 'nodes'
         WHEN jsonb_typeof(j.workflow_json -> 'steps') = 'array' THEN j.workflow_json -> 'steps'
         ELSE '[]'::jsonb END
  ) AS n
  JOIN retired r ON r.step_type = coalesce(n -> 'data' ->> 'stepType', n ->> 'type')
 WHERE coalesce((n -> 'data' ->> 'disabled')::boolean, (n ->> 'disabled')::boolean, false) = false
 GROUP BY j.tenant_id, j.id, j.name, j.status, j.schedule_cron, j.campaign_id
 ORDER BY (j.schedule_cron IS NOT NULL) DESC, j.name;
