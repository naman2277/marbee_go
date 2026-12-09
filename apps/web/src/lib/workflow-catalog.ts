// Workflow step catalog (D-032, spec docs/cpo/specs/2026-12-05-workflow-nodes-v2.md §3).
// Import-free so Node tests load it. The web app keeps an identical copy in
// apps/web/src/lib/workflow-catalog.ts; tests/workflow-catalog.test.ts fails if they drift.

export type WorkflowKind = 'campaign' | 'journey';
export type ShowIn = 'campaign' | 'journey' | 'both';

/** Steps the founder removed or parked. A workflow with one of these (enabled) cannot start. */
export const REMOVED_STEPS: readonly string[] = [
  'trigger_event', 'trigger_api',
  'source_query', 'source_db_query',
  'transform_map', 'transform_rename', 'transform_calculate', 'transform_expression', 'enrich_lookup',
  'ai_extract', 'ai_recommend',
  'action_crm',
  'flow_loop', 'flow_sub_workflow',
  'monitor_log', 'monitor_track', 'monitor_profile', 'monitor_status', 'monitor_alert',
  'target_export', 'target_connector', 'target_webhook', 'target_email',
  'validate', 'validate_schema', 'validate_anomaly',
  'branch_if',
];

/** Steps folded into another step. Their settings do not carry over, so the user re-adds the new step. */
export const MERGED_STEPS: Readonly<Record<string, string>> = {
  source_api_graphql: 'source_api',
  source_storage: 'source_api',
  decision_condition: 'filter',
  decision_audience: 'filter',
  decision_ab_test: 'filter',
  flow_parallel: 'transform_split',
  flow_merge: 'merge_streams',
  target: 'action_db_write', // Write Schema → Database Write (same schema + match key settings)
};

/** Display names of the steps that merged steps now live in. */
export const MERGE_TARGET_LABELS: Readonly<Record<string, string>> = {
  source_api: 'HTTP Request',
  filter: 'Filter',
  transform_split: 'Split Stream',
  merge_streams: 'Merge Streams',
  action_db_write: 'Database Write',
};

/**
 * Live steps the server cannot run yet (D-041). They stay in the palette so a workflow can be drafted,
 * but an enabled one blocks Start in the builder and the worker refuses the run, instead of the old
 * behaviour of silently passing rows through (which let a Suppression step suppress no one).
 * tests/worker-steps.test.ts checks every live step is either here or has a server executor.
 */
export const NOT_ON_SERVER_YET: readonly string[] = [
  'trigger_file', 'trigger_workflow',
  'source_connector', 'source_file',
  'decision_engine',
  'ai_generate', 'ai_classify', 'ai_translate', 'ai_personalize',
  'action_email', 'action_sms', 'action_whatsapp',
  'action_audience',
];

/** Errors that stop a run: enabled steps the server cannot run yet. */
export function notOnServerErrors(nodes: ReadonlyArray<{ type: string; label: string; disabled?: boolean }>): string[] {
  return nodes
    .filter((n) => !n.disabled && NOT_ON_SERVER_YET.includes(n.type))
    .map((n) => `"${n.label}" can't run on the server yet. Turn it off or remove it to start this workflow.`);
}

/**
 * Steps that still run (old workflows keep working) but are no longer offered in the palette (D-045):
 * HTTP Request action was folded into Webhook, which takes the same settings.
 */
export const HIDDEN_STEPS: readonly string[] = ['action_http'];

/** Steps shown only in one kind of workflow. Every other live step shows in both. */
export const SHOW_IN_ONLY: Readonly<Record<string, ShowIn>> = {
  trigger_schedule: 'campaign',
  trigger_manual: 'campaign',
  trigger_webhook: 'journey',
  trigger_form: 'journey',
  trigger_chat: 'journey',
};

export function isRetiredStep(type: string): boolean {
  return REMOVED_STEPS.includes(type) || Object.prototype.hasOwnProperty.call(MERGED_STEPS, type);
}

export function stepShowIn(type: string): ShowIn {
  return SHOW_IN_ONLY[type] ?? 'both';
}

export function stepAllowedIn(type: string, kind: WorkflowKind): boolean {
  if (isRetiredStep(type) || HIDDEN_STEPS.includes(type)) return false;
  const s = stepShowIn(type);
  return s === 'both' || s === kind;
}

/** Errors that stop a run: enabled steps that were removed or merged. Disabled steps never run, so they pass. */
export function retiredStepErrors(
  nodes: ReadonlyArray<{ type: string; label: string; disabled?: boolean }>,
  labelOf: (type: string) => string = (t) => MERGE_TARGET_LABELS[t] ?? t,
): string[] {
  const out: string[] = [];
  for (const n of nodes) {
    if (n.disabled) continue;
    if (REMOVED_STEPS.includes(n.type)) {
      out.push(`"${n.label}" uses a step that was removed. Replace it or delete it.`);
    } else if (Object.prototype.hasOwnProperty.call(MERGED_STEPS, n.type)) {
      out.push(`"${n.label}" uses a step that was merged into ${labelOf(MERGED_STEPS[n.type])}. Replace it with ${labelOf(MERGED_STEPS[n.type])}.`);
    }
  }
  return out;
}

/**
 * A workflow's kind: the saved `data_jobs.workflow_kind` (sql/107) when set; before that column exists,
 * a workflow owned by a campaign is a campaign, one started by a Webhook/Form/Chat trigger is a journey,
 * and anything else is a campaign.
 */
export function workflowKindOf(
  job: { workflow_kind?: unknown; campaign_id?: unknown } | null | undefined,
  stepTypes: readonly string[] = [],
): WorkflowKind {
  const saved = job?.workflow_kind;
  if (saved === 'campaign' || saved === 'journey') return saved;
  if (job?.campaign_id) return 'campaign';
  if (stepTypes.some((t) => SHOW_IN_ONLY[t] === 'journey')) return 'journey';
  return 'campaign';
}
