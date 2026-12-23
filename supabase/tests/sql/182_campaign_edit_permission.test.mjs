// 182 on PGlite: view-only members cannot change campaigns, journeys, versions or folders; editors can; workspaces stay apart.
// Shows the gap first (before 182), then that it is closed, survives a re-run of 181, and that the rollback works.
// Run: node supabase/tests/sql/182_campaign_edit_permission.test.mjs
import { readFileSync } from 'node:fs';
import { setup } from './_journey_harness.mjs';

const T = await setup();
const { ok, db, one, as, A, B, UA, UV, UB } = T;
const sql = readFileSync('supabase/sql/182_campaign_edit_permission.sql', 'utf8').replace(/\r\n/g, '\n');
await db.exec('GRANT ALL ON journeys, journey_versions, journey_folders TO authenticated, anon, service_role');

// UV = view only. UE = a custom role with journeys.write but not publish. UP = publish but not write.
const role = async (uid, rid, slug, perms) => {
  await db.query('INSERT INTO auth.users (id, email) VALUES ($1, $2) ON CONFLICT DO NOTHING', [uid, `${slug}@test`]);
  await db.query('INSERT INTO roles (id, tenant_id, name, slug) VALUES ($1, $2, $3, $3)', [rid, A, slug]);
  await db.query('INSERT INTO role_permissions (role_id, permission_id) SELECT $1, id FROM permissions WHERE slug = ANY($2)', [rid, perms]);
  await db.query("INSERT INTO tenant_users (tenant_id, user_id, role_id, status) VALUES ($1, $2, $3, 'active')", [A, uid, rid]);
};
const UE = 'a3a3a3a3-0000-0000-0000-0000000000a3', UP = 'a4a4a4a4-0000-0000-0000-0000000000a4';
await role(UE, 'aaaaaaaa-0000-0000-0000-0000000000a3', 'editor', ['journeys.read', 'journeys.write']);
await role(UP, 'aaaaaaaa-0000-0000-0000-0000000000a4', 'publisher', ['journeys.read', 'journeys.publish']);
await db.query("INSERT INTO role_permissions (role_id, permission_id) SELECT 'aaaaaaaa-0000-0000-0000-0000000000a2', id FROM permissions WHERE slug = 'journeys.read' ON CONFLICT DO NOTHING");
// The viewer of A is an editor (admin) in B.
await db.query("INSERT INTO tenant_users (tenant_id, user_id, role_id, status) VALUES ($1, $2, 'bbbbbbbb-0000-0000-0000-0000000000b1', 'active')", [B, UV]);

let n = 0;
const campaign = (tenant = A) => one("INSERT INTO journeys (tenant_id, environment, name, status, settings) VALUES ($1,'production',$2,'draft','{\"journey_type\":\"campaign\"}') RETURNING id", [tenant, `Campaign ${++n}`]);
const version = (j) => one("INSERT INTO journey_versions (journey_id, version_number, canvas_json) VALUES ($1,1,'{}') RETURNING id", [j]);
const folder = (tenant = A) => one("INSERT INTO journey_folders (tenant_id, path, name) VALUES ($1,$2,$2) RETURNING id", [tenant, `/f${++n}`]);
/** Rows changed; -1 = refused with a row-level security error. */
const n_ = async (uid, s, p) => { try { return (await as(uid, `${s} RETURNING id`, p)).length; } catch (e) { if (/row-level security/.test(e.message)) return -1; throw e; } };
const newCampaign = (uid, tenant = A, type = 'campaign') => n_(uid, 'INSERT INTO journeys (tenant_id, environment, name, settings) VALUES ($1,\'production\',$2,$3)', [tenant, `New ${++n}`, JSON.stringify({ journey_type: type })]);

const c = await campaign(), v = await version(c), f = await folder(), cB = await campaign(B);

// ---- before
ok(await n_(UV, "UPDATE journeys SET description='x' WHERE id=$1", [c]) === 1 && await newCampaign(UV) === 1, 'before 182: a view-only member can change and create campaigns (the gap)');

const rows = await db.exec(sql); await db.exec(sql);
ok(Number(rows.at(-1).rows[0].edit_rules) === 9, '182 runs (twice); its check counts 9 rules');
ok(rows.at(-1).rows[0].members_who_lose_editing['tenant-a'] === 2 && !rows.at(-1).rows[0].members_who_lose_editing['tenant-b'], 'the check counts the members who lose editing', rows.at(-1).rows[0]);

const suite = async (tag) => {
  for (const [uid, who] of [[UV, 'view-only member'], [UP, 'member who may publish but not edit']]) {
    ok(await newCampaign(uid) === -1 && await newCampaign(uid, A, 'flow') === -1, `${tag}${who}: cannot create a campaign or journey`);
    ok(await n_(uid, "UPDATE journeys SET name='hacked', status='published' WHERE id=$1", [c]) === 0, `${tag}${who}: cannot change or activate a campaign`);
    ok(await n_(uid, 'DELETE FROM journeys WHERE id=$1', [c]) === 0, `${tag}${who}: cannot delete a campaign`);
    ok(await n_(uid, "INSERT INTO journey_versions (journey_id, version_number, canvas_json) VALUES ($1,99,'{}')", [c]) === -1
      && await n_(uid, `UPDATE journey_versions SET canvas_json='{"x":1}' WHERE id=$1`, [v]) === 0 && await n_(uid, 'DELETE FROM journey_versions WHERE id=$1', [v]) === 0, `${tag}${who}: cannot add, change or delete a canvas`);
    ok(await n_(uid, "INSERT INTO journey_folders (tenant_id, path, name) VALUES ($1,'/evil','evil')", [A]) === -1
      && await n_(uid, "UPDATE journey_folders SET name='evil' WHERE id=$1", [f]) === 0 && await n_(uid, 'DELETE FROM journey_folders WHERE id=$1', [f]) === 0, `${tag}${who}: cannot add, rename or delete a folder`);
    ok((await as(uid, 'SELECT 1 FROM journeys WHERE id=$1', [c])).length === 1 && (await as(uid, 'SELECT 1 FROM journey_versions WHERE id=$1', [v])).length === 1
      && (await as(uid, 'SELECT 1 FROM journey_folders WHERE id=$1', [f])).length === 1, `${tag}${who}: still sees everything`);
  }
};
await suite('');
ok((await db.query('SELECT name FROM journeys WHERE id=$1', [c])).rows[0].name.startsWith('Campaign'), 'the campaign is unchanged');

// ---- editors
for (const [uid, who] of [[UE, 'editor'], [UA, 'workspace admin']]) {
  const j = await campaign(), jv = await version(j), jf = await folder();
  ok(await newCampaign(uid) === 1 && await n_(uid, "UPDATE journeys SET status='paused', folder_path='/f1' WHERE id=$1", [j]) === 1
    && await n_(uid, `UPDATE journey_versions SET canvas_json='{"x":1}' WHERE id=$1`, [jv]) === 1 && await n_(uid, "INSERT INTO journey_versions (journey_id, version_number, canvas_json) VALUES ($1,2,'{}')", [j]) === 1
    && await n_(uid, "INSERT INTO journey_folders (tenant_id, path, name) VALUES ($1,$2,'ok')", [A, `/ok${++n}`]) === 1 && await n_(uid, "UPDATE journey_folders SET name='ok2' WHERE id=$1", [jf]) === 1
    && await n_(uid, 'DELETE FROM journey_folders WHERE id=$1', [jf]) === 1 && await n_(uid, 'DELETE FROM journey_versions WHERE id=$1', [jv]) === 1 && await n_(uid, 'DELETE FROM journeys WHERE id=$1', [j]) === 1,
  `${who}: creates, edits, pauses, files and deletes campaigns as before`);
}

// ---- workspaces
ok(await n_(UE, "UPDATE journeys SET name='x' WHERE id=$1", [cB]) === 0 && await newCampaign(UE, B) === -1 && await n_(UB, "UPDATE journeys SET name='x' WHERE id=$1", [c]) === 0, 'editors reach only their own workspace');
ok(await n_(UV, "UPDATE journeys SET description='mine' WHERE id=$1", [cB]) === 1, 'a member of two workspaces edits where they are an editor');
ok(await n_(UV, 'UPDATE journeys SET tenant_id=$2 WHERE id=$1', [c, B]) === 0, '… and cannot take a campaign out of the one where they only view');
ok(await n_(null, "UPDATE journeys SET name='x' WHERE id=$1", [c]) === 0 && await newCampaign(null) === -1, 'signed out: nothing');
await db.exec("SET ROLE service_role"); const srv = (await db.query("UPDATE journeys SET description='worker' WHERE id=$1 RETURNING id", [c])).rows.length; await db.exec('RESET ROLE');
ok(srv === 1, 'edge functions (service role) are not affected');

// ---- 181 again, rollback
await db.exec(readFileSync('supabase/sql/181_journey_engine.sql', 'utf8'));
await suite('after running 181 again · ');
await db.exec(sql.split('\n').filter((l) => l.startsWith('--ROLLBACK')).map((l) => l.slice(10)).join('\n'));
ok(await n_(UV, "UPDATE journeys SET description='y' WHERE id=$1", [c]) === 1 && Number(await one("SELECT count(*) FROM pg_policies WHERE policyname LIKE 'journey\\_edit\\_%'")) === 6, 'rollback removes only the rules of 182');

T.finish();
