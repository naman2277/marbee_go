import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Card, CardHeader, EmptyState } from '@/components/ui';
import { useAuth } from '@/contexts/AuthContext';
import { fetchDecisions, fetchResults, type Policy, type Results } from '@/lib/decisions';
import { DecisionList } from './DecisionList';
import { ErrorState, Field, Kpi, Loading, day, inputClass, money, num, percent, td, th } from './kit';

const points = (v: number) => `${v > 0 ? '+' : ''}${(v * 100).toFixed(1)} points`;
const rupees = (v: number) => `${v < 0 ? '−' : '+'}${money(Math.abs(v))}`;

export function DecisionResults({ policies }: { policies: Policy[] }) {
  const { tenantId, environment } = useAuth(); const [policy, setPolicy] = useState(''); const [days, setDays] = useState(90);
  const res = useQuery({ queryKey: ['decision-results', tenantId, environment, policy, days], queryFn: () => fetchResults(tenantId, environment, policy || null, days) });
  const recent = useQuery({ queryKey: ['decisions', tenantId, environment, policy], queryFn: () => fetchDecisions(tenantId, environment, null, policy || null, 50) });
  const r = res.data;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap gap-3">
        <Field label="Policy" className="w-64">{(id) => <select id={id} className={inputClass} value={policy} onChange={(e) => setPolicy(e.target.value)}><option value="">All policies</option>{policies.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}</Field>
        <Field label="Period" className="w-44">{(id) => <select id={id} className={inputClass} value={days} onChange={(e) => setDays(Number(e.target.value))}>{[7, 30, 90, 180, 365].map((d) => <option key={d} value={d}>Last {d} days</option>)}</select>}</Field>
      </div>
      {res.isPending ? <Loading /> : res.isError ? <ErrorState error={res.error} onRetry={() => void res.refetch()} /> : r && (<>
        <Effect r={r} />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Kpi label="Decisions" value={num(r.decisions)} hint={`${num(r.nothing)} times "do nothing" was best`} /><Kpi label="Actions given" value={num(r.given)} hint={`${num(r.control)} in the control group`} />
          <Kpi label="Offers used" value={num(r.used)} hint={r.given ? `${percent(r.used / r.given)} of the actions given` : undefined} /><Kpi label="Cost of used offers" value={money(r.cost)} />
        </div>
        {r.actions.length > 0 && (
          <Card className="overflow-x-auto">
            <CardHeader title="By action" subtitle="Orders after an action also include customers who would have ordered anyway. Only the comparison above shows what the engine added." />
            <table className="w-full min-w-[680px]">
              <thead className="border-y border-slate-200 bg-slate-50"><tr><th className={th}>Action</th>{['Given', 'Shown', 'Clicked', 'Used', 'Ordered in time'].map((h) => <th key={h} className={`${th} text-right`}>{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-slate-100">{r.actions.map((a) => <tr key={a.name}><td className={`${td} font-medium text-slate-900`}>{a.name}</td>{[num(a.given), num(a.shown), num(a.clicked), num(a.used), a.finished ? `${percent(a.ordered / a.finished)} of ${num(a.finished)}` : 'Not known yet'].map((v, i) => <td key={i} className={`${td} text-right tabular-nums`}>{v}</td>)}</tr>)}</tbody>
            </table>
          </Card>)}
        <Health r={r} />
      </>)}
      <section><h2 className="mb-3 text-base font-semibold text-slate-900">Latest decisions</h2>{recent.isPending ? <Loading /> : recent.isError ? <ErrorState error={recent.error} onRetry={() => void recent.refetch()} /> : <DecisionList rows={recent.data} showCustomer />}</section>
    </div>
  );
}

function Effect({ r }: { r: Results }) {
  const e = r.effect;
  if (!e.enough) return (
    <Card><EmptyState title="Not enough data yet to say what the engine adds" description={`This needs 100 people and 5 orders both with an action and in the control group, after the waiting time of the policy. Now: ${num(e.given_people)} people and ${num(e.given_orders)} orders with an action, ${num(e.control_people)} people and ${num(e.control_orders)} orders in the control group.`} /></Card>);
  const title = e.verdict === 'better' ? 'The engine brings extra orders' : e.verdict === 'worse' ? 'The engine brings fewer orders than doing nothing' : 'No clear difference yet';
  const max = Math.max(e.given_rate!, e.control_rate!, 0.0001);
  return (
    <Card>
      <CardHeader title={title} subtitle="Customers who got an action, against customers who would have got one but were left alone by chance (the control group)" />
      <div className="grid gap-8 p-6 md:grid-cols-2">
        <div className="space-y-4">{([['With an action', e.given_rate!, e.given_people, 'bg-brand-600'], ['Control group', e.control_rate!, e.control_people, 'bg-slate-400']] as const).map(([l, v, n, c]) => (
          <div key={l}><div className="flex justify-between text-sm"><span className="text-slate-700">{l} <span className="text-slate-500">({num(n)} people)</span></span><span className="font-semibold tabular-nums text-slate-900">{percent(v)} ordered</span></div>
            <div className="mt-1.5 h-2.5 rounded-full bg-slate-100"><div className={`h-2.5 rounded-full ${c}`} style={{ width: `${(v / max) * 100}%` }} /></div></div>))}</div>
        <dl className="space-y-3 text-sm">
          <div><dt className="text-slate-600">Difference in orders</dt><dd className="text-lg font-bold tabular-nums text-slate-900">{points(e.difference!)}</dd><dd className="text-xs text-slate-500">Very likely between {points(e.low!)} and {points(e.high!)}</dd></div>
          <div><dt className="text-slate-600">Difference in sales per person, after the cost of the offer</dt><dd className="text-lg font-bold tabular-nums text-slate-900">{rupees(e.money!)}</dd><dd className="text-xs text-slate-500">Very likely between {rupees(e.money_low!)} and {rupees(e.money_high!)}</dd></div>
        </dl>
      </div>
      {e.verdict === 'unclear' && <p className="border-t border-slate-100 px-6 py-4 text-sm text-slate-600">This can still be chance. Marbee asks for strong evidence, because people look at results many times. Let it run longer before you decide.</p>}
      {e.verdict === 'worse' && <p className="border-t border-slate-100 px-6 py-4 text-sm text-red-700">Pause the policy and check its offers and numbers.</p>}
    </Card>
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
    <Card><CardHeader title="Is it working well?" /><ul className="divide-y divide-slate-100">{rows.map(([ok, text]) => (
      <li key={text} className="flex items-start gap-3 px-6 py-3 text-sm text-slate-700"><span aria-hidden className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${ok ? 'bg-emerald-500' : 'bg-amber-500'}`} /><span><span className="sr-only">{ok ? 'Good: ' : 'Attention: '}</span>{text}</span></li>))}</ul></Card>
  );
}
