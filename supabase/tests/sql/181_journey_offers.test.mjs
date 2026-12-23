// Best offer in a journey with the real decision engine (scripts 200+): values, control group, shown/clicked, giving back (D-084).
// Run: node supabase/tests/sql/181_journey_offers.test.mjs
import { readFileSync, readdirSync } from 'node:fs';
import { setup, push } from './_journey_harness.mjs';
const T = await setup(); const { db, ok, one, q, cust, A, B } = T; const P = 'production';
for (const f of readdirSync('supabase/sql').filter((x) => /^2\d\d_.*\.sql$/.test(x) && !/rollback/.test(x)).sort()) await db.exec(readFileSync(`supabase/sql/${f}`, 'utf8').replace(/CREATE\s+EXTENSION[^;]*;/gi, ';'));
for (let n = 1; n <= 12; n += 1) { await T.person(n, { consent_email: true, consent_web_push: true });
  await q(`INSERT INTO customer_metrics (tenant_id, environment, customer_id, orders, revenue, first_purchase_at, last_purchase_at, computed_at) VALUES ($1,$2,$3,3,3000,current_date-600,current_date-200,now())`, [A, P, cust(n)]); }
const offer = (p, t = A) => one('SELECT upsert_loyalty_offer($1,$2,NULL,$3)', [t, P, { status: 'active', channel: 'any', placement: 'any', offer_type: 'discount_percent', offer_value: 10, ...p }]);
const o1 = await offer({ name: 'Ten off', slug: 'ten' });
await one('SELECT voucher_campaign_save($1,$2,NULL,$3)', [A, P, { name: 'Ten code', code_pattern: 'TEN-', discount_type: 'percentage', discount_value: 10, valid_days: 10, offer_id: o1 }]);
await one('SELECT decision_policy_save($1,$2,NULL,$3)', [A, P, { name: 'Win back', status: 'active', settings: { exploration_rate: 0, margin_pct: 50 } }]);
const on = (event_type) => ['entry', { kind: 'event', event_type, reentry: 'always' }];
const best = ['best_offer', { policy_slug: 'win-back', channel: 'web_push' }];
/** What the worker does for one person: choose, then report. */
const work = async (out) => { for (const t of await T.claim()) {
  if (t.kind !== 'best_offer') { await T.complete(t, 'done'); continue; }
  if (out) { await T.complete(t, out); continue; }
  const [d] = await q('SELECT * FROM decide_actions($1,$2,$3,$4,$5,$6)', [A, P, 'win-back', [t.row.customer_id], { channel: 'web_push', only_offers: true }, `run:${t.instance_id}:${t.node_id}`]);
  await T.complete(t, d?.offer_id ? 'offer' : 'no_offer', { offer_name: d?.offer_name, offer_text: d?.offer_text, voucher_code: d?.voucher_code, voucher_expires_at: d?.voucher_expires_at });
} };
const state = (n) => q("SELECT d.id, d.status, d.shown_at, d.clicked_at, m.message_id FROM customer_decisions d LEFT JOIN decision_messages m ON m.decision_id=d.id WHERE d.customer_id=$1 AND d.arm<>'none' ORDER BY d.decided_at DESC", [cust(n)]);

{ const j = await T.live({ in: on('a'), o: best, p: push('{{offer_text}} {{voucher_code}} {{voucher_expires}}'), x: ['exit'] }, ['in>o', 'o.offer>p', 'o.no_offer>x', 'p>x']);
  await T.event('a', cust(1)); await T.run(); await work(); await T.run();
  const m = (await T.pushes(j))[0]; ok(/^10% off TEN-\w+ \d+ \w+ \d{4}$/.test(m?.content.title), 'offer, own voucher code and its last day in the message', m?.content);
  let [s] = await state(1); ok(s?.message_id && s.status === 'reserved', 'the message carries the decision', s);
  const [id] = await T.deliver(j); await T.react(id); await q('SELECT decision_message_sync()');
  [s] = await state(1); ok(s.status === 'confirmed' && s.shown_at && s.clicked_at, 'shown and clicked reach the decision engine', s);
  await T.run(); [s] = await state(1); ok(s.status === 'confirmed', 'a sent offer is not taken back', s); }
{ await T.live({ in: on('b'), o: best, x: ['exit'] }, ['in>o', 'o.offer>x', 'o.no_offer>x']);
  await T.event('b', cust(2)); await T.run(); await work(); await T.run(); await T.run();
  ok((await state(2))[0]?.status === 'released', 'nobody was told: budget and code are free again', await state(2)); }
{ await T.live({ in: on('c'), o: best, h: ['webhook', { url: 'https://api.test/x', method: 'POST' }], x: ['exit'] }, ['in>o', 'o.offer>h', 'o.no_offer>x', 'h.done>x', 'h.failed>x']);
  await T.event('c', cust(3)); await T.run(); await work(); await T.run(); await work(); await T.run(); await T.run();
  ok((await state(3))[0]?.status === 'reserved', 'a webhook may have passed it on: it stays', await state(3)); }
{ await T.live({ in: on('d'), o: best, w: ['wait', { value: '1', unit: 'days' }], x: ['exit'] }, ['in>o', 'o.offer>w', 'o.no_offer>x', 'w>x']);
  await T.event('d', cust(4)); await T.run(); await work(); await T.run(); await T.run();
  ok((await state(4))[0]?.status === 'reserved', 'still on the way: it stays', await state(4)); }
{ const own = await T.live({ in: on('e'), o: best, p: push('Control'), n: push('None'), x: ['exit'] }, ['in>o', 'o.offer>x', 'o.no_offer>n', 'o.holdout>p', 'p>x', 'n>x']);
  const old = await T.live({ in: on('f'), o: best, n: push('None'), x: ['exit'] }, ['in>o', 'o.offer>x', 'o.no_offer>n', 'n>x']);
  await T.event('e', cust(5)); await T.event('f', cust(6)); await T.run(); await work('holdout'); await T.run();
  ok((await T.pushes(own))[0]?.content.title === 'Control' && (await T.pushes(old))[0]?.content.title === 'None', 'control group: its own exit, or No offer in older drawings', [await T.pushes(own), await T.pushes(old)]); }
{ const check = async (c) => { const r = await T.publish(await T.journey(T.canvas({ in: on('g'), o: ['best_offer', c], x: ['exit'] }, ['in>o', 'o.offer>x', 'o.no_offer>x']))); return r.ok ? '' : r.errors.map((e) => e.message).join('; '); };
  ok(await check({ mode: 'fixed', offer_id: o1 }) === '', 'one fixed offer publishes', await check({ mode: 'fixed', offer_id: o1 }));
  ok((await check({ mode: 'fixed', offer_id: '' })).includes('live offer') && (await check({ mode: 'fixed', offer_id: await offer({ name: 'Theirs', slug: 'theirs' }, B) })).includes('live offer'), "no offer, or another workspace's offer, does not");
  ok((await check({ mode: 'engine', policy_slug: 'nope' })).includes('policy') && (await check({ policy_slug: 'win-back', output_prefix: '1 x' })).includes('prefix'), 'unknown policy and bad prefix are refused'); }
T.finish();
