// Web push journeys: every push device of the audience travels by itself, known or anonymous (D-086). And: what each step added is in the path.
// Run: node supabase/tests/sql/181_journey_devices.test.mjs
import { setup, push } from './_journey_harness.mjs';
const T = await setup(); const { ok, one, q, cust, A, B, UA, UB } = T;
const device = (n, browser, o = {}) => one("INSERT INTO web_push_subscribers (tenant_id, environment, customer_id, ecid, fcm_token, subscription_status, permission_status, browser, os) VALUES ($1,'production',$2,$3,$4,$5,$6,$7,'Windows') RETURNING id",
  [o.tenant ?? A, n ? cust(n) : null, o.ecid ?? null, `tok-${Math.random()}`, o.status ?? 'active', o.permission ?? 'granted', browser]);
for (let n = 1; n <= 4; n += 1) await T.person(n, { device: false, city: n === 2 ? 'Delhi' : 'Pune' });
const name = {}; const add = async (key, ...a) => { const id = await device(...a); name[id] = key; return id; };
const rule = (property, value, operator = 'equals') => ({ kind: 'property', id: property, property, operator, value });
const group = (operator, ...children) => ({ kind: 'group', operator, children });
let k = 0;
const pushAudience = (root, tenant = A) => one("INSERT INTO audiences (tenant_id, environment, name, slug, schema_slug, ir_json) VALUES ($1,'production',$2,$2,'web_push_subscriber',$3) RETURNING id", [tenant, `dev-${++k}`, JSON.stringify({ root })]);
const enter = (audience_id, more = {}) => ['entry', { kind: 'audience', people: 'devices', audience_id, schedule: { repeat: 'once' }, reentry: 'never', ...more }];
const where = async (j) => Object.fromEntries((await q("SELECT subscriber_id s, CASE WHEN status IN ('entered','active','waiting') THEN 'in' ELSE status END || '@' || current_node_id w FROM journey_instances WHERE journey_id=$1", [j])).map((r) => [name[r.s], r.w]).sort());
const at = async (j) => Object.entries(await where(j)).map(([n, w]) => `${n}:${w.split('@')[1]}`).join();
const sent = async (j) => (await q('SELECT subscriber_id s, customer_id c FROM web_push_outbox WHERE journey_id=$1', [j])).map((r) => name[r.s] + (r.c ? '*' : '')).sort().join();
const visit = (j, id) => one('SELECT id FROM journey_instances WHERE journey_id=$1 AND subscriber_id=$2', [j, id]);
const why = async (j, id, node) => one("SELECT string_agg(h.details::text,'|') FROM journey_step_history h WHERE h.instance_id=$1 AND h.node_id=$2", [await visit(j, id), node]);
const problems = async (steps, links, s) => { const r = await T.publish(await T.journey(T.canvas(steps, links, s))); return r.ok ? '' : r.errors.map((e) => e.message).join('; '); };
const run2 = async () => { await T.run(); await T.run(); };

const a1 = await add('anon', null, 'Chrome', { ecid: 'visitor-1' }), k1 = await add('k1', 1, 'Chrome'), k1b = await add('k1b', 1, 'Chrome'), k2 = await add('k2', 2, 'Chrome');
await add('off', null, 'Chrome', { status: 'inactive' }); await add('denied', null, 'Chrome', { permission: 'denied' }); await add('other', null, 'Chrome', { tenant: B }); await add('fox', null, 'Firefox');
const chrome = await pushAudience(group('and', rule('push.browser', 'Chrome')));

{ const j = await T.live({ in: enter(chrome), p: push(), x: ['exit'] }, ['in>p', 'p>x']); await run2();
  ok(Object.keys(await where(j)).join() === 'anon,k1,k1b,k2', 'every device that can receive enters, anonymous too; inactive, denied, other browser and other workspace do not', await where(j));
  ok(await sent(j) === 'anon,k1*,k1b*,k2*', 'one message per device, none twice', await sent(j));
  await T.publish(j); await run2();
  ok(Object.keys(await where(j)).length === 4 && await one('SELECT count(*)::int FROM journey_instances WHERE journey_id=$1', [j]) === 4, 'enter once holds per device after publishing again');
  const list = await T.asOne(UA, 'SELECT journey_customers($1,$2)', [j, 'all']); const rows = list.rows, anon = JSON.stringify(rows);
  ok(anon.includes('Anonymous: Chrome on Windows') && anon.includes('"P1"') && rows.length === 4, 'the list names anonymous subscribers by browser', list);
  const p = await T.asOne(UA, 'SELECT journey_customer_path($1)', [await visit(j, a1)]);
  ok(p.customer_id === null && p.device.name === 'Chrome on Windows' && !JSON.stringify(p).includes('tok-') && p.history.some((h) => h.event === 'queued' && h.details.body), 'the path of an anonymous subscriber opens, with the message and without the push token', p);
  ok(await T.asOne(UB, 'SELECT journey_customer_path($1)', [await visit(j, a1)]).then((r) => r === null, () => true), 'another workspace cannot open it');
  await T.deliver(j); const s = await T.stats(j); ok(s.nodes.p.delivered === 4 || JSON.stringify(s).includes('"delivered":4'), 'delivered counts devices', s); }

{ const c = async (config) => { const j = await T.live({ in: enter(chrome), c: ['condition', config], y: ['exit'], n: ['exit'] }, ['in>c', 'c.yes>y', 'c.no>n']); await run2(); return at(j); };
  let r = await c({ check: 'profile', root: group('and', rule('push.os', 'Windows')) }); ok(r === 'anon:y,k1:y,k1b:y,k2:y', 'condition on the device works for anonymous', r);
  r = await c({ check: 'profile', root: group('and', rule('city', 'Pune')) }); ok(r === 'anon:n,k1:y,k1b:y,k2:n', 'condition on the profile: anonymous goes to No', r);
  r = await c({ check: 'audience', audience_id: chrome }); ok(r === 'anon:y,k1:y,k1b:y,k2:y', 'in a push audience', r);
  r = await c({ check: 'audience', audience_id: await T.audience([cust(2)]) }); ok(r === 'anon:n,k1:n,k1b:n,k2:y', 'in a customer audience', r);
  r = await c({ check: 'reachable' }); ok(r === 'anon:y,k1:y,k1b:y,k2:y', 'can receive web push', r); }

{ // reactions and events
  const j = await T.live({ in: enter(chrome), p: push(), w: ['wait_event', { source: 'message', message_node_id: 'p', reaction: 'clicked', timeout_value: 2, timeout_unit: 'days' }], y: ['exit'], n: ['exit'] }, ['in>p', 'p>w', 'w.happened>y', 'w.timeout>n']);
  await run2(); await T.deliver(j); await T.run();
  const msg = (id) => one('SELECT message_id FROM web_push_outbox WHERE journey_id=$1 AND subscriber_id=$2', [j, id]);
  await T.react(await msg(a1)); await T.react(await msg(k1)); await run2();
  let r = await at(j); ok(r === 'anon:y,k1:y,k1b:w,k2:w', 'a click wakes only the device that clicked', r);
  await T.later(j, '3 days'); await run2(); r = await at(j); ok(r === 'anon:y,k1:y,k1b:n,k2:n', 'the others time out', r); }
{ const j = await T.live({ in: enter(chrome), w: ['wait_event', { event_type: 'bought', timeout_value: 2, timeout_unit: 'days', save_as: 'order', details: ['amount'] }], p: push('Paid {{order.amount}}'), n: ['exit'], x: ['exit'] }, ['in>w', 'w.happened>p', 'w.timeout>n', 'p>x']);
  await run2();
  await db_event('bought', null, 'visitor-1', { amount: 42 }); await db_event('bought', null, 'stranger', { amount: 7 }); await T.event('bought', cust(2), { amount: 9 }); await run2();
  ok(await at(j) === 'anon:x,k1:w,k1b:w,k2:x', 'an event of an anonymous browser continues its device; a customer event continues theirs', await at(j));
  const t = (await q('SELECT content->>\'title\' t FROM web_push_outbox WHERE journey_id=$1', [j])).map((x) => x.t).sort().join();
  ok(t === 'Paid 42,Paid 9', 'event values can be used in the message', t);
  ok((await why(j, a1, 'w')).includes('"values"'), 'what the event brought is written in the path', await why(j, a1, 'w')); }

{ // steps that need a customer; AI output
  const list = await T.audience([]);
  const j = await T.live({ in: enter(chrome), u: ['update_profile', { fields: [{ field: 'city', value: 'Goa' }] }], a: ['audience_add', { audience_id: list }], g: ['ai_generate', { prompt: 'Write for {{push.browser}}', output_field: 'ai_text' }], p: push('{{ai_text}}'), x: ['exit'], e: ['exit'] }, ['in>u', 'u>a', 'a>g', 'g.done>p', 'g.failed>e', 'p>x']);
  await run2();
  ok((await why(j, a1, 'u')).includes('no profile') && (await why(j, a1, 'a')).includes('not changed'), 'profile and list steps are skipped with the reason', [await why(j, a1, 'u'), await why(j, a1, 'a')]);
  ok(await one('SELECT city FROM customers WHERE id=$1', [cust(1)]) === 'Goa' && Number(await one('SELECT count(*) FROM cohort_members WHERE cohort_id=$1', [list])) === 2, 'known customers get them, once each');
  const tasks = await T.claim(); ok(tasks.length === 4 && tasks.some((t) => !t.row.customer_id && t.row['push.browser'] === 'Chrome') && !JSON.stringify(tasks).includes('tok-'), 'AI works for anonymous too, with the browser and without the token', tasks);
  for (const t of tasks) await T.complete(t, 'done', { ai_text: `Hello ${t.row.customer_id ? 'you' : 'visitor'}` }); await run2();
  ok((await q("SELECT content->>'title' b FROM web_push_outbox WHERE journey_id=$1 AND subscriber_id=$2", [j, a1]))[0]?.b === 'Hello visitor', 'the generated text goes into the message', await why(j, a1, 'p'));
  const p = await T.asOne(UA, 'SELECT journey_customer_path($1)', [await visit(j, a1)]); const g = p.history.find((h) => h.node_id === 'g' && h.event === 'passed');
  ok(g?.details.values.ai_text === 'Hello visitor' && g.config.output_field === 'ai_text' && !g.config.prompt && p.values.ai_text === 'Hello visitor', 'the path shows what AI generated', g);
  await q('UPDATE customers SET city=\'Pune\' WHERE id=$1', [cust(1)]); await q('UPDATE customers SET city=\'Delhi\' WHERE id=$1', [cust(2)]); }

{ // becomes known on the way, a merge, unsubscribes, deleted
  const j = await T.live({ in: enter(chrome), w: ['wait', { value: '1', unit: 'days' }], p: push(), x: ['exit'] }, ['in>w', 'w>p', 'p>x']); await T.run();
  await q('UPDATE web_push_subscribers SET customer_id=$2 WHERE id=$1', [a1, cust(3)]);
  await q('UPDATE journey_instances SET customer_id=$2 WHERE journey_id=$1 AND customer_id=$3', [j, cust(1), cust(2)]); // two visits of one person: allowed, they are devices
  await q("UPDATE web_push_subscribers SET subscription_status='inactive' WHERE id=$1", [k1b]);
  await T.later(j, '2 days'); await run2();
  ok(await sent(j) === 'anon*,k1*,k2*' && await one('SELECT customer_id FROM journey_instances WHERE id=$1', [await visit(j, a1)]) === cust(3), 'a visitor who becomes known keeps their place and gets a name', await sent(j));
  ok((await why(j, k1b, 'p')).includes('unsubscribed, blocked or expired'), 'a device that unsubscribed is skipped with the reason', await why(j, k1b, 'p'));
  await q("UPDATE web_push_subscribers SET subscription_status='active' WHERE id=$1", [k1b]); await q('UPDATE web_push_subscribers SET customer_id=NULL WHERE id=$1', [a1]);
  await q('DELETE FROM web_push_subscribers WHERE id=$1', [k2]); ok(!('k2' in await where(j)), 'deleting a subscriber deletes their visits'); }

{ // test run, publishing rules, the other kind
  const c = T.canvas({ in: enter(chrome), p: push(), x: ['exit'] }, ['in>p', 'p>x']), j = await T.journey(c); const before = await one('SELECT count(*)::int FROM web_push_outbox');
  const r = await T.asOne(UA, 'SELECT journey_test($1,$2)', [j, [a1, k1, (await q("SELECT id FROM web_push_subscribers WHERE tenant_id=$1 LIMIT 1", [B]))[0].id]]);
  ok(r.people?.length === 2 && r.people.some((x) => x.customer_id === null && x.name.startsWith('Anonymous')) && await one('SELECT count(*)::int FROM web_push_outbox') === before, 'the test walks subscribers of this workspace only and sends nothing', r);
  const x = { x: ['exit'] };
  ok((await problems({ in: enter(await T.audience([cust(1)])), ...x }, ['in>x'])).includes('web push subscribers'), 'a web push journey needs a push audience');
  ok((await problems({ in: enter(chrome, { people: 'all' }), ...x }, ['in>x'])).includes('who the journey is for'), 'an unknown kind is refused');
  const o = await T.live({ in: enter(chrome, { people: 'customers' }), p: push(), x: ['exit'] }, ['in>p', 'p>x']); await run2();
  ok(await one('SELECT count(*)::int FROM journey_instances WHERE journey_id=$1 AND subscriber_id IS NULL', [o]) === 1 && await sent(o) === 'k1*,k1b*', 'known customers: one path per customer, as before', await sent(o));
  ok(await T.fails(q('INSERT INTO journey_instances (tenant_id,environment,journey_id,status) VALUES ($1,\'production\',$2,\'active\')', [A, o]), 'traveller'), 'a visit always has a traveller');
  for (const f of await q("SELECT p.oid::regprocedure::text f FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname LIKE 'journey\\_\\_%' AND (has_function_privilege('anon',p.oid,'EXECUTE') OR has_function_privilege('authenticated',p.oid,'EXECUTE'))")) ok(false, `${f.f} can be called from outside`);
  ok(await one("SELECT count(*)::int FROM pg_proc WHERE proname='journey__enter'") === 1, 'one version of journey__enter'); }
T.finish();
function db_event(type, c, ecid, props) { return q("INSERT INTO events (tenant_id, environment, event_type, customer_id, ecid, properties, source, timestamp) VALUES ($1,'production',$2,$3,$4,$5,'api', now())", [A, type, c, ecid, JSON.stringify(props)]); }
