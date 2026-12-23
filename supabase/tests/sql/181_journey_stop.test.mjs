// Stopping a journey (D-088): let the people inside finish, or take everybody out now.
// Run: node supabase/tests/sql/181_journey_stop.test.mjs
import { setup, push } from './_journey_harness.mjs';
const T = await setup();
const { db, ok, fails, one, asOne, UA, UV, UB, cust } = T;

for (let n = 1; n <= 9; n += 1) await T.person(n, {});
const make = async (type, ns) => {
  const j = await T.live({ in: ['entry', { kind: 'event', event_type: type, reentry: 'always' }], w: ['wait', { value: '1', unit: 'days' }], p: push('Bye'), x: ['exit'] }, ['in>w', 'w>p', 'p>x']);
  for (const n of ns) await T.event(type, cust(n));
  await T.run(); return j;
};
const state = async (j) => (await T.stats(j)).state;
const status = (j) => one('SELECT status FROM journeys WHERE id=$1', [j]);
const set = (j, a, u = UA) => asOne(u, 'SELECT journey_set_state($1,$2)', [j, a]);

// ---- let them finish
const a = await make('a', [1, 2]);
ok((await set(a, 'finish')).state === 'stopping' && (await state(a)) === 'stopping', 'finish: stopped for new people, people inside go on', await state(a));
await T.event('a', cust(3)); await T.run();
ok((await T.where(a))[3] === undefined && (await T.where(a))[1] === 'in@w', 'finish: nobody new enters, people inside stay', await T.where(a));
ok(await fails(set(a, 'reopen')) && await fails(set(a, 'finish')) === false, 'finish: it cannot be reopened; asking again changes nothing');
await set(a, 'pause'); await T.later(a, '2 days'); await T.run();
ok((await state(a)) === 'paused' && (await T.pushes(a)).length === 0, 'finish: people finishing can be paused');
ok((await set(a, 'resume')).state === 'stopping', 'finish: resumed, it is still ending, not live');
await T.run(); await T.run();
const w = await T.where(a);
ok(w[1] === 'completed@x' && w[2] === 'completed@x' && (await T.pushes(a)).length === 2, 'finish: they get their messages and complete', w);
ok((await state(a)) === 'stopped' && (await status(a)) === 'archived', 'finish: then the journey is stopped, not finished', await state(a));
ok((await T.balanced(a)).length === 0, 'the counters add up', await T.balanced(a));
ok((await T.publish(a)).ok && (await state(a)) === 'live', 'published again: live');
await T.event('a', cust(3)); await T.run();
ok((await T.where(a))[3] === 'in@w', 'published again: people enter');
await set(a, 'close'); await T.later(a, '2 days'); await T.run(); await T.run();
ok((await state(a)) === 'finished', 'closed after that: finished, the old stop is forgotten', await state(a));

// ---- finish from a pause, finish with nobody inside
const b = await make('b', [4]); await set(b, 'pause');
ok((await set(b, 'finish')).state === 'stopping', 'finish a paused journey: people go on');
await T.later(b, '2 days'); await T.run(); await T.run();
ok((await T.where(b))[4] === 'completed@x' && (await state(b)) === 'stopped', 'and it ends');
const c = await make('c', []);
ok((await set(c, 'finish')).state === 'stopped' && (await status(c)) === 'archived', 'finish with nobody inside: stopped at once');

// ---- take everybody out
const d = await make('d', [5, 6]); await T.later(d, '2 days'); await T.run(); await T.event('d', cust(7)); await T.run();
ok((await set(d, 'stop')).state === 'stopped' && (await T.where(d))[7] === 'exited@w' && (await T.stats(d)).totals.inside === 0, 'stop: everybody is out at once, at the step where they were', await T.where(d));
ok((await T.pushes(d)).every((x) => x.status === 'skipped'), 'stop: messages not sent yet are cancelled');
await T.run(); ok((await T.balanced(d)).length === 0, 'stop: the counters add up', await T.balanced(d));
const e = await make('e', [8]); await set(e, 'finish');
ok((await set(e, 'stop')).state === 'stopped' && (await T.where(e))[8] === 'exited@w', 'people finishing can still be taken out');

// ---- more than one call can take
const big = await make('g', [9]);
await db.query(`INSERT INTO customers (id, tenant_id, environment, first_name) SELECT gen_random_uuid(), tenant_id, environment, 'Bulk' FROM customers CROSS JOIN generate_series(1, 2500) WHERE id = $1`, [cust(9)]);
await db.query(`SELECT journey__enter(r, ARRAY(SELECT id FROM customers WHERE first_name = 'Bulk')) FROM journey_runtime r WHERE journey_id = $1`, [big]); await T.run();
const before = (await T.stats(big)).totals.inside; await set(big, 'stop'); const mid = (await T.stats(big)).totals.inside;
for (let i = 0; i < 6; i += 1) await T.run();
ok(before > 2000 && mid > 0 && mid < before && (await T.stats(big)).totals.inside === 0 && (await T.balanced(big)).length === 0, 'stop with 2,500 inside: the first 2,000 at once, the engine takes out the rest', [before, mid]);

// ---- who may
const f = await make('f', [1]);
ok(await fails(set(f, 'finish', UV)) && await fails(set(f, 'finish', UB)) && (await state(f)) === 'live', 'without journeys.publish, or from another company: refused');

// ---- the script again on a database from before this change, with people inside
await db.exec('ALTER TABLE journey_runtime DROP COLUMN stopping');
const { readFileSync } = await import('node:fs');
await db.exec(readFileSync(new URL('../../sql/181_journey_engine.sql', import.meta.url), 'utf8'));
await db.exec(readFileSync(new URL('../../sql/183_journey_starts.sql', import.meta.url), 'utf8'));
ok((await state(f)) === 'live' && (await T.where(f))[1] === 'in@w' && (await set(f, 'finish')).state === 'stopping', 'after running 181 and 183 again: a live journey goes on and can be stopped both ways');
T.finish();
