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
const sql = readFileSync('supabase/sql/170_one_click_campaign_drafts.sql', 'utf8');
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
  as(uid, `INSERT INTO one_click_campaign_drafts (tenant_id, environment, channel, name, folder_path) VALUES ($1,'production',$2,$3,$4) RETURNING *`, [tenant, channel, name, folder]).then((r) => r.rows[0]);
const folderOp = (op, path, name = null) => as(UA, `SELECT web_push_folder_save($1,'production',$2,$3,$4)`, [A, op, path, name]);
const pathOf = async (id) => (await db.query('SELECT folder_path FROM one_click_campaign_drafts WHERE id=$1', [id])).rows[0]?.folder_path;

const d = await add(UA);
ok(d.created_by === UA && d.folder_path === '/', 'an admin saves a draft, author recorded by the server');
ok((await as(UV, 'SELECT id FROM one_click_campaign_drafts')).rows.length === 1, 'any member of the workspace can read it');
ok((await as(UB, 'SELECT id FROM one_click_campaign_drafts')).rows.length === 0, 'another workspace sees nothing');
ok(await fails(as(null, 'SELECT id FROM one_click_campaign_drafts')), 'signed-out visitors are refused');
ok(await fails(add(UV)), 'a viewer cannot create');
ok((await as(UV, `UPDATE one_click_campaign_drafts SET name='x' WHERE id=$1 RETURNING id`, [d.id])).rows.length === 0, 'a viewer cannot edit');
ok((await as(UV, 'DELETE FROM one_click_campaign_drafts WHERE id=$1 RETURNING id', [d.id])).rows.length === 0, 'a viewer cannot delete');
ok(await fails(add(UB, { tenant: A })), 'another workspace cannot create here');
ok((await as(UB, `UPDATE one_click_campaign_drafts SET name='x' WHERE id=$1 RETURNING id`, [d.id])).rows.length === 0
  && (await as(UB, 'DELETE FROM one_click_campaign_drafts WHERE id=$1 RETURNING id', [d.id])).rows.length === 0, 'another workspace cannot edit or delete');
ok(await fails(as(UA, 'UPDATE one_click_campaign_drafts SET tenant_id=$1 WHERE id=$2', [B, d.id])), 'a draft cannot be moved to another workspace');
ok(await fails(as(UA, `INSERT INTO one_click_campaign_drafts (tenant_id, environment, channel, name, created_by) VALUES ($1,'production','sms','x',$2)`, [A, UB])), 'the author cannot be forged');
ok(await fails(add(UA, { channel: 'web_push' })) && await fails(add(UA, { name: '  ' })), 'web push and blank names are refused');
ok(await fails(add(UA, { folder: '/nope' })), 'the folder must exist');

for (const [p, n] of [['/', 'sale'], ['/sale', 'diwali'], ['/sale/diwali', 'day1'], ['/', 'sales']]) await folderOp('create', p, n);
const top = await add(UA, { folder: '/sale' }), deep = await add(UA, { folder: '/sale/diwali/day1' }), other = await add(UA, { folder: '/sales' });
await as(UB, `SELECT web_push_folder_save($1,'production','create','/','sale')`, [B]);
const foreign = await add(UB, { tenant: B, folder: '/sale' });
await folderOp('rename', '/sale', 'festive');
ok(await pathOf(top.id) === '/festive' && await pathOf(deep.id) === '/festive/diwali/day1', 'drafts follow a folder rename at every level');
ok(await pathOf(other.id) === '/sales' && await pathOf(foreign.id) === '/sale', 'similar names and other workspaces are untouched');
await folderOp('delete', '/festive/diwali');
ok(await pathOf(deep.id) === '/festive', 'deleting a folder moves drafts from all levels up to its parent');
await folderOp('delete', '/festive');
ok(await pathOf(top.id) === '/' && await pathOf(deep.id) === '/' && await pathOf(foreign.id) === '/sale', 'deleting a top folder keeps its drafts at the top level');
ok((await as(UA, 'DELETE FROM one_click_campaign_drafts WHERE id=$1 RETURNING id', [d.id])).rows.length === 1, 'an admin deletes a draft');

console.log(failures ? `\n${failures} FAILED` : '\nAll passed');
process.exit(failures ? 1 : 0);
