import type { ReactNode } from 'react';
import { Badge, Card } from '@/components/ui';
import { LEVELS, STAGES, channelLabel, type Decision } from '@/lib/decisions';
import { money, percent } from './kit';

/** One decision in plain words: what, why, why not the others, and which data was used. */
export function DecisionCard({ decision: d, footer }: { decision: Decision; footer?: ReactNode }) {
  const none = d.action === 'none';
  const k = d.known;
  const known: Array<[string, ReactNode]> = [
    ['Orders', k.orders ?? 'Unknown'], ['Last order', k.days_since_order !== undefined ? `${k.days_since_order} days ago` : k.orders === 0 ? 'Never' : 'Unknown'],
    ['Expected order value', d.order_value === null ? 'Unknown' : money(d.order_value)], ['Points', k.member ? String(k.points ?? 0) : 'Not a member'], ['Tier', k.tier ?? '—'],
    ['Orders with a voucher', k.discount_share !== undefined ? percent(Number(k.discount_share), 0) : 'Unknown'], ['Actions, last 30 days', k.actions_30d ?? 0],
  ];
  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 px-6 py-5">
        <div>
          <p className="text-sm text-slate-600">Best next action</p>
          <h3 className="mt-0.5 text-xl font-bold text-slate-900">{d.title}{d.offer && !d.title.toLowerCase().includes(d.offer.text.toLowerCase()) && <span className="ml-2 text-base font-medium text-slate-600">{d.offer.text}</span>}</h3>
          <p className="mt-1 text-sm text-slate-700">{d.reason_text}.</p>
          {d.is_control && d.intended && <p className="mt-1 text-sm text-slate-600">Outside the control group the action would be: {d.intended}.</p>}
        </div>
        <div className="flex flex-wrap gap-2"><Badge variant="info">{STAGES[d.stage] ?? d.stage}</Badge><Badge variant={d.level === 'model' ? 'success' : 'neutral'}>{LEVELS[d.level]}</Badge></div>
      </div>
      <div className="grid gap-6 px-6 py-5 xl:grid-cols-2">
        <section>
          <h4 className="mb-2 text-sm font-semibold text-slate-900">Why</h4>
          <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700">
            {d.facts.map((f) => <li key={f}>{f}</li>)}
            {!none && d.chance_with !== null && d.chance_without !== null && <li>Estimated chance of an order in {d.window_days} days: {percent(d.chance_without)} without, {percent(d.chance_with)} with this action</li>}
            {!none && d.expected_gain !== null && <li>Expected gain: {money(d.expected_gain)} per customer</li>}
            {!none && d.channel && <li>Channel: {channelLabel(d.channel)}</li>}
            {d.offer?.needs_voucher && !d.voucher_code && <li>The customer gets their own code when this is sent</li>}
            {d.voucher_code && <li>Code: <code className="font-mono">{d.voucher_code}</code></li>}
          </ul>
          <p className="mt-3 rounded-lg bg-slate-50 p-3 text-xs text-slate-600">{d.level_text}.{d.confidence !== null && ` Confidence that this is right: ${percent(d.confidence, 0)}.`}</p>
        </section>
        <section>
          <h4 className="mb-2 text-sm font-semibold text-slate-900">Data used</h4>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-sm">{known.map(([l, v]) => <div key={l} className="contents"><dt className="text-slate-600">{l}</dt><dd className="text-right font-medium tabular-nums text-slate-900">{v}</dd></div>)}</dl>
        </section>
      </div>
      {d.others.length > 0 && (
        <details className="border-t border-slate-100 px-6 py-4">
          <summary className="cursor-pointer text-sm font-medium text-slate-800">Why not the other {d.others.length === 1 ? 'action' : `${d.others.length} actions`}</summary>
          <ul className="mt-3 divide-y divide-slate-100 text-sm">{d.others.map((o) => <li key={o.arm} className="flex flex-wrap justify-between gap-x-6 gap-y-1 py-2"><span className="font-medium text-slate-900">{o.name}</span><span className="text-slate-600">{o.reason_text}</span></li>)}</ul>
        </details>
      )}
      {footer && <div className="border-t border-slate-100 px-6 py-4">{footer}</div>}
    </Card>
  );
}
