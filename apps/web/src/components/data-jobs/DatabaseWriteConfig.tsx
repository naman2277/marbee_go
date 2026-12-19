// Database Write step: summary in the side panel + Configure popup (D-058).
// Table first (required), then what to do (Insert / Update / Insert or update / Delete), how rows are matched
// (on the table's own key when the inbound rows come from that same table, or on reconcile columns, each case
// sensitive or not) and which columns get which values (source expressions with transform functions, previewed
// on the first inbound row). The server runs the same transforms (supabase/functions/_shared/transform-expr.ts)
// in pipeline-run-worker/db-write.ts.
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, Database, FunctionSquare, KeyRound, Link2, Plus, Search, Settings2, Trash2, Wand2, X } from 'lucide-react';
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
  const raw = s(c.operation) || s(c.mode) || 'upsert';
  const operation = (raw === 'merge' ? 'upsert' : raw) as Op;
  const keys: Key[] = Array.isArray(c.keys)
    ? (c.keys as Key[]).map((k) => ({ source: s(k.source), dest: s(k.dest), case_sensitive: k.case_sensitive !== false }))
    : s(c.match_key) ? [{ source: s(c.match_key), dest: s(c.match_key), case_sensitive: true }] : [];
  // Same default as the worker: reconcile when keys are set, otherwise the table's own key.
  const match: 'direct' | 'reconcile' = c.match === 'direct' ? 'direct' : c.match === 'reconcile' || keys.length ? 'reconcile' : 'direct';
  const mappings: Mapping[] = Array.isArray(c.mappings) ? (c.mappings as Mapping[]).map((m) => ({ dest: s(m.dest), expr: s(m.expr) })) : [];
  return { legacyInbound: s(c.target) === 'inbound', operation, match, keys, mappings, schema: s(c.schema), batchSize: Number(c.batch_size) || 500 };
}

const OPS: { id: Op; label: string; text: string }[] = [
  { id: 'insert', label: 'Insert', text: 'Add rows that are not in the table yet. Rows that already match are skipped.' },
  { id: 'update', label: 'Update', text: 'Change rows already in the table. Rows with no match are skipped.' },
  { id: 'upsert', label: 'Insert or update', text: 'Change rows that match and add the others.' },
  { id: 'delete', label: 'Delete', text: 'Remove matching rows from the table. This cannot be undone.' },
];

function primaryKeysOf(d: SchemaWithFields | undefined): string[] {
  const pk = (d?.schema_fields ?? []).filter((f) => f.is_primary_key).map((f) => f.name);
  return pk.length ? pk : ['id'];
}

export function DatabaseWriteConfig(props: Props) {
  const { config, tenantId, environment } = props;
  const [open, setOpen] = useState(false);
  const c = readConfig(config);
  const op = OPS.find((o) => o.id === c.operation) ?? OPS[2];
  const { data: schemas = [] } = useWritableSchemas(tenantId, environment);
  const picked = findSchema(schemas, c.schema);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  const matchText = c.match === 'direct'
    ? `table key (${primaryKeysOf(picked).join(', ')})`
    : c.keys.length ? c.keys.map((k) => `${k.source} = ${k.dest}${k.case_sensitive ? '' : ' (any case)'}`).join(', ') : 'not set';

  return (
    <div className="rounded-xl border border-gray-200 bg-white">
      <div className="space-y-1.5 px-3 py-2.5 text-xs">
        <SumRow label="Table" value={picked ? picked.name : c.schema || 'not picked'} warn={!c.schema} />
        <SumRow label="Action" value={op.label} />
        <SumRow label="Match on" value={matchText} warn={c.match === 'reconcile' && !c.keys.length && c.operation !== 'insert'} />
        {c.operation !== 'delete' && <SumRow label="Columns" value={c.mappings.length ? `${c.mappings.length} mapped` : 'same names as inbound'} />}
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
            <div className="flex items-center gap-3 border-b border-gray-200 px-6 py-4">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600"><Database className="h-4 w-4" /></span>
              <div>
                <h2 className="text-sm font-semibold text-gray-900">Database Write</h2>
                <p className="text-[11px] text-gray-500">
                  {props.inboundColumns.length} inbound column(s){props.inboundRows.length ? ' · previews use the first inbound row' : ' · run the workflow once to preview values'}
                </p>
              </div>
              <button type="button" onClick={() => setOpen(false)} aria-label="Close" className="ml-auto rounded-md p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700">
                <X className="h-4 w-4" />
              </button>
            </div>
            <Editor {...props} schemas={schemas} />
            <div className="flex items-center justify-between border-t border-gray-200 px-6 py-3">
              <p className="text-[11px] text-gray-400">Changes apply to the step. Save the workflow to keep them.</p>
              <button type="button" onClick={() => setOpen(false)} className="rounded-lg bg-indigo-600 px-5 py-2 text-xs font-semibold text-white hover:bg-indigo-700">Done</button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

function useWritableSchemas(tenantId: string | null | undefined, environment: string | undefined) {
  return useQuery({
    queryKey: ['db-write-schemas', tenantId, environment],
    enabled: Boolean(tenantId),
    staleTime: 60_000,
    queryFn: async () => (await fetchSchemasWithFields(tenantId as string, environment || 'production'))
      .filter((d) => d.table_name && (d.status === 'published' || WRITABLE_BUILTIN.has(d.slug)))
      .sort((a, b) => a.name.localeCompare(b.name)),
  });
}
function findSchema(list: SchemaWithFields[], ref: string) {
  return ref ? list.find((d) => d.slug === ref || d.table_name === ref || d.name === ref) : undefined;
}

function SumRow({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <div className="flex gap-2">
      <span className="w-20 shrink-0 text-gray-400">{label}</span>
      <span className={`min-w-0 flex-1 truncate ${warn ? 'text-amber-600' : 'text-gray-700'}`} title={value}>{value}</span>
    </div>
  );
}

function Editor({ config, onPatch, inboundColumns, inboundRows, schemas }: Props & { schemas: SchemaWithFields[] }) {
  const c = readConfig(config);
  const [fxRow, setFxRow] = useState<number | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const sample = inboundRows[0] ?? null;
  const picked = findSchema(schemas, c.schema);
  const tableCols = useMemo(() => (picked?.schema_fields ?? []).map((f) => f.name).filter((n) => !PROTECTED.has(n)), [picked]);
  const pk = primaryKeysOf(picked);
  const lowerInbound = useMemo(() => new Map(inboundColumns.map((x) => [x.toLowerCase(), x])), [inboundColumns]);
  const pkMissing = c.match === 'direct' && inboundColumns.length > 0 && pk.some((k) => !lowerInbound.has(k.toLowerCase()));
  const op = OPS.find((o) => o.id === c.operation) ?? OPS[2];

  const setKeys = (keys: Key[]) => onPatch({ keys, match_key: undefined });
  const setMaps = (mappings: Mapping[]) => onPatch({ mappings });
  const autoMap = () => {
    const have = new Set(c.mappings.map((m) => m.dest));
    const add = tableCols.filter((d) => !have.has(d) && lowerInbound.has(d.toLowerCase()))
      .map((d) => ({ dest: d, expr: exprFor(lowerInbound.get(d.toLowerCase())!) }));
    setMaps([...c.mappings, ...add]);
  };

  return (
    <div className="flex min-h-0 flex-1">
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto bg-gray-50/60 px-6 py-5">
        {c.legacyInbound && (
          <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-800">
            This step was set to change the inbound data only. Pick a table below to write to it.
          </p>
        )}

        {/* 1 · Table */}
        <Card step={1} title="Table to write to" required>
          <div className="flex flex-wrap items-center gap-3">
            <select value={picked?.slug ?? c.schema} onChange={(e) => onPatch({ schema: e.target.value, target: 'table' })}
              className={`w-96 rounded-lg border bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/30 ${c.schema ? 'border-gray-200' : 'border-amber-300'}`}>
              <option value="">Pick a table…</option>
              {c.schema && !picked && <option value={c.schema}>{c.schema} (not found or not published)</option>}
              {schemas.map((d) => <option key={d.slug} value={d.slug}>{d.name}</option>)}
            </select>
            {picked && (
              <span className="text-[11px] text-gray-500">
                <span className="font-mono">{picked.table_name}</span> · {tableCols.length} columns · key <span className="font-mono">{pk.join(', ')}</span>
              </span>
            )}
          </div>
          {!c.schema && <p className="mt-2 text-[11px] text-amber-600">Pick the table first. The other settings use its columns.</p>}
        </Card>

        <div className={c.schema ? 'space-y-4' : 'pointer-events-none space-y-4 opacity-40'} aria-disabled={!c.schema}>
          {/* 2 · Action */}
          <Card step={2} title="What to do">
            <div className="inline-flex rounded-lg border border-gray-200 bg-gray-100 p-0.5">
              {OPS.map((o) => {
                const on = c.operation === o.id;
                return (
                  <button key={o.id} type="button" onClick={() => onPatch({ operation: o.id, mode: undefined })}
                    className={`rounded-md px-4 py-1.5 text-xs font-medium transition ${on ? (o.id === 'delete' ? 'bg-red-600 text-white shadow-sm' : 'bg-white text-indigo-700 shadow-sm') : 'text-gray-600 hover:text-gray-900'}`}>
                    {o.label}
                  </button>
                );
              })}
            </div>
            <p className={`mt-2 text-[11px] ${c.operation === 'delete' ? 'text-red-600' : 'text-gray-500'}`}>{op.text}</p>
          </Card>

          {/* 3 · Match rows */}
          <Card step={3} title="How to find rows in the table">
            <div className="grid gap-2 md:grid-cols-2">
              <Radio active={c.match === 'direct'} onClick={() => onPatch({ match: 'direct' })} icon={<KeyRound className="h-4 w-4" />}
                title="Same table, match on its key"
                text={`The inbound rows were read from ${picked?.name ?? 'this table'}. Matched on ${pk.join(' + ')}, no setup needed.`} />
              <Radio active={c.match === 'reconcile'} onClick={() => onPatch({ match: 'reconcile' })} icon={<Link2 className="h-4 w-4" />}
                title="Reconcile on columns"
                text="The inbound rows come from somewhere else. Pick which inbound column matches which table column." />
            </div>
            {pkMissing && (
              <p className="mt-2 text-[11px] text-amber-600">The inbound rows have no {pk.join(' / ')} column, so nothing will match. Read them from {picked?.name ?? 'this table'} or reconcile on columns.</p>
            )}
            {c.match === 'reconcile' && (
              <div className="mt-3 space-y-2 rounded-lg border border-gray-200 bg-white p-3">
                <div className="grid grid-cols-[1fr_auto_1fr_auto_auto] items-center gap-2 text-[10px] font-semibold uppercase tracking-wider text-gray-400">
                  <span>Inbound column</span><span /><span>Table column</span><span>Case sensitive</span><span />
                </div>
                {c.keys.map((k, i) => (
                  <div key={i} className="grid grid-cols-[1fr_auto_1fr_auto_auto] items-center gap-2">
                    <ColumnSelect value={k.source} options={inboundColumns} placeholder="Inbound column" onChange={(v) => setKeys(c.keys.map((x, j) => (j === i ? { ...x, source: v } : x)))} />
                    <span className="text-xs font-semibold text-gray-400">=</span>
                    <ColumnSelect value={k.dest} options={tableCols} placeholder="Table column" onChange={(v) => setKeys(c.keys.map((x, j) => (j === i ? { ...x, dest: v } : x)))} />
                    <label className="flex justify-center">
                      <input type="checkbox" aria-label="Case sensitive" checked={k.case_sensitive} onChange={(e) => setKeys(c.keys.map((x, j) => (j === i ? { ...x, case_sensitive: e.target.checked } : x)))} />
                    </label>
                    <IconBtn label="Remove" onClick={() => setKeys(c.keys.filter((_, j) => j !== i))}><Trash2 className="h-3.5 w-3.5" /></IconBtn>
                  </div>
                ))}
                {c.keys.length < 5 && (
                  <button type="button" onClick={() => setKeys([...c.keys, { source: '', dest: '', case_sensitive: true }])}
                    className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-800"><Plus className="h-3.5 w-3.5" /> Add column pair</button>
                )}
                {!c.keys.length && c.operation !== 'insert' && <p className="text-[11px] text-amber-600">Add at least one column pair.</p>}
              </div>
            )}
          </Card>

          {/* 4 · Columns */}
          {c.operation !== 'delete' && (
            <Card step={4} title="Columns to write"
              action={
                <div className="flex items-center gap-2">
                  <button type="button" onClick={autoMap} className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-gray-200 bg-white px-2.5 py-1 text-[11px] font-medium text-gray-700 hover:bg-gray-50"><Wand2 className="h-3 w-3" /> Map matching columns</button>
                  {c.mappings.length > 0 && <button type="button" onClick={() => { setMaps([]); setFxRow(null); }} className="whitespace-nowrap rounded-md px-2 py-1 text-[11px] font-medium text-red-500 hover:bg-red-50">Clear all</button>}
                </div>
              }>
              <div className="rounded-lg border border-gray-200 bg-white">
                <table className="w-full table-fixed text-xs">
                  <thead className="rounded-t-lg bg-gray-50 text-[10px] font-semibold uppercase tracking-wider text-gray-400">
                    <tr>
                      <th className="w-[26%] px-3 py-2 text-left">Table column</th>
                      <th className="px-3 py-2 text-left">Value (inbound column or function)</th>
                      <th className="w-[24%] px-3 py-2 text-left">Preview</th>
                      <th className="w-10" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {c.mappings.map((m, i) => {
                      const prev = m.expr && sample ? tryTransform(m.expr, sample) : null;
                      return (
                        <tr key={i} className={fxRow === i ? 'bg-indigo-50/50' : ''}>
                          <td className="px-2 py-1.5">
                            <ColumnSelect value={m.dest} options={tableCols} placeholder="Column" onChange={(v) => setMaps(c.mappings.map((x, j) => (j === i ? { ...x, dest: v } : x)))} />
                          </td>
                          <td className="px-2 py-1.5">
                            <div className="flex items-center gap-1">
                              <ValueInput value={m.expr} columns={inboundColumns} error={Boolean(prev?.error)}
                                onChange={(expr) => setMaps(c.mappings.map((x, j) => (j === i ? { ...x, expr } : x)))} />
                              <IconBtn label="Transform with a function" active={fxRow === i} onClick={() => setFxRow(fxRow === i ? null : i)}><FunctionSquare className="h-4 w-4" /></IconBtn>
                            </div>
                          </td>
                          <td className="truncate px-3 py-1.5 font-mono text-[11px]" title={prev?.error ?? fmt(prev?.value)}>
                            {!m.expr ? <span className="text-gray-300">—</span>
                              : !sample ? <span className="text-gray-300">no sample</span>
                              : prev?.error ? <span className="text-red-600">{prev.error}</span>
                              : <span className="text-gray-700">{fmt(prev?.value)}</span>}
                          </td>
                          <td className="px-1 py-1.5 text-center">
                            <IconBtn label="Remove" onClick={() => { setMaps(c.mappings.filter((_, j) => j !== i)); if (fxRow === i) setFxRow(null); }}><Trash2 className="h-3.5 w-3.5" /></IconBtn>
                          </td>
                        </tr>
                      );
                    })}
                    {!c.mappings.length && (
                      <tr><td colSpan={4} className="px-3 py-8 text-center text-[11px] text-gray-400">
                        No columns mapped yet. Inbound columns with the same name as a table column are written as they are.
                        <br />Use <span className="font-medium text-gray-600">Map matching columns</span> to list them and add functions.
                      </td></tr>
                    )}
                  </tbody>
                </table>
                <div className="border-t border-gray-100 bg-gray-50/60 px-3 py-2">
                  <button type="button" onClick={() => setMaps([...c.mappings, { dest: '', expr: '' }])}
                    className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-800"><Plus className="h-3.5 w-3.5" /> Add column</button>
                </div>
              </div>
            </Card>
          )}

          {/* Advanced */}
          <div>
            <button type="button" onClick={() => setAdvanced(!advanced)} className="inline-flex items-center gap-1 text-[11px] font-medium text-gray-500 hover:text-gray-800">
              <ChevronDown className={`h-3.5 w-3.5 transition ${advanced ? '' : '-rotate-90'}`} /> Advanced
            </button>
            {advanced && (
              <div className="mt-2 space-y-2.5 rounded-lg border border-gray-200 bg-white p-3">
                <label className="flex items-start gap-2 text-[11px] text-gray-700">
                  <input type="checkbox" className="mt-0.5" checked={config.output_errors === true} onChange={(e) => onPatch({ output_errors: e.target.checked })} />
                  <span>
                    <span className="font-medium">Send error records to their own transition</span>
                    <span className="block text-gray-500">Adds an Errors output. Rows that could not be written go there with an <span className="font-mono">_error</span> column, and the step keeps going. Off: the step stops at the first failed batch.</span>
                  </span>
                </label>
                <label className="flex items-center gap-2 text-[11px] text-gray-600">
                  Rows per batch
                  <input type="number" min={1} max={1000} value={c.batchSize} onChange={(e) => onPatch({ batch_size: Math.min(1000, Math.max(1, Number(e.target.value) || 500)) })}
                    className="w-24 rounded-md border border-gray-200 bg-white px-2 py-1 text-xs" />
                </label>
              </div>
            )}
          </div>
        </div>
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

function Card({ step, title, required, action, children }: { step: number; title: string; required?: boolean; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
      <div className="mb-3 flex items-center gap-2">
        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-indigo-600 text-[10px] font-bold text-white">{step}</span>
        <h3 className="text-sm font-semibold text-gray-900">{title}{required && <span className="ml-0.5 text-red-500">*</span>}</h3>
        {action && <div className="ml-auto">{action}</div>}
      </div>
      {children}
    </section>
  );
}

function Radio({ active, onClick, icon, title, text }: { active: boolean; onClick: () => void; icon: React.ReactNode; title: string; text: string }) {
  return (
    <button type="button" onClick={onClick} role="radio" aria-checked={active}
      className={`flex items-start gap-3 rounded-lg border px-3 py-2.5 text-left transition ${active ? 'border-indigo-300 bg-indigo-50/70 ring-1 ring-indigo-200' : 'border-gray-200 bg-white hover:border-gray-300'}`}>
      <span className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${active ? 'border-indigo-600' : 'border-gray-300'}`}>
        {active && <span className="h-2 w-2 rounded-full bg-indigo-600" />}
      </span>
      <span className="min-w-0">
        <span className="flex items-center gap-1.5 text-xs font-semibold text-gray-900"><span className={active ? 'text-indigo-600' : 'text-gray-400'}>{icon}</span>{title}</span>
        <span className="mt-0.5 block text-[11px] leading-snug text-gray-500">{text}</span>
      </span>
    </button>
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

/** Value of a mapped column: pick an inbound column from the list, or type anything (fixed text, a date, a number,
 *  or a function). Typed text that is not a column, number or function is sent as fixed text ('…'). */
function ValueInput({ value, columns, error, onChange }: { value: string; columns: string[]; error: boolean; onChange: (expr: string) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [fixed, setFixed] = useState('');
  const wrap = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  const shown = columns.filter((c) => c.toLowerCase().includes(q.toLowerCase())).slice(0, 200);
  const pick = (expr: string) => { onChange(expr); setOpen(false); setQ(''); setFixed(''); };
  const quote = (t: string) => `'${t.replace(/'/g, "''")}'`;
  return (
    <div ref={wrap} className="relative min-w-0 flex-1">
      <div className={`flex items-center rounded-md border bg-white focus-within:ring-1 focus-within:ring-indigo-500/40 ${error ? 'border-red-300' : 'border-gray-200'}`}>
        <input value={value} onChange={(e) => onChange(e.target.value)} placeholder="Pick a column or type a value" spellCheck={false}
          className="min-w-0 flex-1 rounded-md bg-transparent px-2 py-1 font-mono text-[11px] focus:outline-none" />
        <button type="button" onClick={() => setOpen(!open)} aria-label="Choose a value" title="Choose an inbound column or a fixed value"
          className="flex h-6 w-6 shrink-0 items-center justify-center text-gray-400 hover:text-indigo-600">
          <ChevronDown className="h-3.5 w-3.5" />
        </button>
      </div>
      {open && (
        <div className="absolute left-0 right-0 top-full z-30 mt-1 overflow-hidden rounded-lg border border-gray-200 bg-white shadow-xl">
          <div className="border-b border-gray-100 p-2">
            <p className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-gray-400">Fixed value</p>
            <div className="flex gap-1">
              <input value={fixed} onChange={(e) => setFixed(e.target.value)} placeholder="Any text, date (2026-12-19) or number"
                onKeyDown={(e) => { if (e.key === 'Enter' && fixed !== '') pick(/^-?\d+(\.\d+)?$/.test(fixed.trim()) ? fixed.trim() : quote(fixed)); }}
                className="min-w-0 flex-1 rounded-md border border-gray-200 px-2 py-1 text-[11px] focus:outline-none focus:ring-1 focus:ring-indigo-500/40" />
              <button type="button" disabled={fixed === ''} onClick={() => pick(/^-?\d+(\.\d+)?$/.test(fixed.trim()) ? fixed.trim() : quote(fixed))}
                className="rounded-md bg-indigo-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-indigo-700 disabled:opacity-40">Use</button>
            </div>
            <div className="mt-1.5 flex flex-wrap gap-1">
              {[['Today', 'today()'], ['Now', 'now()'], ['Empty', "''"]].map(([label, expr]) => (
                <button key={label} type="button" onClick={() => pick(expr)}
                  className="rounded border border-gray-200 px-1.5 py-0.5 text-[10px] text-gray-600 hover:border-indigo-200 hover:bg-indigo-50 hover:text-indigo-700">{label}</button>
              ))}
            </div>
          </div>
          <div className="p-2 pb-1">
            <p className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-gray-400">Inbound columns ({columns.length})</p>
            <div className="relative">
              <Search className="absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-gray-400" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search columns" autoFocus
                className="w-full rounded-md border border-gray-200 py-1 pl-6 pr-2 text-[11px] focus:outline-none focus:ring-1 focus:ring-indigo-500/40" />
            </div>
          </div>
          <div className="max-h-48 overflow-y-auto pb-1">
            {shown.map((c) => (
              <button key={c} type="button" onClick={() => pick(exprFor(c))}
                className="block w-full truncate px-3 py-1 text-left font-mono text-[11px] text-gray-700 hover:bg-indigo-50 hover:text-indigo-700">{c}</button>
            ))}
            {!shown.length && <p className="px-3 py-2 text-[11px] text-gray-400">{columns.length ? 'No column matches' : 'Run the workflow once to list the inbound columns'}</p>}
          </div>
        </div>
      )}
    </div>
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
