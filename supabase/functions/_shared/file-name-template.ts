// File Arrival "build a file name" patterns (sql/152). One definition used by the editor preview, the
// worker and, mirrored in SQL, public.file_name_template_resolve(), so what the preview shows is what
// the server matches.
//
// A pattern is text with date pieces in braces and * for "anything":
//   Customer_Daily_Load_{today:DDMMYYYY}.csv
//   orders_{yesterday:YYYY-MM-DD}_*.csv
//   {DDMMYYYY}_report            (no date named = today)
// Dates:   today, yesterday, tomorrow, today-N, today+N (N up to 3660), month_start, month_end,
//          last_month_start, last_month_end
// Formats: YYYY YY MMMM (December) MMM (Dec) MM DD; anything else is kept as typed (- _ . / space…).
// Dates are worked out in the chosen time zone (default India time). Matching ignores case and the
// file extension may be left out of the pattern.

export const FILE_NAME_DEFAULT_TZ = 'Asia/Kolkata';
export const FILE_DATE_SOURCES = ['today', 'yesterday', 'tomorrow', 'month_start', 'month_end', 'last_month_start', 'last_month_end'] as const;
const FN_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const FORMAT_TOKENS = ['YYYY', 'MMMM', 'MMM', 'YY', 'MM', 'DD'] as const;

type Civil = { y: number; m: number; d: number }; // m: 1-12

/** The calendar date "now" in a time zone (an unknown zone falls back to India time). */
export function civilDate(now: Date, tz: string): Civil {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz || FILE_NAME_DEFAULT_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  } catch {
    parts = new Intl.DateTimeFormat('en-CA', { timeZone: FILE_NAME_DEFAULT_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  }
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return { y: get('year'), m: get('month'), d: get('day') };
}

const fromUtc = (t: Date): Civil => ({ y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() });
const addDays = (c: Civil, n: number): Civil => fromUtc(new Date(Date.UTC(c.y, c.m - 1, c.d + n)));

/** today / yesterday / today-3 / month_end … → a date; null when the name is not one of them. */
export function resolveDateSource(source: string, today: Civil): Civil | null {
  const s = source.trim().toLowerCase();
  if (s === '' || s === 'today') return today;
  if (s === 'yesterday') return addDays(today, -1);
  if (s === 'tomorrow') return addDays(today, 1);
  const off = /^today\s*([+-])\s*(\d{1,4})$/.exec(s);
  if (off) {
    const n = Math.min(Number(off[2]), 3660);
    return addDays(today, off[1] === '-' ? -n : n);
  }
  if (s === 'month_start') return { ...today, d: 1 };
  if (s === 'month_end') return fromUtc(new Date(Date.UTC(today.y, today.m, 0)));
  if (s === 'last_month_start') return fromUtc(new Date(Date.UTC(today.y, today.m - 2, 1)));
  if (s === 'last_month_end') return fromUtc(new Date(Date.UTC(today.y, today.m - 1, 0)));
  return null;
}

const fnPad = (n: number, w = 2) => String(n).padStart(w, '0');

/** Write a date in a format such as DDMMYYYY or DD-MMM-YYYY. */
export function formatFileDate(c: Civil, format: string): string {
  let out = '';
  let i = 0;
  while (i < format.length) {
    const tok = FORMAT_TOKENS.find((t) => format.startsWith(t, i));
    if (!tok) { out += format[i]; i += 1; continue; }
    out += tok === 'YYYY' ? fnPad(c.y, 4) : tok === 'YY' ? fnPad(c.y % 100) : tok === 'MMMM' ? FN_MONTHS[c.m - 1]
      : tok === 'MMM' ? FN_MONTHS[c.m - 1].slice(0, 3) : tok === 'MM' ? fnPad(c.m) : fnPad(c.d);
    i += tok.length;
  }
  return out;
}

/** Fill in the date pieces; * stays as it is. A piece that is not understood is left unchanged. */
export function resolveFileNameTemplate(pattern: string, now = new Date(), tz = FILE_NAME_DEFAULT_TZ): string {
  const today = civilDate(now, tz);
  return String(pattern ?? '').replace(/\{([^{}]{1,40})\}/g, (whole, inner: string) => {
    const k = inner.indexOf(':');
    const source = k >= 0 ? inner.slice(0, k) : 'today';
    const format = (k >= 0 ? inner.slice(k + 1) : inner).trim();
    const date = resolveDateSource(source, today);
    if (!date || !format || !FORMAT_TOKENS.some((t) => format.includes(t))) return whole;
    return formatFileDate(date, format);
  });
}

const escapeRe = (s: string) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');

/** Does a file name match a built pattern? Case-insensitive; the extension may be left out. */
export function fileNameMatchesTemplate(name: string, pattern: string, now = new Date(), tz = FILE_NAME_DEFAULT_TZ): boolean {
  const p = resolveFileNameTemplate(String(pattern ?? '').trim(), now, tz).toLowerCase();
  if (!p) return true;
  const n = String(name ?? '').trim().toLowerCase();
  const re = new RegExp('^' + p.split('*').map(escapeRe).join('.*') + '$');
  return re.test(n) || re.test(n.replace(/\.[^.]+$/, ''));
}
