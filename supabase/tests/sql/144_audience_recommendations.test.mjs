// Build the numbered chain on PGlite (dry-run stand-ins) through 143, then run 144 (twice). Proves Recommended
// audiences (D-054, increment 6):
//   • audience_recommend_stats counts many definitions in one call, with revenue at stake from customer_metrics;
//     a bad definition returns its error and the rest still count; at most 40; guardrails apply;
//   • audience_recommendation_set / _state: dismiss, created (own-workspace audiences only), clear; validated keys;
//   • only members who can view customers; other workspaces see nothing; no direct writes.
// Run: node supabase/tests/sql/144_audience_recommendations.test.mjs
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
for (const f of files.filter((f) => num(f) < 144)) {
  try { await db.exec(strip(readFileSync(`supabase/sql/${f}`, 'utf8'))); }
  catch (e) { console.log(`(skipped ${f} on PGlite: ${e.message.split('\n')[0]})`); }
}
const s144 = strip(readFileSync('supabase/sql/144_audience_recommendations.sql', 'utf8'));
await db.exec(s144);
await db.exec(s144);
ok(true, '144 runs (twice)');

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


// ---------------------------------------------------------------- purchase history (sql/141 jobs)
await q1('SELECT public.audience__detect_roles($1, $2) AS n', [A, 'production']);
let tick; let n = 0;
do { tick = (await q1('SELECT public.audience_rollup_tick(31) AS r')).r; n += 1; } while (!tick.caught_up && n < 10);
await as('authenticated', UA, 'SELECT public.audience_metrics_refresh($1, $2)', [A, 'production']);
const stats = async (defs, uid = UA, tenant = A) =>
  (await as('authenticated', uid, 'SELECT public.audience_recommend_stats($1, $2, $3::jsonb) AS r', [tenant, 'production', JSON.stringify(defs)])).rows[0].r;

// ---------------------------------------------------------------- stats
const s = await stats([
  { key: 'everyone', definition: legacy([]) },
  { key: 'buyers', definition: legacy([rule('orders_count', 'gte', '1')]) },
  { key: 'cart', definition: legacy([R(evt('add_to_cart', { window: last(7) }))]) },
  { key: 'bad', definition: legacy([R({ kind: 'reachable', channel: 'pigeon' })]) },
  { key: 'pune', definition: legacy([rule('city', 'equals', 'Pune')]) },
]);
const item = (k) => s.items.find((i) => i.key === k);
ok(s.total_profiles === 3, 'total profiles skip deleted, merged and excluded people (c1, c2, c6)');
ok(s.has_metrics === true, 'purchase history detected');
ok(item('everyone').ok && item('everyone').count === 3, 'empty rules = everyone (3)');
ok(item('buyers').count === 2 && Number(item('buyers').revenue) === 1800, 'buyers: 2 people, ₹1,800 spent (500×3 + 300)');
ok(item('cart').count === 1 && Number(item('cart').revenue ?? 0) === 0, 'cart in 7 days: 1 person, no spend');
ok(item('bad').ok === false && item('bad').error.code === 'AUD_CHANNEL', 'a bad definition returns its error');
ok(item('pune').ok && item('pune').count === 1, '…and the rest still count');
ok(s.items.map((i) => i.key).join(',') === 'everyone,buyers,cart,bad,pune', 'items come back in order with their keys');
let tooMany = false;
try { await stats(Array.from({ length: 41 }, (_, i) => ({ key: 'k' + i, definition: legacy([]) }))); } catch (e) { tooMany = /At most 40/.test(e.message); }
ok(tooMany, 'more than 40 definitions refused');
ok((await stats([{ key: 'b', definition: legacy([]) }], UB, B)).total_profiles === 1, 'workspace B counts only its own profiles');
ok(await denied(stats([{ key: 'x', definition: legacy([]) }], UX)), 'a member without customer access is refused');
ok(await denied(stats([{ key: 'x', definition: legacy([]) }], UB, A)), 'another workspace is refused');
ok(await denied(as('anon', null, 'SELECT public.audience_recommend_stats($1, $2, $3::jsonb)', [A, 'production', '[]'])), 'anon is refused');

// ---------------------------------------------------------------- dismiss / created state
const set = (key, status, aud = null, uid = UA, tenant = A) =>
  as('authenticated', uid, 'SELECT public.audience_recommendation_set($1, $2, $3, $4, $5)', [tenant, 'production', key, status, aud]);
const rows = async (uid, tenant = A) =>
  (await as('authenticated', uid, 'SELECT recipe_key, status, audience_id FROM public.audience_recommendation_state WHERE tenant_id = $1 ORDER BY recipe_key', [tenant])).rows;
await set('champions', 'dismissed');
await set('winback_lapsed', 'created', PUNE);
const mine = await rows(UA);
ok(mine.length === 2 && mine[0].recipe_key === 'champions' && mine[0].status === 'dismissed', 'dismissed is stored');
ok(mine[1].status === 'created' && mine[1].audience_id === PUNE, 'created is stored with its audience');
ok((await rows(UB, A)).length === 0, 'another workspace cannot read them');
await set('champions', 'created', PUNE);
ok((await rows(UA))[0].status === 'created', 'setting again updates the card');
await set('champions', null);
ok((await rows(UA)).length === 1, 'null clears it');
let cross = false; try { await set('loyal', 'created', BSEC); } catch (e) { cross = /not in this workspace/.test(e.message); }
ok(cross, "another workspace's audience is refused");
let badKey = false; try { await set("x'; drop table audiences; --", 'dismissed'); } catch (e) { badKey = /Invalid recommendation key/.test(e.message); }
ok(badKey, 'keys are validated');
let badStatus = false; try { await set('loyal', 'hacked'); } catch (e) { badStatus = /dismissed or created/.test(e.message); }
ok(badStatus, 'statuses are validated');
ok(await denied(set('loyal', 'dismissed', null, UX)), 'a member without customer access cannot set state');
ok(await denied(set('loyal', 'dismissed', null, UB, A)), 'another workspace cannot set state');
ok(await denied(as('authenticated', UA, "INSERT INTO public.audience_recommendation_state (tenant_id, environment, recipe_key, status) VALUES ($1, 'production', 'x', 'dismissed')", [A])), 'no direct writes');
await db.query('DELETE FROM audiences WHERE id = $1', [PUNE]);
ok((await rows(UA))[0].audience_id === null, 'deleting the audience keeps the card marked created, without a link');

console.log(failures ? `\n${failures} FAILED` : '\nALL PASS');
process.exit(failures ? 1 : 0);
