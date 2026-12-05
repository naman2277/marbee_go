import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Braces, CalendarDays, Clock, Columns3, Minus, Plus, Search } from 'lucide-react';
import { systemValue } from '@/lib/push-personalization';
import { browserTimeZone } from '@/lib/push-personalization-ui';

/*
 * Personalisation for Web Push messages (D-035): a "Personalise" menu that inserts {{tokens}} at the cursor,
 * and a text field that carries it. Columns come from the steps before the Send step; system values are filled
 * at send time (date, add days, days back, weekday, month, year, time).
 * The menu floats above everything (portal), so it is never cut off by a scrolling panel or popup.
 */

const IDENT = /^[A-Za-z_][A-Za-z0-9_.]{0,63}$/;
const MENU_W = 320;
const MENU_H = 380;

type SysItem = { key: string; label: string; token: string; name: string; icon: 'date' | 'time'; days?: 'after' | 'before' };

export function PersonalizeMenu({ columns, onInsert, tz }: { columns: string[]; onInsert: (token: string) => void; tz?: string }) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<'columns' | 'system'>('columns');
  const [q, setQ] = useState('');
  const [fallback, setFallback] = useState('');
  const [days, setDays] = useState(7);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const [now, setNow] = useState(() => new Date());
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const zone = tz || browserTimeZone();

  // Place the menu under the button (above it when there is no room), inside the window.
  useLayoutEffect(() => {
    if (!open || !btn.current) return;
    const place = () => {
      if (!btn.current) return;
      const r = btn.current.getBoundingClientRect();
      const left = Math.max(8, Math.min(r.right - MENU_W, window.innerWidth - MENU_W - 8));
      const below = window.innerHeight - r.bottom;
      const top = below >= MENU_H + 12 ? r.bottom + 6 : Math.max(8, r.top - MENU_H - 6);
      setPos({ top, left });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!menu.current?.contains(t) && !btn.current?.contains(t)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc, true);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc, true);
    };
  }, [open]);

  const needle = q.trim().toLowerCase();
  const n = Math.max(1, Math.min(3650, Math.round(days) || 1));
  const system: SysItem[] = useMemo(
    () => [
      { key: 'today', label: 'Today', name: 'system.today', token: '{{system.today}}', icon: 'date' },
      { key: 'after', label: 'days later', name: 'system.today', token: `{{system.today+${n}}}`, icon: 'date', days: 'after' },
      { key: 'before', label: 'days ago', name: 'system.today', token: `{{system.today-${n}}}`, icon: 'date', days: 'before' },
      { key: 'weekday', label: 'Weekday', name: 'system.weekday', token: '{{system.weekday}}', icon: 'date' },
      { key: 'month', label: 'Month', name: 'system.month', token: '{{system.month}}', icon: 'date' },
      { key: 'year', label: 'Year', name: 'system.year', token: '{{system.year}}', icon: 'date' },
      { key: 'time', label: 'Time (24-hour)', name: 'system.time', token: '{{system.time}}', icon: 'time' },
    ],
    [n],
  );
  const example = (i: SysItem) => systemValue(i.name, i.days === 'after' ? n : i.days === 'before' ? -n : 0, now, zone);
  const cols = columns.filter((c) => c.toLowerCase().includes(needle));
  const sys = system.filter((i) => !needle || i.label.toLowerCase().includes(needle) || i.token.toLowerCase().includes(needle));
  const custom = tab === 'columns' && needle && IDENT.test(q.trim()) && !columns.some((c) => c.toLowerCase() === needle) && !needle.startsWith('system.') ? q.trim() : '';
  const fb = fallback.replace(/[{}|]/g, '').trim().slice(0, 100);

  const toggle = () => {
    if (!open) setNow(new Date());
    setOpen((v) => !v);
  };
  const insert = (token: string) => {
    onInsert(token);
    setOpen(false);
    setQ('');
  };
  const pickColumn = (c: string) => insert(fb ? `{{${c}|${fb}}}` : `{{${c}}}`);

  const row = 'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm hover:bg-indigo-50 focus:bg-indigo-50 focus:outline-none';

  return (
    <>
      <button
        ref={btn}
        type="button"
        onClick={toggle}
        className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-semibold transition ${open ? 'bg-indigo-100 text-indigo-700' : 'text-indigo-600 hover:bg-indigo-50'}`}
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <Braces className="h-3 w-3" /> Personalise
      </button>
      {open &&
        pos &&
        createPortal(
          <div
            ref={menu}
            style={{ top: pos.top, left: pos.left, width: MENU_W, maxHeight: MENU_H }}
            className="fixed z-[70] flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl ring-1 ring-black/5"
            role="dialog"
            aria-label="Insert personalisation"
          >
            <div className="space-y-2 border-b border-slate-100 p-2.5">
              <div className="flex items-center gap-2 rounded-lg bg-slate-100 px-2.5">
                <Search className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                <input
                  autoFocus
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder={tab === 'columns' ? 'Search columns' : 'Search date and time'}
                  className="w-full bg-transparent py-2 text-sm focus:outline-none"
                />
              </div>
              <div className="grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-0.5 text-xs font-semibold" role="tablist">
                {(['columns', 'system'] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    role="tab"
                    aria-selected={tab === t}
                    onClick={() => setTab(t)}
                    className={`rounded-md py-1.5 transition ${tab === t ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
                  >
                    {t === 'columns' ? `Columns${columns.length ? ` · ${columns.length}` : ''}` : 'Date & time'}
                  </button>
                ))}
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
              {tab === 'columns' ? (
                <>
                  {cols.map((c) => (
                    <button key={c} type="button" onClick={() => pickColumn(c)} className={row} title={`Insert {{${c}}}`}>
                      <Columns3 className="h-4 w-4 shrink-0 text-slate-400" />
                      <span className="truncate text-slate-800">{c}</span>
                    </button>
                  ))}
                  {custom && (
                    <button type="button" onClick={() => pickColumn(custom)} className={row}>
                      <Plus className="h-4 w-4 shrink-0 text-slate-400" />
                      <span className="truncate text-slate-700">
                        Use column <span className="font-semibold">{custom}</span>
                      </span>
                    </button>
                  )}
                  {cols.length === 0 && !custom && (
                    <p className="px-2.5 py-6 text-center text-xs text-slate-500">
                      {columns.length ? 'No column matches.' : 'No columns found for the step before. Type a column name to use it.'}
                    </p>
                  )}
                </>
              ) : (
                sys.map((i) => (
                  <div
                    key={i.key}
                    className={`${row} cursor-pointer`}
                    role="button"
                    tabIndex={0}
                    onClick={() => insert(i.token)}
                    onKeyDown={(e) => e.key === 'Enter' && insert(i.token)}
                    title={`Insert ${i.token}`}
                  >
                    {i.icon === 'time' ? <Clock className="h-4 w-4 shrink-0 text-slate-400" /> : <CalendarDays className="h-4 w-4 shrink-0 text-slate-400" />}
                    <span className="flex min-w-0 items-center gap-1.5 text-slate-800">
                      {i.days && (
                        <span className="inline-flex items-center rounded-md border border-slate-200 bg-white" onClick={(e) => e.stopPropagation()}>
                          <button type="button" aria-label="Fewer days" onClick={() => setDays(Math.max(1, n - 1))} className="px-1 py-0.5 text-slate-500 hover:text-slate-800">
                            <Minus className="h-3 w-3" />
                          </button>
                          <input
                            type="number"
                            min={1}
                            max={3650}
                            value={n}
                            onChange={(e) => setDays(Number(e.target.value))}
                            aria-label="Number of days"
                            className="w-9 bg-transparent text-center text-xs font-semibold [appearance:textfield] focus:outline-none [&::-webkit-inner-spin-button]:appearance-none"
                          />
                          <button type="button" aria-label="More days" onClick={() => setDays(Math.min(3650, n + 1))} className="px-1 py-0.5 text-slate-500 hover:text-slate-800">
                            <Plus className="h-3 w-3" />
                          </button>
                        </span>
                      )}
                      <span className="truncate">{i.label}</span>
                    </span>
                    <span className="ml-auto shrink-0 text-xs text-slate-400">{example(i)}</span>
                  </div>
                ))
              )}
            </div>

            {tab === 'columns' ? (
              <label className="flex items-center gap-2 border-t border-slate-100 px-3 py-2 text-xs text-slate-500">
                <span className="shrink-0">If empty, show</span>
                <input
                  value={fallback}
                  onChange={(e) => setFallback(e.target.value)}
                  placeholder="nothing"
                  maxLength={100}
                  className="w-full rounded-md border border-slate-200 px-2 py-1 text-xs text-slate-800 focus:border-indigo-400 focus:outline-none"
                />
              </label>
            ) : (
              <p className="border-t border-slate-100 px-3 py-2 text-[11px] text-slate-400">Filled in when the push is sent · {zone}</p>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}

/** A message field (input or textarea) with a Personalise menu that inserts at the cursor. */
export function PersonalizedField({
  label,
  value,
  onChange,
  columns,
  tz,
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
  tz?: string;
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
    const at = Math.min(caret.current ?? value.length, value.length);
    const next = `${value.slice(0, at)}${token}${value.slice(at)}`;
    onChange(maxLength ? next.slice(0, maxLength) : next);
    const p = at + token.length;
    caret.current = p;
    requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.setSelectionRange(p, p);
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
        <PersonalizeMenu columns={columns} onInsert={insert} tz={tz} />
      </div>
      {multiline ? <textarea rows={rows} {...common} /> : <input {...common} />}
    </div>
  );
}
