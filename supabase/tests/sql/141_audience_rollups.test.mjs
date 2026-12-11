// Build the numbered chain on PGlite (dry-run stand-ins) through 140, then run 141 (twice). Proves the
// rollups, purchase roles and RFM metrics (D-054, increment 2):
//   • roles are detected from event names (and a confirmed role is never overwritten);
//   • the daily rollup backfills in bounded steps from a watermark and re-counts late events;
//   • metrics (orders, revenue, AOV, recency, lifecycle, engagement, RFM) are right and usable as
//     audience fields in both today's builder and the IR;
//   • isolation — members read only their workspace's rows; writers are internal or service-only;
//     the on-demand refresh needs customers.write.
// Run: node supabase/tests/sql/141_audience_rollups.test.mjs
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
for (const f of files.filter((f) => num(f) < 141)) {
  try { await db.exec(strip(readFileSync(`supabase/sql/${f}`, 'utf8'))); }
  catch (e) { console.log(`(skipped ${f} on PGlite: ${e.message.split('\n')[0]})`); }
}
const s141 = strip(readFileSync('supabase/sql/141_audience_rollups.sql', 'utf8'));
await db.exec(s141);
await db.exec(s141);
ok(true, '141 runs (twice)');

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
const metric = async (cust) => q1('SELECT * FROM customer_metrics WHERE customer_id = $1', [cust]);

// ---------------------------------------------------------------- roles
ok((await q1('SELECT public.audience__detect_roles($1, $2) AS n', [A, 'production'])).n >= 2, 'roles detected for workspace A');
const purchase = await q1(`SELECT * FROM audience_semantic_roles WHERE tenant_id = $1 AND role = 'purchase'`, [A]);
ok(purchase?.event_type === 'order_placed' && purchase?.amount_property === 'amount' && !purchase.confirmed,
  'purchase = order_placed, amount property = amount (unconfirmed)');
ok((await q1(`SELECT event_type FROM audience_semantic_roles WHERE tenant_id = $1 AND role = 'add_to_cart'`, [A]))?.event_type === 'add_to_cart',
  'add_to_cart role detected');

// ---------------------------------------------------------------- rollup (bounded backfill)
let ticks = 0, last;
do { last = (await q1('SELECT public.audience_rollup_tick(31) AS r')).r; ticks += 1; } while (!last.caught_up && ticks < 10);
ok(last.caught_up && ticks >= 2, `backfill is spread over runs and catches up (${ticks} runs)`);
const c1days = await q1(`SELECT count(*)::int AS d, sum(cnt)::int AS n, sum(amount_sum)::numeric AS amt FROM customer_activity_daily
  WHERE customer_id = $1 AND event_type = 'order_placed'`, [C(1)]);
ok(c1days.d === 3 && c1days.n === 3 && Number(c1days.amt) === 1500, 'c1: 3 order days, amounts 500 each (string or number)');
const again = (await q1('SELECT public.audience_rollup_tick(31) AS r')).r;
ok(again.caught_up && (await q1(`SELECT count(*)::int AS n FROM customer_activity_daily WHERE customer_id = $1`, [C(1)])).n === 3,
  're-running the tick does not double count');

// ---------------------------------------------------------------- metrics (on demand, customers.write)
const r = (await as('authenticated', UA, 'SELECT public.audience_metrics_refresh($1, $2) AS r', [A, 'production'])).rows[0].r;
ok(r.customers === 3, `on-demand refresh by a workspace admin (${r.customers} customers with activity)`);
const m1 = await metric(C(1)), m2 = await metric(C(2)), m6 = await metric(C(6));
ok(m1.orders === 3 && Number(m1.revenue) === 1500 && Number(m1.aov) === 500, 'c1: 3 orders, ₹1,500, AOV ₹500');
ok(m1.lifecycle_stage === 'Active' && m2.lifecycle_stage === 'New' && m6.lifecycle_stage === 'Prospect',
  'lifecycle: c1 Active (35 days), c2 New (first order 5 days ago), c6 Prospect (never bought)');
ok(m6.rfm_segment === 'No purchase' && m6.r_score === null, 'non-buyers get no RFM scores');
ok(m1.r_score === 1 && m2.r_score === 2 && m1.f_score === 2 && m2.f_score === 1, 'R / F quintiles inside the workspace');
ok(m6.active_days_30d === 1 && m6.engagement_score === 7 && m1.engagement_score === 0, 'active days and engagement score');
ok(await denied(as('authenticated', UX, 'SELECT public.audience_metrics_refresh($1, $2)', [A, 'production'])),
  'a member without customers.write cannot trigger a refresh');
ok(await denied(as('authenticated', UB, 'SELECT public.audience_metrics_refresh($1, $2)', [A, 'production'])),
  'another workspace cannot trigger a refresh');

// ---------------------------------------------------------------- metrics as audience fields
ok(await members(legacy([rule('orders_count', 'gte', '2')])) === 'c1', 'builder: orders ≥ 2');
ok(await members(legacy([rule('lifecycle_stage', 'equals', 'new')])) === 'c2', 'builder: lifecycle stage is New (any case)');
ok(await members(legacy([rule('rfm_segment', 'equals', 'No purchase')])) === 'c6', 'builder: RFM segment No purchase (guardrails still apply)');
ok(await members(legacy([rule('days_since_last_purchase', 'gt', '30')])) === 'c1', 'builder: days since last purchase > 30');
ok(await members(ir(prop('revenue_total', 'gte', 1000))) === 'c1', 'IR: revenue ≥ ₹1,000');
ok(await members(ir(prop('engagement_score', 'gt', 0))) === 'c2,c6', 'IR: engagement score > 0');
ok(await members(ir(prop('last_purchase_at', 'in_last', 7, { unit: 'day' }))) === 'c2', 'IR: last purchase in the last 7 days');
const pv = await preview(legacy([rule('rfm_segment', 'equals', 'hibernating')]));
ok(pv.ok && pv.count === 2, 'preview RPC counts an RFM segment');

// ---------------------------------------------------------------- late events and confirmed roles
await db.exec(`INSERT INTO events (tenant_id, customer_id, event_type, timestamp, properties)
  VALUES ('${A}','${C(6)}','order_placed', now(), '{"amount":"250"}')`);
await db.query('SELECT public.audience_rollup_tick(31)');
await db.query('SELECT public.audience_metrics_nightly()');
const m6b = await metric(C(6));
ok(m6b.orders === 1 && Number(m6b.revenue) === 250 && m6b.lifecycle_stage === 'New', 'a new order is picked up by the next tick + nightly run');
ok((await q1(`SELECT count(*)::int AS n FROM customer_metrics WHERE tenant_id = $1`, [B])).n === 1, 'nightly covers every workspace (B too)');
await as('authenticated', UA, 'SELECT public.audience_set_role($1, $2, $3, $4, $5)', [A, 'production', 'purchase', 'add_to_cart', '']);
await db.query('SELECT public.audience__detect_roles($1, $2)', [A, 'production']);
const conf = await q1(`SELECT * FROM audience_semantic_roles WHERE tenant_id = $1 AND role = 'purchase'`, [A]);
ok(conf.confirmed && conf.event_type === 'add_to_cart', 'detection never overwrites a role the workspace confirmed');
ok(await denied(as('authenticated', UX, 'SELECT public.audience_set_role($1, $2, $3, $4)', [A, 'production', 'purchase', 'x'])),
  'setting a role needs customers.write');

// ---------------------------------------------------------------- isolation
const seenA = await as('authenticated', UA, 'SELECT DISTINCT tenant_id FROM customer_metrics');
ok(seenA.rows.length === 1 && seenA.rows[0].tenant_id === A, 'members read only their workspace\'s metrics');
const seenB = await as('authenticated', UB, 'SELECT count(*)::int AS n FROM customer_activity_daily WHERE tenant_id = $1', [A]);
ok(seenB.rows[0].n === 0, 'another workspace sees none of A\'s activity');
ok(await denied(as('authenticated', UA, `INSERT INTO customer_metrics (tenant_id, environment, customer_id) VALUES ($1, 'production', $2)`, [A, C(2)])),
  'members cannot write metrics');
ok(await denied(as('authenticated', UA, 'UPDATE audience_semantic_roles SET confirmed = false')), 'members cannot edit roles directly');
ok(await denied(as('anon', null, 'SELECT count(*) FROM customer_metrics')), 'anon cannot read metrics');
ok(await denied(as('authenticated', UA, 'SELECT public.audience_rollup_tick()')), 'members cannot run the rollup');
ok(await denied(as('authenticated', UA, 'SELECT public.audience__refresh_metrics($1, $2)', [A, 'production'])), 'members cannot call internals');
ok(await denied(as('authenticated', UA, 'SELECT count(*) FROM audience_rollup_state')), 'rollup state is service-only');
const srv = await as('service_role', null, 'SELECT public.audience_metrics_nightly() AS r');
ok(srv.rows[0].r.workspaces >= 2, 'service role runs the nightly job');

console.log(failures ? `\n${failures} FAILED` : '\nALL PASS');
process.exit(failures ? 1 : 0);
