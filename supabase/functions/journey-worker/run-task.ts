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
  if (name === 'failed') return { out: 'failed', vars, error: plain(got._webhook_error) || notes[0]?.slice(0, 400) || plain(got._ai_error) || 'The step failed', retry: false };
  if (task.kind === 'best_offer') return { out: name === 'offer' ? 'offer' : 'no_offer', vars, error: null, retry: false };
  if (task.kind === 'ai_classify') {
    if (name === 'unsure') return { out: 'unsure', vars, error: null, retry: false };
    return { out: `cat:${plain(got[plain(task.config.output_field) || 'category'])}`, vars, error: null, retry: false };
  }
  return { out: 'done', vars, error: null, retry: false };
}
