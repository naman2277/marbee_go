// Build the chain on PGlite through 152, then run 153 (twice). Proves: a file whose run was stopped or failed is
// picked up again on Start; a file whose run is waiting, running or succeeded is not; signed-in users still
// cannot call the internal offer.
// Run: node supabase/tests/sql/153_file_arrival_retry_stopped.test.mjs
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
for (const f of files.filter((f) => num(f) < 153)) {
  try { await db.exec(strip(readFileSync(`supabase/sql/${f}`, 'utf8'))); }
  catch (e) { console.log(`(skipped ${f} on PGlite: ${e.message.split('\n')[0]})`); }
}
const s153 = strip(readFileSync('supabase/sql/153_file_arrival_retry_stopped.sql', 'utf8'));
await db.exec(s153); await db.exec(s153);
ok(true, '153 runs (twice)');

const one = async (sql, p = []) => Object.values((await db.query(sql, p)).rows[0] ?? {})[0];
const A = 'aaaaaaaa-0000-0000-0000-00000000000a', J = 'dddddddd-0000-0000-0000-00000000000d';
await db.exec(`INSERT INTO tenants (id, name, slug, status) VALUES ('${A}','A','tenant-a','active');`);
const wf = JSON.stringify({ nodes: [{ id: 'f', type: 'dataJobStep', data: { stepType: 'trigger_file', config: {
  watch_folder: '/Imports', file_name_type: 'static', file_name_pattern: 'Daily', include_existing: true, repeat_mode: 'times', repeat_max: 1000 } } }], edges: [] });
await db.query(`INSERT INTO data_jobs (id, tenant_id, name, job_type, environment, status, pipeline_status, workflow_json)
  VALUES ($1, $2, 'w', 'pipeline', 'production', 'active', 'draft', $3::jsonb)`, [J, A, wf]);
await db.query(`INSERT INTO file_entries (tenant_id, environment, name, folder, storage_path) VALUES ($1, 'production', 'Daily.csv', '/Imports', $2)`, [A, `${A}/f1/Daily.csv`]);
const runs = () => one(`SELECT count(*)::int FROM data_job_runs WHERE job_id = $1`, [J]);
const restart = async () => {
  await db.query(`UPDATE data_jobs SET pipeline_status = 'finished' WHERE id = $1`, [J]);
  await db.query(`UPDATE data_jobs SET pipeline_status = 'started' WHERE id = $1`, [J]);
};
const setLast = (status) => db.query(`UPDATE data_job_runs SET status = $2 WHERE id = (SELECT id FROM data_job_runs WHERE job_id = $1 ORDER BY queued_at DESC, id DESC LIMIT 1)`, [J, status]);

await db.query(`UPDATE data_jobs SET pipeline_status = 'started' WHERE id = $1`, [J]);
ok(await runs() === 1, 'Start picks up the file already in the folder');
await restart();
ok(await runs() === 1, 'while its run is waiting, Start does not queue it again');
await setLast('canceled'); await restart();
ok(await runs() === 2, 'after the run was stopped, Start picks the file up again');
await setLast('failed'); await restart();
ok(await runs() === 3, 'after the run failed, Start picks the file up again');
await setLast('succeeded'); await restart();
ok(await runs() === 3, 'after a successful run, the file is not run again');

const denied = async (role) => {
  await db.exec(`SET ROLE ${role}`);
  try { await db.query(`SELECT public.file_trigger_offer($1, '{}'::jsonb, f) FROM file_entries f LIMIT 1`, [J]); return false; }
  catch { return true; } finally { await db.exec('RESET ROLE'); }
};
ok(await denied('authenticated'), 'signed-in users cannot call the internal offer');

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
