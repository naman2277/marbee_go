// Run: node --test apps/web/tests/db-write.test.ts
// D-058: Database Write Configure popup: transforms (_shared/transform-expr.ts) and the write logic (db-write.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileTransform, parseTransform, transformColumns, tryTransform } from '../../../supabase/functions/_shared/transform-expr.ts';
import {
  applyInbound, dbWriteSettings, ilikeAnyList, runDatabaseWrite,
} from '../../../supabase/functions/pipeline-run-worker/db-write.ts';

const row = { email: '  Asha@Example.COM ', first_name: 'asha', last_name: 'rao', dob: '1990-01-31', dob_in: '31/01/1990', amount: '₹1,234.567', phone: '+91 98765-43210', 'full name': 'Asha Rao' };
const now = new Date('2026-12-18T20:00:00Z'); // 19 Dec 01:30 in India
const run = (e: string) => compileTransform(e)(row, now);

test('text transforms', () => {
  assert.equal(run('email'), row.email);
  assert.equal(run('lower(trim(email))'), 'asha@example.com');
  assert.equal(run('upper(first_name)'), 'ASHA');
  assert.equal(run("capitalize(concat(first_name, ' ', last_name))"), 'Asha Rao');
  assert.equal(run('substring(first_name, 2, 2)'), 'sh');
  assert.equal(run('left(last_name, 1)'), 'r');
  assert.equal(run('right(digits_only(phone), 4)'), '3210');
  assert.equal(run("replace(last_name, 'r', 'R')"), 'Rao');
  assert.equal(run("split_part(trim(email), '@', 2)"), 'Example.COM');
  assert.equal(run("pad_left('7', 3, '0')"), '007');
  assert.equal(run('mask(digits_only(phone), 4)'), '********3210');
  assert.equal(run('[full name]'), 'Asha Rao');
  assert.equal(run("'it''s'"), "it's");
  assert.equal(run('EMAIL'), row.email, 'a column in another case is still found');
});

test('date transforms', () => {
  assert.equal(run("date_format(dob, 'DD/MM/YYYY')"), '31/01/1990');
  assert.equal(run("date_format(dob, 'D MMM YY')"), '31 Jan 90');
  assert.equal(run("to_date(dob_in, 'DD/MM/YYYY')"), '1990-01-31');
  assert.equal(run('add_days(dob, 1)'), '1990-02-01');
  assert.equal(run('sub_days(dob, 31)'), '1989-12-31');
  assert.equal(run('add_months(dob, 1)'), '1990-02-28', 'end of month kept');
  assert.equal(run('add_years(dob, 2)'), '1992-01-31');
  assert.equal(run('today()'), '2026-12-19', 'India date');
  assert.equal(run("days_between('2026-12-01', today())"), 18);
  assert.equal(run('year(dob)'), 1990);
  assert.throws(() => run("to_date('31-01-1990', 'DD/MM/YYYY')"), /does not match/);
  assert.throws(() => run("add_days('1990-02-30', 1)"), /not a real date/);
});

test('number and other transforms', () => {
  assert.equal(run('to_number(amount)'), 1234.567);
  assert.equal(run('round(amount, 2)'), 1234.57);
  assert.equal(run('divide(10, 0)'), null);
  assert.equal(run("if_empty(missing_col, 'n/a')"), 'n/a');
  assert.equal(run("coalesce(missing_col, '', first_name)"), 'asha');
  assert.equal(run("if_equals(first_name, 'asha', 'yes', 'no')"), 'yes');
  assert.equal(run('empty()'), null);
  assert.throws(() => run('to_number(first_name)'), /not a number/);
});

test('the parser refuses unknown and unsafe input', () => {
  assert.throws(() => parseTransform('eval(email)'), /Unknown function/);
  assert.throws(() => parseTransform('constructor.prototype'), /Unexpected/);
  assert.throws(() => parseTransform('upper(email'), /Expected , or \)/);
  assert.throws(() => parseTransform('substring(email)'), /takes 2-3/);
  assert.throws(() => parseTransform(''), /Write a column/);
  assert.throws(() => parseTransform('x'.repeat(1001)), /longer than/);
  assert.deepEqual(transformColumns("concat(first_name, ' ', [full name])").sort(), ['first_name', 'full name']);
  assert.match(tryTransform('upper(', row).error ?? '', /missing/);
});

test('settings: old shape, required parts, protected columns', () => {
  const old = dbWriteSettings({ schema: 'customers', mode: 'merge', match_key: 'email' });
  assert.equal(old.operation, 'upsert');
  assert.deepEqual(old.keys, [{ source: 'email', dest: 'email', case_sensitive: true }]);
  assert.throws(() => dbWriteSettings({ schema: 'c', operation: 'update', match: 'reconcile' }), /reconcile/);
  assert.equal(dbWriteSettings({ schema: 'c', operation: 'update' }).match, 'direct', 'no keys: match on the table key');
  assert.throws(() => dbWriteSettings({ operation: 'insert' }), /pick the table/);
  assert.throws(() => dbWriteSettings({ schema: 'c', operation: 'insert', mappings: [{ dest: 'tenant_id', expr: "'x'" }] }), /set by Marbee/);
  assert.throws(() => dbWriteSettings({ schema: 'c', operation: 'insert', mappings: [{ dest: 'a; drop', expr: 'email' }] }), /not a valid column/);
  assert.throws(() => dbWriteSettings({ target: 'inbound', operation: 'update' }), /columns to change/);
  assert.equal(ilikeAnyList(['a_b%', 'x"y']), '{"a\\\\_b\\\\%","x\\"y"}');
});

test('inbound target: update, insert (fill empty), delete columns', () => {
  const rows = [{ email: ' A@X.COM ', city: '' }, { email: 'b@x.com', city: 'Pune' }];
  const up = applyInbound(rows, dbWriteSettings({ target: 'inbound', operation: 'update', mappings: [{ dest: 'email', expr: 'lower(trim(email))' }, { dest: 'city', expr: "if_empty(city, 'Unknown')" }] }));
  assert.deepEqual(up.rows, [{ email: 'a@x.com', city: 'Unknown' }, { email: 'b@x.com', city: 'Pune' }]);
  const ins = applyInbound(rows, dbWriteSettings({ target: 'inbound', operation: 'insert', mappings: [{ dest: 'city', expr: "'Delhi'" }] }));
  assert.deepEqual(ins.rows.map((r) => r.city), ['Delhi', 'Pune']);
  const del = applyInbound(rows, dbWriteSettings({ target: 'inbound', operation: 'delete', mappings: [{ dest: 'city', expr: '' }] }));
  assert.deepEqual(del.rows, [{ email: ' A@X.COM ' }, { email: 'b@x.com' }]);
  const bad = applyInbound([{ n: 'x' }], dbWriteSettings({ target: 'inbound', operation: 'update', mappings: [{ dest: 'n', expr: 'to_number(n)' }] }));
  assert.equal(bad.failed, 1);
  assert.deepEqual(bad.rows, [{ n: 'x' }], 'a failed row is kept unchanged');
});

// A fake table with the query methods the step uses; records every write.
function fakeDb(existing: Record<string, unknown>[]) {
  const calls: { op: string; rows?: unknown; ids?: unknown; filters: string[] }[] = [];
  const from = () => {
    const filters: string[] = [];
    let rowsFilter = (r: Record<string, unknown>) => true;
    const q: Record<string, unknown> = {
      select: () => q,
      eq: (c: string, v: unknown) => { filters.push(`${c}=${v}`); const prev = rowsFilter; rowsFilter = (r) => prev(r) && r[c] === v; return q; },
      in: (c: string, vals: unknown[]) => { filters.push(`${c} in`); const prev = rowsFilter; rowsFilter = (r) => prev(r) && vals.includes(r[c]); return q; },
      filter: (c: string, op: string, list: string) => {
        filters.push(`${c} ${op}`);
        const vals = JSON.parse(`[${list.slice(1, -1)}]`).map((v: string) => v.replace(/\\(.)/g, '$1').toLowerCase());
        const prev = rowsFilter; rowsFilter = (r) => prev(r) && vals.includes(String(r[c]).toLowerCase()); return q;
      },
      then: (res: (v: unknown) => void) => res({ data: existing.filter(rowsFilter), error: null }),
      upsert: (rows: unknown) => { calls.push({ op: 'update', rows, filters }); return Promise.resolve({ error: null }); },
      insert: (rows: unknown) => { calls.push({ op: 'insert', rows, filters }); return Promise.resolve({ error: null }); },
      delete: () => {
        const d: Record<string, unknown> = {
          eq: (c: string, v: unknown) => { filters.push(`${c}=${v}`); return d; },
          in: (_c: string, ids: unknown) => { calls.push({ op: 'delete', ids, filters }); return Promise.resolve({ error: null }); },
        };
        return d;
      },
    };
    return q;
  };
  return { client: { from }, calls };
}
const T = 'tenant-a';
const ctx = (client: unknown) => ({ supabase: client as never, tenantId: T, environment: 'production', log: () => {} });
const node = (config: Record<string, unknown>) => ({ id: 'w', config });
const existing = [
  { id: '1', tenant_id: T, environment: 'production', email: 'asha@x.com', crm_id: 'C1' },
  { id: '2', tenant_id: T, environment: 'production', email: 'ravi@x.com', crm_id: 'C2' },
  { id: '9', tenant_id: 'tenant-b', environment: 'production', email: 'asha@x.com', crm_id: 'C1' },
];

test('table target: insert or update, case-insensitive key, transforms, tenant fields forced', async () => {
  const db = fakeDb(existing);
  const r = await runDatabaseWrite(ctx(db.client), node({
    schema: 'customers', operation: 'upsert',
    keys: [{ source: 'mail', dest: 'email', case_sensitive: false }],
    mappings: [{ dest: 'email', expr: 'lower(trim(mail))' }, { dest: 'first_name', expr: 'capitalize(name)' }],
  }), { rows: [{ mail: ' ASHA@x.com', name: 'asha' }, { mail: 'new@x.com', name: 'NEW person' }] }, async () => 'customers');
  assert.equal(r.recordsOut, 2);
  const upd = db.calls.find((c) => c.op === 'update')!.rows as Record<string, unknown>[];
  assert.deepEqual(upd, [{ email: 'asha@x.com', first_name: 'Asha', id: '1', tenant_id: T, environment: 'production' }], 'matched only this tenant\'s row');
  const ins = db.calls.find((c) => c.op === 'insert')!.rows as Record<string, unknown>[];
  assert.deepEqual(ins, [{ email: 'new@x.com', first_name: 'New Person', tenant_id: T, environment: 'production' }]);
});

test('table target: case-sensitive key does not match a different case; update only skips new rows', async () => {
  const db = fakeDb(existing);
  const r = await runDatabaseWrite(ctx(db.client), node({
    schema: 'customers', operation: 'update', keys: [{ source: 'email', dest: 'email', case_sensitive: true }],
    mappings: [{ dest: 'crm_id', expr: 'crm' }],
  }), { rows: [{ email: 'ASHA@x.com', crm: 'Z' }, { email: 'ravi@x.com', crm: 'C2b' }] }, async () => 'customers');
  assert.equal(r.recordsOut, 1);
  assert.deepEqual(db.calls.map((c) => c.op), ['update']);
  assert.equal((db.calls[0].rows as Record<string, unknown>[])[0].id, '2');
});

test('table target: delete matches on two keys inside the tenant only', async () => {
  const db = fakeDb(existing);
  const r = await runDatabaseWrite(ctx(db.client), node({
    schema: 'customers', operation: 'delete',
    keys: [{ source: 'email', dest: 'email', case_sensitive: false }, { source: 'crm', dest: 'crm_id', case_sensitive: true }],
  }), { rows: [{ email: 'Asha@X.com', crm: 'C1' }, { email: 'ravi@x.com', crm: 'WRONG' }] }, async () => 'customers');
  assert.equal(r.recordsOut, 1);
  const del = db.calls.find((c) => c.op === 'delete')!;
  assert.deepEqual(del.ids, ['1']);
  assert.ok(del.filters.includes(`tenant_id=${T}`) && del.filters.includes('environment=production'));
});

test('table target: a failing transform skips that row and counts it', async () => {
  const db = fakeDb([]);
  const r = await runDatabaseWrite(ctx(db.client), node({
    schema: 'orders', operation: 'insert', mappings: [{ dest: 'amount', expr: 'to_number(amt)' }],
  }), { rows: [{ amt: '10' }, { amt: 'ten' }] }, async () => 'orders');
  assert.equal(r.recordsFailed, 1);
  assert.deepEqual((db.calls[0].rows as Record<string, unknown>[]).map((x) => x.amount), [10]);
});

test('direct match: same table in and out, matched on the table\'s own key (primary key, else id)', async () => {
  const db = fakeDb(existing);
  const s = dbWriteSettings({ schema: 'customers', operation: 'update', match: 'direct' });
  assert.equal(s.match, 'direct');
  assert.deepEqual(s.keys, []);
  const r = await runDatabaseWrite(ctx(db.client), node({
    schema: 'customers', operation: 'update', match: 'direct', mappings: [{ dest: 'crm_id', expr: "concat(crm_id, '-x')" }],
  }), { rows: [{ id: '1', crm_id: 'C1' }, { id: '9', crm_id: 'C1' }] }, async () => ({ table: 'customers', primaryKeys: [] }));
  assert.equal(r.recordsOut, 1, "another workspace's id never matches");
  const upd = db.calls.find((c) => c.op === 'update')!.rows as Record<string, unknown>[];
  assert.deepEqual(upd, [{ crm_id: 'C1-x', id: '1', tenant_id: T, environment: 'production' }]);
  const db2 = fakeDb(existing);
  const r2 = await runDatabaseWrite(ctx(db2.client), node({ schema: 'customers', operation: 'delete', match: 'direct' }),
    { rows: [{ crm_id: 'C2' }] }, async () => ({ table: 'customers', primaryKeys: ['crm_id'] }));
  assert.equal(r2.recordsOut, 1);
  assert.deepEqual(db2.calls.find((c) => c.op === 'delete')!.ids, ['2'], 'primary key field used when the schema has one');
});

test('no mapping: only inbound columns the table has are written (customer_id left out)', async () => {
  const db = fakeDb(existing);
  const r = await runDatabaseWrite(ctx(db.client), node({ schema: 'customers', operation: 'insert', match: 'reconcile', keys: [{ source: 'email', dest: 'email' }] }),
    { rows: [{ customer_id: 'X9', EMAIL: 'new@x.com', email: 'new@x.com', city: 'Pune' }] },
    async () => ({ table: 'customers', primaryKeys: [], columns: ['email', 'city', 'crm_id'] }));
  assert.equal(r.recordsOut, 1);
  const ins = db.calls.find((c) => c.op === 'insert')!.rows as Record<string, unknown>[];
  assert.equal('customer_id' in ins[0], false);
  assert.equal(ins[0].city, 'Pune');
});

test('error records: failed rows go to the Errors output with _error, the step does not fail', async () => {
  const db = fakeDb([]);
  // Inserts with a row whose email is "bad" fail; a batch with it fails, then rows are retried one by one.
  const client = { from: (t: string) => {
    const q = db.client.from(t) as Record<string, unknown>;
    q.insert = (rows: Record<string, unknown>[]) => Promise.resolve({ error: rows.some((r) => r.email === 'bad') ? { message: 'invalid email' } : null });
    return q;
  } };
  const rows = [{ email: 'a@x.com' }, { email: 'bad' }, { email: 'b@x.com' }, { email: 'c@x.com', crm_id: '' }];
  const r = await runDatabaseWrite(ctx(client), node({
    schema: 'customers', operation: 'insert', match: 'reconcile', keys: [{ source: 'email', dest: 'email' }], output_errors: true,
    mappings: [{ dest: 'email', expr: 'email' }, { dest: 'crm_id', expr: "crm_id" }],
  }), { rows }, async () => ({ table: 'customers', primaryKeys: [] }));
  assert.ok(r.branches, 'branches when on');
  const errs = r.branches!.errors.rows;
  assert.ok(errs.some((e) => e.email === 'bad' && String(e._error).includes('invalid email')));
  assert.ok(r.branches!.written.rows.every((w) => w.email !== 'bad'));
  assert.equal(r.recordsFailed, errs.length);
  await assert.rejects(runDatabaseWrite(ctx(client), node({
    schema: 'customers', operation: 'insert', match: 'reconcile', keys: [{ source: 'email', dest: 'email' }],
  }), { rows }, async () => ({ table: 'customers', primaryKeys: [] })), /invalid email/, 'off: the step fails as before');
});
