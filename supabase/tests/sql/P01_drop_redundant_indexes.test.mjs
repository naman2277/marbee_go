// DBA-09 (proposed P01): the 5 redundant indexes go, their UNIQUE twins stay, re-runnable.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
let failures = 0;
const ok = (c, l) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${l}`); if (!c) failures += 1; };
const src = readFileSync('supabase/tests/sql/dryrun_chain.mjs', 'utf8');
const stub = src.slice(src.indexOf('await db.exec(`') + 15, src.indexOf('`);', src.indexOf('await db.exec(`')));
const db = new PGlite();
await db.exec(stub);
const strip = (s) => s.replace(/CREATE\s+EXTENSION[^;]*;/gi, ';').replace(/^\s*ALTER\s+DEFAULT\s+PRIVILEGES[^;]*;/gim, ';');
for (const f of readdirSync('supabase/sql').filter((f) => /^\d+_.*\.sql$/.test(f) && !/^0[03]_/.test(f)).sort((a, b) => parseInt(a, 10) - parseInt(b, 10) || a.localeCompare(b))) await db.exec(strip(readFileSync(`supabase/sql/${f}`, 'utf8')));
const exists = async (n) => (await db.query(`SELECT to_regclass('public.${n}') IS NOT NULL AS e`)).rows[0].e;
const gone = ['idx_schema_versions_schema', 'idx_tenant_invites_token', 'idx_data_job_versions_job', 'idx_global_variables_name', 'idx_mb_chatbot_versions_bot'];
const kept = ['schema_versions_schema_id_version_number_key', 'tenant_invites_token_key', 'data_job_versions_job_id_version_number_key',
  'global_variables_tenant_id_environment_name_key', 'mb_chatbot_versions_chatbot_id_version_number_key'];
ok((await Promise.all(gone.map(exists))).every(Boolean), 'before: all 5 redundant indexes exist');
const p01 = readFileSync('supabase/sql/proposed/P01_drop_redundant_indexes.sql', 'utf8');
await db.exec(p01); await db.exec(p01);
ok(true, 'P01 runs (twice)');
ok((await Promise.all(gone.map(exists))).every((e) => !e), 'after: the 5 redundant indexes are gone');
ok((await Promise.all(kept.map(exists))).every(Boolean), 'after: every UNIQUE twin is still there');
const plan = (await db.query(`EXPLAIN SELECT * FROM tenant_invites WHERE token = 'x'`)).rows.map((r) => r['QUERY PLAN']).join(' ');
ok(/tenant_invites_token_key/.test(plan), 'invite lookup by token still uses an index');
console.log(failures ? `\n${failures} FAILED` : '\nALL PASS');
process.exit(failures ? 1 : 0);
