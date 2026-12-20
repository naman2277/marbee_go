// Row steps that need no database (D-041): Select Fields, Format, Union, Intersection, Exclusion,
// Eligibility, Score and Batch. Import-free so Node tests load it. The web app keeps an identical
// copy in apps/web/src/lib/row-steps.ts for the builder preview; tests/row-steps.test.ts fails if
// they drift, so the preview and the server always give the same answer.

export type StepRow = Record<string, unknown>;

const text = (v: unknown) => (v === null || v === undefined ? '' : String(v));

/** Splits a settings box into entries: one per line, commas also separate. */
export function listSetting(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => text(x).trim()).filter(Boolean);
  return text(v).split(/[\n,]/).map((s) => s.trim()).filter(Boolean);
}

/* ---------------- Select Fields ---------------- */

/** Keeps only the listed columns, or with `exclude` removes them. No columns listed: rows unchanged. */
export function selectFields(rows: StepRow[], config: Record<string, unknown>): StepRow[] {
  const fields = listSetting(config.fields);
  if (!fields.length) return rows;
  if (config.exclude === true) {
    return rows.map((row) => {
      const out = { ...row };
      for (const f of fields) delete out[f];
      return out;
    });
  }
  return rows.map((row) => {
    const out: StepRow = {};
    for (const f of fields) if (Object.prototype.hasOwnProperty.call(row, f)) out[f] = row[f];
    return out;
  });
}

/* ---------------- Format ---------------- */

export const FORMAT_OPERATIONS = ['lowercase', 'uppercase', 'trim', 'titlecase', 'date_format', 'number_format', 'phone_format', 'slug'] as const;

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/** Date tokens YYYY MM DD HH mm ss (UTC). Empty pattern: YYYY-MM-DD. Not a date: value unchanged. */
export function formatDate(value: unknown, pattern: string): unknown {
  const s = text(value).trim();
  if (!s) return value;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return value;
  const p = pattern.trim() || 'YYYY-MM-DD';
  return p.replace(/YYYY|MM|DD|HH|mm|ss/g, (t) => {
    switch (t) {
      case 'YYYY': return String(d.getUTCFullYear());
      case 'MM': return pad(d.getUTCMonth() + 1);
      case 'DD': return pad(d.getUTCDate());
      case 'HH': return pad(d.getUTCHours());
      case 'mm': return pad(d.getUTCMinutes());
      default: return pad(d.getUTCSeconds());
    }
  });
}

/** Pattern like `0.00` sets decimals, a comma in it (`#,##0.00`) adds thousands separators. Not a number: unchanged. */
export function formatNumber(value: unknown, pattern: string): unknown {
  const s = text(value).trim();
  if (!s) return value;
  const n = Number(s);
  if (!Number.isFinite(n)) return value;
  const p = pattern.trim();
  const dot = p.indexOf('.');
  const decimals = dot >= 0 ? p.length - dot - 1 : p ? 0 : 2;
  const fixed = n.toFixed(decimals);
  if (!p.includes(',')) return fixed;
  const [int, frac] = fixed.split('.');
  const sign = int.startsWith('-') ? '-' : '';
  const grouped = int.replace('-', '').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return sign + grouped + (frac ? `.${frac}` : '');
}

/** E.164-style: digits only, with + when the value had one or carries a country code (more than 10 digits). */
export function formatPhone(value: unknown): unknown {
  const s = text(value).trim();
  if (!s) return value;
  const digits = s.replace(/\D/g, '');
  if (!digits) return value;
  return s.startsWith('+') || digits.length > 10 ? `+${digits}` : digits;
}

export function formatValue(value: unknown, operation: string, pattern = ''): unknown {
  if (value === null || value === undefined) return value;
  const s = text(value);
  switch (operation) {
    case 'lowercase': return s.toLowerCase();
    case 'uppercase': return s.toUpperCase();
    case 'trim': return s.trim();
    case 'titlecase': return s.toLowerCase().replace(/(^|[\s\-_'(])(\p{L})/gu, (_m, pre, c) => pre + c.toUpperCase());
    case 'slug': return s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    case 'date_format': return formatDate(value, pattern);
    case 'number_format': return formatNumber(value, pattern);
    case 'phone_format': return formatPhone(value);
    default: return value;
  }
}

/** Formats one column in place. Throws when the column or operation is missing, so a run never silently skips it. */
export function formatRows(rows: StepRow[], config: Record<string, unknown>): StepRow[] {
  const field = text(config.field).trim();
  const op = text(config.operation).trim() || 'lowercase';
  if (!field) throw new Error('Format: pick the column to format');
  if (!(FORMAT_OPERATIONS as readonly string[]).includes(op)) throw new Error(`Format: unknown operation "${op}"`);
  const pattern = text(config.format_string);
  return rows.map((row) => (Object.prototype.hasOwnProperty.call(row, field) ? { ...row, [field]: formatValue(row[field], op, pattern) } : row));
}

/* ---------------- Union / Intersection / Exclusion ---------------- */

/** Key columns for set steps: the configured ones, else customer_id, id or email (first one the rows have). */
export function setKeyFields(config: Record<string, unknown>, streams: StepRow[][]): string[] {
  const configured = listSetting(config.key_fields);
  if (configured.length) return configured;
  const sample = streams.flat().slice(0, 50);
  for (const k of ['customer_id', 'id', 'email']) if (sample.some((r) => text(r[k]) !== '')) return [k];
  throw new Error('Pick the key fields that identify the same person in each input');
}

const keyOf = (row: StepRow, keys: string[]) => keys.map((k) => text(row[k]).trim().toLowerCase()).join('\u0001');
const hasKey = (row: StepRow, keys: string[]) => keys.some((k) => text(row[k]).trim() !== '');

/** All rows of every input. With key fields and `remove_duplicates` on (default), the first row per key wins. */
export function unionStreams(streams: StepRow[][], config: Record<string, unknown>): { rows: StepRow[]; duplicates: number } {
  const all = streams.flat();
  const keys = listSetting(config.key_fields);
  if (config.remove_duplicates === false || !keys.length) return { rows: all, duplicates: 0 };
  const seen = new Set<string>();
  const rows: StepRow[] = [];
  for (const row of all) {
    if (!hasKey(row, keys)) { rows.push(row); continue; }
    const k = keyOf(row, keys);
    if (seen.has(k)) continue;
    seen.add(k);
    rows.push(row);
  }
  return { rows, duplicates: all.length - rows.length };
}

/** Rows of the first input whose key is in every other input. Needs 2+ inputs. */
export function intersectStreams(streams: StepRow[][], config: Record<string, unknown>): StepRow[] {
  if (streams.length < 2) throw new Error('Intersection needs at least 2 incoming links');
  const keys = setKeyFields(config, streams);
  const others = streams.slice(1).map((s) => new Set(s.filter((r) => hasKey(r, keys)).map((r) => keyOf(r, keys))));
  return streams[0].filter((r) => hasKey(r, keys) && others.every((set) => set.has(keyOf(r, keys))));
}

/* ---------------- Union / Intersection: input check ---------------- */

export type ValueKind = 'number' | 'boolean' | 'date' | 'text';
export type SetIssue = { level: 'error' | 'warn'; message: string };
/** What kind of value a cell holds (null for empty). Numeric text ("50") counts as a number; "$50" is text. */
export function valueKind(v: unknown): ValueKind | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? 'number' : null;
  if (typeof v === 'boolean') return 'boolean';
  const s = text(v).trim();
  if (!s) return null;
  if (/^-?\d+(\.\d+)?$/.test(s)) return 'number';
  if (/^(true|false)$/i.test(s)) return 'boolean';
  if (/^\d{4}-\d{2}-\d{2}([T ][\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(s)) return 'date';
  return 'text';
}
/** Columns of one input and the kinds of value seen in its first 200 rows. */
export function profileInput(rows: StepRow[]): Map<string, Set<ValueKind>> {
  const cols = new Map<string, Set<ValueKind>>();
  for (const row of rows.slice(0, 200)) {
    for (const [k, v] of Object.entries(row)) {
      if (k.startsWith('_')) continue;
      if (!cols.has(k)) cols.set(k, new Set());
      const kind = valueKind(v);
      if (kind) cols.get(k)!.add(kind);
    }
  }
  return cols;
}
const normName = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Checks the inputs of a Union / Intersection: the identity (key) column(s) in every input, matching column
 * names (firstName vs first_name), the same kind of value per column, and (strict) the same columns everywhere.
 * `labels`: a name per input for the messages. Empty inputs are not checked. Union without keys and none found
 * keeps all rows (a warning); Intersection needs keys.
 */
export function checkSetInputs(streams: StepRow[][], config: Record<string, unknown>, step: 'Union' | 'Intersection' | 'Exclusion', labels: string[] = []): { keys: string[]; issues: SetIssue[]; columns: string[] } {
  const issues: SetIssue[] = [];
  // Union and Intersection need the same structure in both inputs. Exclusion only needs the identity column(s)
  // in both (an exclusion set is often just a list of ids or emails); only those are compared.
  const strict = true;
  const onlyKeys = step === 'Exclusion';
  const name = (i: number) => labels[i] ? `"${labels[i]}"` : `input ${i + 1}`;
  let keys: string[] = [];
  try { keys = setKeyFields(config, streams); } catch (e) {
    if (step !== 'Union') throw e;
    issues.push({ level: 'warn', message: 'No identity column (customer_id, id or email) found: all rows are kept and duplicates are not removed. Pick the identity column in Configure.' });
  }
  const live = streams.map((rows, i) => ({ i, rows, prof: profileInput(rows) })).filter((s) => s.rows.length > 0);
  for (const s of live) {
    const missing = keys.filter((k) => !s.prof.has(k));
    if (missing.length) issues.push({ level: 'error', message: `${name(s.i)} has no ${missing.map((k) => `"${k}"`).join(', ')} column. Every input must carry the same identity column so the same person can be matched.` });
  }
  const columns: string[] = [];
  for (const s of live) for (const c of s.prof.keys()) if (!columns.includes(c)) columns.push(c);
  if (onlyKeys) {
    for (const c of keys) {
      const kinds = new Map<ValueKind, number[]>();
      for (const s of live) for (const k of s.prof.get(c) ?? []) kinds.set(k, [...(kinds.get(k) ?? []), s.i]);
      if (kinds.size > 1) issues.push({ level: 'error', message: `"${c}" holds different kinds of values (${[...kinds].map(([k, ins]) => `${k} in ${ins.map(name).join(', ')}`).join('; ')}), so people cannot be matched. Make them the same type before this step.` });
    }
    return { keys, issues, columns };
  }
  // Same field, different spelling.
  const byNorm = new Map<string, string[]>();
  for (const c of columns) byNorm.set(normName(c), [...(byNorm.get(normName(c)) ?? []), c]);
  for (const group of byNorm.values()) {
    if (group.length > 1) issues.push({ level: strict ? 'error' : 'warn', message: `${group.map((c) => `"${c}"`).join(' and ')} look like the same field with different names. Rename them to one name before this step, or later steps will see empty values.` });
  }
  // Same column, different kind of value.
  for (const c of columns) {
    const kinds = new Map<ValueKind, number[]>();
    for (const s of live) for (const k of s.prof.get(c) ?? []) kinds.set(k, [...(kinds.get(k) ?? []), s.i]);
    if (kinds.size > 1) {
      const parts = [...kinds].map(([k, ins]) => `${k} in ${ins.map(name).join(', ')}`).join('; ');
      issues.push({ level: strict ? 'error' : 'warn', message: `"${c}" holds different kinds of values (${parts}). Make them the same type so conditions on "${c}" work.` });
    }
  }
  // Strict: every input has every column.
  if (strict) {
    for (const s of live) {
      const missing = columns.filter((c) => !s.prof.has(c));
      if (missing.length) issues.push({ level: 'error', message: `${name(s.i)} is missing ${missing.slice(0, 8).map((c) => `"${c}"`).join(', ')}${missing.length > 8 ? ` and ${missing.length - 8} more` : ''}. ${step} needs the same columns in both inputs.` });
    }
  }
  return { keys, issues, columns };
}
/** Every row gets every column; a column an input does not have is empty (null). */
export function alignColumns(rows: StepRow[], columns: string[]): StepRow[] {
  return rows.map((r) => {
    const out: StepRow = {};
    for (const c of columns) out[c] = c in r ? r[c] : null;
    for (const [k, v] of Object.entries(r)) if (!(k in out)) out[k] = v;
    return out;
  });
}
/** Intersection rows (from the first input) take the values they lack from the matching rows of the other inputs. */
export function fillFromOthers(rows: StepRow[], streams: StepRow[][], keys: string[]): StepRow[] {
  if (!keys.length) return rows;
  const others = streams.slice(1).map((s) => new Map(s.filter((r) => hasKey(r, keys)).map((r) => [keyOf(r, keys), r] as const)));
  return rows.map((r) => {
    const out = { ...r };
    for (const m of others) {
      const o = m.get(keyOf(r, keys));
      if (!o) continue;
      for (const [k, v] of Object.entries(o)) if ((out[k] === undefined || out[k] === null || out[k] === '') && v !== undefined) out[k] = v;
    }
    return out;
  });
}

/** Rows of the first input whose key is in none of the other inputs; the others go to `excluded`. Needs 2+ inputs. */
export function excludeStreams(streams: StepRow[][], config: Record<string, unknown>): { kept: StepRow[]; excluded: StepRow[] } {
  if (streams.length < 2) throw new Error('Exclusion needs 2 incoming links: the primary set and the exclusion set');
  const keys = setKeyFields(config, streams);
  const remove = new Set<string>();
  for (const s of streams.slice(1)) for (const r of s) if (hasKey(r, keys)) remove.add(keyOf(r, keys));
  const kept: StepRow[] = [];
  const excluded: StepRow[] = [];
  for (const r of streams[0]) (hasKey(r, keys) && remove.has(keyOf(r, keys)) ? excluded : kept).push(r);
  return { kept, excluded };
}

/* ---------------- Eligibility ---------------- */

export type EligibilityRule = { field: string; operator: string; value: string };

const OP_ALIASES: Record<string, string> = {
  '==': 'equals', '=': 'equals', eq: 'equals', '!=': 'not_equals', ne: 'not_equals',
  '>': 'gt', '<': 'lt', '>=': 'gte', '<=': 'lte', is_not_empty: 'not_empty',
};
const RULE_OPS = ['equals', 'not_equals', 'contains', 'not_contains', 'gt', 'lt', 'gte', 'lte', 'in', 'not_in', 'is_empty', 'not_empty'];
const RULE_RE = /^([A-Za-z_][\w.]*)\s+(not_in|in|equals|not_equals|eq|ne|gte|lte|gt|lt|contains|not_contains|is_empty|is_not_empty|not_empty|>=|<=|==|!=|=|>|<)(?:\s+(.*))?$/i;

/** One rule per line, e.g. `loyalty_tier in [Gold, Platinum]`, `age >= 18`, `email is_not_empty`. Bad lines throw. */
export function parseEligibilityRules(v: unknown): EligibilityRule[] {
  const out: EligibilityRule[] = [];
  for (const raw of text(v).split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(RULE_RE);
    if (!m) throw new Error(`Eligibility: can't read rule "${line}". Write it as: field operator value`);
    const op0 = m[2].toLowerCase();
    const operator = OP_ALIASES[op0] ?? op0;
    if (!RULE_OPS.includes(operator)) throw new Error(`Eligibility: unknown operator "${m[2]}"`);
    out.push({ field: m[1], operator, value: (m[3] ?? '').trim().replace(/^\[|\]$/g, '').trim() });
  }
  return out;
}

export function ruleMatches(row: StepRow, rule: EligibilityRule): boolean {
  const raw = row[rule.field];
  const s = text(raw).trim();
  const v = rule.value.replace(/^["']|["']$/g, '');
  const list = () => v.split(',').map((x) => x.trim().replace(/^["']|["']$/g, '').toLowerCase());
  const num = (x: string) => (x === '' ? NaN : Number(x));
  switch (rule.operator) {
    case 'equals': return s.toLowerCase() === v.toLowerCase();
    case 'not_equals': return s.toLowerCase() !== v.toLowerCase();
    case 'contains': return s.toLowerCase().includes(v.toLowerCase());
    case 'not_contains': return !s.toLowerCase().includes(v.toLowerCase());
    case 'gt': return num(s) > num(v);
    case 'lt': return num(s) < num(v);
    case 'gte': return num(s) >= num(v);
    case 'lte': return num(s) <= num(v);
    case 'in': return list().includes(s.toLowerCase());
    case 'not_in': return !list().includes(s.toLowerCase());
    case 'is_empty': return s === '';
    case 'not_empty': return s !== '';
    default: return false;
  }
}

/** Every rule must pass. No rules: everyone is eligible. */
export function splitEligible(rows: StepRow[], config: Record<string, unknown>): { eligible: StepRow[]; ineligible: StepRow[]; rules: number } {
  const rules = parseEligibilityRules(config.rules);
  const eligible: StepRow[] = [];
  const ineligible: StepRow[] = [];
  for (const row of rows) {
    const failed = rules.find((r) => !ruleMatches(row, r));
    if (failed) ineligible.push({ ...row, _ineligible_reason: `${failed.field} ${failed.operator}${failed.value ? ` ${failed.value}` : ''}` });
    else eligible.push(row);
  }
  return { eligible, ineligible, rules: rules.length };
}

/* ---------------- Score ---------------- */

export type ScoreWeight = { field: string; weight: number };

/** `field: weight` per line. Bad lines throw. */
export function parseScoreWeights(v: unknown): ScoreWeight[] {
  const out: ScoreWeight[] = [];
  for (const raw of text(v).split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/^([A-Za-z_][\w.]*)\s*[:=]\s*(-?\d+(?:\.\d+)?)$/);
    if (!m) throw new Error(`Score: can't read weight "${line}". Write it as: field: 0.3`);
    out.push({ field: m[1], weight: Number(m[2]) });
  }
  return out;
}

const clamp100 = (n: number) => Math.min(Math.max(Number.isFinite(n) ? n : 0, 0), 100);
const round2 = (n: number) => Math.round(n * 100) / 100;
const numOf = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

/** Weighted sum of columns (each capped 0–100), result capped 0–100. Without weights the model uses known columns; missing ones count 0. */
export function scoreRow(row: StepRow, model: string, weights: ScoreWeight[]): number {
  if (weights.length) return round2(clamp100(weights.reduce((sum, w) => sum + clamp100(numOf(row[w.field])) * w.weight, 0)));
  const engagement = clamp100(numOf(row.engagement_score));
  const ltv = clamp100(numOf(row.lifetime_value) / 50);
  const activity = numOf(row.campaign_count);
  switch (model) {
    case 'propensity': return round2(engagement * 0.4 + ltv * 0.4 + clamp100(activity * 2) * 0.2);
    case 'churn': return round2(100 - engagement);
    case 'lead': return round2(engagement * 0.5 + clamp100(activity * 5) * 0.5);
    default: return round2(engagement);
  }
}

export function scoreRows(rows: StepRow[], config: Record<string, unknown>): StepRow[] {
  const field = text(config.output_field).trim() || 'score';
  const model = text(config.model).trim() || 'engagement';
  const weights = parseScoreWeights(config.field_weights);
  return rows.map((row) => ({ ...row, [field]: scoreRow(row, model, weights) }));
}

/* ---------------- Batch ---------------- */

/** Numbers rows into batches (`_batch_number`, from 1) so later steps can act per batch. */
export function batchRows(rows: StepRow[], config: Record<string, unknown>): { rows: StepRow[]; batches: number; size: number } {
  const n = Math.floor(Number(config.batch_size));
  const size = Number.isFinite(n) && n >= 1 ? n : 1000;
  return {
    rows: rows.map((r, i) => ({ ...r, _batch_number: Math.floor(i / size) + 1 })),
    batches: Math.ceil(rows.length / size),
    size,
  };
}

/* ---------------- Suppression ---------------- */

/** Channel setting → exclusion-list channel values that apply (null = every exclusion applies). */
export function suppressionChannels(channel: unknown): string[] | null {
  const c = text(channel).trim() || 'all';
  if (c === 'all') return null;
  return c === 'push' || c === 'web_push' ? ['web_push', 'push'] : [c];
}

/** The person a row is about: its customer_id column when it has one, else id. Lower-case. */
export function rowCustomerId(row: StepRow): string {
  const v = Object.prototype.hasOwnProperty.call(row, 'customer_id') ? row.customer_id : row.id;
  return text(v).trim().toLowerCase();
}

/**
 * Splits rows using facts the caller looked up: `excluded` (customer id → exclusion reason, already
 * filtered to active, matching-channel entries) and `consented` (ids with marketing consent).
 * With `require_consent` on, a row with no customer profile is suppressed: its consent can't be checked.
 */
export function suppressRows(
  rows: StepRow[],
  config: Record<string, unknown>,
  facts: { excluded: Map<string, string>; consented: Set<string> },
): { pass: StepRow[]; suppressed: StepRow[]; byReason: Record<string, number> } {
  const requireConsent = config.require_consent === true;
  const pass: StepRow[] = [];
  const suppressed: StepRow[] = [];
  const byReason: Record<string, number> = {};
  for (const row of rows) {
    const id = rowCustomerId(row);
    let reason = '';
    if (id && facts.excluded.has(id)) reason = `On exclusion list: ${facts.excluded.get(id) || 'no reason given'}`;
    else if (requireConsent && !id) reason = 'No customer profile to check consent';
    else if (requireConsent && !facts.consented.has(id)) reason = 'No marketing consent';
    if (reason) {
      const key = reason.startsWith('On exclusion list') ? 'On exclusion list' : reason;
      byReason[key] = (byReason[key] ?? 0) + 1;
      suppressed.push({ ...row, _suppression_reason: reason });
    } else pass.push(row);
  }
  return { pass, suppressed, byReason };
}

/** The few query-builder calls the lookup needs; both the worker's and the web app's Supabase client fit. */
type LookupQuery = PromiseLike<{ data: unknown[] | null; error: { message: string } | null }> & {
  select(columns: string): LookupQuery;
  eq(column: string, value: unknown): LookupQuery;
  in(column: string, values: unknown[]): LookupQuery;
  limit(n: number): LookupQuery;
};
export type LookupClient = { from(table: string): LookupQuery };

const CUSTOMER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Reads what Suppression needs for these rows: active exclusions (exclusions table, same rule the
 * delivery's suppress step uses: started, not ended, channel empty or matching) and, when consent is
 * required, which customers gave marketing consent (customers.global_consent).
 */
export async function loadSuppressionFacts(
  client: LookupClient,
  scope: { tenantId: string; environment: string },
  rows: StepRow[],
  config: Record<string, unknown>,
  today = new Date().toISOString().slice(0, 10),
): Promise<{ excluded: Map<string, string>; consented: Set<string> }> {
  const ids = Array.from(new Set(rows.map(rowCustomerId).filter((id) => CUSTOMER_UUID.test(id))));
  const channels = suppressionChannels(config.channel);
  const excluded = new Map<string, string>();
  const consented = new Set<string>();
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    const { data, error } = await client.from('exclusions')
      .select('customer_id,channel,reason,start_date,end_date')
      .eq('tenant_id', scope.tenantId)
      .in('customer_id', chunk)
      .limit(10_000);
    if (error) throw new Error(`Suppression could not read the exclusion list: ${error.message}`);
    for (const e of (data ?? []) as StepRow[]) {
      const start = text(e.start_date).slice(0, 10);
      const end = text(e.end_date).slice(0, 10);
      const ch = text(e.channel).trim();
      if (start && start > today) continue;
      if (end && end < today) continue;
      if (channels && ch && !channels.includes(ch)) continue;
      const id = text(e.customer_id).toLowerCase();
      if (!excluded.has(id)) excluded.set(id, text(e.reason).trim());
    }
    if (config.require_consent === true) {
      const res = await client.from('customers')
        .select('id')
        .eq('tenant_id', scope.tenantId)
        .eq('environment', scope.environment)
        .eq('global_consent', true)
        .in('id', chunk)
        .limit(chunk.length);
      if (res.error) throw new Error(`Suppression could not read consent: ${res.error.message}`);
      for (const c of (res.data ?? []) as StepRow[]) consented.add(text(c.id).toLowerCase());
    }
  }
  return { excluded, consented };
}

/* ---------------- Deduplicate ---------------- */

/** Same text for the same row regardless of column order (keyless dedupe / distinct). */
export function wholeRowKey(row: StepRow): string {
  return JSON.stringify(Object.keys(row).sort().map((k) => [k, row[k]]));
}

/**
 * Keeps the first (or last) row per key plus up to `max_duplicates` extra copies (-1 = keep all, tagged
 * `_duplicate_number`). No keys: whole-row duplicates. Removed rows are returned for the Duplicates output.
 */
export function dedupeRows(rows: StepRow[], config: Record<string, unknown>): { kept: StepRow[]; removed: StepRow[]; keys: string[] } {
  const keys = listSetting(config.keys);
  const keepLast = text(config.keep) === 'last';
  const maxRaw = Math.trunc(Number(config.max_duplicates ?? 0));
  const maxDupes = Number.isFinite(maxRaw) ? maxRaw : 0;
  const ordered = keepLast ? [...rows].reverse() : rows;
  const seen = new Map<string, number>();
  const kept: StepRow[] = [];
  const removed: StepRow[] = [];
  for (const row of ordered) {
    const k = keys.length ? keys.map((f) => text(row[f]).trim().toLowerCase()).join('\u0001') : wholeRowKey(row);
    const count = seen.get(k) ?? 0;
    seen.set(k, count + 1);
    if (count === 0) kept.push(row);
    else if (maxDupes === -1 || count <= maxDupes) kept.push({ ...row, _duplicate_number: count });
    else removed.push(row);
  }
  if (keepLast) { kept.reverse(); removed.reverse(); }
  return { kept, removed, keys };
}

/* ---------------- Aggregate ---------------- */

export type AggregateMetric = { fn: string; field: string; alias: string };
const AGG_FNS = ['count', 'count_distinct', 'sum', 'avg', 'min', 'max'];

/** `fn field alias` per line (e.g. `sum order_value revenue`). Also reads the older `metrics` list. Default: count → total. */
export function parseMetrics(config: Record<string, unknown>): AggregateMetric[] {
  const out: AggregateMetric[] = [];
  const raw = text(config.metrics_text).trim();
  if (raw) {
    for (const line of raw.split('\n')) {
      const parts = line.trim().split(/\s+/).filter(Boolean);
      if (!parts.length) continue;
      const fn = parts[0].toLowerCase();
      if (!AGG_FNS.includes(fn)) throw new Error(`Aggregate: unknown function "${parts[0]}". Use ${AGG_FNS.join(', ')}`);
      const field = parts[1] === '*' ? '' : parts[1] ?? '';
      if (fn !== 'count' && !field) throw new Error(`Aggregate: "${line.trim()}" needs a column, e.g. ${fn} order_value`);
      out.push({ fn, field, alias: parts[2] ?? (field ? `${fn}_${field}` : fn) });
    }
  } else if (Array.isArray(config.metrics)) {
    for (const m of config.metrics as Array<Record<string, unknown>>) {
      const fn = text(m?.fn).toLowerCase() || 'count';
      if (!AGG_FNS.includes(fn)) continue;
      const field = text(m?.field);
      out.push({ fn, field, alias: text(m?.alias) || (field ? `${fn}_${field}` : fn) });
    }
  }
  return out.length ? out : [{ fn: 'count', field: '', alias: 'total' }];
}

/** One row per group (no group-by: one total row). Numbers that don't parse are ignored; empty groups give null. */
export function aggregateRows(rows: StepRow[], config: Record<string, unknown>): StepRow[] {
  const groupBy = listSetting(config.group_by);
  const metrics = parseMetrics(config);
  const groups = new Map<string, StepRow[]>();
  for (const row of rows) {
    const k = JSON.stringify(groupBy.map((f) => row[f] ?? null));
    const g = groups.get(k);
    if (g) g.push(row); else groups.set(k, [row]);
  }
  if (!groupBy.length && !groups.size) groups.set('[]', []);
  const out: StepRow[] = [];
  for (const [k, members] of groups) {
    const rec: StepRow = {};
    const vals = JSON.parse(k) as unknown[];
    groupBy.forEach((f, i) => { rec[f] = vals[i]; });
    for (const m of metrics) {
      if (m.fn === 'count') { rec[m.alias] = m.field ? members.filter((r) => text(r[m.field]) !== '').length : members.length; continue; }
      if (m.fn === 'count_distinct') { rec[m.alias] = new Set(members.map((r) => text(r[m.field])).filter((v) => v !== '')).size; continue; }
      const nums = members.map((r) => r[m.field]).filter((v) => v !== null && v !== undefined && text(v).trim() !== '').map(Number).filter(Number.isFinite);
      if (!nums.length) { rec[m.alias] = m.fn === 'sum' ? 0 : null; continue; }
      const sum = nums.reduce((a, b) => a + b, 0);
      rec[m.alias] = m.fn === 'sum' ? round2(sum)
        : m.fn === 'avg' ? round2(sum / nums.length)
        : m.fn === 'min' ? Math.min(...nums)
        : Math.max(...nums);
    }
    out.push(rec);
  }
  return out;
}

/* ---------------- Split Stream ---------------- */

export type SplitStream = { id: string; label: string };
export const MAX_SPLIT_STREAMS = 6;
/**
 * Copy mode: every inbound row goes to each named stream (2-6, ids stream_1..stream_6, names up to 40 characters).
 * Returns null for an older step that splits on a column into Match / Other (it has a field and no streams).
 */
export function splitStreamOutputs(config: Record<string, unknown>): SplitStream[] | null {
  const raw = config.streams;
  if (!Array.isArray(raw) && text(config.field).trim()) return null;
  const out: SplitStream[] = [];
  const seen = new Set<string>();
  for (const s of (Array.isArray(raw) ? raw : []) as Record<string, unknown>[]) {
    const id = text(s?.id).trim();
    if (!/^stream_[1-6]$/.test(id) || seen.has(id) || out.length >= MAX_SPLIT_STREAMS) continue;
    seen.add(id);
    out.push({ id, label: text(s?.name).trim().slice(0, 40) || `Stream ${id.slice(7)}` });
  }
  for (let i = 1; out.length < 2; i++) {
    const id = `stream_${i}`;
    if (!seen.has(id)) { seen.add(id); out.push({ id, label: `Stream ${i}` }); }
  }
  return out;
}

/** Match / Other. Operators: equals, contains, in (comma list) — case-insensitive — and regex (as written). */
export function splitRows(rows: StepRow[], config: Record<string, unknown>): { match: StepRow[]; other: StepRow[] } {
  const field = text(config.field).trim();
  if (!field) throw new Error('Split Stream: pick the column to split on');
  const op = text(config.operator).trim() || 'equals';
  const value = text(config.value);
  let test: (s: string) => boolean;
  switch (op) {
    case 'equals': test = (s) => s.toLowerCase() === value.trim().toLowerCase(); break;
    case 'contains': test = (s) => s.toLowerCase().includes(value.trim().toLowerCase()); break;
    case 'in': {
      const set = new Set(value.split(',').map((v) => v.trim().toLowerCase()).filter(Boolean));
      test = (s) => set.has(s.toLowerCase());
      break;
    }
    case 'regex': {
      let re: RegExp;
      try { re = new RegExp(value); } catch { throw new Error(`Split Stream: "${value}" is not a valid pattern`); }
      test = (s) => re.test(s);
      break;
    }
    default: throw new Error(`Split Stream: unknown operator "${op}"`);
  }
  const match: StepRow[] = [];
  const other: StepRow[] = [];
  for (const row of rows) (test(text(row[field]).trim()) ? match : other).push(row);
  return { match, other };
}

/* ---------------- Merge Streams ---------------- */

/** Merge Streams takes 2-6 incoming links and puts them out as one stream. */
export const MAX_MERGE_INPUTS = 6;

/**
 * append: all rows, input after input. interleave: one row from each input in turn. union: distinct rows.
 * Dedupe keys (any mode): first row per key wins. union without keys: whole-row distinct.
 */
export function mergeStreams(streams: StepRow[][], config: Record<string, unknown>): { rows: StepRow[]; removed: number } {
  const mode = text(config.mode).trim() || 'append';
  if (!['append', 'union', 'interleave'].includes(mode)) throw new Error(`Merge Streams: unknown mode "${mode}"`);
  if (streams.length > MAX_MERGE_INPUTS) throw new Error(`Merge Streams takes up to ${MAX_MERGE_INPUTS} incoming links (it has ${streams.length})`);
  let all: StepRow[];
  if (mode === 'interleave') {
    all = [];
    const longest = Math.max(0, ...streams.map((s) => s.length));
    for (let i = 0; i < longest; i++) for (const s of streams) if (i < s.length) all.push(s[i]);
  } else all = streams.flat();
  const keys = listSetting(config.dedupe_keys);
  if (!keys.length && mode !== 'union') return { rows: all, removed: 0 };
  const seen = new Set<string>();
  const rows = all.filter((row) => {
    const k = keys.length ? keys.map((f) => text(row[f]).trim().toLowerCase()).join('\u0001') : wholeRowKey(row);
    if (keys.length && keys.every((f) => text(row[f]).trim() === '')) return true; // no key: can't be a duplicate
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return { rows, removed: all.length - rows.length };
}

/* ---------------- HTTP Request: address check ---------------- */

/**
 * Only public http(s) addresses: never localhost, private / link-local / carrier-grade NAT ranges, cloud
 * metadata, or internal host names. Returns the reason it's refused, or '' when allowed.
 * (Names that resolve to private addresses are not caught here; redirects are refused by the caller.)
 */
export function refusedUrlReason(raw: string): string {
  let u: URL;
  try { u = new URL(raw); } catch { return 'is not a valid address'; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return 'must start with https:// or http://';
  if (u.username || u.password) return 'must not contain a user name or password; put credentials in Headers';
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host.includes('.') && !host.includes(':')) return 'must be a public address';
  if (host === 'localhost' || /\.(localhost|local|internal|lan|home|corp)$/.test(host)) return 'must be a public address';
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224) return 'must be a public address';
  }
  if (host.includes(':') && (host === '::1' || host === '::' || /^f[cd]/.test(host) || /^fe[89ab]/.test(host) || host.startsWith('::ffff:'))) {
    return 'must be a public address';
  }
  return '';
}

/* ---------------- Join ---------------- */

export const JOIN_TYPES = ['inner', 'left', 'right', 'full'] as const;
export type JoinType = (typeof JOIN_TYPES)[number];
export type JoinPair = { left: string; right: string };
export const MAX_JOIN_PAIRS = 4;

/** Match columns: `join_keys` "left=right, left2=right2" (or one name for the same column on both sides); older
 *  steps have left_key / right_key. */
export function joinPairs(config: Record<string, unknown>): JoinPair[] {
  const pairs: JoinPair[] = [];
  for (const part of listSetting(config.join_keys)) {
    const [l, r] = part.split('=').map((s) => s.trim());
    if (l) pairs.push({ left: l, right: r || l });
  }
  if (!pairs.length && (text(config.left_key) || text(config.right_key))) {
    pairs.push({ left: text(config.left_key) || 'id', right: text(config.right_key) || text(config.left_key) || 'id' });
  }
  return pairs.slice(0, MAX_JOIN_PAIRS);
}
export function joinKeysSetting(pairs: JoinPair[]): string {
  return pairs.filter((p) => p.left.trim()).map((p) => (p.right.trim() && p.right.trim() !== p.left.trim() ? `${p.left.trim()}=${p.right.trim()}` : p.left.trim())).join(', ');
}

/** Values match ignoring case and surrounding spaces; a row with an empty match value never matches. */
function joinKey(row: StepRow, cols: string[]): string | null {
  const parts: string[] = [];
  for (const c of cols) {
    const v = text(row[c]).trim().toLowerCase();
    if (!v) return null;
    parts.push(v);
  }
  return parts.join('\u0001');
}

export type JoinResult = { rows: StepRow[]; matched: number; leftOnly: number; rightOnly: number; columns: string[] };

/**
 * Join two row sets on one or more column pairs.
 * inner: only matches · left: every left row · right: every right row · full: every row of both.
 * Right columns: `right_fields` (empty = all). Name clash: `on_clash` prefix (default, `right_prefix`, "right_") |
 * left (keep the left value) | right (take the right value). The right match column is dropped when it has the
 * same name as the left one; right-only rows get the match value in the left column too.
 */
export function joinRows(left: StepRow[], right: StepRow[], config: Record<string, unknown>, maxRows = 500_000): JoinResult {
  const pairs = joinPairs(config);
  if (!pairs.length) throw new Error('Join: pick the column(s) to match on');
  const type = (JOIN_TYPES as readonly string[]).includes(text(config.join_type)) ? (text(config.join_type) as JoinType) : 'left';
  const clash = text(config.on_clash) || 'prefix';
  const prefix = text(config.right_prefix).trim() || 'right_';
  const wanted = listSetting(config.right_fields);
  const lCols = pairs.map((p) => p.left);
  const rCols = pairs.map((p) => p.right);
  const sameName = new Set(pairs.filter((p) => p.left === p.right).map((p) => p.right));

  const leftNames = new Set<string>();
  for (const r of left.slice(0, 200)) for (const k of Object.keys(r)) leftNames.add(k);
  const rightNames: string[] = [];
  for (const r of right.slice(0, 200)) for (const k of Object.keys(r)) if (!rightNames.includes(k)) rightNames.push(k);
  // A match column one side does not have would silently join nothing: stop and say which.
  const missL = left.length ? lCols.filter((c) => !leftNames.has(c)) : [];
  const missR = right.length ? rCols.filter((c) => !rightNames.includes(c)) : [];
  if (missL.length || missR.length) {
    const parts = [...(missL.length ? [`the left side has no ${missL.map((c) => `"${c}"`).join(', ')}`] : []), ...(missR.length ? [`the right side has no ${missR.map((c) => `"${c}"`).join(', ')}`] : [])];
    throw new Error(`Join: ${parts.join(' and ')} column. Pick match columns that exist on each side.`);
  }
  // Right column -> output name (null = left out).
  const outName = new Map<string, string | null>();
  for (const c of rightNames) {
    if (sameName.has(c)) { outName.set(c, null); continue; }
    if (wanted.length && !wanted.includes(c)) { outName.set(c, null); continue; }
    if (leftNames.has(c)) outName.set(c, clash === 'left' ? null : clash === 'right' ? c : `${prefix}${c}`);
    else outName.set(c, c);
  }
  const mapRight = (r: StepRow, base: StepRow): StepRow => {
    const o: StepRow = { ...base };
    for (const [k, v] of Object.entries(r)) {
      const n = outName.has(k) ? outName.get(k) : (leftNames.has(k) ? (clash === 'left' ? null : clash === 'right' ? k : `${prefix}${k}`) : k);
      if (n) o[n] = v;
    }
    return o;
  };

  const index = new Map<string, number[]>();
  right.forEach((r, i) => { const k = joinKey(r, rCols); if (k !== null) (index.get(k) ?? index.set(k, []).get(k)!).push(i); });
  const usedRight = new Set<number>();
  const rows: StepRow[] = [];
  let matched = 0, leftOnly = 0, rightOnly = 0;
  const push = (r: StepRow) => { if (rows.length >= maxRows) throw new Error(`Join would make more than ${maxRows.toLocaleString('en-IN')} rows: the match columns repeat too often on both sides. Match on more columns.`); rows.push(r); };
  for (const l of left) {
    const k = joinKey(l, lCols);
    const hits = k === null ? [] : index.get(k) ?? [];
    if (hits.length) {
      matched++;
      for (const i of hits) { usedRight.add(i); push(mapRight(right[i], l)); }
    } else if (type === 'left' || type === 'full') { leftOnly++; push({ ...l }); }
  }
  if (type === 'right' || type === 'full') {
    right.forEach((r, i) => {
      if (usedRight.has(i)) return;
      rightOnly++;
      const base: StepRow = {};
      pairs.forEach((p) => { base[p.left] = r[p.right]; });
      push(mapRight(r, base));
    });
  }
  const columns: string[] = [];
  for (const r of rows.slice(0, 200)) for (const c of Object.keys(r)) if (!columns.includes(c)) columns.push(c);
  return { rows, matched, leftOnly, rightOnly, columns };
}

/* ---------------- Refine Records: contact history (customer_delivery_log) ---------------- */

export const CONTACT_UNITS = ['minutes', 'hours', 'days', 'weeks', 'months', 'years'] as const;
export type ContactUnit = (typeof CONTACT_UNITS)[number];
export const CONTACT_CONDITIONS = ['at_least', 'at_most', 'none'] as const;
export type ContactCondition = (typeof CONTACT_CONDITIONS)[number];
/** Which message states count: sent (queued..clicked), delivered or later, engaged (opened / clicked), failed, any. */
export const CONTACT_STATUS_GROUPS: Record<string, string[] | null> = {
  sent: ['queued', 'sent', 'delivered', 'opened', 'clicked'],
  delivered: ['delivered', 'opened', 'clicked'],
  engaged: ['opened', 'clicked'],
  clicked: ['clicked'],
  failed: ['failed', 'bounced'],
  any: null,
};
export const CONTACT_CHANNELS = ['email', 'sms', 'whatsapp', 'web_push', 'push', 'rcs', 'in_app'] as const;
export const MAX_CONTACT_RULES = 5;
const UNIT_MS: Record<ContactUnit, number> = {
  minutes: 60_000, hours: 3_600_000, days: 86_400_000, weeks: 7 * 86_400_000, months: 30 * 86_400_000, years: 365 * 86_400_000,
};
const MAX_WINDOW_MS = 5 * 365 * 86_400_000;
const SAFE_COLUMN = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
const CONTACT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ContactRule = {
  condition: ContactCondition;
  count: number;
  within: number;
  unit: ContactUnit;
  channels: string[];
  campaign_ids: string[];
  delivery_ids: string[];
  status: string;
  save_as: string;
};

/** Is the contact check on (Refine Records with at least one rule)? */
export function contactCheckOn(config: Record<string, unknown>): boolean {
  return config.contact_check === true && Array.isArray(config.contact_rules) && config.contact_rules.length > 0;
}

/** The step's rules, cleaned. Throws a readable message for a rule that cannot run. */
export function contactRules(config: Record<string, unknown>): ContactRule[] {
  const raw = Array.isArray(config.contact_rules) ? config.contact_rules : [];
  if (raw.length > MAX_CONTACT_RULES) throw new Error(`Refine Records: at most ${MAX_CONTACT_RULES} contact rules`);
  return raw.map((r, i) => {
    const o = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
    const n = `Contact rule ${i + 1}`;
    const condition = (CONTACT_CONDITIONS as readonly string[]).includes(text(o.condition)) ? (text(o.condition) as ContactCondition) : 'at_least';
    const count = Math.floor(Number(o.count ?? 1));
    if (condition !== 'none' && (!Number.isFinite(count) || count < (condition === 'at_least' ? 1 : 0) || count > 10_000)) throw new Error(`${n}: the number of messages must be ${condition === 'at_least' ? '1' : '0'}-10,000`);
    const within = Math.floor(Number(o.within ?? 7));
    const unit = (CONTACT_UNITS as readonly string[]).includes(text(o.unit)) ? (text(o.unit) as ContactUnit) : 'days';
    if (!Number.isFinite(within) || within < 1) throw new Error(`${n}: the time window must be at least 1 ${unit.replace(/s$/, '')}`);
    if (within * UNIT_MS[unit] > MAX_WINDOW_MS) throw new Error(`${n}: the time window can be at most 5 years`);
    const list = (v: unknown) => (Array.isArray(v) ? v : listSetting(v)).map((x) => text(x).trim()).filter(Boolean);
    const channels = list(o.channels).map((c) => c.toLowerCase());
    const bad = channels.find((c) => !/^[a-z_]{2,20}$/.test(c));
    if (bad) throw new Error(`${n}: "${bad}" is not a channel`);
    const campaign_ids = list(o.campaign_ids);
    const delivery_ids = list(o.delivery_ids);
    const badId = [...campaign_ids, ...delivery_ids].find((x) => !CONTACT_ID_RE.test(x));
    if (badId) throw new Error(`${n}: "${badId}" is not a campaign or delivery id`);
    const status = text(o.status) in CONTACT_STATUS_GROUPS ? text(o.status) : 'sent';
    const save_as = text(o.save_as).trim();
    if (save_as && !SAFE_COLUMN.test(save_as)) throw new Error(`${n}: "${save_as}" is not a valid column name (letters, numbers, _)`);
    return { condition, count: condition === 'none' ? 0 : count, within, unit, channels, campaign_ids, delivery_ids, status, save_as };
  });
}

export function contactWindowMs(rule: Pick<ContactRule, 'within' | 'unit'>): number {
  return rule.within * UNIT_MS[rule.unit];
}

/** Does a person with `count` matching messages pass the rule? */
export function contactRulePasses(rule: ContactRule, count: number): boolean {
  if (rule.condition === 'none') return count === 0;
  if (rule.condition === 'at_most') return count <= rule.count;
  return count >= rule.count;
}

/** All rules (combine 'all') or any rule ('any'). counts[i] = the person's count for rule i. */
export function contactPasses(rules: ContactRule[], counts: number[], combine: string): boolean {
  const res = rules.map((r, i) => contactRulePasses(r, counts[i] ?? 0));
  return combine === 'any' ? res.some(Boolean) : res.every(Boolean);
}

const CHANNEL_NAMES: Record<string, string> = { email: 'email', sms: 'SMS', whatsapp: 'WhatsApp', web_push: 'web push', push: 'app push', rcs: 'RCS', in_app: 'in-app' };
/** "Received at least 2 email or SMS messages from Diwali Sale in the last 7 days" */
export function describeContactRule(rule: ContactRule, names: Record<string, string> = {}): string {
  const ch = rule.channels.length ? `${rule.channels.map((c) => CHANNEL_NAMES[c] ?? c).join(' or ')} ` : '';
  const st = rule.status === 'delivered' ? 'delivered ' : rule.status === 'engaged' ? 'opened or clicked ' : rule.status === 'clicked' ? 'clicked ' : rule.status === 'failed' ? 'failed ' : '';
  const what = `${st}${ch}message`;
  const head = rule.condition === 'none' ? `Received no ${what}s`
    : rule.condition === 'at_most' ? `Received at most ${rule.count} ${what}${rule.count === 1 ? '' : 's'}`
    : `Received at least ${rule.count} ${what}${rule.count === 1 ? '' : 's'}`;
  const from = rule.delivery_ids.length ? ` from ${rule.delivery_ids.map((d) => names[d] ?? 'a delivery').join(', ')}`
    : rule.campaign_ids.length ? ` from ${rule.campaign_ids.map((c) => names[c] ?? 'a campaign').join(', ')}` : '';
  const unit = rule.within === 1 ? rule.unit.replace(/s$/, '') : rule.unit;
  return `${head}${from} in the last ${rule.within === 1 ? '' : `${rule.within} `}${unit}`;
}
