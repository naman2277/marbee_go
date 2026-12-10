// Run: node --test apps/web/tests/workflow-chain.test.ts
// D-048 (plan D-044 S4): a finished run starts the started workflows whose Workflow Finished step points at it,
// in the same workspace, with loop and depth guards; tests / previews start nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chainOf, downstreamOf, MAX_CHAIN_DEPTH, queueDownstreamRuns, runOnMatches, workflowTriggerRow, type FinishedRun,
} from '../../../supabase/functions/pipeline-run-worker/workflow-chain.ts';
import { getExecutor, type ExecContext } from '../../../supabase/functions/pipeline-run-worker/executors.ts';
import { NOT_ON_SERVER_YET } from '../../../supabase/functions/pipeline-run-worker/step-catalog.ts';
import type { GNode } from '../../../supabase/functions/pipeline-run-worker/graph.ts';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const step = (source: string, extra: Record<string, unknown> = {}, disabled = false) =>
  ({ id: 'trig', data: { stepType: 'trigger_workflow', disabled, config: { source_workflow_id: source, ...extra } } });
const job = (id: string, nodes: unknown[], name = id.slice(0, 1)) => ({ id, name, current_version: 2, workflow_json: { nodes } });

test('runOnMatches and chainOf', () => {
  assert.equal(runOnMatches(undefined, 'succeeded'), true);
  assert.equal(runOnMatches('succeeded', 'partial'), false);
  assert.equal(runOnMatches('succeeded_or_partial', 'partial'), true);
  assert.equal(runOnMatches('finished', 'failed'), true);
  assert.equal(runOnMatches('finished', 'canceled'), false);
  assert.deepEqual(chainOf(null), { depth: 0, path: [] });
  assert.deepEqual(chainOf({ _chain: { depth: 2, path: [A, B] } }), { depth: 2, path: [A, B] });
});

test('downstreamOf: enabled step pointing at the source, matching status, never the source itself', () => {
  const jobs = [
    job(A, [step(A)]),                              // self — ignored
    job(B, [step(A.toUpperCase())]),                // matches (case-insensitive id)
    job(C, [step(A, {}, true)]),                    // disabled step
    job('dddddddd-dddd-4ddd-8ddd-dddddddddddd', [step(A, { run_on: 'finished' })]),
    job('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', [{ id: 'x', data: { stepType: 'trigger_manual', config: {} } }]),
  ];
  assert.deepEqual(downstreamOf(jobs, A, 'succeeded').map((t) => t.job.id), [B, 'dddddddd-dddd-4ddd-8ddd-dddddddddddd']);
  assert.deepEqual(downstreamOf(jobs, A, 'failed').map((t) => t.job.id), ['dddddddd-dddd-4ddd-8ddd-dddddddddddd']);
});

/** data_jobs / data_job_versions / data_job_runs stand-in recording filters and inserts. */
function chainDb(jobs: unknown[]) {
  const inserts: Record<string, unknown>[] = [];
  const filters: Array<[string, string, unknown]> = [];
  const client = {
    from(table: string) {
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = (c: string, v: unknown) => { filters.push([table, c, v]); return q; };
      q.maybeSingle = async () => ({ data: { id: `ver-of-${table}` }, error: null });
      q.insert = (row: Record<string, unknown>) => { inserts.push(row); return q; };
      q.single = async () => ({ data: { id: `1111111${inserts.length}-1111-4111-8111-111111111111` }, error: null });
      q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: jobs, error: null }).then(ok);
      return q;
    },
  };
  return { client: client as unknown as Parameters<typeof queueDownstreamRuns>[0], inserts, filters };
}

const finished = (extra: Partial<FinishedRun> = {}): FinishedRun => ({
  jobId: A, jobName: 'Nightly import', runId: 'run-a', tenantId: 't1', environment: 'production', status: 'succeeded',
  runMode: 'full', recordsProcessed: 10, recordsFailed: 0, triggerPayload: null, ...extra,
});

test('queueDownstreamRuns queues the published version, scoped to the workspace, and kicks it', async () => {
  const db = chainDb([job(B, [step(A)])]);
  const kicked: string[] = [];
  const logs: string[] = [];
  const ids = await queueDownstreamRuns(db.client, finished(), async (_l, m) => { logs.push(m); }, async (id) => { kicked.push(id); });
  assert.equal(ids.length, 1);
  assert.deepEqual(kicked, ids);
  assert.ok(db.filters.some(([t, c, v]) => t === 'data_jobs' && c === 'tenant_id' && v === 't1'));
  assert.ok(db.filters.some(([t, c, v]) => t === 'data_jobs' && c === 'pipeline_status' && v === 'started'));
  const run = db.inserts[0];
  assert.equal(run.job_id, B);
  assert.equal(run.tenant_id, 't1');
  assert.equal(run.trigger_source, 'workflow');
  assert.equal(run.version_number, 2);
  assert.equal(run.version_id, 'ver-of-data_job_versions');
  assert.deepEqual((run.trigger_payload as Record<string, unknown>)._chain, { depth: 1, path: [A] });
  assert.equal(((run.trigger_payload as Record<string, Record<string, unknown>>)._workflow).source_run_id, 'run-a');
  assert.match(logs[0], /Started "b"/);
});

test('loops, depth cap, and non-full runs start nothing', async () => {
  const logs: string[] = [];
  const log = async (_l: string, m: string) => { logs.push(m); };
  // B finished, A follows B, but A started this chain → loop.
  let db = chainDb([job(A, [step(B)])]);
  assert.deepEqual(await queueDownstreamRuns(db.client, finished({ jobId: B, triggerPayload: { _chain: { depth: 1, path: [A] } } }), log), []);
  assert.match(logs.at(-1)!, /loop/);
  db = chainDb([job(B, [step(A)])]);
  assert.deepEqual(await queueDownstreamRuns(db.client, finished({ triggerPayload: { _chain: { depth: MAX_CHAIN_DEPTH, path: [] } } }), log), []);
  assert.match(logs.at(-1)!, /chains stop after 5/);
  for (const runMode of ['dry_run', 'preview', 'partial']) {
    db = chainDb([job(B, [step(A)])]);
    assert.deepEqual(await queueDownstreamRuns(db.client, finished({ runMode }), log), []);
    assert.equal(db.inserts.length, 0);
  }
});

test('Workflow Finished step outputs the finished run, and runs on the server now', async () => {
  assert.deepEqual(workflowTriggerRow({ _workflow: { source_run_id: 'r', status: 'succeeded' } }), { source_run_id: 'r', status: 'succeeded' });
  assert.equal(workflowTriggerRow({}), null);
  const ctx = { triggerPayload: { _workflow: { source_run_id: 'r' } } } as unknown as ExecContext;
  const res = await getExecutor('trigger_workflow')!(ctx, { id: 't', type: 'trigger_workflow', label: 't', config: {} } as GNode, { rows: [], truncated: false });
  assert.deepEqual(res.out.rows, [{ source_run_id: 'r' }]);
  assert.equal(NOT_ON_SERVER_YET.includes('trigger_workflow'), false);
});
