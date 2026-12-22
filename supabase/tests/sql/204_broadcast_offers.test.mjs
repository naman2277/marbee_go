// sql/204: offers and unique codes in Web Push broadcasts. Nothing is really sent: the queue is inspected.
// Run: node supabase/tests/sql/204_broadcast_offers.test.mjs
import { setup, reporter, A, B, UA, UV, UB } from './_loyalty_harness.mjs';
const t = reporter(); const { ok, refused } = t;
const { db, as, q, one } = await setup(); const P = 'production';
const person = async (i, stage = 200, first = null, tenant = A) => { const id = await one(`INSERT INTO customers (tenant_id, environment, email, first_name, consent_email) VALUES ($1,$2,$3,$4,true) RETURNING id`, [tenant, P, `p${i}@test.example`, first]);
  await q(`INSERT INTO customer_metrics (tenant_id, environment, customer_id, orders, revenue, first_purchase_at, last_purchase_at, computed_at) VALUES ($1,$2,$3,3,3000,current_date-600,current_date-$4::int,now())`, [tenant, P, id, stage]); return id; };
const cols = (await q(`SELECT column_name c FROM information_schema.columns WHERE table_name='web_push_subscribers' AND is_nullable='NO' AND column_default IS NULL`)).map((x) => x.c);
const device = async (n, c) => { const v = { tenant_id: A, environment: P, fcm_token: 'tok-' + n, customer_id: c, subscription_status: 'active', permission_status: 'granted', browser: 'Chrome', os: 'Windows', device: 'Desktop' }; for (const x of cols) v[x] ??= x + n; const k = Object.keys(v); return one(`INSERT INTO web_push_subscribers (${k.join(',')}) VALUES (${k.map((_, i) => '$' + (i + 1)).join(',')}) RETURNING id`, Object.values(v)); };
const lapsed = []; for (let i = 0; i < 12; i += 1) { const c = await person(i, 200, i ? null : 'Asha'); lapsed.push(c); await device('l' + i, c); } await device('l0b', lapsed[0]);
const loyal = await person('loyal', 5); await q(`UPDATE customer_metrics SET orders=12, revenue=12000 WHERE customer_id=$1`, [loyal]); await device('loyal', loyal); await device('anon', null);
const out = await person('out'); await device('out', out); await q(`INSERT INTO exclusions (tenant_id, customer_id, channel, start_date, source, reason) VALUES ($1,$2,'web_push',current_date,'manual','asked')`, [A, out]);
const offer = (p) => one(`SELECT upsert_loyalty_offer($1,$2,NULL,$3)`, [A, P, { status: 'active', channel: 'any', placement: 'any', offer_type: 'discount_percent', offer_value: 10, ...p }]);
const o1 = await offer({ name: 'Ten off', slug: 'ten' }); await one(`SELECT voucher_campaign_save($1,$2,NULL,$3)`, [A, P, { name: 'Ten code', code_pattern: 'TEN-', discount_type: 'percentage', discount_value: 10, valid_days: 10, offer_id: o1 }]);
const pol = await one(`SELECT decision_policy_save($1,$2,NULL,$3)`, [A, P, { name: 'Win back', status: 'active', settings: { exploration_rate: 0, margin_pct: 50 } }]);
const C = { title: 'Hi {{first_name|there}}, {{offer_text}}', body: 'Code {{voucher_code}} until {{voucher_expires}}', click_url: 'https://shop.example/?c={{voucher_code}}' }; const O = { mode: 'engine', policy_slug: 'win-back', without_offer: 'skip' };
let k = 0; const key = () => `00000000-0000-0000-0000-${String(++k).padStart(12, '0')}`;
const send = async (p = {}, u = UA) => (await as(u, `SELECT web_push_offer_broadcast_send($1,$2,$3,$4,$5,'{}',$6,$7,$8) r`, [p.tenant ?? A, P, p.key ?? key(), p.name ?? 'B', { ...C, ...p.content }, { ...O, ...p.offer }, p.filter ?? {}, p.at ?? null]))[0].r;
const box = (id) => q(`SELECT o.*, m.decision_id FROM web_push_outbox o LEFT JOIN decision_messages m ON m.message_id=o.message_id::text WHERE delivery_id=$1 ORDER BY o.customer_id`, [id]);

const pv = (await as(UA, `SELECT web_push_offer_preview($1,$2,$3,$4) r`, [A, P, C, O]))[0].r;
ok(pv.checked === 14 && pv.with_offer === 12 && pv.examples[0].body.startsWith('Code YOURCODE') && await one('SELECT count(*)::int FROM customer_decisions') === 0, 'the preview counts and shows a text, and records nothing', pv);
const k1 = key(); const s1 = await send({ key: k1 }); let b = await box(s1.broadcast_id);
ok(s1.queued === 13 && s1.with_offer === 12 && !s1.preparing && b.length === 13, '12 lapsed customers (13 devices) get an offer; the loyal one, the opted-out one and the anonymous device get nothing', [s1, b.length]);
ok(new Set(b.map((x) => x.content.body)).size === 12 && b.every((x) => /^Code TEN-\w+ until \d+ \w+ \d{4}$/.test(x.content.body) && !/\{\{/.test(JSON.stringify(x.content))), 'each customer has their own code in the text', b[0]?.content);
const a0 = b.filter((x) => x.customer_id === lapsed[0]); ok(a0.length === 2 && a0[0].content.body === a0[1].content.body && a0[0].content.title === 'Hi Asha, 10% off' && b.some((x) => x.content.title === 'Hi there, 10% off'), 'two devices of one person: the same code; name with a replacement', a0.map((x) => x.content));
const s1b = await send({ key: k1 }); ok(s1b.already_sent && s1b.broadcast_id === s1.broadcast_id && await one('SELECT count(*)::int FROM coupon_codes WHERE claimed_by_customer_id IS NOT NULL') === 12, 'clicking Send twice sends and issues once');
// delivered and clicked come back
await q(`UPDATE web_push_outbox SET status='delivered' WHERE id=$1`, [b[0].id]); await q(`INSERT INTO engagement_log (tenant_id, environment, customer_id, channel, message_id, event) VALUES ($1,$2,$3,'web_push',$4,'delivered'), ($1,$2,$3,'web_push',$4,'clicked')`, [A, P, b[0].customer_id, b[0].message_id]);
await q('SELECT decision_message_sync()'); let d = (await q('SELECT * FROM customer_decisions WHERE id=$1', [b[0].decision_id]))[0]; ok(d.shown_at && d.clicked_at && d.status === 'confirmed', 'shown and clicked reach the decision', d.status);
// cancel after a part went out
await as(UA, `SELECT web_push_broadcast_cancel($1)`, [s1.broadcast_id]); const st = Object.fromEntries((await q(`SELECT status, count(*)::int n FROM customer_decisions WHERE request_key=$1 AND arm<>'none' GROUP BY 1`, ['broadcast:' + s1.broadcast_id])).map((x) => [x.status, x.n]));
ok(st.confirmed === 1 && st.released === 11 && await one('SELECT count(*)::int FROM coupon_codes WHERE voided_at IS NOT NULL') === 11 && await one('SELECT reserved_count FROM loyalty_offers WHERE id=$1', [o1]) === 1, 'cancel: the 11 not sent give offer and code back, the sent one stays', st);

// plain message for the others, control group
const s2 = await send({ offer: { without_offer: 'plain', plain: { title: 'New in the shop', body: 'Have a look' } } }); b = await box(s2.broadcast_id);
ok(b.length === 15 && b.filter((x) => x.content.title === 'New in the shop').length === 2 && b.filter((x) => x.content.title === 'New in the shop').every((x) => !x.content.click_url && !x.decision_id), 'without an offer: a plain message, also for the anonymous device', b.length);
await as(UA, `SELECT web_push_broadcast_cancel($1)`, [s2.broadcast_id]); ok(await one(`SELECT count(*)::int FROM customer_decisions WHERE request_key=$1 AND status<>'void'`, ['broadcast:' + s2.broadcast_id]) === 0, 'cancelled before anything went out: it never counts in the results');
await q(`UPDATE offer_decision_policies SET settings = settings || '{"holdout_percent":50}' WHERE id=$1`, [pol]); const s3 = await send(); ok(s3.control > 0 && s3.with_offer + s3.control === 12, 'control group customers get no offer', s3);
await as(UA, `SELECT web_push_broadcast_delete($1)`, [s3.broadcast_id]); ok(await one('SELECT reserved_count FROM loyalty_offers WHERE id=$1', [o1]) === 1, 'deleting gives everything back too, and the code a customer already had stays valid and paid for'); await q(`UPDATE offer_decision_policies SET settings = settings || '{"holdout_percent":0}' WHERE id=$1`, [pol]);

// scheduled: chosen 20 minutes before
const s4 = await send({ at: new Date(Date.now() + 86400e3).toISOString() }); await q('SELECT web_push_offer_tick()'); ok(s4.preparing && (await box(s4.broadcast_id)).length === 0 && await one(`SELECT count(*)::int FROM customer_decisions WHERE request_key=$1`, ['broadcast:' + s4.broadcast_id]) === 0, 'scheduled for tomorrow: nothing is reserved yet', s4);
await q(`UPDATE web_push_broadcasts SET scheduled_at=now()+interval '10 minutes' WHERE id=$1`, [s4.broadcast_id]); await q('SELECT web_push_offer_tick()'); b = await box(s4.broadcast_id); ok(b.length === 13 && b.every((x) => x.next_attempt_at > new Date()), 'ten minutes before: chosen and queued for the planned time', b.length);
await as(UA, `SELECT web_push_broadcast_cancel($1)`, [s4.broadcast_id]);
// daily limit, budget, parts
await q(`UPDATE loyalty_offers SET max_redemptions=redemption_count+reserved_count+5 WHERE id=$1`, [o1]); const s5 = await send(); ok(s5.with_offer === 5 && s5.without_offer === 9, 'stock of 5: exactly 5 customers get it', s5); await as(UA, `SELECT web_push_broadcast_cancel($1)`, [s5.broadcast_id]); await q(`UPDATE loyalty_offers SET max_redemptions=NULL WHERE id=$1`, [o1]);
const s6 = await send({ at: new Date(Date.now() + 86400e3).toISOString() }); await q(`UPDATE web_push_broadcasts SET scheduled_at=NULL WHERE id=$1`, [s6.broadcast_id]); let left = [], x; do { x = await one('SELECT web_push_offer__prepare($1,5)', [s6.broadcast_id]); left.push(x); } while (x > 0 && left.length < 9);
b = await box(s6.broadcast_id); ok(left.join() === '9,4,0' && b.length === 13 && new Set(b.map((y) => y.content.body)).size === 12, 'prepared in parts: everyone once', left); await as(UA, `SELECT web_push_broadcast_cancel($1)`, [s6.broadcast_id]);
await db.exec(`CREATE OR REPLACE FUNCTION web_push_daily_cap(p UUID) RETURNS INT LANGUAGE sql AS 'SELECT 9999'`).catch(() => {});
// fixed offer; an offer without a code; a paused policy
const o2 = await offer({ name: 'Fifty', slug: 'fifty', offer_type: 'discount_fixed', offer_value: 50 }); const s7 = await send({ offer: { mode: 'fixed', offer_id: o2, policy_slug: '' } }); ok(s7.with_offer === 0 && s7.queued === 0 && await one('SELECT reserved_count FROM loyalty_offers WHERE id=$1', [o2]) === 0, 'an offer without a code never sends "Code " with nothing behind it', s7);
const s8 = await send({ content: { title: '{{offer_text}} for you', body: 'Today', click_url: undefined }, offer: { mode: 'fixed', offer_id: o2, policy_slug: '' } }); ok(s8.with_offer === 13 && (await box(s8.broadcast_id))[0].content.title === '₹50 off for you', 'a fixed offer goes to everyone who may have it', s8);
const s9 = await send({ at: new Date(Date.now() + 86400e3).toISOString() }); await q(`UPDATE offer_decision_policies SET status='paused' WHERE id=$1`, [pol]); await q(`UPDATE web_push_broadcasts SET scheduled_at=now() WHERE id=$1`, [s9.broadcast_id]); await q('SELECT web_push_offer_tick()');
ok(/not live/.test(await one(`SELECT result->>'problem' FROM web_push_broadcasts WHERE id=$1`, [s9.broadcast_id])) && (await box(s9.broadcast_id)).length === 0, 'the policy was paused: nothing goes out and the reason is kept'); await q(`UPDATE offer_decision_policies SET status='active' WHERE id=$1`, [pol]);
// refusals and access
await refused(send({ content: { title: '{{gender}}' } }), 'unknown token', /not known/); await refused(send({ content: { title: 'Hi {{first_name}}' } }), 'a name without a replacement', /name is unknown/); await refused(send({ content: { icon_url: 'https://x/{{voucher_code}}' } }), 'token in another field', /title, the text and the link/);
await refused(send({ offer: { without_offer: 'plain', plain: {} } }), 'plain message without a title'); await refused(send({ offer: { policy_slug: 'nope' } }), 'unknown policy'); await refused(send({}, UV), 'a viewer cannot send'); await refused(send({}, UB), 'another workspace cannot send');
await refused(as(UB, `SELECT web_push_offer_preview($1,$2,$3,$4)`, [A, P, C, O]), 'nor preview'); await refused(as(UA, 'SELECT web_push_offer_tick()'), 'the jobs are server only', /permission denied/); await refused(as(UA, `SELECT decision_message_link($1,$2,'[]')`, [A, P]), 'links are server only', /permission denied/); await refused(as(UA, 'SELECT * FROM web_push_offer_targets'), 'and the work table', /permission denied/);
ok(await one(`SELECT decision_message_link($1,$2,$3)`, [B, P, [{ message_id: 'm1', decision_id: d.id }]]) === 0, 'a decision of another workspace cannot be linked');
const old = (await as(UA, `SELECT web_push_broadcast_send($1,$2,$3,'Old','{"title":"Hello"}','{}') r`, [A, P, key()]))[0].r; ok(old.queued === 15 && (await one('SELECT offer FROM web_push_broadcasts WHERE id=$1', [old.broadcast_id])) === null, 'a normal broadcast works as before', old);
t.done('204');
