import { useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import qrcode from 'qrcode-generator';
import { AlertTriangle, Copy, Download, ExternalLink, HandCoins, KeyRound, Keyboard, Link2, Pencil, Plus, QrCode, ScanLine, Store, Upload } from 'lucide-react';
import { Button } from '@/components/ui';
import { Choice } from '@/components/loyalty/visuals';
import { Check, Confirm, Dialog, ErrorState, Field, Loading, NumberField, Status, day, inputClass, money, num } from '@/components/loyalty/kit';
import { useAuth } from '@/contexts/AuthContext';
import { codesOverLimit, usesLeft } from '@/lib/voucher-limits';
import type { LoyaltyOffer } from '@/lib/loyalty-types';
import { PERMISSIONS } from '@/lib/permissions';
import { storeLink } from '@/lib/store-redeem';
import { addCodes, fetchStoreKey, fetchStores, markGiven, markUsed, saveStore, type AddedCodes, type Voucher, type VoucherStore } from '@/lib/vouchers';

/** Drawn in the browser: a code or a store link is never sent to a picture service. */
function Qr({ text, label, file }: { text: string; label: string; file: string }) {
  const src = useMemo(() => { const q = qrcode(0, 'M'); q.addData(text); q.make(); return q.createDataURL(8, 32); }, [text]);
  return <div className="text-center"><img src={src} alt={label} className="mx-auto h-52 w-52 rounded-xl border border-slate-200" /><a href={src} download={`${file}.gif`} className="mt-2 inline-flex items-center gap-1.5 text-sm font-medium text-brand-700 hover:underline"><Download aria-hidden className="h-4 w-4" />Save picture</a></div>;
}

export function QrDialog({ code, onClose }: { code: string; onClose: () => void }) {
  return <Dialog icon={QrCode} title="Code to scan" description="Print it or show it. The store app reads it with the camera." onClose={onClose}><Qr text={code} label={`QR code of ${code}`} file={code} /><p className="mt-3 text-center font-mono text-lg font-semibold text-slate-900">{code}</p></Dialog>;
}

function CopyLink({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return <Button size="sm" variant="secondary" onClick={() => void navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); })}><Copy className="mr-1.5 h-4 w-4" />{done ? 'Copied' : 'Copy link'}</Button>;
}

const useRefresh = () => { const qc = useQueryClient(); return () => { for (const k of ['vouchers', 'voucher-codes', 'voucher-stores', 'loyalty-offers']) void qc.invalidateQueries({ queryKey: [k] }); }; };

/** Shown before more codes go out than can ever be used. */
function OverLimit({ voucher: v, offer, more }: { voucher: Voucher; offer?: LoyaltyOffer; more: number }) {
  const over = codesOverLimit(v, offer, more); const u = usesLeft(v, offer);
  if (!u || over <= 0) return null;
  return <p role="alert" className="mt-4 flex gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900"><AlertTriangle aria-hidden className="mt-0.5 h-4 w-4 shrink-0" /><span><strong>{num(over)} {over === 1 ? 'code' : 'codes'} too many.</strong> The {u.where === 'offer' ? `linked offer “${v.offer_name}”` : 'voucher'} allows {num(u.max)} {u.max === 1 ? 'use' : 'uses'} in total and {u.left === 0 ? 'none is' : `${num(u.left)} ${u.left === 1 ? 'is' : 'are'}`} left. The last codes will be refused, unless you raise “Uses in total” of the {u.where}.</span></p>;
}

export function AddCodesDialog({ voucher: v, offer, onClose }: { voucher: Voucher; offer?: LoyaltyOffer; onClose: () => void }) {
  const { tenantId, environment } = useAuth(); const refresh = useRefresh(); const file = useRef<HTMLInputElement>(null);
  const [own, setOwn] = useState(v.code_source === 'uploaded'); const [count, setCount] = useState('50'); const [text, setText] = useState(''); const [out, setOut] = useState(false);
  const list = useMemo(() => text.split(/[\s,;]+/).map((x) => x.replace(/^"|"$/g, '')).filter((x) => x && !/^codes?$/i.test(x)), [text]);
  const go = useMutation({ mutationFn: async () => {
    if (!own) return addCodes(tenantId, environment, v.id, null, Number(count), out);
    const sum: AddedCodes = { added: 0, already_there: 0, not_valid: 0, codes: [] };
    for (let i = 0; i < list.length; i += 10000) { const r = await addCodes(tenantId, environment, v.id, list.slice(i, i + 10000), 0, out); sum.added += r.added; sum.already_there += r.already_there; sum.not_valid += r.not_valid; sum.codes.push(...r.codes); }
    return sum;
  }, onSuccess: refresh });
  const n = own ? list.length : Number(count) || 0; const tooMany = !own && n > 10000;
  const save = (codes: string[]) => { const url = URL.createObjectURL(new Blob([codes.join('\r\n')], { type: 'text/plain' })); const a = document.createElement('a'); a.href = url; a.download = `${v.name.replace(/[^\w-]+/g, '-')}-codes.txt`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); };
  if (go.data) return (
    <Dialog icon={KeyRound} title="Codes added" onClose={onClose} footer={<>{go.data.codes.length > 0 && <Button variant="secondary" onClick={() => save(go.data.codes)}><Download className="mr-1.5 h-4 w-4" />Download these codes</Button>}<Button onClick={onClose}>Done</Button></>}>
      <p role="status" className="text-slate-800"><strong className="text-2xl text-slate-900">{num(go.data.added)}</strong> new {go.data.added === 1 ? 'code' : 'codes'} in “{v.name}”.</p>
      {own && (go.data.already_there > 0 || go.data.not_valid > 0) && <p className="mt-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{num(go.data.already_there)} were already there or belong to another voucher. {num(go.data.not_valid)} were not valid (4 to 64 letters, digits or dashes).</p>}
      <p className="mt-2 text-sm text-slate-600">{out ? 'Customers can use them now.' : 'Marbee gives them to customers together with the offer.'}</p>
    </Dialog>);
  return (
    <Dialog wide icon={KeyRound} title="Add codes" description={v.name} onClose={onClose} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={n < 1 || tooMany || go.isPending} onClick={() => go.mutate()}>{go.isPending ? 'Adding…' : `Add ${num(n)} ${n === 1 ? 'code' : 'codes'}`}</Button></>}>
      <div className="space-y-5">
        <div role="group" aria-label="Where the codes come from" className="grid gap-2 sm:grid-cols-2"><Choice icon={KeyRound} label="Marbee makes them" hint="Random and hard to guess" on={!own} onClick={() => setOwn(false)} /><Choice icon={Keyboard} label="My own codes" hint="Type, paste or upload" on={own} onClick={() => setOwn(true)} /></div>
        {own ? <><Field label="Your codes" hint="One per line. 4 to 64 letters, digits or dashes.">{(id) => <textarea id={id} rows={6} className={`${inputClass} h-auto py-2 font-mono`} value={text} placeholder={'DIWALI-001\nDIWALI-002'} onChange={(e) => setText(e.target.value)} />}</Field>
          <div><input ref={file} type="file" accept=".csv,.txt" className="hidden" aria-label="File with codes" onChange={(e) => { const f = e.target.files?.[0]; if (f) void f.text().then(setText); e.target.value = ''; }} /><Button size="sm" variant="secondary" onClick={() => file.current?.click()}><Upload className="mr-1.5 h-4 w-4" />Take them from a file</Button></div></>
          : <NumberField label="How many" value={count} onChange={setCount} hint={tooMany ? 'At most 10,000 at a time' : v.code_pattern ? `They start with ${v.code_pattern}` : 'Up to 10,000 at a time'} />}
        <Check label="I give these codes out myself" hint="For printed cards or leaflets. They work at once, for whoever brings them. Leave it off if Marbee should give them to customers." checked={out} onChange={setOut} />
        <OverLimit voucher={v} offer={offer} more={out ? n : n + v.available} />
        {go.isError && <ErrorState error={go.error} />}
      </div>
    </Dialog>
  );
}

export function RedeemDialog({ code, onClose }: { code?: string; onClose: () => void }) {
  const { tenantId, environment } = useAuth(); const refresh = useRefresh(); const [f, setF] = useState({ code: code ?? '', order: '', cart: '' });
  const go = useMutation({ mutationFn: () => markUsed(tenantId, environment, f.code, f.order, f.cart ? Number(f.cart) : null), onSuccess: refresh });
  return (
    <Dialog icon={ScanLine} title="Mark a code as used" description="For orders Marbee does not see. You can undo it later." onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Close</Button><Button disabled={!f.code.trim() || go.isPending || Boolean(go.data?.ok)} onClick={() => go.mutate()}>{go.isPending ? 'Checking…' : 'Mark as used'}</Button></>}>
      <div className="space-y-4">
        <Field label="Code">{(id) => <input id={id} readOnly={Boolean(code)} className={`${inputClass} font-mono uppercase`} value={f.code} onChange={(e) => { setF({ ...f, code: e.target.value }); go.reset(); }} />}</Field>
        <Field label="Order number" hint="Optional for a personal code">{(id) => <input id={id} className={inputClass} maxLength={100} value={f.order} onChange={(e) => { setF({ ...f, order: e.target.value }); go.reset(); }} />}</Field>
        <NumberField label="Order value" prefix="₹" value={f.cart} onChange={(cart) => { setF({ ...f, cart }); go.reset(); }} hint="Optional. Without it, a percent discount is not counted in rupees." />
        {go.isError && <ErrorState error={go.error} />}
        {go.isSuccess && (go.data.ok ? <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">{go.data.repeat ? 'Already recorded for this order.' : 'Marked as used.'}{go.data.discount != null && ` Discount: ${money(go.data.discount)}`}</p> : <p role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">{go.data.message ?? 'This code cannot be used.'}</p>)}
      </div>
    </Dialog>
  );
}

/** One code, or every code in stock when code is empty. */
export function GivenDialog({ voucher: v, offer, code, onClose }: { voucher: Voucher; offer?: LoyaltyOffer; code: string; onClose: () => void }) {
  const { tenantId, environment } = useAuth(); const refresh = useRefresh();
  const go = useMutation({ mutationFn: () => markGiven(tenantId, environment, v.id, code ? [code] : null), onSuccess: () => { refresh(); onClose(); } }); const many = !code && v.available !== 1;
  return (
    <Dialog icon={HandCoins} title={code ? `Mark ${code} as given?` : `Mark ${num(v.available)} ${many ? 'codes' : 'code'} as given?`} onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={go.isPending} onClick={() => go.mutate()}>{go.isPending ? 'Saving…' : 'Mark as given'}</Button></>}>
      <p className="text-sm text-slate-700">Do this when you hand out {many ? 'the codes' : 'the code'} yourself, for example on a printed card. {many ? 'They work' : 'It works'} at once for whoever brings {many ? 'them' : 'it'}, and Marbee will not give {many ? 'them' : 'it'} to anyone else. This cannot be undone.</p>
      <OverLimit voucher={v} offer={offer} more={code ? 1 : v.available} />
      {go.isError && <div className="mt-4"><ErrorState error={go.error} /></div>}
    </Dialog>
  );
}

/** Name, on or off. The link stays the same unless the person asks for a new one. */
function EditStore({ store: s, busy, error, onSave, onRenew, onClose }: { store: VoucherStore; busy: boolean; error: unknown; onSave: (name: string, active: boolean) => void; onRenew: () => void; onClose: () => void }) {
  const [name, setName] = useState(s.name); const [active, setActive] = useState(s.active);
  return (
    <Dialog icon={Store} title={`Edit ${s.name}`} description="The link stays the same. Staff do not need a new one." onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!name.trim() || busy} onClick={() => onSave(name.trim(), active)}>{busy ? 'Saving…' : 'Save'}</Button></>}>
      <div className="space-y-4">
        <Field label="Store name">{(id) => <input id={id} className={inputClass} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
        <Check label="Store can use vouchers" hint="Switch it off to stop the link for now. The same link works again when you switch it on." checked={active} onChange={setActive} />
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 p-4"><p className="min-w-48 flex-1 text-sm text-slate-600"><strong className="block text-slate-900">Link shared with the wrong person?</strong>Replace it. The old link stops at once.</p><Button size="sm" variant="secondary" disabled={busy} onClick={onRenew}><Link2 className="mr-1.5 h-4 w-4" />Replace link</Button></div>
        {Boolean(error) && <ErrorState error={error} />}
      </div>
    </Dialog>
  );
}

export function StoresDialog({ vouchers, onClose }: { vouchers: Voucher[]; onClose: () => void }) {
  const { tenantId, environment, hasPermission } = useAuth(); const refresh = useRefresh(); const can = hasPermission(PERMISSIONS.LOYALTY_PUBLISH);
  const [name, setName] = useState(''); const [made, setMade] = useState<{ name: string; link: string } | null>(null); const [renew, setRenew] = useState<VoucherStore | null>(null); const [edit, setEdit] = useState<VoucherStore | null>(null);
  const q = useQuery({ queryKey: ['voucher-stores', tenantId, environment], queryFn: () => fetchStores(tenantId, environment) });
  const save = useMutation({ mutationFn: (s: { id: string | null; name: string; active: boolean; fresh: boolean }) => saveStore(tenantId, environment, s.id, s.name, s.active, s.fresh), onSuccess: (r, s) => { if (r.key) setMade({ name: s.name, link: storeLink(r.key) }); else setMade(null); if (!s.id) setName(''); setRenew(null); setEdit(null); refresh(); } });
  const show = useMutation({ mutationFn: (s: VoucherStore) => fetchStoreKey(tenantId, environment, s), onSuccess: (key, s) => { if (key) setMade({ name: s.name, link: storeLink(key) }); else setRenew(s); } });
  const allowed = vouchers.filter((v) => v.onsite_allowed && v.status === 'active'); const local = /^(localhost|127\.|\[::1\])/.test(window.location.hostname);
  return (
    <Dialog full icon={Store} title="Store app" description="A link for your store staff. They enter the order number, scan the voucher, and Marbee marks it as used." onClose={onClose}>
      <div className="space-y-5">
        {allowed.length === 0 && <p className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900"><strong>No voucher can be used in a store yet.</strong> Open a voucher, choose Edit voucher, and switch on “Allow use in store”.</p>}
        {made && <section aria-label="Store link" className="rounded-2xl border-2 border-brand-600 bg-white p-5">
          <h3 className="text-lg font-semibold text-slate-900">Link for {made.name}</h3><p className="mt-1 text-sm text-slate-700">Anyone with this link can use vouchers, so give it only to staff.</p>
          <div className="mt-4 grid items-center gap-5 sm:grid-cols-[auto_1fr]"><Qr text={made.link} label={`QR code that opens the store app for ${made.name}`} file={`store-${made.name.replace(/[^\w-]+/g, '-')}`} />
            <div className="min-w-0"><p className="break-all rounded-lg bg-slate-100 p-3 font-mono text-xs text-slate-800">{made.link}</p><div className="mt-3 flex flex-wrap gap-2"><CopyLink text={made.link} /><a href={made.link} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 px-2 text-sm font-medium text-brand-700 hover:underline"><ExternalLink aria-hidden className="h-4 w-4" />Open it</a></div>
              {local && <p className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">You are using Marbee on your own computer, so this link opens only here. Open this page from Marbee's web address to copy a link that works in the store.</p>}</div></div>
        </section>}
        {can && <form className="flex flex-wrap items-end gap-3 rounded-2xl border border-slate-200 bg-white p-5" onSubmit={(e) => { e.preventDefault(); if (name.trim()) save.mutate({ id: null, name: name.trim(), active: true, fresh: true }); }}>
          <Field label="Store name" className="min-w-52 flex-1">{(id) => <input id={id} className={inputClass} maxLength={80} value={name} placeholder="For example Main Street" onChange={(e) => setName(e.target.value)} />}</Field><Button type="submit" disabled={!name.trim() || save.isPending}><Plus className="mr-1.5 h-4 w-4" />Add store</Button></form>}
        {save.isError && !edit && !renew && <ErrorState error={save.error} />}{show.isError && <ErrorState error={show.error} />}
        {q.isPending ? <Loading rows={2} /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : q.data.length > 0 && <ul aria-label="Stores" className="divide-y divide-slate-100 rounded-2xl border border-slate-200 bg-white">{q.data.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center gap-3 p-4"><div className="min-w-40 flex-1"><p className="flex items-center gap-2 font-semibold text-slate-900">{s.name}<Status value={s.active ? 'active' : 'paused'} /></p><p className="mt-0.5 text-sm text-slate-600">{num(s.used)} {s.used === 1 ? 'voucher' : 'vouchers'} used{s.last_used_at ? `, last on ${day(s.last_used_at)}` : ''}</p></div>
            {can && <><Button size="sm" variant="secondary" disabled={show.isPending || save.isPending} onClick={() => { save.reset(); if (s.can_show) show.mutate(s); else setRenew(s); }}><Link2 className="mr-1.5 h-4 w-4" />Show link</Button><Button size="sm" variant="secondary" onClick={() => { save.reset(); setEdit(s); }}><Pencil className="mr-1.5 h-4 w-4" />Edit</Button></>}</li>))}</ul>}
      </div>
      {edit && !renew && <EditStore store={edit} busy={save.isPending} error={save.error} onSave={(n, active) => save.mutate({ id: edit.id, name: n, active, fresh: false })} onRenew={() => { save.reset(); setRenew(edit); }} onClose={() => setEdit(null)} />}
      {renew && <Confirm title={`Make a new link for ${renew.name}?`} text={`${renew.can_show ? '' : 'The link of this store was not kept, so it cannot be shown. Make a new one once; after that you can see it any time. '}The old link stops working at once. Staff need the new one.`} action="Make new link" busy={save.isPending} error={save.error} onConfirm={() => save.mutate({ id: renew.id, name: renew.name, active: renew.active, fresh: true })} onClose={() => setRenew(null)} />}
    </Dialog>
  );
}
