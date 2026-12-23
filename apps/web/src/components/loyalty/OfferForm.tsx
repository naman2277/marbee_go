import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarDays, Gift, Palette, Plus, ShieldCheck, Ticket, Trash2, Users } from 'lucide-react';
import { Button } from '@/components/ui';
import { useAuth } from '@/contexts/AuthContext';
import { PERMISSIONS } from '@/lib/permissions';
import { fetchAudiences } from '@/lib/audiences';
import { fetchLoyaltyPrograms, fetchLoyaltyTiers } from '@/lib/loyalty';
import { OFFER_TYPE_LABELS, type LoyaltyOffer, type OfferType } from '@/lib/loyalty-types';
import { ELIGIBILITY_FIELDS, EMPTY_ELIGIBILITY, FIELD_GROUPS, eligibilityFromOffer, eligibilityToRules, needsValue, newRule, operatorsForField, type EligibilityOperator, type OfferEligibility } from '@/lib/offer-eligibility';
import { OFFER_CHANNEL_GROUPS, formatOfferValue, offerChannelLabel, placementOptionsForChannel, saveOffer } from '@/lib/offers';
import { Dialog, ErrorState, Field, NumberField, Status, day, inputClass, money } from './kit';
import { Choice, Group, OFFER_LOOK, OfferArt } from './visuals';

const NEEDS_COST: OfferType[] = ['cashback', 'bogo', 'bundle', 'tier_upgrade', 'custom'];
const str = (n: number | null | undefined) => (n === null || n === undefined ? '' : String(n));
const n = (v: string) => (v === '' ? null : Number(v));
/** 0 means "no limit" in older offers. */
const limit = (v: string) => (Number(v) > 0 ? Number(v) : null);

export function OfferForm({ offer: o, onClose }: { offer: LoyaltyOffer | null; onClose: () => void }) {
  const { tenantId, environment, hasPermission } = useAuth(); const qc = useQueryClient(); const canPublish = hasPermission(PERMISSIONS.LOYALTY_PUBLISH);
  const [f, setF] = useState({
    name: o?.name ?? '', description: o?.description ?? '', type: o?.offerType ?? 'discount_percent' as OfferType, value: str(o?.offerValue), max: str(o?.maxDiscount), min: str(o?.minPurchase), cost: str(o?.costPerUse), channel: o?.channel ?? 'any', placement: o?.placement ?? 'any',
    starts: o?.startsAt?.slice(0, 10) ?? '', ends: o?.endsAt?.slice(0, 10) ?? '', budget: str(o?.budgetTotal), uses: str(o?.maxRedemptions), per: str(o?.maxPerCustomer), gap: str(o?.frequencyCapHours), priority: String(o?.priority ?? 50), stacking: o?.stackingMode ?? 'exclusive' as const,
    tags: (o?.tags ?? []).join(', '), image: o?.imageUrl ?? '', terms: o?.termsAndConditions ?? '', how: o?.redemptionInstructions ?? '', cta: o?.ctaParams[0]?.label ?? '', link: o?.ctaParams[0]?.value ?? '',
  });
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));
  const [who, setWho] = useState<OfferEligibility>(() => (o ? eligibilityFromOffer(o) : EMPTY_ELIGIBILITY));
  const audiences = useQuery({ queryKey: ['audiences', tenantId, environment], queryFn: () => fetchAudiences(tenantId, environment) });
  const tiers = useQuery({ queryKey: ['offer-tiers', tenantId, environment], queryFn: async () => (await Promise.all((await fetchLoyaltyPrograms(tenantId, environment)).map((p) => fetchLoyaltyTiers(p.id)))).flat() });
  const save = useMutation({
    mutationFn: (status: LoyaltyOffer['status']) => saveOffer({
      tenantId, environment, id: o?.id, programId: o?.programId, name: f.name.trim(), slug: o?.slug ?? (`${f.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'offer'}-${crypto.randomUUID().slice(0, 4)}`), description: f.description.trim(), offerType: f.type, offerValue: Number(f.value || 0),
      maxDiscount: f.type === 'discount_percent' ? limit(f.max) : null, minPurchase: limit(f.min), costPerUse: n(f.cost), maxPerCustomer: limit(f.per), channel: f.channel, placement: f.placement, status, priority: Math.round(Number(f.priority || 50)), stackingMode: f.stacking,
      startsAt: f.starts ? new Date(`${f.starts}T00:00:00`).toISOString() : null, endsAt: f.ends ? new Date(`${f.ends}T23:59:59`).toISOString() : null, budgetTotal: limit(f.budget), maxRedemptions: limit(f.uses), frequencyCapHours: limit(f.gap),
      audienceId: who.audienceId, requiredTierSlug: who.requiredTierSlug, eligibilityRules: eligibilityToRules(who), tags: f.tags.split(',').map((t) => t.trim()).filter(Boolean), imageUrl: f.image || null, thumbnailUrl: o?.thumbnailUrl, termsAndConditions: f.terms || null,
      ctaParams: f.cta ? [{ ...(o?.ctaParams[0] ?? { id: crypto.randomUUID(), type: 'link' }), label: f.cta, value: f.link }, ...(o?.ctaParams.slice(1) ?? [])] : [], redemptionType: o?.redemptionType, redemptionInstructions: f.how || null, targetIndustry: o?.targetIndustry, previous: o ?? undefined,
    }),
    onSuccess: () => { for (const k of ['loyalty-offers', 'loyalty-overview']) void qc.invalidateQueries({ queryKey: [k] }); onClose(); },
  });
  const rule = (id: string, p: Partial<OfferEligibility['rules'][number]>) => setWho((w) => ({ ...w, rules: w.rules.map((r) => (r.id === id ? { ...r, ...p } : r)) }));
  const noValue = f.type === 'free_shipping' || f.type === 'bogo';
  const wrongDates = Boolean(f.starts && f.ends && f.ends < f.starts); const badRule = who.rules.some((r) => needsValue(r.operator) && !r.value.trim());
  const ready = f.name.trim() && (noValue || Number(f.value) > 0) && !wrongDates && !badRule && !save.isPending; const live = o?.status === 'active';
  const grid = 'grid gap-4 sm:grid-cols-2';
  return (
    <Dialog full icon={Gift} preview={<div className="space-y-4">
      <p className="text-sm font-semibold text-slate-900">What the customer sees</p>
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"><OfferArt tall type={f.type} image={f.image || null} value={noValue || Number(f.value) > 0 ? formatOfferValue({ offerType: f.type, offerValue: Number(f.value || 0) }) : '…'} />
        <div className="space-y-2 p-4"><p className="font-semibold text-slate-900">{f.name || 'Name of the offer'}</p>{f.description && <p className="text-sm text-slate-600">{f.description}</p>}{f.cta && <p className="rounded-lg bg-brand-600 px-4 py-2 text-center text-sm font-semibold text-white">{f.cta}</p>}
          <p className="text-xs text-slate-600">{Number(f.min) > 0 ? `Orders from ${money(f.min)}. ` : ''}{f.type === 'discount_percent' && Number(f.max) > 0 ? `At most ${money(f.max)} off. ` : ''}{f.ends && !wrongDates ? `Until ${day(f.ends)}.` : ''}</p></div></div>
      <div className="rounded-2xl border border-slate-200 bg-white p-4 text-sm"><p className="mb-2 font-semibold text-slate-900">In short</p><ul className="space-y-2 text-slate-700">
        <li className="flex gap-2"><Users aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" />{who.audienceId || who.requiredTierSlug || who.rules.length ? 'Only customers who match your rules' : 'Every customer may get it'}</li>
        <li className="flex gap-2"><ShieldCheck aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" />{Number(f.budget) > 0 ? `Never costs more than ${money(f.budget)}` : 'No budget limit is set'}</li>
        <li className="flex gap-2"><CalendarDays aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" /><span>Starts: {f.starts ? day(f.starts) : 'now'}<br />Ends: {f.ends ? day(f.ends) : 'when you pause it'}</span></li>
        <li className="flex gap-2"><Gift aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" />{offerChannelLabel(f.channel)}</li></ul></div></div>} title={o ? o.name : 'Create offer'} description={o ? undefined : 'It is not given to anyone until you make it live.'} onClose={onClose} footer={<>
      <Button variant="secondary" onClick={onClose}>Cancel</Button>
      {live ? <Button disabled={!ready} onClick={() => save.mutate('active')}>{save.isPending ? 'Saving…' : 'Save changes'}</Button> : <><Button variant="secondary" disabled={!ready} onClick={() => save.mutate(o?.status ?? 'draft')}>Save{o ? '' : ' as draft'}</Button><Button disabled={!ready || !canPublish} title={canPublish ? undefined : 'You need permission to publish'} onClick={() => save.mutate('active')}>{save.isPending ? 'Saving…' : 'Save and make live'}</Button></>}</>}>
      <div className="space-y-5">
        <Group icon={Gift} title="The offer" hint="What the customer gets"><div className="space-y-4">
          <div className="flex items-end gap-3"><Field label="Name" className="flex-1">{(id) => <input id={id} className={inputClass} value={f.name} maxLength={120} onChange={(e) => set({ name: e.target.value })} />}</Field>{o && <div className="pb-2.5"><Status value={o.status} /></div>}</div>
          <div role="group" aria-label="Type" className="grid grid-cols-2 gap-2 sm:grid-cols-3">{(Object.entries(OFFER_TYPE_LABELS) as Array<[OfferType, string]>).map(([k, l]) => <Choice key={k} icon={OFFER_LOOK[k].icon} label={l} on={f.type === k} onClick={() => set({ type: k })} />)}</div>
          <div className={grid}>
            {!noValue && <NumberField label={f.type === 'points_bonus' ? 'Bonus points' : 'Value'} value={f.value} onChange={(value) => set({ value })} suffix={f.type === 'discount_percent' ? '%' : f.type === 'points_bonus' ? 'points' : undefined} prefix={['discount_fixed', 'cashback'].includes(f.type) ? '₹' : undefined} hint={f.type === 'points_bonus' ? 'Given after the customer orders' : undefined} />}
            {f.type === 'discount_percent' && <NumberField label="Largest discount" prefix="₹" placeholder="No maximum" value={f.max} onChange={(max) => set({ max })} />}
            <NumberField label="Smallest order" prefix="₹" placeholder="No minimum" value={f.min} onChange={(min) => set({ min })} />
            <NumberField label="What one use costs you" prefix="₹" value={f.cost} placeholder={NEEDS_COST.includes(f.type) ? 'Needed' : 'Worked out for you'} onChange={(cost) => set({ cost })} hint={NEEDS_COST.includes(f.type) ? 'Without it, the decision engine cannot give this offer' : 'Leave empty unless you know better'} />
          </div>
          <Field label="Description">{(id) => <textarea id={id} rows={2} className={`${inputClass} h-auto py-2`} value={f.description} onChange={(e) => set({ description: e.target.value })} />}</Field>
          <p className="flex items-start gap-2 rounded-xl border border-violet-100 bg-violet-50 p-3 text-sm text-slate-700"><Ticket aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-violet-600" /><span>{o?.voucherCampaignId ? 'This offer comes with a voucher code. ' : 'Should each customer get their own code? '}<Link to="/loyalty/coupons" className="font-medium text-brand-600 hover:underline">{o?.voucherCampaignId ? 'See the voucher' : 'Link a voucher after saving'}</Link></span></p>
        </div></Group>
        <Group icon={ShieldCheck} tone="emerald" title="Limits" hint="When it runs and what it may cost"><div className={grid}>
          <Field label="Start date" hint="Empty = from now">{(id) => <input id={id} type="date" className={inputClass} value={f.starts} onChange={(e) => set({ starts: e.target.value })} />}</Field>
          <Field label="End date" hint={wrongDates ? 'The end date is before the start date' : 'Empty = until you pause it'}>{(id) => <input id={id} type="date" aria-invalid={wrongDates} className={inputClass} value={f.ends} onChange={(e) => set({ ends: e.target.value })} />}</Field>
          <NumberField label="Budget" prefix="₹" placeholder="No limit" value={f.budget} onChange={(budget) => set({ budget })} hint="Never passed: open offers are counted too" /><NumberField label="Uses in total" placeholder="No limit" value={f.uses} onChange={(uses) => set({ uses })} />
          <NumberField label="Uses per customer" placeholder="No limit" value={f.per} onChange={(per) => set({ per })} /><NumberField label="Not again within" suffix="hours" placeholder="0" value={f.gap} onChange={(gap) => set({ gap })} />
        </div></Group>
        <Group icon={Users} tone="sky" title="Who may get it" hint="Leave it open for everyone, or add rules">
          <div className={grid}>
            <Field label="Audience">{(id) => <select id={id} className={inputClass} value={who.audienceId ?? ''} onChange={(e) => setWho({ ...who, audienceId: e.target.value || null })}><option value="">Everyone</option>{(audiences.data ?? []).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>}</Field>
            <Field label="Loyalty tier">{(id) => <select id={id} className={inputClass} value={who.requiredTierSlug ?? ''} onChange={(e) => setWho({ ...who, requiredTierSlug: e.target.value || null })}><option value="">Any tier</option>{(tiers.data ?? []).map((t) => <option key={t.id} value={t.slug}>{t.name}</option>)}</select>}</Field>
          </div>
          <div className="mt-4 space-y-3">
            {who.rules.length > 1 && <Field label="Customers must match" className="max-w-xs">{(id) => <select id={id} className={inputClass} value={who.match} onChange={(e) => setWho({ ...who, match: e.target.value as 'all' | 'any' })}><option value="all">All rules</option><option value="any">At least one rule</option></select>}</Field>}
            {who.rules.map((r, i) => (
              <div key={r.id} className="flex flex-wrap items-center gap-2">
                <select aria-label={`Rule ${i + 1}: field`} className={`${inputClass} w-44`} value={ELIGIBILITY_FIELDS.some((x) => x.value === r.field) ? r.field : ''} onChange={(e) => rule(r.id, { field: e.target.value, operator: operatorsForField(e.target.value)[0].value, value: '' })}>
                  {!ELIGIBILITY_FIELDS.some((x) => x.value === r.field) && <option value="">{r.field} (not used)</option>}
                  {FIELD_GROUPS.map((g) => <optgroup key={g} label={g}>{ELIGIBILITY_FIELDS.filter((x) => x.group === g).map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}</optgroup>)}</select>
                <select aria-label={`Rule ${i + 1}: comparison`} className={`${inputClass} w-36`} value={r.operator} onChange={(e) => rule(r.id, { operator: e.target.value as EligibilityOperator })}>{operatorsForField(r.field).map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}</select>
                {needsValue(r.operator) && <input aria-label={`Rule ${i + 1}: value`} className={`${inputClass} w-44`} type={r.field === 'created_at' ? 'date' : 'text'} value={r.value} onChange={(e) => rule(r.id, { value: e.target.value })} />}
                <button type="button" aria-label={`Remove rule ${i + 1}`} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100" onClick={() => setWho({ ...who, rules: who.rules.filter((x) => x.id !== r.id) })}><Trash2 className="h-4 w-4" /></button>
              </div>))}
            <Button size="sm" variant="secondary" onClick={() => setWho({ ...who, rules: [...who.rules, newRule()] })}><Plus className="mr-1 h-4 w-4" />Add rule</Button>
          </div>
        </Group>
        <Group icon={Palette} tone="rose" title="Look and place" hint="Channel, picture, button and terms"><details open={Boolean(f.image || f.cta)}><summary className="cursor-pointer text-sm font-semibold text-brand-700">Show these settings</summary>
          <div className={`${grid} mt-4`}>
            <Field label="Channel">{(id) => <select id={id} className={inputClass} value={f.channel} onChange={(e) => set({ channel: e.target.value, placement: 'any' })}>{OFFER_CHANNEL_GROUPS.map((g) => <optgroup key={g.group} label={g.group}>{g.options.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}</optgroup>)}</select>}</Field>
            <Field label="Place">{(id) => <select id={id} className={inputClass} value={f.placement} onChange={(e) => set({ placement: e.target.value })}>{placementOptionsForChannel(f.channel).map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}</select>}</Field>
            <NumberField label="Priority" value={f.priority} onChange={(priority) => set({ priority })} hint="Decides only between equally good offers" />
            <Field label="With other offers">{(id) => <select id={id} className={inputClass} value={f.stacking} onChange={(e) => set({ stacking: e.target.value as typeof f.stacking })}><option value="exclusive">Not together</option><option value="stackable">May be combined</option></select>}</Field>
            <Field label="Button text">{(id) => <input id={id} className={inputClass} value={f.cta} placeholder="Shop now" onChange={(e) => set({ cta: e.target.value })} />}</Field><Field label="Button link">{(id) => <input id={id} type="url" className={inputClass} value={f.link} placeholder="https://" onChange={(e) => set({ link: e.target.value })} />}</Field>
            <Field label="Image address">{(id) => <input id={id} type="url" className={inputClass} value={f.image} placeholder="https://" onChange={(e) => set({ image: e.target.value })} />}</Field><Field label="Tags" hint="Separate with commas">{(id) => <input id={id} className={inputClass} value={f.tags} onChange={(e) => set({ tags: e.target.value })} />}</Field>
            <Field label="How to use it" className="sm:col-span-2">{(id) => <input id={id} className={inputClass} value={f.how} onChange={(e) => set({ how: e.target.value })} />}</Field>
            <Field label="Terms" className="sm:col-span-2">{(id) => <textarea id={id} rows={3} className={`${inputClass} h-auto py-2`} value={f.terms} onChange={(e) => set({ terms: e.target.value })} />}</Field>
          </div></details></Group>
        {save.isError && <ErrorState error={save.error} />}
      </div>
    </Dialog>
  );
}
