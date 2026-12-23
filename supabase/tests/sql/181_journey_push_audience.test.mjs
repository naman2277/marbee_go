// Audiences on the Web Push Subscriber schema (176) in a journey: who enters, which devices get the message, filters on devices (D-085).
// Run: node supabase/tests/sql/181_journey_push_audience.test.mjs
import { setup, push } from './_journey_harness.mjs';
const T = await setup(); const { ok, one, q, cust, A, B, UA, UV, UB } = T;
const device = (n, browser, o = {}) => one("INSERT INTO web_push_subscribers (tenant_id, environment, customer_id, fcm_token, subscription_status, browser, os) VALUES ($1,'production',$2,$3,$4,$5,'Windows') RETURNING id", [o.tenant ?? A, n ? cust(n) : null, `${browser}-${n}-${Math.random()}`, o.status ?? 'active', browser]);
for (let n = 1; n <= 9; n += 1) await T.person(n, { device: false, city: n === 3 ? 'Delhi' : 'Pune' });
const chrome1 = await device(1, 'Chrome'); await device(1, 'Firefox'); await device(2, 'Firefox'); await device(3, 'Chrome'); await device(null, 'Chrome');
const rule = (property, value, operator = 'equals') => ({ kind: 'property', id: property, property, operator, value });
const group = (operator, ...children) => ({ kind: 'group', operator, children });
let k = 0;
const pushAudience = (root, tenant = A) => one("INSERT INTO audiences (tenant_id, environment, name, slug, schema_slug, ir_json) VALUES ($1,'production',$2,$2,'web_push_subscriber',$3) RETURNING id", [tenant, `push-${++k}`, JSON.stringify({ root })]);
const enter = (audience_id, more = {}) => ['entry', { kind: 'audience', audience_id, schedule: { repeat: 'once' }, reentry: 'never', ...more }];
const tokens = async (j) => (await q('SELECT s.browser, right(o.customer_id::text,6)::int n FROM web_push_outbox o JOIN web_push_subscribers s ON s.id=o.subscriber_id WHERE o.journey_id=$1 ORDER BY 2,1', [j])).map((r) => `${r.n}:${r.browser}`).join();
const problems = async (steps, links, s) => { const r = await T.publish(await T.journey(T.canvas(steps, links, s))); return r.ok ? '' : r.errors.map((e) => e.message).join('; '); };

const chrome = await pushAudience(group('and', rule('push.browser', 'Chrome')));
{ const j = await T.live({ in: enter(chrome), p: push(), x: ['exit'] }, ['in>p', 'p>x']); await T.run(); await T.run();
  ok(JSON.stringify(Object.keys(await T.where(j))) === '["1","3"]', 'known customers with a matching device enter; the anonymous device does not', await T.where(j));
  ok(await tokens(j) === '1:Chrome,3:Chrome', 'only the matching devices get the message', await tokens(j)); }
{ const j = await T.live({ in: enter(await pushAudience(group('and', rule('push.browser', 'Chrome'), rule('city', 'Delhi')))), p: push(), x: ['exit'] }, ['in>p', 'p>x']); await T.run(); await T.run();
  ok(await tokens(j) === '3:Chrome', 'device and customer rules together', await tokens(j)); }
{ const j = await T.live({ in: enter(chrome), w: ['wait', { value: '1', unit: 'days' }], p: push(), x: ['exit'] }, ['in>w', 'w>p', 'p>x']); await T.run();
  await q("UPDATE web_push_subscribers SET subscription_status='inactive' WHERE id=$1", [chrome1]); await T.later(j, '2 days'); await T.run(); await T.run();
  const why = await one("SELECT string_agg(h.details::text, '|') FROM journey_step_history h JOIN journey_instances i ON i.id=h.instance_id WHERE i.journey_id=$1 AND i.customer_id=$2 AND h.node_id='p'", [j, cust(1)]);
  ok(await tokens(j) === '3:Chrome' && why.includes('entered with'), 'that device unsubscribed: skipped with the reason, the other device is not used instead', [await tokens(j), why]);
  await q("UPDATE web_push_subscribers SET subscription_status='active' WHERE id=$1", [chrome1]); }
{ const c = (config) => T.live({ in: ['entry', { kind: 'event', event_type: `e${++k}`, reentry: 'always' }], c: ['condition', config], y: ['exit'], n: ['exit'] }, ['in>c', 'c.yes>y', 'c.no>n']).then((j) => [j, `e${k}`]);
  const go = async (config, ...ns) => { const [j, ev] = await c(config); for (const n of ns) await T.event(ev, cust(n)); await T.run(); const w = await T.where(j); return ns.map((n) => w[n]?.split('@')[1]).join(''); };
  ok(await go({ check: 'audience', audience_id: chrome }, 1, 2, 9) === 'ynn', 'Condition: in a push subscriber audience');
  ok(await go({ check: 'profile', root: group('and', rule('push.browser', 'Firefox'), rule('city', 'Pune')) }, 1, 2, 3, 9) === 'yynn', 'Condition: device and profile fields in one filter');
  ok(await go({ check: 'profile', root: group('or', rule('push.browser', 'Safari'), rule('city', 'Pune')) }, 9, 3) === 'yn', 'OR: a person without a device can still match on the profile');
  ok(await go({ check: 'profile', root: group('and', rule('city', 'Delhi')) }, 1, 3) === 'ny', 'profile filters work as before'); }
{ await T.ruleAudience(group('and', rule('city', 'Pune')));
  const j = await T.live({ in: enter(await T.audience([cust(1)])), p: push(), x: ['exit'] }, ['in>p', 'p>x']); await T.run(); await T.run();
  ok(await tokens(j) === '1:Chrome,1:Firefox', 'a customer audience still reaches all devices', await tokens(j)); }
{ // A fixed list created inside the "Add to audience" step: empty, then filled by the journey.
  const make = (uid) => T.asOne(uid, "SELECT audience_list_create($1,'production','From a journey','Created in a journey','customer_id',TRUE)", [A]);
  const l = await make(UA), size = async () => Number(await one("SELECT count(*) FROM audience_members_for($1,'production',$2)", [A, l]));
  ok(await size() === 0, 'a new list is empty, not everyone', await size());
  const j = await T.live({ in: enter(await T.audience([cust(1), cust(2)])), a: ['audience_add', { audience_id: l }], c: ['condition', { check: 'audience', audience_id: l }], y: ['exit'], n: ['exit'] }, ['in>a', 'a>c', 'c.yes>y', 'c.no>n']); await T.run(); await T.run();
  ok(await size() === 2 && await one('SELECT member_count FROM audiences WHERE id=$1', [l]) === 2, 'people who reach the step are on it', [await size(), await T.where(j)]);
  ok(await T.fails(make(UV), 'permission') && await T.fails(make(UB), 'permission'), 'a viewer and another workspace cannot create it'); }
{ const x = { x: ['exit'] };
  ok((await problems({ in: enter(chrome), a: ['audience_add', { audience_id: chrome }], ...x }, ['in>a', 'a>x'])).includes('fixed list'), 'people cannot be added to an audience of devices');
  ok((await problems({ in: enter(await pushAudience(group('and', rule('push.nope', '1')))), ...x }, ['in>x'])).includes('Unknown subscriber field'), 'an unknown device field is explained');
  ok((await problems({ in: enter(await pushAudience(group('and', rule('push.browser', 'Chrome')), B)), ...x }, ['in>x'])).includes('Choose the audience'), "another workspace's audience is unknown");
  const inj = await problems({ in: enter(chrome), c: ['condition', { check: 'profile', root: group('and', rule('push.browser', "x') OR TRUE --")) }], ...x }, ['in>c', 'c.yes>x', 'c.no>x']); ok(inj === '', 'quotes in a value are only text', inj);
  for (const f of ['journey__rule(jsonb,uuid,text)', 'journey__push_audience(uuid,text,uuid)']) ok(!(await one(`SELECT has_function_privilege('anon','public.${f}','EXECUTE') OR has_function_privilege('authenticated','public.${f}','EXECUTE')`)), `${f} cannot be called from outside`); }
T.finish();
