// Build the numbered chain on PGlite (dry-run stand-ins) through 146, then run 150 (twice). Proves the
// subscription engine (D-055): permissions (customers.read to see, customers.write to change), tenant
// isolation, server-only writes (no direct insert/update/delete of subscriptions or history), set-based
// subscribe incl. double opt-in / resubscribe / archived services, paste-list and audience subscribe,
// unsubscribe + confirm, reachability reasons, counts, paged members/history, and daily expiry.
// Run: node supabase/tests/sql/150_subscription_engine.test.mjs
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
for (const f of files.filter((f) => num(f) < 150)) {
  try { await db.exec(strip(readFileSync(`supabase/sql/${f}`, 'utf8'))); }
  catch (e) { console.log(`(skipped ${f} on PGlite: ${e.message.split('\n')[0]})`); }
}
const s150 = strip(readFileSync('supabase/sql/150_subscription_engine.sql', 'utf8'));
await db.exec(s150);
await db.exec(s150);
ok(true, '150 runs (twice)');

// ---------------------------------------------------------------- seed
const A = 'aaaaaaaa-0000-0000-0000-00000000000a', B = 'bbbbbbbb-0000-0000-0000-00000000000b';
const UA = 'a1a1a1a1-0000-0000-0000-0000000000a1', UB = 'b1b1b1b1-0000-0000-0000-0000000000b1';
const UR = 'c1c1c1c1-0000-0000-0000-0000000000c1', UN = 'd1d1d1d1-0000-0000-0000-0000000000d1';
const C = (n) => `cccccccc-0000-0000-0000-00000000000${n}`;
const BC = 'dddddddd-0000-0000-0000-000000000001';
const SA = 'eeeeeeee-0000-0000-0000-0000000000a1', SA2 = 'eeeeeeee-0000-0000-0000-0000000000a2';
const SARCH = 'eeeeeeee-0000-0000-0000-0000000000a3', SB = 'eeeeeeee-0000-0000-0000-0000000000b1';
const AUD = 'ffffffff-0000-0000-0000-0000000000a1', AUDB = 'ffffffff-0000-0000-0000-0000000000b1';
await db.exec(`
  INSERT INTO tenants (id, name, slug, status) VALUES ('${A}','A','tenant-a','active'), ('${B}','B','tenant-b','active');
  INSERT INTO auth.users (id, email) VALUES ('${UA}','a@test'), ('${UB}','b@test'), ('${UR}','r@test'), ('${UN}','n@test');
  INSERT INTO roles (id, tenant_id, name, slug) VALUES
    ('${A.slice(0, 35)}1','${A}','Admin','tenant_admin'), ('${B.slice(0, 35)}1','${B}','Admin','tenant_admin'),
    ('${A.slice(0, 35)}2','${A}','Reader','reader'), ('${A.slice(0, 35)}3','${A}','Nobody','nobody');
  INSERT INTO role_permissions (role_id, permission_id)
    SELECT '${A.slice(0, 35)}2', id FROM permissions WHERE slug = 'customers.read';
  INSERT INTO tenant_users (tenant_id, user_id, role_id, status) VALUES
    ('${A}','${UA}','${A.slice(0, 35)}1','active'), ('${B}','${UB}','${B.slice(0, 35)}1','active'),
    ('${A}','${UR}','${A.slice(0, 35)}2','active'), ('${A}','${UN}','${A.slice(0, 35)}3','active');
  INSERT INTO customers (id, tenant_id, email, mobile, first_name, city, consent_email, consent_sms, status, deleted_at) VALUES
    ('${C(1)}','${A}','asha@test.in','9800000001','Asha','Pune', true, true,'active', NULL),
    ('${C(2)}','${A}','bina@test.in','9800000002','Bina','Pune', false, true,'active', NULL),
    ('${C(3)}','${A}', NULL,'9800000003','Chet','Pune', true, false,'active', NULL),
    ('${C(4)}','${A}','dev@test.in', NULL,'Dev','Delhi', true, false,'active', NULL),
    ('${C(5)}','${A}','del@test.in', NULL,'Del','Pune', true, false,'active', now()),
    ('${BC}','${B}','bee@test.in','9800000009','Bee','Pune', true, true,'active', NULL);
  INSERT INTO exclusions (tenant_id, customer_id, channel, reason) VALUES ('${A}','${C(4)}','email','bounce');
  INSERT INTO information_services (id, tenant_id, name, slug, channel, confirmation_mode, unlimited, validity_value, validity_unit, status) VALUES
    ('${SA}','${A}','Newsletter','news','email','simple', true, NULL, NULL,'active'),
    ('${SA2}','${A}','Deals','deals','email','double_opt_in', false, 30,'days','active'),
    ('${SARCH}','${A}','Old','old','email','simple', true, NULL, NULL,'archived'),
    ('${SB}','${B}','B news','b-news','email','simple', true, NULL, NULL,'active');
  INSERT INTO audiences (id, tenant_id, name, slug, schema_slug, filter_json) VALUES
    ('${AUD}','${A}','Pune','pune','customer',
     '{"type":"group","id":"r","logic":"and","children":[{"type":"condition","id":"k1","left":{"kind":"field","field":"city"},"operator":"equals","right":{"kind":"literal","value":"pune"}}]}'),
    ('${AUDB}','${B}','B all','b-all','customer','{"type":"group","id":"r","logic":"and","children":[]}');
`);

const as = async (role, uid, sql, params = []) => {
  await db.exec(`SET ROLE ${role}; SELECT set_config('request.jwt.claim.sub', '${uid ?? ''}', false);`);
  try { return await db.query(sql, params); } finally { await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', false);`); }
};
const call = async (uid, sql, params = []) => (await as('authenticated', uid, sql, params)).rows[0]?.r;
const rejects = async (p) => { try { await p; return false; } catch { return true; } };
const q1 = async (sql, params = []) => (await db.query(sql, params)).rows[0];
const sub = (uid, svc, ids, src = 'manual') => call(uid, 'SELECT public.sub_subscribe($1, $2::uuid[], $3) AS r', [svc, ids, src]);
const status = async (svc, cust) => (await q1('SELECT status FROM service_subscriptions WHERE service_id = $1 AND customer_id = $2', [svc, cust]))?.status;

// ---------------------------------------------------------------- subscribe
const r1 = await sub(UA, SA, [C(1), C(2), C(3), C(4), C(5), BC, C(1)]);
ok(r1.added === 4 && r1.skipped === 2 && r1.already === 0, 'bulk subscribe: live customers of this workspace only (deleted + other-workspace skipped, duplicates collapsed)');
ok((await q1('SELECT subscriber_count FROM information_services WHERE id = $1', [SA])).subscriber_count === 4, 'subscriber_count maintained by the server');
ok((await sub(UA, SA, [C(1)])).already === 1, 'subscribing an active member again is a no-op');
ok((await q1("SELECT count(*)::int AS n, bool_and(actor_id = $2) AS a, bool_and(actor_email = 'a@test') AS e FROM service_subscription_events WHERE service_id = $1", [SA, UA])).n === 4,
  'one subscribe event per new member');
ok((await q1('SELECT bool_and(actor_id = $2) AS a FROM service_subscription_events WHERE service_id = $1', [SA, UA])).a, 'actor comes from auth.uid(), not the client');

const r2 = await sub(UA, SA2, [C(1), C(2)]);
ok(r2.status === 'pending' && (await status(SA2, C(1))) === 'pending', 'double opt-in creates pending subscriptions');
ok((await q1('SELECT expires_at > now() + interval \'29 days\' AS x FROM service_subscriptions WHERE service_id = $1 AND customer_id = $2', [SA2, C(1)])).x, 'validity sets expires_at');
ok(await rejects(sub(UA, SARCH, [C(1)])), 'archived services refuse new subscribers');
ok(await rejects(sub(UA, SA, [C(1)], 'hacked')), 'invalid source refused');

// ---------------------------------------------------------------- permissions + isolation
ok(await rejects(sub(UB, SA, [BC])), "tenant B cannot subscribe into tenant A's service");
ok(await rejects(sub(UR, SA, [C(1)])), 'customers.read alone cannot subscribe');
ok(await rejects(sub(UN, SA, [C(1)])), 'a member without customers.read/write cannot subscribe');
ok(await rejects(call(UN, 'SELECT public.sub_members($1) AS r', [SA])), 'a member without customers.read cannot list members');
ok(await rejects(call(UB, 'SELECT public.sub_service_stats($1) AS r', [SA])), "tenant B cannot read tenant A's stats");
ok(await rejects(call(UB, 'SELECT public.refresh_service_subscriber_count($1) AS r', [SA])), "tenant B cannot recount tenant A's service");
ok((await as('authenticated', UB, 'SELECT count(*)::int AS n FROM service_subscriptions')).rows[0].n === 0, "RLS: tenant B sees none of A's subscriptions");
ok((await as('authenticated', UN, 'SELECT count(*)::int AS n FROM information_services')).rows[0].n === 0, 'RLS: no customers.read → no services visible');
ok((await as('authenticated', UR, 'SELECT count(*)::int AS n FROM service_subscriptions')).rows[0].n > 0, 'RLS: customers.read sees its workspace');
ok(await rejects(as('authenticated', UA, `INSERT INTO service_subscription_events (tenant_id, service_id, customer_id, event_type) VALUES ('${A}','${SA}','${C(1)}','subscribe')`)),
  'history cannot be written from the browser (even by an admin)');
ok(await rejects(as('authenticated', UA, `UPDATE service_subscriptions SET status = 'active' WHERE service_id = '${SA2}'`)), 'subscriptions cannot be edited directly');
ok(await rejects(as('authenticated', UA, `DELETE FROM service_subscription_events`)), 'history cannot be deleted from the browser');
ok(await rejects(as('authenticated', UA, `UPDATE information_services SET subscriber_count = 999 WHERE id = '${SA}'`)), 'subscriber_count cannot be forged');
ok(await rejects(as('authenticated', UR, `UPDATE information_services SET name = 'x' WHERE id = '${SA}'`)).then(async (r) => r || (await q1('SELECT name FROM information_services WHERE id = $1', [SA])).name === 'Newsletter'),
  'customers.read cannot edit a service');
ok((await as('authenticated', UA, `UPDATE information_services SET description = 'weekly' WHERE id = '${SA}' RETURNING id`)).rows.length === 1, 'customers.write edits service settings');
ok(await rejects(as('authenticated', UA, 'SELECT public.sub_expire_due()')), 'expiry job is not callable by members');
ok(await rejects(as('anon', null, 'SELECT public.sub_services_overview($1, $2)', [A, 'production'])), 'anon gets nothing');

// ---------------------------------------------------------------- reachability + reads
const ov = await call(UR, 'SELECT public.sub_services_overview($1, $2) AS r', [A, 'production']);
const news = ov.find((s) => s.id === SA);
ok(ov.length === 3 && !ov.some((s) => s.id === SB), 'overview lists only this workspace');
ok(news.active === 4 && news.reachable === 1 && news.joined_30d === 4, 'reachable = consent + contact + not excluded (only Asha)');
const st = await call(UR, 'SELECT public.sub_service_stats($1, 30) AS r', [SA]);
ok(st.unreachable.no_consent === 1 && st.unreachable.no_contact === 1 && st.unreachable.excluded === 1, 'unreachable reasons: no consent, no contact, excluded');
ok(st.trend.length === 30 && st.trend.at(-1).joined === 4, 'daily trend from history');
ok(st.sources.manual === 4, 'sources breakdown');
const m = await call(UR, 'SELECT public.sub_members($1, $2, NULL, 2, 0) AS r', [SA, 'test.in']);
ok(m.total === 3 && m.rows.length === 2, 'members: search + paging');
const asha = (await call(UR, 'SELECT public.sub_members($1, $2) AS r', [SA, 'asha'])).rows[0];
ok(asha.reachable === true && asha.reason === null, 'member row carries reachability');
ok(await rejects(call(UR, "SELECT public.sub_members($1, NULL, 'bogus') AS r", [SA])), 'invalid status filter refused');

// ---------------------------------------------------------------- unsubscribe / confirm / resubscribe
const ids = async (svc, cust) => (await q1('SELECT id FROM service_subscriptions WHERE service_id = $1 AND customer_id = $2', [svc, cust])).id;
const i2 = await ids(SA, C(2));
ok(await rejects(call(UB, 'SELECT public.sub_unsubscribe($1, $2::uuid[]) AS r', [SA, [i2]])), 'tenant B cannot unsubscribe A members');
ok((await call(UA, 'SELECT public.sub_unsubscribe($1, $2::uuid[]) AS r', [SA, [i2, i2]])) === 1, 'unsubscribe');
ok((await call(UA, 'SELECT public.sub_unsubscribe($1, $2::uuid[]) AS r', [SA2, [i2]])) === 0, "a subscription id from another service is ignored");
ok((await status(SA, C(2))) === 'unsubscribed', 'status unsubscribed');
ok((await sub(UA, SA, [C(2)])).resubscribed === 1, 'subscribing again = resubscribe');
ok((await q1("SELECT count(*)::int AS n FROM service_subscription_events WHERE service_id = $1 AND event_type = 'resubscribe'", [SA])).n === 1, 'resubscribe event');
const p1 = await ids(SA2, C(1));
ok((await call(UA, 'SELECT public.sub_confirm($1, $2::uuid[]) AS r', [SA2, [p1]])) === 1 && (await status(SA2, C(1))) === 'active', 'confirm pending → active');
ok((await sub(UA, SA2, [C(2)])).already === 1, 'already pending is not duplicated');

// ---------------------------------------------------------------- paste list + audience
const pc = await call(UA, "SELECT public.sub_subscribe_contacts($1, $2::text[], 'email') AS r", [SA2, [' ASHA@test.in', 'dev@test.in', 'bee@test.in', 'nobody@x.in']]);
ok(pc.values === 4 && pc.matched === 2 && pc.added === 1 && pc.already === 1, 'paste emails: matched inside the workspace only');
const pm = await call(UA, "SELECT public.sub_subscribe_contacts($1, $2::text[], 'mobile') AS r", [SA, ['+91 98000 00003', '9800000009']]);
ok(pm.matched === 1, "paste mobiles: last 10 digits, other workspace's numbers don't match");
ok(await rejects(call(UA, "SELECT public.sub_subscribe_contacts($1, $2::text[], 'push') AS r", [SA, ['x']])), 'invalid match kind refused');
const S3 = (await as('authenticated', UA, `INSERT INTO information_services (tenant_id, name, slug, channel) VALUES ('${A}','Pune club','pune-club','sms') RETURNING id`)).rows[0].id;
const au = await call(UA, 'SELECT public.sub_subscribe_audience($1, $2) AS r', [S3, AUD]);
ok(au.added === 3 && au.audience === 'Pune', 'subscribe an audience (live Pune customers)');
ok(await rejects(call(UA, 'SELECT public.sub_subscribe_audience($1, $2) AS r', [S3, AUDB])), "another workspace's audience is refused");
ok((await q1("SELECT count(*)::int AS n FROM service_subscriptions WHERE service_id = $1 AND source = 'audience'", [S3])).n === 3, 'source = audience');
// More than 250,000 members: refused, never partly subscribed. A stand-in returns as many ids as it is asked for.
const memberIds = (await q1("SELECT pg_get_functiondef('public.audience_member_ids(uuid,text,jsonb,integer)'::regprocedure) AS d")).d;
await db.exec(`CREATE OR REPLACE FUNCTION public.audience_member_ids(p_tenant_id UUID, p_environment TEXT, p_definition JSONB, p_limit INT DEFAULT 250000)
  RETURNS SETOF UUID LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$ SELECT gen_random_uuid() FROM generate_series(1, p_limit) $$;`);
let tooBig = ''; try { await call(UA, 'SELECT public.sub_subscribe_audience($1, $2) AS r', [S3, AUD]); } catch (e) { tooBig = e.message; }
await db.exec(memberIds);
ok(/more than 250,000 members/.test(tooBig), 'an audience over 250,000 is refused with a clear message, not cut short');

// ---------------------------------------------------------------- history + expiry
const ev = await call(UR, 'SELECT public.sub_events($1, 3, 0) AS r', [SA]);
ok(ev.total >= 6 && ev.rows.length === 3 && ev.rows[0].event_type, 'paged history');
await db.exec(`UPDATE service_subscriptions SET expires_at = now() - interval '1 minute' WHERE service_id = '${SA2}' AND customer_id = '${C(1)}'`);
const ex = (await q1('SELECT public.sub_expire_due() AS n')).n;
ok(ex === 1 && (await status(SA2, C(1))) === 'expired', 'daily job expires due subscriptions');
ok((await q1("SELECT count(*)::int AS n FROM service_subscription_events WHERE service_id = $1 AND event_type = 'expire'", [SA2])).n === 1, 'expire event written');
ok((await q1('SELECT public.sub_expire_due() AS n')).n === 0, 'expiry is idempotent');
ok((await q1('SELECT subscriber_count FROM information_services WHERE id = $1', [SA2])).subscriber_count === 0, 'count updated after expiry');

console.log(failures ? `\n${failures} FAILED` : '\nALL PASS');
process.exit(failures ? 1 : 0);
