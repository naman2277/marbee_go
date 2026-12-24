import { useMemo, useState } from 'react';
import { Check, Copy, Pencil } from 'lucide-react';
import { Button } from '@/components/ui';
import { syncFieldsFromHtml } from '@/lib/form-html-fields';
import { addConsentBlock } from '@/lib/form-to-html';
import { htmlHasBox, isLayoutType } from '../../../../../../supabase/functions/_shared/form-rules';
import type { FormField } from '@/lib/forms';

type Props = { html: string; fields: FormField[]; savedFields: FormField[]; onChange: (html: string, fields: FormField[]) => void; /** the code of a visual form: to look at and copy */ readOnly?: boolean; onEdit?: () => void };

/** The code of a form. The questions follow what is typed. */
export function StudioCodePanel({ html, fields, savedFields, onChange, readOnly, onEdit }: Props) {
  const [copied, setCopied] = useState(false);
  const noFiles = useMemo(() => /<input[^>]+type=["']?file/i.test(html), [html]), box = useMemo(() => htmlHasBox({ html_content: html }), [html]);
  const asked = fields.filter((f) => !isLayoutType(f.field_type) && f.field_type !== 'file');
  const gone = readOnly ? [] : savedFields.filter((s) => !isLayoutType(s.field_type) && s.field_type !== 'file' && !fields.some((f) => f.name === s.name));
  const change = (next: string) => onChange(next, syncFieldsFromHtml(next, fields));
  const copy = async () => { try { await navigator.clipboard.writeText(html); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* not allowed: select and copy by hand */ } };
  const note = 'rounded-lg bg-amber-50 p-2.5 text-xs text-amber-900';
  return (
    <div className="flex h-full flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="form-html" className="flex-1 text-xs font-semibold text-slate-600">HTML of this form</label>
        <Button size="sm" variant="ghost" onClick={() => void copy()}>{copied ? <Check className="mr-1.5 h-3.5 w-3.5" /> : <Copy className="mr-1.5 h-3.5 w-3.5" />}{copied ? 'Copied' : 'Copy'}</Button>
        {readOnly && <Button size="sm" onClick={onEdit}><Pencil className="mr-1.5 h-3.5 w-3.5" />Edit the code</Button>}
      </div>
      {readOnly && <p className="rounded-lg bg-sky-50 p-2.5 text-xs text-sky-900">This is your form as code. Once you edit the code, you change questions here and no longer by dragging. You can go back with “Visual”.</p>}
      <textarea id="form-html" value={html} readOnly={readOnly} spellCheck={false} wrap="off" onChange={(e) => change(e.target.value)}
        onKeyDown={(e) => {
          // Tab indents, as in every code editor. Esc first lets Tab leave the field.
          if (e.key === 'Escape') { e.currentTarget.dataset.leave = '1'; return; }
          if (e.key !== 'Tab' || e.shiftKey || readOnly || e.currentTarget.dataset.leave) return;
          e.preventDefault(); document.execCommand('insertText', false, '  ');
        }}
        onBlur={(e) => { delete e.currentTarget.dataset.leave; }}
        className={`min-h-[360px] w-full flex-1 resize-none rounded-lg border border-slate-300 bg-slate-950 p-3 font-mono text-xs leading-relaxed text-slate-100 focus:outline-none focus:ring-2 focus:ring-brand-500 ${readOnly ? 'opacity-90' : ''}`} />
      {asked.length === 0 ? <p className={note}>No questions found. Every input needs a <code>name</code>.</p>
        : <div className="text-xs text-slate-600"><p className="font-medium">{asked.length} question{asked.length === 1 ? '' : 's'}</p><p className="mt-1 break-words font-mono text-[11px] text-slate-500">{asked.map((f) => f.name).join(', ')}</p></div>}
      {gone.length > 0 && <p className={note}>No longer in the code: <span className="font-mono">{gone.map((f) => f.name).join(', ')}</span>. New answers will not have it, and rules or mapping that use this name stop working. Old answers stay.</p>}
      {noFiles && <p className={note}>File inputs in HTML are not sent. Use the visual editor with the field “File upload”.</p>}
      {!readOnly && !box && <p className={note}>This code has no consent box for messages. <button type="button" className="font-semibold underline" onClick={() => change(addConsentBlock(html))}>Add it above the button</button></p>}
      {!readOnly && <p className="text-xs text-slate-500">Marbee fills in {'{{form_title}}'}, {'{{consent_text}}'} and the other double brackets. Your code runs shut off from Marbee; answers are saved when the form is sent. Esc, then Tab, leaves the code field.</p>}
    </div>
  );
}
