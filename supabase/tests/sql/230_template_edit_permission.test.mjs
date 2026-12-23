// 230 on PGlite: view-only members cannot create, change or delete templates; editors and admins can; workspaces stay apart.
// Shows the gap first, then that it is closed, that reading still works, and that the rollback works.
// Run: node supabase/tests/sql/230_template_edit_permission.test.mjs
import { readFileSync } from 'node:fs';
import { setup } from './_journey_harness.mjs';

const T = await setup();
const { ok, db, one, as, A, B, UA, UV, UB } = T;
const file = (f) => readFileSync(`supabase/sql/${f}`, 'utf8').replace(/\r\n/g, '\n');
if (!(await db.query("SELECT to_regclass('public.content_templates') r")).rows[0].r) {
  for (const f of ['33_content_templates.sql', '34_content_templates_channels.sql']) await db.exec(file(f));
}
await db.exec('GRANT ALL ON content_templates TO authenticated, anon, service_role');
const sql = file('230_template_edit_permission.sql');
await db.query("INSERT INTO permissions (slug, name) SELECT 'content.manage', 'Manage content' WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE slug = 'content.manage')").catch(() => {});
const UE = 'a3a3a3a3-0000-0000-0000-0000000000a3', RE = 'aaaaaaaa-0000-0000-0000-0000000000a3';
await db.query('INSERT INTO auth.users (id, email) VALUES ($1, $2) ON CONFLICT DO NOTHING', [UE, 'editor@test']);
await db.query("INSERT INTO roles (id, tenant_id, name, slug) VALUES ($1, $2, 'content-editor', 'content-editor')", [RE, A]);
await db.query("INSERT INTO role_permissions (role_id, permission_id) SELECT $1, id FROM permissions WHERE slug = 'content.manage'", [RE]);
await db.query("INSERT INTO tenant_users (tenant_id, user_id, role_id, status) VALUES ($1, $2, $3, 'active')", [A, UE, RE]);

let n = 0;
const make = (tenant = A) => one("INSERT INTO content_templates (tenant_id, environment, name, slug, channel, content) VALUES ($1,'production',$2,$2,'sms','{\"message\":\"hi\"}') RETURNING id", [tenant, `qa-${++n}`]);
/** Rows changed; -1 = refused by row-level security. */
const n_ = async (uid, s, p) => { try { return (await as(uid, `${s} RETURNING id`, p)).length; } catch (e) { if (/row-level security/.test(e.message)) return -1; throw e; } };
const add = (uid, tenant = A) => n_(uid, "INSERT INTO content_templates (tenant_id, environment, name, slug, channel, content) VALUES ($1,'production',$2,$2,'sms','{}')", [tenant, `new-${++n}`]);
const edit = (uid, id) => n_(uid, "UPDATE content_templates SET name='changed' WHERE id=$1", [id]);
const del = (uid, id) => n_(uid, 'DELETE FROM content_templates WHERE id=$1', [id]);
const sees = async (uid, id) => (await as(uid, 'SELECT 1 FROM content_templates WHERE id=$1', [id])).length;

const a = await make(), b = await make(B);
ok(await edit(UV, a) === 1 && await add(UV) === 1, 'before 230: a view-only member can change and create templates (the gap)');
const rows = await db.exec(sql); await db.exec(sql);
ok(Number(rows.at(-1).rows[0].edit_rules) === 3, '230 runs twice; its check counts 3 rules');
ok(rows.at(-1).rows[0].members_who_lose_editing['tenant-a'] === 1, 'the check counts the members who lose editing', rows.at(-1).rows[0]);
ok(await add(UV) === -1 && await edit(UV, a) === 0 && await del(UV, a) === 0, 'view-only member: cannot create, change or delete');
ok(await sees(UV, a) === 1, 'view-only member: still reads templates');
for (const [uid, who] of [[UA, 'workspace admin'], [UE, 'content editor']]) {
  const t = await make();
  ok(await add(uid) === 1 && await edit(uid, t) === 1 && await del(uid, t) === 1, `${who}: creates, changes and deletes as before`);
}
ok(await sees(UA, b) === 0 && await edit(UA, b) === 0 && await del(UA, b) === 0 && await add(UA, B) === -1, 'workspace A cannot see, change, delete or add in workspace B');
ok(await n_(UE, 'UPDATE content_templates SET tenant_id=$2 WHERE id=$1', [a, B]) === -1, 'a template cannot be moved into another workspace');
ok(await sees(UB, a) === 0 && await edit(UB, a) === 0, 'workspace B cannot see or change a template of A');
await db.exec(sql.split('\n').filter((l) => l.startsWith('--ROLLBACK ')).map((l) => l.slice(11)).join('\n'));
ok(await edit(UV, a) === 1 && await sees(UB, a) === 0, 'rollback: editing is back as before, workspaces still apart');
T.finish();
