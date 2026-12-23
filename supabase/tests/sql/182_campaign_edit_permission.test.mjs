// 182 on PGlite: view-only members cannot change campaigns, journeys, versions or folders; editors can; workspaces stay apart.
// Shows the gap first (before 182), then that it is closed, survives a re-run of 181, and that the rollback works.
// Run: node supabase/tests/sql/182_campaign_edit_permission.test.mjs
import { readFileSync } from 'node:fs';
import { setup } from './_journey_harness.mjs';

const T = await setup();
const { ok, db, one, as, A, B, UA, UV, UB } = T;
const sql = readFileSync('supabase/sql/182_campaign_edit_permission.sql', 'utf8').replace(/\r\n/g, '\n');
await db.exec('GRANT ALL ON journeys, journey_versions, journey_folders, data_jobs, data_job_versions, data_job_runs TO authenticated, anon, service_role');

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
const UD = 'a5a5a5a5-0000-0000-0000-0000000000a5';
await role(UD, 'aaaaaaaa-0000-0000-0000-0000000000a5', 'data-eng', ['data_jobs.manage']);
await db.query("INSERT INTO role_permissions (role_id, permission_id) SELECT 'aaaaaaaa-0000-0000-0000-0000000000a2', id FROM permissions WHERE slug = 'journeys.read' ON CONFLICT DO NOTHING");
// The viewer of A is an editor (admin) in B.
await db.query("INSERT INTO tenant_users (tenant_id, user_id, role_id, status) VALUES ($1, $2, 'bbbbbbbb-0000-0000-0000-0000000000b1', 'active')", [B, UV]);

let n = 0;
const campaign = (tenant = A) => one("INSERT INTO journeys (tenant_id, environment, name, status, settings) VALUES ($1,'production',$2,'draft','{\"journey_type\":\"campaign\"}') RETURNING id", [tenant, `Campaign ${++n}`]);
const version = (j) => one("INSERT INTO journey_versions (journey_id, version_number, canvas_json) VALUES ($1,1,'{}') RETURNING id", [j]);
const folder = (tenant = A) => one("INSERT INTO journey_folders (tenant_id, path, name) VALUES ($1,$2,$2) RETURNING id", [tenant, `/f${++n}`]);
/** Rows changed; -1 = refused with an error (row-level security, or the version guard). */
const n_ = async (uid, s, p) => { try { return (await as(uid, `${s} RETURNING id`, p)).length; } catch (e) { if (/row-level security|Edit journeys/.test(e.message)) return -1; throw e; } };
const newCampaign = (uid, tenant = A, type = 'campaign') => n_(uid, 'INSERT INTO journeys (tenant_id, environment, name, settings) VALUES ($1,\'production\',$2,$3)', [tenant, `New ${++n}`, JSON.stringify({ journey_type: type })]);

// Workflows: job(null) = a pipeline without a campaign.
const job = (camp, tenant = A) => one("INSERT INTO data_jobs (tenant_id, environment, name, job_type, workflow_json, campaign_id) VALUES ($1,'production',$2,'journey_workflow','{\"nodes\":[]}',$3) RETURNING id", [tenant, `Job ${++n}`, camp]);
const jobVersion = (j) => one("INSERT INTO data_job_versions (job_id, version_number, snapshot) VALUES ($1,50,'{}') RETURNING id", [j]);
const jobRun = (j, tenant = A) => one("INSERT INTO data_job_runs (job_id, tenant_id, environment, status) VALUES ($1,$2,'production','queued') RETURNING id", [j, tenant]);
const newJob = (uid, camp, tenant = A) => n_(uid, "INSERT INTO data_jobs (tenant_id, environment, name, job_type, campaign_id) VALUES ($1,'production','x','journey_workflow',$2)", [tenant, camp]);
const newRun = (uid, j, tenant = A) => n_(uid, "INSERT INTO data_job_runs (job_id, tenant_id, environment, status) VALUES ($1,$2,'production','queued')", [j, tenant]);
const publishJob = async (uid, j) => { try { await as(uid, 'SELECT publish_data_job_version($1)', [j]); return 1; } catch (e) { if (/Edit journeys/.test(e.message)) return -1; throw e; } };

const c = await campaign(), v = await version(c), f = await folder(), cB = await campaign(B);

// ---- before
ok(await n_(UV, "UPDATE journeys SET description='x' WHERE id=$1", [c]) === 1 && await newCampaign(UV) === 1, 'before 182: a view-only member can change and create campaigns (the gap)');
const w = await job(c), wv = await jobVersion(w), wr = await jobRun(w), free = await job(null), wB = await job(cB, B);
ok(await n_(UV, "UPDATE data_jobs SET workflow_json='{\"x\":1}' WHERE id=$1", [w]) === 1 && await publishJob(UV, w) === 1, 'before 182: … and a workflow of a campaign, and publish it');
await db.query("UPDATE data_jobs SET workflow_json='{\"nodes\":[]}', status='active' WHERE id=$1", [w]);

const rows = await db.exec(sql); await db.exec(sql);
ok(Number(rows.at(-1).rows[0].edit_rules) === 18, '182 runs (twice); its check counts 18 rules');
ok(rows.at(-1).rows[0].members_who_lose_editing['tenant-a'] === 3 && !rows.at(-1).rows[0].members_who_lose_editing['tenant-b'], 'the check counts the members who lose editing', rows.at(-1).rows[0]);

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
  for (const [uid, who] of [[UV, 'view-only member'], [UP, 'publisher'], [UD, 'data engineer']]) {
    ok(await newJob(uid, c) === -1 && await n_(uid, "UPDATE data_jobs SET workflow_json='{\"x\":1}', schedule_enabled=true WHERE id=$1", [w]) === 0 && await n_(uid, 'DELETE FROM data_jobs WHERE id=$1', [w]) === 0, `${tag}${who}: cannot add, change or delete a campaign's workflow`);
    ok(await n_(uid, 'UPDATE data_jobs SET campaign_id=$2 WHERE id=$1', [free, c]) === -1 && await n_(uid, 'UPDATE data_jobs SET campaign_id=NULL WHERE id=$1', [w]) === 0, `${tag}${who}: cannot link a workflow to a campaign or take it out`);
    ok(await n_(uid, "INSERT INTO data_job_versions (job_id, version_number, snapshot) VALUES ($1,99,'{}')", [w]) === -1
      && await n_(uid, `UPDATE data_job_versions SET snapshot='{"x":1}' WHERE id=$1`, [wv]) === 0 && await n_(uid, 'DELETE FROM data_job_versions WHERE id=$1', [wv]) === 0, `${tag}${who}: cannot add, change or delete its versions`);
    ok((await as(uid, 'SELECT 1 FROM data_jobs WHERE id=$1', [w])).length === 1 && (await as(uid, 'SELECT 1 FROM data_job_runs WHERE id=$1', [wr])).length === 1, `${tag}${who}: still sees the workflow and its runs`);
  }
  for (const [uid, who] of [[UV, 'view-only member'], [UD, 'data engineer']]) ok(await newRun(uid, w) === -1 && await n_(uid, "UPDATE data_job_runs SET status='canceled' WHERE id=$1", [wr]) === 0
    && await n_(uid, 'DELETE FROM data_job_runs WHERE id=$1', [wr]) === 0 && await publishJob(uid, w) === -1, `${tag}${who}: cannot start, cancel or delete its runs, nor publish it`);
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

// ---- workflows: who still can
ok((await db.query('SELECT workflow_json, status, campaign_id FROM data_jobs WHERE id=$1', [w])).rows.every((r) => !r.workflow_json.x && r.status === 'active' && r.campaign_id === c), 'the workflow is unchanged');
for (const [uid, who] of [[UE, 'editor'], [UA, 'workspace admin']]) {
  const j = await job(c), p = await job(null);
  ok(await newJob(uid, c) === 1 && await n_(uid, "UPDATE data_jobs SET workflow_json='{\"x\":1}' WHERE id=$1", [j]) === 1 && await publishJob(uid, j) === 1 && await newRun(uid, j) === 1
    && await n_(uid, "UPDATE data_job_runs SET status='canceled' WHERE job_id=$1", [j]) === 1 && await n_(uid, 'UPDATE data_jobs SET campaign_id=$2 WHERE id=$1', [p, c]) === 1
    && await n_(uid, 'UPDATE data_jobs SET campaign_id=NULL WHERE id=$1', [p]) === 1 && await n_(uid, 'DELETE FROM data_jobs WHERE id=$1', [j]) === 1, `${who}: builds, publishes, starts, stops, links and deletes workflows as before`);
  ok(Number(await one('SELECT count(*) FROM data_job_versions WHERE job_id=$1', [j])) + Number(await one('SELECT count(*) FROM data_job_runs WHERE job_id=$1', [j])) === 0, `${who}: the versions and runs go with the deleted workflow`);
}
ok(await publishJob(UP, w) === 1 && await newRun(UP, w) === 1 && await n_(UP, "UPDATE data_job_runs SET status='canceled' WHERE id=$1", [wr]) === 1, 'publisher: can still send (publish a version, start and cancel a run)');
for (const [uid, who] of [[UD, 'data engineer'], [UV, 'view-only member']]) {
  const p = await job(null);
  ok(await newJob(uid, null) === 1 && await n_(uid, "UPDATE data_jobs SET workflow_json='{\"x\":1}' WHERE id=$1", [p]) === 1 && await publishJob(uid, p) === 1 && await newRun(uid, p) === 1 && await n_(uid, 'DELETE FROM data_jobs WHERE id=$1', [p]) === 1, `${who}: pipelines without a campaign work as before`);
}
const live = await jobRun(w);
ok(await as(UD, 'SELECT stop_pipeline_run($1)', [live]).then(() => true) && await one('SELECT status FROM data_job_runs WHERE id=$1', [live]) === 'canceled', 'data engineer: the Stop function for runs still works');
ok(await n_(UE, "UPDATE data_jobs SET name='x' WHERE id=$1", [wB]) === 0 && await n_(UV, "UPDATE data_jobs SET name='x' WHERE id=$1", [wB]) === 1 && await n_(UV, 'UPDATE data_jobs SET tenant_id=$2, campaign_id=$3 WHERE id=$1', [w, B, cB]) === 0, 'workflows: only where the member is an editor, and not moved between workspaces');
const cx = await campaign(), jx = await job(cx);
ok(await n_(UE, 'DELETE FROM journeys WHERE id=$1', [cx]) === 1 && await one('SELECT campaign_id FROM data_jobs WHERE id=$1', [jx]) === null, 'deleting a campaign keeps its workflow as a pipeline');
await db.exec('SET ROLE service_role'); const sv = (await db.query("UPDATE data_jobs SET last_run_at=now() WHERE id=$1 RETURNING id", [w])).rows.length + (await db.query("INSERT INTO data_job_versions (job_id, version_number, snapshot) VALUES ($1,77,'{}') RETURNING id", [w])).rows.length; await db.exec('RESET ROLE');
ok(sv === 2, 'the worker (service role) still updates workflows and versions');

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
ok(await n_(UV, "UPDATE journeys SET description='y' WHERE id=$1", [c]) === 1 && await n_(UV, "UPDATE data_jobs SET name='y' WHERE id=$1", [w]) === 1 && await publishJob(UV, w) === 1 && Number(await one("SELECT count(*) FROM pg_policies WHERE policyname LIKE 'journey\\_edit\\_%'")) === 6, 'rollback removes only the rules of 182');

T.finish();
