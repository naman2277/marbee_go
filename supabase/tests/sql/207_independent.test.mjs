// Independent checks of sql/200-204 against the specification (2026-12-decision-engine.md and -integration.md).
// Every expected value comes from the specification; a FAIL is a difference between it and the code.
// Run: node supabase/tests/sql/207_independent.test.mjs
import { setup, reporter, A, B, UA, UV, UB } from './_loyalty_harness.mjs';
const t = reporter(); const { ok, refused } = t;
const { db, as, q, one } = await setup(); const P = 'production';
let section = '';
async function part(name, fn) { section = name; console.log(`\n-- ${name}`); try { await fn(); } catch (e) { ok(false, `${name}: stopped with an error`, e.message); } }

await db.exec(`INSERT INTO audience_semantic_roles (tenant_id, environment, role, event_type, amount_property) VALUES
  ('${A}','${P}','purchase','order','total'), ('${A}','${P}','refund','refund','total'), ('${B}','${P}','purchase','order','total') ON CONFLICT DO NOTHING`);
let seq = 0;
async function customer(o = {}) {
  const tenant = o.tenant ?? A; seq += 1;
  const id = await one(`INSERT INTO customers (tenant_id, environment, email, consent_email, consent_sms, consent_whatsapp, mobile, first_name, city) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [tenant, P, o.email ?? `x${seq}@test.example`, o.email_ok ?? true, o.sms ?? false, o.wa ?? false, o.mobile ?? null, o.first ?? 'T', o.city ?? null]);
  if (o.metrics !== false) await q(`INSERT INTO customer_metrics (tenant_id, environment, customer_id, orders, revenue, first_purchase_at, last_purchase_at, computed_at) VALUES ($1,$2,$3,3,3000,current_date-500,current_date-200,now())`, [tenant, P, id]);
  return id;
}
const offer = async (p = {}, tenant = A) => { seq += 1; return one(`SELECT upsert_loyalty_offer($1,$2,NULL,$3)`, [tenant, P, { name: 'O' + seq, slug: 'o' + seq, offer_type: 'discount_fixed', offer_value: 100, status: 'active', channel: 'any', placement: 'any', ...p }]); };
const voucher = async (p = {}, tenant = A) => { seq += 1; return one(`SELECT voucher_campaign_save($1,$2,NULL,$3)`, [tenant, P, { name: 'V' + seq, code_pattern: 'V' + seq + '-', discount_type: 'fixed_amount', discount_value: 100, status: 'active', ...p }]); };
const fixed = (offerId, ids, key, ctx = {}) => q(`SELECT * FROM decide_actions($1,$2,NULL,$3,$4,$5)`, [A, P, ids, { offer_id: offerId, ...ctx }, key]);
const O = async (id) => { const r = (await q('SELECT budget_spent::float s, budget_reserved::float r, redemption_count rc, reserved_count rv FROM loyalty_offers WHERE id=$1', [id]))[0]; return r; };
const stoppedBy = async (d, offerId) => d.reason === 'no_options' ? one(`SELECT rejected->>('offer:'||$2) FROM customer_decisions WHERE id=$1`, [d.decision_id, offerId]) : d.reason;
const redeem = (code, order, cart = null, who = null) => one('SELECT voucher_redeem($1,$2,$3,$4,$5,$6)', [A, P, code, order, cart, who]);
const event = (cust, type, props, tenant = A, ago = '1 minute') => q(`INSERT INTO events (tenant_id, environment, customer_id, event_type, properties, timestamp) VALUES ($1,$2,$3,$4,$5, now() - $6::interval)`, [tenant, P, cust, type, props, ago]);
const uid = () => 'k' + (++seq);

// ---------------------------------------------------------------- points ledger
let program;
const member = async (c) => one('SELECT enroll_customer_loyalty($1,$2,$3,$4)', [A, P, c, program]);
const change = (m, action, pts, key, reason = null, ref = null) => one('SELECT loyalty_points_change($1,$2,$3,$4,$5,$6,$7,$8)', [A, P, m, action, pts, key, reason, ref]);
const balance = (m) => one('SELECT points_balance FROM loyalty_members WHERE id=$1', [m]);
async function addsUp(m, label) {
  const r = (await q(`SELECT m.points_balance b, coalesce(sum(l.points),0)::int s, coalesce(sum(l.remaining),0)::int rem FROM loyalty_members m LEFT JOIN loyalty_points_ledger l ON l.member_id=m.id WHERE m.id=$1 GROUP BY 1`, [m]))[0];
  ok(r.b === r.s && r.rem === Math.max(r.b, 0), `${label}: the balance is the sum of the history and the unspent parts match it`, r);
}
await part('points ledger', async () => {
  program = (await as(UA, `SELECT upsert_loyalty_program($1,$2,NULL,'Club','club',NULL,'Points',1,'active') id`, [A, P]))[0].id;
  await q('SELECT loyalty_program_settings_save($1,$2,$3,$4)', [A, P, program, { auto_earn: true, point_value: 1 }]);
  const c = await customer(), m = await member(c);
  await q(`UPDATE loyalty_members SET enrolled_at = now() - interval '5 days' WHERE id=$1`, [m]);
  await event(c, 'order', { order_id: 'R1', total: 1000 }); await event(c, 'order', { order_id: 'R1', total: 1000 });
  await q('SELECT loyalty_tick()'); await q('SELECT loyalty_tick()');
  ok(await balance(m) === 1000, 'an order sent twice and read twice earns once', await balance(m));
  await event(c, 'refund', { order_id: 'R1', total: 250, refund_id: 'rf-1' }); await q('SELECT loyalty_tick()'); await q('SELECT loyalty_tick()');
  ok(await balance(m) === 750, 'a refund of a quarter takes back a quarter, once', await balance(m));
  await event(c, 'refund', { order_id: 'R1', total: 250, refund_id: 'rf-1' }); await q('SELECT loyalty_tick()');
  ok(await balance(m) === 750, 'the same refund (same refund id) delivered a second time takes nothing more', await balance(m));
  await addsUp(m, 'after refunds');
  const c0 = await customer(), m0 = await member(c0);
  await q(`UPDATE loyalty_members SET enrolled_at = now() - interval '5 days' WHERE id=$1`, [m0]);
  await event(c0, 'order', { order_id: 'R0', total: 400 }); await q('SELECT loyalty_tick()');
  await event(c0, 'refund', { order_id: 'R0', total: 0 }); await q('SELECT loyalty_tick()');
  ok(await balance(m0) === 400, 'a refund of 0 takes no points back', await balance(m0));
  const m2 = await member(await customer());
  await change(m2, 'earn', 100, 'e1'); await change(m2, 'earn', 100, 'e1');
  ok(await balance(m2) === 100, 'a retried earn with the same key adds once');
  await refused(change(m2, 'earn', 200, 'e1'), 'the same key with another amount is refused');
  await refused(change(m2, 'redeem', 101, 'r-over'), 'spending more than the balance is refused', /Not enough/);
  await change(m2, 'redeem', 100, 'r-all'); await change(m2, 'redeem', 100, 'r-all');
  ok(await balance(m2) === 0, 'the whole balance can be spent once, also when retried');
  for (const [v, label] of [[0, 'zero'], [null, 'empty'], [-5, 'negative'], [2000000000, 'huge']]) await refused(change(m2, 'earn', v, 'bad' + label), `${label} points are refused`);
  await refused(change(m2, 'redeem_return', 10, 'ret1', null, 'never-redeemed'), 'points cannot be returned for an order that redeemed none');
  const m3 = await member(await customer());
  await q(`SELECT loyalty__post($1,'earn',100,'lot-old',100,NULL, now() - interval '1 day')`, [m3]); await change(m3, 'earn', 50, 'fresh'); await change(m3, 'redeem', 30, 'r30');
  await q('SELECT loyalty_tick()'); await q('SELECT loyalty_tick()');
  ok(await balance(m3) === 50, 'expiry removes only the unspent part of the old points, once', await balance(m3));
  await addsUp(m3, 'after expiry');
});

// ---------------------------------------------------------------- vouchers
await part('vouchers', async () => {
  const camp = await voucher({ code_pattern: 'BX-', valid_days: 5 }), o = await offer({ voucher_campaign_id: undefined });
  await q('UPDATE loyalty_offers SET voucher_campaign_id=$1 WHERE id=$2', [camp, o]);
  const c1 = await customer(), c2 = await customer();
  const d = (await fixed(o, [c1], uid()))[0];
  ok(!!d.voucher_code, 'a customer gets a code', d);
  let r = await redeem('  ' + d.voucher_code.toLowerCase() + '  ', 'w0', 900, c2);
  ok(r.ok === false && r.reason === 'other_customer', 'another customer cannot use it, also in lower case with spaces', r);
  r = await redeem(d.voucher_code.replace('-', '- '), 'w1', 900, c1);
  ok(r.ok === false && r.reason === 'unknown', 'a code with a space inside is not accepted', r);
  r = await redeem('  ' + d.voucher_code.toLowerCase() + ' ', ' w2 ', 900, c1);
  ok(r.ok === true && Number(r.discount) === 100, 'lower case and outer spaces are accepted', r);
  r = await redeem(d.voucher_code, 'w3', 900, c1);
  ok(r.ok === false && r.reason === 'already_used', 'a second order cannot use it', r);
  r = await redeem(d.voucher_code, 'w2', 900, c1);
  ok(r.ok === true && r.repeat === true && (await O(o)).s === 100 && (await O(o)).rc === 1, 'the same order again gives the first answer and counts once', await O(o));
  const d2 = (await fixed(o, [c2], uid()))[0];
  await q(`UPDATE coupon_codes SET expires_at = now() - interval '1 second' WHERE upper(code)=upper($1)`, [d2.voucher_code]);
  r = await redeem(d2.voucher_code, 'w4', 900, c2);
  ok(r.ok === false && r.reason === 'expired', 'an expired code is refused', r);
  const c3 = await customer(); const key = uid(); const d3 = (await fixed(o, [c3], key))[0];
  await q('SELECT decision_release($1,$2,NULL,$3)', [A, P, key]);
  r = await redeem(d3.voucher_code, 'w5', 900, c3);
  ok(r.ok === false && r.reason === 'cancelled', 'a code that was taken back is refused', r);
  await refused(redeem('   ', 'w6'), 'an empty code is refused');
  await refused(redeem(d.voucher_code, 'w7', -1), 'a negative order value is refused');
});

await part('shared code limits', async () => {
  const camp = await voucher({ code_pattern: 'SHARED5', is_generic: true, max_total_redemptions: 2 }), o = await offer();
  await q('UPDATE loyalty_offers SET voucher_campaign_id=$1 WHERE id=$2', [camp, o]);
  const ids = []; for (let i = 0; i < 6; i++) ids.push(await customer());
  const list = await fixed(o, ids, uid());
  ok(list.filter((d) => d.voucher_code).length === 2, 'a shared code with 2 uses in total is promised to at most 2 customers', list.filter((d) => d.voucher_code).length);
  const a = await redeem('shared5', 's1', 500, ids[0]), b = await redeem('SHARED5', 's2', 500, ids[0]);
  ok(a.ok === true && b.ok === false && b.reason === 'customer_limit', 'one customer uses a shared code only as often as allowed', b);
  await redeem('SHARED5', 's3', 500, ids[1]); const c = await redeem('SHARED5', 's4', 500, ids[2]);
  ok(c.ok === false && c.reason === 'used_up', 'the total limit holds', c);
});

await part('uploaded shop codes', async () => {
  const camp = await voucher({ code_source: 'uploaded' }), o = await offer();
  await q('UPDATE loyalty_offers SET voucher_campaign_id=$1 WHERE id=$2', [camp, o]);
  await q('SELECT voucher_codes_upload($1,$2,$3,$4)', [A, P, camp, ['SHOP-AAAA', 'shop-aaaa']]);
  const c1 = await customer(), c2 = await customer(); const key = uid();
  const d1 = (await fixed(o, [c1], key))[0];
  ok(d1.voucher_code?.toUpperCase() === 'SHOP-AAAA' && (await fixed(o, [c2], uid()))[0].voucher_code === null, 'the same code uploaded twice in different case is one code', d1);
  await q('SELECT decision_release($1,$2,NULL,$3)', [A, P, key]);
  const d3 = (await fixed(o, [c2], uid()))[0];
  console.log('      second customer after undo, rule:', await stoppedBy(d3, o));
  ok(d3.voucher_code?.toUpperCase() === 'SHOP-AAAA', 'a request that was undone gives the shop code back ("gives budget and code back")', [d3.action, d3.reason]);
});

await part("a voucher's own budget", async () => {
  const camp = await voucher({ budget_cap: 100 }), o = await offer();
  await q('UPDATE loyalty_offers SET voucher_campaign_id=$1 WHERE id=$2', [camp, o]);
  const ids = [await customer(), await customer(), await customer()];
  const list = await fixed(o, ids, uid());
  let good = 0, i = 0; for (const d of list.filter((x) => x.voucher_code)) good += (await redeem(d.voucher_code, 'vb' + (++i), 900, d.customer_id)).ok ? 1 : 0;
  ok(list.filter((d) => d.voucher_code).length === good, 'no customer is given a code that is then refused because the voucher budget is spent', [list.filter((d) => d.voucher_code).length, good]);
});

// ---------------------------------------------------------------- limits and budget
await part('budget over many calls', async () => {
  const o = await offer({ offer_type: 'discount_percent', offer_value: 10, budget_total: 950 });
  const ids = []; for (let i = 0; i < 30; i++) ids.push(await customer());
  const first = await fixed(o, ids.slice(0, 15), 'bk1'); await fixed(o, ids.slice(15), 'bk2');
  let r = await O(o);
  ok(r.r + r.s <= 950 && r.rv === 9, 'a budget of 950 with offers of 100 promises 9 offers over two batches', r);
  const again = await fixed(o, ids, 'bk1');
  ok((await O(o)).rv === 9 && first.every((f) => again.find((x) => x.customer_id === f.customer_id).decision_id === f.decision_id), 'the same key with more customers added keeps the first answers and the budget', await O(o));
  await fixed(o, [ids[0], ids[0], ids[0]], uid());
  ok((await O(o)).r <= 950, 'a repeated customer id in one call does not pass the budget', await O(o));
});

await part('release, void and repeats', async () => {
  const o = await offer({ max_redemptions: 1 }); const c1 = await customer(), c2 = await customer();
  const d = (await fixed(o, [c1], 'rel1'))[0];
  await q('SELECT decision_release($1,$2,$3)', [A, P, [d.decision_id]]); await q('SELECT decision_release($1,$2,$3)', [A, P, [d.decision_id]]);
  ok((await O(o)).rv === 0, 'releasing twice gives one use back, not two', await O(o));
  const rep = (await fixed(o, [c1], 'rel1'))[0];
  ok(rep.decision_id === d.decision_id && rep.status === 'released' && (await O(o)).rv === 0, 'the same key after a release returns the same decision and holds nothing', rep);
  ok((await fixed(o, [c2], uid()))[0].offer_id === o && (await fixed(o, [c1], uid()))[0].reason !== 'fixed', 'the freed use goes to one other customer only');
});

await part('replaced offers', async () => {
  const o = await offer({ offer_type: 'discount_percent', offer_value: 10, budget_total: 1000 }); const c1 = await customer(), c2 = await customer();
  await fixed(o, [c1], uid(), { cart_value: 8000 });
  const small = (await fixed(o, [c1], uid(), { cart_value: 1000 }))[0];
  await fixed(o, [c2], uid(), { cart_value: 8000 });
  await q('SELECT decision_release($1,$2,$3)', [A, P, [small.decision_id]]);
  const r = await O(o);
  ok(r.r + r.s <= 1000, 'releasing a newer offer does not put the offer over its budget', r);
});

await part('two broadcasts with the same offer', async () => {
  const o = await offer({ budget_total: 100000 }); const c = await customer();
  await fixed(o, [c], 'broadcast:one'); await fixed(o, [c], 'broadcast:two');
  ok((await O(o)).rv === 1, 'a customer in two broadcasts holds the offer once', await O(o));
  await q('SELECT decision_release($1,$2,NULL,$3)', [A, P, 'broadcast:one']);
  await q('SELECT decision_release($1,$2,NULL,$3)', [A, P, 'broadcast:two']);
  const st = (await q('SELECT request_key k, status FROM customer_decisions WHERE offer_id=$1 ORDER BY 1', [o])).map((x) => `${x.k}=${x.status}`);
  ok((await O(o)).rv === 0 && st.every((s) => s.endsWith('=void')), 'both cancelled before sending: nothing is held and neither counts in results', [st, await O(o)]);
});

await part('a code that outlives the reservation', async () => {
  const camp = await voucher({ valid_days: 30 }), o = await offer({ budget_total: 100 });
  await q('UPDATE loyalty_offers SET voucher_campaign_id=$1 WHERE id=$2', [camp, o]);
  const c1 = await customer(), c2 = await customer();
  const d1 = (await fixed(o, [c1], uid()))[0];
  // 15 days later: the policy's 14 reserve days are over, the code still has 15
  await q(`UPDATE customer_decisions SET expires_at = now() - interval '1 minute' WHERE id=$1`, [d1.decision_id]); await q('SELECT decision_expire_tick()');
  const d2 = (await fixed(o, [c2], uid()))[0];
  const a = await redeem(d1.voucher_code, 'late1', 900, c1); if (d2.voucher_code) await redeem(d2.voucher_code, 'late2', 900, c2);
  const r = await O(o);
  ok(r.s <= 100, 'a budget of 100 is never passed, also by a code used after the reservation ended', { first_code_accepted: a.ok, second_given: !!d2.voucher_code, ...r });
});

await part('real discount against the budget', async () => {
  const camp = await voucher({ discount_type: 'percentage', discount_value: 10 }), o = await offer({ offer_type: 'discount_percent', offer_value: 10, budget_total: 100 });
  await q('UPDATE loyalty_offers SET voucher_campaign_id=$1 WHERE id=$2', [camp, o]);
  const c = await customer(); const d = (await fixed(o, [c], uid()))[0];
  const r = await redeem(d.voucher_code, 'big', 5000, c); const s = await O(o);
  ok(s.s <= 100, 'a budget of 100 is never passed by an order much larger than expected', { accepted: r.ok, discount: r.discount, ...s });
});

await part('shared code used by someone who was not offered it', async () => {
  const camp = await voucher({ code_pattern: 'PUBLIC10', is_generic: true }), o = await offer({ budget_total: 100 });
  await q('UPDATE loyalty_offers SET voucher_campaign_id=$1 WHERE id=$2', [camp, o]);
  const c1 = await customer(), c2 = await customer(); await fixed(o, [c1], uid());
  const r = await redeem('PUBLIC10', 'p1', 900, c2); const s = await O(o);
  ok(s.s + s.r <= 100, 'spent plus promised never passes the budget when a shared code is used', { accepted: r.ok, ...s });
});

await part('a customer who is removed', async () => {
  const o = await offer({ max_redemptions: 1 }); const c1 = await customer(), c2 = await customer();
  await fixed(o, [c1], uid()); await q('DELETE FROM customers WHERE id=$1', [c1]); await q('SELECT decision_expire_tick()');
  const d = (await fixed(o, [c2], uid()))[0];
  ok(d.offer_id === o, 'after a customer is deleted for good, the use held for them is free again', [d.reason, await O(o)]);
});

await part('per customer limit', async () => {
  const o = await offer({ max_per_customer: 1 }); const c = await customer();
  const d = (await fixed(o, [c], uid()))[0];
  await event(c, 'order', { order_id: 'PC1', total: 900 }, A, '-0 seconds'); await q(`SELECT decision_learn_tick(50000, now() + interval '1 minute')`);
  ok(await one('SELECT status FROM customer_decisions WHERE id=$1', [d.decision_id]) === 'redeemed', 'an offer without a code counts as used by the next order');
  const again = (await fixed(o, [c], uid()))[0]; const w1 = await stoppedBy(again, o); ok(w1 === 'customer_limit', 'and the limit of one per customer then holds', w1);
  const keep = await customer(), dup = await customer();
  const dd = (await fixed(o, [dup], uid()))[0]; await q(`UPDATE customer_decisions SET status='redeemed' WHERE id=$1`, [dd.decision_id]);
  await as(UA, 'SELECT customer_merge($1,$2,$3,$4)', [A, P, keep, [dup]]);
  const kept = (await fixed(o, [keep], uid()))[0]; const w2 = await stoppedBy(kept, o); ok(w2 === 'customer_limit', 'the limit follows a merge to the kept profile', w2);
  const old = (await fixed(o, [dup], uid()))[0];
  ok(old.reason === 'customer_missing' && old.decision_id === null, 'in a batch the merged id is "customer not found"', old);
});

await part('one order, one discount', async () => {
  const camp = await voucher(), ov = await offer(), op = await offer(); const c = await customer();
  await q('UPDATE loyalty_offers SET voucher_campaign_id=$1 WHERE id=$2', [camp, ov]);
  const dp = (await fixed(op, [c], uid()))[0]; const dv = (await fixed(ov, [c], uid()))[0];
  await event(c, 'order', { order_id: 'ONE1', total: 900, coupon_code: dv.voucher_code }, A, '-0 seconds');
  await q('SELECT voucher_tick()'); await q(`SELECT decision_learn_tick(50000, now() + interval '1 minute')`);
  const s = (await q('SELECT id, status FROM customer_decisions WHERE id = ANY($1)', [[dp.decision_id, dv.decision_id]]));
  ok(s.filter((x) => x.status === 'redeemed').length === 1, 'one order with a voucher code uses one discount, not also the offer without a code', s.map((x) => (x.id === dv.decision_id ? 'voucher:' : 'no-code:') + x.status));
});

await part('a code used by someone else at the shop', async () => {
  const camp = await voucher(), o = await offer(); await q('UPDATE loyalty_offers SET voucher_campaign_id=$1 WHERE id=$2', [camp, o]);
  const owner = await customer(), other = await customer(); const d = (await fixed(o, [owner], uid()))[0];
  await event(other, 'order', { order_id: 'OTH1', total: 900, coupon_code: d.voucher_code }); await q('SELECT voucher_tick()');
  const x = (await q('SELECT converted_at, revenue, status FROM customer_decisions WHERE id=$1', [d.decision_id]))[0];
  ok(x.converted_at === null, "another customer's order does not count as an order of the customer who was offered", x);
});

await part('cancelled order', async () => {
  const camp = await voucher(), o = await offer({ budget_total: 100 }); await q('UPDATE loyalty_offers SET voucher_campaign_id=$1 WHERE id=$2', [camp, o]);
  const c = await customer(); const d = (await fixed(o, [c], uid()))[0]; const r = await redeem(d.voucher_code, 'cx', 900, c);
  await q('SELECT voucher_redemption_reverse($1,$2,$3)', [A, P, r.redemption_id]); await q('SELECT voucher_redemption_reverse($1,$2,$3)', [A, P, r.redemption_id]);
  const s = await O(o); ok(s.s === 0 && s.r === 100 && s.rc === 0, 'a cancelled order, reversed twice, returns the cost once', s);
});

// ---------------------------------------------------------------- hard rules and odd values
await part('who may be contacted', async () => {
  const o = await offer();
  const why = async (c, ctx = {}) => (await fixed(o, [c], uid(), ctx))[0].reason;
  const none = await customer({ email_ok: false });
  ok(await why(none, { channel: 'email' }) === 'no_consent', 'no permission for email: nothing');
  ok(await why(none) === 'no_channel', 'no channel asked and none reachable: nothing');
  const sms = await customer({ sms: true, mobile: '+91 98765 43210' });
  ok(await why(sms, { channel: 'rcs' }) === 'fixed' && await why(sms, { channel: 'whatsapp' }) === 'no_consent', 'RCS uses the SMS permission; WhatsApp needs its own');
  ok(await why(await customer(), { channel: 'web_push' }) === 'no_consent', 'Web Push needs an active device');
  ok(await why(await customer({ sms: true, mobile: null }), { channel: 'sms' }) === 'no_consent', 'SMS permission without a number: nothing');
  const blocked = await customer(); await q(`INSERT INTO exclusions (tenant_id, customer_id, reason) VALUES ($1,$2,'asked')`, [A, blocked]);
  ok(await why(blocked) === 'opted_out', 'blocked on all channels: nothing');
  const gone = await customer(); await q(`UPDATE customers SET deleted_at=now() WHERE id=$1`, [gone]);
  ok(await why(gone) === 'customer_missing', 'a deleted customer: nothing');
  const r = await why(none, { channel: 'email ' }).catch(() => 'refused');
  ok(['no_consent', 'refused'].includes(r), 'a channel written with a trailing space does not skip the consent check', r);
  const r2 = await why(none, { channel: 'e-mail' }).catch(() => 'refused');
  ok(['no_consent', 'no_channel', 'refused'].includes(r2), 'an unknown channel name does not skip the consent check', r2);
});

await part('offer rules', async () => {
  const c = await customer({ city: null }), p = await customer({ city: 'Pune' });
  const why = async (rules, who = p) => { const id = await offer({ eligibility_rules: rules }); return stoppedBy((await fixed(id, [who], uid()))[0], id); };
  ok(await why([{ field: 'gender', operator: 'eq', value: 'female' }]) === 'rules_unreadable', 'a rule on gender gives no offer');
  ok(await why([{ field: 'shoe_size', operator: 'eq', value: '9' }]) === 'rules_unreadable', 'a rule on an unknown field gives no offer');
  ok(await why([{ match: 'any' }, { field: 'city', operator: 'eq', value: 'pune' }, { field: 'gender', operator: 'eq', value: 'x' }]) === 'rules_unreadable', 'also when another rule of an "any" group is true');
  ok(await why([{ field: 'city', operator: 'between', value: '1' }]) === 'rules_unreadable', 'an unknown comparison gives no offer');
  ok(await why([{ field: 'loyalty_points', operator: 'gt', value: 'many' }]) !== 'fixed', 'text where a number is needed gives no offer');
  ok(await why([{ field: 'city', operator: 'neq', value: 'Delhi' }], c) === 'rules', 'an unknown city does not count as "not Delhi"');
  ok(await why([{ field: 'city', operator: 'eq', value: "'; DROP TABLE customers; --" }]) === 'rules' && await one('SELECT count(*)::int FROM customers') > 0, 'SQL-looking text in a rule is only text');
  ok(await why({ field: 'city' }) === 'rules_unreadable', 'rules in the wrong shape give no offer');
});

await part('odd values', async () => {
  const c = await customer(); const min = await offer({ min_purchase: 500 });
  const z = await stoppedBy((await fixed(min, [c], uid(), { cart_value: 0 }))[0], min), neg = await stoppedBy((await fixed(min, [c], uid(), { cart_value: -50 }))[0], min);
  ok(z === 'cart' && neg === 'cart', 'a cart of 0 or below is under the minimum', [z, neg]);
  ok((await fixed(min, [c], uid(), { cart_value: null }))[0].reason === 'fixed', 'an unknown cart keeps the offer possible');
  await refused(offer({ offer_value: -1 }), 'a negative discount is refused');
  await refused(offer({ offer_type: 'discount_percent', offer_value: 101 }), 'more than 100% is refused');
  await refused(offer({ offer_value: 'lots' }), 'text as the discount is refused');
  await refused(offer({ offer_value: 'NaN' }), '"NaN" as the discount is refused');
  await refused(offer({ offer_type: 'discount_percent', max_discount: -500 }), 'a negative maximum discount is refused');
  await refused(offer({ budget_total: -1 }), 'a negative budget is refused');
  const o = await offer(); const c2 = await customer();
  const list = await fixed(o, [c2, null], uid()).catch((e) => e.message);
  ok(Array.isArray(list) && list.some((d) => d.customer_id === c2 && d.offer_id === o), 'an empty id in a batch does not stop the other customers', list);
  const whale = await customer({ metrics: false }); await event(whale, 'order', { order_id: 'HUGE', total: 100000000000000 });
  const r = await fixed(o, [c2, whale], uid()).catch((e) => e.message);
  ok(Array.isArray(r), 'one impossible order amount does not stop the decisions of a batch', r);
  await q(`DELETE FROM events WHERE customer_id=$1`, [whale]);
});

await part('one bad order amount and the shop-code job', async () => {
  const camp = await voucher(), o = await offer(); await q('UPDATE loyalty_offers SET voucher_campaign_id=$1 WHERE id=$2', [camp, o]);
  const c = await customer(); const d = (await fixed(o, [c], uid()))[0];
  const campB = await voucher({ code_pattern: 'BBSHARED', is_generic: true }, B); const cb = await customer({ tenant: B });
  await event(cb, 'order', { order_id: 'B-HUGE', total: 100000000000000, coupon_code: 'BBSHARED' }, B, '2 minutes');
  await event(c, 'order', { order_id: 'A-OK', total: 900, coupon_code: d.voucher_code });
  const r = await q('SELECT voucher_tick()').then(() => 'ran', (e) => e.message);
  ok(r === 'ran' && await one('SELECT count(*)::int FROM voucher_redemptions WHERE order_ref=$1', ['A-OK']) === 1, "another workspace's impossible order amount does not stop this workspace's codes being read", r);
  await q(`DELETE FROM events WHERE properties->>'order_id'='B-HUGE'`);
  const plain = await offer(); const c3 = await customer(); await fixed(plain, [c3], uid()); await event(c3, 'order', { order_id: 'L-HUGE', total: 100000000000000 }, A, '-0 seconds');
  const lt = await q(`SELECT decision_learn_tick(50000, now() + interval '1 minute')`).then(() => 'ran', (e) => e.message);
  ok(lt === 'ran', 'one impossible order amount does not stop the learning job for everyone', lt); await q(`DELETE FROM events WHERE properties->>'order_id'='L-HUGE'`);
  const c2 = await customer(); const d2 = (await fixed(o, [c2], uid()))[0]; const before = (await O(o)).s;
  await event(c2, 'order', { order_id: 'NEG', total: -900, coupon_code: d2.voucher_code }); await q('SELECT voucher_tick()').catch(() => {});
  ok((await O(o)).s >= before, 'a negative order amount never lowers what was spent', [before, (await O(o)).s]);
});

await part('control group', async () => {
  const o = await offer(); const pid = await one(`SELECT decision_policy_save($1,$2,NULL,$3)`, [A, P, { name: 'Ctl', status: 'active', offer_ids: [o], settings: { exploration_rate: 0, margin_pct: 90, typical_order_value: 1000, holdout_percent: 10 } }]);
  const ids = []; for (let i = 0; i < 200; i++) ids.push(await customer());
  const run = async () => (await q(`SELECT * FROM decide_actions($1,$2,'ctl',$3,'{}',$4)`, [A, P, ids, uid()]));
  const bucket = async (pct) => (await q(`SELECT c.id FROM unnest($1::uuid[]) c(id), offer_decision_policies p WHERE p.id=$2 AND (('x'||substr(md5(p.holdout_salt||':'||c.id::text),1,8))::bit(32)::bigint % 10000) < $3`, [ids, pid, pct * 100])).map((x) => x.id);
  const a = await run(); const c10 = a.filter((d) => d.is_control).map((d) => d.customer_id);
  ok(c10.length > 0 && c10.every((i) => a.find((d) => d.customer_id === i).offer_id === null), 'the control group gets no offer', c10.length);
  const in10 = new Set(await bucket(10)); ok(c10.every((i) => in10.has(i)), 'control customers come from the md5 number of the specification');
  await q('SELECT decision_policy_save($1,$2,$3,$4)', [A, P, pid, { settings: { holdout_percent: 40 } }]);
  const b = new Set((await run()).filter((d) => d.is_control).map((d) => d.customer_id)); const b10 = await bucket(10);
  ok(b10.every((i) => b.has(i)), 'raising the percentage keeps everyone who was in', [b10.length, b.size]);
});

// ---------------------------------------------------------------- results
await part('results with little data', async () => {
  const res = async (u = UA, pol = null) => (await as(u, 'SELECT decision_results($1,$2,$3) r', [u === UB ? B : A, P, pol]))[0].r;
  const claim = (r) => ['difference', 'verdict', 'given_rate', 'money'].filter((k) => k in r.effect);
  let r = await res(UB); ok(r.effect.enough === false && claim(r).length === 0 && r.decisions === 0, 'no data: no effect is claimed', r.effect);
  const o = await offer(); const pid = await one(`SELECT decision_policy_save($1,$2,NULL,$3)`, [A, P, { name: 'Res', status: 'active', goal: 'revenue', offer_ids: [o], settings: { holdout_percent: 50 } }]);
  await q(`UPDATE offer_decision_policies SET holdout_since = now() - interval '60 days' WHERE id=$1`, [pid]);
  const add = async (n, control, orders) => { for (let i = 0; i < n; i++) { const c = await customer({ metrics: false }); await q(`INSERT INTO customer_decisions (tenant_id, environment, policy_id, customer_id, request_key, dedupe_key, decided_at, action, arm, intended_arm, kind, is_control, probability, reason, level, stage, status, outcome, revenue)
      VALUES ($1,$2,$3,$4,'res',$5, now() - interval '20 days', $6, $7, $8, 'discount', $9, 1, 'best', 'rules', 'active', 'done', $10, $11)`, [A, P, pid, c, 'res:' + c, control ? 'none' : 'offer', control ? 'none' : 'offer:' + o, 'offer:' + o, control, i < orders, i < orders ? 500 : null]); } };
  await add(5, false, 5); await add(5, true, 0); r = await res(UA, pid);
  ok(r.effect.enough === false && claim(r).length === 0, '5 against 5: no effect is claimed', r.effect);
  await add(94, false, 45); await add(94, true, 10); r = await res(UA, pid);
  ok(r.effect.enough === false && claim(r).length === 0, '99 against 99: still "not enough data"', r.effect);
  await add(1, false, 0); await add(1, true, 0); r = await res(UA, pid);
  ok(r.effect.enough === true && r.effect.given_people === 100 && r.effect.control_people === 100 && r.effect.difference === 0.4, '100 against 100: the difference is 50% minus 10%', r.effect);
});

// ---------------------------------------------------------------- messages
await part('texts with braces and SQL', async () => {
  const c = await customer({ first: '{{voucher_code}}' });
  const nasty = "{{first_name}} '; DROP TABLE customers; -- \\1 {{voucher_code}}";
  const vars = await one(`SELECT web_push_offer__vars($1,$2,'10% off',10,'REALCODE',NULL,$3,'Asia/Kolkata')`, [{ title: '{{offer_name}}', body: 'Hi {{first_name|there}}' }, nasty, '{{voucher_code}}']);
  const out = await one(`SELECT push_render_content($1,$2,'Asia/Kolkata','N')`, [{ title: '{{offer_name}}', body: 'Hi {{first_name|there}}' }, vars]);
  ok(out.title === nasty && out.body === 'Hi {{voucher_code}}', 'braces and SQL inside a name are shown as typed, never filled in again', out);
  const out2 = await one(`SELECT push_render_content($1,$2,'Asia/Kolkata','N')`, [{ title: '{{OFFER_TEXT}}' }, await one(`SELECT web_push_offer__vars($1,'n','10% off',10,NULL,NULL,NULL,'UTC')`, [{ title: '{{OFFER_TEXT}}' }])]);
  ok(out2.title === '10% off', 'a token written in capitals is filled, not left empty', out2);
  ok(await one(`SELECT web_push_offer__vars($1,'n','t',1,NULL,NULL,NULL,'UTC')`, [{ title: 'Code {{voucher_code}}' }]) === null, 'no code: the message is not sent with an empty code');
  const id = await offer({ name: "Robert'); DROP TABLE loyalty_offers;--", slug: 'bobby' });
  ok((await fixed(id, [c], uid()))[0].offer_name === "Robert'); DROP TABLE loyalty_offers;--", 'an SQL-looking offer name is stored and returned unchanged');
});

// ---------------------------------------------------------------- workspaces, roles
await part('workspaces and roles', async () => {
  const camp = await voucher({ code_source: 'uploaded' }); await q('SELECT voucher_codes_upload($1,$2,$3,$4)', [A, P, camp, ['ASEC-0001', 'ASEC-0002']]);
  const o = await offer(); await q('UPDATE loyalty_offers SET voucher_campaign_id=$1 WHERE id=$2', [camp, o]);
  const c = await customer(); const d = (await fixed(o, [c], 'secret-key'))[0]; const m = await member(await customer()); await change(m, 'earn', 500, uid());
  const red = await redeem(d.voucher_code, 'sec1', 900, c);
  const pol = await one(`SELECT decision_policy_save($1,$2,NULL,$3)`, [A, P, { name: 'Secret', status: 'active', goal: 'revenue', offer_ids: [o] }]);
  const tier = await one('SELECT id FROM loyalty_tiers WHERE program_id=$1 LIMIT 1', [program]).catch(() => null);
  const snap = async () => JSON.stringify(await q(`SELECT (SELECT json_agg(x ORDER BY x.id) FROM loyalty_offers x WHERE tenant_id='${A}') o, (SELECT json_agg(x ORDER BY x.id) FROM loyalty_members x WHERE tenant_id='${A}') m,
    (SELECT json_agg(x ORDER BY x.id) FROM coupon_campaigns x WHERE tenant_id='${A}') k, (SELECT json_agg(x ORDER BY x.id) FROM coupon_codes x WHERE tenant_id='${A}') cc, (SELECT json_agg(x ORDER BY x.id) FROM customer_decisions x WHERE tenant_id='${A}') d,
    (SELECT json_agg(x ORDER BY x.id) FROM loyalty_programs x WHERE tenant_id='${A}') p, (SELECT json_agg(x ORDER BY x.id) FROM loyalty_tiers x WHERE tenant_id='${A}') t, (SELECT json_agg(x ORDER BY x.id) FROM offer_decision_policies x WHERE tenant_id='${A}') po, (SELECT json_agg(x ORDER BY x.id) FROM voucher_redemptions x WHERE tenant_id='${A}') r`));
  const push = { title: 'Hi' }; const storeId = (await as(UA, `SELECT voucher_store_save($1,$2,NULL,'Secret store') r`, [A, P]))[0].r.id;
  // every function open to signed-in people: [sql, parameters] with workspace A's ids; T = the workspace parameter
  const calls = (T) => ({
    decide_action: ['SELECT decide_action($1,$2,NULL,$3,$4,$5)', [T, P, c, { offer_id: o }, uid()]],
    decide_actions: ['SELECT * FROM decide_actions($1,$2,NULL,$3,$4,$5)', [T, P, [c], { offer_id: o }, uid()]],
    decision_confirm: ['SELECT decision_confirm($1,$2,$3,$4) n', [T, P, [d.decision_id], 'secret-key']],
    decision_policies_list: ['SELECT decision_policies_list($1,$2) r', [T, P]],
    decision_policy_delete: ['SELECT decision_policy_delete($1,$2,$3)', [T, P, pol]],
    decision_policy_save: ['SELECT decision_policy_save($1,$2,$3,$4)', [T, P, pol, { name: 'taken' }]],
    decision_release: ['SELECT decision_release($1,$2,$3,$4) n', [T, P, [d.decision_id], 'secret-key']],
    decision_results: ['SELECT decision_results($1,$2,$3) r', [T, P, pol]],
    decision_track: ['SELECT decision_track($1,$2,$3,$4) n', [T, P, d.decision_id, 'clicked']],
    decisions_list: ['SELECT decisions_list($1,$2,$3,$4) r', [T, P, c, pol]],
    enroll_customer_loyalty: ['SELECT enroll_customer_loyalty($1,$2,$3,$4)', [T, P, c, program]],
    list_loyalty_offers: ['SELECT * FROM list_loyalty_offers($1,$2)', [T, P]],
    list_loyalty_programs: ['SELECT * FROM list_loyalty_programs($1,$2)', [T, P]],
    list_offer_decision_policies: ['SELECT * FROM list_offer_decision_policies($1,$2)', [T, P]],
    loyalty_enroll: ['SELECT loyalty_enroll($1,$2,$3,$4) n', [T, P, program, [c]]],
    loyalty_member_set_status: ['SELECT loyalty_member_set_status($1,$2,$3,$4)', [T, P, m, 'suspended']],
    loyalty_members_list: ['SELECT loyalty_members_list($1,$2,$3) r', [T, P, program]],
    loyalty_overview: ['SELECT loyalty_overview($1,$2) r', [T, P]],
    loyalty_points_change: ['SELECT loyalty_points_change($1,$2,$3,$4,$5,$6)', [T, P, m, 'redeem', 1, uid()]],
    loyalty_program_settings_save: ['SELECT loyalty_program_settings_save($1,$2,$3,$4)', [T, P, program, { point_value: 9 }]],
    loyalty_tiers_save: ['SELECT loyalty_tiers_save($1,$2,$3,$4)', [T, P, program, [{ id: tier, name: 'Z', min_points: 0 }]]],
    upsert_loyalty_offer: ['SELECT upsert_loyalty_offer($1,$2,$3,$4)', [T, P, o, { name: 'taken' }]],
    upsert_loyalty_program: ['SELECT upsert_loyalty_program($1,$2,$3,$4,$5,NULL,$6,1,$7)', [T, P, program, 'taken', 'taken', 'Pts', 'paused']],
    voucher_campaign_delete: ['SELECT voucher_campaign_delete($1,$2,$3)', [T, P, camp]],
    voucher_campaign_save: ['SELECT voucher_campaign_save($1,$2,$3,$4)', [T, P, camp, { name: 'taken' }]],
    voucher_campaigns_list: ['SELECT voucher_campaigns_list($1,$2) r', [T, P]],
    voucher_codes_list: ['SELECT voucher_codes_list($1,$2,$3) r', [T, P, camp]],
    voucher_codes_upload: ['SELECT voucher_codes_upload($1,$2,$3,$4)', [T, P, camp, ['EVIL-0001']]],
    voucher_codes_add: ['SELECT voucher_codes_add($1,$2,$3,$4,1,true)', [T, P, camp, ['EVIL-0002']]],
    voucher_mark_used: ['SELECT voucher_mark_used($1,$2,$3,$4) r', [T, P, 'ASEC-0001', 'evil']],
    voucher_onsite_set: ['SELECT voucher_onsite_set($1,$2,$3,true)', [T, P, camp]],
    voucher_store_save: ["SELECT voucher_store_save($1,$2,NULL,'evil')", [T, P]],
    voucher_store_link: ['SELECT voucher_store_link($1,$2,$3) r', [T, P, storeId]],
    voucher_codes_mark_given: ['SELECT voucher_codes_mark_given($1,$2,$3) r', [T, P, camp]],
    voucher_stores_list: ['SELECT voucher_stores_list($1,$2) r', [T, P]],
    voucher_redeem: ['SELECT voucher_redeem($1,$2,$3,$4,$5,$6) r', [T, P, 'ASEC-0002', 'evil', 1, c]],
    voucher_redemption_reverse: ['SELECT voucher_redemption_reverse($1,$2,$3)', [T, P, red.redemption_id]],
    web_push_offer_broadcast_send: ['SELECT web_push_offer_broadcast_send($1,$2,$3,$4,$5,$6,$7)', [T, P, '00000000-0000-0000-0000-00000000abcd', 'x', push, {}, { mode: 'fixed', offer_id: o }]],
    web_push_offer_preview: ['SELECT web_push_offer_preview($1,$2,$3,$4) r', [T, P, push, { mode: 'fixed', offer_id: o }]],
  });
  const open = (await q(`SELECT DISTINCT proname n FROM pg_proc WHERE pronamespace='public'::regnamespace AND has_function_privilege('authenticated', oid, 'execute') AND prorettype <> 'trigger'::regtype AND proname !~ '^identity_' AND proname ~ '(loyalty|voucher|decision|decide|offer)'`)).map((x) => x.n);
  const missing = open.filter((n) => !(n in calls(A)));
  ok(missing.length === 0, `every function open to signed-in people is tried (${open.length})`, missing);
  let before = await snap(); const through = [];
  for (const [n, [sql, p]] of Object.entries(calls(A))) { try { await as(UB, sql, p); through.push(n); } catch { /* refused */ } }
  ok(through.length === 0 && await snap() === before, "another workspace's admin naming workspace A is refused by every function", through);
  const leaks = [], secrets = [c, o, camp, m, d.decision_id, pol, 'ASEC-000', d.voucher_code];
  for (const [n, [sql, p]] of Object.entries(calls(B))) {
    try { const rows = await as(UB, sql, p); const text = JSON.stringify(rows); const own = JSON.stringify(p); if (secrets.some((s) => text.includes(s) && !own.includes(s))) leaks.push(n); } catch { /* refused */ }
  }
  ok(leaks.length === 0, "own workspace plus A's object ids reveals nothing of A", leaks);
  ok(await snap() === before, "and changes nothing of A");
  const reads = ['decision_policies_list', 'decision_results', 'decisions_list', 'list_loyalty_offers', 'list_loyalty_programs', 'list_offer_decision_policies', 'loyalty_members_list', 'loyalty_overview', 'voucher_campaigns_list', 'voucher_codes_list', 'voucher_stores_list', 'web_push_offer_preview'];
  const wrote = []; before = await snap();
  for (const [n, [sql, p]] of Object.entries(calls(A))) if (!reads.includes(n)) { try { await as(UV, sql, p); wrote.push(n); } catch { /* refused */ } }
  ok(wrote.length === 0 && await snap() === before, 'a viewer can change nothing through any function', wrote);
  const anon = (await q(`SELECT proname n FROM pg_proc WHERE pronamespace='public'::regnamespace AND has_function_privilege('anon', oid, 'execute') AND prorettype <> 'trigger'::regtype AND proname ~ '(loyalty|voucher|decision|decide|offer)'`)).map((x) => x.n);
  ok(anon.length === 0, 'a visitor who is not signed in can call none of them', anon);
  const tables = ['loyalty_programs', 'loyalty_tiers', 'loyalty_members', 'loyalty_points_ledger', 'loyalty_offers', 'coupon_campaigns', 'coupon_codes', 'voucher_redemptions', 'customer_decisions', 'decision_stats', 'decision_models', 'offer_decision_policies', 'offer_policy_links', 'offer_decision_log'];
  const seen = [], anonSeen = [];
  for (const tb of tables) {
    const col = tb === 'offer_policy_links' ? `policy_id='${pol}'` : `tenant_id='${A}'`;
    try { if ((await as(UB, `SELECT 1 FROM ${tb} WHERE ${col} LIMIT 1`)).length) seen.push(tb); } catch { /* no access */ }
    await db.exec('SET ROLE anon'); try { if ((await q(`SELECT 1 FROM ${tb} LIMIT 1`)).length) anonSeen.push(tb); } catch { /* no access */ } finally { await db.exec('RESET ROLE'); }
  }
  ok(seen.length === 0, "another workspace reads no row of A's tables directly", seen);
  ok(anonSeen.length === 0, 'a visitor reads no row at all', anonSeen);
  before = await snap(); const direct = [];
  for (const u of [UA, UV, UB]) for (const tb of tables) for (const sql of [`INSERT INTO ${tb} DEFAULT VALUES`, ...(tb === 'loyalty_offers' ? [`UPDATE ${tb} SET budget_spent=0`] : [`UPDATE ${tb} SET ${tb === 'offer_policy_links' ? 'offer_id=offer_id' : 'tenant_id=tenant_id'}`, `DELETE FROM ${tb}`])]) {
    try { await as(u, sql); direct.push(`${u === UA ? 'admin' : u === UV ? 'viewer' : 'other'}: ${sql}`); } catch { /* refused */ }
  }
  ok(direct.length === 0, 'no signed-in person writes the tables directly (offers: status and delete only)', direct);
  await as(UV, `UPDATE loyalty_offers SET status='paused'`).catch(() => {}); await as(UV, `DELETE FROM loyalty_offers`).catch(() => {}); await as(UB, `DELETE FROM loyalty_offers WHERE tenant_id='${A}'`).catch(() => {});
  ok(await snap() === before, 'a viewer or another workspace cannot pause or delete an offer');
  await q(`INSERT INTO decision_guardrails (tenant_id, environment) VALUES ('${A}','${P}')`).catch(() => {});
  const cols = (await q(`SELECT column_name c, data_type t FROM information_schema.columns WHERE table_name='decision_guardrails' AND is_nullable='NO' AND column_default IS NULL`));
  const val = (x) => x.c === 'tenant_id' ? A : x.c === 'environment' ? P : /int|numeric/.test(x.t) ? 1 : x.t === 'jsonb' ? '{}' : x.t === 'boolean' ? true : x.c === 'type' ? 'frequency_cap' : 'x';
  let why = '';
  const written = await as(UV, `INSERT INTO decision_guardrails (${cols.map((x) => x.c)}) VALUES (${cols.map((_, k) => '$' + (k + 1))}) RETURNING 1`, cols.map(val)).then((r) => r.length, (e) => { why = e.message; return 0; });
  ok(written === 0, 'a viewer cannot write a guardrail table of the older engines', written || why);
  console.log('      insert result:', written, why);
});

t.done('207');
