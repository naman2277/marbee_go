// Load check of the journey engine: 100,000 people waiting, 10,000 of them due in the same minute, 1,000 other live journeys.
// Not part of the test chain (about two minutes). Run from the repo root: node supabase/tests/sql/181_journey_load.mjs
import { setup, push } from './_journey_harness.mjs';
const T = await setup(); const { db, q, one, A } = T;
const N = Number(process.argv[2] ?? 100000), DUE = N / 10;
const time = async (label, f) => { const t = performance.now(); const r = await f(); const ms = performance.now() - t; console.log(`${label}: ${ms < 1000 ? `${ms.toFixed(0)} ms` : `${(ms / 1000).toFixed(1)} s`}`); return [ms, r]; };
await db.query(`INSERT INTO customers (id, tenant_id, environment, first_name, city) SELECT ('d0000000-0000-0000-0000-' || lpad(g::text,12,'0'))::uuid, $1, 'production', 'L' || g, CASE WHEN g % 2 = 0 THEN 'Pune' ELSE 'Goa' END FROM generate_series(1, ${N}) g`, [A]);
await db.query(`INSERT INTO web_push_subscribers (tenant_id, environment, customer_id, fcm_token, subscription_status) SELECT $1,'production',('d0000000-0000-0000-0000-' || lpad(g::text,12,'0'))::uuid,'t'||g,'active' FROM generate_series(1, ${DUE}) g`, [A]);
const pune = { kind: 'group', operator: 'and', children: [{ kind: 'property', id: 'x', property: 'city', operator: 'equals', value: 'Pune' }] };
const all = await T.ruleAudience({ kind: 'group', operator: 'and', children: [{ kind: 'property', id: 'x', property: 'first_name', operator: 'is_set' }] }).catch(() => null);
const j = await T.live({ in: ['entry', { audience_id: all }], w: ['wait', { value: '7', unit: 'days' }], c: ['condition', { check: 'profile', root: pune }], p: push(), p2: push('Other'), x: ['exit'] }, ['in>w', 'w>c', 'c.yes>p', 'c.no>p2', 'p>x', 'p2>x']);
await time(`${N} people enter`, () => one('SELECT journey__run_entry()'));
let [ms] = await time('and take their first step', async () => { while (await one('SELECT journey__run_batch($1, 200)', [j]) > 0); }); console.log(`  = ${Math.round(N / ms * 60000)} people a minute`);
// 1,000 other journeys, live with nobody due
await db.query(`WITH js AS (INSERT INTO journeys (tenant_id, environment, name) SELECT $1,'production','other'||g FROM generate_series(1,1000) g RETURNING id) INSERT INTO journey_runtime (journey_id, tenant_id, environment, state, entry) SELECT id, $1, 'production', 'live', '{"kind":"event"}' FROM js`, [A]);
await db.exec('ANALYZE');
await time(`a minute with ${N} waiting and nobody due`, () => T.run());
await db.query(`UPDATE journey_instances SET step_entered_at = step_entered_at - interval '7 days', next_run_at = next_run_at - interval '7 days' WHERE journey_id=$1 AND customer_id <= ('d0000000-0000-0000-0000-' || lpad('${DUE}',12,'0'))::uuid`, [j]);
await db.exec('ANALYZE');
[ms] = await time(`${DUE} due together: condition and push`, async () => { while (await one('SELECT count(*)::int FROM journey_instances WHERE journey_id=$1 AND next_run_at <= now()', [j]) > 0) await T.run(); }); console.log(`  = ${Math.round(DUE / ms * 60000)} people a minute`);
console.log('pushes', await one('SELECT count(*)::int FROM web_push_outbox WHERE journey_id=$1', [j]), '· different people', await one('SELECT count(DISTINCT customer_id)::int FROM web_push_outbox WHERE journey_id=$1', [j]));
await time('journey_stats', () => T.stats(j)); await time('journey_list_stats (1,001 journeys)', () => T.as(T.UA, "SELECT * FROM journey_list_stats($1,'production')", [A])); await time('journey_customers', () => T.asOne(T.UA, 'SELECT journey_customers($1)', [j]));
for (const [l, s] of [['people due in one journey', `SELECT * FROM journey_instances WHERE journey_id='${j}' AND published_version_id IS NOT NULL AND status IN ('entered','active','waiting') AND next_run_at <= now() ORDER BY next_run_at LIMIT 200 FOR UPDATE SKIP LOCKED`],
  ['tasks due', "SELECT id FROM journey_tasks WHERE status IN ('queued','running') AND run_after <= now() ORDER BY run_after LIMIT 50"], ['one path', `SELECT * FROM journey_step_history WHERE instance_id=(SELECT id FROM journey_instances WHERE journey_id='${j}' LIMIT 1) ORDER BY id`]])
  console.log(`\nPLAN ${l}\n` + (await q(`EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF) ${s}`)).map((r) => '  ' + r['QUERY PLAN']).join('\n'));
process.exit(0);
