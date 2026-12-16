import { test } from 'node:test';
import assert from 'node:assert/strict';
import { csvCell, describeRule, hubRowsToCsv, parseDomains, suppressionReasonLabel, validateRule, type HubRow } from '../src/lib/preferences-model.ts';

test('csvCell neutralises spreadsheet formulas and quotes', () => {
  assert.equal(csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
  assert.equal(csvCell('+91 98000'), "'+91 98000");
  assert.equal(csvCell('-1'), "'-1");
  assert.equal(csvCell('@cmd'), "'@cmd");
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell(null), '');
  assert.equal(csvCell('plain@test.in'), 'plain@test.in');
});

test('hubRowsToCsv writes a header and one line per row', () => {
  const row: HubRow = { id: '1', kind: 'address', channel: 'email', contact_type: 'email', contact: 'a@b.in', customer_id: null,
    reason: 'manual', source: 'manual', detail: null, legal: false, removable: true, since: '2026-12-01T00:00:00Z', expires_at: null };
  const csv = hubRowsToCsv([row]).split('\r\n');
  assert.equal(csv.length, 2);
  assert.ok(csv[0].startsWith('contact,channel,reason,legal'));
  assert.ok(csv[1].startsWith('a@b.in,email,manual,no'));
});

test('validateRule mirrors the server bounds', () => {
  assert.equal(validateRule('frequency_cap', { max: 3, days: 7 }, 'Cap'), null);
  assert.match(validateRule('frequency_cap', { max: 0, days: 7 }, 'Cap') ?? '', /1–100/);
  assert.match(validateRule('recent_bounce', { days: 400 }, 'B') ?? '', /365/);
  assert.match(validateRule('domain_block', { domains: ['not a domain'] }, 'D') ?? '', /not valid/);
  assert.equal(validateRule('domain_block', { domains: ['@example.com'] }, 'D'), null);
  assert.match(validateRule('field_equals', { field: 'drop table', value: 'x' }, 'F') ?? '', /field/);
  assert.match(validateRule('field_equals', { field: 'city', value: 'x' }, '  ') ?? '', /name/);
});

test('parseDomains splits, lowercases, strips @ and dedupes', () => {
  assert.deepEqual(parseDomains('@Example.com, foo.org\nexample.com'), ['example.com', 'foo.org']);
});

test('describeRule and reason labels read as plain English', () => {
  assert.equal(describeRule({ kind: 'frequency_cap', params: { max: 3, days: 7, scope: 'channel' }, applies_to: 'marketing', channels: ['email'] }),
    '3+ messages in the last 7 days · Email · marketing only');
  assert.equal(suppressionReasonLabel('inbound_stop'), 'Replied STOP');
  assert.equal(suppressionReasonLabel('weird_code'), 'weird code');
});
