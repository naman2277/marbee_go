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

/** Rows of the first input whose key is in none of the other inputs; the others go to `excluded`. Needs 2+ inputs. */
export function excludeStreams(streams: StepRow[][], config: Record<string, unknown>): { kept: StepRow[]; excluded: StepRow[] } {
  if (streams.length < 2) throw new Error('Exclusion needs at least 2 incoming links: the first is kept, the others are removed from it');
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
