// DBA audit 2026-11 (DBA-08, sql/99 part B): 99 closes the FK / tenant-filter index gaps that remain after v2/54,
// creates no duplicate index (not even once v2/52-57 run on top), leaves no helper behind, re-runs cleanly.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';

let failures = 0;
const ok = (c, l) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${l}`); if (!c) failures += 1; };
const src = readFileSync('supabase/tests/sql/dryrun_chain.mjs', 'utf8');
const stub = src.slice(src.indexOf('await db.exec(`') + 15, src.indexOf('`);', src.indexOf('await db.exec(`')));
const strip = (s) => s.replace(/BEGIN\s+CREATE\s+EXTENSION[^;]*;/gi, 'BEGIN NULL;')
  .replace(/CREATE\s+EXTENSION[^;]*;/gi, ';').replace(/^\s*ALTER\s+DEFAULT\s+PRIVILEGES[^;]*;/gim, ';');
const core = readdirSync('supabase/sql').filter((f) => /^\d+_.*\.sql$/.test(f) && !/^0[03]_/.test(f)).sort((a, b) => parseInt(a, 10) - parseInt(b, 10) || a.localeCompare(b));
// v2/58 is left out: it does not load on Postgres today (DBA-05); 59 is a load-test seed.
const v2 = readdirSync('supabase/sql/v2').filter((f) => /^5[2-7]_.*\.sql$/.test(f)).sort((a, b) => parseInt(a, 10) - parseInt(b, 10) || a.localeCompare(b));

const build = async (with98, withV2) => {
  const db = new PGlite();
  await db.exec(stub);
  for (const f of core.filter((f) => parseInt(f, 10) < 99 || (with98 && parseInt(f, 10) === 99))) await db.exec(strip(readFileSync(`supabase/sql/${f}`, 'utf8')));
  if (withV2) {
    await db.exec(`SELECT set_config('marbee.copy_legacy', 'false', false);`);
    for (const f of v2) await db.exec(strip(readFileSync(`supabase/sql/v2/${f}`, 'utf8')));
  }
  return db;
};
const fkGaps = async (db) => (await db.query(`
  SELECT c.conrelid::regclass::text || '(' || (SELECT string_agg(a.attname, ',') FROM unnest(c.conkey) k JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k) || ')' AS fk
  FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
  WHERE c.contype='f' AND n.nspname='public' AND NOT t.relispartition
    AND NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid=c.conrelid AND (i.indkey::int2[])[0:array_length(c.conkey,1)-1] = c.conkey::int2[])`)).rows.map((r) => r.fk);
const dupCount = async (db) => (await db.query(`
  SELECT count(*)::int AS n FROM pg_index i1 JOIN pg_index i2 ON i1.indrelid=i2.indrelid AND i1.indexrelid>i2.indexrelid
   AND i1.indkey::text=i2.indkey::text AND i1.indclass::text=i2.indclass::text
   AND coalesce(pg_get_expr(i1.indexprs,i1.indrelid),'')=coalesce(pg_get_expr(i2.indexprs,i2.indrelid),'')
   AND coalesce(pg_get_expr(i1.indpred,i1.indrelid),'')=coalesce(pg_get_expr(i2.indpred,i2.indrelid),'')`)).rows[0].n;
const tenantNoIdx = async (db) => (await db.query(`
  SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relkind IN ('r','p') AND NOT c.relispartition
    AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attname='tenant_id')
    AND NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=i.indkey[0]
                    WHERE i.indrelid=c.oid AND a.attname='tenant_id')`)).rows.map((r) => r.relname);

// 1. Core only: 99 applies twice and closes the listed gaps.
const base = await build(false, false);
const gapsBefore = await fkGaps(base);
const dupBefore = await dupCount(base);
const db = await build(true, false);
await db.exec(strip(readFileSync('supabase/sql/99_dba_audit_fixes.sql', 'utf8')));
ok(true, '99 runs (twice)');
const gapsAfter = await fkGaps(db);
const listed = ['exclusions(customer_id)', 'web_push_outbox(customer_id)', 'web_push_outbox(subscriber_id)', 'tenant_users(role_id)',
  'journey_instances(version_id)', 'data_job_runs(version_id)', 'mb_chatbot_sessions(conversation_id)', 'offer_policy_links(offer_id)'];
ok(listed.every((l) => gapsBefore.includes(l) && !gapsAfter.includes(l)), 'sample FK gaps (exclusions, outbox, tenant_users.role_id …) are closed');
ok(gapsAfter.length < gapsBefore.length - 30, `FK gaps on core: ${gapsBefore.length} → ${gapsAfter.length}`);
ok(await dupCount(db) === dupBefore, `no new duplicate index (${dupBefore} pre-existing, see DBA-09)`);
const tn = await tenantNoIdx(db);
ok(['voice_agents', 'quarantine_records', 'mb_chatbot_sessions', 'service_subscriptions'].every((t) => !tn.includes(t)), 'tenant tables listed in 98 now have a tenant_id-leading index');
ok((await db.query(`SELECT to_regprocedure('public._dba_ensure_index(text,text[])') IS NULL AS gone`)).rows[0].gone, 'helper function removed');

// 2. With v2/52-57 on top: still no duplicates introduced by 99.
const v2Base = await build(false, true);
const v2With = await build(true, true);
ok(await dupCount(v2With) === await dupCount(v2Base), 'with v2 applied after it, 99 adds no duplicate of a v2/54 index');
const residual = await fkGaps(v2With);
console.log(`      FK gaps left after core+99+v2: ${residual.length} (created_by/auth.users, decision engine, *_v1_backup — by design)`);

// 3. Large tables: nothing is built inside the migration transaction (it would block writes); the
//    handed-over CREATE INDEX CONCURRENTLY statement works on its own; re-running 99 then skips that index.
const big = await build(false, false);
const s99 = strip(readFileSync('supabase/sql/99_dba_audit_fixes.sql', 'utf8'));
await big.exec("SET marbee.index_build_max_rows = '-2';");   // every table counts as large
await big.exec(s99);
const gapsBig = await fkGaps(big);
ok(gapsBig.includes('exclusions(customer_id)') && gapsBig.includes('web_push_outbox(customer_id)'), 'large tables: no index built inside the migration transaction');
await big.exec('RESET marbee.index_build_max_rows;');
const concurrentOk = await big.query('CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_exclusions_customer_id ON public.exclusions (customer_id)').then(() => true, () => false);
ok(concurrentOk, 'the handed-over CREATE INDEX CONCURRENTLY statement runs on its own');
await big.exec(s99);
ok(!(await fkGaps(big)).includes('exclusions(customer_id)') && (await dupCount(big)) === dupBefore, 're-running 99 afterwards skips that index and builds the rest, no duplicates');

console.log(failures ? `\n${failures} FAILED` : '\nALL PASS');
process.exit(failures ? 1 : 0);
