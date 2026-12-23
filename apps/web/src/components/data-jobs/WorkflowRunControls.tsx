import { Link } from 'react-router-dom';
import { CheckCircle2, CircleSlash, ExternalLink, Loader2, Pause, Play, RotateCcw, Send, Square, XCircle } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { PipelineRun } from '@/lib/pipeline-runs';
import { workflowDisplayStatus } from '@/lib/workflow-status';

/*
 * Workflow toolbar run controls (D-031): Start · Pause · Stop, driven by the workflow's latest server run.
 *   Start  — saves, publishes a version if the workflow changed, and queues a run (Resume when paused).
 *   Pause  — the step that is running finishes, then the run pauses before the next step.
 *   Stop   — the step that is running finishes, then nothing else runs. A paused or queued run stops at once.
 */

export type RunPhase = 'idle' | 'queued' | 'running' | 'pausing' | 'paused' | 'waiting' | 'stopping';

export function runPhase(run: PipelineRun | null | undefined): RunPhase {
  if (!run) return 'idle';
  switch (run.status) {
    case 'queued':
      return 'queued';
    case 'running':
      return run.pause_requested_at ? 'pausing' : 'running';
    case 'paused':
      return 'paused';
    case 'waiting':
      return 'waiting';
    case 'canceled':
      // Stop requested while a step was still running: the worker has not finished it yet.
      return run.completed_at ? 'idle' : 'stopping';
    default:
      return 'idle';
  }
}

/** Run-control buttons (Start / Resume / Pause / Stop): light, bordered, matching the rest of the toolbar. */
export function runBtnClass(kind: 'start' | 'resume' | 'pause' | 'stop' | 'restart', state: 'enabled' | 'active' | 'disabled'): string {
  const base = 'inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold transition-colors disabled:cursor-not-allowed';
  if (state === 'disabled') return `${base} border-gray-200 bg-white text-gray-300`;
  if (kind === 'start') return `${base} ${state === 'active' ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-emerald-600 bg-emerald-600 text-white hover:bg-emerald-700'}`;
  if (kind === 'restart') return `${base} ${state === 'active' ? 'border-indigo-200 bg-indigo-50 text-indigo-700' : 'border-gray-200 bg-white text-gray-700 hover:border-indigo-200 hover:bg-indigo-50 hover:text-indigo-700'}`;
  if (kind === 'resume') return `${base} border-indigo-600 bg-indigo-600 text-white hover:bg-indigo-700`;
  if (kind === 'pause') return `${base} ${state === 'active' ? 'border-amber-200 bg-amber-50 text-amber-700' : 'border-gray-200 bg-white text-gray-700 hover:border-amber-200 hover:bg-amber-50 hover:text-amber-700'}`;
  return `${base} ${state === 'active' ? 'border-rose-200 bg-rose-50 text-rose-700' : 'border-gray-200 bg-white text-gray-700 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700'}`;
}

export function isRunActive(run: PipelineRun | null | undefined): boolean {
  const p = runPhase(run);
  return p !== 'idle';
}

const FINISHED: Record<string, { label: string; cls: string; Icon: typeof CheckCircle2 }> = {
  succeeded: { label: 'Finished', cls: 'text-emerald-700 bg-emerald-50 border-emerald-200', Icon: CheckCircle2 },
  partial: { label: 'Finished with errors', cls: 'text-amber-700 bg-amber-50 border-amber-200', Icon: CheckCircle2 },
  failed: { label: 'Failed', cls: 'text-red-700 bg-red-50 border-red-200', Icon: XCircle },
  canceled: { label: 'Finished · stopped', cls: 'text-slate-600 bg-slate-100 border-slate-200', Icon: CircleSlash },
};

function timeAgo(iso: string | null | undefined): string {
  if (!iso) return '';
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
}

export function WorkflowRunControls({
  run,
  stepLabel,
  canStart,
  startBlockedReason,
  starting,
  busy,
  error,
  deliveryStatuses = [],
  onStart,
  onPause,
  onResume,
  onStop,
  onRestart,
  restartTitle,
}: {
  onRestart?: () => void;
  restartTitle?: string;
  run: PipelineRun | null | undefined;
  /** Label of a step by id (for "Running · <step>" / "Paused before <step>"). */
  stepLabel: (id: string | null | undefined) => string | null;
  canStart: boolean;
  startBlockedReason?: string;
  starting: boolean;
  busy: boolean;
  error?: string;
  /** Statuses of the deliveries the latest run prepared: the workflow is not finished while one waits for Send now. */
  deliveryStatuses?: string[];
  onStart: () => void;
  onPause: () => void;
  onResume: () => void;
  onStop: () => void;
}) {
  const phase = runPhase(run);
  const stats = (run?.stats ?? {}) as { current_node_id?: string };
  const current = stepLabel(stats.current_node_id);
  const pausedAt = stepLabel(run?.paused_node_id);

  const chip = (() => {
    if (starting) return { text: 'Starting…', cls: 'text-indigo-700 bg-indigo-50 border-indigo-200', spin: true };
    switch (phase) {
      case 'queued':
        return { text: 'Starting…', cls: 'text-indigo-700 bg-indigo-50 border-indigo-200', spin: true };
      case 'running':
        return { text: current ? `Running · ${current}` : 'Running', cls: 'text-emerald-700 bg-emerald-50 border-emerald-200', spin: true };
      case 'pausing':
        return { text: current ? `Pausing after ${current}…` : 'Pausing…', cls: 'text-amber-700 bg-amber-50 border-amber-200', spin: true };
      case 'paused':
        return { text: pausedAt ? `Paused before ${pausedAt}` : 'Paused', cls: 'text-amber-800 bg-amber-100 border-amber-300', spin: false };
      case 'waiting':
        return { text: current ? `Waiting at ${current}` : 'Waiting', cls: 'text-sky-700 bg-sky-50 border-sky-200', spin: false };
      case 'stopping':
        return { text: current ? `Stopping after ${current}…` : 'Stopping…', cls: 'text-rose-700 bg-rose-50 border-rose-200', spin: true };
      default:
        return null;
    }
  })();
  const awaitingSend = phase === 'idle' && workflowDisplayStatus(run, deliveryStatuses) === 'awaiting_send';
  const finished = phase === 'idle' && run && !awaitingSend ? FINISHED[run.status] ?? FINISHED.succeeded : undefined;

  const canPause = !busy && (phase === 'queued' || phase === 'running');
  const canStop = !busy && (phase === 'queued' || phase === 'running' || phase === 'pausing' || phase === 'paused' || phase === 'waiting');
  const isResume = phase === 'paused' || phase === 'pausing';
  const startEnabled = !busy && !starting && (isResume || (phase === 'idle' && canStart));


  return (
    <div className="flex items-center gap-2">
      {/* Fixed-width slot: the chip text changes with every step, so the toolbar must not resize (no flicker). */}
      <div className="flex w-[230px] shrink-0 items-center justify-end gap-2">
      {chip ? (
        <span role="status" title={chip.text} className={cn('inline-flex max-w-[200px] items-center gap-1.5 truncate rounded-full border px-2.5 py-1 text-[11px] font-semibold', chip.cls)}>
          {chip.spin ? <Loader2 className="h-3 w-3 shrink-0 animate-spin" /> : <Pause className="h-3 w-3 shrink-0" />}
          <span className="truncate">{chip.text}</span>
        </span>
      ) : awaitingSend ? (
        <span className="inline-flex max-w-[200px] items-center gap-1.5 truncate rounded-full border border-sky-200 bg-sky-50 px-2.5 py-1 text-[11px] font-semibold text-sky-800" title="The run is done. A delivery it prepared waits for Send now on the campaign; the workflow finishes once it is sent.">
          <Send className="h-3 w-3" /> Waiting for Send now
        </span>
      ) : finished ? (
        <span className={cn('inline-flex max-w-[200px] items-center gap-1.5 truncate rounded-full border px-2.5 py-1 text-[11px] font-semibold', finished.cls)} title={run?.completed_at ?? undefined}>
          <finished.Icon className="h-3 w-3" /> {finished.label} · {timeAgo(run?.completed_at ?? run?.canceled_at)}
        </span>
      ) : null}
      {run && (chip || finished || awaitingSend) && (
        <Link to={`/monitoring/runs/${run.id}`} className="inline-flex items-center text-slate-400 hover:text-indigo-600" title="Open this run (steps, rows, logs)">
          <ExternalLink className="h-3.5 w-3.5" />
        </Link>
      )}
      </div>
      {error && <span className="max-w-[240px] truncate text-[11px] font-semibold text-red-600" title={error}>{error}</span>}

      <div className="flex flex-shrink-0 items-center gap-1">
        <button
          type="button"
          onClick={isResume ? onResume : onStart}
          disabled={!startEnabled}
          title={
            isResume ? 'Resume: run the next step and continue'
              : phase !== 'idle' ? 'The workflow is already running'
              : !canStart ? startBlockedReason ?? 'Fix the errors first'
              : 'Start: save and run the workflow'
          }
          className={runBtnClass(isResume ? 'resume' : 'start', startEnabled ? 'enabled' : 'disabled')}
        >
          {starting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5 fill-current" />}
          <span>{isResume ? 'Resume' : 'Start'}</span>
        </button>
        <button
          type="button"
          onClick={onPause}
          disabled={!canPause}
          title={canPause ? 'Pause: the current step finishes, then the run waits' : 'Nothing to pause'}
          className={runBtnClass('pause', canPause ? 'enabled' : phase === 'paused' || phase === 'pausing' ? 'active' : 'disabled')}
        >
          <Pause className="h-3.5 w-3.5 fill-current" />
          <span>Pause</span>
        </button>
        <button
          type="button"
          onClick={onStop}
          disabled={!canStop}
          title={canStop ? 'Stop: end this run (the current step finishes first)' : 'Nothing to stop'}
          className={runBtnClass('stop', canStop ? 'enabled' : phase === 'stopping' ? 'active' : 'disabled')}
        >
          <Square className="h-3 w-3 fill-current" />
          <span>Stop</span>
        </button>
        {/* Restart: enabled once the workflow has run at least once. */}
        <button type="button" onClick={onRestart} disabled={!run || !onRestart || busy || starting}
          title={!run ? 'Restart is available after the workflow has run once' : restartTitle ?? 'Restart: stop any run that is going and start again with the latest changes'}
          className={runBtnClass('restart', run && onRestart && !busy && !starting ? 'enabled' : 'disabled')}>
          <RotateCcw className="h-3.5 w-3.5" />
          <span>Restart</span>
        </button>
      </div>
    </div>
  );
}
