// Run: node --test apps/web/tests/web-analytics-metrics.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeWebAnalyticsMetrics, filterWebEvents } from '../src/lib/web-analytics-metrics.ts';
import type { WebAnalyticsEvent } from '../src/lib/web-analytics-types.ts';

let seq = 0;
const ev = (p: Partial<WebAnalyticsEvent> & { at: string }): WebAnalyticsEvent => ({
  id: String(++seq), tenantId: 't', environment: 'production', siteId: 's', eventId: `e${seq}`,
  sessionId: 's1', anonymousId: 'v1', eventName: 'pageview', url: 'https://x.test/', path: '/',
  hostname: 'x.test', referrer: null, referrerDomain: null, utmSource: null, utmMedium: null, utmCampaign: null,
  utmContent: null, utmTerm: null, pageTitle: '', screenResolution: '', viewportSize: '', language: '', timezone: '',
  userAgent: '', deviceType: 'desktop', browser: 'Chrome', os: 'Other', countryCode: null, countryName: null, city: null,
  ipHash: '', isBot: false, properties: {}, clientTimestamp: p.at, serverTimestamp: p.at, ...p,
});

const range = { from: new Date('2026-11-20T00:00:00Z'), to: new Date('2026-11-27T23:59:59Z') };

const sample = () => [
  // session 1: desktop, google, 2 pageviews over 2 minutes, then a purchase
  ev({ at: '2026-11-25T10:00:00Z', sessionId: 's1', anonymousId: 'v1', path: '/', utmSource: 'google', utmCampaign: 'diwali' }),
  ev({ at: '2026-11-25T10:02:00Z', sessionId: 's1', anonymousId: 'v1', path: '/shoes' }),
  ev({ at: '2026-11-25T10:03:00Z', sessionId: 's1', anonymousId: 'v1', eventName: 'purchase' }),
  // session 2: same visitor returns on mobile, bounces on /shoes
  ev({ at: '2026-11-26T09:00:00Z', sessionId: 's2', anonymousId: 'v1', path: '/shoes', deviceType: 'mobile', browser: 'Safari' }),
  // session 3: new visitor, mobile, direct, bounce on /
  ev({ at: '2026-11-26T11:00:00Z', sessionId: 's3', anonymousId: 'v2', path: '/', deviceType: 'mobile', browser: 'Safari' }),
  // outside the range: must be ignored
  ev({ at: '2026-11-10T11:00:00Z', sessionId: 's9', anonymousId: 'v9', path: '/old' }),
];

test('totals, bounce and duration follow the definitions', () => {
  const m = computeWebAnalyticsMetrics(sample(), range);
  assert.equal(m.totalPageviews, 4);
  assert.equal(m.totalSessions, 3);
  assert.equal(m.uniqueVisitors, 2);
  assert.equal(m.bounceRatePercent, 67); // s2, s3 have one pageview
  assert.equal(m.avgSessionDurationSec, 60); // (180 + 0 + 0) / 3, no invented 15 s
  assert.deepEqual([m.newVsReturning.newCount, m.newVsReturning.returningCount], [1, 1]);
});

test('sources count sessions (not events), with real campaign names and conversion rate', () => {
  const m = computeWebAnalyticsMetrics(sample(), range);
  const google = m.trafficSources.find((s) => s.source === 'google');
  const direct = m.trafficSources.find((s) => s.source === 'Direct / Organic');
  assert.equal(google?.sessions, 1);
  assert.equal(google?.campaign, 'diwali');
  assert.equal(google?.conversionRate, 100);
  assert.equal(direct?.sessions, 2);
  assert.equal(direct?.campaign, '—');
  assert.ok(!m.trafficSources.some((s) => s.campaign === 'Active_Campaign'));
  assert.ok(!m.utmBreakdown.some((u) => u.campaign === 'Main_Funnel'));
});

test('page bounce rate is per landing page, not the site average copied', () => {
  const m = computeWebAnalyticsMetrics(sample(), range);
  const home = m.topPages.find((p) => p.path === '/');
  const shoes = m.topPages.find((p) => p.path === '/shoes');
  assert.equal(home?.bounceRate, 50); // s1 (no bounce) + s3 (bounce) landed on /
  assert.equal(shoes?.bounceRate, 100); // only s2 landed on /shoes
  assert.equal(shoes?.pageviews, 2);
});

test('devices are shares of sessions', () => {
  const m = computeWebAnalyticsMetrics(sample(), range);
  assert.deepEqual(m.devices.map((d) => [d.name, d.count, d.percentage]), [['Mobile', 2, 67], ['Desktop', 1, 33]]);
});

test('filters recompute numbers from matching sessions (no ratio scaling)', () => {
  const events = sample();
  const mobile = computeWebAnalyticsMetrics(filterWebEvents(events, { device: 'mobile' }), range);
  assert.equal(mobile.totalSessions, 2);
  assert.equal(mobile.totalPageviews, 2);
  assert.equal(mobile.bounceRatePercent, 100);
  const google = computeWebAnalyticsMetrics(filterWebEvents(events, { source: 'organic' }), range);
  assert.equal(google.totalSessions, 1);
  assert.equal(google.totalPageviews, 2);
});

test('hourly buckets over two days do not collide', () => {
  const r = { from: new Date(2026, 10, 26, 0, 0), to: new Date(2026, 10, 27, 23, 0) };
  const m = computeWebAnalyticsMetrics([
    ev({ at: new Date(2026, 10, 26, 14, 5).toISOString(), sessionId: 'a' }),
    ev({ at: new Date(2026, 10, 27, 14, 5).toISOString(), sessionId: 'b' }),
  ], r);
  assert.equal(m.timeSeries.length, 48);
  assert.equal(m.timeSeries.filter((b) => b.pageviews === 1).length, 2);
});

test('no invented impact percentages in insights', () => {
  const m = computeWebAnalyticsMetrics(sample(), range);
  assert.ok(m.actionableInsights.every((i) => !/%\s*(Conversion|Exit Rate) Potential/.test(i.impactMetric)));
});

test('empty range returns zeros with the range buckets', () => {
  const m = computeWebAnalyticsMetrics([], { from: new Date(2026, 10, 20), to: new Date(2026, 10, 27, 23, 59) });
  assert.equal(m.totalSessions, 0);
  assert.equal(m.timeSeries.length, 8);
});

test('referral filter matches normal referring domains (by derived medium)', () => {
  const events = [
    ev({ at: '2026-11-25T10:00:00Z', sessionId: 'r1', anonymousId: 'v7', referrerDomain: 'example.com' }),
    ev({ at: '2026-11-25T11:00:00Z', sessionId: 'd1', anonymousId: 'v8' }),
  ];
  const m = computeWebAnalyticsMetrics(filterWebEvents(events, { source: 'referral' }), range);
  assert.equal(m.totalSessions, 1);
  assert.equal(m.trafficSources[0]?.source, 'example.com');
});
