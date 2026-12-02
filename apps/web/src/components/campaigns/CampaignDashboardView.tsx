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
  FileImage,
  FileSpreadsheet,
  FileText,
  Info,
  Loader2,
  Paperclip,
  PlugZap,
  RefreshCw,
  Rocket,
  RotateCcw,
  Search,
  Send,
  Square,
  X,
  XCircle,
} from 'lucide-react';
import { ChannelChip, KpiCard, SectionCard, channelIcon } from '@/components/campaigns/CampaignUi';
import { PerformanceCard, pipelineHref } from '@/components/campaigns/CampaignTabs';
import {
  campaignMeta,
  channelLabel,
  channelReadiness,
  compactNumber,
  DELIVERY_DISPLAY_STATUS,
  deliveryApproval,
  deliveryState,
  formatDate,
  launchChecklist,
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
} from '@/lib/campaigns';
import { folderNameFromPath, normalizeFolderPath } from '@/lib/journey-folders';
import type { JourneyRow } from '@/lib/journeys';

export type DashboardView = 'general' | 'schedule' | 'reports';

// ─── Shell: status strip + segmented view switcher ─────────────────────

export function CampaignDashboardView({
  view,
  onViewChange,
  banner,
  children,
}: {
  view: DashboardView;
  onViewChange: (v: DashboardView) => void;
  banner: React.ReactNode;
  children: React.ReactNode;
}) {
  const views: { id: DashboardView; label: string; icon: typeof Info }[] = [
    { id: 'general', label: 'Overview', icon: Info },
    { id: 'schedule', label: 'Schedule', icon: CalendarDays },
    { id: 'reports', label: 'Reports', icon: BarChart3 },
  ];
  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 md:flex-row md:items-center">
        <div className="min-w-0 flex-1">{banner}</div>
        <div className="inline-flex shrink-0 self-start rounded-lg bg-slate-100 p-0.5 md:self-auto" role="tablist" aria-label="Dashboard view">
          {views.map((v) => (
            <button
              key={v.id}
              role="tab"
              aria-selected={view === v.id}
              onClick={() => onViewChange(v.id)}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-all focus-visible:outline-2 focus-visible:outline-indigo-500 ${
                view === v.id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              <v.icon className="h-3.5 w-3.5" />
              {v.label}
            </button>
          ))}
        </div>
      </div>
      {children}
    </div>
  );
}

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
    <div className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-3 py-2.5 ${tones.box}`} role="status">
      <span className="flex min-w-0 items-center gap-2.5 text-sm text-slate-700">
        <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${tones.icon}`}>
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

// ─── Overview (general) ────────────────────────────────────────────────

function Card({ title, action, children, className = '', id }: { title?: React.ReactNode; action?: React.ReactNode; children: React.ReactNode; className?: string; id?: string }) {
  return (
    <section id={id} className={`rounded-2xl border border-slate-200/80 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)] ${className}`}>
      {title && (
        <header className="flex items-center justify-between gap-2 px-5 pt-4">
          <h3 className="text-[13px] font-semibold text-slate-900">{title}</h3>
          {action}
        </header>
      )}
      <div className="px-5 pb-5 pt-3">{children}</div>
    </section>
  );
}

function Field({ label, children, wide }: { label: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className={wide ? 'col-span-2' : undefined}>
      <dt className="text-[11px] font-medium text-slate-400">{label}</dt>
      <dd className="mt-0.5 min-w-0 text-sm text-slate-800">{children}</dd>
    </div>
  );
}

const Muted = ({ children }: { children: React.ReactNode }) => <span className="text-slate-400">{children}</span>;

function docIcon(doc: CampaignDocument) {
  const m = doc.mime_type ?? '';
  if (m.startsWith('image/')) return FileImage;
  if (m.includes('csv') || m.includes('sheet') || m.includes('excel')) return FileSpreadsheet;
  return FileText;
}

export type ApprovalHandler = (d: CampaignDelivery, kind: 'content' | 'targeting' | 'both', status: ApprovalState['status']) => void;

export function GeneralView({
  journey,
  status,
  exec,
  engagement,
  channels,
  busyKey,
  docBusy,
  onEdit,
  onFix,
  onUploadDocument,
  onOpenDocument,
  onRemoveDocument,
  onApproval,
  onStop,
  onRefresh,
  refreshing,
  approver,
  focusKey,
  onFocusKey,
}: {
  journey: JourneyRow;
  status: CampaignStatus;
  exec: CampaignExecution;
  engagement: EngagementSummary;
  channels: string[];
  busyKey: string | null;
  docBusy: boolean;
  onEdit: () => void;
  /** Tab / builder / settings fixes; delivery fixes are handled here. */
  onFix: (fix: CheckFix) => void;
  onUploadDocument: (file: File) => void;
  onOpenDocument: (doc: CampaignDocument) => void;
  onRemoveDocument: (doc: CampaignDocument) => void;
  onApproval: ApprovalHandler;
  onStop: (d: CampaignDelivery) => void;
  onRefresh: () => void;
  refreshing: boolean;
  approver: string;
  focusKey: string | null;
  onFocusKey: (key: string | null) => void;
}) {
  const meta = campaignMeta(journey);
  const fileRef = useRef<HTMLInputElement>(null);
  const folder = normalizeFolderPath(journey.folder_path ?? '/');
  const owner = journey.settings?.campaign_owner;
  const checklist = useMemo(() => launchChecklist(journey, exec.workflows, { deliveries: exec.deliveries }), [journey, exec]);
  // The checklist matters until something has actually been sent; after that it collapses to a summary.
  const preLaunch = ['draft', 'in_review', 'approved', 'blocked', 'scheduled'].includes(status);

  const fix = (f: CheckFix) => {
    if (f.kind === 'delivery') {
      onFocusKey(f.key);
      requestAnimationFrame(() => document.getElementById(`delivery-${f.key}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
    } else onFix(f);
  };

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.45fr)]">
      <div className="space-y-5">
        <LaunchChecklistCard items={checklist.items} ready={checklist.ready} collapsed={!preLaunch} onFix={fix} />

        <Card
          title="Details"
          action={
            <button onClick={onEdit} className="text-xs font-medium text-indigo-600 hover:text-indigo-800">
              Edit
            </button>
          }
        >
          <dl className="grid grid-cols-2 gap-x-5 gap-y-4">
            <Field label="Type">{meta.type || <Muted>Not set</Muted>}</Field>
            <Field label="Priority">{meta.priority || <Muted>Not set</Muted>}</Field>
            <Field label="Start">{journey.starts_at ? formatDate(journey.starts_at) : <Muted>Not set</Muted>}</Field>
            <Field label="End">{journey.ends_at ? formatDate(journey.ends_at) : <Muted>No end date</Muted>}</Field>
            <Field label="Owner">
              <span className="block truncate">{owner || <Muted>Unassigned</Muted>}</span>
            </Field>
            <Field label="Folder">
              <Link to="/campaigns" className="text-indigo-600 hover:underline">
                {folder !== '/' ? folderNameFromPath(folder) : 'All campaigns'}
              </Link>
            </Field>
            <Field label="Channels" wide>
              {channels.length ? (
                <span className="flex flex-wrap gap-1">{channels.map((c) => <ChannelChip key={c} channel={c} label={channelLabel(c)} />)}</span>
              ) : (
                <Muted>Added by the deliveries in your workflows</Muted>
              )}
            </Field>
            {meta.objective && <Field label="Objective" wide>{meta.objective}</Field>}
            {meta.target_kpi && <Field label="Target KPI">{meta.target_kpi}</Field>}
            {meta.budget && <Field label="Budget">{meta.budget}</Field>}
            {meta.tags?.length ? (
              <Field label="Tags" wide>
                <span className="flex flex-wrap gap-1">
                  {meta.tags.map((t) => <span key={t} className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600">#{t}</span>)}
                </span>
              </Field>
            ) : null}
          </dl>
          {meta.timezone && <p className="mt-4 text-[11px] text-slate-400">Timezone · {meta.timezone}</p>}
        </Card>

        <Card
          title="Documents"
          action={
            <button
              onClick={() => fileRef.current?.click()}
              disabled={docBusy}
              className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-800 disabled:opacity-50"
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
                    <button onClick={() => onOpenDocument(d)} className="min-w-0 flex-1 truncate text-left text-sm text-slate-700 hover:text-indigo-600">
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
            <p className="text-xs text-slate-400">Briefs, creatives or datasets for this campaign.</p>
          )}
        </Card>
      </div>

      <DeliveriesPanel
        journey={journey}
        exec={exec}
        engagement={engagement}
        busyKey={busyKey}
        onApproval={onApproval}
        onStop={onStop}
        onRefresh={onRefresh}
        refreshing={refreshing}
        approver={approver}
        open={focusKey}
        onOpen={onFocusKey}
        onFix={fix}
      />
    </div>
  );
}

// ─── Launch checklist ──────────────────────────────────────────────────

const CHECK_ICON: Record<CheckItem['state'], React.ReactNode> = {
  done: <CheckCircle2 className="h-4 w-4 text-emerald-600" />,
  todo: <Circle className="h-4 w-4 text-slate-300" />,
  blocked: <XCircle className="h-4 w-4 text-orange-600" />,
};

export function LaunchChecklistCard({ items, ready, collapsed, onFix }: { items: CheckItem[]; ready: boolean; collapsed?: boolean; onFix: (fix: CheckFix) => void }) {
  const done = items.filter((i) => i.state === 'done').length;
  const [expanded, setExpanded] = useState(!collapsed);
  return (
    <Card
      id="launch-checklist"
      title={
        <span className="flex items-center gap-2">
          <Rocket className="h-3.5 w-3.5 text-indigo-500" /> Launch checklist
        </span>
      }
      action={
        <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${ready ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>
          {done}/{items.length} done
        </span>
      }
    >
      <div className="mb-3 h-1.5 overflow-hidden rounded-full bg-slate-100" aria-hidden>
        <div className={`h-full rounded-full ${ready ? 'bg-emerald-500' : 'bg-indigo-500'}`} style={{ width: `${(done / items.length) * 100}%` }} />
      </div>
      {collapsed && !expanded ? (
        <button onClick={() => setExpanded(true)} className="text-xs font-medium text-indigo-600 hover:text-indigo-800">
          Show checks
        </button>
      ) : (
        <ol className="space-y-1">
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
      {!ready && !collapsed && <p className="mt-3 border-t border-slate-100 pt-3 text-[11px] text-slate-500">Send now and Schedule unlock when every check is green. Nothing is sent before that.</p>}
    </Card>
  );
}

// ─── Deliveries ────────────────────────────────────────────────────────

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

function Tile({ label, value, sub, tone = 'text-slate-900' }: { label: string; value: string; sub?: string; tone?: string }) {
  return (
    <div className="rounded-xl bg-slate-50 px-3 py-2.5">
      <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">{label}</p>
      <p className={`mt-0.5 truncate text-base font-semibold tabular-nums ${tone}`}>{value}</p>
      {sub && <p className="truncate text-[10px] text-slate-400" title={sub}>{sub}</p>}
    </div>
  );
}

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

function DeliveriesPanel({
  journey,
  exec,
  engagement,
  busyKey,
  onApproval,
  onStop,
  onRefresh,
  refreshing,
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
  approver: string;
  open: string | null;
  onOpen: (key: string | null) => void;
  onFix: (fix: CheckFix) => void;
}) {
  const [filter, setFilter] = useState<DeliveryFilter>('all');
  const [q, setQ] = useState('');

  const rows = useMemo(
    () =>
      exec.deliveries.map((d) => {
        const approval = deliveryApproval(journey, d.key);
        const next = exec.workflows.find((w) => w.pipeline.id === d.jobId)?.nextSendAt;
        const state = deliveryState(d, approval, (iso) => formatDate(iso, true), next);
        return { d, approval, state };
      }),
    [exec, journey],
  );
  // Open the delivery that needs attention first, unless the user picked one.
  const firstAttention = rows.find((r) => ['to_approve', 'rejected', 'failed', 'partial', 'in_progress'].includes(r.state.key)) ?? rows[0];
  const openKey = open ?? firstAttention?.d.key ?? null;
  const visible = rows.filter((r) => (filter === 'all' || r.state.key === filter) && (!q || `${r.d.name} ${r.d.code}`.toLowerCase().includes(q.toLowerCase())));
  const runById = useMemo(() => new Map(exec.runs.map((r) => [r.id, r])), [exec]);
  const channelCount = useMemo(() => {
    const m = new Map<string, number>();
    exec.deliveries.forEach((d) => m.set(d.channel, (m.get(d.channel) ?? 0) + 1));
    return m;
  }, [exec]);
  const toApprove = rows.filter((r) => r.state.key === 'to_approve').length;

  return (
    <section className="self-start overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
      <header className="flex flex-wrap items-center justify-between gap-2 px-5 pb-3 pt-4">
        <div>
          <h3 className="flex items-center gap-2 text-[13px] font-semibold text-slate-900">
            Deliveries
            <span className="rounded-full bg-slate-100 px-1.5 text-[10px] font-semibold text-slate-500">{exec.deliveries.length}</span>
          </h3>
          <p className="text-[11px] text-slate-400">
            {toApprove ? `${toApprove} waiting for approval` : 'Each Send step in your workflows is one delivery'}
          </p>
        </div>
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
          <button onClick={onRefresh} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700" title="Refresh from the server" aria-label="Refresh deliveries">
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </header>

      {!exec.deliveries.length ? (
        <div className="flex flex-col items-center border-t border-slate-100 px-6 py-16 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-50 to-violet-50 ring-1 ring-indigo-100">
            <Send className="h-5 w-5 text-indigo-400" />
          </div>
          <p className="mt-4 text-sm font-semibold text-slate-800">No deliveries yet</p>
          <p className="mt-1 max-w-xs text-xs leading-relaxed text-slate-500">
            A delivery is a Send step (email, push, SMS…) inside one of this campaign&apos;s workflows. Add a workflow and it shows up here.
          </p>
          <button onClick={() => onFix({ kind: 'tab', tab: 'targeting' })} className="mt-4 inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-800">
            Go to Targeting &amp; workflows <ArrowRight className="h-3 w-3" />
          </button>
        </div>
      ) : !visible.length ? (
        <p className="border-t border-slate-100 px-6 py-10 text-center text-xs text-slate-500">No deliveries match this filter.</p>
      ) : (
        <ul className="space-y-2 border-t border-slate-100 p-3">
          {visible.map(({ d, approval, state }) => {
            const expanded = openKey === d.key;
            const Icon = channelIcon(d.channel);
            const ds = DELIVERY_DISPLAY_STATUS[state.key];
            const lastRun = d.lastRunId ? runById.get(d.lastRunId) : undefined;
            const wf = exec.workflows.find((w) => w.pipeline.id === d.jobId);
            const scheduled = Boolean(wf?.pipeline.schedule_cron && wf.pipeline.schedule_enabled !== false);
            const stoppable = d.status === 'running' || scheduled;
            const busy = busyKey === d.key;
            const legacy = d.source === 'legacy';
            const readiness = channelReadiness(d.channel, d.source, d.config);
            const executed = ['running', 'completed', 'partial'].includes(d.status);
            // Opens/clicks are logged per channel; only attribute them when this is the channel's only delivery.
            const eng = channelCount.get(d.channel) === 1 ? engagement.byChannel[d.channel] ?? {} : null;
            const delivered = eng?.delivered ?? 0;
            const opened = eng?.opened ?? 0;
            const clicked = eng?.clicked ?? 0;
            const nothingSent = d.sent === 0;
            const sentSub = lastRun && !nothingSent ? `Last ${formatDate(lastRun.started_at ?? d.lastRunAt, true)}` : d.status === 'not_sent' ? 'Skipped by the server' : wf?.pipeline.next_run_at && scheduled ? `Next ${formatDate(wf.pipeline.next_run_at, true)}` : 'Nothing sent yet';

            return (
              <li
                key={d.key}
                id={`delivery-${d.key}`}
                className={`scroll-mt-24 rounded-xl border transition-colors ${expanded ? 'border-indigo-200 bg-white shadow-sm' : 'border-slate-200/80 hover:border-slate-300'}`}
              >
                <button onClick={() => onOpen(expanded ? '' : d.key)} aria-expanded={expanded} className="flex w-full items-center gap-3 px-3.5 py-3 text-left">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
                    <Icon className="h-4 w-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-slate-900">{d.name}</span>
                    <span className="block truncate text-[11px] text-slate-400">
                      {d.channelLabel} · {legacy ? 'Campaign canvas' : d.jobName} · <span className="font-mono">{d.code}</span>
                    </span>
                  </span>
                  <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${ds.pill}`}>{ds.label}</span>
                  <ChevronDown className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${expanded ? 'rotate-180' : ''}`} />
                </button>

                {expanded && (
                  <div className="space-y-3 border-t border-slate-100 px-3.5 pb-3.5 pt-3">
                    <p className={`text-xs leading-relaxed ${REASON_TONE[state.key]}`}>{state.reason}</p>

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

                    <div className="grid grid-cols-3 gap-2">
                      <Tile
                        label="Audience"
                        value={d.audience === null ? 'Not counted' : compactNumber(d.audience)}
                        tone={d.audience === null ? 'text-slate-400' : 'text-slate-900'}
                        sub={d.audience === null ? (legacy ? 'From engagement after sending' : 'Use Count audience below') : d.audienceAt ? `Counted ${formatDate(d.audienceAt, true)}` : 'From the last run'}
                      />
                      <Tile label="Sent" value={compactNumber(d.sent)} tone={nothingSent ? 'text-slate-400' : 'text-slate-900'} sub={sentSub} />
                      <Tile label="Failed" value={compactNumber(d.failed)} tone={d.failed ? 'text-red-700' : 'text-slate-400'} sub={d.failed ? pct(d.failed, d.sent + d.failed) : 'No errors'} />
                      <Tile label="Delivered" value={eng && delivered ? compactNumber(delivered) : '—'} tone={eng && delivered ? 'text-slate-900' : 'text-slate-400'} sub={nothingSent ? 'After sending' : eng ? (delivered ? pct(delivered, d.sent) : 'Waiting for provider') : 'Shared channel: see Reports'} />
                      <Tile label="Opened" value={eng && opened ? compactNumber(opened) : '—'} tone={eng && opened ? 'text-slate-900' : 'text-slate-400'} sub={nothingSent ? 'After sending' : eng && opened ? pct(opened, delivered || d.sent) : 'No opens yet'} />
                      <Tile label="Clicked" value={eng && clicked ? compactNumber(clicked) : '—'} tone={eng && clicked ? 'text-slate-900' : 'text-slate-400'} sub={nothingSent ? 'After sending' : eng && clicked ? pct(clicked, delivered || d.sent) : 'No clicks yet'} />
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

                    <div className="space-y-2">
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
                      {!executed && approval.content.status === 'pending' && approver && (
                        <p className="text-[11px] text-slate-400">You are approving as {approver}. Every decision is recorded in Logs.</p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <div className="flex flex-wrap items-center gap-3 text-xs">
                        <Link to={deliveryHref(d, journey.id)} className="inline-flex items-center gap-1 font-medium text-slate-600 hover:text-indigo-700">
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
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function deliveryHref(d: CampaignDelivery, campaignId: string) {
  return d.source === 'legacy' ? `/campaigns/${campaignId}/legacy` : pipelineHref(d.jobId, campaignId);
}

// ─── Schedule ──────────────────────────────────────────────────────────

export function ScheduleView({ journey, exec }: { journey: JourneyRow; exec: CampaignExecution }) {
  const meta = campaignMeta(journey);
  const start = journey.starts_at ? new Date(journey.starts_at).getTime() : null;
  const end = journey.ends_at ? new Date(journey.ends_at).getTime() : null;
  const now = Date.now();
  const progress = start && end && end > start ? Math.min(100, Math.max(0, ((now - start) / (end - start)) * 100)) : null;
  const daysLeft = end && end > now ? Math.ceil((end - now) / 86_400_000) : null;
  const jobName = new Map(exec.workflows.map((w) => [w.pipeline.id, w.pipeline.name]));

  return (
    <div className="space-y-5">
      <SectionCard title="Campaign window">
        <div className="grid gap-4 sm:grid-cols-4">
          <MiniProp label="Start" value={formatDate(journey.starts_at)} />
          <MiniProp label="End" value={formatDate(journey.ends_at)} />
          <MiniProp label="Timezone" value={meta.timezone || 'UTC'} />
          <MiniProp label="Remaining" value={daysLeft !== null ? `${daysLeft} day${daysLeft === 1 ? '' : 's'}` : end && end <= now ? 'Ended' : '—'} />
        </div>
        {progress !== null && (
          <div className="mt-4">
            <div className="h-2 overflow-hidden rounded-full bg-slate-100">
              <div className="h-full rounded-full bg-indigo-500" style={{ width: `${progress}%` }} />
            </div>
            <p className="mt-1 text-[11px] text-slate-400">{Math.round(progress)}% of the campaign window elapsed</p>
          </div>
        )}
      </SectionCard>

      <SectionCard title="Workflow schedules">
        {exec.workflows.length ? (
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                <th className="pb-2">Workflow</th>
                <th className="pb-2">Trigger</th>
                <th className="pb-2">Schedule</th>
                <th className="pb-2">Next run</th>
                <th className="pb-2">Last run</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {exec.workflows.map((w) => {
                const p = w.pipeline;
                const on = Boolean(p.schedule_cron) && p.schedule_enabled !== false;
                return (
                  <tr key={p.id}>
                    <td className="py-2"><Link to={pipelineHref(p.id, journey.id)} className="font-medium text-indigo-600 hover:underline">{p.name}</Link></td>
                    <td className="py-2 font-mono text-slate-600">{p.schedule_cron || 'Manual'}</td>
                    <td className="py-2">{p.schedule_cron ? <span className={on ? 'text-emerald-700' : 'text-amber-700'}>{on ? 'On' : 'Off'}</span> : '—'}</td>
                    <td className="py-2 text-slate-600">{on ? formatDate(p.next_run_at, true) : '—'}</td>
                    <td className="py-2 text-slate-600">{w.lastRun ? `${formatDate(w.lastRun.started_at, true)} · ${w.lastRun.status}` : 'Never'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <p className="text-xs text-slate-500">No workflows attached.</p>
        )}
      </SectionCard>

      <SectionCard title="Execution history">
        {exec.runs.length ? (
          <ul className="divide-y divide-slate-100 text-xs">
            {exec.runs.slice(0, 25).map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-3 py-2">
                <span className="min-w-0 truncate">
                  <span className="font-medium text-slate-800">{jobName.get(r.job_id) ?? 'Workflow'}</span>
                  <span className="text-slate-400"> · {r.trigger_source ?? 'manual'}</span>
                </span>
                <span className="flex shrink-0 items-center gap-3">
                  <span className="font-mono text-slate-500">{formatDate(r.started_at, true)}</span>
                  <Link to={`/data/runs/${r.id}`} className={`font-semibold capitalize hover:underline ${r.status === 'failed' ? 'text-red-700' : r.status === 'running' ? 'text-emerald-700' : 'text-slate-700'}`}>
                    {r.status}
                  </Link>
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-slate-500">No executions yet.</p>
        )}
      </SectionCard>
    </div>
  );
}

function MiniProp({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">{label}</p>
      <p className="mt-0.5 text-sm font-semibold text-slate-800">{value}</p>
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
