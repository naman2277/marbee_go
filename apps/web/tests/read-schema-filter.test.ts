// Run: node --test apps/web/tests/read-schema-filter.test.ts
// The worker's Read Schema ("Query") filter module is import-free, so Node loads it directly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  hasConditions, matchesFilter, pickFields, safeColumn, safeSchemaKey, schemaReadable,
} from '../../../supabase/functions/pipeline-run-worker/read-schema.ts';

const NOW = Date.UTC(2026, 11, 4, 12, 0, 0); // 4 Dec 2026, 12:00 UTC
const people = [
  { id: '1', email: 'a@shop.in', city: 'Delhi', orders: 5, vip: true, last_seen: '2026-12-03T10:00:00Z' },
  { id: '2', email: 'b@shop.in', city: 'Mumbai', orders: 1, vip: false, last_seen: '2026-10-01T10:00:00Z' },
  { id: '3', email: '', city: 'delhi', orders: 12, vip: 'true', last_seen: null },
];
const run = (group: object) => people.filter((p) => matchesFilter(p, group, NOW)).map((p) => p.id);
const cond = (field: string, operator: string, value = '') => ({ id: 'x', field, operator, value, valueType: 'static' });

test('an empty filter keeps everyone (blank rows from the editor are ignored)', () => {
  assert.equal(hasConditions({ id: 'root', logic: 'and', conditions: [] }), false);
  assert.equal(hasConditions({ logic: 'and', conditions: [cond('', 'equals')] }), false);
  assert.deepEqual(run({ logic: 'and', conditions: [cond('', 'equals', 'x')] }), ['1', '2', '3']);
});

test('AND / OR and nested groups', () => {
  assert.deepEqual(run({ logic: 'and', conditions: [cond('city', 'equals', 'Delhi'), cond('orders', 'gte', '5')] }), ['1']);
  assert.deepEqual(run({ logic: 'or', conditions: [cond('city', 'equals', 'Mumbai'), cond('orders', 'gt', '10')] }), ['2', '3']);
  assert.deepEqual(
    run({ logic: 'and', conditions: [cond('orders', 'gt', '0'), { id: 'g', logic: 'or', conditions: [cond('vip', 'is_true'), cond('city', 'contains', 'mum')] }] }),
    ['1', '2', '3'],
  );
});

test('string, list, empty and number operators', () => {
  assert.deepEqual(run({ conditions: [cond('city', 'contains', 'DEL')] }), ['1', '3']);
  assert.deepEqual(run({ conditions: [cond('city', 'in', 'Delhi, Mumbai')] }), ['1', '2']);
  assert.deepEqual(run({ conditions: [cond('email', 'is_empty')] }), ['3']);
  assert.deepEqual(run({ conditions: [cond('email', 'is_not_empty')] }), ['1', '2']);
  assert.deepEqual(run({ conditions: [cond('orders', 'between', '2,12')] }), ['1', '3']);
  assert.deepEqual(run({ conditions: [cond('vip', 'is_false')] }), ['2']);
});

test('date operators and presets', () => {
  assert.deepEqual(run({ conditions: [cond('last_seen', 'in_last', '7 days')] }), ['1']);
  assert.deepEqual(run({ conditions: [cond('last_seen', 'equals', 'last_30_days')] }), ['1']);
  assert.deepEqual(run({ conditions: [cond('last_seen', 'before', '2026-11-01')] }), ['2']);
  assert.deepEqual(run({ conditions: [cond('last_seen', 'between', '2026-09-01,2026-10-01')] }), ['2']);
});

test('an unknown operator fails the step instead of silently matching', () => {
  assert.throws(() => run({ conditions: [cond('city', 'sounds_like', 'x')] }), /not supported/);
});

test('built-in (active) and published schemas are readable; drafts are not', () => {
  assert.equal(schemaReadable('active'), true);
  assert.equal(schemaReadable('published'), true);
  assert.equal(schemaReadable('draft'), false);
});

test('identifiers are checked before they reach the database query', () => {
  assert.equal(safeColumn('last_seen'), 'last_seen');
  assert.equal(safeColumn('a;drop'), null);
  assert.equal(safeSchemaKey('web_push_subscriber'), 'web_push_subscriber');
  assert.equal(safeSchemaKey('Loyal Buyers'), 'Loyal Buyers');
  assert.equal(safeSchemaKey('x",tenant_id.neq.y'), null);
});

test('selected fields keep the record id', () => {
  assert.deepEqual(pickFields(people.slice(0, 1), ['email']), [{ email: 'a@shop.in', id: '1' }]);
  assert.equal(pickFields(people, []).length, 3);
});
