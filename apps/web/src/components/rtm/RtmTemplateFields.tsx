// RTM template studio → personalisation building blocks (D-045):
//   * VarField      text input/area with "Insert field" (payload fields only, with format + fallback) and "Add condition"
//   * ConditionDialog  builds {{#if …}}…{{else if …}}…{{else}}…{{/if}} from rules on payload fields, previewed live
//   * ShowIfEditor  "Show this block only when…" for buttons, images, chips (stored as show_if, evaluated by the engine)
// Every field offered comes from the template's sample request (event.email, event.payload.x …), so authors pick, never type, names.
import { useMemo, useRef, useState } from 'react';
import { Braces, Eye, EyeOff, GitBranch, Plus, Trash2, X } from 'lucide-react';
import { renderField, type RenderContext } from '@rtm-engine/personalize.ts';
import { evaluateCondition } from '@rtm-engine/validate.ts';
import { cn } from '@/lib/utils';

export type SampleField = { path: string; value: unknown };
export type RuleOp = 'eq' | 'neq' | 'contains' | 'not_contains' | 'gt' | 'gte' | 'lt' | 'lte' | 'exists' | 'not_exists';
export type Rule = { path: string; op: RuleOp; value?: unknown };
export type Cond = { match?: 'all' | 'any'; rules: Rule[] };

export const input = 'w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 outline-hidden transition focus:border-brand-500 focus:ring-2 focus:ring-brand-100 disabled:bg-slate-50';

const OPS: { op: RuleOp; label: string; needsValue: boolean; numeric?: boolean }[] = [
  { op: 'eq', label: 'is', needsValue: true },
  { op: 'neq', label: 'is not', needsValue: true },
  { op: 'contains', label: 'contains', needsValue: true },
  { op: 'not_contains', label: 'does not contain', needsValue: true },
  { op: 'gt', label: 'is greater than', needsValue: true, numeric: true },
  { op: 'gte', label: 'is at least', needsValue: true, numeric: true },
  { op: 'lt', label: 'is less than', needsValue: true, numeric: true },
  { op: 'lte', label: 'is at most', needsValue: true, numeric: true },
  { op: 'exists', label: 'has a value', needsValue: false },
  { op: 'not_exists', label: 'is empty / missing', needsValue: false },
];
const opInfo = (op: RuleOp) => OPS.find((o) => o.op === op) ?? OPS[0];

/** Leaf fields of a sample payload, e.g. booking.pnr, items.0.name. Lists also appear as a whole (for "contains"). */
export function flattenSample(v: unknown, prefix = '', out: SampleField[] = [], depth = 0): SampleField[] {
  if (depth > 6 || out.length > 300) return out;
  if (Array.isArray(v)) {
    if (prefix) out.push({ path: prefix, value: v });
    v.slice(0, 3).forEach((x, i) => flattenSample(x, prefix ? `${prefix}.${i}` : String(i), out, depth + 1));
  } else if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      if (!/^[A-Za-z0-9_]+$/.test(k)) continue; // not addressable by the template grammar
      flattenSample(x, prefix ? `${prefix}.${k}` : k, out, depth + 1);
    }
  } else if (prefix && /^[A-Za-z_]/.test(prefix)) {
    out.push({ path: prefix, value: v });
  }
  return out;
}

const show = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? `[${v.length} items]` : typeof v === 'string' ? `“${v.length > 24 ? `${v.slice(0, 23)}…` : v}”` : String(v));
const looksDate = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}.*)?$/.test(v);
const looksTime = (v: unknown) => typeof v === 'string' && /^\d{1,2}:\d{2}(:\d{2})?$/.test(v);

const FORMATS: { key: string; label: string; filter: string; when: (v: unknown) => boolean }[] = [
  { key: 'date', label: 'Date (15 Dec 2026)', filter: ' | date:"D MMM YYYY"', when: looksDate },
  { key: 'dateday', label: 'Date (Tue, 15 Dec)', filter: ' | date:"ddd, D MMM"', when: looksDate },
  { key: 'datetime', label: 'Date & time', filter: ' | datetime:"D MMM, h:mm A"', when: (v) => typeof v === 'string' && /T|\s\d{2}:/.test(v) && looksDate(v) },
  { key: 'time', label: 'Time (8:30 AM)', filter: ' | time:"h:mm A"', when: (v) => looksTime(v) || (typeof v === 'string' && /T\d{2}:/.test(v)) },
  { key: 'inr', label: 'Money (₹4,599.50)', filter: ' | currency:"INR"', when: (v) => typeof v === 'number' || (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v)) },
  { key: 'number', label: 'Number (1,240)', filter: ' | number', when: (v) => typeof v === 'number' },
  { key: 'title', label: 'Title Case', filter: ' | title', when: (v) => typeof v === 'string' },
  { key: 'upper', label: 'UPPER CASE', filter: ' | upper', when: (v) => typeof v === 'string' },
];

/** A value literal for the template grammar: number / true / false bare, text quoted (quotes inside dropped). */
function literal(raw: unknown, sampleValue: unknown, numeric: boolean): string {
  const s = String(raw ?? '').trim();
  if ((numeric || typeof sampleValue === 'number') && /^-?\d+(\.\d+)?$/.test(s)) return s;
  if (typeof sampleValue === 'boolean' && (s === 'true' || s === 'false')) return s;
  if (!s.includes('"')) return `"${s}"`;
  if (!s.includes("'")) return `'${s}'`;
  return `"${s.replace(/"/g, '')}"`;
}

/** Rules → the inline condition syntax the engine understands. */
export function condToSyntax(c: Cond, fields: SampleField[]): string {
  const sv = (p: string) => fields.find((f) => f.path === p)?.value;
  const parts = c.rules.filter((r) => r.path).map((r) => {
    const lit = () => literal(r.value, sv(r.path), Boolean(opInfo(r.op).numeric));
    switch (r.op) {
      case 'eq': return `${r.path} == ${lit()}`;
      case 'neq': return `${r.path} != ${lit()}`;
      case 'contains': return `${r.path} contains ${lit()}`;
      case 'not_contains': return `not ${r.path} contains ${lit()}`;
      case 'gt': return `${r.path} > ${lit()}`;
      case 'gte': return `${r.path} >= ${lit()}`;
      case 'lt': return `${r.path} < ${lit()}`;
      case 'lte': return `${r.path} <= ${lit()}`;
      case 'exists': return r.path;
      case 'not_exists': return `not ${r.path}`;
    }
  });
  return parts.join(c.match === 'any' ? ' or ' : ' and ');
}

export function describeCond(c: Cond): string {
  return c.rules.map((r) => `${r.path} ${opInfo(r.op).label}${opInfo(r.op).needsValue ? ` ${String(r.value ?? '')}` : ''}`).join(c.match === 'any' ? ' or ' : ' and ');
}

// ---------------------------------------------------------------------------------------------- rules editor

export function RuleRows({ cond, onChange, fields }: { cond: Cond; onChange: (c: Cond) => void; fields: SampleField[] }) {
  const set = (i: number, p: Partial<Rule>) => onChange({ ...cond, rules: cond.rules.map((r, j) => (j === i ? { ...r, ...p } : r)) });
  return (
    <div className="space-y-2">
      {cond.rules.length > 1 && (
        <div className="flex items-center gap-1 text-[11px] text-slate-600">
          Match
          {(['all', 'any'] as const).map((m) => (
            <button key={m} type="button" onClick={() => onChange({ ...cond, match: m })} aria-pressed={(cond.match ?? 'all') === m}
              className={cn('rounded-md px-2 py-0.5 font-bold', (cond.match ?? 'all') === m ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600')}>{m === 'all' ? 'all (and)' : 'any (or)'}</button>
          ))}
        </div>
      )}
      {cond.rules.map((r, i) => {
        const info = opInfo(r.op);
        const sample = fields.find((f) => f.path === r.path)?.value;
        return (
          <div key={i} className="flex flex-wrap items-center gap-1.5">
            <select className={cn(input, 'w-auto min-w-0 flex-[1_1_9rem] font-mono')} value={r.path} onChange={(e) => set(i, { path: e.target.value })} aria-label="Field">
              <option value="">Pick a field…</option>
              {fields.map((f) => <option key={f.path} value={f.path}>{f.path}</option>)}
            </select>
            <select className={cn(input, 'w-auto flex-[0_1_8.5rem]')} value={r.op} onChange={(e) => set(i, { op: e.target.value as RuleOp })} aria-label="Operator">
              {OPS.map((o) => <option key={o.op} value={o.op}>{o.label}</option>)}
            </select>
            {info.needsValue && (
              <input className={cn(input, 'w-auto min-w-0 flex-[1_1_6rem]')} value={String(r.value ?? '')} onChange={(e) => set(i, { value: e.target.value })}
                placeholder={sample !== undefined && !Array.isArray(sample) ? `e.g. ${String(sample)}` : 'value'} inputMode={info.numeric ? 'decimal' : undefined} aria-label="Value" />
            )}
            <button type="button" aria-label="Remove rule" className="rounded p-1 text-slate-400 hover:text-red-600"
              onClick={() => onChange({ ...cond, rules: cond.rules.filter((_, j) => j !== i) })}><Trash2 className="h-3.5 w-3.5" /></button>
          </div>
        );
      })}
      {cond.rules.some((r) => r.op === 'eq' || r.op === 'neq') && <p className="text-[10px] text-slate-400">“is” matches exactly, including capital letters. Use “contains” to ignore case.</p>}
      <button type="button" onClick={() => onChange({ ...cond, rules: [...cond.rules, { path: '', op: 'eq', value: '' }] })}
        className="inline-flex items-center gap-1 text-[11px] font-bold text-brand-700"><Plus className="h-3.5 w-3.5" />{cond.rules.length ? 'Add another check' : 'Add a check'}</button>
    </div>
  );
}

const ruleValid = (r: Rule) => Boolean(r.path) && (!opInfo(r.op).needsValue || String(r.value ?? '').trim() !== '');

// ---------------------------------------------------------------------------------------------- conditional text

type Case = { cond: Cond; text: string };

export function ConditionDialog({ fields, ctx, onInsert, onClose }: {
  fields: SampleField[]; ctx: RenderContext; onInsert: (snippet: string) => void; onClose: () => void;
}) {
  const [cases, setCases] = useState<Case[]>([{ cond: { match: 'all', rules: [{ path: fields[0]?.path ?? '', op: 'exists' }] }, text: '' }]);
  const [otherwise, setOtherwise] = useState('');
  const valid = cases.every((c) => c.cond.rules.length > 0 && c.cond.rules.every(ruleValid));
  const snippet = useMemo(() => {
    if (!valid) return '';
    let out = '';
    cases.forEach((c, i) => { out += `${i === 0 ? '{{#if' : '{{else if'} ${condToSyntax(c.cond, fields)}}}${c.text}`; });
    if (otherwise) out += `{{else}}${otherwise}`;
    return `${out}{{/if}}`;
  }, [cases, otherwise, valid, fields]);
  const preview = useMemo(() => (snippet ? renderField(snippet, ctx) : null), [snippet, ctx]);
  const setCase = (i: number, p: Partial<Case>) => setCases(cases.map((c, j) => (j === i ? { ...c, ...p } : c)));

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/40 p-4" role="dialog" aria-modal="true" aria-label="Add conditional text">
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
          <div>
            <p className="flex items-center gap-1.5 text-sm font-bold text-slate-900"><GitBranch className="h-4 w-4 text-brand-600" />Conditional text</p>
            <p className="text-[11px] text-slate-500">Show different text depending on the event’s payload.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"><X className="h-4 w-4" /></button>
        </div>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-5">
          {fields.length === 0 && <p className="rounded-xl bg-amber-50 p-3 text-xs text-amber-900">Add a sample request first: its fields are what conditions can check.</p>}
          {cases.map((c, i) => (
            <div key={i} className="space-y-2 rounded-2xl border border-slate-200 p-3">
              <div className="flex items-center justify-between">
                <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">{i === 0 ? 'If' : 'Else, if'}</p>
                {i > 0 && <button type="button" aria-label="Remove this case" onClick={() => setCases(cases.filter((_, j) => j !== i))} className="rounded p-1 text-slate-400 hover:text-red-600"><Trash2 className="h-3.5 w-3.5" /></button>}
              </div>
              <RuleRows cond={c.cond} onChange={(x) => setCase(i, { cond: x })} fields={fields} />
              <VarField label="Show this text" value={c.text} onChange={(t) => setCase(i, { text: t })} fields={fields} ctx={ctx} area noConditions placeholder="e.g. Your seat is {{seatNumber}}" />
            </div>
          ))}
          <button type="button" onClick={() => setCases([...cases, { cond: { match: 'all', rules: [{ path: '', op: 'eq', value: '' }] }, text: '' }])}
            className="inline-flex items-center gap-1 text-[11px] font-bold text-brand-700"><Plus className="h-3.5 w-3.5" />Add another case (else if)</button>
          <div className="rounded-2xl border border-dashed border-slate-300 p-3">
            <VarField label="Otherwise show (optional)" value={otherwise} onChange={setOtherwise} fields={fields} ctx={ctx} area noConditions placeholder="Leave empty to show nothing" />
          </div>
          {snippet && (
            <div className="space-y-1 rounded-2xl bg-slate-50 p-3">
              <p className="text-[11px] font-bold text-slate-700">With the sample request this shows:</p>
              {preview && preview.issues.length === 0
                ? <p className="whitespace-pre-wrap rounded-lg bg-white px-2 py-1.5 text-xs text-slate-800">{preview.text || <span className="italic text-slate-400">(nothing)</span>}</p>
                : <p className="text-xs text-red-600">{preview?.issues.map((x) => x.message).join(' · ')}</p>}
              <p className="break-all font-mono text-[10px] text-slate-400">{snippet}</p>
            </div>
          )}
        </div>
        <div className="flex justify-end gap-2 border-t border-slate-200 px-5 py-3">
          <button type="button" onClick={onClose} className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-bold text-slate-700">Cancel</button>
          <button type="button" disabled={!snippet} onClick={() => onInsert(snippet)} className="rounded-xl bg-brand-600 px-3 py-1.5 text-xs font-bold text-white disabled:opacity-50">Insert</button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------- text field

/** The "Insert field" popover: pick a field of the sample request, then a format and a fallback. Returns the token. */
export function FieldPicker({ fields, onInsert, onClose, align = 'right' }: {
  fields: SampleField[]; onInsert: (token: string) => void; onClose: () => void; align?: 'left' | 'right';
}) {
  const [pick, setPick] = useState<SampleField | null>(null);
  const [fmt, setFmt] = useState('');
  const [fallback, setFallback] = useState('');
  const [q, setQ] = useState('');
  const leaves = fields.filter((f) => !Array.isArray(f.value) && (!q || f.path.toLowerCase().includes(q.toLowerCase())));
  const insert = () => {
    if (!pick) return;
    const fm = FORMATS.find((x) => x.key === fmt);
    const fb = fallback.replace(/"/g, '').trim();
    onInsert(`{{${pick.path}${fm ? fm.filter : ''}${fb ? ` | default:"${fb}"` : ''}}}`);
  };
  return (
    <div className={cn('absolute top-full z-40 mt-1 w-72 rounded-xl border border-slate-200 bg-white p-2 text-left shadow-xl', align === 'right' ? 'right-0' : 'left-0')}
      onMouseDown={(e) => { if ((e.target as HTMLElement).tagName !== 'INPUT' && (e.target as HTMLElement).tagName !== 'SELECT') e.preventDefault(); }}>
      {!pick ? (
        <>
          <p className="px-1 pb-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">Fields from the sample request</p>
          {fields.length > 8 && <input className={cn(input, 'mb-1 py-1')} placeholder="Search fields" value={q} onChange={(e) => setQ(e.target.value)} autoFocus aria-label="Search fields" />}
          <div className="max-h-64 overflow-y-auto">
            {leaves.length === 0 && <p className="px-1 py-2 text-[11px] text-slate-500">{fields.length ? 'No match.' : 'Add a sample request (top of this tab) to see its fields.'}</p>}
            {leaves.map((f) => (
              <button key={f.path} type="button" onClick={() => setPick(f)} className="flex w-full items-center justify-between gap-2 rounded-md px-1.5 py-1 text-left hover:bg-brand-50">
                <span className="truncate font-mono text-[11px] text-slate-800">{f.path}</span>
                <span className="max-w-[45%] shrink-0 truncate text-[10px] text-slate-400">{show(f.value)}</span>
              </button>
            ))}
          </div>
        </>
      ) : (
        <div className="space-y-2 p-1">
          <p className="font-mono text-xs font-bold text-slate-900">{pick.path} <span className="font-sans font-normal text-slate-400">{show(pick.value)}</span></p>
          <label className="block space-y-0.5">
            <span className="text-[10px] font-bold text-slate-600">Format</span>
            <select className={input} value={fmt} onChange={(e) => setFmt(e.target.value)}>
              <option value="">As sent</option>
              {FORMATS.filter((x) => x.when(pick.value)).map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
            </select>
          </label>
          <label className="block space-y-0.5">
            <span className="text-[10px] font-bold text-slate-600">If missing, show</span>
            <input className={input} value={fallback} onChange={(e) => setFallback(e.target.value)} placeholder="Leave empty = the message fails if missing" />
          </label>
          <div className="flex justify-between">
            <button type="button" onClick={() => setPick(null)} className="text-[11px] font-semibold text-slate-500">Back</button>
            <button type="button" onClick={insert} className="rounded-lg bg-brand-600 px-2.5 py-1 text-[11px] font-bold text-white">Insert</button>
          </div>
        </div>
      )}
      <button type="button" onClick={onClose} className="mt-1 w-full rounded-md py-1 text-[10px] font-semibold text-slate-400 hover:bg-slate-50">Close</button>
    </div>
  );
}

/** Text input/area with "Insert field" (payload fields, format, fallback) and "Condition" (conditional text). */
export function VarField({ label, value, onChange, fields, ctx, area, max, hint, mono, placeholder, noConditions }: {
  label: string; value: string; onChange: (v: string) => void; fields: SampleField[]; ctx: RenderContext;
  area?: boolean; max?: number; hint?: string; mono?: boolean; placeholder?: string; noConditions?: boolean;
}) {
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const [open, setOpen] = useState(false);
  const [cond, setCond] = useState(false);
  const insertText = (token: string) => {
    const el = ref.current;
    const s = el?.selectionStart ?? value.length; const e = el?.selectionEnd ?? value.length;
    onChange(value.slice(0, s) + token + value.slice(e));
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(s + token.length, s + token.length); });
  };
  const count = [...value].length;
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-bold text-slate-700">{label}</span>
        <span className="flex items-center gap-1.5">
          {max && <span className={cn('text-[10px]', count > max ? 'text-red-600' : 'text-slate-400')}>{count}/{max}</span>}
          {!noConditions && (
            <button type="button" onClick={() => setCond(true)} className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-bold text-slate-700 hover:bg-slate-50">
              <GitBranch className="h-3 w-3" />Condition</button>
          )}
          <span className="relative">
            <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-bold text-brand-700 hover:bg-brand-50">
              <Braces className="h-3 w-3" />Insert field</button>
            {open && <FieldPicker fields={fields} onClose={() => setOpen(false)} onInsert={(t) => { insertText(t); setOpen(false); }} />}
          </span>
        </span>
      </div>
      {area
        ? <textarea ref={ref} className={cn(input, 'min-h-[80px] resize-y leading-relaxed', mono && 'font-mono')} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} aria-label={label} />
        : <input ref={ref} className={cn(input, mono && 'font-mono')} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} aria-label={label} />}
      {hint && <p className="text-[10px] text-slate-400">{hint}</p>}
      {cond && <ConditionDialog fields={fields} ctx={ctx} onClose={() => setCond(false)} onInsert={(s) => { insertText(s); setCond(false); }} />}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------- block visibility

/** "Always show" / "Show only when…" for one block. value undefined = always shown. */
export function ShowIfEditor({ value, onChange, fields, ctx, what = 'this block' }: {
  value: Cond | undefined; onChange: (c: Cond | undefined) => void; fields: SampleField[]; ctx: RenderContext; what?: string;
}) {
  const on = Boolean(value);
  const shownNow = useMemo(() => {
    if (!value || !value.rules.length || !value.rules.every(ruleValid)) return null;
    return evaluateCondition(value, ctx); // the exact check the server runs
  }, [value, ctx]);
  return (
    <div className={cn('rounded-xl border px-2.5 py-2', on ? 'border-violet-200 bg-violet-50/50' : 'border-slate-200 bg-white')}>
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-700">
          {on ? <Eye className="h-3.5 w-3.5 text-violet-600" /> : <Eye className="h-3.5 w-3.5 text-slate-400" />}
          {on ? `Show ${what} only when…` : `${what[0].toUpperCase()}${what.slice(1)} is always shown`}
        </span>
        <button type="button" onClick={() => onChange(on ? undefined : { match: 'all', rules: [{ path: fields[0]?.path ?? '', op: 'exists' }] })}
          className="text-[10px] font-bold text-violet-700 hover:underline">{on ? 'Always show' : 'Add condition'}</button>
      </div>
      {on && (
        <div className="mt-2 space-y-1.5">
          <RuleRows cond={value!} onChange={(c) => onChange(c.rules.length ? c : undefined)} fields={fields} />
          {shownNow !== null && (
            <p className={cn('flex items-center gap-1 text-[10px] font-semibold', shownNow ? 'text-emerald-700' : 'text-slate-500')}>
              {shownNow ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}With the sample request it is {shownNow ? 'shown' : 'hidden'}.</p>
          )}
        </div>
      )}
    </div>
  );
}
