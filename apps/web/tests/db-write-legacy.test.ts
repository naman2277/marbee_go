// Run: node --test apps/web/tests/db-write-legacy.test.ts (the D-032 settings shape: mode + match_key)
// Database Write (D-032, replaces Write Schema). Runs the worker executor against an in-memory fake
// database to check modes and tenant isolation: another workspace's rows are never matched or changed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getExecutor } from '../../../supabase/functions/pipeline-run-worker/executors.ts';

type Row = Record<string, unknown>;

function fakeDb(seed: Row[], def: Row = { table_name: 't_people', status: 'published', slug: 'people', name: 'People' }) {
  const rows = seed.map((r) => ({ ...r }));
  const calls: string[] = [];
  let nextId = 100;
  class Q {
    filters: Array<(r: Row) => boolean> = [];
    table: string; op: string; payload: Row[]; opts: Row;
    constructor(table: string, op = 'select', payload: Row[] = [], opts: Row = {}) {
      this.table = table; this.op = op; this.payload = payload; this.opts = opts;
    }
    select() { return this; }
    eq(c: string, v: unknown) { this.filters.push((r) => r[c] === v); return this; }
    in(c: string, vs: unknown[]) { this.filters.push((r) => vs.includes(String(r[c]))); return this; }
    or() { return this; }
    limit() { return this; }
    then(res: (v: unknown) => void) {
      if (this.table === 'schema_definitions') {
        return res({ data: [def], error: null });
      }
      if (this.op === 'select') return res({ data: rows.filter((r) => this.filters.every((f) => f(r))), error: null });
      if (this.op === 'insert') {
        calls.push(`insert:${this.payload.length}`);
        for (const p of this.payload) {
          const id = (p.id as string) ?? `n${nextId++}`;
          if (rows.some((r) => r.id === id)) return res({ data: null, error: { message: 'duplicate key' } });
          rows.push({ ...p, id });
        }
        return res({ data: null, error: null });
      }
      calls.push(`upsert:${this.payload.length}:${this.opts.onConflict}`);
      for (const p of this.payload) {
        const hit = rows.find((r) => r.id === p.id);
        if (hit) Object.assign(hit, p); else rows.push({ ...p });
      }
      return res({ data: null, error: null });
    }
  }
  const supabase = {
    from: (t: string) => ({
      select: () => new Q(t),
      insert: (p: Row[], o: Row) => new Q(t, 'insert', p, o),
      upsert: (p: Row[], o: Row) => new Q(t, 'upsert', p, o),
    }),
  };
  return { rows, calls, supabase };
}

const run = async (db: ReturnType<typeof fakeDb>, config: Row, input: Row[]) => {
  const exec = getExecutor('action_db_write')!;
  const ctx = {
    supabase: db.supabase, tenantId: 'T1', environment: 'production', runId: 'r1', runStartedAt: '', rowCap: 50_000,
    graph: { nodes: [], edges: [] }, log: async () => {},
  };
  // deno-lint-ignore no-explicit-any
  return exec(ctx as any, { id: 'w', type: 'action_db_write', label: 'Write', config, disabled: false }, { rows: input, truncated: false });
};

const seed = () => fakeDb([
  { id: 'a1', tenant_id: 'T1', environment: 'production', email: 'a@x.in', score: 1 },
  { id: 'b1', tenant_id: 'T2', environment: 'production', email: 'b@x.in', score: 1 }, // another workspace
]);

test('upsert updates this workspace\'s match and inserts the rest; another workspace is untouched', async () => {
  const db = seed();
  const r = await run(db, { schema: 'people', mode: 'upsert', match_key: 'email' }, [
    { email: 'a@x.in', score: 9 },
    { email: 'b@x.in', score: 9, id: 'b1' }, // same email AND id as T2's row
  ]);
  assert.equal(r.recordsOut, 2);
  assert.equal(db.rows.find((x) => x.id === 'a1')!.score, 9);
  assert.deepEqual(db.rows.find((x) => x.id === 'b1'), { id: 'b1', tenant_id: 'T2', environment: 'production', email: 'b@x.in', score: 1 });
  const fresh = db.rows.find((x) => x.tenant_id === 'T1' && x.email === 'b@x.in')!;
  assert.ok(fresh && fresh.id !== 'b1', 'new row gets its own id, not the upstream one');
});

test('insert-only skips existing; update-only skips new', async () => {
  const db1 = seed();
  const r1 = await run(db1, { schema: 'people', mode: 'insert', match_key: 'email' }, [{ email: 'a@x.in', score: 5 }, { email: 'c@x.in' }]);
  assert.equal(r1.recordsOut, 1);
  assert.equal(db1.rows.find((x) => x.id === 'a1')!.score, 1);
  const db2 = seed();
  const r2 = await run(db2, { schema: 'people', mode: 'update', match_key: 'email' }, [{ email: 'a@x.in', score: 5 }, { email: 'c@x.in' }]);
  assert.equal(r2.recordsOut, 1);
  assert.equal(db2.rows.length, 2);
  assert.equal(db2.rows.find((x) => x.id === 'a1')!.score, 5);
});

test('the same key twice in one batch writes once (last row wins)', async () => {
  const db = seed();
  await run(db, { schema: 'people', mode: 'upsert', match_key: 'email' }, [{ email: 'c@x.in', score: 1 }, { email: 'c@x.in', score: 2 }]);
  const c = db.rows.filter((x) => x.email === 'c@x.in');
  assert.equal(c.length, 1);
  assert.equal(c[0].score, 2);
});

test('match on id: an id from another workspace is never overwritten (a fresh row is added instead)', async () => {
  const db = seed();
  const r = await run(db, { schema: 'people', mode: 'upsert', match_key: 'id' }, [{ id: 'b1', email: 'evil@x.in' }]);
  assert.equal(r.recordsOut, 1);
  assert.equal(db.rows.find((x) => x.id === 'b1')!.email, 'b@x.in');
  const fresh = db.rows.find((x) => x.email === 'evil@x.in')!;
  assert.ok(fresh.id !== 'b1' && fresh.tenant_id === 'T1');
});

test('built-in customer schema is writable; other built-ins (system-managed) are refused', async () => {
  const ok = fakeDb([], { table_name: 'customers', status: 'active', slug: 'customer', name: 'Customer' });
  const r = await run(ok, { schema: 'customer', mode: 'upsert', match_key: 'email' }, [{ email: 'n@x.in' }]);
  assert.equal(r.recordsOut, 1);
  const no = fakeDb([], { table_name: 'decision_items', status: 'active', slug: 'decision_items', name: 'Decision Items' });
  await assert.rejects(run(no, { schema: 'decision_items', mode: 'upsert', match_key: 'id' }, [{ id: 'x' }]), /no published table/);
});
