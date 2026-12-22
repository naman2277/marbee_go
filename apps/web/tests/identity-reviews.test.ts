// Run: node --test apps/web/tests/identity-reviews.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeOutcome, movedText, profileName, reasonLabel, suggestKeep, type ReviewProfile } from '../src/lib/identity-reviews.ts';

const p = (o: Partial<ReviewProfile>): ReviewProfile => ({ id: 'a', first_name: null, last_name: null, email: null, mobile: null, gender: null, dob: null, city: null, state: null, country: null, status: 'active', created_at: '2026-01-01', loyalty_points_balance: 0, devices: 0, browsers: 0, events: 0, opt_outs: 0, orders: 0, revenue: 0, ...o });

test('keeps the profile with more behind it, then the older one', () => {
  assert.equal(suggestKeep(p({ id: 'a', devices: 3 }), p({ id: 'b', orders: 1 })), 'b');
  assert.equal(suggestKeep(p({ id: 'a' }), p({ id: 'b', created_at: '2020-01-01' })), 'b');
  assert.equal(suggestKeep(p({ id: 'a' }), p({ id: 'b' })), 'a');
});
test('merge outcome follows the server rule: blanks filled, own values stay', () => {
  assert.deepEqual(mergeOutcome(p({ email: 'a@x', city: 'Pune', state: '' }), p({ email: 'b@x', city: 'Pune', state: 'MH', gender: null })), { filled: ['state'], lost: ['email'] });
});
test('texts', () => {
  assert.equal(profileName(p({ mobile: '98' })), '98');
  assert.equal(reasonLabel('same_mobile'), 'Same mobile');
  assert.equal(movedText({ web_push_subscribers: 1, exclusions: 2, form_x: 3 }), '1 device, 2 opt-outs, 3 other records');
  assert.equal(movedText({}), 'Nothing else to move');
});
