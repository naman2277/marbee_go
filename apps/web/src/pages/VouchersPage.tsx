import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CalendarDays, Copy, Gift, IndianRupee, KeyRound, Plus, QrCode, ScanLine, Search, Settings2, ShieldCheck, ShoppingBag, Store, Ticket, Upload } from 'lucide-react';
import { Button, EmptyState } from '@/components/ui';
import { Choice, Group, Meter, TicketStub } from '@/components/loyalty/visuals';
import { Check, Confirm, Dialog, ErrorState, Field, Kpi, Loading, Nothing, NumberField, Pager, Panel, SectionHeader, bannerButton, Status, day, inputClass, money, num, td, th } from '@/components/loyalty/kit';
import { AddCodesDialog, GivenDialog, QrDialog, RedeemDialog, StoresDialog } from '@/components/loyalty/VoucherTools';
import { useAuth } from '@/contexts/AuthContext';
import { PERMISSIONS } from '@/lib/permissions';
import { fetchOffers } from '@/lib/offers';
import { codesOverLimit, openCodes, usesLeft } from '@/lib/voucher-limits';
import type { LoyaltyOffer } from '@/lib/loyalty-types';
import { allowInStore, deleteVoucher, fetchCodes, fetchVouchers, reverseRedemption, saveVoucher, voucherText, type Voucher, type VoucherCode } from '@/lib/vouchers';

export function VouchersPage() {
  const { tenantId, environment, hasPermission } = useAuth(); const canEdit = hasPermission(PERMISSIONS.LOYALTY_WRITE);
  const [edit, setEdit] = useState<Voucher | 'new' | null>(null); const [chosen, setChosen] = useState(''); const [check, setCheck] = useState(false); const [stores, setStores] = useState(false);
  const q = useQuery({ queryKey: ['vouchers', tenantId, environment], queryFn: () => fetchVouchers(tenantId, environment), enabled: Boolean(tenantId) });
  const offers = useQuery({ queryKey: ['loyalty-offers', tenantId, environment], queryFn: () => fetchOffers(tenantId, environment), enabled: Boolean(tenantId) }); const offerOf = (v: Voucher) => offers.data?.find((o) => o.id === v.offer_id);
  const list = q.data ?? []; const sum = (k: 'issued' | 'redeemed' | 'revenue') => list.reduce((s, v) => s + Number(v[k] ?? 0), 0);
  const shown = list.find((v) => v.id === chosen) ?? list.find((v) => !v.is_generic) ?? list[0];
  return (
    <div>
      <SectionHeader icon={Ticket} title="Vouchers" description="Codes your customers use in your shop. Each customer can get a code of their own that works once."
        action={canEdit && <div className="flex gap-2"><Button variant="secondary" className={bannerButton} onClick={() => setStores(true)}><Store className="mr-1.5 h-4 w-4" />Store app</Button><Button variant="secondary" className={bannerButton} onClick={() => setCheck(true)}><ScanLine className="mr-1.5 h-4 w-4" />Mark a code as used</Button><Button onClick={() => setEdit('new')}><Plus className="mr-1.5 h-4 w-4" />Create voucher</Button></div>} />
      {q.isPending ? <Loading /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : list.length === 0 ? (
        <Nothing icon={Ticket} title="No vouchers yet" text="Create a voucher, link it to an offer, and Marbee gives each customer their own code." action={canEdit ? <Button variant="secondary" onClick={() => setEdit('new')}>Create voucher</Button> : undefined} />
      ) : (
        <div className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Kpi icon={Ticket} label="Vouchers live" value={num(list.filter((v) => v.status === 'active').length)} hint={`${num(list.length)} in total`} />
            <Kpi icon={KeyRound} tone="violet" label="Codes given to customers" value={num(sum('issued'))} hint="Each one works for one customer" />
            <Kpi icon={ShoppingBag} tone="emerald" label="Codes used" value={num(sum('redeemed'))} />
            <Kpi icon={IndianRupee} tone="amber" label="Order value with a code" value={money(sum('revenue'))} hint="Includes customers who would have bought anyway" />
          </div>
          <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
            <ul className="space-y-3" aria-label="Vouchers">{list.map((v) => { const on = v.id === shown.id; const u = usesLeft(v, offerOf(v)); return (
              <li key={v.id} className={`relative flex overflow-hidden rounded-2xl border bg-white shadow-sm transition hover:shadow-md ${on ? 'border-brand-600 ring-2 ring-brand-600/20' : 'border-slate-200'}`}>
                <TicketStub text={voucherText(v)} muted={v.status !== 'active'} />
                <div className="min-w-0 flex-1 border-l-2 border-dashed border-slate-200 p-4 pl-5">
                  <div className="flex items-start justify-between gap-2"><button type="button" aria-pressed={on} onClick={() => setChosen(v.id)} className="truncate text-left font-semibold text-slate-900 after:absolute after:inset-0 hover:text-brand-700 focus-visible:outline-none focus-visible:after:rounded-2xl focus-visible:after:ring-2 focus-visible:after:ring-brand-600">{v.name}</button><Status value={v.status} /></div>
                  <p className="mt-0.5 truncate text-sm text-slate-600">{v.offer_name ? <>With the offer <span className="font-medium text-slate-800">{v.offer_name}</span></> : 'Not linked to an offer'}</p>
                  <div className="mt-3 flex flex-wrap gap-1.5 text-xs text-slate-700"><span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-1"><KeyRound aria-hidden className="h-3.5 w-3.5 text-slate-500" />{v.is_generic ? <code>{v.code_pattern}</code> : v.code_source === 'uploaded' ? 'Your own list' : 'One per customer'}</span>
                    {Number(v.min_cart_value) > 0 && <span className="rounded-md bg-slate-100 px-2 py-1">From {money(v.min_cart_value)}</span>}{v.expires_at && <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-1"><CalendarDays aria-hidden className="h-3.5 w-3.5 text-slate-500" />Until {day(v.expires_at)}</span>}
                    {v.onsite_allowed && <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2 py-1 text-emerald-800"><Store aria-hidden className="h-3.5 w-3.5" />Works in store</span>}
                    {v.code_source === 'uploaded' && !v.is_generic && <span className={`rounded-md px-2 py-1 ${v.available === 0 ? 'bg-amber-100 font-medium text-amber-800' : 'bg-slate-100'}`}>{num(v.available)} codes left</span>}
                    {u && <span className={`inline-flex items-center gap-1 rounded-md px-2 py-1 ${u.left === 0 || codesOverLimit(v, offerOf(v)) > 0 ? 'bg-amber-100 font-medium text-amber-800' : 'bg-slate-100'}`}>{(u.left === 0 || codesOverLimit(v, offerOf(v)) > 0) && <AlertTriangle aria-hidden className="h-3.5 w-3.5" />}{num(Math.min(u.max, u.used + u.promised))} of {num(u.max)} {u.max === 1 ? 'use' : 'uses'} taken</span>}
                    {v.problems > 0 && <span title="Your shop accepted a code that was used, expired or over its limit" className="inline-flex items-center gap-1 rounded-md bg-amber-100 px-2 py-1 font-medium text-amber-800"><AlertTriangle aria-hidden className="h-3.5 w-3.5" />{v.problems} to check</span>}</div>
                  <div className="mt-3"><div className="mb-1 flex justify-between text-xs text-slate-600"><span><strong className="tabular-nums text-slate-900">{num(v.redeemed)}</strong> used</span>{!v.is_generic && <span><strong className="tabular-nums text-slate-900">{num(v.issued)}</strong> given</span>}</div>{!v.is_generic && <Meter value={v.redeemed} max={v.issued} tone="emerald" label={`${num(v.redeemed)} used of ${num(v.issued)} given`} />}</div>
                </div>
              </li>); })}</ul>
            <CodesPanel key={shown.id} voucher={shown} offer={offerOf(shown)} canEdit={canEdit} onEdit={() => setEdit(shown)} />
          </div>
          <p className="flex items-start gap-3 rounded-2xl border border-sky-100 bg-sky-50 p-4 text-sm text-slate-700"><Store aria-hidden className="mt-0.5 h-5 w-5 shrink-0 text-sky-600" /><span><strong className="text-slate-900">How a code becomes used.</strong> Online: Marbee reads it from your purchase events (coupon_code or discount_code), and your online shop must know the codes too. In a store: staff enter it in the store app. By hand: choose “Mark as used” beside the code.</span></p>
        </div>
      )}
      {edit && <VoucherForm voucher={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
      {check && <RedeemDialog onClose={() => setCheck(false)} />}
      {stores && <StoresDialog vouchers={list} onClose={() => setStores(false)} />}
    </div>
  );
}

const TYPES: Record<string, Voucher['discount_type']> = { discount_percent: 'percentage', discount_fixed: 'fixed_amount', cashback: 'fixed_amount', free_shipping: 'free_shipping' };
const when = (v: string | null) => v?.slice(0, 10) ?? '';

function VoucherForm({ voucher: v, onClose }: { voucher: Voucher | null; onClose: () => void }) {
  const { tenantId, environment, hasPermission } = useAuth(); const qc = useQueryClient(); const [remove, setRemove] = useState(false);
  const [f, setF] = useState({ name: v?.name ?? '', kind: v?.is_generic ? 'shared' : v?.code_source === 'uploaded' ? 'uploaded' : 'marbee', pattern: v?.code_pattern ?? '', type: v?.discount_type ?? 'percentage' as Voucher['discount_type'], value: v ? String(Number(v.discount_value)) : '',
    min: Number(v?.min_cart_value) ? String(Number(v?.min_cart_value)) : '', cap: v?.max_discount_cap != null ? String(Number(v.max_discount_cap)) : '', per: String(v?.max_redemptions_per_customer ?? 1), total: v?.max_total_redemptions?.toString() ?? '', days: v?.valid_days?.toString() ?? '30', ends: when(v?.expires_at ?? null), offer: v?.offer_id ?? '', live: v ? v.status === 'active' : true, store: Boolean(v?.onsite_allowed) });
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));
  const offers = useQuery({ queryKey: ['loyalty-offers', tenantId, environment], queryFn: () => fetchOffers(tenantId, environment) });
  const offer = offers.data?.find((o) => o.id === f.offer);
  const differs = offer && TYPES[offer.offerType] && (TYPES[offer.offerType] !== f.type || (f.type !== 'free_shipping' && Number(f.value) !== offer.offerValue));
  const done = () => { for (const k of ['vouchers', 'loyalty-offers']) void qc.invalidateQueries({ queryKey: [k] }); onClose(); };
  const n = (x: string) => (x === '' ? null : Number(x));
  const saved = useRef<string | null>(null);      // the voucher was made, but a later step failed: do not make it twice
  const save = useMutation({
    mutationFn: async () => { const id = await saveVoucher(tenantId, environment, saved.current ?? v?.id ?? null, { name: f.name, is_generic: f.kind === 'shared', code_source: f.kind === 'uploaded' ? 'uploaded' : 'marbee', code_pattern: f.pattern, discount_type: f.type, discount_value: n(f.value) ?? 0, min_cart_value: n(f.min) ?? 0,
      max_discount_cap: n(f.cap), max_redemptions_per_customer: n(f.per) ?? 1, max_total_redemptions: n(f.total), valid_days: n(f.days), expires_at: f.ends ? new Date(`${f.ends}T23:59:59`).toISOString() : null, offer_id: f.offer || null, status: f.live ? 'active' : v && v.status !== 'draft' ? 'paused' : 'draft' });
      saved.current = id; if (f.store !== Boolean(v?.onsite_allowed)) await allowInStore(tenantId, environment, id, f.store); }, onSuccess: done });
  const del = useMutation({ mutationFn: () => deleteVoucher(tenantId, environment, v!.id, v!.name), onSuccess: done });
  return (
    <Dialog full icon={Ticket} preview={<div className="space-y-4"><p className="text-sm font-semibold text-slate-900">Preview</p>
      <div className="flex overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"><TicketStub text={Number(f.value) > 0 || ['free_shipping', 'free_gift'].includes(f.type) ? voucherText({ discount_type: f.type, discount_value: Number(f.value) }) : 'Your discount'} className="w-24" /><div className="min-w-0 border-l-2 border-dashed border-slate-200 p-3 pl-4"><p className="truncate text-sm font-semibold text-slate-900">{f.name || 'Name of the voucher'}</p><p className="mt-1 truncate font-mono text-xs text-slate-700">{f.kind === 'shared' ? f.pattern.toUpperCase() || 'YOUR CODE' : f.kind === 'uploaded' ? 'From your list' : `${f.pattern.toUpperCase()}••••••••`}</p>{Number(f.min) > 0 && <p className="mt-1 text-xs text-slate-600">From {money(f.min)}</p>}</div></div>
      <div className="rounded-2xl border border-slate-200 bg-white p-4 text-sm"><p className="mb-2 font-semibold text-slate-900">In short</p><ul className="space-y-2 text-slate-700">
        <li className="flex gap-2"><Gift aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" />{offer ? `Given together with “${offer.name}”` : 'Not linked to an offer, so the engine will not give it'}</li>
        <li className="flex gap-2"><ShieldCheck aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" />{Number(f.per) || 1} {(Number(f.per) || 1) === 1 ? 'use' : 'uses'} per customer{f.total ? `, ${num(f.total)} in total` : ''}</li>
        <li className="flex gap-2"><CalendarDays aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" />{f.kind !== 'shared' && f.days ? `Each code works for ${f.days} days` : f.ends ? `Works until ${day(f.ends)}` : 'No end date'}</li>
        <li className="flex gap-2"><Store aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" />{f.store ? 'Works online and in your stores' : 'Works online only'}</li></ul></div></div>} title={v ? v.name : 'Create voucher'} onClose={onClose} footer={<>
      {v && <Button variant="ghost" className="mr-auto text-red-700" onClick={() => setRemove(true)}>Delete</Button>}
      <Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!f.name.trim() || save.isPending || (f.kind === 'shared' && !f.pattern.trim())} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Save voucher'}</Button></>}>
      <div className="space-y-5">
      <Group icon={Ticket} title="The voucher" hint="Its name, and the offer it belongs to"><div className="grid gap-5 sm:grid-cols-2">
        <Field label="Name" className="sm:col-span-2">{(id) => <input id={id} className={inputClass} value={f.name} maxLength={120} onChange={(e) => set({ name: e.target.value })} />}</Field>
        <Field label="Linked offer" className="sm:col-span-2" hint="The decision engine gives this offer together with a code">{(id) => (
          <select id={id} className={inputClass} value={f.offer} onChange={(e) => { const o = offers.data?.find((x) => x.id === e.target.value); set({ offer: e.target.value, ...(o && TYPES[o.offerType] ? { type: TYPES[o.offerType], value: String(o.offerValue), min: o.minPurchase ? String(o.minPurchase) : '', cap: o.maxDiscount ? String(o.maxDiscount) : '' } : {}) }); }}>
            <option value="">No offer</option>{(offers.data ?? []).filter((o) => !o.voucherCampaignId || o.voucherCampaignId === v?.id).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select>)}</Field>
        {differs && <p role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800 sm:col-span-2">The discount differs from the offer. The customer would be promised one thing and get another.</p>}
      </div></Group>
      <Group icon={KeyRound} tone="violet" title="Codes" hint="Where the codes come from"><div className="grid gap-5 sm:grid-cols-2">
        <div role="group" aria-label="Codes" className="grid gap-2 sm:col-span-2 sm:grid-cols-3">{([['marbee', KeyRound, 'One per customer', 'Marbee makes them'], ['uploaded', Upload, 'Your own list', 'Made by your shop'], ['shared', Gift, 'One shared code', 'The same for everyone']] as const).map(([k, icon, label, hint]) => <Choice key={k} icon={icon} label={label} hint={hint} on={f.kind === k} disabled={Boolean(v)} onClick={() => set({ kind: k })} />)}</div>
        {f.kind !== 'uploaded' && <Field className="sm:col-span-2" label={f.kind === 'shared' ? 'Shared code' : 'Code starts with'} hint={f.kind === 'shared' ? undefined : 'Marbee adds 8 or more random characters'}>{(id) => <input id={id} className={`${inputClass} font-mono uppercase`} value={f.pattern} maxLength={30} placeholder={f.kind === 'shared' ? 'WELCOME10' : 'Optional, for example DIWALI-'} onChange={(e) => set({ pattern: e.target.value })} />}</Field>}
      </div></Group>
      <Group icon={Settings2} tone="emerald" title="Discount and limits"><div className="grid gap-5 sm:grid-cols-2">
        <Field label="Discount">{(id) => <select id={id} className={inputClass} value={f.type} onChange={(e) => set({ type: e.target.value as Voucher['discount_type'] })}><option value="percentage">Percent off</option><option value="fixed_amount">Amount off</option><option value="free_shipping">Free shipping</option><option value="free_gift">Free gift</option><option value="points_multiplier">Extra points</option></select>}</Field>
        {!['free_shipping', 'free_gift'].includes(f.type) && <NumberField label="Value" value={f.value} onChange={(value) => set({ value })} suffix={f.type === 'percentage' ? '%' : f.type === 'points_multiplier' ? '× points' : undefined} prefix={f.type === 'fixed_amount' ? '₹' : undefined} />}
        <NumberField label="Smallest order" prefix="₹" placeholder="No minimum" value={f.min} onChange={(min) => set({ min })} />
        {f.type === 'percentage' && <NumberField label="Largest discount" prefix="₹" placeholder="No maximum" value={f.cap} onChange={(cap) => set({ cap })} />}
        <NumberField label="Uses per customer" value={f.per} onChange={(per) => set({ per })} /><NumberField label="Uses in total" placeholder="No limit" value={f.total} onChange={(total) => set({ total })} hint={v ? `${num(v.redeemed)} used so far` : undefined} />
        {v && f.total !== '' && Number(f.total) < Number(v.redeemed) + openCodes(v) && <p role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800 sm:col-span-2">{num(v.redeemed)} used and {num(openCodes(v))} more {openCodes(v) === 1 ? 'code is' : 'codes are'} with customers. With a limit of {num(f.total)}, some of them will be refused.</p>}
        {f.kind !== 'shared' && <NumberField label="Each code works for" suffix="days" placeholder="Until the end date" value={f.days} onChange={(days) => set({ days })} />}
        <Field label="End date">{(id) => <input id={id} type="date" className={inputClass} value={f.ends} onChange={(e) => set({ ends: e.target.value })} />}</Field>
        <div className="sm:col-span-2"><Check label="Live" hint="Codes can be given and used" checked={f.live} disabled={!hasPermission(PERMISSIONS.LOYALTY_PUBLISH)} onChange={(live) => set({ live })} /><Check label="Allow use in store" hint="Store staff can accept this voucher with the store app" checked={f.store} onChange={(store) => set({ store })} /></div>
      </div></Group>
      </div>
      {save.isError && <div className="mt-5"><ErrorState error={save.error} /></div>}
      {remove && <Confirm title="Delete this voucher?" text="This cannot be undone. A voucher whose codes were already given to customers cannot be deleted; pause it instead." action="Delete voucher" busy={del.isPending} error={del.error} onConfirm={() => del.mutate()} onClose={() => setRemove(false)} />}
    </Dialog>
  );
}

const STATE: Record<VoucherCode['state'], string> = { available: 'In stock', given: 'Given', used: 'Used', expired: 'Expired' };

function CodesPanel({ voucher: v, offer, canEdit, onEdit }: { voucher: Voucher; offer?: LoyaltyOffer; canEdit: boolean; onEdit: () => void }) {
  const { tenantId, environment } = useAuth(); const qc = useQueryClient();
  const [search, setSearch] = useState(''); const [state, setState] = useState(''); const [page, setPage] = useState(1); const [undo, setUndo] = useState<VoucherCode | null>(null); const [add, setAdd] = useState(false); const [use, setUse] = useState(''); const [give, setGive] = useState<string | null>(null); const [qr, setQr] = useState('');
  const q = useQuery({ queryKey: ['voucher-codes', v.id, search, state, page], queryFn: () => fetchCodes(tenantId, environment, v.id, search, state, page), enabled: !v.is_generic, placeholderData: (d) => d });
  const refresh = () => { for (const k of ['voucher-codes', 'vouchers', 'loyalty-offers']) void qc.invalidateQueries({ queryKey: [k] }); };
  const back = useMutation({ mutationFn: (id: string) => reverseRedemption(tenantId, environment, id), onSuccess: () => { setUndo(null); refresh(); } });
  return (
    <Panel icon={KeyRound} tone="violet" title={v.name} subtitle={v.is_generic ? 'One shared code for everyone' : 'Every code, who has it and if it was used'} action={canEdit && <div className="flex shrink-0 gap-2">{!v.is_generic && <Button size="sm" onClick={() => setAdd(true)}><Plus className="mr-1.5 h-4 w-4" />Add codes</Button>}<Button size="sm" variant="secondary" onClick={onEdit}>Edit voucher</Button></div>}>
      <div className="p-5">
      <LimitNotice voucher={v} offer={offer} />
      {v.is_generic ? <SharedCode code={v.code_pattern} used={v.redeemed} /> : <>
      <div className="mb-4 flex gap-3">
        <div className="relative flex-1"><Search aria-hidden className="absolute left-3 top-3 h-4 w-4 text-slate-400" /><input type="search" aria-label="Search codes" className={`${inputClass} pl-9`} placeholder="Code or customer" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} /></div>
        <div className="w-40"><select aria-label="Show" className={inputClass} value={state} onChange={(e) => { setState(e.target.value); setPage(1); }}><option value="">All codes</option>{Object.entries(STATE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
      </div>
      {canEdit && v.available > 0 && <div className="mb-4 flex flex-wrap items-center gap-3 rounded-xl bg-slate-50 p-3 text-sm text-slate-700"><p className="min-w-52 flex-1"><strong>{num(v.available)} in stock.</strong> A code in stock is refused in a store until it is given to someone.</p><Button size="sm" variant="secondary" onClick={() => setGive('')}>Mark all as given</Button></div>}
      {q.isPending ? <Loading /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : q.data.rows.length === 0 ? <EmptyState icon={Ticket} title="No codes to show" description={v.code_source === 'uploaded' ? 'Choose “Add codes” to type, paste or upload them.' : 'Marbee makes a code the moment a customer gets the offer. To print codes or use your own, choose “Add codes”.'} /> : (
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full"><thead className="bg-slate-50"><tr><th className={th}>Code</th><th className={th}>Customer</th><th className={th}>Status</th><th className={th}><span className="sr-only">Actions</span></th></tr></thead>
            <tbody className="divide-y divide-slate-100">{q.data.rows.map((c) => (
              <tr key={c.id}><td className={td}><CopyCode code={c.code} /></td><td className={td}>{c.customer ?? (c.state === 'available' ? '—' : 'Not known')}</td>
                <td className={td}><span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${STATE_LOOK[c.state]}`}>{STATE[c.state]}</span><span className="block text-xs text-slate-500">{c.state === 'used' ? `${day(c.redeemed_at)}, ${c.order_id === 'no order number' || !c.order_id ? 'no order number' : `order ${c.order_id}`}${c.discount_applied != null ? `, ${money(c.discount_applied)} off` : ''}` : c.expires_at ? `until ${day(c.expires_at)}` : ''}</span></td>
                <td className={`${td} whitespace-nowrap text-right`}>{c.state !== 'used' && c.state !== 'expired' && <><Button size="sm" variant="ghost" aria-label={`Show the QR code of ${c.code}`} onClick={() => setQr(c.code)}><QrCode className="h-4 w-4" /></Button>{canEdit && c.state === 'available' && <Button size="sm" variant="ghost" onClick={() => setGive(c.code)}>Mark as given</Button>}{canEdit && <Button size="sm" variant="secondary" onClick={() => setUse(c.code)}>Mark as used</Button>}</>}{c.redemption_id && canEdit && <Button size="sm" variant="ghost" onClick={() => setUndo(c)}>Undo</Button>}</td></tr>))}</tbody></table>
          <Pager page={page} size={25} total={q.data.total} onPage={setPage} />
        </div>
      )}</>}
      </div>
      {add && <AddCodesDialog voucher={v} offer={offer} onClose={() => setAdd(false)} />}{use && <RedeemDialog code={use} onClose={() => setUse('')} />}{give !== null && <GivenDialog voucher={v} offer={offer} code={give} onClose={() => setGive(null)} />}{qr && <QrDialog code={qr} onClose={() => setQr('')} />}
      {undo && <Confirm title="Undo this use?" text={`Use this when an order was cancelled or a code was marked by mistake. Code ${undo.code} will work again and its discount no longer counts.`} action="Yes, undo the use" busy={back.isPending} error={back.error} onConfirm={() => back.mutate(undo.redemption_id!)} onClose={() => setUndo(null)} />}
    </Panel>
  );
}

/** Says it here, before a customer hears it at the counter. */
function LimitNotice({ voucher: v, offer }: { voucher: Voucher; offer?: LoyaltyOffer }) {
  const u = usesLeft(v, offer); const over = codesOverLimit(v, offer);
  if (!u || (u.left > 0 && over === 0)) return null;
  const taken = `${num(u.used)} used${u.promised ? `, ${num(u.promised)} promised to customers` : ''}, limit ${num(u.max)}`;
  return <div role="status" className="mb-4 flex gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"><AlertTriangle aria-hidden className="mt-0.5 h-4 w-4 shrink-0" /><p><strong>{u.left === 0 ? (u.promised ? 'All uses are taken or promised.' : 'All uses are taken.') : `${num(over)} more ${over === 1 ? 'code is' : 'codes are'} out than can be used.`}</strong> {u.where === 'offer' ? `Offer “${v.offer_name}”` : 'This voucher'}: {taken}. {u.left === 0 ? (u.promised ? 'Only codes promised to customers still work.' : 'Every other code is refused.') : 'The last ones will be refused.'} To allow more, raise “Uses in total” {u.where === 'offer' ? <>of the offer on the <Link to="/loyalty/offers" className="font-medium underline">Offers page</Link></> : 'in Edit voucher'}.</p></div>;
}

const STATE_LOOK: Record<VoucherCode['state'], string> = { available: 'bg-slate-100 text-slate-700', given: 'bg-sky-100 text-sky-800', used: 'bg-emerald-100 text-emerald-800', expired: 'bg-amber-100 text-amber-800' };

function CopyCode({ code, big }: { code: string; big?: boolean }) {
  const [done, setDone] = useState(false);
  return <button type="button" title="Copy" onClick={() => { void navigator.clipboard?.writeText(code).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }); }} className={`inline-flex items-center gap-2 whitespace-nowrap rounded-lg border border-dashed border-slate-300 bg-slate-50 font-mono text-slate-900 hover:border-brand-500 ${big ? 'px-5 py-3 text-2xl font-bold' : 'px-2 py-1 text-xs'}`}>{code}{done ? <span role="status" className="font-sans text-xs font-medium text-emerald-700">Copied</span> : <Copy aria-hidden className="h-3.5 w-3.5 text-slate-400" />}</button>;
}

function SharedCode({ code, used }: { code: string; used: number }) {
  return <div className="py-8 text-center"><CopyCode big code={code} /><p className="mt-4 text-sm text-slate-600">Everyone uses this same code. Used {num(used)} {used === 1 ? 'time' : 'times'} so far.</p></div>;
}
