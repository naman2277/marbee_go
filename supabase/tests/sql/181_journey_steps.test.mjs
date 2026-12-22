// Every step a journey offers (spec section 6): normal, missing data, wrong settings, failure and retry, two people on different paths.
// Run from the repo root: node supabase/tests/sql/181_journey_steps.test.mjs
import { setup, push } from './_journey_harness.mjs';

const T = await setup();
const { db, q, one, ok, person, audience, ruleAudience, event, cust, A, B } = T;
let n = 100;
/** New people. */
const people = async (count, f = () => ({})) => { const r = []; for (let i = 0; i < count; i++) { n += 1; await person(n, f(i)); r.push(n); } return r; };
const ids = (ns) => ns.map(cust);
const rule = (property, operator, value) => ({ kind: 'group', operator: 'and', children: [{ kind: 'property', id: 'x', property, operator, value }] });
const OUTS = { condition: ['yes', 'no'], wait_event: ['happened', 'timeout'], webhook: ['done', 'failed'], ai_generate: ['done', 'failed'], best_offer: ['offer', 'no_offer'] };
/** entry > s > one exit step per exit of s ("x_<exit>"). */
const flow = async (ns, type, config, o = {}) => {
  const outs = o.outs ?? OUTS[type] ?? ['next'];
  const steps = { in: ['entry', o.entry ?? { audience_id: await audience(ids(ns)) }], s: [type, config], ...Object.fromEntries(outs.map((x, i) => [`x${i}`, ['exit']])) };
  const id = await T.live(steps, ['in>s', ...outs.map((x, i) => `s.${x}>x${i}`)], o.settings);
  await T.run();
  return id;
};
const at = async (j, k) => (await T.where(j))[k];
/** Problems of one step's settings, as Publish shows them. */
const refuse = async (type, config, like, label) => {
  const j = await T.journey(T.canvas({ in: ['entry', { audience_id: some }], s: [type, config] }, ['in>s']));
  const r = await T.publish(j);
  ok(!r.ok && r.errors.some((e) => e.node_id === 's' && e.message.includes(like)), label ?? `${type}: publishing says "${like}"`, r);
};
const hist = (j, k, ev) => q('SELECT h.details FROM journey_step_history h JOIN journey_instances i ON i.id = h.instance_id WHERE i.journey_id=$1 AND i.customer_id=$2 AND h.event=$3 ORDER BY h.id', [j, cust(k), ev]).then((r) => r.map((x) => x.details));
const some = await audience(ids(await people(1)));
const past = (d) => new Date(Date.now() - d * 864e5).toISOString().slice(0, 16);

console.log('\n-- Web push');
{
  const [a, b, c, d, e] = await people(5, (i) => ({ device: i !== 1, first_name: i === 4 ? null : `Name${i}` }));
  await db.query("INSERT INTO exclusions (tenant_id, environment, customer_id, channel, reason) VALUES ($1,'production',$2,'web_push','opt out')", [A, cust(c)]);
  await db.query("UPDATE web_push_subscribers SET subscription_status='inactive' WHERE customer_id=$1", [cust(d)]);
  const j = await flow([a, b, c, d, e], ...push('Hi {{first_name|there}}'));
  const p = await T.pushes(j);
  ok(p.length === 2 && p.find((x) => x.n === a).content.title === 'Hi Name0', 'normal: queued with the name filled in', p);
  ok(p.find((x) => x.n === e)?.content.title === 'Hi there', 'no name: the fallback is used', p);
  ok((await hist(j, b, 'skipped'))[0]?.why.includes('No device') && (await hist(j, d, 'skipped'))[0]?.why.includes('No device'), 'no device, or unsubscribed: not sent, reason recorded, goes on');
  ok((await hist(j, c, 'skipped'))[0]?.why.includes('exclusion') && (await at(j, c)) === 'completed@x0', 'opted out: not sent, reason recorded, goes on');
  await refuse('send_web_push', { title: '' }, 'Write a title'); await refuse('send_web_push', { title: 'x', url: 'shop.test' }, 'https://');
  await refuse('send_web_push', { title: 'x', provider_id: '00000000-0000-0000-0000-000000000009' }, 'switched off');
  await refuse('send_web_push', { title: 'Hi {{first_name' }, '', 'send_web_push: a broken {{field}} is refused');
}
for (const t of ['send_email', 'send_sms', 'send_whatsapp', 'send_rcs', 'send_in_app', 'send_app_push']) await refuse(t, {}, 'not connected yet');

console.log('\n-- Wait');
{
  const [a, b] = await people(2);
  const j = await flow([a, b], 'wait', { value: '3', unit: 'days' });
  await T.later(j, '2 days 23 hours'); await T.run();
  ok((await at(j, a)) === 'in@s', 'before the time: stays');
  await T.later(j, '1 hour'); await T.run();
  ok((await at(j, a)) === 'completed@x0', 'after three days: goes on');
  for (const [v, u] of [['30', 'minutes'], ['5', 'hours'], ['2', 'weeks']]) {
    const [k] = await people(1); const jj = await flow([k], 'wait', { value: v, unit: u });
    const secs = Number(await one('SELECT extract(epoch FROM next_run_at - step_entered_at) FROM journey_instances WHERE journey_id=$1', [jj]));
    ok(secs === Number(v) * { minutes: 60, hours: 3600, weeks: 604800 }[u], `${v} ${u} is exact`, secs);
  }
  await refuse('wait', { value: '0', unit: 'days' }, 'how long'); await refuse('wait', { value: '', unit: 'days' }, 'how long'); await refuse('wait', { value: '2', unit: 'years' }, 'how long'); await refuse('wait', { value: '53', unit: 'weeks' }, 'one year');
  const [k] = await people(1); const jp = await flow([k], 'wait', { value: '1', unit: 'days' });
  await T.setState(jp, 'pause'); await T.later(jp, '5 days'); await T.run(); ok((await at(jp, k)) === 'in@s', 'due during a pause: stays');
  await T.setState(jp, 'resume'); await T.run(); ok((await at(jp, k)) === 'completed@x0', 'and goes on right after Resume');
}

console.log('\n-- Wait until, time zones, daylight saving');
{
  const [a, b, c] = await people(3);
  ok((await at(await flow([a], 'wait_until', { mode: 'date', at: past(2) }), a)) === 'completed@x0', 'a date already past: goes on at once');
  const j = await flow([b], 'wait_until', { mode: 'date', at: '2030-01-15T09:00' }, { settings: { timezone: 'America/New_York' } });
  ok(await one("SELECT next_run_at = '2030-01-15 14:00Z' FROM journey_instances WHERE journey_id=$1", [j]) && (await at(j, b)) === 'in@s', 'a future date is kept in the time zone of the journey');
  await db.query("UPDATE journey_published_versions SET graph = jsonb_set(graph, '{nodes,s,config,at}', $2) WHERE journey_id=$1", [j, JSON.stringify(past(1))]);
  await T.later(j, '10 years'); await T.run(); ok((await at(j, b)) === 'completed@x0', 'when the date has come: goes on');
  const jt = await flow([c], 'wait_until', { mode: 'time', time: '10:00', days: [1] }, { settings: { timezone: 'Asia/Kolkata' } });
  ok(await one("SELECT extract(isodow FROM next_run_at AT TIME ZONE 'Asia/Kolkata') = 1 AND (next_run_at AT TIME ZONE 'Asia/Kolkata')::time = '10:00' FROM journey_instances WHERE journey_id=$1", [jt]), 'a time of day waits for the chosen weekday and hour');
  await T.later(jt, '8 days'); await T.run(); ok((await at(jt, c)) === 'completed@x0', 'and goes on then');
  await refuse('wait_until', { mode: 'time', time: '25:00' }, 'time of day'); await refuse('wait_until', { mode: 'date', at: '' }, 'date and time'); await refuse('wait_until', { mode: 'date', at: 'tomorrow' }, 'date and time');
  const nt = (t, days, tz, after) => one('SELECT journey__next_time($1,$2,$3,$4)', [t, days, tz, after]).then((x) => new Date(x).toISOString());
  ok(await nt('09:00', [], 'America/New_York', '2026-03-07T15:00Z') === '2026-03-08T13:00:00.000Z' && await nt('09:00', [], 'America/New_York', '2026-03-06T15:00Z') === '2026-03-07T14:00:00.000Z', '9:00 stays 9:00 across the start of summer time');
  ok(await nt('02:30', [], 'America/New_York', '2026-03-08T05:00Z') === '2026-03-08T07:30:00.000Z', 'a clock time that does not exist that night: one hour later on the clock, not skipped', await nt('02:30', [], 'America/New_York', '2026-03-08T05:00Z'));
  ok(await nt('09:00', [], 'America/New_York', '2026-10-31T14:00Z') === '2026-11-01T14:00:00.000Z', '9:00 stays 9:00 across the end of summer time');
  ok(await nt('00:15', [], 'Asia/Kolkata', '2026-12-23T18:40Z') === '2026-12-23T18:45:00.000Z' && await nt('00:15', [], 'Asia/Kolkata', '2026-12-23T18:45Z') === '2026-12-24T18:45:00.000Z', 'just after midnight; the same moment means the next day');
  const qu = (s, e, t, tz = 'Asia/Kolkata') => one('SELECT journey__quiet_until($1,$2,$3)', [JSON.stringify({ quiet_hours: { enabled: true, start: s, end: e } }), tz, t]).then((x) => x && new Date(x).toISOString());
  ok(await qu('21:00', '09:00', '2026-12-23T16:30Z') === '2026-12-24T03:30:00.000Z' && await qu('21:00', '09:00', '2026-12-23T20:00Z') === '2026-12-24T03:30:00.000Z' && await qu('21:00', '09:00', '2026-12-24T03:30Z') === null && await qu('13:00', '14:00', '2026-12-24T08:00Z') === '2026-12-24T08:30:00.000Z',
    'quiet hours across midnight, before and after it, and within one day');
  const ne = (s, after, tz = 'Asia/Kolkata') => one('SELECT journey__next_entry($1,$2,$3)', [JSON.stringify({ schedule: s }), tz, after]).then((x) => x && new Date(x).toISOString());
  ok(await ne({ repeat: 'hourly' }, '2026-12-23T10:20Z') === '2026-12-23T11:00:00.000Z' && await ne({ repeat: 'daily', time: '09:00' }, '2026-12-23T03:30Z') === '2026-12-24T03:30:00.000Z'
    && await ne({ repeat: 'weekly', time: '09:00', days: [1, 5] }, '2026-12-23T10:00Z') === '2026-12-25T03:30:00.000Z' && await ne({ repeat: 'monthly', time: '09:00', day: 31 }, '2027-01-29T10:00Z') === '2027-02-28T03:30:00.000Z', 'repeating entry: hour, day, weekday, month (day 31 counts as the 28th)');
}

console.log('\n-- Wait for event');
{
  const [a, b, c, d] = await people(4);
  const cfg = { source: 'event', event_type: 'bought', rules: [{ property: 'amount', operator: 'gte', value: '100' }], timeout_value: '3', timeout_unit: 'days' };
  const j = await flow([a, b, c, d], 'wait_event', cfg);
  await event('bought', cust(a), { amount: 150 }); await event('bought', cust(b), { amount: 20 }); await event('looked', cust(c), { amount: 500 }); await event('bought', cust(d), {});
  await T.run();
  ok((await at(j, a)) === 'completed@x0' && (await at(j, b)) === 'in@s' && (await at(j, c)) === 'in@s' && (await at(j, d)) === 'in@s', 'only a matching event counts; missing details do not match', await T.where(j));
  await T.later(j, '3 days'); await T.run(); ok((await at(j, b)) === 'completed@x1', 'time runs out: Timed out');
  const [e] = await people(1); await event('bought', cust(e), { amount: 999 }, { ago: '2 hours' });
  const j2 = await flow([e], 'wait_event', cfg); ok((await at(j2, e)) === 'in@s', 'an event from before the person arrived does not count');
  const [f, g] = await people(2);
  const jm = await T.live({ in: ['entry', { audience_id: await audience(ids([f, g])) }], p: push('x'), w: ['wait_event', { source: 'message', message_node_id: 'p', reaction: 'clicked', timeout_value: '1', timeout_unit: 'days' }], y: ['exit'], z: ['exit'] },
    ['in>p', 'p>w', 'w.happened>y', 'w.timeout>z']);
  await T.run(); await T.deliver(jm); const m = await one("SELECT message_id FROM web_push_outbox WHERE journey_id=$1 AND customer_id=$2", [jm, cust(f)]);
  await T.react(m, 'opened'); await T.run(); ok((await at(jm, f)) === 'in@w', 'waiting for a click: an open is not enough');
  await T.react(m, 'clicked'); await T.run(); ok((await at(jm, f)) === 'completed@y' && (await at(jm, g)) === 'in@w', 'the click of one person moves only that person', await T.where(jm));
  await T.later(jm, '1 day'); await T.run(); ok((await at(jm, g)) === 'completed@z', 'no click in time: Timed out');
  await refuse('wait_event', { ...cfg, event_type: '' }, 'Choose the event'); await refuse('wait_event', { ...cfg, timeout_value: '' }, 'at most'); await refuse('wait_event', { ...cfg, source: 'message', message_node_id: 'nope' }, 'which message');
}

console.log('\n-- Condition');
{
  const [a, b] = await people(2, (i) => ({ city: i ? null : 'Goa' }));
  const both = async (cfg, label, x = a, y = b) => { const j = await flow([x, y], 'condition', cfg); const w = await T.where(j); ok(w[x] === 'completed@x0' && w[y] === 'completed@x1', `${label}: yes and no`, w); return j; };
  await both({ check: 'profile', root: rule('city', 'equals', 'Goa') }, 'profile (one has no city)');
  await both({ check: 'audience', audience_id: await audience([cust(a)]) }, 'member of a fixed list');
  await both({ check: 'audience', audience_id: await ruleAudience(rule('city', 'equals', 'Goa')) }, 'member of a rule audience');
  const [c, d] = await people(2, (i) => ({ device: !i })); await both({ check: 'reachable' }, 'reachable by push', c, d);
  await event('visit', cust(a), { page: 'x' }, { ago: '3 days' });
  await both({ check: 'event', event_type: 'visit', since: 'days', days: '7' }, 'event in the last days');
  const j = await flow([a], 'condition', { check: 'event', event_type: 'visit' }); ok((await at(j, a)) === 'completed@x1', 'event since entering: an older one does not count');
  const [e, f] = await people(2);
  const jm = await T.live({ in: ['entry', { audience_id: await audience(ids([e, f])) }], p: push('x'), w: ['wait', { value: '1', unit: 'days' }], c: ['condition', { check: 'message', message_node_id: 'p', reaction: 'opened' }], y: ['exit'], z: ['exit'] }, ['in>p', 'p>w', 'w>c', 'c.yes>y', 'c.no>z']);
  await T.run(); await T.deliver(jm); await T.react(await one('SELECT message_id FROM web_push_outbox WHERE journey_id=$1 AND customer_id=$2', [jm, cust(e)]), 'clicked'); await T.later(jm, '1 day'); await T.run();
  ok((await at(jm, e)) === 'completed@y' && (await at(jm, f)) === 'completed@z', 'opened the message (a click counts as opened)', await T.where(jm));
  const [g, h] = await people(2);
  const jv = await T.live({ in: ['entry', { kind: 'event', event_type: 'cart' }], c: ['condition', { check: 'value', field: 'event.total', operator: 'gt', value: '50' }], y: ['exit'], z: ['exit'] }, ['in>c', 'c.yes>y', 'c.no>z']);
  await event('cart', cust(g), { total: 80 }); await event('cart', cust(h), {}); await T.run();
  ok((await at(jv, g)) === 'completed@y' && (await at(jv, h)) === 'completed@z', 'a value of the entry event; empty is No', await T.where(jv));
  await refuse('condition', { check: 'profile', root: { kind: 'group', operator: 'and', children: [] } }, 'at least one rule'); await refuse('condition', { check: 'profile', root: rule('no_such', 'equals', 'x') }, '', 'condition: an unknown field is refused');
  await refuse('condition', { check: 'audience' }, 'Choose an audience'); await refuse('condition', { check: 'event', event_type: 'x', since: 'days', days: '900' }, '1 to 365'); await refuse('condition', { check: 'message' }, 'which message'); await refuse('condition', { check: 'value' }, 'journey value'); await refuse('condition', { check: 'zzz' }, 'what to check');
  // the audience is deleted while the journey runs: tried again, then failed with the reason, and retried by hand
  const aud = await audience([cust(a)]); const [k] = await people(1);
  const jd = await T.live({ in: ['entry', { audience_id: await audience([cust(k)]) }], w: ['wait', { value: '1', unit: 'days' }], c: ['condition', { check: 'audience', audience_id: aud }], x: ['exit'] }, ['in>w', 'w>c', 'c.no>x']);
  await T.run(); await db.query('DELETE FROM audiences WHERE id=$1', [aud]); await T.later(jd, '1 day'); await T.run();
  ok((await at(jd, k)) === 'in@c' && (await hist(jd, k, 'retry'))[0]?.error.includes('no longer exists'), 'audience deleted while running: waits and tries again', await hist(jd, k, 'retry'));
  for (let i = 0; i < 5; i++) { await T.later(jd, '2 hours'); await T.run(); }
  ok((await at(jd, k)) === 'failed@c' && (await T.stats(jd)).state === 'finished', 'after five tries: failed, others are not held up', await T.where(jd));
}

console.log('\n-- Splits and merge');
{
  const paths = [{ id: 'a', label: 'A', weight: 70 }, { id: 'b', label: 'B', weight: 30 }];
  for (const type of ['split_ab', 'split_random']) {
    const r = await q(`SELECT journey__pick_path($1, '${type}', 's', ('c0000000-0000-0000-0001-' || lpad(g::text, 12, '0'))::uuid) AS p, count(*)::int AS n FROM generate_series(1, 4000) g GROUP BY 1 ORDER BY 1`, [JSON.stringify({ paths })]);
    ok(r.length === 2 && Math.abs(r[0].n / 4000 - 0.7) < 0.035, `${type}: 70/30 over 4,000 people`, r);
   
    await refuse(type, { paths: [{ id: 'a', weight: 60 }, { id: 'b', weight: 30 }] }, 'add up to 90%'); await refuse(type, { paths: [paths[0]] }, '2 to 5'); await refuse(type, { paths: [{ id: 'a', weight: 100 }, { id: 'b', weight: 0 }] }, 'at least 1%');
  }
  ok(await one(`SELECT count(DISTINCT journey__pick_path($1, 'split_ab', 's', $2)) = 1 FROM generate_series(1, 50)`, [JSON.stringify({ paths }), cust(1)]), 'A/B: the same person always gets the same path');
  const many = await people(30); const j = await T.live({ in: ['entry', { audience_id: await audience(ids(many)) }], s: ['split_ab', { paths: [{ id: 'a', label: 'A', weight: 50 }, { id: 'b', label: 'B', weight: 50 }] }], wa: ['wait', { value: '1', unit: 'hours' }], m: ['merge'], p: push('both'), x: ['exit'] },
    ['in>s', 's.a>wa', 's.b>m', 'wa>m', 'm>p', 'p>x']);
  await T.run(); const early = (await T.pushes(j)).length; await T.later(j, '1 hour'); await T.run();
  ok(early > 0 && early < 30 && (await T.pushes(j)).length === 30 && (await T.balanced(j)).length === 0, 'merge: people of both paths arrive at their own time and get one message each', early);
  const s = (await T.stats(j)).nodes; ok(s.s.outs.a + s.s.outs.b === 30 && s.m.entered === 30, 'the canvas shows how many took each path', s.s);
}

console.log('\n-- Webhook, AI, Best offer');
{
  await db.query("INSERT INTO offer_decision_policies (tenant_id, environment, name, slug, status) VALUES ($1,'production','Pol','pol','active')", [A]);
  const kinds = { webhook: [{ url: 'https://api.test/x', method: 'POST' }, ['done', 'failed']], ai_generate: [{ prompt: 'Write', output_field: 'ai_text' }, ['done', 'failed']],
    ai_classify: [{ input_field: 'city', categories: 'Hot\nCold', output_field: 'category' }, ['cat:Hot', 'cat:Cold', 'unsure', 'failed']], best_offer: [{ policy_slug: 'pol', output_prefix: 'offer_' }, ['offer', 'no_offer']] };
  for (const [type, [cfg, outs]] of Object.entries(kinds)) {
    const ns = await people(outs.length); const j = await flow(ns, type, cfg, { outs });
    const c = await T.claim(); ok(c.length === ns.length && c.every((t) => t.kind === type && t.row.customer_id), `${type}: one task per person`, c.length);
    for (const [i, o] of outs.entries()) await T.complete(c.find((t) => t.row.customer_id === cust(ns[i])), o, { v: 'x' }, o === 'failed' ? 'HTTP 500' : null);
    await T.run(); const w = await T.where(j); ok(ns.every((k, i) => w[k] === `completed@x${i}`), `${type}: every exit (${outs.join(', ')})`, w);
    ok((await T.claim()).length === 0 && (await T.balanced(j)).length === 0, `${type}: nothing is called twice`);
  }
  // crash of the worker, passing problem, three tries, no Failed path, retry by hand
  const [a, b] = await people(2); const j = await flow([a, b], 'webhook', kinds.webhook[0], { outs: ['done'] });
  let c = await T.claim(); const old = c.find((t) => t.row.customer_id === cust(a));
  await db.query("UPDATE journey_tasks SET lease_until = now() - interval '1 second' WHERE journey_id=$1", [j]);
  c = await T.claim(); ok(c.length === 2 && c[0].attempt === 2, 'the worker died after taking the task: somebody else gets it');
  ok((await T.complete(old, 'done')) === false, 'the first worker comes back too late: ignored');
  await T.complete(c.find((t) => t.row.customer_id === cust(a)), 'done');
  await T.complete(c.find((t) => t.row.customer_id === cust(b)), 'failed', {}, 'HTTP 503', true);
  await T.run(); ok((await at(j, a)) === 'completed@x0' && (await at(j, b)) === 'in@s' && (await T.claim()).length === 0, 'a passing problem: tried again later, not at once', await T.where(j));
  await db.query("UPDATE journey_tasks SET run_after = now() WHERE journey_id=$1 AND status='queued'", [j]);
  c = await T.claim(); await T.complete(c[0], 'failed', {}, 'HTTP 503', true); await T.run();
  ok((await at(j, b)) === 'failed@s' && (await T.stats(j)).totals.failed === 1, 'third time: failed, and with no Failed path the person stops there', await T.where(j));
  ok(await T.asOne(T.UA, 'SELECT journey_retry($1)', [j]) === 1, 'retry by hand'); await T.run(); c = await T.claim();
  ok(c.length === 1 && c[0].attempt === 1, 'the call is made again'); await T.complete(c[0], 'done'); await T.run();
  ok((await at(j, b)) === 'completed@x0' && (await T.balanced(j)).length === 0 && (await T.stats(j)).nodes.s.failed === 0, 'and the person goes on to the end; the counters still add up', await T.stats(j));
  // the answer is used by a later step
  const [d] = await people(1); const ju = await T.live({ in: ['entry', { audience_id: await audience([cust(d)]) }], g: ['ai_generate', { prompt: 'w', output_field: 'ai_text' }], p: push('{{ai_text}}'), x: ['exit'] }, ['in>g', 'g.done>p', 'p>x']);
  await T.run(); await T.complete((await T.claim())[0], 'done', { ai_text: 'Made for you' }); await T.run(); ok((await T.pushes(ju))[0]?.content.title === 'Made for you', 'the text of the AI is in the next message', await T.pushes(ju));
  // stopped before the call
  const [e] = await people(1); const js = await flow([e], 'webhook', kinds.webhook[0]); await T.setState(js, 'pause'); ok((await T.claim()).length === 0, 'paused: nothing is called'); await T.setState(js, 'resume'); await T.setState(js, 'stop'); await T.run(); ok((await T.claim()).length === 0 && (await at(js, e)) === 'exited@s', 'stopped: nothing is called');
  await refuse('webhook', { url: 'http://x.test' }, 'https://'); await refuse('webhook', { url: 'https://x.test', headers: '{bad' }, 'valid JSON'); await refuse('ai_generate', {}, 'instructions'); await refuse('ai_classify', { categories: 'One', input_field: 'city' }, '2 to 10'); await refuse('ai_classify', { categories: 'a\nb' }, 'field to read'); await refuse('best_offer', { policy_slug: 'zz' }, 'active decision policy');
}

console.log('\n-- Update profile, audiences, exit');
{
  const [a, b] = await people(2, (i) => ({ first_name: i ? null : 'Asha' }));
  const j = await flow([a, b], 'update_profile', { fields: [{ field: 'city', value: 'Delhi' }, { field: 'last_name', value: '{{first_name}}' }] });
  const r = await q('SELECT city, last_name FROM customers WHERE id = ANY($1) ORDER BY id', [ids([a, b])]);
  ok(r[0].city === 'Delhi' && r[0].last_name === 'Asha' && r[1].city === 'Delhi' && r[1].last_name === null, 'update profile: fixed text and another field; an empty field gives empty', r); ok((await at(j, a)) === 'completed@x0', 'and goes on');
  await refuse('update_profile', { fields: [] }, 'at least one'); await refuse('update_profile', { fields: [{ field: 'tenant_id', value: 'x' }] }, 'cannot be changed'); await refuse('update_profile', { fields: [{ field: 'email', value: 'x' }] }, 'cannot be changed');
  const list = await audience([cust(a)]); const members = () => one('SELECT member_ids FROM cohort_snapshots WHERE cohort_id=$1 ORDER BY captured_at DESC LIMIT 1', [list]);
  await flow([a, b], 'audience_add', { audience_id: list }); ok((await members()).length === 2 && await one('SELECT member_count FROM audiences WHERE id=$1', [list]) === 2, 'add to audience: added once, also when already on it', await members());
  await flow([a], 'audience_remove', { audience_id: list }); ok((await members()).join() === cust(b), 'remove from audience', await members());
  await flow([a], 'audience_remove', { audience_id: list }); ok((await members()).join() === cust(b), 'removing somebody who is not on it changes nothing');
  await refuse('audience_add', {}, 'Choose an audience'); await refuse('audience_add', { audience_id: await ruleAudience(rule('city', 'equals', 'x')) }, 'fixed list'); await refuse('audience_remove', { audience_id: await audience([], B) }, 'Choose an audience', 'an audience of another workspace is refused');
  const jx = await T.live({ in: ['entry', { audience_id: await audience(ids([a])) }], w: ['wait', { value: '1', unit: 'days' }] }, ['in>w']); await T.run(); await T.later(jx, '1 day'); await T.run();
  ok((await at(jx, a)) === 'completed@w', 'a path that simply ends completes the journey');
}
T.finish();
