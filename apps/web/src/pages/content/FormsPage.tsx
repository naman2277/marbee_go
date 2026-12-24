import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Check, Copy, FileInput, Inbox, LayoutGrid, List, Plus, Radio, Search, Trash2 } from 'lucide-react';
import { Badge, Button, Card, PageHeader } from '@/components/ui';
import { Confirm, ErrorState, Kpi, Loading, Nothing, Pager } from '@/components/loyalty/kit';
import { BulkActionBar } from '@/components/bulk/BulkActionBar';
import { BulkDeleteDialog } from '@/components/bulk/BulkDeleteDialog';
import { SelectCheckbox } from '@/components/bulk/SelectCheckbox';
import { CreateFormWizard } from '@/components/forms/CreateFormWizard';
import { useListBulkDelete } from '@/hooks/useListBulkDelete';
import { useModuleDeleteAccess } from '@/hooks/useModuleDeleteAccess';
import { usePermission } from '@/hooks/usePermission';
import { useAuth } from '@/contexts/AuthContext';
import { deleteForm, fetchForms, fetchFormStats, getFormPublicUrl, NON_INPUT_FIELD_TYPES, type MarbeeForm } from '@/lib/forms';
import { sameName } from '@/lib/form-draft';
import { formatSchemaDate } from '@/lib/schema-stats';
import { copyText } from '@/lib/schema-export';

const SIZE = 24, input = 'h-9 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-800 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20';
const target = (f: MarbeeForm) => f.schema_mapping.storage_target ?? 'customer';
const questions = (f: MarbeeForm) => f.fields.filter((x) => !NON_INPUT_FIELD_TYPES.includes(x.field_type)).length;
const iconButton = 'rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500';

function StatusBadge({ form }: { form: MarbeeForm }) {
  if (form.status !== 'published') return <Badge variant="warning">Draft</Badge>;
  const s = form.settings, closed = s.accepting_responses === false || (s.closes_at && Date.parse(s.closes_at) < Date.now());
  return closed ? <Badge variant="neutral">Closed</Badge> : <Badge variant="success">Live v{s.live_version || 1}</Badge>;
}

export function FormsPage() {
  const { tenantId, environment } = useAuth(), canEdit = usePermission('content.manage'), mayCount = usePermission('customers.read');
  const { canDelete } = useModuleDeleteAccess('content.forms');
  const [create, setCreate] = useState(false), [search, setSearch] = useState(''), [status, setStatus] = useState('all'), [store, setStore] = useState('all'), [page, setPage] = useState(1);
  const [view, setView] = useState<'grid' | 'table'>('grid'), [one, setOne] = useState<MarbeeForm | null>(null), [busy, setBusy] = useState(false), [problem, setProblem] = useState<unknown>(null), [copied, setCopied] = useState('');
  const { data: forms, error, isLoading, refetch } = useQuery({ queryKey: ['forms', tenantId, environment], queryFn: () => fetchForms(tenantId, environment), enabled: Boolean(tenantId) });
  const { data: stats } = useQuery({ queryKey: ['form-stats', tenantId, environment], queryFn: () => fetchFormStats(tenantId, environment), enabled: Boolean(tenantId) && mayCount, retry: false });

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (forms ?? []).filter((f) => (status === 'all' || f.status === status) && (store === 'all' || target(f) === store) && (!q || [f.name, f.slug, f.settings.description ?? ''].some((x) => x.toLowerCase().includes(q))));
  }, [forms, search, status, store]);
  const at = Math.min(page, Math.max(1, Math.ceil(filtered.length / SIZE))), shown = filtered.slice((at - 1) * SIZE, at * SIZE);
  const items = useMemo(() => filtered.map((f) => ({ id: f.id, label: f.name })), [filtered]);
  const bulk = useListBulkDelete({ module: 'content.forms', items, deleteFn: deleteForm, onComplete: () => refetch() });
  const total = stats ? [...stats.values()].reduce((n, s) => n + Number(s.responses), 0) : null, week = stats ? [...stats.values()].reduce((n, s) => n + Number(s.last_7_days), 0) : null;
  const count = (id: string) => (stats ? Number(stats.get(id)?.responses ?? 0).toLocaleString() : '—');

  // Forms made before names had to differ: the end of the address tells them apart.
  const twin = (f: MarbeeForm) => forms?.some((x) => x.id !== f.id && sameName(x.name, f.name)) && <span className="block text-xs font-normal text-slate-600">Address ends in {f.id.slice(-6)}</span>;

  const copy = async (f: MarbeeForm) => { await copyText(getFormPublicUrl(f.id, tenantId, environment)); setCopied(f.id); setTimeout(() => setCopied(''), 2000); };
  const actions = (f: MarbeeForm) => (
    <span className="inline-flex items-center gap-0.5">
      {f.status === 'published' && <button type="button" title="Copy link" aria-label={`Copy the link of ${f.name}`} onClick={() => void copy(f)} className={iconButton}>{copied === f.id ? <Check className="h-4 w-4 text-emerald-600" /> : <Copy className="h-4 w-4" />}</button>}
      {mayCount && <Link to={`/content/forms/${f.id}?tab=responses`} title="Responses" aria-label={`Responses of ${f.name}`} className={iconButton}><Inbox className="h-4 w-4" /></Link>}
      {canDelete && <button type="button" title="Delete" aria-label={`Delete ${f.name}`} onClick={() => setOne(f)} className={`${iconButton} hover:text-red-700`}><Trash2 className="h-4 w-4" /></button>}
    </span>
  );
  const pick = (f: MarbeeForm) => canDelete && <SelectCheckbox checked={bulk.selection.isSelected(f.id)} onChange={() => bulk.selection.toggle(f.id)} aria-label={`Choose ${f.name}`} />;

  return (
    <div className="space-y-6">
      <PageHeader title="Forms" description="Ask, collect and follow up. Responses become customers and leads." action={canEdit ? <Button onClick={() => setCreate(true)}><Plus className="mr-1.5 h-4 w-4" />Create form</Button> : undefined} />
      {error ? <ErrorState error={error} onRetry={() => void refetch()} /> : isLoading ? <Loading /> : !forms?.length ? (
        <Nothing icon={FileInput} title="Create your first form" text="Start from a template, let AI make a first version, build it yourself, or paste your own HTML." action={canEdit ? <Button onClick={() => setCreate(true)}><Plus className="mr-1.5 h-4 w-4" />Create form</Button> : undefined} />
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-3">
            <Kpi icon={FileInput} label="Forms" value={forms.length.toLocaleString()} hint={`${forms.filter((f) => f.status === 'published').length} published`} />
            <Kpi icon={Inbox} label="Responses" value={total?.toLocaleString() ?? '—'} hint={mayCount ? 'All forms together' : 'You need “View customer data”'} />
            <Kpi icon={Radio} label="Last 7 days" value={week?.toLocaleString() ?? '—'} hint="New responses" />
          </div>
          <Card className="overflow-hidden">
            <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 p-4">
              <div className="relative min-w-52 flex-1 sm:max-w-sm"><Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" aria-hidden /><input type="search" aria-label="Search forms" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="Search forms" className={`${input} w-full pl-9`} /></div>
              <select aria-label="Status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className={input}><option value="all">All</option><option value="published">Published</option><option value="draft">Drafts</option></select>
              <select aria-label="Where answers go" value={store} onChange={(e) => { setStore(e.target.value); setPage(1); }} className={input}><option value="all">Any target</option><option value="customer">Customers</option><option value="schema">Own table</option></select>
              <span className="ml-auto text-sm text-slate-600">{filtered.length} of {forms.length}</span>
              <div role="group" aria-label="View" className="flex rounded-lg border border-slate-200 bg-slate-100 p-0.5">
                {([['grid', LayoutGrid, 'Cards'], ['table', List, 'Table']] as const).map(([k, I, l]) => <button key={k} type="button" aria-pressed={view === k} aria-label={l} title={l} onClick={() => setView(k)} className={`rounded-md p-1.5 ${view === k ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500 hover:text-slate-900'}`}><I className="h-4 w-4" /></button>)}
              </div>
            </div>
            <BulkActionBar count={bulk.selection.count} resourceLabel={bulk.resourceLabel} onDelete={bulk.openDeleteConfirm} onClear={bulk.selection.clear} disabled={!canDelete || bulk.deleting} />
            {bulk.lastError && <p role="alert" className="border-b border-red-100 bg-red-50 px-4 py-3 text-sm text-red-700">{bulk.lastError}</p>}
            {!filtered.length ? <p className="px-4 py-16 text-center text-sm text-slate-600">No form fits this search. <button type="button" className="font-semibold text-brand-700 hover:underline" onClick={() => { setSearch(''); setStatus('all'); setStore('all'); }}>Show all</button></p>
              : view === 'grid' ? (
                <ul className="grid gap-4 p-4 sm:grid-cols-2 xl:grid-cols-3">
                  {shown.map((f) => (
                    <li key={f.id} className={`flex min-w-0 flex-col rounded-xl border bg-white p-4 hover:border-slate-300 ${bulk.selection.isSelected(f.id) ? 'border-brand-500 ring-1 ring-brand-500' : 'border-slate-200'}`}>
                      <div className="flex items-start gap-3">{pick(f)}<Link to={`/content/forms/${f.id}`} title={f.name} className="line-clamp-2 min-w-0 flex-1 break-words font-semibold text-slate-900 hover:text-brand-700">{f.name}{twin(f)}</Link><StatusBadge form={f} /></div>
                      <p className="mt-1.5 line-clamp-2 flex-1 text-sm text-slate-600">{f.settings.description}</p>
                      <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-2 text-sm text-slate-600"><span><b className="font-semibold text-slate-900">{count(f.id)}</b> {count(f.id) === '1' ? 'response' : 'responses'} · {questions(f)} {questions(f) === 1 ? 'question' : 'questions'}{target(f) === 'schema' && ' · own table'}</span>{actions(f)}</div>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[820px] text-sm">
                    <thead><tr className="border-b border-slate-100 bg-slate-50 text-left text-xs text-slate-600">
                      {canDelete && <th className="w-10 px-4 py-3"><SelectCheckbox checked={bulk.selection.allSelected && items.length > 0} indeterminate={bulk.selection.someSelected && !bulk.selection.allSelected} onChange={() => bulk.selection.toggleAll()} aria-label="Choose all" /></th>}
                      <th className="px-4 py-3 font-semibold">Form</th><th className="px-4 py-3 font-semibold">Status</th><th className="px-4 py-3 text-right font-semibold">Responses</th><th className="px-4 py-3 font-semibold">Last response</th><th className="px-4 py-3 font-semibold">Answers go to</th><th className="px-4 py-3 font-semibold">Changed</th><th className="px-4 py-3"><span className="sr-only">Actions</span></th></tr></thead>
                    <tbody className="divide-y divide-slate-100">{shown.map((f) => (
                      <tr key={f.id} className="hover:bg-slate-50">
                        {canDelete && <td className="px-4 py-2.5">{pick(f)}</td>}
                        <td className="max-w-xs px-4 py-2.5"><Link to={`/content/forms/${f.id}`} className="block truncate font-medium text-slate-900 hover:text-brand-700" title={f.name}>{f.name}{twin(f)}</Link></td>
                        <td className="px-4 py-2.5"><StatusBadge form={f} /></td><td className="px-4 py-2.5 text-right tabular-nums text-slate-900">{count(f.id)}</td><td className="whitespace-nowrap px-4 py-2.5 text-slate-600">{formatSchemaDate(stats?.get(f.id)?.last_at)}</td>
                        <td className="px-4 py-2.5 text-slate-600">{target(f) === 'customer' ? 'Customers' : 'Own table'}</td><td className="whitespace-nowrap px-4 py-2.5 text-slate-600">{formatSchemaDate(f.updated_at)}</td><td className="px-4 py-1.5 text-right">{actions(f)}</td>
                      </tr>))}</tbody>
                  </table>
                </div>
              )}
            <Pager page={at} size={SIZE} total={filtered.length} onPage={setPage} />
          </Card>
        </>
      )}
      {create && <CreateFormWizard onClose={() => setCreate(false)} />}
      <BulkDeleteDialog open={bulk.confirmOpen} title="Delete forms" resourceLabel={bulk.resourceLabel} items={bulk.selectedItems} loading={bulk.deleting} onConfirm={bulk.confirmBulkDelete} onCancel={() => bulk.setConfirmOpen(false)} />
      {one && <Confirm title={`Delete “${one.name}”?`} text={`The form${stats?.get(one.id)?.responses ? `, its ${count(one.id)} responses` : ', its responses'} and their files are deleted for good. Links and embeds stop working. To keep the answers, take the form offline instead.`} action="Delete for good" busy={busy} error={problem} onClose={() => { setOne(null); setProblem(null); }}
        onConfirm={async () => { setBusy(true); const r = await deleteForm(one.id); setBusy(false); if (r.error) { setProblem({ message: r.error }); return; } setOne(null); setProblem(null); void refetch(); }} />}
    </div>
  );
}
