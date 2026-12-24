// Withdrawing one channel ends the global consent (sql/215). Run: node supabase/tests/sql/215_global_consent.test.mjs
import { setup, reporter, sqlFile, A } from './_loyalty_harness.mjs';
const T = await setup({ upTo: 209, twice: false }); const { db, q, one } = T; const { ok, done } = reporter();
const CHANNELS = ['consent_email', 'consent_sms', 'consent_whatsapp', 'consent_web_push'];
const all = { global_consent: true, ...Object.fromEntries(CHANNELS.map((c) => [c, true])) };
let k = 0;
const make = async (v = {}) => {
  const c = { ...all, ...v }, n = Object.keys(c); k += 1;
  return one(`INSERT INTO customers (tenant_id, environment, email, ${n.join()}) VALUES ($1, 'production', $2, ${n.map((_, i) => `$${i + 3}`).join()}) RETURNING id`, [A, `gc${k}@example.test`, ...Object.values(c)]);
};
const get = async (id) => (await q('SELECT * FROM customers WHERE id = $1', [id]))[0], upd = (id, set) => q(`UPDATE customers SET ${set} WHERE id = $1`, [id]);

let id = await make(); await upd(id, 'consent_web_push = false');
ok((await get(id)).global_consent === true, 'before 215 the global consent stays on (the fault)');
await db.exec(sqlFile(215)); await db.exec(sqlFile(215)); ok(true, '215 runs twice');
ok((await get(id)).global_consent === true, 'existing rows are not changed by the script');
for (const c of CHANNELS) {
  id = await make(); await upd(id, `${c} = false`); const r = await get(id);
  ok(r.global_consent === false && CHANNELS.every((x) => r[x] === (x !== c)), `${c} withdrawn: global goes off, other channels stay`, r);
}
id = await make(); await upd(id, 'consent_sms = false, global_consent = true');
ok((await get(id)).global_consent === false, 'a pipeline that writes every column at once cannot keep it on');
id = await make({ consent_sms: false }); await upd(id, "first_name = 'Asha', consent_sms = false");
ok((await get(id)).global_consent === true, 'other changes leave it alone, also when a channel was never given');
id = await make({ global_consent: false, consent_sms: false }); await upd(id, 'consent_sms = true');
ok((await get(id)).global_consent === false, 'giving a channel never switches the global consent on');
await upd(id, 'global_consent = true'); ok((await get(id)).global_consent === true, 'it can be given again');
ok(!await one("SELECT has_function_privilege('anon', 'customers_global_off()', 'EXECUTE') OR has_function_privilege('authenticated', 'customers_global_off()', 'EXECUTE')"), 'the function cannot be called from a browser');
done('215');
