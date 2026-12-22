import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Gift } from 'lucide-react';
import { Button, Card, EmptyState } from '@/components/ui';
import { OfferForm } from '@/components/loyalty/OfferForm';
import { OfferImport } from '@/components/loyalty/OfferImport';
import { Confirm, Dialog, ErrorState, Field, Loading, Pager, SectionHeader, Status, Tabs, day, inputClass, money, num, td, th } from '@/components/loyalty/kit';
import { useAuth } from '@/contexts/AuthContext';
import { PERMISSIONS } from '@/lib/permissions';
import { AUDIT_ACTION_LABELS, auditActorLabel, fetchAuditLogsPage, formatAuditTime } from '@/lib/audit';
import { countEligibleCustomers, describeRule, eligibilityFromOffer, fetchEligibleCustomers } from '@/lib/offer-eligibility';
import { deleteOffers, fetchOffers, formatOfferValue, needsRepublish, offerChannelLabel, setOffersStatus } from '@/lib/offers';
import type { LoyaltyOffer } from '@/lib/loyalty-types';

type Tab = 'offers' | 'import' | 'activity';
const SIZE = 50;
const SORTS: Record<string, (a: LoyaltyOffer, b: LoyaltyOffer) => number> = {
  updated: (a, b) => b.updatedAt.localeCompare(a.updatedAt), name: (a, b) => a.name.localeCompare(b.name), priority: (a, b) => b.priority - a.priority, used: (a, b) => b.redemptionCount - a.redemptionCount,
};

export function OffersPage() {
  const { tenantId, environment, hasPermission } = useAuth(); const qc = useQueryClient();
  const canEdit = hasPermission(PERMISSIONS.LOYALTY_WRITE); const canPublish = canEdit && hasPermission(PERMISSIONS.LOYALTY_PUBLISH);
  const [tab, setTab] = useState<Tab>('offers'); const [edit, setEdit] = useState<LoyaltyOffer | 'new' | null>(null); const [who, setWho] = useState<LoyaltyOffer | null>(null);
  const [search, setSearch] = useState(''); const [status, setStatus] = useState(''); const [sort, setSort] = useState('updated'); const [page, setPage] = useState(1);
  const [picked, setPicked] = useState<Set<string>>(new Set()); const [remove, setRemove] = useState(false);
  const q = useQuery({ queryKey: ['loyalty-offers', tenantId, environment], queryFn: () => fetchOffers(tenantId, environment), enabled: Boolean(tenantId) });
  const all = q.data ?? [];
  const list = useMemo(() => {
    const s = search.trim().toLowerCase();
    return (q.data ?? []).filter((o) => (!status || o.status === status) && (!s || `${o.name} ${o.slug} ${o.tags.join(' ')}`.toLowerCase().includes(s))).sort(SORTS[sort]);
  }, [q.data, search, status, sort]);
  const rows = list.slice((page - 1) * SIZE, page * SIZE); const ids = [...picked].filter((id) => all.some((o) => o.id === id));
  const refresh = () => { setPicked(new Set()); void qc.invalidateQueries({ queryKey: ['loyalty-offers'] }); };
  const bulk = useMutation({ mutationFn: (s: LoyaltyOffer['status']) => setOffersStatus(tenantId, environment, ids, s), onSuccess: refresh });
  const del = useMutation({ mutationFn: () => deleteOffers(tenantId, environment, ids), onSuccess: () => { setRemove(false); refresh(); } });
  const pick = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const allOn = rows.length > 0 && rows.every((o) => picked.has(o.id));

  return (
    <div>
      <SectionHeader title="Offers" description="What you can promise a customer: a discount, free shipping or bonus points, with who may get it and how much it may cost you." action={canEdit && tab === 'offers' ? <Button onClick={() => setEdit('new')}>Create offer</Button> : undefined} />
      <Tabs label="Offers" tabs={[{ id: 'offers', label: 'Offers' }, ...(canEdit ? [{ id: 'import' as const, label: 'Import' }] : []), { id: 'activity', label: 'Activity' }]} value={tab} onChange={setTab} />
      {tab === 'import' ? <OfferImport onDone={refresh} /> : tab === 'activity' ? <Activity /> : q.isPending ? <Loading /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : all.length === 0 ? (
        <Card><EmptyState icon={Gift} title="No offers yet" description="Create an offer, then let the decision engine choose who should get it." action={canEdit ? <Button variant="secondary" onClick={() => setEdit('new')}>Create offer</Button> : undefined} /></Card>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-end gap-3">
            <Field label="Search" className="w-72">{(id) => <input id={id} type="search" className={inputClass} placeholder="Name or tag" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />}</Field>
            <Field label="Status" className="w-40">{(id) => <select id={id} className={inputClass} value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="">All</option><option value="active">Live</option><option value="draft">Draft</option><option value="scheduled">Scheduled</option><option value="paused">Paused</option><option value="expired">Ended</option></select>}</Field>
            <Field label="Sort by" className="w-44">{(id) => <select id={id} className={inputClass} value={sort} onChange={(e) => setSort(e.target.value)}><option value="updated">Last changed</option><option value="name">Name</option><option value="priority">Priority</option><option value="used">Most used</option></select>}</Field>
          </div>
          {ids.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white p-3 text-sm">
              <span className="mr-2 font-medium text-slate-900">{ids.length} selected</span>
              {canPublish && <Button size="sm" variant="secondary" disabled={bulk.isPending} onClick={() => bulk.mutate('active')}>Make live</Button>}
              <Button size="sm" variant="secondary" disabled={bulk.isPending} onClick={() => bulk.mutate('paused')}>Pause</Button>
              <Button size="sm" variant="ghost" className="text-red-700" onClick={() => setRemove(true)}>Delete</Button>
              <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setPicked(new Set())}>Clear</Button>
            </div>
          )}
          {bulk.isError && <ErrorState error={bulk.error} />}
          <Card className="overflow-x-auto">
            {rows.length === 0 ? <EmptyState icon={Gift} title="No offer found" description="Try another name or status." /> : (
              <table className="w-full min-w-[880px]">
                <thead className="border-b border-slate-200 bg-slate-50"><tr>
                  {canEdit && <th className={`${th} w-10`}><input type="checkbox" aria-label="Select all offers on this page" className="h-4 w-4 accent-brand-600" checked={allOn} onChange={() => setPicked(allOn ? new Set() : new Set(rows.map((o) => o.id)))} /></th>}
                  <th className={th}>Offer</th><th className={th}>Channel</th><th className={th}>Dates</th><th className={th}>Budget</th><th className={`${th} text-right`}>Used</th><th className={th}>Status</th><th className={th}><span className="sr-only">Actions</span></th></tr></thead>
                <tbody className="divide-y divide-slate-100">{rows.map((o) => (
                  <tr key={o.id} className="hover:bg-slate-50">
                    {canEdit && <td className={td}><input type="checkbox" aria-label={`Select ${o.name}`} className="h-4 w-4 accent-brand-600" checked={picked.has(o.id)} onChange={() => pick(o.id)} /></td>}
                    <td className={td}><button type="button" disabled={!canEdit} className="text-left font-medium text-brand-700 enabled:hover:underline" onClick={() => setEdit(o)}>{o.name}</button><span className="block text-xs text-slate-500">{formatOfferValue(o)}{o.voucherCampaignId ? ' · with voucher' : ''}</span></td>
                    <td className={td}>{offerChannelLabel(o.channel)}</td>
                    <td className={td}>{o.startsAt || o.endsAt ? <>{day(o.startsAt)}<span className="block text-xs text-slate-500">to {o.endsAt ? day(o.endsAt) : 'no end'}</span></> : 'Always'}</td>
                    <td className={td}>{o.budgetTotal === null ? 'No limit' : <>{money(o.budgetSpent)} of {money(o.budgetTotal)}{o.budgetReserved > 0 && <span className="block text-xs text-slate-500">{money(o.budgetReserved)} held for open offers</span>}</>}</td>
                    <td className={`${td} text-right tabular-nums`}>{num(o.redemptionCount)}{o.maxRedemptions !== null && <span className="block text-xs text-slate-500">of {num(o.maxRedemptions)}</span>}</td>
                    <td className={td}><Status value={o.status === 'active' && o.endsAt && new Date(o.endsAt) < new Date() ? 'expired' : o.status} />{needsRepublish(o) && <span className="mt-1 block text-xs text-slate-500">Changed {day(o.updatedAt)}</span>}</td>
                    <td className={`${td} text-right`}><Button size="sm" variant="ghost" onClick={() => setWho(o)}>Who can get it</Button></td>
                  </tr>))}</tbody>
              </table>
            )}
            <Pager page={page} size={SIZE} total={list.length} onPage={setPage} />
          </Card>
        </div>
      )}
      {edit && <OfferForm offer={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
      {who && <WhoDialog offer={who} onClose={() => setWho(null)} />}
      {remove && <Confirm title={ids.length === 1 ? 'Delete this offer?' : `Delete ${ids.length} offers?`} text="Policies and broadcasts stop using them at once. This cannot be undone. To stop an offer for now, pause it." action="Delete" busy={del.isPending} error={del.error} onConfirm={() => del.mutate()} onClose={() => setRemove(false)} />}
    </div>
  );
}

function WhoDialog({ offer, onClose }: { offer: LoyaltyOffer; onClose: () => void }) {
  const { tenantId, environment } = useAuth(); const criteria = eligibilityFromOffer(offer);
  const count = useQuery({ queryKey: ['offer-who-count', offer.id, offer.updatedAt], queryFn: () => countEligibleCustomers(tenantId, environment, criteria) });
  const some = useQuery({ queryKey: ['offer-who', offer.id, offer.updatedAt], queryFn: () => fetchEligibleCustomers(tenantId, environment, criteria, 25) });
  const open = !criteria.rules.length && !criteria.requiredTierSlug && !criteria.audienceId;
  return (
    <Dialog title="Who can get this offer" description={offer.name} onClose={onClose}>
      {count.isPending || some.isPending ? <Loading rows={3} /> : count.isError || some.isError ? <ErrorState error={count.error ?? some.error} onRetry={() => { void count.refetch(); void some.refetch(); }} /> : (
        <div className="space-y-4 text-sm text-slate-700">
          <p><strong className="text-xl tabular-nums text-slate-900">{num(count.data)}</strong> customers match the rules of the offer. Permission, limits and budget are checked for each customer at the moment of sending.</p>
          {open ? <p>Open to everyone: no rules are set.</p> : <ul className="list-disc space-y-1 pl-5">{criteria.audienceId && <li>In the chosen audience</li>}{criteria.requiredTierSlug && <li>Loyalty tier is {criteria.requiredTierSlug}</li>}{criteria.rules.map((r) => <li key={r.id}>{describeRule(r)}</li>)}</ul>}
          {some.data.length > 0 && <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">{some.data.map((c) => <li key={c.id}><Link to={`/customers/${c.id}`} className="flex justify-between gap-3 px-4 py-2.5 hover:bg-slate-50"><span className="font-medium text-slate-900">{c.name}</span><span className="text-slate-500">{c.loyaltyTier ?? ''}</span></Link></li>)}</ul>}
        </div>
      )}
    </Dialog>
  );
}

function Activity() {
  const { tenantId, environment } = useAuth(); const [page, setPage] = useState(1);
  const q = useQuery({ queryKey: ['offer-activity', tenantId, environment, page], queryFn: () => fetchAuditLogsPage({ tenantId, environment, resourceType: 'loyalty_offer', page, pageSize: 25, sortBy: 'created_at', sortDir: 'desc' }), placeholderData: (d) => d });
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return (
    <Card>
      {q.data.logs.length === 0 ? <EmptyState title="No activity yet" description="Every change to an offer is listed here: who, what and when." /> : (
        <ul className="divide-y divide-slate-100">{q.data.logs.map((l) => <li key={l.id} className="flex flex-wrap justify-between gap-3 px-6 py-3 text-sm"><span className="text-slate-800"><span className="font-medium">{AUDIT_ACTION_LABELS[l.action as keyof typeof AUDIT_ACTION_LABELS] ?? l.action}</span> {String(l.metadata?.resource_name ?? l.metadata?.resourceName ?? '')}</span><span className="text-slate-500">{auditActorLabel(l)} · {formatAuditTime(l.created_at)}</span></li>)}</ul>)}
      <Pager page={page} size={25} total={q.data.total} onPage={setPage} />
    </Card>
  );
}
