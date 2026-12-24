import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Download, Inbox, Paperclip, Search, Trash2 } from 'lucide-react';
import { Button, Card } from '@/components/ui';
import { SelectCheckbox } from '@/components/bulk/SelectCheckbox';
import { Confirm, Dialog, ErrorState, Loading, Nothing, Pager } from '@/components/loyalty/kit';
import { usePermission } from '@/hooks/usePermission';
import { decryptSubmissionData, deleteFormResponses, fetchFormResponses, NON_INPUT_FIELD_TYPES, type FormField, type FormSubmission, type MarbeeForm } from '@/lib/forms';
import { allPages, toCsv } from '@/lib/safe-csv';
import { downloadTextFile } from '@/lib/schema-export';
import { answerText, isLocked, ResponseAnswers, ResponseSource } from './ResponseAnswers';

type Props = { form?: MarbeeForm; formId?: string; fields?: FormField[] };
const SIZE = 25;
export const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const input = 'h-9 rounded-lg border border-slate-300 bg-white px-3 text-sm focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20';
const dayStart = (d: string, plus = 0) => { if (!d) return undefined; const x = new Date(`${d}T00:00:00`); x.setDate(x.getDate() + plus); return x.toISOString(); };
const STEP: Record<string, string> = { customer: 'Customer profile', consent: 'Consents', audience: 'Audiences', own_table: 'Your own table', lead: 'Lead', event: 'Event for journeys', notice: 'Notice to the team' };

export function FormSubmissionsPanel({ form, formId: propId, fields: propFields }: Props) {
  const formId = form?.id ?? propId ?? '', fields = (form?.fields ?? propFields ?? []).filter((f) => !NON_INPUT_FIELD_TYPES.includes(f.field_type));
  const [typed, setTyped] = useState(''), [search, setSearch] = useState(''), [from, setFrom] = useState(''), [to, setTo] = useState(''), [page, setPage] = useState(1);
  const [open, setOpen] = useState<FormSubmission | null>(null), [picked, setPicked] = useState<Set<string>>(new Set()), [ask, setAsk] = useState<string[] | null>(null), [busy, setBusy] = useState(''), [problem, setProblem] = useState<unknown>(null);
  const client = useQueryClient(), mayWrite = usePermission('customers.write'), demo = !form?.tenant_id || form.tenant_id === 'demo';
  useEffect(() => { const t = setTimeout(() => { setSearch(typed); setPage(1); setPicked(new Set()); }, 350); return () => clearTimeout(t); }, [typed]);

  const range = { from: dayStart(from), to: dayStart(to, 1) }, filtered = Boolean(search || from || to);
  const { data, error, isLoading, isFetching, refetch } = useQuery({ queryKey: ['form-responses', formId, search, from, to, page], queryFn: () => fetchFormResponses(formId, { search, ...range, limit: SIZE, offset: (page - 1) * SIZE }), enabled: Boolean(formId) && !demo, placeholderData: keepPreviousData, retry: 1 });
  const rows = data?.rows ?? [], columns = fields.filter((f) => f.field_type !== 'consent').slice(0, 5);

  const exportAll = async () => {
    setBusy('Preparing…'); setProblem(null);
    try {
      const all = await allPages((limit, offset) => fetchFormResponses(formId, { search, ...range, limit, offset }), (n, total) => setBusy(`${n.toLocaleString()} of ${total.toLocaleString()}…`));
      const keys = [...fields.map((f) => f.name), ...new Set(all.flatMap((s) => Object.keys(s.data ?? {})).filter((k) => !fields.some((f) => f.name === k)))];
      downloadTextFile(toCsv([['Response', 'Received', ...keys, 'Consents', 'Campaign source', 'Campaign'], ...all.map((s) => [s.id, s.created_at, ...keys.map((k) => (isLocked(s.data[k]) ? '(encrypted)' : answerText(s.data[k]))), (s.consents ?? []).filter((c) => c.given).map((c) => c.text).join(' | '), s.meta?.utm_source ?? '', s.meta?.utm_campaign ?? ''])]), `responses-${form?.slug ?? formId}.csv`, 'text/csv;charset=utf-8');
    } catch (e) { setProblem(e); } finally { setBusy(''); }
  };
  const remove = async (ids: string[]) => {
    setBusy('Deleting…'); setProblem(null);
    const r = await deleteFormResponses(formId, ids);
    setBusy(''); setAsk(null);
    if (r.error) { setProblem({ message: r.error }); return; }
    setPicked(new Set()); setOpen(null); if (ids.length >= rows.length && page > 1) setPage(page - 1);
    void client.invalidateQueries({ queryKey: ['form-responses', formId] }); void client.invalidateQueries({ queryKey: ['form-stats'] });
  };
  const all = rows.length > 0 && rows.every((r) => picked.has(r.id)), toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  if (demo) return <Nothing icon={Inbox} title="No responses here" text="This is a test page without a database." />;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className="min-w-52 flex-1"><span className="mb-1 block text-xs font-medium text-slate-600">Search in answers</span><span className="relative block"><Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" aria-hidden /><input type="search" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Name, email, any answer" className={`${input} w-full pl-9`} /></span></label>
        <label><span className="mb-1 block text-xs font-medium text-slate-600">From</span><input type="date" value={from} max={to || undefined} onChange={(e) => { setFrom(e.target.value); setPage(1); }} className={input} /></label>
        <label><span className="mb-1 block text-xs font-medium text-slate-600">To</span><input type="date" value={to} min={from || undefined} onChange={(e) => { setTo(e.target.value); setPage(1); }} className={input} /></label>
        <Button variant="secondary" size="sm" className="h-9" onClick={() => void exportAll()} disabled={!data?.total || Boolean(busy)}><Download className="mr-1.5 h-4 w-4" />{busy || 'Export CSV'}</Button>
      </div>
      {problem != null && <ErrorState error={problem} />}
      {error ? <ErrorState error={error} onRetry={() => void refetch()} /> : isLoading ? <Loading /> : !rows.length ? (
        <Nothing icon={Inbox} title={filtered ? 'Nothing found' : 'No responses yet'} text={filtered ? 'Try another word or a longer time. Encrypted answers cannot be searched.' : form?.status === 'published' ? 'Responses appear here as soon as somebody sends the form. Share the link to get started.' : 'Publish the form and share its link to get the first response.'} />
      ) : (
        <Card className={`overflow-hidden ${isFetching ? 'opacity-70' : ''}`}>
          <div className="flex min-h-11 flex-wrap items-center gap-3 border-b border-slate-100 px-4 py-2 text-sm text-slate-600">
            {picked.size ? <><span className="font-medium text-slate-900">{picked.size} chosen</span><Button size="sm" variant="secondary" className="text-red-700" onClick={() => setAsk([...picked])}><Trash2 className="mr-1.5 h-4 w-4" />Delete</Button><Button size="sm" variant="ghost" onClick={() => setPicked(new Set())}>Clear</Button></> : <span>{data!.total.toLocaleString()} response{data!.total === 1 ? '' : 's'}</span>}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead><tr className="border-b border-slate-100 bg-slate-50 text-left text-xs text-slate-600">
                {mayWrite && <th className="w-10 px-4 py-3"><SelectCheckbox checked={all} indeterminate={!all && picked.size > 0} onChange={() => setPicked(all ? new Set() : new Set(rows.map((r) => r.id)))} aria-label="Choose all on this page" /></th>}
                <th className="whitespace-nowrap px-4 py-3 font-semibold">Received</th>{columns.map((c) => <th key={c.id} className="max-w-[200px] truncate px-4 py-3 font-semibold" title={c.label}>{c.label || c.name}</th>)}<th className="px-4 py-3"><span className="sr-only">Open</span></th>
              </tr></thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50">
                    {mayWrite && <td className="px-4 py-2.5"><SelectCheckbox checked={picked.has(s.id)} onChange={() => toggle(s.id)} aria-label={`Choose the response of ${when(s.created_at)}`} /></td>}
                    <td className="whitespace-nowrap px-4 py-2.5 text-slate-600">{when(s.created_at)}</td>
                    {columns.map((c) => { const n = s.files?.filter((f) => f.field === c.name).length; return <td key={c.id} className="max-w-[200px] truncate px-4 py-2.5 text-slate-900" title={isLocked(s.data[c.name]) ? undefined : answerText(s.data[c.name])}>{n ? <span className="inline-flex items-center gap-1"><Paperclip className="h-3.5 w-3.5" aria-hidden />{n} file{n === 1 ? '' : 's'}</span> : isLocked(s.data[c.name]) ? <span className="text-slate-500">Encrypted</span> : answerText(s.data[c.name]) || '—'}</td>; })}
                    <td className="px-4 py-2.5 text-right"><button type="button" onClick={() => setOpen(s)} className="rounded px-2 py-1 font-medium text-brand-700 hover:bg-brand-50">Open</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager page={page} size={SIZE} total={data!.total} onPage={(p) => { setPage(p); setPicked(new Set()); }} />
        </Card>
      )}
      {open && <ResponseDialog response={open} form={form} fields={form?.fields ?? propFields ?? []} onClose={() => setOpen(null)} onDelete={mayWrite ? () => setAsk([open.id]) : undefined} />}
      {ask && <Confirm title={ask.length === 1 ? 'Delete this response?' : `Delete ${ask.length} responses?`} text="The answers, uploaded files and the “form submitted” events on the customers are deleted for good. Audiences built on these events change too. Leads, customers and the record of consents stay." action="Delete for good" busy={Boolean(busy)} onClose={() => setAsk(null)} onConfirm={() => void remove(ask)} />}
    </div>
  );
}

function ResponseDialog({ response: r, form, fields, onClose, onDelete }: { response: FormSubmission; form?: MarbeeForm; fields: FormField[]; onClose: () => void; onDelete?: () => void }) {
  const [data, setData] = useState(r.data ?? {}), [state, setState] = useState('');
  const locked = Object.values(data).some(isLocked), failed = Object.entries((r.steps?.failed ?? {}) as Record<string, string>);
  const unlock = async () => {
    setState('busy');
    try { const d = await decryptSubmissionData(form!, form!.tenant_id, form!.environment, data); setData(d); setState(Object.values(d).some(isLocked) ? 'The answers could not be opened. The key may be missing, or you may not have the permission.' : ''); } catch (e) { setState((e as Error).message || 'The answers could not be opened.'); }
  };
  return (
    <Dialog title="Response" description={`${when(r.created_at)}${r.form_version ? ` · form version ${r.form_version}` : ''}`} wide onClose={onClose}
      footer={<>{onDelete && <Button variant="ghost" className="mr-auto text-red-700" onClick={onDelete}><Trash2 className="mr-1.5 h-4 w-4" />Delete</Button>}{r.customer_id && <Link to={`/customers/${r.customer_id}`} className="inline-flex items-center rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">Open customer</Link>}<Button onClick={onClose}>Close</Button></>}>
      {locked && form && <div className="mb-3 flex flex-wrap items-center gap-3 rounded-lg bg-slate-100 p-3 text-sm text-slate-700"><span className="flex-1">Some answers are encrypted.</span><Button size="sm" variant="secondary" disabled={state === 'busy'} onClick={() => void unlock()}>{state === 'busy' ? 'Opening…' : 'Show them'}</Button></div>}
      {state && state !== 'busy' && <p role="alert" className="mb-3 text-sm text-red-700">{state}</p>}
      <ResponseAnswers fields={fields} data={data} files={r.files} consents={r.consents} />
      <h3 className="mb-2 mt-5 text-sm font-semibold text-slate-900">Where it came from</h3><ResponseSource meta={r.meta} />
      {failed.length > 0 && <div className="mt-5 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"><p className="font-semibold">Not everything is done yet</p><p className="mt-0.5">The response is safe. Marbee tries these steps again up to five times:</p><ul className="mt-1 list-disc pl-5">{failed.map(([k, v]) => <li key={k}>{STEP[k] ?? k}: {v}</li>)}</ul></div>}
    </Dialog>
  );
}
