import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, BarChart3, MoreHorizontal, Pencil, RotateCcw, Search } from 'lucide-react';
import { Button } from '@/components/ui';
import { FunnelBars, KpiCard, SectionCard, TabBar } from '@/components/campaigns/CampaignUi';
import { RenameModal } from '@/components/journeys/RenameModal';
import { AskDialog, StopDialog } from '@/components/journeys/studio/Dialogs';
import { JourneyMap } from '@/components/journeys/studio/JourneyMap';
import { STATE_ACTIONS, StateBadge } from '@/components/journeys/studio/JourneyStudio';
import { VisitBadge, VisitDrawer, whereNow } from '@/components/journeys/studio/VisitPath';
import { useAuth } from '@/contexts/AuthContext';
import { setBreadcrumbOverride } from '@/lib/breadcrumb-override';
import { fetchJourneyDetail, journeyType, renameJourney, resolveJourneyVersion } from '@/lib/journeys';
import { engineProblem, fetchJourneyCustomers, fetchJourneyStats, isRunning, readCanvas, removeFromJourney, retryJourney, setJourneyState, STATE_META, stepDef, when, type JourneyState, type JourneyStats, type JourneyVisitRow, type StateAction } from '@/lib/journey-engine';

type Tab = 'overview' | 'customers' | 'versions';
const FILTERS: [string, string][] = [['inside', 'Inside now'], ['completed', 'Completed'], ['exited', 'Left early'], ['failed', 'Failed'], ['all', 'Everybody']];

export function JourneyDashboardPage() {
  const { id = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const { tenantId, environment, hasPermission } = useAuth();
  const qc = useQueryClient();
  const canPublish = hasPermission('journeys.publish');
  const tab = (['overview', 'customers', 'versions'].includes(params.get('tab') ?? '') ? params.get('tab') : 'overview') as Tab;
  const go = (p: Record<string, string>) => setParams(p, { replace: true });
  const [menu, setMenu] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [leaving, setLeaving] = useState<string | null>(null);
  const [now, setNow] = useState<JourneyState | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [rename, setRename] = useState<string | null>(null);
  const q = useQuery({ queryKey: ['journey', id, tenantId, environment], queryFn: () => fetchJourneyDetail(id, tenantId, environment), enabled: Boolean(id && tenantId) });
  const statsQ = useQuery({ queryKey: ['journey-stats', id], queryFn: () => fetchJourneyStats(id), refetchInterval: 15_000, retry: false, enabled: Boolean(q.data) });
  // Shows the new status at once, before the numbers are read again.
  const s = useMemo(() => (statsQ.data && now ? { ...statsQ.data, state: now } : statsQ.data), [statsQ.data, now]);
  useEffect(() => setNow(null), [statsQ.dataUpdatedAt]);
  const name = q.data?.name;
  useEffect(() => {
    if (name) setBreadcrumbOverride({ path: `/journeys/${id}`, crumbs: [{ label: 'Journeys', path: '/journeys' }, { label: name }] });
    return () => setBreadcrumbOverride(null);
  }, [id, name]);
  const canvas = useMemo(() => readCanvas(resolveJourneyVersion(q.data)?.canvas_json), [q.data]);
  const peopleAt = useCallback((step: string) => setParams({ tab: 'customers', status: 'inside', step }, { replace: true }), [setParams]);
  const refresh = () => ['journey', 'journey-stats', 'journey-people', 'journey-visit', 'journey-list-stats', 'journeys'].forEach((k) => void qc.invalidateQueries({ queryKey: [k] }));
  const act = useMutation({ mutationFn: (fn: () => Promise<string | void>) => fn(), onMutate: () => { setError(''); setNotice(''); }, onSuccess: (m) => { if (m) setNotice(m); refresh(); }, onError: (e: Error) => setError(e.message) });
  const state = (a: StateAction) => { setMenu(false); if (a === 'stop') setStopping(true); else act.mutate(async () => { await setJourneyState(id, a); }); };
  const retry = (instances?: string[]) => act.mutate(async () => { const n = await retryJourney(id, instances); return n ? `${n} ${n === 1 ? 'person goes' : 'people go'} on from the step that failed.` : 'Nobody could be retried. They may already be in the journey again.'; });

  if (q.isLoading) return <p className="py-16 text-center text-sm text-slate-500">Loading the journey…</p>;
  if (q.error || !q.data || journeyType(q.data) !== 'flow') return <div className="space-y-2 py-16 text-center text-sm text-slate-600"><p role="alert">{q.error?.message ?? 'This journey does not exist or you do not have access.'}</p><Link to="/journeys" className="font-medium text-indigo-600 hover:underline">Back to Journeys</Link></div>;
  const j = q.data, st = s?.state ?? 'draft';
  const actions = canPublish && s ? (Object.keys(STATE_ACTIONS) as StateAction[]).filter((a) => STATE_ACTIONS[a].from.includes(st)) : [];
  const trouble = engineProblem(s);
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex flex-wrap items-center gap-2.5 text-2xl font-extrabold tracking-tight text-slate-900">{j.name}{hasPermission('journeys.write') && <button type="button" aria-label="Rename" onClick={() => setRename(j.name)} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"><Pencil className="h-4 w-4" /></button>}{s && <StateBadge state={st} />}</h1>
          <p className="mt-1 text-xs text-slate-500">{s && s.version_no ? `Version ${s.version_no}, published ${when(s.published_at)}. ${STATE_META[st].hint}.` : 'Not published yet. Open the canvas to draw, test and publish it.'}{s?.draft_changed ? ' The drawing has changes that are not published.' : ''}</p>
        </div>
        <div className="flex items-center gap-2">
          {actions.length > 0 && <div className="relative"><Button variant="secondary" aria-haspopup="menu" aria-expanded={menu} disabled={act.isPending} onClick={() => setMenu((v) => !v)} className="text-xs"><MoreHorizontal className="mr-1.5 h-4 w-4" />Pause or stop</Button>
            {menu && <><div className="fixed inset-0 z-30" onClick={() => setMenu(false)} /><div role="menu" className="absolute right-0 top-10 z-40 w-52 rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl">{actions.map((a) => { const A = STATE_ACTIONS[a]; return <button key={a} role="menuitem" type="button" onClick={() => state(a)} className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs hover:bg-slate-50 ${a === 'stop' ? 'text-red-600' : 'text-slate-700'}`}><A.icon className="h-3.5 w-3.5" />{A.label}</button>; })}</div></>}</div>}
          <Link to={`/journeys/${id}/report`} className="inline-flex items-center rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"><BarChart3 className="mr-1.5 h-4 w-4" />Report</Link>
          <Link to={`/journeys/${id}/canvas`} className="inline-flex items-center rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700">Open canvas</Link>
        </div>
      </div>
      {(error || statsQ.error) && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-medium text-red-700">{error || statsQ.error?.message}</p>}
      {notice && <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-800">{notice}</p>}
      {trouble && <p role="alert" className="flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900"><AlertTriangle className="h-4 w-4 shrink-0" />{trouble}</p>}
      <TabBar<Tab> active={tab} onChange={(t) => go({ tab: t })} tabs={[{ id: 'overview', label: 'Overview' }, { id: 'customers', label: 'Customers', count: s?.totals?.entered }, { id: 'versions', label: 'Versions', count: s?.versions?.length }]} />
      {statsQ.isLoading ? <p className="py-12 text-center text-sm text-slate-500">Loading results…</p>
        : tab === 'overview' ? <Overview s={s} nodes={canvas.nodes} map={s?.totals && <JourneyMap journeyId={id} name={j.name} stats={s} draft={canvas} tenantId={tenantId} environment={environment} onPeople={peopleAt} />} onStep={peopleAt} onStatus={(status) => go({ tab: 'customers', status })} onRetry={canPublish && s?.totals?.failed && (isRunning(st) || st === 'finished') ? () => retry() : undefined} />
        : tab === 'customers' ? <Customers id={id} s={s} labels={canvas.nodes.map((n) => [n.id, n.data.label])} status={params.get('status') ?? (params.get('step') ? 'inside' : 'all')} step={params.get('step') ?? ''} go={(p) => go({ tab: 'customers', ...p })}
            onRetry={canPublish && (isRunning(st) || st === 'finished') ? (v) => retry([v]) : undefined} onRemove={canPublish ? (v) => { setLeaving(v); } : undefined} />
        : <Versions s={s} />}
      {stopping && <StopDialog name={j.name} stats={s} onClose={() => setStopping(false)} onStop={async (a) => {
        const inside = s?.totals?.inside ?? 0, r = await setJourneyState(id, a);
        setNow(r.state); setError(''); refresh();
        setNotice(r.state === 'stopping' ? `Stopped for new people. ${inside.toLocaleString()} ${inside === 1 ? 'person finishes' : 'people finish'} the remaining steps.` : inside ? `Stopped. ${inside.toLocaleString()} ${inside === 1 ? 'person was' : 'people were'} taken out.${inside > 2000 ? ' With this many it takes a few minutes.' : ''}` : 'Stopped.');
      }} />}
      {leaving && <AskDialog title="Take this person out?" confirm="Take out" danger onClose={() => setLeaving(null)} onConfirm={() => { const v = leaving; setLeaving(null); act.mutate(async () => { await removeFromJourney(v); }); }}><p>They leave the journey at the step where they are. Messages already sent stay sent.</p></AskDialog>}
      {rename !== null && <RenameModal title="Rename journey" subtitle={j.name} name={rename} onNameChange={setRename} onSubmit={() => act.mutate(async () => { const r = await renameJourney(id, tenantId, environment, rename); if (r.error) throw new Error(r.error); setRename(null); })} onClose={() => setRename(null)} loading={act.isPending} error={error} placeholder="Journey name" />}
    </div>
  );
}

function Overview({ s, nodes, map, onStep, onStatus, onRetry }: { map: ReactNode; s?: JourneyStats; nodes: ReturnType<typeof readCanvas>['nodes']; onStep: (id: string) => void; onStatus: (s: string) => void; onRetry?: () => void }) {
  if (!s?.totals) return <SectionCard><p className="py-8 text-center text-sm text-slate-500">Results appear here once the journey is published and people enter.</p></SectionCard>;
  const t = s.totals, counts = s.nodes ?? {};
  const order = [...nodes].sort((a, b) => a.position.x - b.position.x || a.position.y - b.position.y);
  const gone = Object.keys(counts).filter((k) => !nodes.some((n) => n.id === k));
  const messages = Object.values(counts).reduce((a, c) => ({ sent: a.sent + c.queued, delivered: a.delivered + c.delivered, clicked: a.clicked + c.clicked, skipped: a.skipped + c.skipped }), { sent: 0, delivered: 0, clicked: 0, skipped: 0 });
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <KpiCard group="People" label="Entered" value={t.entered} onClick={() => onStatus('all')} />
        <KpiCard group="People" label="Inside now" value={t.inside} tone="amber" hint={t.retrying ? `${t.retrying} trying again` : undefined} onClick={() => onStatus('inside')} />
        <KpiCard group="People" label="Completed" value={t.completed} tone="emerald" onClick={() => onStatus('completed')} />
        <KpiCard group="People" label="Left early" value={t.exited} onClick={() => onStatus('exited')} />
        <KpiCard group="People" label="Failed" value={t.failed} tone={t.failed ? 'red' : 'slate'} onClick={() => onStatus('failed')} />
        <KpiCard group="Goal" label="Reached the goal" value={t.goal} tone="indigo" hint={t.entered && t.goal ? `${Math.round((t.goal / t.entered) * 100)}% of people` : undefined} />
      </div>
      {onRetry && <div className="flex flex-wrap items-center gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-800"><span className="flex-1">{t.failed} {t.failed === 1 ? 'person' : 'people'} could not go on. Fix the cause first, then let them carry on from the step that failed.</span><Button size="sm" variant="secondary" onClick={onRetry} className="text-xs"><RotateCcw className="mr-1.5 h-3.5 w-3.5" />Retry everybody who failed</Button></div>}
      <div className="grid gap-5 lg:grid-cols-3">
        <SectionCard title="Steps" className="lg:col-span-2">
          <div className="-mx-5 -my-5 overflow-x-auto"><table className="w-full min-w-[620px] text-xs">
            <thead><tr className="border-b border-slate-100 bg-slate-50/70 text-left text-[10px] font-semibold uppercase tracking-wider text-slate-500"><th className="px-5 py-2.5">Step</th>{['Entered', 'Here now', 'Passed', 'Left early', 'Failed', 'Not sent'].map((h) => <th key={h} className="px-3 py-2.5 text-right last:pr-5">{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-slate-100">{[...order.map((n) => ({ id: n.id, label: n.data.label, type: n.data.stepType })), ...gone.map((g) => ({ id: g, label: 'Step of an older version', type: '' }))].map((n) => {
              const c = counts[n.id]; const D = stepDef(n.type);
              return <tr key={n.id} className="hover:bg-indigo-50/40"><td className="px-5 py-2"><button type="button" onClick={() => onStep(n.id)} className="flex items-center gap-2 text-left font-medium text-slate-800 hover:text-indigo-700"><D.icon className="h-3.5 w-3.5" style={{ color: D.tint }} />{n.label}</button></td>
                {[c?.entered, c?.waiting, c?.passed, c?.exited, c?.failed, n.type === 'send_web_push' ? c?.skipped : undefined].map((v, i) => <td key={i} className={`px-3 py-2 text-right tabular-nums last:pr-5 ${i === 4 && v ? 'font-semibold text-red-700' : 'text-slate-600'}`}>{v === undefined ? (i === 5 ? '' : 0) : v.toLocaleString()}</td>)}</tr>;
            })}</tbody></table></div>
        </SectionCard>
        <div className="space-y-5">
          <SectionCard title="Web push"><FunnelBars rows={[{ label: 'People sent to', value: messages.sent, color: 'bg-indigo-500' }, { label: 'Delivered', value: messages.delivered, color: 'bg-emerald-500' }, { label: 'Clicked', value: messages.clicked, color: 'bg-sky-500' }, { label: 'Not sent', value: messages.skipped, color: 'bg-slate-400' }]} /><p className="mt-3 text-[11px] text-slate-500">"Delivered" means the push service accepted it for the person's browser.</p></SectionCard>
          <SectionCard title="How visits ended">{s.reasons?.length ? <ul className="space-y-2 text-xs">{s.reasons.map((r, i) => <li key={i} className="flex items-start justify-between gap-3"><span className="text-slate-700">{r.reason}</span><b className="tabular-nums text-slate-900">{r.n.toLocaleString()}</b></li>)}</ul> : <p className="text-xs text-slate-500">Nobody has finished or left yet.</p>}</SectionCard>
        </div>
      </div>
      <SectionCard title="Where people are" action={<span className="text-xs text-slate-500">{t.inside.toLocaleString()} inside now, updated every 15 seconds. Choose a step to see who is there.</span>}><div className="-mx-5 -my-5 overflow-hidden rounded-b-2xl">{map}</div></SectionCard>
    </div>
  );
}

function Customers({ id, s, labels, status, step, go, onRetry, onRemove }: { id: string; s?: JourneyStats; labels: [string, string][]; status: string; step: string; go: (p: Record<string, string>) => void; onRetry?: (id: string) => void; onRemove?: (id: string) => void }) {
  const [text, setText] = useState('');
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [open, setOpen] = useState<JourneyVisitRow | null>(null);
  useEffect(() => { const t = setTimeout(() => setSearch(text.trim()), 300); return () => clearTimeout(t); }, [text]);
  useEffect(() => setOffset(0), [status, step, search]);
  const q = useQuery({ queryKey: ['journey-people', id, status, step, search, offset], queryFn: () => fetchJourneyCustomers(id, { status, node: step, search, offset }), refetchInterval: 20_000, retry: false, enabled: s?.state !== 'draft' && Boolean(s) });
  const sel = 'rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 focus:border-indigo-400 focus:outline-none';
  const pass = (p: { status?: string; step?: string }) => { const st = p.step ?? step; go({ status: p.status ?? status, ...(st ? { step: st } : {}) }); };
  return (
    <SectionCard>
      <div className="mb-3 flex flex-wrap gap-2">
        <span className="relative min-w-[200px] flex-1"><Search className="absolute left-3 top-2 h-3.5 w-3.5 text-slate-400" /><input aria-label="Search people" value={text} onChange={(e) => setText(e.target.value)} placeholder="Name, email or mobile" className="w-full rounded-lg border border-slate-200 py-1.5 pl-9 pr-3 text-xs focus:border-indigo-400 focus:outline-none" /></span>
        <select aria-label="Status" value={status} onChange={(e) => pass({ status: e.target.value })} className={sel}>{FILTERS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <select aria-label="Step" value={step} onChange={(e) => pass({ step: e.target.value })} className={sel}><option value="">Any step</option>{step && !labels.some(([k]) => k === step) && <option value={step}>Step of an older version</option>}{labels.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      </div>
      {!s || s.state === 'draft' ? <p className="py-10 text-center text-sm text-slate-500">Nobody has entered: the journey is not published.</p>
        : q.isLoading ? <p className="py-10 text-center text-sm text-slate-500">Loading people…</p>
        : q.error ? <p role="alert" className="py-10 text-center text-sm text-red-700">{q.error.message}</p>
        : !q.data?.rows.length ? <p className="py-10 text-center text-sm text-slate-500">Nobody matches.</p> : (
          <div className="-mx-5 overflow-x-auto"><table className="w-full min-w-[760px] text-xs">
            <thead><tr className="border-y border-slate-100 bg-slate-50/70 text-left text-[10px] font-semibold uppercase tracking-wider text-slate-500"><th className="px-5 py-2.5">Person</th><th className="px-3">Status</th><th className="px-3">Where</th><th className="px-3">Entered</th><th className="px-3">Version</th><th className="px-5" /></tr></thead>
            <tbody className="divide-y divide-slate-100">{q.data.rows.map((r) => (
              <tr key={r.id} onClick={() => setOpen(r)} className="cursor-pointer hover:bg-indigo-50/40">
                <td className="px-5 py-2.5"><button type="button" onClick={(e) => { e.stopPropagation(); setOpen(r); }} className="font-semibold text-slate-900 hover:text-indigo-700">{r.name}</button>{r.device && !(r.customer_id === null) ? <p className="text-slate-500">{r.device}</p> : r.email && r.email !== r.name && <p className="text-slate-500">{r.email}</p>}</td>
                <td className="px-3"><VisitBadge status={r.status} />{r.goal_reached_at && <span className="ml-1 text-[10px] font-semibold text-indigo-700">Goal</span>}</td>
                <td className="max-w-[320px] px-3 text-slate-600">{whereNow({ ...r, state: s.state })}</td><td className="whitespace-nowrap px-3 text-slate-600">{when(r.entered_at)}</td><td className="px-3 text-slate-600">{r.version_no}</td>
                <td className="px-5 text-right">{r.status === 'failed' && onRetry && <button type="button" onClick={(e) => { e.stopPropagation(); onRetry(r.id); }} className="font-semibold text-indigo-600 hover:text-indigo-800">Retry</button>}</td>
              </tr>))}</tbody></table>
            {(offset > 0 || q.data.more) && <div className="flex justify-end gap-2 px-5 pt-3"><Button size="sm" variant="secondary" disabled={!offset} onClick={() => setOffset(Math.max(0, offset - 50))}>Previous</Button><Button size="sm" variant="secondary" disabled={!q.data.more} onClick={() => setOffset(offset + 50)}>Next</Button></div>}
          </div>
        )}
      {open && <VisitDrawer instanceId={open.id} name={open.name} onClose={() => setOpen(null)} onRemove={onRemove && (() => onRemove(open.id))} />}
    </SectionCard>
  );
}

function Versions({ s }: { s?: JourneyStats }) {
  if (!s?.versions?.length) return <SectionCard><p className="py-8 text-center text-sm text-slate-500">Not published yet.</p></SectionCard>;
  return (
    <SectionCard><table className="w-full text-xs"><thead><tr className="text-left text-[10px] font-semibold uppercase tracking-wider text-slate-500"><th className="pb-2">Version</th><th>Published</th><th>By</th><th className="text-right">Steps</th><th className="text-right">People inside</th></tr></thead>
      <tbody className="divide-y divide-slate-100">{s.versions.map((v) => <tr key={v.version_no}><td className="py-2.5 font-semibold text-slate-900">Version {v.version_no}{v.live && <span className="ml-2 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] text-emerald-700">People enter here</span>}</td><td>{when(v.published_at)}</td><td>{v.by ?? '—'}</td><td className="text-right tabular-nums">{v.steps}</td><td className="text-right tabular-nums">{v.inside.toLocaleString()}</td></tr>)}</tbody></table>
      <p className="mt-3 text-[11px] text-slate-500">People finish on the version they entered on.</p></SectionCard>
  );
}
