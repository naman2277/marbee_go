// sql/100: (1) customer forms mapping to the dropped customers.name now map to first_name (schema-table forms
// untouched, no duplicate first_name); (2) rtm_usage_summary returns bigint totals instead of erroring.
// Reproduces both bugs before 100, runs 100 twice, Supabase default privileges emulated.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';

let failures = 0;
const ok = (c, l) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${l}`); if (!c) failures += 1; };
const err = async (p) => { try { await p; return null; } catch (e) { return e.message; } };

const src = readFileSync('supabase/tests/sql/dryrun_chain.mjs', 'utf8');
const stub = src.slice(src.indexOf('await db.exec(`') + 15, src.indexOf('`);', src.indexOf('await db.exec(`')));
const db = new PGlite();
await db.exec(stub);
await db.exec(`
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;`);
const strip = (s) => s.replace(/CREATE\s+EXTENSION[^;]*;/gi, ';').replace(/^\s*ALTER\s+DEFAULT\s+PRIVILEGES[^;]*;/gim, ';');
const files = readdirSync('supabase/sql').filter((f) => /^\d+_.*\.sql$/.test(f) && !/^0[03]_/.test(f))
  .sort((a, b) => parseInt(a, 10) - parseInt(b, 10) || a.localeCompare(b));
for (const f of files.filter((f) => parseInt(f, 10) < 100)) await db.exec(strip(readFileSync(`supabase/sql/${f}`, 'utf8')));
ok(files.indexOf('100_fix_form_name_mapping_and_rtm_usage.sql') === files.length - 1 && files[0].startsWith('01_'), 'harness orders 100 after 99 (numeric sort)');

const T = 'aaaaaaaa-0000-0000-0000-00000000000a', U = 'a1a1a1a1-0000-0000-0000-0000000000a1', R = 'aaaaaaaa-0000-0000-0000-0000000000a1';
const D = 'dddddddd-0000-0000-0000-00000000000d';
const F1 = 'f1000000-0000-0000-0000-000000000001', F2 = 'f2000000-0000-0000-0000-000000000002', F3 = 'f3000000-0000-0000-0000-000000000003';
const maps = (arr) => JSON.stringify({ storage_target: undefined, upsert_customer: true, field_mappings: arr.map(([a, b]) => ({ form_field: a, schema_field: b })) });
await db.exec(`
  INSERT INTO tenants (id, name, slug, status) VALUES ('${T}','A','a','active');
  INSERT INTO auth.users (id, email) VALUES ('${U}','u@test');
  INSERT INTO roles (id, tenant_id, name, slug) VALUES ('${R}','${T}','Admin','tenant_admin');
  INSERT INTO tenant_users (tenant_id, user_id, role_id, status) VALUES ('${T}','${U}','${R}','active');
  INSERT INTO role_permissions (role_id, permission_id) SELECT '${R}', id FROM permissions ON CONFLICT DO NOTHING;
  INSERT INTO rtm_definitions (id, tenant_id, environment, name, slug, event_type) VALUES ('${D}','${T}','production','d','d','e');
  INSERT INTO rtm_usage_daily (tenant_id, environment, definition_id, day, channel, accepted, sent, credits)
    VALUES ('${T}','production','${D}',CURRENT_DATE,'web_push',3,2,5), ('${T}','production','${D}',CURRENT_DATE,'email',1,1,0);`);
await db.query(`INSERT INTO forms (id, tenant_id, name, slug, status, schema_mapping) VALUES
  ($1,'${T}','Customer form','f1','published',$2), ($3,'${T}','Both mapped','f2','published',$4),
  ($5,'${T}','Schema form','f3','published',$6)`,
  [F1, maps([['name', 'name'], ['email', 'email']]), F2, maps([['full', 'first_name'], ['name', 'name'], ['email', 'email']]),
   F3, JSON.stringify({ storage_target: 'schema', target_schema_slug: 'leads', field_mappings: [{ form_field: 'name', schema_field: 'name' }] })]);

const asMember = async (sql) => {
  await db.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${U}', false);`);
  try { return await db.query(sql); } finally { await db.exec('RESET ROLE'); }
};
const summary = `SELECT * FROM rtm_usage_summary('${T}','production',7)`;
const mapOf = async (id) => (await db.query(`SELECT schema_mapping->'field_mappings' AS m FROM forms WHERE id = $1`, [id])).rows[0].m.map((x) => `${x.form_field}->${x.schema_field}`);
await db.exec(`UPDATE forms SET schema_mapping = '{"upsert_customer":true,"field_mappings":[{"form_field":"name","schema_field":"name"},{"form_field":"email","schema_field":"email"},{"form_field":"mobile","schema_field":"mobile"}]}'::jsonb
  WHERE slug = 'contact_us' AND tenant_id = '00000000-0000-0000-0000-000000000001' AND environment = 'development'`);
const demoBefore = (await db.query(`SELECT count(*)::int AS n FROM forms WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(schema_mapping->'field_mappings')='array' THEN schema_mapping->'field_mappings' ELSE '[]'::jsonb END) m WHERE m->>'schema_field' = 'name')`)).rows[0].n;

// ---- Reproduce both bugs ---------------------------------------------------------
ok(/structure of query/.test(await err(asMember(summary)) ?? ''), 'before 100: rtm_usage_summary errors (SUM is numeric, function says bigint)');
ok(demoBefore === 4, `before 100: ${demoBefore} forms map a field to customers.name / name (2 customer test forms, the schema-table form, and the demo Contact Us form with dev's August mapping)`);

// ---- Apply twice -------------------------------------------------------------------
const s100 = strip(readFileSync('supabase/sql/100_fix_form_name_mapping_and_rtm_usage.sql', 'utf8'));
await db.exec(s100);
await db.exec(s100);
ok(true, '100 runs (twice)');

// ---- Forms -------------------------------------------------------------------------
ok(JSON.stringify(await mapOf(F1)) === JSON.stringify(['name->first_name', 'email->email']), 'customer form: name -> first_name, order kept');
ok(JSON.stringify(await mapOf(F2)) === JSON.stringify(['full->first_name', 'email->email']), 'form already mapping first_name: stale name entry dropped, no duplicate');
ok(JSON.stringify(await mapOf(F3)) === JSON.stringify(['name->name']), 'schema-table form untouched (its table may have a name column)');
const demo = (await db.query(`SELECT schema_mapping->'field_mappings' AS m FROM forms WHERE slug = 'contact_us'
  AND tenant_id = '00000000-0000-0000-0000-000000000001' AND environment = 'development'`)).rows[0].m.map((x) => `${x.form_field}->${x.schema_field}`);
ok(JSON.stringify(demo) === JSON.stringify(['name->first_name', 'email->email', 'mobile->mobile']), "demo Contact Us form with dev's old mapping now maps name -> first_name");
const left = (await db.query(`SELECT count(*)::int AS n FROM forms WHERE id <> '${F3}' AND EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(schema_mapping->'field_mappings')='array' THEN schema_mapping->'field_mappings' ELSE '[]'::jsonb END) m WHERE m->>'schema_field' = 'name')`)).rows[0].n;
ok(left === 0, 'no customer form still maps to customers.name');

// ---- rtm_usage_summary -------------------------------------------------------------
const rows = (await asMember(summary)).rows;
const today = rows[rows.length - 1];
ok(rows.length === 7 && Number(today.accepted) === 4 && Number(today.sent) === 3 && Number(today.credits) === 5, `rtm_usage_summary: 7 days, today's totals summed across channels (${JSON.stringify(today)})`);
ok((await db.query(`SELECT has_function_privilege('anon','public.rtm_usage_summary(uuid,text,int)','EXECUTE') a,
                           has_function_privilege('authenticated','public.rtm_usage_summary(uuid,text,int)','EXECUTE') m`)).rows
  .every((r) => r.a === false && r.m === true), 'grants: members yes, anon no (as after 99)');

console.log(failures ? `\n${failures} FAILED` : '\nALL PASS');
process.exit(failures ? 1 : 0);
