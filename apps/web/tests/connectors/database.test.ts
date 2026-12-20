// Certification suite: Database — Postgres / MySQL (connector #8, D-060). 10 cases.
// Run: node --test apps/web/tests/connectors/database.test.ts
// Tier L (PGlite): the Postgres half runs against a REAL Postgres engine (PGlite, in-process) through the same
// driver interface the edge will use. MySQL: SQL shape only [U fixture]. Live network driver on the edge is PENDING
// the SFTP/MySQL spike, so this type is fixture-only and not in the runtime registry yet.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { env, ctx, Sink } from './harness.ts';
import { databaseType, dbConfig, pageQuery, ident, type DbDriver } from '../../../../supabase/functions/_shared/connectors/database.ts';
import { recordKey, type Batch, type Ctx } from '../../../../supabase/functions/_shared/connectors/core.ts';

const pg = new PGlite();
after(() => pg.close());
await pg.exec(`CREATE TABLE customers (id bigint PRIMARY KEY, email text, name text, spend numeric(12,2), meta jsonb, updated_at timestamptz NOT NULL);
  CREATE TABLE empty_t (id int PRIMARY KEY, updated_at timestamptz);`);
// 2,500 rows; 600 of them share one timestamp so keyset ties cross page boundaries.
await pg.exec(`INSERT INTO customers SELECT g, 'c'||g||'@co.in', CASE WHEN g = 1 THEN 'अनुज 🚀' ELSE 'C'||g END, g * 1.5, jsonb_build_object('tier', g % 3),
  CASE WHEN g BETWEEN 700 AND 1299 THEN timestamptz '2026-12-01 10:00:00+00' ELSE timestamptz '2026-11-01 00:00:00+00' + (g || ' minutes')::interval END FROM generate_series(1, 2500) g;`);
const log: string[] = [];
let connects = 0;
const PASSWORD = 'pg_secret_password_123';
const driver: DbDriver = {
  resolve: async (h) => (h === 'db.internal.corp' ? ['10.0.0.12'] : h === 'meta.example.com' ? ['169.254.169.254'] : ['93.184.216.34']),
  connect: async (o) => {
    connects += 1;
    if (o.password !== PASSWORD) throw new Error(`password authentication failed for user "${o.user}"`);
    if (o.database !== 'shop') throw new Error(`database "${o.database}" does not exist`);
    return { query: async (sql, params) => { log.push(sql); return (await pg.query(sql, params as unknown[])).rows as Record<string, unknown>[]; }, close: async () => {} };
  },
};
const T = databaseType(driver);
const c = (cfg: Record<string, unknown> = {}, secrets: Record<string, string> = { connection_string: `postgresql://marbee_ro:${PASSWORD}@db.shop.example.com:5432/shop?sslmode=require` }): Ctx =>
  ctx(env(''), { table: 'customers', cursor_column: 'updated_at', key_column: 'id', ...cfg }, secrets);
async function drain(x: Ctx, cur: unknown = {}) { const out: Batch[] = []; for await (const b of T.pull!(x, cur)) out.push(b); return out; }

test('DB-01 Postgres (real engine): 2,500 rows in 1,000-row keyset pages; test passes; Unicode + numeric + json intact [L PGlite]', async () => {
  const b = await drain(c());
  const rows = b.flatMap((x) => x.rows);
  assert.deepEqual(b.map((x) => x.rows.length), [1000, 1000, 500]);
  assert.equal(new Set(rows.map((r) => r.id)).size, 2500);
  const r1 = rows.find((r) => String(r.id) === '1')!;
  assert.equal(r1.name, 'अनुज 🚀'); assert.equal(String(r1.spend), '1.50'); assert.deepEqual(r1.meta, { tier: 1 });
  const t = await T.test(c()); assert.equal(t.ok, true, t.message); assert.match(t.checks[1].detail!, /cursor updated_at, key id/);
});

test('DB-02 600 rows sharing one updated_at across page boundaries: no gaps, no repeats (keyset on cursor + key) [L PGlite]', async () => {
  const ids = (await drain(c())).flatMap((b) => b.rows.map((r) => Number(r.id)));
  for (let g = 700; g < 1300; g += 1) assert.ok(ids.includes(g), String(g));
  assert.equal(ids.length, 2500);
});

test('DB-03 wrong password → red auth, password never in the message; unknown database → not_found [L PGlite]', async () => {
  const t = await T.test(c({}, { connection_string: 'postgresql://marbee_ro:nope@db.shop.example.com/shop' }));
  assert.equal(t.ok, false); assert.equal(t.code, 'auth'); assert.doesNotMatch(t.message, /nope|pg_secret/);
  assert.equal((await T.test(c({}, { connection_string: `postgresql://marbee_ro:${PASSWORD}@db.shop.example.com/other` }))).code, 'not_found');
});

test('DB-04 SSRF: hosts resolving to private / metadata / loopback refused before connecting [U]', async () => {
  const before = connects;
  for (const h of ['db.internal.corp', 'meta.example.com', 'localhost', '127.0.0.1', '10.1.1.1']) {
    const t = await T.test(c({}, { connection_string: `postgresql://u:${PASSWORD}@${h}:5432/shop` }));
    assert.equal(t.code, 'blocked', h);
  }
  assert.equal(connects, before);
});

test('DB-05 empty table → success with 0 rows; missing table / column → not_found with a clear reason [L PGlite]', async () => {
  const b = await drain(c({ table: 'empty_t' }));
  assert.equal(b.length, 1); assert.equal(b[0].rows.length, 0); assert.equal(b[0].done, true);
  assert.equal((await T.test(c({ table: 'nope_t' }))).code, 'not_found');
  await assert.rejects(drain(c({ cursor_column: 'no_col' })), /not found/);
});

test('DB-06 resume after a kill: continue from the saved (cursor, key) with nothing lost [L PGlite]', async () => {
  const first: Batch[] = [];
  for await (const b of T.pull!(c(), {})) { first.push(b); break; }
  const rest = await drain(c(), JSON.parse(JSON.stringify(first[0].cursor))); // cursor survives a JSON round-trip (stored in DB)
  const ids = [...first, ...rest].flatMap((b) => b.rows.map((r) => String(r.id)));
  assert.equal(ids.length, 2500); assert.equal(new Set(ids).size, 2500);
});

test('DB-07 identifiers: injection attempts in table / column / cursor / schema refused; never reaches the database [U]', async () => {
  const n = log.length;
  for (const cfg of [{ table: 'customers; DROP TABLE customers' }, { cursor_column: 'updated_at) OR 1=1 --' }, { columns: 'email, (SELECT 1)' }, { schema: 'public"."x' }, { key_column: 'id"' }]) {
    const t = await T.test(c(cfg));
    assert.equal(t.code, 'config', JSON.stringify(cfg));
  }
  assert.equal(log.length, n);
  assert.equal(ident('postgres', 'Order_Items'), '"Order_Items"'); assert.equal(ident('mysql', 'order_items'), '`order_items`');
});

test('DB-08 every read runs in START TRANSACTION READ ONLY — a write in that mode is refused by Postgres [L PGlite]', async () => {
  log.length = 0;
  await drain(c());
  assert.ok(log.filter((s) => s === 'START TRANSACTION READ ONLY').length >= 3);
  assert.ok(log.every((s) => /^(START TRANSACTION READ ONLY|ROLLBACK|SELECT )/.test(s)), log.find((s) => !/^(START|ROLLBACK|SELECT)/.test(s)));
  await pg.query('START TRANSACTION READ ONLY');
  await assert.rejects(pg.query("UPDATE customers SET name = 'x' WHERE id = 1"), /read-only transaction/);
  await pg.query('ROLLBACK');
});

test('DB-09 MySQL dialect: backtick quoting, ? placeholders, keyset compare, LIMIT; connection string parsed [U fixture]', async () => {
  const q = pageQuery('mysql', { table: 'orders', columns: ['email'], cursorCol: 'updated_at', keyCol: 'id' }, ['2026-12-01 10:00:00', 42]);
  assert.equal(q.sql, 'SELECT `email`, `updated_at`, `id` FROM `orders` WHERE (`updated_at`, `id`) > (?, ?) ORDER BY `updated_at`, `id` LIMIT 1000');
  assert.deepEqual(q.params, ['2026-12-01 10:00:00', 42]);
  const cfg = dbConfig(ctx(env(''), {}, { connection_string: 'mysql://ro%40user:p%40ss@db.example.com/shop' }));
  assert.deepEqual([cfg.dialect, cfg.port, cfg.user, cfg.password, cfg.database, cfg.ssl], ['mysql', 3306, 'ro@user', 'p@ss', 'shop', true]);
  assert.throws(() => dbConfig(ctx(env(''), {}, { connection_string: 'mongodb://x/y' })), /postgresql:\/\/ or mysql:\/\//);
});

test('DB-10 incremental re-run: only changed rows come back; sink has 0 duplicates [L PGlite]', async () => {
  const sink = new Sink();
  const all = await drain(c());
  for (const b of all) sink.write(b.rows.map((r) => ({ key: recordKey(r, ['id']), row: r })));
  await pg.exec(`UPDATE customers SET name = 'changed', updated_at = timestamptz '2027-01-01 00:00:00+00' WHERE id IN (5, 6)`);
  const again = (await drain(c(), all.at(-1)!.cursor)).flatMap((b) => b.rows);
  assert.deepEqual(again.map((r) => String(r.id)).sort(), ['5', '6']);
  sink.write(again.map((r) => ({ key: recordKey(r, ['id']), row: r })));
  assert.equal(sink.rows.size, 2500); assert.equal(sink.updated, 2);
});
