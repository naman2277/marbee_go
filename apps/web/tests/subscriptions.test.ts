// Run: node --test apps/web/tests/subscriptions.test.ts
// Subscriptions (D-055): the browser only parses pasted lists and words the server's results; every count and
// change is server-side (supabase/tests/sql/150_subscription_engine.test.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  describeSubscribeResult, formatRelativeTime, guessMatchKind, netChange, parsePastedValues, reachReasonLabel,
  reachablePct, slugifyServiceName,
} from '../src/lib/subscriptions-model.ts';

test('pasted lists: split on newlines/commas/semicolons/tabs, trimmed, quotes stripped, case-insensitive dedupe', () => {
  const r = parsePastedValues(' "a@x.in" \nA@X.IN, b@x.in;\tc@x.in\r\n\n');
  assert.deepEqual(r.values, ['a@x.in', 'b@x.in', 'c@x.in']);
  assert.equal(r.truncated, false);
});

test('pasted lists are capped', () => {
  const r = parsePastedValues(['1', '2', '3', '4'].join('\n'), 3);
  assert.deepEqual(r.values, ['1', '2', '3']);
  assert.equal(r.truncated, true);
});

test('match kind guessed from the majority', () => {
  assert.equal(guessMatchKind(['a@x.in', 'b@x.in', '9800000001']), 'email');
  assert.equal(guessMatchKind(['+91 98000 00001', '(980) 000-0002', 'a@x.in']), 'mobile');
  assert.equal(guessMatchKind(['cccccccc-0000-0000-0000-000000000001', 'cccccccc-0000-0000-0000-000000000002']), 'customer_id');
  assert.equal(guessMatchKind([]), 'email');
  assert.equal(guessMatchKind(['abc123456789']), 'email', 'letters are not a mobile');
});

test('subscribe results read as one sentence', () => {
  assert.equal(describeSubscribeResult({ added: 3, resubscribed: 1, already: 2, skipped: 1, status: 'active' }),
    '4 subscribed · 1 of them re-subscribed · 2 already subscribed · 1 skipped (deleted or not in this workspace).');
  assert.equal(describeSubscribeResult({ added: 2, resubscribed: 0, already: 0, skipped: 0, status: 'pending', values: 5, matched: 2 }),
    '2 added as pending (awaiting confirmation) · 3 not found in this workspace.');
});

test('reachability labels and percentages', () => {
  assert.equal(reachReasonLabel(null), 'Reachable');
  assert.equal(reachReasonLabel('no_consent'), 'No consent for this channel');
  assert.equal(reachReasonLabel('something_new'), 'something new');
  assert.equal(reachablePct(1, 4), 25);
  assert.equal(reachablePct(0, 0), 0);
  assert.equal(reachablePct(9, 4), 100);
});

test('net change', () => {
  assert.deepEqual(netChange(5, 2), { value: 3, label: '+3', tone: 'up' });
  assert.deepEqual(netChange(1, 4), { value: -3, label: '-3', tone: 'down' });
  assert.equal(netChange(0, 0).tone, 'flat');
});

test('relative time and slugs', () => {
  const now = Date.parse('2026-12-12T12:00:00Z');
  assert.equal(formatRelativeTime('2026-12-12T11:59:30Z', now), 'just now');
  assert.equal(formatRelativeTime('2026-12-12T10:00:00Z', now), '2h ago');
  assert.equal(formatRelativeTime('2026-12-02T12:00:00Z', now), '10d ago');
  assert.equal(slugifyServiceName('  Weekly News & Offers!! '), 'weekly-news-offers');
  assert.equal(slugifyServiceName('###'), 'service');
});
