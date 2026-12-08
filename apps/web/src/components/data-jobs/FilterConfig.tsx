import { useMemo } from 'react';
import { Columns3, FolderPlus, Plus, Trash2, X } from 'lucide-react';
import { filterStepGroup, hasConditions, matchesFilter, type FilterCondition, type FilterGroup } from '@/lib/filter-rules';

/**
 * Filter step panel (D-039). Saves { filter_group, emit_no_match }: the same AND/OR rule tree Read Schema uses,
 * evaluated by the same code on the server (pipeline-run-worker/read-schema.ts) and here (lib/filter-rules.ts).
 */

type Cond = FilterCondition & { id?: string };
type Group = FilterGroup & { id?: string };
type FieldType = 'string' | 'number' | 'date' | 'boolean';

const OPS: Record<FieldType, Array<[string, string]>> = {
  string: [
    ['equals', 'is'], ['not_equals', 'is not'], ['contains', 'contains'], ['not_contains', 'does not contain'],
    ['starts_with', 'starts with'], ['ends_with', 'ends with'], ['in', 'is one of'], ['not_in', 'is none of'],
    ['is_empty', 'is empty'], ['is_not_empty', 'is not empty'],
  ],
  number: [
    ['equals', '='], ['not_equals', '≠'], ['gt', '>'], ['gte', '≥'], ['lt', '<'], ['lte', '≤'], ['between', 'is between'],
    ['in', 'is one of'], ['is_empty', 'is empty'], ['is_not_empty', 'is not empty'],
  ],
  date: [
    ['in_last', 'is in the last'], ['in_next', 'is in the next'], ['equals', 'is'], ['before', 'is before'], ['after', 'is after'],
    ['between', 'is between'], ['is_empty', 'is empty'], ['is_not_empty', 'is not empty'],
  ],
  boolean: [['is_true', 'is true'], ['is_false', 'is false'], ['is_empty', 'is empty']],
};
const NO_VALUE = new Set(['is_empty', 'is_not_empty', 'is_true', 'is_false']);
const DATE_PRESETS: Array<[string, string]> = [
  ['today', 'Today'], ['yesterday', 'Yesterday'], ['last_7_days', 'Last 7 days'], ['last_30_days', 'Last 30 days'],
  ['last_90_days', 'Last 90 days'], ['this_month', 'This month'], ['last_month', 'Last month'],
];
const HIDDEN = new Set(['tenant_id', 'environment']);

let seq = 0;
const uid = () => `r${Date.now().toString(36)}${(++seq).toString(36)}`;
const isGroup = (c: Cond | Group): c is Group => Array.isArray((c as Group).conditions);
const blankRule = (): Cond => ({ id: uid(), field: '', operator: 'equals', value: '', valueType: 'static' });

/** Guess a column's type from the values in the sample rows. */
function guessType(values: unknown[]): FieldType {
  const vs = values.filter((v) => v !== null && v !== undefined && v !== '');
  if (!vs.length) return 'string';
  if (vs.every((v) => typeof v === 'boolean' || v === 'true' || v === 'false')) return 'boolean';
  if (vs.every((v) => typeof v === 'number' || (typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v))))) return 'number';
  if (vs.every((v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) && !Number.isNaN(Date.parse(v)))) return 'date';
  return 'string';
}

/** Gives every node an id (React keys) — older configs have none. */
function withIds(g: Group): Group {
  return { ...g, id: g.id ?? uid(), conditions: (g.conditions ?? []).map((c) => (isGroup(c) ? withIds(c) : { ...c, id: (c as Cond).id ?? uid() })) };
}

function mapTree(g: Group, fn: (c: Cond | Group) => Cond | Group | null): Group {
  const out: Array<Cond | Group> = [];
  for (const c of g.conditions ?? []) {
    const next = fn(c);
    if (!next) continue;
    out.push(isGroup(next) ? mapTree(next, fn) : next);
  }
  return { ...g, conditions: out };
}

const sel = 'h-8 rounded-md border border-gray-200 bg-white px-2 text-xs text-gray-800 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20';

export function FilterConfig({
  config,
  onPatch,
  columns,
  sampleRows,
}: {
  config: Record<string, unknown>;
  onPatch: (patch: Record<string, unknown>) => void;
  columns: string[];
  sampleRows: Record<string, unknown>[];
}) {
  const root = useMemo(() => withIds(filterStepGroup(config) as Group), [config]);
  const emitNoMatch = config.emit_no_match !== false;

  const cols = useMemo(() => {
    const set = new Set(columns);
    for (const r of sampleRows.slice(0, 50)) Object.keys(r).forEach((k) => set.add(k));
    return [...set].filter((c) => !HIDDEN.has(c) && !c.startsWith('_')).sort((a, b) => a.localeCompare(b));
  }, [columns, sampleRows]);
  const types = useMemo(() => {
    const m: Record<string, FieldType> = {};
    for (const c of cols) m[c] = guessType(sampleRows.slice(0, 200).map((r) => r[c]));
    return m;
  }, [cols, sampleRows]);

  // Saving always writes the new shape and clears the older keys (mode / conditions / conditions_text / expression).
  const save = (g: Group) => onPatch({ filter_group: g, mode: undefined, conditions: undefined, conditions_text: undefined, condition_expression: undefined });
  const update = (id: string, patch: Partial<Cond> | Partial<Group>) => save(mapTree(root, (c) => ((c as Cond).id === id ? { ...c, ...patch } : c)));
  const remove = (id: string) => save(mapTree(root, (c) => ((c as Cond).id === id ? null : c)));
  const addTo = (groupId: string, item: Cond | Group) =>
    save(groupId === root.id ? { ...root, conditions: [...(root.conditions ?? []), item] } : mapTree(root, (c) => (isGroup(c) && c.id === groupId ? { ...c, conditions: [...(c.conditions ?? []), item] } : c)));

  const active = hasConditions(root);
  const preview = useMemo(() => {
    if (!active || !sampleRows.length) return null;
    const now = Date.now();
    let m = 0;
    try {
      for (const r of sampleRows) if (matchesFilter(r, root, now)) m++;
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
    return { match: m, total: sampleRows.length };
  }, [active, root, sampleRows]);

  return (
    <div className="space-y-3">
      <section className="rounded-xl border border-gray-200 bg-white p-3">
        <GroupEditor group={root} depth={0} cols={cols} types={types} onUpdate={update} onRemove={remove} onAdd={addTo} />
      </section>

      <section className="rounded-xl border border-gray-200 bg-gray-50/60 px-3 py-2.5 text-[11px]">
        {!active ? (
          <p className="text-gray-500">No rules yet: every row passes. Add a rule to keep only the rows you want.</p>
        ) : preview && 'error' in preview ? (
          <p className="text-red-600">{preview.error}</p>
        ) : preview ? (
          <>
            <div className="flex items-baseline justify-between gap-2">
              <span className="font-semibold text-gray-800">
                {preview.match.toLocaleString()} of {preview.total.toLocaleString()} rows match
              </span>
              <span className="text-gray-400">last run sample</span>
            </div>
            <div className="mt-1.5 flex h-1.5 overflow-hidden rounded-full bg-red-100" aria-hidden>
              <div className="h-full bg-emerald-500" style={{ width: `${(preview.match / preview.total) * 100}%` }} />
            </div>
            <p className="mt-1 text-gray-500">{(preview.total - preview.match).toLocaleString()} would go to No match{emitNoMatch ? '' : ' (dropped: the No match path is off)'}.</p>
          </>
        ) : (
          <p className="text-gray-500">Run the workflow to see how many rows match.</p>
        )}
      </section>

      <label className="flex cursor-pointer items-start justify-between gap-3 rounded-xl border border-gray-200 bg-white p-3">
        <span className="min-w-0">
          <span className="block text-xs font-semibold text-gray-800">Send non-matching rows to a No match path</span>
          <span className="mt-0.5 block text-[11px] leading-relaxed text-gray-500">
            Adds a red No match output to connect to another step. Off: rows that do not match are dropped.
          </span>
        </span>
        <input type="checkbox" checked={emitNoMatch} onChange={(e) => onPatch({ emit_no_match: e.target.checked })} className="mt-0.5 h-4 w-4 shrink-0 accent-indigo-600" />
      </label>
    </div>
  );
}

function GroupEditor({
  group, depth, cols, types, onUpdate, onRemove, onAdd,
}: {
  group: Group;
  depth: number;
  cols: string[];
  types: Record<string, FieldType>;
  onUpdate: (id: string, patch: Partial<Cond> | Partial<Group>) => void;
  onRemove: (id: string) => void;
  onAdd: (groupId: string, item: Cond | Group) => void;
}) {
  const logic = group.logic === 'or' ? 'or' : 'and';
  const items = group.conditions ?? [];
  return (
    <div className={depth ? 'rounded-lg border border-indigo-100 bg-indigo-50/30 p-2.5' : ''}>
      <div className="mb-2 flex items-center gap-2 text-xs text-gray-600">
        <span>{depth ? 'Match' : 'Keep rows that match'}</span>
        <div className="inline-flex rounded-md bg-gray-100 p-0.5" role="radiogroup" aria-label="Match all or any rule">
          {(['and', 'or'] as const).map((l) => (
            <button
              key={l}
              type="button"
              role="radio"
              aria-checked={logic === l}
              onClick={() => onUpdate(group.id!, { logic: l })}
              className={`rounded px-2 py-0.5 text-[11px] font-semibold ${logic === l ? 'bg-white text-indigo-700 shadow-sm' : 'text-gray-500 hover:text-gray-800'}`}
            >
              {l === 'and' ? 'All' : 'Any'}
            </button>
          ))}
        </div>
        <span>of these rules</span>
        {depth > 0 && (
          <button type="button" onClick={() => onRemove(group.id!)} className="ml-auto rounded p-1 text-gray-400 hover:bg-red-50 hover:text-red-600" aria-label="Remove group">
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      <div className="space-y-2">
        {items.map((c, i) => (
          <div key={(c as Cond).id ?? i}>
            {i > 0 && <p className="mb-1.5 pl-1 text-[10px] font-bold uppercase tracking-wider text-gray-400">{logic === 'and' ? 'and' : 'or'}</p>}
            {isGroup(c) ? (
              <GroupEditor group={c} depth={depth + 1} cols={cols} types={types} onUpdate={onUpdate} onRemove={onRemove} onAdd={onAdd} />
            ) : (
              <RuleEditor rule={c as Cond} cols={cols} types={types} onUpdate={(p) => onUpdate((c as Cond).id!, p)} onRemove={() => onRemove((c as Cond).id!)} />
            )}
          </div>
        ))}
      </div>

      <div className="mt-2.5 flex items-center gap-3">
        <button type="button" onClick={() => onAdd(group.id!, blankRule())} className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-800">
          <Plus className="h-3.5 w-3.5" /> Add rule
        </button>
        {depth === 0 && (
          <button
            type="button"
            onClick={() => onAdd(group.id!, { id: uid(), logic: logic === 'and' ? 'or' : 'and', conditions: [blankRule()] } as Group)}
            className="inline-flex items-center gap-1 text-xs font-semibold text-gray-500 hover:text-gray-800"
            title="A group of rules with its own All / Any"
          >
            <FolderPlus className="h-3.5 w-3.5" /> Add group
          </button>
        )}
      </div>
    </div>
  );
}

function RuleEditor({
  rule, cols, types, onUpdate, onRemove,
}: {
  rule: Cond;
  cols: string[];
  types: Record<string, FieldType>;
  onUpdate: (p: Partial<Cond>) => void;
  onRemove: () => void;
}) {
  const field = rule.field ?? '';
  const type: FieldType = types[field] ?? 'string';
  const ops = OPS[type];
  const op = rule.operator || ops[0][0];
  const value = String(rule.value ?? '');
  const byColumn = rule.valueType === 'field';
  const opKnown = ops.some(([v]) => v === op);
  const fieldOptions = field && !cols.includes(field) ? [field, ...cols] : cols;

  const valueInput = () => {
    if (NO_VALUE.has(op)) return null;
    if (byColumn) {
      return (
        <select value={value} onChange={(e) => onUpdate({ value: e.target.value })} className={`${sel} min-w-0 flex-1`} aria-label="Compare with column">
          <option value="">Pick a column…</option>
          {cols.filter((c) => c !== field).map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      );
    }
    if (op === 'in_last' || op === 'in_next') {
      const [amt, unit] = value.split(/\s+/);
      return (
        <div className="flex min-w-0 flex-1 gap-1.5">
          <input type="number" min={1} value={amt || '30'} onChange={(e) => onUpdate({ value: `${e.target.value} ${unit || 'days'}` })} className={`${sel} w-20`} aria-label="Amount" />
          <select value={unit || 'days'} onChange={(e) => onUpdate({ value: `${amt || '30'} ${e.target.value}` })} className={`${sel} flex-1`} aria-label="Unit">
            {['hours', 'days', 'weeks', 'months'].map((u) => <option key={u} value={u}>{u}</option>)}
          </select>
        </div>
      );
    }
    if (op === 'between') {
      const [lo, hi] = value.split(',').map((x) => x.trim());
      const t = type === 'date' ? 'date' : type === 'number' ? 'number' : 'text';
      return (
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <input type={t} value={lo ?? ''} onChange={(e) => onUpdate({ value: `${e.target.value},${hi ?? ''}` })} className={`${sel} min-w-0 flex-1`} aria-label="From" />
          <span className="text-[11px] text-gray-400">and</span>
          <input type={t} value={hi ?? ''} onChange={(e) => onUpdate({ value: `${lo ?? ''},${e.target.value}` })} className={`${sel} min-w-0 flex-1`} aria-label="To" />
        </div>
      );
    }
    if (type === 'date') {
      const preset = DATE_PRESETS.some(([v]) => v === value);
      return (
        <div className="flex min-w-0 flex-1 gap-1.5">
          <select value={preset ? value : 'custom'} onChange={(e) => onUpdate({ value: e.target.value === 'custom' ? '' : e.target.value })} className={`${sel} ${preset ? 'flex-1' : 'w-28'}`} aria-label="Date">
            {DATE_PRESETS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            <option value="custom">Pick a date</option>
          </select>
          {!preset && <input type="date" value={/^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : ''} onChange={(e) => onUpdate({ value: e.target.value })} className={`${sel} min-w-0 flex-1`} aria-label="Custom date" />}
        </div>
      );
    }
    return (
      <input
        value={value}
        onChange={(e) => onUpdate({ value: e.target.value })}
        type={type === 'number' && op !== 'in' ? 'number' : 'text'}
        placeholder={op === 'in' || op === 'not_in' ? 'Pune, Delhi, Mumbai' : 'Value'}
        className={`${sel} min-w-0 flex-1 font-mono`}
        aria-label="Value"
      />
    );
  };

  return (
    <div className="group/rule rounded-lg border border-gray-200 bg-white p-2">
      <div className="flex items-center gap-1.5">
        {fieldOptions.length ? (
          <select
            value={field}
            onChange={(e) => {
              const t = types[e.target.value] ?? 'string';
              onUpdate({ field: e.target.value, operator: OPS[t][0][0], value: '', valueType: 'static' });
            }}
            className={`${sel} min-w-0 flex-1 font-mono ${field ? '' : 'text-gray-400'}`}
            aria-label="Column"
          >
            <option value="">Column…</option>
            {fieldOptions.map((c) => <option key={c} value={c}>{c}{types[c] && types[c] !== 'string' ? `  · ${types[c]}` : ''}</option>)}
          </select>
        ) : (
          <input value={field} onChange={(e) => onUpdate({ field: e.target.value.trim() })} placeholder="column_name" className={`${sel} min-w-0 flex-1 font-mono`} aria-label="Column" />
        )}
        <select value={opKnown ? op : ''} onChange={(e) => onUpdate({ operator: e.target.value, value: NO_VALUE.has(e.target.value) ? '' : value })} className={`${sel} w-[132px]`} aria-label="Operator">
          {!opKnown && <option value="">{op}</option>}
          {ops.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <button type="button" onClick={onRemove} className="rounded p-1 text-gray-300 hover:bg-red-50 hover:text-red-600" aria-label="Remove rule">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      {!NO_VALUE.has(op) && (
        <div className="mt-1.5 flex items-center gap-1.5">
          {valueInput()}
          {!['in_last', 'in_next', 'between', 'in', 'not_in'].includes(op) && (
            <button
              type="button"
              onClick={() => onUpdate({ valueType: byColumn ? 'static' : 'field', value: '' })}
              className={`inline-flex h-8 shrink-0 items-center gap-1 rounded-md border px-2 text-[11px] font-medium ${byColumn ? 'border-indigo-200 bg-indigo-50 text-indigo-700' : 'border-gray-200 text-gray-500 hover:text-gray-800'}`}
              title={byColumn ? 'Compare with a typed value instead' : 'Compare with another column of the same row'}
            >
              <Columns3 className="h-3.5 w-3.5" /> {byColumn ? 'Column' : 'Value'}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
