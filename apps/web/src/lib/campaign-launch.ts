/* ================================================================
   Campaign launch model: status, delivery state, launch checklist.

   Pure functions over server state (journey row, pipeline runs, node runs,
   approvals). No imports at runtime, so `node --test` can load this file
   directly (apps/web/tests/campaign-launch.test.ts).

   Rule (D-005, D-029): "Sending" / "Live" only when the server has actually
   executed a send. A step the server skipped is never counted as sent.
   ================================================================ */

// ─── Shapes (structural: campaigns.ts types satisfy these) ─────────────

export type ApprovalStatus = 'pending' | 'approved' | 'rejected';
export type ApprovalStateLike = { status: ApprovalStatus; by?: string; at?: string };
export type ApprovalPair = { content: ApprovalStateLike; targeting: ApprovalStateLike };

export type DeliveryRunStatus = 'not_run' | 'running' | 'completed' | 'failed' | 'partial' | 'not_sent';

export type LaunchDelivery = {
  key: string;
  name: string;
  jobId: string;
  channel: string;
  channelLabel: string;
  status: DeliveryRunStatus;
  sent: number;
  failed: number;
  /** People who reached the Send step in the latest run of any mode (incl. preview); null = never counted. */
  audience?: number | null;
  lastRunAt: string | null;
  source?: 'pipeline' | 'legacy';
};

export type LaunchWorkflow = {
  pipeline: { id: string; name: string; schedule_cron: string | null; schedule_enabled?: boolean | null; next_run_at?: string | null };
  /** Latest real (non-preview) run. */
  lastRun: { status: string; started_at: string | null } | null;
  deliveries: LaunchDelivery[];
};

export type LaunchJourney = {
  status: string;
  starts_at?: string | null;
  ends_at?: string | null;
  updated_at?: string | null;
  settings?: unknown;
};

type MetaLike = {
  approvals?: Record<string, { content?: ApprovalStateLike; targeting?: ApprovalStateLike }>;
  cancelled_at?: string;
  cancelled_by?: string;
};

function meta(journey: Pick<LaunchJourney, 'settings'>): MetaLike {
  const s = journey.settings as { campaign?: MetaLike } | null | undefined;
  return s?.campaign ?? {};
}

export function approvalFor(journey: Pick<LaunchJourney, 'settings'>, key: string): ApprovalPair {
  const a = meta(journey).approvals?.[key] ?? {};
  return { content: a.content ?? { status: 'pending' }, targeting: a.targeting ?? { status: 'pending' } };
}

const isApproved = (a: ApprovalPair) => a.content.status === 'approved' && a.targeting.status === 'approved';
const isRejected = (a: ApprovalPair) => a.content.status === 'rejected' || a.targeting.status === 'rejected';

/** Run statuses that mean the server is executing (or will resume) a run right now. */
export const ACTIVE_RUN_STATUSES = new Set(['queued', 'running', 'waiting', 'retrying']);
/** Run modes that never send (audience counts only). */
export const PREVIEW_RUN_MODES = new Set(['dry_run', 'preview']);

export function isPreviewRun(run: { run_mode?: string | null }): boolean {
  return PREVIEW_RUN_MODES.has(String(run.run_mode ?? 'full'));
}

/**
 * What one Send-step node run really did. Only a `succeeded` step sends: the worker marks a step it has
 * no executor for as `skipped` while passing its whole input on as records_out — that is NOT a send.
 */
export function nodeRunOutcome(n: { state: string; records_in: number | null; records_out: number | null; records_failed: number | null }): {
  status: DeliveryRunStatus;
  targeted: number;
  sent: number;
  failed: number;
} {
  const inn = Number(n.records_in || 0);
  const out = Number(n.records_out || 0);
  const bad = Number(n.records_failed || 0);
  if (ACTIVE_RUN_STATUSES.has(n.state)) return { status: 'running', targeted: inn, sent: 0, failed: 0 };
  if (n.state === 'skipped') return { status: 'not_sent', targeted: 0, sent: 0, failed: 0 };
  if (n.state === 'failed') return { status: 'failed', targeted: inn, sent: 0, failed: Math.max(bad, inn) };
  if (n.state === 'succeeded') {
    if (bad > 0) return { status: out > 0 ? 'partial' : 'failed', targeted: inn, sent: out, failed: bad };
    return { status: 'completed', targeted: inn, sent: out, failed: 0 };
  }
  // pending / unknown states: nothing sent yet.
  return { status: 'not_run', targeted: 0, sent: 0, failed: 0 };
}

const defaultFmt = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

// ─── Channel readiness (can the SERVER send this channel from a campaign?) ──

export type ChannelReadiness = { ready: boolean; title: string; detail: string; fix?: { label: string; href: string } };

/**
 * Channels the server can send from a campaign workflow. Empty today (verified 2026-12-02):
 * pipeline-run-worker has no executor for action_email / action_sms / action_whatsapp / action_push,
 * so it skips them. Phase B of D-029 adds 'push' (enqueue_web_push).
 */
export const SERVER_SEND_CHANNELS: ReadonlySet<string> = new Set<string>();

export function channelReadiness(channel: string, source: 'pipeline' | 'legacy' = 'pipeline'): ChannelReadiness {
  if (source === 'legacy') {
    return {
      ready: false,
      title: 'Older campaign canvas',
      detail: 'This send step lives on the older campaign canvas, which runs in the browser, not on the server. Rebuild it as a workflow to send.',
    };
  }
  if (SERVER_SEND_CHANNELS.has(channel)) return { ready: true, title: 'Connected', detail: 'The server can send this channel.' };
  switch (channel) {
    case 'email':
      return {
        ready: false,
        title: 'Email provider not configured',
        detail: 'Marbee Mail (Amazon SES) sending is not built yet, so email deliveries cannot send. You can already verify your sending domain.',
        fix: { label: 'Email domains', href: '/settings/email-domains' },
      };
    case 'push':
    case 'web_push':
      return {
        ready: false,
        title: 'Push from campaigns not connected yet',
        detail: 'Web Push sends today from Campaigns → Web Push Campaigns. Sending it from a campaign workflow needs the server push step (planned).',
        fix: { label: 'Web Push Campaigns', href: '/campaigns/web-push' },
      };
    case 'sms':
      return { ready: false, title: 'SMS provider not connected', detail: 'No SMS provider is connected to the server yet, so SMS deliveries cannot send.', fix: { label: 'Channels', href: '/settings/channels' } };
    case 'whatsapp':
      return { ready: false, title: 'WhatsApp not connected', detail: 'No WhatsApp provider is connected to the server yet, so WhatsApp deliveries cannot send.', fix: { label: 'Channels', href: '/settings/channels' } };
    default:
      return { ready: false, title: `${channel} not connected`, detail: 'The server cannot send this channel yet.' };
  }
}

// ─── Campaign status ───────────────────────────────────────────────────

export type CampaignStatus =
  | 'draft'
  | 'in_review'
  | 'approved'
  | 'blocked'
  | 'scheduled'
  | 'sending'
  | 'live'
  | 'paused'
  | 'completed'
  | 'cancelled'
  | 'failed'
  | 'archived';

export const CAMPAIGN_STATUS_CONFIG: Record<CampaignStatus, { label: string; bg: string; text: string; dot: string; hint: string }> = {
  draft: { label: 'Draft', bg: 'bg-slate-100', text: 'text-slate-600', dot: 'bg-slate-400', hint: 'Being set up' },
  in_review: { label: 'In review', bg: 'bg-amber-50', text: 'text-amber-700', dot: 'bg-amber-500', hint: 'Waiting for approvals' },
  approved: { label: 'Approved', bg: 'bg-sky-50', text: 'text-sky-700', dot: 'bg-sky-500', hint: 'Approved, nothing scheduled' },
  blocked: { label: "Can't send", bg: 'bg-orange-50', text: 'text-orange-700', dot: 'bg-orange-500', hint: 'A channel is not connected' },
  scheduled: { label: 'Scheduled', bg: 'bg-sky-100', text: 'text-sky-700', dot: 'bg-sky-500', hint: 'Will send at a set time' },
  sending: { label: 'Sending', bg: 'bg-emerald-100', text: 'text-emerald-700', dot: 'bg-emerald-500', hint: 'Executing on the server now' },
  live: { label: 'Live', bg: 'bg-emerald-100', text: 'text-emerald-700', dot: 'bg-emerald-500', hint: 'Has sent; more may follow' },
  paused: { label: 'Paused', bg: 'bg-amber-100', text: 'text-amber-700', dot: 'bg-amber-500', hint: 'Schedules off' },
  completed: { label: 'Completed', bg: 'bg-blue-100', text: 'text-blue-700', dot: 'bg-blue-500', hint: 'Finished' },
  cancelled: { label: 'Cancelled', bg: 'bg-zinc-100', text: 'text-zinc-600', dot: 'bg-zinc-400', hint: 'Stopped by a user' },
  failed: { label: 'Failed', bg: 'bg-red-100', text: 'text-red-700', dot: 'bg-red-500', hint: 'A run failed' },
  archived: { label: 'Archived', bg: 'bg-zinc-100', text: 'text-zinc-500', dot: 'bg-zinc-400', hint: 'Hidden from active views' },
};

export type StatusOptions = {
  deliveries?: LaunchDelivery[];
  now?: number;
  /** Override channel readiness (tests; Phase B rollout). Default: channelReadiness(). */
  channelReady?: (d: LaunchDelivery) => boolean;
};

const defaultReady = (d: LaunchDelivery) => channelReadiness(d.channel, d.source).ready;

const scheduleOn = (w: LaunchWorkflow) => Boolean(w.pipeline.schedule_cron) && w.pipeline.schedule_enabled !== false;
const EXECUTED: DeliveryRunStatus[] = ['completed', 'partial', 'not_sent', 'failed'];

/**
 * Derived only from server state. Precedence:
 * archived → cancelled → paused → sending → failed → ended → live/completed (something sent)
 * → draft (no deliveries) → in review (approvals) → can't send (channel) → scheduled → approved.
 */
export function deriveCampaignStatus(journey: LaunchJourney, workflows: LaunchWorkflow[] = [], opts: StatusOptions = {}): CampaignStatus {
  const now = opts.now ?? Date.now();
  const deliveries = opts.deliveries ?? workflows.flatMap((w) => w.deliveries);

  if (journey.status === 'archived') return 'archived';
  if (meta(journey).cancelled_at) return 'cancelled';
  if (journey.status === 'paused') return 'paused';
  if (workflows.some((w) => w.lastRun && ACTIVE_RUN_STATUSES.has(w.lastRun.status)) || deliveries.some((d) => d.status === 'running')) return 'sending';
  if (workflows.some((w) => w.lastRun?.status === 'failed') || deliveries.some((d) => d.status === 'failed')) return 'failed';

  const ended = Boolean(journey.ends_at) && new Date(journey.ends_at!).getTime() < now;
  if (ended) return 'completed';

  const anySchedule = workflows.some(scheduleOn);
  if (deliveries.some((d) => d.sent > 0)) {
    const allExecuted = deliveries.every((d) => EXECUTED.includes(d.status));
    return allExecuted && !anySchedule ? 'completed' : 'live';
  }

  if (!deliveries.length) return 'draft';
  const approvals = deliveries.map((d) => approvalFor(journey, d.key));
  if (!approvals.every(isApproved)) return 'in_review';
  if (deliveries.some((d) => !(opts.channelReady ?? defaultReady)(d))) return 'blocked';

  const startsLater = Boolean(journey.starts_at) && new Date(journey.starts_at!).getTime() > now;
  if (journey.status === 'published' && (startsLater || anySchedule)) return 'scheduled';
  return 'approved';
}

/** One sentence: what is true now and what happens next. */
export function campaignStatusReason(
  journey: LaunchJourney,
  status: CampaignStatus,
  workflows: LaunchWorkflow[] = [],
  opts: StatusOptions & { fmt?: (iso: string) => string } = {},
): string {
  const fmt = opts.fmt ?? defaultFmt;
  const deliveries = opts.deliveries ?? workflows.flatMap((w) => w.deliveries);
  const m = meta(journey);
  const start = journey.starts_at ? fmt(journey.starts_at) : null;
  const end = journey.ends_at ? fmt(journey.ends_at) : null;
  const next = workflows
    .filter(scheduleOn)
    .map((w) => w.pipeline.next_run_at)
    .filter((x): x is string => Boolean(x))
    .sort()[0];
  const sent = deliveries.reduce((s, d) => s + d.sent, 0);

  switch (status) {
    case 'archived':
      return 'Archived: hidden from active views. History is kept.';
    case 'cancelled':
      return `Cancelled${m.cancelled_at ? ` on ${fmt(m.cancelled_at)}` : ''}${m.cancelled_by ? ` by ${m.cancelled_by}` : ''}. Nothing more will be sent.`;
    case 'paused':
      return 'Paused: workflow schedules are off. Nothing sends until you resume.';
    case 'sending': {
      const w = workflows.find((x) => x.lastRun && ACTIVE_RUN_STATUSES.has(x.lastRun.status));
      return `"${w?.pipeline.name ?? 'A workflow'}" is executing on the server now.`;
    }
    case 'failed': {
      const w = workflows.find((x) => x.lastRun?.status === 'failed');
      const d = deliveries.find((x) => x.status === 'failed');
      return `The last run of "${w?.pipeline.name ?? d?.name ?? 'a workflow'}" failed. Open it to see why.`;
    }
    case 'completed':
      if (end && new Date(journey.ends_at!).getTime() < (opts.now ?? Date.now())) {
        return sent ? `Ended ${end}. ${sent.toLocaleString()} sent in total.` : `Ended ${end} without sending anything.`;
      }
      return `Every delivery has run (${sent.toLocaleString()} sent) and nothing more is scheduled.`;
    case 'live':
      return `Sending has started: ${sent.toLocaleString()} sent so far${next ? `. Next send ${fmt(next)}` : ''}${end ? `. Ends ${end}` : ''}.`;
    case 'blocked': {
      const d = deliveries.find((x) => !channelReadiness(x.channel, x.source).ready);
      return `Approved, but it can't send: ${d ? channelReadiness(d.channel, d.source).title.toLowerCase() : 'a channel is not connected'}.`;
    }
    case 'scheduled':
      if (start && new Date(journey.starts_at!).getTime() > (opts.now ?? Date.now())) return `Launches ${start}${next ? `; first send ${fmt(next)}` : ''}.`;
      return next ? `Next send ${fmt(next)}.` : 'Scheduled.';
    case 'approved':
      return journey.status === 'published'
        ? 'Approved and launched, but no send is scheduled. Set a schedule on the workflow or run it.'
        : 'Approved and ready to launch.';
    case 'in_review': {
      const pending = deliveries.map((d) => approvalFor(journey, d.key));
      const rejected = pending.filter(isRejected).length;
      if (rejected) return `${rejected} deliver${rejected === 1 ? 'y was' : 'ies were'} rejected. Fix it and ask for approval again.`;
      const open = pending.reduce((s, a) => s + (a.content.status !== 'approved' ? 1 : 0) + (a.targeting.status !== 'approved' ? 1 : 0), 0);
      return `${open} approval${open === 1 ? '' : 's'} pending before it can launch.`;
    }
    default:
      return start || end ? `Draft, planned ${start ?? '—'} → ${end ?? '—'}. Add a workflow with a Send step.` : 'Draft: add a workflow with a Send step to start.';
  }
}

// ─── Delivery state ────────────────────────────────────────────────────

export type DeliveryDisplayStatus =
  | 'to_approve'
  | 'rejected'
  | 'blocked'
  | 'ready'
  | 'in_progress'
  | 'finished'
  | 'partial'
  | 'not_sent'
  | 'failed';

export const DELIVERY_DISPLAY_STATUS: Record<DeliveryDisplayStatus, { label: string; pill: string }> = {
  to_approve: { label: 'To approve', pill: 'bg-amber-50 text-amber-700 ring-amber-200' },
  rejected: { label: 'Rejected', pill: 'bg-red-50 text-red-700 ring-red-200' },
  blocked: { label: "Can't send", pill: 'bg-orange-50 text-orange-700 ring-orange-200' },
  ready: { label: 'Ready', pill: 'bg-sky-50 text-sky-700 ring-sky-200' },
  in_progress: { label: 'Sending', pill: 'bg-emerald-50 text-emerald-700 ring-emerald-200' },
  finished: { label: 'Sent', pill: 'bg-blue-50 text-blue-700 ring-blue-200' },
  partial: { label: 'Partly failed', pill: 'bg-amber-50 text-amber-700 ring-amber-200' },
  not_sent: { label: 'Not sent', pill: 'bg-slate-100 text-slate-700 ring-slate-300' },
  failed: { label: 'Failed', pill: 'bg-red-50 text-red-700 ring-red-200' },
};

export function deliveryState(
  d: LaunchDelivery,
  approval: ApprovalPair,
  fmt: (iso: string) => string = defaultFmt,
): { key: DeliveryDisplayStatus; reason: string } {
  const when = d.lastRunAt ? ` on ${fmt(d.lastRunAt)}` : '';
  switch (d.status) {
    case 'running':
      return { key: 'in_progress', reason: 'The server is running this send now.' };
    case 'failed':
      return { key: 'failed', reason: `The last run failed${when}${d.failed ? ` (${d.failed.toLocaleString()} errors)` : ''}.` };
    case 'partial':
      return { key: 'partial', reason: `${d.sent.toLocaleString()} sent, ${d.failed.toLocaleString()} failed${when}.` };
    case 'completed':
      return { key: 'finished', reason: `${d.sent.toLocaleString()} sent${when}.` };
    case 'not_sent':
      return { key: 'not_sent', reason: `The workflow ran${when}, but the server skipped this step: ${channelReadiness(d.channel, d.source).title.toLowerCase()}. Nothing was sent.` };
  }
  if (isRejected(approval)) {
    const what = [approval.content.status === 'rejected' && 'content', approval.targeting.status === 'rejected' && 'targeting'].filter(Boolean).join(' and ');
    return { key: 'rejected', reason: `The ${what} was rejected. Fix it in the builder, then approve again.` };
  }
  if (approval.content.status !== 'approved') return { key: 'to_approve', reason: 'Step 1: approve the content (message, sender, links).' };
  if (approval.targeting.status !== 'approved') return { key: 'to_approve', reason: 'Step 2: approve the targeting (who receives it).' };
  const r = channelReadiness(d.channel, d.source);
  if (!r.ready) return { key: 'blocked', reason: `${r.title}. ${r.detail}` };
  return { key: 'ready', reason: 'Approved. It sends when the workflow runs (launch or schedule).' };
}

// ─── Launch checklist ──────────────────────────────────────────────────

export type CheckFix =
  | { kind: 'tab'; tab: 'edit' | 'targeting' }
  | { kind: 'delivery'; key: string }
  | { kind: 'builder'; jobId: string }
  | { kind: 'href'; href: string; label: string };

export type CheckItem = {
  id: 'deliveries' | 'channels' | 'content' | 'targeting' | 'audience' | 'schedule';
  label: string;
  state: 'done' | 'todo' | 'blocked';
  detail: string;
  fix?: CheckFix;
  fixLabel?: string;
};

export function launchChecklist(journey: LaunchJourney, workflows: LaunchWorkflow[] = [], opts: StatusOptions = {}): { items: CheckItem[]; ready: boolean; firstOpen: CheckItem | null } {
  const deliveries = opts.deliveries ?? workflows.flatMap((w) => w.deliveries);
  const items: CheckItem[] = [];
  const none = !deliveries.length;

  items.push(
    none
      ? { id: 'deliveries', label: 'Add a delivery', state: 'todo', detail: 'Create or attach a workflow with a Send step (email, push…).', fix: { kind: 'tab', tab: 'targeting' }, fixLabel: 'Add workflow' }
      : { id: 'deliveries', label: 'Deliveries', state: 'done', detail: `${deliveries.length} deliver${deliveries.length === 1 ? 'y' : 'ies'}: ${[...new Set(deliveries.map((d) => d.channelLabel))].join(', ')}.` },
  );

  const blocked = deliveries.find((d) => !channelReadiness(d.channel, d.source).ready);
  if (none) items.push({ id: 'channels', label: 'Channel connected', state: 'todo', detail: 'Checked once a delivery exists.' });
  else if (blocked) {
    const r = channelReadiness(blocked.channel, blocked.source);
    items.push({ id: 'channels', label: r.title, state: 'blocked', detail: r.detail, fix: r.fix ? { kind: 'href', href: r.fix.href, label: r.fix.label } : undefined, fixLabel: r.fix?.label });
  } else items.push({ id: 'channels', label: 'Channel connected', state: 'done', detail: 'The server can send every channel used here.' });

  for (const kind of ['content', 'targeting'] as const) {
    const label = kind === 'content' ? 'Content approved' : 'Targeting approved';
    if (none) {
      items.push({ id: kind, label, state: 'todo', detail: 'Checked once a delivery exists.' });
      continue;
    }
    const states = deliveries.map((d) => ({ d, s: approvalFor(journey, d.key)[kind] }));
    const rejected = states.find((x) => x.s.status === 'rejected');
    const pending = states.filter((x) => x.s.status === 'pending');
    if (rejected) items.push({ id: kind, label, state: 'blocked', detail: `Rejected for "${rejected.d.name}"${rejected.s.by ? ` by ${rejected.s.by}` : ''}.`, fix: { kind: 'delivery', key: rejected.d.key }, fixLabel: 'Review' });
    else if (pending.length) items.push({ id: kind, label, state: 'todo', detail: `${pending.length} of ${states.length} deliver${states.length === 1 ? 'y' : 'ies'} waiting.`, fix: { kind: 'delivery', key: pending[0].d.key }, fixLabel: 'Approve' });
    else {
      const last = states.map((x) => x.s).sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')))[0];
      items.push({ id: kind, label, state: 'done', detail: `Approved${last?.by ? ` by ${last.by}` : ''}.` });
    }
  }

  if (none) items.push({ id: 'audience', label: 'Audience counted', state: 'todo', detail: 'Checked once a delivery exists.' });
  else {
    const uncounted = deliveries.find((d) => d.audience === null || d.audience === undefined);
    const total = deliveries.reduce((s, d) => s + Number(d.audience ?? 0), 0);
    if (uncounted) {
      items.push({
        id: 'audience',
        label: 'Audience counted',
        state: 'todo',
        detail: `Not counted yet for "${uncounted.name}". Run the workflow once in preview from the builder to see how many people it reaches.`,
        fix: uncounted.source === 'legacy' ? undefined : { kind: 'builder', jobId: uncounted.jobId },
        fixLabel: uncounted.source === 'legacy' ? undefined : 'Open builder',
      });
    } else if (total === 0) {
      items.push({ id: 'audience', label: 'Audience counted', state: 'blocked', detail: 'The last count found nobody to send to. Check the targeting.', fix: { kind: 'builder', jobId: deliveries[0].jobId }, fixLabel: 'Open builder' });
    } else items.push({ id: 'audience', label: 'Audience counted', state: 'done', detail: `${total.toLocaleString()} ${total === 1 ? 'person' : 'people'} reach the Send step.` });
  }

  const hasSchedule = Boolean(journey.starts_at) || workflows.some(scheduleOn);
  items.push(
    hasSchedule
      ? { id: 'schedule', label: 'Schedule set', state: 'done', detail: journey.starts_at ? `Starts ${defaultFmt(journey.starts_at)}.` : 'The workflow runs on a schedule.' }
      : { id: 'schedule', label: 'Schedule set', state: 'todo', detail: 'Set a start date in Edit, or a schedule on the workflow.', fix: { kind: 'tab', tab: 'edit' }, fixLabel: 'Set dates' },
  );

  const firstOpen = items.find((i) => i.state !== 'done') ?? null;
  return { items, ready: !firstOpen, firstOpen };
}
