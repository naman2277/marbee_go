// Build the chain through 160 on PGlite, then run 161 (twice). Proves (D-060): catalogue of 15 types; Certified
// only via service-role certify after a passing suite run, drops to re-certifying on a failed run; members can't
// set health; health follows tests/runs (green only with a passing test AND a good last run, amber on partial /
// transient / drift, red on auth or 3 failures); inbound events dedupe per connector and the endpoint decides the
// tenant; outbox retry → DLQ → replay (manage only); jobs dedupe, per-tenant cap; ingest idempotent and
// tenant-bound. Run: node supabase/tests/sql/161_connectors_runtime.test.mjs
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
for (const f of files.filter((f) => num(f) < 161)) {
  try { await db.exec(strip(readFileSync(`supabase/sql/${f}`, 'utf8'))); }
  catch (e) { console.log(`(skipped ${f} on PGlite: ${e.message.split('\n')[0]})`); }
}
const s161 = strip(readFileSync('supabase/sql/161_connectors_runtime.sql', 'utf8'));
await db.exec(s161);
await db.exec(s161);
ok(true, '161 runs (twice)');

const q = async (sql, p = []) => (await db.query(sql, p)).rows;
const one = async (sql, p = []) => Object.values((await q(sql, p))[0] ?? {})[0];
const A = 'aaaaaaaa-0000-0000-0000-00000000000a', B = 'bbbbbbbb-0000-0000-0000-00000000000b';
const MGR = 'a1a1a1a1-0000-0000-0000-0000000000a1', VIEW = 'a2a2a2a2-0000-0000-0000-0000000000a2', UB = 'b1b1b1b1-0000-0000-0000-0000000000b1';
const CA = 'c1c1c1c1-0000-0000-0000-0000000000c1', CB = 'cbcbcbcb-0000-0000-0000-0000000000cb', SA = 'd1d1d1d1-0000-0000-0000-0000000000d1';
await db.exec(`
  INSERT INTO tenants (id, name, slug) VALUES ('${A}','A','tenant-a'), ('${B}','B','tenant-b') ON CONFLICT DO NOTHING;
  INSERT INTO auth.users (id, email) VALUES ('${MGR}','m@test'), ('${VIEW}','v@test'), ('${UB}','b@test') ON CONFLICT DO NOTHING;
  INSERT INTO roles (id, tenant_id, name, slug) VALUES ('${A.slice(0, 35)}1','${A}','Admin','tenant_admin'), ('${A.slice(0, 35)}2','${A}','Viewer','viewer-a'), ('${B.slice(0, 35)}1','${B}','Admin','tenant_admin') ON CONFLICT DO NOTHING;
  INSERT INTO tenant_users (tenant_id, user_id, role_id, status) VALUES ('${A}','${MGR}','${A.slice(0, 35)}1','active'), ('${A}','${VIEW}','${A.slice(0, 35)}2','active'), ('${B}','${UB}','${B.slice(0, 35)}1','active') ON CONFLICT DO NOTHING;
  CREATE TABLE IF NOT EXISTS public.cs_contacts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, environment text NOT NULL, email text, first_name text, orders int, created_at timestamptz DEFAULT now());
  INSERT INTO schema_definitions (id, tenant_id, environment, name, slug, table_name, status) VALUES ('${SA}','${A}','production','Contacts','contacts','cs_contacts','published');
  INSERT INTO connectors (id, tenant_id, name, connector_type, direction, config, status) VALUES
    ('${CA}','${A}','A api','rest_pull','inbound','{"url":"https://api.example.com","target_schema_id":"${SA}"}','active'),
    ('${CB}','${B}','B hook','webhook_in','inbound','{"target_schema_id":"${SA}"}','active');
`);
const as = async (uid, sql) => {
  await db.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${uid ?? ''}', false);`);
  try { return await db.query(sql); } finally { await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', false);`); }
};
const fails = async (p) => { try { await p; return false; } catch { return true; } };

// ---- catalogue + certification
ok(Number(await one(`SELECT count(*) FROM connector_types`)) === 15, '15 connector types in the catalogue');
ok((await as(VIEW, `SELECT key FROM connector_types`)).rows.length === 15, 'members can read the catalogue');
ok(await fails(as(MGR, `UPDATE connector_types SET certified_at = now() WHERE key = 'sftp'`)) || Number(await one(`SELECT count(*) FROM connector_types WHERE certified_at IS NOT NULL`)) === 0, 'members cannot certify by writing the table');
ok(await fails(as(MGR, `SELECT public.certify_connector_type('webhook_in','1.0.0','abc1234')`)), 'members cannot call certify');
ok(await fails(q(`SELECT public.certify_connector_type('webhook_in','1.0.0','abc1234')`)), 'certify refused before a passing suite run');
await q(`SELECT public.record_suite_run('webhook_in','1.0.0',true,'{"automated":10,"passed":10}')`);
ok(await fails(q(`SELECT public.certify_connector_type('webhook_in','1.0.0','not-a-sha')`)), 'certify needs the signed report commit sha');
ok(await one(`SELECT public.certify_connector_type('webhook_in','1.0.0','834e646')`) === 'certified', 'certify after a passing run');
ok(await one(`SELECT public.connector_certification_state(t) FROM connector_types t WHERE key='webhook_in'`) === 'certified', 'state = certified');
await q(`SELECT public.record_suite_run('webhook_in','1.0.0',false,'{}')`);
ok(await one(`SELECT public.connector_certification_state(t) FROM connector_types t WHERE key='webhook_in'`) === 'recertifying', 'failed latest run → re-certifying (badge drops)');
await q(`SELECT public.record_suite_run('webhook_in','1.1.0',true,'{}')`);
ok(await one(`SELECT public.connector_certification_state(t) FROM connector_types t WHERE key='webhook_in'`) === 'recertifying', 'newer suite version → re-certifying until certified again');
ok(await one(`SELECT public.connector_certification_state(t) FROM connector_types t WHERE key='sftp'`) === 'not_certified', 'others not certified');

// ---- members can't paint it green
await as(MGR, `UPDATE connectors SET health = 'connected', last_test_ok = true, consecutive_failures = 0 WHERE id = '${CA}'`);
ok(await one(`SELECT health FROM connectors WHERE id='${CA}'`) === 'not_tested', 'manager cannot set health / test result directly');
const ins = await as(MGR, `INSERT INTO connectors (tenant_id, name, connector_type, direction, health, last_test_ok) VALUES ('${A}','x','rest_pull','inbound','connected',true) RETURNING health, last_test_ok`);
ok(ins.rows[0].health === 'not_tested' && ins.rows[0].last_test_ok === null, 'insert cannot start green');
ok(await fails(as(MGR, `SELECT public.connector_record_test('${CA}', true, null, 'ok', '[]', 5)`)), 'members cannot record a test result');

// ---- health transitions
const health = () => one(`SELECT health FROM connectors WHERE id='${CA}'`);
const run = async (okv, code, rej = 0, drift = null) => {
  const r = await one(`SELECT public.connector_start_run('${CA}','sync','manual')`);
  return one(`SELECT public.connector_finish_run($1, $2, 10, 0, $3, 100, $4, $5, '{"maxSeen":"x"}', '[]', $6)`, [r, okv, rej, code, okv ? 'ok' : `failed: ${code}`, drift]);
};
await run(true, null);
ok(await health() === 'attention', 'successful sync without a passing test is NOT green');
await q(`SELECT public.connector_record_test('${CA}', true, null, 'Connection test passed', '[]', 12)`);
ok(await health() === 'connected', 'passing test + good last run → green');
await run(true, null, 3);
ok(await health() === 'attention', 'partial run (3 rejected) → amber');
ok((await one(`SELECT health_reason FROM connectors WHERE id='${CA}'`)).includes('3 rows rejected'), 'amber reason says why');
await run(true, null, 0, '{"added":["utm"]}');
ok(await health() === 'attention', 'schema drift → amber');
await run(true, null);
ok(await health() === 'connected', 'clean run → green again');
await run(false, 'timeout');
ok(await health() === 'attention', 'one transient failure → amber');
await run(false, 'server'); await run(false, 'rate_limited');
ok(await health() === 'failing', '3 consecutive failures → red');
await run(true, null);
ok(await health() === 'connected' && Number(await one(`SELECT consecutive_failures FROM connectors WHERE id='${CA}'`)) === 0, 'recovery resets failures');
await run(false, 'auth');
ok(await health() === 'failing', 'auth failure → red immediately');
await q(`SELECT public.connector_record_test('${CA}', true, null, 'ok', '[]', 5)`);
ok(await health() === 'attention', 'test passes but last run failed → amber until a good run');
await run(true, null);
await as(MGR, `UPDATE connectors SET config = config || '{"page_size":50}' WHERE id='${CA}'`);
ok(await health() === 'attention', 'changing settings drops green until re-tested');
await q(`SELECT public.connector_record_test('${CA}', false, 'auth', 'Credentials rejected (HTTP 401)', '[]', 5)`);
ok(await health() === 'failing', 'failed test → red');
await q(`SELECT public.connector_record_test('${CA}', true, null, 'ok', '[]', 5)`); await run(true, null);
await q(`UPDATE connectors SET last_test_at = now() - interval '31 days' WHERE id='${CA}'`);
ok(await one(`SELECT public.connector_effective_health(c) FROM connectors c WHERE id='${CA}'`) === 'attention', 'green older than 30 days shows amber');
ok(Number(await one(`SELECT count(*) FROM connector_test_logs WHERE connector_id='${CA}'`)) === 4, 'each of the 4 tests is logged');
const r0 = await one(`SELECT public.connector_start_run('${CA}','sync','manual')`);
await q(`SELECT public.connector_finish_run($1, true, 1, 0, 0, 1, null, 'ok', null)`, [r0]);
ok(await one(`SELECT public.connector_finish_run($1, false, 1, 0, 0, 1, 'auth', 'x', null)`, [r0]) === null, 'finishing a run twice is a no-op');

// ---- inbound events
const EP = await one(`SELECT inbound_endpoint_id FROM connectors WHERE id='${CB}'`);
ok(await one(`SELECT public.connector_record_inbound($1, 'evt_1', 'order', '{"id":1}')`, [EP]) === true, 'first event stored');
ok(await one(`SELECT public.connector_record_inbound($1, 'evt_1', 'order', '{"id":1}')`, [EP]) === false, 'duplicate event id not stored again');
ok(await one(`SELECT tenant_id FROM connector_inbound_events WHERE event_id='evt_1'`) === B, 'tenant comes from the endpoint, not the caller');
ok(await fails(q(`SELECT public.connector_record_inbound(gen_random_uuid(), 'e', 't', '{}')`)), 'unknown endpoint refused');
ok(await fails(as(UB, `SELECT public.connector_record_inbound('${EP}', 'e2', 't', '{}')`)), 'signed-in users cannot write events directly');
ok((await as(MGR, `SELECT id FROM connector_inbound_events`)).rows.length === 0, 'tenant A member cannot read tenant B events');
ok((await as(UB, `SELECT id FROM connector_inbound_events`)).rows.length === 1, 'tenant B member reads its events');
ok(Number(await one(`SELECT count(*) FROM connector_jobs WHERE connector_id='${CB}' AND kind='inbound'`)) === 1, 'inbound event queues one processing job');
ok((await q(`SELECT * FROM public.connector_endpoint($1)`, [EP]))[0].tenant_id === B, 'endpoint lookup returns its own tenant');

// ---- outbox
ok(await one(`SELECT public.connector_outbox_enqueue('${CA}', 'run1:0', 'customer', '{"a":1}')`) === true, 'enqueue');
ok(await one(`SELECT public.connector_outbox_enqueue('${CA}', 'run1:0', 'customer', '{"a":1}')`) === false, 'same event id not enqueued twice');
ok(await fails(q(`SELECT public.connector_outbox_enqueue('${CA}', 'big', 't', jsonb_build_object('x', repeat('y', 270000)))`)), 'payload > 256 KB refused');
let claimed = await q(`SELECT * FROM public.connector_outbox_claim(10)`);
ok(claimed.length === 1 && (await q(`SELECT * FROM public.connector_outbox_claim(10)`)).length === 0, 'claimed once (locked)');
await q(`SELECT public.connector_outbox_complete($1, 'retry', 503, 'Server error (HTTP 503)', 1000)`, [claimed[0].id]);
ok(await one(`SELECT status FROM connector_outbox WHERE id=$1`, [claimed[0].id]) === 'queued' && await health() === 'attention', 'retry → queued again, amber');
await q(`UPDATE connector_outbox SET next_attempt_at = now() WHERE id=$1`, [claimed[0].id]);
claimed = await q(`SELECT * FROM public.connector_outbox_claim(10)`);
await q(`SELECT public.connector_outbox_complete($1, 'dead', 410, 'Request refused (HTTP 410)', null)`, [claimed[0].id]);
ok(await one(`SELECT status FROM connector_outbox WHERE id=$1`, [claimed[0].id]) === 'dead' && await health() === 'failing', 'dead → DLQ, red');
ok(await fails(as(VIEW, `SELECT public.connector_outbox_replay(${claimed[0].id})`)), 'viewer cannot replay');
ok(await fails(as(UB, `SELECT public.connector_outbox_replay(${claimed[0].id})`)), 'other tenant cannot replay');
ok((await as(MGR, `SELECT public.connector_outbox_replay(${claimed[0].id}) r`)).rows[0].r === true, 'manager replays the dead delivery');
claimed = await q(`SELECT * FROM public.connector_outbox_claim(10)`);
await q(`SELECT public.connector_outbox_complete($1, 'delivered', 200, null, null)`, [claimed[0].id]);
ok(await one(`SELECT status FROM connector_outbox WHERE id=$1`, [claimed[0].id]) === 'delivered', 'replayed delivery delivered');

// ---- jobs
ok((await as(MGR, `SELECT public.connector_request_sync('${CA}') r`)).rows[0].r === true, 'manager requests a sync');
ok((await as(MGR, `SELECT public.connector_request_sync('${CA}') r`)).rows[0].r === false, 'double click does not queue twice');
ok(await fails(as(VIEW, `SELECT public.connector_request_sync('${CA}')`)), 'viewer cannot request a sync');
ok(await fails(as(UB, `SELECT public.connector_request_sync('${CA}')`)), 'other tenant cannot request a sync');
const jobs = await q(`SELECT * FROM public.connector_jobs_claim(10)`);
ok(jobs.length === 2, 'worker claims queued jobs');
ok(await fails(as(MGR, `SELECT * FROM public.connector_jobs_claim(10)`)), 'members cannot claim jobs');
await q(`UPDATE connectors SET sync_every_minutes = 60, next_sync_at = now() - interval '1 minute' WHERE id = '${CA}'`);
await q(`SELECT public.connector_jobs_finish($1, true)`, [jobs.find((j) => j.connector_id === CA).id]);
await q(`SELECT public.connector_tick()`);
ok(Number(await one(`SELECT count(*) FROM connector_jobs WHERE connector_id='${CA}' AND status='queued'`)) === 0, 'tick does not schedule an uncertified type');
await q(`UPDATE connector_types SET certified_at = now(), certified_suite_version = suite_version, last_suite_passed = true WHERE key = 'rest_pull'`);
await q(`SELECT public.connector_tick()`);
ok(Number(await one(`SELECT count(*) FROM connector_jobs WHERE connector_id='${CA}' AND status='queued'`)) === 1, 'tick schedules a due certified connector');

// ---- ingest
const batch = JSON.stringify([{ key: 'a@x.in', row: { email: 'a@x.in', first_name: 'A', orders: 2, tenant_id: B, id: 'evil' } }, { key: 'b@x.in', row: { email: 'b@x.in', nope: 1 } }, { key: '', row: {} }, { key: 'c', row: { orders: 'not-a-number' } }]);
let res = await one(`SELECT public.connector_ingest_batch('${CA}', $1::jsonb)`, [batch]);
ok(res.inserted === 2 && res.updated === 0 && res.rejected.length === 2, `first ingest: 2 inserted, 2 rejected (${JSON.stringify(res)})`);
res = await one(`SELECT public.connector_ingest_batch('${CA}', $1::jsonb)`, [batch]);
ok(res.inserted === 0 && res.updated === 2, 're-run: 0 inserted, 2 updated (no duplicates)');
ok(Number(await one(`SELECT count(*) FROM cs_contacts`)) === 2, 'table has exactly 2 rows');
ok(Number(await one(`SELECT count(*) FROM cs_contacts WHERE tenant_id = '${A}' AND environment = 'production'`)) === 2, 'tenant/env from the connector; tenant_id/id in the row ignored');
ok(await fails(q(`SELECT public.connector_ingest_batch('${CB}', $1::jsonb)`, [batch])), 'tenant B connector cannot write into tenant A schema');
ok(await fails(as(MGR, `SELECT public.connector_ingest_batch('${CA}', '[]')`)), 'members cannot call ingest');

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
