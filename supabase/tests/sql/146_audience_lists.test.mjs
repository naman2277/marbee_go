// Build the numbered chain on PGlite (dry-run stand-ins) through 145, then run 146 (twice). Proves audiences
// built from a list: matching by email / mobile / customer ID inside the workspace only, kept-as-list counts,
// validation and limits, the list working as "in audience", re-matching on refresh, delete cascade,
// permissions (customers.write to import, customers.read to see values) and tenant isolation.
// Run: node supabase/tests/sql/146_audience_lists.test.mjs
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';

let failures = 0;
const ok = (c, l) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${l}`); if (!c) failures += 1; };

const src = readFileSync('supabase/tests/sql/dryrun_chain.mjs', 'utf8');
const stub = src.slice(src.indexOf('await db.exec(`') + 15, src.indexOf('`);', src.indexOf('await db.exec(`')));
const db = new PGlite();
await db.exec(stub);
const strip = (s) => s.replace(/CREATE\s+EXTENSION[^;]*;/gi, ';').replace(/^\s*ALTER\s+DEFAULT\s+PRIVILEGES[^;]*;/gim, ';');
const num = (f) => Number(f.split('_')[0]);
const files = readdirSync('supabase/sql').filter((f) => /^\d+_.*\.sql$/.test(f) && !/^0[03]_/.test(f) && !/rollback/.test(f))
  .sort((a, b) => num(a) - num(b) || a.localeCompare(b));
for (const f of files.filter((f) => num(f) < 146)) {
  try { await db.exec(strip(readFileSync(`supabase/sql/${f}`, 'utf8'))); }
  catch (e) { console.log(`(skipped ${f} on PGlite: ${e.message.split('\n')[0]})`); }
}
const s146 = strip(readFileSync('supabase/sql/146_audience_lists.sql', 'utf8'));
await db.exec(s146);
await db.exec(s146);
ok(true, '146 runs (twice)');

// ---------------------------------------------------------------- seed
const A = 'aaaaaaaa-0000-0000-0000-00000000000a', B = 'bbbbbbbb-0000-0000-0000-00000000000b';
const UA = 'a1a1a1a1-0000-0000-0000-0000000000a1', UB = 'b1b1b1b1-0000-0000-0000-0000000000b1';
const UX = 'c1c1c1c1-0000-0000-0000-0000000000c1';
const C = (n) => `cccccccc-0000-0000-0000-00000000000${n}`;
const BC = 'dddddddd-0000-0000-0000-000000000001';
const label = { [C(1)]: 'c1', [C(2)]: 'c2', [C(3)]: 'c3', [C(4)]: 'c4', [C(5)]: 'c5', [C(6)]: 'c6', [BC]: 'b1' };
const thisMonthDob = (() => { const d = new Date(); return `1995-${String(d.getUTCMonth() + 1).padStart(2, '0')}-15`; })();
const otherMonthDob = (() => { const d = new Date(); return `1990-${String(((d.getUTCMonth() + 6) % 12) + 1).padStart(2, '0')}-15`; })();
await db.exec(`
  INSERT INTO tenants (id, name, slug, status) VALUES ('${A}','A','tenant-a','active'), ('${B}','B','tenant-b','active');
  INSERT INTO auth.users (id, email) VALUES ('${UA}','a@test'), ('${UB}','b@test'), ('${UX}','x@test');
  INSERT INTO roles (id, tenant_id, name, slug) VALUES
    ('${A.slice(0, 35)}1','${A}','Admin','tenant_admin'), ('${B.slice(0, 35)}1','${B}','Admin','tenant_admin'),
    ('${A.slice(0, 35)}2','${A}','Nobody','nobody');
  INSERT INTO tenant_users (tenant_id, user_id, role_id, status) VALUES
    ('${A}','${UA}','${A.slice(0, 35)}1','active'), ('${B}','${UB}','${B.slice(0, 35)}1','active'),
    ('${A}','${UX}','${A.slice(0, 35)}2','active');
  INSERT INTO customers (id, tenant_id, email, mobile, first_name, city, gender, dob, consent_email, consent_whatsapp, status, created_at, deleted_at) VALUES
    ('${C(1)}','${A}','asha@test.in','9800000001','Asha','Mumbai','female','${thisMonthDob}', true, false,'active', now() - interval '10 days', NULL),
    ('${C(2)}','${A}', NULL,'9800000002','Bina','Pune','female','${otherMonthDob}', false, true,'active', now() - interval '400 days', NULL),
    ('${C(3)}','${A}','del@test.in', NULL,'Del','Mumbai','male', NULL, true, false,'active', now() - interval '400 days', now()),
    ('${C(4)}','${A}','mer@test.in', NULL,'Mer','Mumbai','male', NULL, true, false,'merged', now() - interval '400 days', NULL),
    ('${C(5)}','${A}','exc@test.in', NULL,'Exc','Mumbai','male', NULL, true, false,'active', now() - interval '400 days', NULL),
    ('${C(6)}','${A}','dev@test.in', NULL,'Dev','Mumbai','male', NULL, true, false,'active', now() - interval '400 days', NULL),
    ('${BC}','${B}','bee@test.in','9800000009','Bee','Mumbai','female','${thisMonthDob}', true, true,'active', now() - interval '5 days', NULL);
  INSERT INTO exclusions (tenant_id, customer_id, channel, reason) VALUES
    ('${A}','${C(5)}', NULL,'global'), ('${A}','${C(6)}','email','email bounce');
  INSERT INTO events (tenant_id, customer_id, event_type, timestamp, properties) VALUES
    ('${A}','${C(1)}','order_placed', now() - interval '35 days', '{"category":"Skincare","amount":"500"}'),
    ('${A}','${C(1)}','order_placed', now() - interval '45 days', '{"category":"Skincare","amount":500}'),
    ('${A}','${C(1)}','order_placed', now() - interval '60 days', '{"category":"Skincare","amount":"500"}'),
    ('${A}','${C(2)}','order_placed', now() - interval '5 days',  '{"category":"Hair","amount":"300"}'),
    ('${A}','${C(6)}','add_to_cart',  now() - interval '1 day',   '{"sku":"X1"}'),
    ('${B}','${BC}','order_placed',   now() - interval '2 days',  '{"category":"Skincare","amount":"900"}');
  INSERT INTO engagement_log (tenant_id, customer_id, channel, message_id, event, timestamp) VALUES
    ('${A}','${C(1)}','email','m1','opened', now() - interval '2 days');
  INSERT INTO web_push_subscribers (tenant_id, customer_id, fcm_token, subscription_status) VALUES
    ('${A}','${C(2)}','tok-2','active'), ('${B}','${BC}','tok-b','active');
  INSERT INTO audiences (id, tenant_id, name, slug, schema_slug, filter_json) VALUES
    ('eeeeeeee-0000-0000-0000-00000000000a','${A}','Pune people','pune-people','customer',
     '{"type":"group","id":"r","logic":"and","children":[{"type":"condition","id":"k1","left":{"kind":"field","field":"city"},"operator":"equals","right":{"kind":"literal","value":"pune"}}]}'),
    ('eeeeeeee-0000-0000-0000-00000000000b','${B}','B secret','b-secret','customer','{"type":"group","id":"r","logic":"and","children":[]}');
  INSERT INTO cohort_members (cohort_id, cohort_slug, tenant_id, customer_id) VALUES
    ('eeeeeeee-0000-0000-0000-00000000000a','pune-people','${A}','${C(2)}'),
    ('eeeeeeee-0000-0000-0000-00000000000b','b-secret','${B}','${BC}');
`);

// ---------------------------------------------------------------- helpers
const as = async (role, uid, sql, params = []) => {
  await db.exec(`SET ROLE ${role}; SELECT set_config('request.jwt.claim.sub', '${uid ?? ''}', false);`);
  try { return await db.query(sql, params); } finally { await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', false);`); }
};
const preview = async (def, uid = UA, tenant = A) =>
  (await as('authenticated', uid, 'SELECT public.audience_preview($1, $2, $3::jsonb, 10, true) AS r', [tenant, 'production', JSON.stringify(def)])).rows[0].r;
const members = async (def, tenant = A) =>
  (await db.query('SELECT m AS id FROM public.audience_member_ids($1, $2, $3::jsonb) m', [tenant, 'production', JSON.stringify(def)]))
    .rows.map((r) => label[r.id] ?? r.id).sort().join(',');
const errCode = async (def) => { const r = await preview(def); return r.ok ? 'ok' : r.error.code; };
const ir = (...children) => ({ version: 1, schemaSlug: 'customer', root: { kind: 'group', id: 'root', operator: 'and', children } });
const prop = (property, operator, value, extra = {}) => ({ kind: 'property', id: `p-${property}`, property, operator, value, ...extra });
const ev = (event, extra = {}) => ({ kind: 'event', id: `e-${event}`, event, performed: 'did', aggregation: { kind: 'count' },
  operator: 'count_gte', value: 1, window: { kind: 'all_time' }, filters: [], ...extra });
const rule = (field, operator, value, join) => ({ type: 'condition', id: `l-${field}-${operator}`, join,
  left: { kind: 'field', field }, operator, right: { kind: 'literal', value } });
const legacy = (children, extra = {}) => ({ filter: { type: 'group', id: 'root', logic: 'and', children }, schema_slug: 'customer', ...extra });
const denied = async (p) => { try { await p; return false; } catch (e) { return /permission denied|permission to (view|edit)|42501/i.test(e.message); } };
const q1 = async (sql, params = []) => (await db.query(sql, params)).rows[0];
const PUNE = 'eeeeeeee-0000-0000-0000-00000000000a', BSEC = 'eeeeeeee-0000-0000-0000-00000000000b';
const R = (rule, join) => ({ type: 'condition', id: `r-${rule.kind}-${Math.random().toString(36).slice(2, 7)}`, join,
  left: { kind: 'rule', rule }, operator: 'equals', right: { kind: 'literal', value: 'true' } });
const evt = (event, extra = {}) => ({ kind: 'event', event, performed: 'did', operator: 'count_gte', value: 1, window: { kind: 'all_time' }, ...extra });
const last = (days) => ({ kind: 'last', value: days, unit: 'day' });
const pv = async (children) => preview(legacy(children));



const rejects = async (p) => { try { await p; return false; } catch { return true; } };

// ---------------------------------------------------------------- lists
const call = async (uid, sql, params) => (await as('authenticated', uid, sql, params)).rows[0];
const create = (uid, name, kind, match, tenant = A, createP = false, updateP = false, cols = null) =>
  call(uid, 'SELECT public.audience_list_create($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) AS id', [tenant, 'production', name, null, kind, match, 'list.csv', createP, updateP, cols]).then((r) => r.id);
const add = (uid, id, vals, profiles = null, attrs = null) =>
  call(uid, 'SELECT public.audience_list_add($1, $2, $3::jsonb, $4::jsonb) AS r', [id, vals, profiles ? JSON.stringify(profiles) : null, attrs ? JSON.stringify(attrs) : null]).then((r) => r.r);
const finish = (uid, id) => call(uid, 'SELECT public.audience_list_finish($1) AS r', [id]).then((r) => r.r);

const L1 = await create(UA, 'Expo visitors', 'email', true);
ok(Boolean(L1), 'admin creates a list audience');
const r1 = await add(UA, L1, ['ASHA@test.in ', 'asha@test.in', 'nobody@test.in', 'not-an-email', 'bee@test.in', 'del@test.in', '']);
ok(r1.added === 4 && r1.duplicates === 1 && r1.invalid === 2, 'values normalised: repeats skipped, invalid counted not stored');
const f1 = await finish(UA, L1);
ok(f1.ok && f1.count === 1 && f1.matched === 1 && f1.rows === 4, 'matches only live customers of this workspace (deleted and other-workspace emails do not match)');
ok(JSON.stringify(f1.unmatched) === JSON.stringify(['bee@test.in', 'del@test.in', 'nobody@test.in']), 'unmatched values come back to the importer');
ok((await members({ audience_id: L1 })) === 'c1', 'the list compiles as an audience (members = matched customers)');
ok((await q1('SELECT member_count FROM audiences WHERE id = $1', [L1])).member_count === 1 && (await q1("SELECT creation_mode, cohort_type FROM audiences WHERE id = $1", [L1])).creation_mode === 'list', 'saved with its count and mode');
ok((await pv([R({ kind: 'cohort', cohortId: L1 })])).count === 1, 'usable in an "is in audience" row');

const L2 = await create(UA, 'Phone list', 'mobile', true);
await add(UA, L2, ['+91 98000 00002', '12', '(980) 000-0001']);
const f2 = await finish(UA, L2);
ok(f2.matched === 2 && f2.invalid === 1, 'mobiles match on the last 10 digits; too-short numbers are invalid');

const L3 = await create(UA, 'By id', 'customer_id', true);
await add(UA, L3, [C(2), BC]);
ok((await finish(UA, L3)).matched === 1, "customer IDs match only this workspace's customers");

const L4 = await create(UA, 'Push tokens', 'push_token', false);
await add(UA, L4, ['tok-1', 'tok-2', 'tok-2']);
const f4 = await finish(UA, L4);
ok(f4.ok && f4.count === 2 && f4.matched === 0 && f4.unmatched.length === 0, 'kept-as-list: size is its rows, no customer members');
ok((await q1('SELECT count(*)::int AS n FROM cohort_members WHERE cohort_id = $1', [L4])).n === 0, 'kept-as-list adds nobody to customer members');
await db.query("SELECT public.audience__materialize($1, 'manual')", [L4]);
ok((await q1('SELECT member_count FROM audiences WHERE id = $1', [L4])).member_count === 2, 'refreshing a kept list keeps its row count');

// a customer who arrives later is matched on the next refresh
await db.exec(`INSERT INTO customers (id, tenant_id, email, status) VALUES ('ffffffff-0000-0000-0000-000000000001','${A}','nobody@test.in','active')`);
await as('authenticated', UA, 'SELECT public.audience_refresh($1)', [L1]);
ok((await q1('SELECT member_count FROM audiences WHERE id = $1', [L1])).member_count === 2, 'refresh matches customers who arrived later');

// profiles: update matched, create the ones not found, never consent, cleared after
const L5 = await create(UA, 'Expo with names', 'email', true, A, true, true);
await add(UA, L5, ['asha@test.in', 'new1@test.in', 'new1@test.in', 'bad'], [
  { first_name: 'Asha K', city: 'Nashik', mobile: '9811111111', consent_email: true, status: 'deleted' },
  { first_name: 'Neel', last_name: 'R', dob: '1999-02-30', email: 'x@y.in' },
  { first_name: 'Dup' },
  { first_name: 'Bad' }]);
const f5 = await finish(UA, L5);
ok(f5.matched === 2 && f5.created === 1 && f5.updated === 1 && f5.count === 2, 'one profile updated, one created, both members');
const asha = await q1('SELECT first_name, city, mobile, consent_email FROM customers WHERE id = $1', [C(1)]);
ok(asha.first_name === 'Asha K' && asha.city === 'Nashik' && asha.mobile === '9800000001' && asha.consent_email === true,
  'matched profile: mapped fields updated, existing mobile kept, consent untouched');
const neel = await q1("SELECT first_name, last_name, dob, consent_email, status FROM customers WHERE email = 'new1@test.in' AND tenant_id = $1", [A]);
ok(neel && neel.first_name === 'Neel' && neel.dob === null && neel.consent_email === false && neel.status === 'active',
  'new profile created from the row (invalid date dropped, first row wins, no consent)');
ok((await q1("SELECT count(*)::int AS n FROM audience_list_members WHERE audience_id = $1 AND profile IS NOT NULL", [L5])).n === 0, 'mapped fields are not kept after the import');
ok(await rejects(add(UA, L5, ['a@b.in', 'c@d.in'], [{}])), 'profiles must line up with values');
const L6 = await create(UA, 'Ids no create', 'customer_id', true, A, true, false);
await add(UA, L6, ['no-such-id']);
ok((await finish(UA, L6)).created === 0, 'customer-ID lists never create profiles');
const L7 = await create(UA, 'Kept with fields', 'push_token', false, A, true, true);
await add(UA, L7, ['tok-9'], [{ first_name: 'X' }]);
ok((await finish(UA, L7)).created === 0 && (await q1("SELECT count(*)::int AS n FROM customers WHERE first_name = 'X'")).n === 0, 'kept lists never touch profiles');
const before = (await q1("SELECT count(*)::int AS n FROM customers WHERE tenant_id = $1", [B])).n;
ok(before === 1, "imports never create customers in another workspace");

// kept sheet columns
const L8 = await create(UA, 'With columns', 'email', true, A, false, false, ['Plan', 'Spend']);
await add(UA, L8, ['asha@test.in', 'b2@test.in'], null, [{ Plan: 'Gold', Spend: 1200, Secret: 'x', Empty: '' }, { Plan: 'y'.repeat(600) }]);
const at = (await db.query('SELECT identifier, attrs FROM audience_list_members WHERE audience_id = $1 ORDER BY identifier', [L8])).rows;
ok(JSON.stringify(at[0].attrs) === JSON.stringify({ Plan: 'Gold', Spend: '1200' }) && at[1].attrs.Plan.length === 500,
  'only the ticked columns are kept (others dropped, long values cut to 500)');
ok(await rejects(add(UA, L8, ['a@b.in', 'c@d.in'], null, [{}])), 'columns must line up with values');
ok(await rejects(create(UA, 'too many', 'email', true, A, false, false, Array.from({ length: 21 }, (_, i) => `c${i}`))), 'at most 20 kept columns');
ok((await finish(UA, L8)).matched === 1 && (await q1('SELECT count(*)::int AS n FROM audience_list_members WHERE audience_id = $1 AND attrs IS NOT NULL', [L8])).n === 2, 'kept columns stay after the import');

// guards
ok(await rejects(create(UA, 'x', 'push_token', true)), 'matching only on email / mobile / customer ID');
ok(await rejects(create(UA, '', 'email', true)), 'a name is required');
ok(await rejects(add(UA, L1, Array.from({ length: 1001 }, (_, i) => `u${i}@t.in`))), 'at most 1,000 values a call');
ok(await rejects(add(UA, L4, ['x'.repeat(513)])) === false && (await add(UA, L4, ['x'.repeat(513)])).invalid === 1, 'values over 512 characters are invalid');

// permissions and isolation
ok(await denied(create(UX, 'nope', 'email', true)), 'a member without customers.write cannot import');
ok(await denied(add(UB, L1, ['b@x.in'])), "another workspace cannot add to this workspace's list");
ok(await denied(finish(UB, L1)), "another workspace cannot finish (or read unmatched of) this workspace's list");
ok(await denied(create(UA, 'cross', 'email', true, B)), 'cannot create a list in a workspace you are not in');
ok((await as('authenticated', UB, 'SELECT count(*)::int AS n FROM audience_list_members')).rows[0].n === 0, "another workspace reads none of this workspace's values");
ok((await as('authenticated', UX, 'SELECT count(*)::int AS n FROM audience_list_members')).rows[0].n === 0, 'a member without customers.read cannot read values');
ok((await as('authenticated', UA, 'SELECT count(*)::int AS n FROM audience_list_members')).rows[0].n > 0, 'the workspace admin can read them');
ok(await denied(as('authenticated', UA, "INSERT INTO audience_list_members (audience_id, tenant_id, environment, identifier) VALUES ($1, $2, 'production', 'z@z.in')", [L1, A])), 'no direct writes, even for the admin');
ok(await denied(as('anon', null, 'SELECT public.audience_list_finish($1)', [L1])), 'anon is refused');

// delete cascades
await db.query('DELETE FROM audiences WHERE id = $1', [L1]);
ok((await q1('SELECT count(*)::int AS n FROM audience_list_members WHERE audience_id = $1', [L1])).n === 0, 'deleting the audience deletes its list values');

console.log(failures ? `\n${failures} FAILED` : '\nALL PASS');
process.exit(failures ? 1 : 0);
