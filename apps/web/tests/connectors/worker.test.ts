// Cross-cutting: the connector-worker sync loop (D-060) — budget-limited invocations resume from the saved
// cursor, re-runs don't duplicate, failures keep the resume point, mapping + drift reach the run result.
// Run: node --test apps/web/tests/connectors/worker.test.ts
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startMock, env, ctx, Sink } from './harness.ts';
import { runSync, type SyncDeps } from '../../../../supabase/functions/_shared/connectors/worker-core.ts';
import { restPullType } from '../../../../supabase/functions/_shared/connectors/rest.ts';
import { applyMapping } from '../../../../supabase/functions/_shared/connectors/registry.ts';

const DATA = Array.from({ length: 3000 }, (_, i) => ({ id: i + 1, Email: ` U${i + 1}@Shop.IN `, mobile: '98765 43210' }));
const mock = await startMock((s) => { const p = Number(new URL(s.url, 'http://x').searchParams.get('page') ?? 1); return { body: { data: DATA.slice((p - 1) * 500, p * 500) } }; });
after(() => mock.close());

function deps(sink: Sink, clock: { t: number }, store: { cursor: Record<string, unknown> }, runs: unknown[]): SyncDeps {
  let n = 0;
  return {
    startRun: async () => `run-${++n}`,
    ingest: async (rows) => { sink.write(rows); return { inserted: rows.length, updated: 0, rejected: [] }; },
    saveCursor: async (c) => { store.cursor = c; clock.t += 40_000; },
    finishRun: async (id, r) => { runs.push({ id, ...r }); store.cursor = r.cursor ?? store.cursor; },
    now: () => clock.t,
  };
}
const cfg = { url: `${mock.url}/x`, pagination: 'page', page_size: 500, records_path: 'data', key_fields: ['email'] };
const MAP = [{ source_field: 'id', target_field: 'ext_id' }, { source_field: 'Email', target_field: 'email', transform: 'lowercase' }, { source_field: 'mobile', target_field: 'phone', transform: 'phone_in' }];

test('WK-01 a 3,000-row sync split across invocations by the time budget resumes without re-reading', async () => {
  const sink = new Sink(); const clock = { t: 0 }; const store = { cursor: {} as Record<string, unknown> }; const runs: Array<Record<string, unknown>> = [];
  const c = ctx(env(mock.url), cfg);
  const outcomes: string[] = [];
  for (let i = 0; i < 10; i += 1) {
    const o = await runSync(restPullType, c, MAP, [], store.cursor, deps(sink, clock, store, runs), 60_000);
    outcomes.push(o);
    if (o === 'done') break;
  }
  assert.deepEqual(outcomes, ['continue', 'continue', 'continue', 'done'], '2 pages per 60 s budget');
  assert.equal(sink.inserted, 3000);
  assert.equal(mock.seen.length, 7, '6 full pages + 1 empty page, each read exactly once');
  assert.equal(runs.length, 1, 'one run across invocations');
  assert.equal((runs[0] as { rowsIn: number }).rowsIn, 3000);
  assert.deepEqual([...sink.rows.values()][0], { ext_id: 1, email: 'u1@shop.in', phone: '+919876543210' });
});

test('WK-02 failure mid-run keeps the resume point and reports the reason; next run continues', async () => {
  let fail = true;
  mock.set((s) => { const p = Number(new URL(s.url, 'http://x').searchParams.get('page') ?? 1); if (p === 3 && fail) return { status: 401 }; return { body: { data: DATA.slice((p - 1) * 500, p * 500) } }; });
  const sink = new Sink(); const clock = { t: 0 }; const store = { cursor: {} as Record<string, unknown> }; const runs: Array<Record<string, unknown>> = [];
  const c = ctx(env(mock.url), cfg);
  assert.equal(await runSync(restPullType, c, MAP, [], store.cursor, deps(sink, clock, store, runs), 10 ** 9), 'failed');
  assert.equal((runs[0] as { code: string }).code, 'auth');
  assert.equal(sink.inserted, 1000);
  fail = false;
  assert.equal(await runSync(restPullType, c, MAP, [], store.cursor, deps(sink, clock, store, runs), 10 ** 9), 'done');
  assert.equal(sink.rows.size, 3000);
  assert.equal(sink.inserted, 3000, 'no duplicates after the resumed run');
});

test('WK-03 drift against saved columns is attached to the run; mapping transforms are safe on bad values', async () => {
  mock.set(() => ({ body: { data: [{ id: 1, Email: 'a@x', extra: 1 }] } }));
  const runs: Array<Record<string, unknown>> = [];
  await runSync(restPullType, ctx(env(mock.url), cfg), MAP, ['id', 'Email', 'mobile'], {}, deps(new Sink(), { t: 0 }, { cursor: {} }, runs), 10 ** 9);
  assert.deepEqual(runs[0].drift, { added: ['extra'], missing: ['mobile'], renamed: [] });
  assert.deepEqual(applyMapping([{ n: 'abc', d: 'not a date' }], [{ source_field: 'n', target_field: 'n', transform: 'number' }, { source_field: 'd', target_field: 'd', transform: 'date' }]), [{ n: null, d: null }]);
});

test('WK-04 a source batch larger than 1,000 rows is ingested in chunks of ≤1,000 (sql/161 limit)', async () => {
  const sink = new Sink(); const sizes: number[] = [];
  const big = { key: 'big', version: '1', directions: ['pull'] as const, secretKeys: [], test: async () => ({ ok: true, checks: [], message: '' }),
    async *pull() { yield { rows: Array.from({ length: 2500 }, (_, i) => ({ email: `b${i}@x.in` })), rejected: [], cursor: {}, done: true }; } };
  const d: SyncDeps = { startRun: async () => 'r', ingest: async (rows) => { sizes.push(rows.length); sink.write(rows); return { inserted: rows.length, updated: 0, rejected: [] }; },
    saveCursor: async () => {}, finishRun: async () => {}, now: () => 0 };
  assert.equal(await runSync(big, ctx(env(''), { key_fields: ['email'] }), [], [], {}, d, 60_000), 'done');
  assert.deepEqual(sizes, [1000, 1000, 500]); assert.equal(sink.rows.size, 2500);
});
