// Chain through 173, then 174 (twice). Proves Web Push custom conditions (nested AND / OR) pick the same devices
// for the count and the send, never anonymous browsers, and that bad conditions stop the send.
// Run: node supabase/tests/sql/174_web_push_conditions.test.mjs
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';

let failures = 0;
const ok = (c, l, got) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${l}${c || got === undefined ? '' : `  got ${JSON.stringify(got)}`}`); if (!c) failures += 1; };
const fails = async (p) => { try { await p; return false; } catch { return true; } };

const src = readFileSync('supabase/tests/sql/dryrun_chain.mjs', 'utf8');
const stub = src.slice(src.indexOf('await db.exec(`') + 15, src.indexOf('`);', src.indexOf('await db.exec(`')));
const db = new PGlite();
await db.exec(stub);
const strip = (s) => s.replace(/CREATE\s+EXTENSION[^;]*;/gi, ';').replace(/^\s*ALTER\s+DEFAULT\s+PRIVILEGES[^;]*;/gim, ';');
const num = (f) => Number(f.split('_')[0]);
const files = readdirSync('supabase/sql').filter((f) => /^\d+_.*\.sql$/.test(f) && !/^0[03]_/.test(f) && !/rollback/.test(f))
  .sort((a, b) => num(a) - num(b) || a.localeCompare(b));
for (const f of files.filter((f) => num(f) < 174)) {
  try { await db.exec(strip(readFileSync(`supabase/sql/${f}`, 'utf8'))); }
  catch (e) { console.log(`(skipped ${f} on PGlite: ${e.message.split('\n')[0]})`); await db.exec('ROLLBACK').catch(() => {}); }
}
const sql = readFileSync('supabase/sql/174_web_push_conditions.sql', 'utf8');
await db.exec(sql);
await db.exec(sql);
ok(true, '174 runs (twice)');

const A = 'aaaaaaaa-0000-0000-0000-00000000000a', B = 'bbbbbbbb-0000-0000-0000-00000000000b';
const UA = 'a1a1a1a1-0000-0000-0000-0000000000a1', UV = 'a2a2a2a2-0000-0000-0000-0000000000a2', UB = 'b1b1b1b1-0000-0000-0000-0000000000b1';
const C1 = 'c1c1c1c1-0000-0000-0000-0000000000c1', C2 = 'c2c2c2c2-0000-0000-0000-0000000000c2', CX = 'cdcdcdcd-0000-0000-0000-0000000000cd';
const sub = (n) => `d0000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
await db.exec(`
  INSERT INTO tenants (id, name, slug, status) VALUES ('${A}','A','tenant-a','active'), ('${B}','B','tenant-b','active');
  INSERT INTO auth.users (id, email) VALUES ('${UA}','a@test'), ('${UV}','v@test'), ('${UB}','b@test');
  INSERT INTO roles (id, tenant_id, name, slug) VALUES ('aaaaaaaa-0000-0000-0000-0000000000a1','${A}','Admin','tenant_admin'),
    ('aaaaaaaa-0000-0000-0000-0000000000a2','${A}','Viewer','viewer-a'), ('bbbbbbbb-0000-0000-0000-0000000000b1','${B}','Admin','tenant_admin');
  INSERT INTO tenant_users (tenant_id, user_id, role_id, status) VALUES ('${A}','${UA}','aaaaaaaa-0000-0000-0000-0000000000a1','active'),
    ('${A}','${UV}','aaaaaaaa-0000-0000-0000-0000000000a2','active'), ('${B}','${UB}','bbbbbbbb-0000-0000-0000-0000000000b1','active');
  INSERT INTO customers (id, tenant_id, environment, email) VALUES ('${C1}','${A}','production','c1@x'), ('${C2}','${A}','production','c2@x'), ('${CX}','${A}','production','cx@x');
  INSERT INTO exclusions (tenant_id, environment, customer_id, channel, reason) VALUES ('${A}','production','${CX}','web_push','opted out');
  INSERT INTO web_push_subscribers (id, tenant_id, environment, customer_id, fcm_token, browser, os, device, subscription_status, created_at, last_seen) VALUES
    ('${sub(1)}','${A}','production','${C1}','t1','Chrome','Windows','desktop','active', now() - interval '40 days', now()),
    ('${sub(2)}','${A}','production','${C2}','t2','Safari','macOS','desktop','active', now() - interval '2 days', now() - interval '20 days'),
    ('${sub(3)}','${A}','production',NULL,'t3','Chrome','Android','mobile','active', now() - interval '1 day', now()),
    ('${sub(4)}','${A}','production',NULL,'t4','Firefox','Windows','desktop','active', now(), now()),
    ('${sub(5)}','${A}','production',NULL,'t5','Chrome','Windows','desktop','inactive', now(), now()),
    ('${sub(6)}','${A}','production','${CX}','t6','Chrome','Windows','desktop','active', now(), now()),
    ('${sub(7)}','${B}','production',NULL,'t7','Chrome','Windows','desktop','active', now(), now());
`);
const as = async (uid, sql, params) => {
  await db.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${uid}', false);`);
  try { return await db.query(sql, params); } finally { await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', false);`); }
};
const count = (uid, filter, ids = null) => as(uid, `SELECT web_push_audience_count($1,'production',$2::jsonb,$3::uuid[]) AS r`, [A, JSON.stringify(filter), ids]).then((x) => x.rows[0].r);
const content = JSON.stringify({ title: 'Flash sale', body: '50% off today', click_url: 'https://shop.test/sale' });
const send = (uid, key, filter = {}, ids = null, at = null, tenant = A) =>
  as(uid, `SELECT web_push_broadcast_send($1,'production',$2,'Flash sale',$3::jsonb,'{"kind":"all"}'::jsonb,$4::jsonb,$5::uuid[],$6::timestamptz) AS r`,
    [tenant, key, content, JSON.stringify(filter), ids, at]).then((x) => x.rows[0].r);
const K = (n) => `eeeeeeee-0000-0000-0000-${String(n).padStart(12, '0')}`;


await db.exec(`UPDATE customers SET city = 'Mumbai', first_name = 'Asha' WHERE id = '${C1}'; UPDATE customers SET city = 'Pune', first_name = 'Ravi' WHERE id = '${C2}'; UPDATE customers SET city = 'Mumbai', first_name = 'Out' WHERE id = '${CX}'`);
const P = (property, value, operator = 'equals') => ({ kind: 'property', id: 'x', property, operator, value });
const G = (operator, ...children) => ({ kind: 'group', id: 'g', operator, children });
const only = (root, more = {}) => ({ conditions: root, ...more });

let r = await count(UA, {});
ok(r.devices === 5 && r.anonymous === 2 && r.conditions === true, 'no conditions: same count as before', r);
r = await count(UA, only(G('and', P('city', 'Mumbai'))));
ok(r.devices === 2 && r.anonymous === 0 && r.excluded === 1, 'one condition: only customers who match, the opted-out one still removed later', r);
r = await count(UA, only(G('or', P('city', 'Pune'), G('and', P('city', 'Mumbai'), G('or', P('first_name', 'Asha'), P('first_name', 'Nobody'))))));
ok(r.devices === 2 && r.excluded === 0, 'nested AND / OR groups', r);
ok((await count(UA, only(G('or', P('city', 'Mumbai', 'not_equals'), P('city', 'Mumbai'))))).anonymous === 0, 'anonymous browsers never match, not even "is not"');
ok((await count(UA, only(G('and', P('city', 'Mumbai')), { browsers: ['Safari'] }))).devices === 0, 'combines with other filters');
await db.query(`INSERT INTO engagement_log (tenant_id, environment, customer_id, channel, message_id, event) VALUES ('${A}','production','${C1}','email','e1','sent')`);
const both = only(G('or', P('city', 'Mumbai'), P('city', 'Pune')), { exclusions: [{ kind: 'received', channels: [], window: { kind: 'last', value: 1, unit: 'day' } }] });
r = await count(UA, both);
ok(r.devices === 2 && r.removed[0] === 1 && r.excluded === 1, 'works with exclusions', r);
const sent = await send(UA, K(1), both);
const got = (await db.query('SELECT subscriber_id s FROM web_push_outbox')).rows.map((x) => x.s);
ok(sent.queued === 1 && got.join() === sub(2), 'the send reaches exactly the counted device', [sent, got]);

let refused = 0;
const bad = [only(G('and')), only({}), only(null), only('all'), only(G('and', P("city' OR TRUE --", 'x'))), only(G('xor', P('city', 'Pune'))), only(G('and', { kind: 'property', property: 'city', operator: "= '' OR TRUE", value: 'x' }))];
for (const [i, f] of bad.entries()) if (await fails(count(UA, f)) && await fails(send(UA, K(50 + i), f))) refused += 1; else console.log('accepted:', JSON.stringify(f));
ok(refused === bad.length && (await db.query('SELECT count(*)::int n FROM web_push_outbox')).rows[0].n === 1, 'empty or bad conditions stop the send; nothing goes out', refused);
ok((await count(UA, only(G('and', P('city', "x' OR TRUE; --"))))).devices === 0, 'a hostile value is only a value');
ok(await fails(count(UB, only(G('and', P('city', 'Mumbai'))))) && await fails(send(UV, K(90), only(G('and', P('city', 'Mumbai'))))), 'permissions are unchanged');

console.log(failures ? `\n${failures} FAILED` : '\nAll passed');
process.exit(failures ? 1 : 0);
