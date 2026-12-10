/*
 * What a workflow is doing, for the builder toolbar and the campaign's Workflows tab (D-033).
 * Derived from its latest real server run and the deliveries that run prepared:
 *   - Draft         never run;
 *   - Running / Paused / Waiting  a run is in progress;
 *   - Waiting for Send now        the run is done but a delivery it prepared has not been sent yet;
 *   - Failed        the last run failed;
 *   - Finished      the last run finished or was stopped, and nothing waits to be sent.
 * A workflow that has run never shows Draft again.
 */

export type WorkflowDisplayStatus = 'draft' | 'scheduled' | 'running' | 'paused' | 'waiting' | 'awaiting_send' | 'failed' | 'finished';

/** Delivery statuses that still wait for (or are in) Send now. */
export const PENDING_DELIVERY_STATUSES: ReadonlySet<string> = new Set(['preparing', 'suppressing', 'ready', 'sending']);

export const WORKFLOW_DISPLAY_STATUS: Record<WorkflowDisplayStatus, { label: string; cls: string }> = {
  draft: { label: 'Draft', cls: 'bg-slate-100 text-slate-600' },
  scheduled: { label: 'Scheduled', cls: 'bg-sky-100 text-sky-700' },
  running: { label: 'Running', cls: 'bg-emerald-100 text-emerald-700' },
  paused: { label: 'Paused', cls: 'bg-amber-100 text-amber-700' },
  waiting: { label: 'Waiting', cls: 'bg-sky-100 text-sky-700' },
  awaiting_send: { label: 'Waiting for Send now', cls: 'bg-sky-100 text-sky-800' },
  failed: { label: 'Failed', cls: 'bg-red-100 text-red-700' },
  finished: { label: 'Finished', cls: 'bg-blue-100 text-blue-700' },
};

export function workflowDisplayStatus(
  run: { status: string } | null | undefined,
  /** Statuses of the deliveries the latest run prepared. */
  deliveryStatuses: readonly string[] = [],
): WorkflowDisplayStatus {
  if (!run) return 'draft';
  switch (run.status) {
    case 'queued':
    case 'running':
    case 'retrying':
      return 'running';
    case 'paused':
      return 'paused';
    case 'scheduled':
      return 'scheduled';
    case 'waiting':
      return 'waiting';
  }
  // A stopped run ('canceled') is finished, even when an older Cancel left no completed_at
  // (the builder's own chip still shows "Stopping…" while the worker finishes the step).
  if (deliveryStatuses.some((s) => PENDING_DELIVERY_STATUSES.has(s))) return 'awaiting_send';
  if (run.status === 'failed') return 'failed';
  return 'finished';
}
