import { useMutation, useQuery } from '@tanstack/react-query';
import { Button, Card } from '@/components/ui';
import { ErrorState, Field, inputClass } from '@/components/loyalty/kit';
import { fetchPolicies } from '@/lib/decisions';
import { fetchOffers, formatOfferValue } from '@/lib/offers';
import { previewOffer, type BroadcastFilter, type BroadcastOfferChoice } from '@/lib/web-push-broadcasts';

const TOKENS: Array<[string, string]> = [['{{offer_text}}', 'Offer, for example 10% off'], ['{{offer_name}}', 'Offer name'], ['{{voucher_code}}', 'Their own code'], ['{{voucher_expires}}', 'Last day of the code'], ['{{first_name|there}}', 'First name']];

/** Broadcast → an offer for each customer, chosen by the decision engine or fixed (SQL 204). */
export function BroadcastOffer({ tenantId, environment, value: v, onChange, payload, filter, onToken }: {
  tenantId: string; environment: string; value: BroadcastOfferChoice | null; onChange: (v: BroadcastOfferChoice | null) => void; payload: Record<string, unknown>; filter: BroadcastFilter; onToken: (t: string) => void;
}) {
  const policies = useQuery({ queryKey: ['decision-policies', tenantId, environment], queryFn: () => fetchPolicies(tenantId, environment), enabled: v?.mode === 'engine' });
  const offers = useQuery({ queryKey: ['loyalty-offers', tenantId, environment], queryFn: () => fetchOffers(tenantId, environment), enabled: v?.mode === 'fixed' });
  const live = (policies.data ?? []).filter((p) => p.status === 'active'); const liveOffers = (offers.data ?? []).filter((o) => o.status === 'active');
  const check = useMutation({ mutationFn: () => previewOffer(tenantId, environment, payload, v!, filter) }); const c = check.data;
  const mode = (m: string) => { check.reset(); onChange(m ? { mode: m as BroadcastOfferChoice['mode'], policy_slug: '', offer_id: '', without_offer: v?.without_offer ?? 'skip', plain: v?.plain ?? { title: '', body: '' } } : null); };
  const set = (p: Partial<BroadcastOfferChoice>) => { check.reset(); onChange({ ...v!, ...p }); };
  return (
    <Card className="space-y-4 p-4">
      <Field label="Offer">{(id) => <select id={id} className={inputClass} value={v?.mode ?? ''} onChange={(e) => mode(e.target.value)}><option value="">No offer</option><option value="engine">Let Marbee choose the best offer for each customer</option><option value="fixed">One offer for everyone who may have it</option></select>}</Field>
      {v && (<>
        {v.mode === 'engine' ? (
          <Field label="Decision policy" hint={policies.isSuccess && !live.length ? 'No live policy yet. Create one under Loyalty, Decision engine.' : undefined}>{(id) => <select id={id} className={inputClass} value={v.policy_slug} onChange={(e) => set({ policy_slug: e.target.value })}><option value="">Choose a policy</option>{live.map((p) => <option key={p.id} value={p.slug}>{p.name}</option>)}</select>}</Field>
        ) : (
          <Field label="Which offer" hint={offers.isSuccess && !liveOffers.length ? 'No live offer yet.' : undefined}>{(id) => <select id={id} className={inputClass} value={v.offer_id} onChange={(e) => set({ offer_id: e.target.value })}><option value="">Choose an offer</option>{liveOffers.map((o) => <option key={o.id} value={o.id}>{o.name} ({formatOfferValue(o)})</option>)}</select>}</Field>)}
        {(policies.isError || offers.isError) && <ErrorState error={policies.error ?? offers.error} />}
        <div><p className="mb-1.5 text-sm font-medium text-slate-700">Add to the text</p><div className="flex flex-wrap gap-2">{TOKENS.map(([t, l]) => <Button key={t} size="sm" variant="secondary" title={t} onClick={() => onToken(t)}>{l}</Button>)}</div></div>
        <Field label="Customers without an offer" hint="Also the control group, and visitors Marbee does not know">{(id) => <select id={id} className={inputClass} value={v.without_offer} onChange={(e) => set({ without_offer: e.target.value as 'skip' | 'plain' })}><option value="skip">Do not send them anything</option><option value="plain">Send a message without an offer</option></select>}</Field>
        {v.without_offer === 'plain' && <div className="grid gap-3 sm:grid-cols-2"><Field label="Their title">{(id) => <input id={id} className={inputClass} maxLength={120} value={v.plain.title} onChange={(e) => set({ plain: { ...v.plain, title: e.target.value } })} />}</Field><Field label="Their text">{(id) => <input id={id} className={inputClass} maxLength={300} value={v.plain.body} onChange={(e) => set({ plain: { ...v.plain, body: e.target.value } })} />}</Field></div>}
        <Button size="sm" variant="secondary" disabled={check.isPending || !(v.mode === 'engine' ? v.policy_slug : v.offer_id)} onClick={() => check.mutate()}>{check.isPending ? 'Checking…' : 'Check with 100 customers'}</Button>
        {check.isError && <ErrorState error={check.error} />}
        {c?.problem && <p role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">{c.problem}</p>}
        {c && !c.problem && (
          <div role="status" className="space-y-2 rounded-lg bg-slate-50 p-3 text-sm text-slate-700">
            {c.checked === 0 ? <p>No known customers in this audience, so nobody can get an offer.</p> : <p><strong>{c.with_offer} of {c.checked}</strong> checked customers would get an offer now{c.control > 0 && `; ${c.control} are in the control group`}. Nothing was sent.</p>}
            {(c.empty_token ?? 0) > 0 && <p className="text-amber-800">{c.empty_token} have an offer without a code, so your text cannot be filled for them. They count as “without an offer”.</p>}
            {c.offers.map((o) => <p key={o.name}>{o.n} × {o.name}</p>)}
            {c.examples[0] && <p className="rounded-lg border border-slate-200 bg-white p-2"><span className="block font-semibold text-slate-900">{c.examples[0].title}</span>{c.examples[0].body}</p>}
            {c.reasons.length > 0 && <details><summary className="cursor-pointer">Why not the others</summary><ul className="mt-1 list-disc pl-5">{c.reasons.map((r) => <li key={r.text}>{r.n} × {r.text}</li>)}</ul></details>}
          </div>)}
      </>)}
    </Card>
  );
}

/** What still stops this broadcast from being sent. */
export function offerProblem(v: BroadcastOfferChoice | null, payload: Record<string, unknown>): string | false {
  if (!v) return false;
  if (v.mode === 'engine' ? !v.policy_slug : !v.offer_id) return v.mode === 'engine' ? 'Choose a decision policy' : 'Choose an offer';
  if (v.without_offer === 'plain' && !v.plain.title.trim()) return 'Write a title for customers without an offer';
  if (!/\{\{\s*(offer_|voucher_)/.test(`${payload.title} ${payload.body}`)) return 'Mention the offer in the title or text (use the buttons under “Add to the text”)';
  return false;
}
