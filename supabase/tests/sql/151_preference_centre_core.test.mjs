// Build the numbered chain on PGlite (dry-run stand-ins) through 150, then run 151 (twice). Proves the
// preference centre core (D-056): ONE eligibility check with fixed precedence (legal opt-out beats everything,
// transactional bypasses marketing rules), suppression hub + add/remove (legal entries locked), rules stored
// as data (validated), append-only consent ledger fed by service events, tenant isolation and permissions,
// and delivery preparation in shadow vs enforce mode.
// Run: node supabase/tests/sql/151_preference_centre_core.test.mjs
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
for (const f of files.filter((f) => num(f) <= 150)) {
  try { await db.exec(strip(readFileSync(`supabase/sql/${f}`, 'utf8'))); }
  catch (e) { console.log(`(skipped ${f} on PGlite: ${e.message.split('\n')[0]})`); }
}
const s151 = strip(readFileSync('supabase/sql/151_preference_centre_core.sql', 'utf8'));
await db.exec(s151);
await db.exec(s151);
ok(true, '151 runs (twice)');

// ---------------------------------------------------------------- seed
const A = 'aaaaaaaa-0000-0000-0000-00000000000a', B = 'bbbbbbbb-0000-0000-0000-00000000000b';
const UA = 'a1a1a1a1-0000-0000-0000-0000000000a1', UB = 'b1b1b1b1-0000-0000-0000-0000000000b1';
const UR = 'c1c1c1c1-0000-0000-0000-0000000000c1';
const C = (n) => `cccccccc-0000-0000-0000-00000000000${n}`;
const BC = 'dddddddd-0000-0000-0000-000000000001';
const SA = 'eeeeeeee-0000-0000-0000-0000000000a1', ST = 'eeeeeeee-0000-0000-0000-0000000000a2';
const D1 = '99999999-0000-0000-0000-000000000001';
await db.exec(`
  INSERT INTO tenants (id, name, slug, status) VALUES ('${A}','A','tenant-a','active'), ('${B}','B','tenant-b','active');
  INSERT INTO auth.users (id, email) VALUES ('${UA}','a@test'), ('${UB}','b@test'), ('${UR}','r@test');
  INSERT INTO roles (id, tenant_id, name, slug) VALUES
    ('${A.slice(0, 35)}1','${A}','Admin','tenant_admin'), ('${B.slice(0, 35)}1','${B}','Admin','tenant_admin'),
    ('${A.slice(0, 35)}2','${A}','Reader','reader');
  INSERT INTO role_permissions (role_id, permission_id) SELECT '${A.slice(0, 35)}2', id FROM permissions WHERE slug = 'customers.read';
  INSERT INTO tenant_users (tenant_id, user_id, role_id, status) VALUES
    ('${A}','${UA}','${A.slice(0, 35)}1','active'), ('${B}','${UB}','${B.slice(0, 35)}1','active'), ('${A}','${UR}','${A.slice(0, 35)}2','active');
  INSERT INTO customers (id, tenant_id, email, mobile, first_name, city, consent_email, consent_sms, status, deleted_at) VALUES
    ('${C(1)}','${A}','asha@test.in','9800000001','Asha','Pune', true, true,'active', NULL),
    ('${C(2)}','${A}','bina@test.in','9800000002','Bina','Pune', false, true,'active', NULL),
    ('${C(3)}','${A}', NULL,'9800000003','Chet','Pune', true, true,'active', NULL),
    ('${C(4)}','${A}','dev@corp.example.com', NULL,'Dev','Delhi', true, false,'active', NULL),
    ('${C(5)}','${A}','stop@test.in','9800000005','Stop','Pune', true, true,'active', NULL),
    ('${C(6)}','${A}','gone@test.in', NULL,'Gone','Pune', true, false,'active', now()),
    ('${C(7)}','${A}','test@test.in', NULL,'Tess','QA', true, false,'active', NULL),
    ('${BC}','${B}','asha@test.in','9800000001','Bee','Pune', true, true,'active', NULL);
  INSERT INTO information_services (id, tenant_id, name, slug, channel, confirmation_mode, unlimited, status, purpose) VALUES
    ('${SA}','${A}','Newsletter','news','email','simple', true,'active','marketing'),
    ('${ST}','${A}','Order updates','orders','email','simple', true,'active','transactional');
`);

const as = async (role, uid, sql, params = []) => {
  await db.exec(`SET ROLE ${role}; SELECT set_config('request.jwt.claim.sub', '${uid ?? ''}', false);`);
  try { return await db.query(sql, params); } finally { await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', false);`); }
};
const call = async (uid, sql, params = []) => (await as('authenticated', uid, sql, params)).rows[0]?.r;
const rejects = async (p) => { try { await p; return false; } catch { return true; } };
const q1 = async (sql, params = []) => (await db.query(sql, params)).rows[0];
const ALL = [C(1), C(2), C(3), C(4), C(5), C(6), C(7), BC];
const check = async (channel, purpose, svc = null, uid = UA) => {
  const r = await as('authenticated', uid, 'SELECT customer_id, eligible, reason_code, layer FROM public.eligibility_check($1, $2, $3, $4, $5, $6::uuid[])',
    [A, 'production', channel, purpose, svc, ALL]);
  return Object.fromEntries(r.rows.map((x) => [x.customer_id, x]));
};

// ---------------------------------------------------------------- baseline precedence
let e = await check('email', 'marketing');
ok(e[C(1)].eligible, 'consented profile with an email is eligible');
ok(e[C(2)].reason_code === 'no_consent', 'marketing email without email consent → no_consent');
ok(e[C(3)].reason_code === 'no_contact', 'no email address → no_contact');
ok(e[C(6)].reason_code === 'profile_inactive' && e[BC].reason_code === 'profile_inactive', 'deleted profile and another workspace\'s profile → profile_inactive');
e = await check('email', 'transactional');
ok(e[C(2)].eligible, 'transactional ignores marketing consent');
ok(e[C(3)].reason_code === 'no_contact', 'transactional still needs an address');

// ---------------------------------------------------------------- suppressions
const add = (uid, ch, type, vals, reason = 'manual') => call(uid, 'SELECT public.suppression_add($1, $2, $3, $4, $5::text[], $6) AS r', [A, 'production', ch, type, vals, reason]);
const r1 = await add(UA, 'email', 'email', ['STOP@test.in ', 'stop@test.in', 'not-an-email']);
ok(r1.added === 1 && r1.invalid === 1 && r1.repeated === 0, 'add normalises (case/space), dedupes, counts invalid');
ok((await add(UA, 'email', 'email', ['stop@test.in'])).duplicates === 1, 'adding an existing entry is a duplicate, not an error');
ok(await rejects(add(UR, 'email', 'email', ['x@test.in'])), 'reader (customers.read only) cannot add');
ok(await rejects(add(UA, 'email', 'email', ['x@test.in'], 'hard_bounce')), 'members cannot add legal reasons (bounce) by hand');
ok(await rejects(add(UB, 'email', 'email', ['x@test.in'])), 'another workspace\'s admin cannot add to this workspace');
e = await check('email', 'transactional');
ok(e[C(5)].reason_code === 'manual', 'list suppression blocks even transactional email');
// A provider / unsubscribe opt-out (server-written, legal):
await db.exec(`INSERT INTO suppressions (tenant_id, channel, address_type, address_norm, reason, legal, source)
  VALUES ('${A}','*','phone','9800000005','inbound_stop', true,'sms_inbound');`);
e = await check('sms', 'transactional');
ok(e[C(5)].reason_code === 'inbound_stop' && e[C(5)].layer === 'legal', 'legal STOP on phone blocks transactional SMS (legal beats everything)');
await add(UA, 'email', 'domain', ['@Example.com']);
e = await check('email', 'marketing');
ok(e[C(4)].reason_code === 'manual', 'domain suppression covers sub-domains (corp.example.com)');
ok((await q1(`SELECT count(*)::int AS n FROM suppressions WHERE tenant_id = '${B}'`)).n === 0, 'nothing leaked into the other workspace');
e = await (async () => { const r = await as('authenticated', UB, 'SELECT customer_id, eligible FROM public.eligibility_check($1, $2, $3, $4, NULL, $5::uuid[])', [B, 'production', 'email', 'marketing', [BC]]); return r.rows[0]; })();
ok(e.eligible, 'same address in another workspace is not suppressed');

// hub
const hub = await call(UR, "SELECT public.suppression_hub($1, 'production') AS r", [A]);
ok(hub.total >= 3 && hub.summary.manual >= 2 && hub.summary.inbound_stop === 1, 'hub lists address suppressions with a reason summary');
const stopRow = hub.rows.find((x) => x.reason === 'inbound_stop');
ok(stopRow.legal && !stopRow.removable, 'legal entries are flagged and not removable');
ok(await rejects(call(UR, "SELECT public.suppression_hub($1, 'production', NULL, NULL, NULL, 50, 0, true) AS r", [A])), 'export needs suppressions.export');
ok((await call(UA, "SELECT public.suppression_hub($1, 'production', NULL, NULL, NULL, 50, 0, true) AS r", [A])).total >= 3, 'admin can export');
ok(await rejects(call(UB, "SELECT public.suppression_hub($1, 'production') AS r", [A])), 'another workspace cannot read the hub');
ok(await rejects(call(UA, 'SELECT public.suppression_remove($1) AS r', [stopRow.id])), 'legal opt-out cannot be removed');
const dom = hub.rows.find((x) => x.contact === 'example.com');
ok(await call(UA, 'SELECT public.suppression_remove($1) AS r', [dom.id]), 'manual entry can be removed');
ok(await rejects(as('authenticated', UA, `INSERT INTO suppressions (tenant_id, channel, address_type, address_norm, reason) VALUES ('${A}','email','email','z@test.in','manual')`)),
  'no direct writes to suppressions');

// ---------------------------------------------------------------- rules
const save = (uid, name, kind, params, applies = 'marketing', channels = [], id = null) =>
  call(uid, 'SELECT public.suppression_rule_save($1, $2, $3, $4, $5, $6::jsonb, $7, $8::text[]) AS r', [A, 'production', id, name, kind, JSON.stringify(params), applies, channels]);
ok(await rejects(save(UA, 'Bad', 'field_equals', { field: 'tenant_id', value: 'x' })), 'field_equals refuses protected columns');
ok(await rejects(save(UA, 'Bad', 'field_equals', { field: 'nope; drop table', value: 'x' })), 'field_equals refuses unknown columns');
ok(await rejects(save(UA, 'Bad', 'frequency_cap', { max: 0, days: 7 })), 'frequency cap validates bounds');
ok(await rejects(save(UA, 'Bad', 'recent_bounce', { days: 'abc' })), 'non-numeric settings are rejected');
ok(await rejects(save(UR, 'QA', 'field_equals', { field: 'city', value: 'qa' })), 'reader cannot save rules');
const RQ = await save(UA, 'Skip QA city', 'field_equals', { field: 'city', value: 'QA' });
e = await check('email', 'marketing');
ok(e[C(7)].reason_code === 'rule' && e[C(7)].layer === 'rule', 'field_equals rule (case-insensitive) suppresses marketing');
e = await check('email', 'transactional');
ok(e[C(7)].eligible, 'marketing-only rule does not touch transactional');
await db.exec(`INSERT INTO engagement_log (tenant_id, customer_id, channel, message_id, event) VALUES ('${A}','${C(1)}','email','m1','failed');`);
const RB = await save(UA, 'Bounced lately', 'recent_bounce', { days: 30 }, 'all', ['email']);
e = await check('email', 'transactional');
ok(e[C(1)].reason_code === 'rule', 'rule with applies_to=all also gates transactional');
e = await check('sms', 'transactional');
ok(e[C(1)].eligible, 'channel-scoped rule does not apply to other channels');
await call(UA, 'SELECT public.suppression_rule_delete($1) AS r', [RB]);
ok((await check('email', 'transactional'))[C(1)].eligible, 'deleting the rule restores eligibility');
await call(UA, 'SELECT public.suppression_rule_save($1, $2, $3, $4, $5, $6::jsonb, $7, $8::text[], false) AS r',
  [A, 'production', RQ, 'Skip QA city', 'field_equals', JSON.stringify({ field: 'city', value: 'QA' }), 'marketing', []]);
ok((await check('email', 'marketing'))[C(7)].eligible, 'disabled rule is ignored');
ok(await rejects(as('authenticated', UB, 'SELECT public.suppression_rule_delete($1)', [RQ])), 'another workspace cannot delete the rule');

// ---------------------------------------------------------------- profile-condition rules (any field, typed operators, all/any)
await db.exec(`ALTER TABLE customers ADD COLUMN IF NOT EXISTS ltv numeric;
  UPDATE customers SET ltv = 50 WHERE id = '${C(1)}'; UPDATE customers SET ltv = 500 WHERE id = '${C(4)}';`);
const fields = Object.fromEntries((await as('authenticated', UR, 'SELECT field, kind FROM public.suppression_rule_fields()')).rows.map((x) => [x.field, x.kind]));
ok(fields.city === 'text' && fields.ltv === 'number' && fields.dob === 'date' && fields.created_at === 'datetime'
  && fields.consent_sms === 'boolean' && fields.location === 'json', 'field list covers every column (custom ltv included) with its type');
ok(!fields.tenant_id && !fields.id && !fields.environment, 'field list hides internal keys');
const pc = (conditions, match = 'all') => ({ match, conditions });
const badPc = [
  [pc([{ field: 'tenant_id', op: 'equals', value: 'x' }]), 'internal column'],
  [pc([{ field: 'city) OR (true', op: 'equals', value: 'x' }]), 'injection-shaped field'],
  [pc([{ field: 'city', op: 'gt', value: '3' }]), 'number operator on a text field'],
  [pc([{ field: 'dob', op: 'before', value: 'not-a-date' }]), 'bad date'],
  [pc([{ field: 'ltv', op: 'gt', value: 'lots' }]), 'bad number'],
  [pc([{ field: 'ltv', op: 'between', value: '9', value2: '1' }]), 'reversed range'],
  [pc([{ field: 'city', op: 'equals' }]), 'missing value'],
  [pc([]), 'no conditions'],
  [pc(Array.from({ length: 11 }, () => ({ field: 'city', op: 'is_empty' }))), 'more than 10 conditions'],
  [pc([{ field: 'city', op: 'is_empty' }], 'xor'), 'unknown match mode'],
  [pc([{ field: 'created_at', op: 'within_last_days', value: '0' }]), 'zero days'],
];
let allRefused = true;
for (const [params, why] of badPc) if (!(await rejects(save(UA, 'Bad', 'profile_condition', params)))) { allRefused = false; console.log('  not refused:', why); }
ok(allRefused, 'profile_condition refuses bad fields, operators, values and shapes');
const elig = async (params) => {
  const id = await save(UA, 'T', 'profile_condition', params);
  const r = await check('email', 'marketing');
  await call(UA, 'SELECT public.suppression_rule_delete($1) AS r', [id]);
  return [C(1), C(4), C(7)].filter((x) => r[x].reason_code === 'rule').map((x) => x.slice(-1)).join('');
};
ok(await elig(pc([{ field: 'city', op: 'in', values: ['DELHI', ' qa '] }])) === '47', 'is one of (case-insensitive)');
ok(await elig(pc([{ field: 'city', op: 'not_equals', value: 'pune' }, { field: 'ltv', op: 'gt', value: '100' }])) === '4', 'match all: not equals AND number greater than (custom field)');
ok(await elig(pc([{ field: 'city', op: 'equals', value: 'qa' }, { field: 'ltv', op: 'lt', value: '100' }], 'any')) === '17', 'match any');
ok(await elig(pc([{ field: 'ltv', op: 'between', value: '10', value2: '100' }])) === '1', 'number between');
ok(await elig(pc([{ field: 'dob', op: 'is_empty' }])) === '147', 'is empty');
ok(await elig(pc([{ field: 'created_at', op: 'within_last_days', value: '1' }])) === '147'
  && await elig(pc([{ field: 'created_at', op: 'more_than_days_ago', value: '1' }])) === '', 'relative dates');
ok(await elig(pc([{ field: 'consent_sms', op: 'is_false' }])) === '47', 'yes/no field');
ok(await elig(pc([{ field: 'email', op: 'contains', value: 'CORP' }])) === '4'
  && await elig(pc([{ field: 'first_name', op: 'starts_with', value: 'te' }])) === '7'
  && await elig(pc([{ field: 'city', op: 'not_in', values: ['pune'] }])) === '47', 'contains / starts with / not one of');
ok(await elig(pc([{ field: 'city', op: 'equals', value: "x'); DELETE FROM customers; --" }])) === ''
  && (await q1(`SELECT count(*)::int AS n FROM customers WHERE id = '${C(4)}'`)).n === 1, 'quotes in values are data, not SQL');
const RL = await save(UA, 'Gone field', 'profile_condition', pc([{ field: 'ltv', op: 'gt', value: '1' }]));
await db.exec('ALTER TABLE customers DROP COLUMN ltv');
ok((await check('email', 'marketing'))[C(4)].eligible, 'a rule whose field was dropped is skipped, not fatal');
await call(UA, 'SELECT public.suppression_rule_delete($1) AS r', [RL]);

// ---------------------------------------------------------------- service subscription gate
e = await (async () => { const r = await as('authenticated', UA, 'SELECT customer_id, reason_code FROM public.eligibility_check($1, $2, $3, $4, $5, $6::uuid[])', [A, 'production', 'email', 'marketing', SA, [C(1)]]); return r.rows[0]; })();
ok(e.reason_code === 'not_subscribed', 'naming a marketing service requires an active subscription');
await call(UA, 'SELECT public.sub_subscribe($1, $2::uuid[], $3) AS r', [SA, [C(1)], 'manual']);
e = await (async () => { const r = await as('authenticated', UA, 'SELECT eligible FROM public.eligibility_check($1, $2, $3, $4, $5, $6::uuid[])', [A, 'production', 'email', 'marketing', SA, [C(1)]]); return r.rows[0]; })();
ok(e.eligible, 'subscribed → eligible');
ok(await rejects(as('authenticated', UB, 'SELECT * FROM public.eligibility_check($1, $2, $3, $4, NULL, $5::uuid[])', [A, 'production', 'email', 'marketing', [C(1)]])),
  'eligibility_check refuses another workspace');
ok(await rejects(as('authenticated', UA, 'SELECT * FROM public.eligibility_check_internal($1, $2, $3, $4, NULL, $5::uuid[], NULL)', [A, 'production', 'email', 'marketing', [C(1)]])),
  'internal check is not callable by members');

// ---------------------------------------------------------------- reachability now uses the one check
const ov = await call(UA, "SELECT public.sub_services_overview($1, 'production') AS r", [A]);
ok(ov.find((s) => s.id === SA).reachable === 1, 'subscription overview reachable count comes from the eligibility check');

// ---------------------------------------------------------------- ledger
const led = await q1(`SELECT count(*)::int AS n, bool_and(purpose = 'marketing') AS p, bool_and(consent_version = 1) AS v FROM consent_ledger WHERE service_id = '${SA}'`);
ok(led.n === 1 && led.p && led.v, 'service events are mirrored to the ledger with purpose + consent version');
ok((await q1(`SELECT count(*)::int AS n FROM consent_ledger WHERE action = 'opt_out' AND tenant_id = '${A}'`)).n >= 2, 'suppression adds are ledgered');
ok(await rejects(db.query(`UPDATE consent_ledger SET action = 'opt_in' WHERE tenant_id = '${A}'`)), 'ledger rows cannot be updated (even by the owner)');
ok(await rejects(db.query(`DELETE FROM consent_ledger WHERE tenant_id = '${A}'`)), 'ledger rows cannot be deleted');
ok(await rejects(as('authenticated', UA, `INSERT INTO consent_ledger (tenant_id, action, source) VALUES ('${A}','opt_in','x')`)), 'no direct ledger writes');
const log = await call(UR, 'SELECT public.consent_log($1) AS r', [C(1)]);
ok(log.length === 1 && log[0].service === 'Newsletter', 'consent log for a profile (reader)');
ok(await rejects(call(UB, 'SELECT public.consent_log($1) AS r', [C(1)])), 'consent log refuses another workspace');
await db.exec(`UPDATE information_services SET consent_text = 'You agree to weekly mail' WHERE id = '${SA}'`);
ok((await q1(`SELECT consent_version FROM information_services WHERE id = '${SA}'`)).consent_version === 2, 'changing consent text bumps the version');
await db.exec(`UPDATE information_services SET name = 'Newsletter!', consent_version = 9 WHERE id = '${SA}'`);
ok((await q1(`SELECT consent_version FROM information_services WHERE id = '${SA}'`)).consent_version === 2, 'version cannot be set by hand');

// ---------------------------------------------------------------- delivery preparation: shadow then enforce
const hasV1 = (await q1("SELECT to_regprocedure('public.campaign_delivery_suppress_v1(uuid)') IS NOT NULL AS x")).x;
if (!hasV1) {
  console.log('(skipped delivery-prep checks: campaign_delivery_suppress (105/111) did not load on PGlite)');
} else {
  await db.exec(`
    INSERT INTO deliveries (id, tenant_id, channel, status, kind) VALUES ('${D1}','${A}','web_push','preparing','campaign');
    INSERT INTO web_push_subscribers (tenant_id, customer_id, fcm_token, subscription_status) SELECT '${A}', c, 'tok-' || c, 'active' FROM unnest(ARRAY['${C(1)}','${C(2)}','${C(5)}']::uuid[]) c;
    INSERT INTO customer_delivery_log (tenant_id, customer_id, delivery_id, channel, status)
      SELECT '${A}', c, '${D1}', 'web_push', 'pending' FROM unnest(ARRAY['${C(1)}','${C(2)}','${C(5)}']::uuid[]) c;`);
  const run = async () => (await db.query('SELECT public.campaign_delivery_suppress($1) AS r', [D1])).rows[0].r;
  let r = await run();
  const sh = await q1(`SELECT count(*) FILTER (WHERE shadow_reason_code IS NOT NULL)::int AS s FROM customer_delivery_log WHERE delivery_id = '${D1}'`);
  ok(r.eligibility_mode === 'shadow' && sh.s === 1 && (await q1(`SELECT count(*)::int AS n FROM customer_delivery_log WHERE delivery_id = '${D1}' AND status = 'pending'`)).n === 3, 'shadow mode records the would-exclude reason (legal STOP) and excludes nobody');
  ok(await rejects(as('authenticated', UA, 'SELECT public.campaign_delivery_suppress($1)', [D1])), 'delivery prep is server-only');
  await db.exec(`UPDATE tenants SET settings = COALESCE(settings, '{}') || '{"eligibility_v2":"enforce"}' WHERE id = '${A}'; UPDATE deliveries SET status = 'preparing' WHERE id = '${D1}'`);
  r = await run();
  const en = await q1(`SELECT count(*) FILTER (WHERE status = 'excluded' AND reason_code IS NOT NULL)::int AS x FROM customer_delivery_log WHERE delivery_id = '${D1}'`);
  ok(r.eligibility_mode === 'enforce' && en.x === 1 && r.targetable === 2, 'enforce mode excludes with a reason code and recounts');
  const br = await as('authenticated', UA, 'SELECT reason_code, n FROM public.campaign_delivery_eligibility($1::uuid[])', [[D1]]);
  ok(br.rows.length >= 1, 'per-delivery eligibility breakdown is readable by members');
}

// ---------------------------------------------------------------- frequency cap counts messages, not devices (D-088)
{
  const P = 'cccccccc-0000-0000-0000-000000000077';
  await db.exec(`UPDATE suppression_rules SET enabled = false WHERE tenant_id = '${A}';
    INSERT INTO suppression_rules (tenant_id, name, kind, params, channels) VALUES ('${A}', 'Two a week', 'frequency_cap', '{"max":2,"days":7,"scope":"all"}', '{}');
    INSERT INTO customers (id, tenant_id, email, consent_email, status) VALUES ('${P}', '${A}', 'cap@test.in', true, 'active');
    INSERT INTO web_push_subscribers (tenant_id, environment, customer_id, fcm_token, subscription_status) VALUES ('${A}','production','${P}','cap-1','active'), ('${A}','production','${P}','cap-2','active')`);
  const send = (key) => db.query(`INSERT INTO web_push_outbox (tenant_id, environment, idempotency_key, subscriber_id, customer_id, content)
    SELECT '${A}', 'production', $1, id, customer_id, '{"title":"x"}' FROM web_push_subscribers WHERE customer_id = '${P}'`, [key]);
  const deliver = async () => { for (const o of (await db.query("UPDATE web_push_outbox SET status = 'sending', attempts = 1 WHERE status = 'queued' RETURNING id")).rows) await db.query("SELECT complete_web_push($1, 'delivered')", [o.id]); };
  const reason = async (channel = 'web_push') => (await db.query("SELECT coalesce(reason_code, 'ok') AS r FROM eligibility_check_internal($1, 'production', $2, 'marketing', NULL, ARRAY[$3::uuid], NULL)", [A, channel, P])).rows[0].r;
  await send('one'); await deliver();
  const rows = (await q1(`SELECT count(*)::int AS n FROM customer_delivery_log WHERE customer_id = '${P}'`)).n;
  ok(rows === 2 && await reason() === 'ok' && await reason('email') === 'ok', 'one push to two devices (2 log rows) counts as one message');
  await send('two');
  ok(await reason() === 'rule' && await reason('email') === 'rule', 'the second message reaches the cap while it is still queued, on every channel for scope "all"');
  await db.exec(`UPDATE web_push_outbox SET status = 'failed' WHERE idempotency_key = 'two'`);
  ok(await reason() === 'ok', 'a failed message does not count');
  await db.exec(`INSERT INTO customer_delivery_log (tenant_id, customer_id, channel, status) VALUES ('${A}', '${P}', 'email', 'sent')`);
  ok(await reason() === 'rule', 'scope "all" adds other channels');
  await db.exec(`UPDATE suppression_rules SET params = '{"max":2,"days":7,"scope":"channel"}' WHERE name = 'Two a week'`);
  ok(await reason() === 'ok' && await reason('email') === 'ok', 'scope "channel" counts each channel alone');
  // Real-time messages are sent directly by channel-send: a delivery log row, no outbox row.
  await db.exec(`INSERT INTO customer_delivery_log (tenant_id, customer_id, channel, status, message_id) VALUES ('${A}', '${P}', 'web_push', 'failed', gen_random_uuid()::text)`);
  ok(await reason() === 'ok', 'a failed real-time push does not count');
  await db.exec(`INSERT INTO customer_delivery_log (tenant_id, customer_id, channel, status, message_id) VALUES ('${A}', '${P}', 'web_push', 'delivered', 'direct-1')`);
  ok(await reason() === 'rule', 'a real-time push that never used the outbox counts too');
  await db.exec(`DELETE FROM customer_delivery_log WHERE message_id = 'direct-1'`);
  await db.exec(`UPDATE suppression_rules SET params = '{"max":3,"days":60,"scope":"channel"}' WHERE name = 'Two a week';
    INSERT INTO customer_delivery_log (tenant_id, customer_id, channel, status, "timestamp") SELECT '${A}', '${P}', 'web_push', 'delivered', date_trunc('hour', now()) - interval '40 days' + g * interval '1 second' FROM generate_series(1, 2) g`);
  ok(await reason() === 'ok', 'older than the outbox keeps: two devices in one hour count as one (1 + 1 < 3)');
  await db.exec(`UPDATE suppression_rules SET params = '{"max":2,"days":60,"scope":"channel"}' WHERE name = 'Two a week'`);
  ok(await reason() === 'rule', 'a 60-day cap still sees messages older than 30 days');
}
// ---------------------------------------------------------------- Recording only / Blocking (D-088)
{
  const mode = (uid, t = A) => call(uid, 'SELECT public.eligibility_mode($1) AS r', [t]);
  const set = (uid, m, t = A) => call(uid, 'SELECT public.eligibility_mode_set($1, $2) AS r', [t, m]);
  await db.exec(`UPDATE tenants SET settings = '{"keep":1}' WHERE id = '${A}'`);
  ok(await mode(UR) === 'shadow', 'not set = recording only; readers can see it');
  ok(await set(UA, 'enforce') === 'enforce' && await mode(UA) === 'enforce' && (await q1(`SELECT settings->>'keep' AS k FROM tenants WHERE id = '${A}'`)).k === '1', 'an admin switches to blocking; other settings stay');
  ok((await q1("SELECT count(*)::int AS n FROM audit_logs WHERE resource_type = 'eligibility_mode' AND metadata->>'to' = 'enforce'")).n === 1, 'the switch is in the audit log');
  ok(await rejects(set(UR, 'shadow')) && await rejects(set(UB, 'shadow')) && await rejects(mode(UB)) && await rejects(as('anon', null, 'SELECT public.eligibility_mode($1)', [A])), 'no permission, another workspace or not signed in: refused');
  ok(await rejects(set(UA, 'off')) && await rejects(set(UA, null)) && await mode(UA) === 'enforce', 'only the two known modes');
}

console.log(failures ? `\n${failures} FAILED` : '\nALL PASS');
process.exit(failures ? 1 : 0);
