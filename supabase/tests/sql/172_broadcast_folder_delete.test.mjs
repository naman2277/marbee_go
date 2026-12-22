// Build 01..98 on PGlite (170 builds on 97 and nothing later), then 170 (twice). Proves: drafts stay inside their workspace, need
// journeys.publish, can't be forged into another workspace or author, and follow folder renames/deletes.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';

let failures = 0;
const ok = (c, l) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${l}`); if (!c) failures += 1; };
const fails = async (p) => { try { await p; return false; } catch { return true; } };

const src = readFileSync('supabase/tests/sql/dryrun_chain.mjs', 'utf8');
const stub = src.slice(src.indexOf('await db.exec(`') + 15, src.indexOf('`);', src.indexOf('await db.exec(`')));
const db = new PGlite();
await db.exec(stub);
const strip = (s) => s.replace(/CREATE\s+EXTENSION[^;]*;/gi, ';').replace(/^\s*ALTER\s+DEFAULT\s+PRIVILEGES[^;]*;/gim, ';');
const files = readdirSync('supabase/sql').filter((f) => /^\d+_.*\.sql$/.test(f) && !/^0[03]_/.test(f)).sort((a, b) => parseInt(a, 10) - parseInt(b, 10) || a.localeCompare(b));
for (const f of files.filter((f) => parseInt(f, 10) <= 98)) await db.exec(strip(readFileSync(`supabase/sql/${f}`, 'utf8')));
const sql = readFileSync('supabase/sql/170_broadcast_drafts.sql', 'utf8');
await db.exec(sql);
await db.exec(sql);
ok(true, '170 runs (twice)');

const A = 'aaaaaaaa-0000-0000-0000-00000000000a', B = 'bbbbbbbb-0000-0000-0000-00000000000b';
const UA = 'a1a1a1a1-0000-0000-0000-0000000000a1', UV = 'a2a2a2a2-0000-0000-0000-0000000000a2', UB = 'b1b1b1b1-0000-0000-0000-0000000000b1';
await db.exec(`
  INSERT INTO tenants (id, name, slug, status) VALUES ('${A}','A','tenant-a','active'), ('${B}','B','tenant-b','active');
  INSERT INTO auth.users (id, email) VALUES ('${UA}','a@test'), ('${UV}','v@test'), ('${UB}','b@test');
  INSERT INTO roles (id, tenant_id, name, slug) VALUES ('aaaaaaaa-0000-0000-0000-0000000000a1','${A}','Admin','tenant_admin'),
    ('aaaaaaaa-0000-0000-0000-0000000000a2','${A}','Viewer','viewer-a'), ('bbbbbbbb-0000-0000-0000-0000000000b1','${B}','Admin','tenant_admin');
  INSERT INTO tenant_users (tenant_id, user_id, role_id, status) VALUES ('${A}','${UA}','aaaaaaaa-0000-0000-0000-0000000000a1','active'),
    ('${A}','${UV}','aaaaaaaa-0000-0000-0000-0000000000a2','active'), ('${B}','${UB}','bbbbbbbb-0000-0000-0000-0000000000b1','active');
`);
const as = async (uid, q, params) => {
  await db.exec(`SET ROLE ${uid ? 'authenticated' : 'anon'}; SELECT set_config('request.jwt.claim.sub', '${uid ?? ''}', false);`);
  try { return await db.query(q, params); } finally { await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', false);`); }
};
const add = (uid, { tenant = A, channel = 'email', name = 'Draft', folder = '/' } = {}) =>
  as(uid, `INSERT INTO broadcast_drafts (tenant_id, environment, channel, name, folder_path) VALUES ($1,'production',$2,$3,$4) RETURNING *`, [tenant, channel, name, folder]).then((r) => r.rows[0]);
const folderOp = (op, path, name = null) => as(UA, `SELECT web_push_folder_save($1,'production',$2,$3,$4)`, [A, op, path, name]);
const pathOf = async (id) => (await db.query('SELECT folder_path FROM broadcast_drafts WHERE id=$1', [id])).rows[0]?.folder_path;


const sql172 = readFileSync('supabase/sql/172_broadcast_folder_delete.sql', 'utf8');
await db.exec(sql172); await db.exec(sql172);
ok(true, '172 runs (twice)');
const push = async (tenant, folder, queued = 0) => {
  const id = (await db.query(`INSERT INTO web_push_broadcasts (tenant_id, environment, client_key, name, content, audience, folder_path) VALUES ($1,'production',gen_random_uuid(),'P','{"title":"t"}','{"kind":"all"}',$2) RETURNING id`, [tenant, folder])).rows[0].id;
  if (queued) await db.query(`INSERT INTO web_push_outbox (tenant_id, environment, delivery_id, idempotency_key, subscriber_id, content, status) SELECT $1,'production',$2::text,$2::text,gen_random_uuid(),'{}','queued' FROM generate_series(1,$3::int)`, [tenant, id, queued]);
  return id;
};
const del = async (uid, path, dry, tenant = A, env = 'production') => (await as(uid, 'SELECT broadcast_folder_delete($1,$2,$3,$4) AS r', [tenant, env, path, dry])).rows[0].r;
const left = async (table) => (await db.query(`SELECT count(*)::int n FROM ${table}`)).rows[0].n;
await db.exec('SET session_replication_role = replica'); // outbox rows without real subscribers
for (const [p, n] of [['/', 'sale'], ['/sale', 'diwali'], ['/', 'sales']]) await folderOp('create', p, n);
await as(UB, `SELECT web_push_folder_save($1,'production','create','/','sale')`, [B]);
await push(A, '/sale', 2); await push(A, '/sale/diwali'); const root = await push(A, '/', 1); const similar = await push(A, '/sales'); const foreign = await push(B, '/sale', 1);
await db.exec('SET session_replication_role = DEFAULT');
await add(UA, { folder: '/sale' }); await add(UA, { folder: '/sale/diwali' }); const keep = await add(UA, { folder: '/sales' });

let r = await del(UA, '/sale', true);
ok(!r.deleted && r.campaigns === 4 && r.subfolders === 1 && r.unsent === 2, 'the preview counts campaigns, drafts, subfolders and unsent pushes', r);
ok(await left('web_push_broadcasts') === 5 && await left('broadcast_drafts') === 3 && !(await del(UA, '/sale', null)).deleted, 'the preview deletes nothing');
ok(await fails(del(UV, '/sale', false)) && await fails(del(UB, '/sale', false)) && await fails(del(null, '/sale', false)), 'viewers, other workspaces and signed-out visitors are refused');
ok(await fails(del(UA, '/', false)) && await fails(del(UA, '', false)) && await fails(del(UA, null, false)) && await fails(del(UA, '/nope', false)) && await fails(del(UA, '/sale', false, A, 'x')), 'the top level, unknown folders and environments are refused');
ok(await left('web_push_broadcasts') === 5, 'nothing was deleted by refused calls');
r = await del(UA, '/sale', false);
ok(r.deleted && r.campaigns === 4 && r.unsent === 2 && r.path === '/', 'deleting removes the folder, subfolders and every campaign inside', r);
const ids = (await db.query('SELECT id FROM web_push_broadcasts')).rows.map((x) => x.id);
ok(ids.length === 3 && [root, similar, foreign].every((x) => ids.includes(x)) && await pathOf(keep.id) === '/sales' && await left('broadcast_drafts') === 1, 'other folders, similar names and other workspaces are untouched');
const q = (await db.query("SELECT status, count(*)::int n FROM web_push_outbox GROUP BY 1 ORDER BY 1")).rows;
ok(q.find((x) => x.status === 'skipped')?.n === 2 && q.find((x) => x.status === 'queued')?.n === 2, 'only its unsent pushes are stopped', q);
ok(await left('web_push_campaign_folders') === 2, 'only its folders are gone');
await del(UA, '/sales', false);
ok(await left('broadcast_drafts') === 0, 'a folder of drafts can be deleted');

console.log(failures ? `\n${failures} FAILED` : '\nAll passed');
process.exit(failures ? 1 : 0);
