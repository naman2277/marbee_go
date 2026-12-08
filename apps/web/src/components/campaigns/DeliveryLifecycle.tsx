import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ArrowUpDown,
  AlertTriangle,
  Info,
  Lightbulb,
  Trash2,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Columns3,
  Download,
  ExternalLink,
  FileText,
  Filter,
  Globe,
  Link2,
  Loader2,
  MousePointerClick,
  RefreshCw,
  Search,
  Send,
  SlidersHorizontal,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import { Button } from '@/components/ui';
import {
  ACTIVE_STAGES,
  DELIVERY_STAGE,
  RECIPIENT_STATUS,
  DELETABLE_STAGES,
  STAGE_STEPS,
  deliveryFunnel,
  deliveryInsights,
  deliveryNote,
  pctText,
  deliveryStage,
  emptyCounts,
  exclusionsByReason,
  recipientStatus,
  sendProgress,
  skippedRows,
  workflowRows,
  type CampaignDeliveryRow,
  type FunnelStep,
  type Insight,
  type SkippedRows,
  type DeliveryCounts,
  type DeliveryStage,
  type RecipientStatus,
} from '@/lib/campaign-delivery-lifecycle';
import type { EngagementQuery, EngagementRow, RecipientPage, RecipientQuery, RecipientRow, RecipientSort } from '@/lib/campaign-deliveries-api';
import { SendPushActivityConfigurator } from '@/components/channels/SendPushActivityConfigurator';
import { PushDevicePreview } from '@/components/channels/PushDevicePreview';
import type { UpstreamSource } from '@/lib/push-columns';
import { scanTokens } from '@/lib/push-personalization';

/** The Web Push Send step of a delivery, as it is now in its workflow (name + config). */
export type SendStep = {
  label: string;
  config: Record<string, unknown>;
  columns?: string[];
  sources?: UpstreamSource[];
  /** Rows that reached the step in the last run: the preview is filled in for these people (D-037). */
  sampleRows?: Record<string, unknown>[];
};

const fmtWhen = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const skippedTotal = (stats: Record<string, unknown> | null | undefined) => skippedRows(stats).reduce((a, r) => a + r.n, 0);
const n = (v: number | undefined | null) => (v === undefined || v === null ? '—' : v.toLocaleString());

export function DeliveryStagePill({ status }: { status: string }) {
  const st = deliveryStage(status);
  const s = DELIVERY_STAGE[st];
  const Icon = st === 'preparing' || st === 'sending' ? Loader2 : st === 'suppressing' ? Filter : st === 'ready' ? CheckCircle2 : st === 'sent' ? Check : st === 'failed' ? XCircle : X;
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${s.pill}`} title={s.hint}>
      <Icon className={`h-3 w-3 ${st === 'preparing' || st === 'sending' ? 'animate-spin' : ''}`} />
      {s.label}
    </span>
  );
}

function RecipientPill({ status }: { status: string }) {
  const s = RECIPIENT_STATUS[recipientStatus(status)];
  return <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${s.pill}`}>{s.label}</span>;
}

function Panel({ title, sub, action, children, flush }: { title?: React.ReactNode; sub?: React.ReactNode; action?: React.ReactNode; children: React.ReactNode; flush?: boolean }) {
  return (
    <section className="rounded-2xl border border-slate-200/80 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
      {title && (
        <header className="flex flex-wrap items-start justify-between gap-2 px-5 pt-4">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
            {sub && <p className="mt-0.5 text-[11px] leading-relaxed text-slate-500">{sub}</p>}
          </div>
          {action}
        </header>
      )}
      <div className={flush ? 'pt-3' : 'px-5 pb-5 pt-3'}>{children}</div>
    </section>
  );
}

const shortId = (id: string) => `DLV-${id.replace(/-/g, '').slice(0, 6).toUpperCase()}`;

// ─── Overview: the prepared deliveries of a campaign ───────────────────

export function DeliveriesLifecyclePanel({
  deliveries,
  counts,
  workflowName,
  hrefFor,
  busyId,
  canSend,
  onSend,
  onRefresh,
  refreshing,
  approvalOf,
  onApprove,
  approvingKey,
}: {
  deliveries: CampaignDeliveryRow[];
  counts: Map<string, DeliveryCounts>;
  workflowName: (d: CampaignDeliveryRow) => string;
  hrefFor: (d: CampaignDeliveryRow) => string;
  busyId: string | null;
  canSend: boolean;
  onSend: (d: CampaignDeliveryRow) => void;
  onRefresh: () => void;
  refreshing: boolean;
  /** Content approval of the delivery's Send step (D-033: approved here, beside the status, before Send now). */
  approvalOf?: (d: CampaignDeliveryRow) => ContentApproval;
  onApprove?: (d: CampaignDeliveryRow, status: 'approved' | 'rejected') => void;
  /** delivery_key being approved or rejected right now. */
  approvingKey?: string | null;
}) {
  const [showAll, setShowAll] = useState(false);
  const [stage, setStage] = useState<DeliveryStage | 'all'>('all');
  const stageCounts = new Map<DeliveryStage, number>();
  for (const d of deliveries) { const st = deliveryStage(d.status); stageCounts.set(st, (stageCounts.get(st) ?? 0) + 1); }
  const filtered = stage === 'all' ? deliveries : deliveries.filter((d) => deliveryStage(d.status) === stage);
  const visible = showAll ? filtered : filtered.slice(0, 8);
  const waiting = stageCounts.get('ready') ?? 0;
  return (
    <Panel
      flush
      title="Deliveries"
      sub={
        waiting
          ? `${waiting} ready and waiting for Send now. Open one to check who gets it and who was excluded.`
          : 'A delivery appears when a workflow run reaches its Send step. It is prepared and checked against exclusions before anyone can send it.'
      }
      action={
        <span className="flex items-center gap-1.5">
          {deliveries.length > 0 && (
            <select
              value={stage}
              onChange={(e) => { setStage(e.target.value as DeliveryStage | 'all'); setShowAll(false); }}
              aria-label="Filter deliveries by status"
              className="h-7 rounded-lg border border-slate-200 bg-white pl-2 pr-7 text-[11px] font-semibold text-slate-600 hover:border-slate-300 focus:border-indigo-400 focus:outline-none"
            >
              <option value="all">All statuses ({deliveries.length})</option>
              {(Object.keys(DELIVERY_STAGE) as DeliveryStage[]).filter((k) => stageCounts.has(k) || k === stage).map((k) => (
                <option key={k} value={k}>{DELIVERY_STAGE[k].label} ({stageCounts.get(k) ?? 0})</option>
              ))}
            </select>
          )}
          <button onClick={onRefresh} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700" title="Refresh" aria-label="Refresh deliveries">
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
        </span>
      }
    >
      {!deliveries.length ? (
        <p className="border-t border-slate-100 px-5 py-8 text-center text-xs text-slate-500">
          No deliveries yet. Run the workflows (Run now) and each Send step prepares one here. Nothing is sent before you press Send now.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px] text-xs">
            <thead>
              <tr className="border-y border-slate-100 bg-slate-50/70 text-left text-[11px] font-semibold text-slate-500">
                <th className="py-2.5 pl-5 pr-3">Delivery</th>
                <th className="px-3 py-2.5">Status</th>
                <th className="px-3 py-2.5 text-right">Targeted</th>
                <th className="px-3 py-2.5 text-right">Excluded</th>
                <th className="px-3 py-2.5 text-right">To send</th>
                <th className="px-3 py-2.5 text-right">Sent</th>
                <th className="px-3 py-2.5 text-right">Failed</th>
                <th className="py-2.5 pl-3 pr-5 text-right">Action</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((d) => {
                const c = counts.get(d.id) ?? emptyCounts();
                const st = deliveryStage(d.status);
                const prepared = st !== 'preparing' && st !== 'suppressing';
                const approval = approvalOf?.(d);
                const approved = !approval || approval.status === 'approved';
                return (
                  <tr key={d.id} className={`border-t border-slate-100 ${st === 'ready' ? 'bg-sky-50/40' : ''}`}>
                    <td className="py-3 pl-5 pr-3">
                      <span className="flex items-center gap-2.5">
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600"><Globe className="h-4 w-4" /></span>
                        <span className="min-w-0">
                          <Link to={hrefFor(d)} className="block truncate text-[13px] font-semibold text-slate-900 hover:text-indigo-700">{d.name || 'Web Push'}</Link>
                          <span className="block truncate text-[11px] text-slate-400">
                            {workflowName(d)} · Web Push · <span className="font-mono">{shortId(d.id)}</span>
                          </span>
                        </span>
                      </span>
                    </td>
                    <td className="px-3 py-3">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <DeliveryStagePill status={d.status} />
                        {approval && (st === 'ready' || st === 'preparing' || st === 'suppressing') && (
                          <ApprovalControls approval={approval} busy={approvingKey != null && approvingKey === d.delivery_key} canDecide={canSend && Boolean(onApprove)} onDecide={(s) => onApprove?.(d, s)} />
                        )}
                      </span>
                      <span className="mt-1 block max-w-[260px] truncate text-[11px] text-slate-500">{deliveryNote(d, c, fmtWhen)}</span>
                      {st === 'sending' && (
                        <span className="mt-1 block h-1 w-36 overflow-hidden rounded-full bg-slate-100">
                          <span className="block h-full rounded-full bg-emerald-500" style={{ width: `${sendProgress(c)}%` }} />
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-3 text-right font-mono text-slate-700">{workflowRows(d.stats, c) ? n(workflowRows(d.stats, c)) : '—'}</td>
                    <td className={`px-3 py-3 text-right font-mono ${c.excluded + skippedTotal(d.stats) ? 'text-amber-700' : 'text-slate-300'}`}>{prepared ? n(c.excluded + skippedTotal(d.stats)) : '—'}</td>
                    <td className={`px-3 py-3 text-right font-mono ${prepared ? 'text-slate-900' : 'text-slate-300'}`}>{prepared ? n(c.targetable) : '—'}</td>
                    <td className={`px-3 py-3 text-right font-mono ${c.sent ? 'text-slate-700' : 'text-slate-300'}`}>{c.sent ? n(c.sent) : '—'}</td>
                    <td className={`px-3 py-3 text-right font-mono ${c.failed ? 'text-red-700' : 'text-slate-300'}`}>{c.failed ? n(c.failed) : '—'}</td>
                    <td className="py-3 pl-3 pr-5 text-right">
                      {st === 'ready' && canSend ? (
                        <span className="inline-flex items-center gap-2">
                          <Link to={hrefFor(d)} className="text-xs font-semibold text-slate-600 hover:text-indigo-700">Review</Link>
                          <Button onClick={() => onSend(d)} disabled={busyId === d.id || !c.targetable || !approved} className="text-xs" title={!approved ? 'Approve the content first' : c.targetable ? 'Send to everyone targetable now' : 'Nobody is left to send to'}>
                            {busyId === d.id ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Send className="mr-1.5 h-3.5 w-3.5" />}
                            Send now
                          </Button>
                        </span>
                      ) : (
                        <Link to={hrefFor(d)} className="inline-flex items-center gap-1 text-xs font-semibold text-slate-600 hover:text-indigo-700">
                          <ExternalLink className="h-3.5 w-3.5" />
                          Open
                        </Link>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!filtered.length && (
            <p className="border-t border-slate-100 px-5 py-6 text-center text-xs text-slate-500">
              No deliveries are {DELIVERY_STAGE[stage as DeliveryStage]?.label.toLowerCase() ?? 'in this status'}.{' '}
              <button onClick={() => setStage('all')} className="font-semibold text-indigo-600 hover:text-indigo-800">Show all</button>
            </p>
          )}
          {filtered.length > 8 && (
            <button onClick={() => setShowAll((v) => !v)} className="w-full border-t border-slate-100 py-2 text-[11px] font-semibold text-slate-500 hover:text-slate-800">
              {showAll ? 'Show fewer' : `Show all ${filtered.length}`}
            </button>
          )}
        </div>
      )}
    </Panel>
  );
}

/** Approve / Reject beside a prepared delivery's status. */
function ApprovalControls({
  approval,
  busy,
  canDecide,
  onDecide,
}: {
  approval: ContentApproval;
  busy: boolean;
  canDecide: boolean;
  onDecide: (s: 'approved' | 'rejected') => void;
}) {
  const who = approval.by ? ` by ${approval.by}` : '';
  if (approval.status === 'approved') {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700" title={`Content approved${who}${approval.at ? ` · ${fmtWhen(approval.at)}` : ''}`}>
        <CheckCircle2 className="h-3 w-3" /> Approved
      </span>
    );
  }
  const label = approval.status === 'rejected' ? `Rejected${who}` : approval.status === 'changed' ? 'Changed since approval' : 'Needs approval';
  return (
    <span className="inline-flex items-center gap-1">
      <span className={`text-[11px] font-semibold ${approval.status === 'rejected' ? 'text-red-700' : 'text-amber-700'}`}>{label}</span>
      {canDecide && (
        <>
          <button
            onClick={() => onDecide('approved')}
            disabled={busy}
            className="inline-flex items-center gap-1 rounded-md bg-indigo-600 px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
            title="Approve the content (message, links) of this delivery"
          >
            {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />} Approve
          </button>
          {approval.status !== 'rejected' && (
            <button
              onClick={() => onDecide('rejected')}
              disabled={busy}
              className="rounded-md px-1.5 py-0.5 text-[11px] font-semibold text-slate-500 hover:bg-red-50 hover:text-red-700 disabled:opacity-50"
              title="Reject: it cannot be sent until the content is fixed and approved"
            >
              Reject
            </button>
          )}
        </>
      )}
    </span>
  );
}

// ─── Send now confirmation ─────────────────────────────────────────────

export function SendNowDialog({
  delivery,
  counts,
  busy,
  error,
  onClose,
  onConfirm,
}: {
  delivery: CampaignDeliveryRow;
  counts: DeliveryCounts;
  busy: boolean;
  error: string;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-xs" role="dialog" aria-modal="true" aria-labelledby="send-now-title" onKeyDown={(e) => e.key === 'Escape' && !busy && onClose()}>
      <div className="w-full max-w-md space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600"><Send className="h-5 w-5" /></span>
          <div className="min-w-0">
            <h3 id="send-now-title" className="text-base font-bold text-slate-900">Send &ldquo;{delivery.name || 'Web Push'}&rdquo; now?</h3>
            <p className="mt-0.5 font-mono text-[11px] text-slate-400">{shortId(delivery.id)} · Web Push</p>
          </div>
        </div>
        <dl className="grid grid-cols-3 gap-2 rounded-xl bg-slate-50 p-3 text-center">
          <div><dt className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Targeted</dt><dd className="font-mono text-sm font-semibold text-slate-800">{n(counts.targeted)}</dd></div>
          <div><dt className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Excluded</dt><dd className="font-mono text-sm font-semibold text-amber-700">{n(counts.excluded)}</dd></div>
          <div><dt className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Will receive</dt><dd className="font-mono text-sm font-semibold text-slate-900">{n(counts.pending)}</dd></div>
        </dl>
        <p className="text-sm text-slate-600">
          The push goes to {counts.pending.toLocaleString()} {counts.pending === 1 ? 'person' : 'people'} now, on every subscribed browser they have. The daily Web Push limit still applies. Messages can&apos;t be recalled once sent. Your name is recorded in Activity.
        </p>
        {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">{error}</p>}
        <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
          <Button variant="ghost" onClick={onClose} disabled={busy} className="text-xs">No, go back</Button>
          <Button autoFocus onClick={onConfirm} disabled={busy || !counts.pending} className="text-xs font-semibold">
            {busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Send className="mr-1.5 h-3.5 w-3.5" />}
            {busy ? 'Sending…' : 'Yes, send now'}
          </Button>
        </div>
      </div>
    </div>
  );
}

// ─── One delivery, opened in full ──────────────────────────────────────

export type DeliveryTab = 'content' | 'audience' | 'exclusions' | 'engagement';
export type ContentApproval = { status: 'approved' | 'pending' | 'rejected' | 'changed'; by?: string; at?: string };

export function DeliveryDetailView({
  delivery,
  counts,
  campaignName,
  campaignHref,
  workflowName,
  runHref,
  builderHref,
  approval,
  canSend,
  busy,
  tab,
  onTab,
  onSend,
  onCancel,
  onDelete,
  loadRecipients,
  exportCsv,
  canEdit = false,
  step,
  tenantId = '',
  environment = 'production',
  onSaveStep,
  loadEngagement,
}: {
  delivery: CampaignDeliveryRow;
  counts: DeliveryCounts;
  campaignName: string;
  campaignHref: string;
  workflowName: string;
  runHref?: string;
  builderHref?: string;
  approval: ContentApproval;
  canSend: boolean;
  busy: boolean;
  tab: DeliveryTab;
  onTab: (t: DeliveryTab) => void;
  onSend: () => void;
  onCancel: () => void;
  /** Deletes a delivery that was never sent (sql/118). No handler = no Delete button. */
  onDelete?: () => void;
  loadRecipients: (q: RecipientQuery) => Promise<RecipientPage>;
  exportCsv?: (q: Omit<RecipientQuery, 'limit' | 'offset'>, columns: string[]) => Promise<void>;
  /** Member may edit campaigns (journeys.write): Configure message. */
  canEdit?: boolean;
  /** The delivery's Send step as it is now in the workflow; null = the step was removed. */
  step?: SendStep | null;
  tenantId?: string;
  environment?: string;
  /** Saves the step (and this delivery while it is Ready), sql/113; approval resets. */
  onSaveStep?: (label: string, config: Record<string, unknown>) => Promise<void>;
  /** Opens and clicks of this delivery (sql/115). No loader = no Engagement tab. */
  loadEngagement?: (q: EngagementQuery) => Promise<{ rows: EngagementRow[]; total: number }>;
}) {
  const st = deliveryStage(delivery.status);
  const ready = st === 'ready';
  const skipped = skippedRows(delivery.stats);
  const skippedN = skipped.reduce((a, r) => a + r.n, 0);
  const excludedAll = counts.excluded + skippedN;
  const canDelete = Boolean(onDelete) && canSend && DELETABLE_STAGES.has(st);
  const sendBlock = !canSend
    ? 'You need permission to publish campaigns to send.'
    : approval.status === 'changed'
      ? 'The message changed after it was approved. Approve the content again on the campaign, then send.'
      : approval.status !== 'approved'
        ? 'Approve the content of this Send step on the campaign first.'
        : !counts.pending
          ? 'Nobody is left to send to.'
          : null;

  return (
    <div className="space-y-6">
      <Link to={campaignHref} className="inline-flex items-center gap-1 text-xs font-semibold text-slate-500 hover:text-slate-800">
        <ArrowLeft className="h-3.5 w-3.5" /> Back to campaign
      </Link>
      <div className="space-y-4">
        <nav className="flex flex-wrap items-center gap-1 text-xs text-slate-500" aria-label="Breadcrumb">
          <Link to="/campaigns" className="font-medium hover:text-slate-800">Campaigns</Link>
          <ChevronRight className="h-3 w-3 text-slate-300" />
          <Link to={campaignHref} className="font-medium hover:text-slate-800">{campaignName}</Link>
          <ChevronRight className="h-3 w-3 text-slate-300" />
          <span className="font-semibold text-slate-800">{shortId(delivery.id)}</span>
        </nav>
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-2xl font-semibold tracking-tight text-slate-900">{delivery.name || 'Web Push'}</h1>
              <DeliveryStagePill status={delivery.status} />
            </div>
            <p className="mt-1.5 text-xs text-slate-500">
              Delivery ID: <span className="font-mono font-medium text-slate-700">{shortId(delivery.id)}</span> · Web Push · Workflow: {workflowName}
              {runHref && (
                <>
                  {' · '}
                  <Link to={runHref} className="font-mono hover:text-indigo-700">RUN-{(delivery.run_id ?? '').replace(/-/g, '').slice(0, 6).toUpperCase()}</Link>
                </>
              )}
              {' · '}
              {deliveryNote(delivery, counts, fmtWhen)}
            </p>
          </div>
          {(ready || canDelete) && (
            <div className="flex shrink-0 flex-col items-end gap-1.5">
              <div className="flex items-center gap-2">
                {ready && <Button variant="ghost" onClick={onCancel} disabled={busy || !canSend} className="text-xs text-slate-500 hover:text-slate-800">Cancel delivery</Button>}
                {canDelete && (
                  <Button variant="ghost" onClick={onDelete} disabled={busy} className="text-xs text-red-600 hover:bg-red-50 hover:text-red-700" title="Delete this delivery. It was never sent.">
                    <Trash2 className="mr-1.5 h-3.5 w-3.5" /> Delete delivery
                  </Button>
                )}
                {ready && <Button onClick={onSend} disabled={busy || Boolean(sendBlock)} className="text-xs" title={sendBlock ?? 'Send to everyone targetable now'}>
                  {busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Send className="mr-1.5 h-3.5 w-3.5" />}
                  Send now
                </Button>}
              </div>
              {sendBlock && <p className="max-w-xs text-right text-[11px] text-amber-700">{sendBlock}</p>}
            </div>
          )}
        </div>
      </div>

      <Stepper delivery={delivery} counts={counts} />

      {st === 'failed' && delivery.error && (
        <p className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">{delivery.error}</p>
      )}

      <DeliveryReport delivery={delivery} counts={counts} stage={st} onTab={onTab} />

      <nav className="inline-flex flex-wrap gap-1 rounded-xl bg-slate-100 p-1" role="tablist" aria-label="Delivery">
        {(
          [
            { id: 'content', label: 'Content', icon: FileText, count: undefined },
            { id: 'audience', label: 'Targetable audience', icon: Users, count: counts.targetable },
            { id: 'exclusions', label: 'Exclusions', icon: Filter, count: excludedAll },
            ...(loadEngagement ? ([{ id: 'engagement', label: 'Engagement', icon: MousePointerClick, count: undefined }] as const) : []),
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => onTab(t.id)}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-indigo-500 ${tab === t.id ? 'bg-slate-900 text-white shadow-sm' : 'text-slate-600 hover:bg-white/70'}`}
          >
            <t.icon className="h-3.5 w-3.5" />
            {t.label}
            {t.count !== undefined && <span className={`rounded-full px-1.5 text-[10px] ${tab === t.id ? 'bg-white/20 text-white' : 'bg-white text-slate-500'}`}>{t.count.toLocaleString()}</span>}
          </button>
        ))}
      </nav>

      {tab === 'content' && <ContentTab delivery={delivery} counts={counts} approval={approval} builderHref={builderHref} canEdit={canEdit} step={step} tenantId={tenantId} environment={environment} onSaveStep={onSaveStep} />}
      {tab === 'audience' && <AudienceTab deliveryId={delivery.id} counts={counts} stage={st} loadRecipients={loadRecipients} exportCsv={exportCsv} />}
      {tab === 'engagement' && loadEngagement && <EngagementTab deliveryId={delivery.id} live={ACTIVE_STAGES.has(st) || st === 'sent'} loadEngagement={loadEngagement} />}
      {tab === 'exclusions' && <ExclusionsTab deliveryId={delivery.id} counts={counts} skipped={skipped} loadRecipients={loadRecipients} exportCsv={exportCsv} />}
    </div>
  );
}

const STATUS_ORDER: RecipientStatus[] = ['sent', 'sending', 'pending', 'failed', 'cancelled', 'excluded'];
const STATUS_BAR: Record<RecipientStatus, string> = {
  sent: 'bg-emerald-500',
  sending: 'bg-emerald-300',
  pending: 'bg-indigo-500',
  failed: 'bg-red-500',
  cancelled: 'bg-zinc-400',
  excluded: 'bg-amber-400',
};

const INSIGHT_TONE: Record<Insight['tone'], { icon: typeof Info; cls: string }> = {
  good: { icon: CheckCircle2, cls: 'text-emerald-600' },
  warn: { icon: AlertTriangle, cls: 'text-amber-600' },
  bad: { icon: XCircle, cls: 'text-red-600' },
  info: { icon: Info, cls: 'text-slate-400' },
};

/** How the workflow's rows became the people this push goes to, and what stands out (D-038). */
function DeliveryReport({ delivery, counts, stage, onTab }: { delivery: CampaignDeliveryRow; counts: DeliveryCounts; stage: DeliveryStage; onTab: (t: DeliveryTab) => void }) {
  const funnel = deliveryFunnel(delivery.stats, counts, stage);
  const insights = deliveryInsights(delivery.stats, counts, stage);
  const base = funnel[0]?.n ?? 0;
  const last = funnel[funnel.length - 1];
  const barTone = (s: FunnelStep) => (s.key === 'sent' ? 'bg-emerald-500' : s.key === 'targetable' ? 'bg-indigo-500' : 'bg-slate-300');

  return (
    <section className="grid overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)] lg:grid-cols-[minmax(0,1fr)_340px]">
      <div className="flex flex-col p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900">Audience funnel</h2>
          <p className="text-xs tabular-nums text-slate-500">
            {base
              ? `${base.toLocaleString()} ${base === 1 ? 'row' : 'rows'} in → ${last.n.toLocaleString()} ${last.key === 'sent' ? 'sent' : 'targetable'} (${pctText(last.n, base)})`
              : 'No rows reached this Send step yet'}
          </p>
        </div>
        <ol className="mt-4 grid gap-3" style={{ gridTemplateColumns: `repeat(${funnel.length}, minmax(0, 1fr))` }}>
          {funnel.map((s, i) => (
            <li key={s.key} className="min-w-0">
              <div className="flex h-5 items-center">
                {s.drop ? (
                  s.drop.tab ? (
                    <button
                      type="button"
                      onClick={() => onTab(s.drop!.tab!)}
                      className="truncate rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800 ring-1 ring-amber-200 hover:bg-amber-100"
                      title="See who and why on the Exclusions tab"
                    >
                      −{s.drop.n.toLocaleString()} {s.drop.label}
                    </button>
                  ) : (
                    <span className="truncate rounded-full bg-red-50 px-2 py-0.5 text-[10px] font-semibold text-red-700 ring-1 ring-red-200">−{s.drop.n.toLocaleString()} {s.drop.label}</span>
                  )
                ) : i > 0 ? (
                  <span className="text-[10px] font-medium text-slate-400">No loss</span>
                ) : null}
              </div>
              <p className="mt-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">{s.label}</p>
              <p className={`mt-1 text-[28px] font-semibold leading-none tracking-tight tabular-nums ${s.key === 'sent' ? 'text-emerald-700' : 'text-slate-900'}`}>{s.n.toLocaleString()}</p>
              <div className="mt-3 h-2 overflow-hidden rounded-full bg-slate-100" aria-hidden>
                <div className={`h-full rounded-full ${barTone(s)}`} style={{ width: `${base ? Math.max(s.n ? 2 : 0, (s.n / base) * 100) : 0}%` }} />
              </div>
              <p className="mt-1.5 flex justify-between gap-2 text-[11px] text-slate-500">
                <span className="truncate">{s.hint}</span>
                {i > 0 && base > 0 && <span className="shrink-0 font-mono tabular-nums text-slate-400">{pctText(s.n, base)}</span>}
              </p>
            </li>
          ))}
        </ol>
        {counts.targeted > 0 && (
          <div className="mt-auto border-t border-slate-100 pt-4">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">People by status now</p>
            <div className="mt-2 flex h-2.5 overflow-hidden rounded-full bg-slate-100" aria-hidden>
              {STATUS_ORDER.filter((k) => counts[k] > 0).map((k) => (
                <div key={k} className={STATUS_BAR[k]} style={{ width: `${(counts[k] / counts.targeted) * 100}%` }} />
              ))}
            </div>
            <ul className="mt-2.5 flex flex-wrap gap-x-5 gap-y-1.5 text-xs text-slate-600">
              {STATUS_ORDER.filter((k) => counts[k] > 0).map((k) => (
                <li key={k} className="flex items-center gap-1.5">
                  <span className={`h-2 w-2 rounded-full ${STATUS_BAR[k]}`} />
                  {RECIPIENT_STATUS[k].label}
                  <span className="font-mono font-semibold tabular-nums text-slate-900">{counts[k].toLocaleString()}</span>
                  <span className="text-slate-400">{pctText(counts[k], counts.targeted)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <aside className="border-t border-slate-100 bg-slate-50/60 p-5 lg:border-l lg:border-t-0">
        <h2 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
          <Lightbulb className="h-4 w-4 text-amber-500" /> Insights
        </h2>
        {insights.length ? (
          <ul className="mt-3 space-y-3">
            {insights.slice(0, 4).map((x) => {
              const t = INSIGHT_TONE[x.tone];
              return (
                <li key={x.title} className="flex gap-2.5">
                  <t.icon className={`mt-0.5 h-4 w-4 shrink-0 ${t.cls}`} />
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-slate-800">{x.title}</p>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-slate-500">{x.text}</p>
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="mt-3 text-xs text-slate-500">Insights appear once the delivery is prepared.</p>
        )}
      </aside>
    </section>
  );
}

function Stepper({ delivery, counts }: { delivery: CampaignDeliveryRow; counts: DeliveryCounts }) {
  const st = deliveryStage(delivery.status);
  // Where a cancelled / failed delivery stopped.
  const reached: DeliveryStage = st === 'cancelled' ? 'ready' : st === 'failed' ? (delivery.ready_at ? 'ready' : 'suppressing') : st;
  const idx = STAGE_STEPS.indexOf(reached);
  const detail: Partial<Record<DeliveryStage, string>> = {
    preparing: delivery.started_at ? `${fmtWhen(delivery.started_at)} · ${workflowRows(delivery.stats, counts).toLocaleString()} rows` : undefined,
    suppressing: delivery.ready_at ? `${(counts.excluded + skippedTotal(delivery.stats)).toLocaleString()} excluded` : undefined,
    ready: delivery.confirmed_at ? `${delivery.confirmed_by_name ?? 'Confirmed'} · ${fmtWhen(delivery.confirmed_at)}` : undefined,
    sending: delivery.confirmed_at ? `${(counts.sent + counts.failed).toLocaleString()} done` : undefined,
    sent: delivery.completed_at && st === 'sent' ? `${fmtWhen(delivery.completed_at)} · ${counts.failed.toLocaleString()} failed` : undefined,
  };
  return (
    <ol className="flex flex-wrap items-center gap-2 rounded-2xl border border-slate-200/80 bg-white px-5 py-3.5 text-xs shadow-[0_1px_2px_rgba(15,23,42,0.04)]" aria-label="Delivery progress">
      {STAGE_STEPS.map((s, i) => {
        const done = i < idx || (i === idx && st === 'sent');
        const current = i === idx && st !== 'sent';
        const stopped = current && (st === 'cancelled' || st === 'failed');
        return (
          <li key={s} className="flex items-center gap-2" aria-current={current ? 'step' : undefined}>
            <span className={`flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-bold ${done ? 'bg-emerald-600 text-white' : stopped ? 'bg-red-500 text-white' : current ? 'bg-sky-600 text-white' : 'bg-slate-100 text-slate-400'}`}>
              {done ? <Check className="h-3.5 w-3.5" /> : stopped ? <X className="h-3.5 w-3.5" /> : i + 1}
            </span>
            <span className={`font-semibold ${current || done ? 'text-slate-900' : 'text-slate-400'}`}>
              {stopped ? DELIVERY_STAGE[st].label : DELIVERY_STAGE[s].label}
            </span>
            {(done || current) && detail[s] && <span className="font-mono text-[10px] text-slate-400">{detail[s]}</span>}
            {i < STAGE_STEPS.length - 1 && <ChevronRight className="h-3.5 w-3.5 text-slate-300" />}
          </li>
        );
      })}
    </ol>
  );
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');

function ContentTab({
  delivery,
  counts,
  approval,
  builderHref,
  canEdit,
  step,
  tenantId,
  environment,
  onSaveStep,
}: {
  delivery: CampaignDeliveryRow;
  counts: DeliveryCounts;
  approval: ContentApproval;
  builderHref?: string;
  canEdit?: boolean;
  step?: SendStep | null;
  tenantId?: string;
  environment?: string;
  onSaveStep?: (label: string, config: Record<string, unknown>) => Promise<void>;
}) {
  const c = delivery.content ?? {};
  const [configuring, setConfiguring] = useState(false);
  const ready = deliveryStage(delivery.status) === 'ready';
  const configureBlock = !onSaveStep
    ? null
    : !canEdit
      ? 'You need permission to edit campaigns.'
      : step === undefined
        ? 'Loading the Send step…'
        : !step
          ? 'This Send step is no longer in its workflow.'
          : null;
  const configureHint = ready
    ? 'Changes this delivery and the Send step in its workflow. The new message must be approved again before Send now.'
    : 'This delivery is already ' + deliveryStage(delivery.status) + '. Changes apply to the Send step, so the next run sends the new message.';
  const approvalText =
    approval.status === 'approved'
      ? `Approved${approval.by ? ` by ${approval.by}` : ''}${approval.at ? ` · ${fmtWhen(approval.at)}` : ''}`
      : approval.status === 'changed'
        ? 'Changed after approval: approve it again before sending'
        : approval.status === 'rejected'
          ? `Rejected${approval.by ? ` by ${approval.by}` : ''}`
          : 'Not approved yet';
  const link = bareLink(c.click_url);
  const buttons = (c.actions ?? []).filter((x): x is { title: string; url?: string } => Boolean(x?.title));
  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
      <Panel
        title="Message"
        sub={onSaveStep ? (configureBlock ?? configureHint) : 'What every targetable person receives, as captured when the delivery was prepared.'}
        action={
          <div className="flex items-center gap-2">
            {builderHref && (
              <Link to={builderHref} className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-semibold text-slate-500 hover:bg-slate-50 hover:text-slate-800">
                <ExternalLink className="h-3.5 w-3.5" /> Open in builder
              </Link>
            )}
            {onSaveStep && (
              <Button variant="secondary" onClick={() => setConfiguring(true)} disabled={Boolean(configureBlock)} className="text-xs" title={configureBlock ?? 'Channel, template, title, body, link, imagery, buttons and delivery behaviour'}>
                <SlidersHorizontal className="mr-1.5 h-3.5 w-3.5" /> Configure message
              </Button>
            )}
          </div>
        }
      >
        <div className="space-y-5">
          {/* The message itself */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-4">
            <p className="text-base font-semibold text-slate-900">{c.title || <span className="font-normal text-slate-400">No title</span>}</p>
            <p className="mt-1 whitespace-pre-line text-sm leading-relaxed text-slate-700">{c.body ? withTokens(c.body) : <span className="text-slate-400">No body</span>}</p>
            <p className="mt-3 flex min-w-0 items-center gap-1.5 text-xs text-slate-500">
              <Link2 className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              {link ? <span className="truncate font-mono text-indigo-700">{link}</span> : <span>No click link: opens your site</span>}
            </p>
          </div>

          <MsgSection title="Sent with">
            <MsgRow label="Channel">{str(delivery.stats?.channel_name) || (delivery.provider_id ? 'Web Push channel' : 'Default Web Push channel')}</MsgRow>
            <MsgRow label="Template">{str(delivery.stats?.template_name) || <span className="text-slate-400">None, written on the step</span>}</MsgRow>
          </MsgSection>

          <MsgSection title="Imagery">
            {!(bareLink(c.icon_url) || bareLink(c.image_url) || bareLink(c.badge_url)) ? (
              <MsgRow label="Images"><span className="text-slate-400">None: Chrome shows the site icon</span></MsgRow>
            ) : (
            <div className="grid grid-cols-3 gap-3 py-3">
              {([['Icon', c.icon_url], ['Large image', c.image_url], ['Badge', c.badge_url]] as const).map(([k, v]) => (
                <div key={k} className="min-w-0">
                  <div className="flex h-14 items-center justify-center overflow-hidden rounded-lg border border-slate-200 bg-white">
                    {bareLink(v) ? <img src={bareLink(v)} alt="" className="max-h-full max-w-full object-contain" /> : <span className="text-[11px] text-slate-400">None</span>}
                  </div>
                  <p className="mt-1 text-[11px] font-medium text-slate-500">{k}</p>
                </div>
              ))}
            </div>
            )}
          </MsgSection>

          <MsgSection title="Buttons & behaviour">
            <MsgRow label="Buttons">
              {buttons.length ? (
                <span className="flex flex-wrap gap-1.5">
                  {buttons.map((b, i) => (
                    <span key={i} className="inline-flex items-center rounded-md border border-slate-200 bg-white px-2 py-0.5 text-xs font-medium text-slate-700" title={bareLink(b.url) || 'Opens the click link'}>
                      {b.title}
                    </span>
                  ))}
                </span>
              ) : (
                <span className="text-slate-400">None</span>
              )}
            </MsgRow>
            <MsgRow label="On screen">{c.require_interaction ? 'Stays until the person closes it' : 'Closes on its own'}</MsgRow>
            <MsgRow label="Expires">{`Dropped if not delivered within ${Math.round((c.ttl_seconds ?? 86400) / 3600)} h`}</MsgRow>
          </MsgSection>

          <div
            className={`flex items-center gap-2 rounded-xl px-3 py-2.5 text-xs font-medium ${
              approval.status === 'approved' ? 'bg-emerald-50 text-emerald-800' : approval.status === 'rejected' ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-800'
            }`}
          >
            {approval.status === 'approved' ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : approval.status === 'rejected' ? <XCircle className="h-4 w-4 shrink-0" /> : <AlertTriangle className="h-4 w-4 shrink-0" />}
            <span className="min-w-0">Content {approvalText.charAt(0).toLowerCase() + approvalText.slice(1)}</span>
          </div>
        </div>
      </Panel>
      <div className="space-y-5">
      <Panel title="Preview" sub="As Chrome shows it on each device">
        <PushDevicePreview
          content={{
            title: c.title ?? '',
            body: c.body,
            url: c.click_url,
            icon: c.icon_url,
            image: c.image_url,
            badge: c.badge_url,
            actions: c.actions,
            require_interaction: c.require_interaction,
          }}
          tz={c.personalization_tz || 'UTC'}
          rows={step?.sampleRows ?? []}
          compact
        />
      </Panel>
      <DeliveryDetailsPanel delivery={delivery} counts={counts} approval={approval} />
      </div>
      {configuring && onSaveStep && step && (
        <ConfigureStepDialog
          step={step}
          tenantId={tenantId ?? ''}
          environment={environment ?? 'production'}
          note={configureHint}
          onClose={() => setConfiguring(false)}
          onSave={async (label, config) => {
            await onSaveStep(label, config);
            setConfiguring(false);
          }}
        />
      )}
    </div>
  );
}

function MsgSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">{title}</p>
      <div className="divide-y divide-slate-100 rounded-xl border border-slate-200/80 [&>*]:px-3">{children}</div>
    </div>
  );
}

function MsgRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-4 py-2.5 text-sm">
      <span className="w-24 shrink-0 text-xs text-slate-500">{label}</span>
      <span className="min-w-0 flex-1 break-words text-slate-800">{children}</span>
    </div>
  );
}

/** Body text with {{column}} tokens shown as chips (filled in per person when sent). */
function withTokens(text: string) {
  return text.split(/(\{\{[^}]+\}\})/g).map((part, i) =>
    /^\{\{[^}]+\}\}$/.test(part) ? (
      <span key={i} className="mx-0.5 rounded bg-indigo-50 px-1 py-px font-mono text-[12px] text-indigo-700 ring-1 ring-indigo-100" title="Filled in for each person">
        {part.slice(2, -2).trim()}
      </span>
    ) : (
      part
    ),
  );
}

/** A link with no site after the scheme ("https://") goes nowhere: treat it as empty. */
const bareLink = (v: unknown) => (typeof v === 'string' && v.trim() && !/^https?:\/\/\s*$/i.test(v.trim()) ? v.trim() : '');
const isHttp = (v: string) => !v || /^https?:\/\/\S+$/i.test(v);

/** Configure message: the builder's complete Web Push editor (name, channel, template, message) with a live preview. */
function ConfigureStepDialog({
  step,
  tenantId,
  environment,
  note,
  onClose,
  onSave,
}: {
  step: SendStep;
  tenantId: string;
  environment: string;
  note: string;
  onClose: () => void;
  onSave: (label: string, config: Record<string, unknown>) => Promise<void>;
}) {
  const [label, setLabel] = useState(step.label);
  const [config, setConfig] = useState<Record<string, unknown>>(() => ({
    ...step.config,
    url: bareLink(step.config.url),
    icon: bareLink(step.config.icon),
    image: bareLink(step.config.image),
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const text = (k: string) => (typeof config[k] === 'string' ? (config[k] as string).trim() : '');
  const t = { title: text('title'), body: text('body'), url: text('url'), icon: text('icon'), image: text('image'), badge: text('badge') };
  const actions = Array.isArray(config.actions) ? (config.actions as Array<{ title?: string; url?: string }>) : [];
  const ttl = config.ttl_hours === undefined ? 24 : Number(config.ttl_hours);
  const problem = !t.title
    ? 'Add a title.'
    : t.title.length > 200 || t.body.length > 1000
      ? 'Title is limited to 200 characters and body to 1,000.'
      : ![t.url, t.icon, t.image, t.badge, ...actions.map((a) => (a.url ?? '').trim())].every(isHttp)
        ? 'Links and images must start with http:// or https://'
        : /\{\{/.test(t.icon + t.image + t.badge + actions.map((a) => `${a.title ?? ''}${a.url ?? ''}`).join(''))
          ? 'Personalisation is allowed in the title, body and click link only.'
          : actions.length > 2 || actions.some((a) => !(a.title ?? '').trim() || (a.title ?? '').length > 40)
            ? 'Up to 2 buttons, each with a label of at most 40 characters.'
            : !(ttl >= 1 && ttl <= 672)
              ? 'Time to live is 1 to 672 hours.'
              : (scanTokens(t.title, t.body, t.url).problems[0] ?? null);
  const changed = label.trim() !== step.label.trim() || JSON.stringify(config) !== JSON.stringify({ ...step.config, url: bareLink(step.config.url), icon: bareLink(step.config.icon), image: bareLink(step.config.image) });
  const save = async () => {
    if (problem || busy) return;
    setBusy(true);
    setError('');
    try {
      await onSave(label.trim(), config);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-xs" role="dialog" aria-modal="true" aria-labelledby="configure-message-title">
      <div className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-start justify-between gap-4 border-b border-slate-100 px-6 py-4">
          <div>
            <h3 id="configure-message-title" className="text-base font-bold text-slate-900">Configure message</h3>
            <p className="mt-0.5 text-xs text-slate-500">{note}</p>
          </div>
          <button onClick={onClose} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" aria-label="Close"><X className="h-4 w-4" /></button>
        </div>
        <div className="flex-1 overflow-y-auto px-6 py-5">
          <SendPushActivityConfigurator
            activityName={label}
            onActivityNameChange={setLabel}
            config={config}
            onChange={(next) => setConfig(next as Record<string, unknown>)}
            tenantId={tenantId}
            environment={environment}
            columns={step.columns ?? []}
            sources={step.sources ?? []}
            sampleRows={step.sampleRows ?? []}
            showConfigureButton={false}
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 px-6 py-3">
          <p className={`text-xs ${error ? 'font-semibold text-red-700' : problem ? 'text-amber-700' : 'text-slate-500'}`}>{error || problem || (changed ? 'Ready to save.' : 'No changes yet.')}</p>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={onClose} disabled={busy} className="text-xs">Cancel</Button>
            <Button onClick={save} disabled={busy || Boolean(problem) || !changed} className="text-xs font-semibold">
              {busy && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
              Save message
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Who did what to this delivery, and when: prepared → approved → sent → finished (or cancelled / failed). */
function DeliveryDetailsPanel({ delivery, counts, approval }: { delivery: CampaignDeliveryRow; counts: DeliveryCounts; approval: ContentApproval }) {
  const st = deliveryStage(delivery.status);
  const at = (iso: string | null | undefined) => (iso ? fmtWhen(iso) : '');
  const skippedN = skippedRows(delivery.stats).reduce((a, r) => a + r.n, 0);
  const devices = Number(delivery.stats?.devices) || 0;
  const done = st === 'sent' || st === 'sending';

  // Figures: what came in and, once sending started, what went out.
  const figures: Array<[string, number, string]> = [
    ['Rows', workflowRows(delivery.stats, counts), 'text-slate-900'],
    ...(devices ? ([['Devices', devices, 'text-slate-900']] as Array<[string, number, string]>) : []),
    ...(skippedN ? ([['Skipped', skippedN, 'text-amber-700']] as Array<[string, number, string]>) : []),
    ...(done
      ? ([['Sent', counts.sent, 'text-emerald-700'], ['Failed', counts.failed, counts.failed ? 'text-red-700' : 'text-slate-900']] as Array<[string, number, string]>)
      : []),
  ];

  // Timeline: each step with when it happened and who did it.
  type Tone = 'done' | 'todo' | 'bad' | 'warn';
  // Once sending started, the approval it was sent with is what matters (a later edit of the step is for the next run).
  const wasApproved = approval.status === 'approved' || (approval.status === 'changed' && Boolean(delivery.confirmed_at));
  const steps: Array<{ label: string; when?: string; who?: string | null; tone: Tone; note?: string }> = [
    { label: 'Prepared', when: at(delivery.ready_at ?? delivery.started_at ?? delivery.created_at), tone: 'done' },
    wasApproved
      ? // An approval dated after the send is a later re-approval of the step, not the one this delivery went out with.
        approval.at && delivery.confirmed_at && approval.at > delivery.confirmed_at
        ? { label: 'Content approved', note: 'Before it was sent', tone: 'done' }
        : { label: 'Content approved', when: at(approval.at), who: approval.by, tone: 'done' }
      : approval.status === 'rejected'
        ? { label: 'Content rejected', when: at(approval.at), who: approval.by, tone: 'bad' }
        : approval.status === 'changed'
          ? { label: 'Approval needed again', note: 'The message changed after it was approved', tone: 'warn' }
          : { label: 'Content approval', note: 'Not approved yet', tone: 'todo' },
  ];
  if (st === 'cancelled') {
    steps.push({ label: 'Cancelled', when: at(delivery.cancelled_at), who: delivery.cancelled_by_name, tone: 'bad' });
  } else if (st === 'failed') {
    steps.push({ label: 'Failed', note: delivery.error ?? undefined, tone: 'bad' });
  } else {
    steps.push(
      delivery.confirmed_at
        ? { label: 'Sent', when: at(delivery.confirmed_at), who: delivery.confirmed_by_name ?? 'Someone', tone: 'done' }
        : { label: 'Send now', note: 'Not sent yet', tone: 'todo' },
    );
    steps.push(
      delivery.completed_at
        ? { label: 'Finished', when: at(delivery.completed_at), tone: 'done' }
        : { label: 'Finished', note: st === 'sending' ? 'Going out now' : undefined, tone: 'todo' },
    );
  }
  const dot: Record<Tone, string> = {
    done: 'bg-emerald-500 ring-emerald-100',
    todo: 'bg-white ring-slate-200 border border-slate-300',
    bad: 'bg-red-500 ring-red-100',
    warn: 'bg-amber-500 ring-amber-100',
  };

  return (
    <Panel title="Delivery details" sub="Who prepared, approved and sent it, and when">
      <div className="flex divide-x divide-slate-100 rounded-lg bg-slate-50 py-2">
        {figures.map(([k, v, tone]) => (
          <div key={k} className="min-w-0 flex-1 px-2 text-center">
            <p className={`text-sm font-bold tabular-nums ${tone}`}>{v.toLocaleString()}</p>
            <p className="truncate text-[10px] text-slate-400">{k}</p>
          </div>
        ))}
      </div>
      <ol className="mt-4 space-y-0">
        {steps.map((x, i) => (
          <li key={x.label} className="relative flex gap-3 pb-4 last:pb-0">
            {i < steps.length - 1 && <span aria-hidden className="absolute left-[5px] top-4 h-full w-px bg-slate-200" />}
            <span aria-hidden className={`relative mt-1 h-[11px] w-[11px] shrink-0 rounded-full ring-4 ${dot[x.tone]}`} />
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline justify-between gap-2">
                <p className={`text-xs font-semibold ${x.tone === 'todo' ? 'text-slate-400' : x.tone === 'bad' ? 'text-red-700' : x.tone === 'warn' ? 'text-amber-700' : 'text-slate-800'}`}>{x.label}</p>
                {x.when && <p className="shrink-0 text-[11px] tabular-nums text-slate-500">{x.when}</p>}
              </div>
              {x.who && <p className="truncate text-[11px] text-slate-500" title={x.who}>by {x.who}</p>}
              {x.note && <p className="break-words text-[11px] text-slate-400">{x.note}</p>}
            </div>
          </li>
        ))}
      </ol>
    </Panel>
  );
}

// ─── Recipient tables (log rows + customer columns) ─────────────────────

const COLUMNS_KEY = 'marbee.delivery.columns';
const DEFAULT_COLUMNS = ['email', 'city'];
const HIDDEN_FIELDS = new Set(['id', 'first_name', 'last_name', 'middle_name', 'title', 'created_at', 'updated_at']);

function readColumns(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(COLUMNS_KEY) ?? 'null');
    return Array.isArray(v) && v.every((x) => typeof x === 'string') ? v.slice(0, 12) : DEFAULT_COLUMNS;
  } catch {
    return DEFAULT_COLUMNS;
  }
}

const label = (k: string) => k.replace(/_/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase()).replace(/\bDob\b/, 'Date of birth');

function cell(v: unknown): string {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

function customerName(r: RecipientRow): string {
  if (r.subscriber_id && !r.customer_id) {
    const d = r.device ?? {};
    const what = [d.browser, d.os].filter((x) => typeof x === 'string' && x.trim()).join(' on ');
    return `Anonymous device${what ? ` · ${what}` : ''}`;
  }
  const c = r.customer ?? {};
  const name = [c.first_name, c.last_name].filter((x) => typeof x === 'string' && x.trim()).join(' ');
  return name || String(c.email ?? c.mobile ?? 'Unknown customer');
}

const PAGE = 50;

function useRecipients(deliveryId: string, q: Omit<RecipientQuery, 'limit' | 'offset'>, page: number, load: (q: RecipientQuery) => Promise<RecipientPage>, live: boolean) {
  return useQuery({
    queryKey: ['delivery-recipients', deliveryId, q.view, q.status ?? null, q.reason ?? null, q.search ?? '', q.sort ?? null, q.dir ?? 'asc', page],
    queryFn: () => load({ ...q, limit: PAGE, offset: page * PAGE }),
    placeholderData: (prev) => prev,
    refetchInterval: live ? 5000 : false,
  });
}

/** A column header that sorts the list: click for ascending, again for descending, a third time for the default order. */
function SortTh<K extends string>({
  label: text,
  by,
  sort,
  onSort,
  className,
  align = 'left',
}: {
  label: string;
  by: K;
  sort: { by: K; dir: 'asc' | 'desc' } | null;
  onSort: (by: K) => void;
  className?: string;
  align?: 'left' | 'right';
}) {
  const active = sort?.by === by;
  const Icon = !active ? ArrowUpDown : sort.dir === 'asc' ? ArrowUp : ArrowDown;
  return (
    <th className={className} aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button
        type="button"
        onClick={() => onSort(by)}
        className={`group inline-flex items-center gap-1 ${align === 'right' ? 'flex-row-reverse' : ''} ${active ? 'text-slate-900' : 'hover:text-slate-800'}`}
      >
        {text}
        <Icon className={`h-3 w-3 ${active ? 'text-indigo-600' : 'text-slate-300 group-hover:text-slate-500'}`} />
      </button>
    </th>
  );
}

function ColumnPicker({ columns, onChange, available }: { columns: string[]; onChange: (c: string[]) => void; available: string[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  const fields = [...new Set([...available, ...columns])].filter((k) => !HIDDEN_FIELDS.has(k)).sort();
  return (
    <div className="relative" ref={ref}>
      <Button variant="secondary" onClick={() => setOpen((v) => !v)} className="text-xs" aria-expanded={open}>
        <Columns3 className="mr-1.5 h-3.5 w-3.5" />
        Configure columns
      </Button>
      {open && (
        <div className="absolute right-0 top-full z-20 mt-2 w-80 rounded-xl border border-slate-200 bg-white p-3 shadow-xl">
          <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Delivery log (always shown)</p>
          <p className="mt-1 text-[11px] text-slate-600">Customer · Status · Reason · Message ID · Updated</p>
          <div className="my-3 border-t border-slate-100" />
          <p className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400"><Link2 className="h-3 w-3" /> From customer profile</p>
          <p className="mt-0.5 text-[10px] text-slate-400">Linked by customer_id → customers</p>
          {fields.length ? (
            <ul className="mt-2 grid max-h-64 grid-cols-2 gap-1 overflow-y-auto">
              {fields.map((k) => (
                <li key={k}>
                  <label className="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-xs text-slate-700 hover:bg-slate-50">
                    <input
                      type="checkbox"
                      checked={columns.includes(k)}
                      onChange={() => onChange(columns.includes(k) ? columns.filter((x) => x !== k) : [...columns, k].slice(0, 12))}
                      className="accent-indigo-600"
                    />
                    <span className="truncate">{label(k)}</span>
                  </label>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-[11px] text-slate-400">Fields appear once rows are loaded.</p>
          )}
        </div>
      )}
    </div>
  );
}

function RecipientTable({
  deliveryId,
  view,
  status,
  reason,
  live,
  loadRecipients,
  exportCsv,
  toolbar,
  showReasonAsPill,
}: {
  deliveryId: string;
  view: 'targetable' | 'excluded';
  status?: string | null;
  reason?: string | null;
  live: boolean;
  loadRecipients: (q: RecipientQuery) => Promise<RecipientPage>;
  exportCsv?: (q: Omit<RecipientQuery, 'limit' | 'offset'>, columns: string[]) => Promise<void>;
  toolbar?: React.ReactNode;
  showReasonAsPill?: boolean;
}) {
  const [search, setSearch] = useState('');
  const [term, setTerm] = useState('');
  const [page, setPage] = useState(0);
  const [columns, setColumnsState] = useState<string[]>(readColumns);
  const [exporting, setExporting] = useState(false);
  const [sort, setSort] = useState<{ by: RecipientSort; dir: 'asc' | 'desc' } | null>(null);
  const sortBy = (by: RecipientSort) =>
    setSort((cur) => (cur?.by !== by ? { by, dir: by === 'updated' ? 'desc' : 'asc' } : cur.dir === 'asc' ? { by, dir: 'desc' } : cur.dir === 'desc' && by !== 'updated' ? null : { by, dir: 'asc' }));
  const setColumns = (c: string[]) => {
    setColumnsState(c);
    try {
      localStorage.setItem(COLUMNS_KEY, JSON.stringify(c));
    } catch {
      /* private mode: the choice just isn't remembered */
    }
  };
  useEffect(() => setPage(0), [status, reason, term, sort]);
  useEffect(() => {
    const t = setTimeout(() => setTerm(search), 350);
    return () => clearTimeout(t);
  }, [search]);
  const q = { view, status, reason, search: term, sort: sort?.by ?? null, dir: sort?.dir ?? 'asc' };
  const { data, isLoading, error, isFetching } = useRecipients(deliveryId, q, page, loadRecipients, live);
  const rows = data?.rows ?? [];
  const total = data?.total ?? 0;
  const available = useMemo(() => {
    const keys = new Set<string>();
    for (const r of rows) Object.keys(r.customer ?? {}).forEach((k) => keys.add(k));
    return [...keys];
  }, [rows]);
  const pages = Math.max(1, Math.ceil(total / PAGE));

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 px-5 pb-3">
        <div className="flex flex-wrap items-center gap-1.5">{toolbar}</div>
        <div className="flex items-center gap-1.5">
          <div className="relative">
            <Search className="absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Find a customer…" aria-label="Find a customer" className="w-44 rounded-lg border border-slate-200 py-1 pl-7 pr-2 text-xs focus:border-indigo-400 focus:outline-none" />
          </div>
          <ColumnPicker columns={columns} onChange={setColumns} available={available} />
          {exportCsv && (
            <Button
              variant="secondary"
              className="text-xs"
              disabled={exporting || !total}
              onClick={async () => {
                setExporting(true);
                try {
                  await exportCsv(q, columns);
                } finally {
                  setExporting(false);
                }
              }}
            >
              {exporting ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Download className="mr-1.5 h-3.5 w-3.5" />}
              Export CSV
            </Button>
          )}
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[900px] text-xs">
          <thead>
            <tr className="border-y border-slate-100 bg-slate-50/70 text-left text-[11px] font-semibold text-slate-500">
              <SortTh label="Customer" by="customer" sort={sort} onSort={sortBy} className="py-2.5 pl-5 pr-3" />
              {columns.map((k) => (
                <th key={k} className="px-3 py-2.5">
                  <span className="inline-flex items-center gap-1">{label(k)}<Link2 className="h-3 w-3 text-indigo-400" aria-label="from the customer profile" /></span>
                </th>
              ))}
              <SortTh label="Status" by="status" sort={sort} onSort={sortBy} className="px-3 py-2.5" />
              <SortTh label="Reason" by="reason" sort={sort} onSort={sortBy} className="px-3 py-2.5" />
              {view === 'excluded' ? <th className="px-3 py-2.5">Rule</th> : <th className="px-3 py-2.5">Message ID</th>}
              <SortTh label="Updated" by="updated" sort={sort} onSort={sortBy} className="py-2.5 pl-3 pr-5 text-right" align="right" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((r) => {
              const s = recipientStatus(r.status);
              return (
                <tr key={r.log_id}>
                  <td className="py-2.5 pl-5 pr-3">
                    {r.customer_id ? (
                      <Link to={`/customers/${r.customer_id}`} className="block text-[13px] font-medium text-slate-900 hover:text-indigo-700">{customerName(r)}</Link>
                    ) : (
                      <span className="block text-[13px] font-medium text-slate-900">{customerName(r)}</span>
                    )}
                    <span className="font-mono text-[10px] text-slate-400">{r.customer_id ?? (r.subscriber_id ? `device ${r.subscriber_id}` : '—')}</span>
                  </td>
                  {columns.map((k) => (
                    <td key={k} className="max-w-[220px] truncate px-3 py-2.5 text-slate-600">{cell(r.customer?.[k])}</td>
                  ))}
                  <td className="px-3 py-2.5"><RecipientPill status={r.status} /></td>
                  <td className={`px-3 py-2.5 ${s === 'failed' ? 'font-medium text-red-700' : s === 'sent' ? 'text-emerald-700' : s === 'excluded' ? 'text-amber-800' : 'text-slate-500'}`}>
                    {showReasonAsPill && r.reason ? <span className="inline-block rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800 ring-1 ring-inset ring-amber-200">{r.reason}</span> : r.reason ?? '—'}
                  </td>
                  {view === 'excluded' ? (
                    <td className="px-3 py-2.5 text-slate-600">{r.rule ?? '—'}</td>
                  ) : (
                    <td className="px-3 py-2.5 font-mono text-[11px] text-slate-500">{r.message_id ? r.message_id.slice(0, 13) : '—'}</td>
                  )}
                  <td className="whitespace-nowrap py-2.5 pl-3 pr-5 text-right font-mono text-[11px] text-slate-500">{r.updated_at ? fmtWhen(r.updated_at) : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {isLoading && <p className="flex items-center justify-center gap-2 py-8 text-xs text-slate-400"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading…</p>}
        {error && <p className="px-5 py-6 text-center text-xs text-red-700">{(error as Error).message}</p>}
        {!isLoading && !error && !rows.length && <p className="px-5 py-8 text-center text-xs text-slate-400">{term ? 'Nobody matches that search.' : 'Nobody here.'}</p>}
      </div>
      <div className="flex items-center justify-between border-t border-slate-100 px-5 py-2.5 text-[11px] text-slate-400">
        <span>
          {total ? `Showing ${(page * PAGE + 1).toLocaleString()}–${Math.min(total, page * PAGE + rows.length).toLocaleString()} of ${total.toLocaleString()}` : ''}
          {live && ' · updates live'}
          {isFetching && !isLoading && <Loader2 className="ml-1.5 inline h-3 w-3 animate-spin" />}
        </span>
        {pages > 1 && (
          <span className="flex items-center gap-1">
            <button onClick={() => setPage((p) => Math.max(0, p - 1))} disabled={page === 0} className="rounded p-1 hover:bg-slate-100 disabled:opacity-40" aria-label="Previous page"><ChevronLeft className="h-3.5 w-3.5" /></button>
            <span>Page {page + 1} of {pages.toLocaleString()}</span>
            <button onClick={() => setPage((p) => Math.min(pages - 1, p + 1))} disabled={page >= pages - 1} className="rounded p-1 hover:bg-slate-100 disabled:opacity-40" aria-label="Next page"><ChevronRight className="h-3.5 w-3.5" /></button>
          </span>
        )}
      </div>
    </div>
  );
}

function AudienceTab({
  deliveryId,
  counts,
  stage,
  loadRecipients,
  exportCsv,
}: {
  deliveryId: string;
  counts: DeliveryCounts;
  stage: DeliveryStage;
  loadRecipients: (q: RecipientQuery) => Promise<RecipientPage>;
  exportCsv?: (q: Omit<RecipientQuery, 'limit' | 'offset'>, columns: string[]) => Promise<void>;
}) {
  const [status, setStatus] = useState<RecipientStatus | null>(null);
  const chips = (['pending', 'sending', 'sent', 'failed', 'cancelled'] as const).filter((s) => counts[s] > 0);
  return (
    <Panel
      flush
      title="Targetable audience"
      sub="One row per person in this delivery's log. Pending confirmation until Send now, then Sent (reason “Sent”) or Failed with the reason, once the send is tried."
    >
      <RecipientTable
        deliveryId={deliveryId}
        view="targetable"
        status={status}
        live={ACTIVE_STAGES.has(stage)}
        loadRecipients={loadRecipients}
        exportCsv={exportCsv}
        toolbar={
          <>
            <button onClick={() => setStatus(null)} className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${status === null ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}>
              All · {counts.targetable.toLocaleString()}
            </button>
            {chips.map((s) => (
              <button
                key={s}
                onClick={() => setStatus(s)}
                className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ring-1 ring-inset ${status === s ? 'bg-slate-900 text-white ring-slate-900' : RECIPIENT_STATUS[s].pill}`}
              >
                {RECIPIENT_STATUS[s].label} · {counts[s].toLocaleString()}
              </button>
            ))}
          </>
        }
      />
      {counts.failedByReason.length > 0 && (
        <div className="border-t border-slate-100 px-5 py-3">
          <p className="text-[11px] font-semibold text-slate-500">Why sends failed</p>
          <ul className="mt-1.5 flex flex-wrap gap-1.5">
            {counts.failedByReason.map((f) => (
              <li key={f.reason} className="rounded-full bg-red-50 px-2.5 py-1 text-[11px] font-medium text-red-700 ring-1 ring-inset ring-red-200">
                {f.reason} · {f.n.toLocaleString()}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Panel>
  );
}

function ExclusionsTab({
  deliveryId,
  counts,
  skipped,
  loadRecipients,
  exportCsv,
}: {
  deliveryId: string;
  counts: DeliveryCounts;
  skipped: SkippedRows[];
  loadRecipients: (q: RecipientQuery) => Promise<RecipientPage>;
  exportCsv?: (q: Omit<RecipientQuery, 'limit' | 'offset'>, columns: string[]) => Promise<void>;
}) {
  const groups = exclusionsByReason(counts);
  const [reason, setReason] = useState<string | null>(null);
  return (
    <div className="grid gap-5 lg:grid-cols-[340px_minmax(0,1fr)]">
      <Panel title="Excluded, by reason" sub={`${counts.excluded.toLocaleString()} ${counts.excluded === 1 ? 'person' : 'people'} removed before sending${skipped.length ? ` · ${skipped.reduce((t, r) => t + r.n, 0).toLocaleString()} rows not added` : ''}`}>
        {groups.length ? (
          <ul className="space-y-2">
            {groups.map((g) => {
              const share = counts.excluded ? (g.n / counts.excluded) * 100 : 0;
              const on = reason === g.reason;
              return (
                <li key={g.reason}>
                  <button
                    onClick={() => setReason(on ? null : g.reason)}
                    aria-pressed={on}
                    className={`w-full rounded-xl px-3 py-2.5 text-left transition-colors ${on ? 'bg-amber-50 ring-1 ring-amber-200' : 'hover:bg-slate-50'}`}
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-800">{g.reason}</span>
                      <span className="font-mono text-xs font-semibold text-slate-900">{g.n.toLocaleString()}</span>
                    </span>
                    <span className="mt-1.5 block h-1.5 overflow-hidden rounded-full bg-slate-100">
                      <span className="block h-full rounded-full bg-amber-400" style={{ width: `${share}%` }} />
                    </span>
                    <span className="mt-1 flex justify-between gap-2 text-[10px] text-slate-500">
                      <span className="truncate">Rule: {g.rules.length ? g.rules.join(', ') : '—'}</span>
                      <span>{share.toFixed(1)}%</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : !skipped.length ? (
          <p className="text-xs text-slate-500">Nobody was excluded.</p>
        ) : null}
        {skipped.length > 0 && (
          <div className={groups.length ? 'mt-4 border-t border-slate-100 pt-3' : ''}>
            <p className="text-[11px] font-semibold text-slate-700">Not added to the delivery</p>
            <p className="mt-0.5 text-[10px] text-slate-500">Rows from the workflow that are neither a customer nor an active Web Push device of this workspace, or repeat an earlier row.</p>
            <ul className="mt-2 space-y-1.5">
              {skipped.map((r) => (
                <li key={r.reason} className="rounded-xl bg-slate-50 px-3 py-2">
                  <span className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-800">{r.reason}</span>
                    <span className="font-mono text-xs font-semibold text-slate-900">{r.n.toLocaleString()}</span>
                  </span>
                  <span className="mt-0.5 block text-[10px] text-slate-500">Rule: {r.rule}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Panel>
      <Panel flush title="Excluded customers" sub={reason ? `Filtered: ${reason}. Click it again to show every reason.` : 'All reasons. Pick a reason on the left to narrow the list.'}>
        <RecipientTable deliveryId={deliveryId} view="excluded" reason={reason} live={false} loadRecipients={loadRecipients} exportCsv={exportCsv} showReasonAsPill />
      </Panel>
    </div>
  );
}

// ---- Engagement (D-036): every open / click of the delivery, or one row per person -------------------------
type EngagementSort = 'time' | 'event' | 'person';

function EngagementTab({
  deliveryId,
  live,
  loadEngagement,
}: {
  deliveryId: string;
  live: boolean;
  loadEngagement: (q: EngagementQuery) => Promise<{ rows: EngagementRow[]; total: number }>;
}) {
  const [event, setEvent] = useState<'opened' | 'clicked' | null>(null);
  const [unique, setUnique] = useState(false);
  const [pick, setPick] = useState<'latest' | 'oldest'>('latest');
  const [search, setSearch] = useState('');
  const [term, setTerm] = useState('');
  const [sort, setSort] = useState<{ by: EngagementSort; dir: 'asc' | 'desc' } | null>({ by: 'time', dir: 'desc' });
  const [page, setPage] = useState(0);
  useEffect(() => {
    const t = setTimeout(() => setTerm(search), 350);
    return () => clearTimeout(t);
  }, [search]);
  useEffect(() => setPage(0), [event, unique, pick, term, sort]);
  const sortBy = (by: EngagementSort) =>
    setSort((cur) => (cur?.by === by ? { by, dir: cur.dir === 'asc' ? 'desc' : 'asc' } : { by, dir: by === 'time' ? 'desc' : 'asc' }));
  const q: EngagementQuery = { event, unique, pick, search: term, sort: sort?.by ?? 'time', dir: sort?.dir ?? 'desc', limit: PAGE, offset: page * PAGE };
  const { data, isLoading, error, isFetching } = useQuery({
    queryKey: ['delivery-engagement', deliveryId, event, unique, pick, term, q.sort, q.dir, page],
    queryFn: () => loadEngagement(q),
    placeholderData: (prev) => prev,
    refetchInterval: live ? 15_000 : false,
  });
  const rows = data?.rows ?? [];
  const total = data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE));
  const chip = (on: boolean) => `rounded-full px-2.5 py-1 text-[11px] font-semibold ${on ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`;
  const who = (r: EngagementRow) => {
    const c = r.customer;
    const name = c ? `${c.first_name ?? ''} ${c.last_name ?? ''}`.trim() || c.email || c.mobile : '';
    if (name) return name;
    if (r.device) return `Anonymous device · ${[r.device.browser, r.device.os && `on ${r.device.os}`].filter(Boolean).join(' ') || 'Web Push'}`;
    return 'Unknown';
  };

  return (
    <Panel
      flush
      title="Engagement"
      sub="Every open and click of this delivery, newest first. The same person clicking 5 times shows 5 rows; tick Unique people for one row each."
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-5 pb-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <button onClick={() => setEvent(null)} className={chip(event === null)}>All</button>
          <button onClick={() => setEvent('opened')} className={chip(event === 'opened')}>Opens</button>
          <button onClick={() => setEvent('clicked')} className={chip(event === 'clicked')}>Clicks</button>
          <span className="mx-1 h-4 w-px bg-slate-200" />
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-slate-700">
            <input type="checkbox" checked={unique} onChange={(e) => setUnique(e.target.checked)} className="h-3.5 w-3.5 rounded border-slate-300 accent-indigo-600" />
            Unique people
          </label>
          {unique && (
            <select value={pick} onChange={(e) => setPick(e.target.value as 'latest' | 'oldest')} aria-label="Which event to show per person" className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs focus:border-indigo-400 focus:outline-none">
              <option value="latest">Show latest event</option>
              <option value="oldest">Show first event</option>
            </select>
          )}
        </div>
        <div className="flex items-center gap-2">
          {isFetching && <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-400" />}
          <div className="relative">
            <Search className="absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Find a person…" aria-label="Find a person" className="w-44 rounded-lg border border-slate-200 py-1 pl-7 pr-2 text-xs focus:border-indigo-400 focus:outline-none" />
          </div>
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[820px] text-xs">
          <thead>
            <tr className="border-y border-slate-100 bg-slate-50/70 text-left text-[11px] font-semibold text-slate-500">
              <SortTh label={unique ? 'Person' : 'Customer'} by="person" sort={sort} onSort={sortBy} className="py-2.5 pl-5 pr-3" />
              <SortTh label="Event" by="event" sort={sort} onSort={sortBy} className="px-3 py-2.5" />
              <th className="px-3 py-2.5">Detail</th>
              <th className="px-3 py-2.5 text-right">{unique ? 'Events by this person' : 'Person total'}</th>
              <th className="px-3 py-2.5">Message ID</th>
              <SortTh label="When" by="time" sort={sort} onSort={sortBy} className="py-2.5 pl-3 pr-5 text-right" align="right" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((r) => (
              <tr key={`${r.event_id}`}>
                <td className="py-2.5 pl-5 pr-3">
                  {r.customer_id ? (
                    <Link to={`/customers/${r.customer_id}`} className="block text-[13px] font-medium text-slate-900 hover:text-indigo-700">{who(r)}</Link>
                  ) : (
                    <span className="block text-[13px] font-medium text-slate-900">{who(r)}</span>
                  )}
                  <span className="font-mono text-[10px] text-slate-400">{r.customer_id ?? (r.subscriber_id ? `device ${r.subscriber_id}` : '—')}</span>
                </td>
                <td className="px-3 py-2.5">
                  <span className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${r.event === 'clicked' ? 'bg-indigo-50 text-indigo-700 ring-indigo-200' : 'bg-sky-50 text-sky-700 ring-sky-200'}`}>
                    {r.event === 'clicked' ? 'Clicked' : 'Opened'}
                  </span>
                  {r.repeat && <span className="ml-1.5 text-[10px] font-medium text-slate-400">repeat</span>}
                </td>
                <td className="max-w-[260px] truncate px-3 py-2.5 text-slate-600" title={r.detail.click_url ?? ''}>
                  {r.detail.action ? `Button “${r.detail.action}”` : r.event === 'clicked' ? r.detail.click_url ?? 'Notification' : r.channel === 'web_push' ? 'Web Push' : r.channel}
                </td>
                <td className="px-3 py-2.5 text-right tabular-nums text-slate-700">{r.person_events.toLocaleString()}</td>
                <td className="px-3 py-2.5 font-mono text-[11px] text-slate-500">{r.message_id.slice(0, 13)}</td>
                <td className="whitespace-nowrap py-2.5 pl-3 pr-5 text-right font-mono text-[11px] text-slate-500">{fmtWhen(r.occurred_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {isLoading && <p className="px-5 py-8 text-center text-xs text-slate-400">Loading engagement…</p>}
        {error && <p className="px-5 py-6 text-center text-xs text-red-700">{(error as Error).message}</p>}
        {!isLoading && !error && rows.length === 0 && (
          <p className="px-5 py-10 text-center text-xs text-slate-500">{term || event ? 'Nothing matches these filters.' : 'No opens or clicks yet.'}</p>
        )}
      </div>
      {total > PAGE && (
        <div className="flex items-center justify-between border-t border-slate-100 px-5 py-2.5 text-[11px] text-slate-500">
          <span>
            {(page * PAGE + 1).toLocaleString()}–{Math.min(total, (page + 1) * PAGE).toLocaleString()} of {total.toLocaleString()} {unique ? 'people' : 'events'}
          </span>
          <div className="flex gap-1">
            <button disabled={page === 0} onClick={() => setPage((p) => p - 1)} className="rounded-md p-1 hover:bg-slate-100 disabled:opacity-40" aria-label="Previous page"><ChevronLeft className="h-3.5 w-3.5" /></button>
            <button disabled={page + 1 >= pages} onClick={() => setPage((p) => p + 1)} className="rounded-md p-1 hover:bg-slate-100 disabled:opacity-40" aria-label="Next page"><ChevronRight className="h-3.5 w-3.5" /></button>
          </div>
        </div>
      )}
    </Panel>
  );
}
