// Run: node --test apps/web/tests/audience-step.test.ts
// D-047 (plan D-044 S3): the Audience step adds / removes / replaces people in a STATIC audience, writing the
// snapshot the cohort studio shows and cohort_members that "in cohort" rules read. Customers are always looked
// up in the run's workspace.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyAudienceOp, audienceSettings } from '../../../supabase/functions/pipeline-run-worker/audience-step.ts';
import { getExecutor, type ExecContext } from '../../../supabase/functions/pipeline-run-worker/executors.ts';
import { NOT_ON_SERVER_YET } from '../../../supabase/functions/pipeline-run-worker/step-catalog.ts';
import type { GNode } from '../../../supabase/functions/pipeline-run-worker/graph.ts';

type Row = Record<string, unknown>;

/** In-memory Supabase stand-in: eq / in filters, order desc, limit, insert(+select/single), update, delete, upsert. */
function memoryDb(tables: Record<string, Row[]>) {
  let seq = 0;
  const db = {
    tables,
    from(table: string) {
      const t = (tables[table] ??= []);
      const filters: Array<(r: Row) => boolean> = [];
      let op: 'select' | 'update' | 'delete' = 'select';
      let patch: Row = {};
      let orderBy: string | null = null;
      let lim = Infinity;
      let inserted: Row[] | null = null;
      const rows = () => {
        let r = t.filter((x) => filters.every((f) => f(x)));
        if (orderBy) r = [...r].reverse().sort((a, b) => String(b[orderBy!]).localeCompare(String(a[orderBy!]))); // ties: newest insert first
        return r.slice(0, lim);
      };
      const run = () => {
        if (inserted) return { data: inserted, error: null };
        if (op === 'update') { for (const r of rows()) Object.assign(r, patch); return { data: null, error: null }; }
        if (op === 'delete') { const kill = new Set(rows()); tables[table] = t.filter((r) => !kill.has(r)); return { data: null, error: null }; }
        return { data: rows(), error: null };
      };
      const q = {
        select: () => q,
        eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return q; },
        in: (c: string, vs: unknown[]) => { filters.push((r) => vs.includes(r[c])); return q; },
        order: (c: string) => { orderBy = c; return q; },
        limit: (n: number) => { lim = n; return q; },
        update: (p: Row) => { op = 'update'; patch = p; return q; },
        delete: () => { op = 'delete'; return q; },
        insert: (r: Row | Row[]) => { inserted = (Array.isArray(r) ? r : [r]).map((x) => ({ id: `gen-${++seq}`, ...x })); t.push(...inserted); return q; },
        upsert: (r: Row[], o: { onConflict: string }) => {
          const keys = o.onConflict.split(',');
          for (const x of r) if (!t.some((y) => keys.every((k) => y[k] === x[k]))) t.push(x);
          inserted = []; return q;
        },
        single: async () => ({ data: inserted?.[0] ?? rows()[0] ?? null, error: null }),
        then: (ok: (v: unknown) => unknown) => Promise.resolve(run()).then(ok),
      };
      return q;
    },
  };
  return db;
}

const C1 = '11111111-1111-4111-8111-111111111111';
const C2 = '22222222-2222-4222-8222-222222222222';
const C3 = '33333333-3333-4333-8333-333333333333';
const OTHER = '99999999-9999-4999-8999-999999999999';

function seed() {
  return memoryDb({
    customers: [
      { id: C1, tenant_id: 't1', environment: 'production', email: 'Ann@x.com', mobile: '+911' },
      { id: C2, tenant_id: 't1', environment: 'production', email: 'bob@x.com', mobile: '+912' },
      { id: C3, tenant_id: 't1', environment: 'production', email: 'cy@x.com', mobile: '+913' },
      { id: OTHER, tenant_id: 't2', environment: 'production', email: 'eve@x.com', mobile: '+999' },
    ],
    audiences: [
      { id: 'aud-vip', tenant_id: 't1', environment: 'production', name: 'VIP', slug: 'vip', cohort_type: 'static', member_count: 1 },
      { id: 'aud-rules', tenant_id: 't1', environment: 'production', name: 'Rules', slug: 'rules', cohort_type: 'dynamic' },
      { id: 'aud-t2', tenant_id: 't2', environment: 'production', name: 'VIP', slug: 'vip', cohort_type: 'static' },
    ],
    cohort_snapshots: [{ cohort_id: 'aud-vip', member_ids: [C3], captured_at: '2026-12-01T00:00:00Z' }],
    cohort_members: [{ cohort_id: 'aud-vip', customer_id: C3 }],
  });
}

const ctx = (db: ReturnType<typeof memoryDb>, logs: string[] = []): ExecContext => ({
  supabase: db as unknown as ExecContext['supabase'], tenantId: 't1', environment: 'production', runId: 'r1', runStartedAt: 's', rowCap: 1000,
  graph: { nodes: [], edges: [] } as unknown as ExecContext['graph'], log: async (_l, m) => { logs.push(m); },
});
const node = (config: Row): GNode => ({ id: 'n_aud', type: 'action_audience', label: 'Audience', config, disabled: false } as GNode);
const run = (db: ReturnType<typeof memoryDb>, config: Row, rows: Row[], logs?: string[]) =>
  getExecutor('action_audience')!(ctx(db, logs), node(config), { rows, truncated: false });
const members = (db: ReturnType<typeof memoryDb>, aud = 'aud-vip') => {
  const snaps = db.tables.cohort_snapshots.filter((s) => s.cohort_id === aud).reverse().sort((a, b) => String(b.captured_at).localeCompare(String(a.captured_at)));
  return {
    snapshot: [...((snaps[0]?.member_ids as string[]) ?? [])].sort(),
    table: db.tables.cohort_members.filter((m) => m.cohort_id === aud).map((m) => m.customer_id as string).sort(),
    count: db.tables.audiences.find((a) => a.id === aud)?.member_count,
  };
};

test('settings: operations, older values, match field, date token', () => {
  const at = new Date('2026-12-10T05:00:00Z');
  assert.deepEqual(audienceSettings({ audience_id: 'VIP_{date}' }, at), { op: 'add', ref: 'VIP_2026-12-10', create: false, match: 'customer_id' });
  assert.equal(audienceSettings({ audience_id: 'a', operation: 'purge_refresh' }).op, 'replace');
  assert.deepEqual([audienceSettings({ audience_name: 'New {{date}}', operation: 'create' }, at)].map((s) => [s.op, s.create, s.ref]), [['add', true, 'New 2026-12-10']]);
  assert.equal(audienceSettings({ audience_id: 'a', match_field: 'Email, customer_id' }).match, 'email');
  assert.equal(audienceSettings({ audience_id: 'a', match_field: 'phone' }).match, 'mobile');
  assert.throws(() => audienceSettings({}), /pick the audience/);
  assert.throws(() => audienceSettings({ audience_id: 'a', match_field: 'city' }), /customer_id, email or mobile/);
  assert.throws(() => audienceSettings({ audience_id: 'a', operation: 'nuke' }), /unknown operation/);
});

test('applyAudienceOp', () => {
  assert.deepEqual(applyAudienceOp(['a', 'b'], ['b', 'c'], 'add'), { members: ['a', 'b', 'c'], added: 1, removed: 0 });
  assert.deepEqual(applyAudienceOp(['a', 'b'], ['b', 'x'], 'remove'), { members: ['a'], added: 0, removed: 1 });
  assert.deepEqual(applyAudienceOp(['a', 'b'], ['c'], 'replace'), { members: ['c'], added: 1, removed: 2 });
});

test('Add by email: matched people join; unknown and other-workspace rows do not', async () => {
  const db = seed();
  const logs: string[] = [];
  const res = await run(db, { audience_id: 'VIP', match_field: 'email' },
    [{ email: 'Ann@x.com' }, { email: 'BOB@x.com' }, { email: 'nobody@x.com' }, { email: 'eve@x.com' }], logs);
  assert.deepEqual(members(db), { snapshot: [C1, C2, C3].sort(), table: [C1, C2, C3].sort(), count: 3 });
  assert.equal(res.recordsOut, 2);
  assert.deepEqual(res.branches!.unmatched.rows.map((r) => r.email), ['nobody@x.com', 'eve@x.com']);
  assert.match(logs.at(-1)!, /\+2 −0, now 3.*2 row\(s\) matched no customer by email/);
  assert.equal(db.tables.cohort_snapshots.some((s) => s.cohort_id === 'aud-t2'), false, 'other workspace untouched');
});

test('Add by customer id ignores ids from another workspace; running twice changes nothing', async () => {
  const db = seed();
  await run(db, { audience_id: 'VIP' }, [{ customer_id: C1 }, { id: OTHER }, { customer_id: 'not-a-uuid' }]);
  await run(db, { audience_id: 'VIP' }, [{ customer_id: C1 }]);
  assert.deepEqual(members(db), { snapshot: [C1, C3].sort(), table: [C1, C3].sort(), count: 2 });
});

test('Remove and Replace keep the snapshot and cohort_members in step', async () => {
  const db = seed();
  await run(db, { audience_id: 'VIP', operation: 'add' }, [{ customer_id: C1 }, { customer_id: C2 }]);
  await run(db, { audience_id: 'VIP', operation: 'remove' }, [{ customer_id: C3 }]);
  assert.deepEqual(members(db), { snapshot: [C1, C2].sort(), table: [C1, C2].sort(), count: 2 });
  await run(db, { audience_id: 'VIP', operation: 'replace', match_field: 'mobile' }, [{ mobile: '+913' }]);
  assert.deepEqual(members(db), { snapshot: [C3], table: [C3], count: 1 });
});

test('Refusals: rule-based audience, missing audience, Replace with nobody', async () => {
  const db = seed();
  await assert.rejects(run(db, { audience_id: 'Rules' }, [{ customer_id: C1 }]), /rule-based/);
  await assert.rejects(run(db, { audience_id: 'Nope' }, [{ customer_id: C1 }]), /was not found/);
  await assert.rejects(run(db, { audience_id: 'VIP', operation: 'replace' }, [{ customer_id: OTHER }]), /would empty "VIP"/);
  assert.deepEqual(members(db).snapshot, [C3], 'nothing changed');
});

test('Create it if it does not exist makes a static audience in this workspace', async () => {
  const db = seed();
  const res = await run(db, { audience_id: 'Winback Dec', create_if_missing: true }, [{ customer_id: C2 }]);
  const made = db.tables.audiences.find((a) => a.slug === 'winback-dec')!;
  assert.equal(made.tenant_id, 't1');
  assert.equal(made.cohort_type, 'static');
  assert.deepEqual(members(db, made.id as string), { snapshot: [C2], table: [C2], count: 1 });
  assert.equal(res.checkpoint?.members, 1);
});

test('Audience runs on the server now', () => {
  assert.equal(NOT_ON_SERVER_YET.includes('action_audience'), false);
  assert.ok(getExecutor('action_audience'));
});
