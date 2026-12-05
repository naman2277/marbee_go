import { useEffect, useMemo, useRef, useState } from 'react';
import { Braces, CalendarDays, Clock, Columns3, Search } from 'lucide-react';

/*
 * Personalisation for Web Push messages (D-035): a "Personalise" menu that inserts {{tokens}} at the cursor,
 * and a text field that carries it. Columns come from the step before the Send step; system values are filled
 * at send time (date, add days, days back, weekday, month, year, time).
 */

const IDENT = /^[A-Za-z_][A-Za-z0-9_.]{0,63}$/;

type Item = { token: string; label: string; hint: string; icon: 'col' | 'date' | 'time' };

export function PersonalizeMenu({ columns, onInsert, align = 'right' }: { columns: string[]; onInsert: (token: string) => void; align?: 'left' | 'right' }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [fallback, setFallback] = useState('');
  const [days, setDays] = useState(7);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  const needle = q.trim().toLowerCase();
  const fb = fallback.replace(/[{}|]/g, '').trim().slice(0, 100);
  const n = Math.max(1, Math.min(3650, Math.round(days) || 1));
  const system: Item[] = useMemo(
    () => [
      { token: '{{system.today}}', label: 'Current date', hint: 'Send date, e.g. 5 Dec 2026', icon: 'date' },
      { token: `{{system.today+${n}}}`, label: `Add ${n} day${n === 1 ? '' : 's'}`, hint: `${n} day${n === 1 ? '' : 's'} after the send date`, icon: 'date' },
      { token: `{{system.today-${n}}}`, label: `${n} day${n === 1 ? '' : 's'} back`, hint: `${n} day${n === 1 ? '' : 's'} before the send date`, icon: 'date' },
      { token: '{{system.weekday}}', label: 'Weekday', hint: 'e.g. Saturday', icon: 'date' },
      { token: '{{system.month}}', label: 'Month', hint: 'e.g. December', icon: 'date' },
      { token: '{{system.year}}', label: 'Year', hint: 'e.g. 2026', icon: 'date' },
      { token: '{{system.time}}', label: 'Time', hint: 'Send time, 24-hour', icon: 'time' },
    ],
    [n],
  );
  const cols = columns.filter((c) => c.toLowerCase().includes(needle));
  const sys = system.filter((i) => !needle || i.label.toLowerCase().includes(needle) || i.token.toLowerCase().includes(needle) || 'date'.includes(needle));
  const custom = needle && IDENT.test(q.trim()) && !columns.some((c) => c.toLowerCase() === needle) && !needle.startsWith('system.') ? q.trim() : '';

  const pickColumn = (c: string) => {
    onInsert(fb ? `{{${c}|${fb}}}` : `{{${c}}}`);
    setOpen(false);
  };
  const pick = (token: string) => {
    onInsert(token);
    setOpen(false);
  };

  return (
    <div className="relative" ref={box}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-semibold text-indigo-600 hover:bg-indigo-50"
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <Braces className="h-3 w-3" /> Personalise
      </button>
      {open && (
        <div className={`absolute top-6 z-30 w-72 rounded-xl border border-slate-200 bg-white p-2 shadow-xl ${align === 'right' ? 'right-0' : 'left-0'}`} role="dialog" aria-label="Insert personalisation">
          <div className="flex items-center gap-1.5 rounded-lg border border-slate-200 px-2">
            <Search className="h-3.5 w-3.5 text-slate-400" />
            <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search columns and values" className="w-full py-1.5 text-xs focus:outline-none" />
          </div>
          <div className="mt-2 max-h-64 overflow-y-auto">
            <p className="px-1.5 pb-1 text-[10px] font-bold uppercase tracking-widest text-slate-400">From the previous step</p>
            {columns.length === 0 && !custom && <p className="px-1.5 pb-1 text-[11px] text-slate-500">Columns show here once the step before has run or has a schema. You can also type a column name.</p>}
            {cols.map((c) => (
              <button key={c} type="button" onClick={() => pickColumn(c)} className="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-xs hover:bg-slate-50">
                <Columns3 className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                <span className="truncate font-medium text-slate-800">{c}</span>
                <code className="ml-auto shrink-0 text-[10px] text-slate-400">{`{{${c}}}`}</code>
              </button>
            ))}
            {custom && (
              <button type="button" onClick={() => pickColumn(custom)} className="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-xs hover:bg-slate-50">
                <Columns3 className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                <span className="truncate text-slate-700">Use column “{custom}”</span>
              </button>
            )}
            {columns.length > 0 && cols.length === 0 && !custom && <p className="px-1.5 text-[11px] text-slate-400">No matching column.</p>}
            <label className="mt-1 flex items-center gap-1.5 px-1.5 text-[11px] text-slate-500">
              If empty, show
              <input value={fallback} onChange={(e) => setFallback(e.target.value)} placeholder="e.g. there" maxLength={100} className="w-full rounded border border-slate-200 px-1.5 py-0.5 text-[11px] focus:outline-none" />
            </label>

            <p className="mt-2 px-1.5 pb-1 text-[10px] font-bold uppercase tracking-widest text-slate-400">System</p>
            <label className="flex items-center gap-1.5 px-1.5 pb-1 text-[11px] text-slate-500">
              Days to add or go back
              <input type="number" min={1} max={3650} value={days} onChange={(e) => setDays(Number(e.target.value))} className="w-16 rounded border border-slate-200 px-1.5 py-0.5 text-[11px] focus:outline-none" />
            </label>
            {sys.map((i) => (
              <button key={i.label} type="button" onClick={() => pick(i.token)} className="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-xs hover:bg-slate-50">
                {i.icon === 'time' ? <Clock className="h-3.5 w-3.5 shrink-0 text-slate-400" /> : <CalendarDays className="h-3.5 w-3.5 shrink-0 text-slate-400" />}
                <span className="min-w-0">
                  <span className="block font-medium text-slate-800">{i.label}</span>
                  <span className="block text-[10px] text-slate-400">{i.hint}</span>
                </span>
                <code className="ml-auto shrink-0 text-[10px] text-slate-400">{i.token}</code>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** A message field (input or textarea) with a Personalise menu that inserts at the cursor. */
export function PersonalizedField({
  label,
  value,
  onChange,
  columns,
  placeholder,
  multiline = false,
  maxLength,
  rows = 3,
  className,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  columns: string[];
  placeholder?: string;
  multiline?: boolean;
  maxLength?: number;
  rows?: number;
  className: string;
}) {
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const caret = useRef<number | null>(null);
  const remember = () => {
    caret.current = ref.current?.selectionStart ?? null;
  };
  const insert = (token: string) => {
    const at = caret.current ?? value.length;
    const next = `${value.slice(0, at)}${token}${value.slice(at)}`;
    onChange(maxLength ? next.slice(0, maxLength) : next);
    const pos = at + token.length;
    caret.current = pos;
    requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.setSelectionRange(pos, pos);
    });
  };
  const common = {
    ref,
    value,
    placeholder,
    maxLength,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      onChange(e.target.value);
      caret.current = e.target.selectionStart;
    },
    onSelect: remember,
    onKeyUp: remember,
    onClick: remember,
    className,
    'aria-label': label,
  };
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between">
        <span className="text-xs font-semibold text-slate-600">{label}</span>
        <PersonalizeMenu columns={columns} onInsert={insert} />
      </div>
      {multiline ? <textarea rows={rows} {...common} /> : <input {...common} />}
    </div>
  );
}
