// The rollback steps written in the headers of sql/200 to 204, in order 204 → 200; then everything is put back. Data of customers and offers must survive.
// Run: node supabase/tests/sql/206_rollback_200_204.test.mjs
import { readFileSync } from 'node:fs';
import { setup, reporter, A, UA } from './_loyalty_harness.mjs';
const t = reporter(); const { ok } = t; const { db, as, q, one } = await setup(); const P = 'production';
const files = ['200_loyalty_ledger', '201_vouchers', '202_decision_engine', '203_decision_learning', '204_broadcast_offers']; const src = Object.fromEntries(files.map((f) => [f, readFileSync(`supabase/sql/${f}.sql`, 'utf8').replace(/\r/g, '')]));
const c = await one(`INSERT INTO customers (tenant_id, environment, email, consent_email) VALUES ($1,$2,'p1@test.example',true) RETURNING id`, [A, P]);
await one(`SELECT upsert_loyalty_offer($1,$2,NULL,$3)`, [A, P, { name: 'Ten', slug: 'ten', offer_type: 'discount_percent', offer_value: 10, status: 'active' }]); await one(`SELECT decision_policy_save($1,$2,NULL,$3)`, [A, P, { name: 'P', status: 'active', settings: { margin_pct: 50 } }]);
await q(`SELECT decide_action($1,$2,'p',$3,'{}','k')`, [A, P, c]);
const fns = async () => (await q(`SELECT DISTINCT proname n FROM pg_proc p JOIN pg_namespace s ON s.oid=p.pronamespace WHERE s.nspname='public'`)).map((x) => x.n);
const drop = async (names) => { for (const r of await q(`SELECT p.oid::regprocedure::text sig FROM pg_proc p JOIN pg_namespace s ON s.oid=p.pronamespace WHERE s.nspname='public' AND p.proname = ANY($1)`, [names])) await db.exec(`DROP FUNCTION IF EXISTS ${r.sig} CASCADE`); };
for (const f of [...files].reverse()) {
  // the statements of the header that can run as they are (cron does not exist here)
  const lines = src[f].slice(src[f].indexOf('Rollback')).split('\n'); const head = lines.slice(0, lines.findIndex((l) => l.startsWith('-- ===='))).map((l) => l.replace(/^--\s?/, '')).join(' ');
  const st = [...head.matchAll(/(DROP (?:TABLE|FUNCTION|TRIGGER)|ALTER TABLE|TRUNCATE|GRANT EXECUTE)\b[^;]*;/g)].map((m) => m[0]);
  try { for (const s of st) { if (/^DROP FUNCTION/.test(s)) await drop([...s.replace(/\(.*\)/, '').matchAll(/public\.(\w+)/g)].map((m) => m[1])); else await db.exec(s); }
    if (f.startsWith('202')) await drop((await fns()).filter((n) => /^decision_/.test(n)));
    ok(st.length >= 2, `${f}: ${st.length} rollback statements run`); } catch (e) { ok(false, `${f}: rollback`, e.message); }
  if (f.startsWith('204')) { const r = await as(UA, `SELECT web_push_broadcast_send($1,$2,gen_random_uuid(),'x','{"title":"Hi"}','{}') r`, [A, P]); ok(r[0].r.broadcast_id, 'after 204 is gone: a normal broadcast works, and can be cancelled'); await as(UA, `SELECT web_push_broadcast_cancel($1)`, [r[0].r.broadcast_id]); }
  if (f.startsWith('203')) ok((await q(`SELECT * FROM decide_action($1,$2,'p',$3,'{}','k2')`, [A, P, c])).length === 1, 'after 203 is gone: the engine still decides, on its starting assumptions');
  if (f.startsWith('202')) ok(await one(`SELECT has_function_privilege('authenticated','decide_best_offer(uuid,text,text,uuid,jsonb)','EXECUTE')`), 'after 202 is gone: the earlier function is open again');
}
const fnsOf = (x) => [...x.matchAll(/CREATE OR REPLACE FUNCTION[\s\S]*?\$\$[\s\S]*?\$\$[^;]*;/g)].map((m) => m[0]).join('\n');
for (const n of ['48_loyalty_flags_social.sql', '62_offers_extended_fields.sql', '66_offer_placements.sql', '175_identity_resolution.sql']) { try { const x = readFileSync('supabase/sql/' + n, 'utf8').replace(/\r/g, ''); await db.exec(n.startsWith('48') ? fnsOf(x) : x); ok(true, `${n} runs again`); } catch (e) { ok(false, `${n} runs again`, e.message); } }
const left = [await one('SELECT count(*)::int FROM customers'), await one('SELECT count(*)::int FROM loyalty_offers'), await one('SELECT count(*)::int FROM offer_decision_policies')]; ok(left[0] >= 1 && left[1] >= 1 && left[2] >= 1, 'customers, offers and policies are still there', left);
for (const f of files) { try { await db.exec(src[f]); ok(true, `${f} can be installed again`); } catch (e) { ok(false, `${f} can be installed again`, e.message); } }
ok((await q(`SELECT * FROM decide_action($1,$2,'p',$3,'{}','k3')`, [A, P, c])).length === 1, 'and the engine decides');
t.done('rollback');
