// Run: node --test apps/web/tests/audience-activity-rows.test.ts
// D-054 increment 4: builder rows that carry an audience-engine rule (sql/143). The server evaluates them; the
// browser must never widen an audience with them (a row it cannot evaluate matches nobody), and the workflow
// fallback refuses them instead of returning a silently wrong list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createActivityCondition } from '../src/lib/audience-activity.ts';
import { describeRowRule, type AudienceRowRule } from '../src/lib/schema-expressions.ts';
import { applyFilterRoot, countActiveFilterRules, formatFilterRoot, type FilterRoot } from '../src/lib/schema-filters.ts';
import { audiencePlan } from '../../../supabase/functions/pipeline-run-worker/read-audience.ts';

const opts = { events: ['add_to_cart', 'order_placed'], audiences: [{ id: 'a1', name: 'VIP' }] };
const rows = [{ id: '1', city: 'Pune' }, { id: '2', city: 'Delhi' }];
const field = (f: string, v: string) => ({ type: 'condition' as const, id: f, left: { kind: 'field' as const, field: f }, operator: 'equals' as const, right: { kind: 'literal' as const, value: v } });
const withRule = (rule: AudienceRowRule, join?: 'and' | 'or' | 'except') => ({ ...createActivityCondition(opts, join), left: { kind: 'rule' as const, rule } });
const root = (...children: FilterRoot['children']): FilterRoot => ({ type: 'group', id: 'root', logic: 'and', children });
const didNot: AudienceRowRule = { kind: 'event', event: 'order_placed', performed: 'did_not', operator: 'count_gte', value: 1, window: { kind: 'all_time' } };

test('a new activity row: did the first event in the last 30 days, an active rule', () => {
  const c = createActivityCondition(opts);
  assert.equal(c.left.kind, 'rule');
  assert.deepEqual(c.left.kind === 'rule' && c.left.rule, { kind: 'event', event: 'add_to_cart', performed: 'did', operator: 'count_gte', value: 1, window: { kind: 'last', value: 30, unit: 'day' } });
  assert.equal(countActiveFilterRules(root(c)), 1);
});

test('plain words', () => {
  assert.equal(describeRowRule({ kind: 'event', event: 'order_placed', performed: 'did', operator: 'count_gte', value: 2, window: { kind: 'last', value: 90, unit: 'day' } }),
    'Did "order_placed" at least 2 times in the last 90 days');
  assert.equal(describeRowRule(didNot), 'Did not do "order_placed"');
  assert.equal(describeRowRule({ kind: 'cohort', cohortId: 'a1', member: false }, (id) => (id === 'a1' ? 'VIP' : undefined)), 'Is not in audience "VIP"');
  assert.equal(describeRowRule({ kind: 'reachable', channel: 'whatsapp' }), 'Reachable on WhatsApp');
  assert.equal(formatFilterRoot(root(field('city', 'Pune'), withRule({ kind: 'reachable', channel: 'email' }, 'and')), []),
    'city equals Pune AND Reachable on Email');
});

test('the browser never widens an audience with a rule row', () => {
  assert.equal(applyFilterRoot(rows, root(withRule(didNot)), []).length, 0, 'even "did not" matches nobody in the browser');
  assert.equal(applyFilterRoot(rows, root(field('city', 'Pune'), withRule(didNot, 'or')), []).length, 1, 'OR keeps only the field match');
  assert.equal(applyFilterRoot(rows, root(field('city', 'Pune'), withRule(didNot, 'and')), []).length, 0, 'AND narrows');
});

test('the workflow fallback refuses rule rows', () => {
  const plan = audiencePlan({ id: 'x', name: 'R', schema_slug: 'customers', filter_json: root(withRule(didNot)) }, new Set(['id', 'city']));
  assert.equal(plan.kind, 'refused');
  assert.match(plan.kind === 'refused' ? plan.reason : '', /activity rules/);
});
