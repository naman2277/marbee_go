import type { ReactNode } from 'react';
import { Check, ChevronDown, Database, Lightbulb } from 'lucide-react';
import { LEVELS, STAGES, channelLabel, type Decision } from '@/lib/decisions';
import { money, percent } from './kit';
import { IconTile, actionLook } from './visuals';

/** One decision in plain words: what, why, why not the others, and which data was used. */
export function DecisionCard({ decision: d, footer, name }: { decision: Decision; footer?: ReactNode; name?: string }) {
  const none = d.action === 'none';
  const k = d.known;
  const known: Array<[string, ReactNode]> = [
    ['Orders', k.orders ?? 'Unknown'], ['Last order', k.days_since_order !== undefined ? `${k.days_since_order} days ago` : k.orders === 0 ? 'Never' : 'Unknown'],
    ['Expected order value', d.order_value === null ? 'Unknown' : money(d.order_value)], ['Points', k.member ? String(k.points ?? 0) : 'Not a member'], ['Tier', k.tier ?? '—'],
    ['Orders with a voucher', k.discount_share !== undefined ? percent(Number(k.discount_share), 0) : 'Unknown'], ['Actions, last 30 days', k.actions_30d ?? 0],
  ];
  const Icon = actionLook(d.action).icon; const chances = !none && d.chance_with !== null && d.chance_without !== null; const most = Math.max(d.chance_with ?? 0, d.chance_without ?? 0, 0.0001);
  const why = [...d.facts, ...(!none && d.channel ? [`Channel: ${channelLabel(d.channel)}`] : []), ...(d.offer?.needs_voucher && !d.voucher_code ? ['The customer gets their own code when this is sent'] : [])];
  return (
    <article className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className={`relative overflow-hidden bg-gradient-to-r p-6 text-white ${none ? 'from-slate-800 to-slate-950' : 'from-emerald-950 via-slate-950 to-indigo-950'}`}>
        <span aria-hidden className={`absolute -right-10 -top-20 h-56 w-56 rounded-full blur-3xl ${none ? 'bg-slate-500/20' : 'bg-emerald-500/20'}`} />
        <div className="relative flex flex-wrap items-start gap-4">
          <span aria-hidden className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-white/10 ring-1 ring-white/20"><Icon className="h-7 w-7" /></span>
          <div className="min-w-0 flex-1 basis-64"><p className="text-sm font-medium text-emerald-200">Best next action{name && <> for {name}</>}</p>
            <h3 className="mt-0.5 text-2xl font-bold tracking-tight">{d.title}{d.offer && !d.title.toLowerCase().includes(d.offer.text.toLowerCase()) && <span className="ml-2 text-lg font-medium text-white/80">{d.offer.text}</span>}</h3>
            <p className="mt-1.5 text-sm text-slate-200">{d.reason_text}.</p>
            {d.is_control && d.intended && <p className="mt-1 text-sm text-slate-300">Outside the control group the action would be: {d.intended}.</p>}
            <div className="mt-3 flex flex-wrap gap-2 text-xs font-semibold"><span className="rounded-full bg-white/10 px-2.5 py-1 ring-1 ring-white/20">Customer: {STAGES[d.stage] ?? d.stage}</span><span className="rounded-full bg-white/10 px-2.5 py-1 ring-1 ring-white/20">Based on: {LEVELS[d.level].toLowerCase()}</span>{d.explored && <span className="rounded-full bg-white/10 px-2.5 py-1 ring-1 ring-white/20">Tried to learn</span>}</div></div>
          {!none && d.expected_gain !== null && <div className="rounded-2xl bg-white/10 px-5 py-3 text-right ring-1 ring-white/20"><p className="text-xs font-medium text-emerald-200">Expected gain</p><p className="text-3xl font-bold">{money(d.expected_gain)}</p><p className="text-xs text-slate-300">for this customer</p></div>}
        </div>
      </div>
      {chances && <section className="border-b border-slate-100 px-6 py-5"><h4 className="mb-3 text-sm font-semibold text-slate-900">Estimated chance of an order in {d.window_days} days</h4>
        <div className="space-y-3">{([['With this action', d.chance_with!, 'bg-brand-600'], ['Left alone', d.chance_without!, 'bg-slate-400']] as const).map(([l, v, c]) => <div key={l} className="grid grid-cols-[8rem_1fr_3.5rem] items-center gap-3 text-sm"><span className="text-slate-700">{l}</span><span aria-hidden className="h-3 rounded-full bg-slate-100"><span className={`block h-3 rounded-full ${c}`} style={{ width: `${(v / most) * 100}%` }} /></span><span className="text-right font-bold tabular-nums text-slate-900">{percent(v)}</span></div>)}</div></section>}
      <div className="grid gap-6 px-6 py-5 xl:grid-cols-2">
        <section><h4 className="mb-3 flex items-center gap-2 text-sm font-semibold text-slate-900"><Lightbulb aria-hidden className="h-4 w-4 text-amber-500" />Why</h4>
          <ul className="space-y-2 text-sm text-slate-700">{why.map((f) => <li key={f} className="flex gap-2.5"><Check aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />{f}</li>)}{d.voucher_code && <li className="flex gap-2.5"><Check aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" /><span>Code: <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono">{d.voucher_code}</code></span></li>}</ul>
          <div className="mt-4 rounded-xl bg-slate-50 p-3 text-xs text-slate-600">{d.level_text}.{d.confidence !== null && <div className="mt-2"><div className="mb-1 flex justify-between"><span>Confidence that this is right</span><strong className="tabular-nums text-slate-900">{percent(d.confidence, 0)}</strong></div><div aria-hidden className="h-1.5 rounded-full bg-slate-200"><div className="h-1.5 rounded-full bg-slate-600" style={{ width: `${d.confidence * 100}%` }} /></div></div>}</div></section>
        <section><h4 className="mb-3 flex items-center gap-2 text-sm font-semibold text-slate-900"><Database aria-hidden className="h-4 w-4 text-sky-600" />Data used</h4>
          <dl className="grid grid-cols-2 gap-2">{known.map(([l, v]) => <div key={l} className="rounded-xl border border-slate-200 px-3 py-2"><dt className="text-xs text-slate-600">{l}</dt><dd className="mt-0.5 truncate text-sm font-semibold text-slate-900">{v}</dd></div>)}</dl></section>
      </div>
      {d.others.length > 0 && (
        <details className="group border-t border-slate-100" open={d.others.length <= 4}>
          <summary className="flex cursor-pointer list-none items-center justify-between px-6 py-4 text-sm font-semibold text-slate-900 hover:bg-slate-50">Why not the other {d.others.length === 1 ? 'action' : `${d.others.length} actions`}<ChevronDown aria-hidden className="h-4 w-4 text-slate-500 transition group-open:rotate-180" /></summary>
          <ul className="space-y-2 px-6 pb-5 text-sm">{d.others.map((o) => { const look = actionLook(o.arm.endsWith('_nudge') ? o.arm : 'offer'); return <li key={o.arm} className="flex items-center gap-3 rounded-xl bg-slate-50 p-3"><IconTile icon={look.icon} tone="slate" className="h-8 w-8" /><span className="flex-1 font-medium text-slate-900">{o.name}</span><span className="text-right text-slate-600">{o.reason_text}</span></li>; })}</ul>
        </details>
      )}
      {footer && <div className="border-t border-slate-100 bg-slate-50 px-6 py-3">{footer}</div>}
    </article>
  );
}
