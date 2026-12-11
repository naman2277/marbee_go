// Run: node --test apps/web/tests/read-audience.test.ts
// D-053 (phase A): Read Audience starts a workflow with a Marbee audience's members — static lists from their saved
// snapshot, rule-based audiences evaluated with the app's own rule evaluator — and refuses what it cannot run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  audiencePlan, filterFieldsUsed, filterRootOf, irConditionKinds, runReadAudience, type AudienceRow,
} from '../../../supabase/functions/pipeline-run-worker/read-audience.ts';
import { getExecutor } from '../../../supabase/functions/pipeline-run-worker/executors.ts';

type Row = Record<string, unknown>;
const cond = (field: string, operator: string, value: string, join?: string) => ({
  type: 'condition', id: field + operator, join, left: { kind: 'field', field }, operator, right: { kind: 'literal', value },
});
const root = (...children: unknown[]) => ({ type: 'group', id: 'root', logic: 'and', children });
const COLS = new Set(['id', 'tenant_id', 'environment', 'email', 'city', 'ltv', 'first_name']);

test('plan: static, rules, and every refusal', () => {
  assert.deepEqual(audiencePlan({ id: 'a', name: 'S', schema_slug: 'customers', cohort_type: 'static' }, COLS), { kind: 'static' });
  const rules = audiencePlan({ id: 'a', name: 'R', schema_slug: 'customers', filter_json: root(cond('city', 'equals', 'Pune')) }, COLS);
  assert.equal(rules.kind, 'rules');

  const behaviour = audiencePlan({ id: 'a', name: 'B', schema_slug: 'customers', filter_json: root(cond('city', 'equals', 'Pune')),
    ir_json: { root: { kind: 'group', children: [{ kind: 'property' }, { kind: 'event' }] } } }, COLS);
  assert.equal(behaviour.kind, 'refused');
  assert.match(behaviour.kind === 'refused' ? behaviour.reason : '', /behaviour rules \(event\)/);

  const dropped = audiencePlan({ id: 'a', name: 'D', schema_slug: 'customers', filter_json: root(cond('city', 'equals', 'Pune')),
    ir_json: { root: { kind: 'group', children: [{ kind: 'property' }, { kind: 'property' }] } } }, COLS);
  assert.equal(dropped.kind, 'refused', 'a rule the plain form dropped (e.g. "between") must not widen the audience');

  const calc = audiencePlan({ id: 'a', name: 'C', schema_slug: 'customers', filter_json: root(cond('events_7d_count', 'gt', '2')) }, COLS);
  assert.match(calc.kind === 'refused' ? calc.reason : '', /calculated fields \(events_7d_count\)/);

  const fn = { type: 'condition', id: 'x', left: { kind: 'func', name: 'Lower', args: [{ kind: 'field', field: 'is_email_reachable' }] }, operator: 'equals', right: { kind: 'literal', value: 'true' } };
  assert.equal(audiencePlan({ id: 'a', name: 'F', schema_slug: 'customers', filter_json: root(fn) }, COLS).kind, 'refused', 'fields inside functions count too');

  assert.equal(audiencePlan({ id: 'a', name: 'Q', schema_slug: 'customers', quick_search: 'gold' }, COLS).kind, 'refused');
});

test('helpers', () => {
  assert.deepEqual(irConditionKinds({ root: { kind: 'group', children: [{ kind: 'account_rollup', inner: { kind: 'group', children: [{ kind: 'property' }] } }] } }), ['account_rollup', 'property']);
  assert.deepEqual(irConditionKinds(null), []);
  assert.equal(filterRootOf('{"type":"group","children":[]}')?.type, 'group');
  assert.equal(filterRootOf('nope'), null);
  assert.deepEqual(filterFieldsUsed(filterRootOf(root(cond('a', 'equals', 'x'), { type: 'group', id: 'g', logic: 'or', children: [cond('b', 'gt', '1')] }))!), ['a', 'b']);
});

/** Minimal PostgREST stand-in: eq / in / order / range / limit over fixtures; rpc via `rpcFn` (default: not installed). */
type RpcFn = (name: string, args: Row) => { data: unknown[] | null; error: { message: string } | null };
function fakeDb(tables: Record<string, Row[]>, rpcFn?: RpcFn) {
  const seen: Array<{ table: string; eq: Record<string, unknown> }> = [];
  const rpcCalls: Array<{ name: string; args: Row; range: [number, number] | null }> = [];
  const client = {
    rpc(name: string, args: Row) {
      const call = { name, args, range: null as [number, number] | null };
      rpcCalls.push(call);
      const q = {
        range: (a: number, b: number) => { call.range = [a, b]; return q; },
        then: (res: (v: unknown) => void) => {
          const out = rpcFn ? rpcFn(name, args) : { data: null, error: { message: 'Could not find the function' } };
          res(out.data && call.range ? { ...out, data: out.data.slice(call.range[0], call.range[1] + 1) } : out);
        },
      };
      return q;
    },
    from(table: string) {
      const eq: Record<string, unknown> = {};
      let ins: [string, unknown[]] | null = null;
      let range: [number, number] | null = null;
      let lim = Infinity;
      const q: Record<string, unknown> = {};
      Object.assign(q, {
        select: () => q,
        eq: (k: string, v: unknown) => { eq[k] = v; return q; },
        in: (k: string, v: unknown[]) => { ins = [k, v]; return q; },
        order: () => q,
        range: (a: number, b: number) => { range = [a, b]; return q; },
        limit: (n: number) => { lim = n; return q; },
        then: (res: (v: unknown) => void) => {
          seen.push({ table, eq: { ...eq } });
          let rows = (tables[table] ?? []).filter((r) => Object.entries(eq).every(([k, v]) => r[k] === v));
          if (ins) { const [k, v] = ins; rows = rows.filter((r) => v.includes(r[k])); }
          if (range) rows = rows.slice(range[0], range[1] + 1);
          res({ data: rows.slice(0, lim), error: null });
        },
      });
      return q;
    },
  };
  return { client, seen, rpcCalls };
}

const T = 't1', E = 'production';
const people = Array.from({ length: 2500 }, (_, i) => ({ id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, tenant_id: T, environment: E, email: `p${i}@x.com`, city: i % 10 === 0 ? 'Pune' : 'Delhi', ltv: i }));
const other = { id: '99999999-0000-4000-8000-000000000001', tenant_id: 't2', environment: E, email: 'x@other.com', city: 'Pune', ltv: 1 };
const ctx = (db: { client: unknown }, logs: string[] = []) => ({
  supabase: db.client, tenantId: T, environment: E, rowCap: 100_000, log: async (_l: string, m: string) => { logs.push(m); },
}) as never;
const resolveTable = async () => 'customers';

test('rules: evaluated over every record of this workspace, not a sample', async () => {
  const db = fakeDb({
    audiences: [{ id: 'aud1', tenant_id: T, environment: E, name: 'Pune people', schema_slug: 'customers', cohort_type: 'dynamic', filter_json: root(cond('city', 'equals', 'pune')) }],
    customers: [...people, other],
  });
  const r = await runReadAudience(ctx(db), { id: 'n', config: { audience_id: 'Pune people', selected_fields: 'id, email' } }, resolveTable);
  assert.equal(r.out.rows.length, 250, 'every 10th of 2,500 (case-insensitive, like the audience screen)');
  assert.deepEqual(Object.keys(r.out.rows[0]), ['id', 'email']);
  assert.ok(!r.out.rows.some((x) => x.email === 'x@other.com'), 'never another workspace');
  assert.ok(db.seen.filter((s) => s.table === 'customers').every((s) => s.eq.tenant_id === T && s.eq.environment === E));
});

test('static: the saved list, in order, missing members skipped; limit; empty ends the path', async () => {
  const ids = [people[5].id, 'not-a-uuid', people[2].id, '00000000-0000-4000-8000-999999999999', other.id];
  const db = fakeDb({
    audiences: [{ id: '11111111-1111-4111-8111-111111111111', tenant_id: T, environment: E, name: 'VIP', schema_slug: 'customers', cohort_type: 'static' },
      { id: '22222222-2222-4222-8222-222222222222', tenant_id: T, environment: E, name: 'Empty', schema_slug: 'customers', cohort_type: 'static' }],
    cohort_snapshots: [{ cohort_id: '11111111-1111-4111-8111-111111111111', tenant_id: T, member_ids: ids }],
    customers: [...people, other],
  });
  const logs: string[] = [];
  const r = await runReadAudience(ctx(db, logs), { id: 'n', config: { audience_id: '11111111-1111-4111-8111-111111111111' } }, resolveTable);
  assert.deepEqual(r.out.rows.map((x) => x.id), [people[5].id, people[2].id], 'other workspace and missing ids dropped, saved order kept');
  assert.ok(logs.some((l) => /2 saved member\(s\) no longer exist/.test(l)));
  const lim = await runReadAudience(ctx(db), { id: 'n', config: { audience_id: 'VIP', limit: 1 } }, resolveTable);
  assert.equal(lim.out.rows.length, 1);
  assert.equal(lim.out.truncated, true);
  const empty = await runReadAudience(ctx(db), { id: 'n', config: { audience_id: 'Empty', on_empty: 'end' } }, resolveTable);
  assert.deepEqual(empty.checkpoint, { audience_id: '22222222-2222-4222-8222-222222222222', end_path: true });
});

test('refusals and lookups fail the step clearly', async () => {
  const db = fakeDb({
    audiences: [
      { id: 'a1', tenant_id: T, environment: E, name: 'Active', schema_slug: 'customers', cohort_type: 'dynamic', filter_json: root(cond('events_7d_count', 'gt', '0')) },
      { id: 'a2', tenant_id: 't2', environment: E, name: 'Theirs', schema_slug: 'customers', cohort_type: 'static' },
      { id: 'a3', tenant_id: T, environment: E, name: 'Twin', schema_slug: 'customers' }, { id: 'a4', tenant_id: T, environment: E, name: 'Twin', schema_slug: 'customers' },
    ],
    customers: people.slice(0, 3),
  });
  await assert.rejects(runReadAudience(ctx(db), { id: 'n', config: {} }, resolveTable), /pick an audience/);
  await assert.rejects(runReadAudience(ctx(db), { id: 'n', config: { audience_id: 'Active' } }, resolveTable), /calculated fields \(events_7d_count\).*Make it static/);
  await assert.rejects(runReadAudience(ctx(db), { id: 'n', config: { audience_id: 'Theirs' } }, resolveTable), /was not found in this workspace/);
  await assert.rejects(runReadAudience(ctx(db), { id: 'n', config: { audience_id: 'Twin' } }, resolveTable), /more than one audience/);
  assert.ok(getExecutor('source_audience'));
});

test('customer audiences: the server engine\'s member list (any rule kind), paged, in order; fallback on error', async () => {
  const aud = { id: '33333333-3333-4333-8333-333333333333', tenant_id: T, environment: E, name: 'Behaviour', schema_slug: 'customers',
    cohort_type: 'dynamic', filter_json: root(cond('events_7d_count', 'gt', '0')) };
  const memberIds = people.slice(0, 1500).map((p) => p.id).reverse();
  const db = fakeDb({ audiences: [aud], customers: [...people, other] },
    (name, args) => (name === 'audience_members_for' && args.p_tenant_id === T && args.p_audience_id === aud.id
      ? { data: memberIds.slice(0, Number(args.p_limit)), error: null } : { data: null, error: { message: 'nope' } }));
  const logs: string[] = [];
  const r = await runReadAudience(ctx(db, logs), { id: 'n', config: { audience_id: 'Behaviour', limit: 1200 } }, resolveTable);
  assert.equal(r.out.rows.length, 1200, 'behaviour rules are no longer refused');
  assert.equal(r.out.rows[0].id, memberIds[0], 'server order kept');
  assert.equal(r.out.truncated, true);
  assert.ok(db.rpcCalls.length === 2 && db.rpcCalls[1].range?.[0] === 1000, 'paged past the 1,000-row API cap');
  assert.equal(db.rpcCalls[0].args.p_max_age_minutes, 60, 'default max age 60 minutes');
  assert.equal(db.rpcCalls[0].args.p_environment, E);
  assert.ok(logs.some((l) => /audience engine/.test(l)));

  const zero = await runReadAudience(ctx(db), { id: 'n', config: { audience_id: 'Behaviour', max_age_minutes: 0, limit: 5 } }, resolveTable);
  assert.equal(zero.out.rows.length, 5);
  assert.equal(db.rpcCalls.at(-1)?.args.p_max_age_minutes, 0, 'max age 0 = refresh first');

  const off = fakeDb({ audiences: [aud], customers: people.slice(0, 3) });
  await assert.rejects(runReadAudience(ctx(off), { id: 'n', config: { audience_id: 'Behaviour' } }, resolveTable), /calculated fields/,
    'engine not installed → the old evaluation and its refusals');
});
