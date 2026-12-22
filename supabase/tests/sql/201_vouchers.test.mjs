// Voucher codes: one code, one customer, one use (sql/201). Run: node supabase/tests/sql/201_vouchers.test.mjs
import { setup, reporter, A, B, UA, UV, UB } from './_loyalty_harness.mjs';
const t = reporter();
const { db, as, q, one } = await setup({ upTo: 201 });
const c = (n) => `c0000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
await db.exec(`INSERT INTO customers (id, tenant_id, environment, email) SELECT ('c0000000-0000-0000-0000-' || lpad(i::text, 12, '0'))::uuid, '${A}', 'production', 'c' || i || '@x.test' FROM generate_series(1, 3000) i;
  INSERT INTO customers (id, tenant_id, environment, email) VALUES ('${c(9999)}', '${B}', 'production', 'b@x.test');
  INSERT INTO audience_semantic_roles (tenant_id, environment, role, event_type, amount_property, confirmed) VALUES ('${A}','production','purchase','purchase','revenue',true), ('${A}','production','refund','refund','refund_amount',true);`);
const rpc = (u, fn, ...a) => as(u, `SELECT ${fn}(${a.map((_, i) => `$${i + 1}`).join(',')}) AS r`, a).then((x) => x[0].r);
const save = (p, id = null, u = UA) => rpc(u, 'voucher_campaign_save', A, 'production', id, JSON.stringify(p));
const issue = (camp, who, key, tenant = A) => q(`SELECT * FROM voucher__issue($1,'production',$2,$3::uuid[],$4)`, [tenant, camp, who.map(c), key]);
const redeem = (code, order, cart = 1000, cust = null, u = UA) => rpc(u, 'voucher_redeem', A, 'production', code, order, cart, cust);

const k = await save({ name: 'Welcome', code_pattern: 'welcome', discount_type: 'percentage', discount_value: 10, max_discount_cap: 80, min_cart_value: 500, valid_days: 7 });
let r = await issue(k, [1, 2, 3], 'camp-1');
t.ok(new Set(r.map((x) => x.code)).size === 3 && r.every((x) => /^WELCOME-[A-Z2-9]{8}$/.test(x.code) && x.expires_at), 'each customer gets their own code, with an end date', r[0]);
let r2 = await issue(k, [1, 2, 3], 'camp-1');
t.ok(r2.every((x) => x.code === r.find((y) => y.customer_id === x.customer_id).code && !x.fresh), 'the same request again gives the same codes');
r2 = await issue(k, [1], 'camp-2');
t.ok(r2[0].code === r.find((y) => y.customer_id === c(1)).code, 'another campaign: the customer keeps their unused code');
const code = (n) => r.find((x) => x.customer_id === c(n)).code;
t.ok((await redeem(code(1), 'O1', 100)).reason === 'cart_too_small', 'minimum order is checked');
t.ok((await redeem(code(1), 'O1', 1000, c(2))).reason === 'other_customer', "a code cannot be used by someone else");
let x = await redeem(code(1).toLowerCase(), 'O1', 1000, c(1));
t.ok(x.ok && Number(x.discount) === 80, 'redeemed; discount limited to the maximum; upper or lower case does not matter', x);
x = await redeem(code(1), 'O1', 1000, c(1));
t.ok(x.ok && x.repeat, 'the same order again: same answer, nothing counted twice');
t.ok((await redeem(code(1), 'O2')).reason === 'already_used', 'a used code is refused for another order');
t.ok((await issue(k, [1], 'camp-3'))[0].problem === 'customer_limit', 'no second code after using the one allowed');
t.ok((await redeem('NOPE-1234', 'O3')).reason === 'unknown', 'unknown code');
await rpc(UA, 'voucher_redemption_reverse', A, 'production', x.redemption_id, true);
await rpc(UA, 'voucher_redemption_reverse', A, 'production', x.redemption_id, true);
t.ok((await redeem(code(1), 'O4')).ok && await one('SELECT total_redeemed FROM coupon_campaigns WHERE id = $1', [k]) === 1, 'a cancelled order frees the code, once');
await db.exec(`UPDATE coupon_codes SET expires_at = now() - interval '1 hour' WHERE claimed_by_customer_id = '${c(2)}'`);
t.ok((await redeem(code(2), 'O5')).reason === 'expired', 'an expired code is refused');
t.ok((await issue(k, [2], 'camp-4'))[0].fresh, 'after expiry the customer can get a new code');

// uploaded codes
const up = await save({ name: 'Shop codes', code_source: 'uploaded', discount_type: 'fixed_amount', discount_value: 100 });
x = await rpc(UA, 'voucher_codes_upload', A, 'production', up, ['SHOP-0001', 'shop-0001', 'SHOP-0002', 'SHOP-0003', 'bad code!', 'x']);
t.ok(x.added === 3 && x.already_there === 1 && x.not_valid === 2, 'upload reports new, repeated and invalid codes', x);
t.ok((await redeem('SHOP-0001', 'U0')).reason === 'not_issued', 'an uploaded code that nobody received is refused');
const runs = await Promise.all([1, 2, 3, 4, 5, 6].map((n) => issue(up, [n], `u${n}`)));
const got = runs.flat().filter((y) => y.code).map((y) => y.code);
t.ok(got.length === 3 && new Set(got).size === 3 && runs.flat().filter((y) => y.problem === 'voucher_stock').length === 3, 'three codes, six customers: three get one, nobody shares', got);

// total limit across many calls
const lim = await save({ name: 'First 50', code_pattern: 'F', discount_type: 'fixed_amount', discount_value: 50, max_total_redemptions: 50 });
const all = (await Promise.all(Array.from({ length: 30 }, (_, i) => issue(lim, [i * 3 + 1, i * 3 + 2, i * 3 + 3], `l${i}`)))).flat();
t.ok(all.filter((y) => y.code).length === 50 && all.filter((y) => y.problem === 'voucher_stock').length === 40, 'a limit of 50 gives exactly 50 codes');
const big = await save({ name: 'Big', code_pattern: 'BIG', discount_type: 'fixed_amount', discount_value: 50 });
const t0 = Date.now(); r2 = await issue(big, Array.from({ length: 3000 }, (_, i) => i + 1), 'big');
t.ok(new Set(r2.map((y) => y.code)).size === 3000, `3,000 different codes in one call (${Date.now() - t0} ms)`);

// budget, shared code
const bud = await save({ name: 'Budget', is_generic: true, code_pattern: 'DIWALI', discount_type: 'fixed_amount', discount_value: 100, budget_cap: 250, max_redemptions_per_customer: 2 });
t.ok((await issue(bud, [1], 'g'))[0].code === 'DIWALI', 'a shared code is the same for everyone');
const uses = [await redeem('DIWALI', 'G1', 900, c(1)), await redeem('diwali', 'G2', 900, c(1)), await redeem('DIWALI', 'G3', 900, c(1)), await redeem('DIWALI', 'G4', 900, c(2))];
t.ok(uses[0].ok && uses[1].ok && uses[2].reason === 'customer_limit' && uses[3].reason === 'budget', 'shared code: per-customer limit and budget hold', uses);

// from purchase events
const ev = (type, n, props) => db.query(`INSERT INTO events (tenant_id, environment, event_type, customer_id, source, properties) VALUES ($1,'production',$2,$3,'api',$4)`, [A, type, c(n), JSON.stringify(props)]);
await ev('purchase', 3, { order_id: 'E1', revenue: 700, coupon_code: code(3).toLowerCase() }); await ev('purchase', 4, { order_id: 'E2', revenue: 700, coupon_code: code(3) }); await ev('purchase', 4, { order_id: 'E3', revenue: 1, coupon: 'OTHER' });
await one('SELECT voucher_tick()'); await one('SELECT voucher_tick()');
const red = await q('SELECT order_ref, problem, discount FROM voucher_redemptions WHERE code = $1 ORDER BY order_ref', [code(3)]);
t.ok(red.length === 2 && red[0].problem === null && Number(red[0].discount) === 70 && red[1].problem === 'already_used', 'orders with a code are recorded once; a code the shop accepted twice is flagged', red);
await ev('refund', 3, { order_id: 'E1' }); await one('SELECT voucher_tick()');
t.ok(await one(`SELECT reversed_at IS NOT NULL FROM voucher_redemptions WHERE order_ref = 'E1'`), 'a full refund takes the redemption out of the results');

// permissions, isolation, rules
await t.refused(save({ name: 'v' }, null, UV), 'a viewer cannot make vouchers', /permission/);
await t.refused(redeem(code(2), 'P1', 1000, null, UV), 'a viewer cannot redeem', /permission/);
await t.refused(rpc(UB, 'voucher_codes_list', A, 'production', k), "another workspace cannot list codes", /permission/);
await t.refused(rpc(UB, 'voucher_campaign_save', B, 'production', k, '{"name":"mine"}'), "another workspace's voucher cannot be edited", /not found/);
await t.refused(as(UA, `INSERT INTO coupon_codes (campaign_id, tenant_id, code) VALUES ('${k}','${A}','X')`), 'codes cannot be written directly', /permission denied/);
await t.refused(as(UA, `SELECT * FROM voucher__issue('${A}','production','${k}',ARRAY['${c(9)}']::uuid[],'hack')`), 'the internal issue function is not open to the browser', /permission denied/);
t.ok((await as(UV, 'SELECT * FROM coupon_codes')).length === 0 && (await as(UB, 'SELECT * FROM coupon_codes')).length === 0, 'codes are hidden from people without the permission and from other workspaces');
t.ok((await issue(k, [9999], 'iso')).length === 0 && (await issue(k, [5], 'iso', B)).every((y) => y.problem === 'voucher_missing'), 'no code across workspaces');
await t.refused(rpc(UA, 'voucher_campaign_delete', A, 'production', k), 'a voucher in use cannot be deleted', /Pause/);
await t.refused(save({ name: 'x', discount_value: 120 }), 'more than 100% is refused');
const list = await rpc(UA, 'voucher_campaigns_list', A, 'production');
const l = list.find((y) => y.id === up);
t.ok(list.length === 5 && l.issued === 3 && l.available === 0 && l.tenant_id === undefined, 'list with real counts', l);
x = await rpc(UA, 'voucher_codes_list', A, 'production', k, 'c1@x', 'used');
t.ok(x.total === 1 && x.rows[0].order_id === 'O4', 'search the codes', x);
await rpc(UA, 'customer_merge', A, 'production', c(1), [c(3)]);
t.ok(await one('SELECT count(*)::int FROM coupon_codes WHERE claimed_by_customer_id = $1 AND campaign_id = $2', [c(1), k]) === 2, 'codes follow a merged profile');
t.done('201');
