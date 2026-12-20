// Build the numbered chain on PGlite (dry-run stand-ins) through 159, seed connectors with plaintext secrets, then
// run 160 (twice). Proves (D-060 / SEC-30): existing secrets are moved out of config; new inserts/updates can't
// leave a secret in config; members read, only connectors.manage writes; other workspaces see nothing; nobody
// signed-in can read sealed secrets or the inbox; connector_runs has tenant_id and is read-only to members.
// Run: node supabase/tests/sql/160_connectors_secrets_rls.test.mjs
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
for (const f of files.filter((f) => num(f) < 160)) {
  try { await db.exec(strip(readFileSync(`supabase/sql/${f}`, 'utf8'))); }
  catch (e) { console.log(`(skipped ${f} on PGlite: ${e.message.split('\n')[0]})`); }
}
const A = 'aaaaaaaa-0000-0000-0000-00000000000a', B = 'bbbbbbbb-0000-0000-0000-00000000000b';
const MGR = 'a1a1a1a1-0000-0000-0000-0000000000a1', VIEW = 'a2a2a2a2-0000-0000-0000-0000000000a2', UB = 'b1b1b1b1-0000-0000-0000-0000000000b1';
const C1 = 'c1c1c1c1-0000-0000-0000-0000000000c1', C2 = 'c2c2c2c2-0000-0000-0000-0000000000c2', CB = 'cbcbcbcb-0000-0000-0000-0000000000cb';
await db.exec(`
  INSERT INTO tenants (id, name, slug) VALUES ('${A}','A','tenant-a'), ('${B}','B','tenant-b') ON CONFLICT DO NOTHING;
  INSERT INTO auth.users (id, email) VALUES ('${MGR}','m@test'), ('${VIEW}','v@test'), ('${UB}','b@test') ON CONFLICT DO NOTHING;
  INSERT INTO roles (id, tenant_id, name, slug) VALUES
    ('${A.slice(0, 35)}1','${A}','Admin','tenant_admin'), ('${A.slice(0, 35)}2','${A}','Viewer','viewer-a'),
    ('${B.slice(0, 35)}1','${B}','Admin','tenant_admin') ON CONFLICT DO NOTHING;
  INSERT INTO tenant_users (tenant_id, user_id, role_id, status) VALUES
    ('${A}','${MGR}','${A.slice(0, 35)}1','active'), ('${A}','${VIEW}','${A.slice(0, 35)}2','active'),
    ('${B}','${UB}','${B.slice(0, 35)}1','active') ON CONFLICT DO NOTHING;
  INSERT INTO connectors (id, tenant_id, name, connector_type, direction, config) VALUES
    ('${C1}','${A}','Old SFTP','sftp','inbound','{"host":"files.example.com","port":22,"username":"u","password":"hunter2","auth_method":"password"}'),
    ('${C2}','${A}','Old DB','database','inbound','{"connection_string":"postgres://u:p@db.example.com/x","auth":{"api_key":"k-123","token_url":"https://x/oauth"},"__wizard":{"connected":true}}'),
    ('${CB}','${B}','B hook','webhook','inbound','{"path":"x","signing_secret":"whsec_B"}');
  INSERT INTO connector_runs (connector_id, status) VALUES ('${C1}','success'), ('${CB}','success');
`);
const s160 = strip(readFileSync('supabase/sql/160_connectors_secrets_rls.sql', 'utf8'));
await db.exec(s160);
await db.exec(s160);
ok(true, '160 runs (twice)');

const q = async (sql, p = []) => (await db.query(sql, p)).rows;
const allCfg = await q(`SELECT id, config, secret_hints FROM connectors ORDER BY id`);
ok(allCfg.every((r) => !JSON.stringify(r.config).match(/hunter2|postgres:\/\/u:p|k-123|whsec_B/)), 'no existing secret survives in any config');
ok([C1, C2, CB].every((id) => Object.keys(allCfg.find((r) => r.id === id).config).length > 0), 'non-secret settings kept');
const c1 = allCfg.find((r) => r.id === C1), c2 = allCfg.find((r) => r.id === C2);
ok(c1.config.host === 'files.example.com' && c1.config.auth_method === 'password' && c1.config.username === 'u', 'host / username / auth_method kept');
ok(c2.config.auth.token_url === 'https://x/oauth' && c2.config.__wizard.connected === true, 'token_url and wizard state kept');
ok(c1.secret_hints.password === 'pending' && c2.secret_hints['auth.api_key'] === 'pending', 'hints mark secrets as saved (pending seal)');
const inbox = await q(`SELECT connector_id, key_path FROM connector_private.secret_inbox WHERE connector_id IN ('${C1}','${C2}','${CB}') ORDER BY key_path`);
ok(inbox.length === 4 && inbox.map((r) => r.key_path).join(',') === 'auth.api_key,connection_string,password,signing_secret', 'inbox holds the 4 secrets for sealing');

const as = async (uid, sql) => {
  await db.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${uid ?? ''}', false);`);
  try { return await db.query(sql); } finally { await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', false);`); }
};
const denied = async (p) => { try { const r = await p; return r.affectedRows === 0; } catch (e) { return /row-level security|permission denied/.test(e.message); } };

let r = await as(VIEW, `SELECT id FROM connectors ORDER BY id`);
ok(r.rows.filter((x) => [C1, C2].includes(x.id)).length === 2 && !r.rows.some((x) => x.id === CB), 'viewer (member, no connectors.manage) reads own workspace connectors');
ok(await denied(as(VIEW, `UPDATE connectors SET name = 'x' WHERE id = '${C1}'`)), 'viewer cannot update');
ok(await denied(as(VIEW, `INSERT INTO connectors (tenant_id, name, connector_type, direction) VALUES ('${A}','v','webhook','inbound')`)), 'viewer cannot insert');
ok(await denied(as(VIEW, `DELETE FROM connectors WHERE id = '${C1}'`)), 'viewer cannot delete');
r = await as(UB, `SELECT id FROM connectors`);
ok(r.rows.some((x) => x.id === CB) && !r.rows.some((x) => [C1, C2].includes(x.id)), 'tenant B sees only its own connector');
ok(await denied(as(UB, `UPDATE connectors SET name = 'x' WHERE id = '${C1}'`)), 'tenant B admin cannot update tenant A');

r = await as(MGR, `UPDATE connectors SET config = config || '{"password":"new-pass","private_key":"-----BEGIN"}' WHERE id = '${C1}'`);
ok(r.affectedRows === 1, 'manager can update');
const after = (await q(`SELECT config FROM connectors WHERE id = '${C1}'`))[0].config;
ok(!JSON.stringify(after).match(/new-pass|BEGIN/), 'manager update with secrets: config scrubbed by trigger');
r = await as(MGR, `INSERT INTO connectors (tenant_id, name, connector_type, direction, config) VALUES ('${A}','New API','rest_api','inbound','{"url":"https://api.example.com","bearer_token":"tok-9"}') RETURNING id, config`);
ok(r.rows.length === 1 && !JSON.stringify(r.rows[0].config).includes('tok-9'), 'manager insert with secret: config scrubbed');
const newId = r.rows[0].id;
ok((await q(`SELECT count(*)::int n FROM connector_private.secret_inbox WHERE connector_id = $1`, [newId]))[0].n === 1, 'insert secret queued in inbox (after-insert path)');
ok(await denied(as(VIEW, `INSERT INTO connector_links (tenant_id, name, source_connector_id, target_connector_id, bridge_schema) VALUES ('${A}','l','${C1}','${C2}','s')`)), 'viewer cannot create links');

ok(await denied(as(MGR, `SELECT * FROM connector_secrets`)), 'manager cannot read sealed secrets table');
ok(await denied(as(MGR, `SELECT * FROM connector_private.secret_inbox`)), 'manager cannot read the inbox');
ok(await denied(as(MGR, `SELECT * FROM public.connector_take_secret_inbox(10)`)), 'signed-in user cannot take the inbox');
ok(await denied(as(MGR, `SELECT public.connector_store_sealed('${C1}','password','mbs1.x.y','••••ss')`)), 'signed-in user cannot store sealed values');

const taken = await q(`SELECT * FROM public.connector_take_secret_inbox(100)`);
ok(taken.length >= 6, `service path takes inbox (${taken.length})`);
await q(`SELECT public.connector_store_sealed('${C1}','password','mbs1.aaa.bbb','••••ass')`);
ok((await q(`SELECT secret_hints->>'password' h FROM connectors WHERE id='${C1}'`))[0].h === '••••ass', 'stored seal updates the hint');
let bad = false; try { await q(`SELECT public.connector_store_sealed('${C1}','password','plaintext!','x')`); } catch { bad = true; }
ok(bad, 'only sealed (mbs1.) values can be stored');

const runs = await q(`SELECT connector_id, tenant_id FROM connector_runs ORDER BY connector_id`);
ok(runs.every((x) => x.tenant_id), 'connector_runs backfilled with tenant_id');
r = await as(VIEW, `SELECT connector_id FROM connector_runs`);
ok(r.rows.length >= 1 && !r.rows.some((x) => x.connector_id === CB), 'member reads only own workspace runs');
ok(await denied(as(MGR, `INSERT INTO connector_runs (connector_id, status) VALUES ('${C1}','success')`)), 'members cannot write runs');
await q(`INSERT INTO connector_runs (connector_id, tenant_id, status) VALUES ('${C1}','${B}','success')`);
ok((await q(`SELECT count(*)::int n FROM connector_runs WHERE connector_id='${C1}' AND tenant_id='${B}'`))[0].n === 0, 'run tenant_id always taken from the connector, not the caller');

const count = (await q(readFileSync('supabase/sql/tools/connectors_secret_scan.sql', 'utf8')))[0];
ok(Number(count.rows_with_secret_keys) === 0, 'read-only scan query reports 0 rows with secret keys after 160');

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
