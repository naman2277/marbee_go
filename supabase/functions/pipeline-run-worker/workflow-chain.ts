// Workflow Finished trigger (trigger_workflow) — D-048, plan D-044 S4.
//
// When a full run of workflow A finishes, every started workflow in the same workspace whose enabled
// "Workflow Finished" step points at A gets a queued run (trigger_source 'workflow') of its published version.
// No SQL: like webhook-trigger, the match is found in the workflows' JSON, here scoped to one workspace.
// Loops: a workflow never starts itself, a chain never revisits a workflow, and a chain stops at
// MAX_CHAIN_DEPTH. The started run's first row is the finished run's facts (no customer data is passed).

import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';

export const MAX_CHAIN_DEPTH = 5;
export const CHAIN_RUN_ON = ['succeeded', 'succeeded_or_partial', 'finished'] as const;
type RunOn = (typeof CHAIN_RUN_ON)[number];

const CHAIN_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const chainTxt = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim());

/** The chain this run belongs to (from its trigger payload); a run started any other way is depth 0. */
export function chainOf(payload: unknown): { depth: number; path: string[] } {
  const c = (payload && typeof payload === 'object' ? (payload as Record<string, unknown>)._chain : null) as
    | { depth?: unknown; path?: unknown } | null;
  const depth = Math.max(0, Math.trunc(Number(c?.depth) || 0));
  const path = Array.isArray(c?.path) ? (c!.path as unknown[]).map(chainTxt).filter(Boolean) : [];
  return { depth, path };
}

/** Does a finished run with this status start the step? */
export function runOnMatches(runOn: unknown, status: string): boolean {
  const r = (chainTxt(runOn) || 'succeeded') as RunOn;
  if (r === 'finished') return ['succeeded', 'partial', 'failed'].includes(status);
  if (r === 'succeeded_or_partial') return status === 'succeeded' || status === 'partial';
  return status === 'succeeded';
}

type JobRow = { id: string; name?: string; workflow_json?: unknown; current_version?: number | null };
type StepRow = { id: string; disabled?: boolean; data?: { stepType?: string; disabled?: boolean; config?: Record<string, unknown> }; type?: string; config?: Record<string, unknown> };

/** Workflows (other than the source) with an enabled Workflow Finished step for `sourceJobId` that fires on `status`. */
export function downstreamOf(jobs: JobRow[], sourceJobId: string, status: string): Array<{ job: JobRow; stepId: string }> {
  const out: Array<{ job: JobRow; stepId: string }> = [];
  for (const job of jobs) {
    if (job.id === sourceJobId) continue;
    const nodes = ((job.workflow_json as { nodes?: StepRow[] } | null)?.nodes ?? []) as StepRow[];
    for (const n of nodes) {
      const type = n.data?.stepType ?? n.type;
      const cfg = n.data?.config ?? n.config ?? {};
      if (type !== 'trigger_workflow' || n.data?.disabled || n.disabled) continue;
      if (chainTxt(cfg.source_workflow_id).toLowerCase() !== sourceJobId.toLowerCase()) continue;
      if (!runOnMatches(cfg.run_on, status)) continue;
      out.push({ job, stepId: n.id });
      break;
    }
  }
  return out;
}

export type FinishedRun = {
  jobId: string; jobName: string; runId: string; tenantId: string; environment: string;
  status: string; runMode: string; recordsProcessed: number; recordsFailed: number; triggerPayload: unknown;
};

/**
 * Queue the runs a finished run starts. Returns the new run ids; `kick` starts each one now
 * (the queue sweep would also pick it up within ~2 minutes). Never throws: a chain problem is logged,
 * it doesn't change the finished run's result.
 */
export async function queueDownstreamRuns(
  svc: SupabaseClient,
  run: FinishedRun,
  log: (level: 'info' | 'warn', msg: string) => Promise<void>,
  kick: (runId: string) => Promise<void> = async () => {},
): Promise<string[]> {
  if (!['full', 'resume'].includes(run.runMode)) return []; // tests, previews and partial reruns start nothing
  try {
    const { data: jobs, error } = await svc
      .from('data_jobs')
      .select('id, name, workflow_json, current_version')
      .eq('tenant_id', run.tenantId)
      .eq('environment', run.environment)
      .eq('pipeline_status', 'started');
    if (error) { await log('warn', `Could not check for workflows that start after this one: ${error.message}`); return []; }
    const targets = downstreamOf((jobs ?? []) as JobRow[], run.jobId, run.status);
    if (!targets.length) return [];
    const chain = chainOf(run.triggerPayload);
    const path = [...chain.path, run.jobId];
    const started: string[] = [];
    for (const { job } of targets) {
      const name = job.name || job.id;
      if (path.includes(job.id)) { await log('warn', `Not starting "${name}": it is earlier in this chain (loop)`); continue; }
      if (chain.depth + 1 > MAX_CHAIN_DEPTH) { await log('warn', `Not starting "${name}": chains stop after ${MAX_CHAIN_DEPTH} workflows`); continue; }
      let versionId: string | null = null;
      if (job.current_version) {
        const { data: v } = await svc.from('data_job_versions').select('id')
          .eq('job_id', job.id).eq('version_number', job.current_version).maybeSingle();
        versionId = (v as { id?: string } | null)?.id ?? null;
      }
      const { data: made, error: insErr } = await svc.from('data_job_runs').insert({
        job_id: job.id,
        tenant_id: run.tenantId,
        environment: run.environment,
        version_id: versionId,
        version_number: job.current_version || null,
        status: 'queued',
        trigger_source: 'workflow',
        run_mode: 'full',
        trigger_payload: {
          _workflow: {
            source_workflow_id: run.jobId, source_workflow_name: run.jobName, source_run_id: run.runId,
            status: run.status, records_processed: run.recordsProcessed, records_failed: run.recordsFailed,
            finished_at: new Date().toISOString(),
          },
          _chain: { depth: chain.depth + 1, path },
        },
      }).select('id').single();
      if (insErr || !made) { await log('warn', `Could not start "${name}": ${insErr?.message ?? 'no run created'}`); continue; }
      const id = String((made as { id: string }).id);
      if (CHAIN_UUID.test(id)) await kick(id).catch(() => {});
      started.push(id);
      await log('info', `Started "${name}" (Workflow Finished trigger)`);
    }
    return started;
  } catch (e) {
    await log('warn', `Could not start the workflows that follow this one: ${e instanceof Error ? e.message : e}`);
    return [];
  }
}

/** The Workflow Finished step's output: one row with the finished run's facts. */
export function workflowTriggerRow(payload: unknown): Record<string, unknown> | null {
  const w = (payload && typeof payload === 'object' ? (payload as Record<string, unknown>)._workflow : null) as Record<string, unknown> | null;
  return w && typeof w === 'object' ? { ...w } : null;
}
