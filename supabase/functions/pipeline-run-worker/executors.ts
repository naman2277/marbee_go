// Node executors for the Phase B vertical slice.
//
// An executor is (ctx, node, input) => Promise<ExecResult>. Input and output are
// in-memory row batches for the slice; the interface is deliberately the seam
// where streaming / object-storage handles slot in later (D2 follow-on).
//
// Every live step either has an executor here or is listed in step-catalog.ts NOT_ON_SERVER_YET,
// which stops the run before it starts (D-041); tests/worker-steps.test.ts checks this for the
// whole palette. Pure row logic for Select/Format/Union/Intersection/Exclusion/Eligibility/Score/
// Batch lives in row-steps.ts (shared with the builder preview).

import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import type { GNode, Graph } from './graph.ts';
import { executeCampaignPush } from './campaign-send.ts';
import { assertPublicHttpUrl } from '../_shared/net-guard.ts';
import { fillVars, loadStepVars, signatureHeaders, type StepVars } from './step-vars.ts';
import { runAudienceStep } from './audience-step.ts';
import { workflowTriggerRow } from './workflow-chain.ts';
import { fileTriggerRow, runFileSource } from './file-step.ts';
import { runDecisionStep } from './offer-decide.ts';
import { runAiStep } from './ai-step.ts';
import { runReadAudience } from './read-audience.ts';
import { runDatabaseWrite } from './db-write.ts';
import {
  filterStepPaths, hasConditions, matchesFilter, pickFields, routeFilterRow, safeColumn, safeSchemaKey, schemaReadable, type FilterGroup,
} from './read-schema.ts';
import {
  aggregateRows, batchRows, dedupeRows, excludeStreams, formatRows, joinPairs, joinRows, engagementSettings, engagementChannelValues, describeEngagement, ENGAGEMENT_STATUSES, mergeStreams, refusedUrlReason, splitRows, splitStreamOutputs, alignColumns, checkSetInputs, intersectStreams, loadSuppressionFacts, scoreRows, selectFields, splitEligible, suppressRows,
  unionStreams, type LookupClient,
} from './row-steps.ts';

/** Read Schema pages through the table (PostgREST returns at most ~1000 rows per request). */
const SOURCE_PAGE = 1000;
/** Most records one Read Schema step will look at, filtered or not. */
const SOURCE_SCAN_CAP = 250_000;

export type Row = Record<string, unknown>;
/** `streams`: one batch per incoming link, in link order (set steps need them apart). `rows` is all of them together. */
/** streamSources: the link each stream came from ("<source step id>:<output id>"), in the order of `streams`. */
export type Dataset = { rows: Row[]; truncated: boolean; streams?: Row[][]; streamSources?: string[] };

export type ExecContext = {
  supabase: SupabaseClient;
  tenantId: string;
  environment: string;
  runId: string;
  runStartedAt: string;
  rowCap: number;
  triggerPayload?: Record<string, unknown>;
  /** The graph being executed (campaign approval checks compare against it). */
  graph: Graph;
  /** Run facts the campaign send gate needs. sendAuthorization is set server-side only (sql/101). */
  run?: { jobId: string; runMode: string; sendAuthorization: { kind?: string } | null };
  log: (level: 'debug' | 'info' | 'warn' | 'error', message: string, nodeId?: string, context?: unknown) => Promise<void>;
};

/** Minimal `{{ … }}` resolver — mirrors apps/web `lib/expressions.ts` (value
 *  tokens only; the fx set is applied client-side). */
function resolveTemplate(
  tpl: string,
  ctx: { runId: string; startedAt: string; row?: Record<string, unknown> },
): string {
  if (!tpl || !tpl.includes('{{')) return tpl ?? '';
  return tpl.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_m, path) => {
    const p = String(path).trim();
    if (p === 'now') return new Date().toISOString();
    if (p === 'today') return new Date().toISOString().slice(0, 10);
    if (p === 'run.id') return ctx.runId;
    if (p === 'run.started_at') return ctx.startedAt;
    if (p.startsWith('row.')) return String(ctx.row?.[p.slice(4)] ?? '');
    return '';
  });
}

export type ExecResult = {
  /** Default output. */
  out: Dataset;
  /** Extra named outputs for branch / split nodes (keyed by sourceHandle). */
  branches?: Record<string, Dataset>;
  recordsIn: number;
  recordsOut: number;
  recordsFailed: number;
  /** Extra facts stored on the node run (e.g. push queue breakdown). */
  checkpoint?: Record<string, unknown>;
};

const EMPTY: Dataset = { rows: [], truncated: false };

/* ---------------- helpers ---------------- */

const str = (v: unknown) => (v === null || v === undefined ? '' : String(v));

/**
 * SSRF guard for every URL a workspace supplies (SEC-08, D-045): the URL rules shared with the builder
 * (row-steps refusedUrlReason) plus the DNS check in _shared/net-guard, so a public name that points at an
 * internal address is refused too. Fetch with redirect: 'manual' after this. Results are cached per host.
 */
export async function assertSafeUrl(raw: string, cache?: Map<string, string>): Promise<void> {
  const why = refusedUrlReason(raw);
  if (why) throw new Error(`the URL ${why}`);
  const host = new URL(raw).host;
  const known = cache?.get(host);
  if (known === 'ok') return;
  if (known) throw new Error(known);
  try {
    await assertPublicHttpUrl(raw);
    cache?.set(host, 'ok');
  } catch (e) {
    const msg = `the URL is not allowed: ${e instanceof Error ? e.message : String(e)}`;
    cache?.set(host, msg);
    throw new Error(msg);
  }
}

function lines(v: unknown): string[] {
  return str(v)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
}

/**
 * Schema key (slug, name or table) → its table in this workspace + environment.
 * Reads accept built-in schemas ('active') and published custom ones; writes stay published-only.
 */
/** Built-in schemas a workflow may write to (customer import, event import, suppression list). */
const WRITABLE_BUILTIN_SCHEMAS = new Set(['customer', 'events', 'exclusion']);

async function resolveTable(ctx: ExecContext, ref: unknown, mode: 'read' | 'write' = 'read'): Promise<string> {
  const raw = str(ref).trim();
  if (!raw) throw new Error('No schema selected. Open the step and pick a schema.');
  const key = safeSchemaKey(raw);
  if (!key) throw new Error(`Schema "${raw}" is not a valid schema name`);
  const { data, error } = await ctx.supabase
    .from('schema_definitions')
    .select('table_name, status, slug, name')
    .eq('tenant_id', ctx.tenantId)
    .eq('environment', ctx.environment)
    .or(`slug.eq."${key}",name.eq."${key}",table_name.eq."${key}"`)
    .limit(5);
  if (error) throw new Error(`Schema lookup failed: ${error.message}`);
  const list = (data ?? []) as Array<{ table_name: string | null; status: string; slug: string; name: string }>;
  const def = list.find((d) => d.slug === key) ?? list.find((d) => d.table_name === key) ?? list[0];
  if (!def) throw new Error(`Schema "${key}" was not found in this workspace (${ctx.environment})`);
  // Writes: custom schemas once published, plus the few built-in schemas that hold the tenant's own
  // imported data. Other built-ins (deliveries, decisioning, loyalty, …) are system-managed: read only.
  const ok = mode === 'write'
    ? def.status === 'published' || (WRITABLE_BUILTIN_SCHEMAS.has(def.slug) && schemaReadable(def.status))
    : schemaReadable(def.status);
  if (!def.table_name || !ok) {
    throw new Error(`Schema "${def.name || key}" has no published table yet (status: ${def.status}). Publish it first.`);
  }
  return def.table_name;
}

/** Fields and primary key fields of a schema of this workspace (Database Write). Empty = unknown / none. */
async function schemaFieldInfo(ctx: ExecContext, ref: unknown): Promise<{ columns: string[]; primaryKeys: string[] }> {
  const none = { columns: [], primaryKeys: [] };
  const key = safeSchemaKey(str(ref).trim());
  if (!key) return none;
  const { data: defs } = await ctx.supabase
    .from('schema_definitions')
    .select('id, slug, table_name')
    .eq('tenant_id', ctx.tenantId)
    .eq('environment', ctx.environment)
    .or(`slug.eq."${key}",name.eq."${key}",table_name.eq."${key}"`)
    .limit(5);
  const list = (defs ?? []) as Array<{ id: string; slug: string; table_name: string | null }>;
  const def = list.find((d) => d.slug === key) ?? list.find((d) => d.table_name === key) ?? list[0];
  if (!def) return none;
  const { data: fields } = await ctx.supabase.from('schema_fields').select('name, is_primary_key').eq('schema_id', def.id).order('sort_order');
  const list2 = ((fields ?? []) as Array<{ name: string; is_primary_key: boolean | null }>).filter((f) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(f.name));
  return { columns: list2.map((f) => f.name), primaryKeys: list2.filter((f) => f.is_primary_key).map((f) => f.name) };
}

function compare(op: string, left: unknown, right: string): boolean {
  const l = str(left);
  switch (op) {
    case 'equals': return l === right;
    case 'not_equals': return l !== right;
    case 'contains': return l.includes(right);
    case 'not_contains': return !l.includes(right);
    case 'gt': return Number(left) > Number(right);
    case 'lt': return Number(left) < Number(right);
    case 'gte': return Number(left) >= Number(right);
    case 'lte': return Number(left) <= Number(right);
    case 'is_empty': return l === '';
    case 'not_empty': return l !== '';
    case 'in': return right.split(',').map((s) => s.trim()).includes(l);
    default: return false;
  }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function applyFx(expr: string, value: unknown): unknown {
  const m = expr.match(/^(\w+)\((.*)\)$/);
  const fn = (m ? m[1] : expr).toLowerCase();
  switch (fn) {
    case 'lower': return str(value).toLowerCase();
    case 'upper': return str(value).toUpperCase();
    case 'trim': return str(value).trim();
    case 'year': { const d = new Date(str(value)); return isNaN(+d) ? null : d.getUTCFullYear(); }
    case 'length': return str(value).length;
    default: return value;
  }
}


/* ---------------- Export (D-045) ---------------- */

const EXPORT_FORMATS = ['csv', 'json', 'jsonl'];

/** A cell a spreadsheet would run as a formula (=, +, -, @, tab, CR) gets a leading ' (CSV injection). */
export function csvSafeCell(v: unknown): string {
  const s = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** File name from the pattern: {date} {time} {run_id} tokens, safe characters only, no extension. */
export function exportFileName(pattern: string, runId: string, now = new Date(), fallback = 'export'): string {
  const iso = now.toISOString();
  const name = (pattern || fallback)
    .replace(/\{date\}/g, iso.slice(0, 10))
    .replace(/\{time\}/g, iso.slice(11, 19).replace(/:/g, '-'))
    .replace(/\{run_id\}/g, runId.slice(0, 8))
    .replace(/\.(csv|json|jsonl|gz)$/i, '')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/^[._]+/, '')
    .slice(0, 80);
  return name || fallback;
}

/** Rows as file text in the chosen format. */
export function exportText(rows: Row[], format: string): { text: string; columns: string[]; contentType: string } {
  const columns = Array.from(new Set(rows.flatMap((r) => Object.keys(r))));
  if (format === 'json') return { text: JSON.stringify(rows), columns, contentType: 'application/json' };
  if (format === 'jsonl') return { text: rows.map((r) => JSON.stringify(r)).join('\n'), columns, contentType: 'application/x-ndjson' };
  const head = columns.map(csvSafeCell).join(',');
  const body = rows.map((r) => columns.map((c) => csvSafeCell(r[c])).join(',')).join('\n');
  return { text: rows.length ? `${head}\n${body}` : head, columns, contentType: 'text/csv' };
}

export async function gzip(text: string): Promise<Uint8Array> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * Save the rows as a file in the tenant's folder of the private data-artifacts bucket (sql/116), listed on the
 * run with a 7-day download link. Storage is the only destination for now (SFTP / S3 / email: D-044 deferred).
 */
async function exportFile(ctx: ExecContext, node: GNode, input: Dataset): Promise<ExecResult> {
  const c = node.config;
  const format = (str(c.format) || 'csv').toLowerCase();
  if (!EXPORT_FORMATS.includes(format)) throw new Error(`Export: format "${format}" is not supported yet (use CSV, JSON or JSONL)`);
  const destination = str(c.destination) || 'storage';
  if (destination !== 'storage') throw new Error(`Export: destination "${destination}" is not supported yet (use Storage)`);
  const { text, columns, contentType } = exportText(input.rows, format);
  const compress = c.compress === true;
  const payload: Uint8Array | string = compress ? await gzip(text) : text;
  const name = `${exportFileName(str(c.filename), ctx.runId, new Date(), node.id)}.${format}${compress ? '.gz' : ''}`;
  const path = `${ctx.tenantId}/${ctx.runId}/${name}`;
  const type = compress ? 'application/gzip' : contentType;
  const { error: upErr } = await ctx.supabase.storage.from('data-artifacts').upload(path, new Blob([payload]), { upsert: true, contentType: type });
  if (upErr) throw new Error(`Export upload failed: ${upErr.message}`);
  // Insert; a retry of the same step hits the unique idempotency key (sql/108, partial index) and is fine.
  const { error: artErr } = await ctx.supabase.from('data_job_run_artifacts').insert({
    run_id: ctx.runId,
    node_id: node.id,
    kind: 'export',
    storage_bucket: 'data-artifacts',
    storage_path: path,
    content_type: type,
    byte_size: typeof payload === 'string' ? new TextEncoder().encode(payload).length : payload.length,
    row_count: input.rows.length,
    idempotency_key: `${ctx.runId}:${node.id}:export`,
    expires_at: new Date(Date.now() + 7 * 864e5).toISOString(),
  });
  if (artErr && artErr.code !== '23505') throw new Error(`Export saved but could not be listed on the run: ${artErr.message}`);
  await ctx.log('info', `Exported ${input.rows.length} row(s), ${columns.length} column(s) → ${name}`, node.id);
  return { out: input, recordsIn: input.rows.length, recordsOut: input.rows.length, recordsFailed: 0, checkpoint: { file: name } };
}

/* ---------------- Webhook / API call (D-045) ---------------- */

const WEBHOOK_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE', 'GET'];

/**
 * Fill {{field}} / {{row.field}} (plus now, today, run.id) for a webhook, escaped for where it lands:
 * 'json' → JSON string content (write "{{name}}" inside quotes; an object or list outside quotes goes in as JSON, D-084), 'path' → URL-encoded, 'text' → no line breaks
 * (headers, query values; URLSearchParams encodes those).
 */
export function fillWebhookTemplate(tpl: string, row: Row, run: { runId: string; startedAt: string }, mode: 'json' | 'path' | 'text', vars?: StepVars): string {
  if (!tpl.includes('{{')) return tpl;
  return tpl.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_m, raw, at) => {
    const key = String(raw).trim();
    let v: unknown;
    if (key === 'now') v = new Date().toISOString();
    else if (key === 'today') v = new Date().toISOString().slice(0, 10);
    else if (key === 'run.id') v = run.runId;
    else if (key === 'run.started_at') v = run.startedAt;
    else if (key.startsWith('vars.')) v = vars?.get(key.slice(5))?.value ?? '';
    else v = row[key.startsWith('row.') ? key.slice(4) : key];
    const text = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    if (mode === 'json') {
      const inQuotes = (tpl.slice(0, Number(at)).replace(/\\./g, '').split('"').length - 1) % 2 === 1;
      return v !== null && typeof v === 'object' && !inQuotes ? text : JSON.stringify(text).slice(1, -1);
    }
    if (mode === 'path') return encodeURIComponent(text);
    return text.replace(/[\r\n]+/g, ' ');
  });
}

/** Parse a JSON-object setting ("Headers", "Query params"). Empty → {}. */
function jsonObjectSetting(raw: unknown, label: string): Record<string, string> {
  const t = str(raw).trim();
  if (!t || t === '{}') return {};
  let v: unknown;
  try { v = JSON.parse(t); } catch { throw new Error(`Webhook: ${label} must be JSON, e.g. {"X-Api-Key": "…"}`); }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`Webhook: ${label} must be a JSON object`);
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, str(x)]));
}

/** The JSON a service answered with (at most 64 KB), or null. Never throws: the call itself already succeeded or failed. */
const MAX_ANSWER_BYTES = 65_536;
async function readJsonAnswer(res: Response): Promise<unknown> {
  try {
    const reader = res.body?.getReader();
    if (!reader) return null;
    const parts: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_ANSWER_BYTES) { await reader.cancel(); return null; }
      parts.push(value);
    }
    const all = new Uint8Array(size);
    let at = 0;
    for (const p of parts) { all.set(p, at); at += p.byteLength; }
    return JSON.parse(new TextDecoder().decode(all));
  } catch {
    return null;
  }
}

/**
 * One call per row to a public URL. URL, query params, header values and the body may use {{field}}.
 * Retries network errors, 429 and 5xx with backoff; a 2xx is success, anything else fails the row.
 * Rows that succeed leave on the default output, failed rows on "failed" with the reason in `_webhook_error`.
 * save_response (journeys, D-084): the status and JSON answer go on the row as `_webhook_response`.
 * Used by Webhook (action_webhook), the older HTTP Request action (action_http) and target_webhook.
 */
async function callWebhook(ctx: ExecContext, node: GNode, input: Dataset): Promise<ExecResult> {
  const c = node.config;
  const run = { runId: ctx.runId, startedAt: ctx.runStartedAt };
  const urlTpl = str(c.url).trim();
  if (!urlTpl) throw new Error('Webhook: set the endpoint URL');
  const method = (str(c.method) || 'POST').toUpperCase();
  if (!WEBHOOK_METHODS.includes(method)) throw new Error(`Webhook: method ${method} is not supported (use ${WEBHOOK_METHODS.join(', ')})`);
  const headerTpl = jsonObjectSetting(c.headers, 'Headers');
  const queryTpl = jsonObjectSetting(c.query_params, 'Query params');
  // Older HTTP Request steps keep their body in `body`.
  const bodyTpl = (str(c.payload_template) || str(c.body)).trim() || '{{row}}';
  const retries = Math.min(Math.max(Math.trunc(Number(c.retry ?? 3)) || 0, 0), 5);
  const timeoutMs = Math.min(Math.max(Number(c.timeout) || 10, 1), 30) * 1000;
  const hostChecks = new Map<string, string>();
  // {{vars.NAME}} (D-046): secrets in Headers only; values never logged or put on rows.
  const signingKey = str(c.signing_secret).trim().replace(/^\{\{\s*vars\./, '').replace(/\s*\}\}$/, '');
  const vars = await loadStepVars(ctx.supabase, ctx.tenantId, ctx.environment, {
    headerTexts: Object.values(headerTpl),
    otherTexts: [urlTpl, ...Object.values(queryTpl), bodyTpl],
    signingKey: signingKey || undefined,
  });

  const keepAnswer = c.save_response === true;
  const answers = new Map<number, { status: number; body: unknown }>();
  const sendOne = async (row: Row, index: number): Promise<string | null> => {
    let target: URL;
    try {
      target = new URL(fillWebhookTemplate(urlTpl, row, run, 'path', vars));
      for (const [k, v] of Object.entries(queryTpl)) target.searchParams.set(k, fillWebhookTemplate(v, row, run, 'text', vars));
      await assertSafeUrl(target.toString(), hostChecks);
    } catch (e) {
      return e instanceof TypeError ? 'the URL is not valid' : e instanceof Error ? e.message : String(e);
    }
    const headers: Record<string, string> = { 'Idempotency-Key': `${ctx.runId}:${node.id}:${index}` };
    for (const [k, v] of Object.entries(headerTpl)) headers[k] = fillWebhookTemplate(v, row, run, 'text', vars);
    let body: string | undefined;
    if (method !== 'GET') {
      body = bodyTpl === '{{row}}' ? JSON.stringify(row) : fillWebhookTemplate(bodyTpl, row, run, 'json', vars);
      if (!Object.keys(headers).some((h) => h.toLowerCase() === 'content-type')) headers['Content-Type'] = 'application/json';
    }
    if (signingKey) Object.assign(headers, await signatureHeaders(vars.get(signingKey)!.value, body ?? ''));
    let last = '';
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, 250 * 2 ** (attempt - 1)));
      try {
        const res = await fetch(target, { method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
        if (keepAnswer) answers.set(index, { status: res.status, body: await readJsonAnswer(res) });
        else await res.body?.cancel();
        if (res.status >= 200 && res.status < 300) return null;
        last = res.status >= 300 && res.status < 400 ? `HTTP ${res.status} redirect (redirects are not followed)` : `HTTP ${res.status}`;
        if (res.status !== 429 && res.status < 500) return last; // a 4xx won't change on retry
      } catch (e) {
        last = e instanceof Error && e.name === 'TimeoutError' ? `no answer within ${timeoutMs / 1000}s` : `could not connect (${e instanceof Error ? e.message : e})`;
      }
    }
    return last;
  };

  const sent: Row[] = [];
  const failed: Row[] = [];
  const reasons = new Map<string, number>();
  const concurrency = 10;
  for (let i = 0; i < input.rows.length; i += concurrency) {
    const batch = input.rows.slice(i, i + concurrency);
    const results = await Promise.all(batch.map((row, k) => sendOne(row, i + k)));
    results.forEach((err, k) => {
      const row = answers.has(i + k) ? { ...batch[k], _webhook_response: answers.get(i + k) } : batch[k];
      if (err === null) { sent.push(row); return; }
      failed.push({ ...row, _webhook_error: err });
      reasons.set(err, (reasons.get(err) ?? 0) + 1);
    });
  }
  let host = urlTpl;
  try { host = new URL(urlTpl).host; } catch { /* templated host */ }
  const top = [...reasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([r, n]) => `${n}× ${r}`).join('; ');
  await ctx.log(failed.length ? 'warn' : 'info', `${method} ${host}: ${sent.length} sent, ${failed.length} failed${top ? ` (${top})` : ''}`, node.id);
  return {
    out: { rows: sent, truncated: input.truncated },
    branches: { sent: { rows: sent, truncated: input.truncated }, failed: { rows: failed, truncated: input.truncated } },
    recordsIn: input.rows.length,
    recordsOut: sent.length,
    recordsFailed: failed.length,
  };
}

/* ---------------- wait/delay helpers ---------------- */

function durationToMs(c: Record<string, unknown>): number {
  return (
    (Number(c.weeks) || 0) * 7 * 24 * 3600_000 +
    (Number(c.days) || 0) * 24 * 3600_000 +
    (Number(c.hours) || 0) * 3600_000 +
    (Number(c.minutes) || 0) * 60_000 +
    (Number(c.seconds) || 0) * 1000
  );
}

function durationLabel(c: Record<string, unknown>): string {
  const parts: string[] = [];
  if (Number(c.weeks)) parts.push(`${c.weeks}w`);
  if (Number(c.days)) parts.push(`${c.days}d`);
  if (Number(c.hours)) parts.push(`${c.hours}h`);
  if (Number(c.minutes)) parts.push(`${c.minutes}m`);
  if (Number(c.seconds)) parts.push(`${c.seconds}s`);
  return parts.join(' ') || '0s';
}

export class WaitError extends Error {
  constructor(message: string) { super(message); this.name = 'WaitError'; }
}

async function scheduleResume(ctx: ExecContext, nodeId: string, resumeAt: string, input: Dataset): Promise<void> {
  await ctx.supabase
    .from('data_job_node_runs')
    .update({
      state: 'waiting',
      checkpoint: { resume_at: resumeAt, input_rows: input.rows.length, input_truncated: input.truncated },
    })
    .eq('run_id', ctx.runId)
    .eq('node_id', nodeId);

  await ctx.supabase
    .from('data_job_runs')
    .update({ status: 'waiting', resume_at: resumeAt, stats: { waiting_node_id: nodeId, resume_at: resumeAt } })
    .eq('id', ctx.runId);
}

/* ---------------- executors ---------------- */

type Executor = (ctx: ExecContext, node: GNode, input: Dataset) => Promise<ExecResult>;

const passthrough = (input: Dataset): ExecResult => ({
  out: { rows: input.rows, truncated: input.truncated },
  recordsIn: input.rows.length,
  recordsOut: input.rows.length,
  recordsFailed: 0,
});

/** Same rows count in and out; no branches. */
const rowsResult = (input: Dataset, rows: Row[]): ExecResult => ({
  out: { rows, truncated: input.truncated },
  recordsIn: input.rows.length,
  recordsOut: rows.length,
  recordsFailed: 0,
});

const CUSTOMER_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Delivery-log statuses that mean a message really went out (pending/failed/cancelled do not count). */
const SENT_STATUSES = ['queued', 'sent', 'delivered', 'opened', 'clicked'];

/** Checks a Union / Intersection's inputs: errors stop the step (all listed), warnings go to the log. */
async function checkedSetInputs(ctx: ExecContext, node: GNode, streams: Dataset['rows'][], step: 'Union' | 'Intersection' | 'Exclusion', sources: string[] = []) {
  const labels = sources.map((src) => ctx.graph?.nodes.find((n) => n.id === src.split(':')[0])?.label ?? '');
  const res = checkSetInputs(streams, node.config, step, labels);
  const errors = res.issues.filter((i) => i.level === 'error');
  for (const w of res.issues.filter((i) => i.level === 'warn')) await ctx.log('warn', `${step}: ${w.message}`, node.id);
  if (errors.length) throw new Error(`${step} inputs do not line up: ${errors.map((e) => e.message).join(' ')}`);
  return res;
}

/** Each row's customer id (customers.id) for the Engagement step, or null. The match column holds a customer id,
 *  an email or a mobile number; empty = customer_id, then id, then email. Emails / mobiles are looked up in this
 *  workspace's customers. */
async function engagementCustomerIds(ctx: ExecContext, rows: Row[], column: string): Promise<Array<string | null>> {
  const has = (k: string) => rows.slice(0, 50).some((r) => str(r[k]).trim() !== '');
  const col = column || (has('customer_id') ? 'customer_id' : has('id') ? 'id' : has('email') ? 'email' : '');
  if (!col) throw new Error('Engagement: no customer_id, id or email column to find each person. Pick the column in Configure.');
  const vals = rows.map((r) => str(r[col]).trim());
  const sample = vals.filter(Boolean).slice(0, 50);
  const kind = sample.every((v) => CUSTOMER_ID_RE.test(v.toLowerCase())) ? 'id' : sample.some((v) => v.includes('@')) ? 'email' : 'mobile';
  if (kind === 'id') return vals.map((v) => (CUSTOMER_ID_RE.test(v.toLowerCase()) ? v.toLowerCase() : null));
  const field = kind === 'email' ? 'email' : 'mobile';
  const norm = (v: string) => (kind === 'email' ? v.toLowerCase() : v);
  const wanted = Array.from(new Set(vals.filter(Boolean).map(norm)));
  const map = new Map<string, string>();
  for (let i = 0; i < wanted.length; i += 200) {
    const { data, error } = await ctx.supabase.from('customers').select(`id, ${field}`)
      .eq('tenant_id', ctx.tenantId).eq('environment', ctx.environment).in(field, wanted.slice(i, i + 200)).limit(5000);
    if (error) throw new Error(`Engagement could not look up customers by ${field}: ${error.message}`);
    for (const r of (data ?? []) as Row[]) { const k = norm(str(r[field]).trim()); if (k && !map.has(k)) map.set(k, str(r.id).toLowerCase()); }
  }
  return vals.map((v) => (v ? map.get(norm(v)) ?? null : null));
}

const EXECUTORS: Record<string, Executor> = {
  trigger_schedule: async (_c, _n, input) => passthrough(input),
  // Start (D-032): the first step of a campaign; Start or the schedule begins here. Nothing to compute.
  trigger_manual: async (_c, _n, input) => passthrough(input),
  trigger_webhook: async (ctx, _n, input) => {
    if (ctx.triggerPayload && Object.keys(ctx.triggerPayload).length > 0) {
      const rows = [ctx.triggerPayload as Row];
      return { out: { rows, truncated: false }, recordsIn: 1, recordsOut: 1, recordsFailed: 0 };
    }
    return passthrough(input);
  },
  // File Arrival (D-049, D-057): the rows of the file that arrived (CSV / JSON / JSONL, same reader and caps as
  // the File step). output: 'file_info' keeps the old single row describing the file instead.
  // Started by hand: the newest matching file in the watch folder, or the input passes through if there is none.
  trigger_file: async (ctx, node, input) => {
    const info = fileTriggerRow(ctx.triggerPayload);
    if (str(node.config.output) === 'file_info') {
      if (info) return { out: { rows: [info], truncated: false }, recordsIn: 1, recordsOut: 1, recordsFailed: 0 };
      return passthrough(input);
    }
    try {
      const r = await runFileSource(ctx, { id: node.id, config: { ...node.config, file_source: 'trigger', path: '' } });
      return { out: { rows: r.rows, truncated: r.truncated }, recordsIn: r.rows.length, recordsOut: r.rows.length, recordsFailed: 0 };
    } catch (e) {
      if (info) throw e; // a file started this run: reading it must work
      await ctx.log('warn', `File Arrival: ${(e as Error).message}; the step passed its input on`, node.id);
      return passthrough(input);
    }
  },
  // File (D-049): rows of a CSV / JSON / JSONL file from Files (this workspace only).
  source_file: async (ctx, node) => {
    const r = await runFileSource(ctx, node);
    return { out: { rows: r.rows, truncated: r.truncated }, recordsIn: r.rows.length, recordsOut: r.rows.length, recordsFailed: 0 };
  },
  // AI steps (D-052): Generate, Classify, and the Translate / Personalize presets of Generate.
  ai_generate: (ctx, node, input) => runAiStep(ctx, node, input),
  ai_classify: (ctx, node, input) => runAiStep(ctx, node, input),
  ai_translate: (ctx, node, input) => runAiStep(ctx, node, input),
  ai_personalize: (ctx, node, input) => runAiStep(ctx, node, input),
  // Decision Engine (D-050): best offer per person from an Offers decision policy.
  decision_engine: (ctx, node, input) => runDecisionStep(ctx, node, input),
  // Workflow Finished (D-048): one row with the finished run's facts; started by hand it passes through.
  trigger_workflow: async (ctx, _n, input) => {
    const row = workflowTriggerRow(ctx.triggerPayload);
    if (row) return { out: { rows: [row], truncated: false }, recordsIn: 1, recordsOut: 1, recordsFailed: 0 };
    return passthrough(input);
  },
  trigger_form: async (ctx, node, input) => {
    const tp = ctx.triggerPayload;
    if (tp?.event_type === 'form_submission' && tp.data && typeof tp.data === 'object') {
      const realData = tp.data as Record<string, unknown>;
      const fieldsFilter = lines(node.config.fields_filter);
      const row: Row = {
        _form_id: tp.form_id ?? str(node.config.form_id),
        _form_name: tp.form_name ?? str(node.config.form_name),
        _submission_id: tp.submission_id,
        _submitted_at: tp.submitted_at ?? new Date().toISOString(),
        ...realData,
      };
      if (fieldsFilter.length > 0) {
        const filtered: Row = { _form_id: row._form_id, _form_name: row._form_name, _submission_id: row._submission_id, _submitted_at: row._submitted_at };
        fieldsFilter.forEach((f) => { if (f in row) filtered[f] = row[f]; });
        await ctx.log('info', `Form "${row._form_name}" submission (${fieldsFilter.length} fields filtered)`, node.id);
        return { out: { rows: [filtered], truncated: false }, recordsIn: 1, recordsOut: 1, recordsFailed: 0 };
      }
      await ctx.log('info', `Form "${row._form_name}" submission (${Object.keys(realData).length} fields)`, node.id);
      return { out: { rows: [row], truncated: false }, recordsIn: 1, recordsOut: 1, recordsFailed: 0 };
    }
    await ctx.log('info', 'Form trigger — no submission payload, passing through', node.id);
    return passthrough(input);
  },
  trigger_event: async (ctx, _n, input) => {
    if (ctx.triggerPayload) {
      return { out: { rows: [ctx.triggerPayload as Row], truncated: false }, recordsIn: 1, recordsOut: 1, recordsFailed: 0 };
    }
    return passthrough(input);
  },
  trigger_chat: async (ctx, _n, input) => {
    if (ctx.triggerPayload) {
      return { out: { rows: [ctx.triggerPayload as Row], truncated: false }, recordsIn: 1, recordsOut: 1, recordsFailed: 0 };
    }
    return passthrough(input);
  },
  // Merge Streams (D-043): append / interleave / union distinct over the separate inputs, optional dedupe keys.
  merge_streams: async (ctx, node, input) => {
    const streams = input.streams ?? [input.rows];
    const { rows, removed } = mergeStreams(streams, node.config);
    await ctx.log('info', `Merged ${streams.length} input(s) (${str(node.config.mode) || 'append'}): ${rows.length} row(s)${removed ? `, ${removed} duplicate(s) removed` : ''}`, node.id);
    return { ...rowsResult(input, rows), checkpoint: { removed } };
  },
  // End: marks where a path finishes. It does nothing to the rows; it succeeds so the run shows the path as done.
  flow_end: async (ctx, node, input) => {
    await ctx.log('info', `Reached End with ${input.rows.length} row(s)`, node.id);
    return passthrough(input);
  },

  flow_wait: async (ctx, node, input) => {
    const waitType = str(node.config.wait_type) || 'duration';
    let ms = 0;
    let label = '';
    if (waitType === 'datetime') {
      const dt = str(node.config.until_datetime);
      if (dt) {
        ms = new Date(dt).getTime() - Date.now();
        label = `until ${dt}`;
      }
    } else {
      ms = durationToMs(node.config);
      label = durationLabel(node.config);
    }
    if (ms <= 0) {
      await ctx.log('info', `Wait ${label || 'zero duration'} — passing through`, node.id);
      return passthrough(input);
    }
    if (ms > 10 * 60 * 1000) {
      const resumeAt = new Date(Date.now() + ms).toISOString();
      await ctx.log('info', `Wait ${label} — scheduling resume at ${resumeAt}`, node.id);
      await scheduleResume(ctx, node.id, resumeAt, input);
      throw new WaitError(`Waiting until ${resumeAt}`);
    }
    await ctx.log('info', `Wait ${label} — sleeping ${ms}ms`, node.id);
    await new Promise(r => setTimeout(r, ms));
    return passthrough(input);
  },

  // Read Schema ("Query"): reads the schema's records page by page and applies the step's filter
  // tree, sort, offset, max records, dedupe and field selection — what the builder preview shows.
  source: async (ctx, node) => {
    const c = node.config;
    const table = await resolveTable(ctx, str(c.schema) || str(c.table_name));
    const group = (c.filter_group ?? null) as FilterGroup | null;
    const filtering = hasConditions(group);
    const sortCol = safeColumn(c.sort_field);
    if (str(c.sort_field) && !sortCol) throw new Error(`Sort field "${str(c.sort_field)}" is not a valid column`);
    const ascending = str(c.sort_order) === 'asc';
    const wanted = Math.min(Math.max(1, Number(c.limit) || ctx.rowCap), ctx.rowCap);
    const offset = Math.max(0, Number(c.offset) || 0);
    const dedupeOn = c.deduplicate === true ? safeColumn(c.deduplicate_field) : null;
    const resolve = (v: string) => resolveTemplate(v, { runId: ctx.runId, startedAt: ctx.runStartedAt });
    const now = Date.now();
    const onError = str(c.on_error) || 'stop';
    const empty = async (why: string): Promise<ExecResult> => {
      await ctx.log('warn', `${why} — continuing with no records (On query error: Continue with empty result)`, node.id);
      return { out: { rows: [], truncated: false }, recordsIn: 0, recordsOut: 0, recordsFailed: 0 };
    };

    // Incremental (D-043): only records whose field is newer than the start of the last successful full run.
    let since: string | null = null;
    const incField = c.incremental === true ? safeColumn(str(c.incremental_field) || 'updated_at') : null;
    if (c.incremental === true && !incField) throw new Error(`Incremental field "${str(c.incremental_field)}" is not a valid column`);
    if (incField && ctx.run?.jobId) {
      const { data: last } = await ctx.supabase
        .from('data_job_runs')
        .select('started_at')
        .eq('job_id', ctx.run.jobId)
        .eq('status', 'succeeded')
        .eq('run_mode', 'full')
        .neq('id', ctx.runId)
        .not('started_at', 'is', null)
        .order('started_at', { ascending: false })
        .limit(1);
      since = (last?.[0] as { started_at?: string } | undefined)?.started_at ?? null;
      await ctx.log('info', since ? `Incremental: records with ${incField} after ${since} (last successful run)` : 'Incremental: first run, reading all records', node.id);
    }

    const kept: Row[] = [];
    const seen = new Set<string>();
    let scanned = 0;
    let skipped = 0;
    let exhausted = false;
    for (let from = 0; kept.length < wanted; from += SOURCE_PAGE) {
      if (scanned >= SOURCE_SCAN_CAP) break;
      let q = ctx.supabase.from(table).select('*').eq('tenant_id', ctx.tenantId).eq('environment', ctx.environment);
      if (incField && since) q = q.gt(incField, since);
      if (sortCol) q = q.order(sortCol, { ascending, nullsFirst: false });
      q = q.order('id', { ascending: true }).range(from, from + SOURCE_PAGE - 1);
      const { data, error } = await q;
      if (error) {
        if (sortCol && /column/i.test(error.message)) throw new Error(`Read ${table} failed: sort field "${sortCol}" does not exist`);
        if (incField && /column/i.test(error.message)) throw new Error(`Read ${table} failed: incremental field "${incField}" does not exist`);
        if (onError === 'continue_empty') return await empty(`Read ${table} failed: ${error.message}`);
        throw new Error(`Read ${table} failed: ${error.message}`);
      }
      const page = (data ?? []) as Row[];
      scanned += page.length;
      for (const row of page) {
        if (filtering && !matchesFilter(row, group!, now, resolve)) continue;
        if (dedupeOn) {
          const k = str(row[dedupeOn]);
          if (seen.has(k)) continue;
          seen.add(k);
        }
        if (skipped < offset) { skipped++; continue; }
        kept.push(row);
        if (kept.length >= wanted) break;
      }
      if (page.length < SOURCE_PAGE) { exhausted = true; break; }
    }

    const rows = pickFields(kept, c.selected_fields);
    const truncated = !exhausted && kept.length >= wanted;
    const parts = [`Read ${scanned.toLocaleString()} record(s) from ${table}`];
    if (filtering) parts.push(`${kept.length.toLocaleString()} matched the filter`);
    if (offset) parts.push(`first ${offset} skipped`);
    if (kept.length >= wanted && wanted < ctx.rowCap) parts.push(`stopped at the max of ${wanted.toLocaleString()}`);
    await ctx.log('info', parts.join(' · '), node.id);
    if (!exhausted && kept.length < wanted && scanned >= SOURCE_SCAN_CAP) {
      await ctx.log('warn', `Stopped scanning after ${SOURCE_SCAN_CAP.toLocaleString()} records: narrow the filter or raise the limit with support. Later records were not checked.`, node.id);
    }
    const endPath = !rows.length && str(c.on_empty) === 'end';
    if (!rows.length) {
      const what = filtering ? 'No records matched the filter' : since ? `No new records since ${since}` : `${table} has no records in ${ctx.environment}`;
      await ctx.log('warn', endPath ? `${what}: the workflow ends here on this path (When no records found: End workflow).` : `${what}, so the steps after this one get nobody.`, node.id);
    }
    return { out: { rows, truncated }, recordsIn: scanned, recordsOut: rows.length, recordsFailed: 0, checkpoint: endPath ? { end_path: true } : undefined };
  },

  // Read Audience (D-053): static member lists and rule-based audiences on plain fields.
  source_audience: (ctx, node) => runReadAudience(ctx, node, (ref) => resolveTable(ctx, ref)),

  // These steps have no server engine yet. Fail clearly instead of passing on nobody.
  source_query: async () => {
    throw new Error('The SQL Query step cannot run on the server yet. Use Read Schema with filters instead.');
  },
  source_db_query: async () => {
    throw new Error('The Database Query step cannot run on the server yet. Use Read Schema, or a connector sync into a schema, instead.');
  },

  // Filter (D-039, D-040): up to 8 paths, each an AND/OR rule tree like Read Schema's. A row takes the first path
  // whose rules it meets; the rest leave on "no_match" when the step emits it. Rows that match no path are not failures.
  filter: async (ctx, node, input) => {
    const paths = filterStepPaths(node.config);
    const resolve = (v: string) => resolveTemplate(v, { runId: ctx.runId, startedAt: ctx.runStartedAt });
    const now = Date.now();
    const buckets = new Map<string, Row[]>(paths.map((p) => [p.id, []]));
    const noMatch: Row[] = [];
    if (!paths.some((p) => hasConditions(p.group))) await ctx.log('warn', 'Filter has no rules yet, so every row passes.', node.id);
    for (const row of input.rows) {
      const id = routeFilterRow(row, paths, now, resolve);
      (id ? buckets.get(id)! : noMatch).push(row);
    }
    const matched = input.rows.length - noMatch.length;
    await ctx.log('info', `Filter: ${paths.map((p) => `${p.label} ${buckets.get(p.id)!.length}`).join(', ')}, no match ${noMatch.length} (of ${input.rows.length})`, node.id);
    const emitNoMatch = node.config.emit_no_match !== false && node.config.emit_no_match !== 'false';
    const branches: Record<string, { rows: Row[]; truncated: boolean }> = {};
    for (const p of paths) branches[p.id] = { rows: buckets.get(p.id)!, truncated: input.truncated };
    if (emitNoMatch) branches.no_match = { rows: noMatch, truncated: false };
    return {
      out: branches.match,
      branches,
      recordsIn: input.rows.length,
      recordsOut: matched,
      recordsFailed: 0,
      checkpoint: { no_match: noMatch.length },
    };
  },

  transform_map: async (ctx, node, input) => {
    const pairs = lines(node.config.mapping_text).map((l) => {
      const [src, dst] = l.split(/\s*(?:->|→|=>)\s*/);
      return { src: (src ?? '').trim(), dst: (dst ?? src ?? '').trim() };
    }).filter((p) => p.src && p.dst);
    const rows = input.rows.map((row) => {
      const next: Row = {};
      if ('id' in row) next.id = row.id;
      for (const p of pairs) next[p.dst] = row[p.src];
      return next;
    });
    await ctx.log('info', `Mapped ${pairs.length} field(s)`, node.id);
    return { out: { rows, truncated: input.truncated }, recordsIn: input.rows.length, recordsOut: rows.length, recordsFailed: 0 };
  },

  transform_expression: async (_c, node, input) => {
    const field = str(node.config.field);
    const outField = str(node.config.output_field) || field;
    const expr = str(node.config.expression);
    const rows = input.rows.map((row) => ({ ...row, [outField]: applyFx(expr, row[field]) }));
    return { out: { rows, truncated: input.truncated }, recordsIn: input.rows.length, recordsOut: rows.length, recordsFailed: 0 };
  },

  validate: async (ctx, node, input) => {
    const onFail = str(node.config.on_fail) || 'reject';
    const rules = lines(node.config.rules_text).map((l) => {
      const [field, rule, ...rest] = l.split(/\s+/);
      return { field, rule, arg: rest.join(' ') };
    });
    const check = (row: Row) =>
      rules.every(({ field, rule, arg }) => {
        const v = row[field];
        switch (rule) {
          case 'email_format': return EMAIL_RE.test(str(v));
          case 'not_empty': return str(v).trim() !== '';
          case 'is_number': return v !== '' && v !== null && !isNaN(Number(v));
          case 'regex': try { return new RegExp(arg).test(str(v)); } catch { return true; }
          default: return true;
        }
      });

    let failed = 0;
    const out: Row[] = [];
    for (const row of input.rows) {
      if (check(row)) { out.push(row); continue; }
      failed++;
      if (onFail === 'stop') throw new Error(`Validation failed on a row (rule set: ${rules.map((r) => r.rule).join(', ')})`);
      if (onFail === 'flag') out.push({ ...row, _dq_failed: true });
      // 'reject' → drop
    }
    await ctx.log(failed ? 'warn' : 'info', `Validation: ${failed} of ${input.rows.length} failed (${onFail})`, node.id);
    return { out: { rows: out, truncated: input.truncated }, recordsIn: input.rows.length, recordsOut: out.length, recordsFailed: failed };
  },

  // Deduplicate (D-037 / D-043): shared rule in row-steps.ts. Removed rows go to Duplicates when that output is on.
  transform_dedupe: async (ctx, node, input) => {
    const { kept, removed, keys } = dedupeRows(input.rows, node.config);
    const outputDuplicates = node.config.output_duplicates === true || node.config.output_duplicates === 'true';
    await ctx.log('info', `Deduplicated ${input.rows.length} → ${kept.length} kept, ${removed.length} duplicate(s) removed on ${keys.join(', ') || 'whole row'}`, node.id);
    const unique = { rows: kept, truncated: input.truncated };
    return {
      out: unique,
      branches: outputDuplicates ? { unique, duplicates: { rows: removed, truncated: false } } : undefined,
      recordsIn: input.rows.length,
      recordsOut: kept.length,
      // Duplicates are removed on purpose; they are not failures.
      recordsFailed: 0,
      checkpoint: { removed: removed.length },
    };
  },

  transform_aggregate: async (ctx, node, input) => {
    const out = aggregateRows(input.rows, node.config);
    await ctx.log('info', `Aggregated ${input.rows.length} rows into ${out.length} group(s)`, node.id);
    return { out: { rows: out, truncated: input.truncated }, recordsIn: input.rows.length, recordsOut: out.length, recordsFailed: 0 };
  },

  // Join: the left input with a second incoming link (two links; primary_source picks the left one) or, with one
  // link, with a schema of this workspace. Match on one or more column pairs; inner / left / right / full.
  transform_join: async (ctx, node, input) => {
    let streams = input.streams ?? [input.rows];
    let sources = input.streamSources ?? [];
    if (streams.length > 2) throw new Error(`Join takes 1 or 2 incoming links (it has ${streams.length})`);
    let right: Row[];
    let rightName: string;
    let truncated = input.truncated;
    if (streams.length === 2) {
      const primary = str(node.config.primary_source);
      if (primary && sources[1] === primary) { streams = [streams[1], streams[0]]; sources = [sources[1], sources[0]]; }
      right = streams[1];
      rightName = ctx.graph?.nodes.find((n) => n.id === sources[1]?.split(':')[0])?.label ?? 'the second input';
    } else {
      const table = await resolveTable(ctx, node.config.right_schema);
      const { data, error } = await ctx.supabase.from(table).select('*')
        .eq('tenant_id', ctx.tenantId).eq('environment', ctx.environment).limit(ctx.rowCap);
      if (error) throw new Error(`Join: could not read ${str(node.config.right_schema)}: ${error.message}`);
      right = (data ?? []) as Row[];
      rightName = str(node.config.right_schema);
      truncated = truncated || right.length >= ctx.rowCap;
    }
    const left = streams[0];
    const res = joinRows(left, right, node.config);
    const on = joinPairs(node.config).map((p) => (p.left === p.right ? p.left : `${p.left}=${p.right}`)).join(' + ');
    await ctx.log('info', `${str(node.config.join_type) || 'left'} join with ${rightName} on ${on}: ${res.matched} matched, ${res.leftOnly} left only, ${res.rightOnly} right only → ${res.rows.length} rows`, node.id);
    return { out: { rows: res.rows, truncated }, recordsIn: left.length, recordsOut: res.rows.length, recordsFailed: 0, checkpoint: { matched: res.matched, left_only: res.leftOnly, right_only: res.rightOnly } };
  },

  enrich_lookup: async (ctx, node, input) => {
    const table = await resolveTable(ctx, node.config.lookup_schema);
    const localKey = str(node.config.local_key) || 'id';
    const lookupKey = str(node.config.lookup_key) || 'id';
    const fields = str(node.config.fields)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const { data } = await ctx.supabase
      .from(table)
      .select('*')
      .eq('tenant_id', ctx.tenantId)
      .eq('environment', ctx.environment)
      .limit(ctx.rowCap);
    const index = new Map<string, Row>();
    for (const r of (data ?? []) as Row[]) index.set(str(r[lookupKey]), r);
    let hit = 0;
    const out = input.rows.map((row) => {
      const match = index.get(str(row[localKey]));
      if (!match) return row;
      hit++;
      const add: Row = {};
      for (const f of fields.length ? fields : Object.keys(match)) add[f] = match[f];
      return { ...row, ...add };
    });
    await ctx.log('info', `Lookup enriched ${hit}/${input.rows.length} row(s) from ${table}`, node.id);
    return { out: { rows: out, truncated: input.truncated }, recordsIn: input.rows.length, recordsOut: out.length, recordsFailed: input.rows.length - hit };
  },

  validate_schema: async (ctx, node, input) => {
    const key = str(node.config.schema);
    const { data: schema } = await ctx.supabase
      .from('schema_definitions')
      .select('id')
      .eq('tenant_id', ctx.tenantId)
      .eq('environment', ctx.environment)
      .or(`slug.eq.${key},name.eq.${key}`)
      .maybeSingle();
    let fields: Array<{ name: string; field_type: string; is_required: boolean }> = [];
    if (schema?.id) {
      const { data } = await ctx.supabase
        .from('schema_fields')
        .select('name, field_type, is_required')
        .eq('schema_id', schema.id);
      fields = (data ?? []) as typeof fields;
    }
    const strict = node.config.strict !== false;
    const typeOk = (v: unknown, t: string) => {
      if (v === null || v === undefined || v === '') return true;
      if (['number', 'integer', 'decimal', 'float'].includes(t)) return !isNaN(Number(v));
      if (['boolean', 'bool'].includes(t)) return typeof v === 'boolean' || v === 'true' || v === 'false';
      if (['timestamp', 'date', 'datetime'].includes(t)) return !isNaN(Date.parse(str(v)));
      return true;
    };
    let failed = 0;
    const out = input.rows.filter((row) => {
      const ok = fields.every((f) => {
        if (f.is_required && (row[f.name] === undefined || row[f.name] === null || row[f.name] === '')) return false;
        return !strict || typeOk(row[f.name], f.field_type);
      });
      if (!ok) failed++;
      return ok || !strict ? ok : false;
    });
    await ctx.log(failed ? 'warn' : 'info', `Schema check: ${failed}/${input.rows.length} row(s) failed`, node.id);
    return { out: { rows: out, truncated: input.truncated }, recordsIn: input.rows.length, recordsOut: out.length, recordsFailed: failed };
  },

  validate_anomaly: async (ctx, node, input) => {
    const field = str(node.config.field);
    const method = str(node.config.method) || 'zscore';
    const threshold = Number(node.config.threshold) || 3;
    const nums = input.rows.map((r) => Number(r[field])).filter((n) => !isNaN(n));
    if (nums.length < 3) {
      await ctx.log('info', `Anomaly check on '${field}' skipped — not enough numeric values`, node.id);
      return { out: input, recordsIn: input.rows.length, recordsOut: input.rows.length, recordsFailed: 0 };
    }
    const mean = nums.reduce((a, b) => a + b, 0) / nums.length;
    const sd = Math.sqrt(nums.reduce((a, b) => a + (b - mean) ** 2, 0) / nums.length) || 1;
    const sorted = [...nums].sort((a, b) => a - b);
    const q1 = sorted[Math.floor(sorted.length * 0.25)];
    const q3 = sorted[Math.floor(sorted.length * 0.75)];
    const iqr = q3 - q1 || 1;
    const isOutlier = (v: number) =>
      method === 'iqr' ? v < q1 - threshold * iqr || v > q3 + threshold * iqr : Math.abs((v - mean) / sd) > threshold;
    let flagged = 0;
    const out = input.rows.map((row) => {
      const v = Number(row[field]);
      if (!isNaN(v) && isOutlier(v)) {
        flagged++;
        return { ...row, _anomaly: true };
      }
      return row;
    });
    await ctx.log(flagged ? 'warn' : 'info', `Anomaly (${method}) flagged ${flagged}/${input.rows.length} on '${field}'`, node.id);
    return { out: { rows: out, truncated: input.truncated }, recordsIn: input.rows.length, recordsOut: out.length, recordsFailed: flagged };
  },

  // HTTP Request (D-043): public http(s) addresses only, no redirects, timeout + retries from the step.
  source_api: async (ctx, node) => {
    const c = node.config;
    const rawUrl = str(c.url).trim();
    if (!rawUrl) throw new Error('HTTP Request: set the API URL');
    const method = (str(c.method) || 'GET').toUpperCase();
    if (!['GET', 'POST'].includes(method)) throw new Error(`HTTP Request: method ${method} is not allowed for reading data (use GET or POST)`);
    let headers: Record<string, string> = { Accept: 'application/json' };
    const rawHeaders = str(c.headers).trim();
    if (rawHeaders && rawHeaders !== '{}') {
      let h: unknown;
      try { h = JSON.parse(rawHeaders); } catch { throw new Error('HTTP Request: Headers must be JSON, e.g. {"Authorization": "Bearer …"}'); }
      if (!h || typeof h !== 'object' || Array.isArray(h)) throw new Error('HTTP Request: Headers must be a JSON object');
      for (const [k, v] of Object.entries(h as Record<string, unknown>)) headers[k] = str(v);
    }
    // {{vars.NAME}} (D-046): secrets in Headers only.
    const vars = await loadStepVars(ctx.supabase, ctx.tenantId, ctx.environment, { headerTexts: Object.values(headers), otherTexts: [rawUrl] })
      .catch((e) => { throw new Error(`HTTP Request: ${e instanceof Error ? e.message : e}`); });
    headers = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, fillVars(v, vars)]));
    const url = resolveTemplate(fillVars(rawUrl, vars), { runId: ctx.runId, startedAt: ctx.runStartedAt }).trim();
    const timeoutMs = Math.min(Math.max(Number(c.timeout) || 30, 1), 60) * 1000;
    const retries = Math.min(Math.max(Math.trunc(Number(c.retry_count ?? 2)) || 0, 0), 5);
    const pagination = str(c.pagination) || 'none';
    const hostChecks = new Map<string, string>();

    const fetchJson = async (target: string): Promise<unknown> => {
      try { await assertSafeUrl(target, hostChecks); } catch (e) { throw new Error(`HTTP Request: ${e instanceof Error ? e.message : e}`); }
      let lastErr = '';
      for (let attempt = 0; attempt <= retries; attempt++) {
        if (attempt) await new Promise((r) => setTimeout(r, 500 * 2 ** (attempt - 1)));
        let res: Response;
        try {
          res = await fetch(target, { method, headers, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
        } catch (e) {
          lastErr = e instanceof Error && e.name === 'TimeoutError' ? `no answer within ${timeoutMs / 1000}s` : `could not connect (${e instanceof Error ? e.message : e})`;
          continue;
        }
        if (res.status >= 300 && res.status < 400) throw new Error(`HTTP Request: ${target} redirects (HTTP ${res.status}); use the final address`);
        if (res.status === 429 || res.status >= 500) { lastErr = `HTTP ${res.status}`; continue; }
        if (!res.ok) throw new Error(`HTTP Request: ${method} ${target} → HTTP ${res.status}`);
        const textBody = await res.text();
        try { return JSON.parse(textBody); } catch { throw new Error(`HTTP Request: ${target} did not return JSON`); }
      }
      throw new Error(`HTTP Request: ${method} ${target} failed after ${retries + 1} attempt(s): ${lastErr}`);
    };

    const rows: Row[] = [];
    let next: string | null = url;
    let page = 0;
    while (next && page < 20 && rows.length < ctx.rowCap) {
      page++;
      const body = await fetchJson(next);
      const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
      const batch: unknown[] = Array.isArray(body) ? body : Array.isArray(b.data) ? b.data : Array.isArray(b.results) ? b.results : [body];
      for (const item of batch) if (item && typeof item === 'object' && !Array.isArray(item)) rows.push(item as Row);
      const u = new URL(url);
      if (pagination === 'cursor' && b.next_cursor) { u.searchParams.set('cursor', String(b.next_cursor)); next = u.toString(); }
      else if (pagination === 'page' && batch.length) { u.searchParams.set('page', String(page + 1)); next = u.toString(); }
      else if (pagination === 'offset' && batch.length) { u.searchParams.set('offset', String(rows.length)); next = u.toString(); }
      else next = null;
    }
    await ctx.log('info', `Fetched ${rows.length} record(s) from ${url} (${page} page(s))`, node.id);
    return { out: { rows: rows.slice(0, ctx.rowCap), truncated: rows.length >= ctx.rowCap }, recordsIn: 0, recordsOut: Math.min(rows.length, ctx.rowCap), recordsFailed: 0 };
  },

  target: async (ctx, node, input) => {
    const table = await resolveTable(ctx, node.config.schema, 'write');
    const matchKey = str(node.config.match_key) || 'id';
    const rows = input.rows.map((r) => ({ ...r, tenant_id: ctx.tenantId, environment: ctx.environment }));
    let written = 0;
    for (let i = 0; i < rows.length; i += 500) {
      const batch = rows.slice(i, i + 500);
      const { error } = await ctx.supabase.from(table).upsert(batch, { onConflict: matchKey, ignoreDuplicates: false });
      if (error) throw new Error(`Write ${table} failed: ${error.message}`);
      written += batch.length;
      await ctx.log('debug', `Upserted ${written}/${rows.length} into ${table}`, node.id);
    }
    await ctx.log('info', `Wrote ${written} row(s) to ${table} (upsert on ${matchKey})`, node.id);
    return { out: { rows: input.rows, truncated: input.truncated }, recordsIn: input.rows.length, recordsOut: written, recordsFailed: 0 };
  },

  // Database Write (D-032; Configure popup D-058): db-write.ts. Inbound data or a table of this workspace;
  // insert / update / insert or update / delete, reconcile keys with case option, mapped columns with transforms.
  action_db_write: (ctx, node, input) => runDatabaseWrite(ctx, node, input, async (schema) => {
    const table = await resolveTable(ctx, schema, 'write');
    const info = await schemaFieldInfo(ctx, schema).catch(() => ({ columns: [] as string[], primaryKeys: [] as string[] }));
    return { table, ...info };
  }),

  target_export: (ctx, node, input) => exportFile(ctx, node, input),
  action_export: (ctx, node, input) => exportFile(ctx, node, input),

  target_webhook: (ctx, node, input) => callWebhook(ctx, node, input),
  action_webhook: (ctx, node, input) => callWebhook(ctx, node, input),
  action_http: (ctx, node, input) => callWebhook(ctx, node, input),

  action_push: (ctx, node, input) => executeCampaignPush(ctx, node, input),
  action_audience: (ctx, node, input) => runAudienceStep(ctx, node, input),

  branch_if: async (_c, node, input) => {
    const field = str(node.config.field);
    const op = str(node.config.operator) || 'equals';
    const value = str(node.config.value);
    const yes: Row[] = [];
    const no: Row[] = [];
    for (const row of input.rows) (compare(op, row[field], value) ? yes : no).push(row);
    return {
      out: { rows: yes, truncated: input.truncated },
      branches: { true: { rows: yes, truncated: input.truncated }, false: { rows: no, truncated: input.truncated } },
      recordsIn: input.rows.length,
      recordsOut: yes.length,
      recordsFailed: 0,
    };
  },

  transform_split: async (ctx, node, input) => {
    const streams = splitStreamOutputs(node.config);
    if (streams) {
      // Every row goes to every stream; each stream gets its own copies so one branch never changes another's rows.
      await ctx.log('info', `Copied ${input.rows.length} row(s) to ${streams.length} streams: ${streams.map((s) => s.label).join(', ')}`, node.id);
      return {
        out: { rows: input.rows, truncated: input.truncated },
        branches: Object.fromEntries(streams.map((s) => [s.id, { rows: input.rows.map((r) => ({ ...r })), truncated: input.truncated }])),
        recordsIn: input.rows.length,
        recordsOut: input.rows.length,
        recordsFailed: 0,
      };
    }
    const { match, other } = splitRows(input.rows, node.config);
    await ctx.log('info', `Split on "${str(node.config.field)}": ${match.length} match, ${other.length} other`, node.id);
    return {
      out: { rows: match, truncated: input.truncated },
      branches: { match: { rows: match, truncated: input.truncated }, other: { rows: other, truncated: input.truncated } },
      recordsIn: input.rows.length,
      recordsOut: match.length,
      recordsFailed: 0,
    };
  },

  /* ---- D-041: steps that were silently passed through before ---- */

  transform_select: async (ctx, node, input) => {
    const rows = selectFields(input.rows, node.config);
    await ctx.log('info', `${node.config.exclude === true ? 'Removed' : 'Kept'} columns on ${rows.length} row(s)`, node.id);
    return rowsResult(input, rows);
  },
  transform_format: async (ctx, node, input) => {
    const rows = formatRows(input.rows, node.config);
    await ctx.log('info', `Formatted "${str(node.config.field)}" (${str(node.config.operation) || 'lowercase'}) on ${rows.length} row(s)`, node.id);
    return rowsResult(input, rows);
  },
  // Union / Intersection: inputs are checked first (identity column, field names, value types, strict columns).
  // Union: exactly two inputs with the same structure; the primary input's row wins when a person is in both.
  set_union: async (ctx, node, input) => {
    let streams = input.streams ?? [input.rows];
    let sources = input.streamSources ?? [];
    if (streams.length !== 2) throw new Error(`Union takes exactly 2 incoming links (it has ${streams.length})`);
    const primary = str(node.config.primary_source);
    if (primary && sources[1] === primary) { streams = [streams[1], streams[0]]; sources = [sources[1], sources[0]]; }
    const { keys, issues, columns } = await checkedSetInputs(ctx, node, streams, 'Union', sources);
    const res = unionStreams(streams, { ...node.config, key_fields: keys });
    const rows = alignColumns(res.rows, columns);
    await ctx.log('info', `Union of ${streams.length} input(s)${keys.length ? ` by ${keys.join(', ')}` : ''}: ${rows.length} row(s)${res.duplicates ? `, ${res.duplicates} duplicate(s) removed` : ''}${issues.length ? ` · ${issues.length} warning(s)` : ''}`, node.id);
    return rowsResult(input, rows);
  },
  // Intersection: exactly two inputs with the same structure; only the people found in both go ahead, with the
  // primary input's row.
  set_intersection: async (ctx, node, input) => {
    let streams = input.streams ?? [input.rows];
    let sources = input.streamSources ?? [];
    if (streams.length !== 2) throw new Error(`Intersection takes exactly 2 incoming links (it has ${streams.length})`);
    const primary = str(node.config.primary_source);
    if (primary && sources[1] === primary) { streams = [streams[1], streams[0]]; sources = [sources[1], sources[0]]; }
    const { keys, issues, columns } = await checkedSetInputs(ctx, node, streams, 'Intersection', sources);
    const rows = alignColumns(intersectStreams(streams, { ...node.config, key_fields: keys }), columns);
    await ctx.log('info', `Intersection of ${streams.length} inputs by ${keys.join(', ')}: ${rows.length} of ${streams[0].length} row(s) are in all of them${issues.length ? ` · ${issues.length} warning(s)` : ''}`, node.id);
    return rowsResult(input, rows);
  },
  // Exclusion: exactly two inputs; the primary set minus anyone found in the exclusion set (same identity columns).
  // Removed people go to the "excluded" output.
  set_exclusion: async (ctx, node, input) => {
    let streams = input.streams ?? [input.rows];
    let sources = input.streamSources ?? [];
    if (streams.length !== 2) throw new Error(`Exclusion takes exactly 2 incoming links: the primary set and the exclusion set (it has ${streams.length})`);
    const primary = str(node.config.primary_source);
    if (primary && sources[1] === primary) { streams = [streams[1], streams[0]]; sources = [sources[1], sources[0]]; }
    const { keys } = await checkedSetInputs(ctx, node, streams, 'Exclusion', sources);
    const { kept, excluded } = excludeStreams(streams, { ...node.config, key_fields: keys });
    await ctx.log('info', `Exclusion by ${keys.join(' + ')}: kept ${kept.length}, removed ${excluded.length} found in the exclusion set`, node.id);
    return {
      out: { rows: kept, truncated: input.truncated },
      branches: { excluded: { rows: excluded, truncated: input.truncated } },
      recordsIn: streams[0].length,
      recordsOut: kept.length,
      recordsFailed: 0,
      checkpoint: { excluded: excluded.length },
    };
  },
  decision_eligibility: async (ctx, node, input) => {
    const { eligible, ineligible, rules } = splitEligible(input.rows, node.config);
    await ctx.log('info', `Eligibility (${rules} rule(s)): ${eligible.length} eligible, ${ineligible.length} not`, node.id);
    return {
      out: { rows: eligible, truncated: input.truncated },
      branches: { eligible: { rows: eligible, truncated: input.truncated }, ineligible: { rows: ineligible, truncated: input.truncated } },
      recordsIn: input.rows.length,
      recordsOut: eligible.length,
      recordsFailed: 0,
      checkpoint: { ineligible: ineligible.length },
    };
  },
  decision_score: async (ctx, node, input) => {
    const rows = scoreRows(input.rows, node.config);
    await ctx.log('info', `Scored ${rows.length} row(s) into "${str(node.config.output_field) || 'score'}"`, node.id);
    return rowsResult(input, rows);
  },
  flow_batch: async (ctx, node, input) => {
    const { rows, batches, size } = batchRows(input.rows, node.config);
    await ctx.log('info', `${rows.length} row(s) in ${batches} batch(es) of up to ${size}`, node.id);
    return rowsResult(input, rows);
  },

  // Lookup: adds one column from a reference schema, matched on a key (case-insensitive).
  transform_lookup: async (ctx, node, input) => {
    const c = node.config;
    const localKey = str(c.local_key).trim();
    const lookupKey = safeColumn(str(c.lookup_key).trim() || localKey);
    const returnField = safeColumn(str(c.return_field).trim());
    if (!localKey) throw new Error('Lookup: pick the column to match on (Local key)');
    if (!lookupKey) throw new Error('Lookup: the lookup key is not a valid column name');
    if (!returnField) throw new Error('Lookup: set the column to bring back (Return field)');
    const table = await resolveTable(ctx, c.lookup_table);
    const wanted = Array.from(new Set(input.rows.map((r) => str(r[localKey]).trim()).filter(Boolean)));
    const index = new Map<string, unknown>();
    for (let i = 0; i < wanted.length; i += 200) {
      const { data, error } = await ctx.supabase
        .from(table)
        .select(`${lookupKey},${returnField}`)
        .eq('tenant_id', ctx.tenantId)
        .eq('environment', ctx.environment)
        .in(lookupKey, wanted.slice(i, i + 200));
      if (error) throw new Error(`Lookup failed: ${error.message}`);
      for (const r of (data ?? []) as Row[]) {
        const k = str(r[lookupKey]).trim().toLowerCase();
        if (!index.has(k)) index.set(k, r[returnField]);
      }
    }
    const fallback = str(c.default_value);
    let found = 0;
    const rows = input.rows.map((r) => {
      const k = str(r[localKey]).trim().toLowerCase();
      if (k && index.has(k)) { found++; return { ...r, [returnField]: index.get(k) }; }
      return { ...r, [returnField]: fallback === '' ? null : fallback };
    });
    await ctx.log('info', `Lookup in ${table}: found ${found} of ${rows.length} row(s)`, node.id);
    return { ...rowsResult(input, rows), checkpoint: { found, missing: rows.length - found } };
  },

  // Frequency Cap: counts what each person was actually sent (customer_delivery_log) in the last day,
  // 7 days and 30 days. Over any limit → Capped. A limit of 0 or empty means no limit.
  // Suppression (D-042): removes people on the exclusion list for the channel and, when asked, people
  // without marketing consent. Same lookup and rule as the builder preview (row-steps.ts).
  decision_suppression: async (ctx, node, input) => {
    const facts = await loadSuppressionFacts(ctx.supabase as unknown as LookupClient, ctx, input.rows, node.config);
    const { pass, suppressed, byReason } = suppressRows(input.rows, node.config, facts);
    const why = Object.entries(byReason).map(([k, n]) => `${k} ${n}`).join(', ');
    await ctx.log('info', `Suppression (${str(node.config.channel) || 'all'}): ${pass.length} pass, ${suppressed.length} suppressed${why ? ` (${why})` : ''}`, node.id);
    return {
      out: { rows: pass, truncated: input.truncated },
      branches: { pass: { rows: pass, truncated: input.truncated }, suppressed: { rows: suppressed, truncated: input.truncated } },
      recordsIn: input.rows.length,
      recordsOut: pass.length,
      recordsFailed: 0,
      checkpoint: { suppressed: suppressed.length, by_reason: byReason },
    };
  },

  // Engagement: people who received / clicked messages (customer_delivery_log) in a time window, by campaign and
  // channel. Engaged → first output; everyone else → Not engaged (the complement).
  decision_engagement: async (ctx, node, input) => {
    const set = engagementSettings(node.config);
    const ids = await engagementCustomerIds(ctx, input.rows, set.matchColumn);
    const known = Array.from(new Set(ids.filter((x): x is string => Boolean(x))));
    // Campaigns: picked ones plus those whose name contains the typed text.
    let campaigns = [...set.campaignIds];
    let textMatched = 0;
    if (set.campaignText) {
      const like = `%${set.campaignText.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      const { data, error } = await ctx.supabase.from('journeys').select('id, settings')
        .eq('tenant_id', ctx.tenantId).eq('environment', ctx.environment).ilike('name', like).limit(500);
      if (error) throw new Error(`Engagement could not look up campaigns: ${error.message}`);
      const found = ((data ?? []) as Row[]).filter((j) => str((j.settings as Row | null)?.journey_type) === 'campaign').map((j) => str(j.id));
      textMatched = found.length;
      campaigns = Array.from(new Set([...campaigns, ...found]));
    }
    const campaignFilter = set.campaignIds.length > 0 || set.campaignText !== '';
    // Delivery name text: only deliveries whose name contains it (inside the campaigns above, if any).
    let deliveries: string[] = [];
    if (set.deliveryText && !(campaignFilter && campaigns.length === 0)) {
      const like = `%${set.deliveryText.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      let dq = ctx.supabase.from('deliveries').select('id')
        .eq('tenant_id', ctx.tenantId).eq('environment', ctx.environment).ilike('name', like).limit(2000);
      if (campaigns.length) dq = dq.in('campaign_id', campaigns);
      const { data, error } = await dq;
      if (error) throw new Error(`Engagement could not look up deliveries: ${error.message}`);
      deliveries = ((data ?? []) as Row[]).map((d) => str(d.id));
    }
    const noCampaign = (campaignFilter && campaigns.length === 0) || (set.deliveryText !== '' && deliveries.length === 0);
    const counts = new Map<string, number>();
    if (!noCampaign) {
      for (let i = 0; i < known.length; i += 200) {
        let q = ctx.supabase.from('customer_delivery_log').select('customer_id')
          .eq('tenant_id', ctx.tenantId).eq('environment', ctx.environment)
          .in('customer_id', known.slice(i, i + 200)).in('status', ENGAGEMENT_STATUSES[set.action])
          .gte('timestamp', set.from).limit(100_000);
        if (set.to) q = q.lte('timestamp', set.to);
        if (set.channels.length) q = q.in('channel', engagementChannelValues(set.channels));
        if (deliveries.length) q = q.in('delivery_id', deliveries);
        else if (campaigns.length) q = q.in('campaign_id', campaigns);
        const { data, error } = await q;
        if (error) throw new Error(`Engagement could not read message history: ${error.message}`);
        for (const r of (data ?? []) as Row[]) { const id = str(r.customer_id).toLowerCase(); counts.set(id, (counts.get(id) ?? 0) + 1); }
      }
    }
    const engaged: Row[] = [];
    const notEngaged: Row[] = [];
    input.rows.forEach((row, i) => {
      const n = ids[i] ? counts.get(ids[i] as string) ?? 0 : 0;
      const out: Row = set.saveAs ? { ...row, [set.saveAs]: n } : row;
      (n >= set.minCount ? engaged : notEngaged).push(out);
    });
    const unknown = ids.filter((x) => !x).length;
    await ctx.log('info', `Engagement: ${describeEngagement(node.config)} → ${engaged.length} engaged, ${notEngaged.length} not engaged${set.campaignText ? ` (${textMatched} campaign(s) named "${set.campaignText}")` : ''}${set.deliveryText ? ` (${deliveries.length} deliveries named "${set.deliveryText}")` : ''}${unknown ? `, ${unknown} row(s) not linked to a customer` : ''}`, node.id);
    return {
      out: { rows: engaged, truncated: input.truncated },
      branches: { engaged: { rows: engaged, truncated: input.truncated }, not_engaged: { rows: notEngaged, truncated: input.truncated } },
      recordsIn: input.rows.length, recordsOut: engaged.length, recordsFailed: 0,
      checkpoint: { engaged: engaged.length, not_engaged: notEngaged.length, unknown },
    };
  },

  decision_freq_cap: async (ctx, node, input) => {
    const c = node.config;
    const limit = (v: unknown) => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n > 0 ? n : null; };
    const maxDay = limit(c.max_per_day);
    const maxWeek = limit(c.max_per_week);
    const maxMonth = limit(c.max_per_month);
    const channel = str(c.channel) || 'all';
    const channels = channel === 'push' ? ['web_push', 'push'] : channel === 'all' ? null : [channel];
    const idOf = (r: Row) => str(Object.prototype.hasOwnProperty.call(r, 'customer_id') ? r.customer_id : r.id).trim().toLowerCase();
    const ids = Array.from(new Set(input.rows.map(idOf).filter((id) => CUSTOMER_ID_RE.test(id))));
    const now = Date.now();
    const counts = new Map<string, { d: number; w: number; m: number }>();
    if (maxDay || maxWeek || maxMonth) {
      const since = new Date(now - 30 * 86_400_000).toISOString();
      for (let i = 0; i < ids.length; i += 200) {
        let q = ctx.supabase
          .from('customer_delivery_log')
          .select('customer_id,timestamp')
          .eq('tenant_id', ctx.tenantId)
          .eq('environment', ctx.environment)
          .in('customer_id', ids.slice(i, i + 200))
          .in('status', SENT_STATUSES)
          .gte('timestamp', since)
          .limit(50_000);
        if (channels) q = q.in('channel', channels);
        const { data, error } = await q;
        if (error) throw new Error(`Frequency cap could not read send history: ${error.message}`);
        for (const r of (data ?? []) as Row[]) {
          const id = str(r.customer_id).toLowerCase();
          const age = now - new Date(str(r.timestamp)).getTime();
          const cur = counts.get(id) ?? { d: 0, w: 0, m: 0 };
          cur.m++;
          if (age <= 7 * 86_400_000) cur.w++;
          if (age <= 86_400_000) cur.d++;
          counts.set(id, cur);
        }
      }
    }
    const pass: Row[] = [];
    const capped: Row[] = [];
    for (const r of input.rows) {
      const n = counts.get(idOf(r));
      const reason = !n ? ''
        : maxDay && n.d >= maxDay ? `${n.d} sent today (limit ${maxDay})`
        : maxWeek && n.w >= maxWeek ? `${n.w} sent in 7 days (limit ${maxWeek})`
        : maxMonth && n.m >= maxMonth ? `${n.m} sent in 30 days (limit ${maxMonth})`
        : '';
      if (reason) capped.push({ ...r, _capped_reason: reason });
      else pass.push(r);
    }
    await ctx.log('info', `Frequency cap (${channel}): ${pass.length} pass, ${capped.length} capped`, node.id);
    return {
      out: { rows: pass, truncated: input.truncated },
      branches: { pass: { rows: pass, truncated: input.truncated }, capped: { rows: capped, truncated: input.truncated } },
      recordsIn: input.rows.length,
      recordsOut: pass.length,
      recordsFailed: 0,
      checkpoint: { capped: capped.length },
    };
  },
};

export function getExecutor(type: string): Executor | null {
  return EXECUTORS[type] ?? null;
}

/** Per-column profile for a preview sample: inferred type, null %, distinct, samples. */
export function profileRows(rows: Row[]): Array<{
  column: string;
  type: string;
  nullPct: number;
  distinct: number;
  samples: string[];
}> {
  const columns = Array.from(new Set(rows.flatMap((r) => Object.keys(r))));
  return columns.map((col) => {
    const values = rows.map((r) => r[col]);
    const nonNull = values.filter((v) => v !== null && v !== undefined && v !== '');
    const distinct = new Set(nonNull.map((v) => str(v))).size;
    const type = inferType(nonNull);
    return {
      column: col,
      type,
      nullPct: rows.length ? Math.round(((rows.length - nonNull.length) / rows.length) * 100) : 0,
      distinct,
      samples: Array.from(new Set(nonNull.map((v) => str(v)))).slice(0, 3),
    };
  });
}

function inferType(values: unknown[]): string {
  if (!values.length) return 'unknown';
  const sample = values.slice(0, 50);
  if (sample.every((v) => typeof v === 'boolean' || v === 'true' || v === 'false')) return 'boolean';
  if (sample.every((v) => v !== '' && !isNaN(Number(v)))) return 'number';
  if (sample.every((v) => !isNaN(Date.parse(str(v))) && /\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4}/.test(str(v))))
    return 'date';
  return 'string';
}

export { EMPTY };
