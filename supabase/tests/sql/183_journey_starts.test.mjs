// The four ways into a journey (script 183): audience as people join, form, chatbot; who may start one, and what is checked first.
// Run: node supabase/tests/sql/183_journey_starts.test.mjs
import { readFileSync } from 'node:fs';
import { setup, push } from './_journey_harness.mjs';
const T = await setup();
const { db, ok, fails, q, one, as, A, B, UA, cust } = T;
const sql = readFileSync('supabase/sql/183_journey_starts.sql', 'utf8');
await db.exec(sql); await db.exec(sql);
ok(true, '183 runs (twice)');

const form = (o = {}) => one("INSERT INTO forms (tenant_id, environment, name, slug, status, schema_mapping) VALUES ($1,$2,'Demo form',$3,$4,$5) RETURNING id", [o.tenant ?? A, o.env ?? 'production', `f${Math.random()}`, o.status ?? 'published', JSON.stringify(o.map ?? {})]);
const submit = (f, customer, data = {}, o = {}) => one('INSERT INTO form_submissions (form_id, tenant_id, environment, customer_id, data) VALUES ($1,$2,$3,$4,$5) RETURNING id', [f, o.tenant ?? A, o.env ?? 'production', customer, JSON.stringify(data)]);
const start = (source, id, more = {}) => ['entry', { kind: 'event', source, event_type: `marbee.${source}:${id}`, reentry: 'always', ...more }];
const errors = async (step, tenant = A) => { const r = await T.publish(await T.journey(T.canvas({ in: step, x: ['exit'] }, ['in>x']), tenant), tenant === A ? UA : T.UB); return r.ok ? '' : r.errors.map((e) => e.message).join('; '); };
for (let n = 1; n <= 12; n += 1) await T.person(n);
const hour = ['wait', { value: '1', unit: 'hours' }];

// ---- form
{
  const f = await form(), other = await form();
  const j = await T.live({ in: start('form', f, { rules: [{ property: 'plan', operator: 'equals', value: 'gold' }] }), p: push('Hi {{first_name}}, {{event.topics}}{{event.pan}}'), x: ['exit'] }, ['in>p', 'p>x']);
  await submit(f, cust(1), { plan: 'gold', topics: ['a', 'b'], pan: 'mbe1.xx.yy' }); await submit(f, cust(2), { plan: 'silver' }); await submit(other, cust(3), { plan: 'gold' }); await submit(f, null, { plan: 'gold' });
  await T.run();
  ok(JSON.stringify(await T.where(j)) === '{"1":"completed@x"}', 'a submission lets that person in; wrong answers, another form and unknown people do not', await T.where(j));
  ok((await T.pushes(j))[0]?.content.title === 'Hi P1, a, b', 'answers can be used in the message; an encrypted answer stays out', await T.pushes(j));
  await submit(f, cust(1), { plan: 'gold' }); await T.run(); ok((await T.pushes(j)).length === 2, 'a second submission is a second visit when that is allowed');

  await db.exec('GRANT INSERT ON form_submissions TO anon, authenticated');
  const forged = 'INSERT INTO form_submissions (form_id, tenant_id, environment, customer_id, data) VALUES ($1,$2,$3,$4,$5)';
  await as(null, forged, [f, A, 'production', cust(4), '{"plan":"gold"}']); await as(UA, forged, [f, A, 'production', cust(4), '{"plan":"gold"}']); await T.run();
  ok(await one('SELECT count(*)::int FROM form_submissions WHERE customer_id = $1', [cust(4)]) === 2 && !(await T.where(j))[4], 'rows added with the public key or by a member are saved but start nothing');
  await submit(f, cust(5), { plan: 'gold' }, { tenant: B }); await T.run(); ok(!(await T.where(j))[5], 'a row that names another workspace starts nothing');
  await db.query("UPDATE forms SET status = 'draft' WHERE id = $1", [f]); await submit(f, cust(6), { plan: 'gold' }); await T.run(); ok(!(await T.where(j))[6], 'a form that is not live starts nothing');

  ok((await errors(start('form', ''))).includes('Choose the form'), 'no form: not published'); ok((await errors(start('form', f))).includes('not live'), 'form not live: not published');
  ok((await errors(start('form', await form({ tenant: B })))).includes('Choose the form'), "another workspace's form is unknown");
  ok((await errors(start('form', await form({ env: 'development' })))).includes('Choose the form'), "another environment's form is unknown");
  ok((await errors(start('form', await form({ map: { storage_target: 'schema', target_schema_slug: 'x' } })))).includes('Customer 360'), 'a form that saves no customers is explained');
  ok(await errors(start('form', await form({ map: { storage_target: 'schema', upsert_customer: true } }))) === '', 'linked to customers: fine');
}

// ---- chatbot
{
  const schema = await one("SELECT id FROM schema_definitions WHERE tenant_id = $1 AND table_name = 'customers' LIMIT 1", [A])
    ?? await one("INSERT INTO schema_definitions (tenant_id, environment, name, slug, table_name, status) VALUES ($1,'production','Customer','customer-t','customers','active') RETURNING id", [A]);
  const bot = async (o = {}) => {
    const id = await one("INSERT INTO mb_chatbots (tenant_id, environment, name, slug, status, enable_data_capture, target_schema_id, insert_mode, upsert_key) VALUES ($1,'production','Helper',$2,$3,$4,$5,'upsert','email') RETURNING id", [o.tenant ?? A, `b${Math.random()}`, o.status ?? 'published', o.capture ?? true, o.tenant ? null : schema]);
    for (const k of ['email', 'first_name']) await db.query("INSERT INTO mb_chatbot_field_mappings (chatbot_id, tenant_id, environment, source_field_key, target_field) VALUES ($1,$2,'production',$3,$3)", [id, o.tenant ?? A, k]);
    return id;
  };
  const chat = async (b, details, ago = '0 minutes') => {
    const c = await one("INSERT INTO mb_chatbot_conversations (chatbot_id, tenant_id, environment, last_message_at) VALUES ($1,$2,'production', now() - $3::interval) RETURNING id", [b, A, ago]);
    for (const [k, v] of Object.entries(details)) await db.query("INSERT INTO mb_chatbot_captured_data (conversation_id, chatbot_id, tenant_id, environment, field_name, field_value, normalized_value) VALUES ($1,$2,$3,'production',$4,$5,$5)", [c, b, A, k, v]);
    return c;
  };
  const end = (c) => db.query("UPDATE mb_chatbot_conversations SET status = 'completed' WHERE id = $1", [c]);
  const b = await bot();
  const j = await T.live({ in: start('chatbot', b), w: hour, x: ['exit'] }, ['in>w', 'w>x']);
  const inside = async () => (await q('SELECT c.email FROM journey_instances i JOIN customers c ON c.id = i.customer_id WHERE i.journey_id = $1 ORDER BY 1', [j])).map((r) => r.email).join(' ');
  await end(await chat(b, { email: 'P7@x.test' })); await end(await chat(b, {})); await T.run();
  ok(await inside() === 'p7@x.test', 'details given: a known customer enters; only chatting does not', await inside());
  // As chatbot-runtime does it: end the chat, save the person, mark the details as saved.
  const fresh = await chat(b, { email: 'new@x.test', first_name: 'Nina' }); await end(fresh); await T.run(); ok(await inside() === 'p7@x.test', 'somebody new waits until they are saved');
  await db.query("INSERT INTO customers (tenant_id, environment, email) VALUES ($1,'production','new@x.test')", [A]); await db.query("UPDATE mb_chatbot_captured_data SET mapped_status = 'mapped' WHERE conversation_id = $1", [fresh]); await T.run();
  ok(await inside() === 'new@x.test p7@x.test', 'saved as a customer: they enter', await inside());
  await chat(b, { email: 'p8@x.test' }, '31 minutes'); const busy = await chat(b, { email: 'p9@x.test' }, '3 minutes'); const old = await chat(b, { email: 'p10@x.test' }, '3 days'); const none = await chat(b, {}, '31 minutes');
  ok(await one('SELECT journey__close_silent_chats()') === 1, 'one silent chat is finished'); await T.run();
  ok(await inside() === 'new@x.test p7@x.test p8@x.test', 'the visitor closed the page: they enter after the time-out', await inside());
  ok((await q("SELECT 1 FROM mb_chatbot_conversations WHERE status = 'active' AND id = ANY ($1)", [[busy, old, none]])).length === 3, 'chats still going on, old ones and ones without details are left alone');
  await chat(b, { email: 'gone@x.test', first_name: 'Gita' }, '40 minutes'); await one('SELECT journey__close_silent_chats()'); await T.run();
  ok((await inside()).includes('gone@x.test') && await one("SELECT first_name FROM customers WHERE email = 'gone@x.test'") === 'Gita', 'somebody new who closed the page is saved with their details and enters', await inside());
  const again = await T.live({ in: start('chatbot', b), x: ['exit'] }, ['in>x']); const twice = await chat(b, { email: 'p12@x.test' }); await end(twice); await T.run();
  await db.query("UPDATE mb_chatbot_captured_data SET mapped_status = 'pending' WHERE conversation_id = $1", [twice]); await db.query("UPDATE mb_chatbot_captured_data SET mapped_status = 'mapped' WHERE conversation_id = $1", [twice]); await T.run();
  ok(await one('SELECT count(*)::int FROM journey_instances WHERE journey_id = $1', [again]) === 1, 'one chat starts a journey once, also when its details are saved again later');
  const free = await bot(); await chat(free, { email: 'p11@x.test' }, '31 minutes'); ok(await one('SELECT journey__close_silent_chats()') === 0, 'chatbots no journey listens to are not touched');
  ok((await errors(start('chatbot', ''))).includes('Choose the chatbot'), 'no chatbot: not published'); ok((await errors(start('chatbot', await bot({ status: 'draft' })))).includes('not live'), 'chatbot not live: not published');
  ok((await errors(start('chatbot', await bot({ capture: false })))).includes('does not collect'), 'a chatbot that collects nothing is explained'); ok((await errors(start('chatbot', await bot({ tenant: B })))).includes('Choose the chatbot'), "another workspace's chatbot is unknown");
  ok(await fails(as(UA, 'SELECT journey__close_silent_chats()')) && await fails(as(null, 'SELECT journey__close_silent_chats()')), 'nobody can call it from the app');
}

// ---- audience, as people join
{
  const list = await T.audience([cust(1)]); const joins = (reentry) => ['entry', { kind: 'audience', audience_id: list, schedule: { repeat: 'hourly', joins: true }, reentry }];
  const j = await T.live({ in: joins('never'), w: hour, x: ['exit'] }, ['in>w', 'w>x']);
  await T.run(); ok(JSON.stringify(await T.where(j)) === '{"1":"in@w"}', 'people in the audience enter at once', await T.where(j));
  const gap = Number(await one('SELECT extract(epoch FROM next_entry_at - now()) / 60 FROM journey_runtime WHERE journey_id = $1', [j])); ok(gap > 13 && gap <= 15, 'and it is read again within 15 minutes', gap);
  await db.query("UPDATE cohort_snapshots SET member_ids = member_ids || $2::uuid WHERE cohort_id = $1", [list, cust(2)]); await db.query("INSERT INTO cohort_members (cohort_id, cohort_slug, tenant_id, environment, customer_id) VALUES ($1,'x',$2,'production',$3)", [list, A, cust(2)]);
  await T.run(); ok(!(await T.where(j))[2], 'not before that'); await T.later(j, '16 minutes'); await T.run();
  ok((await T.where(j))[2] === 'in@w' && (await T.stats(j)).totals.entered === 2, 'somebody who joined enters; nobody enters twice', await T.where(j));
  ok((await errors(joins('always'))).includes('entering again'), 'entering again without a pause would never end: refused'); ok(await errors(joins('days').map((x, i) => (i ? { ...x, reentry_days: '7' } : x))) === '', 'after some days is fine');
}
T.finish();
