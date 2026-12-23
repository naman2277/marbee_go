// Build the numbered chain on PGlite (dry-run stand-ins), then run 120 (twice). Proves, for the assets,
// form-uploads, cdn-public and landing-pages buckets (TD-40): a signed-in user reads / writes / deletes
// only objects inside their own workspace folder, signed-out callers cannot list anything, and the
// one-row check reports 16 scoped policies and none unscoped.
// Run: node supabase/tests/sql/120_storage_isolation.test.mjs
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
const files = readdirSync('supabase/sql').filter((f) => /^\d+_.*\.sql$/.test(f) && !/^0[03]_/.test(f))
  .sort((a, b) => num(a) - num(b) || a.localeCompare(b));
for (const f of files.filter((f) => num(f) < 120)) {
  try { await db.exec(strip(readFileSync(`supabase/sql/${f}`, 'utf8'))); }
  catch (e) { console.log(`(skipped ${f} on PGlite: ${e.message.split('\n')[0]})`); }
}
// As on Supabase: signed-in and signed-out roles have table rights on storage.objects; RLS decides.
await db.exec(`GRANT USAGE ON SCHEMA storage TO anon, authenticated;
  GRANT SELECT, INSERT, UPDATE, DELETE ON storage.objects TO anon, authenticated;`);

// Line endings differ between checkouts (CRLF on Windows); the check below is found by its text.
const s120 = strip(readFileSync('supabase/sql/120_storage_buckets_tenant_isolation.sql', 'utf8')).replace(/\r\n/g, '\n');
await db.exec(s120);
await db.exec(s120);
ok(true, '120 runs (twice)');

const A = 'aaaaaaaa-0000-0000-0000-00000000000a', B = 'bbbbbbbb-0000-0000-0000-00000000000b';
const UA = 'a1a1a1a1-0000-0000-0000-0000000000a1', UB = 'b1b1b1b1-0000-0000-0000-0000000000b1';
await db.exec(`
  INSERT INTO tenants (id, name, slug) VALUES ('${A}','A','tenant-a'), ('${B}','B','tenant-b') ON CONFLICT DO NOTHING;
  INSERT INTO auth.users (id, email) VALUES ('${UA}','a@test'), ('${UB}','b@test') ON CONFLICT DO NOTHING;
  INSERT INTO roles (id, tenant_id, name, slug) VALUES ('${A.slice(0, 35)}1','${A}','Admin','admin-a'), ('${B.slice(0, 35)}1','${B}','Admin','admin-b') ON CONFLICT DO NOTHING;
  INSERT INTO tenant_users (tenant_id, user_id, role_id, status) VALUES ('${A}','${UA}','${A.slice(0, 35)}1','active'), ('${B}','${UB}','${B.slice(0, 35)}1','active') ON CONFLICT DO NOTHING;
`);
const BUCKETS = ['assets', 'form-uploads', 'cdn-public', 'landing-pages'];
for (const b of BUCKETS) {
  await db.exec(`INSERT INTO storage.objects (bucket_id, name) VALUES
    ('${b}', '${A}/x/a.png'), ('${b}', '${B}/x/b.png'), ('${b}', 'workflow-samples/j/old.csv')`);
}

const as = async (role, uid, sql) => {
  await db.exec(`SET ROLE ${role}; SELECT set_config('request.jwt.claim.sub', '${uid ?? ''}', false);`);
  try { return await db.query(sql); } finally { await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', false);`); }
};
const rejects = async (p) => { try { await p; return false; } catch (e) { return /row-level security/.test(e.message); } };

for (const b of BUCKETS) {
  let r = await as('authenticated', UA, `SELECT name FROM storage.objects WHERE bucket_id = '${b}' ORDER BY name`);
  ok(r.rows.length === 1 && r.rows[0].name === `${A}/x/a.png`, `${b}: user A lists ONLY tenant A's objects`);
  ok(await rejects(as('authenticated', UA, `INSERT INTO storage.objects (bucket_id, name) VALUES ('${b}', '${B}/evil.png')`)),
    `${b}: user A cannot upload into tenant B's folder`);
  ok(await rejects(as('authenticated', UA, `INSERT INTO storage.objects (bucket_id, name) VALUES ('${b}', 'loose.png')`)),
    `${b}: user A cannot upload outside any workspace folder`);
  ok(await rejects(as('authenticated', UA, `INSERT INTO storage.objects (bucket_id, name) VALUES ('${b}', 'avatars/${UA}/1.png')`)),
    `${b}: old avatars/<user>/ path is refused`);
  r = await as('authenticated', UA, `INSERT INTO storage.objects (bucket_id, name) VALUES ('${b}', '${A}/new/ok.png') RETURNING id`);
  ok(r.rows.length === 1, `${b}: user A CAN upload into its own folder`);
  r = await as('authenticated', UA, `UPDATE storage.objects SET metadata = '{"x":1}' WHERE bucket_id = '${b}' AND name = '${A}/x/a.png' RETURNING id`);
  ok(r.rows.length === 1, `${b}: user A CAN overwrite its own object (upsert)`);
  r = await as('authenticated', UA, `UPDATE storage.objects SET metadata = '{"x":1}' WHERE bucket_id = '${b}' AND name LIKE '${B}/%' RETURNING id`);
  ok(r.rows.length === 0, `${b}: user A cannot overwrite tenant B's object`);
  ok(await rejects(as('authenticated', UA, `UPDATE storage.objects SET name = '${B}/moved.png' WHERE bucket_id = '${b}' AND name = '${A}/new/ok.png'`)),
    `${b}: user A cannot move its object into tenant B's folder`);
  r = await as('authenticated', UA, `DELETE FROM storage.objects WHERE bucket_id = '${b}' AND name NOT LIKE '${A}/%' RETURNING id`);
  ok(r.rows.length === 0, `${b}: user A cannot delete tenant B's or loose objects`);
  r = await as('authenticated', UB, `DELETE FROM storage.objects WHERE bucket_id = '${b}' AND name = '${B}/x/b.png' RETURNING id`);
  ok(r.rows.length === 1, `${b}: user B CAN delete its own object`);
  r = await as('anon', null, `SELECT name FROM storage.objects WHERE bucket_id = '${b}'`);
  ok(r.rows.length === 0, `${b}: signed-out caller cannot list any object`);
  ok(await rejects(as('anon', null, `INSERT INTO storage.objects (bucket_id, name) VALUES ('${b}', '${A}/anon.png')`)),
    `${b}: signed-out caller cannot upload`);
}

// Other buckets are untouched by 120 (files keeps its sql/119 policies).
const files119 = await db.query(`SELECT count(*)::int AS n FROM pg_policies WHERE schemaname='storage' AND policyname LIKE 'files_tenant_%'`);
ok(files119.rows[0].n === 4, 'files bucket policies from 119 are untouched');

// The one-row check at the end of 120.
const check = s120.slice(s120.lastIndexOf('SELECT\n  (SELECT count(*) FROM pg_policies'));
const c = (await db.query(check)).rows[0];
ok(Number(c.bucket_policies) === 16, `check: 16 bucket policies (got ${c.bucket_policies})`);
ok(Number(c.unscoped_policies) === 0, `check: 0 unscoped policies (got ${c.unscoped_policies})`);
ok(Number(c.anon_policies) === 0, `check: 0 policies for signed-out callers (got ${c.anon_policies})`);
ok(c.objects_outside_workspaces && Number(c.objects_outside_workspaces['form-uploads']) === 1,
  'check: counts the old workflow-samples object outside any workspace');

console.log(failures === 0 ? '\nALL PASSED' : `\n${failures} FAILED`);
process.exit(failures ? 1 : 0);
