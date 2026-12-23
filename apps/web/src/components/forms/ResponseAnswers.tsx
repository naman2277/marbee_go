import { useState } from 'react';
import { Check, Download, Lock, Minus } from 'lucide-react';
import { formFileLink, NON_INPUT_FIELD_TYPES, type FormField, type FormSubmission } from '@/lib/forms';

const CHANNEL: Record<string, string> = { email: 'Email', sms: 'SMS', whatsapp: 'WhatsApp', web_push: 'Web Push', push: 'Web Push', rcs: 'RCS' };
export const isLocked = (v: unknown) => typeof v === 'string' && v.startsWith('mbe1.');
export function answerText(v: unknown): string { return v == null || v === '' ? '' : Array.isArray(v) ? v.join(', ') : v === true || v === 'true' ? 'Yes' : v === false || v === 'false' ? 'No' : typeof v === 'object' ? JSON.stringify(v) : String(v); }
const size = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

function FileButton({ file }: { file: NonNullable<FormSubmission['files']>[number] }) {
  const [state, setState] = useState<'busy' | string>('');
  return (
    <span className="block">
      <button type="button" disabled={state === 'busy'} onClick={async () => { setState('busy'); const r = await formFileLink(file.path, file.name); setState(r.error ? 'This file could not be opened.' : ''); if (r.url) window.location.assign(r.url); }} className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm font-medium text-brand-700 hover:bg-slate-50"><Download className="h-4 w-4 shrink-0" aria-hidden /><span className="truncate">{file.name}</span><span className="shrink-0 text-xs font-normal text-slate-500">{size(file.size)}</span></button>
      {state && state !== 'busy' && <span role="alert" className="mt-1 block text-xs text-red-700">{state}</span>}
    </span>
  );
}

/** Answers of one response, in the order of the form, then what the form no longer asks. */
export function ResponseAnswers({ fields, data, files, consents }: { fields: FormField[]; data: Record<string, unknown>; files?: FormSubmission['files']; consents?: FormSubmission['consents'] }) {
  const agreed = new Set((consents ?? []).map((c) => c.field)), asked = [...fields].sort((a, b) => a.sort_order - b.sort_order).filter((f) => !NON_INPUT_FIELD_TYPES.includes(f.field_type) && !agreed.has(f.name)), known = new Set(fields.map((f) => f.name));
  const rows = [...asked.map((f) => ({ name: f.name, label: f.label || f.name, old: false })), ...Object.keys(data).filter((k) => !known.has(k)).map((k) => ({ name: k, label: k, old: true }))];
  return (
    <>
      <dl className="divide-y divide-slate-100">
        {rows.map((r) => {
          const mine = (files ?? []).filter((x) => x.field === r.name), v = data[r.name];
          return (
            <div key={r.name} className="grid gap-1 py-2.5 sm:grid-cols-[180px_1fr] sm:gap-4">
              <dt className="break-words text-sm text-slate-600">{r.label}{r.old && <span className="block text-xs text-slate-500">no longer in the form</span>}</dt>
              <dd className="min-w-0 space-y-1.5 whitespace-pre-wrap break-words text-sm font-medium text-slate-900">{mine.length ? <>{mine.map((f) => <FileButton key={f.id} file={f} />)}<span className="block text-xs font-normal text-slate-500">Sent by a visitor and not checked for viruses.</span></> : isLocked(v) ? <span className="inline-flex items-center gap-1 text-slate-500"><Lock className="h-3.5 w-3.5" aria-hidden /> Encrypted</span> : answerText(v) || <span className="font-normal text-slate-400">No answer</span>}</dd>
            </div>
          );
        })}
      </dl>
      {!!consents?.length && (
        <div className="mt-4 space-y-2">
          <h3 className="text-sm font-semibold text-slate-900">Consents</h3>
          {consents.map((c, i) => (
            <div key={i} className="flex gap-2.5 rounded-lg border border-slate-200 p-3 text-sm">
              {c.given ? <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" aria-hidden /> : <Minus className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" aria-hidden />}
              <div className="min-w-0"><p className="font-medium text-slate-900">{c.given ? 'Agreed' : 'Did not agree'}{c.channels?.length ? `: ${c.channels.map((x) => CHANNEL[x] ?? x).join(', ')}` : ''}</p><p className="mt-0.5 break-words text-slate-600">“{c.text}”</p><p className="mt-0.5 text-xs text-slate-500">{c.purpose === 'marketing' ? 'Marketing' : c.purpose === 'transactional' ? 'Service messages' : 'Agreement'} · wording version {c.version}</p></div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

const SOURCE: Record<string, string> = { page: 'Page', referrer_host: 'Came from', utm_source: 'Source', utm_medium: 'Medium', utm_campaign: 'Campaign', utm_term: 'Term', utm_content: 'Content' };
export function ResponseSource({ meta }: { meta?: Record<string, string> | null }) {
  const rows = Object.entries(meta ?? {}).filter(([k, v]) => SOURCE[k] && v);
  if (!rows.length) return <p className="text-sm text-slate-500">Not known.</p>;
  return <dl className="space-y-1.5">{rows.map(([k, v]) => <div key={k} className="flex gap-3 text-sm"><dt className="w-24 shrink-0 text-slate-600">{SOURCE[k]}</dt><dd className="min-w-0 break-words text-slate-900">{v}</dd></div>)}</dl>;
}
