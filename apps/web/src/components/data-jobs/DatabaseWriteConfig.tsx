// Database Write step: summary in the side panel + Configure popup (D-058).
// What to do (Insert / Update / Insert or update / Delete), where (the inbound data or a table of this workspace),
// how rows are matched (reconcile columns, each case sensitive or not) and which columns get which values (source
// expressions with transform functions, previewed on the first inbound row). The server runs the same transforms
// (supabase/functions/_shared/transform-expr.ts) in pipeline-run-worker/db-write.ts.
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Database, FunctionSquare, Plus, Search, Settings2, Table2, Trash2, Wand2, X } from 'lucide-react';
import { fetchSchemasWithFields, type SchemaWithFields } from '@/lib/fetch-schemas';
import {
  TX_FUNCTIONS, tryTransform, type TxFunction,
} from '../../../../../supabase/functions/_shared/transform-expr';

type Key = { source: string; dest: string; case_sensitive: boolean };
type Mapping = { dest: string; expr: string };
type Op = 'insert' | 'update' | 'upsert' | 'delete';
type Props = {
  config: Record<string, unknown>;
  onPatch: (patch: Record<string, unknown>) => void;
  tenantId: string | null | undefined;
  environment: string | undefined;
  inboundColumns: string[];
  inboundRows: Record<string, unknown>[];
};

const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));
// Same rule as the worker (resolveTable 'write'): published schemas plus the built-ins that hold imported data.
const WRITABLE_BUILTIN = new Set(['customer', 'events', 'exclusion']);
const PROTECTED = new Set(['id', 'tenant_id', 'environment']);

function readConfig(c: Record<string, unknown>) {
  const target: 'table' | 'inbound' = s(c.target) === 'inbound' ? 'inbound' : 'table';
  const raw = s(c.operation) || s(c.mode) || 'upsert';
  const operation = (raw === 'merge' ? 'upsert' : raw) as Op;
  const keys: Key[] = Array.isArray(c.keys)
    ? (c.keys as Key[]).map((k) => ({ source: s(k.source), dest: s(k.dest), case_sensitive: k.case_sensitive !== false }))
    : s(c.match_key) ? [{ source: s(c.match_key), dest: s(c.match_key), case_sensitive: true }] : [];
  const mappings: Mapping[] = Array.isArray(c.mappings) ? (c.mappings as Mapping[]).map((m) => ({ dest: s(m.dest), expr: s(m.expr) })) : [];
  return { target, operation, keys, mappings, schema: s(c.schema), batchSize: Number(c.batch_size) || 500 };
}

const OPS: { id: Op; label: string; table: string; inbound: string }[] = [
  { id: 'insert', label: 'Insert', table: 'Add rows that are not in the table yet', inbound: 'Add the columns where they are empty' },
  { id: 'update', label: 'Update', table: 'Change rows already in the table', inbound: 'Set the columns on every row' },
  { id: 'upsert', label: 'Insert or update', table: 'Change rows that match, add the others', inbound: 'Set the columns on every row' },
  { id: 'delete', label: 'Delete', table: 'Remove matching rows from the table', inbound: 'Remove the columns from the rows' },
];

export function DatabaseWriteConfig(props: Props) {
  const { config } = props;
  const [open, setOpen] = useState(false);
  const c = readConfig(config);
  const op = OPS.find((o) => o.id === c.operation) ?? OPS[2];

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <div className="rounded-xl border border-gray-200 bg-white">
      <div className="space-y-1.5 px-3 py-2.5 text-xs">
        <SumRow label="Action" value={op.label} />
        <SumRow label="Table" value={c.target === 'inbound' ? 'Inbound data' : c.schema || 'not picked'} warn={c.target === 'table' && !c.schema} />
        {c.target === 'table' && (
          <SumRow label="Reconcile" value={c.keys.length ? c.keys.map((k) => `${k.source} = ${k.dest}${k.case_sensitive ? '' : ' (any case)'}`).join(', ') : c.operation === 'insert' ? 'none' : 'not set'}
            warn={!c.keys.length && c.operation !== 'insert'} />
        )}
        {!(c.target === 'table' && c.operation === 'delete') && (
          <SumRow label="Columns" value={c.mappings.length ? `${c.mappings.length} mapped` : c.target === 'table' ? 'same names as inbound' : 'none'} warn={c.target === 'inbound' && !c.mappings.length} />
        )}
      </div>
      <div className="border-t border-gray-100 p-3">
        <button type="button" onClick={() => setOpen(true)}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white shadow-sm hover:bg-indigo-700">
          <Settings2 className="h-3.5 w-3.5" /> Configure
        </button>
      </div>
      {open && createPortal(
        <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-slate-900/40 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div role="dialog" aria-modal="true" aria-label="Configure Database Write" className="flex h-[88vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
            <div className="flex items-center gap-2 border-b border-gray-200 px-5 py-3">
              <Database className="h-4 w-4 text-indigo-600" />
              <h2 className="text-sm font-semibold text-gray-900">Database Write</h2>
              <span className="text-xs text-gray-400">{props.inboundColumns.length} inbound column(s){props.inboundRows.length ? ' · preview uses the first inbound row' : ' · run the workflow once to preview values'}</span>
              <button type="button" onClick={() => setOpen(false)} aria-label="Close" className="ml-auto rounded-md p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700">
                <X className="h-4 w-4" />
              </button>
            </div>
            <Editor {...props} />
            <div className="flex justify-end border-t border-gray-200 px-5 py-3">
              <button type="button" onClick={() => setOpen(false)} className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700">Done</button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

function SumRow({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <div className="flex gap-2">
      <span className="w-20 shrink-0 text-gray-400">{label}</span>
      <span className={`min-w-0 flex-1 truncate ${warn ? 'text-amber-600' : 'text-gray-700'}`} title={value}>{value}</span>
    </div>
  );
}

function Editor({ config, onPatch, tenantId, environment, inboundColumns, inboundRows }: Props) {
  const c = readConfig(config);
  const [fxRow, setFxRow] = useState<number | null>(null);
  const sample = inboundRows[0] ?? null;

  const { data: schemas = [] } = useQuery({
    queryKey: ['db-write-schemas', tenantId, environment],
    enabled: Boolean(tenantId),
    staleTime: 60_000,
    queryFn: () => fetchSchemasWithFields(tenantId as string, environment || 'production'),
  });
  const writable = useMemo(
    () => schemas.filter((d) => d.table_name && (d.status === 'published' || WRITABLE_BUILTIN.has(d.slug))).sort((a, b) => a.name.localeCompare(b.name)),
    [schemas],
  );
  const picked: SchemaWithFields | undefined = writable.find((d) => d.slug === c.schema || d.table_name === c.schema || d.name === c.schema);
  const tableCols = useMemo(
    () => (picked?.schema_fields ?? []).map((f) => f.name).filter((n) => !PROTECTED.has(n)),
    [picked],
  );

  const setKeys = (keys: Key[]) => onPatch({ keys, match_key: undefined });
  const setMaps = (mappings: Mapping[]) => onPatch({ mappings });
  const isTable = c.target === 'table';
  const needsKeys = isTable && c.operation !== 'insert';
  const showMapping = !(isTable && c.operation === 'delete');

  const autoMap = () => {
    const destCols = isTable ? tableCols : inboundColumns;
    const lowerInbound = new Map(inboundColumns.map((x) => [x.toLowerCase(), x]));
    const have = new Set(c.mappings.map((m) => m.dest));
    const add = destCols.filter((d) => !have.has(d) && lowerInbound.has(d.toLowerCase()))
      .map((d) => ({ dest: d, expr: c.target === 'inbound' && c.operation === 'delete' ? '' : exprFor(lowerInbound.get(d.toLowerCase())!) }));
    setMaps([...c.mappings, ...add]);
  };

  return (
    <div className="flex min-h-0 flex-1">
      <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-6 py-5">
        {/* What to do */}
        <Section title="What to do">
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            {OPS.map((o) => (
              <button key={o.id} type="button" onClick={() => onPatch({ operation: o.id, mode: undefined })}
                className={`rounded-xl border px-3 py-2.5 text-left transition ${c.operation === o.id ? (o.id === 'delete' ? 'border-red-300 bg-red-50 ring-1 ring-red-200' : 'border-indigo-300 bg-indigo-50 ring-1 ring-indigo-200') : 'border-gray-200 hover:border-gray-300'}`}>
                <div className={`text-xs font-semibold ${o.id === 'delete' && c.operation === o.id ? 'text-red-700' : 'text-gray-900'}`}>{o.label}</div>
                <div className="mt-0.5 text-[11px] leading-snug text-gray-500">{isTable ? o.table : o.inbound}</div>
              </button>
            ))}
          </div>
          {isTable && c.operation === 'delete' && (
            <p className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-[11px] text-red-700">Rows of this workspace that match the reconcile columns are deleted from the table. This cannot be undone.</p>
          )}
        </Section>

        {/* Table to update */}
        <Section title="Table to update">
          <div className="grid gap-2 md:grid-cols-2">
            <Choice active={!isTable} onClick={() => onPatch({ target: 'inbound' })} icon={<ArrowRight className="h-4 w-4" />}
              title="Inbound data" text="Change the rows flowing through this workflow. Nothing is saved to a table." />
            <Choice active={isTable} onClick={() => onPatch({ target: 'table' })} icon={<Table2 className="h-4 w-4" />}
              title="Select a table" text="Write to a table (schema) of this workspace." />
          </div>
          {isTable && (
            <div className="mt-3 flex items-center gap-3">
              <select value={picked?.slug ?? c.schema} onChange={(e) => onPatch({ schema: e.target.value })}
                className="w-80 rounded-lg border border-gray-200 px-2.5 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-indigo-500/40">
                <option value="">Pick a table…</option>
                {c.schema && !picked && <option value={c.schema}>{c.schema} (not found or not published)</option>}
                {writable.map((d) => <option key={d.slug} value={d.slug}>{d.name} ({d.table_name})</option>)}
              </select>
              {picked && <span className="text-[11px] text-gray-400">{tableCols.length} column(s)</span>}
              <label className="ml-auto flex items-center gap-2 text-[11px] text-gray-500">
                Batch size
                <input type="number" min={1} max={1000} value={c.batchSize} onChange={(e) => onPatch({ batch_size: Math.min(1000, Math.max(1, Number(e.target.value) || 500)) })}
                  className="w-20 rounded-md border border-gray-200 px-2 py-1 text-xs" />
              </label>
            </div>
          )}
        </Section>

        {/* Reconcile */}
        {isTable && (
          <Section title="Reconcile" hint={needsKeys ? 'How an inbound row finds its row in the table. All columns must match.' : 'Optional for Insert: rows that already match are skipped instead of added twice.'}>
            <div className="space-y-2">
              {c.keys.map((k, i) => (
                <div key={i} className="flex items-center gap-2">
                  <ColumnSelect value={k.source} options={inboundColumns} placeholder="Inbound column" onChange={(v) => setKeys(c.keys.map((x, j) => (j === i ? { ...x, source: v } : x)))} />
                  <span className="text-xs font-semibold text-gray-400">=</span>
                  <ColumnSelect value={k.dest} options={tableCols} placeholder="Table column" onChange={(v) => setKeys(c.keys.map((x, j) => (j === i ? { ...x, dest: v } : x)))} />
                  <label className="flex items-center gap-1.5 text-[11px] text-gray-600">
                    <input type="checkbox" checked={k.case_sensitive} onChange={(e) => setKeys(c.keys.map((x, j) => (j === i ? { ...x, case_sensitive: e.target.checked } : x)))} />
                    Case sensitive
                  </label>
                  <IconBtn label="Remove" onClick={() => setKeys(c.keys.filter((_, j) => j !== i))}><Trash2 className="h-3.5 w-3.5" /></IconBtn>
                </div>
              ))}
              {c.keys.length < 5 && (
                <button type="button" onClick={() => setKeys([...c.keys, { source: '', dest: '', case_sensitive: true }])}
                  className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-800"><Plus className="h-3.5 w-3.5" /> Add reconcile column</button>
              )}
              {needsKeys && !c.keys.length && <p className="text-[11px] text-amber-600">Add at least one reconcile column.</p>}
            </div>
          </Section>
        )}

        {/* Mapping */}
        {showMapping && (
          <Section
            title={!isTable && c.operation === 'delete' ? 'Columns to remove' : 'Columns to write'}
            hint={isTable ? 'Destination is the table column; source is an inbound column or an expression. With no rows, every inbound column with the same name as a table column is written.' : 'Destination is a column of the inbound rows (a new name adds a column).'}
            action={
              <div className="flex gap-2">
                <button type="button" onClick={autoMap} className="inline-flex items-center gap-1 rounded-md border border-gray-200 px-2 py-1 text-[11px] font-medium text-gray-600 hover:bg-gray-50"><Wand2 className="h-3 w-3" /> Map matching columns</button>
                {c.mappings.length > 0 && <button type="button" onClick={() => { setMaps([]); setFxRow(null); }} className="rounded-md px-2 py-1 text-[11px] font-medium text-red-500 hover:bg-red-50">Clear</button>}
              </div>
            }>
            <div className="overflow-hidden rounded-xl border border-gray-200">
              <table className="w-full table-fixed text-xs">
                <thead className="bg-gray-50 text-[11px] text-gray-500">
                  <tr>
                    <th className="w-[26%] px-3 py-2 text-left font-medium">Destination</th>
                    {!( !isTable && c.operation === 'delete') && <th className="px-3 py-2 text-left font-medium">Source expression</th>}
                    {!( !isTable && c.operation === 'delete') && <th className="w-[24%] px-3 py-2 text-left font-medium">Preview</th>}
                    <th className="w-10" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {c.mappings.map((m, i) => {
                    const prev = m.expr && sample ? tryTransform(m.expr, sample) : null;
                    const dropOnly = !isTable && c.operation === 'delete';
                    return (
                      <tr key={i} className={fxRow === i ? 'bg-indigo-50/40' : ''}>
                        <td className="px-2 py-1.5">
                          <ColumnSelect value={m.dest} options={isTable ? tableCols : inboundColumns} placeholder="Column" free={!isTable}
                            onChange={(v) => setMaps(c.mappings.map((x, j) => (j === i ? { ...x, dest: v } : x)))} />
                        </td>
                        {!dropOnly && (
                          <td className="px-2 py-1.5">
                            <div className="flex items-center gap-1">
                              <input value={m.expr} onChange={(e) => setMaps(c.mappings.map((x, j) => (j === i ? { ...x, expr: e.target.value } : x)))}
                                placeholder="column or upper(column)" spellCheck={false}
                                className={`min-w-0 flex-1 rounded-md border px-2 py-1 font-mono text-[11px] focus:outline-none focus:ring-1 focus:ring-indigo-500/40 ${prev?.error ? 'border-red-300' : 'border-gray-200'}`} />
                              <IconBtn label="Functions" active={fxRow === i} onClick={() => setFxRow(fxRow === i ? null : i)}><FunctionSquare className="h-4 w-4" /></IconBtn>
                            </div>
                          </td>
                        )}
                        {!dropOnly && (
                          <td className="truncate px-3 py-1.5 font-mono text-[11px]" title={prev?.error ?? fmt(prev?.value)}>
                            {!m.expr ? <span className="text-gray-300">—</span>
                              : !sample ? <span className="text-gray-300">no sample</span>
                              : prev?.error ? <span className="text-red-600">{prev.error}</span>
                              : <span className="text-gray-700">{fmt(prev?.value)}</span>}
                          </td>
                        )}
                        <td className="px-1 py-1.5 text-center">
                          <IconBtn label="Remove" onClick={() => { setMaps(c.mappings.filter((_, j) => j !== i)); if (fxRow === i) setFxRow(null); }}><Trash2 className="h-3.5 w-3.5" /></IconBtn>
                        </td>
                      </tr>
                    );
                  })}
                  {!c.mappings.length && (
                    <tr><td colSpan={4} className="px-3 py-6 text-center text-[11px] text-gray-400">
                      {isTable ? 'No columns mapped: inbound columns with the same name as a table column are written as they are.' : 'Add the columns to change.'}
                    </td></tr>
                  )}
                </tbody>
              </table>
              <div className="border-t border-gray-100 bg-gray-50/60 px-3 py-2">
                <button type="button" onClick={() => setMaps([...c.mappings, { dest: '', expr: '' }])}
                  className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-800"><Plus className="h-3.5 w-3.5" /> Add column</button>
              </div>
            </div>
          </Section>
        )}
      </div>

      {fxRow !== null && c.mappings[fxRow] && (
        <FunctionPanel
          dest={c.mappings[fxRow].dest}
          expr={c.mappings[fxRow].expr}
          columns={inboundColumns}
          sample={sample}
          onChange={(expr) => setMaps(c.mappings.map((x, j) => (j === fxRow ? { ...x, expr } : x)))}
          onClose={() => setFxRow(null)}
        />
      )}
    </div>
  );
}

/** A column name as an expression ([name] when it has spaces or symbols). */
function exprFor(col: string) {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(col) ? col : `[${col}]`;
}
function fmt(v: unknown) {
  if (v === null || v === undefined) return 'empty';
  if (typeof v === 'string') return v === '' ? '""' : v;
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
}

function FunctionPanel({ dest, expr, columns, sample, onChange, onClose }: {
  dest: string; expr: string; columns: string[]; sample: Record<string, unknown> | null;
  onChange: (expr: string) => void; onClose: () => void;
}) {
  const [q, setQ] = useState('');
  const [cat, setCat] = useState<TxFunction['category'] | 'All'>('All');
  const list = TX_FUNCTIONS.filter((f) => (cat === 'All' || f.category === cat) && (!q || `${f.name} ${f.description}`.toLowerCase().includes(q.toLowerCase())));
  const apply = (f: TxFunction) => {
    // Wrap what is there: the first VALUE becomes the current expression, the others stay for the user to fill in.
    const inner = expr.trim();
    const parts = f.template.split('VALUE');
    let out = parts[0];
    for (let k = 1; k < parts.length; k++) out += (k === 1 && inner ? inner : k === 1 ? '' : 'column') + parts[k];
    onChange(out);
  };
  const prev = expr && sample ? tryTransform(expr, sample) : null;
  return (
    <aside className="flex w-80 shrink-0 flex-col border-l border-gray-200 bg-gray-50/60">
      <div className="flex items-center gap-2 border-b border-gray-200 px-4 py-3">
        <FunctionSquare className="h-4 w-4 text-indigo-600" />
        <div className="min-w-0">
          <div className="text-xs font-semibold text-gray-900">Transform</div>
          <div className="truncate text-[11px] text-gray-500">{dest || 'column'}</div>
        </div>
        <button type="button" onClick={onClose} aria-label="Close functions" className="ml-auto rounded p-1 text-gray-400 hover:bg-gray-200"><X className="h-3.5 w-3.5" /></button>
      </div>
      <div className="space-y-2 border-b border-gray-200 px-4 py-3">
        <textarea value={expr} onChange={(e) => onChange(e.target.value)} rows={3} spellCheck={false}
          className={`w-full rounded-lg border bg-white px-2 py-1.5 font-mono text-[11px] focus:outline-none focus:ring-1 focus:ring-indigo-500/40 ${prev?.error ? 'border-red-300' : 'border-gray-200'}`} />
        <div className="text-[11px]">
          {!expr ? <span className="text-gray-400">Pick a column, then a function to wrap it.</span>
            : !sample ? <span className="text-gray-400">Run the workflow once to preview.</span>
            : prev?.error ? <span className="text-red-600">{prev.error}</span>
            : <span className="text-gray-600">Result: <span className="font-mono text-gray-900">{fmt(prev?.value)}</span></span>}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="px-4 pt-3">
          <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-gray-400">Inbound columns</div>
          <div className="flex flex-wrap gap-1">
            {columns.map((col) => (
              <button key={col} type="button" onClick={() => onChange(expr.trim() ? `${expr}${expr.trim().endsWith('(') || expr.trim().endsWith(',') ? ' ' : ', '}${exprFor(col)}` : exprFor(col))}
                className="rounded-md border border-gray-200 bg-white px-1.5 py-0.5 font-mono text-[10px] text-gray-700 hover:border-indigo-300 hover:text-indigo-700">{col}</button>
            ))}
            {!columns.length && <span className="text-[11px] text-gray-400">No inbound columns yet.</span>}
          </div>
        </div>
        <div className="px-4 pt-4">
          <div className="mb-2 flex items-center gap-1.5">
            <div className="relative flex-1">
              <Search className="absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-gray-400" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search functions"
                className="w-full rounded-md border border-gray-200 bg-white py-1 pl-6 pr-2 text-[11px] focus:outline-none focus:ring-1 focus:ring-indigo-500/40" />
            </div>
          </div>
          <div className="mb-2 flex flex-wrap gap-1">
            {(['All', 'Text', 'Date', 'Number', 'Other'] as const).map((k) => (
              <button key={k} type="button" onClick={() => setCat(k)}
                className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${cat === k ? 'bg-indigo-600 text-white' : 'bg-white text-gray-600 ring-1 ring-gray-200 hover:bg-gray-100'}`}>{k}</button>
            ))}
          </div>
        </div>
        <ul className="space-y-1 px-3 pb-4">
          {list.map((f) => (
            <li key={f.name}>
              <button type="button" onClick={() => apply(f)} className="w-full rounded-lg px-2 py-1.5 text-left hover:bg-white hover:shadow-sm">
                <div className="font-mono text-[11px] text-indigo-700">{f.signature}</div>
                <div className="text-[11px] text-gray-500">{f.description}</div>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </aside>
  );
}

function Section({ title, hint, action, children }: { title: string; hint?: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section>
      <div className="mb-2 flex items-end gap-3">
        <div className="min-w-0">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-500">{title}</h3>
          {hint && <p className="mt-0.5 text-[11px] text-gray-400">{hint}</p>}
        </div>
        {action && <div className="ml-auto">{action}</div>}
      </div>
      {children}
    </section>
  );
}

function Choice({ active, onClick, icon, title, text }: { active: boolean; onClick: () => void; icon: React.ReactNode; title: string; text: string }) {
  return (
    <button type="button" onClick={onClick}
      className={`flex items-start gap-3 rounded-xl border px-3 py-2.5 text-left transition ${active ? 'border-indigo-300 bg-indigo-50 ring-1 ring-indigo-200' : 'border-gray-200 hover:border-gray-300'}`}>
      <span className={`mt-0.5 ${active ? 'text-indigo-600' : 'text-gray-400'}`}>{icon}</span>
      <span>
        <span className="block text-xs font-semibold text-gray-900">{title}</span>
        <span className="block text-[11px] text-gray-500">{text}</span>
      </span>
    </button>
  );
}

function ColumnSelect({ value, options, placeholder, onChange, free }: { value: string; options: string[]; placeholder: string; onChange: (v: string) => void; free?: boolean }) {
  // A list of known columns; free text too when free (inbound destination) or when the list is empty.
  const listId = useMemo(() => `cols-${Math.random().toString(36).slice(2)}`, []);
  if (free || !options.length) {
    return (
      <>
        <input value={value} onChange={(e) => onChange(e.target.value.trim())} list={listId} placeholder={placeholder} spellCheck={false}
          className="w-full min-w-[10rem] rounded-md border border-gray-200 px-2 py-1 font-mono text-[11px] focus:outline-none focus:ring-1 focus:ring-indigo-500/40" />
        <datalist id={listId}>{options.map((o) => <option key={o} value={o} />)}</datalist>
      </>
    );
  }
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)}
      className="w-full min-w-[10rem] rounded-md border border-gray-200 px-2 py-1 font-mono text-[11px] focus:outline-none focus:ring-1 focus:ring-indigo-500/40">
      <option value="">{placeholder}</option>
      {value && !options.includes(value) && <option value={value}>{value} (not found)</option>}
      {options.map((o) => <option key={o} value={o}>{o}</option>)}
    </select>
  );
}

function IconBtn({ label, onClick, children, active }: { label: string; onClick: () => void; children: React.ReactNode; active?: boolean }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} title={label}
      className={`rounded-md p-1 ${active ? 'bg-indigo-100 text-indigo-700' : 'text-gray-400 hover:bg-gray-100 hover:text-gray-700'}`}>
      {children}
    </button>
  );
}
