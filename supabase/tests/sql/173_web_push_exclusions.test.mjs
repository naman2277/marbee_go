// Chain through 172, then 173 (twice). Proves Web Push exclusions remove the same devices from the count and
// from the send, for known customers and anonymous browsers, and that sending without them is unchanged.
// Run: node supabase/tests/sql/173_web_push_exclusions.test.mjs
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
for (const f of files.filter((f) => num(f) < 173)) {
  try { await db.exec(strip(readFileSync(`supabase/sql/${f}`, 'utf8'))); }
  catch (e) { console.log(`(skipped ${f} on PGlite: ${e.message.split('\n')[0]})`); await db.exec('ROLLBACK').catch(() => {}); }
}
const sql = readFileSync('supabase/sql/173_web_push_exclusions.sql', 'utf8');
await db.exec(sql);
await db.exec(sql);
ok(true, '173 runs (twice)');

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


const log = (o) => db.query(`INSERT INTO engagement_log (tenant_id, environment, customer_id, channel, message_id, event, metadata, "timestamp")
  VALUES ($1,'production',$2,$3,$4,$5,$6::jsonb, now() - $7::interval)`, [o.tenant ?? A, o.customer ?? null, o.channel ?? 'web_push', o.msg, o.event ?? 'delivered', JSON.stringify(o.sub ? { subscriber_id: o.sub } : {}), o.ago]);
await log({ customer: C1, channel: 'email', msg: 'e1', event: 'sent', ago: '2 days' });
await log({ customer: C2, sub: sub(2), msg: 'p2', ago: '20 days' });
await log({ msg: 'p2', event: 'clicked', customer: C2, ago: '19 days' });
await log({ sub: sub(3), msg: 'p3', ago: '3 hours' });
await log({ sub: sub(4), msg: 'p4', ago: '10 days' });
await log({ msg: 'p4', event: 'clicked', ago: '9 days' });
await log({ sub: sub(3), msg: 'p5', event: 'failed', ago: '1 hour' });
await db.query(`INSERT INTO engagement_hits (tenant_id, environment, channel, message_id, event, occurred_at) VALUES ('${A}','production','web_push','p4','clicked', now() - interval '1 hour')`);
await log({ customer: CX, sub: sub(6), msg: 'p6', ago: '1 hour' });
const last = (value, unit) => ({ kind: 'last', value, unit });
const ex = (kind, channels, window) => ({ exclusions: [{ kind, channels, window }] });

let r = await count(UA, {});
ok(r.devices === 5 && r.excluded === 1 && r.removed.length === 0 && r.customers === 3, 'no exclusions: same count as before', r);
await db.exec(`UPDATE web_push_subscribers SET site_id = 'site-a' WHERE id = '${sub(3)}'`);
for (const [f, n] of [[{ browsers: ['Chrome'] }, 3], [{ os: ['Windows'] }, 3], [{ devices: ['mobile'] }, 1], [{ sites: ['site-a'] }, 1], [{ browsers: ['Chrome'], os: ['Windows'], devices: ['desktop'] }, 2]]) {
  const plain = await count(UA, f).catch((e) => ({ error: e.message })), withEx = await count(UA, { ...f, ...ex('opted_out', ['email']) }).catch((e) => ({ error: e.message }));
  ok(plain.devices === n && withEx.devices === n, `filter ${JSON.stringify(f)} works, alone and with an exclusion`, [plain, withEx]);
}
r = await count(UA, ex('received', [], last(24, 'hour')));
ok(r.removed[0] === 1 && r.devices === 4 && r.excluded === 1, 'received in the last 24 hours removes the anonymous browser; the opted-out customer counts as opted out', r);
r = await count(UA, ex('received', [], last(1, 'month')));
ok(r.removed[0] === 4 && r.devices === 1 && r.excluded === 1, 'received on any channel in the last month (email included)', r);
ok((await count(UA, ex('received', ['email'], last(1, 'week')))).removed[0] === 1, 'received by email only');
ok((await count(UA, ex('received', ['web_push'], last(1, 'month')))).removed[0] === 3, 'received by web push only');
ok((await count(UA, ex('clicked', [], last(1, 'month')))).removed[0] === 2, 'clicked: a customer and an anonymous browser');
ok((await count(UA, ex('clicked', ['web_push'], last(2, 'day')))).removed[0] === 1, 'a repeat click counts');
ok((await count(UA, ex('clicked', ['email'], { kind: 'all_time' }))).removed[0] === 0, 'no clicks on another channel');
await db.exec(`INSERT INTO exclusions (tenant_id, environment, customer_id, channel, reason) VALUES ('${A}','production','${C2}','sms','stop')`);
ok((await count(UA, ex('opted_out', ['sms']))).removed[0] === 1 && (await count(UA, ex('opted_out', ['email']))).removed[0] === 0, 'opted out of another channel');
r = await count(UA, { exclusions: [{ kind: 'received', channels: ['email'], window: last(1, 'week') }, { kind: 'received', channels: [], window: last(1, 'month') }] });
ok(r.removed.join() === '1,3' && r.devices === 1, 'each device is counted once, in order', r);
ok((await count(UA, { ...ex('received', ['web_push'], last(1, 'month')), linked: 'anonymous' })).removed[0] === 2 && (await count(UA, ex('received', [], last(1, 'month')), [C1])).removed[0] === 1, 'works with filters and with an audience');

for (const [i, f] of [ex('received', [], last(24, 'hour')), ex('clicked', [], last(1, 'month')), {}].entries()) {
  const c = await count(UA, f), sent = await send(UA, K(i + 1), f);
  ok(sent.queued === c.devices - c.excluded && sent.excluded === c.excluded, `the send reaches exactly what was counted (${sent.queued})`, [c, sent]);
}
const got = (await db.query("SELECT o.subscriber_id s FROM web_push_outbox o JOIN web_push_broadcasts b ON o.delivery_id = b.id::text WHERE b.client_key = $1 ORDER BY 1", [K(1)])).rows.map((x) => x.s);
ok(got.join() === [sub(1), sub(2), sub(4)].join(), 'an excluded browser gets nothing', got);

const n = (await db.query('SELECT count(*)::int n FROM web_push_outbox')).rows[0].n;
const bad = [ex("x' OR TRUE --", [], last(1, 'day')), ex('received', ["x'"], last(1, 'day')), ex('received', [], { kind: 'last', value: 1, unit: "day'; DROP TABLE customers" }), { exclusions: 'all' }, { exclusions: Array(11).fill({ kind: 'opted_out' }) }];
let refused = 0;
for (const [i, f] of bad.entries()) if (await fails(count(UA, f)) && await fails(send(UA, K(50 + i), f))) refused += 1;
ok(refused === bad.length && (await db.query('SELECT count(*)::int n FROM web_push_outbox')).rows[0].n === n, 'a bad exclusion stops the send; nothing goes out', refused);
ok(await fails(count(UB, {})) && await fails(send(UV, K(60))) && await fails(as(UA, `SELECT web_push_fill_broadcast_targets($1,'production','{}'::jsonb,NULL)`, [A])), 'permissions are unchanged');

console.log(failures ? `\n${failures} FAILED` : '\nAll passed');
process.exit(failures ? 1 : 0);
