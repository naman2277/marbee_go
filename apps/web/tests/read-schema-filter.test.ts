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

// ─── Filter step (D-039) ───────────────────────────────────────────────
import { readFileSync as readF } from 'node:fs';
import { fileURLToPath as toPath } from 'node:url';
import { filterStepGroup, matchesFilter as mf, hasConditions as hc } from '../../../supabase/functions/pipeline-run-worker/read-schema.ts';

test('the web copy of the filter rules is identical to the worker copy (after its 3-line header)', () => {
  const at = (p: string) => readF(toPath(new URL(p, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
  const worker = at('../../../supabase/functions/pipeline-run-worker/read-schema.ts');
  const web = at('../src/lib/filter-rules.ts').split('\n').slice(3).join('\n');
  assert.equal(web, worker);
});

test('filterStepGroup: new filter_group wins; legacy conditions + conditions_text become one group', () => {
  const g = { logic: 'or', conditions: [{ field: 'a', operator: 'equals', value: '1' }] };
  assert.equal(filterStepGroup({ filter_group: g, conditions_text: 'x equals y' }), g);
  const legacy = filterStepGroup({ mode: 'or', conditions: [{ field: 'city', operator: 'equals', value: 'Pune' }, { field: '', operator: 'equals', value: '' }], conditions_text: 'email contains @\n\n' });
  assert.deepEqual(legacy, { logic: 'or', conditions: [{ field: 'city', operator: 'equals', value: 'Pune' }, { field: 'email', operator: 'contains', value: '@' }] });
  // The default config of a new Filter step has one blank row: no rules, every row passes.
  assert.equal(hc(filterStepGroup({ mode: 'and', conditions: [{ field: '', operator: 'equals', value: '' }] })), false);
});

test('filter: nested AND/OR, column-to-column comparison and empty checks', () => {
  const group = {
    logic: 'and',
    conditions: [
      { field: 'email', operator: 'is_not_empty' },
      { logic: 'or', conditions: [{ field: 'city', operator: 'in', value: 'Pune, Delhi' }, { field: 'spend', operator: 'gte', value: '500' }] },
      { field: 'last_order', operator: 'after', value: 'signup', valueType: 'field' },
    ],
  };
  const row = (o: Record<string, unknown>) => ({ email: 'a@x.in', city: 'Goa', spend: 100, signup: '2026-01-01', last_order: '2026-02-01', ...o });
  assert.equal(mf(row({ city: 'Pune' }), group), true);
  assert.equal(mf(row({ spend: 900 }), group), true);
  assert.equal(mf(row({}), group), false, 'neither city nor spend');
  assert.equal(mf(row({ city: 'Delhi', email: '' }), group), false, 'empty email');
  assert.equal(mf(row({ city: 'Delhi', last_order: '2025-12-01' }), group), false, 'ordered before signup');
});

import { filterStepPaths, routeFilterRow, MAX_FILTER_PATHS } from '../../../supabase/functions/pipeline-run-worker/read-schema.ts';

test('filter paths (D-040): path 1 keeps the old keys, paths 2–8 from config.paths, first match wins', () => {
  const cfg = {
    filter_group: { logic: 'and', conditions: [{ field: 'tier', operator: 'equals', value: 'gold' }] },
    paths: [
      { id: 'path_2', label: 'Big spenders', filter_group: { logic: 'and', conditions: [{ field: 'spend', operator: 'gte', value: '500' }] } },
      { id: 'path_2', label: 'duplicate id ignored' },
      { id: 'evil', label: 'bad id ignored' },
      { id: 'path_3', label: '', filter_group: { logic: 'and', conditions: [{ field: 'city', operator: 'equals', value: 'Pune' }] } },
    ],
  };
  const paths = filterStepPaths(cfg);
  assert.deepEqual(paths.map((p) => [p.id, p.label]), [['match', 'Match'], ['path_2', 'Big spenders'], ['path_3', 'Path 3']]);
  assert.equal(routeFilterRow({ tier: 'gold', spend: 900 }, paths), 'match', 'first match wins');
  assert.equal(routeFilterRow({ tier: 'silver', spend: 900 }, paths), 'path_2');
  assert.equal(routeFilterRow({ tier: 'silver', spend: 10, city: 'Pune' }, paths), 'path_3');
  assert.equal(routeFilterRow({ tier: 'silver', spend: 10, city: 'Goa' }, paths), null);
  const many = filterStepPaths({ paths: [2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({ id: `path_${n}` })) });
  assert.equal(many.length, MAX_FILTER_PATHS, 'path_9 is not allowed');
});
