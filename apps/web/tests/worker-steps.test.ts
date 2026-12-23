// Run: node --test apps/web/tests/worker-steps.test.ts
// D-041: every live workflow step either runs on the server or blocks the run. Tests each step the
// server runs (with a fake database where it needs one) and the shared row-steps module.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  batchRows, excludeStreams, formatRows, formatValue, intersectStreams, parseEligibilityRules, scoreRows,
  selectFields, splitEligible, suppressRows, unionStreams,
} from '../../../supabase/functions/pipeline-run-worker/row-steps.ts';
import { getExecutor, type Dataset, type ExecContext } from '../../../supabase/functions/pipeline-run-worker/executors.ts';
import { NOT_ON_SERVER_YET, stepAllowedIn } from '../../../supabase/functions/pipeline-run-worker/step-catalog.ts';
import { buildPlan, parseGraph, type GNode } from '../../../supabase/functions/pipeline-run-worker/graph.ts';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const ds = (rows: Record<string, unknown>[], streams?: Record<string, unknown>[][]): Dataset => ({ rows, truncated: false, streams });
const node = (type: string, config: Record<string, unknown> = {}): GNode => ({ id: `n_${type}`, type, label: type, config, disabled: false } as GNode);

/** Chainable stand-in for the Supabase client: `.in()` filters rows, other filters are recorded only. */
function fakeDb(tables: Record<string, Record<string, unknown>[]>) {
  const calls: Array<{ table: string; op: string; args: unknown[] }> = [];
  const client = {
    from(table: string) {
      let rows = [...(tables[table] ?? [])];
      const q: Record<string, unknown> = {};
      for (const op of ['select', 'eq', 'gte', 'gt', 'lte', 'ilike', 'neq', 'not', 'or', 'limit', 'order', 'range', 'update', 'insert', 'upsert']) {
        q[op] = (...args: unknown[]) => { calls.push({ table, op, args }); return q; };
      }
      q.in = (col: string, vals: unknown[]) => {
        calls.push({ table, op: 'in', args: [col, vals] });
        rows = rows.filter((r) => vals.includes(r[col]));
        return q;
      };
      q.maybeSingle = async () => ({ data: rows[0] ?? null, error: null });
      q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(ok);
      return q;
    },
  };
  return { client, calls };
}

function ctxWith(db: ReturnType<typeof fakeDb>): ExecContext {
  return {
    supabase: db.client as unknown as ExecContext['supabase'],
    tenantId: 't1', environment: 'production', runId: 'r1', runStartedAt: new Date().toISOString(), rowCap: 1000,
    graph: { nodes: [], edges: [] } as unknown as ExecContext['graph'],
    log: async () => {},
  };
}
const noDb = () => ctxWith(fakeDb({}));

/* ---------------- shared copy ---------------- */

test('the web copy of row-steps is identical to the worker copy', () => {
  const worker = readFileSync(here('../../../supabase/functions/pipeline-run-worker/row-steps.ts'), 'utf8');
  const web = readFileSync(here('../src/lib/row-steps.ts'), 'utf8');
  assert.equal(web.replace(/\r\n/g, '\n'), worker.replace(/\r\n/g, '\n'));
});

/* ---------------- palette coverage ---------------- */

test('every live step runs on the server or is listed as not on the server yet (never both)', () => {
  const src = readFileSync(here('../src/lib/data-job-nodes.ts'), 'utf8');
  const start = src.indexOf('export const NODE_PALETTE');
  const types = [...src.slice(start, src.indexOf('];', start)).matchAll(/n\('([a-z_]+)'/g)].map((m) => m[1]);
  const live = types.filter((t) => stepAllowedIn(t, 'campaign') || stepAllowedIn(t, 'journey'));
  assert.equal(live.length, 44); // Engagement added; 45 minus HTTP Request action (hidden, D-045) and Merge Streams (hidden: Union combines inputs); Read Audience added (D-053)
  const missing = live.filter((t) => !getExecutor(t) && !NOT_ON_SERVER_YET.includes(t));
  assert.deepEqual(missing, [], `live steps with no server code and not blocked: ${missing.join(', ')}`);
  const both = NOT_ON_SERVER_YET.filter((t) => getExecutor(t));
  assert.deepEqual(both, [], 'a step with server code is still blocked');
  for (const t of NOT_ON_SERVER_YET) assert.ok(live.includes(t), `${t} is not a live step`);
});

test('a workflow with an enabled step the server cannot run is refused; disabled is fine', () => {
  const g = (disabled: boolean) => parseGraph({
    nodes: [
      { id: 'a', type: 'pipelineNode', data: { stepType: 'source', label: 'Read' } },
      { id: 'b', type: 'pipelineNode', data: { stepType: 'source_connector', label: 'Suppress', disabled } },
      { id: 'c', type: 'pipelineNode', data: { stepType: 'action_db_write', label: 'Write' } },
    ],
    edges: [{ id: 'e1', source: 'a', target: 'b' }, { id: 'e2', source: 'b', target: 'c' }],
  });
  assert.ok(buildPlan(g(false)).errors.some((e) => e.includes(`"Suppress" can't run on the server yet`)));
  assert.ok(!buildPlan(g(true)).errors.some((e) => e.includes("can't run on the server")));
});

/* ---------------- Select Fields ---------------- */

test('Select Fields keeps or removes the listed columns', () => {
  const rows = [{ id: 1, email: 'a@x.com', phone: '1' }];
  assert.deepEqual(selectFields(rows, { fields: 'id\nemail' }), [{ id: 1, email: 'a@x.com' }]);
  assert.deepEqual(selectFields(rows, { fields: 'phone', exclude: true }), [{ id: 1, email: 'a@x.com' }]);
  assert.deepEqual(selectFields(rows, { fields: 'id, nope' }), [{ id: 1 }]);
  assert.equal(selectFields(rows, { fields: '' }), rows);
});

/* ---------------- Format ---------------- */

test('Format: every operation', () => {
  assert.equal(formatValue('  Hello ', 'trim'), 'Hello');
  assert.equal(formatValue('ABC', 'lowercase'), 'abc');
  assert.equal(formatValue('abc', 'uppercase'), 'ABC');
  assert.equal(formatValue("mary o'neil-SMITH", 'titlecase'), "Mary O'Neil-Smith");
  assert.equal(formatValue('Café Déjà Vu!', 'slug'), 'cafe-deja-vu');
  assert.equal(formatValue('2026-03-05T10:20:30Z', 'date_format', 'DD/MM/YYYY HH:mm'), '05/03/2026 10:20');
  assert.equal(formatValue('2026-03-05T10:20:30Z', 'date_format'), '2026-03-05');
  assert.equal(formatValue('not a date', 'date_format'), 'not a date');
  assert.equal(formatValue('1234567.891', 'number_format', '#,##0.00'), '1,234,567.89');
  assert.equal(formatValue('-1234.5', 'number_format', '#,##0'), '-1,235');
  assert.equal(formatValue('3.14159', 'number_format', '0.0'), '3.1');
  assert.equal(formatValue('+91 98765-43210', 'phone_format'), '+919876543210');
  assert.equal(formatValue('(987) 654-3210', 'phone_format'), '9876543210');
  assert.equal(formatValue(null, 'uppercase'), null);
});

test('Format changes only the chosen column and refuses a missing column', () => {
  assert.deepEqual(formatRows([{ email: 'A@X.COM', n: 'B' }, { n: 'c' }], { field: 'email', operation: 'lowercase' }), [{ email: 'a@x.com', n: 'B' }, { n: 'c' }]);
  assert.throws(() => formatRows([], { field: '', operation: 'trim' }), /pick the column/);
  assert.throws(() => formatRows([], { field: 'a', operation: 'explode' }), /unknown operation/);
});

/* ---------------- Union / Intersection / Exclusion ---------------- */

const A = [{ customer_id: 'c1', src: 'a' }, { customer_id: 'c2', src: 'a' }, { customer_id: 'c3', src: 'a' }];
const B = [{ customer_id: 'C2', src: 'b' }, { customer_id: 'c4', src: 'b' }];
const C = [{ customer_id: 'c2', src: 'c' }, { customer_id: 'c3', src: 'c' }];

test('Union appends, and removes duplicates by key when asked', () => {
  assert.equal(unionStreams([A, B], { key_fields: '' }).rows.length, 5);
  const r = unionStreams([A, B], { key_fields: 'customer_id', remove_duplicates: true });
  assert.deepEqual(r.rows.map((x) => x.customer_id), ['c1', 'c2', 'c3', 'c4']);
  assert.equal(r.duplicates, 1);
  assert.equal(unionStreams([A, B], { key_fields: 'customer_id', remove_duplicates: false }).rows.length, 5);
});

test('Intersection keeps first-input rows found in every other input', () => {
  assert.deepEqual(intersectStreams([A, B, C], { key_fields: 'customer_id' }).map((r) => r.customer_id), ['c2']);
  assert.deepEqual(intersectStreams([A, C], {}).map((r) => r.customer_id), ['c2', 'c3']); // key defaults to customer_id
  assert.throws(() => intersectStreams([A], {}), /at least 2/);
  assert.throws(() => intersectStreams([[{ x: 1 }], [{ x: 1 }]], {}), /Pick the key fields/);
});

test('Exclusion removes first-input rows found in the others', () => {
  const r = excludeStreams([A, B], { key_fields: 'customer_id' });
  assert.deepEqual(r.kept.map((x) => x.customer_id), ['c1', 'c3']);
  assert.deepEqual(r.excluded.map((x) => x.customer_id), ['c2']);
  assert.throws(() => excludeStreams([A], {}), /needs 2 incoming links/);
});

test('set executors use the separate input streams the worker passes', async () => {
  const input = ds([...A, ...B], [A, B]);
  const ex = await getExecutor('set_exclusion')!(noDb(), node('set_exclusion', { key_fields: 'customer_id' }), input);
  assert.deepEqual(ex.out.rows.map((r) => r.customer_id), ['c1', 'c3']);
  assert.equal(ex.branches?.excluded.rows.length, 1);
  assert.equal(ex.recordsIn, 3);
  const inter = await getExecutor('set_intersection')!(noDb(), node('set_intersection', { key_fields: 'customer_id' }), input);
  assert.deepEqual(inter.out.rows.map((r) => r.customer_id), ['c2']);
  const uni = await getExecutor('set_union')!(noDb(), node('set_union', { key_fields: 'customer_id', remove_duplicates: true }), input);
  assert.equal(uni.out.rows.length, 4);
  await assert.rejects(getExecutor('set_exclusion')!(noDb(), node('set_exclusion'), ds(A, [A])), /exactly 2 incoming links/);
});

/* ---------------- Eligibility ---------------- */

test('Eligibility rules: parse, match, and split with a reason', () => {
  assert.deepEqual(parseEligibilityRules('loyalty_tier in [Gold, Platinum]\nage >= 18\n# comment\nemail is_not_empty'), [
    { field: 'loyalty_tier', operator: 'in', value: 'Gold, Platinum' },
    { field: 'age', operator: 'gte', value: '18' },
    { field: 'email', operator: 'not_empty', value: '' },
  ]);
  assert.throws(() => parseEligibilityRules('age is old'), /can't read rule/);
  const rows = [
    { id: 1, loyalty_tier: 'gold', age: 30, email: 'a@x' },
    { id: 2, loyalty_tier: 'Silver', age: 40, email: 'b@x' },
    { id: 3, loyalty_tier: 'Platinum', age: 16, email: 'c@x' },
    { id: 4, loyalty_tier: 'Gold', age: 22, email: '' },
  ];
  const r = splitEligible(rows, { rules: 'loyalty_tier IN [Gold, Platinum]\nage >= 18\nemail is_not_empty' });
  assert.deepEqual(r.eligible.map((x) => x.id), [1]);
  assert.deepEqual(r.ineligible.map((x) => x._ineligible_reason), ['loyalty_tier in Gold, Platinum', 'age gte 18', 'email not_empty']);
  assert.equal(splitEligible(rows, { rules: '' }).eligible.length, 4);
});

test('Eligibility executor routes Eligible / Ineligible outputs', async () => {
  const res = await getExecutor('decision_eligibility')!(noDb(), node('decision_eligibility', { rules: 'age > 20' }), ds([{ age: 30 }, { age: 10 }]));
  assert.equal(res.branches?.eligible.rows.length, 1);
  assert.equal(res.branches?.ineligible.rows.length, 1);
  assert.equal(res.recordsOut, 1);
});

/* ---------------- Score / Batch ---------------- */

test('Score: weights and models, no randomness', () => {
  const rows = [{ email_opens: 80, site_visits: 50, purchases: 200 }];
  assert.equal(scoreRows(rows, { field_weights: 'email_opens: 0.3\nsite_visits: 0.4\npurchases: 0.3', output_field: 's' })[0].s, 74);
  assert.equal(scoreRows([{ engagement_score: 70 }], { model: 'churn' })[0].score, 30);
  assert.equal(scoreRows([{}], { model: 'engagement' })[0].score, 0);
  assert.throws(() => scoreRows(rows, { field_weights: 'opens 0.3' }), /can't read weight/);
});

test('Batch numbers rows from 1', () => {
  const r = batchRows([{}, {}, {}, {}, {}], { batch_size: 2 });
  assert.deepEqual(r.rows.map((x) => x._batch_number), [1, 1, 2, 2, 3]);
  assert.equal(r.batches, 3);
  assert.equal(batchRows([{}], { batch_size: 0 }).size, 1000);
});

/* ---------------- Lookup (database) ---------------- */

test('Lookup brings one column back from a reference schema, with a default', async () => {
  const db = fakeDb({
    schema_definitions: [{ table_name: 'cs_countries', status: 'published', slug: 'countries', name: 'Countries' }],
    cs_countries: [{ code: 'IN', country_name: 'India' }, { code: 'US', country_name: 'United States' }],
  });
  const res = await getExecutor('transform_lookup')!(ctxWith(db), node('transform_lookup', {
    lookup_table: 'countries', local_key: 'cc', lookup_key: 'code', return_field: 'country_name', default_value: 'Unknown',
  }), ds([{ cc: 'IN' }, { cc: 'FR' }, { cc: '' }]));
  assert.deepEqual(res.out.rows.map((r) => r.country_name), ['India', 'Unknown', 'Unknown']);
  assert.deepEqual(res.checkpoint, { found: 1, missing: 2 });
  assert.ok(db.calls.some((c) => c.table === 'cs_countries' && c.op === 'eq' && c.args[0] === 'tenant_id' && c.args[1] === 't1'));
  await assert.rejects(getExecutor('transform_lookup')!(ctxWith(db), node('transform_lookup', { lookup_table: 'countries', local_key: 'cc', return_field: 'x;drop' }), ds([])), /Return field/);
});

/* ---------------- Frequency Cap (database) ---------------- */

test('Frequency cap counts real sends per person in 1 / 7 / 30 days', async () => {
  const id1 = '11111111-1111-4111-8111-111111111111';
  const id2 = '22222222-2222-4222-8222-222222222222';
  const id3 = '33333333-3333-4333-8333-333333333333';
  const ago = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
  const db = fakeDb({
    customer_delivery_log: [
      { customer_id: id1, timestamp: ago(1), status: 'sent', channel: 'web_push' }, { customer_id: id1, timestamp: ago(2), status: 'delivered', channel: 'web_push' }, // 2 today
      { customer_id: id2, timestamp: ago(48), status: 'sent', channel: 'web_push' }, { customer_id: id2, timestamp: ago(72), status: 'sent', channel: 'web_push' }, { customer_id: id2, timestamp: ago(96), status: 'sent', channel: 'web_push' }, // 3 this week
      { customer_id: id3, timestamp: ago(1), status: 'pending', channel: 'web_push' }, { customer_id: id3, timestamp: ago(1), status: 'failed', channel: 'web_push' }, // not sends
      { customer_id: id3, timestamp: ago(1), status: 'sent', channel: 'email' }, { customer_id: id3, timestamp: ago(2), status: 'sent', channel: 'email' }, // other channel
    ],
  });
  const res = await getExecutor('decision_freq_cap')!(ctxWith(db), node('decision_freq_cap', { channel: 'push', max_per_day: 2, max_per_week: 3, max_per_month: 0 }),
    ds([{ customer_id: id1 }, { customer_id: id2 }, { customer_id: id3 }, { customer_id: '' }]));
  assert.deepEqual(res.branches?.pass.rows.map((r) => r.customer_id), [id3, '']);
  assert.deepEqual(res.branches?.capped.rows.map((r) => r._capped_reason), ['2 sent today (limit 2)', '3 sent in 7 days (limit 3)']);
  // Only real sends count, push maps to the web_push channel, and the query is scoped to the tenant.
  assert.ok(db.calls.some((c) => c.op === 'in' && c.args[0] === 'status' && !(c.args[1] as string[]).includes('pending')));
  assert.ok(db.calls.some((c) => c.op === 'in' && c.args[0] === 'channel' && (c.args[1] as string[]).includes('web_push')));
  assert.ok(db.calls.some((c) => c.op === 'eq' && c.args[0] === 'tenant_id' && c.args[1] === 't1'));
});

test('Frequency cap with no limits set passes everyone without reading history', async () => {
  const db = fakeDb({});
  const res = await getExecutor('decision_freq_cap')!(ctxWith(db), node('decision_freq_cap', { max_per_day: 0 }), ds([{ id: 'x' }]));
  assert.equal(res.out.rows.length, 1);
  assert.equal(db.calls.length, 0);
});

/* ---------------- simple executors ---------------- */

test('Select, Format, Score, Batch and End executors run on the server', async () => {
  const c = noDb();
  assert.deepEqual((await getExecutor('transform_select')!(c, node('transform_select', { fields: 'a' }), ds([{ a: 1, b: 2 }]))).out.rows, [{ a: 1 }]);
  assert.deepEqual((await getExecutor('transform_format')!(c, node('transform_format', { field: 'a', operation: 'uppercase' }), ds([{ a: 'x' }]))).out.rows, [{ a: 'X' }]);
  assert.equal((await getExecutor('decision_score')!(c, node('decision_score', { field_weights: 'a: 1' }), ds([{ a: 42 }]))).out.rows[0].score, 42);
  assert.equal((await getExecutor('flow_batch')!(c, node('flow_batch', { batch_size: 1 }), ds([{}, {}]))).out.rows[1]._batch_number, 2);
  const end = await getExecutor('flow_end')!(c, node('flow_end'), ds([{ a: 1 }], [[{ a: 1 }]]));
  assert.equal(end.out.streams, undefined, 'passthrough must not carry streams into stored outputs');
});

/* ---------------- Suppression (database) ---------------- */

test('Suppression rule: exclusion list first, then consent', () => {
  const facts = { excluded: new Map([['c1', 'Asked to stop']]), consented: new Set(['c1', 'c2']) };
  const rows = [{ customer_id: 'C1' }, { customer_id: 'c2' }, { customer_id: 'c3' }, { email: 'x@y' }];
  const off = suppressRows(rows, { require_consent: false }, facts);
  assert.deepEqual(off.suppressed.map((r) => r._suppression_reason), ['On exclusion list: Asked to stop']);
  assert.equal(off.pass.length, 3);
  const on = suppressRows(rows, { require_consent: true }, facts);
  assert.deepEqual(on.pass.map((r) => r.customer_id), ['c2']);
  assert.deepEqual(on.byReason, { 'On exclusion list': 1, 'No marketing consent': 1, 'No customer profile to check consent': 1 });
});

test('Suppression executor reads active, matching-channel exclusions and consent for the tenant', async () => {
  const id = (n: number) => `${n}${n}${n}${n}${n}${n}${n}${n}-0000-4000-8000-000000000000`;
  const today = new Date().toISOString().slice(0, 10);
  const db = fakeDb({
    exclusions: [
      { customer_id: id(1), channel: null, reason: 'Complaint', start_date: '2026-01-01', end_date: null },
      { customer_id: id(2), channel: 'sms', reason: 'SMS only', start_date: '2026-01-01', end_date: null },
      { customer_id: id(3), channel: 'email', reason: 'Ended', start_date: '2026-01-01', end_date: '2026-01-31' },
      { customer_id: id(4), channel: 'email', reason: 'Not yet', start_date: '2999-01-01', end_date: null },
      { customer_id: id(5), channel: 'email', reason: 'Bounced', start_date: today, end_date: null },
    ],
    customers: [{ id: id(1) }, { id: id(2) }, { id: id(3) }, { id: id(4) }],
  });
  const rows = [1, 2, 3, 4, 5, 6].map((n) => ({ customer_id: id(n) }));
  const res = await getExecutor('decision_suppression')!(ctxWith(db), node('decision_suppression', { channel: 'email', require_consent: true }), ds(rows));
  assert.deepEqual(res.branches?.pass.rows.map((r) => r.customer_id), [id(2), id(3), id(4)]);
  assert.deepEqual(res.branches?.suppressed.rows.map((r) => r._suppression_reason), ['On exclusion list: Complaint', 'On exclusion list: Bounced', 'No marketing consent']);
  assert.ok(db.calls.some((c) => c.table === 'exclusions' && c.op === 'eq' && c.args[0] === 'tenant_id' && c.args[1] === 't1'));
  assert.ok(db.calls.some((c) => c.table === 'customers' && c.op === 'eq' && c.args[0] === 'global_consent' && c.args[1] === true));
  // Consent off: customers table is not read.
  const db2 = fakeDb({ exclusions: [] });
  await getExecutor('decision_suppression')!(ctxWith(db2), node('decision_suppression', { channel: 'all' }), ds(rows));
  assert.ok(!db2.calls.some((c) => c.table === 'customers'));
});

/* ---------------- D-043: Aggregate, Deduplicate, Split, Merge, HTTP Request, Join, Wait ---------------- */

import {
  aggregateRows, dedupeRows, mergeStreams, parseMetrics, refusedUrlReason, splitRows,
} from '../../../supabase/functions/pipeline-run-worker/row-steps.ts';
import { WaitError } from '../../../supabase/functions/pipeline-run-worker/executors.ts';

test('Aggregate: groups, every function, defaults and errors', () => {
  const rows = [
    { city: 'Pune', v: 10, e: 'a' }, { city: 'Pune', v: '20', e: 'a' }, { city: 'Delhi', v: 'x', e: 'b' }, { city: 'Delhi', v: null, e: '' },
  ];
  const out = aggregateRows(rows, { group_by: 'city', metrics_text: 'count * n\nsum v total\navg v mean\nmin v lo\nmax v hi\ncount_distinct e people\ncount e with_e' });
  assert.deepEqual(out, [
    { city: 'Pune', n: 2, total: 30, mean: 15, lo: 10, hi: 20, people: 1, with_e: 2 },
    { city: 'Delhi', n: 2, total: 0, mean: null, lo: null, hi: null, people: 1, with_e: 1 },
  ]);
  assert.deepEqual(aggregateRows(rows, {}), [{ total: 4 }]); // no group-by, no metrics: one totals row
  assert.deepEqual(aggregateRows([], {}), [{ total: 0 }]);
  assert.deepEqual(parseMetrics({ metrics: [{ fn: 'sum', field: 'v', alias: 's' }] }), [{ fn: 'sum', field: 'v', alias: 's' }]); // older saved list still read
  assert.throws(() => aggregateRows(rows, { metrics_text: 'median v' }), /unknown function/);
  assert.throws(() => aggregateRows(rows, { metrics_text: 'sum' }), /needs a column/);
});

test('Deduplicate: keys (case-insensitive), keep last, extra copies, whole-row', () => {
  const rows = [{ id: 1, e: 'A@x' }, { id: 2, e: 'a@x ' }, { id: 3, e: 'b@x' }, { id: 4, e: 'a@x' }];
  assert.deepEqual(dedupeRows(rows, { keys: 'e' }).kept.map((r) => r.id), [1, 3]);
  assert.deepEqual(dedupeRows(rows, { keys: 'e', keep: 'last' }).kept.map((r) => r.id), [3, 4]);
  const one = dedupeRows(rows, { keys: 'e', max_duplicates: '1' });
  assert.deepEqual(one.kept.map((r) => [r.id, r._duplicate_number]), [[1, undefined], [2, 1], [3, undefined]]);
  assert.deepEqual(one.removed.map((r) => r.id), [4]);
  assert.equal(dedupeRows(rows, { keys: 'e', max_duplicates: -1 }).removed.length, 0);
  assert.equal(dedupeRows([{ a: 1, b: 2 }, { b: 2, a: 1 }], {}).kept.length, 1); // whole row, column order ignored
});

test('Deduplicate executor sends removed rows to Duplicates only when asked', async () => {
  const rows = [{ e: 'a' }, { e: 'a' }];
  const on = await getExecutor('transform_dedupe')!(noDb(), node('transform_dedupe', { keys: 'e', output_duplicates: true }), ds(rows));
  assert.equal(on.branches?.duplicates.rows.length, 1);
  assert.equal(on.recordsFailed, 0);
  const off = await getExecutor('transform_dedupe')!(noDb(), node('transform_dedupe', { keys: 'e' }), ds(rows));
  assert.equal(off.branches, undefined);
});

test('Split Stream: every operator, and errors', () => {
  const rows = [{ c: 'IN' }, { c: 'us' }, { c: 'United Kingdom' }, { c: '' }];
  const ids = (cfg: Record<string, unknown>) => splitRows(rows, { field: 'c', ...cfg }).match.map((r) => r.c);
  assert.deepEqual(ids({ operator: 'equals', value: 'in' }), ['IN']);
  assert.deepEqual(ids({ operator: 'in', value: 'IN, US' }), ['IN', 'us']);
  assert.deepEqual(ids({ operator: 'contains', value: 'king' }), ['United Kingdom']);
  assert.deepEqual(ids({ operator: 'regex', value: '^[A-Z]{2}$' }), ['IN']);
  assert.equal(splitRows(rows, { field: 'c', operator: 'equals', value: 'in' }).other.length, 3);
  assert.throws(() => splitRows(rows, { field: '' }), /pick the column/);
  assert.throws(() => splitRows(rows, { field: 'c', operator: 'regex', value: '(' }), /not a valid pattern/);
});

test('Merge Streams: append, interleave, union, dedupe keys', async () => {
  const a = [{ e: 'x', s: 'a' }, { e: 'y', s: 'a' }, { e: 'z', s: 'a' }];
  const b = [{ e: 'Y', s: 'b' }, { e: 'w', s: 'b' }];
  assert.equal(mergeStreams([a, b], {}).rows.length, 5);
  assert.deepEqual(mergeStreams([a, b], { mode: 'interleave' }).rows.map((r) => r.e), ['x', 'Y', 'y', 'w', 'z']);
  assert.deepEqual(mergeStreams([a, b], { dedupe_keys: 'e' }).rows.map((r) => r.e), ['x', 'y', 'z', 'w']);
  assert.equal(mergeStreams([[{ a: 1 }], [{ a: 1 }]], { mode: 'union' }).rows.length, 1);
  assert.equal(mergeStreams([[{ e: '' }], [{ e: '' }]], { dedupe_keys: 'e' }).rows.length, 2); // empty key is never a duplicate
  assert.throws(() => mergeStreams([a], { mode: 'zip' }), /unknown mode/);
  const res = await getExecutor('merge_streams')!(noDb(), node('merge_streams', { dedupe_keys: 'e' }), ds([...a, ...b], [a, b]));
  assert.equal(res.out.rows.length, 4);
  assert.deepEqual(res.checkpoint, { removed: 1 });
});

test('HTTP Request refuses internal addresses', () => {
  for (const u of ['http://localhost/x', 'http://127.0.0.1', 'http://10.1.2.3', 'http://172.20.0.1', 'http://192.168.1.1', 'http://169.254.169.254/latest',
    'http://100.64.0.1', 'http://[::1]/', 'http://[fd00::1]/', 'http://metadata.internal', 'http://intranet', 'ftp://example.com', 'https://u:p@example.com', 'nope']) {
    assert.notEqual(refusedUrlReason(u), '', u);
  }
  for (const u of ['https://api.example.com/v1?x=1', 'http://8.8.8.8/', 'https://172.15.0.1']) assert.equal(refusedUrlReason(u), '', u);
});

test('HTTP Request executor: JSON shapes, pagination, retries, errors', async () => {
  const realFetch = globalThis.fetch;
  const seen: string[] = [];
  let failFirst = true;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    seen.push(`${init.method} ${url}`);
    assert.equal(init.redirect, 'manual');
    if (url.includes('flaky') && failFirst) { failFirst = false; return new Response('busy', { status: 503 }); }
    if (url.includes('redirect')) return new Response('', { status: 302, headers: { location: 'http://10.0.0.1' } });
    if (url.includes('html')) return new Response('<html>', { status: 200 });
    if (url.includes('missing')) return new Response('no', { status: 404 });
    const page = Number(new URL(url).searchParams.get('page') ?? 1);
    return new Response(JSON.stringify(page <= 2 ? { data: [{ id: page }] } : { data: [] }), { status: 200 });
  }) as typeof fetch;
  try {
    const run = (cfg: Record<string, unknown>) => getExecutor('source_api')!(noDb(), node('source_api', { method: 'GET', ...cfg }), ds([]));
    const paged = await run({ url: 'https://api.example.com/flaky', pagination: 'page', retry_count: 2 });
    assert.deepEqual(paged.out.rows, [{ id: 1 }, { id: 2 }]);
    assert.equal(seen.filter((s) => s.includes('flaky')).length, 4); // 503 retried, then pages 1, 2, 3
    await assert.rejects(run({ url: 'https://api.example.com/redirect' }), /redirects/);
    await assert.rejects(run({ url: 'https://api.example.com/html' }), /did not return JSON/);
    await assert.rejects(run({ url: 'https://api.example.com/missing' }), /HTTP 404/);
    await assert.rejects(run({ url: 'http://169.254.169.254/latest/meta-data' }), /public address/);
    await assert.rejects(run({ url: 'https://api.example.com/x', headers: '{bad' }), /Headers must be JSON/);
    await assert.rejects(run({ url: 'https://api.example.com/x', method: 'DELETE' }), /not allowed/);
    await assert.rejects(run({ url: '' }), /set the API URL/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('Join adds the matching schema rows; inner drops rows with no match', async () => {
  const db = fakeDb({
    schema_definitions: [{ table_name: 'cs_orders', status: 'published', slug: 'orders', name: 'Orders' }],
    cs_orders: [{ customer_id: 'c1', total: 5 }, { customer_id: 'c1', total: 7 }, { customer_id: 'c9', total: 1 }],
  });
  const rows = [{ id: 'c1', name: 'A' }, { id: 'c2', name: 'B' }];
  const left = await getExecutor('transform_join')!(ctxWith(db), node('transform_join', { right_schema: 'orders', left_key: 'id', right_key: 'customer_id', join_type: 'left' }), ds(rows));
  assert.deepEqual(left.out.rows.map((r) => [r.name, r.total]), [['A', 5], ['A', 7], ['B', undefined]]);
  const inner = await getExecutor('transform_join')!(ctxWith(db), node('transform_join', { right_schema: 'orders', left_key: 'id', right_key: 'customer_id', join_type: 'inner' }), ds(rows));
  assert.equal(inner.out.rows.length, 2);
  await assert.rejects(getExecutor('transform_join')!(ctxWith(db), node('transform_join', { right_schema: '' }), ds(rows)), /No schema selected/);
});

test('Wait: zero passes through, long waits park the run, a date in the past continues', async () => {
  const c = noDb();
  const zero = await getExecutor('flow_wait')!(c, node('flow_wait', { wait_type: 'duration', minutes: 0 }), ds([{ a: 1 }]));
  assert.equal(zero.out.rows.length, 1);
  const past = await getExecutor('flow_wait')!(c, node('flow_wait', { wait_type: 'datetime', until_datetime: '2020-01-01T00:00:00Z' }), ds([{ a: 1 }]));
  assert.equal(past.out.rows.length, 1);
  const db = fakeDb({});
  await assert.rejects(getExecutor('flow_wait')!(ctxWith(db), node('flow_wait', { wait_type: 'duration', days: 1 }), ds([{ a: 1 }])), (e: unknown) => e instanceof WaitError);
  assert.ok(db.calls.some((x) => x.table === 'data_job_runs' && x.op === 'eq'));
});

/* ---------------- Read Schema settings (D-043) ---------------- */

const custSchema = [{ table_name: 'customers', status: 'published', slug: 'customers', name: 'Customers' }];

test('Read Schema: Incremental reads only records after the last successful full run', async () => {
  const db = fakeDb({
    schema_definitions: custSchema,
    data_job_runs: [{ started_at: '2026-12-08T00:00:00Z' }],
    customers: [{ id: 'c1', tenant_id: 't1', updated_at: '2026-12-09T00:00:00Z' }],
  });
  const ctx = { ...ctxWith(db), run: { jobId: 'j1', runMode: 'full', sendAuthorization: null } };
  const res = await getExecutor('source')!(ctx, node('source', { schema: 'customers', incremental: true, incremental_field: 'updated_at' }), ds([]));
  assert.equal(res.out.rows.length, 1);
  const runQ = db.calls.filter((c) => c.table === 'data_job_runs');
  assert.ok(runQ.some((c) => c.op === 'eq' && c.args[0] === 'status' && c.args[1] === 'succeeded'));
  assert.ok(runQ.some((c) => c.op === 'neq' && c.args[0] === 'id' && c.args[1] === 'r1'), 'not this run');
  assert.ok(db.calls.some((c) => c.table === 'customers' && c.op === 'gt' && c.args[0] === 'updated_at' && c.args[1] === '2026-12-08T00:00:00Z'));
  await assert.rejects(
    getExecutor('source')!(ctx, node('source', { schema: 'customers', incremental: true, incremental_field: 'bad field;' }), ds([])),
    /not a valid column/,
  );
});

test('Read Schema: Incremental on the first run reads everything', async () => {
  const db = fakeDb({ schema_definitions: custSchema, data_job_runs: [], customers: [{ id: 'c1' }] });
  const ctx = { ...ctxWith(db), run: { jobId: 'j1', runMode: 'full', sendAuthorization: null } };
  await getExecutor('source')!(ctx, node('source', { schema: 'customers', incremental: true, incremental_field: 'updated_at' }), ds([]));
  assert.equal(db.calls.some((c) => c.table === 'customers' && c.op === 'gt'), false);
});

test('Read Schema: When no records found — End marks the path ended, Continue does not', async () => {
  const end = await getExecutor('source')!(ctxWith(fakeDb({ schema_definitions: custSchema, customers: [] })), node('source', { schema: 'customers', on_empty: 'end' }), ds([]));
  assert.deepEqual(end.checkpoint, { end_path: true });
  const go = await getExecutor('source')!(ctxWith(fakeDb({ schema_definitions: custSchema, customers: [] })), node('source', { schema: 'customers', on_empty: 'continue' }), ds([]));
  assert.equal(go.checkpoint, undefined);
  const some = await getExecutor('source')!(ctxWith(fakeDb({ schema_definitions: custSchema, customers: [{ id: 'c1' }] })), node('source', { schema: 'customers', on_empty: 'end' }), ds([]));
  assert.equal(some.checkpoint, undefined);
});

test('Read Schema: On query error — Continue with no records, or fail the step', async () => {
  const failing = fakeDb({ schema_definitions: custSchema });
  const from = failing.client.from;
  failing.client.from = (t: string) => {
    const q = from(t) as Record<string, unknown>;
    if (t === 'schema_definitions') return q;
    q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: 'permission denied' } }).then(ok);
    return q;
  };
  const res = await getExecutor('source')!(ctxWith(failing), node('source', { schema: 'customers', on_error: 'continue_empty' }), ds([]));
  assert.deepEqual(res.out.rows, []);
  await assert.rejects(getExecutor('source')!(ctxWith(failing), node('source', { schema: 'customers' }), ds([])), /permission denied/);
});

/* Split Stream copy mode: every row goes to every named stream (2-6). */
import { splitStreamOutputs } from '../../../supabase/functions/pipeline-run-worker/row-steps.ts';

test('Split Stream streams: defaults, names, limits and the older Match / Other split', () => {
  assert.deepEqual(splitStreamOutputs({}), [{ id: 'stream_1', label: 'Stream 1' }, { id: 'stream_2', label: 'Stream 2' }]);
  const named = splitStreamOutputs({ streams: [{ id: 'stream_1', name: 'Email' }, { id: 'stream_3', name: '  ' }, { id: 'stream_1', name: 'dup' }, { id: 'bad', name: 'x' }] });
  assert.deepEqual(named, [{ id: 'stream_1', label: 'Email' }, { id: 'stream_3', label: 'Stream 3' }]);
  const many = splitStreamOutputs({ streams: [1, 2, 3, 4, 5, 6].map((i) => ({ id: `stream_${i}`, name: `S${i}` })).concat([{ id: 'stream_7', name: 'S7' }]) });
  assert.equal(many?.length, 6);
  assert.deepEqual(splitStreamOutputs({ streams: [{ id: 'stream_2', name: 'Only' }] })?.map((s) => s.id), ['stream_2', 'stream_1']);
  assert.equal(splitStreamOutputs({ field: 'country', operator: 'equals', value: 'IN' }), null);
});

test('Split Stream executor copies every row to each stream, as separate copies', async () => {
  const rows = [{ id: 1, city: 'Pune' }, { id: 2, city: 'Delhi' }];
  const res = await getExecutor('transform_split')!(noDb(), node('transform_split', { streams: [{ id: 'stream_1', name: 'Email' }, { id: 'stream_2', name: 'SMS' }, { id: 'stream_4', name: 'Push' }] }), ds(rows));
  assert.deepEqual(Object.keys(res.branches ?? {}), ['stream_1', 'stream_2', 'stream_4']);
  for (const b of Object.values(res.branches ?? {})) assert.deepEqual(b.rows, rows);
  assert.equal(res.recordsOut, 2);
  res.branches!.stream_1.rows[0].city = 'changed';
  assert.equal(res.branches!.stream_2.rows[0].city, 'Pune');
  const legacy = await getExecutor('transform_split')!(noDb(), node('transform_split', { field: 'city', value: 'pune' }), ds(rows));
  assert.equal(legacy.branches?.match.rows.length, 1);
  assert.equal(legacy.branches?.other.rows.length, 1);
});

test('Merge Streams takes up to 6 incoming streams and puts them out as one', () => {
  const s = (n: number) => Array.from({ length: n }, (_, i) => [{ id: `${n}-${i}` }]);
  assert.equal(mergeStreams(s(6), {}).rows.length, 6);
  assert.throws(() => mergeStreams(s(7), {}), /up to 6 incoming links/);
});

/* Union / Intersection input checks: identity column, names, value types, strict / flexible columns. */
import { alignColumns, checkSetInputs, fillFromOthers, valueKind } from '../../../supabase/functions/pipeline-run-worker/row-steps.ts';

test('value kinds: numeric text is a number, "$50" is text', () => {
  assert.equal(valueKind(50), 'number');
  assert.equal(valueKind('50'), 'number');
  assert.equal(valueKind('$50'), 'text');
  assert.equal(valueKind('2026-12-20'), 'date');
  assert.equal(valueKind('true'), 'boolean');
  assert.equal(valueKind(''), null);
});

test('Union / Intersection check the inputs line up', () => {
  const a = [{ customer_id: 'c1', first_name: 'Asha', cart_value: 50 }];
  const b = [{ customer_id: 'c2', firstName: 'Ravi', cart_value: '$40', webinar: 'AI' }];
  const flex = checkSetInputs([a, b], { key_fields: 'customer_id' }, 'Intersection', ['Web', 'Email']);
  assert.deepEqual(flex.keys, ['customer_id']);
  assert.ok(flex.issues.every((i) => i.level === 'error')); // both steps need the same structure
  assert.ok(flex.issues.some((i) => /"first_name" and "firstName"/.test(i.message)));
  assert.ok(flex.issues.some((i) => /"cart_value" holds different kinds/.test(i.message) && /"Web"/.test(i.message)));
  const strict = checkSetInputs([a, b], { key_fields: 'customer_id' }, 'Union', ['Web', 'Email']); // Union is always strict
  assert.ok(strict.issues.some((i) => i.level === 'error' && /"Web" is missing/.test(i.message)));
  // Identity column missing in one input is always an error.
  const noKey = checkSetInputs([a, [{ email: 'x@y.in' }]], { key_fields: 'customer_id' }, 'Union');
  assert.ok(noKey.issues.some((i) => i.level === 'error' && /input 2 has no "customer_id"/.test(i.message)));
  // Union without any identity keeps all rows with a warning; Intersection needs one.
  assert.equal(checkSetInputs([[{ x: 1 }], [{ x: 2 }]], {}, 'Union').issues[0].level, 'warn');
  assert.throws(() => checkSetInputs([[{ x: 1 }], [{ x: 2 }]], {}, 'Intersection'), /Pick the key fields/);
  // Empty inputs are not checked.
  assert.equal(checkSetInputs([a, []], { key_fields: 'customer_id', column_mode: 'strict' }, 'Union').issues.length, 0);
});

test('flexible columns: every row gets every column; Intersection fills from the other inputs', () => {
  assert.deepEqual(alignColumns([{ id: 1 }], ['id', 'webinar']), [{ id: 1, webinar: null }]);
  const rows = fillFromOthers([{ id: 'c1', phone: '' }], [[{ id: 'c1', phone: '' }], [{ id: 'C1', phone: '98', city: 'Pune' }]], ['id']);
  assert.deepEqual(rows, [{ id: 'c1', phone: '98', city: 'Pune' }]);
});

test('Union executor stops on a missing identity column and dedupes by the found key', async () => {
  const ok = await getExecutor('set_union')!(noDb(), node('set_union', { remove_duplicates: true }), ds([], [[{ customer_id: 'c1', a: 1 }], [{ customer_id: 'c1', a: 2 }, { customer_id: 'c2', a: 3 }]]));
  assert.equal(ok.out.rows.length, 2);
  assert.deepEqual(ok.out.rows.map((r) => r.a), [1, 3]);
  await assert.rejects(getExecutor('set_union')!(noDb(), node('set_union', { key_fields: 'customer_id' }), ds([], [[{ customer_id: 'c1' }], [{ email: 'x@y.in' }]])), /inputs do not line up/);
});

test('Union: exactly 2 inputs, same structure, primary row wins, several identity columns', async () => {
  const run = (cfg: Record<string, unknown>, streams: Record<string, unknown>[][], sources = ['a:', 'b:']) =>
    getExecutor('set_union')!(noDb(), node('set_union', cfg), { rows: streams.flat(), truncated: false, streams, streamSources: sources });
  const A = [{ customer_id: 'c1', city: 'Pune' }, { customer_id: 'c2', city: 'Delhi' }];
  const B = [{ customer_id: 'c1', city: 'Mumbai' }, { customer_id: 'c3', city: 'Goa' }];
  await assert.rejects(run({}, [A, B, B], ['a:', 'b:', 'c:']), /exactly 2 incoming links/);
  const first = await run({ key_fields: 'customer_id' }, [A, B]);
  assert.deepEqual(first.out.rows.map((r) => `${r.customer_id}:${r.city}`), ['c1:Pune', 'c2:Delhi', 'c3:Goa']);
  const swapped = await run({ key_fields: 'customer_id', primary_source: 'b:' }, [A, B]);
  assert.deepEqual(swapped.out.rows.map((r) => `${r.customer_id}:${r.city}`), ['c1:Mumbai', 'c3:Goa', 'c2:Delhi']);
  // Same structure is required for Union (no Flexible).
  await assert.rejects(run({ key_fields: 'customer_id', column_mode: 'flexible' }, [A, [{ customer_id: 'c9' }]]), /missing "city".*same columns in both inputs/);
  // Several identity columns: same person only when all match.
  const multi = await run({ key_fields: 'customer_id, city' }, [A, B]);
  assert.equal(multi.out.rows.length, 4);
});

test('Intersection: exactly 2 inputs, same structure, only people in both, primary rows go ahead', async () => {
  const run = (cfg: Record<string, unknown>, streams: Record<string, unknown>[][], sources = ['a:', 'b:']) =>
    getExecutor('set_intersection')!(noDb(), node('set_intersection', cfg), { rows: streams.flat(), truncated: false, streams, streamSources: sources });
  const A = [{ customer_id: 'c1', city: 'Pune' }, { customer_id: 'c2', city: 'Delhi' }];
  const B = [{ customer_id: 'c1', city: 'Mumbai' }, { customer_id: 'c3', city: 'Goa' }];
  await assert.rejects(run({}, [A, B, B], ['a:', 'b:', 'c:']), /exactly 2 incoming links/);
  assert.deepEqual((await run({ key_fields: 'customer_id' }, [A, B])).out.rows, [{ customer_id: 'c1', city: 'Pune' }]);
  assert.deepEqual((await run({ key_fields: 'customer_id', primary_source: 'b:' }, [A, B])).out.rows, [{ customer_id: 'c1', city: 'Mumbai' }]);
  assert.equal((await run({ key_fields: 'customer_id, city' }, [A, B])).out.rows.length, 0);
  await assert.rejects(run({ key_fields: 'customer_id' }, [A, [{ customer_id: 'c1' }]]), /Intersection needs the same columns in both inputs/);
});

test('Exclusion: exactly 2 inputs, primary minus exclusion set by identity columns', async () => {
  const run = (cfg: Record<string, unknown>, streams: Record<string, unknown>[][], sources = ['a:', 'b:']) =>
    getExecutor('set_exclusion')!(noDb(), node('set_exclusion', cfg), { rows: streams.flat(), truncated: false, streams, streamSources: sources });
  const A = [{ customer_id: 'c1', email: 'a@x.in', city: 'Pune' }, { customer_id: 'c2', email: 'b@x.in', city: 'Delhi' }, { customer_id: 'c3', email: 'c@x.in', city: 'Goa' }];
  const X = [{ customer_id: 'c2', email: 'b@x.in' }]; // exclusion set: only identity columns is fine
  await assert.rejects(run({}, [A, X, X], ['a:', 'b:', 'c:']), /exactly 2 incoming links/);
  const res = await run({ key_fields: 'customer_id' }, [A, X]);
  assert.deepEqual(res.out.rows.map((r) => r.customer_id), ['c1', 'c3']);
  assert.deepEqual(res.out.rows[0], A[0]); // primary rows unchanged
  assert.deepEqual(res.branches?.excluded.rows.map((r) => r.customer_id), ['c2']);
  // Primary switched: the exclusion set becomes the input that is kept.
  const swapped = await run({ key_fields: 'customer_id', primary_source: 'b:' }, [A, X]);
  assert.equal(swapped.out.rows.length, 0);
  // Several identity columns: removed only when all match.
  const multi = await run({ key_fields: 'customer_id, email' }, [A, [{ customer_id: 'c2', email: 'other@x.in' }]]);
  assert.equal(multi.out.rows.length, 3);
  // The identity column must be in both inputs.
  await assert.rejects(run({ key_fields: 'customer_id' }, [A, [{ email: 'b@x.in' }]]), /Exclusion inputs do not line up: .*has no "customer_id"/);
});

test('joinRows: four join types, several match columns, right columns and name clashes', async () => {
  const { joinRows, joinPairs, joinKeysSetting } = await import('../src/lib/row-steps.ts');
  const L = [{ id: 'c1', email: 'A@x.in', city: 'Pune' }, { id: 'c2', email: 'b@x.in', city: 'Delhi' }];
  const R = [{ customer_id: 'c1', email: ' a@x.in', total: 5, city: 'Mumbai' }, { customer_id: 'c3', email: 'c@x.in', total: 9, city: 'Goa' }];
  const base = { join_keys: 'id=customer_id' };
  assert.deepEqual(joinPairs({ join_keys: 'id=customer_id, email' }), [{ left: 'id', right: 'customer_id' }, { left: 'email', right: 'email' }]);
  assert.deepEqual(joinPairs({ left_key: 'id', right_key: 'customer_id' }), [{ left: 'id', right: 'customer_id' }]); // older steps
  assert.equal(joinKeysSetting([{ left: 'id', right: 'customer_id' }, { left: 'email', right: 'email' }]), 'id=customer_id, email');
  const inner = joinRows(L, R, { ...base, join_type: 'inner' });
  assert.equal(inner.rows.length, 1);
  assert.deepEqual(inner.rows[0], { id: 'c1', email: 'A@x.in', city: 'Pune', customer_id: 'c1', right_email: ' a@x.in', total: 5, right_city: 'Mumbai' });
  assert.equal(joinRows(L, R, { ...base, join_type: 'left' }).rows.length, 2);
  const right = joinRows(L, R, { ...base, join_type: 'right' });
  assert.deepEqual(right.rows.map((r) => r.id), ['c1', 'c3']); // right-only row carries the match value on the left column
  const full = joinRows(L, R, { ...base, join_type: 'full' });
  assert.deepEqual([full.matched, full.leftOnly, full.rightOnly, full.rows.length], [1, 1, 1, 3]);
  // Several match columns, case and spaces ignored; same-named right match column is not repeated.
  const multi = joinRows(L, R, { join_keys: 'id=customer_id, email', join_type: 'inner' });
  assert.equal(multi.rows.length, 1);
  assert.ok(!('right_email' in multi.rows[0]));
  // Clash options and picked right columns.
  assert.equal(joinRows(L, R, { ...base, join_type: 'inner', on_clash: 'left' }).rows[0].city, 'Pune');
  assert.equal(joinRows(L, R, { ...base, join_type: 'inner', on_clash: 'right' }).rows[0].city, 'Mumbai');
  assert.deepEqual(Object.keys(joinRows(L, R, { ...base, join_type: 'inner', right_fields: 'total' }).rows[0]), ['id', 'email', 'city', 'total']);
  assert.throws(() => joinRows(L, R, {}), /pick the column/);
});

test('Join step joins two incoming streams; the primary link is the left side', async () => {
  const run = (cfg: Record<string, unknown>, streams: Record<string, unknown>[][], sources = ['a:', 'b:']) =>
    getExecutor('transform_join')!(noDb(), node('transform_join', cfg), { rows: streams.flat(), truncated: false, streams, streamSources: sources });
  const A = [{ id: 'c1', name: 'Asha' }, { id: 'c2', name: 'Ravi' }];
  const B = [{ id: 'c1', points: 50 }];
  const res = await run({ join_keys: 'id', join_type: 'left' }, [A, B]);
  assert.deepEqual(res.out.rows, [{ id: 'c1', name: 'Asha', points: 50 }, { id: 'c2', name: 'Ravi' }]);
  const swapped = await run({ join_keys: 'id', join_type: 'left', primary_source: 'b:' }, [A, B]);
  assert.deepEqual(swapped.out.rows, [{ id: 'c1', points: 50, name: 'Asha' }]);
  await assert.rejects(run({ join_keys: 'id' }, [A, B, B], ['a:', 'b:', 'c:']), /1 or 2 incoming links/);
});

test('joinRows across differently shaped tables (customer schema x imported file)', async () => {
  const { joinRows } = await import('../src/lib/row-steps.ts');
  const customers = [
    { id: 'u-1', email: 'Priya.Iyer@Gmail.com ', first_name: 'Priya', loyalty_points: 120 },
    { id: 'u-2', email: 'rohan@outlook.com', first_name: 'Rohan', loyalty_points: 0 },
    { id: 'u-3', email: '', first_name: 'NoEmail', loyalty_points: 5 },
  ];
  const file = [
    { customer_id: 'C002', email: 'priya.iyer@gmail.com', first_name: 'Priya I', city: 'Chennai' },
    { customer_id: 'C009', email: 'new@x.in', first_name: 'New', city: 'Pune' },
    { customer_id: 'C010', email: '', first_name: 'Blank', city: 'Goa' },
  ];
  const inner = joinRows(customers, file, { join_keys: 'email', join_type: 'inner' });
  assert.equal(inner.rows.length, 1); // case / spaces ignored; empty emails never match
  assert.deepEqual(inner.rows[0], { id: 'u-1', email: 'Priya.Iyer@Gmail.com ', first_name: 'Priya', loyalty_points: 120, customer_id: 'C002', right_first_name: 'Priya I', city: 'Chennai' });
  const full = joinRows(customers, file, { join_keys: 'email', join_type: 'full' });
  assert.deepEqual([full.matched, full.leftOnly, full.rightOnly, full.rows.length], [1, 2, 2, 5]);
  // Numbers and numeric text match.
  assert.equal(joinRows([{ n: 5 }], [{ n: '5', x: 1 }], { join_keys: 'n', join_type: 'inner' }).rows.length, 1);
  // A match column one side lacks stops with a clear message.
  assert.throws(() => joinRows(customers, file, { join_keys: 'id=customer_ref', join_type: 'inner' }), /right side has no "customer_ref"/);
  assert.throws(() => joinRows(customers, file, { join_keys: 'cust=customer_id', join_type: 'inner' }), /left side has no "cust"/);
});

test('Engagement: settings, dates in India time, description', async () => {
  const { engagementSettings, describeEngagement } = await import('../src/lib/row-steps.ts');
  const now = Date.parse('2026-12-21T06:00:00Z');
  const s = engagementSettings({ action: 'clicked', within: 24, unit: 'hours', channels: ['email'] }, now);
  assert.equal(s.action, 'clicked');
  assert.equal(s.from, '2026-12-20T06:00:00.000Z');
  const b = engagementSettings({ date_mode: 'between', date_from: '2026-12-01', date_to: '2026-12-07' }, now);
  assert.equal(b.from, '2026-11-30T18:30:00.000Z');
  assert.equal(b.to, '2026-12-07T18:29:59.999Z');
  assert.throws(() => engagementSettings({ date_mode: 'between', date_from: '2026-12-08', date_to: '2026-12-07' }, now), /start date is after/);
  assert.throws(() => engagementSettings({ date_mode: 'between' }, now), /pick a start and an end date/);
  assert.throws(() => engagementSettings({ within: 6, unit: 'years' }, now), /at most 5 years/);
  assert.throws(() => engagementSettings({ campaign_ids: ['x'] }, now), /not a campaign id/);
  assert.throws(() => engagementSettings({ save_as: 'bad name' }, now), /not a valid column name/);
  assert.equal(describeEngagement({ action: 'received', within: 7, unit: 'days', channels: ['email', 'sms'], campaign_text: 'sale' }),
    'Received a email or SMS message from campaigns named "sale" in the last 7 days');
  assert.equal(describeEngagement({ action: 'clicked', min_count: 2, date_mode: 'between', date_from: '2026-12-01', date_to: '2026-12-07' }),
    'Clicked at least 2 messages between 2026-12-01 and 2026-12-07');
});

test('Engagement step: Engaged / Not engaged (complement), campaign by name text, saved count', async () => {
  const A = '11111111-1111-1111-1111-111111111111';
  const B = '22222222-2222-2222-2222-222222222222';
  const K1 = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const db = fakeDb({
    journeys: [{ id: K1, settings: { journey_type: 'campaign' } }, { id: 'j2', settings: { journey_type: 'journey' } }],
    customer_delivery_log: [
      { customer_id: A, channel: 'email', status: 'clicked', campaign_id: K1 },
      { customer_id: A, channel: 'email', status: 'delivered', campaign_id: K1 },
      { customer_id: B, channel: 'email', status: 'delivered', campaign_id: K1 },
    ],
  });
  const rows = [{ customer_id: A, name: 'Asha' }, { customer_id: B, name: 'Ravi' }, { customer_id: '', name: 'Unknown' }];
  const res = await getExecutor('decision_engagement')!(ctxWith(db), node('decision_engagement', { action: 'clicked', campaign_text: 'Sale_1', channels: ['email'], save_as: 'clicks' }), ds(rows));
  assert.deepEqual(res.out.rows, [{ customer_id: A, name: 'Asha', clicks: 1 }]);
  assert.deepEqual(res.branches?.not_engaged.rows.map((r) => r.name), ['Ravi', 'Unknown']);
  const like = db.calls.find((c) => c.table === 'journeys' && c.op === 'ilike')!;
  assert.equal(like.args[1], '%Sale\\_1%');
  const log = db.calls.filter((c) => c.table === 'customer_delivery_log');
  assert.ok(log.some((c) => c.op === 'in' && c.args[0] === 'campaign_id' && (c.args[1] as string[]).includes(K1) && !(c.args[1] as string[]).includes('j2')));
  assert.ok(log.some((c) => c.op === 'eq' && c.args[0] === 'tenant_id' && c.args[1] === 't1'));
  // Received, at least 2: only Asha has two messages.
  const rec = await getExecutor('decision_engagement')!(ctxWith(db), node('decision_engagement', { action: 'received', min_count: 2 }), ds(rows));
  assert.deepEqual(rec.out.rows.map((r) => r.name), ['Asha']);
  // A name that matches no campaign: nobody is engaged, history is not read.
  const none = fakeDb({ journeys: [], customer_delivery_log: [{ customer_id: A, channel: 'email', status: 'clicked' }] });
  const r3 = await getExecutor('decision_engagement')!(ctxWith(none), node('decision_engagement', { campaign_text: 'nothing' }), ds(rows));
  assert.equal(r3.out.rows.length, 0);
  assert.equal(r3.branches?.not_engaged.rows.length, 3);
  assert.ok(!none.calls.some((c) => c.table === 'customer_delivery_log'));
});

test('Engagement: from X ago to Y ago, and delivery name text inside the picked campaigns', async () => {
  const { engagementSettings, describeEngagement } = await import('../src/lib/row-steps.ts');
  const now = Date.parse('2026-12-21T06:00:00Z');
  const r = engagementSettings({ date_mode: 'relative', rel_from: 30, rel_to: 7, rel_unit: 'days' }, now);
  assert.equal(r.from, new Date(now - 30 * 86_400_000).toISOString());
  assert.equal(r.to, new Date(now - 7 * 86_400_000).toISOString());
  assert.equal(engagementSettings({ date_mode: 'relative', rel_from: 3, rel_to: 0, rel_unit: 'hours' }, now).to, null);
  assert.throws(() => engagementSettings({ date_mode: 'relative', rel_from: 7, rel_to: 30 }, now), /must be further back/);
  assert.equal(describeEngagement({ date_mode: 'relative', rel_from: 30, rel_to: 7, rel_unit: 'days' }), 'Received a message from 30 days ago to 7 days ago');
  assert.equal(describeEngagement({ campaign_text: 'sale', delivery_text: 'Day 2', within: 7 }), 'Received a message from campaigns named "sale" (deliveries named "Day 2") in the last 7 days');

  const A = '11111111-1111-1111-1111-111111111111';
  const B = '22222222-2222-2222-2222-222222222222';
  const K1 = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const D1 = 'dddddddd-dddd-dddd-dddd-dddddddddddd';
  const D2 = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee';
  const db = fakeDb({
    deliveries: [{ id: D1, campaign_id: K1 }],
    customer_delivery_log: [{ customer_id: A, status: 'sent', campaign_id: K1, delivery_id: D1 }, { customer_id: B, status: 'sent', campaign_id: K1, delivery_id: D2 }],
  });
  const res = await getExecutor('decision_engagement')!(ctxWith(db), node('decision_engagement', { campaign_ids: [K1], delivery_text: '50%_off', date_mode: 'relative', rel_from: 30, rel_to: 7 }), ds([{ customer_id: A }, { customer_id: B }]));
  assert.deepEqual(res.out.rows, [{ customer_id: A }]);
  const dcalls = db.calls.filter((c) => c.table === 'deliveries');
  assert.equal(dcalls.find((c) => c.op === 'ilike')?.args[1], '%50\\%\\_off%');
  assert.ok(dcalls.some((c) => c.op === 'in' && c.args[0] === 'campaign_id'));
  assert.ok(dcalls.some((c) => c.op === 'eq' && c.args[0] === 'tenant_id' && c.args[1] === 't1'));
  assert.ok(db.calls.some((c) => c.table === 'customer_delivery_log' && c.op === 'lte'));
  // No delivery matches the text: nobody engaged, history not read.
  const none = fakeDb({ deliveries: [], customer_delivery_log: [{ customer_id: A, status: 'sent' }] });
  const r2 = await getExecutor('decision_engagement')!(ctxWith(none), node('decision_engagement', { campaign_ids: [K1], delivery_text: 'x' }), ds([{ customer_id: A }]));
  assert.equal(r2.out.rows.length, 0);
  assert.ok(!none.calls.some((c) => c.table === 'customer_delivery_log'));
});
