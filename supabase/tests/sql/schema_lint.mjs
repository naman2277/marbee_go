// Schema lint (DBA audit tool). Builds the numbered chain on PGlite with the dryrun_chain stand-ins,
// optionally the v2 layer, then reads the catalog and prints findings as JSON (or a summary).
// Usage: node supabase/tests/sql/schema_lint.mjs [--v2] [--json out.json]
// Read-only against a throwaway in-memory database; never connects to dev/prod.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';

const withV2 = process.argv.includes('--v2');
const jsonOut = process.argv.includes('--json') ? process.argv[process.argv.indexOf('--json') + 1] : null;

const src = readFileSync('supabase/tests/sql/dryrun_chain.mjs', 'utf8');
const stub = src.slice(src.indexOf('await db.exec(`') + 15, src.indexOf('`);', src.indexOf('await db.exec(`')));
const db = new PGlite();
await db.exec(stub);
// Supabase's own setup grants anon/authenticated/service_role everything created in public by default
// (ALTER DEFAULT PRIVILEGES in the platform's init). Emulate it so "REVOKE ... FROM PUBLIC" alone shows up
// as still callable by anon, exactly as on a real project. --no-supabase-grants turns this off.
if (!process.argv.includes('--no-supabase-grants')) {
  await db.exec(`
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;`);
}
const strip = (s) => s.replace(/BEGIN\s+CREATE\s+EXTENSION[^;]*;/gi, "BEGIN NULL;").replace(/CREATE\s+EXTENSION[^;]*;/gi, ';').replace(/^\s*ALTER\s+DEFAULT\s+PRIVILEGES[^;]*;/gim, ';');
const chainErrors = [];
const run = async (dir, f) => {
  try { await db.exec(strip(readFileSync(`${dir}/${f}`, 'utf8'))); }
  catch (e) { chainErrors.push(`${dir}/${f}: ${String(e.message).split('\n')[0]}`); try { await db.exec('ROLLBACK'); } catch { /* none */ } }
};
for (const f of readdirSync('supabase/sql').filter((f) => /^\d+_.*\.sql$/.test(f) && !/^0[03]_/.test(f)).sort((a, b) => parseInt(a, 10) - parseInt(b, 10) || a.localeCompare(b))) await run('supabase/sql', f);
if (withV2) {
  await db.exec(`SELECT set_config('marbee.copy_legacy', 'false', false);
    CREATE TABLE IF NOT EXISTS extensions.pg_stat_statements (total_exec_time float8, calls bigint, mean_exec_time float8, rows bigint, query text);
    SET search_path = public, extensions;`);
  for (const f of readdirSync('supabase/sql/v2').filter((f) => /^\d+_.*\.sql$/.test(f) && !/^59_/.test(f)).sort((a, b) => parseInt(a, 10) - parseInt(b, 10) || a.localeCompare(b))) await run('supabase/sql/v2', f);
}

const q = async (sql) => (await db.query(sql)).rows;
const out = { chainErrors };

out.tables = await q(`
  SELECT c.relname AS table, c.relkind AS kind, c.relrowsecurity AS rls, c.relforcerowsecurity AS force_rls,
    (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname='public' AND p.tablename=c.relname) AS policies,
    EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attname='tenant_id' AND NOT a.attisdropped) AS has_tenant,
    (SELECT NOT a.attnotnull FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attname='tenant_id' AND NOT a.attisdropped) AS tenant_nullable,
    (SELECT format_type(a.atttypid, a.atttypmod) FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attname='tenant_id' AND NOT a.attisdropped) AS tenant_type,
    EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attname='environment' AND NOT a.attisdropped) AS has_env,
    EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conrelid=c.oid AND k.contype='p') AS has_pk,
    EXISTS (SELECT 1 FROM pg_constraint k JOIN pg_attribute a ON a.attrelid=k.conrelid AND a.attnum=k.conkey[1]
            WHERE k.conrelid=c.oid AND k.contype='f' AND a.attname='tenant_id') AS tenant_fk,
    EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=i.indkey[0]
            WHERE i.indrelid=c.oid AND a.attname='tenant_id') AS tenant_leading_index,
    has_table_privilege('anon', c.oid, 'SELECT') AS anon_select,
    has_table_privilege('anon', c.oid, 'INSERT') AS anon_insert,
    has_table_privilege('authenticated', c.oid, 'SELECT') AS auth_select
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relkind IN ('r','p') AND NOT c.relispartition
  ORDER BY c.relname`);

out.policies = await q(`
  SELECT tablename AS table, policyname AS policy, cmd, roles::text AS roles, permissive,
         coalesce(qual,'') AS using_expr, coalesce(with_check,'') AS check_expr
  FROM pg_policies WHERE schemaname='public' ORDER BY tablename, policyname`);

out.definerFns = await q(`
  SELECT p.proname AS fn, pg_get_function_identity_arguments(p.oid) AS args,
    coalesce(array_to_string(p.proconfig, ','), '') AS config,
    has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
    has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
    p.provolatile AS volatility, p.prorettype='trigger'::regtype AS is_trigger,
    pg_get_functiondef(p.oid) ~* '(auth\\.uid|user_has_permission|require_permission|_require_roles_manage|user_tenant_ids|user_has_tenant_access|user_is_tenant_admin|auth\\.role|request\\.jwt|service_role|tenant_is_active)' AS has_guard,
    pg_get_functiondef(p.oid) ~* '\\m(INSERT\\s+INTO|UPDATE\\s+\\w|DELETE\\s+FROM)' AS writes
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='public' AND p.prosecdef ORDER BY 1`);

out.invokerFnsNoPath = (await q(`
  SELECT count(*)::int AS n FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='public' AND NOT p.prosecdef AND p.proconfig IS NULL AND p.prokind='f'`))[0].n;

// Foreign keys whose columns are not the leading columns of any index.
out.fkNoIndex = await q(`
  SELECT c.conrelid::regclass::text AS table, c.conname AS fk,
         (SELECT string_agg(a.attname, ',' ORDER BY x.ord) FROM unnest(c.conkey) WITH ORDINALITY x(attnum, ord)
            JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=x.attnum) AS cols,
         c.confrelid::regclass::text AS references
  FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
  WHERE c.contype='f' AND n.nspname='public' AND NOT t.relispartition
    AND NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid=c.conrelid
      AND (i.indkey::int2[])[0:array_length(c.conkey,1)-1] @> c.conkey AND c.conkey @> (i.indkey::int2[])[0:array_length(c.conkey,1)-1])
  ORDER BY 1, 2`);

// Exact duplicates (same columns, expressions, predicate, opclass) and strict left-prefix redundancy.
out.dupIndexes = await q(`
  SELECT i1.indrelid::regclass::text AS table, i1.indexrelid::regclass::text AS idx, i2.indexrelid::regclass::text AS duplicate_of
  FROM pg_index i1 JOIN pg_index i2 ON i1.indrelid=i2.indrelid AND i1.indexrelid > i2.indexrelid
   AND i1.indkey::text=i2.indkey::text AND i1.indclass::text=i2.indclass::text
   AND coalesce(pg_get_expr(i1.indexprs,i1.indrelid),'')=coalesce(pg_get_expr(i2.indexprs,i2.indrelid),'')
   AND coalesce(pg_get_expr(i1.indpred,i1.indrelid),'')=coalesce(pg_get_expr(i2.indpred,i2.indrelid),'')
  JOIN pg_class t ON t.oid=i1.indrelid JOIN pg_namespace n ON n.oid=t.relnamespace
  WHERE n.nspname='public' AND NOT t.relispartition ORDER BY 1`);
out.prefixIndexes = await q(`
  SELECT i1.indrelid::regclass::text AS table, i1.indexrelid::regclass::text AS idx,
         pg_get_indexdef(i1.indexrelid) AS def, i2.indexrelid::regclass::text AS covered_by
  FROM pg_index i1 JOIN pg_index i2 ON i1.indrelid=i2.indrelid AND i1.indexrelid<>i2.indexrelid
  JOIN pg_class t ON t.oid=i1.indrelid JOIN pg_namespace n ON n.oid=t.relnamespace
  JOIN pg_class ic ON ic.oid=i1.indexrelid JOIN pg_am am ON am.oid=ic.relam AND am.amname='btree'
  JOIN pg_class ic2 ON ic2.oid=i2.indexrelid AND ic2.relam=ic.relam
  WHERE n.nspname='public' AND NOT t.relispartition AND NOT i1.indisunique AND NOT i1.indisprimary
    AND i1.indexprs IS NULL AND i2.indexprs IS NULL AND i1.indpred IS NULL AND i2.indpred IS NULL
    AND i1.indnatts < i2.indnatts
    AND (i2.indkey::int2[])[0:i1.indnatts-1] = (i1.indkey::int2[])[0:i1.indnatts-1]
  ORDER BY 1, 2`);

out.tsNoTz = await q(`
  SELECT c.relname AS table, a.attname AS col FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid
  JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relkind IN ('r','p') AND NOT c.relispartition AND a.attnum>0 AND NOT a.attisdropped
    AND a.atttypid='timestamp'::regtype ORDER BY 1,2`);
out.textIds = await q(`
  SELECT c.relname AS table, a.attname AS col, format_type(a.atttypid,a.atttypmod) AS type
  FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relkind IN ('r','p') AND NOT c.relispartition AND a.attnum>0 AND NOT a.attisdropped
    AND (a.attname IN ('tenant_id','customer_id','journey_id','user_id','campaign_id') OR a.attname LIKE '%\\_id' AND a.attname IN ('id'))
    AND a.atttypid <> 'uuid'::regtype ORDER BY 1,2`);
out.uuidDefaults = await q(`
  SELECT pg_get_expr(d.adbin, d.adrelid) AS def, count(*)::int AS n
  FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid=d.adrelid AND a.attnum=d.adnum
  JOIN pg_class c ON c.oid=d.adrelid JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND a.atttypid='uuid'::regtype AND NOT c.relispartition GROUP BY 1 ORDER BY 2 DESC`);
out.createdNoDefault = await q(`
  SELECT c.relname AS table, a.attname AS col, a.attnotnull AS notnull FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid
  JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relkind IN ('r','p') AND NOT c.relispartition AND a.attname IN ('created_at','updated_at')
    AND (NOT a.atthasdef OR NOT a.attnotnull) ORDER BY 1,2`);
out.updatedAtNoTrigger = await q(`
  SELECT c.relname AS table FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relkind IN ('r','p') AND NOT c.relispartition
    AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attname='updated_at' AND NOT a.attisdropped)
    AND NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid=c.oid AND NOT t.tgisinternal AND t.tgtype & 16 = 16)
  ORDER BY 1`);
out.updatedAtFns = await q(`
  SELECT p.proname AS fn, count(t.*)::int AS triggers FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  LEFT JOIN pg_trigger t ON t.tgfoid=p.oid
  WHERE n.nspname='public' AND p.prorettype='trigger'::regtype AND pg_get_functiondef(p.oid) ~* 'updated_at\\s*(:=|=)\\s*(now|NOW|timezone|clock_timestamp|current_timestamp|CURRENT_TIMESTAMP)'
  GROUP BY 1 ORDER BY 2 DESC`);
out.enums = await q(`
  SELECT t.typname AS enum, string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder) AS labels
  FROM pg_type t JOIN pg_enum e ON e.enumtypid=t.oid JOIN pg_namespace n ON n.oid=t.typnamespace
  WHERE n.nspname='public' GROUP BY 1 ORDER BY 1`);
out.statusNoCheck = await q(`
  SELECT c.relname AS table, a.attname AS col FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid
  JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relkind IN ('r','p') AND NOT c.relispartition AND a.attnum>0 AND NOT a.attisdropped
    AND a.attname IN ('status','environment','channel') AND a.atttypid IN ('text'::regtype,'varchar'::regtype)
    AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conrelid=c.oid AND k.contype='c' AND a.attnum = ANY(k.conkey))
  ORDER BY 2,1`);
out.views = await q(`
  SELECT c.relname AS view, c.relkind AS kind, coalesce(array_to_string(c.reloptions, ','),'') AS opts,
         has_table_privilege('anon', c.oid, 'SELECT') AS anon_select,
         has_table_privilege('authenticated', c.oid, 'SELECT') AS auth_select
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relkind IN ('v','m') ORDER BY 1`);
out.triggers = await q(`
  SELECT c.relname AS table, t.tgname AS trigger, p.proname AS fn
  FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_proc p ON p.oid=t.tgfoid
  WHERE n.nspname='public' AND NOT t.tgisinternal AND NOT c.relispartition ORDER BY 1,2`);
out.functions = (await q(`SELECT DISTINCT p.proname AS fn FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' ORDER BY 1`)).map((r) => r.fn);
out.overloads = await q(`
  SELECT p.proname AS fn, count(*)::int AS n, string_agg(pg_get_function_identity_arguments(p.oid), ' | ') AS sigs
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public'
  GROUP BY 1 HAVING count(*)>1 ORDER BY 1`);
out.sizes = await q(`
  SELECT c.relname AS table, (SELECT count(*)::int FROM pg_index i WHERE i.indrelid=c.oid) AS indexes,
         (SELECT count(*)::int FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped) AS cols
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relkind IN ('r','p') AND NOT c.relispartition ORDER BY 2 DESC LIMIT 25`);

if (jsonOut) writeFileSync(jsonOut, JSON.stringify(out, null, 1));
const t = out.tables;
console.log(`chain errors: ${chainErrors.length}`); for (const e of chainErrors) console.log('  ' + e);
console.log(`tables ${t.length} | RLS off ${t.filter((x) => !x.rls).length} | tenant tables ${t.filter((x) => x.has_tenant).length}` +
  ` | tenant_id nullable ${t.filter((x) => x.tenant_nullable).length} | tenant_id w/o FK ${t.filter((x) => x.has_tenant && !x.tenant_fk).length}` +
  ` | no PK ${t.filter((x) => !x.has_pk).length} | anon SELECT on ${t.filter((x) => x.anon_select).length}`);
console.log(`SECURITY DEFINER fns ${out.definerFns.length} | no search_path ${out.definerFns.filter((f) => !/search_path/.test(f.config)).length}` +
  ` | anon can execute ${out.definerFns.filter((f) => f.anon_exec).length}`);
console.log(`FKs w/o index ${out.fkNoIndex.length} | exact dup indexes ${out.dupIndexes.length} | prefix-redundant ${out.prefixIndexes.length}`);
console.log(`timestamp w/o tz cols ${out.tsNoTz.length} | non-uuid id cols ${out.textIds.length} | views ${out.views.length} | overloaded fns ${out.overloads.length}`);
