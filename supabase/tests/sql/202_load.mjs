// Load: 100,000 customers decided in batches of 5,000 with 6 offers; and 200 single decisions. Not part of the chain (about a minute).
import { setup, A } from './_loyalty_harness.mjs';
const N = Number(process.argv[2] ?? 100000), P = 'production';
const { db, q, one } = await setup({ twice: false });
await db.exec(`INSERT INTO audience_semantic_roles (tenant_id, environment, role, event_type, amount_property) VALUES ('${A}','${P}','purchase','order','total') ON CONFLICT DO NOTHING;
  ALTER TABLE customers DISABLE TRIGGER USER;
  INSERT INTO customers (tenant_id, environment, email, consent_email) SELECT '${A}','${P}','u'||g||'@test.example', g % 10 > 0 FROM generate_series(1,${N}) g;
  ALTER TABLE customers ENABLE TRIGGER USER;
  INSERT INTO customer_metrics (tenant_id, environment, customer_id, orders, revenue, first_purchase_at, last_purchase_at, active_days_30d, computed_at)
    SELECT '${A}','${P}',id, n, n*800, current_date-400, CASE WHEN n>0 THEN current_date-(random()*380)::int END, 2, now() FROM (SELECT id, (random()*random()*12)::int n FROM customers) x;
  ANALYZE customers; ANALYZE customer_metrics;`);
for (let i = 0; i < 6; i++) await q(`SELECT upsert_loyalty_offer($1,$2,NULL,$3)`, [A, P, { name: 'O' + i, slug: 'o' + i, offer_type: 'discount_percent', offer_value: 5 + i * 3, status: 'active', channel: 'any', placement: 'any', ...(i < 3 ? { budget_total: 200000 } : {}) }]);
await q(`SELECT decision_policy_save($1,$2,NULL,$3)`, [A, P, { name: 'load', status: 'active', settings: { holdout_percent: 10, margin_pct: 50, typical_order_value: 800 } }]);
const ids = (await q('SELECT id FROM customers')).map((c) => c.id); let t0 = Date.now(), worst = 0;
for (let i = 0; i < ids.length; i += 5000) { const b = Date.now(); await q(`SELECT count(*) FROM decide_actions($1,$2,'load',$3,'{}',$4)`, [A, P, ids.slice(i, i + 5000), 'b' + i]); worst = Math.max(worst, Date.now() - b); if (i === 0) console.log('first batch', worst, 'ms'); }
console.log(`${ids.length} customers in ${((Date.now() - t0) / 1000).toFixed(1)} s; slowest batch of 5,000: ${worst} ms; logged ${await one('SELECT count(*)::int FROM customer_decisions')}`);
await db.exec('ANALYZE customer_decisions'); const ms = [];
for (let i = 0; i < 200; i++) { const b = performance.now(); await q(`SELECT decide_action($1,$2,'load',$3,'{}',$4)`, [A, P, ids[i * 7], 's' + i]); ms.push(performance.now() - b); }
ms.sort((a, b) => a - b); console.log(`single: median ${ms[100].toFixed(0)} ms, 95% under ${ms[190].toFixed(0)} ms, slowest ${ms[199].toFixed(0)} ms`); process.exit(0);
