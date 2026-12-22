import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui';
import { useAuth } from '@/contexts/AuthContext';
import { PERMISSIONS } from '@/lib/permissions';
import { fetchOffers, formatOfferValue } from '@/lib/offers';
import { ACTIONS, CHANNELS, GOALS, deletePolicy, savePolicy, type Goal, type Policy } from '@/lib/decisions';
import { Check, Confirm, Dialog, ErrorState, Field, Loading, NumberField, Status, inputClass } from './kit';

const PCT = ['exploration_rate'];
const KEYS = ['typical_order_value', 'margin_pct', 'min_margin_pct', 'shipping_cost', 'max_actions', 'period_days', 'min_gap_hours', 'cooldown_days', 'holdout_percent', 'exploration_rate', 'window_days', 'reserve_days', 'min_gain'] as const;
type Key = (typeof KEYS)[number];

export function PolicyForm({ policy: p, onClose }: { policy: Policy | null; onClose: () => void }) {
  const { tenantId, environment, hasPermission } = useAuth(); const qc = useQueryClient(); const [remove, setRemove] = useState(false);
  const canPublish = hasPermission(PERMISSIONS.LOYALTY_PUBLISH);
  const [f, setF] = useState({ name: p?.name ?? '', goal: p?.goal ?? 'margin' as Goal, channel: p?.channel ?? 'any', actions: p?.allowed_actions ?? ACTIONS.map((a) => a.id as string), offers: p?.offer_ids ?? [], all: !(p?.offer_ids.length), status: p?.status ?? 'draft' });
  const [s, setS] = useState<Record<Key, string>>(() => {
    const from: Record<string, number> = p ? { min_gap_hours: p.settings.frequency_cap_hours, ...p.settings } : { holdout_percent: 10, exploration_rate: 0.1, max_actions: 4, period_days: 30, min_gap_hours: 24 };
    return Object.fromEntries(KEYS.map((k) => [k, from[k] === undefined || from[k] === null ? '' : String(PCT.includes(k) ? Math.round(from[k] * 1000) / 10 : from[k])])) as Record<Key, string>;
  });
  const field = (k: Key) => ({ value: s[k], onChange: (v: string) => setS((x) => ({ ...x, [k]: v })) });
  const offers = useQuery({ queryKey: ['loyalty-offers', tenantId, environment], queryFn: () => fetchOffers(tenantId, environment) });
  const live = (offers.data ?? []).filter((o) => o.status !== 'expired');
  const toggle = (list: string[], id: string, on: boolean) => (on ? [...list, id] : list.filter((x) => x !== id));
  const done = () => { void qc.invalidateQueries({ queryKey: ['decision-policies'] }); onClose(); };
  const save = useMutation({
    mutationFn: (status: Policy['status']) => savePolicy(tenantId, environment, p?.id ?? null, { name: f.name, goal: f.goal, channel: f.channel, allowed_actions: f.actions, offer_ids: f.all ? [] : f.offers, status, ...(p ? { slug: p.slug } : {}),
      settings: Object.fromEntries(KEYS.map((k) => [k, s[k] === '' ? null : PCT.includes(k) ? Number(s[k]) / 100 : Number(s[k])])) }), onSuccess: done });
  const del = useMutation({ mutationFn: () => deletePolicy(tenantId, environment, p!.id, p!.name), onSuccess: done });
  const ready = f.name.trim() && f.actions.length > 0 && (f.all || f.offers.length > 0) && !save.isPending;
  const h = 'mb-3 text-base font-semibold text-slate-900';
  return (
    <Dialog side title={p ? p.name : 'Create decision policy'} description="What the engine aims for, what it may do, and its limits" onClose={onClose} footer={<>
      {p && p.status !== 'active' && <Button variant="ghost" className="mr-auto text-red-700" onClick={() => setRemove(true)}>Delete</Button>}
      <Button variant="secondary" disabled={!ready} onClick={() => save.mutate(f.status === 'active' ? 'paused' : f.status)}>{f.status === 'active' ? 'Save and pause' : 'Save'}</Button>
      <Button disabled={!ready || !canPublish} title={canPublish ? undefined : 'You need permission to publish'} onClick={() => save.mutate('active')}>{save.isPending ? 'Saving…' : f.status === 'active' ? 'Save changes' : 'Save and make live'}</Button></>}>
      <div className="space-y-8">
        <section className="space-y-5">
          <div className="flex items-end gap-3"><Field label="Name" className="flex-1">{(id) => <input id={id} className={inputClass} value={f.name} maxLength={120} placeholder="For example: Win customers back" onChange={(e) => setF({ ...f, name: e.target.value })} />}</Field>{p && <div className="pb-2.5"><Status value={f.status} /></div>}</div>
          <Field label="Goal" hint={GOALS.find((g) => g.id === f.goal)?.hint}>{(id) => <select id={id} className={inputClass} value={f.goal} onChange={(e) => setF({ ...f, goal: e.target.value as Goal })}>{GOALS.map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}</select>}</Field>
        </section>
        <section>
          <h3 className={h}>Your numbers</h3>
          <div className="grid gap-4 sm:grid-cols-2">
            <NumberField label="Typical order" prefix="₹" {...field('typical_order_value')} hint="Used until 20 customers have bought" />
            <NumberField label="Margin on an order" suffix="%" {...field('margin_pct')} hint="Needed for the goal “profit”" />
            <NumberField label="Margin that must be left" suffix="%" {...field('min_margin_pct')} placeholder="No minimum" hint="An offer that leaves less is never given" />
            <NumberField label="Shipping costs you" prefix="₹" {...field('shipping_cost')} hint="Needed for free shipping offers" />
          </div>
        </section>
        <section>
          <h3 className={h}>What it may do</h3>
          <div className="grid sm:grid-cols-2">{ACTIONS.map((a) => <Check key={a.id} label={a.label} hint={a.hint} checked={f.actions.includes(a.id)} onChange={(on) => setF({ ...f, actions: toggle(f.actions, a.id, on) })} />)}</div>
          <p className="mt-2 px-2 text-xs text-slate-500">"Do nothing" is always possible, and often the best choice.</p>
          <div className="mt-4"><Check label="Use all live offers" checked={f.all} onChange={(all) => setF({ ...f, all })} /></div>
          {!f.all && (offers.isPending ? <Loading rows={2} /> : <div className="mt-1 max-h-56 overflow-y-auto rounded-lg border border-slate-200 p-1">{live.length === 0 ? <p className="p-3 text-sm text-slate-500">No offers yet.</p> : live.map((o) => <Check key={o.id} label={o.name} hint={`${formatOfferValue(o)}${o.status === 'active' ? '' : ' · not live'}`} checked={f.offers.includes(o.id)} onChange={(on) => setF({ ...f, offers: toggle(f.offers, o.id, on) })} />)}</div>)}
          <Field label="Channel" className="mt-4" hint="Permission and opt-outs are always checked">{(id) => <select id={id} className={inputClass} value={f.channel} onChange={(e) => setF({ ...f, channel: e.target.value })}>{CHANNELS.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select>}</Field>
        </section>
        <section>
          <h3 className={h}>Limits for each customer</h3>
          <div className="grid gap-4 sm:grid-cols-2">
            <NumberField label="At most" suffix="actions" {...field('max_actions')} placeholder="No limit" /><NumberField label="In" suffix="days" {...field('period_days')} placeholder="30" />
            <NumberField label="Time between two actions" suffix="hours" {...field('min_gap_hours')} placeholder="0" /><NumberField label="No discount after a purchase for" suffix="days" {...field('cooldown_days')} placeholder="0" />
          </div>
        </section>
        <section>
          <h3 className={h}>Learning and measuring</h3>
          <div className="grid gap-4 sm:grid-cols-2">
            <NumberField label="Control group" suffix="%" {...field('holdout_percent')} placeholder="0" hint="These customers get nothing, so you can see what the engine really adds. 0 to 50." />
            <NumberField label="Try other actions" suffix="%" {...field('exploration_rate')} placeholder="10" hint="Share of decisions used to learn. 0 to 20." />
          </div>
          <details className="mt-4"><summary className="cursor-pointer text-sm font-medium text-slate-700">Advanced</summary>
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              <NumberField label="An order counts within" suffix="days" {...field('window_days')} placeholder="7" /><NumberField label="Keep the budget for" suffix="days" {...field('reserve_days')} placeholder="14" hint="Personal codes keep it until the code ends" />
              <NumberField label="Smallest expected gain" prefix="₹" {...field('min_gain')} placeholder="0" hint="Below this, do nothing" />
            </div></details>
        </section>
        {save.isError && <ErrorState error={save.error} />}
      </div>
      {remove && <Confirm title="Delete this policy?" text="Its past decisions stay, but workflows that use it will stop deciding. This cannot be undone." action="Delete policy" busy={del.isPending} error={del.error} onConfirm={() => del.mutate()} onClose={() => setRemove(false)} />}
    </Dialog>
  );
}
