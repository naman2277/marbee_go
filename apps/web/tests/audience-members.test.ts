// Run: node --test apps/web/tests/audience-members.test.ts
// Audience members table: column prefs and filters from the UI / localStorage are cleaned before they reach a query.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_MEMBER_COLUMNS, DEFAULT_PUSH_COLUMNS, PUSH_MEMBER_FIELDS, columnLabel, cleanColumns, cleanFilters, formatCell, opsFor, safeSearch } from '../src/lib/audience-members.ts';

test('search text cannot change the filter', () => {
  assert.equal(safeSearch('  asha,(email.eq.x)*% '), 'asha email.eq.x');
  assert.equal(safeSearch('a'.repeat(300)).length, 100);
});

test('filters keep only known fields, valid operators and values', () => {
  const f = cleanFilters([
    { field: 'city', op: 'contains', value: 'Pune' },
    { field: 'password', op: 'equals', value: 'x' },
    { field: 'city', op: 'is_true' },
    { field: 'dob', op: 'after', value: '2020-1-1' },
    { field: 'created_at', op: 'after', value: '2026-01-01' },
    { field: 'email', op: 'is_empty' },
    { field: 'city', op: 'contains', value: '  ' },
  ]);
  assert.deepEqual(f.map((x) => `${x.field}:${x.op}`), ['city:contains', 'created_at:after', 'email:is_empty']);
  assert.deepEqual(opsFor('bool').map((o) => o.key), ['is_true', 'is_false']);
});

test('column prefs: unknown dropped, sheet columns allowed when kept, default when empty', () => {
  assert.deepEqual(cleanColumns(['name', 'city', 'hack', 'sheet:Plan', 'sheet:Other'], ['Plan']), ['name', 'city', 'sheet:Plan']);
  assert.deepEqual(cleanColumns('nope'), DEFAULT_MEMBER_COLUMNS);
});

test('push audiences: device columns only there, customer columns in both', () => {
  assert.deepEqual(cleanColumns(['push.browser', 'city']), ['city']);
  assert.deepEqual(cleanColumns(['push.browser', 'city', 'm:orders', 'push.fcm_token'], [], PUSH_MEMBER_FIELDS, DEFAULT_PUSH_COLUMNS), ['push.browser', 'city', 'm:orders']);
  assert.deepEqual(cleanColumns(null, [], PUSH_MEMBER_FIELDS, DEFAULT_PUSH_COLUMNS), DEFAULT_PUSH_COLUMNS);
  const f = [{ field: 'push.known', op: 'is_true' as const }, { field: 'email', op: 'not_empty' as const }];
  assert.equal(cleanFilters(f).length, 1);
  assert.equal(cleanFilters(f, PUSH_MEMBER_FIELDS).length, 2);
  assert.equal(columnLabel('push.can_receive'), 'Can receive');
  assert.equal(formatCell('push.can_receive', false), 'No');
});

test('cells', () => {
  assert.equal(formatCell('consent_email', true), 'Yes');
  assert.equal(formatCell('city', null), '—');
});

test('linked purchase columns are allowed as columns; number filters need a number', () => {
  assert.deepEqual(cleanColumns(['name', 'm:revenue', 'm:password', 'loyalty_tier_name']), ['name', 'm:revenue', 'loyalty_tier_name']);
  assert.deepEqual(cleanFilters([
    { field: 'loyalty_points_balance', op: 'gte', value: '100' },
    { field: 'loyalty_points_balance', op: 'gte', value: '1e9; drop' },
  ]).length, 1);
  assert.equal(formatCell('m:revenue', 1234.5), (1234.5).toLocaleString(undefined, { maximumFractionDigits: 2 }));
});
