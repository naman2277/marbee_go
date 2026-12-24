import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, ClipboardList, Lock, Mail, MessageSquare, Pencil, Phone, Star, Trash2, UserCheck, UserPlus, Workflow } from 'lucide-react';
import { Button, Card, EmptyState } from '@/components/ui';
import { Confirm, Dialog, ErrorState, Field, inputClass, Loading } from '@/components/loyalty/kit';
import { ResponseAnswers, ResponseSource, answerText, isLocked } from '@/components/forms/ResponseAnswers';
import { when } from '@/components/forms/FormSubmissionsPanel';
import { usePermission } from '@/hooks/usePermission';
import { decryptSubmissionData, type MarbeeForm } from '@/lib/forms';
import { addLeadNote, applyLeadDetail, deleteLeads, fetchLead, fetchLeadMembers, LEAD_STAGES, leadName, stageOf, updateLeads, type LeadActivity, type LeadAnswers, type LeadDetail, type LeadPatch, type LeadStage } from '@/lib/leads';
import { setBreadcrumbOverride } from '@/lib/breadcrumb-override';
import { LostDialog, type LeadsPlace } from './LeadsPage';

const ICON = { created: UserPlus, response: ClipboardList, stage: Workflow, owner: UserCheck, note: MessageSquare, profile: Pencil };
const words = (f: string) => ({ first_name: 'First name', last_name: 'Last name', mobile: 'Phone', email: 'Email' })[f] ?? f.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

function story(a: LeadActivity): string {
  const d = a.detail as Record<string, string | boolean | undefined>;
  if (a.kind === 'created') return d.form ? `Lead created from “${d.form}”` : 'Lead added by hand';
  if (a.kind === 'response') return `Sent the form${d.form ? ` “${d.form}”` : ''}${Array.isArray(a.detail.held) ? `. Agreed to ${a.detail.held.join(', ')}, but this was not switched on: the person unsubscribed before, or typed another address than the customer has` : ''}`;
  if (a.kind === 'stage') return `Moved from ${stageOf(String(d.from)).label} to ${stageOf(String(d.to)).label}`;
  if (a.kind === 'owner') return d.to ? `Owner is now ${d.to}` : 'Has no owner now';
  if (a.kind === 'profile') return d.field ? (d.used ? `Took over “${words(String(d.field))}” into the customer profile` : `Kept the old “${words(String(d.field))}”`) : 'Profile';
  return 'Note';
}

export function LeadDetailPage() {
  const from = useLocation().state as LeadsPlace | null, list = `/leads${from?.list ?? ''}`, back = { search: from?.search };
  const { id = '' } = useParams(), client = useQueryClient(), go = useNavigate(), mayWrite = usePermission('customers.write');
  const [note, setNote] = useState(''), [busy, setBusy] = useState(''), [problem, setProblem] = useState<unknown>(null), [dialog, setDialog] = useState<'edit' | 'delete' | 'lost' | null>(null);
  const { data: lead, error, isLoading, refetch } = useQuery({ queryKey: ['lead', id], queryFn: () => fetchLead(id), enabled: Boolean(id), retry: 1 });
  const { data: members = [] } = useQuery({ queryKey: ['lead-members', lead?.tenant_id], queryFn: () => fetchLeadMembers(lead!.tenant_id), enabled: Boolean(lead) });
  const title = lead ? leadName(lead) : '';
  useEffect(() => { if (title) setBreadcrumbOverride({ path: `/leads/${id}`, crumbs: [{ label: 'Customer' }, { label: 'Leads', path: list }, { label: title }] }); return () => setBreadcrumbOverride(null); }, [id, title, list]);
  const run = async (name: string, job: () => Promise<unknown>) => {
    setBusy(name); setProblem(null);
    try { await job(); setDialog(null); void client.invalidateQueries({ queryKey: ['leads'] }); void client.invalidateQueries({ queryKey: ['lead-summary'] }); await refetch(); return true; } catch (e) { setProblem(e); return false; } finally { setBusy(''); }
  };
  if (isLoading) return <Loading />;
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (!lead) return <EmptyState title="Lead not found" description="It was deleted, or you do not have the permission to see it." action={<Link to={list} state={back} className="text-sm font-semibold text-brand-700 hover:underline">Back to leads</Link>} />;
  const save = (patch: LeadPatch) => run('save', () => updateLeads([lead.id], patch)), stage = (s: LeadStage) => (s === 'lost' ? setDialog('lost') : void save({ stage: s }));
  const suggestions = Object.entries(lead.suggestions ?? {}), known = LEAD_STAGES.findIndex((s) => s.id === lead.stage);

  return (
    <div className="space-y-5">
      <Link to={list} state={back} className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"><ArrowLeft className="h-4 w-4" aria-hidden />Leads</Link>
      <div className="flex flex-wrap items-start gap-4">
        <div className="min-w-0 flex-1"><h1 className="break-words text-2xl font-bold text-slate-900">{leadName(lead)}</h1><p className="mt-1 text-sm text-slate-600">{[lead.company, lead.form_name ? `from “${lead.form_name}”` : lead.source === 'manual' ? 'added by hand' : null, `since ${when(lead.created_at)}`].filter(Boolean).join(' · ')}</p></div>
        {mayWrite && <div className="flex gap-2"><Button variant="secondary" onClick={() => setDialog('edit')}><Pencil className="mr-1.5 h-4 w-4" />Edit</Button><Button variant="ghost" className="text-red-700" onClick={() => setDialog('delete')} aria-label="Delete lead"><Trash2 className="h-4 w-4" /></Button></div>}
      </div>
      <div role="group" aria-label="Stage" className="grid grid-cols-3 gap-1.5 sm:grid-cols-6">
        {LEAD_STAGES.map((s, i) => <button key={s.id} type="button" disabled={!mayWrite || Boolean(busy)} aria-pressed={lead.stage === s.id} onClick={() => lead.stage !== s.id && stage(s.id)} className={`flex min-h-10 items-center justify-center gap-2 rounded-lg border px-2 text-sm font-medium disabled:cursor-default ${lead.stage === s.id ? 'border-brand-600 bg-brand-600 text-white' : i < known && known < 4 ? 'border-brand-200 bg-brand-50 text-brand-800' : 'border-slate-200 bg-white text-slate-700 enabled:hover:border-slate-400'}`}>{s.label}</button>)}
      </div>
      {lead.stage === 'lost' && lead.lost_reason && <p className="text-sm text-slate-700"><b>Lost because:</b> {lead.lost_reason}</p>}
      {problem != null && !dialog && <ErrorState error={problem} />}

      <div className="grid gap-5 lg:grid-cols-[1fr_320px]">
        <div className="min-w-0 space-y-5">
          {suggestions.length > 0 && (
            <Card className="border-amber-200 bg-amber-50/50 p-5">
              <h2 className="text-base font-semibold text-slate-900">Different from the customer profile</h2><p className="mt-1 text-sm text-slate-700">The form had other details than your customer profile. Nobody has checked who filled it in, so nothing was changed. Take over only what you trust.</p>
              <ul className="mt-3 divide-y divide-amber-200/60">{suggestions.map(([f, v]) => (
                <li key={f} className="flex flex-wrap items-center gap-3 py-2.5 text-sm"><div className="min-w-0 flex-1"><p className="text-xs text-slate-600">{words(f)}</p><p className="break-words"><span className="text-slate-500 line-through">{answerText(lead.customer?.[f]) || 'empty'}</span> <span className="font-medium text-slate-900">{answerText(v)}</span></p></div>
                  {mayWrite && <><Button size="sm" variant="secondary" disabled={Boolean(busy)} onClick={() => void run('save', () => applyLeadDetail(lead.id, f, true))}>Take over</Button><Button size="sm" variant="ghost" disabled={Boolean(busy)} onClick={() => void run('save', () => applyLeadDetail(lead.id, f, false))}>Ignore</Button></>}</li>))}</ul>
            </Card>
          )}
          {lead.answers.map((a, i) => <Answers key={a.id} answers={a} lead={lead} open={i === 0} />)}
          <Card className="p-5">
            <h2 className="text-base font-semibold text-slate-900">History</h2>
            {mayWrite && <form className="mt-3" onSubmit={async (e) => { e.preventDefault(); if (note.trim() && await run('note', () => addLeadNote(lead.id, note))) setNote(''); }}>
              <textarea aria-label="Note" rows={2} maxLength={5000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add a note: call, result, next step" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20" />
              <Button type="submit" size="sm" className="mt-1.5" disabled={!note.trim() || Boolean(busy)}>{busy === 'note' ? 'Saving…' : 'Save note'}</Button></form>}
            <ol className="mt-5 space-y-4">{lead.activities.map((a) => { const I = ICON[a.kind] ?? MessageSquare; return (
              <li key={a.id} className="flex gap-3 text-sm"><I className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" aria-hidden /><div className="min-w-0"><p className={a.kind === 'note' ? 'whitespace-pre-wrap break-words text-slate-900' : 'text-slate-800'}>{a.kind === 'note' ? a.body : story(a)}{a.kind === 'stage' && a.body ? `: ${a.body}` : ''}</p><p className="text-xs text-slate-500">{[a.actor_name, when(a.created_at)].filter(Boolean).join(' · ')}</p></div></li>); })}</ol>
          </Card>
        </div>
        <aside className="space-y-5">
          <Card className="space-y-3 p-5 text-sm">
            <h2 className="text-base font-semibold text-slate-900">Contact</h2>
            {lead.email && <a href={`mailto:${lead.email}`} className="flex items-center gap-2 break-all text-brand-700 hover:underline"><Mail className="h-4 w-4 shrink-0" aria-hidden />{lead.email}</a>}
            {lead.phone && <a href={`tel:${lead.phone.replace(/[^\d+]/g, '')}`} className="flex items-center gap-2 text-brand-700 hover:underline"><Phone className="h-4 w-4 shrink-0" aria-hidden />{lead.phone}</a>}
            {!lead.email && !lead.phone && <p className="text-slate-600">No email or phone number.</p>}
            <p className={lead.marketing_ok ? 'text-emerald-800' : 'text-slate-600'}>{lead.marketing_ok ? 'Agreed to marketing in a form.' : 'No permission for marketing messages from a form.'}</p>
            {lead.customer ? <Link to={`/customers/${lead.customer.id}`} className="block font-semibold text-brand-700 hover:underline">Open customer profile</Link> : <p className="text-slate-600">Not linked to a customer.</p>}
          </Card>
          <Card className="p-5"><Field label="Owner">{(fid) => <select id={fid} disabled={!mayWrite || Boolean(busy)} value={lead.owner_id ?? ''} onChange={(e) => void save({ owner_id: e.target.value || null })} className={inputClass}><option value="">Nobody</option>{lead.owner_id && !members.some((m) => m.user_id === lead.owner_id) && <option value={lead.owner_id}>Former member</option>}{members.map((m) => <option key={m.user_id} value={m.user_id}>{m.name}</option>)}</select>}</Field></Card>
          <Card className="p-5 text-sm"><h2 className="flex items-center gap-2 text-base font-semibold text-slate-900"><Star className="h-4 w-4 text-amber-500" aria-hidden />Score {lead.score}<span className="text-sm font-normal text-slate-600">of 100</span></h2>
            <ul className="mt-2 space-y-1">{lead.score_parts.map((p) => <li key={p.label} className="flex justify-between gap-3 text-slate-700"><span>{p.label}</span><span className="tabular-nums">+{p.points}</span></li>)}</ul><p className="mt-3 text-xs text-slate-500">Fixed points for facts we know. Not a prediction.</p></Card>
        </aside>
      </div>
      {dialog === 'edit' && <EditLead lead={lead} busy={Boolean(busy)} problem={problem} onClose={() => { setDialog(null); setProblem(null); }} onSave={(p) => void save(p)} />}
      {dialog === 'lost' && <LostDialog count={1} busy={Boolean(busy)} onClose={() => setDialog(null)} onSave={(r) => void save({ stage: 'lost', lost_reason: r })} />}
      {dialog === 'delete' && <Confirm title="Delete this lead?" text="Its notes and history are deleted for good. The customer and the form responses stay." action="Delete for good" busy={Boolean(busy)} error={problem} onClose={() => { setDialog(null); setProblem(null); }}
        onConfirm={async () => { setBusy('delete'); try { await deleteLeads([lead.id]); void client.invalidateQueries({ queryKey: ['leads'] }); void client.invalidateQueries({ queryKey: ['lead-summary'] }); go(list, { state: back }); } catch (e) { setProblem(e); setBusy(''); } }} />}
    </div>
  );
}

function Answers({ answers: a, lead, open }: { answers: LeadAnswers; lead: LeadDetail; open: boolean }) {
  const [data, setData] = useState(a.data), [state, setState] = useState(''), locked = Object.values(data).some(isLocked);
  const unlock = async () => { setState('Opening…'); try { const d = await decryptSubmissionData({ settings: { encryption: a.encryption ?? undefined } } as MarbeeForm, lead.tenant_id, lead.environment, data); setData(d); setState(Object.values(d).some(isLocked) ? 'The answers could not be opened.' : ''); } catch (e) { setState((e as Error).message || 'The answers could not be opened.'); } };
  return (
    <details open={open} className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
      <summary className="cursor-pointer text-base font-semibold text-slate-900">Answers in “{a.form_name}” <span className="text-sm font-normal text-slate-600">{when(a.at)}</span></summary>
      <div className="mt-3">
        {locked && <p className="mb-2 flex flex-wrap items-center gap-2 text-sm text-slate-700"><Lock className="h-4 w-4" aria-hidden />Some answers are encrypted. <button type="button" className="font-semibold text-brand-700 hover:underline" onClick={() => void unlock()}>Show them</button></p>}
        {state && <p role="status" className="mb-2 text-sm text-slate-700">{state}</p>}
        <ResponseAnswers fields={a.fields ?? []} data={data} files={a.files} consents={a.consents} />
        <h3 className="mb-1.5 mt-4 text-sm font-semibold text-slate-900">Where it came from</h3><ResponseSource meta={a.meta} />
      </div>
    </details>
  );
}

function EditLead({ lead, onClose, onSave, busy, problem }: { lead: LeadDetail; onClose: () => void; onSave: (p: LeadPatch) => void; busy: boolean; problem: unknown }) {
  const [v, setV] = useState({ name: lead.name ?? '', company: lead.company ?? '', email: lead.email ?? '', phone: lead.phone ?? '' });
  return (
    <Dialog title="Edit lead" description="Changes the lead only, not the customer profile." onClose={onClose} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={busy} onClick={() => onSave(v)}>{busy ? 'Saving…' : 'Save'}</Button></>}>
      <div className="grid gap-4 sm:grid-cols-2">{([['name', 'Name', 'text'], ['company', 'Company', 'text'], ['email', 'Email', 'email'], ['phone', 'Phone', 'tel']] as const).map(([k, l, t]) => <Field key={k} label={l}>{(id) => <input id={id} type={t} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} className={inputClass} />}</Field>)}</div>
      {problem != null && <div className="mt-4"><ErrorState error={problem} /></div>}
    </Dialog>
  );
}
