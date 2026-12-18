// Column transforms for Database Write (and anything else that maps a source expression to a column).
// Used by the browser (preview, function picker) and by pipeline-run-worker (the run), so a preview shows exactly
// what the run writes. Safe by construction: a tiny parser for column names, text / number literals and a fixed
// list of functions. No eval, no property access, no loops; size and depth are bounded.
//
//   email                       a column of the incoming row
//   [first name]                a column whose name has spaces or symbols
//   'text' or "text"            text ('' inside '…' is one quote)
//   12 / -3.5                   a number
//   upper(trim(email))          functions, nested
//   concat(first_name, ' ', last_name)

export type TxRow = Record<string, unknown>;
type Node =
  | { t: 'col'; name: string }
  | { t: 'lit'; value: string | number | null }
  | { t: 'fn'; name: string; args: Node[] };

export type TxFunction = {
  name: string;
  category: 'Text' | 'Date' | 'Number' | 'Other';
  /** How it is written, e.g. substring(value, start, length) */
  signature: string;
  /** Inserted by the picker; VALUE is replaced by the current expression or column. */
  template: string;
  description: string;
  minArgs: number;
  maxArgs: number;
};

const MAX_LEN = 1000;
const MAX_DEPTH = 24;
const MAX_ARGS = 24;
const TX_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export const TX_FUNCTIONS: TxFunction[] = [
  // Text
  { name: 'upper', category: 'Text', signature: 'upper(value)', template: 'upper(VALUE)', description: 'UPPER CASE', minArgs: 1, maxArgs: 1 },
  { name: 'lower', category: 'Text', signature: 'lower(value)', template: 'lower(VALUE)', description: 'lower case', minArgs: 1, maxArgs: 1 },
  { name: 'capitalize', category: 'Text', signature: 'capitalize(value)', template: 'capitalize(VALUE)', description: 'First Letter Of Each Word', minArgs: 1, maxArgs: 1 },
  { name: 'trim', category: 'Text', signature: 'trim(value)', template: 'trim(VALUE)', description: 'Remove spaces at both ends', minArgs: 1, maxArgs: 1 },
  { name: 'ltrim', category: 'Text', signature: 'ltrim(value)', template: 'ltrim(VALUE)', description: 'Remove spaces at the start', minArgs: 1, maxArgs: 1 },
  { name: 'rtrim', category: 'Text', signature: 'rtrim(value)', template: 'rtrim(VALUE)', description: 'Remove spaces at the end', minArgs: 1, maxArgs: 1 },
  { name: 'remove_spaces', category: 'Text', signature: 'remove_spaces(value)', template: 'remove_spaces(VALUE)', description: 'Remove every space', minArgs: 1, maxArgs: 1 },
  { name: 'digits_only', category: 'Text', signature: 'digits_only(value)', template: 'digits_only(VALUE)', description: 'Keep only 0-9 (phone numbers)', minArgs: 1, maxArgs: 1 },
  { name: 'substring', category: 'Text', signature: 'substring(value, start, length)', template: 'substring(VALUE, 1, 3)', description: 'Part of the text; start counts from 1, length is optional', minArgs: 2, maxArgs: 3 },
  { name: 'left', category: 'Text', signature: 'left(value, n)', template: 'left(VALUE, 3)', description: 'First n characters', minArgs: 2, maxArgs: 2 },
  { name: 'right', category: 'Text', signature: 'right(value, n)', template: 'right(VALUE, 4)', description: 'Last n characters', minArgs: 2, maxArgs: 2 },
  { name: 'replace', category: 'Text', signature: 'replace(value, find, with)', template: "replace(VALUE, 'old', 'new')", description: 'Replace every match (exact text)', minArgs: 3, maxArgs: 3 },
  { name: 'concat', category: 'Text', signature: 'concat(a, b, …)', template: "concat(VALUE, ' ', VALUE)", description: 'Join values together', minArgs: 1, maxArgs: MAX_ARGS },
  { name: 'split_part', category: 'Text', signature: 'split_part(value, separator, n)', template: "split_part(VALUE, '@', 1)", description: 'The n-th piece after splitting (n from 1)', minArgs: 3, maxArgs: 3 },
  { name: 'pad_left', category: 'Text', signature: 'pad_left(value, length, char)', template: "pad_left(VALUE, 6, '0')", description: 'Fill on the left up to a length', minArgs: 2, maxArgs: 3 },
  { name: 'pad_right', category: 'Text', signature: 'pad_right(value, length, char)', template: "pad_right(VALUE, 6, ' ')", description: 'Fill on the right up to a length', minArgs: 2, maxArgs: 3 },
  { name: 'length', category: 'Text', signature: 'length(value)', template: 'length(VALUE)', description: 'Number of characters', minArgs: 1, maxArgs: 1 },
  { name: 'mask', category: 'Text', signature: 'mask(value, keep_last)', template: 'mask(VALUE, 4)', description: 'Hide all but the last n characters with *', minArgs: 1, maxArgs: 2 },
  // Date
  { name: 'date_format', category: 'Date', signature: "date_format(value, 'DD/MM/YYYY')", template: "date_format(VALUE, 'DD/MM/YYYY')", description: 'Write a date in a format: YYYY YY MMMM MMM MM M DD D HH mm ss', minArgs: 2, maxArgs: 2 },
  { name: 'to_date', category: 'Date', signature: "to_date(value, 'DD/MM/YYYY')", template: "to_date(VALUE, 'DD/MM/YYYY')", description: 'Read a date written in a format, gives YYYY-MM-DD', minArgs: 1, maxArgs: 2 },
  { name: 'add_days', category: 'Date', signature: 'add_days(date, n)', template: 'add_days(VALUE, 7)', description: 'Date plus n days', minArgs: 2, maxArgs: 2 },
  { name: 'sub_days', category: 'Date', signature: 'sub_days(date, n)', template: 'sub_days(VALUE, 7)', description: 'Date minus n days', minArgs: 2, maxArgs: 2 },
  { name: 'add_months', category: 'Date', signature: 'add_months(date, n)', template: 'add_months(VALUE, 1)', description: 'Date plus n months (end of month kept)', minArgs: 2, maxArgs: 2 },
  { name: 'sub_months', category: 'Date', signature: 'sub_months(date, n)', template: 'sub_months(VALUE, 1)', description: 'Date minus n months', minArgs: 2, maxArgs: 2 },
  { name: 'add_years', category: 'Date', signature: 'add_years(date, n)', template: 'add_years(VALUE, 1)', description: 'Date plus n years', minArgs: 2, maxArgs: 2 },
  { name: 'days_between', category: 'Date', signature: 'days_between(from, to)', template: 'days_between(VALUE, today())', description: 'Whole days from one date to another', minArgs: 2, maxArgs: 2 },
  { name: 'year', category: 'Date', signature: 'year(date)', template: 'year(VALUE)', description: 'The year', minArgs: 1, maxArgs: 1 },
  { name: 'month', category: 'Date', signature: 'month(date)', template: 'month(VALUE)', description: 'The month (1-12)', minArgs: 1, maxArgs: 1 },
  { name: 'day', category: 'Date', signature: 'day(date)', template: 'day(VALUE)', description: 'The day of the month', minArgs: 1, maxArgs: 1 },
  { name: 'today', category: 'Date', signature: 'today()', template: 'today()', description: "Today's date (India time)", minArgs: 0, maxArgs: 0 },
  { name: 'now', category: 'Date', signature: 'now()', template: 'now()', description: 'Current date and time (UTC)', minArgs: 0, maxArgs: 0 },
  // Number
  { name: 'to_number', category: 'Number', signature: 'to_number(value)', template: 'to_number(VALUE)', description: 'Text to number (₹, commas and spaces removed)', minArgs: 1, maxArgs: 1 },
  { name: 'round', category: 'Number', signature: 'round(value, decimals)', template: 'round(VALUE, 2)', description: 'Round', minArgs: 1, maxArgs: 2 },
  { name: 'floor', category: 'Number', signature: 'floor(value)', template: 'floor(VALUE)', description: 'Round down', minArgs: 1, maxArgs: 1 },
  { name: 'ceil', category: 'Number', signature: 'ceil(value)', template: 'ceil(VALUE)', description: 'Round up', minArgs: 1, maxArgs: 1 },
  { name: 'abs', category: 'Number', signature: 'abs(value)', template: 'abs(VALUE)', description: 'Without the minus sign', minArgs: 1, maxArgs: 1 },
  { name: 'add', category: 'Number', signature: 'add(a, b)', template: 'add(VALUE, 1)', description: 'a + b', minArgs: 2, maxArgs: 2 },
  { name: 'subtract', category: 'Number', signature: 'subtract(a, b)', template: 'subtract(VALUE, 1)', description: 'a − b', minArgs: 2, maxArgs: 2 },
  { name: 'multiply', category: 'Number', signature: 'multiply(a, b)', template: 'multiply(VALUE, 100)', description: 'a × b', minArgs: 2, maxArgs: 2 },
  { name: 'divide', category: 'Number', signature: 'divide(a, b)', template: 'divide(VALUE, 100)', description: 'a ÷ b (empty when b is 0)', minArgs: 2, maxArgs: 2 },
  // Other
  { name: 'if_empty', category: 'Other', signature: 'if_empty(value, default)', template: "if_empty(VALUE, 'unknown')", description: 'Use the default when the value is empty', minArgs: 2, maxArgs: 2 },
  { name: 'coalesce', category: 'Other', signature: 'coalesce(a, b, …)', template: 'coalesce(VALUE, VALUE)', description: 'The first value that is not empty', minArgs: 1, maxArgs: MAX_ARGS },
  { name: 'if_equals', category: 'Other', signature: 'if_equals(value, compare, then, else)', template: "if_equals(VALUE, 'M', 'Male', 'Female')", description: 'Then when the value equals compare, else otherwise', minArgs: 3, maxArgs: 4 },
  { name: 'to_text', category: 'Other', signature: 'to_text(value)', template: 'to_text(VALUE)', description: 'As text', minArgs: 1, maxArgs: 1 },
  { name: 'empty', category: 'Other', signature: 'empty()', template: 'empty()', description: 'An empty value (clears the column)', minArgs: 0, maxArgs: 0 },
];
const FN_BY_NAME = new Map(TX_FUNCTIONS.map((f) => [f.name, f]));

// ── Parser ────────────────────────────────────────────────────────────────────

export function parseTransform(src: string): Node {
  const text = String(src ?? '');
  if (text.length > MAX_LEN) throw new Error(`The expression is longer than ${MAX_LEN} characters`);
  let i = 0;
  const ws = () => { while (i < text.length && /\s/.test(text[i])) i++; };
  const fail = (msg: string): never => { throw new Error(`${msg} (at character ${i + 1})`); };

  const parseExpr = (depth: number): Node => {
    if (depth > MAX_DEPTH) fail('The expression is nested too deeply');
    ws();
    const ch = text[i];
    if (ch === undefined) return fail('Something is missing');
    if (ch === "'" || ch === '"') {
      const q = ch; i++;
      let out = '';
      for (;;) {
        if (i >= text.length) fail('A text is not closed with ' + q);
        if (text[i] === '\\' && i + 1 < text.length) { out += text[i + 1]; i += 2; continue; }
        if (text[i] === q) {
          if (text[i + 1] === q) { out += q; i += 2; continue; }
          i++; break;
        }
        out += text[i++];
      }
      return { t: 'lit', value: out };
    }
    if (ch === '[') {
      const end = text.indexOf(']', i + 1);
      if (end < 0) fail('A [column] is not closed with ]');
      const name = text.slice(i + 1, end).trim();
      if (!name) fail('Empty [ ]');
      i = end + 1;
      return { t: 'col', name };
    }
    const num = /^-?\d+(\.\d+)?/.exec(text.slice(i));
    if (num) { i += num[0].length; return { t: 'lit', value: Number(num[0]) }; }
    const id = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i));
    if (!id) return fail(`Unexpected "${ch}"`);
    i += id[0].length;
    const save = i;
    ws();
    if (text[i] !== '(') { i = save; return { t: 'col', name: id[0] }; }
    const name = id[0].toLowerCase();
    const def = FN_BY_NAME.get(name);
    if (!def) fail(`Unknown function "${id[0]}"`);
    i++;
    const args: Node[] = [];
    ws();
    if (text[i] === ')') { i++; }
    else {
      for (;;) {
        args.push(parseExpr(depth + 1));
        if (args.length > MAX_ARGS) fail('Too many values');
        ws();
        if (text[i] === ',') { i++; continue; }
        if (text[i] === ')') { i++; break; }
        fail(`Expected , or ) in ${name}(…)`);
      }
    }
    if (args.length < def!.minArgs || args.length > def!.maxArgs) {
      const want = def!.minArgs === def!.maxArgs ? `${def!.minArgs}` : `${def!.minArgs}-${def!.maxArgs === MAX_ARGS ? 'many' : def!.maxArgs}`;
      fail(`${def!.signature} takes ${want} value(s), got ${args.length}`);
    }
    return { t: 'fn', name, args };
  };

  ws();
  if (i >= text.length) throw new Error('Write a column or an expression');
  const node = parseExpr(0);
  ws();
  if (i < text.length) fail(`Unexpected "${text[i]}"`);
  return node;
}

/** Column names an expression reads (to check they exist in the inbound data). */
export function transformColumns(src: string): string[] {
  const out = new Set<string>();
  const walk = (n: Node) => { if (n.t === 'col') out.add(n.name); else if (n.t === 'fn') n.args.forEach(walk); };
  walk(parseTransform(src));
  return [...out];
}

// ── Evaluation ────────────────────────────────────────────────────────────────

const txEmpty = (v: unknown) => v === null || v === undefined || (typeof v === 'string' && v.trim() === '');
const txStr = (v: unknown): string => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
const txPad = (n: number, w = 2) => String(n).padStart(w, '0');

function txNum(v: unknown, fn: string): number | null {
  if (txEmpty(v)) return null;
  if (typeof v === 'number') return v;
  const n = Number(String(v).replace(/[₹$€£,\s]/g, ''));
  if (!Number.isFinite(n)) throw new Error(`${fn}: "${txStr(v)}" is not a number`);
  return n;
}
function int(v: unknown, fn: string): number {
  const n = txNum(v, fn);
  if (n === null) throw new Error(`${fn}: a number is missing`);
  return Math.trunc(n);
}

type Civil = { y: number; m: number; d: number; hh: number; mi: number; ss: number; hasTime: boolean };

function toCivil(v: unknown, fn: string): Civil | null {
  if (txEmpty(v)) return null;
  if (v instanceof Date) {
    return { y: v.getUTCFullYear(), m: v.getUTCMonth() + 1, d: v.getUTCDate(), hh: v.getUTCHours(), mi: v.getUTCMinutes(), ss: v.getUTCSeconds(), hasTime: true };
  }
  const s = txStr(v).trim();
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(s);
  if (m) {
    const c = { y: +m[1], m: +m[2], d: +m[3], hh: m[4] ? +m[4] : 0, mi: m[5] ? +m[5] : 0, ss: m[6] ? +m[6] : 0, hasTime: !!m[4] };
    if (!validCivil(c)) throw new Error(`${fn}: "${s}" is not a real date`);
    return c;
  }
  throw new Error(`${fn}: "${s}" is not a date in YYYY-MM-DD form (use to_date(value, 'DD/MM/YYYY') first)`);
}
function validCivil(c: Civil) {
  if (c.m < 1 || c.m > 12 || c.d < 1) return false;
  return c.d <= new Date(Date.UTC(c.y, c.m, 0)).getUTCDate() && c.hh < 24 && c.mi < 60 && c.ss < 60;
}
function civilOut(c: Civil): string {
  const date = `${String(c.y).padStart(4, '0')}-${txPad(c.m)}-${txPad(c.d)}`;
  return c.hasTime ? `${date}T${txPad(c.hh)}:${txPad(c.mi)}:${txPad(c.ss)}` : date;
}
function shiftDays(c: Civil, n: number): Civil {
  const t = new Date(Date.UTC(c.y, c.m - 1, c.d + n));
  return { ...c, y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}
function shiftMonths(c: Civil, n: number): Civil {
  const total = c.y * 12 + (c.m - 1) + n;
  const y = Math.floor(total / 12), m = total - y * 12 + 1;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { ...c, y, m, d: Math.min(c.d, last) };
}
function formatCivil(c: Civil, fmt: string): string {
  return fmt.replace(/YYYY|YY|MMMM|MMM|MM|M|DD|D|HH|mm|ss/g, (tok) => {
    switch (tok) {
      case 'YYYY': return String(c.y).padStart(4, '0');
      case 'YY': return txPad(c.y % 100);
      case 'MMMM': return TX_MONTHS[c.m - 1];
      case 'MMM': return TX_MONTHS[c.m - 1].slice(0, 3);
      case 'MM': return txPad(c.m);
      case 'M': return String(c.m);
      case 'DD': return txPad(c.d);
      case 'D': return String(c.d);
      case 'HH': return txPad(c.hh);
      case 'mm': return txPad(c.mi);
      default: return txPad(c.ss);
    }
  });
}
function parseWithFormat(s: string, fmt: string, fn: string): Civil {
  const parts: string[] = [];
  const re = fmt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/YYYY|YY|MMMM|MMM|MM|M|DD|D|HH|mm|ss/g, (tok) => {
    parts.push(tok);
    if (tok === 'MMMM' || tok === 'MMM') return '([A-Za-z]+)';
    if (tok === 'YYYY') return '(\\d{4})';
    if (tok === 'YY' || tok === 'MM' || tok === 'DD' || tok === 'HH' || tok === 'mm' || tok === 'ss') return '(\\d{2})';
    return '(\\d{1,2})';
  });
  const m = new RegExp(`^${re}$`).exec(s.trim());
  if (!m) throw new Error(`${fn}: "${s}" does not match the format ${fmt}`);
  const c: Civil = { y: 1970, m: 1, d: 1, hh: 0, mi: 0, ss: 0, hasTime: false };
  parts.forEach((tok, k) => {
    const v = m[k + 1];
    if (tok === 'YYYY') c.y = +v;
    else if (tok === 'YY') c.y = 2000 + +v;
    else if (tok === 'MMMM' || tok === 'MMM') {
      const idx = TX_MONTHS.findIndex((name) => name.toLowerCase().startsWith(v.toLowerCase().slice(0, 3)));
      if (idx < 0) throw new Error(`${fn}: "${v}" is not a month name`);
      c.m = idx + 1;
    } else if (tok === 'MM' || tok === 'M') c.m = +v;
    else if (tok === 'DD' || tok === 'D') c.d = +v;
    else { c.hasTime = true; if (tok === 'HH') c.hh = +v; else if (tok === 'mm') c.mi = +v; else c.ss = +v; }
  });
  if (!validCivil(c)) throw new Error(`${fn}: "${s}" is not a real date`);
  return c;
}
function todayCivil(now: Date): Civil {
  // India time (the product's default time zone; same as the file-name dates).
  const t = new Date(now.getTime() + 330 * 60_000);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(), hh: 0, mi: 0, ss: 0, hasTime: false };
}

/** Look up a column; also tolerates a different case (Email vs email) when the exact name is missing. */
function readColumn(row: TxRow, name: string): unknown {
  if (name in row) return row[name];
  const lower = name.toLowerCase();
  for (const k of Object.keys(row)) if (k.toLowerCase() === lower) return row[k];
  return null;
}

function evalNode(n: Node, row: TxRow, now: Date): unknown {
  if (n.t === 'lit') return n.value;
  if (n.t === 'col') return readColumn(row, n.name);
  const a = n.args.map((x) => evalNode(x, row, now));
  const s0 = () => txStr(a[0]);
  const nm = n.name;
  switch (nm) {
    case 'upper': return txEmpty(a[0]) ? a[0] : s0().toUpperCase();
    case 'lower': return txEmpty(a[0]) ? a[0] : s0().toLowerCase();
    case 'capitalize': return txEmpty(a[0]) ? a[0] : s0().toLowerCase().replace(/(^|[\s\-'’(])(\p{L})/gu, (_m, p, c) => p + c.toUpperCase());
    case 'trim': return txEmpty(a[0]) && a[0] !== '' ? a[0] : s0().trim();
    case 'ltrim': return a[0] == null ? a[0] : s0().replace(/^\s+/, '');
    case 'rtrim': return a[0] == null ? a[0] : s0().replace(/\s+$/, '');
    case 'remove_spaces': return a[0] == null ? a[0] : s0().replace(/\s+/g, '');
    case 'digits_only': return a[0] == null ? a[0] : s0().replace(/\D+/g, '');
    case 'substring': {
      if (a[0] == null) return a[0];
      const start = Math.max(1, int(a[1], nm));
      return a.length > 2 ? s0().substr(start - 1, Math.max(0, int(a[2], nm))) : s0().slice(start - 1);
    }
    case 'left': return a[0] == null ? a[0] : s0().slice(0, Math.max(0, int(a[1], nm)));
    case 'right': { if (a[0] == null) return a[0]; const k = Math.max(0, int(a[1], nm)); return k ? s0().slice(-k) : ''; }
    case 'replace': return a[0] == null ? a[0] : txStr(a[1]) === '' ? s0() : s0().split(txStr(a[1])).join(txStr(a[2]));
    case 'concat': return a.map(txStr).join('');
    case 'split_part': {
      if (a[0] == null) return a[0];
      const k = int(a[2], nm);
      if (k < 1) throw new Error('split_part: n starts at 1');
      return s0().split(txStr(a[1]))[k - 1] ?? '';
    }
    case 'pad_left': case 'pad_right': {
      if (a[0] == null) return a[0];
      const w = Math.min(1000, Math.max(0, int(a[1], nm)));
      const ch = a.length > 2 ? txStr(a[2]) || ' ' : ' ';
      return nm === 'pad_left' ? s0().padStart(w, ch) : s0().padEnd(w, ch);
    }
    case 'length': return a[0] == null ? 0 : s0().length;
    case 'mask': {
      if (txEmpty(a[0])) return a[0];
      const keep = a.length > 1 ? Math.max(0, int(a[1], nm)) : 4;
      const s = s0();
      return s.length <= keep ? s : '*'.repeat(s.length - keep) + s.slice(s.length - keep);
    }
    case 'date_format': { const c = toCivil(a[0], nm); return c ? formatCivil(c, txStr(a[1]) || 'YYYY-MM-DD') : null; }
    case 'to_date': {
      if (txEmpty(a[0])) return null;
      const c = a.length > 1 && txStr(a[1]) ? parseWithFormat(s0(), txStr(a[1]), nm) : toCivil(a[0], nm)!;
      return civilOut(c);
    }
    case 'add_days': case 'sub_days': {
      const c = toCivil(a[0], nm); if (!c) return null;
      const k = int(a[1], nm);
      return civilOut(shiftDays(c, nm === 'add_days' ? k : -k));
    }
    case 'add_months': case 'sub_months': case 'add_years': {
      const c = toCivil(a[0], nm); if (!c) return null;
      const k = int(a[1], nm);
      return civilOut(shiftMonths(c, nm === 'add_years' ? k * 12 : nm === 'add_months' ? k : -k));
    }
    case 'days_between': {
      const f = toCivil(a[0], nm), t = toCivil(a[1], nm);
      if (!f || !t) return null;
      return Math.round((Date.UTC(t.y, t.m - 1, t.d) - Date.UTC(f.y, f.m - 1, f.d)) / 86_400_000);
    }
    case 'year': { const c = toCivil(a[0], nm); return c ? c.y : null; }
    case 'month': { const c = toCivil(a[0], nm); return c ? c.m : null; }
    case 'day': { const c = toCivil(a[0], nm); return c ? c.d : null; }
    case 'today': return civilOut(todayCivil(now));
    case 'now': return now.toISOString();
    case 'to_number': return txNum(a[0], nm);
    case 'round': {
      const v = txNum(a[0], nm); if (v === null) return null;
      const d = a.length > 1 ? Math.min(10, Math.max(0, int(a[1], nm))) : 0;
      const f = 10 ** d;
      return Math.round((v + Number.EPSILON) * f) / f;
    }
    case 'floor': { const v = txNum(a[0], nm); return v === null ? null : Math.floor(v); }
    case 'ceil': { const v = txNum(a[0], nm); return v === null ? null : Math.ceil(v); }
    case 'abs': { const v = txNum(a[0], nm); return v === null ? null : Math.abs(v); }
    case 'add': case 'subtract': case 'multiply': case 'divide': {
      const x = txNum(a[0], nm), y = txNum(a[1], nm);
      if (x === null || y === null) return null;
      if (nm === 'add') return x + y;
      if (nm === 'subtract') return x - y;
      if (nm === 'multiply') return x * y;
      return y === 0 ? null : x / y;
    }
    case 'if_empty': return txEmpty(a[0]) ? a[1] : a[0];
    case 'coalesce': return a.find((v) => !txEmpty(v)) ?? null;
    case 'if_equals': return txStr(a[0]) === txStr(a[1]) ? a[2] : a.length > 3 ? a[3] : a[0];
    case 'to_text': return a[0] == null ? null : txStr(a[0]);
    case 'empty': return null;
    default: throw new Error(`Unknown function "${nm}"`);
  }
}

/** A parsed expression, ready to run on many rows. */
export function compileTransform(src: string): (row: TxRow, now?: Date) => unknown {
  const node = parseTransform(src);
  return (row, now = new Date()) => evalNode(node, row, now);
}

/** Run once; returns { value } or { error } (for previews). */
export function tryTransform(src: string, row: TxRow, now = new Date()): { value?: unknown; error?: string } {
  try {
    return { value: compileTransform(src)(row, now) };
  } catch (e) {
    return { error: (e as Error).message };
  }
}
