import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity as Pulse, CalendarDays, Gift, IndianRupee, LayoutGrid, List, Plus, Radio, Search, ShoppingBag, Ticket, Upload, Users } from 'lucide-react';
import { Button, Card, EmptyState } from '@/components/ui';
import { OfferForm } from '@/components/loyalty/OfferForm';
import { OfferImport } from '@/components/loyalty/OfferImport';
import { IconTile, Meter, OFFER_LOOK, OfferArt } from '@/components/loyalty/visuals';
import { Confirm, Dialog, ErrorState, Kpi, Loading, Nothing, Pager, SectionHeader, Status, Tabs, day, inputClass, money, num, td, th } from '@/components/loyalty/kit';
import { useAuth } from '@/contexts/AuthContext';
import { PERMISSIONS } from '@/lib/permissions';
import { AUDIT_ACTION_LABELS, auditActorLabel, fetchAuditLogsPage, formatAuditTime } from '@/lib/audit';
import { countEligibleCustomers, describeRule, eligibilityFromOffer, fetchEligibleCustomers } from '@/lib/offer-eligibility';
import { deleteOffers, fetchOffers, formatOfferValue, needsRepublish, offerChannelLabel, setOffersStatus } from '@/lib/offers';
import type { LoyaltyOffer } from '@/lib/loyalty-types';

type Tab = 'offers' | 'import' | 'activity';
const SIZE = 48;
const ended = (o: LoyaltyOffer) => (o.status === 'active' && o.endsAt && new Date(o.endsAt) < new Date() ? 'expired' : o.status);
const FILTERS: Array<[string, string]> = [['', 'All'], ['active', 'Live'], ['draft', 'Draft'], ['scheduled', 'Scheduled'], ['paused', 'Paused'], ['expired', 'Ended']];
const SORTS: Record<string, (a: LoyaltyOffer, b: LoyaltyOffer) => number> = {
  updated: (a, b) => b.updatedAt.localeCompare(a.updatedAt), name: (a, b) => a.name.localeCompare(b.name), priority: (a, b) => b.priority - a.priority, used: (a, b) => b.redemptionCount - a.redemptionCount,
};

export function OffersPage() {
  const { tenantId, environment, hasPermission } = useAuth(); const qc = useQueryClient();
  const canEdit = hasPermission(PERMISSIONS.LOYALTY_WRITE); const canPublish = canEdit && hasPermission(PERMISSIONS.LOYALTY_PUBLISH);
  const [tab, setTab] = useState<Tab>('offers'); const [edit, setEdit] = useState<LoyaltyOffer | 'new' | null>(null); const [who, setWho] = useState<LoyaltyOffer | null>(null);
  const [search, setSearch] = useState(''); const [status, setStatus] = useState(''); const [sort, setSort] = useState('updated'); const [page, setPage] = useState(1);
  const [view, setView] = useState<'cards' | 'list'>('cards'); const [picked, setPicked] = useState<Set<string>>(new Set()); const [remove, setRemove] = useState(false);
  const q = useQuery({ queryKey: ['loyalty-offers', tenantId, environment], queryFn: () => fetchOffers(tenantId, environment), enabled: Boolean(tenantId) });
  const all = q.data ?? [];
  const list = useMemo(() => {
    const s = search.trim().toLowerCase();
    return (q.data ?? []).filter((o) => (!status || ended(o) === status) && (!s || `${o.name} ${o.slug} ${o.tags.join(' ')}`.toLowerCase().includes(s))).sort(SORTS[sort]);
  }, [q.data, search, status, sort]);
  const rows = list.slice((page - 1) * SIZE, page * SIZE); const ids = [...picked].filter((id) => all.some((o) => o.id === id));
  const total = (k: 'redemptionCount' | 'reservedCount' | 'budgetSpent' | 'budgetReserved') => all.reduce((s, o) => s + (k.startsWith('budget') && o.budgetTotal === null ? 0 : Number(o[k] ?? 0)), 0); const budget = all.reduce((s, o) => s + Number(o.budgetTotal ?? 0), 0);
  const refresh = () => { setPicked(new Set()); void qc.invalidateQueries({ queryKey: ['loyalty-offers'] }); };
  const bulk = useMutation({ mutationFn: (s: LoyaltyOffer['status']) => setOffersStatus(tenantId, environment, ids, s), onSuccess: refresh });
  const del = useMutation({ mutationFn: () => deleteOffers(tenantId, environment, ids), onSuccess: () => { setRemove(false); refresh(); } });
  const pick = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const allOn = rows.length > 0 && rows.every((o) => picked.has(o.id));

  return (
    <div>
      <SectionHeader icon={Gift} title="Offers" description="What you can promise a customer: a discount, free shipping or bonus points, with who may get it and how much it may cost you." action={canEdit && tab === 'offers' ? <Button onClick={() => setEdit('new')}><Plus className="mr-1.5 h-4 w-4" />Create offer</Button> : undefined} />
      <Tabs label="Offers" tabs={[{ id: 'offers', label: 'Offers', icon: Gift }, ...(canEdit ? [{ id: 'import' as const, label: 'Import', icon: Upload }] : []), { id: 'activity', label: 'Activity', icon: Pulse }]} value={tab} onChange={setTab} />
      {tab === 'import' ? <OfferImport onDone={refresh} /> : tab === 'activity' ? <Activity /> : q.isPending ? <Loading /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : all.length === 0 ? (
        <Nothing icon={Gift} title="No offers yet" text="Create an offer, then let the decision engine choose who should get it." action={canEdit ? <Button variant="secondary" onClick={() => setEdit('new')}>Create offer</Button> : undefined} />
      ) : (
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Kpi icon={Radio} tone="emerald" label="Live now" value={num(all.filter((o) => ended(o) === 'active').length)} hint={`${num(all.length)} offers in total`} />
            <Kpi icon={ShoppingBag} label="Times used" value={num(total('redemptionCount'))} hint={total('reservedCount') ? `${num(total('reservedCount'))} promised and still open` : 'By customers, all offers together'} />
            <Kpi icon={IndianRupee} tone="amber" label="Budget used" value={money(total('budgetSpent'))} hint={budget ? `of ${money(budget)}, for offers with a budget` : 'No budget limits are set'}>{budget > 0 && <Meter tone="amber" value={total('budgetSpent')} held={total('budgetReserved')} max={budget} label={`${money(total('budgetSpent'))} used of ${money(budget)}`} />}</Kpi>
            <Kpi icon={Ticket} tone="violet" label="With a personal code" value={num(all.filter((o) => o.voucherCampaignId).length)}><Link to="/loyalty/coupons" className="text-xs font-semibold text-brand-600 hover:underline">See the vouchers</Link></Kpi>
          </div>
          <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-slate-200 bg-white p-3 shadow-sm">
            <div className="relative w-full sm:w-64"><Search aria-hidden className="absolute left-3 top-3 h-4 w-4 text-slate-400" /><input type="search" aria-label="Search offers" className={`${inputClass} pl-9`} placeholder="Name or tag" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} /></div>
            <div role="group" aria-label="Status" className="flex flex-wrap gap-1">{FILTERS.map(([id, label]) => { const n = id ? all.filter((o) => ended(o) === id).length : all.length; return (n > 0 || id === status) && (
              <button key={id} type="button" aria-pressed={status === id} onClick={() => { setStatus(id); setPage(1); }} className={`rounded-full px-3 py-1.5 text-sm font-medium transition focus-visible:outline-2 focus-visible:outline-brand-600 ${status === id ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'}`}>{label} <span className="tabular-nums opacity-70">{n}</span></button>); })}</div>
            <div className="ml-auto flex items-center gap-2">
              <select aria-label="Sort by" className={`${inputClass} w-40`} value={sort} onChange={(e) => setSort(e.target.value)}><option value="updated">Last changed</option><option value="name">Name</option><option value="priority">Priority</option><option value="used">Most used</option></select>
              <div role="group" aria-label="View" className="flex rounded-lg border border-slate-300 p-0.5">{([['cards', LayoutGrid, 'Cards'], ['list', List, 'List']] as const).map(([id, Icon, label]) => <button key={id} type="button" aria-label={label} title={label} aria-pressed={view === id} onClick={() => setView(id)} className={`rounded-md p-2 focus-visible:outline-2 focus-visible:outline-brand-600 ${view === id ? 'bg-slate-900 text-white' : 'text-slate-500 hover:bg-slate-100'}`}><Icon className="h-4 w-4" /></button>)}</div>
            </div>
          </div>
          {ids.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-brand-100 bg-brand-50 p-3 text-sm">
              <span className="mr-2 font-semibold text-brand-700">{ids.length} selected</span>
              {canPublish && <Button size="sm" variant="secondary" disabled={bulk.isPending} onClick={() => bulk.mutate('active')}>Make live</Button>}
              <Button size="sm" variant="secondary" disabled={bulk.isPending} onClick={() => bulk.mutate('paused')}>Pause</Button>
              <Button size="sm" variant="ghost" className="text-red-700" onClick={() => setRemove(true)}>Delete</Button>
              <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setPicked(new Set())}>Clear</Button>
            </div>
          )}
          {bulk.isError && <ErrorState error={bulk.error} />}
          {view === 'cards' && rows.length > 0 ? (
            <div><ul className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">{rows.map((o) => <OfferCard key={o.id} offer={o} canEdit={canEdit} picked={picked.has(o.id)} onPick={() => pick(o.id)} onEdit={() => setEdit(o)} onWho={() => setWho(o)} />)}</ul><Pager page={page} size={SIZE} total={list.length} onPage={setPage} /></div>
          ) : (
          <Card className="overflow-x-auto rounded-2xl">
            {rows.length === 0 ? <EmptyState icon={Gift} title="No offer found" description="Try another name or status." /> : (
              <table className="w-full min-w-[880px]">
                <thead className="border-b border-slate-200 bg-slate-50"><tr>
                  {canEdit && <th className={`${th} w-10`}><input type="checkbox" aria-label="Select all offers on this page" className="h-4 w-4 accent-brand-600" checked={allOn} onChange={() => setPicked(allOn ? new Set() : new Set(rows.map((o) => o.id)))} /></th>}
                  <th className={th}>Offer</th><th className={th}>Channel</th><th className={th}>Start date</th><th className={th}>End date</th><th className={th}>Budget</th><th className={`${th} text-right`}>Used</th><th className={th}>Status</th><th className={th}><span className="sr-only">Actions</span></th></tr></thead>
                <tbody className="divide-y divide-slate-100">{rows.map((o) => (
                  <tr key={o.id} className="hover:bg-slate-50">
                    {canEdit && <td className={td}><input type="checkbox" aria-label={`Select ${o.name}`} className="h-4 w-4 accent-brand-600" checked={picked.has(o.id)} onChange={() => pick(o.id)} /></td>}
                    <td className={td}><div className="flex items-center gap-3"><IconTile icon={(OFFER_LOOK[o.offerType] ?? OFFER_LOOK.custom).icon} className="h-9 w-9" /><div><button type="button" disabled={!canEdit} className="text-left font-medium text-brand-700 enabled:hover:underline" onClick={() => setEdit(o)}>{o.name}</button><span className="block text-xs text-slate-500">{formatOfferValue(o)}{o.voucherCampaignId ? ' · with voucher' : ''}</span></div></div></td>
                    <td className={td}>{offerChannelLabel(o.channel)}</td>
                    <td className={`${td} whitespace-nowrap`}>{o.startsAt ? day(o.startsAt) : <span className="text-slate-500">Not set</span>}</td><td className={`${td} whitespace-nowrap`}>{o.endsAt ? day(o.endsAt) : <span className="text-slate-500">No end</span>}</td>
                    <td className={td}>{o.budgetTotal === null ? 'No limit' : <>{money(o.budgetSpent)} of {money(o.budgetTotal)}{o.budgetReserved > 0 && <span className="block text-xs text-slate-500">{money(o.budgetReserved)} held for open offers</span>}</>}</td>
                    <td className={`${td} text-right tabular-nums`}>{num(o.redemptionCount)}{o.maxRedemptions !== null && <span className="block text-xs text-slate-500">of {num(o.maxRedemptions)}</span>}</td>
                    <td className={td}><Status value={ended(o)} />{needsRepublish(o) && <span className="mt-1 block text-xs text-slate-500">Changed {day(o.updatedAt)}</span>}</td>
                    <td className={`${td} text-right`}><Button size="sm" variant="ghost" onClick={() => setWho(o)}>Who can get it</Button></td>
                  </tr>))}</tbody>
              </table>
            )}
            <Pager page={page} size={SIZE} total={list.length} onPage={setPage} />
          </Card>)}
        </div>
      )}
      {edit && <OfferForm offer={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
      {who && <WhoDialog offer={who} onClose={() => setWho(null)} />}
      {remove && <Confirm title={ids.length === 1 ? 'Delete this offer?' : `Delete ${ids.length} offers?`} text="Policies and broadcasts stop using them at once. This cannot be undone. To stop an offer for now, pause it." action="Delete" busy={del.isPending} error={del.error} onConfirm={() => del.mutate()} onClose={() => setRemove(false)} />}
    </div>
  );
}

function OfferCard({ offer: o, canEdit, picked, onPick, onEdit, onWho }: { offer: LoyaltyOffer; canEdit: boolean; picked: boolean; onPick: () => void; onEdit: () => void; onWho: () => void }) {
  const text = formatOfferValue(o); const live = ended(o); const open = !eligibilityFromOffer(o).rules.length && !o.audienceId && !o.requiredTierSlug;
  return (
    <li className={`group flex flex-col overflow-hidden rounded-2xl border bg-white shadow-sm transition hover:-translate-y-0.5 hover:shadow-lg ${picked ? 'border-brand-600 ring-2 ring-brand-600/30' : 'border-slate-200'}`}>
      <OfferArt type={o.offerType} value={text} image={o.imageUrl}>
        <div className="absolute inset-x-3 top-3 flex items-start justify-between"><Status value={live} />{canEdit && <input type="checkbox" aria-label={`Select ${o.name}`} className="h-5 w-5 cursor-pointer rounded accent-brand-600" checked={picked} onChange={onPick} />}</div>
      </OfferArt>
      <div className="flex flex-1 flex-col p-4">
        <button type="button" disabled={!canEdit} onClick={onEdit} className="text-left text-base font-semibold text-slate-900 enabled:hover:text-brand-700 enabled:hover:underline">{o.name}</button>
        {o.description && <p className="mt-1 line-clamp-2 text-sm text-slate-600">{o.description}</p>}
        <ul className="mt-3 flex flex-wrap gap-1.5 text-xs text-slate-700">{([[Radio, offerChannelLabel(o.channel)], [Users, open ? 'Everyone' : 'Chosen customers'], ...(o.voucherCampaignId ? [[Ticket, 'Personal code']] : [])] as Array<[typeof Radio, string]>).map(([Icon, label]) => <li key={label} className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-1"><Icon aria-hidden className="h-3.5 w-3.5 text-slate-500" />{label}</li>)}</ul>
        <dl className="mt-3 grid grid-cols-2 gap-2 rounded-xl bg-slate-50 p-3 text-sm">{([['Start date', o.startsAt ? day(o.startsAt) : 'Not set'], ['End date', o.endsAt ? day(o.endsAt) : 'No end']] as const).map(([l, v]) => <div key={l}><dt className="flex items-center gap-1 text-xs text-slate-600"><CalendarDays aria-hidden className="h-3.5 w-3.5" />{l}</dt><dd className="mt-0.5 font-semibold text-slate-900">{v}</dd></div>)}</dl>
        <div className="mt-auto pt-4">
          <div className="mb-1.5 flex justify-between text-xs text-slate-600"><span><strong className="text-sm tabular-nums text-slate-900">{num(o.redemptionCount)}</strong>{o.maxRedemptions !== null && ` of ${num(o.maxRedemptions)}`} used</span><span>{o.budgetTotal === null ? 'No budget limit' : `${money(o.budgetSpent)} of ${money(o.budgetTotal)}`}</span></div>
          {o.budgetTotal !== null && <Meter value={o.budgetSpent} held={o.budgetReserved} max={o.budgetTotal} label={`${money(o.budgetSpent)} used, ${money(o.budgetReserved)} held, of ${money(o.budgetTotal)}`} />}
          {o.budgetReserved > 0 && <p className="mt-1.5 text-xs text-slate-600">{money(o.budgetReserved)} held for open offers</p>}
        </div>
      </div>
      <div className="flex border-t border-slate-100 text-sm font-medium"><button type="button" onClick={onWho} className="flex flex-1 items-center justify-center gap-1.5 py-2.5 text-slate-700 hover:bg-slate-50"><Users aria-hidden className="h-4 w-4" />Who can get it</button>{canEdit && <button type="button" aria-label={`Edit ${o.name}`} onClick={onEdit} className="flex-1 border-l border-slate-100 py-2.5 text-brand-700 hover:bg-brand-50">Edit</button>}</div>
    </li>
  );
}

function WhoDialog({ offer, onClose }: { offer: LoyaltyOffer; onClose: () => void }) {
  const { tenantId, environment } = useAuth(); const criteria = eligibilityFromOffer(offer);
  const count = useQuery({ queryKey: ['offer-who-count', offer.id, offer.updatedAt], queryFn: () => countEligibleCustomers(tenantId, environment, criteria) });
  const some = useQuery({ queryKey: ['offer-who', offer.id, offer.updatedAt], queryFn: () => fetchEligibleCustomers(tenantId, environment, criteria, 25) });
  const open = !criteria.rules.length && !criteria.requiredTierSlug && !criteria.audienceId;
  return (
    <Dialog icon={Users} title="Who can get this offer" description={offer.name} onClose={onClose}>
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
