// Web Push personalisation tokens (D-035). Pure: no imports, used by pipeline-run-worker and by the web app's tests.
//
//   {{first_name}}                a column of the rows that reach the Send step (saved per recipient when the
//                                 delivery is prepared)
//   {{first_name|there}}          the same, with a fallback when the value is empty
//   {{system.today}}              the send date, e.g. 5 Dec 2026 (in the step's time zone)
//   {{system.today+7}}            7 days after the send date ("add days")
//   {{system.today-3}}            3 days before the send date ("days back")
//   {{system.weekday}} {{system.month}} {{system.year}} {{system.time}}
//
// Kept byte-identical with apps/web/src/lib/push-personalization.ts (a test checks it).
// The same grammar is implemented in SQL (supabase/sql/114 push_render_text), which fills the tokens in at send time.

export const TOKEN_RE = /\{\{\s*([A-Za-z_][A-Za-z0-9_.]{0,63})\s*(?:([+-])\s*(\d{1,4}))?\s*(?:\|([^{}|]{0,100}))?\}\}/g;

export const SYSTEM_TOKENS = ['system.today', 'system.weekday', 'system.month', 'system.year', 'system.time'] as const;
/** Only system.today takes an offset in days. */
const OFFSET_OK = new Set(['system.today']);
export const MAX_OFFSET_DAYS = 3650;
export const MAX_VALUE_LENGTH = 500;

export type TokenScan = {
  /** Column names, in first-use order, without duplicates. */
  columns: string[];
  system: string[];
  /** Human-readable problems: unknown system token, bad offset, a stray "{{". */
  problems: string[];
};

export function scanTokens(...texts: string[]): TokenScan {
  const columns: string[] = [];
  const system: string[] = [];
  const problems: string[] = [];
  for (const text of texts) {
    if (!text) continue;
    let rest = text;
    for (const m of text.matchAll(TOKEN_RE)) {
      rest = rest.replace(m[0], '');
      const name = m[1];
      const hasOffset = m[2] !== undefined;
      if (name.toLowerCase().startsWith('system.')) {
        const key = name.toLowerCase();
        if (!(SYSTEM_TOKENS as readonly string[]).includes(key)) {
          problems.push(`{{${name}}} is not a system value. Use one from the Personalise list.`);
          continue;
        }
        if (hasOffset && !OFFSET_OK.has(key)) problems.push(`Only {{system.today}} can add or subtract days.`);
        if (hasOffset && Number(m[3]) > MAX_OFFSET_DAYS) problems.push(`Add or subtract at most ${MAX_OFFSET_DAYS} days.`);
        if (!system.includes(key)) system.push(key);
      } else {
        if (hasOffset) problems.push(`{{${name}}} cannot add or subtract days; only {{system.today}} can.`);
        if (!columns.includes(name)) columns.push(name);
      }
    }
    if (rest.includes('{{') || rest.includes('}}')) problems.push('A personalisation token is not closed or not valid. Tokens look like {{first_name}}.');
  }
  return { columns, system, problems: [...new Set(problems)] };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** Wall-clock parts of `now` in a time zone (falls back to UTC for an unknown zone). */
function zoned(now: Date, tz: string): { y: number; m: number; d: number; hh: number; mm: number } {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz || 'UTC', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' })
      .formatToParts(now)
      .reduce<Record<string, number>>((acc, p) => (p.type === 'literal' ? acc : { ...acc, [p.type]: Number(p.value) }), {});
    return { y: parts.year, m: parts.month, d: parts.day, hh: parts.hour, mm: parts.minute };
  } catch {
    return { y: now.getUTCFullYear(), m: now.getUTCMonth() + 1, d: now.getUTCDate(), hh: now.getUTCHours(), mm: now.getUTCMinutes() };
  }
}

/** The value of a system token, e.g. systemValue('system.today', 7, now, 'Asia/Kolkata') → "12 Dec 2026". */
export function systemValue(name: string, offsetDays: number, now: Date, tz: string): string {
  const z = zoned(now, tz);
  const day = new Date(Date.UTC(z.y, z.m - 1, z.d + (name === 'system.today' ? offsetDays : 0)));
  switch (name) {
    case 'system.today':
      return `${day.getUTCDate()} ${MONTHS[day.getUTCMonth()]} ${day.getUTCFullYear()}`;
    case 'system.weekday':
      return WEEKDAYS[day.getUTCDay()];
    case 'system.month':
      return MONTHS_LONG[day.getUTCMonth()];
    case 'system.year':
      return String(day.getUTCFullYear());
    case 'system.time':
      return `${String(z.hh).padStart(2, '0')}:${String(z.mm).padStart(2, '0')}`;
    default:
      return '';
  }
}

/** Percent-encoding like SQL push_url_encode: only A-Z a-z 0-9 - . _ ~ are kept. */
export function urlEncode(v: string): string {
  return encodeURIComponent(v).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

/** Fills the tokens of one text. `encode` percent-encodes filled values (for links). Mirrors SQL push_render_text. */
export function renderTokens(text: string, vars: Record<string, string>, opts: { now: Date; tz: string; encode?: boolean }): string {
  if (!text || !text.includes('{{')) return text;
  return text.replace(TOKEN_RE, (_all, name: string, sign?: string, n?: string, fallback?: string) => {
    let value: string;
    if (name.toLowerCase().startsWith('system.')) {
      const key = name.toLowerCase();
      const offset = sign ? (sign === '-' ? -1 : 1) * Math.min(Number(n), MAX_OFFSET_DAYS) : 0;
      value = (SYSTEM_TOKENS as readonly string[]).includes(key) ? systemValue(key, offset, opts.now, opts.tz) : '';
    } else {
      value = (vars[name] ?? '').trim();
    }
    if (!value) value = (fallback ?? '').trim();
    return opts.encode ? urlEncode(value) : value;
  });
}

/** A row value as the text a push shows; empty for null / objects. */
export function valueText(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v.slice(0, MAX_VALUE_LENGTH);
  if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint') return String(v);
  if (v instanceof Date) return v.toISOString();
  return '';
}
