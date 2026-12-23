// One journey task: the workflow step's own code, run for one person (D-072).
// Kept apart from index.ts so tests can run it without a server.

type Row = Record<string, unknown>;
export type Task = {
  id: string; token: string; tenant_id: string; environment: string; journey_id: string; instance_id: string;
  node_id: string; kind: 'webhook' | 'ai_generate' | 'ai_classify' | 'best_offer'; label: string | null; config: Row; attempt: number; row: Row;
};
export type TaskResult = { out: string; vars: Row; error: string | null; retry: boolean };
type Result = { branches?: Record<string, { rows: Row[] }>; out: { rows: Row[] } };
type Exec = (ctx: never, node: never, input: never) => Promise<unknown>;

const STEP: Record<Task['kind'], string> = { webhook: 'action_webhook', ai_generate: 'ai_generate', ai_classify: 'ai_classify', best_offer: 'decision_engine' };
const PRIVATE = ['tenant_id', 'environment', 'deleted_at', 'status', 'global_consent'];
const plain = (v: unknown) => (v === null || v === undefined ? '' : String(v)).trim();

/** A webhook's JSON answer as journey values: {"coupon":{"code":"A"}} → webhook.coupon.code, and webhook / webhook.coupon as JSON.
 *  The same rules as journey__flat (SQL 181): 100 values, 5 levels, 10 of a list, names of at most 64 characters. */
export function flattenAnswer(name: string, value: unknown): Row {
  const out: Row = {};
  let level: [string, unknown][] = value && typeof value === 'object' ? [[name, value]] : [];
  for (let depth = 0; depth <= 5 && level.length; depth++) {
    const next: [string, unknown][] = [];
    for (const [path, v] of level) {
      if (v === null || v === undefined) continue;
      if (typeof v !== 'object') { if (Object.keys(out).length < 100) out[path] = String(v).slice(0, 1000); continue; }
      const inside: [string, unknown][] = Array.isArray(v) ? v.slice(0, 10).map((x, i) => [String(i), x]) : Object.entries(v);
      if (inside.length && Object.keys(out).length < 100 && JSON.stringify(v).length <= 4000) out[path] = v;
      for (const [k, x] of inside) if (/^[A-Za-z0-9_]{1,50}$/.test(k) && path.length + 1 + k.length <= 64) next.push([`${path}.${k}`, x]);
    }
    level = next;
  }
  return out;
}

export async function runTask(task: Task, supabase: unknown, getExecutor: (type: string) => Exec | null): Promise<TaskResult> {
  const type = STEP[task.kind];
  const exec = type ? getExecutor(type) : null;
  if (!exec) return { out: 'failed', vars: {}, error: 'This step is not supported by the worker', retry: false };

  const row: Row = { ...task.row };
  for (const k of PRIVATE) delete row[k];
  const node = { id: task.node_id, type, label: task.label ?? task.kind, disabled: false, config: { ...task.config, ...(task.kind === 'best_offer' ? { customer_field: 'customer_id' } : {}) } };
  const notes: string[] = [];
  const ctx = {
    supabase, tenantId: task.tenant_id, environment: task.environment,
    // One id per person and visit: the webhook's Idempotency-Key and the AI charge stay the same on a retry.
    runId: task.instance_id, runStartedAt: new Date().toISOString(), rowCap: 1, graph: { nodes: [node], edges: [] },
    log: (level: string, message: string) => { if (level === 'warn' || level === 'error') notes.push(message); return Promise.resolve(); },
  };

  let res: Result;
  try {
    res = (await exec(ctx as never, node as never, { rows: [row], truncated: false } as never)) as Result;
  } catch (e) {
    // Thrown before the call was made (settings, missing key or credits, database away): worth another try.
    return { out: 'failed', vars: {}, error: (e instanceof Error ? e.message : String(e)).slice(0, 400), retry: true };
  }

  const branch = Object.entries(res.branches ?? { done: res.out }).find(([, b]) => b.rows.length > 0);
  if (!branch) return { out: 'failed', vars: {}, error: notes[0]?.slice(0, 400) ?? 'The step returned nothing', retry: false };
  const [name, { rows: [got] }] = branch;

  // What the step added becomes journey values for later steps. Names starting with "_" are internal.
  const vars: Row = {};
  for (const [k, v] of Object.entries(got)) {
    if (k.startsWith('_') || !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(k) || v === row[k]) continue;
    vars[k] = typeof v === 'string' ? v.slice(0, 4000) : v;
  }
  if (task.kind === 'webhook' && got._webhook_response) {
    const { status, body } = got._webhook_response as { status: number; body: unknown };
    const as = plain(task.config.save_as) || 'webhook';
    Object.assign(vars, flattenAnswer(as, Array.isArray(body) ? { items: body } : body), { [`${as}.http_status`]: status });
  }
  if (name === 'failed') return { out: 'failed', vars, error: plain(got._webhook_error) || notes[0]?.slice(0, 400) || plain(got._ai_error) || 'The step failed', retry: false };
  if (task.kind === 'best_offer') return { out: name === 'offer' || name === 'holdout' ? name : 'no_offer', vars, error: null, retry: false };
  if (task.kind === 'ai_classify') {
    if (name === 'unsure') return { out: 'unsure', vars, error: null, retry: false };
    return { out: `cat:${plain(got[plain(task.config.output_field) || 'category'])}`, vars, error: null, retry: false };
  }
  return { out: 'done', vars, error: null, retry: false };
}
