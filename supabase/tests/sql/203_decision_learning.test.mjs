// sql/203: outcomes, bonus points and costs, statistics, training, the Results screen. Known numbers, worked out by hand.
// Run: node supabase/tests/sql/203_decision_learning.test.mjs
import { setup, reporter, A, B, UA, UV, UB } from './_loyalty_harness.mjs';
const t = reporter(); const { ok, refused } = t;
const { db, as, q, one } = await setup({ upTo: 203 }); const P = 'production';
const near = (a, b, e = 0.001) => Math.abs(Number(a) - Number(b)) <= e;
const customer = async (n, m = { orders: 3, revenue: 3000, first: 500, last: 200 }) => { const id = await one(`INSERT INTO customers (tenant_id, environment, email, consent_email) VALUES ($1,$2,$3,true) RETURNING id`, [A, P, `${n}@test.example`]);
  await q(`INSERT INTO customer_metrics (tenant_id, environment, customer_id, orders, revenue, first_purchase_at, last_purchase_at, computed_at) VALUES ($1,$2,$3,$4,$5,current_date-$6::int,current_date-$7::int,now())`, [A, P, id, m.orders, m.revenue, m.first, m.last]); return id; };
const order = (c, at, total, props = {}, type = 'order') => q(`INSERT INTO events (tenant_id, environment, customer_id, event_type, timestamp, properties) VALUES ($1,$2,$3,$4,now()+$5::interval,$6)`, [A, P, c, type, at, { total, ...props }]);
const offer = (p) => one(`SELECT upsert_loyalty_offer($1,$2,NULL,$3)`, [A, P, { status: 'active', channel: 'any', placement: 'any', ...p }]);
const policy = async (p = {}) => { const { settings, ...r } = p; const id = await one(`SELECT decision_policy_save($1,$2,NULL,$3)`, [A, P, { name: 'P' + Math.random().toString(36).slice(2), status: 'active', settings: { exploration_rate: 0, margin_pct: 50, ...settings }, ...r }]); return (await q('SELECT id, slug FROM offer_decision_policies WHERE id=$1', [id]))[0]; };
let k = 0; const give = async (pol, c) => (await q(`SELECT * FROM decide_actions($1,$2,$3,$4,'{}',$5,false)`, [A, P, pol, [c], 'k' + ++k]))[0];
const back = (id, d) => q(`UPDATE customer_decisions SET decided_at = now() - $2::interval, expires_at = now() - $2::interval + interval '14 days' WHERE id=$1`, [id, d]);
const dec = async (id) => (await q('SELECT * FROM customer_decisions WHERE id=$1', [id]))[0]; const tick = () => one(`SELECT decision_learn_tick()`);

const c1 = await customer('c1'), c2 = await customer('c2'), c3 = await customer('c3'), other = await customer('other');
const o1 = await offer({ name: 'Hundred off', slug: 'h', offer_type: 'discount_fixed', offer_value: 100, min_purchase: 500, budget_total: 1000 }); const p1 = await policy({ offer_ids: [o1] });
const d1 = await give(p1.slug, c1), d2 = await give(p1.slug, c2);
await back(d1.decision_id, '10 days'); await back(d2.decision_id, '10 days');
await tick(); ok((await dec(d1.decision_id)).outcome === null, 'without a purchase event set up, the result stays unknown');
await q(`INSERT INTO audience_semantic_roles (tenant_id, environment, role, event_type, amount_property) VALUES ('${A}','${P}','purchase','order','total'), ('${A}','${P}','refund','refund','total') ON CONFLICT DO NOTHING`);
await order(c1, '-8 days', 900, { order_id: 'O1' }); await order(c1, '-8 days', 300, { order_id: 'O1b' }); await tick();
let r = await dec(d1.decision_id);
ok(r.status === 'redeemed' && r.used_order === 'O1' && (await one('SELECT budget_spent::float FROM loyalty_offers WHERE id=$1', [o1])) === 100, 'an order after an offer without a code turns the held budget into real cost', r);
ok(r.outcome === null, 'purchases stopped arriving inside the window: still unknown, not "did not buy"');
await order(other, '-1 days', 50); await tick(); r = await dec(d1.decision_id);
ok(r.outcome === true && Number(r.revenue) === 1200, 'later purchases arrive: result known, all orders in the window counted', r); r = await dec(d2.decision_id);
ok(r.outcome === false && r.converted_at === null, 'no order in the window counts as "no"');
await tick(); ok((await one('SELECT budget_spent::float FROM loyalty_offers WHERE id=$1', [o1])) === 100 && (await one('SELECT redemption_count FROM loyalty_offers WHERE id=$1', [o1])) === 1, 'running again counts nothing twice');
const st = (await q(`SELECT * FROM decision_stats WHERE tenant_id=$1 AND arm='offer:'||$2`, [A, o1]))[0], w = 0.5 ** (10 / 45);
ok(near(st.trials, 2 * w, 0.01) && near(st.successes, w, 0.01), 'a result of 10 days ago counts 86%', st);
const d3 = await give(p1.slug, c3); await order(c3, '1 second', 100, { order_id: 'small' }); await q(`UPDATE customer_decisions SET decided_at=now()-interval '1 hour' WHERE id=$1`, [d3.decision_id]); await q(`UPDATE events SET timestamp=now()-interval '1 minute' WHERE properties->>'order_id'='small'`); await tick();
ok((await dec(d3.decision_id)).status === 'reserved', 'an order under the smallest order does not use the offer');

// ---- bonus points after the order, back after a refund
const prog = await one(`INSERT INTO loyalty_programs (tenant_id, environment, name, slug, status, settings) VALUES ('${A}','${P}','Club','club','active','{"point_value":0.2}') RETURNING id`);
const member = await one(`INSERT INTO loyalty_members (tenant_id, environment, program_id, customer_id, points_balance, lifetime_points) VALUES ('${A}','${P}',$1,$2,0,0) RETURNING id`, [prog, c2]);
const oP = await offer({ name: 'Points', slug: 'pts', offer_type: 'points_bonus', offer_value: 150 }); const pP = await policy({ offer_ids: [oP] });
const d4 = await give(pP.slug, c2); ok(d4.action === 'points_bonus', 'a member gets the points offer', d4); await back(d4.decision_id, '2 days'); await order(c2, '-1 hours', 700, { order_id: 'O4' });
await tick(); await tick(); const bal = () => one('SELECT points_balance FROM loyalty_members WHERE id=$1', [member]);
ok(await bal() === 150 && (await dec(d4.decision_id)).status === 'redeemed', 'the bonus is given once, after the order', await bal());
await order(c2, '-10 minutes', 700, { order_id: 'O4' }, 'refund'); await q('SELECT loyalty_tick()'); await q('SELECT loyalty_tick()'); ok(await bal() === 0 && await one('SELECT lifetime_points FROM loyalty_members WHERE id=$1', [member]) === 0, 'the order is refunded: the bonus goes back, once', await bal());

// ---- effect: 400 given (60 orders), 200 control (15 orders), by hand
const pE = await policy({ offer_ids: [o1], settings: { holdout_percent: 10 } });
await q(`UPDATE offer_decision_policies SET holdout_since = now() - interval '90 days' WHERE id=$1`, [pE.id]);
const crowd = (await q(`INSERT INTO customers (tenant_id, environment, email, consent_email) SELECT '${A}','${P}','x'||g||'@test.example', true FROM generate_series(1,600) g RETURNING id`)).map((x) => x.id);
const put = (ids, ctl, orders, when = '20 days', rev = 1000) => q(`INSERT INTO customer_decisions (tenant_id, environment, policy_id, customer_id, request_key, dedupe_key, decided_at, action, arm, intended_arm, kind, offer_id, is_control, probability, reason, level, chance_without, chance_with, stage, features, held_cost, status, window_days, outcome, outcome_at, converted_at, revenue)
  SELECT '${A}','${P}',$1,x.id,'seed'||$6,'seed'||$6||x.id,now()-$6::interval,CASE WHEN $3 THEN 'none' ELSE 'offer' END,CASE WHEN $3 THEN 'none' ELSE 'offer:'||$2::text END,'offer:'||$2::text,'discount',$2::uuid,$3,1,'best','rules',0.1,0.1,'lapsed','{"orders":2}',100,CASE WHEN $3 THEN 'done' WHEN x.n<=$4 THEN 'redeemed' ELSE 'expired' END,7,x.n<=$4,now(),CASE WHEN x.n<=$4 THEN now()-$6::interval+interval '1 day' END,CASE WHEN x.n<=$4 THEN $7::numeric END
  FROM unnest($5::uuid[]) WITH ORDINALITY x(id,n)`, [pE.id, o1, ctl, orders, ids, when, rev]);
await put(crowd.slice(0, 400), false, 60); await put(crowd.slice(400), true, 15);
const res = async (p = pE.id) => (await as(UA, 'SELECT decision_results($1,$2,$3,90) r', [A, P, p]))[0].r; let e = (await res()).effect;
const q1 = 61 / 402, q0 = 16 / 202, se = Math.sqrt(q1 * (1 - q1) / 400 + q0 * (1 - q0) / 200);
ok(e.enough && near(e.given_rate, 0.15) && near(e.control_rate, 0.075) && near(e.low, 0.075 - 1.96 * se) && near(e.high, 0.075 + 1.96 * se) && e.verdict === 'better', 'effect and range as worked out by hand', e);
ok(near(e.money, 0.15 * 900 - 0.075 * 1000, 0.01), 'money per person: orders minus the cost of the offer', e.money);
await put(crowd.slice(0, 400), false, 0, '10 days'); ok(near((await res()).effect.given_rate, 0.15), 'a second message to the same people does not count them twice');
const s0 = (await q(`SELECT * FROM decision_stats WHERE arm='none'`)); await q(`SELECT decision__rebuild_stats('${A}','${P}',now())`); const s1 = (await q(`SELECT * FROM decision_stats WHERE arm='none' AND stage='lapsed'`))[0];
ok(near(s1.trials, 200 * 0.5 ** (20 / 45), 0.1), '"without action" is learned from the control group only', [s0, s1]);
await q(`UPDATE offer_decision_policies SET settings = settings || '{"holdout_percent":20}' WHERE id=$1`, [pE.id]); e = (await res()).effect; ok(!e.enough && e.given_rate === undefined, 'after a change of the control group the comparison starts again, and no number is shown', e);
await q(`UPDATE offer_decision_policies SET settings = settings || '{"holdout_percent":10}' WHERE id=$1`, [pE.id]); await q(`UPDATE offer_decision_policies SET holdout_since = now() - interval '90 days' WHERE id=$1`, [pE.id]);
ok(!(await res(p1.id)).effect.enough, 'few people: "not enough data"'); ok((await res(null)).health.no_control >= 1, 'live policies without a control group are pointed out');

// ---- training: a pattern that stages cannot see (recent activity), and a model that is worse is refused
await db.exec(`DELETE FROM customer_decisions; DELETE FROM decision_stats;`);
const seed = (n, sql, offs = 0) => q(`INSERT INTO customer_decisions (tenant_id, environment, policy_id, customer_id, request_key, dedupe_key, decided_at, action, arm, intended_arm, kind, is_control, probability, reason, level, chance_without, chance_with, stage, features, status, window_days, outcome, outcome_at, converted_at)
  SELECT '${A}','${P}',$1,$2::uuid,'t',$4::text||g,z.at,CASE WHEN ctl THEN 'none' ELSE 'offer' END,CASE WHEN ctl THEN 'none' ELSE 'offer:x' END,'offer:x','discount',ctl,1,'best','rules',0.1,0.12,'active',jsonb_build_object('orders',3,'active_days_30',act,'depth',0.1),'done',7,buy,now(),CASE WHEN buy THEN z.at+interval '1 day' END
  FROM (SELECT g, now()-interval '100 days'+g*interval '1 minute'*20 AS at, g%4=0 AS ctl, (hashint4(g+$5::int)&1023)%16 AS act, (hashint4(g*7+$5::int)&1048575)/1048576.0 AS u FROM generate_series(1,$3::int) g) z0 CROSS JOIN LATERAL (SELECT z0.at) z CROSS JOIN LATERAL (SELECT ${sql} AS buy) b`, [pE.id, c1, n, 's' + offs + ':', offs]);
await seed(300, 'u < 0.3'); ok((await one(`SELECT decision__train('${A}','${P}',now())`)).status === 'not_enough_data', 'under 500 results: no training');
await db.exec('DELETE FROM customer_decisions'); await seed(3000, 'u < 1/(1+exp(3.5 - 0.2 * act - CASE WHEN ctl THEN 0 ELSE 0.4 END))'); let tr = await one(`SELECT decision__train('${A}','${P}',now())`);
ok(tr.status === 'active' && tr.calibration > 0.8 && tr.calibration < 1.25, 'a real pattern is found and the model goes live', tr);
const sc = async (act) => Number(await one(`SELECT decision__score(weights, decision__vector($1,'active',0)) FROM decision_models WHERE status='active'`, [{ orders: 3, active_days_30: act }]));
ok(Math.abs(await sc(0) - 0.029) < 0.02 && Math.abs(await sc(15) - 0.378) < 0.06, 'its chances without an action are close to the true ones (2.9% and 37.8%), although most people did get an action', [await sc(0), await sc(15)]);
r = await one(`SELECT decide_action('${A}','${P}',$1,$2,'{}',NULL,true)`, [p1.slug, c1]); ok(r.level === 'model', 'decisions say they use the trained model', r.level);
await db.exec('DELETE FROM customer_decisions'); await seed(3000, 'u < 0.9 - act * 0.055', 5); await q(`UPDATE customer_decisions SET chance_with=0.5, chance_without=0.5`);
tr = await one(`SELECT decision__train('${A}','${P}',now())`); const act = await q(`SELECT version, status FROM decision_models WHERE tenant_id='${A}' ORDER BY version`); ok(act[0].status === 'retired' && act.filter((x) => x.status === 'active').length <= 1, 'customers changed: the old model is switched off', [tr, act]);
await db.exec(`DELETE FROM customer_decisions; DELETE FROM decision_models`); await seed(3000, 'u < 0.1', 9); await q('UPDATE customer_decisions SET chance_with=0.1, chance_without=0.1'); tr = await one(`SELECT decision__train('${A}','${P}',now())`);
ok(tr.status === 'rejected' && (await one(`SELECT count(*)::int FROM decision_models WHERE status='active'`)) === 0, 'no pattern in the data: the model is refused, the simple method stays', tr);

// ---- permissions
await refused(as(UV, 'SELECT decision_results($1,$2)', [A, P]), 'no permission, no results'); await refused(as(UB, 'SELECT decision_results($1,$2)', [A, P]), 'another workspace is refused');
await refused(as(UA, 'SELECT decision_learn_tick()'), 'the jobs cannot be started from the browser', /permission denied/); await refused(as(UA, `SELECT decision__train('${A}','${P}',now())`), 'nor the training', /permission denied/);
t.done('203');
