// Chain through 178, then 179 (twice). Proves the duplicate review: right pairs found, decisions remembered,
// merging keeps other pairs, permissions and workspaces hold.
// Run: node supabase/tests/sql/179_identity_reviews.test.mjs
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
for (const f of files.filter((f) => num(f) < 179)) {
  try { await db.exec(strip(readFileSync(`supabase/sql/${f}`, 'utf8'))); }
  catch (e) { console.log(`(skipped ${f} on PGlite: ${e.message.split('\n')[0]})`); await db.exec('ROLLBACK').catch(() => {}); }
}
const sql = readFileSync('supabase/sql/179_identity_reviews.sql', 'utf8');
await db.exec(sql);
await db.exec(sql);
ok(true, '179 runs (twice)');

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

const id = (n) => `90000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const add = (n, o = {}, tenant = A) => { const k = Object.keys(o); return db.query(`INSERT INTO customers (id, tenant_id, environment${k.map((x) => ', ' + x).join('')}) VALUES ($1,$2,'production'${k.map((_, i) => ', $' + (i + 3)).join('')})`, [id(n), tenant, ...Object.values(o)]); };
await add(1, { mobile: '+91 98000 00001', first_name: 'Asha', email: 'asha@x', created_at: '2024-01-01' });
await add(2, { mobile: '9800000001', first_name: 'A', email: 'asha2@x', created_at: '2025-01-01' });
await add(3, { mobile: '919800000001', created_at: '2026-01-01' });
await add(4, { first_name: 'Ravi', last_name: 'Shah', dob: '1990-01-01' });
await add(5, { first_name: 'ravi ', last_name: 'SHAH', dob: '1990-01-01' });
await add(6, { first_name: 'Ravi', last_name: 'Shah' });
await add(7, { mobile: '0000000000' }); await add(8, { mobile: '0000000000' });
await add(9, { mobile: '9800000001' }, B);
for (let i = 100; i < 160; i++) await add(i, { mobile: '9811111234' });
for (let i = 200; i < 210; i++) await add(i, { mobile: '9822222234' });

const call = (uid, fn, ...a) => as(uid, `SELECT ${fn}($1,'production'${a.map((_, i) => ', $' + (i + 2)).join('')}) AS r`, [A, ...a]).then((x) => x.rows[0].r);
const list = (status = 'open', lim = 50, off = 0, uid = UA) => call(uid, 'identity_review_list', status, lim, off);
const has = (l, x, y) => l.rows.find((r) => [r.a.id, r.b.id].sort().join() === [id(x), id(y)].sort().join());

ok((await list()).total === 0, 'nothing to review before the scan');
let r = await call(UA, 'identity_scan');
ok(r.added === 3 + 1 + 9 && r.skipped_groups === 1, 'scan: pairs found, a number shared by 60 people is left out', r);
let l = await list();
ok(has(l, 1, 2) && has(l, 1, 3) && has(l, 2, 3) && has(l, 1, 2).reason === 'same_mobile', 'same mobile, with or without the country code');
ok(has(l, 4, 5)?.reason === 'same_name_dob' && !has(l, 4, 6), 'same name needs the same date of birth too');
ok(!has(l, 7, 8) && !l.rows.some((x) => [x.a.id, x.b.id].includes(id(9))), 'placeholder numbers and other workspaces are left out');
ok((await call(UA, 'identity_scan')).added === 0, 'a second scan adds nothing');
ok((await list('open', 5, 0)).rows.length === 5 && new Set([...(await list('open', 7, 0)).rows, ...(await list('open', 7, 7)).rows].map((x) => x.id)).size === 13, 'pages');

await db.query("INSERT INTO web_push_subscribers (tenant_id, environment, customer_id, fcm_token) VALUES ($1,'production',$2,'tk1')", [A, id(1)]);
await db.query("INSERT INTO exclusions (tenant_id, environment, customer_id, channel, reason) VALUES ($1,'production',$2,'email','opted out')", [A, id(1)]);
const p = has(await list(), 1, 2); const asha = [p.a, p.b].find((x) => x.id === id(1));
ok(asha.devices === 1 && asha.opt_outs === 1 && asha.events === 0 && asha.email === 'asha@x' && !('tenant_id' in asha), 'both profiles with what is behind them', asha);

const decide = (uid, rid, s) => call(uid, 'identity_review_decide', rid, s);
await decide(UA, has(l, 4, 5).id, 'not_same');
ok(!has(await list(), 4, 5) && has(await list('not_same'), 4, 5) && (await call(UA, 'identity_scan')).added === 0 && !has(await list(), 4, 5), '"not the same person" is remembered by the next scan');
await decide(UA, has(l, 4, 5).id, 'open');
ok(has(await list(), 4, 5), 'and can be put back');

// 1, 2, 3 are pairs of each other. 2-3 was refused; merge 3 into 1: the pair 1-2 stays, nothing is lost.
await decide(UA, has(l, 2, 3).id, 'not_same');
await as(UA, "SELECT customer_merge($1,'production',$2,$3::uuid[])", [A, id(1), [id(3)]]);
l = await list();
ok(has(l, 1, 2) && !l.rows.some((x) => !x.a || !x.b), 'after a merge the other pairs stay, none is broken');
// a pair must also survive when the kept profile sorts after the other one
await add(301, { mobile: '9833333301' }); await add(302, { mobile: '9833333301', first_name: 'X', last_name: 'Y', dob: '1980-01-01' }); await add(300, { first_name: 'X', last_name: 'Y', dob: '1980-01-01' }); await add(303, { mobile: '9833333301' });
await call(UA, 'identity_scan');
await as(UA, "SELECT customer_merge($1,'production',$2,$3::uuid[])", [A, id(303), [id(302)]]);
ok(has(await list('open', 50), 300, 303), "the removed profile's other pair now points at the kept one");
r = await list('merged');
ok(r.total === 2 && r.rows[0].kept.id === id(303) && r.rows[0].removed.first_name === 'X' && !('merged_profile' in r.rows[0]), 'past merges are listed', r.rows[0]);

ok(await fails(call(UV, 'identity_scan')) && await fails(list('open', 5, 0, UV)) && await fails(list('open', 5, 0, UB)) && await fails(decide(UB, l.rows[0].id, 'not_same')), 'no permission, or another workspace: refused');
await db.exec(`INSERT INTO role_permissions (role_id, permission_id) SELECT 'aaaaaaaa-0000-0000-0000-0000000000a2', id FROM permissions WHERE slug = 'customers.read'`);
ok((await list('open', 5, 0, UV)).rows.length === 5 && await fails(call(UV, 'identity_scan')) && await fails(decide(UV, l.rows[0].id, 'not_same')), 'someone who may only view customers can look, not decide');
ok(await fails(as(UB, "SELECT identity_review_decide($1,'production',$2,'not_same')", [B, l.rows[0].id])), "another workspace cannot decide on this workspace's pair");
ok(await fails(decide(UA, l.rows[0].id, 'merged')) && await fails(list('everything')) && await fails(as(UA, 'SELECT identity__profile($1)', [id(1)])), 'unknown values and internal functions are refused');

console.log(failures ? `\n${failures} FAILED` : '\nAll passed');
process.exit(failures ? 1 : 0);
