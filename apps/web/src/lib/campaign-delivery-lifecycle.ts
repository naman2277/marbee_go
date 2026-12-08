/* ================================================================
   Campaign delivery lifecycle (D-030, SQL 105).

   A run that reaches a Web Push Send step prepares a delivery:
   preparing → suppressing → ready → (Send now) → sending → sent
   (or cancelled / failed). Each person has one customer_delivery_log
   row: pending → excluded | sending → sent | failed (| cancelled).

   Pure functions only (no runtime imports), so `node --test` can load
   this file directly (apps/web/tests/campaign-delivery-lifecycle.test.ts).
   ================================================================ */

export type DeliveryStage = 'preparing' | 'suppressing' | 'ready' | 'sending' | 'sent' | 'cancelled' | 'failed';
export type RecipientStatus = 'pending' | 'excluded' | 'sending' | 'sent' | 'failed' | 'cancelled';

/** A row of public.deliveries with kind = 'campaign'. */
export type CampaignDeliveryRow = {
  id: string;
  tenant_id: string;
  environment: string;
  campaign_id: string;
  run_id: string | null;
  job_id: string | null;
  node_id: string | null;
  delivery_key: string | null;
  name: string | null;
  channel: string;
  status: string;
  stats: Record<string, unknown> | null;
  content: {
    title?: string;
    body?: string;
    icon_url?: string;
    image_url?: string;
    badge_url?: string;
    click_url?: string;
    actions?: Array<{ title?: string; url?: string }>;
    require_interaction?: boolean;
    ttl_seconds?: number;
    personalization_tz?: string;
  } | null;
  /** Content approval snapshot captured at preparation; Send now needs an approval equal to it. */
  content_snapshot?: unknown;
  created_at: string;
  started_at: string | null;
  ready_at: string | null;
  confirmed_at: string | null;
  confirmed_by_name: string | null;
  cancelled_at: string | null;
  cancelled_by_name: string | null;
  completed_at: string | null;
  error: string | null;
  /** Web Push channel (channel_providers.id) pinned at preparation; null = environment default. */
  provider_id?: string | null;
};

/** One row of campaign_delivery_counts(). reason/rule only for excluded / failed rows. */
export type DeliveryCountRow = { delivery_id: string; status: string; reason: string | null; rule: string | null; n: number | string };

export type DeliveryCounts = {
  targeted: number;
  pending: number;
  excluded: number;
  sending: number;
  sent: number;
  failed: number;
  cancelled: number;
  /** targeted − excluded. */
  targetable: number;
  excludedByReason: Array<{ reason: string; rule: string | null; n: number }>;
  failedByReason: Array<{ reason: string; n: number }>;
};

export const DELIVERY_STAGE: Record<DeliveryStage, { label: string; pill: string; hint: string }> = {
  preparing: { label: 'Preparing', pill: 'bg-slate-100 text-slate-700 ring-slate-300', hint: 'Inserting the people who reached this Send step' },
  suppressing: { label: 'Suppressing exclusions', pill: 'bg-amber-50 text-amber-800 ring-amber-200', hint: 'Checking everyone against the exclusion rules' },
  ready: { label: 'Ready to send', pill: 'bg-sky-50 text-sky-800 ring-sky-200', hint: 'Waiting for Send now' },
  sending: { label: 'Sending', pill: 'bg-emerald-50 text-emerald-700 ring-emerald-200', hint: 'Going out now' },
  sent: { label: 'Sent', pill: 'bg-blue-50 text-blue-700 ring-blue-200', hint: 'Finished' },
  cancelled: { label: 'Cancelled', pill: 'bg-zinc-100 text-zinc-600 ring-zinc-300', hint: 'Cancelled before sending' },
  failed: { label: 'Failed', pill: 'bg-red-50 text-red-700 ring-red-200', hint: 'Could not be prepared' },
};

export const RECIPIENT_STATUS: Record<RecipientStatus, { label: string; pill: string }> = {
  pending: { label: 'Pending confirmation', pill: 'bg-sky-50 text-sky-800 ring-sky-200' },
  excluded: { label: 'Excluded', pill: 'bg-amber-50 text-amber-800 ring-amber-200' },
  sending: { label: 'Sending', pill: 'bg-emerald-50 text-emerald-700 ring-emerald-200' },
  sent: { label: 'Sent', pill: 'bg-emerald-50 text-emerald-700 ring-emerald-200' },
  failed: { label: 'Failed', pill: 'bg-red-50 text-red-700 ring-red-200' },
  cancelled: { label: 'Cancelled', pill: 'bg-zinc-100 text-zinc-600 ring-zinc-300' },
};

/** The order the stepper shows (cancelled / failed are shown in place of the step they stopped at). */
export const STAGE_STEPS: DeliveryStage[] = ['preparing', 'suppressing', 'ready', 'sending', 'sent'];

export function deliveryStage(status: string | null | undefined): DeliveryStage {
  return (status && status in DELIVERY_STAGE ? status : 'preparing') as DeliveryStage;
}

export function recipientStatus(status: string | null | undefined): RecipientStatus {
  return (status && status in RECIPIENT_STATUS ? status : 'pending') as RecipientStatus;
}

/** Stages in which the server is still working on the delivery (poll the dashboard while any exists). */
export const ACTIVE_STAGES: ReadonlySet<DeliveryStage> = new Set<DeliveryStage>(['preparing', 'suppressing', 'sending']);

export function emptyCounts(): DeliveryCounts {
  return { targeted: 0, pending: 0, excluded: 0, sending: 0, sent: 0, failed: 0, cancelled: 0, targetable: 0, excludedByReason: [], failedByReason: [] };
}

/** Folds campaign_delivery_counts() rows into per-delivery counts. */
export function foldDeliveryCounts(rows: DeliveryCountRow[]): Map<string, DeliveryCounts> {
  const out = new Map<string, DeliveryCounts>();
  const excl = new Map<string, Map<string, { reason: string; rule: string | null; n: number }>>();
  const fail = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const c = out.get(r.delivery_id) ?? emptyCounts();
    const n = Number(r.n) || 0;
    const s = recipientStatus(r.status);
    c[s] += n;
    c.targeted += n;
    if (s === 'excluded') {
      const m = excl.get(r.delivery_id) ?? new Map();
      const key = `${r.reason ?? 'Excluded'}\u0000${r.rule ?? ''}`;
      const prev = m.get(key);
      m.set(key, { reason: r.reason ?? 'Excluded', rule: r.rule, n: (prev?.n ?? 0) + n });
      excl.set(r.delivery_id, m);
    }
    if (s === 'failed') {
      const m = fail.get(r.delivery_id) ?? new Map();
      const reason = r.reason ?? 'Failed';
      m.set(reason, (m.get(reason) ?? 0) + n);
      fail.set(r.delivery_id, m);
    }
    out.set(r.delivery_id, c);
  }
  for (const [id, c] of out) {
    c.targetable = c.targeted - c.excluded;
    c.excludedByReason = [...(excl.get(id)?.values() ?? [])].sort((a, b) => b.n - a.n || a.reason.localeCompare(b.reason));
    c.failedByReason = [...(fail.get(id)?.entries() ?? [])].map(([reason, n]) => ({ reason, n })).sort((a, b) => b.n - a.n);
  }
  return out;
}

/** Exclusion reasons merged by reason only (several rules can share a reason, e.g. exclusion lists). */
export function exclusionsByReason(counts: DeliveryCounts): Array<{ reason: string; n: number; rules: string[] }> {
  const m = new Map<string, { reason: string; n: number; rules: string[] }>();
  for (const e of counts.excludedByReason) {
    const x = m.get(e.reason) ?? { reason: e.reason, n: 0, rules: [] };
    x.n += e.n;
    if (e.rule && !x.rules.includes(e.rule)) x.rules.push(e.rule);
    m.set(e.reason, x);
  }
  return [...m.values()].sort((a, b) => b.n - a.n || a.reason.localeCompare(b.reason));
}

/** Short status line for a delivery row. */
export function deliveryNote(d: Pick<CampaignDeliveryRow, 'status' | 'ready_at' | 'confirmed_at' | 'confirmed_by_name' | 'completed_at' | 'cancelled_at' | 'cancelled_by_name' | 'error' | 'created_at'>, c: DeliveryCounts, fmt: (iso: string) => string): string {
  switch (deliveryStage(d.status)) {
    case 'preparing':
      return c.targeted ? `Inserting recipients · ${c.targeted.toLocaleString()} so far` : 'Inserting recipients';
    case 'suppressing':
      return `Checking ${c.targeted.toLocaleString()} people against exclusions`;
    case 'ready':
      return d.ready_at ? `Prepared ${fmt(d.ready_at)} · waiting for Send now` : 'Waiting for Send now';
    case 'sending':
      return `Sent by ${d.confirmed_by_name ?? 'someone'}${d.confirmed_at ? ` · ${fmt(d.confirmed_at)}` : ''}`;
    case 'sent':
      return `Finished${d.completed_at ? ` ${fmt(d.completed_at)}` : ''}${d.confirmed_by_name ? ` · sent by ${d.confirmed_by_name}` : ''}`;
    case 'cancelled':
      return `Cancelled${d.cancelled_by_name ? ` by ${d.cancelled_by_name}` : ''}${d.cancelled_at ? ` · ${fmt(d.cancelled_at)}` : ''}`;
    case 'failed':
      return d.error ? `Could not prepare: ${d.error}` : 'Could not prepare';
  }
}

/** Share of the targetable people that have a final outcome (sent or failed), 0–100. */
export function sendProgress(c: DeliveryCounts): number {
  if (!c.targetable) return 0;
  return Math.min(100, Math.round(((c.sent + c.failed + c.cancelled) / c.targetable) * 100));
}

// ─── Feeding the campaign's per-step view ──────────────────────────────

/** Structural subset of CampaignDelivery (campaigns.ts) that the overlay rewrites. */
export type StepLike = {
  key: string;
  status: string;
  targeted: number;
  sent: number;
  failed: number;
  lastRunAt: string | null;
};

/**
 * Prepared deliveries replace node-run numbers for their Send step: preparing is not sending, so the
 * step's node run reports 0 sent. Sent / failed come from the people's rows; status follows the newest
 * delivery, except that anything still being worked on, or waiting for Send now, wins.
 */
export function overlayDeliveries<S extends StepLike>(
  steps: S[],
  deliveries: CampaignDeliveryRow[],
  counts: Map<string, DeliveryCounts>,
): S[] {
  const byKey = new Map<string, CampaignDeliveryRow[]>();
  for (const d of deliveries) {
    if (!d.delivery_key) continue;
    const list = byKey.get(d.delivery_key) ?? [];
    list.push(d);
    byKey.set(d.delivery_key, list);
  }
  return steps.map((s) => {
    const list = (byKey.get(s.key) ?? []).slice().sort((a, b) => b.created_at.localeCompare(a.created_at));
    if (!list.length) return s;
    const c = list.map((d) => counts.get(d.id) ?? emptyCounts());
    const sent = c.reduce((t, x) => t + x.sent, 0);
    const failed = c.reduce((t, x) => t + x.failed, 0);
    const targeted = c.reduce((t, x) => t + x.targetable, 0);
    const stages = list.map((d) => deliveryStage(d.status));
    let status: string;
    if (stages.some((st) => ACTIVE_STAGES.has(st))) status = 'running';
    else if (stages.includes('ready')) status = 'awaiting_send';
    else {
      const latest = stages[0];
      if (latest === 'failed') status = 'failed';
      else if (latest === 'cancelled' && !sent && !failed) status = 'not_sent';
      else status = failed ? (sent ? 'partial' : 'failed') : 'completed';
    }
    const latest = list[0];
    return { ...s, status, sent, failed, targeted, lastRunAt: latest.completed_at ?? latest.confirmed_at ?? latest.ready_at ?? latest.created_at };
  });
}

/** Rows the workflow passed to the Send step that never became recipients (no person to send to).
 *  Recorded on deliveries.stats by the worker; shown on the Exclusions tab beside the per-person reasons. */
export type SkippedRows = { reason: string; rule: string; n: number };

export function skippedRows(stats: Record<string, unknown> | null | undefined): SkippedRows[] {
  const num = (k: string) => Math.max(0, Math.floor(Number(stats?.[k]) || 0));
  return [
    { reason: 'No customer or Web Push device', rule: 'Customer profile', n: num('no_customer_id') },
    { reason: 'Not a customer of this workspace', rule: 'Customer profile', n: num('not_a_customer') },
    { reason: 'Duplicate row', rule: 'One message per person', n: num('duplicates') },
  ].filter((r) => r.n > 0);
}

/** Rows the workflow passed in: stats.rows when recorded, else the people on the delivery plus skipped rows. */
export function workflowRows(stats: Record<string, unknown> | null | undefined, counts: Pick<DeliveryCounts, 'targeted'>): number {
  const skipped = skippedRows(stats).reduce((a, r) => a + r.n, 0);
  const rows = Math.floor(Number(stats?.rows) || 0);
  return Math.max(rows, counts.targeted + skipped);
}

/** Engagement counts as summarised from engagement_log (one event per device for Web Push). */
type EngagementLike = { delivered: number; failed: number; byChannel: Record<string, Partial<Record<string, number>>> };

/**
 * Campaign Web Push is counted per recipient (a customer, or an anonymous device): a recipient is "sent" when the
 * push service accepted it for at least one of their browsers. engagement_log has one event per BROWSER, so a person
 * with two browsers showed 1 sent but 2 delivered, and failures were counted twice (delivery rows + device events).
 * When the campaign has prepared Web Push deliveries, Delivered = recipients sent, and device-level failures are
 * left to the delivery rows. Other channels are unchanged.
 */
export function reconcileWebPushEngagement<E extends EngagementLike>(eng: E, webPush: { sent: number; failed: number } | null): E {
  if (!webPush) return eng;
  const ch = eng.byChannel.web_push ?? {};
  const devDelivered = ch.delivered ?? 0;
  const devFailed = ch.failed ?? 0;
  return {
    ...eng,
    delivered: Math.max(0, eng.delivered - devDelivered) + webPush.sent,
    failed: Math.max(0, eng.failed - devFailed),
    byChannel: { ...eng.byChannel, web_push: { ...ch, delivered: webPush.sent, failed: webPush.failed } },
  };
}

// ─── Delivery report: funnel + insights (D-038) ────────────────────────

/** Stages in which a delivery was never sent, so it can be deleted (sql/118). */
export const DELETABLE_STAGES: ReadonlySet<DeliveryStage> = new Set<DeliveryStage>(['ready', 'cancelled', 'failed']);

export type FunnelStep = {
  key: 'rows' | 'people' | 'targetable' | 'sent';
  label: string;
  n: number;
  hint: string;
  /** People / rows lost on the way into this step. */
  drop?: { n: number; label: string; tab?: 'exclusions' };
};

const share = (n: number, of: number) => (of > 0 ? n / of : 0);
export const pctText = (n: number, of: number) => {
  const p = share(n, of) * 100;
  return `${p === 0 || p === 100 || p >= 10 ? Math.round(p) : p.toFixed(1)}%`;
};

/** Rows → people → targetable → sent: what happened to the rows the workflow passed to the Send step. */
export function deliveryFunnel(stats: Record<string, unknown> | null | undefined, c: DeliveryCounts, stage: DeliveryStage): FunnelStep[] {
  const rows = workflowRows(stats, c);
  const skipped = skippedRows(stats).reduce((a, r) => a + r.n, 0);
  const steps: FunnelStep[] = [
    { key: 'rows', label: 'Workflow rows', n: rows, hint: 'Reached the Send step' },
    {
      key: 'people',
      label: 'People',
      n: c.targeted,
      hint: 'One message each',
      drop: skipped ? { n: skipped, label: skipped === 1 ? 'row not added' : 'rows not added', tab: 'exclusions' } : undefined,
    },
    {
      key: 'targetable',
      label: 'Targetable',
      n: c.targetable,
      hint: stage === 'ready' ? 'Waiting for Send now' : stage === 'cancelled' ? 'Cancelled, not sent' : 'Passed every rule',
      drop: c.excluded ? { n: c.excluded, label: 'excluded by rules', tab: 'exclusions' } : undefined,
    },
  ];
  if (stage === 'sending' || stage === 'sent') {
    const lost = c.failed + c.cancelled;
    steps.push({
      key: 'sent',
      label: 'Sent',
      n: c.sent,
      hint: stage === 'sending' ? `${c.pending + c.sending} still going out` : 'Accepted by the push service',
      drop: lost ? { n: lost, label: 'failed' } : undefined,
    });
  }
  return steps;
}

export type Insight = { tone: 'good' | 'warn' | 'bad' | 'info'; title: string; text: string };

/** Plain-language findings about one delivery, most important first. */
export function deliveryInsights(stats: Record<string, unknown> | null | undefined, c: DeliveryCounts, stage: DeliveryStage): Insight[] {
  const out: Insight[] = [];
  const rows = workflowRows(stats, c);
  if (!rows) return out;
  const reach = share(c.targetable, rows);

  if (!c.targetable && c.targeted + rows > 0) {
    out.push({ tone: 'bad', title: 'Nobody can receive this push', text: 'Every row was dropped or excluded. Check the exclusion reasons before sending again.' });
  } else {
    out.push({
      tone: reach >= 0.6 ? 'good' : reach >= 0.3 ? 'warn' : 'bad',
      title: `${pctText(c.targetable, rows)} reach`,
      text: `${c.targetable.toLocaleString()} of ${rows.toLocaleString()} workflow rows can receive this push.`,
    });
  }

  const top = exclusionsByReason(c)[0];
  if (top && c.targeted) {
    const unreachable = /unsubscribed|token|reachab|no .*device/i.test(top.reason);
    out.push({
      tone: share(top.n, c.targeted) >= 0.25 ? 'warn' : 'info',
      title: `Biggest loss: ${top.reason}`,
      text: `${top.n.toLocaleString()} ${top.n === 1 ? 'person' : 'people'} (${pctText(top.n, c.targeted)} of people)${top.rules.length ? ` · rule ${top.rules.join(', ')}` : ''}.${
        unreachable ? ' These browsers can no longer get pushes; they stay excluded until the person subscribes again.' : ''}`,
    });
  }

  for (const s of skippedRows(stats)) {
    out.push(
      s.reason === 'Duplicate row'
        ? { tone: 'info', title: `${s.n.toLocaleString()} duplicate ${s.n === 1 ? 'row' : 'rows'}`, text: 'Repeated a person already in this delivery, so each person still gets one message. A Deduplicate step before Send drops them earlier.' }
        : { tone: 'info', title: `${s.n.toLocaleString()} ${s.n === 1 ? 'row' : 'rows'}: ${s.reason.toLowerCase()}`, text: 'Not added to the delivery. Check the workflow passes customer_id or a Web Push device.' },
    );
  }

  if (stage === 'sending' || stage === 'sent') {
    const tried = c.sent + c.failed;
    if (tried) {
      const ok = share(c.sent, tried);
      out.push({
        tone: ok >= 0.95 ? 'good' : ok >= 0.8 ? 'warn' : 'bad',
        title: `${pctText(c.sent, tried)} delivered`,
        text: `${c.sent.toLocaleString()} accepted by the push service, ${c.failed.toLocaleString()} failed.`,
      });
    }
    const f = c.failedByReason[0];
    if (f) out.push({ tone: 'bad', title: `Top failure: ${f.reason}`, text: `${f.n.toLocaleString()} ${f.n === 1 ? 'person' : 'people'} (${pctText(f.n, tried || 1)} of attempts).` });
  }
  return out;
}
