import { useMemo, useState } from 'react';
import { Plus, Search, X } from 'lucide-react';

/*
 * Deduplicate step (transform_dedupe) settings. Config keys, read by the worker (supabase/functions/pipeline-run-worker/row-steps.ts dedupeRows)
 * and the server worker (pipeline-run-worker/executors.ts):
 *   keys               comma-separated columns that identify a duplicate
 *   keep               'first' | 'last' row of each match
 *   max_duplicates     extra copies let through per match: 0, 1, 2, 3, 5 or -1 (all, tagged _duplicate_number)
 *   output_duplicates  removed rows go out on the "duplicates" output (the kept ones on "unique")
 */

const HIDDEN = /^(tenant_id|environment)$/i;
const COPIES: Array<{ value: number; label: string }> = [
  { value: 0, label: 'None' },
  { value: 1, label: '1' },
  { value: 2, label: '2' },
  { value: 3, label: '3' },
  { value: 5, label: '5' },
  { value: -1, label: 'All' },
];

export function DedupeConfig({
  config,
  onPatch,
  columns = [],
}: {
  config: Record<string, unknown>;
  onPatch: (patch: Record<string, unknown>) => void;
  /** Columns of the rows reaching this step (from the last run). */
  columns?: string[];
}) {
  const keys = String(config.keys ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const keep = String(config.keep ?? 'first') === 'last' ? 'last' : 'first';
  const copiesRaw = Number(config.max_duplicates ?? 0);
  const copies = Number.isFinite(copiesRaw) ? copiesRaw : 0;
  const routeRemoved = config.output_duplicates === true || config.output_duplicates === 'true';
  const [query, setQuery] = useState('');
  const [picking, setPicking] = useState(false);

  const available = useMemo(
    () => columns.filter((c) => !HIDDEN.test(c) && !c.startsWith('_') && !keys.includes(c) && c.toLowerCase().includes(query.trim().toLowerCase())),
    [columns, keys, query],
  );
  const setKeys = (next: string[]) => onPatch({ keys: next.join(', ') });

  const card = 'rounded-xl border border-slate-200 bg-white p-3';
  const head = 'text-[11px] font-semibold text-slate-700';
  const hint = 'mt-0.5 text-[10px] leading-snug text-slate-400';
  const seg = (active: boolean) =>
    `flex-1 rounded-md px-2 py-1 text-[11px] font-semibold transition-colors ${active ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`;

  const summary = !keys.length
    ? 'Pick the columns that make two rows the same person or record.'
    : `Rows with the same ${keys.join(' + ')} count as one. ${keep === 'first' ? 'The first' : 'The last'} one is kept${
        copies === -1 ? ', and every repeat passes too (tagged _duplicate_number)' : copies > 0 ? `, plus up to ${copies} repeat${copies > 1 ? 's' : ''}` : ''
      }.${copies !== -1 ? (routeRemoved ? ' Removed rows go to the Duplicates path.' : ' Removed rows are dropped.') : ''}`;

  return (
    <div className="space-y-3">
      {/* Match on */}
      <section className={card}>
        <p className={head}>Match duplicates on</p>
        <p className={hint}>Rows with the same value in all of these columns are duplicates.</p>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {keys.map((k) => (
            <span key={k} className="inline-flex items-center gap-1 rounded-md bg-indigo-50 py-1 pl-2 pr-1 font-mono text-[11px] font-semibold text-indigo-700 ring-1 ring-inset ring-indigo-200">
              {k}
              <button type="button" onClick={() => setKeys(keys.filter((x) => x !== k))} aria-label={`Remove ${k}`} className="rounded p-0.5 hover:bg-indigo-100">
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
          {!picking && (
            <button
              type="button"
              onClick={() => setPicking(true)}
              className="inline-flex items-center gap-1 rounded-md border border-dashed border-slate-300 px-2 py-1 text-[11px] font-semibold text-slate-500 hover:border-indigo-300 hover:text-indigo-600"
            >
              <Plus className="h-3 w-3" /> Add column
            </button>
          )}
        </div>
        {picking && (
          <div className="mt-2 rounded-lg border border-slate-200">
            <div className="flex items-center gap-1.5 border-b border-slate-100 px-2">
              <Search className="h-3.5 w-3.5 text-slate-400" />
              <input
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') { setPicking(false); setQuery(''); }
                  if (e.key === 'Enter' && query.trim()) {
                    e.preventDefault();
                    const pick = available[0] ?? (columns.length ? '' : query.trim());
                    if (pick) { setKeys([...keys, pick]); setQuery(''); }
                  }
                }}
                placeholder={columns.length ? 'Search columns' : 'Type a column name and press Enter'}
                aria-label="Search columns"
                className="min-w-0 flex-1 bg-transparent py-1.5 text-xs focus:outline-none"
              />
              <button type="button" onClick={() => { setPicking(false); setQuery(''); }} aria-label="Close" className="rounded p-0.5 text-slate-400 hover:text-slate-700"><X className="h-3.5 w-3.5" /></button>
            </div>
            {columns.length > 0 && (
              <ul className="max-h-40 overflow-y-auto py-1" role="listbox">
                {available.map((c) => (
                  <li key={c}>
                    <button type="button" onClick={() => { setKeys([...keys, c]); setQuery(''); }} className="w-full truncate px-2.5 py-1 text-left font-mono text-[11px] text-slate-700 hover:bg-indigo-50 hover:text-indigo-700">
                      {c}
                    </button>
                  </li>
                ))}
                {!available.length && <li className="px-2.5 py-1.5 text-[11px] text-slate-400">No other columns match.</li>}
              </ul>
            )}
          </div>
        )}
        {!columns.length && <p className={hint}>Run the workflow once to pick from the columns of the step before.</p>}
      </section>

      {/* Keep */}
      <section className={card}>
        <p className={head}>Keep</p>
        <div className="mt-2 flex rounded-lg bg-slate-100 p-0.5">
          <button type="button" className={seg(keep === 'first')} onClick={() => onPatch({ keep: 'first' })}>First row</button>
          <button type="button" className={seg(keep === 'last')} onClick={() => onPatch({ keep: 'last' })}>Last row</button>
        </div>
        <p className={hint}>Of each set of duplicates, in the order the rows arrive.</p>
      </section>

      {/* Copies */}
      <section className={card}>
        <p className={head}>Repeats let through</p>
        <div className="mt-2 flex rounded-lg bg-slate-100 p-0.5">
          {COPIES.map((o) => (
            <button key={o.value} type="button" className={seg(copies === o.value)} onClick={() => onPatch({ max_duplicates: o.value, ...(o.value === -1 ? { output_duplicates: false } : {}) })}>
              {o.label}
            </button>
          ))}
        </div>
        <p className={hint}>
          {copies === 0 ? 'Only one row per match passes.' : copies === -1 ? 'Every row passes; repeats are tagged _duplicate_number.' : `One row plus up to ${copies} repeat${copies > 1 ? 's' : ''} per match pass.`}
        </p>
      </section>

      {/* Route removed rows */}
      <label className={`${card} flex cursor-pointer items-start justify-between gap-3 ${copies === -1 ? 'cursor-not-allowed opacity-50' : ''}`}>
        <span>
          <span className={head}>Send removed rows to a Duplicates path</span>
          <span className={`block ${hint}`}>Adds a red Duplicates output. Connect it to a step to see or use them; unique rows leave on the other output.</span>
        </span>
        <input
          type="checkbox"
          role="switch"
          disabled={copies === -1}
          checked={routeRemoved && copies !== -1}
          onChange={(e) => onPatch({ output_duplicates: e.target.checked })}
          className="mt-0.5 h-4 w-4 shrink-0 accent-indigo-600"
        />
      </label>

      <p className={`rounded-lg px-3 py-2 text-[11px] leading-snug ${keys.length ? 'bg-slate-50 text-slate-600' : 'bg-amber-50 text-amber-800'}`}>{summary}</p>
    </div>
  );
}
