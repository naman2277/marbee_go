// Run: node --test apps/web/tests/campaign-launch.test.ts   (Node 23.6+ strips TypeScript types natively)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  campaignAttention,
  campaignStatusReason,
  channelReadiness,
  deliveryState,
  deriveCampaignStatus,
  isPreviewRun,
  launchChecklist,
  nodeRunOutcome,
  type LaunchDelivery,
  type LaunchJourney,
  type LaunchWorkflow,
} from '../src/lib/campaign-launch.ts';

const NOW = Date.parse('2026-12-02T10:00:00Z');
const DAY = 86_400_000;
const iso = (offsetDays: number) => new Date(NOW + offsetDays * DAY).toISOString();

const approved = { status: 'approved' as const, by: 'Naman', at: iso(-1) };

function journey(p: Partial<LaunchJourney> & { approvals?: Record<string, unknown>; cancelled_at?: string } = {}): LaunchJourney {
  const { approvals, cancelled_at, ...rest } = p;
  return { status: 'draft', starts_at: null, ends_at: null, settings: { campaign: { approvals, cancelled_at } }, ...rest };
}

function delivery(p: Partial<LaunchDelivery> = {}): LaunchDelivery {
  return { key: 'job1:send', name: 'nn — Email', jobId: 'job1', channel: 'email', channelLabel: 'Email', status: 'not_run', sent: 0, failed: 0, audience: null, lastRunAt: null, ...p };
}

function workflow(deliveries: LaunchDelivery[], p: Partial<LaunchWorkflow> = {}, pipeline: Partial<LaunchWorkflow['pipeline']> = {}): LaunchWorkflow {
  return { pipeline: { id: 'job1', name: 'nn — Targeting', schedule_cron: null, ...pipeline }, lastRun: null, deliveries, ...p };
}

const both = (key = 'job1:send') => ({ [key]: { content: approved, targeting: approved } });
const opts = { now: NOW };

// ─── Campaign status = the campaign's own lifecycle (D-033) ───────────

test('not launched → Draft, whatever its workflows and deliveries do', () => {
  assert.equal(deriveCampaignStatus(journey(), [], opts), 'draft');
  const running = workflow([delivery({ status: 'running' })], { lastRun: { status: 'running', started_at: iso(0) } });
  assert.equal(deriveCampaignStatus(journey(), [running], opts), 'draft');
});

test('launched → Live within its dates, never Sending / Failed / Ready to send / In review', () => {
  const j = journey({ status: 'published', starts_at: iso(-1), ends_at: iso(5) });
  const cases: LaunchWorkflow[][] = [
    [],
    [workflow([delivery()], { lastRun: { status: 'running', started_at: iso(0) } })],
    [workflow([delivery()], { lastRun: { status: 'failed', started_at: iso(0) } })],
    [workflow([delivery({ channel: 'web_push', status: 'awaiting_send' })])],
    [workflow([delivery({ status: 'completed', sent: 120 })])],
    [workflow([delivery()], {}, { schedule_cron: '0 9 * * *', schedule_enabled: true, next_run_at: iso(1) })],
  ];
  for (const ws of cases) assert.equal(deriveCampaignStatus(j, ws, opts), 'live');
  assert.equal(deriveCampaignStatus(journey({ status: 'published' }), [], opts), 'live');
});

test('launched with a start date ahead → Scheduled; end date passed → Completed', () => {
  assert.equal(deriveCampaignStatus(journey({ status: 'published', starts_at: iso(3) }), [], opts), 'scheduled');
  const ended = journey({ status: 'published', ends_at: iso(-2) });
  assert.equal(deriveCampaignStatus(ended, [workflow([delivery()], { lastRun: { status: 'failed', started_at: iso(-3) } })], opts), 'completed');
  assert.match(campaignStatusReason(ended, 'completed', [workflow([delivery()])], opts), /Nothing was sent/);
  const sent = [workflow([delivery({ status: 'completed', sent: 40 })])];
  assert.match(campaignStatusReason(ended, 'completed', sent, opts), /40 sent in total/);
});

test('archived, cancelled and paused win over dates', () => {
  assert.equal(deriveCampaignStatus(journey({ status: 'archived' }), [], opts), 'archived');
  assert.equal(deriveCampaignStatus(journey({ status: 'published', cancelled_at: iso(-1) }), [], opts), 'cancelled');
  assert.equal(deriveCampaignStatus(journey({ status: 'paused', ends_at: iso(-2) }), [], opts), 'paused');
});

test('reasons say what happens next', () => {
  const live = journey({ status: 'published', ends_at: iso(5) });
  assert.match(campaignStatusReason(live, 'live', [], { ...opts, fmt: () => 'Dec 7' }), /^Runs until Dec 7. .*Send now/);
  assert.match(campaignStatusReason(journey(), 'draft', [], opts), /Add a workflow with a Send step/);
  assert.match(campaignStatusReason(journey(), 'draft', [workflow([delivery()])], opts), /Run now \(or Schedule run\) launches it/);
  assert.match(campaignStatusReason(journey({ status: 'published', starts_at: iso(3) }), 'scheduled', [], { ...opts, fmt: () => 'Dec 5' }), /starts Dec 5/);
});

// ─── Needs attention: workflow / delivery problems, beside the status ─

test('attention: deliveries waiting for Send now, approval first', () => {
  const push = delivery({ channel: 'web_push', channelLabel: 'Web Push', status: 'awaiting_send' });
  const a = campaignAttention(journey({ status: 'published' }), [workflow([push])], opts);
  assert.equal(a?.kind, 'approval');
  assert.match(a!.text, /1 prepared delivery needs content approval/);
  const b = campaignAttention(journey({ status: 'published', approvals: both() }), [workflow([push])], opts);
  assert.equal(b?.kind, 'awaiting_send');
  assert.match(b!.text, /1 delivery is prepared and waiting for Send now/);
});

test('attention: a failed run or delivery; nothing when all is well', () => {
  const failed = workflow([delivery()], { lastRun: { status: 'failed', started_at: iso(0) } });
  assert.equal(campaignAttention(journey({ status: 'published' }), [failed], opts)?.kind, 'failed');
  assert.equal(campaignAttention(journey({ status: 'published' }), [workflow([delivery({ status: 'failed' })])], opts)?.kind, 'failed');
  assert.equal(campaignAttention(journey({ status: 'published' }), [workflow([delivery({ status: 'completed', sent: 3 })])], opts), null);
});

// ─── Run outcomes ─────────────────────────────────────────────────────

test('a skipped send step never counts as sent', () => {
  const o = nodeRunOutcome({ state: 'skipped', records_in: 5000, records_out: 5000, records_failed: 0 });
  assert.deepEqual(o, { status: 'not_sent', targeted: 0, sent: 0, failed: 0 });
  const d = delivery({ status: 'not_sent', audience: 5000, lastRunAt: iso(-1) });
  assert.equal(deliveryState(d, { content: approved, targeting: approved }).key, 'not_sent');
});

test('node run outcomes', () => {
  assert.equal(nodeRunOutcome({ state: 'succeeded', records_in: 10, records_out: 10, records_failed: 0 }).status, 'completed');
  assert.deepEqual(nodeRunOutcome({ state: 'succeeded', records_in: 10, records_out: 7, records_failed: 3 }), { status: 'partial', targeted: 10, sent: 7, failed: 3 });
  assert.equal(nodeRunOutcome({ state: 'succeeded', records_in: 10, records_out: 0, records_failed: 10 }).status, 'failed');
  assert.equal(nodeRunOutcome({ state: 'failed', records_in: 10, records_out: 0, records_failed: 0 }).failed, 10);
  assert.equal(nodeRunOutcome({ state: 'running', records_in: 10, records_out: 4, records_failed: 0 }).sent, 0);
  assert.equal(nodeRunOutcome({ state: 'pending', records_in: 0, records_out: 0, records_failed: 0 }).status, 'not_run');
});

test('preview and dry-run runs are not real sends', () => {
  assert.equal(isPreviewRun({ run_mode: 'dry_run' }), true);
  assert.equal(isPreviewRun({ run_mode: 'preview' }), true);
  assert.equal(isPreviewRun({ run_mode: 'full' }), false);
  assert.equal(isPreviewRun({}), false);
});

test('channel readiness', () => {
  assert.equal(channelReadiness('push').ready, true);
  assert.equal(channelReadiness('push', 'pipeline', { provider: 'apns' }).ready, false);
  assert.equal(channelReadiness('email').ready, false);
});

// ─── Delivery state sequence ──────────────────────────────────────────

test('delivery approval (D-030): content only, then channel; targeting approval is retired', () => {
  const d = delivery();
  const pending = { status: 'pending' as const };
  assert.match(deliveryState(d, { content: pending, targeting: pending }).reason, /Approve the content/);
  assert.equal(deliveryState(d, { content: approved, targeting: pending }).key, 'blocked');
  assert.equal(deliveryState(d, { content: approved, targeting: approved }).key, 'blocked');
  assert.equal(deliveryState(d, { content: { status: 'rejected' }, targeting: pending }).key, 'rejected');
  assert.equal(deliveryState(d, { content: approved, targeting: { status: 'rejected' } }).key, 'blocked');
});

test('a prepared delivery waiting for Send now: step "Ready to send"', () => {
  const push = delivery({ channel: 'web_push', channelLabel: 'Web Push', status: 'awaiting_send' });
  assert.equal(deliveryState(push, { content: approved, targeting: { status: 'pending' } }).key, 'awaiting_send');
});

test('a step changed since its approval needs approving again', () => {
  const push = delivery({ channel: 'push', channelLabel: 'Push', audience: 5 });
  const st = deliveryState(push, { content: { status: 'pending', stale: true }, targeting: approved });
  assert.equal(st.key, 'to_approve');
  assert.match(st.reason, /changed after it was approved/);
});

test('a scheduled send shows on the step', () => {
  const push = delivery({ channel: 'push', channelLabel: 'Push', audience: 5 });
  const st = deliveryState(push, { content: approved, targeting: approved }, () => 'Dec 4', iso(2));
  assert.equal(st.key, 'scheduled');
  assert.match(st.reason, /^Scheduled: runs Dec 4/);
});

// ─── Launch checklist ─────────────────────────────────────────────────

test('checklist for "nn": email blocked, audience not counted; content approval never blocks (approved per delivery)', () => {
  const { items, ready, firstOpen } = launchChecklist(journey({ status: 'published' }), [workflow([delivery()])], opts);
  assert.equal(ready, false);
  const by = Object.fromEntries(items.map((i) => [i.id, i]));
  assert.equal(by.deliveries.state, 'done');
  assert.equal(by.channels.state, 'blocked');
  assert.equal(by.channels.label, 'Email provider not configured');
  assert.deepEqual(by.channels.fix, { kind: 'href', href: '/settings/email-domains', label: 'Email domains' });
  assert.equal(by.content.state, 'done');
  assert.match(by.content.detail, /Approved on each prepared delivery/);
  assert.equal(by.targeting, undefined); // retired (D-030)
  assert.equal(by.audience.state, 'todo');
  assert.deepEqual(by.audience.fix, { kind: 'count', key: 'job1:send' });
  assert.equal(by.schedule.state, 'done');
  assert.equal(firstOpen?.id, 'channels');
});

test('checklist with no deliveries points to Targeting first', () => {
  const { firstOpen, items } = launchChecklist(journey(), [], opts);
  assert.equal(firstOpen?.id, 'deliveries');
  assert.deepEqual(firstOpen?.fix, { kind: 'tab', tab: 'targeting' });
  assert.equal(items.length, 5);
});

test('a count of zero people blocks launch', () => {
  const d = delivery({ audience: 0 });
  const { items } = launchChecklist(journey({ approvals: both() }), [workflow([d])], opts);
  assert.equal(items.find((i) => i.id === 'audience')?.state, 'blocked');
});

test('push, counted → ready to run even before content approval', () => {
  const push = delivery({ channel: 'push', channelLabel: 'Push', audience: 120 });
  const { ready, items } = launchChecklist(journey(), [workflow([push])], opts);
  assert.equal(ready, true);
  assert.equal(items.find((i) => i.id === 'schedule')?.detail, 'Choose Run now or Schedule run. Each delivery then waits for your Send now.');
});

test('a workflow schedule: every run prepares a delivery that waits for Send now', () => {
  const d = delivery({ channel: 'push', channelLabel: 'Push', audience: 3 });
  const cron = workflow([d], {}, { schedule_cron: '0 9 * * *', schedule_enabled: true, next_run_at: iso(1) });
  assert.match(launchChecklist(journey({ approvals: both() }), [cron], opts).items.find((i) => i.id === 'schedule')!.detail, /Every run prepares a delivery that waits for your Send now/);
  const w = workflow([d], { nextSendAt: iso(2) });
  assert.match(launchChecklist(journey(), [w], opts).items.find((i) => i.id === 'schedule')!.detail, /^Scheduled: runs/);
});
