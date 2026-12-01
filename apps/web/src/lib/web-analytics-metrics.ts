/**
 * Web Analytics dashboard numbers, computed from the events of one date range.
 * Pure (no Supabase / React) so it is unit-tested in
 * apps/web/tests/web-analytics-metrics.test.ts.
 *
 * Definitions:
 *   Session        events sharing a session_id. Its source, device and browser
 *                  come from its first event.
 *   Bounce         a session with at most one pageview.
 *   Duration       last event − first event (0 for a single-event session),
 *                  capped at 30 minutes.
 *   Visitors       distinct anonymous ids. Returning = visitor with 2+ sessions
 *                  in the range.
 *   Conversion     a session with a purchase / checkout_completed / signup event.
 *   Device/browser shares are shares of sessions.
 * Filters (device, browser, source) select whole sessions, then every number
 * is recomputed — never scaled.
 */
import type { ActionableInsight, UtmCampaignMetric, WebAnalyticsEvent, WebAnalyticsMetrics } from './web-analytics-types';

export type WebAnalyticsFilters = { device?: string; browser?: string; source?: string };

const MAX_SESSION_SEC = 1800;
const ts = (e: WebAnalyticsEvent) => new Date(e.serverTimestamp).getTime();

export function normalizeDevice(raw: string | null | undefined): string | null {
  const d = (raw || '').toLowerCase();
  if (d === 'bot') return null;
  return d === 'mobile' ? 'Mobile' : d === 'tablet' ? 'Tablet' : 'Desktop';
}

export function normalizeBrowser(raw: string | null | undefined): string | null {
  const b = raw || '';
  if (!b || b === 'Unknown') return null;
  if (b.includes('Firefox')) return 'Firefox';
  if (b.includes('Edg')) return 'Edge';
  if (b.includes('Safari') && !b.includes('Chrome')) return 'Safari';
  if (b.includes('Chrome')) return 'Chrome';
  return b;
}

export function sourceOf(e: WebAnalyticsEvent): { source: string; medium: string; campaign: string } {
  const source = e.utmSource || e.referrerDomain || 'Direct / Organic';
  const s = source.toLowerCase();
  const medium = e.utmMedium || (s.includes('google') ? 'organic' : s.includes('meta') || s.includes('facebook') || s.includes('instagram') ? 'social' : source === 'Direct / Organic' ? 'direct' : 'referral');
  return { source, medium, campaign: e.utmCampaign || '—' };
}

export function sourceMatches(src: { source: string; medium: string }, filter: string): boolean {
  if (!filter) return true;
  const { source } = src;
  const s = source.toLowerCase();
  const medium = src.medium.toLowerCase();
  if (filter === 'direct') return source === 'Direct / Organic' || s === 'direct';
  if (filter === 'organic') return medium === 'organic' || (source !== 'Direct / Organic' && (s.includes('google') || s.includes('bing') || s.includes('organic')));
  if (filter === 'social') return medium === 'social' || ['meta', 'twitter', 'instagram', 'facebook'].some((k) => s.includes(k));
  if (filter === 'email') return medium === 'email' || s.includes('email') || s.includes('newsletter');
  if (filter === 'referral') return medium === 'referral';
  return true;
}

const isConversion = (name: string) => {
  const n = (name || '').toLowerCase();
  return n.includes('purchase') || n.includes('checkout_completed') || n.includes('signup');
};

type Session = { id: string; visitor: string; events: WebAnalyticsEvent[]; first: WebAnalyticsEvent };

export function groupSessions(events: WebAnalyticsEvent[]): Session[] {
  const map = new Map<string, WebAnalyticsEvent[]>();
  for (const e of events) {
    const key = e.sessionId || `anon:${e.anonymousId}`;
    const list = map.get(key);
    if (list) list.push(e);
    else map.set(key, [e]);
  }
  return [...map.entries()].map(([id, list]) => {
    const sorted = [...list].sort((a, b) => ts(a) - ts(b));
    return { id, visitor: sorted[0].anonymousId, events: sorted, first: sorted[0] };
  });
}

/** Keep the events of sessions that match every filter (by the session's first event). */
export function filterWebEvents(events: WebAnalyticsEvent[], f: WebAnalyticsFilters): WebAnalyticsEvent[] {
  if (!f.device && !f.browser && !f.source) return events;
  const keep = new Set(
    groupSessions(events)
      .filter((s) => {
        const dev = normalizeDevice(s.first.deviceType);
        const br = normalizeBrowser(s.first.browser);
        if (f.device && (dev || '').toLowerCase() !== f.device.toLowerCase()) return false;
        if (f.browser && !(br || '').toLowerCase().includes(f.browser.toLowerCase())) return false;
        if (f.source && !sourceMatches(sourceOf(s.first), f.source)) return false;
        return true;
      })
      .map((s) => s.id),
  );
  return events.filter((e) => keep.has(e.sessionId || `anon:${e.anonymousId}`));
}

const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 100) : 0);

function sessionStats(list: Session[]) {
  let bounces = 0;
  let duration = 0;
  for (const s of list) {
    const pageviews = s.events.filter((e) => e.eventName === 'pageview').length;
    if (pageviews <= 1) bounces++;
    duration += Math.min(MAX_SESSION_SEC, Math.max(0, Math.floor((ts(s.events[s.events.length - 1]) - ts(s.first)) / 1000)));
  }
  return {
    bounceRate: pct(bounces, list.length),
    avgDurationSec: list.length ? Math.round(duration / list.length) : 0,
  };
}

function bucketKey(d: Date, hourly: boolean, multiDay: boolean): string {
  const day = `${d.toLocaleString('default', { month: 'short' })} ${d.getDate()}`;
  if (!hourly) return day;
  const hour = `${String(d.getHours()).padStart(2, '0')}:00`;
  return multiDay ? `${day} ${hour}` : hour;
}

export function emptyWebAnalyticsMetrics(): WebAnalyticsMetrics {
  return {
    activeVisitorsNow: 0, totalPageviews: 0, totalSessions: 0, uniqueVisitors: 0, avgSessionDurationSec: 0,
    bounceRatePercent: 0, pagesPerSession: 0,
    newVsReturning: { newPercent: 0, returningPercent: 0, newCount: 0, returningCount: 0 },
    pageviewsDelta: 0, sessionsDelta: 0, visitorsDelta: 0,
    timeSeries: [], topPages: [], trafficSources: [], utmBreakdown: [], actionableInsights: [],
    devices: [], browsers: [], countries: [], cities: [], regions: [], customEvents: [],
  };
}

export function computeWebAnalyticsMetrics(
  events: WebAnalyticsEvent[],
  range: { from: Date; to: Date },
  activeVisitorsNow = 0,
): WebAnalyticsMetrics {
  const inRange = events.filter((e) => ts(e) >= range.from.getTime() && ts(e) <= range.to.getTime());
  const out = emptyWebAnalyticsMetrics();
  out.activeVisitorsNow = activeVisitorsNow;

  // Time series buckets exist even with no events, so the chart shows the range.
  const DAY = 86_400_000;
  const hourly = range.to.getTime() - range.from.getTime() <= 2 * DAY;
  const multiDay = hourly && range.from.toDateString() !== range.to.toDateString();
  const series = new Map<string, { pageviews: number; visitors: Set<string>; sessions: Set<string> }>();
  const start = new Date(range.from);
  if (hourly) start.setMinutes(0, 0, 0);
  else start.setHours(0, 0, 0, 0);
  for (let t = start.getTime(), i = 0; t <= range.to.getTime() && i < 400; i++) {
    const d = new Date(t);
    series.set(bucketKey(d, hourly, multiDay), { pageviews: 0, visitors: new Set(), sessions: new Set() });
    if (hourly) t += 3_600_000;
    else { d.setDate(d.getDate() + 1); t = d.getTime(); }
  }
  for (const e of inRange) {
    const b = series.get(bucketKey(new Date(e.serverTimestamp), hourly, multiDay));
    if (!b) continue;
    if (e.eventName === 'pageview') b.pageviews++;
    b.visitors.add(e.anonymousId);
    b.sessions.add(e.sessionId);
  }
  out.timeSeries = [...series.entries()].map(([time, v]) => ({ time, pageviews: v.pageviews, visitors: v.visitors.size, sessions: v.sessions.size }));
  if (!inRange.length) return out;

  const sessions = groupSessions(inRange);
  const pageviews = inRange.filter((e) => e.eventName === 'pageview');
  const visitors = new Map<string, number>();
  for (const s of sessions) visitors.set(s.visitor, (visitors.get(s.visitor) ?? 0) + 1);
  const all = sessionStats(sessions);

  out.totalPageviews = pageviews.length;
  out.totalSessions = sessions.length;
  out.uniqueVisitors = new Set(inRange.map((e) => e.anonymousId)).size;
  out.avgSessionDurationSec = all.avgDurationSec;
  out.bounceRatePercent = all.bounceRate;
  out.pagesPerSession = Number((pageviews.length / sessions.length).toFixed(1));
  const returning = [...visitors.values()].filter((n) => n > 1).length;
  const newCount = Math.max(0, visitors.size - returning);
  out.newVsReturning = {
    newCount, returningCount: returning,
    newPercent: pct(newCount, visitors.size), returningPercent: visitors.size ? 100 - pct(newCount, visitors.size) : 0,
  };

  // Pages: views + unique viewers; bounce rate of sessions that landed on the page.
  const pages = new Map<string, { views: number; viewers: Set<string>; dwell: number; dwellCount: number; landings: Session[] }>();
  const page = (p: string) => {
    let v = pages.get(p);
    if (!v) { v = { views: 0, viewers: new Set(), dwell: 0, dwellCount: 0, landings: [] }; pages.set(p, v); }
    return v;
  };
  for (const e of pageviews) {
    const v = page(e.path || '/');
    v.views++;
    v.viewers.add(e.anonymousId);
    const dwell = (e.properties as Record<string, unknown> | undefined)?.dwell_time_sec;
    if (typeof dwell === 'number') { v.dwell += dwell; v.dwellCount++; }
  }
  for (const s of sessions) {
    const landing = s.events.find((e) => e.eventName === 'pageview');
    if (landing) page(landing.path || '/').landings.push(s);
  }
  out.topPages = [...pages.entries()]
    .filter(([, v]) => v.views > 0)
    .map(([path, v]) => ({
      path, pageviews: v.views, uniqueVisitors: v.viewers.size,
      avgTimeOnPageSec: v.dwellCount ? Math.round(v.dwell / v.dwellCount) : 0,
      bounceRate: sessionStats(v.landings).bounceRate,
    }))
    .sort((a, b) => b.pageviews - a.pageviews)
    .slice(0, 10);

  // Sources and UTM campaigns, per session.
  const bySource = new Map<string, { medium: string; campaigns: Set<string>; sessions: Session[] }>();
  const byUtm = new Map<string, { campaign: string; source: string; medium: string; sessions: Session[] }>();
  for (const s of sessions) {
    const src = sourceOf(s.first);
    const a = bySource.get(src.source) ?? { medium: src.medium, campaigns: new Set<string>(), sessions: [] };
    a.sessions.push(s);
    if (src.campaign !== '—') a.campaigns.add(src.campaign);
    bySource.set(src.source, a);
    const key = `${src.campaign}|${src.source}|${src.medium}`;
    const u = byUtm.get(key) ?? { ...src, sessions: [] };
    u.sessions.push(s);
    byUtm.set(key, u);
  }
  out.trafficSources = [...bySource.entries()]
    .map(([source, v]) => ({
      source, medium: v.medium,
      campaign: v.campaigns.size === 0 ? '—' : v.campaigns.size === 1 ? [...v.campaigns][0] : `${v.campaigns.size} campaigns`,
      sessions: v.sessions.length,
      conversionRate: Number(((v.sessions.filter((s) => s.events.some((e) => isConversion(e.eventName))).length / v.sessions.length) * 100).toFixed(1)),
    }))
    .sort((a, b) => b.sessions - a.sessions);
  out.utmBreakdown = [...byUtm.values()]
    .map((u): UtmCampaignMetric => ({ campaign: u.campaign, source: u.source, medium: u.medium, sessions: u.sessions.length, ...sessionStats(u.sessions) }))
    .sort((a, b) => b.sessions - a.sessions);

  // Devices and browsers: share of sessions.
  const devices = new Map<string, number>();
  const browsers = new Map<string, number>();
  for (const s of sessions) {
    const d = normalizeDevice(s.first.deviceType);
    if (d) devices.set(d, (devices.get(d) ?? 0) + 1);
    const b = normalizeBrowser(s.first.browser);
    if (b) browsers.set(b, (browsers.get(b) ?? 0) + 1);
  }
  const share = (m: Map<string, number>) => [...m.entries()].map(([name, count]) => ({ name, count, percentage: pct(count, sessions.length) })).sort((a, b) => b.count - a.count);
  out.devices = share(devices);
  out.browsers = share(browsers);

  // Geography: only real values, share of visitors.
  const geo = <K extends string>(key: (e: WebAnalyticsEvent) => [string, Record<K, string>] | null) => {
    const m = new Map<string, { fields: Record<K, string>; visitors: Set<string> }>();
    for (const e of inRange) {
      const k = key(e);
      if (!k) continue;
      const v = m.get(k[0]) ?? { fields: k[1], visitors: new Set<string>() };
      v.visitors.add(e.anonymousId);
      m.set(k[0], v);
    }
    return [...m.entries()].map(([id, v]) => ({ id, ...v.fields, visitors: v.visitors.size, percentage: pct(v.visitors.size, out.uniqueVisitors) })).sort((a, b) => b.visitors - a.visitors);
  };
  out.countries = geo((e) => (e.countryCode && e.countryName ? [e.countryCode, { code: e.countryCode, name: e.countryName }] : null))
    .map(({ code, name, visitors: v, percentage }) => ({ code, name, visitors: v, percentage }));
  out.cities = geo((e) => (e.city && e.countryName ? [`${e.city}|${e.countryCode || 'XX'}`, { city: e.city, country: e.countryName }] : null))
    .map(({ city, country, visitors: v, percentage }) => ({ city, country, visitors: v, percentage }));
  out.regions = geo((e) => {
    const p = (e.properties as Record<string, unknown> | undefined) ?? {};
    const region = (p.region || p.state) as string | undefined;
    return region && e.countryName ? [`${region}|${e.countryCode || 'XX'}`, { region: String(region), country: e.countryName }] : null;
  }).map(({ region, country, visitors: v, percentage }) => ({ region, country, visitors: v, percentage }));

  // Custom events.
  const custom = new Map<string, { count: number; users: Set<string>; last: string }>();
  for (const e of inRange) {
    if (e.eventName === 'pageview') continue;
    const c = custom.get(e.eventName) ?? { count: 0, users: new Set<string>(), last: e.serverTimestamp };
    c.count++;
    c.users.add(e.anonymousId);
    if (ts(e) >= new Date(c.last).getTime()) c.last = e.serverTimestamp;
    custom.set(e.eventName, c);
  }
  out.customEvents = [...custom.entries()].map(([eventName, c]) => ({ eventName, count: c.count, uniqueUsers: c.users.size, lastFiredAt: c.last })).sort((a, b) => b.count - a.count);

  // Insights: observations from the data only — no invented impact numbers.
  const insights: ActionableInsight[] = [];
  const mobile = sessions.filter((s) => normalizeDevice(s.first.deviceType) === 'Mobile');
  const mobileBounce = sessionStats(mobile).bounceRate;
  if (mobile.length >= 10 && mobileBounce > 40) {
    insights.push({
      id: 'ins_mobile_bounce', type: 'warning', title: 'High mobile bounce rate',
      description: `${mobileBounce}% of ${mobile.length} mobile sessions viewed only one page (site average ${all.bounceRate}%).`,
      action: 'Check mobile layout and load speed on your top landing pages.',
      impactMetric: `${mobile.length} mobile sessions`,
    });
  }
  if (out.topPages.length) {
    const top = out.topPages[0];
    insights.push({
      id: 'ins_top_page', type: 'opportunity', title: `Top page: ${top.path}`,
      description: `${top.path} has ${pct(top.pageviews, out.totalPageviews)}% of all pageviews in this period.`,
      action: 'Make sure this page has a clear call to action or sign-up form.',
      impactMetric: `${top.pageviews} pageviews`,
    });
  }
  out.actionableInsights = insights;
  return out;
}
