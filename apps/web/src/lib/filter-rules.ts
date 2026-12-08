// COPY of supabase/functions/pipeline-run-worker/read-schema.ts (Read Schema + Filter rules), so the builder
// matches the server exactly. tests/read-schema-filter.test.ts fails if the two drift. Edit both.
//
// Read Schema ("Query") step — the pure parts, import-free so Node tests can load them.
//
// The builder's Read Schema inspector saves:
//   { schema, table_name, selected_fields[], filter_group, sort_field, sort_order, limit, offset,
//     deduplicate, deduplicate_field, on_empty }
// filter_group is a nested AND/OR tree: { logic, conditions: (Condition | Group)[] },
// Condition = { field, operator, value, valueType }. Operators mirror ReadSchemaInspector.tsx and
// apps/web/src/lib/pipeline-engine.ts (the browser preview), so a run returns what the preview showed.

export type Row = Record<string, unknown>;
export type FilterCondition = { field?: string; operator?: string; value?: unknown; valueType?: string };
export type FilterGroup = { logic?: string; conditions?: Array<FilterCondition | FilterGroup> };

const DAY = 86_400_000;
const DATE_PRESETS = ['today', 'yesterday', 'last_7_days', 'last_30_days', 'last_90_days', 'this_month', 'last_month'];

const isGroup = (c: FilterCondition | FilterGroup): c is FilterGroup =>
  !!c && typeof c === 'object' && Array.isArray((c as FilterGroup).conditions);

function fieldValue(row: Row, field: string): unknown {
  let cur: unknown = row;
  for (const p of field.split('.')) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[p];
  }
  return cur;
}

const toTime = (v: unknown) => new Date(String(v ?? '')).getTime();
const empty = (v: unknown) => v === null || v === undefined || String(v) === '';

/** True when the group has at least one condition with a field (an empty filter keeps every row). */
export function hasConditions(group: FilterGroup | null | undefined): boolean {
  if (!group || !Array.isArray(group.conditions)) return false;
  return group.conditions.some((c) => (isGroup(c) ? hasConditions(c) : Boolean(c?.field)));
}

function matchCondition(row: Row, c: FilterCondition, now: number, resolve: (v: string) => string): boolean {
  if (!c.field) return true; // a blank row in the editor filters nothing
  const v = fieldValue(row, c.field);
  const op = c.operator || 'equals';
  // valueType 'field': compare with another column of the same row (Filter step, D-039).
  const raw = c.valueType === 'field'
    ? (empty(fieldValue(row, String(c.value ?? ''))) ? '' : String(fieldValue(row, String(c.value ?? ''))))
    : c.valueType && c.valueType !== 'static' ? resolve(String(c.value ?? '')) : String(c.value ?? '');
  const s = empty(v) ? '' : String(v);
  const n = Number(v);

  switch (op) {
    case 'is_empty': return empty(v);
    case 'is_not_empty': return !empty(v);
    case 'is_true': return v === true || s === 'true';
    case 'is_false': return v === false || s === 'false';
    case 'in_last':
    case 'in_next': {
      const [amt, unit] = raw.split(/\s+/);
      const k = unit === 'hours' ? 3_600_000 : unit === 'weeks' ? 7 * DAY : unit === 'months' ? 30 * DAY : DAY;
      const ms = (parseInt(amt || '30', 10) || 30) * k;
      const t = toTime(v);
      if (Number.isNaN(t)) return false;
      return op === 'in_last' ? t >= now - ms && t <= now : t >= now && t <= now + ms;
    }
  }

  // Date presets (Today, Last 7 days …), computed in UTC on the server.
  if (DATE_PRESETS.includes(raw)) {
    const t = toTime(v);
    if (Number.isNaN(t)) return false;
    const d = new Date(now);
    const sod = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    const som = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
    const solm = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1);
    switch (raw) {
      case 'today': return t >= sod && t < sod + DAY;
      case 'yesterday': return t >= sod - DAY && t < sod;
      case 'last_7_days': return t >= sod - 7 * DAY && t <= now;
      case 'last_30_days': return t >= sod - 30 * DAY && t <= now;
      case 'last_90_days': return t >= sod - 90 * DAY && t <= now;
      case 'this_month': return t >= som && t <= now;
      case 'last_month': return t >= solm && t < som;
    }
  }

  const list = () => raw.split(',').map((x) => x.trim()).filter((x) => x !== '');
  switch (op) {
    case 'equals': case 'eq': return s === raw;
    case 'not_equals': case 'ne': return s !== raw;
    case 'contains': return s.toLowerCase().includes(raw.toLowerCase());
    case 'not_contains': return !s.toLowerCase().includes(raw.toLowerCase());
    case 'starts_with': return s.toLowerCase().startsWith(raw.toLowerCase());
    case 'ends_with': return s.toLowerCase().endsWith(raw.toLowerCase());
    case 'in': return list().includes(s);
    case 'not_in': return !list().includes(s);
    case 'gt': return !empty(v) && n > Number(raw);
    case 'gte': return !empty(v) && n >= Number(raw);
    case 'lt': return !empty(v) && n < Number(raw);
    case 'lte': return !empty(v) && n <= Number(raw);
    case 'before': return toTime(v) < toTime(raw);
    case 'after': return toTime(v) > toTime(raw);
    case 'between': {
      const [lo, hi] = raw.split(',').map((x) => x.trim());
      if (empty(v)) return false;
      // Numbers compare as numbers; anything else (dates) as times, the upper day inclusive.
      if (!Number.isNaN(Number(lo)) && !Number.isNaN(Number(hi)) && lo !== '' && hi !== '' && !Number.isNaN(n)) {
        return n >= Number(lo) && n <= Number(hi);
      }
      const t = toTime(v);
      const a = lo ? toTime(lo) : -Infinity;
      const b = hi ? toTime(hi) + (/^\d{4}-\d{2}-\d{2}$/.test(hi) ? DAY - 1 : 0) : Infinity;
      return !Number.isNaN(t) && t >= a && t <= b;
    }
    default:
      throw new Error(`Filter operator "${op}" is not supported`);
  }
}

/** Does this row pass the Read Schema filter tree? */
export function matchesFilter(
  row: Row,
  group: FilterGroup | FilterCondition,
  now: number = Date.now(),
  resolve: (v: string) => string = (v) => v,
): boolean {
  if (!isGroup(group)) return matchCondition(row, group, now, resolve);
  const items = (group.conditions ?? []).filter((c) => (isGroup(c) ? hasConditions(c) : Boolean(c?.field)));
  if (!items.length) return true;
  return group.logic === 'or'
    ? items.some((c) => matchesFilter(row, c, now, resolve))
    : items.every((c) => matchesFilter(row, c, now, resolve));
}

/** A column name that is safe to pass to PostgREST order(). */
export const safeColumn = (c: unknown): string | null => {
  const s = String(c ?? '').trim();
  return /^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(s) ? s : null;
};

/** A schema key (slug / name / table) that is safe inside a PostgREST or() filter. */
export const safeSchemaKey = (k: unknown): string | null => {
  const s = String(k ?? '').trim();
  return /^[A-Za-z0-9_][A-Za-z0-9_ -]{0,99}$/.test(s) ? s : null;
};

/** Built-in schemas are 'active', custom ones 'published' once their table exists; drafts have no table. */
export const schemaReadable = (status: unknown): boolean => status === 'active' || status === 'published';

/** Keep only the selected fields (none selected = every field). */
export function pickFields(rows: Row[], fields: unknown): Row[] {
  const f = Array.isArray(fields) ? fields.map(String).filter(Boolean) : [];
  if (!f.length) return rows;
  return rows.map((r) => {
    const o: Row = {};
    for (const k of f) if (k in r) o[k] = r[k];
    // Keep the record id so later steps (and deliveries) can still identify the person.
    if ('id' in r && !('id' in o)) o.id = r.id;
    return o;
  });
}

/**
 * The Filter step's rules as a filter tree (D-039). New configs save filter_group; older ones saved
 * mode ('and' | 'or') with conditions [{field, operator, value}] and/or conditions_text ("field operator value" per line).
 */
export function filterStepGroup(config: Record<string, unknown>): FilterGroup {
  const g = config.filter_group as FilterGroup | undefined;
  if (g && Array.isArray(g.conditions)) return g;
  const logic = config.mode === 'or' ? 'or' : 'and';
  const conds: FilterCondition[] = [];
  if (Array.isArray(config.conditions)) {
    for (const c of config.conditions as Array<Record<string, unknown>>) {
      if (c && typeof c.field === 'string' && c.field) conds.push({ field: c.field, operator: String(c.operator ?? 'equals'), value: String(c.value ?? '') });
    }
  }
  for (const line of String(config.conditions_text ?? '').split('\n')) {
    const [field, operator, ...rest] = line.trim().split(/\s+/);
    if (field) conds.push({ field, operator: operator || 'equals', value: rest.join(' ') });
  }
  return { logic, conditions: conds };
}

/** Most paths one Filter step can have (each one is its own output). */
export const MAX_FILTER_PATHS = 8;
export type FilterPath = { id: string; label: string; group: FilterGroup };

/**
 * The Filter step's paths, in order (D-040). Path 1 keeps the original keys (filter_group, handle "match") so
 * existing links keep working; paths 2–8 live in config.paths as { id: "path_N", label, filter_group }.
 */
export function filterStepPaths(config: Record<string, unknown>): FilterPath[] {
  const first: FilterPath = { id: 'match', label: String(config.match_label ?? '').trim() || 'Match', group: filterStepGroup(config) };
  const seen = new Set<string>();
  const rest: FilterPath[] = [];
  for (const p of Array.isArray(config.paths) ? (config.paths as Array<Record<string, unknown>>) : []) {
    const id = String(p?.id ?? '');
    if (!/^path_[2-8]$/.test(id) || seen.has(id) || rest.length >= MAX_FILTER_PATHS - 1) continue;
    seen.add(id);
    const g = p.filter_group as FilterGroup | undefined;
    rest.push({ id, label: String(p.label ?? '').trim() || `Path ${id.slice(5)}`, group: g && Array.isArray(g.conditions) ? g : { logic: 'and', conditions: [] } });
  }
  return [first, ...rest];
}

/** The path a row takes: the first whose rules it meets (a path with no rules takes every row); null = No match. */
export function routeFilterRow(
  row: Row,
  paths: FilterPath[],
  now: number = Date.now(),
  resolve: (v: string) => string = (v) => v,
): string | null {
  for (const p of paths) if (!hasConditions(p.group) || matchesFilter(row, p.group, now, resolve)) return p.id;
  return null;
}
