// The journey engine end to end: publish, enter, own path, wait, leave; new version, pause, stop, crash, no double send, isolation.
// Run: node supabase/tests/sql/181_journey_engine.test.mjs
import { setup, push } from './_journey_harness.mjs';
const T = await setup();
const { db, ok, fails, q, one, as, asOne, A, UA, UV, UB, cust } = T;

for (let n = 1; n <= 6; n += 1) await T.person(n, { city: n % 2 ? 'Pune' : 'Delhi' });
const inPune = { kind: 'group', operator: 'and', children: [{ kind: 'property', id: 'x', property: 'city', operator: 'equals', value: 'Pune' }] };

// ---- two customers, two paths
const a1 = await T.audience([cust(1), cust(2)]);
const steps = { in: ['entry', { kind: 'audience', audience_id: a1 }], c: ['condition', { check: 'profile', root: inPune }], p: push('Hello {{first_name}}'), w: ['wait', { value: '2', unit: 'days' }], out: ['exit'], w2: ['wait', { value: '1', unit: 'hours' }] };
const links = ['in>c', 'c.yes>p', 'p>w', 'w>out', 'c.no>w2', 'w2>out'];
const j1 = await T.live(steps, links);
await T.run();
ok(JSON.stringify(await T.where(j1)) === JSON.stringify({ 1: 'in@w', 2: 'in@w2' }), 'two customers take different paths', await T.where(j1));
let p = await T.pushes(j1);
ok(p.length === 1 && p[0].n === 1 && p[0].content.title === 'Hello P1' && p[0].status === 'queued', 'one push queued, with the name filled in', p);
await T.run(); await T.run();
ok((await T.pushes(j1)).length === 1 && (await T.where(j1))[2] === 'in@w2', 'running again moves nobody early and sends nothing twice');
await T.later(j1, '61 minutes'); await T.run();
ok(JSON.stringify(await T.where(j1)) === JSON.stringify({ 1: 'in@w', 2: 'completed@out' }), 'each waits their own time', await T.where(j1));
await T.later(j1, '2 days'); await T.run(); await T.run();
ok((await T.where(j1))[1] === 'completed@out' && (await T.stats(j1)).state === 'finished', 'everybody done: the journey is finished', await T.stats(j1));
ok((await T.balanced(j1)).length === 0, 'the counters add up on every step', await T.balanced(j1));
ok((await T.path(j1, 1)).join(' ') === 'in:entered in:passed c:entered c:passed p:entered p:queued p:passed w:entered w:waiting w:passed out:entered out:completed', 'the path of one customer reads step by step', await T.path(j1, 1));

// ---- versions
const j2 = await T.live({ in: ['entry', { kind: 'event', event_type: 'signup', reentry: 'always' }], w: ['wait', { value: '1', unit: 'hours' }], old: push('Old'), x: ['exit'] }, ['in>w', 'w>old', 'old>x']);
await T.event('signup', cust(1)); await T.run();
await T.save(j2, T.canvas({ in: ['entry', { kind: 'event', event_type: 'signup', reentry: 'always' }], w: ['wait', { value: '1', unit: 'hours' }], neu: push('New'), x: ['exit'] }, ['in>w', 'w>neu', 'neu>x']));
ok((await T.stats(j2)).draft_changed === true, 'an edited draft is shown as not published');
let r = await T.publish(j2);
ok(r.ok && r.version === 2, 'publishing again makes version 2', r);
await T.event('signup', cust(2)); await T.run(); await T.later(j2, '2 hours'); await T.run();
p = await T.pushes(j2);
ok(p.find((x) => x.n === 1).content.title === 'Old' && p.find((x) => x.n === 2).content.title === 'New', 'people inside keep the version they entered on', p);

// ---- pause, close, stop
const j3 = await T.live({ in: ['entry', { kind: 'event', event_type: 'view' }], w: ['wait', { value: '1', unit: 'hours' }], p: push(), x: ['exit'] }, ['in>w', 'w>p', 'p>x']);
await T.event('view', cust(1)); await T.event('view', cust(2)); await T.run();
await T.setState(j3, 'pause'); await T.later(j3, '2 hours'); await T.event('view', cust(3)); await T.run();
ok(JSON.stringify(await T.where(j3)) === JSON.stringify({ 1: 'in@w', 2: 'in@w' }), 'paused: nobody moves or enters', await T.where(j3));
await T.setState(j3, 'resume'); await T.run();
ok((await T.pushes(j3)).length === 2, 'resumed: people who were due go on');
await T.event('view', cust(4)); await T.run(); await T.setState(j3, 'close'); await T.event('view', cust(5)); await T.run();
ok((await T.where(j3))[4] === 'in@w' && !(await T.where(j3))[5], 'closed: people inside stay, nobody new');
await T.setState(j3, 'reopen'); await T.event('view', cust(6)); await T.run();
ok((await T.where(j3))[6] === 'in@w', 'opened again: people enter');
await T.setState(j3, 'stop');
ok((await T.pushes(j3)).every((x) => x.status === 'skipped'), 'stopped: pushes still queued are cancelled', await T.pushes(j3));
await T.run();
ok((await T.where(j3))[4] === 'exited@w' && (await T.balanced(j3)).length === 0, 'stopped: everybody leaves', await T.where(j3));
ok(await fails(T.setState(j3, 'resume')), 'a stopped journey cannot be resumed');
ok((await T.publish(j3)).ok, 'but it can be published again');

// ---- crash in the middle: the batch is undone as a whole
const a4 = await T.audience([cust(1), cust(2), cust(3)]);
const j4 = await T.live({ in: ['entry', { kind: 'audience', audience_id: a4 }], p: push('Once'), x: ['exit'] }, ['in>p', 'p>x']);
await db.query('SELECT journey__run_entry()');
await db.exec('BEGIN'); await db.query('SELECT journey__run_batch($1)', [j4]); 
ok((await T.pushes(j4)).length === 3, '(inside the crashing batch three pushes were queued)');
await db.exec('ROLLBACK');
ok((await T.pushes(j4)).length === 0 && (await T.where(j4))[1] === 'in@in', 'crash before saving: no push, nobody moved');
await T.run(); await T.run();
ok((await T.pushes(j4)).length === 3, 'after the crash everybody gets it exactly once');

// one person's error does not touch the others and is retried
const j5 = await T.live({ in: ['entry', { kind: 'audience', audience_id: a4 }], u: ['update_profile', { fields: [{ field: 'city', value: 'Goa' }] }], x: ['exit'] }, ['in>u', 'u>x']);
await db.exec(`CREATE FUNCTION boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.id = '${cust(2)}' AND NEW.city = 'Goa' THEN RAISE EXCEPTION 'database hiccup'; END IF; RETURN NEW; END $$; CREATE TRIGGER boom BEFORE UPDATE ON customers FOR EACH ROW EXECUTE FUNCTION boom();`);
await T.run();
ok(JSON.stringify(await T.where(j5)) === JSON.stringify({ 1: 'completed@x', 2: 'in@u', 3: 'completed@x' }), 'one failing person does not block the others', await T.where(j5));
for (const m of ['2', '6', '16', '61']) { await T.later(j5, `${m} minutes`); await T.run(); }
ok((await T.where(j5))[2] === 'failed@u' && (await T.stats(j5)).nodes.u.failed === 1 && (await T.balanced(j5)).length === 0, 'after five tries: failed, with the reason', (await T.stats(j5)).reasons);
await db.exec('DROP TRIGGER boom ON customers');

// ---- merged profiles
for (const n of [21, 22, 23]) await T.person(n);
const j6 = await T.live({ in: ['entry', { kind: 'event', event_type: 'm' }], w: ['wait', { value: '1', unit: 'hours' }], p: push('Merged'), x: ['exit'] }, ['in>w', 'w>p', 'p>x']);
await T.event('m', cust(21)); await T.event('m', cust(22)); await T.run();
await asOne(UA, "SELECT customer_merge($1,'production',$2,$3)", [A, cust(21), [cust(22)]]);
ok(await one("SELECT count(*)::int FROM journey_instances WHERE journey_id=$1 AND customer_id=$2 AND status IN ('active','waiting')", [j6, cust(21)]) === 1 && await one('SELECT count(*)::int FROM journey_instances WHERE journey_id=$1', [j6]) === 2, 'merged: inside once, both visits kept');
await asOne(UA, "SELECT customer_merge($1,'production',$2,$3)", [A, cust(23), [cust(21)]]);
await T.later(j6, '2 hours'); await T.run();
ok((await T.pushes(j6)).filter((x) => x.n === 23).length >= 1 && new Set((await T.pushes(j6)).map((x) => x.idempotency_key)).size === 1 && (await T.balanced(j6)).length === 0, 'merged into an outsider: the visit goes on, one message', await T.pushes(j6));

// ---- workspaces and permissions
ok(await fails(T.publish(j1, UB)) && await fails(T.setState(j2, 'stop', UB)) && await fails(asOne(UB, 'SELECT journey_stats($1)', [j1])) && await fails(asOne(UB, 'SELECT journey_customers($1)', [j1])), 'another workspace cannot publish, stop or read');
ok(await fails(T.publish(j1, UV)) && await fails(T.setState(j2, 'stop', UV)), 'without journeys.publish: no publish, no stop');
ok(await fails(T.publish(j1, null)), 'not signed in: nothing');
const inst = await one('SELECT id FROM journey_instances WHERE journey_id=$1 LIMIT 1', [j1]);
ok(await fails(asOne(UB, 'SELECT journey_customer_path($1)', [inst])) && await fails(asOne(UB, 'SELECT customer_journey_visits($1)', [cust(1)])) && await fails(asOne(UB, 'SELECT journey_remove_customer($1)', [inst])), "another workspace cannot see one customer's path");
for (const t of ['journey_runtime', 'journey_published_versions', 'journey_instances', 'journey_step_history', 'journey_step_stats'])
  ok((await as(UB, `SELECT * FROM ${t}`)).length === 0 && (await as(UA, `SELECT * FROM ${t}`)).length > 0, `${t}: only your own workspace`);
for (const t of ['journey_tasks', 'journey_event_inbox', 'journey_listeners', 'journey_engine_status']) ok(await fails(as(UA, `SELECT * FROM ${t}`)), `${t}: not readable from the browser`);
const before = await one('SELECT count(*)::int FROM journey_instances');
await as(UA, 'DELETE FROM journey_instances').catch(() => {}); await as(UA, "UPDATE journey_runtime SET state='live'").catch(() => {}); await as(UA, "UPDATE journey_published_versions SET graph='{}'").catch(() => {});
ok(await one('SELECT count(*)::int FROM journey_instances') === before && await one("SELECT count(*)::int FROM journey_published_versions WHERE graph='{}'") === 0, 'nothing can be written directly');
for (const f of ['journey_tasks_claim(1)', "journey_engine_cleanup()", "journey__run_batch(gen_random_uuid())", "journey__compile(gen_random_uuid(),'production','{}')"]) ok(await fails(as(UA, `SELECT ${f}`)), `${f.split('(')[0]}: not callable from the browser`);
ok(await fails(db.query('DELETE FROM journeys WHERE id=$1', [j2])), 'a live journey cannot be deleted');
await T.setState(j2, 'stop'); await T.run();
ok(!(await fails(db.query('DELETE FROM journeys WHERE id=$1', [j2]))), 'a stopped one can');
await db.query("UPDATE tenants SET status='suspended' WHERE id=$1", [A]);
const j7 = await one("SELECT journey_id FROM journey_runtime WHERE state='live' LIMIT 1");
await db.query('UPDATE journey_instances SET next_run_at = now() WHERE journey_id=$1', [j7]);
ok(!(await one('SELECT journey__due_list()')).includes(j7), 'a suspended workspace is skipped');
await db.query("UPDATE tenants SET status='active' WHERE id=$1", [A]);
r = await one('SELECT journey_engine_cleanup()');
ok(typeof r.history === 'number', 'the daily clean-up runs', r);
T.finish();
