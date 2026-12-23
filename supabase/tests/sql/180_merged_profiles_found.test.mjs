// Chain through 179, then 180 (twice). Everything 175 proves still holds, and a merged profile's old id, email and
// mobile find the kept profile; a re-created profile goes to review.
// Run: node supabase/tests/sql/180_merged_profiles_found.test.mjs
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
for (const f of files.filter((f) => num(f) < 180)) {
  try { await db.exec(strip(readFileSync(`supabase/sql/${f}`, 'utf8'))); }
  catch (e) { console.log(`(skipped ${f} on PGlite: ${e.message.split('\n')[0]})`); await db.exec('ROLLBACK').catch(() => {}); }
}
const sql = readFileSync('supabase/sql/180_merged_profiles_found.sql', 'utf8');
await db.exec(sql);
await db.exec(sql);
ok(true, '180 runs (twice)');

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

const AN = (n) => `mb_browser_${String(n).padStart(4, '0')}`;
const link = (ref, anon = null, tenant = A) => db.query('SELECT identity_link($1,$2,$3::jsonb,$4) AS r', [tenant, 'production', JSON.stringify(ref), anon]).then((x) => x.rows[0].r);
const one = async (q, p) => Object.values((await db.query(q, p)).rows[0] ?? {})[0];
const ev = (tenant, anon, source = 'sdk', cust = null) => db.query("INSERT INTO events (tenant_id, environment, event_type, anonymous_id, source, customer_id) VALUES ($1,'production','page_view',$2,$3,$4) RETURNING customer_id", [tenant, anon, source, cust]).then((x) => x.rows[0].customer_id);

// before the login: an anonymous browser with a push device, events and a visit
await db.exec(`UPDATE web_push_subscribers SET ecid = '${AN(3)}' WHERE id = '${sub(3)}'; UPDATE web_push_subscribers SET ecid = '${AN(3)}' WHERE id = '${sub(7)}'`);
await ev(A, AN(3)); await ev(A, AN(3)); await ev(B, AN(3)); await ev(A, AN(4));
await db.query("INSERT INTO web_analytics_sessions (tenant_id, environment, site_id, session_id, anonymous_id) VALUES ($1,'production','s','s1',$2)", [A, AN(3)]);

let r = await link({ email: ' C1@X ', external_id: 'CRM-1' }, AN(3));
ok(r.ok && r.customer_id === C1 && r.matched_by === 'email' && r.stitched.devices === 1 && r.stitched.events === 2, 'login by email links the browser and stitches its device and events', r);
ok(await one('SELECT customer_id FROM web_push_subscribers WHERE id = $1', [sub(3)]) === C1 && await one('SELECT customer_id FROM web_analytics_sessions') === C1, 'the push token and website visit now belong to the customer');
ok(await one('SELECT count(*)::int FROM events WHERE customer_id IS NULL') === 2, 'another browser and another workspace are untouched');
ok(await one('SELECT customer_id FROM web_push_subscribers WHERE id = $1', [sub(7)]) === null, 'same browser id in another workspace stays anonymous');
ok(await ev(A, AN(3)) === C1, 'what the browser does next lands on the customer');
await db.query("INSERT INTO web_push_subscribers (tenant_id, environment, fcm_token, ecid) VALUES ($1,'production','t9',$2)", [A, AN(3)]);
ok(await one("SELECT customer_id FROM web_push_subscribers WHERE fcm_token = 't9'") === C1, 'a push subscription made after the login is linked at once');
ok((await count(UA, { linked: 'linked' })).linked === 5, 'campaign counts see the newly known devices');
r = await link({ external_id: 'CRM-1' }, AN(10));
ok(r.ok && r.customer_id === C1 && r.matched_by === 'external_id', "your own customer id is remembered: a second browser links by it alone", r);
r = await link({ email: 'c1@x' }, AN(3));
ok(r.ok && r.stitched.devices === 0 && await one('SELECT count(*)::int FROM customer_identities WHERE anonymous_id = $1', [AN(3)]) === 1, 'repeating a login changes nothing');

// shared browser
r = await link({ customer_id: C2 }, AN(3));
ok(r.ok && r.moved_from_other && await one('SELECT customer_id FROM web_push_subscribers WHERE id = $1', [sub(3)]) === C2 && await one('SELECT count(*)::int FROM events WHERE customer_id = $1', [C1]) === 3, 'shared browser: the device follows the last login, old activity stays with who did it', r);

// safety
ok(await ev(A, AN(20), 'sdk', C1) === null, 'a customer id sent with the public website key is ignored');
ok(await ev(A, AN(20), 'api', C1) === C1, 'a customer id from the secret API key is kept');
ok(!(await link({ email: 'nobody@x' }, AN(21))).ok && await one('SELECT count(*)::int FROM customer_identities WHERE anonymous_id = $1', [AN(21)]) === 0, 'unknown person: no link, no invented profile');
ok(!(await link({ customer_id: C1 }, AN(22), B)).ok && !(await link({ email: 'c1@x' }, AN(22), B)).ok, "another workspace cannot link to this workspace's customer");
ok(!(await link({ customer_id: 'c9c9c9c9-0000-0000-0000-0000000000c9', email: 'c1@x' }, AN(23))).ok, 'a wrong customer id is not replaced by a guess');
ok(await fails(link({ email: 'c1@x' }, "x' OR 1=1 --")) && await fails(link(null, AN(24))), 'bad input is refused');
ok(await fails(as(UA, "SELECT identity_link($1,'production','{\"email\":\"c1@x\"}'::jsonb,'mb_attack_01')", [A])), 'signed-in users cannot call the link function directly');

// unclear matches go to a person
const C3 = 'c3c3c3c3-0000-0000-0000-0000000000c3', C4 = 'c4c4c4c4-0000-0000-0000-0000000000c4';
await db.exec(`INSERT INTO customers (id, tenant_id, environment, email, mobile, city, created_at) VALUES ('${C3}','${A}','production','c3@x','+919800000001', 'Pune', '2020-01-01'), ('${C4}','${A}','production','c4@x','+919800000001', NULL, now())`);
r = await link({ mobile: '+91 98000 00001' }, AN(30));
ok(!r.ok && r.reason === 'ambiguous' && await one("SELECT count(*)::int FROM identity_reviews WHERE reason = 'same_mobile'") === 1, 'two customers share the number: not linked, sent for review', r);
r = await link({ email: 'c4@x', external_id: 'CRM-1' }, AN(31));
ok(r.ok && r.customer_id === C1 && await one("SELECT count(*)::int FROM identity_reviews WHERE reason = 'same_email'") === 1, 'conflicting ids: the stronger one decides, the clash is sent for review', r);

// merge
await db.exec(`
  INSERT INTO exclusions (tenant_id, environment, customer_id, channel, reason) VALUES ('${A}','production','${C3}','email','opted out');
  UPDATE customers SET consent_email = TRUE, last_name = 'Rao' WHERE id = '${C3}';
  INSERT INTO web_push_subscribers (tenant_id, environment, customer_id, fcm_token) VALUES ('${A}','production','${C3}','t30');
  INSERT INTO customer_activity_daily VALUES ('${A}','production','${C3}','purchase','2026-01-01',2,100), ('${A}','production','${C4}','purchase','2026-01-01',1,50);
  INSERT INTO customer_metrics (tenant_id, environment, customer_id) VALUES ('${A}','production','${C3}'), ('${A}','production','${C4}');`);
await ev(A, 'mb_other_0001', 'api', C3);
const merge = (uid, master, dups, tenant = A) => as(uid, "SELECT customer_merge($1,'production',$2,$3::uuid[]) AS r", [tenant, master, dups]).then((x) => x.rows[0].r);
ok(await fails(merge(UV, C4, [C3])) && await fails(merge(UB, C4, [C3])) && await fails(merge(UB, C4, [C3], B)), 'merging needs the permission, in that workspace');
ok((await merge(UA, C4, [C3, C4])).merged === 1 && await one('SELECT count(*)::int FROM customers WHERE id = $1', [C3]) === 0, 'duplicates become one profile');
ok(await one('SELECT count(*)::int FROM exclusions WHERE customer_id = $1', [C4]) === 1, 'the opt-out is kept');
const kept = (await db.query('SELECT * FROM customers WHERE id = $1', [C4])).rows[0];
ok(kept.last_name === 'Rao' && kept.city === 'Pune' && kept.email === 'c4@x' && kept.consent_email === false && new Date(kept.created_at).getFullYear() === 2020, 'blanks are filled, own values stay, consent is not switched on', kept);
ok(await one('SELECT count(*)::int FROM web_push_subscribers WHERE customer_id = $1', [C4]) === 1 && await one('SELECT count(*)::int FROM events WHERE customer_id = $1', [C4]) === 1, 'devices and events moved');
ok(await one('SELECT cnt FROM customer_activity_daily WHERE customer_id = $1', [C4]) === 3, 'same-day activity is added up');
ok(await one("SELECT merged_profile->>'email' FROM customer_merges WHERE merged_id = $1", [C3]) === 'c3@x', 'a copy of the removed profile is kept');
ok(await one('SELECT count(*)::int FROM identity_reviews WHERE customer_a = $1 OR customer_b = $1', [C3]) === 0, 'the review is closed');

const prog = 'f0000000-0000-0000-0000-000000000001';
await db.query("INSERT INTO loyalty_programs (id, tenant_id, environment, name, slug) VALUES ($1,$2,'production','P','p')", [prog, A]);
for (const c of [C1, C2]) await db.query("INSERT INTO loyalty_members (tenant_id, environment, program_id, customer_id) VALUES ($1,'production',$2,$3)", [A, prog, c]);
ok(await fails(merge(UA, C1, [C2])) && await one('SELECT count(*)::int FROM customers WHERE id = $1', [C2]) === 1 && await one('SELECT count(*)::int FROM loyalty_members') === 2, 'two loyalty balances are never thrown away: the merge stops, nothing changes');

// ---- 180: C3 (c3@x, +919800000001) was merged into C4 (c4@x) above
r = await link({ email: 'C3@x' }, AN(40));
ok(r.ok && r.customer_id === C4 && r.matched_by === 'email', "a login with the removed profile's email finds the kept one", r);
r = await link({ customer_id: C3 }, AN(41));
ok(r.ok && r.customer_id === C4, "the removed profile's Marbee id too", r);
await db.query("UPDATE customers SET mobile = NULL WHERE id = $1", [C4]);
r = await link({ mobile: '91 98000 00001' }, AN(42));
ok(r.ok && r.customer_id === C4 && r.matched_by === 'mobile', 'and its mobile', r);
ok(!(await link({ email: 'c3@x' }, AN(43), B)).ok && !(await link({ customer_id: C3 }, AN(43), B)).ok, 'not from another workspace');

const C5 = 'c5c5c5c5-0000-0000-0000-0000000000c5', C6 = 'c6c6c6c6-0000-0000-0000-0000000000c6', C7 = 'c7c7c7c7-0000-0000-0000-0000000000c7';
await db.query("INSERT INTO customers (id, tenant_id, environment, email) VALUES ($1,$2,'production','c5@x')", [C5, A]);
await merge(UA, C5, [C4]);
r = await link({ email: 'c3@x' }, AN(44));
ok(r.ok && r.customer_id === C5 && (await link({ email: 'c4@x' }, AN(45))).customer_id === C5, 'merged again later: the chain is followed to the end', r);

const reviews = async (x) => (await db.query('SELECT customer_a, customer_b, reason FROM identity_reviews WHERE customer_a = $1 OR customer_b = $1', [x])).rows;
await db.exec(`INSERT INTO customers (id, tenant_id, environment, email) VALUES ('${C6}','${A}','production','c3@x'), ('c8c8c8c8-0000-0000-0000-0000000000c8','${A}','production','new@x'), ('c8c8c8c8-0000-0000-0000-0000000000c9','${B}','production','c3@x')`);
let rv = await reviews(C6);
ok(rv.length === 1 && [rv[0].customer_a, rv[0].customer_b].includes(C5) && rv[0].reason === 'merged_email', 'an import that brings the old email back is sent for review', rv);
ok((await reviews('c8c8c8c8-0000-0000-0000-0000000000c8')).length === 0 && (await reviews('c8c8c8c8-0000-0000-0000-0000000000c9')).length === 0, 'other new customers and other workspaces are not');
ok((await link({ email: 'c3@x' }, AN(46))).customer_id === C6, 'whoever has the email today wins over a merged profile');
await db.query("INSERT INTO customers (id, tenant_id, environment, email) VALUES ($1,$2,'production','c3@x') ON CONFLICT (tenant_id, environment, email) DO UPDATE SET city = 'Goa'", [C7, A]);
ok((await reviews(C6)).length === 1 && await one('SELECT city FROM customers WHERE id = $1', [C6]) === 'Goa', 'an API upsert still works and adds no second pair');
await merge(UA, C5, [C6]);
const left = await reviews(C5);
ok((await link({ email: 'c3@x' }, AN(47))).customer_id === C5, 'merged once more: the login finds the kept profile again');
ok(left.length === 1 && [left[0].customer_a, left[0].customer_b].includes(C1) && left[0].reason === 'same_email', 'that pair is closed; the older open pair with another customer stays', left);

await db.query('DELETE FROM customers WHERE id = $1', [C5]);
ok(!(await link({ email: 'c3@x' }, AN(48))).ok, 'kept profile deleted: nobody is found, nothing is invented');
const t0 = Date.now();
await db.query("INSERT INTO customers (tenant_id, environment, email, mobile) SELECT $1,'production','bulk'||i||'@x', '97'||lpad(i::text,8,'0') FROM generate_series(1,20000) i", [A]);
ok(Date.now() - t0 < 15000, `an import of 20,000 customers works (${Date.now() - t0} ms)`);
ok(await fails(as(UA, "SELECT identity__merged_into($1,'production','email',ARRAY['c3@x'])", [A])), 'the lookup is not open to signed-in users');

console.log(failures ? `\n${failures} FAILED` : '\nAll passed');
process.exit(failures ? 1 : 0);
