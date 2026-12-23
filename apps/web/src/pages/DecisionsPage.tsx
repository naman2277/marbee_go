import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { BarChart3, Brain, FlaskConical, Gauge, Lock, Plus, Radio, RefreshCw, Search, ShieldCheck, SlidersHorizontal, UserSearch, Users } from 'lucide-react';
import { Button } from '@/components/ui';
import { DecisionCard } from '@/components/loyalty/DecisionCard';
import { DecisionResults } from '@/components/loyalty/DecisionResults';
import { PolicyForm } from '@/components/loyalty/PolicyForm';
import { Face, GOAL_LOOK, IconTile, actionLook } from '@/components/loyalty/visuals';
import { ErrorState, Field, Loading, Nothing, NumberField, Panel, SectionHeader, Status, Tabs, bannerButton, inputClass, num } from '@/components/loyalty/kit';
import { useAuth } from '@/contexts/AuthContext';
import { PERMISSIONS } from '@/lib/permissions';
import { fetchCustomers } from '@/lib/customers';
import { ACTIONS, CHANNELS, GOALS, channelLabel, fetchPolicies, previewDecision, type Policy } from '@/lib/decisions';

type Tab = 'policies' | 'try' | 'results';
const TABS: Array<{ id: Tab; label: string; icon: typeof Brain }> = [{ id: 'policies', label: 'Policies', icon: SlidersHorizontal }, { id: 'try', label: 'Try a customer', icon: FlaskConical }, { id: 'results', label: 'Results', icon: BarChart3 }];
const STEPS: Array<[typeof Brain, string, string]> = [[ShieldCheck, 'Check the rules', 'Permission, limits, budget, stock'], [Gauge, 'Predict', 'Chance of an order with and without'], [Brain, 'Choose', 'The action with the most expected gain'], [Lock, 'Reserve', 'Budget and code held at once'], [RefreshCw, 'Learn', 'From orders and the control group']];

export function DecisionsPage() {
  const { tenantId, environment, hasPermission } = useAuth(); const [params, setParams] = useSearchParams(); const canEdit = hasPermission(PERMISSIONS.LOYALTY_WRITE);
  const tab = TABS.find((t) => t.id === params.get('tab'))?.id ?? 'policies'; const [edit, setEdit] = useState<Policy | 'new' | null>(null);
  const q = useQuery({ queryKey: ['decision-policies', tenantId, environment], queryFn: () => fetchPolicies(tenantId, environment), enabled: Boolean(tenantId) });
  const list = q.data ?? [];
  return (
    <div>
      <SectionHeader icon={Brain} title="Decision engine" description="Chooses the best action for each customer: an offer, a voucher, bonus points, a reminder, or nothing at all." action={canEdit && tab === 'policies' ? <div className="flex gap-2">{list.length > 0 && <Button variant="secondary" className={bannerButton} onClick={() => setParams({ tab: 'try' })}><FlaskConical className="mr-1.5 h-4 w-4" />Try a customer</Button>}<Button onClick={() => setEdit('new')}><Plus className="mr-1.5 h-4 w-4" />Create policy</Button></div> : undefined} />
      <Tabs label="Decision engine" tabs={TABS} value={tab} onChange={(id) => setParams(id === 'policies' ? {} : { tab: id })} />
      {q.isPending ? <Loading /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : list.length === 0 ? (
        <Nothing icon={Brain} title="No decision policy yet" text="A policy says what the engine should aim for, what it may do and where it must stop." action={canEdit ? <Button variant="secondary" onClick={() => setEdit('new')}>Create policy</Button> : undefined} />
      ) : tab === 'policies' ? (
        <div className="space-y-6">
          <Panel icon={Brain} title="How every decision is made" subtitle="In this order, for one customer at a time">
            <ol className="grid gap-3 p-5 sm:grid-cols-2 lg:grid-cols-5">{STEPS.map(([Icon, title, text], i) => (
              <li key={title} className="rounded-xl bg-slate-50 p-4"><div className="flex items-center justify-between"><Icon aria-hidden className="h-5 w-5 text-brand-600" /><span className="text-xs font-bold tabular-nums text-slate-400">{i + 1}</span></div><p className="mt-3 text-sm font-semibold text-slate-900">{title}</p><p className="mt-0.5 text-xs text-slate-600">{text}</p></li>))}</ol>
          </Panel>
          <ul className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,28rem),1fr))] gap-5">{list.map((p) => <PolicyCard key={p.id} policy={p} canEdit={canEdit} onEdit={() => setEdit(p)} />)}</ul>
        </div>
      ) : tab === 'try' ? <TryCustomer policies={list} /> : <DecisionResults policies={list} />}
      {edit && <PolicyForm policy={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function PolicyCard({ policy: p, canEdit, onEdit }: { policy: Policy; canEdit: boolean; onEdit: () => void }) {
  const goal = GOALS.find((g) => g.id === p.goal); const look = GOAL_LOOK[p.goal]; const s = p.settings; const control = s.holdout_percent ?? 0;
  const facts: Array<[string, string]> = [['Decisions, 30 days', num(p.decisions_30d)], ['Offers', p.offer_ids.length ? num(p.offer_ids.length) : 'All live'], ['At most', s.max_actions ? `${s.max_actions} in ${s.period_days ?? 30} days` : 'No limit'], ['Margin', s.margin_pct ? `${s.margin_pct}%` : 'Not set']];
  return (
    <li className="flex flex-col rounded-2xl border border-slate-200 bg-white p-5 shadow-sm transition hover:border-brand-500 hover:shadow-md">
      <div className="flex items-start gap-3"><IconTile icon={look.icon} tone={look.tone} className="h-11 w-11" />
        <div className="min-w-0 flex-1"><button type="button" disabled={!canEdit} onClick={onEdit} className="text-left text-base font-semibold text-slate-900 enabled:hover:text-brand-700 enabled:hover:underline">{p.name}</button>
          <p className="mt-0.5 flex flex-wrap gap-x-3 text-sm text-slate-600"><span>Goal: <span className="font-medium text-slate-800">{goal?.label}</span></span><span className="inline-flex items-center gap-1"><Radio aria-hidden className="h-3.5 w-3.5" />{channelLabel(p.channel)}</span></p></div><Status value={p.status} /></div>
      <dl className="mt-4 grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-3 sm:grid-cols-4">{facts.map(([l, v]) => <div key={l}><dt className="text-xs text-slate-600">{l}</dt><dd className="mt-0.5 text-sm font-semibold text-slate-900">{v}</dd></div>)}</dl>
      <ul aria-label="What it may do" className="mt-4 flex flex-wrap gap-2">{ACTIONS.filter((a) => p.allowed_actions.includes(a.id)).map((a) => { const Icon = actionLook(a.id).icon; return <li key={a.id} title={a.hint} className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700"><Icon aria-hidden className="h-3.5 w-3.5 text-slate-500" />{a.label.replace('Reminder: close to the next tier', 'Next tier reminder').replace('Reminder: points expire soon', 'Points expiry reminder')}</li>; })}</ul>
      <div className="mt-auto pt-4">{control > 0 ? <><div className="flex h-2 gap-0.5 overflow-hidden rounded-full" role="img" aria-label={`${100 - control}% can get an action, ${control}% control group`}><span className="rounded-full bg-brand-600" style={{ width: `${100 - control}%` }} /><span className="flex-1 rounded-full bg-slate-400" /></div>
        <p className="mt-1.5 flex justify-between text-xs text-slate-600"><span>{100 - control}% can get an action</span><span>{control}% control group</span></p></> : <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800">No control group: Marbee cannot show what this policy adds.</p>}</div>
    </li>
  );
}

function TryCustomer({ policies }: { policies: Policy[] }) {
  const { tenantId, environment } = useAuth(); const [search, setSearch] = useState(''); const [who, setWho] = useState<{ id: string; name: string } | null>(null);
  const [slug, setSlug] = useState((policies.find((p) => p.status === 'active') ?? policies[0]).slug); const [channel, setChannel] = useState('any'); const [cart, setCart] = useState('');
  const found = useQuery({ queryKey: ['decision-try-search', tenantId, environment, search], queryFn: () => fetchCustomers(tenantId, environment, search || undefined, 8) });
  const d = useQuery({ queryKey: ['decision-try', tenantId, environment, slug, who?.id, channel, cart], queryFn: () => previewDecision(tenantId, environment, slug, who!.id, channel, cart ? Number(cart) : null), enabled: Boolean(who) });
  return (
    <div className="grid items-start gap-6 lg:grid-cols-[20rem_1fr]">
      <Panel icon={UserSearch} title="Try a customer" subtitle="Nothing is sent"><div className="space-y-4 p-5">
        <Field label="Policy">{(id) => <select id={id} className={inputClass} value={slug} onChange={(e) => setSlug(e.target.value)}>{policies.map((p) => <option key={p.id} value={p.slug}>{p.name}{p.status === 'active' ? '' : ' (not live)'}</option>)}</select>}</Field>
        <Field label="Channel">{(id) => <select id={id} className={inputClass} value={channel} onChange={(e) => setChannel(e.target.value)}>{CHANNELS.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select>}</Field>
        <NumberField label="Cart value" prefix="₹" value={cart} placeholder="No cart" onChange={setCart} />
        <Field label="Customer">{(id) => <div className="relative"><Search aria-hidden className="absolute left-3 top-3 h-4 w-4 text-slate-400" /><input id={id} type="search" className={`${inputClass} pl-9`} placeholder="Name, email or mobile" value={search} onChange={(e) => setSearch(e.target.value)} /></div>}</Field>
        {found.isPending ? <Loading rows={2} /> : found.isError ? <ErrorState error={found.error} /> : found.data.length === 0 ? <p className="text-sm text-slate-500">No customer found.</p> : (
          <ul className="space-y-1">{found.data.map((c) => { const name = [c.first_name, c.last_name].filter(Boolean).join(' ') || c.email || c.mobile || 'No name'; return (
            <li key={c.id}><button type="button" aria-pressed={who?.id === c.id} onClick={() => setWho({ id: c.id, name })} className={`flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left text-sm focus-visible:outline-2 focus-visible:outline-brand-600 ${who?.id === c.id ? 'bg-brand-50 font-semibold text-brand-700 ring-1 ring-brand-600' : 'text-slate-800 hover:bg-slate-50'}`}><Face name={name} className="h-8 w-8" /><span className="min-w-0 truncate">{name}</span></button></li>); })}</ul>)}
      </div></Panel>
      <div aria-live="polite">
        {!who ? <Nothing icon={Users} title="Choose a customer" text="See what the engine would do now, and why. Nothing is sent, and no budget or code is used." />
          : d.isPending ? <Loading /> : d.isError ? <ErrorState error={d.error} onRetry={() => void d.refetch()} /> : <DecisionCard name={who.name} decision={d.data} footer={<p className="text-xs text-slate-600">This is a test. Nothing was sent or reserved.</p>} />}
      </div>
    </div>
  );
}
