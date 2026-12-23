import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Activity, BarChart3, Gift, HeartPulse, IndianRupee, Scale, Send, ShoppingBag, TrendingDown, TrendingUp } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { fetchDecisions, fetchResults, type Policy, type Results } from '@/lib/decisions';
import { DecisionList } from './DecisionList';
import { Meter } from './visuals';
import { ErrorState, Field, Kpi, Loading, Panel, day, inputClass, money, num, percent, td, th } from './kit';

const points = (v: number) => `${v > 0 ? '+' : ''}${(v * 100).toFixed(1)} points`;
const rupees = (v: number) => `${v < 0 ? '−' : '+'}${money(Math.abs(v))}`;

export function DecisionResults({ policies }: { policies: Policy[] }) {
  const { tenantId, environment } = useAuth(); const [policy, setPolicy] = useState(''); const [days, setDays] = useState(90);
  const res = useQuery({ queryKey: ['decision-results', tenantId, environment, policy, days], queryFn: () => fetchResults(tenantId, environment, policy || null, days) });
  const recent = useQuery({ queryKey: ['decisions', tenantId, environment, policy], queryFn: () => fetchDecisions(tenantId, environment, null, policy || null, 50) });
  const r = res.data;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <Field label="Policy" className="w-64">{(id) => <select id={id} className={inputClass} value={policy} onChange={(e) => setPolicy(e.target.value)}><option value="">All policies</option>{policies.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}</Field>
        <Field label="Period" className="w-44">{(id) => <select id={id} className={inputClass} value={days} onChange={(e) => setDays(Number(e.target.value))}>{[7, 30, 90, 180, 365].map((d) => <option key={d} value={d}>Last {d} days</option>)}</select>}</Field>
      </div>
      {res.isPending ? <Loading /> : res.isError ? <ErrorState error={res.error} onRetry={() => void res.refetch()} /> : r && (<>
        <Effect r={r} />
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <Kpi icon={Activity} label="Decisions" value={num(r.decisions)} hint={`${num(r.nothing)} times "do nothing" was best`} /><Kpi icon={Send} tone="sky" label="Actions given" value={num(r.given)} hint={`${num(r.control)} in the control group`} />
          <Kpi icon={Gift} tone="emerald" label="Offers used" value={num(r.used)} hint={r.given ? `${percent(r.used / r.given)} of the actions given` : undefined} /><Kpi icon={IndianRupee} tone="amber" label="Cost of used offers" value={money(r.cost)} />
        </div>
        {r.actions.length > 0 && (
          <Panel icon={BarChart3} tone="violet" title="By action" subtitle="Orders after an action also include customers who would have ordered anyway. Only the comparison above shows what the engine added.">
            <div className="overflow-x-auto"><table className="w-full min-w-[680px]">
              <thead className="border-y border-slate-200 bg-slate-50"><tr><th className={th}>Action</th>{['Given', 'Shown', 'Clicked', 'Used', 'Ordered in time'].map((h) => <th key={h} className={`${th} text-right`}>{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-slate-100">{r.actions.map((a) => <tr key={a.name} className="hover:bg-slate-50"><td className={`${td} w-64 font-medium text-slate-900`}>{a.name}<div className="mt-2"><Meter value={a.given} max={r.given} label={`${num(a.given)} of ${num(r.given)} actions given`} /></div></td>{[num(a.given), num(a.shown), num(a.clicked), num(a.used), a.finished ? `${percent(a.ordered / a.finished)} of ${num(a.finished)}` : 'Not known yet'].map((v, i) => <td key={i} className={`${td} text-right tabular-nums`}>{v}</td>)}</tr>)}</tbody>
            </table></div>
          </Panel>)}
        <Health r={r} />
      </>)}
      <section><h2 className="mb-3 text-base font-semibold text-slate-900">Latest decisions</h2>{recent.isPending ? <Loading /> : recent.isError ? <ErrorState error={recent.error} onRetry={() => void recent.refetch()} /> : <DecisionList rows={recent.data} showCustomer />}</section>
    </div>
  );
}

function Effect({ r }: { r: Results }) {
  const e = r.effect;
  if (!e.enough) { const bars: Array<[string, number, number]> = [['People with an action', e.given_people, 100], ['Orders with an action', e.given_orders, 5], ['People in the control group', e.control_people, 100], ['Orders in the control group', e.control_orders, 5]]; return (
    <Panel icon={Scale} title="Not enough data yet to say what the engine adds" subtitle="It needs this much in both groups, after the waiting time of the policy">
      <ul className="grid gap-5 p-5 sm:grid-cols-2 xl:grid-cols-4">{bars.map(([l, n, need]) => <li key={l}><p className="text-sm text-slate-700">{l}</p><p className="mb-2 mt-1 text-xl font-bold text-slate-900">{num(n)}<span className="text-sm font-medium text-slate-600"> of {need}</span></p><Meter value={n} max={need} tone={n >= need ? 'emerald' : 'brand'} label={`${num(n)} of ${need}`} /></li>)}</ul></Panel>); }
  const title = e.verdict === 'better' ? 'The engine brings extra orders' : e.verdict === 'worse' ? 'The engine brings fewer orders than doing nothing' : 'No clear difference yet';
  const max = Math.max(e.given_rate!, e.control_rate!, 0.0001); const Icon = e.verdict === 'better' ? TrendingUp : e.verdict === 'worse' ? TrendingDown : Scale;
  return (
    <section className={`relative overflow-hidden rounded-2xl bg-gradient-to-r text-white shadow-lg ${e.verdict === 'better' ? 'from-emerald-950 via-slate-950 to-indigo-950' : e.verdict === 'worse' ? 'from-red-950 via-slate-950 to-slate-900' : 'from-slate-900 via-slate-950 to-indigo-950'}`}>
      <span aria-hidden className="absolute -right-16 -top-24 h-72 w-72 rounded-full bg-brand-500/20 blur-3xl" />
      <div className="relative flex items-start gap-4 p-6"><span aria-hidden className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-white/10 ring-1 ring-white/20"><Icon className="h-6 w-6" /></span>
        <div><h2 className="text-xl font-bold">{title}</h2><p className="mt-1 max-w-3xl text-sm text-slate-300">Customers who got an action, against customers who would have got one but were left alone by chance (the control group)</p></div></div>
      <div className="relative grid gap-6 px-6 pb-6 lg:grid-cols-[1.2fr_1fr_1fr]">
        <div className="space-y-5 rounded-2xl bg-white/5 p-5 ring-1 ring-white/10">{([['With an action', e.given_rate!, e.given_people, 'bg-indigo-400'], ['Control group', e.control_rate!, e.control_people, 'bg-slate-400']] as const).map(([l, v, n, c]) => (
          <div key={l}><div className="flex justify-between gap-3 text-sm"><span>{l} <span className="text-slate-300">({num(n)} people)</span></span><span className="font-bold tabular-nums">{percent(v)} ordered</span></div>
            <div aria-hidden className="mt-2 h-3 rounded-full bg-white/10"><div className={`h-3 rounded-full ${c}`} style={{ width: `${(v / max) * 100}%` }} /></div></div>))}</div>
        {([[ShoppingBag, 'Difference in orders', points(e.difference!), `${points(e.low!)} and ${points(e.high!)}`], [IndianRupee, 'Difference in sales per person, after the cost of the offer', rupees(e.money!), `${rupees(e.money_low!)} and ${rupees(e.money_high!)}`]] as const).map(([I, l, v, range]) => (
          <div key={l} className="flex flex-col rounded-2xl bg-white/5 p-5 ring-1 ring-white/10"><p className="flex items-start gap-2 text-sm text-slate-300"><I aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />{l}</p><p className="mt-auto pt-3 text-3xl font-bold tracking-tight">{v}</p><p className="mt-1 text-xs text-slate-300">Very likely between {range}</p></div>))}
      </div>
      {e.verdict === 'unclear' && <p className="relative border-t border-white/10 bg-black/20 px-6 py-3 text-sm text-slate-200">This can still be chance. Marbee asks for strong evidence, because people look at results many times. Let it run longer before you decide.</p>}
      {e.verdict === 'worse' && <p className="relative border-t border-white/10 bg-black/20 px-6 py-3 text-sm font-medium text-red-200">Pause the policy and check its offers and numbers.</p>}
    </section>
  );
}

function Health({ r }: { r: Results }) {
  const h = r.health; const m = h.model; const stale = h.last_purchase_at ? (Date.now() - new Date(h.last_purchase_at).getTime()) / 864e5 > 3 : true;
  const rows: Array<[boolean, string]> = [
    [h.purchase_role, h.purchase_role ? 'Marbee knows which event is a purchase' : 'Marbee does not know which event is a purchase. Set it up under Audience; until then nothing can be learned.'],
    [!stale, h.last_purchase_at ? `Last purchase arrived on ${day(h.last_purchase_at)}${stale ? '. Without new purchases, results stay unknown' : ''}` : 'No purchases have arrived yet'],
    [h.no_control === 0, h.no_control === 0 ? 'Every live policy has a control group' : `${h.no_control} live ${h.no_control === 1 ? 'policy has' : 'policies have'} no control group, so the engine can learn little and cannot show its effect`],
    [h.learned, h.learned ? `Learning from ${num(h.finished)} finished decisions` : `Still using starting assumptions (${num(h.finished)} finished decisions)`],
    [m?.status === 'active', m?.status === 'active' ? `Trained model in use since ${day(m.trained_at)}: ${percent(1 - m.metrics.error_new / m.metrics.error_before)} less error on ${num(m.metrics.tested)} test decisions` : m ? `The latest trained model (${day(m.trained_at)}) was not better, so the simpler method is used` : 'No trained model yet. Marbee tries every night once there are 500 finished decisions with 150 orders, and 50 people left alone by chance'],
  ];
  return (
    <Panel icon={HeartPulse} tone="rose" title="Is it working well?" subtitle="What the engine needs to learn"><ul className="divide-y divide-slate-100">{rows.map(([ok, text]) => (
      <li key={text} className="flex items-start gap-3 px-5 py-3 text-sm text-slate-700"><span aria-hidden className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${ok ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-800'}`}>{ok ? '✓' : '!'}</span><span><span className="sr-only">{ok ? 'Good: ' : 'Attention: '}</span>{text}</span></li>))}</ul></Panel>
  );
}
