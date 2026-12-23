// sql/202: the decision engine. Limits, repeats, vouchers, control group, exploration, permissions, two workspaces, speed.
// The 60+ written customer cases are in 205_golden_set.test.mjs.
// Run: node supabase/tests/sql/202_decision_engine.test.mjs
import { setup, reporter, A, B, UA, UV, UB } from './_loyalty_harness.mjs';
const t = reporter(); const { ok, refused } = t;
const { db, as, q, one } = await setup({ upTo: 202 });
const P = 'production';
const near = (a, b, e = 0.011) => Math.abs(Number(a) - Number(b)) <= e;

await db.exec(`INSERT INTO audience_semantic_roles (tenant_id, environment, role, event_type, amount_property) VALUES ('${A}','${P}','purchase','order','total') ON CONFLICT DO NOTHING`);
async function customer(email, m, tenant = A, extra = {}) {
  const id = await one(`INSERT INTO customers (tenant_id, environment, email, consent_email, first_name) VALUES ($1,$2,$3,$4,'T') RETURNING id`, [tenant, P, email, extra.consent ?? true]);
  if (m) await q(`INSERT INTO customer_metrics (tenant_id, environment, customer_id, orders, revenue, first_purchase_at, last_purchase_at, active_days_30d, computed_at) VALUES ($1,$2,$3,$4,$5, current_date - $6::int, current_date - $7::int, 3, now())`,
    [tenant, P, id, m.orders, m.revenue, m.first ?? m.last ?? 0, m.last ?? 0]);
  return id;
}
const offer = async (p, tenant = A) => (await q(`SELECT upsert_loyalty_offer($1,$2,NULL,$3) id`, [tenant, P, { offer_type: 'discount_percent', offer_value: 10, status: 'active', channel: 'any', placement: 'any', ...p }]))[0].id;
const policy = async (p = {}, tenant = A) => { const { settings, ...r } = p; const id = await one(`SELECT decision_policy_save($1,$2,NULL,$3)`, [tenant, P, { name: 'P' + Math.random().toString(36).slice(2), status: 'active', settings: { exploration_rate: 0, margin_pct: 50, typical_order_value: 1000, ...settings }, ...r }]); return (await q('SELECT id, slug FROM offer_decision_policies WHERE id=$1', [id]))[0]; };
const decide = (slug, ids, ctx = {}, key = Math.random().toString(36), prev = false, tenant = A) => q(`SELECT * FROM decide_actions($1,$2,$3,$4,$5,$6,$7)`, [tenant, P, slug, ids, ctx, key, prev]);
const single = (slug, id, ctx = {}, key = null, prev = true) => one(`SELECT decide_action($1,$2,$3,$4,$5,$6,$7)`, [A, P, slug, id, ctx, key, prev]);

// ---- basic choice
const loyal = await customer('loyal@test.example', { orders: 10, revenue: 20000, first: 300, last: 10 });
const lapsed = await customer('lapsed@test.example', { orders: 3, revenue: 3000, first: 500, last: 200 });
const o10 = await offer({ name: 'Ten off', slug: 'ten' });
const p1 = await policy();
let r = await single(p1.slug, loyal);
ok(r.action === 'none' && r.reason === 'nothing_better', 'a loyal customer who buys anyway gets no discount', r);
ok(r.level === 'rules' && /no results yet/.test(r.level_text), 'and the decision says it comes from starting assumptions');
r = await single(p1.slug, lapsed);
ok(r.action === 'offer' && r.offer.id === o10 && r.expected_gain > 0 && r.stage === 'lapsed', 'a lapsed customer gets the offer', r);
ok(await one('SELECT count(*)::int FROM customer_decisions') === 0, 'a preview records nothing');
// by hand: 2% a week for lapsed is 0.015; own rhythm 150 days -> 1-exp(-7/150); weight 3/(3+3); 10% off lifts by 1.5 x (1-1/e)
const p0 = 0.015 + (1 - Math.exp(-7 / 150) - 0.015) * 0.5, p1h = p0 * (1 + 1.5 * (1 - Math.exp(-1)));
ok(near(r.expected_gain, p1h * (500 - 100) - p0 * 500, 0.02), 'the expected gain is the formula of the specification', r.expected_gain);

// ---- repeat, confirm, release
let x = (await decide(p1.slug, [lapsed], {}, 'k1'))[0], y = (await decide(p1.slug, [lapsed], {}, 'k1'))[0];
ok(x.decision_id === y.decision_id && x.status === 'reserved', 'the same request gives the same decision');
ok(await one(`SELECT reserved_count FROM loyalty_offers WHERE id=$1`, [o10]) === 1, 'it holds one use');
await q('SELECT decision_confirm($1,$2,$3)', [A, P, [x.decision_id]]);
await q('SELECT decision_release($1,$2,$3)', [A, P, [x.decision_id]]);
ok(await one(`SELECT reserved_count FROM loyalty_offers WHERE id=$1`, [o10]) === 0 && await one('SELECT status FROM customer_decisions WHERE id=$1', [x.decision_id]) === 'released', 'release gives it back');

// ---- budget and stock over many customers and calls
const crowd = (await q(`INSERT INTO customers (tenant_id, environment, email, consent_email) SELECT '${A}','${P}','c'||g||'@test.example', true FROM generate_series(1,400) g RETURNING id`)).map((c) => c.id);
await q(`INSERT INTO customer_metrics (tenant_id, environment, customer_id, orders, revenue, first_purchase_at, last_purchase_at, active_days_30d, computed_at) SELECT '${A}','${P}',id,2,2000,current_date-400,current_date-200,0,now() FROM unnest($1::uuid[]) id`, [crowd]);
const oB = await offer({ name: 'Budget', slug: 'budget', offer_type: 'discount_fixed', offer_value: 100, budget_total: 2550 });
const pB = await policy({ offer_ids: [oB] });
let given = 0; for (let i = 0; i < 400; i += 80) given += (await decide(pB.slug, crowd.slice(i, i + 80))).filter((d) => d.action === 'offer').length;
let row = (await q('SELECT budget_reserved, reserved_count FROM loyalty_offers WHERE id=$1', [oB]))[0];
ok(given === 25 && near(row.budget_reserved, 2500) && row.reserved_count === 25, 'a budget of 2,550 gives exactly 25 offers of 100 over five calls', [given, row]);
const oS = await offer({ name: 'Stock', slug: 'stock', offer_type: 'discount_fixed', offer_value: 100, max_redemptions: 30, priority: 5 }), oS2 = await offer({ name: 'Second', slug: 'second', offer_type: 'discount_fixed', offer_value: 60, max_redemptions: 50 });
const pS = await policy({ offer_ids: [oS, oS2] });
let list = await decide(pS.slug, crowd);
const n1 = list.filter((d) => d.offer_id === oS).length, n2 = list.filter((d) => d.offer_id === oS2).length;
ok(n1 === 30 && n2 === 50 && list.filter((d) => d.action === 'none').length === 320, 'when the best offer runs out, the next best is given, then nothing', [n1, n2]);
ok(await one(`SELECT rejected->>('offer:'||$1) FROM customer_decisions WHERE offer_id=$2 LIMIT 1`, [oS, oS2]) === 'stock', 'and the log says why');

// ---- vouchers
const camp = await one(`SELECT voucher_campaign_save($1,$2,NULL,$3)`, [A, P, { name: 'V', code_pattern: 'MB-', discount_type: 'fixed_amount', discount_value: 100, status: 'active', max_total_redemptions: 20, valid_days: 10 }]).catch((e) => e.message);
const oV = await offer({ name: 'Voucher offer', slug: 'vo', offer_type: 'discount_fixed', offer_value: 100 });
await q('UPDATE loyalty_offers SET voucher_campaign_id=$1 WHERE id=$2', [camp, oV]);
const pV = await policy({ offer_ids: [oV] });
list = [...await decide(pV.slug, crowd.slice(0, 60)), ...await decide(pV.slug, crowd.slice(60, 120))];
const codes = list.filter((d) => d.voucher_code).map((d) => d.voucher_code);
ok(codes.length === 20 && new Set(codes).size === 20 && list.filter((d) => d.action === 'voucher').length === 20, '20 codes: exactly 20 customers, all different', codes.length);
const vd = list.find((d) => d.voucher_code);
let red = (await one('SELECT voucher_redeem($1,$2,$3,$4,$5,$6)', [A, P, vd.voucher_code, 'ord-1', 900, vd.customer_id]));
row = (await q('SELECT budget_spent, budget_reserved, redemption_count, reserved_count FROM loyalty_offers WHERE id=$1', [oV]))[0];
ok(red.ok && near(row.budget_spent, 100) && row.redemption_count === 1 && row.reserved_count === 19 && near(row.budget_reserved, 1900), 'using the code moves the cost from promised to spent', row);
ok(await one('SELECT status FROM customer_decisions WHERE id=$1', [vd.decision_id]) === 'redeemed', 'and the decision is redeemed');
await q('SELECT voucher_redemption_reverse($1,$2,$3)', [A, P, red.redemption_id]);
row = (await q('SELECT budget_spent, redemption_count, reserved_count FROM loyalty_offers WHERE id=$1', [oV]))[0];
ok(near(row.budget_spent, 0) && row.redemption_count === 0 && row.reserved_count === 20, 'a cancelled order puts it back', row);
const key = 'undo'; const some = crowd.slice(0, 20);
await q(`UPDATE coupon_campaigns SET max_total_redemptions = 25 WHERE id=$1`, [camp]);
const fresh = await decide(pV.slug, crowd.slice(200, 210), {}, key);
await q('SELECT decision_release($1,$2,NULL,$3)', [A, P, key]);
ok(fresh.filter((d) => d.voucher_code).length === 5 && await one('SELECT count(*)::int FROM coupon_codes WHERE campaign_id=$1 AND voided_at IS NULL', [camp]) === 20, 'undoing a request cancels its unused codes');
await q(`UPDATE customer_decisions SET expires_at = now() - interval '1 minute' WHERE offer_id=$1`, [oV]); await q('SELECT decision_expire_tick()');
ok(await one('SELECT reserved_count FROM loyalty_offers WHERE id=$1', [oV]) === 0, 'expired promises are given back');

// ---- control group
const pC = await policy({ offer_ids: [o10], settings: { holdout_percent: 20 } });
list = await decide(pC.slug, crowd); const ctl = list.filter((d) => d.is_control).map((d) => d.customer_id);
const again = (await decide(pC.slug, crowd)).filter((d) => d.is_control).map((d) => d.customer_id);
ok(ctl.length > 50 && ctl.length < 110 && ctl.join() === again.join(), 'the control group is about 20% and always the same people', ctl.length);
ok(list.filter((d) => d.is_control).every((d) => d.action === 'none' && !d.voucher_code), 'they receive nothing');
await q('SELECT decision_policy_save($1,$2,$3,$4)', [A, P, pC.id, { settings: { holdout_percent: 30 } }]);
const more = new Set((await decide(pC.slug, crowd)).filter((d) => d.is_control).map((d) => d.customer_id));
ok(ctl.every((c) => more.has(c)) && more.size > ctl.length, 'raising the percentage keeps the earlier people in it');

// ---- exploration: exact chances
const oE2 = await offer({ name: 'E2', slug: 'e2', offer_value: 12 }), oE3 = await offer({ name: 'E3', slug: 'e3', offer_value: 8 });
const pE = await policy({ offer_ids: [o10, oE2, oE3], settings: { exploration_rate: 0.2 } });
let ex = 0, sum = 0, tot = 0;
for (let i = 0; i < 8; i++) { await decide(pE.slug, crowd, {}, 'ex' + i); }
[{ ex, sum, tot }] = await q(`SELECT count(*) FILTER (WHERE explored)::int ex, sum(1-probability) FILTER (WHERE NOT explored)::float sum, count(*)::int tot FROM customer_decisions WHERE policy_id=$1`, [pE.id]);
ok(ex / tot > 0.05 && ex / tot < 0.2, 'exploration stays below its limit', [ex, tot]);
ok(Math.abs(sum / (tot - ex) - ex / tot) < 0.03, 'the logged chance matches how often it happened', [sum / (tot - ex), ex / tot]);
ok(await one(`SELECT count(*)::int FROM customer_decisions WHERE policy_id=$1 AND (probability <= 0 OR probability > 1)`, [pE.id]) === 0, 'chances are between 0 and 1');

// ---- fixed offer, hard rules
const deny = await customer('no@test.example', { orders: 1, revenue: 500, first: 40, last: 40 }, A, { consent: false });
ok((await decide(null, [loyal], { offer_id: o10, channel: 'email' }))[0].offer_id === o10, 'a fixed offer is given without a policy, also to a loyal customer');
ok((await decide(null, [deny], { offer_id: o10, channel: 'email' }))[0].reason === 'no_consent', 'but never without consent');
await q(`INSERT INTO exclusions (tenant_id, environment, customer_id, start_date, reason) VALUES ($1,$2,$3,current_date,'x')`, [A, P, loyal]).catch(() => q(`INSERT INTO exclusions (tenant_id, customer_id, start_date) VALUES ($1,$2,current_date)`, [A, loyal]));
ok((await decide(null, [loyal], { offer_id: o10, channel: 'email' }))[0].reason === 'opted_out', 'and never to someone on the do-not-contact list');

// ---- a merged customer
const m1 = await customer('m1@test.example', { orders: 2, revenue: 2000, first: 400, last: 200 }), m2 = await customer('m2@test.example', { orders: 1, revenue: 900, first: 300, last: 300 });
await decide(p1.slug, [m1, m2], {}, 'before-merge');
await as(UA, 'SELECT customer_merge($1,$2,$3,$4)', [A, P, m1, [m2]]);
ok(await one(`SELECT count(*)::int FROM customer_decisions WHERE customer_id=$1`, [m1]) === 2, 'after a merge the kept customer has both decisions');
ok((await single(p1.slug, m2)).customer_id === m1, 'the old id finds the kept customer');
ok((await decide(p1.slug, [m2]))[0]?.reason === 'customer_missing', 'in a batch the old id gets nothing');

// ---- permissions and workspaces
await refused(as(UV, `SELECT * FROM decide_actions($1,$2,$3,$4,'{}','v')`, [A, P, p1.slug, [lapsed]]), 'a viewer cannot decide', /permission/);
await refused(as(UB, `SELECT * FROM decide_actions($1,$2,$3,$4,'{}','v')`, [A, P, p1.slug, [lapsed]]), 'the admin of another workspace cannot decide here', /permission/);
await refused(as(UA, `SELECT decision__run($1,$2,$3,$4,'{}',true,'v')`, [A, P, p1.id, [lapsed]]), 'the inner function is closed', /permission denied/);
await refused(as(UA, `SELECT decide_best_offer($1,$2,'x')`, [A, P]), 'the old engine is closed for the browser', /permission denied/);
await refused(as(UA, `INSERT INTO customer_decisions (tenant_id) VALUES ('${A}')`), 'the log cannot be written from the browser', /permission denied/);
const pBt = await policy({ name: 'B' }, B);
ok((await as(UB, `SELECT * FROM decide_actions($1,$2,$3,$4,'{}','b1')`, [B, P, pBt.slug, [lapsed]]))[0].reason === 'customer_missing', 'a customer of another workspace is "not found"');
await refused(as(UB, `SELECT * FROM decide_actions($1,$2,NULL,$3,$4,'b2')`, [B, P, [lapsed], { offer_id: o10 }]), 'an offer of another workspace is not found', /not found/);
await refused(as(UB, `SELECT decision_policy_save($1,$2,NULL,$3)`, [B, P, { name: 'x', offer_ids: [o10] }]), 'nor can it be linked to a policy', /not found/);
ok((await as(UB, 'SELECT count(*)::int n FROM customer_decisions'))[0].n === 0 && (await as(UA, 'SELECT count(*)::int n FROM customer_decisions'))[0].n > 100, 'each workspace sees only its own decisions');
ok((await as(UA, `SELECT decisions_list($1,$2,$3)`, [A, P, m1]))[0].decisions_list.length === 2, 'the list for one customer works');
await refused(decide((await policy({ status: 'draft' })).slug, [lapsed]), 'a draft policy cannot decide for real', /not live/);
await refused(as(UA, `SELECT decision_policy_save($1,$2,NULL,$3)`, [A, P, { name: 'bad', settings: { exploration_rate: 0.9 } }]), 'limits of a policy are checked', /between/);

// ---- speed
const t0 = Date.now(); for (let i = 0; i < 20; i++) await single(p1.slug, crowd[i], {}, 's' + i, false); const one1 = (Date.now() - t0) / 20;
console.log(`single decision: ${one1.toFixed(0)} ms (PGlite)`); ok(one1 < 150, 'a single decision stays under 150 ms', one1);
t.done('202');
