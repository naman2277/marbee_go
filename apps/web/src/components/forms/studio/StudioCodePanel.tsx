import { useMemo } from 'react';
import { syncFieldsFromHtml } from '@/lib/form-html-fields';
import type { FormField } from '@/lib/forms';

/** Pasted HTML: change the code, the questions follow. */
export function StudioCodePanel({ html, fields, onChange }: { html: string; fields: FormField[]; onChange: (html: string, fields: FormField[]) => void }) {
  const noFiles = useMemo(() => /<input[^>]+type=["']?file/i.test(html), [html]);
  return (
    <div className="flex h-full flex-col gap-3">
      <label htmlFor="form-html" className="text-xs font-semibold text-slate-600">HTML of this form</label>
      <textarea id="form-html" value={html} spellCheck={false} onChange={(e) => onChange(e.target.value, syncFieldsFromHtml(e.target.value, fields))}
        className="min-h-[360px] w-full flex-1 resize-y rounded-lg border border-slate-300 bg-slate-950 p-3 font-mono text-xs leading-relaxed text-slate-100 focus:outline-none focus:ring-2 focus:ring-brand-500" />
      {fields.length === 0 ? <p className="rounded-lg bg-amber-50 p-2.5 text-xs text-amber-900">No questions found. Every input needs a <code>name</code>.</p>
        : <div className="text-xs text-slate-600"><p className="font-medium">{fields.length} question{fields.length === 1 ? '' : 's'} found</p><p className="mt-1 break-words font-mono text-[11px] text-slate-500">{fields.map((f) => f.name).join(', ')}</p></div>}
      {noFiles && <p className="rounded-lg bg-amber-50 p-2.5 text-xs text-amber-900">File inputs in pasted HTML are not sent. Use a normal form with the field “File upload”.</p>}
      <p className="text-xs text-slate-500">Your code runs shut off from Marbee. Marbee takes the answers when the form is sent and shows the thank-you message after they are saved.</p>
    </div>
  );
}
