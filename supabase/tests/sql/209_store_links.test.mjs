// Store links that can be shown again, and "Mark as given" (sql/206). Run: node supabase/tests/sql/209_store_links.test.mjs
import { setup, reporter, sqlFile, A, B, UA, UV, UB } from './_loyalty_harness.mjs';
const t = reporter(); const { ok } = t; const { db, as, q, one } = await setup(); const P = 'production';
const rpc = (u, fn, ...a) => as(u, `SELECT ${fn}(${a.map((_, i) => `$${i + 1}`).join(',')}) AS r`, a).then((x) => x[0].r);
const save = (id, name, active = true, fresh = false, u = UA) => rpc(u, 'voucher_store_save', A, P, id, name, active, fresh);
const link = (id, u = UA, w = A) => rpc(u, 'voucher_store_link', w, P, id); const opens = (key) => one('SELECT store_open($1) r', [key]);
const row = async (id) => (await rpc(UA, 'voucher_stores_list', A, P)).find((s) => s.id === id);

// no Vault (as on this test database): works as before
const old = await save(null, 'Old store'); ok(old.key && (await link(old.id)) === null && (await row(old.id)).can_show === false && (await opens(old.key)), 'without Vault a link works and is shown once');
// a stand-in for Vault with the same names; the real one encrypts
await db.exec(`CREATE SCHEMA IF NOT EXISTS vault; CREATE TABLE vault.secrets (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text UNIQUE, description text, secret text);
  CREATE VIEW vault.decrypted_secrets AS SELECT *, secret AS decrypted_secret FROM vault.secrets;
  CREATE FUNCTION vault.create_secret(new_secret text, new_name text, new_description text) RETURNS uuid LANGUAGE sql AS 'INSERT INTO vault.secrets (secret, name, description) VALUES ($1,$2,$3) RETURNING id';`);
ok((await link(old.id)) === null, 'a link from before cannot be shown');
const s = await save(null, 'Main Street'); ok((await link(s.id)) === s.key && (await link(s.id)) === s.key && (await row(s.id)).can_show, 'a link can be shown again, any number of times');
ok(!JSON.stringify(await q('SELECT * FROM voucher_stores')).includes(s.key) && !JSON.stringify(await rpc(UA, 'voucher_stores_list', A, P)).match(/hash|key|secret/), 'the table and the list do not hold the key');
const e = await save(s.id, 'High Street'); ok(e.key === null && (await opens(s.key)).store === 'High Street' && (await link(s.id)) === s.key, 'a new name keeps the same link');
await save(s.id, 'High Street', false); ok((await opens(s.key)) === null, 'off: the link stops'); await save(s.id, 'High Street', true); ok((await opens(s.key)) && (await link(s.id)) === s.key, 'on again: the same link works');
await t.refused(save(s.id, '  '), 'a store needs a name', /name/);
const n = await save(s.id, 'High Street', true, true); ok((await opens(s.key)) === null && (await opens(n.key)) && (await link(s.id)) === n.key && (await one('SELECT count(*)::int FROM vault.secrets')) === 1, 'a replaced link: the old one stops, the new one is shown, the old key is deleted');
const o2 = await save(old.id, 'Old store', true, true); ok((await link(old.id)) === o2.key, 'an older store can be shown after one new link');
await db.exec(sqlFile(206)); ok((await link(s.id)) === n.key, 'running the script again keeps the links');
await t.refused(link(s.id, UV), 'a viewer cannot see a link', /permission/); await t.refused(link(s.id, UB), 'another workspace cannot see a link', /permission/); await t.refused(link(s.id, UB, B), 'nor with its own workspace and this store', /not found/);
await q(`UPDATE vault.secrets SET secret='x' WHERE id=(SELECT key_secret FROM voucher_stores WHERE id=$1)`, [s.id]); ok((await link(s.id)) === null, 'a key that does not fit is not shown');
await q('DELETE FROM voucher_stores WHERE id=$1', [old.id]); ok((await one('SELECT count(*)::int FROM vault.secrets')) === 1, 'a deleted store takes its key with it');

// mark as given
const k = await rpc(UA, 'voucher_campaign_save', A, P, null, JSON.stringify({ name: 'Diwali', code_pattern: 'DIWALI', discount_type: 'fixed_amount', discount_value: 10 })); await rpc(UA, 'voucher_onsite_set', A, P, k, true);
await rpc(UA, 'voucher_codes_add', A, P, k, ['G-0001', 'G-0002', 'G-0003', 'G-0004', 'G-0005', 'G-0006'], 0, false);
const given = (codes, u = UA, w = A) => rpc(u, 'voucher_codes_mark_given', w, P, k, codes); const use = (c, ord) => one('SELECT store_redeem($1,$2,$3,NULL) r', [n.key, c, ord]);
const count = (st) => rpc(UA, 'voucher_codes_list', A, P, k, null, st).then((x) => x.total);
ok((await use('G-0001', 'O1')).reason === 'not_issued', 'in stock: refused in the store'); ok((await given(['g-0001 '])) === 1 && (await use('G-0001', 'O1')).ok, 'marked as given: accepted in the store');
ok((await given(['G-0001'])) === 0 && (await use('G-0001', 'O2')).reason === 'already_used', 'a used code is not changed'); ok((await given(['G-0002', 'G-0003', 'NOPE'])) === 2 && (await count('given')) === 2 && (await count('available')) === 3, 'several at once');
await q(`UPDATE coupon_codes SET voided_at=now() WHERE code='G-0006'`); ok((await given([])) === 0, 'an empty list changes nothing');
const before = await one(`SELECT claimed_at::text FROM coupon_codes WHERE code='G-0002'`); ok((await given(null)) === 2 && (await one(`SELECT is_claimed FROM coupon_codes WHERE code='G-0006'`)) === false && (await one(`SELECT claimed_at::text FROM coupon_codes WHERE code='G-0002'`)) === before, 'all in stock; withdrawn and given codes stay as they are');
const cust = await one(`INSERT INTO customers (tenant_id, environment, email) VALUES ($1,$2,'g@test.example') RETURNING id`, [A, P]); const iss = await q(`SELECT * FROM voucher__issue($1,$2,$3,$4::uuid[],'x')`, [A, P, k, [cust]]); ok(!/^G-/.test(iss[0]?.code ?? ''), 'Marbee does not give such a code to a customer', iss);
await t.refused(given(null, UV), 'a viewer cannot', /permission/); await t.refused(given(null, UB), 'another workspace cannot', /permission/); await t.refused(given(null, UB, B), "nor with its own workspace and this voucher", /not found/);
for (const r of ['anon', 'authenticated']) for (const f of ['voucher__store_keep(uuid,uuid,text)', 'voucher__store_forget()']) ok(!(await one(`SELECT has_function_privilege($1,$2,'EXECUTE')`, [r, f])), `${r} cannot call ${f.split('(')[0]}`);
t.done('store links and given codes');
