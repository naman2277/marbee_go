import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ticket } from 'lucide-react';
import { Button, Card, EmptyState } from '@/components/ui';
import { Check, Confirm, Dialog, ErrorState, Field, Kpi, Loading, NumberField, Pager, SectionHeader, Status, day, inputClass, money, num, td, th } from '@/components/loyalty/kit';
import { useAuth } from '@/contexts/AuthContext';
import { PERMISSIONS } from '@/lib/permissions';
import { fetchOffers } from '@/lib/offers';
import { deleteVoucher, fetchCodes, fetchVouchers, redeemCode, reverseRedemption, saveVoucher, uploadCodes, voucherText, type Voucher, type VoucherCode } from '@/lib/vouchers';

export function VouchersPage() {
  const { tenantId, environment, hasPermission } = useAuth(); const canEdit = hasPermission(PERMISSIONS.LOYALTY_WRITE);
  const [edit, setEdit] = useState<Voucher | 'new' | null>(null); const [codes, setCodes] = useState<Voucher | null>(null); const [check, setCheck] = useState(false);
  const q = useQuery({ queryKey: ['vouchers', tenantId, environment], queryFn: () => fetchVouchers(tenantId, environment), enabled: Boolean(tenantId) });
  const list = q.data ?? []; const sum = (k: 'issued' | 'redeemed' | 'revenue') => list.reduce((s, v) => s + Number(v[k] ?? 0), 0);
  return (
    <div>
      <SectionHeader title="Vouchers" description="Codes your customers use in your shop. Each customer can get a code of their own that works once."
        action={canEdit && <div className="flex gap-2"><Button variant="secondary" onClick={() => setCheck(true)}>Mark a code as used</Button><Button onClick={() => setEdit('new')}>Create voucher</Button></div>} />
      {q.isPending ? <Loading /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : list.length === 0 ? (
        <Card><EmptyState icon={Ticket} title="No vouchers yet" description="Create a voucher, link it to an offer, and Marbee gives each customer their own code." action={canEdit ? <Button variant="secondary" onClick={() => setEdit('new')}>Create voucher</Button> : undefined} /></Card>
      ) : (
        <div className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-3"><Kpi label="Codes given to customers" value={num(sum('issued'))} /><Kpi label="Codes used" value={num(sum('redeemed'))} hint={sum('issued') ? `${((sum('redeemed') / sum('issued')) * 100).toFixed(1)}% of codes given` : undefined} /><Kpi label="Order value with a code" value={money(sum('revenue'))} /></div>
          <Card className="overflow-x-auto">
            <table className="w-full min-w-[820px]">
              <thead className="border-b border-slate-200 bg-slate-50"><tr><th className={th}>Voucher</th><th className={th}>Codes</th><th className={th}>Offer</th><th className={`${th} text-right`}>Given</th><th className={`${th} text-right`}>Used</th><th className={th}>Ends</th><th className={th}>Status</th><th className={th}><span className="sr-only">Actions</span></th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {list.map((v) => (
                  <tr key={v.id} className="hover:bg-slate-50">
                    <td className={td}><button type="button" disabled={!canEdit} className="text-left font-medium text-brand-700 enabled:hover:underline" onClick={() => setEdit(v)}>{v.name}</button><span className="block text-xs text-slate-500">{voucherText(v)}{Number(v.min_cart_value) > 0 ? ` from ${money(v.min_cart_value)}` : ''}</span></td>
                    <td className={td}>{v.is_generic ? <code className="text-xs">{v.code_pattern}</code> : v.code_source === 'uploaded' ? <span>Your own list<span className={`block text-xs ${v.available === 0 ? 'font-medium text-amber-700' : 'text-slate-500'}`}>{num(v.available)} left</span></span> : 'One per customer'}</td>
                    <td className={td}>{v.offer_name ?? <span className="text-slate-500">Not linked</span>}</td>
                    <td className={`${td} text-right tabular-nums`}>{v.is_generic ? '—' : num(v.issued)}</td>
                    <td className={`${td} text-right tabular-nums`}>{num(v.redeemed)}{v.problems > 0 && <span className="block text-xs text-amber-700" title="Your shop accepted a code that was used, expired or over its limit">{v.problems} to check</span>}</td>
                    <td className={td}>{day(v.expires_at)}</td><td className={td}><Status value={v.status} /></td>
                    <td className={`${td} text-right`}>{!v.is_generic && <Button size="sm" variant="ghost" onClick={() => setCodes(v)}>See codes</Button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
          <p className="text-xs text-slate-500">Your shop must know the codes too. Upload codes made by your shop, or add Marbee's codes there. Used codes are read from your purchase events (coupon_code or discount_code).</p>
        </div>
      )}
      {edit && <VoucherForm voucher={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
      {codes && <CodesDialog voucher={codes} canEdit={canEdit} onClose={() => setCodes(null)} />}
      {check && <RedeemDialog onClose={() => setCheck(false)} />}
    </div>
  );
}

const TYPES: Record<string, Voucher['discount_type']> = { discount_percent: 'percentage', discount_fixed: 'fixed_amount', cashback: 'fixed_amount', free_shipping: 'free_shipping' };
const when = (v: string | null) => v?.slice(0, 10) ?? '';

function VoucherForm({ voucher: v, onClose }: { voucher: Voucher | null; onClose: () => void }) {
  const { tenantId, environment, hasPermission } = useAuth(); const qc = useQueryClient(); const [remove, setRemove] = useState(false);
  const [f, setF] = useState({ name: v?.name ?? '', kind: v?.is_generic ? 'shared' : v?.code_source === 'uploaded' ? 'uploaded' : 'marbee', pattern: v?.code_pattern ?? '', type: v?.discount_type ?? 'percentage' as Voucher['discount_type'], value: v ? String(Number(v.discount_value)) : '',
    min: Number(v?.min_cart_value) ? String(Number(v?.min_cart_value)) : '', cap: v?.max_discount_cap != null ? String(Number(v.max_discount_cap)) : '', per: String(v?.max_redemptions_per_customer ?? 1), total: v?.max_total_redemptions?.toString() ?? '', days: v?.valid_days?.toString() ?? '30', ends: when(v?.expires_at ?? null), offer: v?.offer_id ?? '', live: v ? v.status === 'active' : true });
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));
  const offers = useQuery({ queryKey: ['loyalty-offers', tenantId, environment], queryFn: () => fetchOffers(tenantId, environment) });
  const offer = offers.data?.find((o) => o.id === f.offer);
  const differs = offer && TYPES[offer.offerType] && (TYPES[offer.offerType] !== f.type || (f.type !== 'free_shipping' && Number(f.value) !== offer.offerValue));
  const done = () => { for (const k of ['vouchers', 'loyalty-offers']) void qc.invalidateQueries({ queryKey: [k] }); onClose(); };
  const n = (x: string) => (x === '' ? null : Number(x));
  const save = useMutation({
    mutationFn: () => saveVoucher(tenantId, environment, v?.id ?? null, { name: f.name, is_generic: f.kind === 'shared', code_source: f.kind === 'uploaded' ? 'uploaded' : 'marbee', code_pattern: f.pattern, discount_type: f.type, discount_value: n(f.value) ?? 0, min_cart_value: n(f.min) ?? 0,
      max_discount_cap: n(f.cap), max_redemptions_per_customer: n(f.per) ?? 1, max_total_redemptions: n(f.total), valid_days: n(f.days), expires_at: f.ends ? new Date(`${f.ends}T23:59:59`).toISOString() : null, offer_id: f.offer || null, status: f.live ? 'active' : v && v.status !== 'draft' ? 'paused' : 'draft' }), onSuccess: done });
  const del = useMutation({ mutationFn: () => deleteVoucher(tenantId, environment, v!.id, v!.name), onSuccess: done });
  return (
    <Dialog side title={v ? v.name : 'Create voucher'} onClose={onClose} footer={<>
      {v && <Button variant="ghost" className="mr-auto text-red-700" onClick={() => setRemove(true)}>Delete</Button>}
      <Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!f.name.trim() || save.isPending || (f.kind === 'shared' && !f.pattern.trim())} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Save voucher'}</Button></>}>
      <div className="grid gap-5 sm:grid-cols-2">
        <Field label="Name" className="sm:col-span-2">{(id) => <input id={id} className={inputClass} value={f.name} maxLength={120} onChange={(e) => set({ name: e.target.value })} />}</Field>
        <Field label="Linked offer" className="sm:col-span-2" hint="The decision engine gives this offer together with a code">{(id) => (
          <select id={id} className={inputClass} value={f.offer} onChange={(e) => { const o = offers.data?.find((x) => x.id === e.target.value); set({ offer: e.target.value, ...(o && TYPES[o.offerType] ? { type: TYPES[o.offerType], value: String(o.offerValue), min: o.minPurchase ? String(o.minPurchase) : '', cap: o.maxDiscount ? String(o.maxDiscount) : '' } : {}) }); }}>
            <option value="">No offer</option>{(offers.data ?? []).filter((o) => !o.voucherCampaignId || o.voucherCampaignId === v?.id).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select>)}</Field>
        {differs && <p role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800 sm:col-span-2">The discount differs from the offer. The customer would be promised one thing and get another.</p>}
        <Field label="Codes" className="sm:col-span-2">{(id) => <select id={id} className={inputClass} value={f.kind} disabled={Boolean(v)} onChange={(e) => set({ kind: e.target.value })}><option value="marbee">Marbee makes one code per customer</option><option value="uploaded">I upload codes made by my shop</option><option value="shared">One shared code for everyone</option></select>}</Field>
        {f.kind !== 'uploaded' && <Field className="sm:col-span-2" label={f.kind === 'shared' ? 'Shared code' : 'Code starts with'} hint={f.kind === 'shared' ? undefined : 'Marbee adds 8 or more random characters'}>{(id) => <input id={id} className={`${inputClass} font-mono uppercase`} value={f.pattern} maxLength={30} placeholder={f.kind === 'shared' ? 'WELCOME10' : 'Optional, for example DIWALI-'} onChange={(e) => set({ pattern: e.target.value })} />}</Field>}
        <Field label="Discount">{(id) => <select id={id} className={inputClass} value={f.type} onChange={(e) => set({ type: e.target.value as Voucher['discount_type'] })}><option value="percentage">Percent off</option><option value="fixed_amount">Amount off</option><option value="free_shipping">Free shipping</option><option value="free_gift">Free gift</option><option value="points_multiplier">Extra points</option></select>}</Field>
        {!['free_shipping', 'free_gift'].includes(f.type) && <NumberField label="Value" value={f.value} onChange={(value) => set({ value })} suffix={f.type === 'percentage' ? '%' : f.type === 'points_multiplier' ? '× points' : undefined} prefix={f.type === 'fixed_amount' ? '₹' : undefined} />}
        <NumberField label="Smallest order" prefix="₹" placeholder="No minimum" value={f.min} onChange={(min) => set({ min })} />
        {f.type === 'percentage' && <NumberField label="Largest discount" prefix="₹" placeholder="No maximum" value={f.cap} onChange={(cap) => set({ cap })} />}
        <NumberField label="Uses per customer" value={f.per} onChange={(per) => set({ per })} /><NumberField label="Uses in total" placeholder="No limit" value={f.total} onChange={(total) => set({ total })} />
        {f.kind !== 'shared' && <NumberField label="Each code works for" suffix="days" placeholder="Until the end date" value={f.days} onChange={(days) => set({ days })} />}
        <Field label="Last day">{(id) => <input id={id} type="date" className={inputClass} value={f.ends} onChange={(e) => set({ ends: e.target.value })} />}</Field>
        <div className="sm:col-span-2"><Check label="Live" hint="Codes can be given and used" checked={f.live} disabled={!hasPermission(PERMISSIONS.LOYALTY_PUBLISH)} onChange={(live) => set({ live })} /></div>
      </div>
      {save.isError && <div className="mt-5"><ErrorState error={save.error} /></div>}
      {remove && <Confirm title="Delete this voucher?" text="This cannot be undone. A voucher whose codes were already given to customers cannot be deleted; pause it instead." action="Delete voucher" busy={del.isPending} error={del.error} onConfirm={() => del.mutate()} onClose={() => setRemove(false)} />}
    </Dialog>
  );
}

const STATE: Record<VoucherCode['state'], string> = { available: 'Not given yet', given: 'Given', used: 'Used', expired: 'Expired' };

function CodesDialog({ voucher: v, canEdit, onClose }: { voucher: Voucher; canEdit: boolean; onClose: () => void }) {
  const { tenantId, environment } = useAuth(); const qc = useQueryClient(); const file = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState(''); const [state, setState] = useState(''); const [page, setPage] = useState(1); const [undo, setUndo] = useState<VoucherCode | null>(null);
  const q = useQuery({ queryKey: ['voucher-codes', v.id, search, state, page], queryFn: () => fetchCodes(tenantId, environment, v.id, search, state, page), placeholderData: (d) => d });
  const refresh = () => { for (const k of ['voucher-codes', 'vouchers']) void qc.invalidateQueries({ queryKey: [k] }); };
  const up = useMutation({
    mutationFn: async (f: File) => {
      const all = (await f.text()).split(/[\r\n,;]+/).map((x) => x.trim().replace(/^"|"$/g, '')).filter((x) => x && !/^codes?$/i.test(x)); const sum = { added: 0, already_there: 0, not_valid: 0 };
      for (let i = 0; i < all.length; i += 10000) { const r = await uploadCodes(tenantId, environment, v.id, all.slice(i, i + 10000)); sum.added += r.added; sum.already_there += r.already_there; sum.not_valid += r.not_valid; }
      return sum;
    }, onSuccess: refresh });
  const back = useMutation({ mutationFn: (id: string) => reverseRedemption(tenantId, environment, id), onSuccess: () => { setUndo(null); refresh(); } });
  return (
    <Dialog side title={`Codes of ${v.name}`} onClose={onClose} footer={v.code_source === 'uploaded' && canEdit ? <><input ref={file} type="file" accept=".csv,.txt" className="hidden" aria-label="File with codes" onChange={(e) => { const f = e.target.files?.[0]; if (f) up.mutate(f); e.target.value = ''; }} /><Button disabled={up.isPending} onClick={() => file.current?.click()}>{up.isPending ? 'Uploading…' : 'Upload codes'}</Button></> : undefined}>
      {up.isError && <div className="mb-4"><ErrorState error={up.error} /></div>}
      {up.isSuccess && <p role="status" className="mb-4 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">{num(up.data.added)} codes added. {num(up.data.already_there)} were already there, {num(up.data.not_valid)} were not valid (4 to 64 letters, digits or dashes).</p>}
      <div className="mb-4 flex gap-3">
        <Field label="Search" className="flex-1">{(id) => <input id={id} type="search" className={inputClass} placeholder="Code or customer" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />}</Field>
        <Field label="Show" className="w-40">{(id) => <select id={id} className={inputClass} value={state} onChange={(e) => { setState(e.target.value); setPage(1); }}><option value="">All codes</option>{Object.entries(STATE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>}</Field>
      </div>
      {q.isPending ? <Loading /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : q.data.rows.length === 0 ? <EmptyState icon={Ticket} title="No codes to show" description={v.code_source === 'uploaded' ? 'Upload a file with one code per line.' : 'A code is made the moment a customer gets the offer.'} /> : (
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full"><thead className="bg-slate-50"><tr><th className={th}>Code</th><th className={th}>Customer</th><th className={th}>Status</th><th className={th}><span className="sr-only">Actions</span></th></tr></thead>
            <tbody className="divide-y divide-slate-100">{q.data.rows.map((c) => (
              <tr key={c.id}><td className={`${td} font-mono text-xs`}>{c.code}</td><td className={td}>{c.customer ?? '—'}</td>
                <td className={td}>{STATE[c.state]}<span className="block text-xs text-slate-500">{c.state === 'used' ? `${day(c.redeemed_at)}, order ${c.order_id ?? '—'}, ${money(c.discount_applied)} off` : c.expires_at ? `until ${day(c.expires_at)}` : ''}</span></td>
                <td className={`${td} text-right`}>{c.redemption_id && canEdit && <Button size="sm" variant="ghost" onClick={() => setUndo(c)}>Order cancelled</Button>}</td></tr>))}</tbody></table>
          <Pager page={page} size={25} total={q.data.total} onPage={setPage} />
        </div>
      )}
      {undo && <Confirm title="Was this order cancelled?" text={`Code ${undo.code} will work again and its discount no longer counts.`} action="Yes, undo the use" busy={back.isPending} error={back.error} onConfirm={() => back.mutate(undo.redemption_id!)} onClose={() => setUndo(null)} />}
    </Dialog>
  );
}

function RedeemDialog({ onClose }: { onClose: () => void }) {
  const { tenantId, environment } = useAuth(); const qc = useQueryClient(); const [f, setF] = useState({ code: '', order: '', cart: '' });
  const go = useMutation({ mutationFn: () => redeemCode(tenantId, environment, f.code, f.order, f.cart ? Number(f.cart) : null), onSuccess: () => { for (const k of ['vouchers', 'voucher-codes']) void qc.invalidateQueries({ queryKey: [k] }); } });
  return (
    <Dialog title="Mark a code as used" description="For orders Marbee does not see, such as in a store. Each code and order counts once." onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Close</Button><Button disabled={!f.code.trim() || !f.order.trim() || go.isPending} onClick={() => go.mutate()}>{go.isPending ? 'Checking…' : 'Use code'}</Button></>}>
      <div className="space-y-4">
        <Field label="Code">{(id) => <input id={id} className={`${inputClass} font-mono uppercase`} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} />}</Field>
        <Field label="Order number">{(id) => <input id={id} className={inputClass} value={f.order} onChange={(e) => setF({ ...f, order: e.target.value })} />}</Field>
        <NumberField label="Order value" prefix="₹" value={f.cart} onChange={(cart) => setF({ ...f, cart })} hint="Needed for percent discounts" />
        {go.isError && <ErrorState error={go.error} />}
        {go.isSuccess && (go.data.ok ? <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">{go.data.repeat ? 'Already recorded for this order.' : 'Recorded.'} Discount: {money(go.data.discount)}</p> : <p role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">{go.data.message ?? 'This code cannot be used.'}</p>)}
      </div>
    </Dialog>
  );
}
