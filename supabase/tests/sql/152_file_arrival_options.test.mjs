// Build the numbered chain on PGlite (dry-run stand-ins) through 151, then run 152 (twice). Proves File Arrival:
// built names (dates in any format, time zone, *), "same file name" repeats, files already in the folder on Start,
// one run per file, other workspaces never trigger, and signed-in users cannot call the internal offer.
// Run: node supabase/tests/sql/152_file_arrival_options.test.mjs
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
for (const f of files.filter((f) => num(f) < 152)) {
  try { await db.exec(strip(readFileSync(`supabase/sql/${f}`, 'utf8'))); }
  catch (e) { console.log(`(skipped ${f} on PGlite: ${e.message.split('\n')[0]})`); }
}
const s152 = strip(readFileSync('supabase/sql/152_file_arrival_options.sql', 'utf8'));
await db.exec(s152);
await db.exec(s152);
ok(true, '152 runs (twice)');

const one = async (sql, params = []) => Object.values((await db.query(sql, params)).rows[0] ?? {})[0];

// ---------------------------------------------------------------- names
const AT = '2026-12-18 20:00:00+00'; // 19 Dec 01:30 in India
const res = (p, tz = null) => one('SELECT public.file_name_template_resolve($1, $2, $3::timestamptz)', [p, tz, AT]);
ok(await res('Customer_Daily_Load_{today:DDMMYYYY}') === 'Customer_Daily_Load_19122026', 'today in India time (already the 19th)');
ok(await res('X_{today:DDMMYYYY}', 'UTC') === 'X_18122026', 'today in UTC is still the 18th');
ok(await res('{DDMMYYYY}') === '19122026', 'no date named = today');
ok(await res('r_{yesterday:YYYY-MM-DD}') === 'r_2026-12-18', 'yesterday with dashes');
ok(await res('{today-30:DD.MM.YY}') === '19.11.26', 'today-30, two-digit year');
ok(await res('{today+13:DD-MMM-YYYY}') === '01-Jan-2027', 'today+13 crosses the year, month name');
ok(await res('{month_end:DD MMMM YYYY}') === '31 December 2026', 'month end, full month');
ok(await res('{last_month_start:YYYYMMDD}_{last_month_end:DD}') === '20261101_30', 'last month start / end');
ok(await res('{someday:DD}_{today:abc}') === '{someday:DD}_{today:abc}', 'pieces not understood are kept');
ok(await res('{today:DDMMYYYY}', 'Not/AZone') === '19122026', 'unknown time zone falls back to India time');

const m = (n, p) => one(`SELECT public.file_name_matches($1, 'template', $2, NULL)`, [n, p]);
const todayIst = await one(`SELECT public.file_name_template_resolve('{today:DDMMYYYY}')`);
ok(await m(`customer_daily_load_${todayIst}.CSV`, 'Customer_Daily_Load_{today:DDMMYYYY}'), 'match ignores case and extension');
ok(await m(`Customer_Daily_Load_${todayIst}.csv`, 'Customer_Daily_Load_{today:DDMMYYYY}.csv'), 'match with the extension');
ok(!(await m('Customer_Daily_Load_01011999.csv', 'Customer_Daily_Load_{today:DDMMYYYY}')), 'another day does not match');
ok(await m(`orders_${todayIst}_eu.csv`, 'orders_{DDMMYYYY}_*'), '* matches anything');
ok(!(await m('orders(1).csv', 'orders.c*')), 'regex characters are plain text');
ok(await one(`SELECT public.file_name_matches('a.csv', 'wildcard', '*.csv', NULL)`), 'old name types still work');

// ---------------------------------------------------------------- seed
const A = 'aaaaaaaa-0000-0000-0000-00000000000a', B = 'bbbbbbbb-0000-0000-0000-00000000000b';
const J = 'dddddddd-0000-0000-0000-00000000000d';
await db.exec(`
  INSERT INTO tenants (id, name, slug, status) VALUES ('${A}','A','tenant-a','active'), ('${B}','B','tenant-b','active');
`);
const wf = (cfg) => JSON.stringify({ nodes: [
  { id: 'f', type: 'dataJobStep', data: { stepType: 'trigger_file', config: { watch_folder: '/Imports', ...cfg } } },
  { id: 'e', type: 'dataJobStep', data: { stepType: 'flow_end', config: {} } }], edges: [] });
await db.query(`INSERT INTO data_jobs (id, tenant_id, name, job_type, environment, status, pipeline_status, workflow_json)
  VALUES ($1, $2, 'w', 'pipeline', 'production', 'active', 'draft', $3::jsonb)`,
  [J, A, wf({ file_name_type: 'template', file_name_pattern: 'Load_{today:DDMMYYYY}', include_existing: 'true', repeat_mode: 'once' })]);
const runs = () => one(`SELECT count(*)::int FROM data_job_runs WHERE job_id = $1`, [J]);
let fileN = 0;
const upload = async (tenant, name, folder = '/Imports') => {
  fileN += 1;
  await db.query(`INSERT INTO file_entries (tenant_id, environment, name, folder, storage_path) VALUES ($1, 'production', $2, $3, $4)`,
    [tenant, name, folder, `${tenant}/f${fileN}`]);
};

// ---------------------------------------------------------------- Start picks up files already there
await upload(A, `Load_${todayIst}.csv`);
await upload(A, 'Other.csv');
ok(await runs() === 0, 'nothing runs while the workflow is stopped');
await db.query(`UPDATE data_jobs SET pipeline_status = 'started' WHERE id = $1`, [J]);
ok(await runs() === 1, 'Start queues the matching file already in the folder');
ok(await one(`SELECT trigger_payload -> '_file' ->> 'name' FROM data_job_runs WHERE job_id = $1`, [J]) === `Load_${todayIst}.csv`, 'the run carries the file');
await db.query(`UPDATE data_jobs SET pipeline_status = 'finished' WHERE id = $1`, [J]);
await db.query(`UPDATE data_jobs SET pipeline_status = 'started' WHERE id = $1`, [J]);
ok(await runs() === 1, 'Start again does not run the same file twice');

// ---------------------------------------------------------------- repeats
await upload(A, `load_${todayIst}.CSV`);
ok(await runs() === 1, 'once: the same name uploaded again is skipped');
await db.query(`UPDATE data_job_runs SET status = 'failed' WHERE job_id = $1`, [J]);
await upload(A, `Load_${todayIst}.csv`);
ok(await runs() === 2, 'once: after a failed run the file can be uploaded again');

await db.query(`UPDATE data_jobs SET workflow_json = $2::jsonb WHERE id = $1`,
  [J, wf({ file_name_type: 'wildcard', file_name_pattern: 'T_*', repeat_mode: 'times', repeat_max: '2' })]);
await upload(A, 'T_1.csv'); await upload(A, 'T_1.csv'); await upload(A, 'T_1.csv');
ok(await runs() === 4, 'times 2: the third upload of a name is skipped');
await db.query(`UPDATE data_jobs SET workflow_json = $2::jsonb WHERE id = $1`, [J, wf({ file_name_type: 'wildcard', file_name_pattern: 'U_*' })]);
await upload(A, 'U.csv'); await upload(A, 'U_1.csv'); await upload(A, 'U_1.csv');
ok(await runs() === 6, 'no repeat setting = every upload (old behaviour)');

// ---------------------------------------------------------------- isolation and access
await upload(B, 'U_1.csv');
await upload(A, 'U_2.csv', '/Elsewhere');
ok(await runs() === 6, 'files of another workspace or folder never start it');
let refused = false;
try { await db.query(`INSERT INTO file_entries (tenant_id, environment, name, folder, storage_path) VALUES ($1, 'production', 'U_9.csv', '/Imports', $2)`, [A, `${B}/x`]); } catch { refused = true; }
ok(refused && await runs() === 6, 'a file stored under another workspace path is refused');
await db.query(`UPDATE data_jobs SET pipeline_status = 'finished', workflow_json = $2::jsonb WHERE id = $1`, [J, wf({ file_name_type: 'wildcard', file_name_pattern: 'Other*' })]);
await db.query(`UPDATE data_jobs SET pipeline_status = 'started' WHERE id = $1`, [J]);
ok(await runs() === 6, 'without "include files already there", Start queues nothing');

const denied = async (role) => {
  await db.exec(`SET ROLE ${role}`);
  try { await db.query(`SELECT public.file_trigger_offer($1, '{}'::jsonb, f) FROM file_entries f LIMIT 1`, [J]); return false; }
  catch { return true; } finally { await db.exec('RESET ROLE'); }
};
ok(await denied('authenticated'), 'signed-in users cannot call the internal offer');
ok(await denied('anon'), 'anon cannot call the internal offer');

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
