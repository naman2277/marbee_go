// Email part of the Broadcast composer: subject, then Preview, HTML Version and Text Version tabs.
import { useMemo, useState } from 'react';
import { ClipboardPaste, RefreshCw, Undo2 } from 'lucide-react';
import { Button } from '@/components/ui';
import { applyPersonalization } from '@/components/content-templates/channel-studio/channel-studio-utils';
import type { EmailContent } from '@/lib/content-templates';
import { convertHtmlToPlainText } from '@/lib/email-builder-sync';

type Tab = 'preview' | 'html' | 'text';
const TABS: { key: Tab; label: string }[] = [
  { key: 'preview', label: 'Preview' },
  { key: 'html', label: 'HTML Version' },
  { key: 'text', label: 'Text Version' },
];

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Readable text of the email, without the hidden inbox preview line. */
function textOf(html: string): string {
  if (!html.trim()) return '';
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('[style*="display:none"], [style*="display: none"]').forEach((n) => n.remove());
  return convertHtmlToPlainText(doc.body.innerHTML).trim();
}

const isBlank = (html: string) => !/<img\b|background(-image)?\s*[:=][^;>]*(url\(|https?:)/i.test(html) && !textOf(html);

/** Writes the inbox preview text into the HTML, where Broadcast keeps it. */
function withPreviewText(html: string, preheader: string | undefined): string {
  const text = preheader?.trim();
  if (!text || html.includes(text) || html.includes(escapeHtml(text))) return html;
  const line = `\n<!-- Preview text: shown after the subject in the inbox -->\n<div style="display:none;max-height:0;overflow:hidden">${escapeHtml(text)}</div>\n`;
  return /<body\b[^>]*>/i.test(html) ? html.replace(/<body\b[^>]*>/i, (tag) => tag + line) : line + html;
}

/** Keeps what a send needs; the studio's block tree would no longer match HTML edited here. */
export function emailFromTemplate(c: EmailContent): EmailContent {
  const html = c.html_body ?? '';
  const blank = isBlank(html);
  return {
    subject: c.subject ?? '',
    html_body: blank ? '' : withPreviewText(html, c.preheader),
    // Absent means "made from the HTML".
    plain_text: blank ? undefined : c.plain_text?.trim() || c.text_body?.trim() || undefined,
    from_name: c.from_name, from_email: c.from_email, reply_to: c.reply_to,
  };
}

/** Preview copy only: sample values, and links that cannot navigate the preview away. */
function previewDoc(html: string): string {
  const base = '<base target="_blank">';
  const out = applyPersonalization(html);
  return /<head\b[^>]*>/i.test(out) ? out.replace(/<head\b[^>]*>/i, (tag) => tag + base) : `<!doctype html><head>${base}</head>${out.replace(/^\s*<!doctype[^>]*>/i, '')}`;
}

export function EmailDraftEditor({ content, savedText, onChange }: {
  content: EmailContent;
  /** The text version was saved with this draft, so it is the marketer's own. */
  savedText: boolean;
  onChange: (c: EmailContent) => void;
}) {
  const html = content.html_body ?? '';
  const [tab, setTab] = useState<Tab>(html ? 'preview' : 'html');
  // A template's text version follows the HTML until the marketer writes their own here.
  const [ownText, setOwnText] = useState(savedText);
  const [undo, setUndo] = useState<EmailContent | null>(null);
  const [note, setNote] = useState('');

  const autoText = useMemo(() => textOf(html), [html]);
  const doc = useMemo(() => previewDoc(html), [html]);
  const blank = useMemo(() => isBlank(html), [html]);

  const setHtml = (next: string) => {
    setUndo(null);
    onChange({ ...content, html_body: next, plain_text: ownText ? content.plain_text : undefined });
  };

  const loadCopied = async () => {
    setNote('');
    let copied: string;
    try {
      copied = await navigator.clipboard.readText();
    } catch {
      setNote('The browser did not allow reading the clipboard. Click in the box below and press Ctrl+V instead.');
      return;
    }
    if (!/<[a-z!][^>]*>/i.test(copied)) {
      setNote('What you copied is not HTML. Copy the email’s HTML code first, then try again.');
      return;
    }
    // A different email: a text version written for the old one must not go out with it.
    setUndo(content);
    setOwnText(false);
    onChange({ ...content, html_body: copied, plain_text: undefined });
  };

  return (
    <div className="space-y-3">
      <label className="block text-xs font-semibold text-slate-700">
        Subject
        <input value={content.subject ?? ''} maxLength={200} onChange={(e) => onChange({ ...content, subject: e.target.value })} placeholder="Your 40% off is waiting" className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
      </label>

      <div className="flex justify-center">
        <div role="tablist" aria-label="Email versions" className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-1">
          {TABS.map((t) => (
            <button key={t.key} type="button" role="tab" id={`email-tab-${t.key}`} aria-selected={tab === t.key} aria-controls="email-tab-panel" onClick={() => setTab(t.key)}
              className={`rounded-md px-4 py-1.5 text-xs font-semibold ${tab === t.key ? 'bg-white text-brand-700 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}>
              {t.label}
            </button>
          ))}
        </div>
      </div>

      <div role="tabpanel" id="email-tab-panel" aria-labelledby={`email-tab-${tab}`}>
        {tab === 'preview' && (blank ? (
          <div className="rounded-xl border border-dashed border-slate-200 px-4 py-16 text-center text-xs text-slate-500">
            This email is empty. Pick a template, or add the HTML in <button type="button" onClick={() => setTab('html')} className="font-semibold text-brand-700 hover:underline">HTML Version</button>.
          </div>
        ) : (
          <div className="overflow-hidden rounded-xl border border-slate-200">
            <p className="truncate border-b border-slate-100 px-4 py-2 text-sm font-semibold text-slate-900">{applyPersonalization(content.subject ?? '') || 'Subject'}</p>
            <iframe title="Email preview" sandbox="" srcDoc={doc} className="h-[640px] w-full bg-white" />
          </div>
        ))}

        {tab === 'html' && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" size="sm" onClick={() => void loadCopied()}><ClipboardPaste className="mr-1.5 h-3.5 w-3.5" /> Load via HTML copy</Button>
              {undo && <Button variant="ghost" size="sm" onClick={() => { onChange({ ...undo, subject: content.subject }); setOwnText(Boolean(undo.plain_text)); setUndo(null); }}><Undo2 className="mr-1.5 h-3.5 w-3.5" /> Undo</Button>}
              <p className="text-[11px] text-slate-500">Copy your email’s HTML, then click to load it here. Preview text is set inside the HTML.</p>
            </div>
            {note && <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">{note}</p>}
            <textarea aria-label="Email HTML" value={html} onChange={(e) => setHtml(e.target.value)} spellCheck={false} placeholder="<!doctype html>…"
              className="h-[560px] w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs leading-relaxed text-slate-800" />
          </div>
        )}

        {tab === 'text' && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              {content.plain_text !== undefined && (
                <Button variant="secondary" size="sm" onClick={() => { setOwnText(false); onChange({ ...content, plain_text: undefined }); }}><RefreshCw className="mr-1.5 h-3.5 w-3.5" /> Make from HTML</Button>
              )}
              <p className="text-[11px] text-slate-500">
                {content.plain_text !== undefined
                  ? 'This text is separate from the HTML. Check it still matches after you change the HTML.'
                  : 'Made from the HTML automatically. Type here to write your own.'}
              </p>
            </div>
            <textarea aria-label="Email text version" value={content.plain_text ?? autoText} placeholder="The text version appears here once the email has content."
              onChange={(e) => { setOwnText(true); onChange({ ...content, plain_text: e.target.value }); }}
              className="h-[560px] w-full rounded-lg border border-slate-200 px-3 py-2 text-sm leading-relaxed" />
          </div>
        )}
      </div>
    </div>
  );
}
