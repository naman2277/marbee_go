// Learning simulator: made-up customers whose true preferences are KNOWN here and hidden from the engine. It shows the engine learns; it is NOT
// proof about real customers. 1,600 customers, a decision every 8 days; half-way the preferences change.
// Compared on the true expected profit: the engine (with its control group and exploration) against nothing, random, and each offer for everyone.
// Run: node supabase/tests/sql/203_simulator.mjs [rounds before change] [rounds after] [seed]
//      node supabase/tests/sql/203_simulator.mjs dead 24     (no offer works on anybody: what does the engine lose, and does it stop?)
import { setup, A } from './_loyalty_harness.mjs';
const DEAD = process.argv[2] === 'dead'; const N1 = DEAD ? Number(process.argv[3] ?? 24) : Number(process.argv[2] ?? 22), N2 = DEAD ? 0 : Number(process.argv[3] ?? 22); let seed = Number(process.argv[4] ?? 7);
const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const { db, q, one } = await setup({ upTo: 203, twice: false }); const P = 'production';
await q(`SELECT setseed($1)`, [(seed % 100) / 100]);
await db.exec(`INSERT INTO audience_semantic_roles (tenant_id, environment, role, event_type, amount_property) VALUES ('${A}','${P}','purchase','order','total') ON CONFLICT DO NOTHING;`);
const prog = await one(`INSERT INTO loyalty_programs (tenant_id, environment, name, slug, status, settings) VALUES ('${A}','${P}','C','c','active','{"point_value":0.25}') RETURNING id`);
const G = { lapsed: [3, 220], at_risk: [3, 110], active: [3, 45], loyal: [9, 20] };
const cust = []; for (const [stage, [orders, last]] of Object.entries(G)) for (const c of await q(`WITH c AS (INSERT INTO customers (tenant_id, environment, email, consent_email) SELECT '${A}','${P}',$1||g||'@test.example', true FROM generate_series(1,400) g RETURNING id),
  m AS (INSERT INTO customer_metrics (tenant_id, environment, customer_id, orders, revenue, first_purchase_at, last_purchase_at, computed_at) SELECT '${A}','${P}',id,$2::int,$2::int*1000,current_date-900,current_date-$3::int,now() FROM c),
  l AS (INSERT INTO loyalty_members (tenant_id, environment, program_id, customer_id, points_balance, lifetime_points) SELECT '${A}','${P}',$4,id,0,0 FROM c) SELECT id FROM c`, [stage, orders, last, prog])) cust.push({ id: c.id, stage });
const stageOf = Object.fromEntries(cust.map((c) => [c.id, c.stage]));
const off = async (slug, p) => one(`SELECT upsert_loyalty_offer('${A}','${P}',NULL,$1)`, [{ name: slug, slug, status: 'active', channel: 'any', placement: 'any', ...p }]);
const arm = { ten: await off('ten', { offer_type: 'discount_percent', offer_value: 10 }), twenty: await off('twenty', { offer_type: 'discount_percent', offer_value: 20 }), points: await off('points', { offer_type: 'points_bonus', offer_value: 100 }), ship: await off('ship', { offer_type: 'free_shipping', offer_value: 0, cost_per_use: 60 }) };
const nameOf = Object.fromEntries(Object.entries(arm).map(([k, v]) => [v, k])); const COST = { none: 0, ten: 100, twenty: 200, points: 25, ship: 60 };
const pol = await one(`SELECT decision_policy_save('${A}','${P}',NULL,$1)`, [{ name: 'Sim', status: 'active', settings: { margin_pct: 50, holdout_percent: 10, exploration_rate: 0.2, shipping_cost: 60 } }]);
const BASE = { lapsed: 0.04, at_risk: 0.08, active: 0.15, loyal: 0.3 };
const NOTHING = Object.fromEntries(Object.keys(BASE).map((s) => [s, { ten: 1, twenty: 1, points: 1, ship: 1 }]));
const BEFORE = DEAD ? NOTHING : { lapsed: { ten: 3, twenty: 3.2, points: 1.05, ship: 1.2 }, at_risk: { ten: 1.1, twenty: 1.3, points: 1.1, ship: 2.6 }, active: { ten: 1.05, twenty: 1.1, points: 1.7, ship: 1.05 }, loyal: { ten: 1.02, twenty: 1.05, points: 1.02, ship: 1.0 } };
const AFTER = { ...BEFORE, lapsed: { ten: 1.1, twenty: 1.2, points: 1.1, ship: 3 }, at_risk: { ten: 2.6, twenty: 2.7, points: 1.1, ship: 1.1 } };
const chance = (T, s, a) => Math.min(BASE[s] * (a === 'none' ? 1 : T[s][a]), 0.95), profit = (T, s, a) => chance(T, s, a) * (500 - COST[a]); const mean = (x) => x.reduce((a, b) => a + b, 0) / x.length;
const ref = (T) => { const all = Object.fromEntries(Object.keys(COST).map((a) => [a, mean(Object.keys(G).map((s) => profit(T, s, a)))])); return { all, random: mean(Object.values(all)), best: Math.max(...['ten', 'twenty', 'points', 'ship'].map((a) => all[a])), ideal: mean(Object.keys(G).map((s) => Math.max(...Object.keys(COST).map((a) => profit(T, s, a))))) }; };
const TT={}; const tm=async(k,p)=>{const a=Date.now();const r=await p;TT[k]=(TT[k]??0)+Date.now()-a;return r;};
const t0 = Date.now() - (N1 + N2 + 1) * 8 * 86400e3, per = []; let picks; await db.exec('ANALYZE');
for (let r = 0; r < N1 + N2; r += 1) {
  const T = r < N1 ? BEFORE : AFTER, now = new Date(t0 + r * 8 * 86400e3).toISOString();
  await db.exec(`UPDATE customer_metrics m SET last_purchase_at = '${now}'::date - CASE m.orders WHEN 9 THEN 20 ELSE (SELECT CASE WHEN c.email LIKE 'lapsed%' THEN 220 WHEN c.email LIKE 'at_risk%' THEN 110 ELSE 45 END FROM customers c WHERE c.id = m.customer_id) END;`);
  await db.exec('BEGIN'); await tm('decide',q(`SELECT decision__run($1,$2,$3,$4,'{}',true,$5,$6)`, [A, P, pol, cust.map((c) => c.id), 'r' + r, now])); await db.exec('COMMIT');
  const rows = await q(`SELECT customer_id, offer_id, is_control, arm FROM customer_decisions WHERE request_key=$1`, ['r' + r]); const ev = [], got = []; picks = {};
  for (const d of rows) { const s = stageOf[d.customer_id], a = d.offer_id ? nameOf[d.offer_id] : 'none'; got.push(profit(T, s, a)); (picks[s] ??= {})[a] = (picks[s][a] ?? 0) + 1; if (rnd() < chance(T, s, a)) ev.push(d.customer_id); }
  per.push(mean(got)); if (r === 0 || r % 5 === 4) await db.exec('ANALYZE customer_decisions; ANALYZE events; ANALYZE loyalty_points_ledger;');
  await q(`INSERT INTO events (tenant_id, environment, customer_id, event_type, timestamp, properties) SELECT '${A}','${P}',id,'order',$2::timestamptz + interval '1 day',jsonb_build_object('total',1000,'order_id',$3||id) FROM unnest($1::uuid[]) id`, [ev, now, 'r' + r]);
  await q(`INSERT INTO events (tenant_id, environment, event_type, timestamp, properties) VALUES ('${A}','${P}','order',$1::timestamptz + interval '7 days 13 hours','{"total":1}')`, [now]);
  await tm('learn',q(`SELECT decision_learn_tick(50000, $1::timestamptz + interval '7 days 14 hours')`, [now])); if (r % 4 === 3) await tm('train',q(`SELECT decision_train_tick($1::timestamptz + interval '7 days 15 hours')`, [now]));
}
let bad = 0; if (DEAD) { const e = ref(NOTHING), first = mean(per.slice(0, 3)), last = mean(per.slice(-4)); console.log(`no offer works: nothing ${e.all.none.toFixed(1)}, random ${e.random.toFixed(1)}, engine by round: ${per.map((x) => x.toFixed(1)).join(' ')}`);
  const good = last > first && last > e.random; console.log(`${good ? 'PASS' : 'FAIL'}  it learns to stop: lost ${((1 - first / e.all.none) * 100).toFixed(1)}% of profit at the start, ${((1 - last / e.all.none) * 100).toFixed(1)}% at the end`); console.log(JSON.stringify(picks)); process.exit(good ? 0 : 1); } const ok = (c, l) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${l}`); if (!c) bad += 1; }; const f = (x) => x.toFixed(1);
for (const [l, T, a, b] of [['before the change', BEFORE, 0, N1], ['after the change', AFTER, N1, N1 + N2]]) { const e = ref(T), last = per.slice(b - 6, b), first = per.slice(a, a + 3);
  console.log(`\n${l}: profit per customer per round — nothing ${f(e.all.none)}, random ${f(e.random)}, best single offer for all ${f(e.best)}, ideal ${f(e.ideal)}\n  engine by round: ${per.slice(a, b).map(f).join(' ')}`);
  ok(mean(last) > e.random && mean(last) > e.best && mean(last) > e.all.none, `last 6 rounds ${f(mean(last))}: better than random, than the best single offer, and than doing nothing`);
  ok((mean(last) - e.all.none) / (e.ideal - e.all.none) >= 0.5, `reaches ${Math.round((mean(last) - e.all.none) / (e.ideal - e.all.none) * 100)}% of what perfect knowledge would add (at least 50% asked; the control group and exploration cost some)`);
  if (a === 0) ok(mean(first) >= 0.98 * e.all.none, `cold start (first 3 rounds ${f(mean(first))}) does no harm against doing nothing (${f(e.all.none)})`); }
console.log('time spent (ms):', JSON.stringify(TT)); console.log('last round, by stage:', JSON.stringify(picks)); console.log('models:', JSON.stringify(await q(`SELECT version, status, metrics->'error_new' n, metrics->'error_before' b FROM decision_models ORDER BY version DESC LIMIT 3`)));
console.log(bad ? `\n${bad} FAILED` : '\nAll passed: simulator (simulated customers: shows that it learns, not that it works on yours)'); process.exit(bad ? 1 : 0);
