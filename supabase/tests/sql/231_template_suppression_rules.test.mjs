// 231 and 232 on PGlite. 231: rules chosen on a template leave people out of campaigns and broadcasts, templates without
// rules behave as before, other workspaces cannot be reached. 232: approving needs a note; the server records who.
// Run: node supabase/tests/sql/231_template_suppression_rules.test.mjs
import { readFileSync } from 'node:fs';
import { setup } from './_journey_harness.mjs';

const T = await setup();
const { ok, fails, db, one, as, asOne, person, A, B, UA, UV, UB } = T;
const file = (f) => readFileSync(`supabase/sql/${f}`, 'utf8').replace(/\r\n/g, '\n');
if (!(await one("SELECT to_regclass('public.content_templates')"))) for (const f of ['33_content_templates.sql', '34_content_templates_channels.sql']) await db.exec(file(f));
await db.exec('GRANT ALL ON content_templates TO authenticated, anon, service_role');

const sql = file('231_template_suppression_rules.sql');
const def = (fn) => one('SELECT pg_get_functiondef(to_regprocedure($1))', [fn]);
const check = (await db.exec(sql)).at(-1).rows[0], once = await def('public.eligibility_check_internal(uuid,text,text,text,uuid,uuid[],timestamptz)');
await db.exec(sql);
ok(Number(check.connected) === 3 && Number(check.open_to_browser) === 0, '231 connects 3 functions, none open to the browser', check);
ok(once === await def('public.eligibility_check_internal(uuid,text,text,text,uuid,uuid[],timestamptz)'), '231 twice adds its lines once');
await db.exec(sql.split('\n').filter((l) => l.startsWith('--ROLLBACK ')).map((l) => l.slice(11)).join('\n'));
ok(true, '231 rollback lines run'); await db.exec(sql);

// 1 Pune · 2 Delhi · 3 Delhi without email consent · 4 shares the phone of 1 · 5 on the exclusion list, Delhi
for (const [n, o] of [[1, { mobile: '+919800000001' }], [2, { city: 'Delhi' }], [3, { city: 'Delhi', consent_email: false }], [4, { mobile: '+91 98000 00001' }], [5, { city: 'Delhi' }]]) await person(n, { consent_email: true, ...o });
const ids = await one('SELECT array_agg(id ORDER BY id) FROM customers WHERE tenant_id=$1', [A]);
await db.query("INSERT INTO exclusions (tenant_id, environment, customer_id, channel, reason) VALUES ($1,'production',$2,'web_push','out')", [A, ids[4]]);
const rule = (name, city, enabled = false, tenant = A, channels = '{}') => one(`INSERT INTO suppression_rules (tenant_id, name, kind, params, enabled, channels)
  VALUES ($1,$2,'field_equals',$3,$4,$5) RETURNING id`, [tenant, name, { field: 'city', value: city }, enabled, channels]);
const delhi = await rule('No Delhi', 'Delhi'), foreign = await rule('B rule', 'Pune', false, B), smsOnly = await rule('SMS only', 'Pune', false, A, '{sms}');
let n = 0;
const tpl = (suppression, tenant = A, channel = 'web_push') => one("INSERT INTO content_templates (tenant_id, environment, name, slug, channel, content, settings) VALUES ($1,'production',$2,$2,$3,'{}',$4) RETURNING id",
  [tenant, `qa-${++n}`, channel, suppression ? { suppression } : {}]);
/** Prepares a campaign delivery to all five people and returns who is left (1 to 5) and the counts. */
const campaign = async (template, channel = 'web_push') => {
  const d = await one("INSERT INTO deliveries (tenant_id, environment, channel, status, kind, stats) VALUES ($1,'production',$2,'preparing','campaign',$3) RETURNING id", [A, channel, template ? { template_id: template } : {}]);
  await db.query("INSERT INTO customer_delivery_log (tenant_id, environment, customer_id, delivery_id, channel, status) SELECT $1,'production',c,$2,$3,'pending' FROM unnest($4::uuid[]) c", [A, d, channel, ids]);
  const r = await one('SELECT campaign_delivery_suppress($1)', [d]);
  const left = (await one("SELECT array_agg(customer_id ORDER BY customer_id) FROM customer_delivery_log WHERE delivery_id=$1 AND status='pending'", [d]) ?? []).map((x) => ids.indexOf(x) + 1).join('');
  return { left, r, d };
};
ok((await campaign(null)).left === '1234', 'campaign without a template: as before');
ok((await campaign(await tpl(null))).left === '1234', 'template without rules: as before');
const t = await tpl({ rule_ids: [delhi] });
const c = await campaign(t);
ok(c.left === '14' && c.r.targetable === 2 && c.r.excluded === 3 && c.r.targeted === 5, 'a rule that is off for the workspace is applied for this template, also to someone without consent', c);
ok(await one("SELECT rule FROM customer_delivery_log WHERE delivery_id=$1 AND reason_code='rule' LIMIT 1", [c.d]) === 'No Delhi', 'the report names the rule');
ok((await one('SELECT stats FROM deliveries WHERE id=$1', [c.d])).targetable === 2, 'the delivery shows the new count');
ok((await campaign(null)).left === '1234', 'the next campaign without the template is not affected');
ok((await campaign(await tpl({ rule_ids: [foreign, smsOnly, 'junk', '00000000-0000-0000-0000-000000000000'] }))).left === '1234', 'rules of another workspace, another channel, removed or invalid: ignored');
ok((await campaign(await tpl({ rule_ids: 'junk' }))).left === '1234' && (await campaign('junk')).left === '1234', 'damaged settings or template id: ignored');
await db.query("INSERT INTO content_templates (id, tenant_id, environment, name, slug, channel, content, settings) VALUES ('eeeeeeee-0000-0000-0000-00000000000b',$1,'production','b','b','web_push','{}',$2)", [B, { suppression: { rule_ids: [foreign, delhi] } }]);
ok((await campaign('eeeeeeee-0000-0000-0000-00000000000b')).left === '1234', 'a template of another workspace has no effect');
await db.query("UPDATE tenants SET settings = coalesce(settings,'{}') || '{\"eligibility_v2\":\"enforce\"}' WHERE id=$1", [A]);
ok((await campaign(t)).left === '14' && (await campaign(null)).left === '1234', 'the same with the workspace on Blocking');
await db.query("UPDATE tenants SET settings = settings - 'eligibility_v2' WHERE id=$1", [A]);
const cap = await one("INSERT INTO suppression_rules (tenant_id, name, kind, params, enabled) VALUES ($1,'One a week','frequency_cap','{\"max\":1,\"days\":7,\"scope\":\"channel\"}',false) RETURNING id", [A]);
await db.query("INSERT INTO web_push_outbox (tenant_id, environment, idempotency_key, subscriber_id, customer_id, content) SELECT $1,'production','x',id,customer_id,'{\"title\":\"x\"}' FROM web_push_subscribers WHERE customer_id=$2", [A, ids[0]]);
ok((await campaign(await tpl({ rule_ids: [cap] }))).left === '234', 'a message limit chosen on the template skips who already got one');

// (SMS campaigns are not sendable yet; the older step looks at web push devices, which all five have)
ok((await campaign(await tpl({ rule_ids: [] }, A, 'sms'), 'sms')).left === '123', 'SMS: two profiles with one phone number get one message');

const count = (f) => asOne(UA, "SELECT web_push_audience_count($1,'production',$2)", [A, f]);
const plain = await count({}), withT = await count({ template_id: t });
ok(plain.devices === 5 && plain.removed.length === 0, 'broadcast without a template: as before', plain);
ok(withT.devices === 2 && withT.removed.length === 1 && withT.removed[0] === 3 && withT.excluded === 0, 'broadcast with the template: its rule removes 3, the opted-out person among them, nobody is counted twice', withT);
const none = await count({ template_id: await tpl(null) });
ok(none.devices === 5 && none.removed[0] === 0, 'broadcast with a template without rules: nobody removed', none);
const sent = await asOne(UA, "SELECT web_push_broadcast_send($1,'production',$2,'QA','{\"title\":\"x\"}','{\"kind\":\"all\"}',$3,NULL,NULL,'')", [A, 'f0000000-0000-0000-0000-0000000000f1', { template_id: t }]).catch((e) => ({ error: e.message }));
const got = await one("SELECT array_agg(DISTINCT customer_id ORDER BY customer_id) FROM web_push_outbox WHERE idempotency_key <> 'x' AND status='queued'");
ok(got?.map((x) => ids.indexOf(x) + 1).join('') === '14', 'the broadcast itself reaches the counted people only', { sent, got });
ok(await asOne(UA, 'SELECT template_rules_ready()') === true && await fails(as(null, 'SELECT template_rules_ready()')), 'the app can see that 231 was run; only when signed in');
for (const uid of [UA, null]) ok(await fails(as(uid, "SELECT * FROM template_rules_hit($1,'production','web_push',$2,$3)", [A, t, ids])), `${uid ? 'a member' : 'nobody signed in'} cannot call the new functions`);

// ---- 232
await db.exec(file('230_template_edit_permission.sql')); const s232 = file('232_template_approval_note.sql');
await db.exec(s232); ok(Number((await db.exec(s232)).at(-1).rows[0].approval_rule) === 1, '232 runs twice');
const set = (uid, id, status, settings) => as(uid, 'UPDATE content_templates SET status=$2, settings=$3 WHERE id=$1 RETURNING status, settings', [id, status, settings]).then((r) => r[0]);
const x = await tpl(null);
ok(await fails(set(UA, x, 'approved', {}), 'approval note') && await fails(set(UA, x, 'approved', { approval: { note: '  a ' } }), 'approval note'), 'approving without a real note is refused');
const ap = await set(UA, x, 'approved', { tag: 'k', approval: { note: '  Checked the offer dates ', by_name: 'Somebody else', at: '2001-01-01' } });
ok(ap.settings.approval.note === 'Checked the offer dates' && ap.settings.approval.by === UA && ap.settings.approval.by_name === 'a@test' && !ap.settings.approval.at.startsWith('2001') && ap.settings.tag === 'k', 'who and when come from the server', ap);
const pub = await set(UA, x, 'published', { tag: 'z', approval: { note: 'changed', by_name: 'x' } });
ok(pub.settings.approval.note === 'Checked the offer dates' && pub.settings.tag === 'z', 'saving later cannot change the approval', pub);
ok((await set(UA, x, 'draft', {})).settings.approval.note === 'Checked the offer dates' && await fails(set(UA, x, 'approved', {}), 'approval note'), 'approving again needs a new note');
const copy = (await as(UA, "INSERT INTO content_templates (tenant_id, environment, name, slug, channel, content, status, settings) VALUES ($1,'production','c','c','sms','{}','draft',$2) RETURNING settings", [A, pub.settings]))[0];
ok(!copy.settings.approval && copy.settings.tag === 'z', 'a copy starts without an approval', copy);
ok(await set(UV, x, 'approved', { approval: { note: 'let me in' } }) === undefined && await set(UB, x, 'approved', { approval: { note: 'let me in' } }) === undefined, 'a view-only member and another workspace cannot approve');
const edit = (uid, id, status, content, settings = {}) => as(uid, 'UPDATE content_templates SET status = $2, content = $3, settings = $4 WHERE id = $1 RETURNING *', [id, status, content, settings]).then((r) => r[0]);
const okd = { settings: (await set(UA, x, 'approved', { approval: { note: 'Checked again' } })).settings, content: (await as(UA, 'SELECT content FROM content_templates WHERE id = $1', [x]))[0].content };
ok((await edit(UA, x, 'approved', okd.content, { tag: 'n' })).settings.approval.note === 'Checked again', 'saving the same content keeps the approval');
const cut = await edit(UA, x, 'approved', { ...okd.content, title: 'Other words' }, { tag: 'n', approval: okd.settings.approval });
ok(cut.status === 'in_review' && !cut.settings.approval && cut.settings.tag === 'n' && cut.content.title === 'Other words', 'changed content cancels the approval', cut);
await set(UA, x, 'approved', { approval: { note: 'Third time' } }); await set(UA, x, 'published', {});
const live = await edit(UA, x, 'published', { ...okd.content, title: 'Live words' });
ok(live.status === 'published' && !live.settings.approval, 'a published template stays published, without the old note', live);
await db.exec(s232.split('\n').filter((l) => l.startsWith('--ROLLBACK ')).map((l) => l.slice(11)).join('\n'));
ok((await set(UA, x, 'approved', {})).status === 'approved', '232 rollback: as before');
T.finish();
