// Points ledger, tiers, refunds, expiry, permissions, merging (sql/200). Run: node supabase/tests/sql/200_loyalty_ledger.test.mjs
import { setup, reporter, A, B, UA, UV, UB } from './_loyalty_harness.mjs';
const t = reporter();
const { db, as, q, one } = await setup({ upTo: 200 });
const c = (n) => `c0000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const P = 'd1d1d1d1-0000-0000-0000-0000000000d1', PB = 'd2d2d2d2-0000-0000-0000-0000000000d2';
await db.exec(`INSERT INTO customers (id, tenant_id, environment, email, first_name) SELECT ('c0000000-0000-0000-0000-' || lpad(i::text, 12, '0'))::uuid, '${A}', 'production', 'c' || i || '@x.test', 'Name' || i FROM generate_series(1, 20) i;
  INSERT INTO customers (id, tenant_id, environment, email) VALUES ('${c(99)}', '${B}', 'production', 'b@x.test');
  INSERT INTO loyalty_programs (id, tenant_id, environment, name, slug, status, earn_rate) VALUES ('${P}','${A}','production','Club','club','active',0.1), ('${PB}','${B}','production','B','b','active',1);
  INSERT INTO audience_semantic_roles (tenant_id, environment, role, event_type, amount_property, confirmed) VALUES
    ('${A}','production','purchase','purchase','revenue',true), ('${A}','production','refund','refund','refund_amount',true);`);
const rpc = (u, fn, ...a) => as(u, `SELECT ${fn}(${a.map((_, i) => `$${i + 1}`).join(',')}) AS r`, a).then((x) => x[0].r);
const change = (m, action, pts, key, reason = null, ref = null, u = UA) => rpc(u, 'loyalty_points_change', A, 'production', m, action, pts, key, reason, ref);
const member = async (n) => (await q('SELECT m.*, t.slug AS tier FROM loyalty_members m LEFT JOIN loyalty_tiers t ON t.id = m.tier_id WHERE customer_id = $1', [c(n)]))[0];
// what must always hold, for every member
const adds = async () => one(`SELECT count(*)::int FROM loyalty_members m CROSS JOIN LATERAL (SELECT coalesce(sum(points),0) p, coalesce(sum(qualifying),0) l, coalesce(sum(remaining),0) r
  FROM loyalty_points_ledger WHERE member_id = m.id) s WHERE s.p <> m.points_balance OR s.l <> m.lifetime_points OR s.r <> greatest(m.points_balance, 0)`);

// tiers and settings
await rpc(UA, 'loyalty_tiers_save', A, 'production', P, JSON.stringify([{ name: 'Gold', min_points: 500, points_multiplier: 2 }, { name: 'Bronze', min_points: 0 }, { name: 'Silver', min_points: 100, points_multiplier: 1.5 }]));
t.ok((await q(`SELECT string_agg(slug, ',' ORDER BY min_points) s FROM loyalty_tiers WHERE program_id = '${P}'`))[0].s === 'bronze,silver,gold', 'tiers are saved in order');
await t.refused(rpc(UA, 'loyalty_tiers_save', A, 'production', P, JSON.stringify([{ name: 'X', min_points: 5 }])), 'first tier must start at 0', /starts at 0/);
await rpc(UA, 'loyalty_program_settings_save', A, 'production', P, JSON.stringify({ auto_earn: true, points_expiry_days: 365, point_value: 0.5 }));

// permissions and isolation
await t.refused(rpc(UA, 'enroll_customer_loyalty', A, 'production', c(99), P), 'a customer of another workspace cannot be enrolled', /not found in this workspace/);
await t.refused(rpc(UA, 'enroll_customer_loyalty', A, 'production', c(1), PB), "another workspace's program cannot be used");
await t.refused(rpc(UV, 'enroll_customer_loyalty', A, 'production', c(1), P), 'a viewer cannot enrol', /permission/);
await t.refused(rpc(UB, 'enroll_customer_loyalty', A, 'production', c(1), P), 'someone from another workspace cannot enrol', /permission/);
await t.refused(rpc(null, 'loyalty_overview', A, 'production'), 'not signed in: refused');
await rpc(UA, 'loyalty_enroll', A, 'production', P, [1, 2, 3, 4, 5, 6, 7, 8].map(c), 'all');
const m1 = await member(1);
t.ok(m1.tier === 'bronze' && await one(`SELECT member_count FROM loyalty_programs WHERE id = '${P}'`) === 8, 'enrolled in the first tier; member count right');
await t.refused(as(UA, `UPDATE loyalty_members SET points_balance = 5 WHERE tenant_id = '${A}'`), 'nobody edits a balance directly, not even an admin', /permission denied/);
await t.refused(as(UA, `INSERT INTO loyalty_points_ledger (tenant_id) VALUES ('${A}')`), 'nobody writes the ledger directly', /permission denied/);
await t.refused(change(m1.id, 'bonus', 10, 'k0', null, null, UV), 'a viewer cannot give points', /permission/);
await t.refused(rpc(UV, 'upsert_loyalty_offer', A, 'production', null, '{"name":"x","slug":"x"}'), 'a viewer cannot save an offer', /permission/);
const off = await rpc(UA, 'upsert_loyalty_offer', A, 'production', null, JSON.stringify({ name: ' Ten ', slug: 'TEN', offer_value: 10, status: 'active', audience_id: c(5), budget_total: 100, budget_spent: 99, tags: ['a'] }));
const o = (await q('SELECT * FROM loyalty_offers WHERE id = $1', [off]))[0];
t.ok(o.name === 'Ten' && o.audience_id === c(5) && Number(o.budget_spent) === 0 && o.published_at && o.tags[0] === 'a', 'an offer keeps its audience limit; counters cannot be set', o);
await rpc(UA, 'upsert_loyalty_offer', A, 'production', off, JSON.stringify({ name: 'Ten', slug: 'ten', budget_total: null, audience_id: null }));
t.ok((await q('SELECT budget_total, audience_id, offer_value FROM loyalty_offers WHERE id = $1', [off])).every((x) => x.budget_total === null && x.audience_id === null && Number(x.offer_value) === 10), 'editing can clear optional fields and keeps the rest');
await t.refused(rpc(UB, 'upsert_loyalty_offer', B, 'production', off, '{"name":"stolen"}'), "another workspace's offer cannot be edited", /not found/);
t.ok((await as(UV, `UPDATE loyalty_offers SET status = 'paused' RETURNING id`)).length === 0 && (await as(UV, 'DELETE FROM loyalty_offers RETURNING id')).length === 0, 'a viewer cannot pause or delete offers');
await t.refused(as(UA, 'UPDATE loyalty_offers SET budget_spent = 0'), 'budget counters cannot be edited', /permission denied/);
t.ok((await as(UA, `UPDATE loyalty_offers SET status = 'paused' WHERE id = '${off}' RETURNING id`)).length === 1, 'an admin can pause one');

// give, redeem, repeat
let r = await change(m1.id, 'bonus', 100, 'k1', 'Welcome');
t.ok(r.balance === 100 && r.lifetime === 0, 'a bonus adds points but does not count for the tier', r);
r = await change(m1.id, 'bonus', 100, 'k1', 'Welcome');
t.ok(r.balance === 100, 'the same request again changes nothing', r);
await t.refused(change(m1.id, 'bonus', 50, 'k1'), 'the same key for another amount is refused', /already used/);
await t.refused(change(m1.id, 'redeem', 101, 'k2'), 'cannot redeem more than the balance', /Not enough points: 100/);
r = await change(m1.id, 'redeem', 60, 'k3', null, 'O-1');
await t.refused(change(m1.id, 'redeem_return', 61, 'k4', null, 'O-1'), 'cannot return more than was redeemed');
r = await change(m1.id, 'redeem_return', 60, 'k5', null, 'O-1');
r = await change(m1.id, 'redeem_return', 60, 'k5', null, 'O-1');
t.ok(r.balance === 100, 'a cancelled redemption gives the points back, once', r);
await t.refused(change(m1.id, 'adjust', -10, 'k6'), 'a correction needs a reason', /why/);
r = await change(m1.id, 'adjust', -30, 'k6', 'Counted twice');
t.ok(r.balance === 70 && await adds() === 0, 'balance = sum of the history', r);

// purchases
const buy = (n, amt, order, type = 'purchase', days = 0) => db.query(`INSERT INTO events (tenant_id, environment, event_type, customer_id, source, properties, timestamp) VALUES ($1,'production',$2,$3,'api',$4, now() - make_interval(days => $5))`,
  [A, type, c(n), JSON.stringify(type === 'refund' ? { order_id: order, ...(amt ? { refund_amount: amt } : {}) } : { order_id: order, revenue: amt }), days]);
await db.exec(`UPDATE loyalty_members SET enrolled_at = now() - interval '10 days'`);
await buy(2, 1500, 'A1'); await buy(2, 1500, 'A1'); await buy(3, '9999', 'OLD', 'purchase', 20); await buy(15, 500, 'NM');
const tick = () => one('SELECT loyalty_tick()');
await tick(); let m2 = await member(2);
t.ok(m2.points_balance === 150 && m2.tier === 'silver', 'an order earns points once, even if sent twice; tier goes up', m2);
t.ok((await member(3)).points_balance === 0, 'orders from before joining do not earn');
await buy(2, 1000, 'A2'); await tick(); await tick(); m2 = await member(2);
t.ok(m2.points_balance === 300, 'a silver member earns 1.5 times; running the job again changes nothing', m2.points_balance);
await buy(2, 500, 'A1', 'refund'); await tick();
t.ok((await member(2)).points_balance === 250, 'refund of a third of the order takes a third of its points back');
await buy(2, 5000, 'A1', 'refund'); await buy(2, null, 'A1', 'refund'); await tick(); m2 = await member(2);
t.ok(m2.points_balance === 150 && m2.lifetime_points === 150, 'refunds never take back more than the order earned', m2);
await change(m2.id, 'redeem', 150, 'k7'); await buy(2, null, 'A2', 'refund'); await tick(); m2 = await member(2);
t.ok(m2.points_balance === -150 && m2.tier === 'bronze' && await adds() === 0, 'refund after spending: balance below zero, tier goes down', m2);
await t.refused(change(m2.id, 'redeem', 1, 'k8'), 'nothing to redeem while below zero');
await change(m2.id, 'bonus', 200, 'k9');
t.ok((await member(2)).points_balance === 50 && await adds() === 0, 'new points pay the debt first');

// expiry: oldest first
const m4 = await member(4);
await change(m4.id, 'bonus', 100, 'e1'); await change(m4.id, 'bonus', 100, 'e2');
await db.exec(`ALTER TABLE loyalty_points_ledger DISABLE TRIGGER USER;
  UPDATE loyalty_points_ledger SET expires_at = now() + interval '5 days' WHERE idempotency_key = 'hand:e1'; UPDATE loyalty_points_ledger SET expires_at = now() + interval '50 days' WHERE idempotency_key = 'hand:e2';
  ALTER TABLE loyalty_points_ledger ENABLE TRIGGER USER;`);
await change(m4.id, 'redeem', 70, 'e3');
let list = await rpc(UA, 'loyalty_members_list', A, 'production', P, 'name4');
t.ok(list.total === 1 && list.rows[0].expiring_30d === 30, 'redeeming uses the points that expire first', list.rows[0]);
await db.exec(`ALTER TABLE loyalty_points_ledger DISABLE TRIGGER USER; UPDATE loyalty_points_ledger SET expires_at = now() - interval '1 day' WHERE idempotency_key = 'hand:e1'; ALTER TABLE loyalty_points_ledger ENABLE TRIGGER USER;`);
await tick(); await tick();
t.ok((await member(4)).points_balance === 100 && await adds() === 0, 'only the unspent part expires, once');
await t.refused(db.query('UPDATE loyalty_points_ledger SET points = 5'), 'history cannot be rewritten', /cannot be changed/);

// tier period
const m5 = await member(5);
await change(m5.id, 'earn', 600, 'w1');
t.ok((await member(5)).tier === 'gold', 'gold after 600 points');
await rpc(UA, 'loyalty_program_settings_save', A, 'production', P, JSON.stringify({ auto_earn: true, points_expiry_days: 365, point_value: 0.5, tier_window_days: 90 }));
await db.exec(`ALTER TABLE loyalty_points_ledger DISABLE TRIGGER USER; UPDATE loyalty_points_ledger SET created_at = now() - interval '91 days' WHERE idempotency_key = 'hand:w1'; ALTER TABLE loyalty_points_ledger ENABLE TRIGGER USER;`);
await tick(); const f = await member(5);
t.ok(f.tier === 'bronze' && f.points_balance === 600, 'with a qualifying period the tier drops, the points stay', f);
await rpc(UA, 'loyalty_program_settings_save', A, 'production', P, JSON.stringify({ auto_earn: true, points_expiry_days: 365, point_value: 0.5 }));

// merge
const m6 = await member(6), m7 = await member(7);
await change(m6.id, 'earn', 80, 'm1'); await change(m7.id, 'earn', 60, 'm2'); await change(m7.id, 'redeem', 20, 'm3');
await rpc(UA, 'customer_merge', A, 'production', c(6), [c(7)]);
const mm = await member(6);
t.ok(mm.points_balance === 120 && mm.lifetime_points === 140 && mm.tier === 'silver' && await adds() === 0, 'merging adds the points and works the tier out again', mm);
t.ok(await one('SELECT loyalty_points_balance FROM customers WHERE id = $1', [c(6)]) === 120 && await one(`SELECT member_count FROM loyalty_programs WHERE id = '${P}'`) === 7, 'profile and member count follow');
await rpc(UA, 'loyalty_member_set_status', A, 'production', (await member(8)).id, 'suspended');
await rpc(UA, 'customer_merge', A, 'production', c(2), [c(8)]);
t.ok((await member(2)).status === 'suspended', 'suspended wins in a merge');
await t.refused(change((await member(2)).id, 'bonus', 5, 'z1'), 'a suspended member gets no points', /not active/);
await rpc(UA, 'customer_merge', A, 'production', c(20), [c(4)]);
t.ok((await member(20)).points_balance === 100 && await adds() === 0, 'only one was a member: the membership moves');
await db.query('DELETE FROM customers WHERE id = $1', [c(5)]);
t.ok(await one(`SELECT count(*)::int FROM loyalty_points_ledger WHERE member_id = '${m5.id}'`) === 0, 'deleting a customer deletes the history');

// isolation
t.ok((await as(UB, 'SELECT * FROM loyalty_points_ledger')).length === 0 && (await as(UV, 'SELECT * FROM loyalty_points_ledger')).length === 0, 'history is hidden from other workspaces and from people without the permission');
await t.refused(rpc(UB, 'loyalty_members_list', A, 'production', P), "another workspace's members cannot be listed", /permission/);
list = await rpc(UA, 'loyalty_overview', A, 'production');
t.ok(list.members === 4 && list.points_open > 0, 'overview', list);

// 300 repeated and mixed changes still add up
const many = [];
for (let i = 0; i < 300; i += 1) many.push(change(m1.id, i % 3 === 0 ? 'redeem' : 'bonus', 1 + (i % 7), `s${i % 200}`).catch(() => null));
await Promise.all(many);
t.ok(await adds() === 0, '300 mixed changes with repeats: every balance equals its history');
t.done('200');
