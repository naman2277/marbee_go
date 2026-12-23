// Chain through 175, then 176 (twice). Proves audiences on the Web Push Subscriber schema: right numbers, the count and
// the send reach the same devices, customer fields work for known devices only; and everything of 174 still holds.
// Run: node supabase/tests/sql/176_push_audiences.test.mjs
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
for (const f of files.filter((f) => num(f) < 176)) {
  try { await db.exec(strip(readFileSync(`supabase/sql/${f}`, 'utf8'))); }
  catch (e) { console.log(`(skipped ${f} on PGlite: ${e.message.split('\n')[0]})`); await db.exec('ROLLBACK').catch(() => {}); }
}
const sql = readFileSync('supabase/sql/176_push_audiences.sql', 'utf8');
await db.exec(sql);
await db.exec(sql);
ok(true, '176 runs (twice)');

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


// ---- audiences on the subscriber schema
const cond = (field, operator, value, join = 'and') => ({ type: 'condition', join, left: { kind: 'field', field }, operator, right: typeof value === 'object' ? value : { kind: 'literal', value: value ?? '' } });
const grp = (logic, join, ...children) => ({ type: 'group', logic, join, children });
let n = 0;
const audience = async (filter, slug = 'web_push_subscriber', tenant = A) => {
  n += 1;
  return (await db.query("INSERT INTO audiences (tenant_id, environment, name, slug, schema_slug, creation_mode, filter_json, status) VALUES ($1,'production',$2,$2,$3,'diy',$4::jsonb,'active') RETURNING id", [tenant, `aud${n}`, slug, JSON.stringify(filter)])).rows[0].id;
};
const stats = (uid, id = null, tenant = A) => as(uid, "SELECT push_audience_stats($1,'production',$2) AS r", [tenant, id]).then((x) => x.rows[0].r);
const today = { kind: 'func', name: 'ToDate', args: [{ kind: 'func', name: 'GetDate', args: [] }] };
const all = await audience(grp('and', null, cond('fcm_token', 'is_not_empty')));
r = (await stats(UA, all))[0];
ok(r.devices === 6 && r.active === 5 && r.customers === 3, 'every registered device, how many can receive, and the customers behind them', r);
r = await count(UA, { audience_id: all });
ok(r.devices === 5 && r.anonymous === 2 && r.push_schema === true, 'a campaign reaches its active devices, known and anonymous', r);
const newToday = await audience(grp('and', null, cond('created_at', 'gte', today)));
ok((await count(UA, { audience_id: newToday })).devices === 2, '"created today" with GetDate() works on the server');
const mixed = await audience(grp('and', null, cond('browser', 'equals', 'Safari'), cond('os', 'equals', 'Android', 'or'), grp('or', 'and', cond('device', 'equals', 'mobile'), cond('device', 'equals', 'tv'))));
ok((await count(UA, { audience_id: mixed })).devices === 1, 'top level joins left to right, groups inside: same as the audience engine');
ok((await count(UA, { audience_id: await audience(grp('and', null, cond('customer_email', 'contains', 'c1'))) })).devices === 1, 'the linked customer can be used in a rule');
ok((await count(UA, { audience_id: all, conditions: G('or', P('push.browser', 'Firefox'), G('and', P('push.os', 'Windows'), P('city', 'Mumbai'))) })).devices === 3, 'audience + conditions: subscriber and customer fields in nested groups');
ok((await count(UA, only(G('and', P('push.browser', 'Chrome', 'not_equals'))))).devices === 2 && (await count(UA, only(G('and', P('city', 'Pune', 'not_equals'))))).anonymous === 0, 'anonymous devices match on device fields, never on customer fields');
await db.exec("DELETE FROM web_push_outbox");
await send(UA, K(200), { audience_id: mixed });
ok((await db.query('SELECT subscriber_id s FROM web_push_outbox')).rows.map((x) => x.s).join() === sub(3), 'the send reaches exactly that audience');
const cust = await audience(grp('and', null, cond('city', 'equals', 'Mumbai')), 'customer');
const other = await audience(grp('and', null, cond('fcm_token', 'is_not_empty')), 'web_push_subscriber', B);
const broken = await audience(grp('and', null, cond("os' OR 1=1 --", 'equals', 'x')));
const two = await audience(grp('and', null, cond('os', 'equals', { kind: 'field', field: 'browser' })));
let bad2 = 0;
for (const id of [cust, other, broken, two, 'nope', K(1)]) if (await fails(count(UA, { audience_id: id })) && await fails(send(UA, K(300 + bad2), { audience_id: id }))) bad2 += 1; else console.log('accepted', id);
ok(bad2 === 6, 'customer audiences, other workspaces, broken rules and unknown ids stop the send');
r = await stats(UA);
ok(r.length === 6 && !r.some((x) => [cust, other].includes(x.id)) && r.filter((x) => x.error).length === 2, 'the list has only audiences on this schema; a broken one says why', r);
ok(await fails(stats(UB)) && (await stats(UB, null, B)).length === 1, 'numbers are per workspace');
const preview = (root) => as(UA, "SELECT audience_preview($1,'production',$2::jsonb) AS r", [A, JSON.stringify({ version: 1, schemaSlug: 'customer', root })]).then((x) => x.rows[0].r);
r = await preview(G('and', P('push.browser', 'Chrome')));
ok((await preview(G('and', P('city', 'Pune')))).ok === true && r.ok === false && r.error.code === 'AUD_UNKNOWN_FIELD', 'subscriber fields stay out of customer audiences', r);
const search = async (q) => { await db.query('UPDATE audiences SET quick_search = $2 WHERE id = $1', [all, q]); return (await count(UA, { audience_id: all })).devices; };
ok(await search('safari') === 1 && await search('c1@x') === 1 && await search('%') === 0 && await search("x' OR 1=1 --") === 0 && await search('') === 5, 'the search box: device or customer text, special characters are only text');
ok((await stats(UA, broken))[0].error.startsWith('Unknown subscriber field'), 'errors are readable');
await db.query("UPDATE customers SET first_name = 'Asha' WHERE id = $1", [C1]);
await db.query("UPDATE web_push_subscribers SET ecid = 'mb_browser_0003' WHERE id = $1", [sub(3)]);
await db.query("SELECT identity_link($1,'production',$2::jsonb,'mb_browser_0003')", [A, JSON.stringify({ customer_id: C1 })]);
ok((await count(UA, only(G('and', P('first_name', 'Asha'))))).devices === 2, 'after a login, the same person is reached on the newly linked device too');

console.log(failures ? `\n${failures} FAILED` : '\nAll passed');
process.exit(failures ? 1 : 0);
