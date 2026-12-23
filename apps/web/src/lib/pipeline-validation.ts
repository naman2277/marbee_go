import type { Edge, Node } from 'reactflow';
import type { WorkflowNodeData } from '@/lib/data-jobs';
import { filterStepPaths, hasConditions } from '@/lib/filter-rules';
import { scheduleToCron } from '@/lib/cron';
import { dbWriteSettings } from '../../../../supabase/functions/pipeline-run-worker/db-write';
import {
  engagementSettings, formatRows, joinPairs, mergeStreams, parseEligibilityRules, parseMetrics, parseScoreWeights, refusedUrlReason, splitRows, splitStreamOutputs,
} from '@/lib/row-steps';
import { MERGED_STEPS, MERGE_TARGET_LABELS, NOT_ON_SERVER_YET, REMOVED_STEPS, stepShowIn, type WorkflowKind } from '@/lib/workflow-catalog';

/* ================================================================
   Phase D — pipeline validation engine. Runs client-side on the
   live graph; blocks Publish / Run while any 'error' stands. The
   worker re-validates structure server-side as a backstop.
   ================================================================ */

export type PipelineIssueLevel = 'error' | 'warn';

export type PipelineIssue = {
  level: PipelineIssueLevel;
  message: string;
  nodeId?: string;
  nodeLabel?: string;
};

const jsonObject = (raw: unknown, what: string) => {
  const h = String(raw ?? '').trim();
  if (!h || h === '{}') return;
  let v: unknown;
  try { v = JSON.parse(h); } catch { throw new Error(`${what} must be JSON`); }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${what} must be a JSON object`);
};

/**
 * A header that carries a key typed in as plain text (D-046): it is stored in the workflow JSON, visible to anyone
 * who can open the workflow and kept in its version history. Keys belong in a Secret variable.
 */
export function literalSecretHeaders(raw: unknown): string[] {
  let h: unknown;
  try { h = JSON.parse(String(raw ?? '').trim() || '{}'); } catch { return []; }
  if (!h || typeof h !== 'object' || Array.isArray(h)) return [];
  return Object.entries(h as Record<string, unknown>)
    .filter(([k, v]) => /authorization|api[-_]?key|token|secret|password|signature/i.test(k)
      && String(v ?? '').trim() !== '' && !/\{\{\s*vars\./.test(String(v)))
    .map(([k]) => k);
}

/** Webhook / HTTP Request action (D-045): same rules as the worker's callWebhook. */
const webhookCheck = (c: Record<string, unknown>) => {
  const url = String(c.url ?? '').trim();
  // Only a URL whose host is fixed can be checked here; the server checks every call (including DNS).
  if (url && !/^[a-z]+:\/\/[^/]*\{\{/i.test(url)) {
    const why = refusedUrlReason(url.replace(/\{\{[^}]*\}\}/g, 'x'));
    if (why) throw new Error(`Webhook: the URL ${why}`);
  }
  const m = String(c.method ?? 'POST').toUpperCase();
  if (!['POST', 'PUT', 'PATCH', 'DELETE', 'GET'].includes(m)) throw new Error(`Webhook: method ${m} is not supported`);
  jsonObject(c.headers, 'Webhook: Headers');
  jsonObject(c.query_params, 'Webhook: Query params');
};

/**
 * Settings checks that use the same code the server runs (D-043), so a bad setting blocks Start here
 * instead of failing the run. Each throws a readable error.
 */
const AI_STEP_PROVIDERS = ['', 'openai', 'claude', 'gemini', 'grok', 'deepseek', 'groq', 'openrouter', 'jev', 'custom_llm', 'anthropic', 'google'];
function aiCommon(label: string, c: Record<string, unknown>) {
  const p = String(c.provider ?? '').trim().toLowerCase();
  if (!AI_STEP_PROVIDERS.includes(p)) throw new Error(`${label}: "${p}" is not a supported AI provider`);
  const max = c.max_rows;
  if (max !== undefined && max !== '' && !(Number(max) >= 1 && Number(max) <= 10000)) throw new Error(`${label}: max rows must be 1–10,000`);
}

const CONFIG_CHECKS: Record<string, (cfg: Record<string, unknown>, inputs: number) => void> = {
  trigger_schedule: (c) => { scheduleToCron(c); },
  decision_eligibility: (c) => { parseEligibilityRules(c.rules); },
  decision_score: (c) => { parseScoreWeights(c.field_weights); },
  transform_aggregate: (c) => { parseMetrics(c); },
  transform_split: (c) => { if (!splitStreamOutputs(c)) splitRows([], c); },
  transform_format: (c) => { formatRows([], c); },
  merge_streams: (c, n) => { mergeStreams([], c); if (n > 6) throw new Error(`Merge Streams takes up to 6 incoming links (it has ${n})`); },
  decision_engagement: (c) => { engagementSettings(c); },
  transform_join: (c, n) => {
    if (n > 2) throw new Error(`Join takes 1 or 2 incoming links (it has ${n})`);
    if (n < 2 && !String(c.right_schema ?? '').trim()) throw new Error('Join: connect a second link or pick a schema to join with');
    if (!joinPairs(c).length) throw new Error('Join: pick the column(s) to match on');
  },
  set_union: (_c, n) => { if (n !== 2) throw new Error(`Union takes exactly 2 incoming links (it has ${n})`); },
  set_intersection: (_c, n) => { if (n !== 2) throw new Error(`Intersection takes exactly 2 incoming links (it has ${n})`); },
  set_exclusion: (_c, n) => { if (n !== 2) throw new Error(`Exclusion takes exactly 2 incoming links: the primary set and the exclusion set (it has ${n})`); },
  action_webhook: webhookCheck,
  action_http: webhookCheck,
  // Same rules as the worker's ai-step.ts (D-052).
  ai_generate: (c) => { aiCommon('AI Generate', c); if (!String(c.prompt ?? '').trim()) throw new Error('AI Generate: write the prompt'); },
  ai_classify: (c) => {
    aiCommon('AI Classify', c);
    const cats = String(c.categories ?? '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    if (new Set(cats).size < 2) throw new Error('AI Classify: list at least two categories, one per line');
    if (cats.length > 50) throw new Error('AI Classify: at most 50 categories');
    if (!String(c.input_field ?? '').trim()) throw new Error('AI Classify: pick the column to classify');
    const t = c.confidence_threshold;
    if (t !== undefined && t !== '' && !(Number(t) >= 0 && Number(t) <= 1)) throw new Error('AI Classify: min confidence must be between 0 and 1');
  },
  ai_translate: (c) => { aiCommon('AI Translate', c); if (!String(c.input_field ?? '').trim()) throw new Error('AI Translate: pick the column to translate'); },
  ai_personalize: (c) => { aiCommon('AI Personalize', c); if (!String(c.template ?? '').trim()) throw new Error('AI Personalize: write the instructions'); },
  // Same rules as the worker's offer-decide.ts (D-075).
  decision_engine: (c) => {
    if (c.mode === 'fixed' ? !String(c.offer_id ?? '').trim() : !String(c.policy_slug ?? c.policy ?? '').trim()) throw new Error(c.mode === 'fixed' ? 'Decision Engine: choose the offer' : 'Decision Engine: choose the decision policy (Loyalty → Decision engine)');
  },
  // Same rules as the worker's db-write.ts (D-058).
  action_db_write: (c) => { dbWriteSettings(c); },
  // Same rules as the worker's file-step.ts (D-049).
  trigger_file: (c) => {
    if (!String(c.watch_folder ?? '').trim()) throw new Error('File Arrival: pick the folder to watch');
    const t = String(c.file_name_type || 'wildcard');
    if (!['wildcard', 'static', 'dynamic', 'template'].includes(t)) throw new Error(`File Arrival: unknown name option "${t}"`);
    if ((t === 'static' || t === 'dynamic') && !String(c.file_name_pattern ?? '').trim()) throw new Error('File Arrival: set the file name');
  },
  source_file: (c) => {
    const mode = String(c.file_source || (String(c.path ?? '').trim() ? 'path' : 'trigger'));
    if (mode === 'path' && !String(c.path ?? '').trim()) throw new Error('File: set the file path, e.g. /imports/customers.csv');
    const f = String(c.format ?? '').toLowerCase();
    if (['xlsx', 'parquet', 'xml'].includes(f)) throw new Error(`File: ${f.toUpperCase()} cannot be read yet. Save it as CSV, JSON or JSONL`);
    if (f && !['csv', 'json', 'jsonl'].includes(f)) throw new Error(`File: unknown format "${f}"`);
  },
  // Same rules as the worker's workflow-chain.ts.
  trigger_workflow: (c) => {
    const id = String(c.source_workflow_id ?? '').trim();
    if (!id) throw new Error('Workflow Finished: set the ID of the workflow to wait for');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new Error('Workflow Finished: the workflow ID is not valid (copy it from that workflow’s address)');
    const on = String(c.run_on ?? 'succeeded');
    if (!['succeeded', 'succeeded_or_partial', 'finished'].includes(on)) throw new Error(`Workflow Finished: unknown option "${on}"`);
  },
  // Same rules as the worker's audienceSettings (audience-step.ts).
  action_audience: (c) => {
    const op = String(c.operation ?? 'add');
    if (!['add', 'remove', 'replace', 'purge_refresh', 'create'].includes(op)) throw new Error(`Audience: unknown operation "${op}"`);
    if (!String(c.audience_id ?? c.audience_name ?? '').trim()) throw new Error('Audience: pick the static audience');
    const m = String(c.match_field ?? 'customer_id').toLowerCase().split(',')[0].trim() || 'customer_id';
    if (!['customer_id', 'id', 'email', 'mobile', 'phone'].includes(m)) throw new Error(`Audience: match people by customer ID, email or mobile (not "${m}")`);
  },
  action_export: (c) => {
    const f = String(c.format ?? 'csv').toLowerCase();
    if (!['csv', 'json', 'jsonl'].includes(f)) throw new Error(`Export: format "${f}" is not supported yet (use CSV, JSON or JSONL)`);
    const d = String(c.destination ?? 'storage');
    if (d !== 'storage') throw new Error(`Export: destination "${d}" is not supported yet (Storage only)`);
  },
  source_api: (c) => {
    const url = String(c.url ?? '').trim();
    if (url && !url.includes('{{')) { const why = refusedUrlReason(url); if (why) throw new Error(`HTTP Request: the URL ${why}`); }
    const h = String(c.headers ?? '').trim();
    if (h && h !== '{}') { try { const v = JSON.parse(h); if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(); } catch { throw new Error('HTTP Request: Headers must be a JSON object'); } }
    const m = String(c.method ?? 'GET').toUpperCase();
    if (!['GET', 'POST'].includes(m)) throw new Error(`HTTP Request: method ${m} is not allowed for reading data (use GET or POST)`);
  },
};

/** Config keys that must be present (non-empty) for a node type to be runnable. */
const REQUIRED: Record<string, { key: string; label: string }[]> = {
  source: [{ key: 'schema', label: 'source schema' }],
  source_audience: [{ key: 'audience_id', label: 'audience' }],
  target: [{ key: 'schema', label: 'target schema' }],
  validate_schema: [{ key: 'schema', label: 'schema' }],
  transform_map: [{ key: 'target_schema', label: 'target schema' }, { key: 'mapping_text', label: 'field mappings' }],
  enrich_lookup: [{ key: 'lookup_schema', label: 'lookup schema' }],
  source_api: [{ key: 'url', label: 'API URL' }],
  source_query: [{ key: 'query', label: 'SQL query' }],
  source_db_query: [{ key: 'connector_id', label: 'database connector' }, { key: 'query', label: 'query' }],
  source_api_graphql: [{ key: 'url', label: 'endpoint' }, { key: 'query', label: 'query' }],
  source_storage: [{ key: 'bucket', label: 'bucket name' }],
  transform_expression: [{ key: 'field', label: 'source field' }, { key: 'expression', label: 'expression' }],
  transform_calculate: [{ key: 'output_field', label: 'output field' }, { key: 'expression', label: 'expression' }],
  branch_if: [{ key: 'field', label: 'condition field' }],
  decision_condition: [{ key: 'field', label: 'condition field' }],
  transform_lookup: [{ key: 'lookup_table', label: 'lookup schema' }, { key: 'local_key', label: 'local key' }, { key: 'return_field', label: 'return field' }],
  ai_extract: [{ key: 'schema', label: 'extraction schema' }, { key: 'input_field', label: 'input field' }],
  action_sms: [{ key: 'to_field', label: 'phone field' }, { key: 'message', label: 'message' }],
  action_whatsapp: [{ key: 'to_field', label: 'phone field' }, { key: 'template_id', label: 'template' }],
  action_webhook: [{ key: 'url', label: 'endpoint URL' }],
  action_http: [{ key: 'url', label: 'API URL' }],
  action_export: [{ key: 'format', label: 'export format' }],
  target_webhook: [{ key: 'url', label: 'endpoint URL' }],
  validate: [{ key: 'rules_text', label: 'at least one rule' }],
  monitor_track: [{ key: 'event_name', label: 'event name' }],
  monitor_alert: [{ key: 'webhook_url', label: 'webhook URL' }],
  trigger_schedule: [{ key: 'frequency', label: 'schedule frequency' }],
  trigger_event: [{ key: 'event_name', label: 'event name' }],
};

const SOFT_REQUIRED: Record<string, { key: string; label: string }[]> = {
  action_email: [{ key: 'to', label: 'explicit static recipient (defaults to incoming customer email)' }],
  target: [{ key: 'match_key', label: 'match key (defaults to id)' }],
  source_connector: [{ key: 'connector_id', label: 'connector' }],
  target_connector: [{ key: 'connector_id', label: 'connector' }],
};

const isBlank = (v: unknown) =>
  v === undefined || v === null || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.length === 0);

export function validatePipeline(
  nodes: Node<WorkflowNodeData>[],
  edges: Edge[],
  kind?: WorkflowKind,
): PipelineIssue[] {
  const issues: PipelineIssue[] = [];
  const add = (level: PipelineIssueLevel, message: string, n?: Node<WorkflowNodeData>) =>
    issues.push({ level, message, nodeId: n?.id, nodeLabel: n?.data.label });

  if (!nodes.length) {
    issues.push({ level: 'error', message: 'Pipeline has no nodes' });
    return issues;
  }

  const type = (n: Node<WorkflowNodeData>) => n.data.stepType;
  const active = nodes.filter((n) => !n.data.disabled);
  const hasSource = active.some((n) => type(n).startsWith('source') || type(n).startsWith('trigger'));
  if (!hasSource) issues.push({ level: 'error', message: 'Add at least one enabled trigger or source node' });
  // Same check as the server (pipeline-run-worker/graph.ts): a warning, the run still goes ahead.
  if (hasSource && !active.some((n) => type(n).startsWith('target') || type(n).startsWith('action_')))
    issues.push({ level: 'warn', message: 'No destination or Send step: rows are read and processed but not sent or saved anywhere' });

  // Removed / merged steps (D-032): an enabled one blocks Start, and the server refuses it too.
  for (const n of active) {
    const t = type(n);
    if (REMOVED_STEPS.includes(t)) {
      add('error', `"${n.data.label}" uses a step that was removed. Replace it or delete it.`, n);
    } else if (Object.prototype.hasOwnProperty.call(MERGED_STEPS, t)) {
      const into = MERGE_TARGET_LABELS[MERGED_STEPS[t]] ?? MERGED_STEPS[t];
      add('error', `"${n.data.label}" uses a step that was merged into ${into}. Replace it with ${into}.`, n);
    } else if (NOT_ON_SERVER_YET.includes(t)) {
      add('error', `"${n.data.label}" can't run on the server yet. Turn it off or remove it to start this workflow.`, n);
    } else if (kind) {
      const showIn = stepShowIn(t);
      if (showIn !== 'both' && showIn !== kind) {
        add('warn', `"${n.data.label}" is a ${showIn} step, but this is a ${kind} workflow`, n);
      }
    }
  }

  // Connectivity.
  const inbound = new Map<string, number>();
  const outbound = new Map<string, number>();
  nodes.forEach((n) => {
    inbound.set(n.id, 0);
    outbound.set(n.id, 0);
  });
  for (const e of edges) {
    inbound.set(e.target, (inbound.get(e.target) ?? 0) + 1);
    outbound.set(e.source, (outbound.get(e.source) ?? 0) + 1);
  }

  // Per-node config checks — skip disabled nodes, they don't run.
  for (const n of active) {
    const cfg = (n.data.config ?? {}) as Record<string, unknown>;
    for (const r of REQUIRED[type(n)] ?? []) {
      // Recipient for Send Email / SMS / WhatsApp is dynamic from previous node rows when connected
      if ((r.key === 'to' || r.key === 'to_field') && (inbound.get(n.id) ?? 0) > 0) {
        continue;
      }
      if (isBlank(cfg[r.key])) add('error', `"${n.data.label}" is missing ${r.label}`, n);
    }
    for (const r of SOFT_REQUIRED[type(n)] ?? []) {
      if (isBlank(cfg[r.key])) add('warn', `"${n.data.label}" has no ${r.label}`, n);
    }
    const check = CONFIG_CHECKS[type(n)];
    if (check) {
      try { check(cfg, inbound.get(n.id) ?? 0); }
      catch (e) { add('error', `"${n.data.label}": ${e instanceof Error ? e.message : String(e)}`, n); }
    }
    if (['action_webhook', 'action_http', 'source_api'].includes(type(n))) {
      const keys = literalSecretHeaders(cfg.headers);
      if (keys.length) add('warn', `"${n.data.label}": header ${keys.join(', ')} holds a key as plain text. Store it as a Secret variable and use {{vars.NAME}}.`, n);
    }
    // Filter keeps its rules as a tree (D-039); with none, every row passes.
    if (type(n) === 'filter') {
      const paths = filterStepPaths(cfg);
      if (!paths.some((p) => hasConditions(p.group))) add('warn', `"${n.data.label}" has no rules yet, so every row passes`, n);
      else for (const p of paths) if (!hasConditions(p.group)) add('warn', `"${n.data.label}": path "${p.label}" has no rules, so it takes every row that reaches it`, n);
    }
  }
  if (nodes.length > 1) {
    for (const n of nodes) {
      if ((inbound.get(n.id) ?? 0) === 0 && (outbound.get(n.id) ?? 0) === 0) {
        add('warn', `"${n.data.label}" is not connected to anything`, n);
      }
    }
  }
  const nodeMap = new Map<string, Node<WorkflowNodeData>>(nodes.map((n) => [n.id, n]));
  for (const n of nodes) {
    const t = type(n);
    if (t.startsWith('target') && (inbound.get(n.id) ?? 0) === 0) {
      add('warn', `"${n.data.label}" has no incoming data`, n);
    }
    if (t.startsWith('trigger') && (inbound.get(n.id) ?? 0) > 0) {
      add('warn', `"${n.data.label}" is a trigger but has an incoming connection`, n);
    }
    if (t.startsWith('source') && (inbound.get(n.id) ?? 0) > 0) {
      const incomingEdges = edges.filter((e) => e.target === n.id);
      const hasNonTriggerInput = incomingEdges.some((e) => {
        const srcNode = nodeMap.get(e.source);
        return !srcNode || !type(srcNode).startsWith('trigger');
      });
      if (hasNonTriggerInput) {
        add('warn', `"${n.data.label}" is a source but has an incoming connection`, n);
      }
    }
  }

  // Cycle detection (Kahn).
  const indeg = new Map(inbound);
  const bySource = new Map<string, string[]>();
  for (const e of edges) bySource.set(e.source, [...(bySource.get(e.source) ?? []), e.target]);
  const queue = nodes.filter((n) => (indeg.get(n.id) ?? 0) === 0).map((n) => n.id);
  let visited = 0;
  while (queue.length) {
    const id = queue.shift()!;
    visited++;
    for (const t of bySource.get(id) ?? []) {
      indeg.set(t, (indeg.get(t) ?? 1) - 1);
      if ((indeg.get(t) ?? 0) === 0) queue.push(t);
    }
  }
  if (visited < nodes.length) issues.push({ level: 'error', message: 'Pipeline has a cycle — data flow must be acyclic' });

  return issues;
}

export function summarizeIssues(issues: PipelineIssue[]) {
  const errors = issues.filter((i) => i.level === 'error').length;
  const warnings = issues.filter((i) => i.level === 'warn').length;
  return { errors, warnings, ok: errors === 0 };
}
