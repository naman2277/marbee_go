// Run: node --test apps/web/tests/push-personalization.test.ts
// Web Push personalisation tokens (D-035): grammar, filling, and the values the worker saves per recipient.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { renderTokens, scanTokens, systemValue, urlEncode } from '../../../supabase/functions/_shared/push-personalization.ts';
import { personalizationRows } from '../../../supabase/functions/pipeline-run-worker/campaign-send.ts';

const NOW = new Date('2026-12-05T20:30:00Z'); // 6 Dec 02:00 in Kolkata

test('web copy is identical to the worker copy', () => {
  const a = fs.readFileSync(new URL('../../../supabase/functions/_shared/push-personalization.ts', import.meta.url), 'utf8');
  const b = fs.readFileSync(new URL('../src/lib/push-personalization.ts', import.meta.url), 'utf8');
  assert.equal(b.replace(/\r\n/g, '\n'), a.replace(/\r\n/g, '\n'));
});

test('scan finds columns once, system values, and problems', () => {
  const s = scanTokens('Hi {{first_name|there}} {{ first_name }}', 'Ends {{system.today+7}} at {{system.time}}');
  assert.deepEqual(s.columns, ['first_name']);
  assert.deepEqual(s.system, ['system.today', 'system.time']);
  assert.deepEqual(s.problems, []);
  assert.match(scanTokens('{{system.tomorrow}}').problems[0], /not a system value/);
  assert.match(scanTokens('{{system.weekday+2}}').problems[0], /Only \{\{system.today\}\}/);
  assert.match(scanTokens('{{city+2}}').problems[0], /cannot add or subtract/);
  assert.match(scanTokens('Hi {{first_name').problems[0], /not closed/);
  assert.match(scanTokens('{{system.today+9999}}').problems[0], /at most/);
});

test('fills columns, fallbacks and dates in the time zone', () => {
  const opts = { now: NOW, tz: 'Asia/Kolkata' };
  assert.equal(renderTokens('Hi {{first_name|there}}!', { first_name: 'Asha' }, opts), 'Hi Asha!');
  assert.equal(renderTokens('Hi {{first_name|there}}!', {}, opts), 'Hi there!');
  assert.equal(renderTokens('Hi {{first_name}}!', { first_name: '  ' }, opts), 'Hi !');
  assert.equal(renderTokens('{{system.today}}', {}, opts), '6 Dec 2026');
  assert.equal(renderTokens('{{system.today}}', {}, { now: NOW, tz: 'UTC' }), '5 Dec 2026');
  assert.equal(renderTokens('{{system.today+30}}', {}, opts), '5 Jan 2027');
  assert.equal(renderTokens('{{system.today-6}}', {}, opts), '30 Nov 2026');
  assert.equal(systemValue('system.weekday', 0, NOW, 'Asia/Kolkata'), 'Sunday');
  assert.equal(systemValue('system.month', 0, NOW, 'UTC'), 'December');
  assert.equal(systemValue('system.time', 0, NOW, 'Asia/Kolkata'), '02:00');
  assert.equal(systemValue('system.today', 0, NOW, 'Not/AZone'), '5 Dec 2026');
});

test('a filled value is never read again for tokens', () => {
  assert.equal(renderTokens('{{a}} {{b}}', { a: '{{b}}', b: 'x' }, { now: NOW, tz: 'UTC' }), '{{b}} x');
});

test('link values are percent-encoded like SQL push_url_encode', () => {
  assert.equal(urlEncode("a b&c/é!'()*"), 'a%20b%26c%2F%C3%A9%21%27%28%29%2A');
  assert.equal(renderTokens('https://x.co/?n={{n}}', { n: 'a b&c' }, { now: NOW, tz: 'UTC', encode: true }), 'https://x.co/?n=a%20b%26c');
});

test('worker saves only used, non-empty columns per recipient', () => {
  const C1 = '11111111-1111-1111-1111-111111111111';
  const D1 = 'dddddddd-dddd-dddd-dddd-dddddddddddd';
  const rows = [
    { id: C1, first_name: 'Asha', email: 'a@x.co', points: 120 },
    { id: C1, first_name: 'Duplicate' },
    { id: D1, customer_id: null, first_name: null, browser: 'Chrome' },
    { id: 'not-a-uuid', first_name: 'Nobody' },
  ];
  assert.deepEqual(personalizationRows(rows, ['first_name', 'points']), [{ c: C1, v: { first_name: 'Asha', points: '120' } }]);
  assert.deepEqual(personalizationRows(rows, ['browser']), [{ s: D1, v: { browser: 'Chrome' } }]);
  assert.deepEqual(personalizationRows(rows, []), []);
});
