import { useRef, useState } from 'react';
import { FileText, Loader2, Star, Upload, X } from 'lucide-react';
import type { FormField } from '@/lib/forms';
import { FILE_KINDS, safeLink } from '../../../../../supabase/functions/_shared/form-rules';

export type PickedFile = { id: string; name: string; size: number };
type Props = {
  field: FormField; value: unknown; onChange: (value: unknown) => void; id: string; error?: string; describedBy?: string; disabled?: boolean; accent: string;
  noticeUrl?: string | null;
  files?: PickedFile[]; onPick?: (files: File[]) => Promise<string | null>; onDropFile?: (id: string) => void;
};

const TYPES: Partial<Record<FormField['field_type'], string>> = { email: 'email', phone: 'tel', url: 'url', date: 'date', number: 'text' };
/** Lets phones and browsers offer the right suggestion. */
function autoComplete(f: FormField): string | undefined {
  if (f.field_type === 'email') return 'email';
  if (f.field_type === 'phone') return 'tel';
  const n = f.name.toLowerCase();
  return ({ name: 'name', full_name: 'name', first_name: 'given-name', last_name: 'family-name', company: 'organization', company_name: 'organization', city: 'address-level2', country: 'country-name', pincode: 'postal-code', zip: 'postal-code' } as Record<string, string>)[n];
}

export const inputClass = (error?: string) =>
  `w-full rounded-lg border bg-white px-3 py-2.5 text-base text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 disabled:bg-slate-50 sm:text-sm ${error ? 'border-red-400 focus:border-red-500 focus:ring-red-500/25' : 'border-slate-300 focus:border-brand-500 focus:ring-brand-500/25'}`;

const kb = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** The control for one question. The label, help and error text around it belong to the caller. */
export function FormInput({ field, value, onChange, id, error, describedBy, disabled, accent, noticeUrl, files = [], onPick, onDropFile }: Props) {
  const [hover, setHover] = useState(0), [busy, setBusy] = useState(false), pick = useRef<HTMLInputElement>(null);
  const aria = { 'aria-invalid': error ? true : undefined, 'aria-describedby': describedBy, 'aria-required': field.required || undefined, disabled } as const;
  const choice = 'flex min-h-11 cursor-pointer items-start gap-2.5 rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-800 hover:border-slate-300 has-checked:border-brand-500 has-checked:bg-brand-50/50 has-focus-visible:ring-2 has-focus-visible:ring-brand-500/40';
  const tick = 'mt-0.5 h-4 w-4 shrink-0 accent-brand-600';

  switch (field.field_type) {
    case 'textarea':
      return <textarea id={id} {...aria} value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} placeholder={field.placeholder} rows={4} className={inputClass(error)} />;
    case 'select':
      return (
        <select id={id} {...aria} value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} className={inputClass(error)}>
          <option value="">{field.placeholder || 'Please choose'}</option>
          {(field.options ?? []).map((o, i) => <option key={`${o}${i}`} value={o}>{o}</option>)}
        </select>
      );
    case 'radio':
    case 'multiselect': {
      const many = field.field_type === 'multiselect', list = Array.isArray(value) ? value as string[] : [];
      return (
        <div role={many ? 'group' : 'radiogroup'} aria-labelledby={`${id}-label`} aria-describedby={describedBy} aria-invalid={error ? true : undefined} aria-required={!many && field.required ? true : undefined} className="space-y-2">
          {(field.options ?? []).map((o, i) => (
            <label key={`${o}${i}`} className={choice}>
              <input id={i === 0 ? id : undefined} type={many ? 'checkbox' : 'radio'} name={id} disabled={disabled} checked={many ? list.includes(o) : value === o} className={tick}
                onChange={(e) => onChange(many ? (e.target.checked ? [...list, o] : list.filter((x) => x !== o)) : o)} />
              <span className="min-w-0 break-words">{o}</span>
            </label>
          ))}
        </div>
      );
    }
    case 'checkbox':
    case 'consent': {
      const link = safeLink(noticeUrl);
      return (
        <label className="flex min-h-11 cursor-pointer items-start gap-2.5 py-1.5 text-sm text-slate-800">
          <input id={id} type="checkbox" {...aria} checked={value === true} onChange={(e) => onChange(e.target.checked)} className={tick} />
          <span className="min-w-0 break-words">
            {field.placeholder || field.label}{field.required && <span className="text-red-600" aria-hidden> *</span>}
            {field.field_type === 'consent' && link && <> <a href={link} target="_blank" rel="noreferrer" className="font-medium underline">Privacy notice</a></>}
          </span>
        </label>
      );
    }
    case 'rating': {
      const max = field.max_value ?? 5, now = Number(value) || 0;
      return (
        <div role="radiogroup" aria-labelledby={`${id}-label`} aria-describedby={describedBy} aria-invalid={error ? true : undefined} className="flex flex-wrap items-center gap-0.5" onMouseLeave={() => setHover(0)}>
          {Array.from({ length: max }, (_, i) => i + 1).map((n) => (
            <label key={n} onMouseEnter={() => setHover(n)} className="cursor-pointer rounded p-1 has-focus-visible:ring-2 has-focus-visible:ring-brand-500">
              <input id={n === 1 ? id : undefined} type="radio" name={id} checked={now === n} disabled={disabled} onChange={() => onChange(n)} className="sr-only" aria-label={`${n} of ${max} stars`} />
              <Star aria-hidden className={`h-7 w-7 ${n <= (hover || now) ? 'fill-amber-400 text-amber-500' : 'text-slate-400'}`} />
            </label>
          ))}
          {now > 0 && <span className="ml-1.5 text-sm text-slate-600">{now} of {max}</span>}
        </div>
      );
    }
    case 'file': {
      const kinds = (field.accept?.length ? field.accept : ['image', 'pdf']).map((k) => FILE_KINDS[k]).filter(Boolean), max = field.max_files ?? 1;
      const take = async (list: FileList | null) => {
        const chosen = Array.from(list ?? []); if (!chosen.length || !onPick) return;
        setBusy(true); try { await onPick(chosen.slice(0, max - files.length)); } finally { setBusy(false); if (pick.current) pick.current.value = ''; }
      };
      return (
        <div className="space-y-2" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); if (!busy && !disabled) void take(e.dataTransfer.files); }}>
          {files.map((f) => (
            <div key={f.id} className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-800">
              <FileText className="h-4 w-4 shrink-0 text-slate-500" aria-hidden /><span className="min-w-0 flex-1 truncate">{f.name}</span><span className="text-xs text-slate-500">{kb(f.size)}</span>
              <button type="button" onClick={() => onDropFile?.(f.id)} aria-label={`Remove ${f.name}`} className="rounded p-1.5 text-slate-500 hover:bg-white hover:text-red-700"><X className="h-4 w-4" /></button>
            </div>
          ))}
          {files.length < max && (
            <div className={`rounded-lg border border-dashed p-4 text-center ${error ? 'border-red-400' : 'border-slate-300'}`}>
              <input ref={pick} id={id} type="file" multiple={max > 1} accept={kinds.flatMap((k) => k.exts.map((e) => `.${e}`)).join(',')} {...aria} disabled={disabled || busy} onChange={(e) => void take(e.target.files)} className="peer sr-only" />
              <label htmlFor={id} className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-800 peer-focus-visible:ring-2 peer-focus-visible:ring-brand-500 hover:bg-slate-50" style={{ color: accent }}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Upload className="h-4 w-4" aria-hidden />} {busy ? 'Uploading…' : 'Choose a file'}
              </label>
              <p className="mt-2 text-xs text-slate-500">{kinds.map((k) => k.label).join(', ')}. Up to {field.max_size_mb ?? 5} MB{max > 1 ? `, ${max} files` : ''}.</p>
            </div>
          )}
        </div>
      );
    }
    default: {
      const n = field.field_type === 'number';
      return <input id={id} {...aria} type={TYPES[field.field_type] ?? 'text'} inputMode={n ? 'decimal' : undefined} autoComplete={autoComplete(field)} value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} placeholder={field.placeholder} className={inputClass(error)} />;
    }
  }
}
