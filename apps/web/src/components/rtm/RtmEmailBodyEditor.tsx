// RTM template studio → email body editor (D-045). Three ways to edit the same `html` (and `text`):
//   * Visual     WYSIWYG with a formatting toolbar, buttons, images, dividers, fields and conditions
//   * HTML       code editor with line numbers and syntax highlighting (template tokens highlighted too)
//   * Plain text the text version, or generated from the HTML
// Plus starter layouts and a full-screen mode with a live desktop / mobile preview rendered by the server's engine.
//
// Security: template HTML is written by workspace members and opened by others (e.g. the approver). The visual
// canvas is a sandboxed iframe WITHOUT allow-scripts, so <script> and on*="" handlers in the HTML never run in
// Marbee; the parent only edits its DOM (allow-same-origin). Previews use sandbox="" (no scripts, no same-origin).
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlignCenter, AlignLeft, Bold, Braces, Code2, Eye, GitBranch, Image as ImageIcon, Italic, LayoutTemplate, Link2, List,
  ListOrdered, Maximize2, Minus, Monitor, MousePointerClick, RemoveFormatting, Smartphone, Type, Underline, Wand2, X,
} from 'lucide-react';
import { renderField, type RenderContext } from '@rtm-engine/personalize.ts';
import { cn } from '@/lib/utils';
import { ConditionDialog, FieldPicker, VarField, input, type SampleField } from './RtmTemplateFields';

type Mode = 'visual' | 'html' | 'text';
type Props = {
  html: string; text: string; onHtml: (v: string) => void; onText: (v: string) => void;
  fields: SampleField[]; ctx: RenderContext;
};

const FULL_DOC_RE = /<\s*(!doctype|html|head|style|script)\b/i;

/** innerHTML escapes > < & " inside text; template tokens must stay exactly as written. */
function restoreTokens(h: string): string {
  return h.replace(/\{\{[\s\S]*?\}\}/g, (m) => m.replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&quot;/g, '"').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&'));
}

// ---------------------------------------------------------------------------------------------- starter layouts

const wrap = (inner: string) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:24px 0;font-family:Arial,Helvetica,sans-serif">
  <tr>
    <td align="center">
      <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:12px">
        <tr>
          <td style="padding:32px;color:#0f172a;font-size:15px;line-height:1.6">
${inner}
          </td>
        </tr>
      </table>
      <p style="color:#94a3b8;font-size:12px;margin:16px 0 0">You received this because of activity on your account.</p>
    </td>
  </tr>
</table>`;

const BTN = 'display:inline-block;background:#4f46e5;color:#ffffff;padding:12px 22px;border-radius:8px;text-decoration:none;font-weight:bold';

const LAYOUTS: { key: string; name: string; text: string; html: string }[] = [
  { key: 'simple', name: 'Simple message', text: 'Heading, a paragraph and a sign-off', html: wrap(`            <h1 style="margin:0 0 12px;font-size:22px">Hi {{event.payload.customerName | default:"there"}},</h1>
            <p style="margin:0 0 12px">Write your message here.</p>
            <p style="margin:0">Thanks,<br>The team</p>`) },
  { key: 'action', name: 'Message with button', text: 'Heading, text and a call-to-action button', html: wrap(`            <h1 style="margin:0 0 12px;font-size:22px">Something needs your attention</h1>
            <p style="margin:0 0 20px">Explain what happened and what to do next.</p>
            <p style="margin:0 0 20px"><a href="https://www.example.com" style="${BTN}">Take action</a></p>
            <p style="margin:0;color:#64748b;font-size:13px">If the button does not work, copy this link: https://www.example.com</p>`) },
  { key: 'receipt', name: 'Confirmation / receipt', text: 'Summary table for bookings, orders, payments', html: wrap(`            <p style="margin:0 0 4px;color:#16a34a;font-weight:bold">Confirmed</p>
            <h1 style="margin:0 0 16px;font-size:22px">Your booking is confirmed</h1>
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e2e8f0;border-radius:8px;margin:0 0 20px">
              <tr><td style="padding:10px 14px;color:#64748b">Reference</td><td style="padding:10px 14px;text-align:right;font-weight:bold">{{event.eventId | default:"—"}}</td></tr>
              <tr><td style="padding:10px 14px;color:#64748b;border-top:1px solid #e2e8f0">Date</td><td style="padding:10px 14px;text-align:right;border-top:1px solid #e2e8f0">{{event.timestamp | date:"D MMM YYYY"}}</td></tr>
            </table>
            <p style="margin:0 0 20px"><a href="https://www.example.com" style="${BTN}">View details</a></p>
            <p style="margin:0">Thanks for choosing us.</p>`) },
];

/** Plain-text version from HTML: block ends become line breaks, links keep their address. */
function htmlToText(h: string): string {
  const doc = new DOMParser().parseFromString(`<body>${h.replace(/<\s*(script|style)[\s\S]*?<\/\s*\1\s*>/gi, '')}</body>`, 'text/html');
  doc.querySelectorAll('a[href]').forEach((a) => { const href = a.getAttribute('href') ?? ''; if (href && href !== a.textContent) a.append(` (${href})`); });
  doc.querySelectorAll('br').forEach((b) => b.replaceWith('\n'));
  doc.querySelectorAll('p,h1,h2,h3,h4,h5,h6,li,tr,div,table').forEach((b) => b.append('\n'));
  doc.querySelectorAll('li').forEach((li) => li.prepend('• '));
  return (doc.body.textContent ?? '').replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

// ---------------------------------------------------------------------------------------------- HTML code editor

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function highlightTag(tag: string): string {
  const m = tag.match(/^(<\/?)([a-zA-Z][\w:-]*)([\s\S]*?)(\/?>)$/);
  if (!m) return `<span class="text-rose-600">${esc(tag)}</span>`;
  const attrs = m[3].replace(/([\w:-]+)(\s*=\s*)?("[^"]*"|'[^']*'|[^\s"'>]+)?/g, (_all, name: string, eq?: string, val?: string) =>
    `<span class="text-amber-700">${esc(name)}</span>${eq ? esc(eq) : ''}${val ? `<span class="text-emerald-700">${esc(val)}</span>` : ''}`);
  return `<span class="text-sky-700">${esc(m[1])}</span><span class="text-sky-700 font-semibold">${esc(m[2])}</span>${attrs}<span class="text-sky-700">${esc(m[4])}</span>`;
}

function highlight(src: string): string {
  let out = '';
  let last = 0;
  const re = /(\{\{[\s\S]*?\}\})|(<!--[\s\S]*?-->)|(<\/?[a-zA-Z][^<>]*>)/g;
  for (let m = re.exec(src); m; m = re.exec(src)) {
    out += esc(src.slice(last, m.index));
    if (m[1]) out += `<span class="rounded bg-violet-100 text-violet-800">${esc(m[1])}</span>`;
    else if (m[2]) out += `<span class="italic text-slate-400">${esc(m[2])}</span>`;
    else out += highlightTag(m[3]);
    last = m.index + m[0].length;
  }
  return out + esc(src.slice(last)) + '\n';
}

const BLOCK = /^<\/?(html|head|body|table|thead|tbody|tr|td|th|div|p|h[1-6]|ul|ol|li|section|center|hr|br|meta|title|style)\b/i;

/** Gentle formatter: one block tag per line, 2-space indent; inline markup and text are left alone. */
function formatHtml(src: string): string {
  const parts = src.replace(/>\s+</g, '><').split(/(<[^<>]+>)/).filter((p) => p.trim() !== '');
  const lines: string[] = [];
  let depth = 0; let cur = '';
  const flush = () => { if (cur.trim()) lines.push('  '.repeat(Math.max(depth, 0)) + cur.trim()); cur = ''; };
  for (const p of parts) {
    const isTag = p.startsWith('<');
    if (isTag && BLOCK.test(p)) {
      const closing = p.startsWith('</');
      const selfClose = /\/>$/.test(p) || /^<(hr|br|meta)\b/i.test(p);
      flush();
      if (closing) depth -= 1;
      lines.push('  '.repeat(Math.max(depth, 0)) + p);
      if (!closing && !selfClose) depth += 1;
    } else cur += p;
  }
  flush();
  return lines.join('\n');
}

function CodeEditor({ value, onChange, taRef, tall }: { value: string; onChange: (v: string) => void; taRef: React.RefObject<HTMLTextAreaElement | null>; tall?: boolean }) {
  const preRef = useRef<HTMLPreElement>(null);
  const gutRef = useRef<HTMLDivElement>(null);
  const lines = value.split('\n').length;
  const html = useMemo(() => highlight(value), [value]);
  const sync = () => {
    const t = taRef.current; if (!t) return;
    if (preRef.current) { preRef.current.scrollTop = t.scrollTop; preRef.current.scrollLeft = t.scrollLeft; }
    if (gutRef.current) gutRef.current.scrollTop = t.scrollTop;
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Tab') return;
    e.preventDefault();
    const t = e.currentTarget; const s = t.selectionStart; const en = t.selectionEnd;
    onChange(value.slice(0, s) + '  ' + value.slice(en));
    requestAnimationFrame(() => t.setSelectionRange(s + 2, s + 2));
  };
  const font = 'font-mono text-[12px] leading-5';
  return (
    <div className={cn('flex overflow-hidden rounded-xl border border-slate-200 bg-white', tall ? 'h-full' : 'h-[460px]')}>
      <div ref={gutRef} aria-hidden className={cn(font, 'shrink-0 select-none overflow-hidden border-r border-slate-100 bg-slate-50 px-2 py-3 text-right text-slate-400')}>
        {Array.from({ length: lines }, (_, i) => <div key={i}>{i + 1}</div>)}
      </div>
      <div className="relative min-w-0 flex-1">
        <pre ref={preRef} aria-hidden className={cn(font, 'pointer-events-none absolute inset-0 m-0 overflow-hidden whitespace-pre p-3 text-slate-800')}
          dangerouslySetInnerHTML={{ __html: html }} />
        {/* highlight() escapes every character of the source; only its own <span> markup is HTML. */}
        <textarea ref={taRef} value={value} onChange={(e) => onChange(e.target.value)} onScroll={sync} onKeyDown={onKeyDown} spellCheck={false}
          wrap="off" aria-label="Email HTML"
          className={cn(font, 'absolute inset-0 h-full w-full resize-none whitespace-pre bg-transparent p-3 text-transparent caret-slate-900 outline-none selection:bg-brand-200/60')} />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------- visual editor

function VisualCanvas({ html, onChange, frameRef, tall }: { html: string; onChange: (v: string) => void; frameRef: React.RefObject<HTMLIFrameElement | null>; tall?: boolean }) {
  const lastOut = useRef<string | null>(null);
  const [ready, setReady] = useState(false);
  const doc = () => frameRef.current?.contentDocument ?? null;
  useEffect(() => {
    const d = doc();
    if (!ready || !d?.body) return;
    if (html !== lastOut.current) { d.body.innerHTML = html; lastOut.current = html; }
  }, [html, ready]); // eslint-disable-line react-hooks/exhaustive-deps
  const onLoad = () => {
    const d = doc(); if (!d?.body) return;
    d.body.innerHTML = html; lastOut.current = html;
    d.addEventListener('input', () => { const out = restoreTokens(d.body.innerHTML); lastOut.current = out; onChange(out); });
    setReady(true);
  };
  return (
    <div className={cn('overflow-hidden rounded-xl border border-slate-200 bg-slate-100', tall ? 'h-full' : 'h-[460px]')}>
      {/* No allow-scripts: nothing in the template's HTML can run. allow-same-origin only lets this page edit it. */}
      <iframe ref={frameRef} title="Email visual editor" sandbox="allow-same-origin" onLoad={onLoad} className="h-full w-full border-0"
        srcDoc={'<!doctype html><html><head><meta charset="utf-8"><style>html{background:#f1f5f9}body{max-width:640px;min-height:calc(100% - 48px);margin:24px auto;padding:8px;background:#fff;border-radius:12px;box-shadow:0 1px 3px rgba(15,23,42,.08);font:15px/1.6 Arial,Helvetica,sans-serif;color:#0f172a;outline:none}img{max-width:100%}hr{border:0;border-top:1px solid #e2e8f0;margin:20px 0}a{color:#4f46e5}</style></head><body contenteditable="true" spellcheck="true"></body></html>'} />
    </div>
  );
}

const TB = 'flex h-7 min-w-7 items-center justify-center gap-1 rounded-md px-1.5 text-[11px] font-semibold text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-40';

function VisualToolbar({ frameRef, fields, onCondition }: { frameRef: React.RefObject<HTMLIFrameElement | null>; fields: SampleField[]; onCondition: (insert: (s: string) => void) => void }) {
  const saved = useRef<Range | null>(null);
  const [ask, setAsk] = useState<null | 'link' | 'image' | 'button'>(null);
  const [url, setUrl] = useState('https://');
  const [label, setLabel] = useState('Button text');
  const [fieldOpen, setFieldOpen] = useState(false);
  const d = () => frameRef.current?.contentDocument ?? null;
  const save = () => { const sel = d()?.getSelection(); if (sel && sel.rangeCount) saved.current = sel.getRangeAt(0).cloneRange(); };
  const restore = () => {
    const doc = d(); if (!doc) return;
    doc.body.focus();
    const sel = doc.getSelection();
    if (sel && saved.current) { sel.removeAllRanges(); sel.addRange(saved.current); }
  };
  const run = (cmd: string, arg?: string) => { restore(); d()?.execCommand(cmd, false, arg); d()?.body.dispatchEvent(new Event('input')); };
  const insertHtml = (h: string) => run('insertHTML', h);
  const attr = (s: string) => s.replace(/"/g, '&quot;');
  const safeUrl = (u: string) => (/^(https:\/\/|mailto:|tel:|\{\{)/i.test(u.trim()) ? u.trim() : '');
  const apply = () => {
    const u = safeUrl(url);
    if (ask === 'link' && u) run('createLink', u);
    if (ask === 'image' && u) insertHtml(`<img src="${attr(u)}" alt="" style="max-width:100%;border-radius:8px">`);
    if (ask === 'button' && u) insertHtml(`<a href="${attr(u)}" style="${BTN}">${esc(label || 'Button')}</a>&nbsp;`);
    setAsk(null);
  };
  const btn = (title: string, icon: React.ReactNode, onClick: () => void) => (
    <button type="button" title={title} aria-label={title} className={TB} onMouseDown={(e) => { e.preventDefault(); save(); }} onClick={onClick}>{icon}</button>
  );
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-0.5 rounded-xl border border-slate-200 bg-white p-1">
        <select aria-label="Text style" className="h-7 rounded-md border-0 bg-transparent px-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
          onMouseDown={save} onChange={(e) => { run('formatBlock', e.target.value); e.target.value = ''; }} defaultValue="">
          <option value="" disabled>Text style</option><option value="p">Paragraph</option><option value="h1">Heading 1</option><option value="h2">Heading 2</option><option value="h3">Heading 3</option>
        </select>
        <span className="mx-1 h-5 w-px bg-slate-200" />
        {btn('Bold', <Bold className="h-3.5 w-3.5" />, () => run('bold'))}
        {btn('Italic', <Italic className="h-3.5 w-3.5" />, () => run('italic'))}
        {btn('Underline', <Underline className="h-3.5 w-3.5" />, () => run('underline'))}
        {btn('Clear formatting', <RemoveFormatting className="h-3.5 w-3.5" />, () => run('removeFormat'))}
        <span className="mx-1 h-5 w-px bg-slate-200" />
        {btn('Bulleted list', <List className="h-3.5 w-3.5" />, () => run('insertUnorderedList'))}
        {btn('Numbered list', <ListOrdered className="h-3.5 w-3.5" />, () => run('insertOrderedList'))}
        {btn('Align left', <AlignLeft className="h-3.5 w-3.5" />, () => run('justifyLeft'))}
        {btn('Align centre', <AlignCenter className="h-3.5 w-3.5" />, () => run('justifyCenter'))}
        <span className="mx-1 h-5 w-px bg-slate-200" />
        {btn('Link', <Link2 className="h-3.5 w-3.5" />, () => { setUrl('https://'); setAsk('link'); })}
        {btn('Button', <MousePointerClick className="h-3.5 w-3.5" />, () => { setUrl('https://'); setLabel('Button text'); setAsk('button'); })}
        {btn('Image', <ImageIcon className="h-3.5 w-3.5" />, () => { setUrl('https://'); setAsk('image'); })}
        {btn('Divider', <Minus className="h-3.5 w-3.5" />, () => insertHtml('<hr>'))}
        <span className="ml-auto flex items-center gap-1">
          <button type="button" className={cn(TB, 'border border-slate-200')} onMouseDown={(e) => { e.preventDefault(); save(); }} onClick={() => onCondition((s) => insertHtml(esc(s)))}>
            <GitBranch className="h-3.5 w-3.5" />Condition</button>
          <span className="relative">
            <button type="button" className={cn(TB, 'border border-slate-200 text-brand-700')} onMouseDown={(e) => { e.preventDefault(); save(); }} onClick={() => setFieldOpen(!fieldOpen)}>
              <Braces className="h-3.5 w-3.5" />Insert field</button>
            {fieldOpen && <FieldPicker fields={fields} onClose={() => setFieldOpen(false)} onInsert={(t) => { insertHtml(esc(t)); setFieldOpen(false); }} />}
          </span>
        </span>
      </div>
      {ask && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-brand-200 bg-brand-50/60 p-2">
          <span className="text-[11px] font-bold text-brand-800">{ask === 'link' ? 'Link to' : ask === 'image' ? 'Image address' : 'Button'}</span>
          {ask === 'button' && <input className={cn(input, 'w-40 py-1')} value={label} onChange={(e) => setLabel(e.target.value)} aria-label="Button text" />}
          <input className={cn(input, 'min-w-0 flex-1 py-1 font-mono')} value={url} onChange={(e) => setUrl(e.target.value)} autoFocus aria-label="Address"
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); apply(); } }} />
          <button type="button" onClick={apply} disabled={!safeUrl(url)} className="rounded-lg bg-brand-600 px-2.5 py-1 text-[11px] font-bold text-white disabled:opacity-40">Add</button>
          <button type="button" onClick={() => setAsk(null)} className="rounded-lg p-1 text-slate-500 hover:bg-white" aria-label="Cancel"><X className="h-3.5 w-3.5" /></button>
          <p className="w-full text-[10px] text-slate-500">https://, mailto: or tel: links only. A field like {'{{event.payload.url}}'} works too.</p>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------- the editor

function BodyEditor({ mode, html, text, onHtml, onText, fields, ctx, tall }: Props & { mode: Mode; tall?: boolean }) {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const taRef = useRef<HTMLTextAreaElement | null>(null);
  const [cond, setCond] = useState<null | ((s: string) => void)>(null);
  const [fieldOpen, setFieldOpen] = useState(false);
  const insertAtCursor = (s: string) => {
    const t = taRef.current; const a = t?.selectionStart ?? html.length; const b = t?.selectionEnd ?? html.length;
    onHtml(html.slice(0, a) + s + html.slice(b));
    requestAnimationFrame(() => { t?.focus(); t?.setSelectionRange(a + s.length, a + s.length); });
  };
  const fullDoc = FULL_DOC_RE.test(html);
  return (
    <div className={cn('flex min-h-0 flex-col gap-2', tall && 'h-full')}>
      {mode === 'visual' && (fullDoc
        ? <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">This email is a full HTML document (it has <code>&lt;html&gt;</code>, <code>&lt;head&gt;</code> or styles). Edit it in <b>HTML</b> so nothing is lost; the preview shows the result.</div>
        : <>
            <VisualToolbar frameRef={frameRef} fields={fields} onCondition={(ins) => setCond(() => ins)} />
            <div className={cn(tall && 'min-h-0 flex-1')}><VisualCanvas html={html} onChange={onHtml} frameRef={frameRef} tall={tall} /></div>
          </>)}
      {mode === 'html' && (
        <>
          <div className="flex flex-wrap items-center gap-1 rounded-xl border border-slate-200 bg-white p-1">
            <button type="button" className={TB} onClick={() => onHtml(formatHtml(html))}><Wand2 className="h-3.5 w-3.5" />Format</button>
            <span className="text-[10px] text-slate-400">Tab indents · fields highlighted in violet</span>
            <span className="ml-auto flex items-center gap-1">
              <button type="button" className={cn(TB, 'border border-slate-200')} onClick={() => setCond(() => insertAtCursor)}><GitBranch className="h-3.5 w-3.5" />Condition</button>
              <span className="relative">
                <button type="button" className={cn(TB, 'border border-slate-200 text-brand-700')} onClick={() => setFieldOpen(!fieldOpen)}><Braces className="h-3.5 w-3.5" />Insert field</button>
                {fieldOpen && <FieldPicker fields={fields} onClose={() => setFieldOpen(false)} onInsert={(t) => { insertAtCursor(t); setFieldOpen(false); }} />}
              </span>
            </span>
          </div>
          <div className={cn(tall && 'min-h-0 flex-1')}><CodeEditor value={html} onChange={onHtml} taRef={taRef} tall={tall} /></div>
        </>
      )}
      {mode === 'text' && (
        <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] text-slate-500">Shown by mail apps that do not display HTML. Optional, but improves delivery.</p>
            <button type="button" className={cn(TB, 'border border-slate-200')} onClick={() => onText(htmlToText(html))} disabled={!html.trim()}><Wand2 className="h-3.5 w-3.5" />Create from HTML</button>
          </div>
          <VarField label="Plain-text version" value={text} onChange={onText} fields={fields} ctx={ctx} area />
        </div>
      )}
      {cond && <ConditionDialog fields={fields} ctx={ctx} onClose={() => setCond(null)} onInsert={(s) => { cond(s); setCond(null); }} />}
    </div>
  );
}

function ModeTabs({ mode, setMode }: { mode: Mode; setMode: (m: Mode) => void }) {
  return (
    <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5" role="tablist" aria-label="Editor mode">
      {([['visual', Type, 'Visual'], ['html', Code2, 'HTML'], ['text', List, 'Plain text']] as const).map(([k, Icon, l]) => (
        <button key={k} type="button" role="tab" aria-selected={mode === k} onClick={() => setMode(k)}
          className={cn('flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-semibold', mode === k ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-800')}>
          <Icon className="h-3.5 w-3.5" />{l}</button>
      ))}
    </div>
  );
}

function LayoutMenu({ hasContent, onPick }: { hasContent: boolean; onPick: (html: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="relative">
      <button type="button" className={cn(TB, 'border border-slate-200 bg-white')} onClick={() => setOpen(!open)} aria-expanded={open}><LayoutTemplate className="h-3.5 w-3.5" />Layouts</button>
      {open && (
        <div className="absolute right-0 top-full z-40 mt-1 w-72 rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl">
          <p className="px-1.5 pb-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">Start from a layout</p>
          {LAYOUTS.map((l) => (
            <button key={l.key} type="button" className="block w-full rounded-lg px-2 py-1.5 text-left hover:bg-brand-50"
              onClick={() => { if (!hasContent || window.confirm('Replace the current body with this layout?')) onPick(l.html); setOpen(false); }}>
              <span className="block text-xs font-semibold text-slate-800">{l.name}</span>
              <span className="block text-[10px] text-slate-500">{l.text}</span>
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

/** Live preview of the body only, through the engine (same as the server; values HTML-escaped). */
function LivePreview({ html, ctx }: { html: string; ctx: RenderContext }) {
  const [size, setSize] = useState<'desktop' | 'mobile'>('desktop');
  const r = useMemo(() => renderField(html, ctx, 'html', 'html'), [html, ctx]);
  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      <div className="flex items-center justify-between">
        <p className="flex items-center gap-1 text-[11px] font-bold text-slate-600"><Eye className="h-3.5 w-3.5" />Live preview · sample request</p>
        <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5">
          {([['desktop', Monitor], ['mobile', Smartphone]] as const).map(([k, Icon]) => (
            <button key={k} type="button" onClick={() => setSize(k)} aria-pressed={size === k} aria-label={k}
              className={cn('rounded-md px-2 py-1', size === k ? 'bg-slate-900 text-white' : 'text-slate-500 hover:bg-slate-50')}><Icon className="h-3.5 w-3.5" /></button>
          ))}
        </div>
      </div>
      {r.issues.length > 0 && <p className="rounded-lg bg-amber-50 px-2 py-1 text-[11px] text-amber-900">{r.issues.map((i) => i.message).join(' · ')}</p>}
      <div className="flex min-h-0 flex-1 justify-center overflow-auto rounded-xl border border-slate-200 bg-slate-100 p-3">
        <iframe title="Email preview" sandbox="" className={cn('h-full min-h-[400px] rounded-lg border-0 bg-white shadow', size === 'desktop' ? 'w-full max-w-[680px]' : 'w-[375px]')}
          srcDoc={`<!doctype html><meta charset="utf-8"><style>body{margin:0;font:15px/1.6 Arial,Helvetica,sans-serif;color:#0f172a}img{max-width:100%}</style>${r.text}`} />
      </div>
    </div>
  );
}

export function EmailBodyEditor(props: Props) {
  const [mode, setMode] = useState<Mode>(() => (FULL_DOC_RE.test(props.html) ? 'html' : 'visual'));
  const [full, setFull] = useState(false);
  useEffect(() => {
    if (!full) return undefined;
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') setFull(false); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [full]);
  const bar = (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <ModeTabs mode={mode} setMode={setMode} />
      <span className="flex items-center gap-1.5">
        <LayoutMenu hasContent={Boolean(props.html.trim())} onPick={props.onHtml} />
        {!full && <button type="button" className={cn(TB, 'border border-slate-200 bg-white')} onClick={() => setFull(true)}><Maximize2 className="h-3.5 w-3.5" />Full screen</button>}
      </span>
    </div>
  );
  return (
    <>
      {!full && <div className="space-y-2">{bar}<BodyEditor {...props} mode={mode} /></div>}
      {full && (
        <div className="fixed inset-0 z-[70] flex flex-col bg-slate-50" role="dialog" aria-modal="true" aria-label="Email body editor">
          <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-slate-200 bg-white px-4">
            <p className="text-sm font-bold text-slate-900">Email body</p>
            <div className="flex-1 px-4">{bar}</div>
            <button type="button" onClick={() => setFull(false)} className="rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-brand-700">Done</button>
          </header>
          <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 p-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <div className="min-h-0"><BodyEditor {...props} mode={mode} tall /></div>
            <div className="hidden min-h-0 lg:block"><LivePreview html={props.html} ctx={props.ctx} /></div>
          </div>
        </div>
      )}
    </>
  );
}
