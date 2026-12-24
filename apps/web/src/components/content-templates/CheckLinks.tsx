import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, ExternalLink, Loader2, RefreshCw, XCircle } from 'lucide-react';
import { useTenantScope } from '@/contexts/AuthContext';
import { fetchAssets } from '@/lib/assets';
import { supabase } from '@/lib/supabase';
import { afterCheck, isOtherUnsubscribe, judgeLink, judgePicture, type EmailLink, type EmailPicture, type ServerFinding, type Verdict } from '@/lib/email-links';
import { Thumb } from './EmailPictures';

export type LinkRow = EmailLink & { key: string; blockId?: string };
export type PictureRow = EmailPicture & { key: string; blockId?: string };
type Props = {
  links: LinkRow[]; pictures: PictureRow[]; readOnly: boolean; service: boolean;
  onAddress: (row: LinkRow, next: string) => void; onPicture: (row: PictureRow) => void; onGo?: (blockId: string) => void; onAddFooter: () => void;
};

const SHOW: Record<Verdict['state'], { icon: typeof CheckCircle2; color: string }> = { ok: { icon: CheckCircle2, color: 'text-emerald-600' }, warn: { icon: AlertTriangle, color: 'text-amber-600' }, fix: { icon: XCircle, color: 'text-red-600' }, ask: { icon: Loader2, color: 'text-slate-400' } };
const Status = ({ v }: { v: Verdict }) => { const { icon: Icon, color } = SHOW[v.state]; return <span className={`flex items-start gap-1.5 text-sm ${color}`}><Icon className={`mt-0.5 h-4 w-4 shrink-0 ${v.state === 'ask' ? 'animate-spin' : ''}`} /><span>{v.text}</span></span>; };
const opens = (src: string) => new Promise<boolean>((done) => { const i = new Image(); const t = setTimeout(() => done(false), 10_000); i.onload = () => { clearTimeout(t); done(true); }; i.onerror = () => { clearTimeout(t); done(false); }; i.src = src; });

function Address({ row, disabled, onSave }: { row: LinkRow; disabled: boolean; onSave: (v: string) => void }) {
  const [v, setV] = useState(row.url);
  useEffect(() => setV(row.url), [row.url]);
  const save = () => { if (v.trim() !== row.url) onSave(v.trim()); };
  return <input aria-label={`Address of ${row.name}`} disabled={disabled} value={v} onChange={(e) => setV(e.target.value)} onBlur={save} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setV(row.url); }} placeholder="https://" className="w-full min-w-[220px] rounded-md border border-slate-200 px-2 py-1.5 font-mono text-xs focus:border-brand-500 focus:outline-hidden disabled:bg-slate-50" />;
}

/** Every link and picture of the email on one page, opened by the server to see whether it works. */
export function CheckLinks({ links, pictures, readOnly, service, onAddress, onPicture, onGo, onAddFooter }: Props) {
  const { tenantId, environment } = useTenantScope();
  const [round, setRound] = useState(0);
  const urls = useMemo(() => [...new Set([...links.filter((l) => judgeLink(l).state === 'ask').map((l) => l.url), ...pictures.filter((p) => judgePicture(p).state === 'ask').map((p) => p.src)])].sort(), [links, pictures]);
  const assets = useQuery({ queryKey: ['email-check-assets', tenantId, environment], queryFn: () => fetchAssets(tenantId, environment), staleTime: 60_000 });
  const check = useQuery({
    queryKey: ['email-link-check', round, urls], enabled: urls.length > 0, staleTime: 300_000, retry: false,
    queryFn: async () => {
      const found: Record<string, ServerFinding> = {}; let problem = '';
      for (let i = 0; i < urls.length; i += 60) {
        const { data, error } = await supabase.functions.invoke('link-check', { body: { urls: urls.slice(i, i + 60) } });
        if (error || !Array.isArray(data?.results)) { problem = 'The links could not be opened from the server just now. Pictures were checked in your browser.'; break; }
        for (const r of data.results) found[r.url] = r;
      }
      // Without the server a picture can still be tried here; a link cannot.
      if (problem) await Promise.all(pictures.filter((p) => judgePicture(p).state === 'ask').map(async (p) => { found[p.src] = (await opens(p.src)) ? { state: 'ok' } : { state: 'broken', note: 'The picture does not open' }; }));
      return { found, problem };
    },
  });
  const linkStatus = (l: LinkRow): Verdict => { const v = judgeLink(l); return v.state !== 'ask' || !check.data ? v : afterCheck(l.url, check.data.found[l.url]); };
  const pictureStatus = (p: PictureRow): Verdict => { const v = judgePicture(p); return v.state !== 'ask' || !check.data ? v : afterCheck(p.src, check.data.found[p.src], { alt: p.alt, until: assets.data?.find((a) => a.public_url === p.src)?.metadata.valid_until }); };
  const all = [...links.map(linkStatus), ...pictures.map(pictureStatus)], n = (s: Verdict['state']) => all.filter((v) => v.state === s).length;
  const has = links.some((l) => /^\{\{\s*unsubscribe_url\s*\}\}$/i.test(l.url));
  const other = links.find(isOtherUnsubscribe);
  const cell = 'px-4 py-3 align-top', head = 'px-4 py-2 text-left text-xs font-medium text-slate-500';
  const go = (id?: string) => id && onGo && <button type="button" onClick={() => onGo(id)} className="whitespace-nowrap text-sm font-medium text-brand-700 hover:underline">Show block</button>;
  return (
    <div className="flex-1 select-text overflow-y-auto bg-slate-50">
      <div className="mx-auto max-w-6xl space-y-5 p-4 sm:p-6">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <h2 className="text-lg font-semibold text-slate-900">Links and pictures</h2>
          <p role="status" className="text-sm text-slate-600">{check.isFetching ? 'Checking…' : <>{n('ok')} work · <span className={n('fix') ? 'font-semibold text-red-700' : ''}>{n('fix')} to fix</span> · {n('warn')} to look at</>}</p>
          <button type="button" disabled={check.isFetching || !urls.length} onClick={() => setRound((x) => x + 1)} className="ml-auto flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:border-brand-500 disabled:opacity-50"><RefreshCw className={`h-4 w-4 ${check.isFetching ? 'animate-spin' : ''}`} />Check again</button>
        </div>
        {check.data?.problem && !check.isFetching && <p className="rounded-lg bg-amber-50 px-4 py-2 text-sm text-amber-900">{check.data.problem}</p>}
        <section className="flex flex-wrap items-center gap-4 rounded-lg border border-slate-200 bg-white p-4">
          <div className="min-w-0 flex-1"><Status v={has ? { state: 'ok', text: 'Unsubscribe link is in the email' } : service ? { state: 'ok', text: 'Service message: no unsubscribe link needed' } : { state: 'fix', text: 'No unsubscribe link yet' }} />
            <p className="mt-1 text-sm text-slate-500">Marbee makes a personal, signed link for each customer. It opens your unsubscribe page, updates their consent and notes who clicked and who confirmed.</p></div>
          {!has && !service && !readOnly && <button type="button" onClick={() => (other ? onAddress(other, '{{unsubscribe_url}}') : onAddFooter())} className="rounded-lg bg-brand-600 px-3 py-2 text-sm font-semibold text-white hover:bg-brand-700">{other ? 'Use Marbee’s link' : 'Add it'}</button>}
          <a href="/content/default-pages/unsubscribe" target="_blank" rel="noopener" className="flex items-center gap-1 text-sm font-medium text-brand-700 hover:underline">Unsubscribe page<ExternalLink className="h-3.5 w-3.5" /></a>
          <a href="/content/default-pages/preferences" target="_blank" rel="noopener" className="flex items-center gap-1 text-sm font-medium text-brand-700 hover:underline">Preference centre<ExternalLink className="h-3.5 w-3.5" /></a>
        </section>
        <section className="overflow-hidden rounded-lg border border-slate-200 bg-white"><h3 className="border-b border-slate-100 px-4 py-3 font-semibold text-slate-900">Links ({links.length})</h3>
          {!links.length ? <p className="p-4 text-sm text-slate-500">There are no links in this email.</p> : <div className="overflow-x-auto"><table className="w-full"><thead className="bg-slate-50"><tr><th className={head}>Link name</th><th className={head}>Address</th><th className={head}>Status</th><th className={head}><span className="sr-only">Actions</span></th></tr></thead>
            <tbody className="divide-y divide-slate-100">{links.map((l) => { const v = linkStatus(l), end = check.data?.found[l.url]?.final_url; return <tr key={l.key}><td className={`${cell} max-w-[220px] break-words text-sm font-medium text-slate-900`}>{l.name}</td><td className={`${cell} w-2/5`}><Address row={l} disabled={readOnly} onSave={(x) => onAddress(l, x)} />{end && <p className="mt-1 break-all text-xs text-slate-500">Leads to {end}</p>}</td><td className={cell}><Status v={v} /></td><td className={cell}><span className="flex gap-3">{go(l.blockId)}{/^https?:\/\//i.test(l.url) && !/\{\{/.test(l.url) && <a href={l.url} target="_blank" rel="noopener noreferrer" className="text-sm font-medium text-brand-700 hover:underline">Open</a>}</span></td></tr>; })}</tbody></table></div>}</section>
        <section className="overflow-hidden rounded-lg border border-slate-200 bg-white"><h3 className="border-b border-slate-100 px-4 py-3 font-semibold text-slate-900">Pictures ({pictures.length})</h3>
          {!pictures.length ? <p className="p-4 text-sm text-slate-500">There are no pictures in this email.</p> : <div className="overflow-x-auto"><table className="w-full"><thead className="bg-slate-50"><tr><th className={head}>Picture</th><th className={head}>Description and address</th><th className={head}>Status</th><th className={head}><span className="sr-only">Actions</span></th></tr></thead>
            <tbody className="divide-y divide-slate-100">{pictures.map((p) => <tr key={p.key}><td className={cell}><Thumb src={p.src} /></td><td className={`${cell} w-2/5`}><p className="text-sm font-medium text-slate-900">{p.alt || 'No description'}</p><p className="mt-0.5 break-all font-mono text-xs text-slate-500">{/^data:/.test(p.src) ? 'Inside the email' : p.src}</p></td><td className={cell}><Status v={pictureStatus(p)} /></td><td className={cell}><span className="flex gap-3">{!readOnly && <button type="button" onClick={() => onPicture(p)} className="text-sm font-medium text-brand-700 hover:underline">Replace</button>}{go(p.blockId)}</span></td></tr>)}</tbody></table></div>}</section>
      </div>
    </div>
  );
}
