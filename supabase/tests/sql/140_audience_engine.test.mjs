// Build the numbered chain on PGlite (dry-run stand-ins), then run 140 (twice). Proves the audience engine
// (D-054, increment 1):
//   • correctness — properties, events (count / sum / did-not / first-time / filters / windows),
//     reachability, nested audiences, today's builder (filter_json) with its left-to-right joins and
//     calculated fields, quick search, saved audiences, guardrails (deleted / merged / excluded);
//   • safety — hostile definitions are refused or treated as plain values; nothing outside the
//     whitelist compiles; limits hold;
//   • isolation — another workspace's users get nothing; members without customers.read are refused;
//     anon and authenticated cannot call the internals; cohort_members is read-only for users.
// Run: node supabase/tests/sql/140_audience_engine.test.mjs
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
for (const f of files.filter((f) => num(f) < 140)) {
  try { await db.exec(strip(readFileSync(`supabase/sql/${f}`, 'utf8'))); }
  catch (e) { console.log(`(skipped ${f} on PGlite: ${e.message.split('\n')[0]})`); }
}
const s140 = strip(readFileSync('supabase/sql/140_audience_engine_core.sql', 'utf8'));
await db.exec(s140);
await db.exec(s140);
ok(true, '140 runs (twice)');

// ---------------------------------------------------------------- seed
const A = 'aaaaaaaa-0000-0000-0000-00000000000a', B = 'bbbbbbbb-0000-0000-0000-00000000000b';
const UA = 'a1a1a1a1-0000-0000-0000-0000000000a1', UB = 'b1b1b1b1-0000-0000-0000-0000000000b1';
const UX = 'c1c1c1c1-0000-0000-0000-0000000000c1';
const C = (n) => `cccccccc-0000-0000-0000-00000000000${n}`;
const BC = 'dddddddd-0000-0000-0000-000000000001';
const label = { [C(1)]: 'c1', [C(2)]: 'c2', [C(3)]: 'c3', [C(4)]: 'c4', [C(5)]: 'c5', [C(6)]: 'c6', [BC]: 'b1' };
const thisMonthDob = (() => { const d = new Date(); return `1995-${String(d.getUTCMonth() + 1).padStart(2, '0')}-15`; })();
const otherMonthDob = (() => { const d = new Date(); return `1990-${String(((d.getUTCMonth() + 6) % 12) + 1).padStart(2, '0')}-15`; })();
await db.exec(`
  INSERT INTO tenants (id, name, slug, status) VALUES ('${A}','A','tenant-a','active'), ('${B}','B','tenant-b','active');
  INSERT INTO auth.users (id, email) VALUES ('${UA}','a@test'), ('${UB}','b@test'), ('${UX}','x@test');
  INSERT INTO roles (id, tenant_id, name, slug) VALUES
    ('${A.slice(0, 35)}1','${A}','Admin','tenant_admin'), ('${B.slice(0, 35)}1','${B}','Admin','tenant_admin'),
    ('${A.slice(0, 35)}2','${A}','Nobody','nobody');
  INSERT INTO tenant_users (tenant_id, user_id, role_id, status) VALUES
    ('${A}','${UA}','${A.slice(0, 35)}1','active'), ('${B}','${UB}','${B.slice(0, 35)}1','active'),
    ('${A}','${UX}','${A.slice(0, 35)}2','active');
  INSERT INTO customers (id, tenant_id, email, mobile, first_name, city, gender, dob, consent_email, consent_whatsapp, status, created_at, deleted_at) VALUES
    ('${C(1)}','${A}','asha@test.in','9800000001','Asha','Mumbai','female','${thisMonthDob}', true, false,'active', now() - interval '10 days', NULL),
    ('${C(2)}','${A}', NULL,'9800000002','Bina','Pune','female','${otherMonthDob}', false, true,'active', now() - interval '400 days', NULL),
    ('${C(3)}','${A}','del@test.in', NULL,'Del','Mumbai','male', NULL, true, false,'active', now() - interval '400 days', now()),
    ('${C(4)}','${A}','mer@test.in', NULL,'Mer','Mumbai','male', NULL, true, false,'merged', now() - interval '400 days', NULL),
    ('${C(5)}','${A}','exc@test.in', NULL,'Exc','Mumbai','male', NULL, true, false,'active', now() - interval '400 days', NULL),
    ('${C(6)}','${A}','dev@test.in', NULL,'Dev','Mumbai','male', NULL, true, false,'active', now() - interval '400 days', NULL),
    ('${BC}','${B}','bee@test.in','9800000009','Bee','Mumbai','female','${thisMonthDob}', true, true,'active', now() - interval '5 days', NULL);
  INSERT INTO exclusions (tenant_id, customer_id, channel, reason) VALUES
    ('${A}','${C(5)}', NULL,'global'), ('${A}','${C(6)}','email','email bounce');
  INSERT INTO events (tenant_id, customer_id, event_type, timestamp, properties) VALUES
    ('${A}','${C(1)}','order_placed', now() - interval '35 days', '{"category":"Skincare","amount":"500"}'),
    ('${A}','${C(1)}','order_placed', now() - interval '45 days', '{"category":"Skincare","amount":500}'),
    ('${A}','${C(1)}','order_placed', now() - interval '60 days', '{"category":"Skincare","amount":"500"}'),
    ('${A}','${C(2)}','order_placed', now() - interval '5 days',  '{"category":"Hair","amount":"300"}'),
    ('${A}','${C(6)}','add_to_cart',  now() - interval '1 day',   '{"sku":"X1"}'),
    ('${B}','${BC}','order_placed',   now() - interval '2 days',  '{"category":"Skincare","amount":"900"}');
  INSERT INTO engagement_log (tenant_id, customer_id, channel, message_id, event, timestamp) VALUES
    ('${A}','${C(1)}','email','m1','opened', now() - interval '2 days');
  INSERT INTO web_push_subscribers (tenant_id, customer_id, fcm_token, subscription_status) VALUES
    ('${A}','${C(2)}','tok-2','active'), ('${B}','${BC}','tok-b','active');
  INSERT INTO audiences (id, tenant_id, name, slug, schema_slug, filter_json) VALUES
    ('eeeeeeee-0000-0000-0000-00000000000a','${A}','Pune people','pune-people','customer',
     '{"type":"group","id":"r","logic":"and","children":[{"type":"condition","id":"k1","left":{"kind":"field","field":"city"},"operator":"equals","right":{"kind":"literal","value":"pune"}}]}'),
    ('eeeeeeee-0000-0000-0000-00000000000b','${B}','B secret','b-secret','customer','{"type":"group","id":"r","logic":"and","children":[]}');
  INSERT INTO cohort_members (cohort_id, cohort_slug, tenant_id, customer_id) VALUES
    ('eeeeeeee-0000-0000-0000-00000000000a','pune-people','${A}','${C(2)}'),
    ('eeeeeeee-0000-0000-0000-00000000000b','b-secret','${B}','${BC}');
`);

// ---------------------------------------------------------------- helpers
const as = async (role, uid, sql, params = []) => {
  await db.exec(`SET ROLE ${role}; SELECT set_config('request.jwt.claim.sub', '${uid ?? ''}', false);`);
  try { return await db.query(sql, params); } finally { await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', false);`); }
};
const preview = async (def, uid = UA, tenant = A) =>
  (await as('authenticated', uid, 'SELECT public.audience_preview($1, $2, $3::jsonb, 10, true) AS r', [tenant, 'production', JSON.stringify(def)])).rows[0].r;
const members = async (def, tenant = A) =>
  (await db.query('SELECT m AS id FROM public.audience_member_ids($1, $2, $3::jsonb) m', [tenant, 'production', JSON.stringify(def)]))
    .rows.map((r) => label[r.id] ?? r.id).sort().join(',');
const errCode = async (def) => { const r = await preview(def); return r.ok ? 'ok' : r.error.code; };
const ir = (...children) => ({ version: 1, schemaSlug: 'customer', root: { kind: 'group', id: 'root', operator: 'and', children } });
const prop = (property, operator, value, extra = {}) => ({ kind: 'property', id: `p-${property}`, property, operator, value, ...extra });
const ev = (event, extra = {}) => ({ kind: 'event', id: `e-${event}`, event, performed: 'did', aggregation: { kind: 'count' },
  operator: 'count_gte', value: 1, window: { kind: 'all_time' }, filters: [], ...extra });
const rule = (field, operator, value, join) => ({ type: 'condition', id: `l-${field}-${operator}`, join,
  left: { kind: 'field', field }, operator, right: { kind: 'literal', value } });
const legacy = (children, extra = {}) => ({ filter: { type: 'group', id: 'root', logic: 'and', children }, schema_slug: 'customer', ...extra });
const denied = async (p) => { try { await p; return false; } catch (e) { return /permission denied|permission to view|42501/i.test(e.message); } };

// ---------------------------------------------------------------- correctness: IR
ok(await members(ir()) === 'c1,c2,c6', 'empty rules = everyone except deleted, merged and globally excluded');
ok(await members(ir(prop('city', 'in', null, { values: ['MUMBAI', 'pune'] }))) === 'c1,c2,c6', 'property "is one of" is case-insensitive');
ok(await members(ir(prop('city', 'not_equals', 'Mumbai'))) === 'c2', 'not equals');
ok(await members(ir(ev('order_placed', { operator: 'count_gte', value: 2, window: { kind: 'last', value: 90, unit: 'day' },
  filters: [{ id: 'f', property: 'category', operator: 'equals', value: 'skincare' }] }))) === 'c1', 'did event ≥ 2 times in 90 days where category = skincare');
ok(await members(ir(prop('city', 'equals', 'mumbai'), ev('order_placed', { performed: 'did_not', window: { kind: 'last', value: 30, unit: 'day' } })))
  === 'c1,c6', 'did NOT order in the last 30 days (and city = mumbai)');
ok(await members(ir(ev('order_placed', { aggregation: { kind: 'sum', property: 'amount' }, operator: 'count_gte', value: 1000 }))) === 'c1',
  'sum of amount ≥ 1000 (numbers stored as strings and numbers both count)');
ok(await members(ir(ev('order_placed', { occurrence: 'first', window: { kind: 'last', value: 7, unit: 'day' } }))) === 'c2',
  'first-ever order in the last 7 days');
ok(await members(ir(ev('order_placed', { operator: 'count_between', value: 1, value2: 2 }))) === 'c2', 'count between 1 and 2');
ok(await members(ir({ kind: 'group', id: 'g', operator: 'or', children: [prop('city', 'equals', 'pune'), ev('add_to_cart')] })) === 'c2,c6', 'OR group');
ok(await members(ir({ kind: 'group', id: 'g', operator: 'and', negate: true, children: [prop('city', 'equals', 'mumbai')] })) === 'c2', 'NOT group');
ok(await members(ir({ kind: 'reachable', id: 'r', channel: 'email' })) === 'c1', 'reachable on email: consent + address + not excluded for email');
ok(await members(ir({ kind: 'reachable', id: 'r', channel: 'whatsapp' })) === 'c2', 'reachable on WhatsApp');
ok(await members(ir({ kind: 'reachable', id: 'r', channel: 'web_push' })) === 'c2', 'reachable on web push');
ok(await members(ir({ kind: 'cohort', id: 'k', cohortSlug: 'pune-people', member: true })) === 'c2', 'in another audience');
ok(await members(ir({ kind: 'cohort', id: 'k', cohortSlug: 'pune-people', member: false })) === 'c1,c6', 'not in another audience');
ok(await members(ir(prop('dob', 'anniversary_in', null, { unit: 'month' }))) === 'c1', 'birthday this month');
ok(await members(ir(prop('created_at', 'in_last', 30, { unit: 'day' }))) === 'c1', 'signed up in the last 30 days');
ok(await members(ir(prop('consent_email', 'is_true'))) === 'c1,c6', 'is true');
ok(await members(ir(prop('email', 'is_not_set'))) === 'c2', 'is not set');

// ---------------------------------------------------------------- correctness: today's builder (filter_json)
ok(await members(legacy([rule('city', 'equals', 'mumbai'), rule('city', 'equals', 'pune', 'or')])) === 'c1,c2,c6', 'legacy: OR join');
ok(await members(legacy([rule('city', 'contains', 'u'), rule('city', 'equals', 'pune', 'except')])) === 'c1,c6', 'legacy: EXCEPT join');
ok(await members(legacy([rule('city', 'contains', 'u'), rule('email', 'contains', 'dev', 'except')])) === 'c1,c2',
  'legacy: EXCEPT keeps people whose field is empty (as the browser does)');
ok(await members(legacy([rule('city', 'equals', 'mumbai'), rule('first_name', 'equals', '', 'and')])) === 'c1,c6', 'legacy: rules without a value are skipped');
ok(await members(legacy([rule('events_7d_count', 'gt', '0')])) === 'c2,c6', 'legacy calculated field: events in the last 7 days');
ok(await members(legacy([rule('is_push_subscribed', 'equals', 'true')])) === 'c2', 'legacy calculated field: push subscribed');
ok(await members(legacy([rule('email_opened_7d', 'equals', 'true')])) === 'c1', 'legacy calculated field: opened an email in 7 days');
ok(await members(legacy([], { quick_search: 'PUN' })) === 'c2', 'legacy quick search');
ok(await members({ audience_id: 'eeeeeeee-0000-0000-0000-00000000000a' }) === 'c2', 'saved audience by id');
ok(await members(legacy([{ type: 'group', id: 'g', logic: 'or', join: 'and', children: [rule('city', 'equals', 'pune'), rule('email', 'contains', 'asha')] }])) === 'c1,c2',
  'legacy nested OR group');

// ---------------------------------------------------------------- preview RPC
const p1 = await preview(ir(prop('city', 'equals', 'mumbai')));
ok(p1.ok && p1.count === 2 && p1.exact === true && p1.total_profiles === 3, 'preview: exact count and total profiles');
ok(p1.sample.length === 2 && p1.sample.every((s) => [C(1), C(6)].includes(s.id)), 'preview: sample only from the members');
ok(p1.reachable.email === 1 && p1.reachable.whatsapp === 0 && p1.reachable.web_push === 0, 'preview: reachability per channel');
const est = (await db.query(`SELECT public.audience__count($1, 'production', public.audience_compile($2::jsonb, $1, 'production'), 1) AS r`,
  [A, JSON.stringify(ir(ev('order_placed')))])).rows[0].r;
ok(est.exact === false && est.count === 2, 'large-workspace path returns a labelled estimate (exact=false)');
const sqlText = (await as('authenticated', UA, 'SELECT public.audience_sql_preview($1, $2, $3::jsonb) AS s', [A, 'production', JSON.stringify(ir(prop('city', 'equals', 'mumbai')))])).rows[0].s;
ok(sqlText.includes('$1') && !sqlText.includes(A), 'SQL preview binds the workspace as a parameter, never as text');
const v = (await as('authenticated', UA, 'SELECT public.audience_validate($1, $2, $3::jsonb) AS r', [A, 'production', JSON.stringify(ir(prop('nope', 'equals', 'x')))])).rows[0].r;
ok(v.ok === false && v.error.code === 'AUD_UNKNOWN_FIELD' && v.error.node_id === 'p-nope', 'validate names the failing rule');

// ---------------------------------------------------------------- safety: hostile definitions
ok(await errCode(ir(prop('city; DROP TABLE customers', 'equals', 'x'))) === 'AUD_UNKNOWN_FIELD', 'hostile field name refused');
ok(await errCode(ir(prop('tenant_id', 'equals', B))) === 'AUD_UNKNOWN_FIELD', 'tenant_id is not a filterable field');
ok(await errCode(ir(prop('deleted_at', 'is_set'))) === 'AUD_UNKNOWN_FIELD', 'deleted_at is not a filterable field');
ok((await preview(ir(prop('city', 'equals', "x') OR 1=1; DROP TABLE customers; --")))).count === 0, 'hostile value is just a value');
ok((await preview(ir(prop('city', 'contains', '%')))).count === 0, 'LIKE wildcards in values are literal');
ok((await preview(ir(ev("order_placed' OR '1'='1")))).count === 0, 'hostile event name is just a value');
ok(await errCode(ir(ev('order_placed', { filters: [{ id: 'f', property: "a')||(SELECT 1", operator: 'equals', value: 'x' }] }))) === 'AUD_UNKNOWN_FIELD',
  'hostile event property name refused');
ok(await errCode(ir(ev('order_placed', { aggregation: { kind: 'sum', property: 'amount) FROM pg_user --' } }))) === 'AUD_UNKNOWN_FIELD',
  'hostile aggregation property refused');
ok(await errCode(ir(prop('city', 'raw_sql', 'x'))) === 'AUD_OPERATOR', 'unknown operator refused');
ok(await errCode(ir(ev('order_placed', { operator: '>= 0 OR TRUE --' }))) === 'AUD_OPERATOR', 'unknown count operator refused');
ok(await errCode(ir(ev('order_placed', { window: { kind: 'last', value: '1 day\' OR TRUE --', unit: 'day' } }))) === 'AUD_WINDOW', 'hostile window amount refused');
ok(await errCode(ir(ev('order_placed', { window: { kind: 'last', value: 1, unit: "day'; --" } }))) === 'AUD_WINDOW', 'hostile window unit refused');
ok(await errCode(ir(ev('order_placed', { window: { kind: 'this', unit: 'century' } }))) === 'AUD_WINDOW', 'unknown calendar unit refused');
ok(await errCode(ir(ev('order_placed', { value: '1; DROP TABLE x' }))) === 'AUD_VALUE', 'non-numeric count refused');
ok(await errCode(ir({ kind: 'sql', id: 'x', sql: 'SELECT 1' })) === 'AUD_DEFINITION', 'unknown rule kind refused');
ok(await errCode(ir({ kind: 'sequence', id: 's', steps: [] })) === 'AUD_UNSUPPORTED', 'not-yet-supported kinds are refused, never half-run');
ok(await errCode(ir({ kind: 'reachable', id: 'r', channel: 'pigeon' })) === 'AUD_CHANNEL', 'unknown channel refused');
ok(await errCode(ir({ kind: 'cohort', id: 'k', cohortId: 'eeeeeeee-0000-0000-0000-00000000000b', member: true })) === 'AUD_UNKNOWN_AUDIENCE',
  "another workspace's audience cannot be referenced by id");
ok(await errCode(ir({ kind: 'cohort', id: 'k', cohortSlug: 'b-secret', member: true })) === 'AUD_UNKNOWN_AUDIENCE',
  "another workspace's audience cannot be referenced by slug");
ok(await errCode({ audience_id: 'eeeeeeee-0000-0000-0000-00000000000b' }) === 'AUD_UNKNOWN_AUDIENCE', "another workspace's saved audience cannot be read");
let deep = prop('city', 'equals', 'x');
for (let i = 0; i < 8; i++) deep = { kind: 'group', id: `g${i}`, operator: 'and', children: [deep] };
ok(await errCode(ir(deep)) === 'AUD_LIMIT', 'nesting deeper than 6 refused');
ok(await errCode(ir(...Array.from({ length: 61 }, (_, i) => prop('city', 'equals', `c${i}`)))) === 'AUD_LIMIT', 'more than 60 rules refused');
ok(await errCode(ir(prop('city', 'in', null, { values: Array.from({ length: 501 }, (_, i) => `v${i}`) }))) === 'AUD_VALUE', 'lists over 500 values refused');
ok(await errCode(legacy([{ type: 'condition', id: 'f', left: { kind: 'func', name: 'Lower', args: [] }, operator: 'equals', right: { kind: 'literal', value: 'x' } }]))
  === 'AUD_UNSUPPORTED', 'legacy formula rules refused, never half-run');
ok(await errCode({ version: 1, schemaSlug: 'orders', root: { kind: 'group', id: 'r', operator: 'and', children: [] } }) === 'AUD_SCHEMA_UNSUPPORTED',
  'schemas other than customers refused for now');
ok((await db.query("SELECT to_regclass('public.customers') IS NOT NULL AS t")).rows[0].t, 'customers table still exists after hostile inputs');

// ---------------------------------------------------------------- isolation
ok(await members(ir(prop('city', 'equals', 'mumbai')), B) === 'b1', "same rules in workspace B see only B's people");
ok(await denied(preview(ir(), UB, A)), "a user of workspace B cannot preview workspace A");
ok(await denied(preview(ir(), UX, A)), 'a member without customers.read is refused');
ok(await denied(as('anon', null, 'SELECT public.audience_preview($1, $2, $3::jsonb) AS r', [A, 'production', JSON.stringify(ir())])), 'signed-out callers cannot preview');
ok(await denied(as('authenticated', UA, 'SELECT public.audience_compile($1::jsonb, $2, $3)', [JSON.stringify(ir()), A, 'production'])), 'users cannot call the compiler');
ok(await denied(as('authenticated', UA, 'SELECT * FROM public.audience_member_ids($1, $2, $3::jsonb)', [A, 'production', JSON.stringify(ir())])), 'users cannot call the service member list');
ok(await denied(as('authenticated', UA, "SELECT public.audience__count($1, 'production', 'TRUE', 1)", [A])), 'users cannot call the counter with their own predicate');
const sr = await as('service_role', null, 'SELECT count(*)::int AS n FROM public.audience_member_ids($1, $2, $3::jsonb)', [A, 'production', JSON.stringify(ir())]);
ok(sr.rows[0].n === 3, 'service role can list members');
const cm = await as('authenticated', UA, 'SELECT customer_id FROM public.cohort_members');
ok(cm.rows.length === 1 && cm.rows[0].customer_id === C(2), "cohort_members: user sees only their workspace's rows");
ok(await denied(as('authenticated', UA, `INSERT INTO public.cohort_members (cohort_id, cohort_slug, tenant_id, customer_id)
  VALUES ('eeeeeeee-0000-0000-0000-00000000000a','pune-people','${A}','${C(1)}')`)), 'cohort_members: users cannot add members');
ok(await denied(as('authenticated', UA, 'DELETE FROM public.cohort_members')), 'cohort_members: users cannot remove members');
const cat = await as('authenticated', UA, 'SELECT key FROM public.audience_field_catalog($1, $2)', [A, 'production']);
const keys = cat.rows.map((r) => r.key);
ok(keys.includes('city') && keys.includes('events_7d_count') && !keys.includes('tenant_id') && !keys.includes('location'), 'field catalog lists the whitelist only');

console.log(failures ? `\n${failures} FAILED` : '\nALL PASS');
process.exit(failures ? 1 : 0);
