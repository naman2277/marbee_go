import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, ImageOff, Loader2, Search, Upload, X } from 'lucide-react';
import { useTenantScope } from '@/contexts/AuthContext';
import { fetchAssets, getAssetDisplayUrl, getAssetValidity, isAssetPubliclyAccessible, setAssetPublished, type MarbeeAsset } from '@/lib/assets';
import { pictureSize, uploadEmailPicture } from '@/lib/email-pictures';
import { PICTURE_TYPES, judgeFile, judgePicture, type EmailPicture } from '@/lib/email-links';
import { cleanEmailHtml } from '@/lib/html-safety';

export function StudioDialog({ title, wide, onClose, children, footer }: { title: string; wide?: boolean; onClose: () => void; children: ReactNode; footer: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    box.current?.querySelector<HTMLElement>('[data-first], input, textarea, button')?.focus();
    return () => before?.focus?.();
  }, []);
  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center p-3 sm:p-6" onKeyDown={(e) => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose(); }
      if (e.key !== 'Tab') return;
      const all = [...(box.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(.hidden), textarea, select, a[href]') ?? [])], first = all[0], last = all.at(-1);
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
    }}>
      <button type="button" tabIndex={-1} aria-label="Close" className="absolute inset-0 bg-slate-900/60" onClick={onClose} />
      <div ref={box} role="dialog" aria-modal="true" aria-label={title} className={`relative flex max-h-full w-full flex-col overflow-hidden rounded-xl bg-white shadow-2xl ${wide ? 'h-full max-w-7xl' : 'max-w-2xl'}`}>
        <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-5 py-3"><h2 className="font-semibold text-slate-900">{title}</h2><button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"><X className="h-4 w-4" /></button></div>
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-slate-200 px-5 py-3">{footer}</div>
      </div>
    </div>
  );
}
const main = 'rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50';
const second = 'rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50';
const field = 'mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-normal focus:border-brand-500 focus:outline-hidden';

export function Thumb({ src, className = 'h-14 w-20' }: { src: string; className?: string }) {
  const [bad, setBad] = useState(false);
  useEffect(() => setBad(false), [src]);
  return <span className={`flex shrink-0 items-center justify-center overflow-hidden rounded-md border border-slate-200 bg-slate-50 ${className}`}>{!src || bad || /\{\{/.test(src) ? <ImageOff className="h-4 w-4 text-slate-400" /> : <img src={src} alt="" onError={() => setBad(true)} className="h-full w-full object-contain" />}</span>;
}

/** Replace one picture: upload, one from Assets, or a web address. */
export function PictureDialog({ picture, onPick, onClose }: { picture: EmailPicture; onPick: (p: { src: string; alt: string }) => void; onClose: () => void }) {
  const { tenantId, environment } = useTenantScope();
  const [tab, setTab] = useState<'upload' | 'assets' | 'address'>('upload');
  const [file, setFile] = useState<{ file: File; url: string; error?: string; hints: string[] } | null>(null);
  const [asset, setAsset] = useState<{ asset: MarbeeAsset; url: string } | null>(null);
  const [address, setAddress] = useState(/^https?:/i.test(picture.src) ? picture.src : '');
  const [alt, setAlt] = useState(picture.alt);
  const [until, setUntil] = useState('');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const preview = file?.url;
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);
  const assets = useQuery({ queryKey: ['email-asset-pictures', tenantId, environment], enabled: tab === 'assets', queryFn: async () => {
    const list = (await fetchAssets(tenantId, environment)).filter((a) => PICTURE_TYPES.includes(a.mime_type ?? 'none')).slice(0, 200);
    return Promise.all(list.map(async (a) => ({ asset: a, url: (await getAssetDisplayUrl(a)) ?? '' })));
  } });

  const take = async (f: File | undefined) => {
    if (!f) return;
    setError('');
    const [w, h] = await pictureSize(f);
    setFile({ file: f, url: URL.createObjectURL(f), ...judgeFile(f, w, h) });
    if (!alt.trim()) setAlt(f.name.replace(/\.[a-z0-9]+$/i, '').replace(/[-_]+/g, ' '));
  };
  const ready = tab === 'upload' ? Boolean(file && !file.error) : tab === 'assets' ? Boolean(asset) : Boolean(address.trim());
  const use = async () => {
    setBusy(true); setError('');
    try {
      let src = address.trim();
      if (tab === 'upload' && file) src = (await uploadEmailPicture(tenantId, environment, file.file, until || undefined)).url;
      if (tab === 'assets' && asset) {
        if (isAssetPubliclyAccessible(asset.asset)) src = asset.asset.public_url!;
        else { const r = await setAssetPublished(asset.asset, true); if (r.error || !r.publicUrl) throw new Error('This picture could not be given a public address.'); src = r.publicUrl; }
      }
      if (tab === 'address') {
        const v = judgePicture({ src, alt });
        if (v.state === 'fix') throw new Error(v.text);
        if (v.state === 'ask' && !(await new Promise<boolean>((done) => { const i = new Image(); const t = setTimeout(() => done(false), 10_000); i.onload = () => { clearTimeout(t); done(true); }; i.onerror = () => { clearTimeout(t); done(false); }; i.src = src; }))) throw new Error('No picture opens at this address. Check it, or upload the picture.');
      }
      onPick({ src, alt: alt.trim() });
    } catch (e) { setError(e instanceof Error ? e.message : 'The picture could not be used.'); setBusy(false); }
  };
  const found = (assets.data ?? []).filter((a) => a.asset.name.toLowerCase().includes(search.trim().toLowerCase()));
  const today = new Date().toISOString().slice(0, 10);
  return (
    <StudioDialog title="Replace picture" onClose={onClose} footer={<><button type="button" className={second} onClick={onClose}>Cancel</button><button type="button" className={main} disabled={!ready || busy} onClick={() => void use()}>{busy ? 'One moment…' : 'Use this picture'}</button></>}>
      <div className="space-y-4 p-5">
        <div role="tablist" className="flex rounded-lg bg-slate-100 p-1 text-sm font-medium">{([['upload', 'Upload'], ['assets', 'From Assets'], ['address', 'Web address']] as const).map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => { setTab(id); setError(''); }} className={`flex-1 rounded-md py-1.5 ${tab === id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}>{label}</button>)}</div>
        {tab === 'upload' && <>
          <button type="button" data-first onClick={() => input.current?.click()} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); void take(e.dataTransfer.files[0]); }} className={`flex min-h-40 w-full flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed p-4 text-sm ${over ? 'border-brand-500 bg-brand-50' : 'border-slate-300 hover:bg-slate-50'}`}>
            {file && !file.error ? <img src={file.url} alt="" className="max-h-48 max-w-full object-contain" /> : <Upload className="h-6 w-6 text-slate-400" />}
            <span className="font-medium text-slate-700">{file ? 'Choose another picture' : 'Choose a picture, or drop it here'}</span><span className="text-xs text-slate-500">PNG, JPG, GIF or WebP, up to 5 MB</span></button>
          <input ref={input} type="file" accept={PICTURE_TYPES} className="hidden" onChange={(e) => { void take(e.target.files?.[0]); e.target.value = ''; }} />
          {file?.error ? <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{file.error}</p> : file && <ul className="space-y-1 text-sm text-slate-600">{file.hints.map((h, i) => <li key={h} className={i ? 'text-amber-700' : 'flex items-center gap-1.5'}>{!i && <CheckCircle2 className="h-4 w-4 text-emerald-500" />}{h}</li>)}</ul>}
          <label className="block text-sm font-medium text-slate-700">Use until (optional)<input type="date" min={today} value={until} onChange={(e) => setUntil(e.target.value)} className={field} /><span className="mt-1 block text-xs font-normal text-slate-500">After this date “Check links” reminds you to change the picture. Emails already sent keep showing it.</span></label>
        </>}
        {tab === 'assets' && <>
          <label className="relative block"><Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" /><input type="search" aria-label="Search pictures" placeholder="Search your pictures" value={search} onChange={(e) => setSearch(e.target.value)} className={`${field} mt-0 pl-9`} /></label>
          {assets.isLoading ? <p className="flex items-center gap-2 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" />Loading…</p> : assets.error ? <p className="text-sm text-red-700">Your pictures could not be loaded.</p> : !found.length ? <p className="py-8 text-center text-sm text-slate-500">No pictures found.</p> : (
            <div className="grid max-h-72 grid-cols-2 gap-2 overflow-y-auto sm:grid-cols-4">{found.map((a) => { const old = getAssetValidity(a.asset.metadata) === 'expired'; return (
              <button key={a.asset.id} type="button" disabled={old} aria-pressed={asset?.asset.id === a.asset.id} onClick={() => setAsset(a)} className={`rounded-lg border p-1.5 text-left ${asset?.asset.id === a.asset.id ? 'border-brand-600 ring-2 ring-brand-200' : 'border-slate-200 hover:border-brand-500'} disabled:opacity-50`}><Thumb src={a.url} className="h-20 w-full" /><span className="mt-1 block truncate text-xs text-slate-600">{old ? 'Expired: ' : ''}{a.asset.name}</span></button>); })}</div>)}
        </>}
        {tab === 'address' && <label className="block text-sm font-medium text-slate-700">Address of the picture<input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="https://" className={`${field} font-mono`} /></label>}
        <label className="block text-sm font-medium text-slate-700">Description (alt text)<input value={alt} maxLength={200} onChange={(e) => setAlt(e.target.value)} placeholder="For example: Red running shoes" className={field} /><span className="mt-1 block text-xs font-normal text-slate-500">Shown when pictures are blocked, and read aloud to blind people.</span></label>
        {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      </div>
    </StudioDialog>
  );
}

const INSERT = [['Unsubscribe link', '<a href="{{unsubscribe_url}}">Unsubscribe</a>'], ['Preferences link', '<a href="{{preferences_url}}">Email preferences</a>'], ['First name', '{{first_name}}'], ['Button', '<a href="https://" style="display:inline-block;padding:12px 24px;background:#4f46e5;color:#ffffff;border-radius:8px;text-decoration:none;font-weight:700;">Button</a>']] as const;

/** A large editor for the HTML of one block: code on the left, the result on the right. */
export function HtmlDialog({ code: start, converting, onApply, onClose }: { code: string; converting?: boolean; onApply: (code: string) => void; onClose: () => void }) {
  const [code, setCode] = useState(start);
  const [shown, setShown] = useState(start);
  const [phone, setPhone] = useState(false);
  const [adding, setAdding] = useState(false);
  const [asking, setAsking] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { const t = setTimeout(() => setShown(code), 250); return () => clearTimeout(t); }, [code]);
  const { html, removed } = cleanEmailHtml(shown);
  const insert = (text: string) => {
    const el = area.current; if (!el) return;
    const at = el.selectionStart; setCode(code.slice(0, at) + text + code.slice(el.selectionEnd));
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(at + text.length, at + text.length); });
  };
  const close = () => (code === start || asking ? onClose() : setAsking(true));
  return (
    <>
      <StudioDialog wide title="HTML editor" onClose={close} footer={<>
        <p className={`mr-auto text-sm ${asking || removed.length ? 'text-amber-700' : 'text-slate-500'}`}>{asking ? 'Your changes are not applied. Close anyway?' : removed.length ? `Not allowed in emails, will be taken out: ${removed.join(', ')}` : converting ? 'After this the block is edited as HTML. Undo brings the old block back.' : ''}</p>
        <button type="button" className={second} onClick={close}>{asking ? 'Close without applying' : 'Cancel'}</button>
        <button type="button" className={main} disabled={code === start && !converting} onClick={() => onApply(cleanEmailHtml(code).html)}>Apply</button></>}>
        <div className="flex h-full min-h-[480px] flex-col">
          <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2 text-xs">
            <span className="font-medium text-slate-500">Insert:</span><button type="button" onClick={() => setAdding(true)} className="rounded-md border border-slate-200 bg-white px-2 py-1 font-medium text-slate-700 hover:border-brand-500">Picture</button>
            {INSERT.map(([label, text]) => <button key={label} type="button" onClick={() => insert(text)} className="rounded-md border border-slate-200 bg-white px-2 py-1 font-medium text-slate-700 hover:border-brand-500">{label}</button>)}
            <span className="ml-auto flex rounded-md bg-slate-200 p-0.5 font-medium">{([[false, 'Computer'], [true, 'Phone']] as const).map(([v, label]) => <button key={label} type="button" aria-pressed={phone === v} onClick={() => setPhone(v)} className={`rounded px-2 py-0.5 ${phone === v ? 'bg-white shadow-sm' : 'text-slate-600'}`}>{label}</button>)}</span>
          </div>
          <div className="grid min-h-0 flex-1 md:grid-cols-2">
            <div className="relative flex min-h-[240px] overflow-hidden bg-slate-950 font-mono text-xs leading-5">
              <textarea ref={area} data-first aria-label="HTML code" value={code} spellCheck={false} onChange={(e) => { setCode(e.target.value); setAsking(false); }} className="min-w-0 flex-1 resize-none overflow-y-auto break-words bg-transparent p-4 text-slate-100 [color-scheme:dark] outline-none select-text" />
            </div>
            <div className="flex min-h-[240px] justify-center overflow-auto bg-slate-100 p-4"><iframe title="Result" sandbox="" srcDoc={`<!doctype html><meta name="viewport" content="width=device-width"><base target="_blank"><style>body{margin:0;padding:16px;font-family:Arial,sans-serif;background:#fff}img{max-width:100%}</style>${html}`} className="h-full rounded-md border border-slate-200 bg-white" style={{ width: phone ? 375 : '100%', maxWidth: 640 }} /></div>
          </div>
        </div>
      </StudioDialog>
      {adding && <PictureDialog picture={{ src: '', alt: '' }} onClose={() => setAdding(false)} onPick={(p) => { setAdding(false); const q = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;'); insert(`<img src="${q(p.src)}" alt="${q(p.alt)}" width="100%" style="display:block;max-width:100%;height:auto;border:0;">`); }} />}
    </>
  );
}
