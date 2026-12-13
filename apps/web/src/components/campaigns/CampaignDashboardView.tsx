import { useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  Circle,
  Clock,
  ExternalLink,
  FileBarChart,
  FileImage,
  FileSpreadsheet,
  FileText,
  History,
  Info,
  LayoutDashboard,
  Loader2,
  Paperclip,
  PlugZap,
  RefreshCw,
  Rocket,
  RotateCcw,
  Search,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  Workflow,
  X,
  XCircle,
} from 'lucide-react';
import { Breadcrumbs, CampaignStatusBadge, KpiCard, SectionCard, channelIcon } from '@/components/campaigns/CampaignUi';
import { PerformanceCard, pipelineHref } from '@/components/campaigns/CampaignTabs';
import { auditEntryTitle, type AuditLog } from '@/lib/audit';
import {
  campaignCode,
  campaignMeta,
  channelReadiness,
  compactNumber,
  DELIVERY_DISPLAY_STATUS,
  deliveryApproval,
  deliveryState,
  formatDate,
  pct,
  type ApprovalState,
  type CampaignDelivery,
  type CampaignDocument,
  type CampaignExecution,
  type CampaignStatus,
  type CheckFix,
  type CheckItem,
  type DeliveryDisplayStatus,
  type EngagementRow,
  type EngagementSummary,
  type RunRow,
} from '@/lib/campaigns';
import type { JourneyRow } from '@/lib/journeys';

/*
 * Campaign dashboard (founder's sample, 2026-12-03): header with a report summary, segmented tabs,
 * Overview = status + launch checklist + KPIs + deliveries by workflow + recent batches.
 * Every number comes from the server; a dash means "not reported yet", never a made-up zero.
 */

export type CampaignTab = 'dashboard' | 'edit' | 'targeting' | 'logs';
export type DashboardView = 'overview' | 'reports';

const PRE_LAUNCH: CampaignStatus[] = ['draft', 'in_review', 'approved', 'blocked', 'scheduled'];

// ─── Header ────────────────────────────────────────────────────────────

const TABS: { id: CampaignTab; label: string; icon: typeof Info }[] = [
  { id: 'dashboard', label: 'Overview', icon: LayoutDashboard },
  { id: 'edit', label: 'Campaign Details', icon: SlidersHorizontal },
  { id: 'targeting', label: 'Workflows', icon: Workflow },
  { id: 'logs', label: 'Activity', icon: History },
];

export function campaignTotals(exec: CampaignExecution, engagement: EngagementSummary) {
  const sent = exec.totals.sent + engagement.sent;
  return { sent, failed: exec.totals.failed + engagement.failed, delivered: engagement.delivered, opened: engagement.opened, clicked: engagement.clicked, converted: engagement.converted };
}

export function CampaignHeader({
  journey,
  status,
  exec,
  engagement,
  tab,
  onTab,
  reportOpen,
  onReport,
  actions,
}: {
  journey: JourneyRow;
  status: CampaignStatus;
  exec: CampaignExecution;
  engagement: EngagementSummary;
  tab: CampaignTab;
  onTab: (t: CampaignTab) => void;
  reportOpen: boolean;
  onReport: () => void;
  /** The "more" menu and anything else that sits beside the report card. */
  actions?: React.ReactNode;
}) {
  const code = campaignCode(journey);
  const owner = journey.settings?.campaign_owner;
  const t = campaignTotals(exec, engagement);
  const deliveries = exec.deliveries.length;
  const dates = journey.starts_at || journey.ends_at ? `${formatDate(journey.starts_at)} – ${formatDate(journey.ends_at)}` : null;
  return (
    <header className="space-y-4">
      <Breadcrumbs items={[{ label: 'Campaigns', to: '/campaigns' }, { label: code, to: reportOpen ? `/campaigns/${journey.id}` : undefined }, ...(reportOpen ? [{ label: 'Report' }] : [])]} />
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="truncate text-2xl font-semibold tracking-tight text-slate-900">{journey.name}</h1>
            <CampaignStatusBadge status={status} size="sm" />
          </div>
          <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
            <span>
              Campaign ID: <span className="font-mono font-medium text-slate-700">{code}</span>
            </span>
            <Dot />
            <span>
              {deliveries} deliver{deliveries === 1 ? 'y' : 'ies'} in {exec.workflows.length} workflow{exec.workflows.length === 1 ? '' : 's'}
            </span>
            {dates && (
              <>
                <Dot />
                <span>{dates}</span>
              </>
            )}
            <Dot />
            <span>Owner: {owner || <span className="text-slate-400">Unassigned</span>}</span>
          </p>
        </div>
        <div className="flex shrink-0 items-start gap-2">
          <div className="flex items-center gap-4 rounded-2xl border border-slate-200/80 bg-white px-4 py-3 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500">
                <FileBarChart className="h-3.5 w-3.5 text-slate-400" /> Consolidated report
              </p>
              <p className="mt-0.5 font-mono text-xs text-slate-800">
                {t.sent ? (
                  <>
                    {t.sent.toLocaleString()} sent
                    {t.delivered ? <span className="text-slate-500"> · {pct(t.delivered, t.sent)} delivered</span> : null}
                  </>
                ) : (
                  <span className="text-slate-400">Nothing sent yet</span>
                )}
              </p>
            </div>
            <button
              onClick={onReport}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500 ${
                reportOpen ? 'bg-slate-200 text-slate-800' : 'bg-slate-900 text-white hover:bg-slate-800'
              }`}
            >
              <BarChart3 className="h-3.5 w-3.5" /> Report
            </button>
          </div>
          {actions}
        </div>
      </div>
      <nav className="inline-flex max-w-full gap-1 overflow-x-auto rounded-xl bg-slate-100 p-1 [scrollbar-width:none]" role="tablist" aria-label="Campaign sections">
        {TABS.map((x) => {
          const active = tab === x.id && !(x.id === 'dashboard' && reportOpen);
          return (
            <button
              key={x.id}
              role="tab"
              aria-selected={active}
              onClick={() => onTab(x.id)}
              className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-indigo-500 ${
                active ? 'bg-slate-900 text-white shadow-sm' : 'text-slate-600 hover:bg-white/70 hover:text-slate-900'
              }`}
            >
              <x.icon className="h-3.5 w-3.5" />
              {x.label}
              {x.id === 'targeting' && exec.workflows.length > 0 && (
                <span className={`rounded-full px-1.5 text-[10px] ${active ? 'bg-white/20 text-white' : 'bg-white text-slate-500'}`}>{exec.workflows.length}</span>
              )}
            </button>
          );
        })}
      </nav>
    </header>
  );
}

const Dot = () => <span className="text-slate-300">·</span>;

// ─── Status banner ─────────────────────────────────────────────────────

export type BannerTone = 'slate' | 'amber' | 'red' | 'emerald' | 'sky';

/** Banner tone per status — amber when someone has to act, emerald only when the server is sending. */
export const STATUS_BANNER_TONE: Record<CampaignStatus, BannerTone> = {
  draft: 'slate',
  in_review: 'amber',
  approved: 'sky',
  blocked: 'amber',
  scheduled: 'sky',
  sending: 'emerald',
  live: 'emerald',
  paused: 'amber',
  completed: 'slate',
  cancelled: 'slate',
  failed: 'red',
  archived: 'slate',
};

export function StatusBanner({ text, tone = 'slate', title, children }: { text: string; tone?: BannerTone; title?: string; children?: React.ReactNode }) {
  const tones = {
    slate: { box: 'border-slate-200 bg-white', icon: 'bg-slate-100 text-slate-500', Icon: Info },
    sky: { box: 'border-sky-200/70 bg-sky-50/50', icon: 'bg-sky-100 text-sky-600', Icon: CalendarDays },
    amber: { box: 'border-amber-200/70 bg-amber-50/50', icon: 'bg-amber-100 text-amber-600', Icon: AlertTriangle },
    red: { box: 'border-red-200/70 bg-red-50/50', icon: 'bg-red-100 text-red-600', Icon: XCircle },
    emerald: { box: 'border-emerald-200/70 bg-emerald-50/50', icon: 'bg-emerald-100 text-emerald-600', Icon: CheckCircle2 },
  }[tone];
  return (
    <div className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-3 ${tones.box}`} role="status">
      <span className="flex min-w-0 items-center gap-2.5 text-sm text-slate-700">
        <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${tones.icon}`}>
          <tones.Icon className="h-4 w-4" />
        </span>
        <span className="min-w-0">
          {title && <span className="mr-1.5 font-semibold text-slate-900">{title}</span>}
          {text}
        </span>
      </span>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

// ─── Shared bits ───────────────────────────────────────────────────────

function Panel({ title, sub, action, children, className = '', id, flush }: { title?: React.ReactNode; sub?: React.ReactNode; action?: React.ReactNode; children: React.ReactNode; className?: string; id?: string; flush?: boolean }) {
  return (
    <section id={id} className={`rounded-2xl border border-slate-200/80 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)] ${className}`}>
      {title && (
        <header className="flex flex-wrap items-start justify-between gap-2 px-5 pt-4">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
            {sub && <p className="mt-0.5 text-[11px] text-slate-500">{sub}</p>}
          </div>
          {action}
        </header>
      )}
      <div className={flush ? 'pt-3' : 'px-5 pb-5 pt-3'}>{children}</div>
    </section>
  );
}

function StatCard({ label, value, corner, sub, muted }: { label: string; value: string; corner?: string; sub: string; muted?: boolean }) {
  return (
    <div className="rounded-2xl border border-slate-200/80 bg-white px-4 py-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
      <div className="flex items-start justify-between gap-2">
        <p className="text-xs font-semibold text-slate-700">{label}</p>
        {corner && <span className="font-mono text-[10px] text-slate-400">{corner}</span>}
      </div>
      <p className={`mt-2 truncate text-[28px] font-semibold leading-none tracking-tight tabular-nums ${muted ? 'text-slate-300' : 'text-slate-900'}`}>{value}</p>
      <p className="mt-2 truncate text-[11px] text-slate-500" title={sub}>{sub}</p>
    </div>
  );
}

function docIcon(doc: CampaignDocument) {
  const m = doc.mime_type ?? '';
  if (m.startsWith('image/')) return FileImage;
  if (m.includes('csv') || m.includes('sheet') || m.includes('excel')) return FileSpreadsheet;
  return FileText;
}

export type ApprovalHandler = (d: CampaignDelivery, kind: 'content' | 'targeting' | 'both', status: ApprovalState['status']) => void;

// ─── Overview ──────────────────────────────────────────────────────────

export function OverviewView({
  journey,
  status,
  exec,
  engagement,
  banner,
  checklist,
  busyKey,
  onFix,
  onApproval,
  onStop,
  onRefresh,
  refreshing,
  updatedAt,
  approver,
  focusKey,
  onFocusKey,
}: {
  journey: JourneyRow;
  status: CampaignStatus;
  exec: CampaignExecution;
  engagement: EngagementSummary;
  banner: React.ReactNode;
  checklist: { items: CheckItem[]; ready: boolean };
  busyKey: string | null;
  /** Tab / builder / settings / count fixes; delivery fixes are handled here. */
  onFix: (fix: CheckFix) => void;
  onApproval: ApprovalHandler;
  onStop: (d: CampaignDelivery) => void;
  onRefresh: () => void;
  refreshing: boolean;
  /** When the server data was last fetched (ms). */
  updatedAt?: number;
  approver: string;
  focusKey: string | null;
  onFocusKey: (key: string | null) => void;
}) {
  const t = campaignTotals(exec, engagement);
  const preLaunch = PRE_LAUNCH.includes(status);
  const workflowsWithSends = exec.workflows.filter((w) => w.deliveries.length).length;

  const fix = (f: CheckFix) => {
    if (f.kind === 'delivery') {
      onFocusKey(f.key);
      requestAnimationFrame(() => document.getElementById(`delivery-${f.key}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
    } else onFix(f);
  };

  const sentSub = t.sent
    ? `Across ${workflowsWithSends || exec.workflows.length} workflow${(workflowsWithSends || exec.workflows.length) === 1 ? '' : 's'}`
    : status === 'scheduled'
    ? 'Scheduled: nothing sent yet'
    : 'Nothing sent yet';

  return (
    <div className="space-y-5">
      {banner}
      {preLaunch && <LaunchChecklistCard items={checklist.items} ready={checklist.ready} onFix={fix} />}

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatCard label="Total sent" value={t.sent.toLocaleString()} muted={!t.sent} corner={t.failed ? `${compactNumber(t.failed)} failed` : undefined} sub={sentSub} />
        <StatCard
          label="Delivered"
          value={t.delivered ? t.delivered.toLocaleString() : '—'}
          muted={!t.delivered}
          corner={t.delivered ? pct(t.delivered, t.sent) : undefined}
          sub={!t.sent ? 'After sending' : t.delivered ? 'Confirmed by the provider' : 'Waiting for the provider to report'}
        />
        <StatCard
          label="Opens"
          value={t.opened ? t.opened.toLocaleString() : '—'}
          muted={!t.opened}
          corner={t.opened ? pct(t.opened, t.delivered || t.sent) : undefined}
          sub={!t.sent ? 'After sending' : t.opened ? 'Of delivered messages' : 'No opens reported yet'}
        />
        <StatCard
          label="Clicks"
          value={t.clicked ? t.clicked.toLocaleString() : '—'}
          muted={!t.clicked}
          corner={t.clicked ? pct(t.clicked, t.delivered || t.sent) : undefined}
          sub={!t.sent ? 'After sending' : t.converted ? `${t.converted.toLocaleString()} conversion${t.converted === 1 ? '' : 's'}` : t.clicked ? 'Of delivered messages' : 'No clicks reported yet'}
        />
      </div>

      <DeliveriesTable
        journey={journey}
        exec={exec}
        engagement={engagement}
        busyKey={busyKey}
        onApproval={onApproval}
        onStop={onStop}
        onRefresh={onRefresh}
        refreshing={refreshing}
        updatedAt={updatedAt}
        approver={approver}
        open={focusKey}
        onOpen={onFocusKey}
        onFix={fix}
      />

      <RecentBatches journeyId={journey.id} exec={exec} />
    </div>
  );
}

// ─── Launch checklist ──────────────────────────────────────────────────

const CHECK_ICON: Record<CheckItem['state'], React.ReactNode> = {
  done: <CheckCircle2 className="h-4 w-4 text-emerald-600" />,
  todo: <Circle className="h-4 w-4 text-slate-300" />,
  blocked: <XCircle className="h-4 w-4 text-orange-600" />,
};

export function LaunchChecklistCard({ items, ready, onFix }: { items: CheckItem[]; ready: boolean; onFix: (fix: CheckFix) => void }) {
  const done = items.filter((i) => i.state === 'done').length;
  const [expanded, setExpanded] = useState(!ready);
  return (
    <Panel
      id="launch-checklist"
      title={
        <span className="flex items-center gap-2">
          <Rocket className="h-3.5 w-3.5 text-indigo-500" /> Launch checklist
        </span>
      }
      sub={ready ? 'Every check is green. Send now and Schedule are unlocked.' : 'Send now and Schedule unlock when every check is green. Nothing is sent before that.'}
      action={
        <span className="flex items-center gap-2">
          <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${ready ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>
            {done}/{items.length} done
          </span>
          <button onClick={() => setExpanded((v) => !v)} className="text-[11px] font-medium text-slate-500 hover:text-slate-800" aria-expanded={expanded}>
            {expanded ? 'Hide' : 'Show'}
          </button>
        </span>
      }
    >
      <div className="h-1.5 overflow-hidden rounded-full bg-slate-100" aria-hidden>
        <div className={`h-full rounded-full ${ready ? 'bg-emerald-500' : 'bg-indigo-500'}`} style={{ width: `${(done / items.length) * 100}%` }} />
      </div>
      {expanded && (
        <ol className="mt-3 grid gap-1 md:grid-cols-2">
          {items.map((item, i) => (
            <li key={item.id} className={`flex items-start gap-2.5 rounded-lg px-2 py-2 ${item.state === 'blocked' ? 'bg-orange-50/60' : ''}`}>
              <span className="mt-0.5 shrink-0" aria-label={item.state}>{CHECK_ICON[item.state]}</span>
              <span className="min-w-0 flex-1">
                <span className="block text-xs font-semibold text-slate-800">
                  <span className="mr-1 text-slate-400">{i + 1}.</span>
                  {item.label}
                </span>
                <span className="block text-[11px] leading-relaxed text-slate-500">{item.detail}</span>
              </span>
              {item.state !== 'done' && item.fix && (
                <button
                  onClick={() => onFix(item.fix!)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-semibold text-indigo-600 hover:bg-indigo-50 hover:text-indigo-800"
                >
                  {item.fixLabel ?? 'Fix'} <ArrowRight className="h-3 w-3" />
                </button>
              )}
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}

// ─── Deliveries by workflow ────────────────────────────────────────────

type DeliveryFilter = 'all' | DeliveryDisplayStatus;

const REASON_TONE: Record<DeliveryDisplayStatus, string> = {
  to_approve: 'text-amber-800',
  rejected: 'text-red-700',
  blocked: 'text-orange-800',
  ready: 'text-sky-800',
  scheduled: 'text-sky-800',
  in_progress: 'text-emerald-800',
  finished: 'text-slate-700',
  partial: 'text-amber-800',
  not_sent: 'text-slate-700',
  failed: 'text-red-700',
};

function DeliveriesTable({
  journey,
  exec,
  engagement,
  busyKey,
  onApproval,
  onStop,
  onRefresh,
  refreshing,
  updatedAt,
  approver,
  open,
  onOpen,
  onFix,
}: {
  journey: JourneyRow;
  exec: CampaignExecution;
  engagement: EngagementSummary;
  busyKey: string | null;
  onApproval: ApprovalHandler;
  onStop: (d: CampaignDelivery) => void;
  onRefresh: () => void;
  refreshing: boolean;
  updatedAt?: number;
  approver: string;
  open: string | null;
  onOpen: (key: string | null) => void;
  onFix: (fix: CheckFix) => void;
}) {
  const [filter, setFilter] = useState<DeliveryFilter>('all');
  const [q, setQ] = useState('');

  const rows = useMemo(() => {
    // Group by workflow, in the order the workflows are listed.
    const order = new Map(exec.workflows.map((w, i) => [w.pipeline.id, i]));
    return [...exec.deliveries]
      .sort((a, b) => (order.get(a.jobId) ?? 999) - (order.get(b.jobId) ?? 999))
      .map((d) => {
        const approval = deliveryApproval(journey, d.key);
        const next = exec.workflows.find((w) => w.pipeline.id === d.jobId)?.nextSendAt;
        const state = deliveryState(d, approval, (iso) => formatDate(iso, true), next);
        return { d, approval, state };
      });
  }, [exec, journey]);
  // Open the delivery that needs attention first, unless the user picked one.
  const firstAttention = rows.find((r) => ['to_approve', 'rejected', 'failed', 'partial', 'in_progress'].includes(r.state.key)) ?? rows[0];
  const openKey = open ?? firstAttention?.d.key ?? null;
  const visible = rows.filter((r) => (filter === 'all' || r.state.key === filter) && (!q || `${r.d.name} ${r.d.code} ${r.d.jobName}`.toLowerCase().includes(q.toLowerCase())));
  const runById = useMemo(() => new Map(exec.runs.map((r) => [r.id, r])), [exec]);
  const channelCount = useMemo(() => {
    const m = new Map<string, number>();
    exec.deliveries.forEach((d) => m.set(d.channel, (m.get(d.channel) ?? 0) + 1));
    return m;
  }, [exec]);
  const toApprove = rows.filter((r) => r.state.key === 'to_approve').length;

  return (
    <Panel
      flush
      title="Deliveries by workflow"
      sub={toApprove ? `${toApprove} waiting for approval. Open a row to approve it.` : 'Every Send step inside this campaign’s workflows. Open a row for approvals and actions.'}
      action={
        <div className="flex items-center gap-1.5">
          {exec.deliveries.length > 4 && (
            <div className="relative">
              <Search className="absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find…" aria-label="Find a delivery" className="w-28 rounded-lg border border-slate-200 py-1 pl-7 pr-2 text-xs focus:border-indigo-400 focus:outline-none" />
            </div>
          )}
          {exec.deliveries.length > 1 && (
            <select value={filter} onChange={(e) => setFilter(e.target.value as DeliveryFilter)} aria-label="Filter deliveries by status" className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-600 focus:border-indigo-400 focus:outline-none">
              <option value="all">All statuses</option>
              {(Object.keys(DELIVERY_DISPLAY_STATUS) as DeliveryDisplayStatus[]).map((s) => (
                <option key={s} value={s}>{DELIVERY_DISPLAY_STATUS[s].label}</option>
              ))}
            </select>
          )}
          {updatedAt ? <span className="hidden font-mono text-[10px] text-slate-400 sm:inline">Updated {new Date(updatedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</span> : null}
          <button onClick={onRefresh} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700" title="Refresh from the server" aria-label="Refresh deliveries">
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
        </div>
      }
    >
      {!exec.deliveries.length ? (
        <div className="flex flex-col items-center border-t border-slate-100 px-6 py-14 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-50 ring-1 ring-indigo-100">
            <Send className="h-5 w-5 text-indigo-400" />
          </div>
          <p className="mt-4 text-sm font-semibold text-slate-800">No deliveries yet</p>
          <p className="mt-1 max-w-xs text-xs leading-relaxed text-slate-500">
            A delivery is a Send step (email, push, SMS…) inside one of this campaign&apos;s workflows. Add a workflow and it shows up here.
          </p>
          <button onClick={() => onFix({ kind: 'tab', tab: 'targeting' })} className="mt-4 inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-800">
            Go to Workflows <ArrowRight className="h-3 w-3" />
          </button>
        </div>
      ) : !visible.length ? (
        <p className="border-t border-slate-100 px-6 py-10 text-center text-xs text-slate-500">No deliveries match this filter.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-xs">
            <thead>
              <tr className="border-y border-slate-100 bg-slate-50/70 text-left text-[11px] font-semibold text-slate-500">
                <th className="py-2.5 pl-5 pr-3">Delivery</th>
                <th className="px-3 py-2.5">Status</th>
                <th className="px-3 py-2.5 text-right">Audience</th>
                <th className="px-3 py-2.5 text-right">Sent</th>
                <th className="px-3 py-2.5 text-right">Delivered</th>
                <th className="px-3 py-2.5 text-right">Open rate</th>
                <th className="px-3 py-2.5 text-right">Click rate</th>
                <th className="w-10 py-2.5 pr-4" aria-label="Expand" />
              </tr>
            </thead>
            <tbody>
              {visible.map(({ d, approval, state }) => {
                const expanded = openKey === d.key;
                const Icon = channelIcon(d.channel);
                const ds = DELIVERY_DISPLAY_STATUS[state.key];
                const legacy = d.source === 'legacy';
                // Opens/clicks are logged per channel; only attribute them when this is the channel's only delivery.
                const eng = channelCount.get(d.channel) === 1 ? engagement.byChannel[d.channel] ?? {} : null;
                const base = eng?.delivered || d.sent;
                const rate = (v: number | undefined) => (eng && d.sent && v ? pct(v, base) : '—');
                return (
                  <DeliveryRows
                    key={d.key}
                    expanded={expanded}
                    onToggle={() => onOpen(expanded ? '' : d.key)}
                    summary={
                      <>
                        <td className="py-3 pl-5 pr-3">
                          <span className="flex items-center gap-2.5">
                            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
                              <Icon className="h-4 w-4" />
                            </span>
                            <span className="min-w-0">
                              <span className="block truncate text-[13px] font-semibold text-slate-900">{d.name}</span>
                              <span className="block truncate text-[11px] text-slate-400">
                                {legacy ? 'Campaign canvas' : d.jobName} · {d.channelLabel} · <span className="font-mono">{d.code}</span>
                              </span>
                            </span>
                          </span>
                        </td>
                        <td className="px-3 py-3">
                          <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${ds.pill}`}>{ds.label}</span>
                        </td>
                        <td className={`px-3 py-3 text-right font-mono ${d.audience === null ? 'text-slate-300' : 'text-slate-700'}`}>{d.audience === null ? '—' : d.audience.toLocaleString()}</td>
                        <td className="px-3 py-3 text-right font-mono text-slate-700">
                          {d.sent ? d.sent.toLocaleString() : <span className="text-slate-300">0</span>}
                          {d.failed > 0 && <span className="block text-[10px] text-red-600">{d.failed.toLocaleString()} failed</span>}
                        </td>
                        <td className="px-3 py-3 text-right font-mono text-slate-700">{eng && eng.delivered ? eng.delivered.toLocaleString() : <span className="text-slate-300">—</span>}</td>
                        <td className="px-3 py-3 text-right font-mono text-slate-700">{rate(eng?.opened)}</td>
                        <td className="px-3 py-3 text-right font-mono text-slate-700">{rate(eng?.clicked)}</td>
                      </>
                    }
                    detail={
                      <DeliveryDetail
                        d={d}
                        journeyId={journey.id}
                        approval={approval}
                        reason={state.reason}
                        reasonTone={REASON_TONE[state.key]}
                        exec={exec}
                        lastRun={d.lastRunId ? runById.get(d.lastRunId) : undefined}
                        busy={busyKey === d.key}
                        approver={approver}
                        sharedChannel={!eng}
                        onApproval={onApproval}
                        onStop={onStop}
                        onFix={onFix}
                      />
                    }
                    id={`delivery-${d.key}`}
                  />
                );
              })}
            </tbody>
          </table>
          {[...channelCount.values()].some((n) => n > 1) && (
            <p className="border-t border-slate-100 px-5 py-2.5 text-[11px] text-slate-400">
              Delivered, open and click rates are tracked per channel. When two deliveries share a channel, they show in the totals above, not per row.
            </p>
          )}
        </div>
      )}
    </Panel>
  );
}

function DeliveryRows({ id, expanded, onToggle, summary, detail }: { id: string; expanded: boolean; onToggle: () => void; summary: React.ReactNode; detail: React.ReactNode }) {
  return (
    <>
      <tr
        id={id}
        onClick={onToggle}
        className={`scroll-mt-24 cursor-pointer border-t border-slate-100 transition-colors ${expanded ? 'bg-indigo-50/40' : 'hover:bg-slate-50'}`}
      >
        {summary}
        <td className="py-3 pr-4 text-right">
          <button
            onClick={(e) => {
              e.stopPropagation();
              onToggle();
            }}
            aria-expanded={expanded}
            aria-label={expanded ? 'Close delivery details' : 'Open delivery details'}
            className="rounded-md p-1 text-slate-400 hover:bg-white hover:text-slate-700"
          >
            <ChevronDown className={`h-4 w-4 transition-transform ${expanded ? 'rotate-180' : ''}`} />
          </button>
        </td>
      </tr>
      {expanded && (
        <tr className="bg-indigo-50/40">
          <td colSpan={8} className="px-5 pb-4 pt-0">
            {detail}
          </td>
        </tr>
      )}
    </>
  );
}

function DeliveryDetail({
  d,
  journeyId,
  approval,
  reason,
  reasonTone,
  exec,
  lastRun,
  busy,
  approver,
  sharedChannel,
  onApproval,
  onStop,
  onFix,
}: {
  d: CampaignDelivery;
  journeyId: string;
  approval: { content: ApprovalState; targeting: ApprovalState };
  reason: string;
  reasonTone: string;
  exec: CampaignExecution;
  lastRun?: RunRow;
  busy: boolean;
  approver: string;
  sharedChannel: boolean;
  onApproval: ApprovalHandler;
  onStop: (d: CampaignDelivery) => void;
  onFix: (fix: CheckFix) => void;
}) {
  const wf = exec.workflows.find((w) => w.pipeline.id === d.jobId);
  const scheduled = Boolean(wf?.pipeline.schedule_cron && wf.pipeline.schedule_enabled !== false);
  const stoppable = d.status === 'running' || scheduled;
  const legacy = d.source === 'legacy';
  const readiness = channelReadiness(d.channel, d.source, d.config);
  const executed = ['running', 'completed', 'partial'].includes(d.status);
  const lastSent = lastRun && d.sent ? formatDate(lastRun.started_at ?? d.lastRunAt, true) : null;

  return (
    <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4" onClick={(e) => e.stopPropagation()}>
      <p className={`text-xs leading-relaxed ${reasonTone}`}>{reason}</p>

      {!readiness.ready && !executed && (
        <div className="flex items-start gap-2.5 rounded-xl border border-orange-200 bg-orange-50/60 px-3 py-2.5">
          <PlugZap className="mt-0.5 h-4 w-4 shrink-0 text-orange-600" />
          <div className="min-w-0 flex-1 text-[11px] leading-relaxed text-orange-900">
            <p className="text-xs font-semibold">{readiness.title}</p>
            <p>{readiness.detail}</p>
          </div>
          {readiness.fix && (
            <button onClick={() => onFix({ kind: 'href', href: readiness.fix!.href, label: readiness.fix!.label })} className="shrink-0 text-[11px] font-semibold text-orange-800 underline-offset-2 hover:underline">
              {readiness.fix.label}
            </button>
          )}
        </div>
      )}

      <div className="flex flex-wrap gap-x-5 gap-y-1 text-[11px] text-slate-500">
        <span>
          Audience:{' '}
          <span className="font-mono text-slate-700">{d.audience === null ? 'not counted' : d.audience.toLocaleString()}</span>
          {d.audienceAt && d.audience !== null ? ` (counted ${formatDate(d.audienceAt, true)})` : ''}
        </span>
        <span>
          Failed: <span className={`font-mono ${d.failed ? 'text-red-700' : 'text-slate-700'}`}>{d.failed.toLocaleString()}</span>
        </span>
        <span>{lastSent ? `Last sent ${lastSent}` : d.status === 'not_sent' ? 'Skipped by the server' : 'Nothing sent yet'}</span>
        {sharedChannel && d.sent > 0 && <span>Delivered and opens for this channel are in the totals above.</span>}
      </div>

      {!legacy && (
        <div className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
          <span>A test run up to this step counts who it reaches. It never sends.</span>
          <button
            onClick={() => onFix({ kind: 'count', key: d.key })}
            disabled={busy}
            className="inline-flex shrink-0 items-center gap-1 font-semibold text-indigo-700 underline-offset-2 hover:underline disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
            {d.audience === null ? 'Count audience' : 'Recount'}
          </button>
        </div>
      )}

      <div className="grid gap-2 lg:grid-cols-2">
        <ApprovalStep
          n={1}
          label="Content"
          hint="Check the message, sender and links in the builder, then approve."
          state={approval.content}
          locked={executed}
          lockedReason="Already sent"
          busy={busy}
          onApprove={() => onApproval(d, 'content', 'approved')}
          onReject={() => onApproval(d, 'content', 'rejected')}
          onUndo={() => onApproval(d, 'content', 'pending')}
        />
        <ApprovalStep
          n={2}
          label="Targeting"
          hint={d.audience === null ? 'Check who receives it. Tip: count the audience first.' : `Check who receives it (${compactNumber(d.audience)} people), then approve.`}
          state={approval.targeting}
          locked={executed || approval.content.status !== 'approved'}
          lockedReason={executed ? 'Already sent' : 'Approve the content first'}
          busy={busy}
          onApprove={() => onApproval(d, 'targeting', 'approved')}
          onReject={() => onApproval(d, 'targeting', 'rejected')}
          onUndo={() => onApproval(d, 'targeting', 'pending')}
        />
      </div>
      {!executed && approval.content.status === 'pending' && approver && (
        <p className="text-[11px] text-slate-400">You are approving as {approver}. Every decision is recorded in Activity.</p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <Link to={deliveryHref(d, journeyId)} className="inline-flex items-center gap-1 font-medium text-slate-600 hover:text-indigo-700">
            <ExternalLink className="h-3.5 w-3.5" /> {legacy ? 'Open canvas' : 'Open in builder'}
          </Link>
          {d.lastRunId && (
            <Link to={`/data/runs/${d.lastRunId}`} className="inline-flex items-center gap-1 font-medium text-slate-600 hover:text-indigo-700">
              <Clock className="h-3.5 w-3.5" /> Last execution
            </Link>
          )}
          {!legacy && d.runs > 0 && <span className="text-slate-400">{d.runs} run{d.runs === 1 ? '' : 's'}</span>}
        </div>
        <div className="flex items-center gap-1.5">
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-400" />}
          {stoppable && (
            <button
              onClick={() => onStop(d)}
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:border-red-200 hover:bg-red-50 hover:text-red-700 disabled:opacity-50"
              title="Cancel the running execution and switch the workflow schedule off"
            >
              <Square className="h-3 w-3 fill-current" /> {d.status === 'running' ? 'Stop' : 'Stop schedule'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function deliveryHref(d: CampaignDelivery, campaignId: string) {
  return d.source === 'legacy' ? `/campaigns/${campaignId}/legacy` : pipelineHref(d.jobId, campaignId);
}

// ─── Recent delivery batches ───────────────────────────────────────────

const RUN_STATUS_PILL: Record<string, string> = {
  succeeded: 'bg-blue-50 text-blue-700 ring-blue-200',
  completed: 'bg-blue-50 text-blue-700 ring-blue-200',
  running: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  queued: 'bg-slate-100 text-slate-700 ring-slate-300',
  waiting: 'bg-slate-100 text-slate-700 ring-slate-300',
  scheduled: 'bg-sky-50 text-sky-700 ring-sky-200',
  failed: 'bg-red-50 text-red-700 ring-red-200',
  canceled: 'bg-slate-100 text-slate-500 ring-slate-200',
  cancelled: 'bg-slate-100 text-slate-500 ring-slate-200',
};

export function batchKind(r: Pick<RunRow, 'run_mode' | 'status' | 'trigger_source'>): string {
  if (r.run_mode === 'dry_run' || r.run_mode === 'preview') return 'Audience count';
  if (r.status === 'scheduled') return 'Scheduled send';
  if (r.trigger_source === 'schedule') return 'Workflow schedule';
  return 'Send';
}

function RecentBatches({ journeyId, exec }: { journeyId: string; exec: CampaignExecution }) {
  const jobName = new Map(exec.workflows.map((w) => [w.pipeline.id, w.pipeline.name]));
  const runs = exec.runs.slice(0, 8);
  return (
    <Panel flush title="Recent delivery batches" sub="Each time a workflow runs: audience counts, scheduled sends and real sends.">
      {runs.length ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-xs">
            <thead>
              <tr className="border-y border-slate-100 bg-slate-50/70 text-left text-[11px] font-semibold text-slate-500">
                <th className="py-2.5 pl-5 pr-3">Batch ID</th>
                <th className="px-3 py-2.5">Source workflow</th>
                <th className="px-3 py-2.5">Type</th>
                <th className="px-3 py-2.5">When</th>
                <th className="px-3 py-2.5">Status</th>
                <th className="py-2.5 pl-3 pr-5 text-right">Records</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {runs.map((r) => {
                const when = r.status === 'scheduled' ? r.scheduled_for : r.started_at ?? r.queued_at ?? null;
                const count = batchKind(r) === 'Audience count' || r.status === 'scheduled' ? null : r.records_processed;
                return (
                  <tr key={r.id} className="hover:bg-slate-50">
                    <td className="py-2.5 pl-5 pr-3">
                      <Link to={`/data/runs/${r.id}`} className="font-mono font-medium text-indigo-700 hover:underline">
                        RUN-{r.id.replace(/-/g, '').slice(0, 6).toUpperCase()}
                      </Link>
                    </td>
                    <td className="px-3 py-2.5 text-slate-700">
                      <Link to={pipelineHref(r.job_id, journeyId)} className="hover:text-indigo-700 hover:underline">
                        {jobName.get(r.job_id) ?? 'Workflow'}
                      </Link>
                    </td>
                    <td className="px-3 py-2.5 text-slate-600">{batchKind(r)}</td>
                    <td className="px-3 py-2.5 font-mono text-slate-600">{when ? formatDate(when, true) : '—'}</td>
                    <td className="px-3 py-2.5">
                      <span className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-semibold capitalize ring-1 ring-inset ${RUN_STATUS_PILL[r.status] ?? RUN_STATUS_PILL.queued}`}>{r.status}</span>
                    </td>
                    <td className="py-2.5 pl-3 pr-5 text-right font-mono text-slate-700">{count ? count.toLocaleString() : <span className="text-slate-300">—</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="border-t border-slate-100 px-5 py-8 text-center text-xs text-slate-500">No batches yet. One appears each time a workflow runs, including audience counts.</p>
      )}
    </Panel>
  );
}

// ─── Campaign Details: right column ────────────────────────────────────

export function CampaignDetailsAside({
  journey,
  audit,
  auditLoading,
  docBusy,
  onViewActivity,
  onUploadDocument,
  onOpenDocument,
  onRemoveDocument,
}: {
  journey: JourneyRow;
  audit: AuditLog[];
  auditLoading?: boolean;
  docBusy: boolean;
  onViewActivity: () => void;
  onUploadDocument: (file: File) => void;
  onOpenDocument: (doc: CampaignDocument) => void;
  onRemoveDocument: (doc: CampaignDocument) => void;
}) {
  const meta = campaignMeta(journey);
  const fileRef = useRef<HTMLInputElement>(null);
  const guardrails: { label: string; value: string; off?: boolean }[] = [
    { label: 'Approval gate', value: 'Content and targeting are approved per delivery by someone with publish rights. Changing a step after approval stops its send.' },
    { label: 'Exclusions', value: 'People on your exclusion lists and unsubscribed browsers are always skipped.' },
    { label: 'Daily limit (Web Push)', value: 'Workspace fair-use cap: 100,000 pushes a day unless your plan sets another.' },
    { label: 'No double sends', value: 'Each batch is recorded once per person and device, so a retry never sends twice.' },
    { label: 'Quiet hours · frequency cap', value: 'Not available yet.', off: true },
  ];
  return (
    <div className="space-y-5">
      <Panel
        title={
          <span className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-emerald-600" /> Delivery guardrails
          </span>
        }
        sub="Applied by the server to every send from this campaign."
      >
        <dl className="space-y-3">
          {guardrails.map((g) => (
            <div key={g.label}>
              <dt className="text-xs font-semibold text-slate-800">{g.label}</dt>
              <dd className={`mt-0.5 text-[11px] leading-relaxed ${g.off ? 'text-slate-400' : 'text-slate-600'}`}>{g.value}</dd>
            </div>
          ))}
        </dl>
      </Panel>

      <Panel
        title="Audit history"
        action={
          <button onClick={onViewActivity} className="text-[11px] font-semibold text-indigo-600 hover:text-indigo-800">
            View all
          </button>
        }
      >
        {auditLoading ? (
          <p className="text-xs text-slate-400">Loading…</p>
        ) : audit.length ? (
          <ol className="space-y-3">
            {audit.slice(0, 5).map((a) => (
              <li key={a.id}>
                <p className="text-xs text-slate-800">{(a.metadata?.summary as string) || auditEntryTitle(a)}</p>
                <p className="mt-0.5 font-mono text-[10px] text-slate-400">
                  {formatDate(a.created_at, true)} · {a.user_name || a.user_email || 'System'}
                </p>
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-xs text-slate-500">No changes recorded yet.</p>
        )}
      </Panel>

      <Panel
        title="Documents"
        action={
          <button
            onClick={() => fileRef.current?.click()}
            disabled={docBusy}
            className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-600 hover:text-indigo-800 disabled:opacity-50"
          >
            {docBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Paperclip className="h-3.5 w-3.5" />}
            Attach
          </button>
        }
      >
        <input
          ref={fileRef}
          type="file"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onUploadDocument(f);
            e.target.value = '';
          }}
        />
        {meta.documents?.length ? (
          <ul className="space-y-1">
            {meta.documents.map((d) => {
              const Icon = docIcon(d);
              return (
                <li key={d.asset_id} className="group flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-slate-50">
                  <Icon className="h-4 w-4 shrink-0 text-slate-400" />
                  <button onClick={() => onOpenDocument(d)} className="min-w-0 flex-1 truncate text-left text-xs text-slate-700 hover:text-indigo-600">
                    {d.name}
                  </button>
                  <button
                    onClick={() => onRemoveDocument(d)}
                    className="rounded p-0.5 text-slate-300 opacity-0 hover:text-red-600 focus:opacity-100 group-hover:opacity-100"
                    title="Remove from campaign (file stays in Assets)"
                    aria-label={`Remove ${d.name} from campaign`}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-xs text-slate-500">Briefs, creatives or datasets for this campaign.</p>
        )}
      </Panel>
    </div>
  );
}

// ─── Delivery approval step ────────────────────────────────────────────

function ApprovalStep({
  n,
  label,
  hint,
  state,
  locked,
  lockedReason,
  busy,
  onApprove,
  onReject,
  onUndo,
}: {
  n: number;
  label: string;
  hint: string;
  state: ApprovalState;
  locked?: boolean;
  lockedReason?: string;
  busy: boolean;
  onApprove: () => void;
  onReject: () => void;
  onUndo: () => void;
}) {
  const decided = state.status !== 'pending';
  const tone =
    state.status === 'approved'
      ? 'border-emerald-200 bg-emerald-50/50'
      : state.status === 'rejected'
      ? 'border-red-200 bg-red-50/50'
      : 'border-slate-200 bg-white';
  return (
    <div className={`flex flex-wrap items-center gap-3 rounded-xl border px-3 py-2.5 ${tone}`}>
      <span
        className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${
          state.status === 'approved' ? 'bg-emerald-600 text-white' : state.status === 'rejected' ? 'bg-red-600 text-white' : 'bg-slate-100 text-slate-600'
        }`}
      >
        {state.status === 'approved' ? <CheckCircle2 className="h-3.5 w-3.5" /> : state.status === 'rejected' ? <X className="h-3.5 w-3.5" /> : n}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-xs font-semibold text-slate-800">{label}</span>
        <span className="block truncate text-[11px] text-slate-500">
          {decided
            ? `${state.status === 'approved' ? 'Approved' : 'Rejected'}${state.by ? ` by ${state.by}` : ''}${state.at ? ` · ${formatDate(state.at, true)}` : ''}`
            : locked
            ? lockedReason
            : hint}
        </span>
      </span>
      {decided ? (
        <button onClick={onUndo} disabled={busy || locked} className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-slate-500 hover:bg-white hover:text-slate-800 disabled:opacity-40" title="Set back to pending">
          <RotateCcw className="h-3 w-3" /> Undo
        </button>
      ) : (
        <span className="flex items-center gap-1.5">
          <button
            onClick={onReject}
            disabled={busy || locked}
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-600 hover:border-red-200 hover:bg-red-50 hover:text-red-700 disabled:opacity-40"
          >
            Reject
          </button>
          <button
            onClick={onApprove}
            disabled={busy || locked}
            className="rounded-lg bg-indigo-600 px-2.5 py-1 text-xs font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-40"
          >
            Approve
          </button>
        </span>
      )}
    </div>
  );
}

// ─── Reports ───────────────────────────────────────────────────────────

export function ReportsView({
  journey,
  status,
  exec,
  engagement,
  engagementRows,
  onOverview,
}: {
  journey: JourneyRow;
  status: CampaignStatus;
  exec: CampaignExecution;
  engagement: EngagementSummary;
  engagementRows: EngagementRow[];
  onOverview: () => void;
}) {
  const hasEng = engagementRows.length > 0;
  const sent = exec.totals.sent + engagement.sent;
  const nothingYet = sent === 0 && !hasEng;
  const budget = campaignMeta(journey).budget;
  const revenue = engagementRows
    .filter((e) => e.event === 'converted')
    .reduce((s, e) => s + Number((e as { metadata?: Record<string, unknown> | null }).metadata?.revenue ?? 0), 0);
  const counted = exec.deliveries.some((d) => d.audience !== null);
  const audience = exec.deliveries.reduce((s, d) => s + Number(d.audience ?? 0), 0);

  return (
    <div className="space-y-5">
      {nothingYet && (
        <div className="flex flex-col gap-4 rounded-2xl border border-dashed border-slate-300 bg-white p-6 sm:flex-row sm:items-start">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-indigo-50 ring-1 ring-indigo-100">
            <BarChart3 className="h-5 w-5 text-indigo-500" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-slate-900">Nothing has been sent yet, so there is nothing to report</p>
            <p className="mt-1 text-xs leading-relaxed text-slate-500">
              {status === 'sending'
                ? 'The server is sending right now. Sent and failed counts appear as soon as the run finishes this step.'
                : 'Reports fill in from the server once a delivery sends: sent and failed right after the run, then delivered, opened and clicked as the provider reports them back (usually within minutes).'}
            </p>
            <ul className="mt-3 grid gap-1.5 text-[11px] text-slate-600 sm:grid-cols-3">
              <li className="flex items-center gap-1.5"><Send className="h-3.5 w-3.5 text-slate-400" /> Sent · failed — after each run</li>
              <li className="flex items-center gap-1.5"><CheckCircle2 className="h-3.5 w-3.5 text-slate-400" /> Delivered — from the provider</li>
              <li className="flex items-center gap-1.5"><BarChart3 className="h-3.5 w-3.5 text-slate-400" /> Opens · clicks — as people engage</li>
            </ul>
            {['draft', 'in_review', 'approved', 'blocked', 'scheduled'].includes(status) && (
              <button onClick={onOverview} className="mt-4 inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-800">
                See what is left before launch <ArrowRight className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-7">
        <KpiCard group="Audience" label="Audience" value={counted ? audience : null} hint={counted ? 'People at the Send steps' : 'Not counted yet'} />
        <KpiCard group="Delivery" label="Sent" value={sent} tone="indigo" />
        <KpiCard group="Delivery" label="Failed" value={exec.totals.failed + engagement.failed} tone="red" />
        <KpiCard group="Delivery" label="Delivered" value={hasEng ? engagement.delivered : null} tone="sky" hint={hasEng ? pct(engagement.delivered, sent) : 'After sending'} />
        <KpiCard group="Engagement" label="Opened" value={hasEng ? engagement.opened : null} tone="violet" hint={hasEng ? pct(engagement.opened, engagement.delivered || sent) : 'After sending'} />
        <KpiCard group="Engagement" label="Clicked" value={hasEng ? engagement.clicked : null} tone="violet" hint={hasEng ? pct(engagement.clicked, engagement.delivered || sent) : 'After sending'} />
        <KpiCard group="Conversion" label="Revenue" value={revenue ? revenue.toLocaleString(undefined, { maximumFractionDigits: 0 }) : null} tone="emerald" hint={budget ? `Budget ${budget}` : 'From conversions'} />
      </div>

      <PerformanceCard exec={exec} engagementRows={engagementRows} />

      <DeliveryBreakdown journey={journey} exec={exec} engagement={engagement} />
    </div>
  );
}

/** One row per delivery: honest state + numbers, so a marketer sees which message did what. */
function DeliveryBreakdown({ journey, exec, engagement }: { journey: JourneyRow; exec: CampaignExecution; engagement: EngagementSummary }) {
  const channelCount = new Map<string, number>();
  exec.deliveries.forEach((d) => channelCount.set(d.channel, (channelCount.get(d.channel) ?? 0) + 1));
  return (
    <SectionCard title="By delivery">
      {exec.deliveries.length ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-xs">
            <thead>
              <tr className="text-left text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                <th className="pb-2">Delivery</th>
                <th className="pb-2">Status</th>
                <th className="pb-2 text-right">Audience</th>
                <th className="pb-2 text-right">Sent</th>
                <th className="pb-2 text-right">Failed</th>
                <th className="pb-2 text-right">Delivered</th>
                <th className="pb-2 text-right">Opened</th>
                <th className="pb-2 text-right">Clicked</th>
                <th className="pb-2 text-right">Last sent</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {exec.deliveries.map((d) => {
                const st = deliveryState(d, deliveryApproval(journey, d.key), (iso) => formatDate(iso, true), exec.workflows.find((w) => w.pipeline.id === d.jobId)?.nextSendAt);
                const ds = DELIVERY_DISPLAY_STATUS[st.key];
                const Icon = channelIcon(d.channel);
                const e = channelCount.get(d.channel) === 1 ? engagement.byChannel[d.channel] ?? {} : null;
                const num = (v: number | undefined) => (e && v ? compactNumber(v) : '—');
                return (
                  <tr key={d.key} className="align-top">
                    <td className="py-2.5 pr-3">
                      <span className="flex items-center gap-1.5 font-medium text-slate-800">
                        <Icon className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                        {d.name}
                      </span>
                      <span className="text-[11px] text-slate-400">{d.channelLabel} · {d.source === 'legacy' ? 'Campaign canvas' : d.jobName}</span>
                    </td>
                    <td className="max-w-[220px] py-2.5 pr-3">
                      <span className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ring-inset ${ds.pill}`}>{ds.label}</span>
                      <p className="mt-1 text-[11px] leading-snug text-slate-500">{st.reason}</p>
                    </td>
                    <td className="py-2.5 text-right font-mono">{d.audience === null ? '—' : compactNumber(d.audience)}</td>
                    <td className="py-2.5 text-right font-mono">{compactNumber(d.sent)}</td>
                    <td className={`py-2.5 text-right font-mono ${d.failed ? 'text-red-700' : ''}`}>{compactNumber(d.failed)}</td>
                    <td className="py-2.5 text-right font-mono">{num(e?.delivered)}</td>
                    <td className="py-2.5 text-right font-mono">{num(e?.opened)}</td>
                    <td className="py-2.5 text-right font-mono">{num(e?.clicked)}</td>
                    <td className="py-2.5 text-right text-slate-500">{d.sent ? formatDate(d.lastRunAt, true) : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {[...channelCount.values()].some((n) => n > 1) && (
            <p className="mt-3 text-[11px] text-slate-400">Delivered, opened and clicked are tracked per channel. When two deliveries share a channel they show in the channel totals above, not per row.</p>
          )}
        </div>
      ) : (
        <p className="text-xs text-slate-500">No deliveries yet. Each Send step in a workflow becomes a row here.</p>
      )}
    </SectionCard>
  );
}
