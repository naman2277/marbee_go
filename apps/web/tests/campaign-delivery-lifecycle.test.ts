// Run: node --test apps/web/tests/campaign-delivery-lifecycle.test.ts   (Node 23.6+ strips TypeScript types natively)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  deliveryNote,
  deliveryStage,
  emptyCounts,
  exclusionsByReason,
  foldDeliveryCounts,
  overlayDeliveries,
  recipientStatus,
  sendProgress,
  type CampaignDeliveryRow,
  type DeliveryCountRow,
} from '../src/lib/campaign-delivery-lifecycle.ts';

const D = 'd1';
const rows: DeliveryCountRow[] = [
  { delivery_id: D, status: 'excluded', reason: 'No active Web Push subscription', rule: 'Channel reachability', n: '3410' },
  { delivery_id: D, status: 'excluded', reason: 'On exclusion list', rule: 'Staff', n: 400 },
  { delivery_id: D, status: 'excluded', reason: 'On exclusion list', rule: 'Test accounts', n: 212 },
  { delivery_id: D, status: 'pending', reason: null, rule: null, n: 44000 },
];

function row(p: Partial<CampaignDeliveryRow> = {}): CampaignDeliveryRow {
  return {
    id: D, tenant_id: 't', environment: 'production', campaign_id: 'c', run_id: 'r', job_id: 'j', node_id: 'send', delivery_key: 'j:send',
    name: 'Push', channel: 'web_push', status: 'ready', stats: {}, content: { title: 'Hi' }, created_at: '2026-12-03T09:00:00Z',
    started_at: null, ready_at: '2026-12-03T09:02:00Z', confirmed_at: null, confirmed_by_name: null, cancelled_at: null,
    cancelled_by_name: null, completed_at: null, error: null, ...p,
  };
}

test('counts fold by status; targetable = targeted − excluded; numbers may arrive as strings (bigint)', () => {
  const c = foldDeliveryCounts(rows).get(D)!;
  assert.equal(c.targeted, 48022);
  assert.equal(c.excluded, 4022);
  assert.equal(c.pending, 44000);
  assert.equal(c.targetable, 44000);
  assert.equal(c.excludedByReason[0].reason, 'No active Web Push subscription');
});

test('exclusions group by reason, keeping every rule behind it, largest first', () => {
  const g = exclusionsByReason(foldDeliveryCounts(rows).get(D)!);
  assert.deepEqual(g.map((x) => [x.reason, x.n]), [['No active Web Push subscription', 3410], ['On exclusion list', 612]]);
  assert.deepEqual(g[1].rules, ['Staff', 'Test accounts']);
});

test('failed reasons are grouped for the "why sends failed" strip', () => {
  const c = foldDeliveryCounts([
    { delivery_id: D, status: 'sent', reason: null, rule: null, n: 90 },
    { delivery_id: D, status: 'failed', reason: 'Browser subscription expired', rule: null, n: 7 },
    { delivery_id: D, status: 'failed', reason: 'Browser subscription expired', rule: null, n: 3 },
  ]).get(D)!;
  assert.deepEqual(c.failedByReason, [{ reason: 'Browser subscription expired', n: 10 }]);
  assert.equal(sendProgress(c), 100);
});

test('unknown statuses fall back safely', () => {
  assert.equal(deliveryStage('weird'), 'preparing');
  assert.equal(deliveryStage(null), 'preparing');
  assert.equal(recipientStatus(undefined), 'pending');
});

test('status line per stage', () => {
  const c = foldDeliveryCounts(rows).get(D)!;
  const fmt = () => 'Dec 3, 09:02';
  assert.equal(deliveryNote(row(), c, fmt), 'Prepared Dec 3, 09:02 · waiting for Send now');
  assert.match(deliveryNote(row({ status: 'suppressing' }), c, fmt), /Checking 48,022 people/);
  assert.match(deliveryNote(row({ status: 'sending', confirmed_by_name: 'Naman', confirmed_at: 'x' }), c, fmt), /^Sent by Naman/);
  assert.match(deliveryNote(row({ status: 'failed', error: 'audience too large' }), c, fmt), /audience too large/);
});

const step = { key: 'j:send', status: 'completed', targeted: 0, sent: 0, failed: 0, lastRunAt: null as string | null };

test('a prepared delivery turns its Send step into "awaiting_send", never "completed with 0 sent"', () => {
  const counts = foldDeliveryCounts(rows);
  const [s] = overlayDeliveries([step], [row()], counts);
  assert.equal(s.status, 'awaiting_send');
  assert.equal(s.sent, 0);
  assert.equal(s.targeted, 44000);
});

test('sending wins over ready; sent/failed come from the people rows across deliveries', () => {
  const counts = foldDeliveryCounts([
    { delivery_id: 'a', status: 'sent', reason: null, rule: null, n: 10 },
    { delivery_id: 'a', status: 'failed', reason: 'x', rule: null, n: 2 },
    { delivery_id: 'b', status: 'sending', reason: null, rule: null, n: 5 },
  ]);
  const [s] = overlayDeliveries([step], [row({ id: 'a', status: 'sent', created_at: '2026-12-01T00:00:00Z' }), row({ id: 'b', status: 'sending' })], counts);
  assert.equal(s.status, 'running');
  assert.equal(s.sent, 10);
  assert.equal(s.failed, 2);
});

test('finished deliveries: partial when some failed; cancelled with nothing sent = not sent', () => {
  const counts = foldDeliveryCounts([
    { delivery_id: 'a', status: 'sent', reason: null, rule: null, n: 10 },
    { delivery_id: 'a', status: 'failed', reason: 'x', rule: null, n: 2 },
  ]);
  assert.equal(overlayDeliveries([step], [row({ id: 'a', status: 'sent' })], counts)[0].status, 'partial');
  assert.equal(overlayDeliveries([step], [row({ id: 'z', status: 'cancelled' })], new Map())[0].status, 'not_sent');
  assert.equal(overlayDeliveries([step], [row({ id: 'z', status: 'failed' })], new Map())[0].status, 'failed');
});

test('steps without a prepared delivery are left untouched', () => {
  const [s] = overlayDeliveries([{ ...step, key: 'other:send', sent: 7 }], [row()], new Map());
  assert.equal(s.sent, 7);
  assert.equal(s.status, 'completed');
  assert.deepEqual(emptyCounts().excludedByReason, []);
});

// Rows the workflow passed in that never became recipients are shown with the exclusions.
import { skippedRows, workflowRows } from '../src/lib/campaign-delivery-lifecycle.ts';

test('skippedRows lists anonymous, unknown and duplicate rows; ignores zero and junk', () => {
  assert.deepEqual(skippedRows(null), []);
  assert.deepEqual(skippedRows({ no_customer_id: 0, duplicates: 'x' }), []);
  const r = skippedRows({ rows: 27, no_customer_id: 24, not_a_customer: 1, duplicates: 1 });
  assert.deepEqual(r.map((x) => x.n), [24, 1, 1]);
  assert.match(r[0].reason, /No customer/);
});

test('workflowRows: stats.rows, or people plus skipped rows when rows is missing', () => {
  assert.equal(workflowRows({ rows: 27, no_customer_id: 26 }, { targeted: 1 }), 27);
  assert.equal(workflowRows({ no_customer_id: 26 }, { targeted: 1 }), 27);
  assert.equal(workflowRows(null, { targeted: 5 }), 5);
});

import { reconcileWebPushEngagement } from '../src/lib/campaign-delivery-lifecycle.ts';

test('Web Push delivered is per recipient, never more than sent; device failures not double counted', () => {
  const eng = { delivered: 23, failed: 4, opened: 2, byChannel: { web_push: { delivered: 21, failed: 3, opened: 2 }, email: { delivered: 2, failed: 1 } } };
  const r = reconcileWebPushEngagement(eng, { sent: 20, failed: 3 });
  assert.equal(r.delivered, 22); // 2 email + 20 web push recipients
  assert.equal(r.failed, 1); // the email failure; web push failures come from the delivery rows
  assert.equal(r.opened, 2);
  assert.deepEqual(r.byChannel.web_push, { delivered: 20, failed: 3, opened: 2 });
  assert.equal(reconcileWebPushEngagement(eng, null), eng);
});

import { deliveryFunnel, deliveryInsights, foldDeliveryCounts as fold2, DELETABLE_STAGES } from '../src/lib/campaign-delivery-lifecycle.ts';

test('funnel: 30 rows → 27 people → 9 targetable (the DLV-072A88 case)', () => {
  const c = fold2([
    { delivery_id: 'd', status: 'pending', reason: null, rule: null, n: 9 },
    { delivery_id: 'd', status: 'excluded', reason: 'Browser unsubscribed or token expired', rule: 'Channel reachability', n: 18 },
  ]).get('d')!;
  const stats = { rows: 30, duplicates: 3 };
  const f = deliveryFunnel(stats, c, 'ready');
  assert.deepEqual(f.map((s) => [s.key, s.n, s.drop?.n ?? 0]), [['rows', 30, 0], ['people', 27, 3], ['targetable', 9, 18]]);
  const ins = deliveryInsights(stats, c, 'ready');
  assert.equal(ins[0].title, '30% reach');
  assert.equal(ins[0].tone, 'warn');
  assert.match(ins[1].title, /Biggest loss: Browser unsubscribed/);
  assert.match(ins[1].text, /67% of people/);
  assert.match(ins[2].title, /3 duplicate rows/);
});

test('funnel adds Sent once sending; insights report delivery rate and top failure', () => {
  const c = fold2([
    { delivery_id: 'd', status: 'sent', reason: null, rule: null, n: 8 },
    { delivery_id: 'd', status: 'failed', reason: 'Token not registered', rule: null, n: 2 },
  ]).get('d')!;
  const f = deliveryFunnel({ rows: 10 }, c, 'sent');
  assert.deepEqual(f.at(-1), { key: 'sent', label: 'Sent', n: 8, hint: 'Accepted by the push service', drop: { n: 2, label: 'failed' } });
  const ins = deliveryInsights({ rows: 10 }, c, 'sent');
  assert.ok(ins.some((i) => i.title === '80% delivered' && i.tone === 'warn'));
  assert.ok(ins.some((i) => i.title === 'Top failure: Token not registered'));
});

test('only never-sent deliveries are deletable', () => {
  assert.deepEqual(['preparing', 'suppressing', 'ready', 'sending', 'sent', 'cancelled', 'failed'].filter((s) => DELETABLE_STAGES.has(s as never)), ['ready', 'cancelled', 'failed']);
});
