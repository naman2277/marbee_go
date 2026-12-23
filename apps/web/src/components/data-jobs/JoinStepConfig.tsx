// Join: summary in the side panel + Configure popup. The left input is the primary stream; the right side is a
// second incoming link or, with one link, a schema. Match on one or more column pairs; the preview runs the same
// joinRows the server runs, on the rows the last run sent here.
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeftRight, Database, Info, Link2, Plus, Settings2, Trash2, X, XCircle } from 'lucide-react';
import { JOIN_TYPES, MAX_JOIN_PAIRS, joinKeysSetting, joinPairs, joinRows, listSetting, type JoinPair, type JoinType } from '@/lib/row-steps';
import { fetchSchemasWithFields, type SchemaWithFields } from '@/lib/fetch-schemas';
import { fetchSchemaRows } from '@/lib/schema-records';
import type { SetInput } from './SetStepConfig';

const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const INPUT = 'h-9 w-full rounded-lg border border-gray-200 bg-white px-3 text-xs text-gray-800 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20';

type Props = {
  config: Record<string, unknown>;
  inputs: SetInput[];
  tenantId: string;
  environment: string;
  onPatch: (patch: Record<string, unknown>) => void;
};

const TYPE_INFO: Record<JoinType, { label: string; hint: string }> = {
  inner: { label: 'Inner', hint: 'Only rows that match on both sides' },
  left: { label: 'Left', hint: 'Every left row; right values where they match' },
  right: { label: 'Right', hint: 'Every right row; left values where they match' },
  full: { label: 'Full outer', hint: 'Every row from both sides' },
};

/** Two circles; the parts the join keeps are filled. */
function JoinGlyph({ type, className }: { type: JoinType; className?: string }) {
  const lens = 'M12 6.23A6.5 6.5 0 0 1 12 17.77A6.5 6.5 0 0 1 12 6.23Z';
  const leftC = 'M2.5 12a6.5 6.5 0 1 0 13 0a6.5 6.5 0 1 0 -13 0Z';
  const rightC = 'M8.5 12a6.5 6.5 0 1 0 13 0a6.5 6.5 0 1 0 -13 0Z';
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
      {(type === 'left' || type === 'full') && <path d={leftC} fill="currentColor" fillOpacity="0.3" stroke="none" />}
      {(type === 'right' || type === 'full') && <path d={rightC} fill="currentColor" fillOpacity="0.3" stroke="none" />}
      {type === 'inner' && <path d={lens} fill="currentColor" fillOpacity="0.55" stroke="none" />}
      <circle cx="9" cy="12" r="6.5" />
      <circle cx="15" cy="12" r="6.5" />
    </svg>
  );
}

function columnsOf(rows: Record<string, unknown>[], known: string[] = []): string[] {
  const out: string[] = [];
  for (const r of rows.slice(0, 200)) for (const k of Object.keys(r)) if (!k.startsWith('_') && !out.includes(k)) out.push(k);
  for (const k of known) if (!k.startsWith('_') && !out.includes(k)) out.push(k);
  return out;
}

/** Left / right sides as the server sees them. */
function useSides(config: Record<string, unknown>, inputs: SetInput[], tenantId: string, environment: string, load: boolean) {
  const two = inputs.length === 2;
  const swap = two && s(config.primary_source) !== '' && inputs[1]?.source === s(config.primary_source);
  const left = two ? inputs[swap ? 1 : 0] : inputs[0];
  const rightStream = two ? inputs[swap ? 0 : 1] : undefined;
  const [schemas, setSchemas] = useState<SchemaWithFields[] | null>(null);
  const [schemaRows, setSchemaRows] = useState<{ key: string; rows: Record<string, unknown>[] } | null>(null);
  const schemaKey = s(config.right_schema);
  useEffect(() => {
    if (!load || two || schemas || !tenantId) return;
    let live = true;
    fetchSchemasWithFields(tenantId, environment).then((d) => { if (live) setSchemas(d); }).catch(() => { if (live) setSchemas([]); });
    return () => { live = false; };
  }, [load, two, schemas, tenantId, environment]);
  const schema = schemas?.find((d) => d.slug === schemaKey || d.name === schemaKey || d.table_name === schemaKey);
  useEffect(() => {
    if (!load || two || !schema?.table_name || schemaRows?.key === schema.table_name) return;
    let live = true;
    const table = schema.table_name;
    fetchSchemaRows(table, tenantId, environment, 200).then((rows) => { if (live) setSchemaRows({ key: table, rows }); }).catch(() => { if (live) setSchemaRows({ key: table, rows: [] }); });
    return () => { live = false; };
  }, [load, two, schema?.table_name, schemaRows?.key, tenantId, environment]);
  const rightRows = two ? rightStream?.rows ?? [] : schemaRows?.key === schema?.table_name ? schemaRows?.rows ?? [] : [];
  const rightColumns = two ? columnsOf(rightRows, rightStream?.columns) : [...new Set([...(schema?.schema_fields ?? []).map((f) => f.name), ...columnsOf(rightRows)])];
  return {
    two, left, rightStream, schemas, schema, rightRows,
    leftRows: left?.rows ?? [],
    leftColumns: columnsOf(left?.rows ?? [], left?.columns),
    rightColumns,
    leftLabel: left?.label || 'Left input',
    rightLabel: two ? rightStream?.label || 'Right input' : schema?.name || schemaKey || 'Schema',
  };
}

export function JoinStepConfig(props: Props) {
  const { config, inputs } = props;
  const [open, setOpen] = useState(false);
  const sides = useSides(config, inputs, props.tenantId, props.environment, open);
  const pairs = joinPairs(config);
  const type = ((JOIN_TYPES as readonly string[]).includes(s(config.join_type)) ? s(config.join_type) : 'left') as JoinType;
  const problem = inputs.length > 2 ? `Join takes 1 or 2 incoming links; this step has ${inputs.length}.`
    : inputs.length < 2 && !s(config.right_schema) ? 'Connect a second link or pick a schema.'
    : !pairs.length ? 'Pick the column(s) to match on.' : '';
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <div className="rounded-xl border border-gray-200 bg-white">
      <div className="space-y-1.5 px-3 py-2.5 text-xs">
        <Row label="Type" value={`${TYPE_INFO[type].label} join`} />
        <Row label="Left" value={sides.leftLabel} />
        <Row label="Right" value={inputs.length === 2 ? sides.rightLabel : s(config.right_schema) ? `Schema: ${s(config.right_schema)}` : 'Not set'} warn={inputs.length < 2 && !s(config.right_schema)} />
        <Row label="Match on" value={pairs.length ? pairs.map((p) => (p.left === p.right ? p.left : `${p.left} = ${p.right}`)).join(' + ') : 'Not set'} warn={!pairs.length} />
        {problem && <p className="flex items-center gap-1.5 text-[11px] text-red-700"><XCircle className="h-3.5 w-3.5" />{problem}</p>}
      </div>
      <div className="border-t border-gray-100 p-3">
        <button type="button" onClick={() => setOpen(true)}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white shadow-sm hover:bg-indigo-700">
          <Settings2 className="h-3.5 w-3.5" /> Configure
        </button>
      </div>
      {open && createPortal(
        <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-slate-900/40 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div role="dialog" aria-modal="true" aria-label="Configure Join" className="flex h-[88vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
            <div className="flex items-center gap-3 border-b border-gray-200 px-6 py-4">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600"><Link2 className="h-4 w-4" /></span>
              <div>
                <h2 className="text-sm font-semibold text-gray-900">Join</h2>
                <p className="text-[11px] text-gray-500">Add columns from a second stream or a schema to each row, matched on columns you pick</p>
              </div>
              <button type="button" onClick={() => setOpen(false)} aria-label="Close" className="ml-auto rounded-md p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700"><X className="h-4 w-4" /></button>
            </div>
            <Editor {...props} sides={sides} pairs={pairs} type={type} problem={problem} />
            <div className="flex items-center justify-between border-t border-gray-200 px-6 py-3">
              <p className="text-[11px] text-gray-400">The preview uses the rows from the last run (up to 200 per side). Save the workflow to keep changes.</p>
              <button type="button" onClick={() => setOpen(false)} className="rounded-lg bg-indigo-600 px-5 py-2 text-xs font-semibold text-white hover:bg-indigo-700">Done</button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

function Row({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <div className="flex gap-2">
      <span className="w-20 shrink-0 text-gray-400">{label}</span>
      <span className={`min-w-0 flex-1 truncate ${warn ? 'text-amber-600' : 'text-gray-700'}`} title={value}>{value}</span>
    </div>
  );
}

function Editor({ config, inputs, onPatch, sides, pairs, type, problem }: Props & { sides: ReturnType<typeof useSides>; pairs: JoinPair[]; type: JoinType; problem: string }) {
  // A pair being added has no left column yet, so it cannot be saved: it stays here until its columns are picked.
  const [draft, setDraft] = useState<JoinPair | null>(null);
  const editPairs = pairs.length || draft ? [...pairs, ...(draft ? [draft] : [])] : [{ left: '', right: '' }];
  const setPairs = (next: JoinPair[]) => {
    onPatch({ join_keys: joinKeysSetting(next), left_key: '', right_key: '' });
    setDraft(next.find((x) => !x.left.trim()) ?? null);
  };
  const wanted = listSetting(config.right_fields);
  const clash = s(config.on_clash) || 'prefix';
  const prefix = s(config.right_prefix) || 'right_';
  const rightPick = sides.rightColumns.filter((c) => !pairs.some((p) => p.right === c && p.left === c));
  const clashes = rightPick.filter((c) => sides.leftColumns.includes(c) && (!wanted.length || wanted.includes(c)));
  const toggleField = (c: string) => {
    const base = wanted.length ? wanted : rightPick;
    onPatch({ right_fields: (base.includes(c) ? base.filter((x) => x !== c) : [...base, c]).join(', ') });
  };

  const preview = useMemo(() => {
    if (problem || !sides.leftRows.length) return null;
    try { return { ok: true as const, res: joinRows(sides.leftRows, sides.rightRows, config, 20_000) }; }
    catch (e) { return { ok: false as const, error: e instanceof Error ? e.message : String(e) }; }
  }, [problem, sides.leftRows, sides.rightRows, config]);
  let n = 0;

  return (
    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto bg-gray-50/60 px-6 py-5">
      <Card step={++n} title="Left and right" hint="Rows from the left side are kept in order; the right side adds columns.">
        {inputs.length > 2 ? (
          <p className="flex items-center gap-2 rounded-lg bg-red-50 px-3 py-2 text-[11px] text-red-800"><XCircle className="h-3.5 w-3.5" /> Join takes 1 or 2 incoming links; this step has {inputs.length}.</p>
        ) : (
          <div className="grid items-stretch gap-2 md:grid-cols-[1fr_auto_1fr]">
            <SideCard tag="Left" title={sides.leftLabel} sub={sides.leftRows.length ? `${sides.leftRows.length.toLocaleString('en-IN')} row(s) in the last run` : 'No rows yet'} active />
            {sides.two ? (
              <button type="button" onClick={() => onPatch({ primary_source: sides.rightStream?.source ?? '' })} title="Swap left and right"
                className="flex items-center justify-center self-center rounded-full border border-gray-200 bg-white p-2 text-gray-500 hover:border-indigo-300 hover:text-indigo-600">
                <ArrowLeftRight className="h-4 w-4" />
              </button>
            ) : <span className="hidden self-center text-gray-300 md:block"><ArrowLeftRight className="h-4 w-4" /></span>}
            {sides.two ? (
              <SideCard tag="Right" title={sides.rightLabel} sub={sides.rightRows.length ? `${sides.rightRows.length.toLocaleString('en-IN')} row(s) in the last run` : 'No rows yet'} />
            ) : (
              <div className="rounded-lg border border-gray-200 bg-white px-3 py-2.5">
                <span className="inline-flex items-center gap-1 rounded bg-gray-100 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-gray-500"><Database className="h-2.5 w-2.5" />Right · schema</span>
                <select value={s(config.right_schema)} onChange={(e) => onPatch({ right_schema: e.target.value })} className={`${INPUT} mt-1.5`} aria-label="Schema to join with">
                  <option value="">{sides.schemas ? 'Pick a schema…' : 'Loading schemas…'}</option>
                  {s(config.right_schema) && !sides.schema && <option value={s(config.right_schema)}>{s(config.right_schema)}</option>}
                  {(sides.schemas ?? []).map((d) => <option key={d.id} value={d.slug}>{d.name}</option>)}
                </select>
                <span className="mt-1 block text-[11px] text-gray-500">Or connect a second link to join two streams.</span>
              </div>
            )}
          </div>
        )}
      </Card>

      <Card step={++n} title="Join type">
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {JOIN_TYPES.map((t) => {
            const on = t === type;
            return (
              <button key={t} type="button" onClick={() => onPatch({ join_type: t })} aria-pressed={on}
                className={`flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-left transition ${on ? 'border-indigo-300 bg-indigo-50/70 ring-1 ring-indigo-200' : 'border-gray-200 bg-white hover:border-gray-300'}`}>
                <JoinGlyph type={t} className={`h-7 w-7 shrink-0 ${on ? 'text-indigo-600' : 'text-gray-400'}`} />
                <span><span className="block text-xs font-semibold text-gray-900">{TYPE_INFO[t].label}</span><span className="block text-[11px] leading-snug text-gray-500">{TYPE_INFO[t].hint}</span></span>
              </button>
            );
          })}
        </div>
      </Card>

      <Card step={++n} title="Match on" hint="Rows join when every pair has the same value (case and spaces ignored).">
        <div className="space-y-2">
          <div className="grid grid-cols-[1fr_auto_1fr_auto] items-center gap-2 text-[10px] font-semibold uppercase tracking-wider text-gray-400">
            <span>{sides.leftLabel}</span><span /><span>{sides.rightLabel}</span><span />
          </div>
          {editPairs.map((p, i) => (
            <div key={i} className="grid grid-cols-[1fr_auto_1fr_auto] items-center gap-2">
              <ColumnSelect value={p.left} options={sides.leftColumns} other={sides.rightColumns} label="Left column"
                onChange={(v) => setPairs(editPairs.map((x, k) => (k === i ? { left: v, right: x.right || (sides.rightColumns.find((c) => c.toLowerCase().replace(/[^a-z0-9]/g, '') === v.toLowerCase().replace(/[^a-z0-9]/g, '')) ?? '') } : x)))} />
              <span className="text-xs font-semibold text-gray-400">=</span>
              <ColumnSelect value={p.right} options={sides.rightColumns} other={sides.leftColumns} label="Right column"
                onChange={(v) => setPairs(editPairs.map((x, k) => (k === i ? { ...x, right: v } : x)))} />
              <button type="button" onClick={() => setPairs(editPairs.filter((_, k) => k !== i))} disabled={editPairs.length === 1 && !p.left}
                aria-label="Remove this pair" className="rounded-md p-1.5 text-gray-400 hover:bg-red-50 hover:text-red-600 disabled:opacity-30"><Trash2 className="h-3.5 w-3.5" /></button>
            </div>
          ))}
          {editPairs.length < MAX_JOIN_PAIRS && (
            <button type="button" onClick={() => setDraft({ left: '', right: '' })} disabled={!editPairs.every((x) => x.left)}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold text-indigo-600 hover:bg-indigo-50 disabled:opacity-40">
              <Plus className="h-3.5 w-3.5" /> Add a column pair
            </button>
          )}
          {!sides.leftColumns.length && <p className="text-[11px] text-gray-400">Run the workflow once to list the columns; until then type the names.</p>}
        </div>
      </Card>

      <Card step={++n} title="Columns from the right" hint={wanted.length ? `${wanted.length} picked` : 'All columns'}>
        <div className="space-y-3">
          {rightPick.length ? (
            <div className="flex flex-wrap gap-1.5">
              {rightPick.map((c) => {
                const on = !wanted.length || wanted.includes(c);
                return (
                  <button key={c} type="button" onClick={() => toggleField(c)} aria-pressed={on}
                    className={`rounded-full border px-2.5 py-1 font-mono text-[11px] transition ${on ? 'border-indigo-300 bg-indigo-600 text-white' : 'border-gray-200 bg-white text-gray-500 hover:border-indigo-300'}`}>{c}</button>
                );
              })}
              {wanted.length > 0 && <button type="button" onClick={() => onPatch({ right_fields: '' })} className="rounded-full px-2.5 py-1 text-[11px] font-semibold text-indigo-600 hover:bg-indigo-50">Use all</button>}
            </div>
          ) : <p className="text-[11px] text-gray-400">The right side's columns show here once it has rows or a schema is picked.</p>}
          <div>
            <p className="mb-1.5 text-[11px] font-semibold text-gray-700">When both sides have a column with the same name{clashes.length ? <span className="font-normal text-gray-500"> ({clashes.slice(0, 5).join(', ')}{clashes.length > 5 ? '…' : ''})</span> : ''}</p>
            <div className="grid gap-2 md:grid-cols-3">
              {([['prefix', 'Keep both', `Right one renamed with a prefix`], ['left', 'Keep the left value', 'Right one is dropped'], ['right', 'Take the right value', 'Overwrites the left one']] as const).map(([id, title, hint]) => (
                <button key={id} type="button" onClick={() => onPatch({ on_clash: id })} aria-pressed={clash === id}
                  className={`rounded-lg border px-3 py-2 text-left transition ${clash === id ? 'border-indigo-300 bg-indigo-50/70 ring-1 ring-indigo-200' : 'border-gray-200 bg-white hover:border-gray-300'}`}>
                  <span className="block text-xs font-semibold text-gray-900">{title}</span><span className="block text-[11px] text-gray-500">{hint}</span>
                </button>
              ))}
            </div>
            {clash === 'prefix' && (
              <label className="mt-2 flex items-center gap-2 text-[11px] text-gray-600">Prefix
                <input value={prefix} onChange={(e) => onPatch({ right_prefix: e.target.value.replace(/[^\w]/g, '').slice(0, 24) })} className={`${INPUT} h-8 w-40 font-mono`} aria-label="Prefix for right columns" />
                <span className="text-gray-400">e.g. {clashes[0] ? `${prefix}${clashes[0]}` : `${prefix}email`}</span>
              </label>
            )}
          </div>
        </div>
      </Card>

      <Card step={++n} title="Preview" hint="Same logic as the server.">
        {problem ? (
          <p className="flex items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-[11px] text-amber-800"><Info className="h-3.5 w-3.5" /> {problem}</p>
        ) : !preview ? (
          <p className="text-[11px] text-gray-400">Run the workflow once: the preview uses the rows that reached this step.</p>
        ) : !preview.ok ? (
          <p className="flex items-center gap-2 rounded-lg bg-red-50 px-3 py-2 text-[11px] text-red-800"><XCircle className="h-3.5 w-3.5" /> {preview.error}</p>
        ) : (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
              <Stat label="Matched (left rows)" value={preview.res.matched} />
              <Stat label="Left only" value={preview.res.leftOnly} muted={type === 'inner' || type === 'right'} />
              <Stat label="Right only" value={preview.res.rightOnly} muted={type === 'inner' || type === 'left'} />
              <Stat label="Rows out" value={preview.res.rows.length} strong />
            </div>
            {!sides.two && !sides.rightRows.length && <p className="text-[11px] text-gray-400">No rows read from the schema here; the server reads it when the workflow runs.</p>}
            <div className="max-h-72 overflow-auto rounded-lg border border-gray-200">
              <table className="w-full text-left text-[11px]">
                <thead className="sticky top-0 bg-gray-50 text-[10px] font-semibold uppercase tracking-wider text-gray-500">
                  <tr>{preview.res.columns.slice(0, 12).map((c) => <th key={c} className="whitespace-nowrap px-3 py-2 normal-case tracking-normal font-mono">{c}</th>)}</tr>
                </thead>
                <tbody>
                  {preview.res.rows.slice(0, 8).map((r, i) => (
                    <tr key={i} className="border-t border-gray-100">
                      {preview.res.columns.slice(0, 12).map((c) => <td key={c} className="max-w-[160px] truncate px-3 py-1.5 text-gray-700">{r[c] === null || r[c] === undefined || r[c] === '' ? <span className="text-gray-300">—</span> : String(r[c])}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}

function SideCard({ tag, title, sub, active }: { tag: string; title: string; sub: string; active?: boolean }) {
  return (
    <div className={`rounded-lg border px-3 py-2.5 ${active ? 'border-indigo-300 bg-indigo-50/70 ring-1 ring-indigo-200' : 'border-gray-200 bg-white'}`}>
      <span className={`inline-block rounded px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider ${active ? 'bg-indigo-600 text-white' : 'bg-gray-100 text-gray-500'}`}>{tag}</span>
      <span className="mt-1.5 block truncate text-xs font-semibold text-gray-900">{title}</span>
      <span className="block text-[11px] text-gray-500">{sub}</span>
    </div>
  );
}

/** Columns this side carries; the ones the other side also has come first (likely match columns). */
function ColumnSelect({ value, options, other, onChange, label }: { value: string; options: string[]; other: string[]; onChange: (v: string) => void; label: string }) {
  if (!options.length) return <input value={value} onChange={(e) => onChange(e.target.value.trim())} placeholder="column (run once to list them)" spellCheck={false} className={`${INPUT} font-mono`} aria-label={label} />;
  const norm = (c: string) => c.toLowerCase().replace(/[^a-z0-9]/g, '');
  const otherNorm = new Set(other.map(norm));
  const both = options.filter((c) => otherNorm.has(norm(c)));
  const rest = options.filter((c) => !otherNorm.has(norm(c)));
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className={`${INPUT} font-mono`} aria-label={label}>
      <option value="">Pick a column…</option>
      {value && !options.includes(value) && <option value={value}>{value} (not seen)</option>}
      {both.length > 0 && <optgroup label="Also on the other side">{both.map((c) => <option key={c} value={c}>{c}</option>)}</optgroup>}
      {rest.length > 0 && <optgroup label={both.length ? 'Only on this side' : 'Columns'}>{rest.map((c) => <option key={c} value={c}>{c}</option>)}</optgroup>}
    </select>
  );
}

function Stat({ label, value, strong, muted }: { label: string; value: number; strong?: boolean; muted?: boolean }) {
  return (
    <div className={`rounded-lg border px-3 py-2 ${strong ? 'border-indigo-200 bg-indigo-50/60' : 'border-gray-200 bg-white'} ${muted ? 'opacity-50' : ''}`}>
      <span className="block text-[10px] font-semibold uppercase tracking-wider text-gray-400">{label}</span>
      <span className={`block text-sm font-semibold ${strong ? 'text-indigo-700' : 'text-gray-900'}`}>{value.toLocaleString('en-IN')}</span>
    </div>
  );
}

function Card({ step, title, hint, children }: { step: number; title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
      <div className="mb-3 flex items-center gap-2">
        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-indigo-600 text-[10px] font-bold text-white">{step}</span>
        <h3 className="text-sm font-semibold text-gray-900">{title}</h3>
        {hint && <span className="text-[11px] text-gray-400">· {hint}</span>}
      </div>
      {children}
    </section>
  );
}
