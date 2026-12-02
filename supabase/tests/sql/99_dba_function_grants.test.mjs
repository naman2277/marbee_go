// DBA audit 2026-11 (DBA-01..04, sql/99 part A): build 01..98 on PGlite WITH Supabase's default privileges
// emulated (anon/authenticated get EXECUTE on every new function, ALL on every new table), reproduce
// the holes, apply 99 twice, and prove they are closed without breaking the paths that must keep working.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';

let failures = 0;
const ok = (c, l) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${l}`); if (!c) failures += 1; };
const err = async (p) => { try { await p; return null; } catch (e) { return e.message; } };

const src = readFileSync('supabase/tests/sql/dryrun_chain.mjs', 'utf8');
const stub = src.slice(src.indexOf('await db.exec(`') + 15, src.indexOf('`);', src.indexOf('await db.exec(`')));
const db = new PGlite();
await db.exec(stub);
// What Supabase's platform init does for objects the postgres role creates in public.
await db.exec(`
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;`);
const strip = (s) => s.replace(/CREATE\s+EXTENSION[^;]*;/gi, ';').replace(/^\s*ALTER\s+DEFAULT\s+PRIVILEGES[^;]*;/gim, ';');
const files = readdirSync('supabase/sql').filter((f) => /^\d+_.*\.sql$/.test(f) && !/^0[03]_/.test(f)).sort((a, b) => parseInt(a, 10) - parseInt(b, 10) || a.localeCompare(b));
for (const f of files.filter((f) => parseInt(f, 10) < 99)) await db.exec(strip(readFileSync(`supabase/sql/${f}`, 'utf8')));

const A = 'aaaaaaaa-0000-0000-0000-00000000000a', B = 'bbbbbbbb-0000-0000-0000-00000000000b';
const RA = 'aaaaaaaa-0000-0000-0000-0000000000a1', RB = 'bbbbbbbb-0000-0000-0000-0000000000b1';
const UA = 'a1a1a1a1-0000-0000-0000-0000000000a1', UB = 'b2b2b2b2-0000-0000-0000-0000000000b2', X = 'e9e9e9e9-0000-0000-0000-0000000000e9';
const FA = 'f0f0f0f0-0000-0000-0000-0000000000a1', FD = 'f0f0f0f0-0000-0000-0000-0000000000d1';
await db.exec(`
  INSERT INTO tenants (id, name, slug, status) VALUES ('${A}','Acme','acme','active'), ('${B}','Bolt','bolt','active');
  INSERT INTO auth.users (id, email) VALUES ('${UA}','ua@test'), ('${UB}','ub@test'), ('${X}','attacker@test');
  INSERT INTO roles (id, tenant_id, name, slug) VALUES ('${RA}','${A}','Admin','tenant_admin'), ('${RB}','${B}','Admin','tenant_admin');
  INSERT INTO tenant_users (tenant_id, user_id, role_id, status) VALUES ('${A}','${UA}','${RA}','active'), ('${B}','${UB}','${RB}','active');
  INSERT INTO forms (id, tenant_id, name, slug, status) VALUES ('${FA}','${A}','Contact','contact','published'), ('${FD}','${A}','Draft','draft','draft');`);

const as = async (role, uid, sql, params) => {
  await db.exec(`SET ROLE ${role}; SELECT set_config('request.jwt.claim.sub', '${uid ?? ''}', false);`);
  try { return await db.query(sql, params); } finally { await db.exec('RESET ROLE'); }
};
const linkSql = `SELECT link_active_tenant_user('${A}','${X}','attacker@test','x','${RA}',NULL)`;
const canExec = async (role, sig) => (await db.query(`SELECT has_function_privilege('${role}', '${sig}'::regprocedure, 'EXECUTE') AS e`)).rows[0].e;
const definerSnapshot = async () => (await db.query(`
  SELECT p.oid::regprocedure::text AS sig, p.proname,
         has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
         has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth,
         p.prorettype = 'trigger'::regtype AS trg, coalesce(array_to_string(p.proconfig, ','), '') AS cfg
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.prosecdef AND p.prokind = 'f'`)).rows;

// ---- Reproduce the hole (before 99) -------------------------------------------------
ok(await canExec('anon', 'public.link_active_tenant_user(uuid,uuid,text,text,uuid,uuid)'),
  'before 99: anon can EXECUTE link_active_tenant_user (Supabase default grant survives REVOKE FROM PUBLIC)');
ok((await err(as('anon', null, linkSql))) === null, 'before 99: an anonymous caller makes a stranger Admin of workspace A');
ok((await db.query(`SELECT count(*)::int AS n FROM tenant_users WHERE user_id='${X}' AND tenant_id='${A}' AND status='active'`)).rows[0].n === 1,
  'before 99: the stranger is now an active member of A');
await db.exec(`DELETE FROM tenant_users WHERE user_id='${X}'`);
ok((await err(as('anon', null, `INSERT INTO form_submissions (form_id, tenant_id, data) VALUES ('${FA}','${B}','{"spoof":1}')`))) === null,
  'before 99: anon inserts a submission for A\'s form filed under workspace B');
await db.exec(`DELETE FROM form_submissions`);
const before = await definerSnapshot();

// ---- Apply 99 twice ----------------------------------------------------------------
const s99 = strip(readFileSync('supabase/sql/99_dba_audit_fixes.sql', 'utf8'));
await db.exec(s99);
await db.exec(s99);
ok(true, '99 runs (twice)');
const after = await definerSnapshot();

// ---- Holes closed --------------------------------------------------------------------
ok(/permission denied/.test(await err(as('anon', null, linkSql)) ?? ''), 'anon can no longer call link_active_tenant_user');
ok(/permission denied/.test(await err(as('authenticated', UB, linkSql)) ?? ''), 'a signed-in member of another workspace cannot either');
const serverOnly = ['link_active_tenant_user(uuid,uuid,text,text,uuid,uuid)', 'link_provisioned_tenant_user(uuid,uuid,text,text,uuid,uuid,text)',
  'user_has_permission_as(uuid,uuid,text)', 'rtm_bump_usage(uuid,text,uuid,text,text,bigint)', 'execute_chatbot_schema_mapping(uuid,uuid,uuid,text)',
  'process_chatbot_data_queue(integer)', 'enqueue_due_pipeline_runs()', 'sweep_queued_pipeline_runs()', 'resume_waiting_pipeline_runs()',
  'email_domains_recheck_tick()', 'email_sendable_domain(uuid,text)', 'prune_form_security_state()', 'touch_variable_usage(uuid,text,text)'];
let bad = [];
for (const f of serverOnly) {
  const sig = `public.${f}`;
  if (await canExec('anon', sig) || await canExec('authenticated', sig) || !(await canExec('service_role', sig))) bad.push(f);
}
ok(bad.length === 0, `13 server-only functions: service_role only ${bad.length ? JSON.stringify(bad) : ''}`);
await db.exec('SET ROLE service_role');
ok((await err(db.query(linkSql))) === null, 'service_role (edge functions) can still link members');
await db.exec('RESET ROLE');
await db.exec(`DELETE FROM tenant_users WHERE user_id='${X}'`);

const keep = new Set(['user_tenant_ids', 'user_has_permission', 'user_has_tenant_access', 'user_is_tenant_admin',
  'current_tenant_id', 'current_environment', 'current_user_role', 'get_invite_by_token']);
const anonLeft = after.filter((f) => f.anon && !f.trg && !keep.has(f.proname)).map((f) => f.sig);
ok(anonLeft.length === 0, `no SECURITY DEFINER function outside the allow-list is anon-callable ${anonLeft.length ? anonLeft.join(' ') : ''}`);
const serverOnlyNames = new Set(serverOnly.map((s) => s.split('(')[0]));
const lost = before.filter((b) => b.auth && !serverOnlyNames.has(b.proname) && !after.find((a) => a.sig === b.sig)?.auth).map((b) => b.sig);
ok(lost.length === 0, `signed-in users keep every function they had (except server-only) ${lost.join(' ')}`);
ok(after.filter((f) => !/search_path/.test(f.cfg)).length === 0, 'every SECURITY DEFINER function in public pins search_path');

// ---- Paths that must keep working ----------------------------------------------------------
const pub = await as('anon', null, `SELECT id FROM forms WHERE tenant_id = '${A}' ORDER BY slug`);
ok(pub.rows.length === 1 && pub.rows[0].id === FA, 'anon still reads the published form (RLS helpers stay callable), not the draft');
ok(await canExec('anon', 'public.get_invite_by_token(text)'), 'invite page (signed out) can still look up its invite');
ok((await err(as('authenticated', UA, `SELECT list_tenant_members('${A}')`))) === null, 'a member still lists their own workspace members');
ok(/permission denied/.test(await err(as('anon', null, `INSERT INTO form_submissions (form_id, tenant_id, data) VALUES ('${FA}','${A}','{}')`)) ?? ''),
  'anon direct insert into form_submissions refused (form-submit edge function is the path)');
ok(/row-level security/.test(await err(as('authenticated', UB, `INSERT INTO form_submissions (form_id, tenant_id, data) VALUES ('${FA}','${A}','{}')`)) ?? ''),
  'a member of B cannot file a submission under workspace A');
ok((await err(as('authenticated', UA, `INSERT INTO form_submissions (form_id, tenant_id, data) VALUES ('${FD}','${A}','{"draft":1}')`))) === null,
  'a member still saves a draft-form test submission in their own workspace');

console.log(failures ? `\n${failures} FAILED` : '\nALL PASS');
process.exit(failures ? 1 : 0);
