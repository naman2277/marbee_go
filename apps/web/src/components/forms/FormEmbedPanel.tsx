import { useMemo, useState } from 'react';
import qrcode from 'qrcode-generator';
import { Check, Copy, Download, ExternalLink } from 'lucide-react';
import { Button, Card } from '@/components/ui';
import { getFormPublicUrl, type MarbeeForm } from '@/lib/forms';
import { copyText } from '@/lib/schema-export';

type Props = { form?: MarbeeForm; slug?: string; tenantId: string; environment: string; isPublished?: boolean };
type Kind = 'page' | 'popup' | 'button';
const KINDS: Array<{ id: Kind; label: string; text: string }> = [
  { id: 'page', label: 'In the page', text: 'The form is part of your page and grows with its content.' },
  { id: 'popup', label: 'Button with window', text: 'A button opens the form on top of your page.' },
  { id: 'button', label: 'Corner button', text: 'A button in the corner opens the form in a new tab.' },
];
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

export function embedCode(kind: Kind, url: string, name: string, label: string): string {
  const src = esc(url), origin = new URL(url).origin, title = esc(name);
  if (kind === 'button') return `<a href="${src}" target="_blank" rel="noopener" style="position:fixed;right:24px;bottom:24px;z-index:9999;padding:12px 20px;border-radius:999px;background:#0f172a;color:#fff;font:600 14px sans-serif;text-decoration:none">${esc(label)}</a>`;
  // Only messages of this very frame and of Marbee's address may change the height.
  const grow = (id: string) => `<script>
addEventListener('message', function (e) {
  var f = document.getElementById('${id}');
  if (f && e.origin === '${origin}' && e.source === f.contentWindow && e.data && e.data.type === 'marbee-form-height' && e.data.height > 0) f.style.height = Math.min(e.data.height, 8000) + 'px';
});
</script>`;
  const id = `marbee-form-${url.match(/forms\/([\w-]+)/)?.[1] ?? 'form'}`;
  if (kind === 'page') return `<iframe id="${id}" src="${src}" title="${title}" loading="lazy" style="width:100%;height:640px;border:0"></iframe>\n${grow(id)}`;
  return `<button type="button" onclick="document.getElementById('${id}-window').showModal()" style="padding:12px 24px;border:0;border-radius:8px;background:#4f46e5;color:#fff;font:600 14px sans-serif;cursor:pointer">${esc(label)}</button>
<dialog id="${id}-window" style="width:min(680px,94vw);height:min(800px,90vh);padding:0;border:0;border-radius:12px">
  <form method="dialog" style="text-align:right;margin:0;padding:8px"><button aria-label="Close" style="border:0;background:none;font-size:22px;cursor:pointer">&times;</button></form>
  <iframe src="${src}" title="${title}" loading="lazy" style="width:100%;height:calc(100% - 52px);border:0"></iframe>
</dialog>`;
}

export function FormEmbedPanel({ form, slug: propSlug, tenantId, environment, isPublished }: Props) {
  const [copied, setCopied] = useState(''), [kind, setKind] = useState<Kind>('page');
  const live = form ? form.status === 'published' : isPublished ?? false, url = getFormPublicUrl(form?.id ?? propSlug ?? '', tenantId, environment);
  const code = embedCode(kind, url, form?.name ?? 'Form', kind === 'page' ? '' : 'Open the form');
  const qr = useMemo(() => { const q = qrcode(0, 'M'); q.addData(url); q.make(); return q; }, [url]);
  const copy = async (id: string, text: string) => { await copyText(text); setCopied(id); setTimeout(() => setCopied(''), 2000); };
  const CopyButton = ({ id, text, label }: { id: string; text: string; label: string }) => <Button variant="secondary" size="sm" onClick={() => void copy(id, text)}>{copied === id ? <Check className="mr-1.5 h-4 w-4 text-emerald-600" /> : <Copy className="mr-1.5 h-4 w-4" />}<span aria-live="polite">{copied === id ? 'Copied' : label}</span></Button>;
  const saveQr = () => {
    const n = qr.getModuleCount(), c = document.createElement('canvas'), s = 12; c.width = c.height = (n + 8) * s; const x = c.getContext('2d')!; x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.fillStyle = '#000';
    for (let r = 0; r < n; r++) for (let k = 0; k < n; k++) if (qr.isDark(r, k)) x.fillRect((k + 4) * s, (r + 4) * s, s, s);
    const a = document.createElement('a'); a.href = c.toDataURL('image/png'); a.download = `form-${form?.slug ?? 'qr'}.png`; a.click();
  };
  const outside = /localhost|127\.0\.0\.1/.test(url), domains = form?.settings.security?.bot?.enforce_origin ? form.settings.allowed_domains ?? [] : [];
  return (
    <div className="space-y-6">
      {!live && <div className="flex flex-wrap items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900"><p className="flex-1"><b>This form is a draft.</b> Visitors see “not published yet”. You can already try it.</p><a href={`${url}${url.includes('?') ? '&' : '?'}preview=1`} target="_blank" rel="noreferrer" className="font-semibold underline">Try the draft</a></div>}
      {outside && <p className="rounded-xl border border-sky-200 bg-sky-50 p-4 text-sm text-sky-900">You are working on your own computer, so this link opens only here. Copy it from the live Marbee address before you share it.</p>}
      <Card className="p-5 sm:p-6">
        <h2 className="text-base font-semibold text-slate-900">Link and QR code</h2><p className="mt-1 text-sm text-slate-600">For messages, social posts and print.</p>
        <div className="mt-4 flex flex-col gap-6 sm:flex-row">
          <div className="min-w-0 flex-1 space-y-3">
            <input readOnly aria-label="Link to the form" value={url} onFocus={(e) => e.target.select()} className="w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 font-mono text-sm text-slate-800" />
            <div className="flex flex-wrap gap-2"><CopyButton id="url" text={url} label="Copy link" /><a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"><ExternalLink className="mr-1.5 h-4 w-4" />Open</a></div>
            <p className="text-sm text-slate-600">Know what works: add for example <code className="rounded bg-slate-100 px-1">{url.includes('?') ? '&' : '?'}utm_source=instagram</code> to the link. The source is kept with each response.</p>
          </div>
          <div className="shrink-0 text-center"><img src={qr.createDataURL(4, 8)} alt="QR code of the link" className="mx-auto h-36 w-36 rounded-lg border border-slate-200" /><Button size="sm" variant="ghost" className="mt-1" onClick={saveQr}><Download className="mr-1.5 h-4 w-4" />Save picture</Button></div>
        </div>
      </Card>
      <Card className="p-5 sm:p-6">
        <h2 className="text-base font-semibold text-slate-900">On your website</h2>
        <div role="group" aria-label="How it is shown" className="mt-4 flex flex-wrap gap-2">{KINDS.map((k) => <button key={k.id} type="button" aria-pressed={kind === k.id} onClick={() => setKind(k.id)} className={`rounded-lg border px-3 py-2 text-sm font-medium ${kind === k.id ? 'border-brand-600 bg-brand-50 text-brand-700' : 'border-slate-200 text-slate-700 hover:border-slate-300'}`}>{k.label}</button>)}</div>
        <p className="mt-3 text-sm text-slate-600">{KINDS.find((k) => k.id === kind)!.text}</p>
        <textarea readOnly aria-label="Code for your website" value={code} rows={9} onFocus={(e) => e.target.select()} className="mt-3 w-full rounded-lg bg-slate-950 p-4 font-mono text-xs leading-relaxed text-slate-100" />
        <div className="mt-2 flex flex-wrap items-center gap-3"><CopyButton id="code" text={code} label="Copy code" /><p className="text-sm text-slate-600">Paste it into an HTML block of your website (WordPress, Shopify, Webflow or your own page).</p></div>
        {domains.length > 0 && <p className="mt-3 text-sm text-slate-600">Works only on: {domains.join(', ')} (Settings, Protection).</p>}
      </Card>
    </div>
  );
}
