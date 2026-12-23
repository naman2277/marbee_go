// Chain through 176, then 177 (twice). Proves the members table of a push audience: same devices as the audience count,
// customer columns joined, search / filters / sort / paging, no other workspace, no whole token.
// Run: node supabase/tests/sql/177_push_audience_members.test.mjs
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
for (const f of files.filter((f) => num(f) < 177)) {
  try { await db.exec(strip(readFileSync(`supabase/sql/${f}`, 'utf8'))); }
  catch (e) { console.log(`(skipped ${f} on PGlite: ${e.message.split('\n')[0]})`); await db.exec('ROLLBACK').catch(() => {}); }
}
const sql = readFileSync('supabase/sql/177_push_audience_members.sql', 'utf8');
await db.exec(sql);
await db.exec(sql);
ok(true, '177 runs (twice)');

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

await db.exec(`UPDATE customers SET city = 'Mumbai', first_name = 'Asha', last_name = 'Rao' WHERE id = '${C1}'; UPDATE customers SET city = 'Pune', first_name = 'Ravi' WHERE id = '${C2}';
  UPDATE web_push_subscribers SET fcm_token = 'secret-token-abcdefgh12345678' WHERE id = '${sub(1)}';
  INSERT INTO customer_metrics (tenant_id, environment, customer_id, orders, revenue) VALUES ('${A}','production','${C1}',3,4500) ON CONFLICT (tenant_id, environment, customer_id) DO UPDATE SET orders = 3, revenue = 4500;`);
const aud = async (filter, tenant = A, slug = 'web_push_subscriber') => (await db.query(
  "INSERT INTO audiences (tenant_id, environment, name, slug, schema_slug, creation_mode, filter_json, status) VALUES ($1,'production','T',gen_random_uuid()::text,$2,'diy',$3::jsonb,'active') RETURNING id", [tenant, slug, JSON.stringify(filter)])).rows[0].id;
const cond = (field, operator, value) => ({ id: 'n', type: 'condition', left: { kind: 'field', field }, operator, right: { kind: 'literal', value } });
const root = (...children) => ({ id: 'r', type: 'group', logic: 'and', children });
const all = await aud(root()), chrome = await aud(root(cond('browser', 'equals', 'Chrome')));
const page = (id, { q = '', f = [], sort = 'push.created_at', dir = 'desc', limit = 50, offset = 0, uid = UA, tenant = A } = {}) =>
  as(uid, "SELECT push_audience_members($1,'production',$2,$3,$4::jsonb,$5,$6,$7,$8) AS r", [tenant, id, q, JSON.stringify(f), sort, dir, limit, offset]).then((x) => x.rows[0].r);
const total = async (...a) => (await page(all, { f: a })).total;

let r = await page(all);
ok(r.total === 6 && r.rows.length === 6 && !r.rows.some((x) => x.id === sub(7)), 'every device of this workspace, none of another', r.total);
const one = r.rows.find((x) => x.id === sub(1)), anon = r.rows.find((x) => x.id === sub(3));
ok(one.first_name === 'Asha' && one.city === 'Mumbai' && one.customer_id === C1 && one['push.browser'] === 'Chrome' && one.metrics.orders === 3 && one['push.known'] === true, 'a known device carries its customer and purchases', one);
ok(anon.customer_id === null && anon.email === null && anon.metrics === null && anon['push.known'] === false && anon['push.can_receive'] === true, 'an anonymous device has no customer', anon);
ok(!JSON.stringify(r).includes('secret-token') && one['push.token_end'] === '…12345678', 'the push token is never returned whole');
const stat = (await as(UA, "SELECT push_audience_stats($1,'production',$2) AS r", [A, chrome])).rows[0].r[0];
r = await page(chrome);
ok(r.total === stat.devices && r.total === 4 && r.rows.every((x) => x['push.browser'] === 'Chrome'), 'same devices as the audience count', [r.total, stat]);

const ids = [];
for (let o = 0; o < 6; o += 2) ids.push(...(await page(all, { sort: 'push.browser', limit: 2, offset: o })).rows.map((x) => x.id));
ok(new Set(ids).size === 6, 'pages do not repeat or lose devices', ids);
ok((await page(all, { sort: 'name', dir: 'asc' })).rows.slice(0, 2).map((x) => x.first_name).join() === 'Asha,Ravi', 'sort by name, devices without one last');
ok((await page(all, { sort: 'push.created_at', dir: 'asc' })).rows[0].id === sub(1) && (await page(all, { sort: 'name', dir: 'desc' })).rows[0].first_name === 'Ravi', 'sort both ways');
const keys = (await db.query('SELECT key, dtype FROM push_audience__columns()')).rows;
for (const k of keys) await page(all, { sort: k.key, f: k.dtype === 'bool' ? [{ field: k.key, op: 'is_true' }] : [{ field: k.key, op: 'not_empty' }] });
ok(keys.length === 41, 'every column can be sorted and filtered', keys.length);

ok((await page(all, { q: 'asha RAO' })).total === 1 && (await page(all, { q: 'mobile' })).total === 1 && (await page(all, { q: '%' })).total === 0 && (await page(all, { q: "x' OR 1=1 --" })).total === 0, 'search: customer or device text, special characters are only text');
ok(await total({ field: 'city', op: 'contains', value: 'mum' }) === 1 && await total({ field: 'push.os', op: 'equals', value: 'windows' }) === 4, 'text filters');
ok(await total({ field: 'push.known', op: 'is_false' }) === 3 && await total({ field: 'push.can_receive', op: 'is_true' }) === 5, 'yes / no filters');
ok(await total({ field: 'email', op: 'is_empty' }) === 3 && await total({ field: 'email', op: 'not_empty' }) === 3, 'empty / not empty');
const day = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
ok(await total({ field: 'push.created_at', op: 'before', value: day(2) }) === 2 && await total({ field: 'push.created_at', op: 'after', value: day(2) }) === 5, 'date filters include the whole day');
ok(await total({ field: 'push.browser', op: 'equals', value: 'Chrome' }, { field: 'push.known', op: 'is_true' }) === 2, 'filters combine');

ok(await fails(page(all, { sort: 'c.email; DROP TABLE customers' })) && await fails(total({ field: 's.fcm_token', op: 'contains', value: 'a' })) && await fails(total({ field: 'city', op: 'gte', value: '1' })) && await fails(total({ field: 'push.created_at', op: 'after', value: "2026-01-01'" })), 'unknown columns and wrong values are refused');
ok(await fails(page(all, { uid: UV })) && await fails(page(all, { uid: UB })), 'no permission, or another workspace: refused');
const theirs = await aud(root(), B);
ok(await fails(page(theirs)) && await fails(page(await aud(root(), A, 'customers'))), "another workspace's audience and customer audiences are refused");
await db.exec('SET ROLE anon'); const an = await fails(db.query("SELECT push_audience_members($1,'production',$2)", [A, all])); await db.exec('RESET ROLE');
ok(an, 'signed-out callers are refused');

console.log(failures ? `\n${failures} FAILED` : '\nAll passed');
process.exit(failures ? 1 : 0);
