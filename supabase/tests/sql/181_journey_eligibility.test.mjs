// Journeys and the one eligibility check (D-088): Suppression hub and rules, recording only or blocking, message type,
// anonymous devices, two messages in one move, one check per batch, tenant isolation.
// Run from the repo root: node supabase/tests/sql/181_journey_eligibility.test.mjs
import { readFileSync } from 'node:fs';
import { setup, push } from './_journey_harness.mjs';

const T = await setup();
const { db, q, one, ok, asOne, person, audience, cust, pushes, A, B, UA } = T;
await db.exec(readFileSync('supabase/sql/184_journey_report.sql', 'utf8'));
let n = 7000;
const people = async (count, o = {}) => { const r = []; for (let i = 0; i < count; i++) { n += 1; await person(n, o); r.push(n); } return r; };
const mode = (m) => db.query("UPDATE tenants SET settings = coalesce(settings, '{}') || jsonb_build_object('eligibility_v2', $1::text) WHERE id = $2", [m, A]);
const suppress = (k, legal = false, tenant = A) => db.query("INSERT INTO suppressions (tenant_id, environment, address_type, address_norm, channel, reason, legal, source) VALUES ($1, 'production', 'email', $2, '*', $3, $4, 'test')", [tenant, `p${k}@x.test`, legal ? 'unsubscribe' : 'manual', legal]);
const rule = (name, kind, params) => one("INSERT INTO suppression_rules (tenant_id, environment, name, kind, params) VALUES ($1, 'production', $2, $3, $4) RETURNING id", [A, name, kind, JSON.stringify(params)]);
const send = async (ns, more = {}, tenant = A) => {
  const j = await T.live({ in: ['entry', { audience_id: await audience(ns.map(cust), tenant) }], m: push('Hello', more), x: ['exit'] }, ['in>m', 'm>x'], {}, tenant);
  await T.run(); return j;
};
const got = async (j) => (await pushes(j)).map((p) => p.n);
const step = async (j, k, ev) => (await q('SELECT h.details AS d FROM journey_step_history h JOIN journey_instances i ON i.id = h.instance_id WHERE i.journey_id = $1 AND i.customer_id = $2 AND h.event = $3 ORDER BY h.id DESC LIMIT 1', [j, cust(k), ev]))[0]?.d;
const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

{ // recording only (the default)
  const [a, b] = await people(2); await suppress(b);
  const j = await send([a, b]);
  ok(same(await got(j), [a, b]), 'recording only: everybody still gets the message', await got(j));
  ok((await step(j, b, 'queued'))?.would_skip === 'On suppression list' && !('would_skip' in (await step(j, a, 'queued'))), 'recording only: the step notes who blocking would skip', await step(j, b, 'queued'));
  const rep = await asOne(UA, 'SELECT journey_report($1, 30)', [j]);
  ok(rep.problems.some((p) => p.event === 'would_skip' && p.why === 'On suppression list' && Number(p.n) === 1), 'the report counts them', rep.problems);
}
{ // blocking
  await mode('enforce');
  const [a, b, c, d] = await people(4); await suppress(b); await suppress(c, true);
  await db.query("UPDATE customers SET city = 'Goa' WHERE id = $1", [cust(d)]);
  const r = await rule('No Goa', 'field_equals', { field: 'city', value: 'Goa' });
  const j = await send([a, b, c, d]);
  ok(same(await got(j), [a]), 'blocking: suppressed addresses and rule matches get nothing', await got(j));
  ok((await step(j, b, 'skipped'))?.why === 'On suppression list' && (await step(j, c, 'skipped'))?.why === 'Unsubscribed (address)' && (await step(j, d, 'skipped'))?.why === 'Suppression rule: No Goa', 'blocking: the reason is on the step', [await step(j, b, 'skipped'), await step(j, d, 'skipped')]);
  ok(Object.values(await T.where(j)).every((w) => w === 'completed@x'), 'blocking: skipped people go on in the journey', await T.where(j));
  // transactional
  const [e, f, g] = await people(3);
  await db.query("UPDATE customers SET city = 'Goa' WHERE id = $1", [cust(e)]);
  await db.query("INSERT INTO exclusions (tenant_id, environment, customer_id, reason, source, start_date) VALUES ($1,'production',$2,'Asked for less marketing','manual',current_date), ($1,'production',$3,'STOP','unsubscribe',current_date)", [A, cust(f), cust(g)]);
  // f and g are excluded at entry from an audience, so let them in through an event
  const t = await T.live({ in: ['entry', { kind: 'event', event_type: 'order' }], m: push('Order', { purpose: 'transactional' }), x: ['exit'] }, ['in>m', 'm>x']);
  for (const k of [e, f, g]) await T.event('order', cust(k)); await T.run(); await T.run();
  ok(same(await got(t), [e, f]), 'transactional: marketing rules and exclusions do not stop it, a legal opt-out does', { got: await got(t), where: await T.where(t) });
  await db.query('DELETE FROM suppression_rules WHERE id = $1', [r]);
}
{ // two messages in one move; one push to two devices
  const [a] = await people(1);
  await db.query("INSERT INTO web_push_subscribers (tenant_id, environment, customer_id, fcm_token, subscription_status) VALUES ($1,'production',$2,'second-device','active')", [A, cust(a)]);
  const r = await rule('Two a week', 'frequency_cap', { max: 2, days: 7, scope: 'all' });
  const j = await T.live({ in: ['entry', { audience_id: await audience([cust(a)]) }], m1: push('1'), m2: push('2'), m3: push('3'), x: ['exit'] }, ['in>m1', 'm1>m2', 'm2>m3', 'm3>x']);
  await T.run();
  ok(new Set((await pushes(j)).map((p) => p.content.title)).size === 2 && (await step(j, a, 'skipped'))?.why === 'Suppression rule: Two a week', 'a cap of 2: two messages (to two devices each) go out, the third in the same move is stopped', (await pushes(j)).map((p) => p.content.title));
  await db.query('DELETE FROM suppression_rules WHERE id = $1', [r]);
}
{ // a test run counts its own messages, moves its clock over waits, and keeps nothing
  const [a, b] = await people(2);
  const r = await rule('Two a week', 'frequency_cap', { max: 2, days: 7, scope: 'channel' });
  const wait = (value, unit = 'days') => ['wait', { value, unit }];
  const draft = async (nodes, wires, settings = {}) => T.journey(T.canvas({ in: ['entry', { audience_id: await audience([cust(a)]) }], ...nodes, x: ['exit'] }, wires, settings));
  const run = async (j, who = [a]) => (await asOne(UA, 'SELECT journey_test($1, $2::uuid[])', [j, who.map(cust)])).people;
  const ans = (p) => p.steps.filter((s) => ['queued', 'skipped', 'failed'].includes(s.e)).map((s) => (s.e === 'queued' ? 'sent' : s.d.why ?? s.d.error));
  const kept = () => one('SELECT count(*) FROM web_push_outbox'); const before = await kept();
  const three = await draft({ m1: push('1'), m2: push('2'), m3: push('3') }, ['in>m1', 'm1>m2', 'm2>m3', 'm3>x']);
  let t = await run(three, [a, b]);
  ok(t.length === 2 && t.every((p) => JSON.stringify(ans(p)) === JSON.stringify(['sent', 'sent', 'Suppression rule: Two a week'])), 'test run: the third message is stopped by a cap of 2, for each person on their own', t.map(ans));
  ok(await kept() === before, 'test run: nothing stays in the outbox');
  t = await run(await draft({ m1: push('1'), m2: push('2'), w: wait(8), m3: push('3') }, ['in>m1', 'm1>m2', 'm2>w', 'w>m3', 'm3>x']));
  ok(ans(t[0]).every((v) => v === 'sent'), 'test run: after a wait longer than the window the message goes out', ans(t[0]));
  t = await run(await draft({ m1: push('1'), m2: push('2'), w1: wait(2), w2: wait(2), m3: push('3') }, ['in>m1', 'm1>m2', 'm2>w1', 'w1>w2', 'w2>m3', 'm3>x']));
  const due = t[0].steps.filter((s) => s.d.would_wait_until).map((s) => Date.parse(s.d.would_wait_until));
  ok(ans(t[0])[2] === 'Suppression rule: Two a week' && Math.round((due[1] - due[0]) / 864e5) === 2, 'test run: short waits add up and do not reset the cap', [ans(t[0]), due]);
  await mode('shadow');
  t = await run(three);
  ok(ans(t[0]).every((v) => v === 'sent') && t[0].steps.filter((s) => s.d.would_skip).length === 1, 'test run, recording only: all go out, the third with a note', t[0].steps);
  await mode('enforce'); await db.query('DELETE FROM suppression_rules WHERE id = $1', [r]);
  t = await run(await draft({ m1: push('1'), m2: push('2') }, ['in>m1', 'm1>m2', 'm2>x'], { frequency_cap: { enabled: true, count: 1, days: 7 } }));
  ok(ans(t[0])[0] === 'sent' && /^Message limit reached/.test(ans(t[0])[1]), "test run: the journey's own message limit counts too", ans(t[0]));
}
{ // one check per batch
  await db.exec(`CREATE SEQUENCE elig_calls; ALTER FUNCTION eligibility_check_internal(uuid,text,text,text,uuid,uuid[],timestamptz) RENAME TO elig_real;
    CREATE FUNCTION eligibility_check_internal(a uuid, b text, c text, d text, e uuid, f uuid[], g timestamptz DEFAULT NULL) RETURNS TABLE (customer_id UUID, eligible BOOLEAN, reason_code TEXT, layer TEXT, rule_id UUID, detail TEXT)
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$ BEGIN PERFORM nextval('elig_calls'); IF current_setting('test.break', TRUE) = '1' THEN RAISE EXCEPTION 'check broken on purpose'; END IF; RETURN QUERY SELECT * FROM elig_real(a, b, c, d, e, f, g); END $f$`);
  const many = await people(200); await suppress(many[7]);
  const j = await send(many);
  const calls = Number(await one("SELECT CASE WHEN is_called THEN last_value ELSE 0 END FROM elig_calls"));
  ok(calls === 1 && (await got(j)).length === 199, '200 people: one check for the batch, 199 messages', { calls, sent: (await got(j)).length });
  await db.exec("SELECT set_config('test.break', '1', false)");
  const [a] = await people(1); const k = await send([a]);
  ok((await got(k)).length === 0 && (await step(k, a, 'retry'))?.error?.includes('check broken'), 'the check fails: nothing is sent unchecked, the step is tried again', await step(k, a, 'retry'));
  await db.exec("SELECT set_config('test.break', '', false)"); await T.later(k, '2 minutes'); await T.run();
  ok(same(await got(k), [a]), 'and it goes out once the check works');
  await db.exec('DROP FUNCTION eligibility_check_internal(uuid,text,text,text,uuid,uuid[],timestamptz); ALTER FUNCTION elig_real(uuid,text,text,text,uuid,uuid[],timestamptz) RENAME TO eligibility_check_internal');
}
{ // test run, exclusions in the condition, another workspace, script 151 missing
  const [a, b] = await people(2); await suppress(b);
  const d = await T.journey(T.canvas({ in: ['entry', { audience_id: await audience([cust(a)]) }], m: push('T'), x: ['exit'] }, ['in>m', 'm>x']));
  const t = await asOne(UA, 'SELECT journey_test($1, $2::uuid[])', [d, [cust(a), cust(b)]]);
  const ev = (k) => t.people.find((p) => p.customer_id === cust(k)).steps.map((s) => s.e);
  ok(ev(a).includes('queued') && ev(b).includes('skipped') && (await pushes(d)).length === 0, 'the test run shows the same answer and sends nothing', [ev(a), ev(b)]);
  const [e] = await people(1);
  const c = await T.live({ in: ['entry', { kind: 'event', event_type: 'seen' }], c: ['condition', { check: 'reachable' }], y: ['exit'], z: ['exit'] }, ['in>c', 'c.yes>y', 'c.no>z']);
  await db.query("INSERT INTO exclusions (tenant_id, environment, customer_id, reason, source, channel, start_date) VALUES ($1,'production',$2,'No push','manual','web_push',current_date)", [A, cust(e)]);
  await T.event('seen', cust(e)); await T.run(); await T.run();
  ok((await T.where(c))[e] === 'completed@z', '"can get web push": a web push exclusion means no', await T.where(c));
  const [o] = await people(1, { tenant: B }); await suppress(o); // A's list has B's address
  const jb = await send([o], {}, B);
  ok(same(await got(jb), [o]) && !('would_skip' in (await step(jb, o, 'queued'))), "one workspace's list and mode do not touch another's", await step(jb, o, 'queued'));
  await db.exec('ALTER FUNCTION eligibility_check_internal(uuid,text,text,text,uuid,uuid[],timestamptz) RENAME TO elig_gone');
  const [m] = await people(1); await suppress(m); const jm = await send([m]);
  ok(same(await got(jm), [m]), 'where script 151 is not installed, journeys work as before');
  await db.exec('ALTER FUNCTION elig_gone(uuid,text,text,text,uuid,uuid[],timestamptz) RENAME TO eligibility_check_internal');
}
{ // anonymous device
  const w = await one("INSERT INTO web_push_subscribers (tenant_id, environment, fcm_token, subscription_status) VALUES ($1,'production','anon-1','active') RETURNING id", [A]);
  await rule('Everybody', 'field_equals', { field: 'city', value: 'Pune' });
  const j = await T.live({ in: ['entry', { audience_id: await audience([]) }], m: push('Anon'), x: ['exit'] }, ['in>m', 'm>x']);
  await db.query(`SELECT journey__enter(r, ARRAY[$2::uuid], '{}', NULL, now(), TRUE) FROM journey_runtime r WHERE journey_id = $1`, [j, w]);
  await db.query("UPDATE journey_runtime SET state = 'live' WHERE journey_id = $1", [j]); await T.run();
  ok(Number(await one('SELECT count(*) FROM web_push_outbox WHERE journey_id = $1 AND subscriber_id = $2', [j, w])) === 1, 'a device without a known customer: only the device checks apply');
}
T.finish();
