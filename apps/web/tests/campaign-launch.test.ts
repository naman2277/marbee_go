// Run: node --test apps/web/tests/campaign-launch.test.ts   (Node 23.6+ strips TypeScript types natively)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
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

// ─── The founder's screenshot ─────────────────────────────────────────

test('campaign "nn": published, email delivery awaiting approval, never run → In review (not Running)', () => {
  const j = journey({ status: 'published', updated_at: iso(-1) });
  const s = deriveCampaignStatus(j, [workflow([delivery()])], opts);
  assert.equal(s, 'in_review');
  assert.match(campaignStatusReason(j, s, [workflow([delivery()])], opts), /1 content approval pending/);
});

test('published with no deliveries is a Draft, never Live', () => {
  assert.equal(deriveCampaignStatus(journey({ status: 'published' }), [], opts), 'draft');
});

test('approved email delivery cannot send → Can\'t send (email provider not configured)', () => {
  const j = journey({ status: 'published', approvals: both() });
  const s = deriveCampaignStatus(j, [workflow([delivery()])], opts);
  assert.equal(s, 'blocked');
  assert.match(campaignStatusReason(j, s, [workflow([delivery()])], opts), /email provider not configured/);
});

// ─── Execution states ─────────────────────────────────────────────────

test('a real run in progress → Sending', () => {
  const w = workflow([delivery()], { lastRun: { status: 'running', started_at: iso(0) } });
  assert.equal(deriveCampaignStatus(journey({ status: 'published' }), [w], opts), 'sending');
  const waiting = workflow([delivery()], { lastRun: { status: 'waiting', started_at: iso(0) } });
  assert.equal(deriveCampaignStatus(journey({ status: 'published' }), [waiting], opts), 'sending');
});

test('failed last run → Failed', () => {
  const w = workflow([delivery()], { lastRun: { status: 'failed', started_at: iso(-1) } });
  assert.equal(deriveCampaignStatus(journey({ status: 'published' }), [w], opts), 'failed');
});

test('sent once, no schedule left → Completed; with an active schedule → Live', () => {
  const d = delivery({ status: 'completed', sent: 120, audience: 120, lastRunAt: iso(-1) });
  const j = journey({ status: 'published', approvals: both() });
  assert.equal(deriveCampaignStatus(j, [workflow([d])], opts), 'completed');
  const recurring = workflow([d], {}, { schedule_cron: '0 9 * * *', schedule_enabled: true, next_run_at: iso(1) });
  assert.equal(deriveCampaignStatus(j, [recurring], opts), 'live');
  assert.match(campaignStatusReason(j, 'live', [recurring], opts), /120 sent so far/);
});

test('one delivery sent, another not run yet → Live', () => {
  const sent = delivery({ status: 'completed', sent: 10 });
  const pending = delivery({ key: 'job1:sms', status: 'not_run' });
  assert.equal(deriveCampaignStatus(journey({ status: 'published' }), [workflow([sent, pending])], opts), 'live');
});

test('a skipped send step never counts as sent', () => {
  const o = nodeRunOutcome({ state: 'skipped', records_in: 5000, records_out: 5000, records_failed: 0 });
  assert.deepEqual(o, { status: 'not_sent', targeted: 0, sent: 0, failed: 0 });
  const d = delivery({ status: 'not_sent', audience: 5000, lastRunAt: iso(-1) });
  const j = journey({ status: 'published', approvals: both() });
  // Nothing was sent, so not Live/Completed; the channel is the blocker.
  assert.equal(deriveCampaignStatus(j, [workflow([d])], opts), 'blocked');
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

// ─── Explicit states and dates ────────────────────────────────────────

test('archived, cancelled and paused win over everything else', () => {
  const running = [workflow([delivery()], { lastRun: { status: 'running', started_at: iso(0) } })];
  assert.equal(deriveCampaignStatus(journey({ status: 'archived' }), running, opts), 'archived');
  assert.equal(deriveCampaignStatus(journey({ status: 'published', cancelled_at: iso(-1) }), running, opts), 'cancelled');
  assert.equal(deriveCampaignStatus(journey({ status: 'paused' }), running, opts), 'paused');
});

test('end date passed → Completed, and the reason says if nothing was sent', () => {
  const j = journey({ status: 'published', ends_at: iso(-2) });
  const s = deriveCampaignStatus(j, [workflow([delivery()])], opts);
  assert.equal(s, 'completed');
  assert.match(campaignStatusReason(j, s, [workflow([delivery()])], opts), /without sending anything/);
});

test('a start date alone never makes it Scheduled: only a scheduled send does', () => {
  const push = delivery({ channel: 'push', channelLabel: 'Push' });
  const email = delivery();
  // Web Push sends from campaigns (Phase B); email still cannot → blocked even when a start date is set.
  const j = journey({ status: 'published', starts_at: iso(3), approvals: both() });
  assert.equal(deriveCampaignStatus(j, [workflow([push])], opts), 'approved');
  assert.match(campaignStatusReason(j, 'approved', [workflow([push])], { ...opts, fmt: () => 'Dec 5' }), /starts Dec 5: use Schedule/);
  assert.equal(deriveCampaignStatus(j, [workflow([email])], opts), 'blocked');
  assert.equal(channelReadiness('push').ready, true);
  assert.equal(channelReadiness('push', 'pipeline', { provider: 'apns' }).ready, false);
  assert.equal(deriveCampaignStatus(j, [workflow([{ ...push, config: { provider: 'apns' } }])], opts), 'blocked');
  // Approvals pending beat the schedule.
  assert.equal(deriveCampaignStatus(journey({ status: 'published', starts_at: iso(3) }), [workflow([push])], opts), 'in_review');
});

test('a workflow schedule does not send campaign messages, so it is not Scheduled either', () => {
  const ready = { ...opts, channelReady: () => true };
  const d = delivery({ channel: 'push', channelLabel: 'Push', audience: 3 });
  const cron = workflow([d], {}, { schedule_cron: '0 9 * * *', schedule_enabled: true, next_run_at: iso(1) });
  assert.equal(deriveCampaignStatus(journey({ status: 'published', approvals: both() }), [cron], ready), 'approved');
  assert.match(launchChecklist(journey({ approvals: both() }), [cron], opts).items.find((i) => i.id === 'schedule')!.detail, /Every run prepares a delivery that waits for your Send now/);
  const j = journey({ status: 'published', approvals: both() });
  assert.equal(deriveCampaignStatus(j, [workflow([d])], ready), 'approved');
  assert.match(campaignStatusReason(j, 'approved', [workflow([d])], ready), /prepares the deliveries/);
  assert.equal(deriveCampaignStatus(journey({ status: 'draft', starts_at: iso(3), approvals: both() }), [workflow([d])], ready), 'approved');
});

test('rejected approval → In review with a "rejected" reason', () => {
  const j = journey({ status: 'published', approvals: { 'job1:send': { content: { status: 'rejected', by: 'A' }, targeting: approved } } });
  const s = deriveCampaignStatus(j, [workflow([delivery()])], opts);
  assert.equal(s, 'in_review');
  assert.match(campaignStatusReason(j, s, [workflow([delivery()])], opts), /rejected/);
});

// ─── Delivery state sequence ──────────────────────────────────────────

test('delivery approval (D-030): content only, then channel; targeting approval is retired', () => {
  const d = delivery();
  const pending = { status: 'pending' as const };
  assert.match(deliveryState(d, { content: pending, targeting: pending }).reason, /Approve the content/);
  // Targeting no longer blocks: the prepared audience is reviewed and confirmed with Send now.
  assert.equal(deliveryState(d, { content: approved, targeting: pending }).key, 'blocked');
  assert.equal(deliveryState(d, { content: approved, targeting: approved }).key, 'blocked');
  assert.equal(deliveryState(d, { content: { status: 'rejected' }, targeting: pending }).key, 'rejected');
  assert.equal(deliveryState(d, { content: approved, targeting: { status: 'rejected' } }).key, 'blocked');
});

test('a prepared delivery waiting for Send now: step "Ready to send", campaign "Ready to send"', () => {
  const push = delivery({ channel: 'web_push', channelLabel: 'Web Push', status: 'awaiting_send' });
  assert.equal(deliveryState(push, { content: approved, targeting: { status: 'pending' } }).key, 'awaiting_send');
  const j = journey({ status: 'published', approvals: both() });
  const s = deriveCampaignStatus(j, [workflow([push])], opts);
  assert.equal(s, 'awaiting_send');
  assert.match(campaignStatusReason(j, s, [workflow([push])], opts), /1 delivery is prepared and waiting for you/);
});

// ─── Launch checklist ─────────────────────────────────────────────────

test('checklist for "nn": email blocked, approvals open, audience not counted, no schedule', () => {
  const { items, ready, firstOpen } = launchChecklist(journey({ status: 'published' }), [workflow([delivery()])], opts);
  assert.equal(ready, false);
  const by = Object.fromEntries(items.map((i) => [i.id, i]));
  assert.equal(by.deliveries.state, 'done');
  assert.equal(by.channels.state, 'blocked');
  assert.equal(by.channels.label, 'Email provider not configured');
  assert.deepEqual(by.channels.fix, { kind: 'href', href: '/settings/email-domains', label: 'Email domains' });
  assert.equal(by.content.state, 'todo');
  assert.deepEqual(by.content.fix, { kind: 'delivery', key: 'job1:send' });
  assert.equal(by.targeting, undefined); // retired (D-030)
  assert.equal(by.audience.state, 'todo');
  assert.deepEqual(by.audience.fix, { kind: 'count', key: 'job1:send' });
  // "When to send" never blocks: choosing Send now / Schedule is the last step itself.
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

// ─── Phase B: server sends, stale approvals, scheduled sends ──────────

test('push, approved and counted → checklist ready without any schedule', () => {
  const push = delivery({ channel: 'push', channelLabel: 'Push', audience: 120 });
  const j = journey({ status: 'draft', approvals: both() });
  const { ready, items } = launchChecklist(j, [workflow([push])], opts);
  assert.equal(ready, true);
  assert.equal(items.find((i) => i.id === 'schedule')?.detail, 'Choose Run now or Schedule run. Each delivery then waits for your Send now.');
  assert.equal(deriveCampaignStatus(j, [workflow([push])], opts), 'approved');
  assert.match(campaignStatusReason(j, 'approved', [workflow([push])], opts), /nothing is sent until you press Send now/);
});

test('an approval whose step changed since is pending again (the server would refuse it)', () => {
  const push = delivery({ channel: 'push', channelLabel: 'Push', audience: 5 });
  const j = journey({ approvals: { 'job1:send': { content: { ...approved, stale: true }, targeting: approved } } });
  assert.equal(deriveCampaignStatus(j, [workflow([push])], opts), 'in_review');
  const st = deliveryState(push, { content: { status: 'pending', stale: true }, targeting: approved });
  assert.equal(st.key, 'to_approve');
  assert.match(st.reason, /changed after it was approved/);
  const { items, ready } = launchChecklist(j, [workflow([push])], opts);
  assert.equal(ready, false);
  assert.match(items.find((i) => i.id === 'content')!.detail, /changed after approval/);
});

test('a scheduled send → Scheduled with its time; cancelled still wins', () => {
  const push = delivery({ channel: 'push', channelLabel: 'Push', audience: 5 });
  const w = workflow([push], { nextSendAt: iso(2) });
  const j = journey({ status: 'published', approvals: both() });
  assert.equal(deriveCampaignStatus(j, [w], opts), 'scheduled');
  assert.match(campaignStatusReason(j, 'scheduled', [w], { ...opts, fmt: () => 'Dec 4' }), /^Sends Dec 4/);
  assert.match(launchChecklist(j, [w], opts).items.find((i) => i.id === 'schedule')!.detail, /^Scheduled: runs/);
  const st = deliveryState(push, { content: approved, targeting: approved }, () => 'Dec 4', iso(2));
  assert.equal(st.key, 'scheduled');
  assert.match(st.reason, /^Scheduled: runs Dec 4/);
  assert.equal(deriveCampaignStatus(journey({ status: 'published', approvals: both(), cancelled_at: iso(0) }), [w], opts), 'cancelled');
});

test('a send that reached nobody is Completed, not "ready to send" again', () => {
  const d = delivery({ channel: 'push', channelLabel: 'Push', status: 'completed', sent: 0, audience: 50, lastRunAt: iso(0) });
  const j = journey({ status: 'published', approvals: both() });
  assert.equal(deriveCampaignStatus(j, [workflow([d])], opts), 'completed');
  assert.match(campaignStatusReason(j, 'completed', [workflow([d])], opts), /reached nobody/);
});
