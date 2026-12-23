import { useEffect, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowUpRight,
  BarChart3,
  Bell,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  History,
  Mail,
  MessageSquare,
  Plus,
  Search,
  Settings,
  Shield,
  Smartphone,
  Trash2,
  UserMinus,
  Users,
} from 'lucide-react';
import { Badge, Button, Card, CardHeader } from '@/components/ui';
import { AuditTrailPanel } from '@/components/audit/AuditTrailPanel';
import { ConfirmDialog } from '@/components/audiences/ConfirmDialog';
import { AddSubscribersModal } from '@/components/subscriptions/AddSubscribersModal';
import { PurposeAndConsentFields } from '@/components/subscriptions/CreateServiceModal';
import { useAuth } from '@/contexts/AuthContext';
import {
  CONFIRMATION_MODES,
  DELIVERY_MODES,
  SERVICE_CHANNELS,
  channelLabel,
  confirmSubscriptions,
  deleteInformationService,
  fetchInformationService,
  fetchServiceMembers,
  fetchServiceStats,
  fetchSubscriptionEvents,
  formatRelativeTime,
  netChange,
  reachReasonLabel,
  reachablePct,
  sourceLabel,
  unsubscribeSubscriptions,
  updateInformationService,
  validityLabel,
  type ConfirmationMode,
  type DeliveryMode,
  type ServiceChannel,
  type ServicePurpose,
  type SubscriptionStatus,
} from '@/lib/subscriptions';
import { cn } from '@/lib/utils';

type DetailTab = 'subscribers' | 'history' | 'reports' | 'settings' | 'audit';
const PAGE = 50;

const STATUS_VARIANT: Record<SubscriptionStatus, 'success' | 'warning' | 'default' | 'error'> = {
  active: 'success',
  pending: 'warning',
  unsubscribed: 'default',
  expired: 'error',
};

const CHANNEL_ICONS: Record<ServiceChannel, typeof Mail> = {
  email: Mail, sms: MessageSquare, web_push: Bell, whatsapp: MessageSquare, mobile_app: Smartphone,
};

function personName(p: { first_name: string | null; last_name: string | null; email: string | null; mobile: string | null }) {
  return [p.first_name, p.last_name].filter(Boolean).join(' ') || p.email || p.mobile || 'Unknown profile';
}

function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

export function SubscriptionDetailPage() {
  const { id } = useParams<{ id: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { tenantId, environment, hasPermission } = useAuth();
  const canWrite = hasPermission('customers.write');
  const queryClient = useQueryClient();

  const tabParam = searchParams.get('tab');
  const tab: DetailTab =
    tabParam === 'history' || tabParam === 'reports' || tabParam === 'settings' || tabParam === 'audit' ? tabParam : 'subscribers';
  const setTab = (t: DetailTab) => setSearchParams(t === 'subscribers' ? {} : { tab: t }, { replace: true });

  const [statusFilter, setStatusFilter] = useState<SubscriptionStatus | 'all'>('active');
  const [search, setSearch] = useState('');
  const q = useDebounced(search);
  const [page, setPage] = useState(0);
  const [historyPage, setHistoryPage] = useState(0);
  const [days, setDays] = useState(30);
  const [addOpen, setAddOpen] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmUnsub, setConfirmUnsub] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => { setPage(0); setSelected(new Set()); }, [statusFilter, q]);

  const { data: service, isLoading, error: loadError } = useQuery({
    queryKey: ['information-service', id],
    queryFn: () => fetchInformationService(id!),
    enabled: Boolean(id),
  });

  const { data: stats } = useQuery({
    queryKey: ['service-stats', id, days],
    queryFn: () => fetchServiceStats(id!, days),
    enabled: Boolean(service),
  });

  const { data: members, isFetching: loadingMembers, error: membersError } = useQuery({
    queryKey: ['service-members', id, statusFilter, q, page],
    queryFn: () => fetchServiceMembers({ serviceId: id!, status: statusFilter, search: q, limit: PAGE, offset: page * PAGE }),
    enabled: Boolean(service) && tab === 'subscribers',
    placeholderData: keepPreviousData,
  });

  const { data: events } = useQuery({
    queryKey: ['subscription-events', id, historyPage],
    queryFn: () => fetchSubscriptionEvents(id!, PAGE, historyPage * PAGE),
    enabled: Boolean(service) && tab === 'history',
    placeholderData: keepPreviousData,
  });

  const refreshAll = () => {
    setActionError(null);
    for (const key of ['service-members', 'service-stats', 'subscription-events', 'information-service', 'services-overview']) {
      queryClient.invalidateQueries({ queryKey: [key] });
    }
  };

  const unsubscribeMutation = useMutation({
    mutationFn: () => unsubscribeSubscriptions({ service: service!, subscriptionIds: [...selected] }),
    onSuccess: () => { setSelected(new Set()); setConfirmUnsub(false); refreshAll(); },
    onError: (e: Error) => { setConfirmUnsub(false); setActionError(e.message); },
  });
  const confirmMutation = useMutation({
    mutationFn: (ids: string[]) => confirmSubscriptions({ service: service!, subscriptionIds: ids }),
    onSuccess: () => { setSelected(new Set()); refreshAll(); },
    onError: (e: Error) => setActionError(e.message),
  });
  const deleteMutation = useMutation({
    mutationFn: () => deleteInformationService(service!, tenantId, environment),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['services-overview'] }); navigate('/subscriptions'); },
    onError: (e: Error) => { setConfirmDelete(false); setActionError(e.message); },
  });

  if (isLoading || !service) {
    return (
      <div className="mx-auto max-w-6xl px-6 py-8">
        <Link to="/subscriptions" className="mb-4 inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-800">
          <ArrowLeft className="h-4 w-4" />All services
        </Link>
        <p className="text-sm text-slate-500">{isLoading ? 'Loading…' : loadError ? (loadError as Error).message : 'Service not found.'}</p>
      </div>
    );
  }

  const Icon = CHANNEL_ICONS[service.channel];
  const net = netChange(
    stats?.trend.reduce((s, d) => s + d.joined, 0) ?? 0,
    stats?.trend.reduce((s, d) => s + d.left, 0) ?? 0,
  );
  const rows = members?.rows ?? [];
  const total = members?.total ?? 0;
  const selectedRows = rows.filter((r) => selected.has(r.id));
  const selectedPending = selectedRows.filter((r) => r.status === 'pending').map((r) => r.id);
  const selectable = rows.filter((r) => r.status === 'active' || r.status === 'pending');
  const allSelected = selectable.length > 0 && selectable.every((r) => selected.has(r.id));

  const toggle = (subId: string) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(subId)) next.delete(subId); else next.add(subId);
    return next;
  });

  const tabs: { id: DetailTab; label: string; icon: typeof Users }[] = [
    { id: 'subscribers', label: 'Subscribers', icon: Users },
    { id: 'history', label: 'History', icon: History },
    { id: 'reports', label: 'Reports', icon: BarChart3 },
    { id: 'settings', label: 'Settings', icon: Settings },
    { id: 'audit', label: 'Audit trail', icon: Shield },
  ];

  const kpis = [
    { label: 'Active', value: (stats?.active ?? service.subscriber_count).toLocaleString() },
    {
      label: 'Reachable', value: (stats?.reachable ?? 0).toLocaleString(),
      sub: stats ? `${reachablePct(stats.reachable, stats.active)}% of active` : undefined,
      hint: 'Subscribed, consented to this channel, has contact details and not excluded',
    },
    { label: 'Pending', value: (stats?.pending ?? 0).toLocaleString(), sub: service.confirmation_mode === 'double_opt_in' ? 'awaiting confirmation' : undefined },
    { label: 'Unsubscribed', value: (stats?.unsubscribed ?? 0).toLocaleString(), sub: stats?.expired ? `${stats.expired.toLocaleString()} expired` : undefined },
    { label: `Net (${days}d)`, value: net.label, tone: net.tone },
  ];

  return (
    <div className="mx-auto max-w-6xl px-6 py-8">
      <Link to="/subscriptions" className="mb-4 inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-800">
        <ArrowLeft className="h-4 w-4" />
        All services
      </Link>

      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-3">
            <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-blue-100 text-blue-600">
              <Icon className="h-6 w-6" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-2xl font-bold text-slate-900">{service.name}</h1>
                {service.status === 'archived' && <Badge>archived</Badge>}
                {service.confirmation_mode === 'double_opt_in' && <Badge variant="warning">Double opt-in</Badge>}
              </div>
              <p className="text-sm text-slate-500">
                {channelLabel(service.channel)}
                {service.delivery_mode ? ` · ${service.delivery_mode}` : ''}
                {' · '}{validityLabel(service)}
              </p>
            </div>
          </div>
          {service.description && <p className="mt-3 max-w-2xl text-sm text-slate-600">{service.description}</p>}
        </div>
        {canWrite && (
          <div className="flex gap-2">
            {service.status === 'active' && (
              <Button onClick={() => setAddOpen(true)}>
                <Plus className="mr-1.5 h-4 w-4" />Add subscribers
              </Button>
            )}
            <Button variant="secondary" onClick={() => setConfirmDelete(true)}>
              <Trash2 className="mr-1.5 h-4 w-4" />Delete
            </Button>
          </div>
        )}
      </div>

      {service.channel === 'web_push' && (
        <div className="mb-6 flex items-center justify-between gap-3 rounded-xl border border-violet-200 bg-violet-50/60 px-4 py-3 text-sm text-violet-900">
          <span>Website visitors who allowed browser notifications are managed in Web Push. This service lists customer profiles you subscribe here.</span>
          <Link to="/campaigns/web-push" className="inline-flex shrink-0 items-center gap-1 font-medium text-violet-700 hover:underline">
            Open Web Push <ArrowUpRight className="h-3.5 w-3.5" />
          </Link>
        </div>
      )}

      <div className="mb-6 grid gap-4 sm:grid-cols-3 lg:grid-cols-5">
        {kpis.map((k) => (
          <Card key={k.label} className="p-4">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-400" title={k.hint}>{k.label}</p>
            <p className={cn('mt-1 text-2xl font-bold tabular-nums',
              k.tone === 'up' ? 'text-emerald-600' : k.tone === 'down' ? 'text-red-600' : 'text-slate-900')}>{k.value}</p>
            {k.sub && <p className="mt-0.5 text-[11px] text-slate-400">{k.sub}</p>}
          </Card>
        ))}
      </div>

      <div className="mb-6 flex flex-wrap gap-1 border-b border-slate-200">
        {tabs.map(({ id: tabId, label, icon: TabIcon }) => (
          <button
            key={tabId}
            type="button"
            onClick={() => setTab(tabId)}
            className={`flex items-center gap-1.5 border-b-2 px-4 py-2.5 text-sm font-medium transition-colors ${
              tab === tabId ? 'border-blue-600 text-blue-600' : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <TabIcon className="h-4 w-4" />
            {label}
          </button>
        ))}
      </div>

      {actionError && (
        <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700">{actionError}</div>
      )}

      {tab === 'subscribers' && (
        <Card>
          <CardHeader
            title="Subscribers"
            subtitle={`${total.toLocaleString()} ${statusFilter === 'all' ? 'in total' : statusFilter}${q ? ` matching "${q}"` : ''}`}
            action={canWrite && selected.size > 0 ? (
              <div className="flex gap-2">
                {selectedPending.length > 0 && (
                  <Button size="sm" variant="secondary" disabled={confirmMutation.isPending} onClick={() => confirmMutation.mutate(selectedPending)}>
                    <CheckCheck className="mr-1 h-3.5 w-3.5" />Confirm ({selectedPending.length})
                  </Button>
                )}
                <Button size="sm" variant="secondary" className="text-red-600" onClick={() => setConfirmUnsub(true)}>
                  <UserMinus className="mr-1 h-3.5 w-3.5" />Unsubscribe ({selected.size})
                </Button>
              </div>
            ) : null}
          />
          <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 px-6 py-3">
            <div className="relative min-w-[220px] flex-1 max-w-sm">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, email or mobile…"
                className="w-full rounded-lg border border-slate-200 py-1.5 pl-9 pr-3 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500" />
            </div>
            <div className="flex flex-wrap gap-2">
              {(['active', 'pending', 'unsubscribed', 'expired', 'all'] as const).map((f) => (
                <button key={f} type="button" onClick={() => setStatusFilter(f)}
                  className={`rounded-full px-3 py-1 text-xs font-medium capitalize ${
                    statusFilter === f ? 'bg-blue-100 text-blue-700' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}>
                  {f}
                </button>
              ))}
            </div>
          </div>
          <div className={cn('overflow-x-auto transition-opacity', loadingMembers && 'opacity-60')}>
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-100 text-left text-xs uppercase tracking-wide text-slate-400">
                  <th className="w-10 px-6 py-3">
                    {canWrite && selectable.length > 0 && (
                      <input type="checkbox" aria-label="Select all on this page" checked={allSelected} className="rounded border-slate-300"
                        onChange={() => setSelected(allSelected ? new Set() : new Set(selectable.map((r) => r.id)))} />
                    )}
                  </th>
                  <th className="px-4 py-3">Profile</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Reachable</th>
                  <th className="px-4 py-3">Source</th>
                  <th className="px-4 py-3">Subscribed</th>
                  <th className="px-4 py-3">Expires</th>
                </tr>
              </thead>
              <tbody>
                {membersError ? (
                  <tr><td colSpan={7} className="px-6 py-12 text-center text-red-600">{(membersError as Error).message}</td></tr>
                ) : !rows.length ? (
                  <tr>
                    <td colSpan={7} className="px-6 py-12 text-center text-slate-500">
                      {loadingMembers ? 'Loading…' : q ? 'No subscribers match your search.' : 'No subscribers in this view.'}
                      {!loadingMembers && !q && canWrite && service.status === 'active' && statusFilter === 'active' && (
                        <button type="button" onClick={() => setAddOpen(true)} className="ml-1 font-medium text-blue-600 hover:underline">Add subscribers</button>
                      )}
                    </td>
                  </tr>
                ) : rows.map((m) => (
                  <tr key={m.id} className="border-b border-slate-50 hover:bg-slate-50/50">
                    <td className="px-6 py-3">
                      {canWrite && (m.status === 'active' || m.status === 'pending') && (
                        <input type="checkbox" aria-label={`Select ${personName(m)}`} checked={selected.has(m.id)}
                          onChange={() => toggle(m.id)} className="rounded border-slate-300" />
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <Link to={`/customers/${m.customer_id}`} className="font-medium text-blue-600 hover:underline">{personName(m)}</Link>
                      <p className="text-xs text-slate-500">{[m.email, m.mobile].filter(Boolean).join(' · ')}</p>
                    </td>
                    <td className="px-4 py-3"><Badge variant={STATUS_VARIANT[m.status]}>{m.status}</Badge></td>
                    <td className="px-4 py-3 text-xs">
                      {m.status !== 'active' ? <span className="text-slate-300">—</span>
                        : m.reachable ? <span className="font-medium text-emerald-600">Yes</span>
                        : <span className="text-amber-700">{reachReasonLabel(m.reason)}</span>}
                    </td>
                    <td className="px-4 py-3 text-slate-600">{sourceLabel(m.source)}</td>
                    <td className="px-4 py-3 text-slate-600" title={new Date(m.subscribed_at).toLocaleString()}>{formatRelativeTime(m.subscribed_at)}</td>
                    <td className="px-4 py-3 text-slate-600">{m.expires_at ? new Date(m.expires_at).toLocaleDateString() : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager page={page} total={total} onPage={setPage} />
        </Card>
      )}

      {tab === 'history' && (
        <Card>
          <CardHeader title="Subscription history" subtitle="Every subscribe, unsubscribe, confirmation and expiry — recorded by the server and cannot be edited" />
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-100 text-left text-xs uppercase tracking-wide text-slate-400">
                  <th className="px-6 py-3">Event</th>
                  <th className="px-6 py-3">Profile</th>
                  <th className="px-6 py-3">Source</th>
                  <th className="px-6 py-3">By</th>
                  <th className="px-6 py-3">When</th>
                </tr>
              </thead>
              <tbody>
                {!events?.rows.length ? (
                  <tr><td colSpan={5} className="px-6 py-12 text-center text-slate-500">No history yet.</td></tr>
                ) : events.rows.map((ev) => (
                  <tr key={ev.id} className="border-b border-slate-50">
                    <td className="px-6 py-3 font-medium capitalize text-slate-900">{ev.event_type}</td>
                    <td className="px-6 py-3">
                      <Link to={`/customers/${ev.customer_id}`} className="text-blue-600 hover:underline">{personName(ev)}</Link>
                    </td>
                    <td className="px-6 py-3 text-slate-600">{ev.source === 'system' ? 'System' : sourceLabel(ev.source)}</td>
                    <td className="px-6 py-3 text-slate-600">{ev.actor_email ?? (ev.source === 'system' ? 'Daily expiry' : '—')}</td>
                    <td className="px-6 py-3 text-slate-600" title={new Date(ev.created_at).toLocaleString()}>{formatRelativeTime(ev.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager page={historyPage} total={events?.total ?? 0} onPage={setHistoryPage} />
        </Card>
      )}

      {tab === 'reports' && stats && (
        <div className="space-y-6">
          <Card className="p-6">
            <div className="mb-4 flex items-center justify-between">
              <h3 className="font-semibold text-slate-900">Joins and leaves per day</h3>
              <select value={days} onChange={(e) => setDays(Number(e.target.value))} className="rounded-lg border border-slate-200 px-2 py-1 text-xs">
                <option value={30}>Last 30 days</option>
                <option value={90}>Last 90 days</option>
              </select>
            </div>
            <TrendBars trend={stats.trend} />
          </Card>
          <div className="grid gap-6 md:grid-cols-2">
            <Card className="p-6">
              <h3 className="font-semibold text-slate-900">Where active subscribers came from</h3>
              <Breakdown entries={Object.entries(stats.sources).map(([k, v]) => [sourceLabel(k), v])} total={stats.active} color="bg-blue-500" empty="No active subscribers yet." />
            </Card>
            <Card className="p-6">
              <h3 className="font-semibold text-slate-900">Why some can't be reached</h3>
              <p className="mt-1 text-xs text-slate-500">{reachablePct(stats.reachable, stats.active)}% of active subscribers can be messaged on {channelLabel(service.channel)}.</p>
              <Breakdown entries={Object.entries(stats.unreachable).map(([k, v]) => [reachReasonLabel(k), v ?? 0])} total={stats.active} color="bg-amber-500" empty="Everyone active is reachable." />
              {stats.expiring_7d > 0 && <p className="mt-4 text-xs text-slate-500">{stats.expiring_7d.toLocaleString()} subscription(s) expire in the next 7 days.</p>}
            </Card>
          </div>
        </div>
      )}

      {tab === 'settings' && (
        canWrite ? (
          <ServiceSettingsForm
            service={service}
            tenantId={tenantId}
            environment={environment}
            onSaved={() => {
              queryClient.invalidateQueries({ queryKey: ['information-service', id] });
              queryClient.invalidateQueries({ queryKey: ['services-overview'] });
            }}
          />
        ) : (
          <Card className="p-6 text-sm text-slate-500">You can view this service but not change its settings (needs “Edit customers”).</Card>
        )
      )}

      {tab === 'audit' && (
        <AuditTrailPanel tenantId={tenantId} environment={environment} resourceType="information_service" resourceId={service.id} />
      )}

      <AddSubscribersModal open={addOpen} service={service} onClose={() => setAddOpen(false)} onDone={refreshAll} />

      <ConfirmDialog
        open={confirmDelete}
        title="Delete information service?"
        message={`"${service.name}" and all its subscriptions and history will be permanently removed. Profiles themselves are not deleted.`}
        loading={deleteMutation.isPending}
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => deleteMutation.mutate()}
      />

      <ConfirmDialog
        open={confirmUnsub}
        title="Unsubscribe selected profiles?"
        message={`Remove ${selected.size} profile(s) from "${service.name}"? They can be subscribed again later.`}
        confirmLabel="Unsubscribe"
        loadingLabel="Unsubscribing…"
        loading={unsubscribeMutation.isPending}
        onCancel={() => setConfirmUnsub(false)}
        onConfirm={() => unsubscribeMutation.mutate()}
      />
    </div>
  );
}

function Pager({ page, total, onPage }: { page: number; total: number; onPage: (p: number) => void }) {
  if (total <= PAGE) return null;
  const last = Math.max(0, Math.ceil(total / PAGE) - 1);
  return (
    <div className="flex items-center justify-between border-t border-slate-100 px-6 py-3 text-xs text-slate-500">
      <span>{(page * PAGE + 1).toLocaleString()}–{Math.min(total, (page + 1) * PAGE).toLocaleString()} of {total.toLocaleString()}</span>
      <div className="flex gap-1">
        <button type="button" aria-label="Previous page" disabled={page === 0} onClick={() => onPage(page - 1)}
          className="rounded-md p-1.5 hover:bg-slate-100 disabled:opacity-40"><ChevronLeft className="h-4 w-4" /></button>
        <button type="button" aria-label="Next page" disabled={page >= last} onClick={() => onPage(page + 1)}
          className="rounded-md p-1.5 hover:bg-slate-100 disabled:opacity-40"><ChevronRight className="h-4 w-4" /></button>
      </div>
    </div>
  );
}

function TrendBars({ trend }: { trend: { day: string; joined: number; left: number }[] }) {
  const max = Math.max(1, ...trend.map((d) => Math.max(d.joined, d.left)));
  const joined = trend.reduce((s, d) => s + d.joined, 0);
  const left = trend.reduce((s, d) => s + d.left, 0);
  return (
    <div>
      <div className="flex h-36 items-stretch gap-[2px]">
        {trend.map((d) => (
          <div key={d.day} className="flex flex-1 flex-col justify-center" title={`${new Date(d.day).toLocaleDateString()}: +${d.joined} / −${d.left}`}>
            <div className="flex flex-1 items-end"><div className="w-full rounded-t-sm bg-emerald-500" style={{ height: `${(d.joined / max) * 100}%` }} /></div>
            <div className="h-px bg-slate-200" />
            <div className="flex flex-1 items-start"><div className="w-full rounded-b-sm bg-red-400" style={{ height: `${(d.left / max) * 100}%` }} /></div>
          </div>
        ))}
      </div>
      <div className="mt-3 flex gap-4 text-xs text-slate-500">
        <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-emerald-500" />Joined {joined.toLocaleString()}</span>
        <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-red-400" />Left (unsubscribed or expired) {left.toLocaleString()}</span>
      </div>
    </div>
  );
}

function Breakdown({ entries, total, color, empty }: { entries: [string, number][]; total: number; color: string; empty: string }) {
  if (!entries.length) return <p className="mt-4 text-sm text-slate-400">{empty}</p>;
  return (
    <div className="mt-4 space-y-3">
      {entries.sort((a, b) => b[1] - a[1]).map(([label, value]) => {
        const pct = total > 0 ? Math.round((value / total) * 100) : 0;
        return (
          <div key={label}>
            <div className="mb-1 flex justify-between text-sm">
              <span className="text-slate-700">{label}</span>
              <span className="font-semibold tabular-nums text-slate-900">{value.toLocaleString()} <span className="font-normal text-slate-400">({pct}%)</span></span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-slate-100">
              <div className={cn('h-full rounded-full', color)} style={{ width: `${Math.max(pct, 1)}%` }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

function ServiceSettingsForm({
  service,
  tenantId,
  environment,
  onSaved,
}: {
  service: NonNullable<Awaited<ReturnType<typeof fetchInformationService>>>;
  tenantId: string;
  environment: string;
  onSaved: () => void;
}) {
  const [name, setName] = useState(service.name);
  const [description, setDescription] = useState(service.description ?? '');
  const [channel, setChannel] = useState<ServiceChannel>(service.channel);
  const [deliveryMode, setDeliveryMode] = useState<DeliveryMode | ''>(service.delivery_mode ?? 'newsletter');
  const [confirmationMode, setConfirmationMode] = useState<ConfirmationMode>(service.confirmation_mode);
  const [sendSubscribeConfirmation, setSendSubscribeConfirmation] = useState(service.send_subscribe_confirmation);
  const [sendUnsubscribeConfirmation, setSendUnsubscribeConfirmation] = useState(service.send_unsubscribe_confirmation);
  const [subscribeTemplate, setSubscribeTemplate] = useState(service.subscribe_template ?? '');
  const [unsubscribeTemplate, setUnsubscribeTemplate] = useState(service.unsubscribe_template ?? '');
  const [unlimited, setUnlimited] = useState(service.unlimited);
  const [validityValue, setValidityValue] = useState(service.validity_value ?? 30);
  const [validityUnit, setValidityUnit] = useState<'days' | 'months'>(service.validity_unit ?? 'days');
  const [status, setStatus] = useState(service.status);
  const [purpose, setPurpose] = useState<ServicePurpose>(service.purpose ?? 'marketing');
  const [consentText, setConsentText] = useState(service.consent_text ?? '');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaved(false);
    setSaveError(null);
    try {
      await updateInformationService(service, {
        id: service.id,
        tenantId,
        environment,
        name,
        description,
        channel,
        deliveryMode: channel === 'email' ? (deliveryMode as DeliveryMode) : null,
        confirmationMode,
        sendSubscribeConfirmation,
        sendUnsubscribeConfirmation,
        subscribeTemplate,
        unsubscribeTemplate,
        unlimited,
        validityValue: unlimited ? null : validityValue,
        validityUnit: unlimited ? null : validityUnit,
        status,
        purpose,
        consentText,
      });
      setSaved(true);
      onSaved();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader title="Service configuration" subtitle="Channel, confirmations, validity, and delivery templates" />
      <form onSubmit={handleSave} className="space-y-4 p-6">
        <label className="block">
          <span className="text-sm font-medium text-slate-700">Label</span>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
            required
          />
        </label>
        <label className="block">
          <span className="text-sm font-medium text-slate-700">Description</span>
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={2}
            className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
          />
        </label>
        <PurposeAndConsentFields purpose={purpose} onPurpose={setPurpose} consentText={consentText} onConsentText={setConsentText} version={service.consent_version} />
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className="text-sm font-medium text-slate-700">Channel</span>
            <select value={channel} onChange={(e) => setChannel(e.target.value as ServiceChannel)} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm">
              {SERVICE_CHANNELS.map((c) => (
                <option key={c.value} value={c.value}>{c.label}</option>
              ))}
            </select>
          </label>
          {channel === 'email' && (
            <label className="block">
              <span className="text-sm font-medium text-slate-700">Delivery mode</span>
              <select value={deliveryMode} onChange={(e) => setDeliveryMode(e.target.value as DeliveryMode)} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm">
                {DELIVERY_MODES.map((m) => (
                  <option key={m.value} value={m.value}>{m.label}</option>
                ))}
              </select>
            </label>
          )}
        </div>
        <label className="block">
          <span className="text-sm font-medium text-slate-700">Confirmation mechanism</span>
          <select value={confirmationMode} onChange={(e) => setConfirmationMode(e.target.value as ConfirmationMode)} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm">
            {CONFIRMATION_MODES.map((m) => (
              <option key={m.value} value={m.value}>{m.label}</option>
            ))}
          </select>
        </label>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className="text-sm font-medium text-slate-700">Subscription template</span>
            <input
              type="text"
              value={subscribeTemplate}
              onChange={(e) => setSubscribeTemplate(e.target.value)}
              placeholder="Delivery template name"
              className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
            />
          </label>
          <label className="block">
            <span className="text-sm font-medium text-slate-700">Unsubscription template</span>
            <input
              type="text"
              value={unsubscribeTemplate}
              onChange={(e) => setUnsubscribeTemplate(e.target.value)}
              placeholder="Delivery template name"
              className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
            />
          </label>
        </div>
        <div className="space-y-2 rounded-lg border border-slate-100 bg-slate-50 p-3">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={sendSubscribeConfirmation} onChange={(e) => setSendSubscribeConfirmation(e.target.checked)} />
            Send subscription confirmation
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={sendUnsubscribeConfirmation} onChange={(e) => setSendUnsubscribeConfirmation(e.target.checked)} />
            Send unsubscription confirmation
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={unlimited} onChange={(e) => setUnlimited(e.target.checked)} />
            Unlimited duration
          </label>
          {!unlimited && (
            <div className="flex gap-2 pt-1">
              <input type="number" min={1} value={validityValue} onChange={(e) => setValidityValue(Number(e.target.value))} className="w-24 rounded-lg border border-slate-200 px-3 py-2 text-sm" />
              <select value={validityUnit} onChange={(e) => setValidityUnit(e.target.value as 'days' | 'months')} className="rounded-lg border border-slate-200 px-3 py-2 text-sm">
                <option value="days">Days</option>
                <option value="months">Months</option>
              </select>
            </div>
          )}
        </div>
        <label className="block">
          <span className="text-sm font-medium text-slate-700">Status</span>
          <select value={status} onChange={(e) => setStatus(e.target.value as 'active' | 'archived')} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm">
            <option value="active">Active</option>
            <option value="archived">Archived</option>
          </select>
        </label>
        <div className="flex items-center gap-3 pt-2">
          <Button type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save settings'}</Button>
          {saved && <span className="text-sm text-emerald-600">Saved</span>}
          {saveError && <span className="text-sm text-red-600">{saveError}</span>}
        </div>
      </form>
    </Card>
  );
}
