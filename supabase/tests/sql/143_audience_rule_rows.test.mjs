// Build the numbered chain on PGlite (dry-run stand-ins) through 142, then run 143 (twice). Proves the
// builder rows that carry engine rules (D-054, increment 4):
//   • event rows (did / didn't, at least N times, in a window), audience rows (in / not in), reachable rows;
//   • they mix with field rows under and / or / except, and saved audiences refresh with them;
//   • anything else is refused with an error on the row; names are literals; isolation and internals hold.
// Run: node supabase/tests/sql/143_audience_rule_rows.test.mjs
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
for (const f of files.filter((f) => num(f) < 143)) {
  try { await db.exec(strip(readFileSync(`supabase/sql/${f}`, 'utf8'))); }
  catch (e) { console.log(`(skipped ${f} on PGlite: ${e.message.split('\n')[0]})`); }
}
const s143 = strip(readFileSync('supabase/sql/143_audience_rule_rows.sql', 'utf8'));
await db.exec(s143);
await db.exec(s143);
ok(true, '143 runs (twice)');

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
const denied = async (p) => { try { await p; return false; } catch (e) { return /permission denied|permission to (view|edit)|42501/i.test(e.message); } };
const q1 = async (sql, params = []) => (await db.query(sql, params)).rows[0];
const PUNE = 'eeeeeeee-0000-0000-0000-00000000000a', BSEC = 'eeeeeeee-0000-0000-0000-00000000000b';
const R = (rule, join) => ({ type: 'condition', id: `r-${rule.kind}-${Math.random().toString(36).slice(2, 7)}`, join,
  left: { kind: 'rule', rule }, operator: 'equals', right: { kind: 'literal', value: 'true' } });
const evt = (event, extra = {}) => ({ kind: 'event', event, performed: 'did', operator: 'count_gte', value: 1, window: { kind: 'all_time' }, ...extra });
const last = (days) => ({ kind: 'last', value: days, unit: 'day' });
const pv = async (children) => preview(legacy(children));

// ---------------------------------------------------------------- event rows
ok(await members(legacy([R(evt('order_placed', { window: last(30) }))])) === 'c2', 'did order_placed in the last 30 days → c2');
ok(await members(legacy([R(evt('order_placed', { value: 3, window: last(90) }))])) === 'c1', 'did it at least 3 times in 90 days → c1');
ok(await members(legacy([R(evt('order_placed', { value: 2 }))])) === 'c1', 'at least twice, all time → c1');
ok(await members(legacy([R(evt('order_placed', { performed: 'did_not' }))])) === 'c6', 'never did it → c6 (guardrails still apply)');
ok(await members(legacy([R(evt('order_placed', { performed: 'did_not', window: last(30) }))])) === 'c1,c6', 'not in the last 30 days → c1,c6');
ok(await members(legacy([rule('city', 'equals', 'mumbai'), R(evt('order_placed'), 'and')])) === 'c1', 'mixed with a field row (AND) → c1');
ok(await members(legacy([rule('city', 'equals', 'pune'), R(evt('add_to_cart'), 'or')])) === 'c2,c6', 'OR join → c2,c6');
ok(await members(legacy([R(evt('order_placed', { window: last(30) }), 'except')])) === 'c1,c6', 'EXCEPT join → c1,c6');
ok(await members(legacy([R(evt("x'); DROP TABLE customers; --"))])) === '', 'event names are literals (no injection)');
ok((await q1('SELECT count(*)::int AS n FROM customers')).n > 0, 'customers table intact');

// ---------------------------------------------------------------- audience + reachable rows
ok(await members(legacy([R({ kind: 'cohort', cohortId: PUNE, member: true })])) === 'c2', 'in audience "Pune people" → c2');
ok(await members(legacy([R({ kind: 'cohort', cohortId: PUNE, member: false })])) === 'c1,c6', 'not in it → c1,c6');
ok(await errCode(legacy([R({ kind: 'cohort', cohortId: BSEC, member: true })])) === 'AUD_UNKNOWN_AUDIENCE', 'another workspace\'s audience → refused');
ok(await members(legacy([R({ kind: 'reachable', channel: 'whatsapp' })])) === 'c2', 'reachable on WhatsApp → c2');
ok(await members(legacy([R({ kind: 'reachable', channel: 'email' })])) === 'c1', 'reachable on email → c1 (c6 has an email exclusion)');
ok(await errCode(legacy([R({ kind: 'reachable', channel: 'pigeon' })])) === 'AUD_CHANNEL', 'unknown channel → refused');

// ---------------------------------------------------------------- refusals
ok(await errCode(legacy([R({ kind: 'property', property: 'city', operator: 'equals', value: 'x' })])) === 'AUD_UNSUPPORTED', 'other rule kinds in a row → refused');
ok(await errCode(legacy([R({ kind: 'metric' })])) === 'AUD_UNSUPPORTED', 'metric kind → refused');
ok(await errCode(legacy([{ type: 'condition', id: 'z', left: { kind: 'rule', rule: 'nope' }, operator: 'equals', right: { kind: 'literal', value: 'true' } }])) === 'AUD_UNSUPPORTED', 'a malformed rule → refused');
ok(await errCode(legacy([R(evt('order_placed', { window: { kind: 'last', value: -3, unit: 'day' } }))])) === 'AUD_WINDOW', 'bad window → AUD_WINDOW');
const p = await pv([R(evt('order_placed', { window: last(30) }))]);
ok(p.ok && p.count === 1 && p.exact && p.reachable.whatsapp === 1, 'preview RPC: count + reach for rule rows');
const bad = await pv([R({ kind: 'reachable', channel: 'pigeon' })]);
ok(!bad.ok && bad.error.node_id && bad.error.node_id.startsWith('r-reachable'), 'errors point at the row');

// ---------------------------------------------------------------- saved audiences, refresh, old shapes still work
await db.query(`UPDATE audiences SET filter_json = $1 WHERE id = $2`, [JSON.stringify(legacy([R(evt('order_placed'))]).filter), PUNE]);
const rf = (await as('authenticated', UA, 'SELECT public.audience_refresh($1) AS r', [PUNE])).rows[0].r;
ok(rf.ok && rf.count === 2, 'a saved audience with rule rows refreshes on the server (c1,c2)');
ok(await members(legacy([rule('city', 'equals', 'pune')])) === 'c2', 'plain field rows unchanged');
ok(await members({ audience_id: PUNE }) === 'c1,c2', 'audience_id definitions unchanged');
ok((await q1(`SELECT to_regprocedure('public.audience__legacy_node(jsonb, integer)') IS NULL AS gone`)).gone, 'old internal signature dropped');
ok(await denied(as('authenticated', UA, 'SELECT public.audience__legacy_root($1::jsonb, $2, $3)', ['{}', A, 'production'])), 'members cannot call the internals');
ok(await denied(as('authenticated', UA, 'SELECT public.audience_compile($1::jsonb, $2, $3)', ['{}', A, 'production'])), 'members cannot call the compiler');

console.log(failures ? `\n${failures} FAILED` : '\nALL PASS');
process.exit(failures ? 1 : 0);
