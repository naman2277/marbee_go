import { useRef, type ReactNode } from 'react';
import { Plus, X } from 'lucide-react';
import { txt, type StepConfig } from '@/lib/journey-engine';

export const INPUT = 'h-8 w-full rounded-md border border-gray-200 bg-white px-2.5 text-xs text-gray-800 placeholder:text-gray-400 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 disabled:bg-gray-50 disabled:text-gray-500';
export const AREA = INPUT.replace('h-8', 'min-h-[72px] py-1.5 leading-relaxed');

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="block text-[11px] font-medium text-gray-600">{label}</span>
      {children}
      {hint && <span className="block text-[10.5px] leading-snug text-gray-500">{hint}</span>}
    </label>
  );
}
export function Pick({ value, onChange, options, label, empty }: { value: string; onChange: (v: string) => void; options: [string, string][]; label: string; empty?: string }) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className={INPUT}>
      {empty !== undefined && <option value="">{empty}</option>}
      {value && !options.some(([k]) => k === value) && <option value={value}>Not available any more</option>}
      {options.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
    </select>
  );
}
/** A text with an "Insert a value" list that puts {{name}} where the cursor is. */
export function TokenField({ label, value, onChange, names, area, hint, placeholder, mono }: { label: string; value: string; onChange: (v: string) => void; names: string[]; area?: boolean; hint?: string; placeholder?: string; mono?: boolean }) {
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const at = useRef<number | null>(null);
  const keep = () => { at.current = ref.current?.selectionStart ?? null; };
  const insert = (n: string) => {
    const k = Math.min(at.current ?? value.length, value.length), token = `{{${n}}}`;
    onChange(value.slice(0, k) + token + value.slice(k));
    at.current = k + token.length;
  };
  const common = { ref, value, placeholder, 'aria-label': label, onChange: (e: { target: { value: string } }) => { onChange(e.target.value); keep(); }, onSelect: keep, className: `${area ? AREA : INPUT}${mono ? ' font-mono' : ''}` };
  return (
    <div className="space-y-1">
      <span className="flex items-center justify-between gap-2 text-[11px] font-medium text-gray-600">{label}
        <select aria-label={`Insert a value into ${label}`} value="" onChange={(e) => e.target.value && insert(e.target.value)} className="max-w-[130px] cursor-pointer rounded bg-transparent text-[10.5px] font-semibold text-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-500/20">
          <option value="">Insert a value</option>{names.map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </span>
      {area ? <textarea {...common} /> : <input {...common} />}
      {hint && <span className="block text-[10.5px] leading-snug text-gray-500">{hint}</span>}
    </div>
  );
}
export function Check({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  return (
    <label className="flex cursor-pointer items-start gap-2 text-xs text-gray-700">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 h-3.5 w-3.5 rounded border-gray-300 text-indigo-600" />
      <span>{label}{hint && <span className="block text-[10.5px] text-gray-500">{hint}</span>}</span>
    </label>
  );
}
export function Span({ value, unit, onChange, label }: { value: unknown; unit: unknown; onChange: (value: string, unit: string) => void; label: string }) {
  return (
    <Field label={label}>
      <span className="flex gap-2">
        <input type="number" min={1} aria-label={`${label}: number`} value={txt(value)} onChange={(e) => onChange(e.target.value, txt(unit) || 'days')} className={INPUT} />
        <Pick label={`${label}: unit`} value={txt(unit) || 'days'} onChange={(u) => onChange(txt(value), u)} options={[['minutes', 'minutes'], ['hours', 'hours'], ['days', 'days'], ['weeks', 'weeks']]} />
      </span>
    </Field>
  );
}
export const COMPARE: [string, string][] = [['equals', 'is'], ['not_equals', 'is not'], ['contains', 'contains'], ['not_contains', 'does not contain'], ['gt', 'more than'], ['gte', 'at least'], ['lt', 'less than'], ['lte', 'at most'], ['is_set', 'has a value'], ['is_not_set', 'is empty']];
export const noValue = (op: unknown) => op === 'is_set' || op === 'is_not_set';

/** Rules on an event's details, all of which must be true. */
export function EventRules({ rules, onChange, details, label = "Only when the event's details match" }: { rules: StepConfig[]; onChange: (r: StepConfig[]) => void; details?: string[]; label?: string }) {
  const set = (i: number, p: StepConfig) => onChange(rules.map((r, k) => (k === i ? { ...r, ...p } : r)));
  return (
    <div className="space-y-2">
      <span className="block text-[11px] font-medium text-gray-600">{label}</span>
      {rules.map((r, i) => (
        <div key={i} className="space-y-1.5 rounded-lg border border-gray-200 bg-gray-50 p-2">
          <div className="flex gap-1.5">
            {details ? <Pick label="Detail" empty="Choose a detail" value={txt(r.property)} onChange={(property) => set(i, { property })} options={details.map((d) => [d, d.replace(/_/g, ' ')] as [string, string])} />
              : <input aria-label="Event detail" value={txt(r.property)} onChange={(e) => set(i, { property: e.target.value })} placeholder="e.g. amount" className={INPUT} />}
            <button type="button" aria-label="Remove rule" onClick={() => onChange(rules.filter((_, k) => k !== i))} className="rounded p-1.5 text-gray-400 hover:bg-gray-200 hover:text-gray-700"><X className="h-3.5 w-3.5" /></button>
          </div>
          <div className="flex gap-1.5">
            <Pick label="Comparison" value={txt(r.operator) || 'equals'} onChange={(operator) => set(i, { operator })} options={COMPARE} />
            {!noValue(r.operator) && <input aria-label="Value" value={txt(r.value)} onChange={(e) => set(i, { value: e.target.value })} placeholder="value" className={INPUT} />}
          </div>
        </div>
      ))}
      <button type="button" onClick={() => onChange([...rules, { property: '', operator: 'equals', value: '' }])} className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-600 hover:text-indigo-800"><Plus className="h-3 w-3" /> Add rule</button>
    </div>
  );
}
export const DAYS: [number, string][] = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [7, 'Sun']];
export function DayPicker({ value, onChange, label }: { value: number[]; onChange: (d: number[]) => void; label: string }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1">
      {DAYS.map(([d, l]) => (
        <button key={d} type="button" aria-pressed={value.includes(d)} onClick={() => onChange(value.includes(d) ? value.filter((x) => x !== d) : [...value, d].sort())}
          className={`rounded-md border px-2 py-1 text-[11px] font-medium ${value.includes(d) ? 'border-indigo-500 bg-indigo-50 text-indigo-700' : 'border-gray-200 text-gray-600 hover:bg-gray-50'}`}>{l}</button>
      ))}
    </div>
  );
}
