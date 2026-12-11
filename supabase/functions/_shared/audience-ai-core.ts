// Build with AI for audiences (D-054 increment 5): the pure part, shared by the `audience-ai` edge function and
// the web tests. No Deno or network code here.
//
// The model never writes SQL or engine JSON. It answers in a small "row" language. coerceAiAnswer turns that
// into the same builder rows (filter_json) that Build audience edits, keeping only names that exist in the
// workspace catalog. The engine (audience_preview, sql/140–143) then checks and counts the result.

export type AiCatalog = {
  /** Fields the engine can filter on (audience_field_catalog). */
  fields: { key: string; dtype: string }[];
  /** Event names seen in this workspace. */
  events: string[];
  /** Other saved customer audiences. */
  audiences: { id: string; name: string }[];
};

export const FIELD_OPERATORS = [
  'equals', 'not_equals', 'contains', 'not_contains', 'starts_with', 'ends_with',
  'gt', 'gte', 'lt', 'lte', 'is_empty', 'is_not_empty',
] as const;
const CHANNELS = ['email', 'sms', 'whatsapp', 'web_push'] as const;
const JOINS = ['and', 'or', 'except'] as const;
const CHANNEL_WORDS: Record<string, string> = { email: 'Email', sms: 'SMS', whatsapp: 'WhatsApp', web_push: 'Web push' };

export const MAX_PROMPT_CHARS = 2_000;
export const MAX_ROWS = 20;
const MAX_CATALOG_FIELDS = 200;
const MAX_CATALOG_EVENTS = 150;
const MAX_CATALOG_AUDIENCES = 100;

type Json = Record<string, unknown>;
type Join = (typeof JOINS)[number];

/** A builder row or group, the same shape as apps/web/src/lib/schema-filters.ts. */
export type BuilderCondition = {
  type: 'condition';
  id: string;
  join?: Join;
  left: { kind: 'field'; field: string } | { kind: 'rule'; rule: Json };
  operator: string;
  right: { kind: 'literal'; value: string };
};
export type BuilderGroup = { type: 'group'; id: string; logic: 'and' | 'or'; join?: Join; children: (BuilderCondition | BuilderGroup)[] };

export type AiAnswer = {
  name: string;
  description: string;
  understood: string;
  filter: BuilderGroup;
  /** Plain words, one per kept row. */
  lines: string[];
  /** Terms the model (or the catalog check) could not match. */
  unresolved: string[];
  rowCount: number;
};

export const SYSTEM_PROMPT = `You turn a marketer's description of customers into audience rows for Marbee.
Answer with ONE JSON object and nothing else:
{
  "name": "short audience name, max 48 characters",
  "description": "one sentence",
  "understood": "one sentence: what you understood",
  "rows": [ ...rows... ],
  "unresolved": ["parts of the request you could not express with the catalog"]
}
Row kinds (use ONLY names from the CATALOG; never invent fields, events or audiences):
  {"join":"and","field":"<field key>","operator":"<operator>","value":"<text>"}
  {"join":"and","event":"<event name>","performed":"did|did_not","times":1,"days":30}
      times = at least N times (did only); days = within the last N days (any whole number 1 to 3650), or null for any time
  {"join":"and","audience":"<audience id>","member":true}      member false = not in that audience
  {"join":"and","reachable":"email|sms|whatsapp|web_push"}     can be messaged on that channel (has consent)
  {"join":"and","group":"or","rows":[ ...field/event/audience/reachable rows... ]}   one level only
Operators: ${FIELD_OPERATORS.join(', ')}. For is_empty / is_not_empty use value "".
Booleans use value "true" or "false". Dates use YYYY-MM-DD. Numbers are plain digits.
"join" links a row to the rows before it, read left to right: "and", "or", or "except" (and not).
When CURRENT ROWS (numbered) are given, the request is a CHANGE to them. Then answer with
  "remove": [numbers of current rows the request explicitly drops or replaces; usually []],
  "rows": [ONLY the new rows to add after the current ones; do not repeat current rows]
"Only those with X", "also X", "and X" mean ADD a row (join "and"). "Exclude X" means ADD a row with join "except".
Use at most ${MAX_ROWS} rows. Prefer fewer, precise rows. If nothing fits, return "rows": [] and explain in "unresolved".`;

/** The catalog as compact text for the prompt (names and types only; no customer data). */
export function catalogText(c: AiCatalog): string {
  const fields = c.fields.slice(0, MAX_CATALOG_FIELDS).map((f) => `${f.key}:${f.dtype}`).join(', ');
  const events = c.events.slice(0, MAX_CATALOG_EVENTS).join(', ') || '(none yet)';
  const auds = c.audiences.slice(0, MAX_CATALOG_AUDIENCES)
    .map((a) => `${a.id}=${JSON.stringify(a.name.slice(0, 60))}`).join(', ') || '(none)';
  return `FIELDS (key:type): ${fields}\nEVENTS: ${events}\nAUDIENCES (id=name): ${auds}`;
}

export function userMessage(c: AiCatalog, prompt: string, current?: BuilderGroup | null, engineError?: string | null): string {
  const parts = [`CATALOG\n${catalogText(c)}`];
  if (current && current.children.length) {
    const rows = filterToAiRows(current).map((r, i) => `${i + 1}. ${JSON.stringify(r)}`).join('\n');
    parts.push(`CURRENT ROWS (answer with "remove" and the new "rows" to add)\n${rows}`);
  }
  if (engineError) parts.push(`YOUR PREVIOUS ANSWER WAS REJECTED: ${engineError.slice(0, 300)}. Fix it.`);
  parts.push(`REQUEST\n${prompt.slice(0, MAX_PROMPT_CHARS)}`);
  return parts.join('\n\n');
}

function uid(): string {
  return crypto.randomUUID();
}
function s(v: unknown, max = 200): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '';
}
function int(v: unknown, lo: number, hi: number): number | null {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= lo && n <= hi ? n : null;
}
function joinOf(v: unknown): Join {
  const j = s(v, 10).toLowerCase();
  return j === 'not' ? 'except' : ((JOINS as readonly string[]).includes(j) ? (j as Join) : 'and');
}
function ruleRow(rule: Json, join: Join): BuilderCondition {
  return { type: 'condition', id: uid(), join, left: { kind: 'rule', rule }, operator: 'equals', right: { kind: 'literal', value: 'true' } };
}

function describe(row: BuilderCondition, c: AiCatalog): string {
  if (row.left.kind === 'field') {
    const op = row.operator.replace(/_/g, ' ');
    return ['is_empty', 'is_not_empty'].includes(row.operator) ? `${row.left.field} ${op}` : `${row.left.field} ${op} "${row.right.value}"`;
  }
  const r = row.left.rule;
  if (r.kind === 'event') {
    const w = r.window as Json;
    const when = w.kind === 'last' ? ` in the last ${w.value} days` : '';
    if (r.performed === 'did_not') return `Did not do "${r.event}"${when}`;
    return `Did "${r.event}"${Number(r.value) > 1 ? ` at least ${r.value} times` : ''}${when}`;
  }
  if (r.kind === 'cohort') {
    const name = c.audiences.find((a) => a.id === r.cohortId)?.name ?? 'another audience';
    return `${r.member ? 'Is in' : 'Is not in'} audience "${name}"`;
  }
  return `Reachable on ${CHANNEL_WORDS[String(r.channel)] ?? r.channel}`;
}

/** One model row → a builder row, or null (with the reason in `unresolved`). */
function coerceRow(raw: unknown, c: AiCatalog, unresolved: string[]): BuilderCondition | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Json;
  const join = joinOf(r.join);
  if (r.field !== undefined) {
    const key = s(r.field, 120);
    if (!c.fields.some((f) => f.key === key)) { unresolved.push(`field "${key}"`); return null; }
    const op = s(r.operator, 20);
    if (!(FIELD_OPERATORS as readonly string[]).includes(op)) { unresolved.push(`operator "${op}" on ${key}`); return null; }
    const empty = op === 'is_empty' || op === 'is_not_empty';
    const value = empty ? '' : s(r.value, 500);
    if (!empty && !value) { unresolved.push(`a value for ${key}`); return null; }
    return { type: 'condition', id: uid(), join, left: { kind: 'field', field: key }, operator: op, right: { kind: 'literal', value } };
  }
  if (r.event !== undefined) {
    const ev = s(r.event, 200);
    if (!c.events.includes(ev)) { unresolved.push(`event "${ev}"`); return null; }
    const performed = r.performed === 'did_not' ? 'did_not' : 'did';
    const days = r.days === null || r.days === undefined || r.days === '' ? null : int(r.days, 1, 3650);
    return ruleRow({
      kind: 'event', event: ev, performed, operator: 'count_gte',
      value: performed === 'did' ? (int(r.times, 1, 1000) ?? 1) : 1,
      window: days ? { kind: 'last', value: days, unit: 'day' } : { kind: 'all_time' },
    }, join);
  }
  if (r.audience !== undefined) {
    const id = s(r.audience, 64);
    const a = c.audiences.find((x) => x.id === id) ?? c.audiences.find((x) => x.name.toLowerCase() === id.toLowerCase());
    if (!a) { unresolved.push(`audience "${id}"`); return null; }
    return ruleRow({ kind: 'cohort', cohortId: a.id, member: r.member !== false, cohortName: a.name }, join);
  }
  if (r.reachable !== undefined) {
    const ch = s(r.reachable, 20).toLowerCase().replace(/[\s-]/g, '_');
    if (!(CHANNELS as readonly string[]).includes(ch)) { unresolved.push(`channel "${ch}"`); return null; }
    return ruleRow({ kind: 'reachable', channel: ch }, join);
  }
  return null;
}

/** The model's JSON (already parsed, untrusted) → builder rows that only use catalog names. */
export function coerceAiAnswer(raw: unknown, c: AiCatalog, fallbackName = 'AI audience'): AiAnswer {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Json;
  const unresolved = (Array.isArray(o.unresolved) ? o.unresolved : []).map((u) => s(u, 120)).filter(Boolean).slice(0, 10);
  const root: BuilderGroup = { type: 'group', id: uid(), logic: 'and', children: [] };
  const lines: string[] = [];
  let count = 0;
  for (const item of (Array.isArray(o.rows) ? o.rows : [])) {
    if (count >= MAX_ROWS) break;
    const it = (item && typeof item === 'object' ? item : {}) as Json;
    if (Array.isArray(it.rows)) {
      const g: BuilderGroup = { type: 'group', id: uid(), logic: s(it.group, 5) === 'or' ? 'or' : 'and', join: joinOf(it.join), children: [] };
      const words: string[] = [];
      for (const sub of it.rows) {
        if (count >= MAX_ROWS) break;
        const row = coerceRow(sub, c, unresolved);
        if (row) { delete row.join; g.children.push(row); words.push(describe(row, c)); count += 1; }
      }
      if (g.children.length) {
        if (!root.children.length) delete g.join;
        root.children.push(g);
        const inner = words.join(g.logic === 'or' ? ' OR ' : ' AND ');
        lines.push(`${root.children.length > 1 ? `${g.join === 'except' ? 'Except' : g.join === 'or' ? 'Or' : 'And'} ` : ''}(${inner})`);
      }
      continue;
    }
    const row = coerceRow(it, c, unresolved);
    if (!row) continue;
    if (!root.children.length) delete row.join;
    root.children.push(row);
    lines.push(`${root.children.length > 1 ? `${row.join === 'except' ? 'Except' : row.join === 'or' ? 'Or' : 'And'} ` : ''}${describe(row, c)}`);
    count += 1;
  }
  const name = shortName(s(o.name, 200) || fallbackName);
  return {
    name,
    description: s(o.description, 300),
    understood: s(o.understood, 300),
    filter: root,
    lines,
    unresolved: [...new Set(unresolved)].slice(0, 10),
    rowCount: count,
  };
}

const REMOVAL_WORDS = /\b(remove|drop|delete|without|instead|replace|swap|change|switch|undo|forget|ignore|start over|no longer|don'?t|do not|not need|get rid|loosen|broaden|widen|clear)\b/i;

/**
 * A change to the current rows: the model names rows to remove (1-based) and the rows to add; the merge is done
 * here, so current rows are never lost by accident. Kept rows are checked against the catalog again.
 */
export function mergeRefinement(raw: unknown, current: BuilderGroup, request = ''): unknown {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Json;
  // Removals only when the request asks for one (models read "only those with X" as "start over").
  const drop = !REMOVAL_WORDS.test(request) ? new Set<number>() : new Set((Array.isArray(o.remove) ? o.remove : []).map((n) => Math.round(Number(n))).filter(Number.isFinite));
  const kept = filterToAiRows(current).filter((_, i) => !drop.has(i + 1));
  return { ...o, rows: [...kept, ...(Array.isArray(o.rows) ? o.rows : [])] };
}

/** At most 48 characters, cut at a word boundary. */
function shortName(n: string): string {
  const t = n.trim();
  if (t.length <= 48) return t;
  const cut = t.slice(0, 48);
  const sp = cut.lastIndexOf(' ');
  return (sp > 20 ? cut.slice(0, sp) : cut).replace(/[\s,.;:-]+$/, '');
}

/** Builder rows → the model's row language (for "change this" requests). Unknown shapes are skipped. */
export function filterToAiRows(g: BuilderGroup): Json[] {
  const out: Json[] = [];
  const one = (n: BuilderCondition): Json | null => {
    const join = n.join ?? 'and';
    if (n.left.kind === 'field') return { join, field: n.left.field, operator: n.operator, value: n.right?.value ?? '' };
    const r = n.left.rule;
    if (r.kind === 'event') {
      const w = r.window as Json;
      return { join, event: r.event, performed: r.performed, times: r.value, days: w?.kind === 'last' ? w.value : null };
    }
    if (r.kind === 'cohort') return { join, audience: r.cohortId, member: r.member };
    if (r.kind === 'reachable') return { join, reachable: r.channel };
    return null;
  };
  for (const ch of g.children ?? []) {
    if (ch.type === 'group') {
      const rows = (ch.children ?? []).filter((x): x is BuilderCondition => x.type === 'condition').map(one).filter(Boolean);
      if (rows.length) out.push({ join: ch.join ?? 'and', group: ch.logic, rows });
    } else {
      const row = one(ch);
      if (row) out.push(row);
    }
  }
  return out;
}

/** Pull the first JSON object out of a model reply (some models wrap it in ``` fences). */
export function parseModelJson(text: string): unknown {
  const t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try { return JSON.parse(t); } catch { /* fall through */ }
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a >= 0 && b > a) {
    try { return JSON.parse(t.slice(a, b + 1)); } catch { /* fall through */ }
  }
  return null;
}
