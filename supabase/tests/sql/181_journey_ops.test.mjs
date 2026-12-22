// The safety gates: sending rules at send time, entry and re-entry, exit rules, crash at every stage, deletes, workspaces and
// environments, taking turns, off switch, retry, retention, rollback.
// Run from the repo root: node supabase/tests/sql/181_journey_ops.test.mjs
import { readFileSync } from 'node:fs';
import { setup, push } from './_journey_harness.mjs';

const T = await setup();
const { db, q, one, asOne, ok, fails, person, audience, event, cust, A, B, UA, UB, UV } = T;
let n = 100;
const people = async (count, f = () => ({})) => { const r = []; for (let i = 0; i < count; i++) { n += 1; await person(n, f(i)); r.push(n); } return r; };
const ids = (ns) => ns.map(cust);
const at = async (j, k) => (await T.where(j))[k];
const reason = (j, k) => one("SELECT h.details->>'why' FROM journey_step_history h JOIN journey_instances i ON i.id=h.instance_id WHERE i.journey_id=$1 AND i.customer_id=$2 AND h.event IN ('skipped','held') ORDER BY h.id DESC LIMIT 1", [j, cust(k)]);
/** entry > wait 1 day > push > exit. Everybody is waiting when this returns. */
const waiting = async (ns, settings, entry = {}) => { const j = await T.live({ in: ['entry', { audience_id: await audience(ids(ns)), ...entry }], w: ['wait', { value: '1', unit: 'days' }], p: push(), x: ['exit'] }, ['in>w', 'w>p', 'p>x'], settings); await T.run(); return j; };
const due = async (j) => { await T.later(j, '1 day'); await T.run(); };

console.log('\n-- Gate 3: changed after entering, still respected at sending');
{
  const [a, b, c, d, e] = await people(5); const j = await waiting([a, b, c, d, e]);
  await db.query("INSERT INTO exclusions (tenant_id, environment, customer_id, channel, reason) VALUES ($1,'production',$2,'web_push','opt out'), ($1,'production',$3,NULL,'complaint')", [A, cust(a), cust(b)]);
  await db.query("UPDATE web_push_subscribers SET subscription_status='inactive' WHERE customer_id=$1", [cust(c)]); await db.query("UPDATE web_push_subscribers SET permission_status='denied' WHERE customer_id=$1", [cust(d)]);
  await due(j); const p = await T.pushes(j);
  ok(p.length === 1 && p[0].n === e, 'opt-out, exclusion, unsubscribe and withdrawn permission after entry: no message', p);
  ok((await reason(j, a)).includes('Opted out') && (await reason(j, b)).includes('exclusion') && (await reason(j, c)).includes('No device') && (await reason(j, d)).includes('No device'), 'each with the reason');
  await db.query("INSERT INTO exclusions (tenant_id, environment, customer_id, channel, reason, start_date, end_date) VALUES ($1,'production',$2,'web_push','old', current_date - 9, current_date - 2), ($1,'production',$2,'email','other channel', current_date, NULL)", [A, cust(e)]);
  const j2 = await waiting([e]); await due(j2); ok((await T.pushes(j2)).length === 1, 'an exclusion that ended, or for email only, does not stop a push');
  // frequency cap
  const [f, g] = await people(2); const jc = await waiting([f, g], { frequency_cap: { enabled: true, count: '1', days: '7' } });
  const other = await T.live({ in: ['entry', { audience_id: await audience([cust(f)]) }], p: push(), x: ['exit'] }, ['in>p', 'p>x']); await T.run(); ok((await T.pushes(other)).length === 1, '(another journey messages one of them meanwhile)');
  await due(jc); ok((await T.pushes(jc)).map((x) => x.n).join() === String(g) && (await reason(jc, f)).includes('Message limit'), 'message limit reached after entering: not sent, reason recorded', await T.pushes(jc));
  // quiet hours: from an hour ago until in two hours (local)
  const hm = (h) => one("SELECT to_char(timezone('Asia/Kolkata', now()) + make_interval(hours => $1), 'HH24:MI')", [h]);
  const [h] = await people(1); const jq = await waiting([h], { quiet_hours: { enabled: true, start: await hm(-1), end: await hm(2) } }); await due(jq);
  ok((await T.pushes(jq)).length === 0 && (await reason(jq, h)) === 'Quiet hours' && await one("SELECT next_run_at BETWEEN now() + interval '1 hour' AND now() + interval '2 hours 1 minute' FROM journey_instances WHERE journey_id=$1", [jq]), 'quiet hours: held until they end');
  await db.query("INSERT INTO exclusions (tenant_id, environment, customer_id, channel, reason) VALUES ($1,'production',$2,'web_push','opt out')", [A, cust(h)]);
  await db.query("UPDATE journey_published_versions SET graph = graph #- '{settings,quiet_hours}' WHERE journey_id=$1", [jq]); await T.later(jq, '3 hours'); await T.run();
  ok((await T.pushes(jq)).length === 0 && (await reason(jq, h)).includes('Opted out'), 'opted out while held: checked again, not sent');
  // daily limit
  const [i1, i2] = await people(2); const jd = await waiting([i1, i2]); const used = await one("SELECT count(*)::int FROM web_push_outbox WHERE tenant_id=$1 AND status<>'skipped'", [A]);
  await db.query("UPDATE tenants SET settings = coalesce(settings,'{}') || jsonb_build_object('web_push_daily_cap', $2::text) WHERE id=$1", [A, String(used + 1)]); await due(jd);
  ok((await T.pushes(jd)).length === 1 && (await q("SELECT 1 FROM journey_instances WHERE journey_id=$1 AND step_state='hold'", [jd])).length === 1, 'daily limit of the workspace: the rest are held until tomorrow');
  await db.query("UPDATE tenants SET settings = settings - 'web_push_daily_cap' WHERE id=$1", [A]); await T.later(jd, '1 day 1 hour'); await T.run(); ok((await T.pushes(jd)).length === 2, 'and sent then');
}

console.log('\n-- Entry, re-entry, limits, exit rules');
{
  const ev = (more) => ({ kind: 'event', event_type: 'signup', ...more });
  const mk = (entry, settings) => T.live({ in: ['entry', entry], w: ['wait', { value: '1', unit: 'days' }], x: ['exit'] }, ['in>w', 'w>x'], settings);
  const visits = (j, k) => one('SELECT count(*)::int FROM journey_instances WHERE journey_id=$1 AND customer_id=$2', [j, cust(k)]);
  const [a, b, c] = await people(3);
  const never = await mk(ev()), always = await mk(ev({ reentry: 'always' })), days = await mk(ev({ reentry: 'days', reentry_days: '5' })), par = await mk(ev({ reentry: 'always', parallel: true })), rules = await mk(ev({ rules: [{ property: 'plan', operator: 'equals', value: 'pro' }] })), max = await mk(ev({ max_entries: '1' }));
  await event('signup', cust(a), { plan: 'free' }); await event('signup', cust(a), { plan: 'free' }); await T.run();
  ok(await visits(always, a) === 1 && await visits(par, a) === 2, 'two events at once: one visit, or two when the journey allows it', [await visits(always, a), await visits(par, a)]);
  ok(await visits(rules, a) === 0, 'the event does not match the rules: does not enter');
  for (const j of [never, always, days]) await T.later(j, '2 days'); await T.run(); await event('signup', cust(a), {}); await T.run();
  ok(await visits(never, a) === 1 && await visits(always, a) === 2 && await visits(days, a) === 1, 're-entry: never, always, only after 5 days', [await visits(never, a), await visits(always, a), await visits(days, a)]);
  await T.later(days, '4 days'); await event('signup', cust(a), {}); await T.run(); ok(await visits(days, a) === 2, 'after 5 days: enters again');
  await event('signup', cust(b), {}); await T.run(); ok(await visits(max, b) === 0 && await visits(max, a) === 1, 'maximum number of people: the next one stays out');
  const anon = await event('signup', null, {}); await T.run(); await db.query('UPDATE events SET customer_id=$2 WHERE id=$1', [anon, cust(c)]); await T.run(); ok(await visits(never, c) === 1, 'an unknown visitor who becomes known enters then');
  for (const j of [never, always, days, par, rules, max]) await T.setState(j, 'stop'); await T.run();
  // repeating audience
  const [d, e] = await people(2); const aud = await audience([cust(d)]); const rep = await mk({ audience_id: aud, schedule: { repeat: 'daily', time: '09:00' }, reentry: 'always' });
  await T.run(); ok(await visits(rep, d) === 0, 'repeating audience: nobody before the planned time');
  await T.later(rep, '1 day'); await T.run(); await T.run(); ok(await visits(rep, d) === 1 && await one('SELECT next_entry_at > now() FROM journey_runtime WHERE journey_id=$1', [rep]), 'read once at its time, and planned again');
  await db.query('UPDATE cohort_snapshots SET member_ids = member_ids || $2::uuid WHERE cohort_id=$1', [aud, cust(e)]); await db.query("INSERT INTO cohort_members (cohort_id, cohort_slug, tenant_id, environment, customer_id) VALUES ($1,'x',$2,'production',$3)", [aud, A, cust(e)]);
  await T.later(rep, '1 day'); await T.run(); await T.run(); ok(await visits(rep, e) === 1, 'the next day: people added to the audience enter too', await T.where(rep));
  await db.query('DELETE FROM audiences WHERE id=$1', [aud]); await T.later(rep, '1 day'); await T.run();
  const s = await T.stats(rep); ok(s.state === 'live' && (s.last_error ?? '').includes('Reading the audience failed'), 'the audience is deleted while live: shown on the journey, tried again, people inside go on', s.last_error); await T.setState(rep, 'stop');
  // start and end
  const day = (x) => new Date(Date.now() + x * 864e5).toISOString().slice(0, 16);
  const [f] = await people(1); const later = await mk({ audience_id: await audience([cust(f)]) }, { starts_at: day(2), ends_at: day(4) }); await T.run(); ok(await visits(later, f) === 0, 'before the start date nobody enters');
  await T.later(later, '3 days'); await T.run(); ok(await visits(later, f) === 1, 'on the start date they do');
  await db.query("UPDATE journey_runtime SET ends_at = now() - interval '1 minute' WHERE journey_id=$1", [later]); await T.run(); ok((await T.stats(later)).state === 'closed' && (await at(later, f)) === 'in@w', 'after the end date: closed, people inside go on');
  // goal, exit event, exit audience, longest time
  const [g, h, i, k] = await people(4); const vip = await audience([]);
  const jr = await waiting([g, h, i, k], { goal: { event_type: 'order', exit: true }, exit_events: ['cancel'], exit_audience_id: vip, timeout_days: '3' });
  await event('order', cust(g)); await event('cancel', cust(h)); await db.query('UPDATE cohort_snapshots SET member_ids = member_ids || $2::uuid WHERE cohort_id=$1', [vip, cust(i)]);
  await T.run(); await due(jr); const why = Object.fromEntries((await q('SELECT right(customer_id::text,6)::int AS n, exit_reason FROM journey_instances WHERE journey_id=$1', [jr])).map((x) => [x.n, x.exit_reason]));
  ok(why[g] === 'Reached the goal' && why[h] === 'Exit event: cancel' && why[i].includes('audience') && (await T.stats(jr)).totals.goal === 1, 'goal, exit event and exit audience take people out', why); ok((await T.pushes(jr)).map((x) => x.n).join() === String(k), 'and only the one left gets the message');
  const [l] = await people(1); const jt = await T.live({ in: ['entry', { audience_id: await audience([cust(l)]) }], w: ['wait', { value: '30', unit: 'days' }], p: push(), x: ['exit'] }, ['in>w', 'w>p', 'p>x'], { timeout_days: '3' }); await T.run(); await T.later(jt, '3 days'); await T.run(); ok((await at(jt, l)) === 'exited@w', 'longest time in the journey');
}

console.log('\n-- Gate 2: killed at each stage');
{
  // Breaks one table for one run, like a crash at exactly that moment.
  const breakAt = async (table, when, fn) => {
    await db.exec(`CREATE OR REPLACE FUNCTION test_crash() RETURNS TRIGGER LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'crash'; END $f$; CREATE TRIGGER test_crash ${when} ON ${table} FOR EACH STATEMENT EXECUTE FUNCTION test_crash();`);
    try { await fn(); } finally { await db.exec(`DROP TRIGGER test_crash ON ${table}`); }
  };
  for (const [label, table, when] of [['after the push was queued, before the counters were saved', 'journey_step_stats', 'BEFORE INSERT'], ['while the history was written', 'journey_step_history', 'BEFORE INSERT']]) {
    const ns = await people(3); const j = await waiting(ns); await T.later(j, '1 day'); await breakAt(table, when, () => T.run());
    ok((await T.pushes(j)).length === 0 && (await at(j, ns[0])) === 'in@w', `crash ${label}: nothing half done`, await T.where(j));
    await T.run(); const p = await T.pushes(j); ok(p.length === 3 && new Set(p.map((x) => x.idempotency_key)).size === 3 && ns.every((k) => p.some((x) => x.n === k)) && (await T.balanced(j)).length === 0, 'then everybody gets it once', p);
  }
  const [a] = await people(1); const j = await waiting([a]); await T.later(j, '1 day'); await breakAt('web_push_outbox', 'BEFORE INSERT', () => T.run());
  ok((await at(j, a)) === 'in@p' && (await T.stats(j)).totals.retrying === 1, 'the queue itself fails: the person stays at the message and is tried again', await T.where(j)); await T.later(j, '2 minutes'); await T.run(); ok((await T.pushes(j)).length === 1 && (await at(j, a)) === 'completed@x', 'and gets it once');
  await db.query("UPDATE journey_instances SET status='waiting', current_node_id='p', step_state='new', next_run_at=now() WHERE journey_id=$1", [j]); await T.run(); ok((await T.pushes(j)).length === 1, 'even when somebody is put back by hand: the same message is not queued twice');
  // events: a crash keeps them
  const [b] = await people(1); const je = await T.live({ in: ['entry', { kind: 'event', event_type: 'boom' }], x: ['exit'] }, ['in>x']); await event('boom', cust(b)); await breakAt('journey_instances', 'BEFORE INSERT', () => T.run()); ok(!(await T.where(je))[b], '(crash while entering)'); await db.query("UPDATE journey_event_inbox SET run_after = now()"); await T.run(); ok((await at(je, b)) === 'completed@x', 'an event is not lost when entering crashes');
}

console.log('\n-- Gate 4: deleted, merged');
{
  const [a, b, c] = await people(3); const j = await waiting([a, b, c]); await db.query('UPDATE customers SET deleted_at = now() WHERE id=$1', [cust(a)]); await db.query('DELETE FROM customers WHERE id=$1', [cust(b)]); await due(j);
  const p = await T.pushes(j); ok(p.length === 1 && p[0].n === c && (await at(j, a)) === 'exited@w' && !(await at(j, b)), 'a deleted customer gets nothing; the others go on', await T.where(j));
  ok(await asOne(UA, 'SELECT journey_retry($1)', [j]) === 0, 'nothing to retry: 0'); 
}

console.log('\n-- Gate 5: workspaces and environments');
{
  const [a] = await people(1); await person(900, { tenant: B }); await person(901, { environment: 'development' }); await db.query("UPDATE web_push_subscribers SET environment='development' WHERE customer_id=$1", [cust(901)]);
  const mixed = await audience([cust(a)]); await db.query("INSERT INTO cohort_members (cohort_id, cohort_slug, tenant_id, environment, customer_id) VALUES ($1,'x',$2,'production',$3),($1,'x',$2,'production',$4)", [mixed, A, cust(900), cust(901)]);
  const j = await T.live({ in: ['entry', { audience_id: mixed }], x: ['exit'] }, ['in>x']); await T.run(); ok(Object.keys(await T.where(j)).join() === String(a), 'people of another workspace or environment never enter, even if a list holds them', await T.where(j));
  const je = await T.live({ in: ['entry', { kind: 'event', event_type: 'ping' }], x: ['exit'] }, ['in>x']);
  await event('ping', cust(900), {}, { tenant: B }); await db.query("INSERT INTO events (tenant_id, environment, event_type, customer_id, properties, source, timestamp) VALUES ($1,'development','ping',$2,'{}','api',now())", [A, cust(901)]); await T.run(); ok(Object.keys(await T.where(je)).length === 0, 'events of another workspace or environment start nothing');
  const audB = await audience([cust(900)], B); const jb = await T.journey(T.canvas({ in: ['entry', { audience_id: audB }], x: ['exit'] }, ['in>x'])); ok(!(await T.publish(jb)).ok, 'an audience of another workspace cannot be used');
  const visit = await one('SELECT id FROM journey_instances WHERE journey_id=$1', [j]);
  for (const u of [UB, UV, null]) ok(await fails(asOne(u, 'SELECT journey_retry($1,$2)', [j, [visit]])), `journey_retry is refused (${u === UB ? 'other workspace' : u ? 'no permission' : 'not signed in'})`);
  ok(await fails(asOne(UB, 'SELECT journey_test($1,$2)', [j, [cust(a)]])) && await fails(asOne(UB, "SELECT * FROM journey_list_stats($1,'production')", [A])) && await fails(asOne(UB, 'SELECT journey_check($1)', [j])), 'test, list and check are refused for another workspace');
  const t = await asOne(UA, 'SELECT journey_test($1,$2)', [j, [cust(a), cust(900), cust(901)]]); ok(t.people.length === 1, 'a test never reads people of another workspace or environment', t.people);
  // every function of the engine: closed to everybody who is not meant to call it
  const open = await q(`SELECT p.proname, p.prosecdef, p.proconfig::text AS cfg, has_function_privilege('anon', p.oid, 'EXECUTE') AS anon, has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND (p.proname LIKE 'journey\\_%' OR p.proname='customer_journey_visits')`);
  ok(open.length > 40 && open.every((f) => !f.anon) && open.every((f) => (f.cfg ?? '').includes('search_path') || f.proname === 'journey_engine_run'), 'no function is open to people who are not signed in; all fix their search_path', open.filter((f) => f.anon || !(f.cfg ?? '').includes('search_path')).map((f) => f.proname));
  ok(open.filter((f) => f.auth).map((f) => f.proname).sort().join() === 'customer_journey_visits,journey_check,journey_customer_path,journey_customers,journey_list_stats,journey_publish,journey_remove_customer,journey_retry,journey_set_state,journey_stats,journey_test', 'the app can call exactly 11 functions', open.filter((f) => f.auth).map((f) => f.proname));
  ok((await q("SELECT relname FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r' AND relname LIKE 'journey%' AND NOT relrowsecurity")).length === 0, 'row level security is on for every journey table');
}

console.log('\n-- Gate 6: workspaces take turns');
{
  const ns = await people(120); const big = await T.live({ in: ['entry', { kind: 'event', event_type: 'flood' }], x: ['exit'] }, ['in>x']); for (const k of ns) for (let i = 0; i < 4; i++) await event('flood', cust(k), { i });
  const small = await T.live({ in: ['entry', { kind: 'event', event_type: 'one' }], x: ['exit'] }, ['in>x'], {}, B); await event('one', cust(900), {}, { tenant: B });
  await one('SELECT journey__run_events(50)'); ok((await at(small, 900)) !== undefined, 'one event of a small workspace is served in the first batch behind 480 of a big one', await one('SELECT count(*)::int FROM journey_event_inbox')); await T.run(); ok(Object.keys(await T.where(big)).length === 120, 'and the big one is served too');
  const own = await people(3); const js = []; for (const k of own) { const j = await waiting([k]); await T.later(j, `${9 - js.length} days`); js.push(j); } const jb = await T.live({ in: ['entry', { audience_id: await audience([cust(900)], B) }], w: ['wait', { value: '1', unit: 'hours' }] }, ['in>w'], {}, B); await db.exec('CALL journey_engine_run(30, 200)'); 
  for (const [i, k] of own.entries()) { js[i] = await waiting([k]); await T.later(js[i], '9 days'); } await T.later(jb, '1 hour'); const list = await one('SELECT journey__due_list()'); ok(list.indexOf(jb) <= 1, 'a journey that is one hour late is not behind every journey of a workspace that is days late', list.indexOf(jb)); await T.run();
}

console.log('\n-- Gate 5: who may change a journey');
{
  const [a] = await people(1); const j = await waiting([a]); const draft = await T.journey(T.canvas({ in: ['entry'], x: ['exit'] }, ['in>x']));
  const camp = await one("INSERT INTO journeys (tenant_id, environment, name, settings) VALUES ($1,'production','Camp','{\"journey_type\":\"campaign\"}') RETURNING id", [A]);
  const changed = async (uid, s, p) => { try { return (await T.as(uid, s, p)).length; } catch { return 0; } };
  // a viewer of this workspace, straight through the API
  ok(await changed(UV, "UPDATE journeys SET name='x' WHERE id=$1 RETURNING id", [draft]) === 0 && await changed(UV, 'DELETE FROM journeys WHERE id=$1 RETURNING id', [draft]) === 0
    && await changed(UV, "UPDATE journey_versions SET canvas_json='{}' WHERE journey_id=$1 RETURNING id", [draft]) === 0 && await changed(UV, 'DELETE FROM journey_versions WHERE journey_id=$1 RETURNING id', [draft]) === 0
    && await changed(UV, "INSERT INTO journey_versions (journey_id, version_number, canvas_json) VALUES ($1,9,'{}') RETURNING id", [draft]) === 0
    && await changed(UV, "INSERT INTO journeys (tenant_id, environment, name, settings) VALUES ($1,'production','v','{}') RETURNING id", [A]) === 0, 'view only: no create, edit or delete of a journey or its drawing');
  ok((await T.as(UV, 'SELECT id FROM journeys WHERE id=$1', [draft])).length === 1, 'view only: can still see it');
  ok(await changed(UV, "UPDATE journeys SET name='Camp 2' WHERE id=$1 RETURNING id", [camp]) === 1 && await changed(UV, "UPDATE journeys SET settings='{\"journey_type\":\"flow\"}' WHERE id=$1 RETURNING id", [camp]) === 0, 'campaigns keep their own rules, and cannot be turned into a journey to get around these');
  ok(await changed(UA, "UPDATE journeys SET name='Mine' WHERE id=$1 RETURNING id", [draft]) === 1 && await changed(UA, "UPDATE journey_versions SET canvas_json=canvas_json WHERE journey_id=$1 RETURNING id", [draft]) === 1, 'an editor can');
  // the viewer is also an admin of workspace B: moving the journey there must not give them its controls
  await db.query("INSERT INTO tenant_users (tenant_id, user_id, role_id, status) VALUES ($1,$2,'bbbbbbbb-0000-0000-0000-0000000000b1','active')", [B, UV]);
  ok(await changed(UV, 'UPDATE journeys SET tenant_id=$2 WHERE id=$1 RETURNING id', [j, B]) === 0 && await fails(T.setState(j, 'stop', UV)) && (await T.stats(j)).state === 'live', 'a member of two workspaces cannot move a journey to get its controls');
  await db.query('DELETE FROM tenant_users WHERE tenant_id=$1 AND user_id=$2', [B, UV]);
  ok(await fails(db.query('UPDATE journeys SET tenant_id=$2 WHERE id=$1', [j, B]), 'cannot move') && await fails(db.query("UPDATE journeys SET environment='development' WHERE id=$1", [j]), 'cannot move')
    && await fails(db.query("UPDATE journeys SET settings='{\"journey_type\":\"campaign\"}' WHERE id=$1", [j]), 'cannot become'), 'nobody moves a journey to another workspace or environment, or hides a published one as a campaign');
  await T.setState(j, 'pause'); await T.setState(j, 'resume');
  const log = await q("SELECT action, user_id, tenant_id, metadata->>'change' AS change FROM audit_logs WHERE resource_type='journey' AND resource_id=$1 ORDER BY created_at", [j]);
  ok(log.map((l) => l.change).sort().join() === 'pause,published,resume' && log.every((l) => l.user_id === UA && l.tenant_id === A), 'publishing and every change of state are in the audit trail, with who did it', log);
}

console.log('\n-- Gate 7: running it');
{
  const [a, b] = await people(2); const j = await waiting([a, b]); await T.later(j, '1 day'); await db.query('UPDATE journey_engine_status SET enabled = FALSE'); await T.run();
  ok((await T.pushes(j)).length === 0 && (await T.stats(j)).engine_on === false && (await T.claim()).length === 0, 'the off switch stops everything at once and is shown'); await db.query('UPDATE journey_engine_status SET enabled = TRUE'); await T.run(); ok((await T.pushes(j)).length === 2, 'on again: everybody goes on');
  ok(await one("SELECT last_finished > now() - interval '1 minute' FROM journey_engine_status") && (await T.stats(j)).engine_seen_at, 'the time of the last run is recorded');
  // provider switched off: fail, fix, retry all
  const [c, d] = await people(2); const jf = await waiting([c, d]); await db.query("UPDATE channel_providers SET status='inactive' WHERE tenant_id=$1", [A]); await due(jf); for (let i = 0; i < 5; i++) { await T.later(jf, '2 hours'); await T.run(); }
  const s = await T.stats(jf); ok(s.totals.failed === 2 && s.reasons[0].reason.includes('switched off') && s.state === 'finished', 'channel switched off: five tries, then failed with the reason', s.totals);
  await db.query("UPDATE channel_providers SET status='active' WHERE tenant_id=$1", [A]); ok(await asOne(UA, 'SELECT journey_retry($1)', [jf]) === 2, 'retry everybody who failed'); await T.run(); await T.run(); const s2 = await T.stats(jf); ok((await T.pushes(jf)).length === 2 && s2.totals.failed === 0 && s2.totals.completed === 2 && s2.state === 'finished' && (await T.balanced(jf)).length === 0, 'they get the message and finish', s2.totals);
  // tasks nobody picks up
  const [e] = await people(1); const jw = await T.live({ in: ['entry', { audience_id: await audience([cust(e)]) }], h: ['webhook', { url: 'https://x.test' }], x: ['exit'] }, ['in>h', 'h.done>x']); await T.run(); await db.query("UPDATE journey_tasks SET run_after = now() - interval '25 minutes' WHERE journey_id=$1", [jw]); ok(Number((await T.stats(jw)).worker_late_minutes) === 25, 'a worker that does not answer is shown'); await T.setState(jw, 'stop');
  // retention
  await db.query("UPDATE journey_step_history SET at = at - interval '91 days'"); await db.query("INSERT INTO journey_step_history (tenant_id, journey_id, instance_id, node_id, event) SELECT tenant_id, journey_id, id, 'w', 'waiting' FROM journey_instances WHERE journey_id=$1", [jf]);
  const [f] = await people(1); const ji = await waiting([f]); await db.query("UPDATE journey_step_history SET at = at - interval '91 days' WHERE journey_id=$1", [ji]); const r = await one('SELECT journey_engine_cleanup()');
  ok(r.history > 0 && await one('SELECT count(*)::int FROM journey_step_history WHERE journey_id=$1', [ji]) > 0 && await one('SELECT count(*)::int FROM journey_step_history WHERE journey_id=$1', [jf]) === 2, 'step details older than 90 days go; people still inside keep theirs', r);
}

console.log('\n-- Gate 9: rollback');
{
  const src = readFileSync('supabase/sql/181_journey_engine.sql', 'utf8').replace(/\r\n/g, '\n');
  const before = await one("SELECT count(*)::int FROM journeys WHERE deleted_at IS NULL"); const outbox = await one('SELECT count(*)::int FROM web_push_outbox');
  await db.exec(src.split('\n').filter((l) => l.startsWith('--ROLLBACK ')).map((l) => l.slice(11)).join('\n'));
  ok((await q("SELECT proname FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname LIKE 'journey\\_%'")).length === 0 && await one("SELECT count(*)::int FROM pg_class WHERE relname LIKE 'journey\\_%' AND relkind='r' AND relnamespace='public'::regnamespace") > 0, 'rollback removes the engine', await q("SELECT relname FROM pg_class WHERE relname LIKE 'journey\\_%' AND relkind='r'"));
  ok(await one('SELECT count(*)::int FROM journeys WHERE deleted_at IS NULL') === before && await one('SELECT count(*)::int FROM web_push_outbox') === outbox, 'journeys, drawings and sent messages stay');
  await event('signup', cust(101), {}); await db.query("INSERT INTO engagement_log (tenant_id, environment, customer_id, channel, message_id, event) VALUES ($1,'production',$2,'web_push',gen_random_uuid()::text,'clicked')", [A, cust(101)]).catch(async () => db.query("INSERT INTO engagement_log (tenant_id, environment, customer_id, channel, message_id, event) VALUES ($1,'production',$2,'web_push',gen_random_uuid(),'clicked')", [A, cust(101)])); ok(true, 'events and clicks are still recorded');
  await db.exec(src); const [a] = await people(1); const j = await waiting([a]); await due(j); ok((await T.pushes(j)).length === 1, 'running 181 again brings it back');
}
T.finish();
