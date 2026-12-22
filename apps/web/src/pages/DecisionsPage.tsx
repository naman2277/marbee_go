import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Scale } from 'lucide-react';
import { Button, Card, EmptyState } from '@/components/ui';
import { DecisionCard } from '@/components/loyalty/DecisionCard';
import { DecisionResults } from '@/components/loyalty/DecisionResults';
import { PolicyForm } from '@/components/loyalty/PolicyForm';
import { ErrorState, Field, Loading, NumberField, SectionHeader, Status, Tabs, inputClass, num, td, th } from '@/components/loyalty/kit';
import { useAuth } from '@/contexts/AuthContext';
import { PERMISSIONS } from '@/lib/permissions';
import { fetchCustomers } from '@/lib/customers';
import { CHANNELS, GOALS, channelLabel, fetchPolicies, previewDecision, type Policy } from '@/lib/decisions';

type Tab = 'policies' | 'try' | 'results';
const TABS: Array<{ id: Tab; label: string }> = [{ id: 'policies', label: 'Policies' }, { id: 'try', label: 'Try a customer' }, { id: 'results', label: 'Results' }];

export function DecisionsPage() {
  const { tenantId, environment, hasPermission } = useAuth(); const [params, setParams] = useSearchParams(); const canEdit = hasPermission(PERMISSIONS.LOYALTY_WRITE);
  const tab = TABS.find((t) => t.id === params.get('tab'))?.id ?? 'policies'; const [edit, setEdit] = useState<Policy | 'new' | null>(null);
  const q = useQuery({ queryKey: ['decision-policies', tenantId, environment], queryFn: () => fetchPolicies(tenantId, environment), enabled: Boolean(tenantId) });
  const list = q.data ?? [];
  return (
    <div>
      <SectionHeader title="Decision engine" description="Chooses the best action for each customer: an offer, a voucher, bonus points, a reminder, or nothing at all." action={canEdit && tab === 'policies' ? <Button onClick={() => setEdit('new')}>Create policy</Button> : undefined} />
      <Tabs label="Decision engine" tabs={TABS} value={tab} onChange={(id) => setParams(id === 'policies' ? {} : { tab: id })} />
      {q.isPending ? <Loading /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : list.length === 0 ? (
        <Card><EmptyState icon={Scale} title="No decision policy yet" description="A policy says what the engine should aim for, what it may do and where it must stop." action={canEdit ? <Button variant="secondary" onClick={() => setEdit('new')}>Create policy</Button> : undefined} /></Card>
      ) : tab === 'policies' ? (
        <Card className="overflow-x-auto">
          <table className="w-full min-w-[680px]">
            <thead className="border-b border-slate-200 bg-slate-50"><tr><th className={th}>Policy</th><th className={th}>Goal</th><th className={th}>Offers</th><th className={th}>Channel</th><th className={`${th} text-right`}>Control group</th><th className={`${th} text-right`}>Decisions, 30 days</th><th className={th}>Status</th></tr></thead>
            <tbody className="divide-y divide-slate-100">{list.map((p) => (
              <tr key={p.id} className="hover:bg-slate-50">
                <td className={td}><button type="button" disabled={!canEdit} className="text-left font-medium text-brand-700 enabled:hover:underline" onClick={() => setEdit(p)}>{p.name}</button></td>
                <td className={td}>{GOALS.find((g) => g.id === p.goal)?.label}</td><td className={td}>{p.offer_ids.length ? num(p.offer_ids.length) : 'All live'}</td><td className={td}>{channelLabel(p.channel)}</td>
                <td className={`${td} text-right tabular-nums`}>{p.settings.holdout_percent ? `${p.settings.holdout_percent}%` : 'None'}</td><td className={`${td} text-right tabular-nums`}>{num(p.decisions_30d)}</td><td className={td}><Status value={p.status} /></td>
              </tr>))}</tbody>
          </table>
        </Card>
      ) : tab === 'try' ? <TryCustomer policies={list} /> : <DecisionResults policies={list} />}
      {edit && <PolicyForm policy={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function TryCustomer({ policies }: { policies: Policy[] }) {
  const { tenantId, environment } = useAuth(); const [search, setSearch] = useState(''); const [who, setWho] = useState<{ id: string; name: string } | null>(null);
  const [slug, setSlug] = useState((policies.find((p) => p.status === 'active') ?? policies[0]).slug); const [channel, setChannel] = useState('any'); const [cart, setCart] = useState('');
  const found = useQuery({ queryKey: ['decision-try-search', tenantId, environment, search], queryFn: () => fetchCustomers(tenantId, environment, search || undefined, 8) });
  const d = useQuery({ queryKey: ['decision-try', tenantId, environment, slug, who?.id, channel, cart], queryFn: () => previewDecision(tenantId, environment, slug, who!.id, channel, cart ? Number(cart) : null), enabled: Boolean(who) });
  return (
    <div className="grid items-start gap-6 lg:grid-cols-[20rem_1fr]">
      <Card className="space-y-4 p-5">
        <Field label="Policy">{(id) => <select id={id} className={inputClass} value={slug} onChange={(e) => setSlug(e.target.value)}>{policies.map((p) => <option key={p.id} value={p.slug}>{p.name}{p.status === 'active' ? '' : ' (not live)'}</option>)}</select>}</Field>
        <Field label="Channel">{(id) => <select id={id} className={inputClass} value={channel} onChange={(e) => setChannel(e.target.value)}>{CHANNELS.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select>}</Field>
        <NumberField label="Cart value" prefix="₹" value={cart} placeholder="No cart" onChange={setCart} />
        <Field label="Customer">{(id) => <input id={id} type="search" className={inputClass} placeholder="Name, email or mobile" value={search} onChange={(e) => setSearch(e.target.value)} />}</Field>
        {found.isPending ? <Loading rows={2} /> : found.isError ? <ErrorState error={found.error} /> : found.data.length === 0 ? <p className="text-sm text-slate-500">No customer found.</p> : (
          <ul className="space-y-1">{found.data.map((c) => { const name = [c.first_name, c.last_name].filter(Boolean).join(' ') || c.email || c.mobile || 'No name'; return (
            <li key={c.id}><button type="button" aria-pressed={who?.id === c.id} onClick={() => setWho({ id: c.id, name })} className={`w-full rounded-lg px-3 py-2 text-left text-sm focus-visible:outline-2 focus-visible:outline-brand-600 ${who?.id === c.id ? 'bg-brand-50 font-medium text-brand-700' : 'text-slate-700 hover:bg-slate-50'}`}>{name}</button></li>); })}</ul>)}
      </Card>
      <div aria-live="polite">
        {!who ? <Card><EmptyState icon={Scale} title="Choose a customer" description="See what the engine would do now, and why. Nothing is sent, and no budget or code is used." /></Card>
          : d.isPending ? <Loading /> : d.isError ? <ErrorState error={d.error} onRetry={() => void d.refetch()} /> : <><p className="mb-3 text-sm text-slate-600">A test for <strong className="text-slate-900">{who.name}</strong>. Nothing was sent or reserved.</p><DecisionCard decision={d.data} /></>}
      </div>
    </div>
  );
}
