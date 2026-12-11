// Run: node --test apps/web/tests/audience-ai.test.ts
// D-054 increment 5: Build with AI. The model's answer is untrusted: only catalog names survive, only known
// operators and channels, bounded numbers, at most 20 rows, and the result is plain builder rows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  catalogText, coerceAiAnswer, filterToAiRows, mergeRefinement, parseModelJson, userMessage, type AiCatalog, type BuilderCondition,
} from '../../../supabase/functions/_shared/audience-ai-core.ts';
import { irToFilterRoot } from '../src/lib/audience-ai-rows.ts';
import { createCohortIR, createGroup, createPropertyCondition, createEventCondition } from '../src/lib/cohorts/ir.ts';

const catalog: AiCatalog = {
  fields: [{ key: 'city', dtype: 'text' }, { key: 'orders_count', dtype: 'number' }, { key: 'email', dtype: 'text' }],
  events: ['order_placed', 'cart_abandoned'],
  audiences: [{ id: '11111111-1111-1111-1111-111111111111', name: 'VIP' }],
};
const cond = (n: unknown) => n as BuilderCondition;

test('keeps catalog names, drops invented ones and reports them', () => {
  const a = coerceAiAnswer({
    name: 'Pune buyers', understood: 'Buyers in Pune',
    rows: [
      { field: 'city', operator: 'equals', value: 'Pune' },
      { join: 'and', field: 'loyalty_tier', operator: 'equals', value: 'gold' },
      { join: 'and', event: 'order_placed', performed: 'did', times: 2, days: 90 },
      { join: 'and', event: 'made_up_event', performed: 'did' },
      { join: 'except', audience: 'VIP', member: true },
      { join: 'and', reachable: 'WhatsApp' },
      { join: 'and', reachable: 'pigeon' },
      { join: 'and', field: 'city', operator: 'DROP TABLE', value: 'x' },
    ],
  }, catalog);
  assert.equal(a.rowCount, 4);
  assert.equal(a.filter.children.length, 4);
  assert.equal(a.filter.children[0].join, undefined, 'the first row has no join');
  assert.deepEqual(cond(a.filter.children[1]).left, { kind: 'rule', rule: { kind: 'event', event: 'order_placed', performed: 'did', operator: 'count_gte', value: 2, window: { kind: 'last', value: 90, unit: 'day' } } });
  assert.equal(a.filter.children[2].join, 'except');
  assert.deepEqual(cond(a.filter.children[2]).left, { kind: 'rule', rule: { kind: 'cohort', cohortId: '11111111-1111-1111-1111-111111111111', member: true, cohortName: 'VIP' } });
  assert.deepEqual(cond(a.filter.children[3]).left, { kind: 'rule', rule: { kind: 'reachable', channel: 'whatsapp' } });
  assert.deepEqual(a.unresolved, ['field "loyalty_tier"', 'event "made_up_event"', 'channel "pigeon"', 'operator "DROP TABLE" on city']);
  assert.deepEqual(a.lines, [
    'city equals "Pune"',
    'And Did "order_placed" at least 2 times in the last 90 days',
    'Except Is in audience "VIP"',
    'And Reachable on WhatsApp',
  ]);
});

test('numbers are bounded; did_not ignores times; no days = any time', () => {
  const a = coerceAiAnswer({ rows: [
    { event: 'order_placed', performed: 'did', times: 99999, days: 0 },
    { event: 'cart_abandoned', performed: 'did_not', times: 5, days: null },
  ] }, catalog);
  assert.deepEqual(cond(a.filter.children[0]).left, { kind: 'rule', rule: { kind: 'event', event: 'order_placed', performed: 'did', operator: 'count_gte', value: 1, window: { kind: 'all_time' } } });
  assert.deepEqual(cond(a.filter.children[1]).left, { kind: 'rule', rule: { kind: 'event', event: 'cart_abandoned', performed: 'did_not', operator: 'count_gte', value: 1, window: { kind: 'all_time' } } });
});

test('one level of groups; empty values and empty answers', () => {
  const a = coerceAiAnswer({ rows: [
    { group: 'or', rows: [{ field: 'city', operator: 'equals', value: 'Pune' }, { field: 'city', operator: 'equals', value: 'Delhi' }] },
    { join: 'and', field: 'email', operator: 'is_not_empty', value: 'ignored' },
    { join: 'and', field: 'city', operator: 'equals', value: '' },
  ] }, catalog);
  assert.equal(a.rowCount, 3);
  const g = a.filter.children[0];
  assert.equal(g.type, 'group');
  assert.equal(g.type === 'group' && g.logic, 'or');
  assert.equal(g.join, undefined);
  assert.equal(cond(a.filter.children[1]).right.value, '');
  assert.deepEqual(a.lines, ['(city equals "Pune" OR city equals "Delhi")', 'And email is not empty']);
  assert.ok(a.unresolved.includes('a value for city'));

  for (const junk of [null, 'text', { rows: 'x' }, { rows: [null, 3, {}] }]) {
    const e = coerceAiAnswer(junk, catalog, 'my request');
    assert.equal(e.rowCount, 0);
    assert.equal(e.name, 'my request');
  }
});

test('at most 20 rows', () => {
  const rows = Array.from({ length: 40 }, () => ({ join: 'or', field: 'city', operator: 'equals', value: 'Pune' }));
  assert.equal(coerceAiAnswer({ rows }, catalog).rowCount, 20);
});

test('refine: rows go back to the model in its own language', () => {
  const a = coerceAiAnswer({ rows: [
    { field: 'city', operator: 'equals', value: 'Pune' },
    { join: 'or', event: 'order_placed', performed: 'did', times: 3, days: 30 },
    { join: 'and', group: 'or', rows: [{ reachable: 'email' }, { reachable: 'sms' }] },
  ] }, catalog);
  assert.deepEqual(filterToAiRows(a.filter), [
    { join: 'and', field: 'city', operator: 'equals', value: 'Pune' },
    { join: 'or', event: 'order_placed', performed: 'did', times: 3, days: 30 },
    { join: 'and', group: 'or', rows: [{ join: 'and', reachable: 'email' }, { join: 'and', reachable: 'sms' }] },
  ]);
  const msg = userMessage(catalog, 'only Delhi', a.filter, 'Unknown field');
  assert.match(msg, /CURRENT ROWS \(answer with "remove"/);
  assert.match(msg, /\n1\. \{"join":"and","field":"city"/);
  assert.match(msg, /REJECTED: Unknown field/);
  assert.match(msg, /REQUEST\nonly Delhi/);
});

test('the catalog sent to the model is names and types only', () => {
  const t = catalogText(catalog);
  assert.equal(t, 'FIELDS (key:type): city:text, orders_count:number, email:text\nEVENTS: order_placed, cart_abandoned\nAUDIENCES (id=name): 11111111-1111-1111-1111-111111111111="VIP"');
});

test('model JSON in fences or with chatter', () => {
  assert.deepEqual(parseModelJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseModelJson('Sure! {"a":2} hope it helps'), { a: 2 });
  assert.equal(parseModelJson('no json here'), null);
});

test('basic understanding: local IR becomes builder rows (events as activity rows)', () => {
  const ir = createCohortIR('user', 'customer');
  const p = createPropertyCondition('city', 'equals');
  p.value = 'Pune';
  const e = createEventCondition('order_placed');
  e.performed = 'did';
  e.operator = 'count_gte';
  e.value = 2;
  e.window = { kind: 'last', value: 2, unit: 'week' };
  const odd = createEventCondition('cart_abandoned');
  odd.operator = 'count_lte';
  ir.root = createGroup('and', [p, e, odd]);
  const { filter, skipped } = irToFilterRoot(ir);
  assert.equal(filter.children.length, 2);
  assert.deepEqual(cond(filter.children[0]).left, { kind: 'field', field: 'city' });
  assert.deepEqual(cond(filter.children[1]).left, { kind: 'rule', rule: { kind: 'event', event: 'order_placed', performed: 'did', operator: 'count_gte', value: 2, window: { kind: 'last', value: 14, unit: 'day' } } });
  assert.deepEqual(skipped, ['event "cart_abandoned"']);
});

test('names are cut at a word boundary', () => {
  const a = coerceAiAnswer({ name: 'Email ID Audience without Recent Cart Abandonment in the last month', rows: [] }, catalog);
  assert.equal(a.name, 'Email ID Audience without Recent Cart');
});

test('a change keeps current rows unless the model removes them by number', () => {
  const cur = coerceAiAnswer({ rows: [
    { event: 'order_placed', performed: 'did', times: 2, days: 90 },
    { join: 'or', reachable: 'web_push' },
  ] }, catalog).filter;
  const add = coerceAiAnswer(mergeRefinement({ name: 'x', rows: [{ join: 'and', field: 'email', operator: 'is_not_empty' }] }, cur), catalog);
  assert.deepEqual(add.lines, ['Did "order_placed" at least 2 times in the last 90 days', 'Or Reachable on Web push', 'And email is not empty']);
  const swap = coerceAiAnswer(mergeRefinement({ remove: [2, 'x', 9], rows: [{ join: 'except', audience: 'VIP' }] }, cur, 'drop web push and exclude VIP'), catalog);
  assert.deepEqual(swap.lines, ['Did "order_placed" at least 2 times in the last 90 days', 'Except Is in audience "VIP"']);
  assert.equal(coerceAiAnswer(mergeRefinement(null, cur), catalog).rowCount, 2, 'an unreadable answer keeps the current rows');
  const only = coerceAiAnswer(mergeRefinement({ remove: [1, 2], rows: [{ field: 'email', operator: 'is_not_empty' }] }, cur, 'only those with a valid email'), catalog);
  assert.equal(only.rowCount, 3, '"only those with" adds a row; removals are ignored without a removal word');
});
