// The journey report (184), and many people at different steps of one journey at the same time (D-087).
// Run: node supabase/tests/sql/184_journey_report.test.mjs
import { readFileSync } from 'node:fs';
import { setup, push } from './_journey_harness.mjs';
const T = await setup(); const { ok, one, q, db, cust, UA, UV, UB, A } = T;
const sql = readFileSync('supabase/sql/184_journey_report.sql', 'utf8'); await db.exec(sql); await db.exec(sql); ok(true, '184 runs (twice)');
const report = (j, days = 30, uid = UA) => T.asOne(uid, 'SELECT journey_report($1,$2)', [j, days]);

const N = 240; for (let n = 1; n <= N; n += 1) await T.person(n);
const all = await T.audience(Array.from({ length: N }, (_, i) => cust(i + 1)));
const j = await T.live({ in: ['entry', { kind: 'audience', audience_id: all, schedule: { repeat: 'once' }, reentry: 'never' }], w: ['wait', { value: '1', unit: 'days' }], p: push('Hello'),
  e: ['wait_event', { source: 'message', message_node_id: 'p', reaction: 'clicked', timeout_value: 2, timeout_unit: 'days' }], w2: ['wait', { value: '3', unit: 'days' }], y: ['exit'], n: ['exit'] },
['in>w', 'w>p', 'p>e', 'e.happened>w2', 'e.timeout>n', 'w2>y']);
await T.run(); const at = async () => Object.fromEntries((await q("SELECT current_node_id n, count(*)::int c FROM journey_instances WHERE journey_id=$1 GROUP BY 1", [j])).map((r) => [r.n, r.c]));
ok((await at()).w === N, 'everybody enters together', await at());
// Different people are due at different times: 160 now, of whom 60 click.
await q("UPDATE journey_instances SET next_run_at=next_run_at-interval '2 days', step_entered_at=step_entered_at-interval '2 days' WHERE journey_id=$1 AND customer_id<=$2", [j, cust(160)]); await T.run();
const sent = await T.deliver(j); for (const m of sent.slice(0, 60)) await T.react(m); await T.run(); await T.run();
let w = await at(); ok(w.w === 80 && w.e === 100 && w.w2 === 60, 'one journey, people at three steps at the same time', w);
const r = await report(j);
ok(r.people.entered === N && r.people.inside === N && r.daily.length === 30 && r.daily.at(-1).entered === N, 'people and days', [r.people, r.daily.at(-1)]);
ok(r.now.w.n === 80 && r.now.e.n === 100 && r.now.w2.n === 60 && r.now.w.day + r.now.w.later === 80, 'where people are and when they go on', r.now);
ok(r.paths.some((p) => p.node === 'e' && p.out === 'happened' && p.n === 60), 'exits taken', r.paths);
ok(r.times.p && r.steps.w2.type === 'wait' && r.sample === N, 'time per step and step names', [r.times, r.steps]);
ok(Object.values(r.message_days)[0].delivered === 160 && Object.values(r.message_days)[0].clicked === 60 && r.click_hours.length === 24 && r.click_hours.reduce((a, b) => a + b, 0) === 60, 'messages per day and clicks per hour', [r.message_days, r.click_hours]);
ok(r.browsers.reduce((a, b) => a + b.delivered, 0) === 160 && r.versions[0].entered === N, 'browsers and versions', [r.browsers, r.versions]);
await T.later(j, '4 days'); await T.run(); await T.run(); w = await report(j); ok(w.people.completed >= 160 && w.duration.median > 86400, 'finished visits have a duration', [w.people, w.duration]);
ok((await report(j, 1)).people.entered === 0, 'a short period leaves out people who entered before');
ok((await report(await T.journey(T.canvas({ in: ['entry', {}], x: ['exit'] }, ['in>x'])))).state === 'draft', 'a draft has no report');

{ // AI calls and reasons
  const a = await T.audience([cust(1), cust(2), cust(3)]); await q("UPDATE web_push_subscribers SET subscription_status='inactive' WHERE customer_id=$1", [cust(3)]);
  const k = await T.live({ in: ['entry', { kind: 'audience', audience_id: a, schedule: { repeat: 'once' }, reentry: 'never' }], g: ['ai_generate', { prompt: 'Hi', output_field: 'ai_text' }], p: push('{{ai_text}}'), x: ['exit'], f: ['exit'] }, ['in>g', 'g.done>p', 'g.failed>f', 'p>x']);
  await T.run(); await T.run(); const tasks = await T.claim(); for (const t of tasks) await T.complete(t, 'done', { ai_text: 'Hey' }); await T.run(); await T.run();
  const s = await report(k); ok(s.calls.g.calls === 3 && s.calls.g.done === 3, 'AI calls are counted', s.calls); ok(s.problems.some((p) => p.node === 'p' && p.event === 'skipped' && p.why && p.n === 1), 'reasons for not sending', s.problems); }

for (const [who, uid] of [['another workspace', UB], ['not signed in', null]]) ok(await T.fails(report(j, 30, uid), 'permission'), `${who} gets no report`);
void UV;
{ // size: 200,000 people at different steps
  await db.exec("SET session_replication_role = replica");
  await q(`INSERT INTO journey_instances (tenant_id, environment, journey_id, published_version_id, customer_id, status, current_node_id, step_state, entered_at, step_entered_at, next_run_at, exclusive, context)
    SELECT $1,'production',$2,(SELECT live_version_id FROM journey_runtime WHERE journey_id=$2),gen_random_uuid(),'waiting',(ARRAY['w','e','w2'])[1+g%3],'wait',now()-g*interval '10 seconds',now(),now()+interval '1 day',TRUE,'{}' FROM generate_series(1,200000) g`, [A, j]);
  await db.exec("SET session_replication_role = origin; ANALYZE journey_instances");
  let t = Date.now(); const big = await report(j); const ms = Date.now() - t; t = Date.now(); const st = await T.stats(j); const ms2 = Date.now() - t; t = Date.now(); await T.run(); const ms3 = Date.now() - t;
  ok(big.now.w.n > 66000 && st.nodes.e.waiting > 66000 && ms < 8000 && ms2 < 8000, `200,000 people inside: report ${ms} ms, live counts ${ms2} ms, a quiet engine minute ${ms3} ms`, [ms, ms2, big.now]); }
T.finish();
