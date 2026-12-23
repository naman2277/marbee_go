import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { CheckCircle2, Info, ScanLine, Store, XCircle } from 'lucide-react';
import { QrScanner } from '@/components/loyalty/QrScanner';
import { money } from '@/components/loyalty/kit';
import { openStore, redeemInStore, type StoreResult } from '@/lib/store-redeem';
import { voucherText, type Voucher } from '@/lib/vouchers';

const field = 'h-14 w-full rounded-xl border border-slate-300 bg-white px-4 text-lg text-slate-900 placeholder:text-slate-400 focus:border-brand-600 focus:outline-none focus:ring-2 focus:ring-brand-200';
const big = 'inline-flex h-14 w-full items-center justify-center gap-2 rounded-xl bg-brand-600 px-5 text-lg font-semibold text-white hover:bg-brand-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600 disabled:opacity-50';

/** For staff at the counter: order number, code, done. No sign-in; the link is the key. */
export function StoreRedeemPage() {
  const [key, setKey] = useState(() => window.location.hash.slice(1)); const [f, setF] = useState({ order: '', code: '', amount: '' }); const [scan, setScan] = useState(false);
  const order = useRef<HTMLInputElement>(null); const amount = useRef<HTMLInputElement>(null);
  useEffect(() => { const on = () => setKey(window.location.hash.slice(1)); window.addEventListener('hashchange', on); return () => window.removeEventListener('hashchange', on); }, []);
  const store = useQuery({ queryKey: ['store-open', key], queryFn: () => openStore(key), enabled: Boolean(key), retry: false });
  const go = useMutation({ mutationFn: () => redeemInStore(key, { code: f.code.trim(), order: f.order.trim(), amount: f.amount ? Number(f.amount) : null }), onSuccess: (r) => { if (r.reason === 'amount_needed' || r.reason === 'cart_too_small') setTimeout(() => amount.current?.focus(), 50); } });
  const set = (p: Partial<typeof f>) => { setF((x) => ({ ...x, ...p })); if (go.data || go.error) go.reset(); };
  const next = () => { setF({ order: '', code: '', amount: '' }); go.reset(); setTimeout(() => order.current?.focus(), 50); };
  const submit = (e: FormEvent) => { e.preventDefault(); if (f.order.trim() && f.code.trim() && !go.isPending) go.mutate(); };

  return (
    <div className="min-h-dvh bg-slate-100">
      <header className="bg-gradient-to-r from-slate-950 via-indigo-950 to-violet-950 px-5 py-5 text-white"><div className="mx-auto flex max-w-md items-center gap-3"><span aria-hidden className="flex h-11 w-11 items-center justify-center rounded-xl bg-white/10 ring-1 ring-white/20"><Store className="h-6 w-6" /></span><div className="min-w-0"><h1 className="truncate text-lg font-bold">{store.data?.store ?? 'Use a voucher'}</h1><p className="truncate text-sm text-indigo-100">{store.data?.brand ?? 'For store staff'}</p></div></div></header>
      <main className="mx-auto max-w-md p-4">
        {!key || store.isError ? <div role="alert" className="mt-6 rounded-2xl border border-slate-200 bg-white p-6 text-center"><XCircle aria-hidden className="mx-auto h-12 w-12 text-red-600" /><p className="mt-3 text-lg font-semibold text-slate-900">{store.error?.message ?? 'This link does not work'}</p><p className="mt-1 text-slate-600">Ask the person who manages your vouchers for a new link.</p>{store.isError && <button type="button" className={`${big} mt-5`} onClick={() => void store.refetch()}>Try again</button>}</div>
          : store.isPending ? <p role="status" className="mt-10 text-center text-slate-600">Opening…</p>
          : go.data?.ok ? <Accepted r={go.data} amount={f.amount} onNext={next} /> : (
            <form onSubmit={submit} className="space-y-5 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <div><label htmlFor="order" className="mb-1.5 block font-medium text-slate-800">Order number</label><input id="order" ref={order} autoFocus autoComplete="off" maxLength={100} className={field} value={f.order} onChange={(e) => set({ order: e.target.value })} /></div>
              <div><label htmlFor="code" className="mb-1.5 block font-medium text-slate-800">Voucher code</label>
                <button type="button" onClick={() => setScan(true)} className="mb-2 inline-flex h-14 w-full items-center justify-center gap-2 rounded-xl border-2 border-brand-600 bg-brand-50 text-lg font-semibold text-brand-700 hover:bg-brand-100"><ScanLine aria-hidden className="h-6 w-6" />Scan code</button>
                <input id="code" autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={64} placeholder="or type it here" className={`${field} font-mono ${f.code ? 'uppercase' : ''}`} value={f.code} onChange={(e) => set({ code: e.target.value })} /></div>
              <div><label htmlFor="amount" className="mb-1.5 block font-medium text-slate-800">Order amount <span className="font-normal text-slate-600">(optional)</span></label><div className="relative"><span className="absolute left-4 top-3.5 text-lg text-slate-600">₹</span><input id="amount" ref={amount} inputMode="decimal" autoComplete="off" className={`${field} pl-9`} value={f.amount} onChange={(e) => set({ amount: e.target.value.replace(/[^\d.]/g, '') })} /></div><p className="mt-1 text-sm text-slate-600">Shows the exact discount for percent vouchers</p></div>
              {(go.data || go.error) && <div role="alert" className="flex gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-red-900"><XCircle aria-hidden className="mt-0.5 h-6 w-6 shrink-0" /><p><strong className="block">{go.error ? 'Not sent' : 'Not accepted'}</strong>{go.error?.message ?? go.data?.message}</p></div>}
              <button type="submit" className={big} disabled={!f.order.trim() || !f.code.trim() || go.isPending}>{go.isPending ? 'Checking…' : 'Use voucher'}</button>
            </form>)}
      </main>
      {scan && <QrScanner onClose={() => setScan(false)} onCode={(code) => { setScan(false); set({ code: code.slice(0, 64) }); }} />}
    </div>
  );
}

function Accepted({ r, amount, onNext }: { r: StoreResult; amount: string; onNext: () => void }) {
  const what = voucherText({ discount_type: r.discount_type as Voucher['discount_type'], discount_value: Number(r.discount_value) }); const off = r.discount !== null && r.discount !== undefined ? Number(r.discount) : null;
  return (
    <div role="status" className="rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm">
      {r.repeat ? <Info aria-hidden className="mx-auto h-16 w-16 text-amber-600" /> : <CheckCircle2 aria-hidden className="mx-auto h-16 w-16 text-emerald-600" />}
      <h2 className="mt-3 text-2xl font-bold text-slate-900">{r.repeat ? 'Already used for this order' : 'Voucher accepted'}</h2>
      <p className="mt-4 text-4xl font-extrabold text-slate-900">{off !== null ? `${money(off)} off` : what}</p>
      {off !== null && amount && <p className="mt-1 text-lg text-slate-700">Customer pays {money(Math.max(Number(amount) - off, 0))}</p>}
      {off === null && r.max_discount ? <p className="mt-1 text-slate-700">At most {money(r.max_discount)}</p> : null}
      <p className="mt-4 text-slate-600">{r.voucher}<br /><span className="font-mono">{r.code}</span> · Order {r.order}</p>
      {r.repeat && <p className="mt-3 rounded-xl bg-amber-50 p-3 text-amber-900">Do not give the discount a second time.</p>}
      <button type="button" autoFocus className={`${big} mt-6`} onClick={onNext}>Next customer</button>
    </div>
  );
}
