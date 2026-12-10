// RTM personalisation engine (D-045, spec §5.5). Pure TypeScript: no I/O, no Deno or DOM APIs, so the
// server (edge functions), the console preview and Node tests run the exact same code.
//
// Grammar (safe Handlebars-like subset):
//   {{customerName}}  {{booking.pnr}}  {{items.0.name}}        payload paths (nested, array index)
//   {{payload.event}}                                         explicit payload root (when a key clashes)
//   {{event.eventName}} {{event.email}} {{event.mobile}} {{event.payload.amount}}   the request (see eventContext;
//                                                             recommended form); {{event.name}} {{event.id}} still work
//   {{profile.first_name}}                                    Marbee customer profile (enrichment)
//   {{x | default:"there"}}                                   default → makes the variable optional
//   {{d | date:"DD MMM YYYY"}} {{t | time:"h:mm A"}} {{ts | datetime:"D MMM, HH:mm"}}
//   {{n | currency:"INR"}} {{n | number}} {{n | number:2}}
//   {{s | upper}} {{s | lower}} {{s | title}} {{s | trim}} {{s | truncate:40}}
//   {{#if seat}}Seat {{seat}}{{else}}Seat at check-in{{/if}}   (== != > < >= <= contains with "str", number, true/false/null)
//   {{#if tier == "gold" and miles >= 1000}}…{{else if not seat}}…{{else}}…{{/if}}   (and / or — one kind per condition; not)
//
// Rules:
//   * Strict: a variable used without `default` is required. Missing / empty / wrong type → error, no output.
//   * Variables only inside an {{#if}} branch that is not taken are not evaluated (not required).
//   * One pass: inserted values are never parsed again (a payload value "{{x}}" stays literal).
//   * Field modes: 'text' (strip control characters), 'html' (escape), 'url' (whole value must be an https URL;
//     values inserted into a longer URL are percent-encoded).

export type FieldMode = 'text' | 'html' | 'url';

export type RenderContext = {
  payload: Record<string, unknown>;
  event?: Record<string, unknown>;
  profile?: Record<string, unknown> | null;
  timezone?: string; // IANA, default Asia/Kolkata
  locale?: string; // number/currency formatting, default en-IN
};

/** The request as templates see it: {{event.email}}, {{event.eventName}}, {{event.payload.amount}}.
 *  The push token is never included (it is a device credential, not content). `name`/`id` are older aliases. */
export type EventView = {
  eventName: string; eventId?: string | null; source?: string | null; customerId?: string | null; timestamp?: string | null;
  locale?: string | null; email?: string | null; mobile?: string | null; payload: Record<string, unknown>;
};
export const EVENT_FIELDS = ['eventName', 'eventId', 'source', 'customerId', 'timestamp', 'locale', 'email', 'mobile'] as const;

export function eventContext(e: EventView): Record<string, unknown> {
  const out: Record<string, unknown> = { payload: e.payload ?? {} };
  for (const k of EVENT_FIELDS) { const v = e[k]; if (v !== undefined && v !== null && v !== '') out[k] = v; }
  out.name = e.eventName; // {{event.name}} / {{event.id}} written before event.* mirrored the request
  if (e.eventId) out.id = e.eventId;
  return out;
}

export type RenderIssue = {
  code: 'MISSING_VARIABLE' | 'INVALID_VARIABLE' | 'TEMPLATE_SYNTAX';
  field: string;
  path?: string;
  message: string;
};

export type VariableRef = { path: string; required: boolean; fields: string[] };

// ---------------------------------------------------------------------------------------------- parsing

type Literal = { kind: 'lit'; value: string | number | boolean | null };
type Filter = { name: string; arg?: string | number };
type Expr = { kind: 'expr'; path: string; filters: Filter[] };
type CondOp = '==' | '!=' | '>' | '<' | '>=' | '<=' | 'contains';
type Clause = { path: string; not?: boolean; op?: CondOp; right?: Literal };
type Cond = { join: 'and' | 'or'; clauses: Clause[] };
type Node =
  | { kind: 'text'; value: string }
  | Expr
  | { kind: 'if'; cond: Cond; then: Node[]; else: Node[] };

export class TemplateSyntaxError extends Error {}

const PATH_RE = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)*$/;
const FILTERS = new Set(['default', 'date', 'time', 'datetime', 'currency', 'number', 'upper', 'lower', 'title', 'trim', 'truncate']);
const MAX_TEMPLATE = 32 * 1024;

function parseLiteral(raw: string): Literal {
  const s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"') && s.length >= 2) || (s.startsWith("'") && s.endsWith("'") && s.length >= 2)) {
    return { kind: 'lit', value: s.slice(1, -1) };
  }
  if (s === 'true' || s === 'false') return { kind: 'lit', value: s === 'true' };
  if (s === 'null') return { kind: 'lit', value: null };
  if (/^-?\d+(\.\d+)?$/.test(s)) return { kind: 'lit', value: Number(s) };
  throw new TemplateSyntaxError(`"${s}" is not a value (use "quotes" for text)`);
}

// Split on `|` outside quotes.
function splitPipes(s: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q: string | null = null;
  for (const c of s) {
    if (q) { cur += c; if (c === q) q = null; continue; }
    if (c === '"' || c === "'") { q = c; cur += c; continue; }
    if (c === '|') { out.push(cur); cur = ''; continue; }
    cur += c;
  }
  if (q) throw new TemplateSyntaxError('Unclosed quote');
  out.push(cur);
  return out;
}

function parseExpr(body: string): Expr {
  const [head, ...rest] = splitPipes(body);
  const path = head.trim();
  if (!PATH_RE.test(path)) throw new TemplateSyntaxError(`"${path}" is not a valid variable name`);
  const filters: Filter[] = rest.map((f) => {
    const t = f.trim();
    const i = t.indexOf(':');
    const name = (i < 0 ? t : t.slice(0, i)).trim();
    if (!FILTERS.has(name)) throw new TemplateSyntaxError(`Unknown filter "${name}"`);
    if (i < 0) return { name };
    const lit = parseLiteral(t.slice(i + 1));
    if (typeof lit.value !== 'string' && typeof lit.value !== 'number') throw new TemplateSyntaxError(`Bad argument for ${name}`);
    return { name, arg: lit.value };
  });
  return { kind: 'expr', path, filters };
}

const OPS = new Set(['==', '!=', '>=', '<=', '>', '<', 'contains']);
const MAX_CLAUSES = 10;

function condTokens(body: string): string[] {
  const out: string[] = [];
  const re = /\s*("[^"]*"|'[^']*'|==|!=|>=|<=|>|<|[A-Za-z0-9_.\-]+)/y;
  let i = 0;
  while (i < body.length) {
    if (/^\s*$/.test(body.slice(i))) break;
    re.lastIndex = i;
    const m = re.exec(body);
    if (!m) throw new TemplateSyntaxError(`Bad #if condition "${body.trim()}"`);
    out.push(m[1]);
    i = re.lastIndex;
  }
  return out;
}

// clause := [not] path [op value] ; cond := clause ((and|or) clause)*  — one kind of join per condition.
function parseCond(body: string): Cond {
  const t = condTokens(body);
  const bad = () => new TemplateSyntaxError(`Bad #if condition "${body.trim()}"`);
  const clauses: Clause[] = [];
  const joins = new Set<'and' | 'or'>();
  let i = 0;
  if (!t.length) throw bad();
  while (i < t.length) {
    const c: Clause = { path: '' };
    if (t[i] === 'not') { c.not = true; i++; }
    const path = t[i++];
    if (!path || !PATH_RE.test(path) || ['and', 'or', 'not', 'contains'].includes(path)) throw bad();
    c.path = path;
    if (i < t.length && OPS.has(t[i])) {
      c.op = t[i++] as CondOp;
      if (i >= t.length) throw bad();
      c.right = parseLiteral(t[i++]);
    }
    clauses.push(c);
    if (clauses.length > MAX_CLAUSES) throw new TemplateSyntaxError(`At most ${MAX_CLAUSES} checks in one condition`);
    if (i < t.length) {
      const j = t[i++];
      if (j !== 'and' && j !== 'or') throw bad();
      if (i >= t.length) throw bad();
      joins.add(j);
    }
  }
  if (joins.size > 1) throw new TemplateSyntaxError('Use either "and" or "or" in one condition, not both');
  return { join: joins.has('or') ? 'or' : 'and', clauses };
}

export function parseTemplate(src: string): Node[] {
  if (src.length > MAX_TEMPLATE) throw new TemplateSyntaxError('Template is larger than 32 KB');
  const root: Node[] = [];
  // chained = created by {{else if}}: closed by the same {{/if}} as the #if it continues.
  const stack: { node: Extract<Node, { kind: 'if' }>; inElse: boolean; chained?: boolean }[] = [];
  const target = () => {
    const top = stack[stack.length - 1];
    return top ? (top.inElse ? top.node.else : top.node.then) : root;
  };
  let i = 0;
  while (i < src.length) {
    const open = src.indexOf('{{', i);
    if (open < 0) { target().push({ kind: 'text', value: src.slice(i) }); break; }
    if (open > i) target().push({ kind: 'text', value: src.slice(i, open) });
    const close = src.indexOf('}}', open + 2);
    if (close < 0) throw new TemplateSyntaxError('Missing "}}"');
    const tag = src.slice(open + 2, close).trim();
    i = close + 2;
    if (tag.startsWith('#if ') || tag === '#if') {
      const node = { kind: 'if' as const, cond: parseCond(tag.slice(3)), then: [], else: [] };
      target().push(node);
      stack.push({ node, inElse: false });
    } else if (/^else\s+if(\s|$)/.test(tag)) {
      const top = stack[stack.length - 1];
      if (!top || top.inElse) throw new TemplateSyntaxError('{{else if}} without {{#if}}');
      top.inElse = true;
      const node = { kind: 'if' as const, cond: parseCond(tag.replace(/^else\s+if/, '')), then: [], else: [] };
      top.node.else.push(node);
      stack.push({ node, inElse: false, chained: true });
    } else if (tag === 'else') {
      const top = stack[stack.length - 1];
      if (!top || top.inElse) throw new TemplateSyntaxError('{{else}} without {{#if}}');
      top.inElse = true;
    } else if (tag === '/if') {
      let p = stack.pop();
      if (!p) throw new TemplateSyntaxError('{{/if}} without {{#if}}');
      while (p.chained) p = stack.pop()!;
    } else if (tag.startsWith('#') || tag.startsWith('/')) {
      throw new TemplateSyntaxError(`Unsupported block "${tag}"`);
    } else {
      target().push(parseExpr(tag));
    }
  }
  if (stack.length) throw new TemplateSyntaxError('{{#if}} without {{/if}}');
  return root;
}

// ---------------------------------------------------------------------------------------------- lookup

const BLOCKED = new Set(['__proto__', 'prototype', 'constructor']);

function walk(root: unknown, parts: string[]): unknown {
  let cur = root;
  for (const p of parts) {
    if (BLOCKED.has(p)) return undefined;
    if (cur == null || typeof cur !== 'object') return undefined;
    if (!Object.prototype.hasOwnProperty.call(cur, p)) return undefined;
    cur = (cur as Record<string, unknown>)[p];
  }
  return cur;
}

export function lookup(path: string, ctx: RenderContext): unknown {
  const parts = path.split('.');
  switch (parts[0]) {
    case 'payload': return walk(ctx.payload, parts.slice(1));
    case 'event': return walk(ctx.event ?? {}, parts.slice(1));
    case 'profile': return walk(ctx.profile ?? {}, parts.slice(1));
    default: return walk(ctx.payload, parts);
  }
}

const isEmpty = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');

// ---------------------------------------------------------------------------------------------- formatting

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

type Parts = { y: number; mo: number; d: number; h: number; mi: number; s: number; wd: number };

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_ONLY = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;
const DATETIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;

class BadValue extends Error {}

function partsFor(value: unknown, tz: string, mode: 'date' | 'time' | 'datetime'): Parts {
  if (typeof value === 'string') {
    const s = value.trim();
    const dOnly = s.match(DATE_ONLY);
    if (dOnly) {
      // A calendar date has no time zone: never shift it.
      const dt = new Date(Date.UTC(+dOnly[1], +dOnly[2] - 1, +dOnly[3]));
      if (dt.getUTCMonth() !== +dOnly[2] - 1) throw new BadValue('not a real date');
      if (mode === 'time') throw new BadValue('a date has no time');
      return { y: +dOnly[1], mo: +dOnly[2], d: +dOnly[3], h: 0, mi: 0, s: 0, wd: dt.getUTCDay() };
    }
    const tOnly = s.match(TIME_ONLY);
    if (tOnly) {
      if (mode !== 'time') throw new BadValue('a time has no date');
      const h = +tOnly[1], mi = +tOnly[2], sec = +(tOnly[3] ?? 0);
      if (h > 23 || mi > 59 || sec > 59) throw new BadValue('not a real time');
      return { y: 0, mo: 1, d: 1, h, mi, s: sec, wd: 0 };
    }
    if (!DATETIME.test(s)) throw new BadValue('not an ISO date/time');
  } else if (typeof value !== 'number') {
    throw new BadValue('not a date');
  }
  const date = new Date(value as string | number);
  if (isNaN(date.getTime())) throw new BadValue('not a date');
  // Zone-less date-times ("2026-12-15T08:30") are wall-clock times in the template's zone: don't shift.
  const zoneless = typeof value === 'string' && !/(Z|[+-]\d{2}:?\d{2})$/.test(value.trim());
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: zoneless ? 'UTC' : tz, hourCycle: 'h23',
    year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', weekday: 'short',
  });
  const p: Record<string, string> = {};
  for (const x of fmt.formatToParts(zoneless ? new Date(String(value).trim().replace(' ', 'T') + 'Z') : date)) p[x.type] = x.value;
  return {
    y: +p.year, mo: +p.month, d: +p.day, h: +p.hour % 24, mi: +p.minute, s: +p.second,
    wd: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday),
  };
}

function formatParts(p: Parts, pattern: string): string {
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  const h12 = p.h % 12 === 0 ? 12 : p.h % 12;
  const tokens: Record<string, string> = {
    YYYY: String(p.y), YY: pad(p.y % 100), MMMM: MONTHS[p.mo - 1], MMM: MONTHS[p.mo - 1].slice(0, 3), MM: pad(p.mo), M: String(p.mo),
    DD: pad(p.d), D: String(p.d), dddd: DAYS[p.wd], ddd: DAYS[p.wd].slice(0, 3),
    HH: pad(p.h), H: String(p.h), hh: pad(h12), h: String(h12), mm: pad(p.mi), ss: pad(p.s), A: p.h < 12 ? 'AM' : 'PM',
  };
  // Longest tokens first; text in [brackets] is literal.
  return pattern.replace(/\[([^\]]*)\]|YYYY|YY|MMMM|MMM|MM|M|DD|D|dddd|ddd|HH|H|hh|h|mm|ss|A/g,
    (m, lit) => (lit !== undefined ? lit : tokens[m]));
}

function toNumber(v: unknown): number {
  if (typeof v === 'number' && isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && isFinite(Number(v))) return Number(v);
  throw new BadValue('not a number');
}

function applyFilter(v: unknown, f: Filter, ctx: RenderContext): unknown {
  const tz = ctx.timezone || 'Asia/Kolkata';
  const locale = ctx.locale || 'en-IN';
  switch (f.name) {
    case 'default': return v;
    case 'date': return formatParts(partsFor(v, tz, 'date'), String(f.arg ?? 'DD MMM YYYY'));
    case 'time': return formatParts(partsFor(v, tz, 'time'), String(f.arg ?? 'h:mm A'));
    case 'datetime': return formatParts(partsFor(v, tz, 'datetime'), String(f.arg ?? 'DD MMM YYYY, h:mm A'));
    case 'currency': {
      const n = toNumber(v);
      const code = String(f.arg ?? 'INR').toUpperCase();
      if (!/^[A-Z]{3}$/.test(code)) throw new BadValue('bad currency code');
      return new Intl.NumberFormat(locale, { style: 'currency', currency: code }).format(n);
    }
    case 'number': {
      const n = toNumber(v);
      const dp = f.arg === undefined ? undefined : Math.max(0, Math.min(6, Number(f.arg) || 0));
      return new Intl.NumberFormat(locale, dp === undefined ? {} : { minimumFractionDigits: dp, maximumFractionDigits: dp }).format(n);
    }
    case 'upper': return scalar(v).toUpperCase();
    case 'lower': return scalar(v).toLowerCase();
    case 'trim': return scalar(v).trim();
    case 'title': return scalar(v).toLowerCase().replace(/(^|[\s\-'])(\p{L})/gu, (_m, a, b) => a + b.toUpperCase());
    case 'truncate': {
      const s = scalar(v);
      const n = Math.max(1, Number(f.arg ?? 80) || 80);
      return [...s].length > n ? [...s].slice(0, n - 1).join('') + '…' : s;
    }
  }
  return v;
}

function scalar(v: unknown): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' && isFinite(v)) return String(v);
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  throw new BadValue(Array.isArray(v) ? 'is a list, not a value' : 'is an object, not a value');
}

// ---------------------------------------------------------------------------------------------- rendering

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
// Keep \n and \t; drop other control characters and bidi overrides (spoofing).
const cleanText = (s: string) => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F‪-‮⁦-⁩]/g, '');

function truthy(v: unknown): boolean {
  if (isEmpty(v) || v === false || v === 0) return false;
  if (Array.isArray(v)) return v.length > 0;
  return true;
}

function compare(left: unknown, op: CondOp, right: Literal['value']): boolean {
  if (op === 'contains') {
    if (isEmpty(left) || right === null) return false;
    const needle = String(right).toLowerCase();
    if (Array.isArray(left)) return left.some((x) => x !== null && typeof x !== 'object' && String(x).toLowerCase() === needle);
    if (typeof left === 'object') return false;
    return String(left).toLowerCase().includes(needle);
  }
  if (op === '==' || op === '!=') {
    let eq: boolean;
    if (right === null) eq = left === null || left === undefined;
    else if (typeof right === 'number') eq = !isEmpty(left) && Number(left) === right;
    else if (typeof right === 'boolean') eq = left === right || String(left) === String(right);
    else eq = left !== undefined && left !== null && String(left) === right;
    return op === '==' ? eq : !eq;
  }
  if (isEmpty(left)) return false;
  const a = typeof right === 'number' ? Number(left) : String(left);
  const b = typeof right === 'number' ? right : String(right);
  if (typeof a === 'number' && isNaN(a)) return false;
  switch (op) {
    case '>': return a > b;
    case '<': return a < b;
    case '>=': return a >= b;
    case '<=': return a <= b;
  }
  return false;
}

function evalCond(c: Cond, ctx: RenderContext): boolean {
  const one = (cl: Clause) => {
    const left = lookup(cl.path, ctx);
    const r = cl.op ? compare(left, cl.op, cl.right!.value) : truthy(left);
    return cl.not ? !r : r;
  };
  return c.join === 'or' ? c.clauses.some(one) : c.clauses.every(one);
}

type RenderState = { field: string; mode: FieldMode; issues: RenderIssue[]; single: boolean };

function renderNodes(nodes: Node[], ctx: RenderContext, st: RenderState): string {
  let out = '';
  for (const n of nodes) {
    if (n.kind === 'text') { out += n.value; continue; }
    if (n.kind === 'if') {
      const pass = evalCond(n.cond, ctx);
      out += renderNodes(pass ? n.then : n.else, ctx, { ...st, single: false });
      continue;
    }
    const raw = lookup(n.path, ctx);
    const def = n.filters.find((f) => f.name === 'default');
    let v: unknown = raw;
    if (isEmpty(v)) {
      if (!def) {
        st.issues.push({ code: 'MISSING_VARIABLE', field: st.field, path: n.path, message: `${n.path} is missing` });
        continue;
      }
      v = def.arg ?? '';
      if (v === '') continue;
    }
    try {
      for (const f of n.filters) if (f.name !== 'default') v = applyFilter(v, f, ctx);
      let s = scalar(v);
      if (st.mode === 'html') s = escapeHtml(s);
      else if (st.mode === 'url' && !st.single) s = encodeURIComponent(s);
      out += s;
    } catch (e) {
      st.issues.push({
        code: 'INVALID_VARIABLE', field: st.field, path: n.path,
        message: `${n.path} ${e instanceof BadValue ? e.message : 'could not be formatted'}`,
      });
    }
  }
  return out;
}

function isHttpsUrl(s: string): boolean {
  if (!/^https:\/\//i.test(s)) return false;
  try { const u = new URL(s); return u.protocol === 'https:' && !!u.hostname && !u.username && !u.password; }
  catch { return false; }
}

/** Render one string field. Returns the text, or issues (and then the text must not be sent). */
export function renderField(src: string, ctx: RenderContext, field = 'text', mode: FieldMode = 'text'): { text: string; issues: RenderIssue[] } {
  let nodes: Node[];
  try { nodes = parseTemplate(src); }
  catch (e) {
    return { text: '', issues: [{ code: 'TEMPLATE_SYNTAX', field, message: e instanceof Error ? e.message : 'syntax error' }] };
  }
  const single = nodes.length === 1 && nodes[0].kind === 'expr';
  const st: RenderState = { field, mode, issues: [], single };
  let text = renderNodes(nodes, ctx, st);
  if (mode !== 'html') text = cleanText(text);
  if (mode === 'url') {
    text = text.trim();
    if (text !== '' && !st.issues.length && !isHttpsUrl(text)) {
      st.issues.push({ code: 'INVALID_VARIABLE', field, message: `${field} must be an https:// link` });
    }
  }
  return { text, issues: st.issues };
}

export type FieldModes = Record<string, FieldMode>; // key = field path, e.g. "click_url", "buttons.*.url"

function modeFor(path: string, modes: FieldModes): FieldMode {
  if (modes[path]) return modes[path];
  const wild = path.replace(/\.\d+(?=\.|$)/g, '.*');
  return modes[wild] ?? 'text';
}

/** Render every string leaf in a content object. ok=false means nothing may be sent. */
export function renderContent(
  content: Record<string, unknown>, ctx: RenderContext, modes: FieldModes = {},
): { ok: true; rendered: Record<string, unknown> } | { ok: false; issues: RenderIssue[]; partial: Record<string, unknown> } {
  const issues: RenderIssue[] = [];
  const go = (v: unknown, path: string): unknown => {
    if (typeof v === 'string') {
      const r = renderField(v, ctx, path, modeFor(path, modes));
      issues.push(...r.issues);
      return r.text;
    }
    if (Array.isArray(v)) return v.map((x, i) => go(x, path ? `${path}.${i}` : String(i)));
    if (v && typeof v === 'object') {
      const o: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) if (!BLOCKED.has(k)) o[k] = go(x, path ? `${path}.${k}` : k);
      return o;
    }
    return v;
  };
  const rendered = go(content, '') as Record<string, unknown>;
  return issues.length ? { ok: false, issues, partial: rendered } : { ok: true, rendered };
}

// ---------------------------------------------------------------------------------------------- variables

/** Every variable a content object uses; required = used outside any #if without a default. */
export function extractVariables(content: unknown): { variables: VariableRef[]; errors: RenderIssue[] } {
  const map = new Map<string, VariableRef>();
  const errors: RenderIssue[] = [];
  const add = (path: string, required: boolean, field: string) => {
    const cur = map.get(path) ?? { path, required: false, fields: [] };
    cur.required = cur.required || required;
    if (!cur.fields.includes(field)) cur.fields.push(field);
    map.set(path, cur);
  };
  const visit = (nodes: Node[], inIf: boolean, field: string) => {
    for (const n of nodes) {
      if (n.kind === 'expr') add(n.path, !inIf && !n.filters.some((f) => f.name === 'default'), field);
      else if (n.kind === 'if') { for (const c of n.cond.clauses) add(c.path, false, field); visit(n.then, true, field); visit(n.else, true, field); }
    }
  };
  const go = (v: unknown, path: string) => {
    if (typeof v === 'string') {
      try { visit(parseTemplate(v), false, path); }
      catch (e) { errors.push({ code: 'TEMPLATE_SYNTAX', field: path, message: e instanceof Error ? e.message : 'syntax error' }); }
    } else if (Array.isArray(v)) v.forEach((x, i) => go(x, `${path}.${i}`));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) go(x, path ? `${path}.${k}` : k);
  };
  go(content, '');
  return { variables: [...map.values()].sort((a, b) => a.path.localeCompare(b.path)), errors };
}
