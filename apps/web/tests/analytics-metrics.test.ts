// Run: node --test apps/web/tests/   (Node 23.6+ strips TypeScript types natively)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays, attempted, campaignSent, dayInZone, rangeDays, withUniqueEngaged, byChannel, dailySeries, dayRange, deliveryRate, deltaPercent, engagementRate,
  conversionRate, clickRate, filterRowsByDay, splitPeriods, sumCounts, summarizeCampaignRows,
  type CampaignEngagementRow, type DailyChannelRow,
} from '../src/lib/analytics-metrics.ts';

const row = (day: string, channel: string, p: Partial<DailyChannelRow>): DailyChannelRow => ({
  day, channel, sent: 0, delivered: 0, failed: 0, opened: 0, clicked: 0, engaged: 0, converted: 0, ...p,
});

test('sent counts web push outcomes when no "sent" row exists', () => {
  assert.equal(attempted({ sent: 0, delivered: 8, failed: 2 }), 10);
  assert.equal(attempted({ sent: 10, delivered: 7, failed: 1 }), 10); // email-style: sent first, outcomes later
  assert.equal(attempted({ sent: 1, delivered: 1, failed: 0 }), 1); // trigger path logs both: no double count
});

test('engaged is the unique column, not opened + clicked', () => {
  const c = sumCounts([row('2026-11-27', 'email', { sent: 10, delivered: 10, opened: 4, clicked: 3, engaged: 4 })]);
  assert.equal(c.engaged, 4);
  assert.equal(engagementRate(c), 40);
  assert.ok((engagementRate(c) ?? 0) <= 100);
});

test('rates use delivered as the base and are null without a base', () => {
  const c = sumCounts([row('2026-11-27', 'web_push', { delivered: 50, failed: 50, clicked: 5, engaged: 5, converted: 2 })]);
  assert.equal(c.sent, 100);
  assert.equal(deliveryRate(c), 50);
  assert.equal(clickRate(c), 10);
  assert.equal(conversionRate(c), 4);
  assert.equal(deliveryRate(sumCounts([])), null);
  assert.equal(conversionRate(sumCounts([])), null);
});

test('delta is null when the previous period is zero (no fake +100%)', () => {
  assert.equal(deltaPercent(5, 0), null);
  assert.equal(deltaPercent(0, 0), null);
  assert.equal(deltaPercent(150, 100), 50);
  assert.equal(deltaPercent(50, 100), -50);
});

test('day arithmetic is pure calendar math (month/year/leap boundaries)', () => {
  assert.equal(addDays('2026-11-30', 1), '2026-12-01');
  assert.equal(addDays('2026-01-01', -1), '2025-12-31');
  assert.equal(addDays('2028-02-28', 1), '2028-02-29');
  assert.deepEqual(dayRange('2026-11-29', '2026-12-01'), ['2026-11-29', '2026-11-30', '2026-12-01']);
  assert.throws(() => addDays('27/11/2026', 1));
});

test('periods split on the server day, today included', () => {
  const rows = [
    row('2026-11-27', 'email', { sent: 1 }), // today
    row('2026-11-21', 'email', { sent: 2 }), // first day of 7-day period
    row('2026-11-20', 'email', { sent: 4 }), // previous period
    row('2026-11-14', 'email', { sent: 8 }), // first day of previous period
    row('2026-11-13', 'email', { sent: 16 }), // outside both
  ];
  const { current, previous } = splitPeriods(rows, '2026-11-27', 7);
  assert.equal(sumCounts(current).sent, 3);
  assert.equal(sumCounts(previous).sent, 12);
});

test('daily series fills gaps and keys on the server day', () => {
  const s = dailySeries([row('2026-11-27', 'email', { sent: 3, engaged: 1 }), row('2026-11-25', 'sms', { delivered: 2 })], '2026-11-27', 3);
  assert.deepEqual(s.map((x) => [x.date, x.sent, x.engaged]), [['2026-11-25', 2, 0], ['2026-11-26', 0, 0], ['2026-11-27', 3, 1]]);
});

test('channels are summed per channel and sorted by sent', () => {
  const ch = byChannel([
    row('2026-11-26', 'email', { sent: 1 }), row('2026-11-27', 'email', { sent: 1 }),
    row('2026-11-27', 'web_push', { delivered: 5 }),
  ]);
  assert.deepEqual(ch.map((c) => [c.channel, c.sent]), [['web_push', 5], ['email', 2]]);
});

test('campaign summary: unique opens/clicks, revenue, logged sends only', () => {
  const C = 'c1';
  const rows: CampaignEngagementRow[] = [
    { campaign_id: C, channel: 'web_push', day: '2026-11-27', event: 'delivered', events: 90, messages: 90, revenue: 0 },
    { campaign_id: C, channel: 'web_push', day: '2026-11-27', event: 'failed', events: 10, messages: 10, revenue: 0 },
    { campaign_id: C, channel: 'web_push', day: '2026-11-27', event: 'clicked', events: 12, messages: 9, revenue: 0 },
    { campaign_id: C, channel: 'email', day: '2026-11-26', event: 'sent', events: 20, messages: 20, revenue: 0 },
    { campaign_id: C, channel: 'email', day: '2026-11-26', event: 'converted', events: 2, messages: 2, revenue: 2999 },
  ];
  const s = summarizeCampaignRows(rows)[C];
  assert.equal(s.sent, 20); // pipeline records_out already covers push sends; no double count
  assert.equal(s.byChannel.web_push.sent, undefined);
  assert.equal(s.delivered, 90);
  assert.equal(s.clicked, 9);
  assert.equal(s.converted, 2);
  assert.equal(s.revenue, 2999);
  assert.equal(filterRowsByDay(rows, '2026-11-27', null).length, 3);
  assert.equal(filterRowsByDay(rows, null, '2026-11-26').length, 2);
});

test('campaign sent is never below delivered + failed, and never double counts pipeline sends', () => {
  assert.equal(campaignSent(0, { delivered: 5 }), 5); // push-only campaign: was "Sent 0 / Delivered 5"
  assert.equal(campaignSent(100, { delivered: 90, failed: 10 }), 100); // pipeline push send: not 200
  assert.equal(campaignSent(20, { sent: 5, delivered: 3 }), 25);
});

test('days follow the workspace zone, not the browser', () => {
  const at = '2026-11-26T20:00:00Z'; // 01:30 IST on 27 Nov, 00:00 GST on 27 Nov, 26 Nov in UTC
  assert.equal(dayInZone(at, 'Asia/Kolkata'), '2026-11-27');
  assert.equal(dayInZone(at, 'UTC'), '2026-11-26');
  assert.equal(dayInZone(at, 'Asia/Dubai'), '2026-11-27');
});

test('range pickers become whole workspace days', () => {
  assert.deepEqual(rangeDays('today', '2026-12-02'), { from: '2026-12-02', to: '2026-12-02' });
  assert.deepEqual(rangeDays('7d', '2026-12-02'), { from: '2026-11-26', to: '2026-12-02' });
  assert.deepEqual(rangeDays('30d', '2026-12-02'), { from: '2026-11-03', to: '2026-12-02' });
  assert.deepEqual(rangeDays('custom', '2026-12-02', '2026-11-01', '2026-11-05'), { from: '2026-11-01', to: '2026-11-05' });
  assert.deepEqual(rangeDays('all', '2026-12-02'), { from: null, to: null });
});

test('period engaged comes from the server-side unique count, not summed daily uniques', () => {
  const twoDays = sumCounts([
    row('2026-12-01', 'email', { delivered: 1, engaged: 1 }), // opened on day 1
    row('2026-12-02', 'email', { engaged: 1 }), // clicked on day 2 (same message)
  ]);
  assert.equal(twoDays.engaged, 2);
  assert.equal(withUniqueEngaged(twoDays, { email: 1 }).engaged, 1);
  assert.equal(withUniqueEngaged(twoDays, { email: 1, web_push: 3 }, 'web_push').engaged, 3);
  assert.equal(withUniqueEngaged(twoDays, undefined).engaged, 2); // older server: unchanged
});
