// Vouchers in a store: adding codes, marking them as used, store links (sql/205). Run: node supabase/tests/sql/208_store_redemption.test.mjs
import { setup, reporter, A, B, UA, UV, UB } from './_loyalty_harness.mjs';
const t = reporter(); const { ok } = t; const { db, as, q, one } = await setup(); const P = 'production';
const rpc = (u, fn, ...a) => as(u, `SELECT ${fn}(${a.map((_, i) => `$${i + 1}`).join(',')}) AS r`, a).then((x) => x[0].r);
const save = (p) => rpc(UA, 'voucher_campaign_save', A, P, null, JSON.stringify(p));
const store = (key, code, order, cart = null) => one('SELECT store_redeem($1,$2,$3,$4) r', [key, code, order, cart]);
const add = (id, codes, n = 0, out = false, u = UA) => rpc(u, 'voucher_codes_add', A, P, id, codes, n, out);
const cust = await one(`INSERT INTO customers (tenant_id, environment, email) VALUES ($1,$2,'s@test.example') RETURNING id`, [A, P]);

const k = await save({ name: 'Diwali', code_pattern: 'DIWALI', discount_type: 'percentage', discount_value: 10, min_cart_value: 100, max_discount_cap: 50 });
let r = await add(k, null, 20, true);
ok(r.added === 20 && new Set(r.codes).size === 20 && r.codes.every((c) => /^DIWALI-[A-Z2-9]{8}$/.test(c)), 'Marbee makes 20 codes for printing', r.codes[0]); const printed = r.codes;
r = await add(k, ['MY-0001', 'my-0001', 'MY-0002', 'x', 'bad code']); ok(r.added === 2 && r.already_there === 1 && r.not_valid === 2, 'typed codes: new, repeated and invalid are counted', r);
r = await add(k, ['MY-0001']); ok(r.added === 0 && r.already_there === 1, 'the same code again is not added twice');
ok((await one('SELECT total_codes_generated n FROM coupon_campaigns WHERE id=$1', [k])) === 22, 'the voucher knows how many codes it has');
const gen = await save({ name: 'All', is_generic: true, code_pattern: 'HELLO', discount_type: 'fixed_amount', discount_value: 20, max_redemptions_per_customer: 1 });
await t.refused(add(gen, ['ABCD-1']), 'a shared-code voucher takes no list', /shared code/); await t.refused(add(k, null, 10001), 'at most 10,000 at a time', /10,000/);
ok((await add(k, ['hello'])).added === 0, 'the shared code of another voucher cannot be added');

const s = await rpc(UA, 'voucher_store_save', A, P, null, 'Main Street', true, false); ok(/^[0-9a-f]{64}$/.test(s.key), 'a store gets a long random key');
ok((await q('SELECT * FROM voucher_stores'))[0].key_hash !== s.key && !JSON.stringify(await q('SELECT * FROM voucher_stores')).includes(s.key), 'the key itself is not stored');
const list = await rpc(UA, 'voucher_stores_list', A, P); ok(list.length === 1 && !JSON.stringify(list).match(/hash|key/), 'the list never shows a key or hash', list);
ok((await one('SELECT store_open($1) r', [s.key])).store === 'Main Street' && (await one('SELECT store_open($1) r', ['wrong'])) === null, 'the link opens; a wrong one does not');

ok((await store(s.key, printed[0], 'S1', 500)).reason === 'not_in_store', 'refused while store use is off');
await rpc(UA, 'voucher_onsite_set', A, P, k, true);
ok((await store(s.key, printed[0], 'S1')).reason === 'amount_needed', 'a voucher with a minimum asks for the amount'); ok((await store(s.key, printed[0], 'S1', 99)).reason === 'cart_too_small', 'below the minimum is refused');
ok((await store(s.key, printed[0], '', 500)).reason === 'order_needed' && (await store(s.key, '', 'S1', 500)).reason === 'code_needed', 'order number and code are needed');
r = await store(s.key, ` ${printed[0].toLowerCase()} `, 'S1', 1000); ok(r.ok && !r.repeat && Number(r.discount) === 50, 'accepted; the discount keeps to its maximum', r); ok(!/customer|email|tenant/i.test(JSON.stringify(r)), 'nothing about the customer in the answer');
const row = (await q(`SELECT source, store_id, customer_id, order_ref FROM voucher_redemptions WHERE order_ref='S1'`))[0]; ok(row.source === 'store' && row.store_id === s.id, 'the use is stored with the store');
r = (await rpc(UA, 'voucher_codes_list', A, P, k, printed[0], null)).rows[0]; ok(r.state === 'used' && r.order_id === 'S1', 'Marbee shows the code as used');
r = await store(s.key, printed[0], 'S1', 1000); ok(r.ok && r.repeat && (await one('SELECT count(*)::int n FROM voucher_redemptions')) === 1, 'sent twice: counted once');
ok((await store(s.key, printed[0], 'S2', 1000)).reason === 'already_used', 'the same code for another order is refused'); ok((await store(s.key, 'MY-0001', 'S3', 1000)).reason === 'not_issued', 'a code still in stock is refused in the store');
const given = (await q(`SELECT * FROM voucher__issue($1,$2,$3,$4::uuid[],'x')`, [A, P, k, [cust]]))[0]; r = await store(s.key, given.code, 'S4', 300); ok(r.ok && (await one(`SELECT customer_id FROM voucher_redemptions WHERE order_ref='S4'`)) === cust, "a customer's personal code is counted for that customer");
const both = await Promise.all([store(s.key, printed[1], 'P1', 500), store(s.key, printed[1], 'P2', 500)]); ok(both.filter((x) => x.ok).length === 1, 'the same code for two orders: one wins');

// undo, and the same order again
const red = await one(`SELECT id FROM voucher_redemptions WHERE order_ref='S1'`); await rpc(UA, 'voucher_redemption_reverse', A, P, red, true);
r = await store(s.key, printed[0], 'S1', 1000); ok(r.ok && !r.repeat, 'after an undo the same order can be entered again', r); ok((await one(`SELECT count(*)::int FROM voucher_redemptions WHERE code_id=(SELECT id FROM coupon_codes WHERE code=$1) AND reversed_at IS NULL`, [printed[0]])) === 1, 'and counts once');
// the sale also arrives as an event
await db.exec(`INSERT INTO audience_semantic_roles (tenant_id, environment, role, event_type, amount_property, confirmed) VALUES ('${A}','production','purchase','purchase','revenue',true);
  INSERT INTO events (tenant_id, environment, customer_id, event_type, properties) VALUES ('${A}','production','${cust}','purchase','{"order_id":"S4","revenue":300,"coupon_code":"${given.code}"}')`);
await q('SELECT voucher_tick()'); ok((await one(`SELECT count(*)::int FROM voucher_redemptions WHERE code=$1`, [given.code])) === 1, 'the purchase event of the same order does not count it again');

// by hand
const mark = (code, order = null, cart = null, u = UA) => rpc(u, 'voucher_mark_used', A, P, code, order, cart);
r = await mark(printed[2]); ok(r.ok, 'marked as used without an order number', r); await add(k, ['MY-0004']); ok((await mark('MY-0004', 'H1', 200)).ok, 'a code still in stock can be marked by hand');
await add(k, ['MY-0003']); r = await mark('MY-0003', 'H2', 50); ok(r.reason === 'cart_too_small' && (await one(`SELECT is_claimed FROM coupon_codes WHERE code='MY-0003'`)) === false, 'refused: the code goes back to stock');
ok((await mark('HELLO')).reason === 'order_needed' && (await mark('HELLO', 'H3')).ok, 'a shared code needs an order number'); ok((await mark('NOPE')).reason === 'unknown', 'an unknown code is refused');

// rights and workspaces
for (const [n, f] of [['add codes', () => add(k, ['V-0001'], 0, false, UV)], ['mark as used', () => mark(printed[3], null, null, UV)], ['make a store link', () => rpc(UV, 'voucher_store_save', A, P, null, 'X', true, false)], ['allow store use', () => rpc(UV, 'voucher_onsite_set', A, P, k, true)]]) await t.refused(f(), `a viewer cannot ${n}`, /permission/);
for (const [n, f] of [['add codes', () => add(k, ['V-0001'], 0, false, UB)], ['mark as used', () => mark(printed[3], null, null, UB)], ['see stores', () => rpc(UB, 'voucher_stores_list', A, P)]]) await t.refused(f(), `another workspace cannot ${n}`, /permission/);
await t.refused(rpc(UB, 'voucher_store_save', B, P, s.id, 'Mine', true, true), 'another workspace cannot take over a store', /not found/);
for (const role of ['anon', 'authenticated']) { for (const f of ['store_open(text)', 'store_redeem(text,text,text,numeric)', 'voucher__use(uuid,text,text,text,numeric,text,uuid)']) ok(!(await one(`SELECT has_function_privilege($1,$2,'EXECUTE')`, [role, f])), `${role} cannot call ${f.split('(')[0]}`); ok(!(await one(`SELECT has_table_privilege($1,'voucher_stores','SELECT')`, [role])), `${role} cannot read the stores table`); }
const sb = await rpc(UB, 'voucher_store_save', B, P, null, 'B store', true, false); ok((await store(sb.key, printed[4], 'X1', 500)).reason === 'unknown', "a store of another workspace does not know this workspace's codes");

// guessing, new link, off
for (let i = 0; i < 30; i++) await store(sb.key, `GUESS-${i}`, 'X', 1); ok((await store(sb.key, 'GUESS-99', 'X', 1)).reason === 'wait', '30 codes that do not exist: the link pauses'); ok((await store(s.key, printed[4], 'S9', 500)).ok, 'other stores go on');
await q(`UPDATE voucher_stores SET wrong_since = now() - interval '16 minutes' WHERE id=$1`, [sb.id]); ok((await store(sb.key, 'GUESS-99', 'X', 1)).reason === 'unknown', 'after 15 minutes it works again');
const s2 = await rpc(UA, 'voucher_store_save', A, P, s.id, 'Main Street', true, true); ok((await store(s.key, printed[5], 'S10', 500)).reason === 'link' && (await store(s2.key, printed[5], 'S10', 500)).ok, 'a new link stops the old one');
ok((await rpc(UA, 'voucher_store_save', A, P, s.id, 'Main Street', false, false)).key === null && (await store(s2.key, printed[6], 'S11', 500)).reason === 'link', 'a store that is off refuses everything');
await rpc(UA, 'voucher_store_save', A, P, s.id, 'Main Street', true, false); await q(`UPDATE tenants SET status='suspended' WHERE id=$1`, [A]); ok((await store(s2.key, printed[6], 'S11', 500)).reason === 'link', 'a suspended workspace refuses everything');
t.done('store redemption');
