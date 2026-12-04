import { WorkflowRunControls } from '@/components/data-jobs/WorkflowRunControls';
import type { PipelineRun } from '@/lib/pipeline-runs';

/* Dev harness (D-031): the workflow toolbar run controls in every run state. Sample data, nothing runs. */

const STEPS: Record<string, string> = { read: 'Target devices', filter: 'Loyal buyers', send: 'Web Push' };
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

function run(p: Partial<PipelineRun>): PipelineRun {
  return {
    id: '5aaa9c40-0c5b-401e-8430-000000000001', job_id: 'j', tenant_id: 't', environment: 'production', version_id: null,
    version_number: 3, status: 'running', trigger_source: 'manual', run_mode: 'full', records_processed: 0, records_failed: 0,
    error_log: null, plan: null, stats: { current_node_id: 'filter' }, queued_at: ago(3), started_at: ago(3), completed_at: null,
    canceled_at: null, ...p,
  };
}

const CASES: Array<[string, PipelineRun | null, boolean?]> = [
  ['Never run', null],
  ['Starting (queued)', run({ status: 'queued', stats: {} })],
  ['Running', run({})],
  ['Pause pressed: step finishing', run({ pause_requested_at: ago(0) })],
  ['Paused (Pause button)', run({ status: 'paused', paused_node_id: 'send', pause_reason: 'requested' })],
  ['Paused at a "pause before running" step', run({ status: 'paused', paused_node_id: 'send', pause_reason: 'step' })],
  ['Stop pressed: step finishing', run({ status: 'canceled', canceled_at: ago(0) })],
  ['Finished', run({ status: 'succeeded', completed_at: ago(2) })],
  ['Stopped', run({ status: 'canceled', canceled_at: ago(9), completed_at: ago(9) })],
  ['Failed', run({ status: 'failed', completed_at: ago(30) })],
  ['Cannot start (errors)', null, false],
];

export function DevRunControlsPage() {
  return (
    <div className="min-h-screen space-y-3 bg-slate-50 p-6">
      <p className="inline-block rounded-full bg-amber-100 px-3 py-1 text-[11px] font-semibold text-amber-800">Dev harness · workflow run controls · sample states</p>
      {CASES.map(([title, r, canStart]) => (
        <div key={title} className="flex items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
          <span className="w-72 text-xs font-semibold text-slate-600">{title}</span>
          <WorkflowRunControls
            run={r}
            stepLabel={(id) => (id ? STEPS[id] ?? null : null)}
            canStart={canStart ?? true}
            startBlockedReason="Fix 2 errors first"
            starting={false}
            busy={false}
            onStart={() => undefined}
            onPause={() => undefined}
            onResume={() => undefined}
            onStop={() => undefined}
          />
        </div>
      ))}
    </div>
  );
}
