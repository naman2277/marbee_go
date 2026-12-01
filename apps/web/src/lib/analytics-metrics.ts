/**
 * Marketing-metric definitions used by Home, Insights and campaign reports.
 * Pure functions only (no Supabase, no React) so they are unit-tested in
 * apps/web/tests/analytics-metrics.test.ts.
 *
 * Definitions (one place, so every screen agrees):
 *   Sent       messages Marbee tried to send. Some channels only log the
 *              outcome (Web Push logs delivered/failed, never "sent"), so per
 *              day and channel: sent = max(sent rows, delivered + failed).
 *   Delivered  messages the provider accepted.
 *   Engaged    unique messages opened or clicked (one message counts once).
 *   Converted  conversion events attributed to a message.
 *   Delivery rate   = delivered / sent
 *   Engagement rate = engaged / delivered
 *   Click rate      = clicked / delivered
 *   Conversion rate = converted / delivered
 * Days are 'YYYY-MM-DD' in the workspace's reporting time zone, computed on
 * the server; the browser never derives a day from a timestamp.
 */

export type DailyChannelRow = {
  day: string;
  channel: string;
  sent: number;
  delivered: number;
  failed: number;
  opened: number;
  clicked: number;
  engaged: number;
  unsubscribed?: number;
  converted: number;
};

export type EngagementCounts = {
  sent: number;
  delivered: number;
  failed: number;
  opened: number;
  clicked: number;
  engaged: number;
  converted: number;
};

export type ChannelStats = EngagementCounts & { channel: string };

export type DailyVolume = { date: string; label: string; sent: number; engaged: number };

export const EMPTY_COUNTS: EngagementCounts = { sent: 0, delivered: 0, failed: 0, opened: 0, clicked: 0, engaged: 0, converted: 0 };

const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : Number(v) || 0);

/** Messages attempted for one day × channel row. */
export function attempted(row: Pick<DailyChannelRow, 'sent' | 'delivered' | 'failed'>): number {
  return Math.max(n(row.sent), n(row.delivered) + n(row.failed));
}

export function sumCounts(rows: DailyChannelRow[]): EngagementCounts {
  const c = { ...EMPTY_COUNTS };
  for (const r of rows) {
    c.sent += attempted(r);
    c.delivered += n(r.delivered);
    c.failed += n(r.failed);
    c.opened += n(r.opened);
    c.clicked += n(r.clicked);
    c.engaged += n(r.engaged);
    c.converted += n(r.converted);
  }
  return c;
}

export function byChannel(rows: DailyChannelRow[]): ChannelStats[] {
  const groups = new Map<string, DailyChannelRow[]>();
  for (const r of rows) {
    const key = r.channel || 'unknown';
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  return [...groups.entries()]
    .map(([channel, list]) => ({ channel, ...sumCounts(list) }))
    .sort((a, b) => b.sent - a.sent || a.channel.localeCompare(b.channel));
}

// ── Calendar-day helpers (pure string arithmetic, no time zone involved) ──

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function addDays(day: string, delta: number): string {
  if (!DAY_RE.test(day)) throw new Error(`Invalid day: ${day}`);
  const [y, m, d] = day.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + delta));
  return t.toISOString().slice(0, 10);
}

/** Inclusive list of days from `from` to `to`. */
export function dayRange(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < 1000; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Short label for a day, e.g. "Fri, Nov 27", without shifting it by the browser's zone. */
export function dayLabel(day: string, locale?: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(locale, { weekday: 'short', month: 'short', day: 'numeric' });
}

/** Rows of the current `days`-long period ending today, and of the period before it. */
export function splitPeriods(rows: DailyChannelRow[], today: string, days: number) {
  const currentFrom = addDays(today, -(days - 1));
  const previousFrom = addDays(currentFrom, -days);
  return {
    current: rows.filter((r) => r.day >= currentFrom && r.day <= today),
    previous: rows.filter((r) => r.day >= previousFrom && r.day < currentFrom),
  };
}

/** One bucket per day for the last `count` days ending today (gaps filled with 0). */
export function dailySeries(rows: DailyChannelRow[], today: string, count: number): DailyVolume[] {
  const days = dayRange(addDays(today, -(count - 1)), today);
  return days.map((date) => {
    const c = sumCounts(rows.filter((r) => r.day === date));
    return { date, label: dayLabel(date), sent: c.sent, engaged: c.engaged };
  });
}

// ── Rates and deltas ────────────────────────────────────────────────────

const ratio = (a: number, b: number) => (b > 0 ? (a / b) * 100 : null);

export const deliveryRate = (c: EngagementCounts) => ratio(c.delivered, c.sent);
export const engagementRate = (c: EngagementCounts) => ratio(c.engaged, c.delivered);
export const clickRate = (c: EngagementCounts) => ratio(c.clicked, c.delivered);
export const conversionRate = (c: EngagementCounts) => ratio(c.converted, c.delivered);

/** % change vs the previous period. Null when there is nothing to compare with (previous = 0). */
export function deltaPercent(current: number, previous: number): number | null {
  if (!previous) return null;
  return ((current - previous) / previous) * 100;
}

// ── Campaign reports (rows from campaign_engagement_summary) ──────────────

export type CampaignEngagementEvent = 'sent' | 'delivered' | 'opened' | 'clicked' | 'failed' | 'unsubscribed' | 'converted';

export type CampaignEngagementRow = {
  campaign_id: string;
  channel: string;
  day: string;
  event: CampaignEngagementEvent;
  events: number;
  messages: number;
  revenue: number;
};

export type CampaignEngagementSummary = Record<CampaignEngagementEvent, number> & {
  revenue: number;
  byChannel: Record<string, Partial<Record<CampaignEngagementEvent, number>>>;
};

export function emptyCampaignSummary(): CampaignEngagementSummary {
  return { sent: 0, delivered: 0, opened: 0, clicked: 0, failed: 0, unsubscribed: 0, converted: 0, revenue: 0, byChannel: {} };
}

/** Opens / clicks / unsubscribes count unique messages; the rest count events. */
export function rowCount(r: CampaignEngagementRow): number {
  return r.event === 'opened' || r.event === 'clicked' || r.event === 'unsubscribed' ? n(r.messages) : n(r.events);
}

export function summarizeCampaignRows(rows: CampaignEngagementRow[]): Record<string, CampaignEngagementSummary> {
  const out: Record<string, CampaignEngagementSummary> = {};
  for (const r of rows) {
    if (!r.campaign_id) continue;
    const s = (out[r.campaign_id] ??= emptyCampaignSummary());
    const v = rowCount(r);
    if (r.event in s) s[r.event] += v;
    s.revenue += n(r.revenue);
    const ch = (s.byChannel[r.channel] ??= {});
    ch[r.event] = (ch[r.event] ?? 0) + v;
  }
  // Campaign "Sent" stays the logged "sent" events: the campaign screens add the
  // pipeline's own send totals (records_out), which already include Web Push sends.
  return out;
}

/**
 * Campaign "Sent": pipeline sends + logged "sent" events, but never fewer than the
 * messages that reached an outcome (delivered + failed). Web Push logs only the
 * outcome, so without this a campaign showed Sent 0 / Delivered 5. Taking the
 * larger number (not the sum) avoids double-counting pipeline Web Push sends.
 */
export function campaignSent(pipelineSent: number, e: { sent?: number; delivered?: number; failed?: number }): number {
  return Math.max(n(pipelineSent) + n(e.sent), n(e.delivered) + n(e.failed));
}

/**
 * Replace summed daily "engaged" with the server's period-wide unique count
 * (a message opened one day and clicked the next is one engaged message).
 */
export function withUniqueEngaged<T extends { engaged: number }>(c: T, uniqueByChannel: Record<string, number> | undefined, channel?: string): T {
  if (!uniqueByChannel) return c;
  const engaged = channel === undefined
    ? Object.values(uniqueByChannel).reduce((s, v) => s + n(v), 0)
    : n(uniqueByChannel[channel]);
  return { ...c, engaged };
}

/** Restrict campaign rows to an inclusive day window (either end may be null = open). */
export function filterRowsByDay<T extends { day: string }>(rows: T[], from: string | null, to: string | null): T[] {
  return rows.filter((r) => (!from || r.day >= from) && (!to || r.day <= to));
}

/** Calendar day ('YYYY-MM-DD') of an instant in a given IANA time zone (the workspace's reporting zone). */
export function dayInZone(at: Date | string | number, timeZone: string): string {
  const d = at instanceof Date ? at : new Date(at);
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

export type RangeId = 'today' | '7d' | '30d' | 'all' | 'custom';

/** Inclusive day window for a range picker, in workspace days (null = open end). */
export function rangeDays(range: RangeId, today: string, customFrom?: string, customTo?: string): { from: string | null; to: string | null } {
  if (range === 'today') return { from: today, to: today };
  if (range === '7d') return { from: addDays(today, -6), to: today };
  if (range === '30d') return { from: addDays(today, -29), to: today };
  if (range === 'custom') return { from: customFrom || null, to: customTo || null };
  return { from: null, to: null };
}

/** Local calendar day of a Date in the browser (for range pickers only). */
export function localDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
