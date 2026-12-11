// Build the numbered chain on PGlite (dry-run stand-ins) through 141, then run 142 (twice). Proves the
// server-side audience lifecycle (D-054, increment 3):
//   • the stored refresh schedule is read the same way as the browser scheduler did (India time);
//   • audience_refresh recounts on the server and keeps cohort_members in step (joined / left);
//   • the 5-minute job runs due audiences, one per workspace per run, and skips schemas it can't run;
//   • audience_members_for (service only) refreshes stale lists, honours static snapshots and the
//     deleted / merged / excluded guardrails;
//   • isolation — permissions, no cross-workspace refresh, internals not callable by users.
// Run: node supabase/tests/sql/142_audience_lifecycle.test.mjs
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
for (const f of files.filter((f) => num(f) < 142)) {
  try { await db.exec(strip(readFileSync(`supabase/sql/${f}`, 'utf8'))); }
  catch (e) { console.log(`(skipped ${f} on PGlite: ${e.message.split('\n')[0]})`); }
}
const s142 = strip(readFileSync('supabase/sql/142_audience_lifecycle.sql', 'utf8'));
await db.exec(s142);
await db.exec(s142);
ok(true, '142 runs (twice)');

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
const AUD2 = 'eeeeeeee-0000-0000-0000-0000000000a2', PUSH = 'eeeeeeee-0000-0000-0000-0000000000a3', STAT = 'eeeeeeee-0000-0000-0000-0000000000a4';
const names = (rows, key = 'id') => rows.map((r) => label[r[key]] ?? r[key]).sort().join(',');
const cm = async (aud) => names((await db.query('SELECT customer_id FROM cohort_members WHERE cohort_id = $1', [aud])).rows, 'customer_id');
const sch = (o) => '@sch:' + JSON.stringify(o);

// ---------------------------------------------------------------- schedule (India time)
// "now" = Fri 2026-12-11 10:00 IST (04:30 UTC)
const NOW = '2026-12-11T04:30:00Z';
const due = async (stored, last) => (await q1('SELECT public.audience__schedule_due($1, $2::timestamptz, $3::timestamptz) AS d', [stored, last, NOW])).d;
ok(await due(sch({ frequency: 'every_n_minutes', intervalMinutes: 15 }), null) === true, 'never refreshed → due');
ok(await due(sch({ frequency: 'every_n_minutes', intervalMinutes: 15 }), '2026-12-11T04:20:00Z') === false, 'every 15 min: 10 min ago → not due');
ok(await due(sch({ frequency: 'every_n_minutes', intervalMinutes: 15 }), '2026-12-11T04:10:00Z') === true, 'every 15 min: 20 min ago → due');
ok(await due(sch({ frequency: 'hourly', minute: 0 }), '2026-12-11T04:00:00Z') === false, 'hourly: 30 min ago → not due');
ok(await due(sch({ frequency: 'daily', time: '09:00' }), '2026-12-10T05:00:00Z') === true, 'daily 09:00 IST: last run yesterday, now 10:00 → due');
ok(await due(sch({ frequency: 'daily', time: '09:00' }), '2026-12-11T04:00:00Z') === false, 'daily 09:00 IST: already ran at 09:30 today → not due');
ok(await due(sch({ frequency: 'daily', time: '11:00' }), '2026-12-10T05:00:00Z') === false, 'daily 11:00 IST: not yet 11:00 → not due');
ok(await due(sch({ frequency: 'weekly', daysOfWeek: [5], time: '09:00' }), null) === true, 'weekly on Friday → due on a Friday');
ok(await due(sch({ frequency: 'weekly', daysOfWeek: [1], time: '09:00' }), null) === false, 'weekly on Monday → not due on a Friday');
ok(await due(sch({ frequency: 'monthly', dayOfMonth: 11, time: '09:00' }), '2026-11-11T04:00:00Z') === true, 'monthly on the 11th → due');
ok(await due(sch({ frequency: 'multi_daily', times: ['08:00', '09:45'] }), '2026-12-11T02:45:00Z') === true, 'several a day: 09:45 passed since the 08:15 run → due');
ok(await due(sch({ frequency: 'multi_daily', times: ['08:00', '09:45'] }), '2026-12-11T04:20:00Z') === false, 'several a day: ran at 09:50 → not due');
ok(await due('0 2 * * *', '2026-12-10T00:00:00Z') === true && await due('0 2 * * *', '2026-12-11T00:00:00Z') === false, 'legacy cron "0 2 * * *" = daily 02:00 IST');
ok(await due(sch({ frequency: 'manual' }), null) === false && await due('', null) === false && await due(null, null) === false, 'manual / empty → never');
ok(await due('@sch:{broken', '2026-12-11T04:00:00Z') === false && await due('@sch:{broken', '2026-12-11T03:00:00Z') === true, 'unreadable schedule → hourly');

// ---------------------------------------------------------------- refresh now
let r = (await as('authenticated', UA, 'SELECT public.audience_refresh($1) AS r', [PUNE])).rows[0].r;
ok(r.ok && r.count === 1 && r.added === 0 && r.removed === 0 && await cm(PUNE) === 'c2', 'refresh: Pune people = c2, nothing joined or left');
await db.query(`UPDATE audiences SET filter_json = '{"type":"group","id":"r","logic":"and","children":[{"type":"condition","id":"k1","left":{"kind":"field","field":"city"},"operator":"equals","right":{"kind":"literal","value":"mumbai"}}]}' WHERE id = $1`, [PUNE]);
r = (await as('authenticated', UA, 'SELECT public.audience_refresh($1, $2) AS r', [PUNE, 'auto'])).rows[0].r;
ok(r.ok && r.count === 2 && r.added === 2 && r.removed === 1 && r.previous === 1, 'rules changed: +2 joined, -1 left, previous 1');
ok(await cm(PUNE) === 'c1,c6', 'kept list = c1,c6 (deleted, merged and globally excluded never join)');
const aud = await q1('SELECT * FROM audiences WHERE id = $1', [PUNE]);
ok(aud.member_count === 2 && aud.last_refreshed_at && aud.members_refreshed_at && aud.refresh_error === null, 'audience count and refresh times updated');
const log = await q1('SELECT * FROM audience_refresh_logs WHERE audience_id = $1 ORDER BY created_at DESC, member_count DESC LIMIT 1', [PUNE]);
ok(log.status === 'completed' && log.added === 2 && log.removed === 1 && log.triggered_by === 'auto' && log.duration_ms !== null, 'refresh log: joined / left / time / trigger');
r = (await as('authenticated', UA, 'SELECT public.audience_refresh($1, $2) AS r', [PUNE, 'drop table'])).rows[0].r;
ok((await q1('SELECT triggered_by FROM audience_refresh_logs WHERE audience_id = $1 ORDER BY created_at DESC LIMIT 1', [PUNE])).triggered_by === 'manual', 'unknown trigger labels become "manual"');

await db.exec(`
  INSERT INTO audiences (id, tenant_id, name, slug, schema_slug, filter_json, auto_refresh, refresh_cron) VALUES
    ('${AUD2}','${A}','Female','female','customer',
     '{"type":"group","id":"r","logic":"and","children":[{"type":"condition","id":"k1","left":{"kind":"field","field":"gender"},"operator":"equals","right":{"kind":"literal","value":"female"}}]}', false, NULL),
    ('${PUSH}','${A}','Push people','push-people','pushSubscribers','{"type":"group","id":"r","logic":"and","children":[]}', true, '${sch({ frequency: 'every_n_minutes', intervalMinutes: 15 })}'),
    ('${STAT}','${A}','Frozen list','frozen','customer','{"type":"group","id":"r","logic":"and","children":[]}', false, NULL);
  UPDATE audiences SET cohort_type = 'static' WHERE id = '${STAT}';
  INSERT INTO cohort_snapshots (cohort_id, tenant_id, member_ids, member_count) VALUES
    ('${STAT}','${A}', ARRAY['${C(2)}','${C(3)}','${C(1)}']::uuid[], 3);
`);
r = (await as('authenticated', UA, 'SELECT public.audience_refresh($1) AS r', [PUSH])).rows[0].r;
const pushRow = await q1('SELECT refresh_error, refresh_attempted_at, member_count FROM audiences WHERE id = $1', [PUSH]);
const pushLog = await q1('SELECT status FROM audience_refresh_logs WHERE audience_id = $1', [PUSH]);
ok(!r.ok && r.error.code === 'AUD_SCHEMA_UNSUPPORTED' && pushRow.refresh_error && pushLog.status === 'failed',
  'a schema the server cannot run → ok:false, error kept, failed log (the app falls back)');

// ---------------------------------------------------------------- permissions
ok(await denied(as('authenticated', UX, 'SELECT public.audience_refresh($1)', [PUNE])), 'refresh needs customers.read');
ok(await denied(as('authenticated', UB, 'SELECT public.audience_refresh($1)', [PUNE])), 'another workspace cannot refresh A\'s audience');
ok(await denied(as('authenticated', UA, 'SELECT public.audience_refresh($1)', ['99999999-0000-0000-0000-000000000000'])), 'unknown audience → the same refusal');
ok(await denied(as('anon', null, 'SELECT public.audience_refresh($1)', [PUNE])), 'anon cannot refresh');
ok(await denied(as('authenticated', UA, 'SELECT public.audience__materialize($1, $2)', [PUNE, 'manual'])), 'members cannot call the internals');
ok(await denied(as('authenticated', UA, 'SELECT public.audience_refresh_due()')), 'members cannot run the refresh job');
ok(await denied(as('authenticated', UA, 'SELECT * FROM public.audience_members_for($1, $2, $3)', [A, 'production', PUNE])), 'members cannot read member lists through the service function');
ok(await denied(as('authenticated', UA, `INSERT INTO cohort_members (cohort_id, cohort_slug, tenant_id, customer_id) VALUES ($1, 'x', $2, $3)`, [PUNE, A, C(1)])),
  'members still cannot write cohort_members');
const seen = await as('authenticated', UB, 'SELECT count(*)::int AS n FROM cohort_members WHERE tenant_id = $1', [A]);
ok(seen.rows[0].n === 0, 'another workspace sees none of A\'s member lists');

// ---------------------------------------------------------------- the 5-minute job
const every15 = sch({ frequency: 'every_n_minutes', intervalMinutes: 15 });
await db.query(`UPDATE audiences SET auto_refresh = true, refresh_cron = $1, last_refreshed_at = NULL, refresh_attempted_at = NULL WHERE id IN ($2, $3, $4)`,
  [every15, PUNE, AUD2, BSEC]);
// Only workspaces A and B in this test (the chain seeds a demo workspace with an hourly audience).
await db.query('UPDATE audiences SET auto_refresh = false WHERE tenant_id NOT IN ($1, $2)', [A, B]);
const job = async () => (await as('service_role', null, 'SELECT public.audience_refresh_due(5) AS r')).rows[0].r;
const j1 = await job();
ok(j1.refreshed === 2 && j1.failed === 0, 'job run 1: one due audience per workspace (A and B)');
const j2 = await job();
ok(j2.refreshed === 1, 'job run 2: A\'s second due audience');
const j3 = await job();
ok(j3.refreshed === 0, 'job run 3: nothing due');
ok(await cm(AUD2) === 'c1,c2' && await cm(BSEC) === 'b1', 'the job fills the member lists (A: Asha, Bina; B: its own)');
const pushAfter = await q1('SELECT count(*)::int AS n FROM audience_refresh_logs WHERE audience_id = $1', [PUSH]);
ok(pushAfter.n === 1, 'the job skips schemas the server cannot run (no failed retries)');
await db.query(`UPDATE audiences SET last_refreshed_at = now() - interval '20 minutes', refresh_attempted_at = now() - interval '20 minutes' WHERE id = $1`, [AUD2]);
ok((await job()).refreshed === 1, 'refreshes again when the schedule comes round');

// ---------------------------------------------------------------- audience_members_for (service)
const mf = async (aud, maxAge = 60, tenant = A) =>
  names((await as('service_role', null, 'SELECT m AS id FROM public.audience_members_for($1, $2, $3, $4) m', [tenant, 'production', aud, maxAge])).rows);
ok(await mf(PUNE) === 'c1,c6', 'dynamic: the kept list');
const before = (await q1('SELECT count(*)::int AS n FROM audience_refresh_logs WHERE audience_id = $1', [PUNE])).n;
await mf(PUNE, 0);
const afterLog = await q1('SELECT count(*)::int AS n, max(triggered_by) AS t FROM audience_refresh_logs WHERE audience_id = $1 AND triggered_by = \'workflow\'', [PUNE]);
ok((await q1('SELECT count(*)::int AS n FROM audience_refresh_logs WHERE audience_id = $1', [PUNE])).n === before + 1 && afterLog.n === 1,
  'max age 0 → refreshed first (logged as "workflow")');
await db.query('UPDATE audiences SET members_refreshed_at = NULL WHERE id = $1', [AUD2]);
await db.query(`UPDATE customers SET city = 'Pune' WHERE id = $1`, [C(6)]);
await db.query(`UPDATE customers SET gender = 'female' WHERE id = $1`, [C(6)]);
ok(await mf(AUD2) === 'c1,c2,c6', 'never-kept list → refreshed before reading');
await db.query('UPDATE customers SET deleted_at = now() WHERE id = $1', [C(6)]);
ok(await mf(AUD2, 600) === 'c1,c2', 'someone deleted since the last refresh is left out without a refresh');
await db.query('UPDATE customers SET deleted_at = NULL WHERE id = $1', [C(6)]);
ok(await mf(STAT) === 'c1,c2', 'static: the latest snapshot, minus deleted people');
const statOrder = (await as('service_role', null, 'SELECT m AS id FROM public.audience_members_for($1, $2, $3) m', [A, 'production', STAT])).rows.map((x) => label[x.id]).join(',');
ok(statOrder === 'c2,c1', 'static: snapshot order kept');
let err = '';
try { await as('service_role', null, 'SELECT * FROM public.audience_members_for($1, $2, $3)', [B, 'production', PUNE]); } catch (e) { err = e.message; }
ok(/AUD_UNKNOWN_AUDIENCE/.test(err), 'another workspace\'s audience id → not found');
err = '';
try { await as('service_role', null, 'SELECT * FROM public.audience_members_for($1, $2, $3, 0)', [A, 'production', PUSH]); } catch (e) { err = e.message; }
ok(/AUD_SCHEMA_UNSUPPORTED/.test(err), 'unsupported schema → a clear error the worker can fall back on');

console.log(failures ? `\n${failures} FAILED` : '\nALL PASS');
process.exit(failures ? 1 : 0);
