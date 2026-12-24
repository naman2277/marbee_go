import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Columns3, Download, List, Plus, Search, Trash2, Trophy, UserCheck, UserPlus, UserX, Users } from 'lucide-react';
import { Badge, Button, Card, PageHeader } from '@/components/ui';
import { SelectCheckbox } from '@/components/bulk/SelectCheckbox';
import { Confirm, Dialog, ErrorState, Field, inputClass, Kpi, Loading, Nothing, Pager } from '@/components/loyalty/kit';
import { useAuth } from '@/contexts/AuthContext';
import { usePermission } from '@/hooks/usePermission';
import { fetchForms } from '@/lib/forms';
import { createLead, deleteLeads, fetchLeadMembers, fetchLeads, fetchLeadSummary, LEAD_STAGES, leadName, stageOf, updateLeads, type Lead, type LeadFilter, type LeadPatch, type LeadStage } from '@/lib/leads';
import { allPages, toCsv } from '@/lib/safe-csv';
import { downloadTextFile } from '@/lib/schema-export';

const SIZE = 50, COLUMN = 25, control = 'h-9 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-800 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20';
export const ago = (iso: string) => { const m = Math.round((Date.now() - Date.parse(iso)) / 60000); return m < 1 ? 'now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : m < 43200 ? `${Math.round(m / 1440)} d ago` : new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }); };
type Member = { user_id: string; name: string };

/** A lost lead needs a reason; everything else moves at once. */
export function LostDialog({ count, onClose, onSave, busy }: { count: number; onClose: () => void; onSave: (reason: string) => void; busy?: boolean }) {
  const [reason, setReason] = useState('');
  return (
    <Dialog title={count === 1 ? 'Mark this lead as lost?' : `Mark ${count} leads as lost?`} onClose={onClose} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={busy} onClick={() => onSave(reason)}>{busy ? 'Saving…' : 'Mark as lost'}</Button></>}>
      <Field label="Reason (optional)" hint="Helps you see later why leads were not won.">{(id) => <input id={id} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} className={inputClass} placeholder="Price, timing, no answer…" />}</Field>
    </Dialog>
  );
}

/** Where a lead was opened from, so that its “Leads” link leads back there. The search text is kept out of the address. */
export type LeadsPlace = { list?: string; search?: string };

export function LeadsPage() {
  const { tenantId, environment } = useAuth(), client = useQueryClient(), mayRead = usePermission('customers.read'), mayWrite = usePermission('customers.write');
  const [params, setParams] = useSearchParams(), get = (k: string) => params.get(k) ?? '';
  const board = get('view') === 'board', page = Math.max(1, Number(get('page')) || 1);
  const place = useLocation(), before = (place.state as LeadsPlace | null)?.search ?? '';
  const [typed, setTyped] = useState(before), [search, setSearch] = useState(before), [picked, setPicked] = useState<Set<string>>(new Set());
  const [dialog, setDialog] = useState<'new' | 'delete' | null>(null), [lost, setLost] = useState<string[] | null>(null), [busy, setBusy] = useState(''), [problem, setProblem] = useState<unknown>(null);
  // Search text may be a name or an email: it stays out of the address bar.
  const set = (patch: Record<string, string>) => { const n = new URLSearchParams(params); if (!('page' in patch)) n.delete('page'); for (const [k, v] of Object.entries(patch)) if (v) n.set(k, v); else n.delete(k); setParams(n, { replace: true }); setPicked(new Set()); };
  useEffect(() => { const t = setTimeout(() => { setSearch(typed); setPicked(new Set()); }, 350); return () => clearTimeout(t); }, [typed]);

  const filter: LeadFilter = { ...(search.trim() ? { search } : {}), ...(get('stage') && !board ? { stage: get('stage') as LeadStage } : {}), ...(get('owner') ? { owner_id: get('owner') } : {}), ...(get('form') ? { form_id: get('form') } : {}), ...(get('sort') ? { sort: get('sort') as LeadFilter['sort'] } : {}) };
  const filtered = Boolean(search || get('stage') || get('owner') || get('form')), on = Boolean(tenantId) && mayRead, scope = [tenantId, environment];
  const { data: summary, error: summaryError } = useQuery({ queryKey: ['lead-summary', ...scope], queryFn: () => fetchLeadSummary(tenantId, environment), enabled: on, retry: 1 });
  const { data, error, isLoading, isFetching, refetch } = useQuery({ queryKey: ['leads', ...scope, filter, page], queryFn: () => fetchLeads(tenantId, environment, filter, SIZE, (page - 1) * SIZE), enabled: on && !board, placeholderData: keepPreviousData, retry: 1 });
  const { data: members = [] } = useQuery({ queryKey: ['lead-members', tenantId], queryFn: () => fetchLeadMembers(tenantId), enabled: on, retry: false });
  const { data: forms = [] } = useQuery({ queryKey: ['forms', ...scope], queryFn: () => fetchForms(tenantId, environment), enabled: Boolean(tenantId) });
  const rows = data?.rows ?? [], owner = (id: string | null) => members.find((m) => m.user_id === id)?.name;

  const change = async (ids: string[], patch: LeadPatch) => {
    if (patch.stage === 'lost' && patch.lost_reason === undefined) { setLost(ids); return; }
    setBusy('save'); setProblem(null);
    try { await updateLeads(ids, patch); setPicked(new Set()); } catch (e) { setProblem(e); }
    setBusy(''); setLost(null);
    void client.invalidateQueries({ queryKey: ['leads'] }); void client.invalidateQueries({ queryKey: ['lead-summary'] }); void client.invalidateQueries({ queryKey: ['lead'] });
  };
  const exportAll = async () => {
    setBusy('export'); setProblem(null);
    try {
      const all = await allPages((limit, offset) => fetchLeads(tenantId, environment, filter, limit, offset));
      downloadTextFile(toCsv([['Name', 'Email', 'Phone', 'Company', 'Stage', 'Lost reason', 'Owner', 'Score', 'Form', 'Agreed to marketing', 'Created', 'Last activity'], ...all.map((l) => [l.name, l.email, l.phone, l.company, stageOf(l.stage).label, l.lost_reason, owner(l.owner_id), l.score, l.form_name, l.marketing_ok ? 'Yes' : 'No', l.created_at, l.last_activity_at])]), 'leads.csv', 'text/csv;charset=utf-8');
    } catch (e) { setProblem(e); }
    setBusy('');
  };
  const all = rows.length > 0 && rows.every((r) => picked.has(r.id)), open = summary ? summary.total - (summary.stages.won ?? 0) - (summary.stages.lost ?? 0) : null;
  if (!mayRead) return <><PageHeader title="Leads" /><Nothing icon={Users} title="You cannot see leads" text="Leads hold personal data. Ask an admin for the permission “View customer data”." /></>;

  return (
    <div className="space-y-6">
      <PageHeader title="Leads" description="People to follow up, from your forms or added by hand." action={mayWrite ? <Button onClick={() => setDialog('new')}><Plus className="mr-1.5 h-4 w-4" />Add lead</Button> : undefined} />
      {summaryError ? <ErrorState error={summaryError} onRetry={() => { void client.invalidateQueries({ queryKey: ['lead-summary'] }); void refetch(); }} /> : (
        <>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <Kpi icon={Users} label="Open leads" value={open?.toLocaleString() ?? '—'} /><Kpi icon={UserPlus} label="New in 7 days" value={summary?.last_7_days.toLocaleString() ?? '—'} />
            <Kpi icon={UserX} label="Without owner" value={summary?.no_owner.toLocaleString() ?? '—'} /><Kpi icon={Trophy} label="Won" value={(summary?.stages.won ?? (summary ? 0 : undefined))?.toLocaleString() ?? '—'} />
          </div>
          {summary?.total === 0 && !filtered ? <Nothing icon={UserCheck} title="No leads yet" text="When somebody sends a form with an email or phone number, a lead appears here by itself." action={<Link to="/content/forms" className="text-sm font-semibold text-brand-700 hover:underline">Go to forms</Link>} /> : (
            <Card className="overflow-hidden">
              <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-4">
                <div className="relative min-w-48 flex-1 sm:max-w-xs"><Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" aria-hidden /><input type="search" aria-label="Search leads" value={typed} onChange={(e) => { setTyped(e.target.value); if (page > 1) set({}); }} placeholder="Name, email, phone, company" className={`${control} w-full pl-9`} /></div>
                {!board && <select aria-label="Stage" value={get('stage')} onChange={(e) => set({ stage: e.target.value })} className={control}><option value="">All stages</option>{LEAD_STAGES.map((s) => <option key={s.id} value={s.id}>{s.label}{summary ? ` (${(summary.stages[s.id] ?? 0).toLocaleString()})` : ''}</option>)}</select>}
                <select aria-label="Owner" value={get('owner')} onChange={(e) => set({ owner: e.target.value })} className={`${control} max-w-44`}><option value="">All owners</option><option value="none">Without owner</option>{members.map((m) => <option key={m.user_id} value={m.user_id}>{m.name}</option>)}</select>
                <select aria-label="Form" value={get('form')} onChange={(e) => set({ form: e.target.value })} className={`${control} max-w-44`}><option value="">All forms</option>{forms.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select>
                <select aria-label="Order" value={get('sort')} onChange={(e) => set({ sort: e.target.value })} className={control}><option value="">Last activity</option><option value="newest">Newest</option><option value="score">Highest score</option><option value="name">Name</option></select>
                <div className="ml-auto flex items-center gap-2">
                  <Button size="sm" variant="secondary" className="h-9" onClick={() => void exportAll()} disabled={Boolean(busy)}><Download className="mr-1.5 h-4 w-4" />{busy === 'export' ? 'Preparing…' : 'Export CSV'}</Button>
                  <div role="group" aria-label="View" className="flex rounded-lg border border-slate-200 bg-slate-100 p-0.5">{([[false, List, 'List'], [true, Columns3, 'Board']] as const).map(([b, I, l]) => <button key={l} type="button" aria-pressed={board === b} aria-label={l} title={l} onClick={() => set({ view: b ? 'board' : '' })} className={`rounded-md p-1.5 ${board === b ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500 hover:text-slate-900'}`}><I className="h-4 w-4" /></button>)}</div>
                </div>
              </div>
              {problem != null && <div className="p-4"><ErrorState error={problem} /></div>}
              {picked.size > 0 && (
                <div className="flex flex-wrap items-center gap-2 border-b border-brand-100 bg-brand-50 px-4 py-2 text-sm">
                  <span className="mr-2 font-medium text-slate-900">{picked.size} chosen</span>
                  <select aria-label="Move to stage" value="" disabled={Boolean(busy)} onChange={(e) => void change([...picked], { stage: e.target.value as LeadStage })} className={control}><option value="">Move to…</option>{LEAD_STAGES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select>
                  <select aria-label="Give to" value="" disabled={Boolean(busy)} onChange={(e) => void change([...picked], { owner_id: e.target.value === 'none' ? null : e.target.value })} className={control}><option value="">Give to…</option><option value="none">Nobody</option>{members.map((m) => <option key={m.user_id} value={m.user_id}>{m.name}</option>)}</select>
                  <Button size="sm" variant="secondary" className="text-red-700" onClick={() => setDialog('delete')}><Trash2 className="mr-1.5 h-4 w-4" />Delete</Button><Button size="sm" variant="ghost" onClick={() => setPicked(new Set())}>Clear</Button>
                </div>
              )}
              {board ? <Board filter={filter} members={members} mayWrite={mayWrite} onMove={(id, stage) => change([id], { stage })} />
                : error ? <div className="p-4"><ErrorState error={error} onRetry={() => void refetch()} /></div> : isLoading ? <div className="p-4"><Loading /></div>
                : !rows.length ? <p className="px-4 py-16 text-center text-sm text-slate-600">No lead fits this search. <button type="button" className="font-semibold text-brand-700 hover:underline" onClick={() => { setTyped(''); setSearch(''); setParams({}, { replace: true }); }}>Show all</button></p> : (
                <div className={`overflow-x-auto ${isFetching ? 'opacity-70' : ''}`}>
                  <table className="w-full min-w-[900px] text-sm">
                    <thead><tr className="border-b border-slate-100 bg-slate-50 text-left text-xs text-slate-600">
                      {mayWrite && <th className="w-10 px-4 py-3"><SelectCheckbox checked={all} indeterminate={!all && picked.size > 0} onChange={() => setPicked(all ? new Set() : new Set(rows.map((r) => r.id)))} aria-label="Choose all on this page" /></th>}
                      {['Lead', 'Stage', 'Owner', 'Score', 'From', 'Last activity'].map((h) => <th key={h} className="px-4 py-3 font-semibold">{h}</th>)}</tr></thead>
                    <tbody className="divide-y divide-slate-100">{rows.map((l) => (
                      <tr key={l.id} className="hover:bg-slate-50">
                        {mayWrite && <td className="px-4 py-2.5"><SelectCheckbox checked={picked.has(l.id)} onChange={() => setPicked((p) => { const n = new Set(p); if (n.has(l.id)) n.delete(l.id); else n.add(l.id); return n; })} aria-label={`Choose ${leadName(l)}`} /></td>}
                        <td className="max-w-72 px-4 py-2.5"><Link to={`/leads/${l.id}`} state={{ list: place.search, search } satisfies LeadsPlace} title={leadName(l)} className="block truncate font-medium text-slate-900 hover:text-brand-700">{leadName(l)}</Link><span className="block truncate text-xs text-slate-600">{[l.company, l.name ? l.email ?? l.phone : l.email ? l.phone : null].filter(Boolean).join(' · ')}</span></td>
                        <td className="px-4 py-2.5"><Badge variant={stageOf(l.stage).badge}>{stageOf(l.stage).label}</Badge></td>
                        <td className="max-w-40 truncate px-4 py-2.5 text-slate-700">{owner(l.owner_id) ?? (l.owner_id ? 'Former member' : '—')}</td>
                        <td className="px-4 py-2.5 tabular-nums text-slate-900" title={l.score_parts.map((p) => `${p.label} +${p.points}`).join('\n')}>{l.score}</td>
                        <td className="max-w-48 truncate px-4 py-2.5 text-slate-600">{l.form_name ?? (l.source === 'manual' ? 'Added by hand' : 'Deleted form')}</td>
                        <td className="whitespace-nowrap px-4 py-2.5 text-slate-600">{ago(l.last_activity_at)}</td>
                      </tr>))}</tbody>
                  </table>
                  <Pager page={page} size={SIZE} total={data!.total} onPage={(p) => set({ page: String(p) })} />
                </div>
              )}
            </Card>
          )}
        </>
      )}
      {dialog === 'new' && <NewLead onClose={() => setDialog(null)} tenantId={tenantId} environment={environment} />}
      {lost && <LostDialog count={lost.length} busy={Boolean(busy)} onClose={() => setLost(null)} onSave={(r) => void change(lost, { stage: 'lost', lost_reason: r })} />}
      {dialog === 'delete' && <Confirm title={picked.size === 1 ? 'Delete this lead?' : `Delete ${picked.size} leads?`} text="Notes and history of these leads are deleted for good. Customers and form responses stay." action="Delete for good" busy={busy === 'delete'} onClose={() => setDialog(null)}
        onConfirm={async () => { setBusy('delete'); try { await deleteLeads([...picked]); setPicked(new Set()); } catch (e) { setProblem(e); } setBusy(''); setDialog(null); void client.invalidateQueries({ queryKey: ['leads'] }); void client.invalidateQueries({ queryKey: ['lead-summary'] }); }} />}
    </div>
  );
}

function Board({ filter, members, mayWrite, onMove }: { filter: LeadFilter; members: Member[]; mayWrite: boolean; onMove: (id: string, stage: LeadStage) => Promise<void> }) {
  const [drag, setDrag] = useState<Lead | null>(null);
  return (
    <div className="flex gap-3 overflow-x-auto bg-slate-50 p-4">
      {LEAD_STAGES.map((s) => <Column key={s.id} stage={s.id} filter={filter} members={members} mayWrite={mayWrite} drag={drag} setDrag={setDrag} onMove={onMove} />)}
    </div>
  );
}

function Column({ stage, filter, members, mayWrite, drag, setDrag, onMove }: { stage: LeadStage; filter: LeadFilter; members: Member[]; mayWrite: boolean; drag: Lead | null; setDrag: (l: Lead | null) => void; onMove: (id: string, stage: LeadStage) => Promise<void> }) {
  const place = useLocation(), { tenantId, environment } = useAuth(), [more, setMore] = useState(1), [over, setOver] = useState(false), s = stageOf(stage);
  const { data, error, isLoading, refetch } = useQuery({ queryKey: ['leads', tenantId, environment, 'board', { ...filter, stage }, more], queryFn: () => fetchLeads(tenantId, environment, { ...filter, stage }, COLUMN * more, 0), placeholderData: keepPreviousData, retry: 1 });
  return (
    <section aria-label={`${s.label}, ${data?.total ?? 0} ${data?.total === 1 ? 'lead' : 'leads'}`} onDragOver={(e) => { if (drag && drag.stage !== stage) { e.preventDefault(); setOver(true); } }} onDragLeave={() => setOver(false)} onDrop={() => { setOver(false); if (drag && drag.stage !== stage) void onMove(drag.id, stage); setDrag(null); }}
      className={`flex max-h-[70vh] w-64 shrink-0 flex-col rounded-xl border bg-white ${over ? 'border-brand-500 ring-2 ring-brand-200' : 'border-slate-200'}`}>
      <h2 className="flex items-center gap-2 border-b border-slate-100 px-3 py-2.5 text-sm font-semibold text-slate-900"><span aria-hidden className={`h-2 w-2 rounded-full ${s.dot}`} />{s.label}<span className="ml-auto font-normal tabular-nums text-slate-600">{data ? data.total.toLocaleString() : ''}</span></h2>
      <div className="min-h-24 flex-1 space-y-2 overflow-y-auto p-2">
        {error ? <ErrorState error={error} onRetry={() => void refetch()} /> : isLoading ? <Loading rows={2} /> : data!.rows.map((l) => (
          <article key={l.id} draggable={mayWrite} onDragStart={() => setDrag(l)} onDragEnd={() => setDrag(null)} className={`rounded-lg border border-slate-200 bg-white p-2.5 hover:border-slate-300 ${mayWrite ? 'cursor-grab' : ''} ${drag?.id === l.id ? 'opacity-40' : ''}`}>
            <Link to={`/leads/${l.id}`} state={{ list: place.search, search: filter.search } satisfies LeadsPlace} draggable={false} className="block truncate text-sm font-medium text-slate-900 hover:text-brand-700" title={leadName(l)}>{leadName(l)}</Link>
            <p className="truncate text-xs text-slate-600">{l.company ?? l.email ?? l.phone}</p>
            <p className="mt-1.5 flex justify-between gap-2 text-xs text-slate-600"><span className="truncate">{members.find((m) => m.user_id === l.owner_id)?.name ?? 'No owner'}</span><span className="shrink-0">Score {l.score}</span></p>
            {mayWrite && <select aria-label={`Move ${leadName(l)}`} value={stage} onChange={(e) => void onMove(l.id, e.target.value as LeadStage)} className="mt-2 w-full rounded border border-slate-200 bg-white px-1.5 py-1 text-xs text-slate-700">{LEAD_STAGES.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</select>}
          </article>
        ))}
        {data && !data.rows.length && <p className="py-6 text-center text-xs text-slate-500">Nobody here</p>}
        {data && data.total > data.rows.length && <Button size="sm" variant="ghost" className="w-full" onClick={() => setMore((m) => m + 1)}>Show more</Button>}
      </div>
    </section>
  );
}

function NewLead({ onClose, tenantId, environment }: { onClose: () => void; tenantId: string; environment: string }) {
  const [v, setV] = useState({ name: '', email: '', phone: '', company: '' }), [busy, setBusy] = useState(false), [problem, setProblem] = useState<unknown>(null), go = useNavigate(), client = useQueryClient();
  const save = async () => { setBusy(true); setProblem(null); try { const id = await createLead(tenantId, environment, v); void client.invalidateQueries({ queryKey: ['leads'] }); void client.invalidateQueries({ queryKey: ['lead-summary'] }); go(`/leads/${id}`); } catch (e) { setProblem(e); setBusy(false); } };
  return (
    <Dialog title="Add a lead" description="You become the owner. Adding somebody here is not a permission to send marketing." onClose={onClose} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={busy || !(v.name.trim() || v.email.trim() || v.phone.trim())} onClick={() => void save()}>{busy ? 'Saving…' : 'Add lead'}</Button></>}>
      <form className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        {([['name', 'Name', 'text'], ['company', 'Company', 'text'], ['email', 'Email', 'email'], ['phone', 'Phone', 'tel']] as const).map(([k, l, t]) => <Field key={k} label={l}>{(id) => <input id={id} type={t} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} className={inputClass} />}</Field>)}
        <button type="submit" hidden />
      </form>
      {problem != null && <div className="mt-4"><ErrorState error={problem} /></div>}
    </Dialog>
  );
}
