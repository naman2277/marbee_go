import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanCondition, csvCell, describeRule, fieldLabel, hubRowsToCsv, operatorsFor, parseDomains, parseValueList, ruleKindLabel,
  suppressionReasonLabel, toConditionParams, validateCondition, validateRule, wouldSkipText, type HubRow, type RuleField,
} from '../src/lib/preferences-model.ts';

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

const FIELDS: RuleField[] = [
  { field: 'city', kind: 'text' }, { field: 'ltv', kind: 'number' }, { field: 'dob', kind: 'date' },
  { field: 'created_at', kind: 'datetime' }, { field: 'consent_sms', kind: 'boolean' },
];

test('operators follow the field type', () => {
  assert.ok(operatorsFor('text').some((o) => o.value === 'contains'));
  assert.ok(!operatorsFor('text').some((o) => o.value === 'gt'));
  assert.ok(operatorsFor('number').some((o) => o.value === 'between'));
  assert.ok(operatorsFor('datetime').some((o) => o.value === 'within_last_days'));
  assert.deepEqual(operatorsFor('boolean').map((o) => o.value), ['is_true', 'is_false', 'is_empty', 'not_empty']);
});

test('validateCondition checks values per operator', () => {
  assert.equal(validateCondition({ field: 'city', op: 'equals', value: 'Pune' }, FIELDS), null);
  assert.match(validateCondition({ field: 'city', op: 'equals', value: ' ' }, FIELDS) ?? '', /value/);
  assert.match(validateCondition({ field: 'city', op: 'gt', value: '1' }, FIELDS) ?? '', /condition/);
  assert.match(validateCondition({ field: 'nope', op: 'equals', value: 'x' }, FIELDS) ?? '', /field/);
  assert.match(validateCondition({ field: 'ltv', op: 'gt', value: 'lots' }, FIELDS) ?? '', /number/);
  assert.match(validateCondition({ field: 'ltv', op: 'between', value: '9', value2: '1' }, FIELDS) ?? '', /range/);
  assert.equal(validateCondition({ field: 'dob', op: 'between', value: '2000-01-01', value2: '2001-01-01' }, FIELDS), null);
  assert.match(validateCondition({ field: 'created_at', op: 'within_last_days', value: '0' }, FIELDS) ?? '', /Days/);
  assert.match(validateCondition({ field: 'ltv', op: 'in', values: ['1', 'x'] }, FIELDS) ?? '', /number/);
  assert.equal(validateCondition({ field: 'consent_sms', op: 'is_false' }, FIELDS), null);
});

test('cleanCondition keeps only what the operator needs', () => {
  assert.deepEqual(cleanCondition({ field: 'city', op: 'in', value: 'x', values: ['a', 'b'] }, FIELDS), { field: 'city', op: 'in', values: ['a', 'b'] });
  assert.deepEqual(cleanCondition({ field: 'city', op: 'is_empty', value: 'x' }, FIELDS), { field: 'city', op: 'is_empty' });
  assert.deepEqual(cleanCondition({ field: 'ltv', op: 'between', value: ' 1', value2: '5 ' }, FIELDS), { field: 'ltv', op: 'between', value: '1', value2: '5' });
});

test('profile conditions read as plain English; legacy rules convert', () => {
  const d = describeRule({ kind: 'profile_condition', applies_to: 'marketing', channels: [],
    params: { match: 'any', conditions: [{ field: 'city', op: 'in', values: ['Delhi', 'Pune'] }, { field: 'created_at', op: 'within_last_days', value: '7' }] } });
  assert.equal(d, 'City is one of Delhi, Pune or Created at in the last 7 days · all channels · marketing only');
  assert.deepEqual(toConditionParams('field_equals', { field: 'city', value: 'QA' }), { match: 'all', conditions: [{ field: 'city', op: 'equals', value: 'QA' }] });
  assert.equal(ruleKindLabel('field_equals'), 'Profile field equals');
  assert.equal(fieldLabel('mobile_country_code'), 'Mobile country code');
  assert.deepEqual(parseValueList('Delhi, Pune\nDelhi,, '), ['Delhi', 'Pune']);
  assert.match(validateRule('profile_condition', { match: 'all', conditions: [] }, 'x') ?? '', /condition/);
});

test('numbers and dates are not quoted in rule descriptions', () => {
  const d = describeRule({ kind: 'profile_condition', applies_to: 'all', channels: [],
    params: { match: 'all', conditions: [{ field: 'loyalty_points_balance', op: 'gt', value: '0' }, { field: 'city', op: 'equals', value: 'Pune' }] } });
  assert.equal(d, 'Loyalty points balance greater than 0 and City is "Pune" · all channels · marketing + transactional');
});

test('the blocking confirmation counts only people who can be reached', () => {
  assert.equal(wouldSkipText('web push', { checked: 1000, eligible: 180, reasons: { no_contact: 800, manual: 5 }, rules: { r: 15 } }), 'By web push today: 20 of 200 people would be skipped.');
});
