// Compact standard 5-field cron support (minute hour day-of-month month day-of-week).
// Per field: "*", "a", "a-b", "a-b/n", "star/n", "a,b,c". Evaluated in UTC or in an IANA timezone
// (D-043: the schedule's timezone is honoured, e.g. 09:00 Asia/Kolkata fires at 03:30 UTC).
// Also turns a Schedule step's settings into a cron (scheduleToCron) so the step is the one source of truth.

type Field = { any: boolean; values: Set<number> };

const RANGES: [number, number][] = [
  [0, 59], // minute
  [0, 23], // hour
  [1, 31], // day of month
  [1, 12], // month
  [0, 6], // day of week (0 = Sunday)
];

function parseField(spec: string, [min, max]: [number, number]): Field {
  if (spec === '*') return { any: true, values: new Set() };
  const values = new Set<number>();
  for (const part of spec.split(',')) {
    const [rangePart, stepPart] = part.split('/');
    const step = stepPart ? parseInt(stepPart, 10) : 1;
    let lo = min;
    let hi = max;
    if (rangePart !== '*') {
      const [a, b] = rangePart.split('-');
      lo = parseInt(a, 10);
      hi = b !== undefined ? parseInt(b, 10) : lo;
    }
    for (let v = lo; v <= hi; v += step) if (v >= min && v <= max) values.add(v);
  }
  return { any: false, values };
}

export type ParsedCron = { minute: Field; hour: Field; dom: Field; month: Field; dow: Field } | null;

export function parseCron(expr: string): ParsedCron {
  const parts = (expr ?? '').trim().split(/\s+/);
  if (parts.length !== 5) return null;
  try {
    return {
      minute: parseField(parts[0], RANGES[0]),
      hour: parseField(parts[1], RANGES[1]),
      dom: parseField(parts[2], RANGES[2]),
      month: parseField(parts[3], RANGES[3]),
      dow: parseField(parts[4], RANGES[4]),
    };
  } catch {
    return null;
  }
}

const hit = (f: Field, v: number) => f.any || f.values.has(v);

/** Minutes the zone is ahead of UTC at instant `at` (e.g. +330 for Asia/Kolkata). Throws on an unknown zone. */
function zoneOffsetMin(tz: string, at: Date): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(at);
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const wall = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'));
  return Math.round((wall - Math.floor(at.getTime() / 60_000) * 60_000) / 60_000);
}

const isUtc = (tz?: string) => !tz || tz === 'UTC' || tz === 'Etc/UTC' || tz === 'GMT';

export function isValidTimeZone(tz: string): boolean {
  if (isUtc(tz)) return true;
  try { zoneOffsetMin(tz, new Date()); return true; } catch { return false; }
}

/** A wall-clock time in `tz` (given as a Date whose UTC fields hold the wall time) → the real instant. */
export function wallToUtc(wall: Date, tz: string): Date {
  if (isUtc(tz)) return new Date(wall);
  const guess = new Date(wall.getTime() - zoneOffsetMin(tz, wall) * 60_000);
  return new Date(wall.getTime() - zoneOffsetMin(tz, guess) * 60_000);
}

/** The real instant `at` as wall-clock time in `tz` (UTC fields hold the wall time). */
export function utcToWall(at: Date, tz: string): Date {
  if (isUtc(tz)) return new Date(at);
  return new Date(at.getTime() + zoneOffsetMin(tz, at) * 60_000);
}

/** Next fire time strictly after `from`, with the cron read in `tz` (default UTC). null: invalid cron or zone. */
export function cronNext(expr: string, from: Date = new Date(), tz = 'UTC'): Date | null {
  const c = parseCron(expr);
  if (!c) return null;
  if (!isValidTimeZone(tz)) return null;
  const w = utcToWall(from, tz);
  const d = new Date(Date.UTC(w.getUTCFullYear(), w.getUTCMonth(), w.getUTCDate(), w.getUTCHours(), w.getUTCMinutes()));
  d.setUTCMinutes(d.getUTCMinutes() + 1, 0, 0);

  for (let i = 0; i < 366 * 24 * 60; i++) {
    const domOk = hit(c.dom, d.getUTCDate());
    const dowOk = hit(c.dow, d.getUTCDay());
    // cron semantics: if both dom and dow are restricted, either may match.
    const dayOk = c.dom.any || c.dow.any ? domOk && dowOk : domOk || dowOk;
    if (
      hit(c.minute, d.getUTCMinutes()) &&
      hit(c.hour, d.getUTCHours()) &&
      hit(c.month, d.getUTCMonth() + 1) &&
      dayOk
    ) {
      const real = wallToUtc(d, tz);
      if (real.getTime() > from.getTime()) return real;
    }
    d.setUTCMinutes(d.getUTCMinutes() + 1);
  }
  return null;
}

/* ---------------- Schedule step → cron (D-043) ---------------- */

export type ScheduleStepConfig = Record<string, unknown>;
export type ScheduleSpec = { cron: string; tz: string; once: boolean; startDate: string; endDate: string };

const txt = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim());

/** "HH:MM" → [hour, minute]; empty → 02:00 (the step's default). */
function runTime(v: unknown): [number, number] {
  const m = txt(v).match(/^(\d{1,2}):(\d{2})/);
  if (!m) return [2, 0];
  const h = Number(m[1]), mi = Number(m[2]);
  if (h > 23 || mi > 59) throw new Error(`Schedule: "${txt(v)}" is not a valid time`);
  return [h, mi];
}

/**
 * The cron the server runs for a Schedule step. Throws a readable error for settings cron can't express.
 * once: fires on the start date (or the next `run_time`), then the schedule ends.
 */
export function scheduleToCron(c: ScheduleStepConfig): ScheduleSpec {
  const tz = txt(c.timezone) || 'UTC';
  if (!isValidTimeZone(tz)) throw new Error(`Schedule: unknown timezone "${tz}"`);
  const freq = txt(c.frequency) || 'daily';
  const [h, m] = runTime(c.run_time);
  const startDate = txt(c.start_date).slice(0, 10);
  const endDate = txt(c.end_date).slice(0, 10);
  if (startDate && endDate && endDate < startDate) throw new Error('Schedule: the end date is before the start date');
  const spec = (cron: string, once = false): ScheduleSpec => ({ cron, tz, once, startDate, endDate });
  switch (freq) {
    case 'every_n_minutes': {
      const n = Math.trunc(Number(c.interval_minutes));
      if (!Number.isFinite(n) || n < 1) throw new Error('Schedule: set how many minutes between runs');
      if (n < 5) throw new Error('Schedule: runs can be at most every 5 minutes');
      if (n < 60 && 60 % n === 0) return spec(`*/${n} * * * *`);
      if (n % 60 === 0 && 24 % (n / 60) === 0) return spec(`0 ${n === 1440 ? '0' : `*/${n / 60}`} * * *`);
      throw new Error(`Schedule: every ${n} minutes can't be scheduled evenly; use a number that divides an hour (5, 10, 15, 20, 30) or a day (60, 120, 180, 240, 360, 480, 720)`);
    }
    case 'hourly': return spec(`${m} * * * *`);
    case 'daily': return spec(`${m} ${h} * * *`);
    case 'weekdays': return spec(`${m} ${h} * * 1-5`);
    case 'weekly': {
      const raw = Array.isArray(c.days_of_week) ? c.days_of_week : txt(c.days_of_week).split(',');
      const days = Array.from(new Set(raw.filter((d) => txt(d) !== '').map((d) => Number(txt(d))).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))).sort();
      return spec(`${m} ${h} * * ${days.length ? days.join(',') : '1'}`);
    }
    case 'monthly': {
      const day = Math.trunc(Number(c.day_of_month) || 1);
      if (day < 1 || day > 28) throw new Error('Schedule: pick a day of the month from 1 to 28 (so every month has it)');
      return spec(`${m} ${h} ${day} * *`);
    }
    case 'custom_cron': {
      const expr = txt(c.cron);
      if (!parseCron(expr)) throw new Error('Schedule: the cron expression is not valid (5 fields, e.g. 0 9 * * 1-5)');
      return spec(expr);
    }
    case 'once': {
      if (!startDate) throw new Error('Schedule: pick the date to run on (Start date)');
      const [, mo, d] = startDate.split('-').map(Number);
      return spec(`${m} ${h} ${d} ${mo} *`, true);
    }
    default: throw new Error(`Schedule: unknown frequency "${freq}"`);
  }
}

/** The day after a YYYY-MM-DD date. */
function nextDay(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

/** Midnight at the start of `date` (YYYY-MM-DD) in `tz`, as a real instant. */
function dayStart(date: string, tz: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  return wallToUtc(new Date(Date.UTC(y, m - 1, d)), tz);
}

/**
 * Next run for a schedule after `from` (and after `lastRun` for once): not before the start date,
 * null after the end date or once it has run. Used by the builder on save and by the worker after each run.
 */
export function scheduleNext(s: ScheduleSpec, from: Date = new Date(), lastRun?: Date | null): Date | null {
  if (s.once && lastRun) return null;
  let after = from;
  if (s.startDate) {
    const start = new Date(dayStart(s.startDate, s.tz).getTime() - 60_000);
    if (start > after) after = start;
  }
  const next = cronNext(s.cron, after, s.tz);
  if (!next) return null;
  if (s.endDate && next >= dayStart(nextDay(s.endDate), s.tz)) return null;
  if (s.once && s.startDate && next >= dayStart(nextDay(s.startDate), s.tz)) return null; // once: only on its date
  return next;
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function cronDescribe(expr: string, tz = 'UTC'): string {
  const c = parseCron(expr);
  if (!c) return expr || 'invalid';
  const [m, h, dom, mon, dow] = expr.trim().split(/\s+/);
  if (m === '*' && h === '*') return 'Every minute';
  if (h === '*' && dom === '*' && mon === '*' && dow === '*') return `Every hour at :${m.padStart(2, '0')}`;
  const time = `${h.padStart(2, '0')}:${m.padStart(2, '0')} ${tz}`;
  if (dom === '*' && dow === '*' && mon === '*') return `Daily at ${time}`;
  if (dom === '*' && mon === '*' && dow !== '*') {
    const days = dow.includes('-')
      ? dow.split('-').map((x) => DAYS[+x % 7]).join('–')
      : dow.split(',').map((x) => DAYS[+x % 7]).join(', ');
    return `${days} at ${time}`;
  }
  if (dow === '*' && mon === '*') return `Day ${dom} of each month at ${time}`;
  return expr;
}
