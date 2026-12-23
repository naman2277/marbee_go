// The golden set: written customer cases with the expected decision. Cases: _golden_cases.mjs. `--md` also writes the table of the report.
// Run: node supabase/tests/sql/205_golden_set.test.mjs
import { writeFileSync } from 'node:fs';
import { setup, reporter, A, B, UA } from './_loyalty_harness.mjs';
import { CASES, OFFERS } from './_golden_cases.mjs';
const t = reporter(); const P = 'production'; const { db, as, q, one } = await setup({ twice: false });
const TIERS = [['bronze', 0], ['silver', 500], ['gold', 2000]];
await db.exec(`INSERT INTO audience_semantic_roles (tenant_id, environment, role, event_type, amount_property) VALUES ('${A}','${P}','purchase','order','total') ON CONFLICT DO NOTHING;
  INSERT INTO loyalty_programs (id, tenant_id, environment, name, slug, status, settings) VALUES ('cccccccc-0000-0000-0000-000000000001','${A}','${P}','Club','club-golden','active','{"point_value":0.5}')`);
for (const [s, m] of TIERS) await q(`INSERT INTO loyalty_tiers (program_id, tenant_id, environment, name, slug, min_points) VALUES ('cccccccc-0000-0000-0000-000000000001','${A}','${P}',initcap($1::text),$1,$2)`, [s, m]);
const AUD = { own: 'dddddddd-0000-0000-0000-000000000001', other: 'dddddddd-0000-0000-0000-000000000002' };
for (const k of Object.keys(AUD)) await q(`INSERT INTO audiences (id, tenant_id, environment, name, slug, schema_slug) VALUES ($1,$2,$3,$4,$4,'customers')`, [AUD[k], A, P, 'golden-' + k]);
const day = (n) => new Date(Date.now() + n * 864e5).toISOString();

async function customer(c, tenant = A) {
  const id = await one(`INSERT INTO customers (tenant_id, environment, email, mobile, city, gender, consent_email) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [tenant, P, c.email === undefined ? 'golden@test.example' : c.email, c.mobile ?? null, c.city ?? null, c.gender ?? null, c.consent ?? true]);
  if (c.n !== undefined) await q(`INSERT INTO customer_metrics (tenant_id, environment, customer_id, orders, revenue, first_purchase_at, last_purchase_at, computed_at) VALUES ($1,$2,$3,$4,$5,current_date-$6::int,current_date-$7::int,now())`,
    [tenant, P, id, c.n, c.n * (c.avg ?? 0), c.first ?? null, c.last ?? null]);
  if (c.excluded) await q(`INSERT INTO exclusions (tenant_id, environment, customer_id, channel, reason, start_date, end_date) VALUES ($1,$2,$3,$4,'golden',current_date-30,$5)`, [tenant, P, id, c.excluded === 'email' ? 'email' : null, c.excluded === 'ended' ? day(-3).slice(0, 10) : null]);
  if (c.push) await q(`INSERT INTO web_push_subscribers (tenant_id, environment, customer_id, fcm_token, permission_status, subscription_status) VALUES ($1,$2,$3,'tok-golden','granted',$4)`, [tenant, P, id, c.push]);
  if (c.used) { const k = await one(`INSERT INTO coupon_campaigns (tenant_id, environment, name, code_pattern, discount_type, discount_value, status) VALUES ($1,$2,'old','OLD','percentage',5,'active') RETURNING id`, [tenant, P]);
    for (let i = 0; i < c.used; i++) await q(`INSERT INTO voucher_redemptions (tenant_id, environment, campaign_id, code, customer_id, order_ref, created_at) VALUES ($1,$2,$3,'OLD'||$4,$5,'o'||$4,now()-interval '130 days')`, [tenant, P, k, String(i), id]); }
  if (c.member) { const m = c.member; const tier = [...TIERS].reverse().find((x) => m.life >= x[1])[0];
    const mid = await one(`INSERT INTO loyalty_members (tenant_id, environment, program_id, customer_id, tier_id, points_balance, lifetime_points, status) SELECT $1,$2,program_id,$3,id,$4,$5,$6 FROM loyalty_tiers WHERE slug=$7 AND program_id='cccccccc-0000-0000-0000-000000000001' RETURNING id`, [tenant, P, id, m.points, m.life, m.status ?? 'active', tier]);
    if (m.expiring) await q(`INSERT INTO loyalty_points_ledger (tenant_id, environment, program_id, member_id, customer_id, entry_type, points, remaining, balance_after, expires_at, idempotency_key) VALUES ($1,$2,'cccccccc-0000-0000-0000-000000000001',$3,$4,'earn',$5,$5,$6,$7,'g')`, [tenant, P, mid, id, m.expiring, m.points, day(m.in ?? 10)]); }
  if (c.inAudience) await q(`INSERT INTO cohort_members (cohort_id, cohort_slug, tenant_id, environment, customer_id) VALUES ($1,'own',$2,$3,$4)`, [AUD.own, tenant, P, id]);
  if (c.deleted) await q(`UPDATE customers SET deleted_at = now() WHERE id=$1`, [id]);
  return id;
}

async function run(x) {
  const names = {}, cust = await customer(x.c, x.otherWorkspace ? B : A);
  if (x.c.twin) await customer({ email: x.c.email, excluded: 'all' }, B);
  for (const e of x.offers) {
    const [base, over] = Array.isArray(e) ? e : [e, {}]; const { voucher: v0, ...o } = OFFERS[base]; const { as: label = base, spent, uses, voucher: v1, audience, starts_at, ends_at, ...rest } = over;
    const pay = { name: label, slug: label.toLowerCase(), status: 'active', channel: 'any', placement: 'any', ...o, ...rest, ...(starts_at !== undefined ? { starts_at: day(starts_at) } : {}), ...(ends_at !== undefined ? { ends_at: day(ends_at) } : {}) };
    const id = await one(`SELECT upsert_loyalty_offer($1,$2,NULL,$3)`, [A, P, pay]); names[id] = label;
    if (audience) await q(`UPDATE loyalty_offers SET audience_id=$2 WHERE id=$1`, [id, AUD[audience]]);
    if (spent || uses) await q(`UPDATE loyalty_offers SET budget_spent=$2, redemption_count=$3 WHERE id=$1`, [id, spent ?? 0, uses ?? 0]);
    if (v0) { const k = await one(`INSERT INTO coupon_campaigns (tenant_id, environment, name, code_pattern, discount_type, discount_value, status, code_source, valid_days) VALUES ($1,$2,'v','GV-','percentage',10,$3,$4,30) RETURNING id`, [A, P, v1?.status ?? 'active', v1?.code_source ?? 'marbee']);
      await q(`UPDATE loyalty_offers SET voucher_campaign_id=$2 WHERE id=$1`, [id, k]);
      if (x.c.usedVoucher) { const cd = await one(`SELECT code FROM voucher__issue($1,$2,$3,$4,'g')`, [A, P, k, [cust]]); await q(`SELECT voucher_redeem($1,$2,$3,'g1',1000,$4)`, [A, P, cd, cust]); } }
  }
  const { settings, ...pr } = x.policy ?? {};
  const pid = await one(`SELECT decision_policy_save($1,$2,NULL,$3)`, [A, P, { name: 'golden', status: 'active', offer_ids: Object.keys(names), ...pr, settings: { exploration_rate: 0, margin_pct: 50, typical_order_value: 1000, ...(x.control ? { holdout_percent: 50 } : {}), ...settings } }]);
  if (x.control) for (let i = 0; i < 200 && (await one(`SELECT decision__bucket(holdout_salt,$2) FROM offer_decision_policies WHERE id=$1`, [pid, cust])) >= 5000; i++) await q(`UPDATE offer_decision_policies SET holdout_salt=gen_random_uuid()::text WHERE id=$1`, [pid]);
  let asked = cust;
  if (x.merged) { asked = await customer({ n: 1, avg: 100, last: 5, first: 5, email: 'dup@test.example' }); await as(UA, 'SELECT customer_merge($1,$2,$3,$4)', [A, P, cust, [asked]]); }
  const fixed = x.fixed && Object.keys(names).find((k) => names[k] === x.fixed);
  const call = (key) => one(`SELECT decide_action($1,$2,$3,$4,$5,$6)`, [A, P, fixed ? null : 'golden', asked, { channel: 'email', ...x.ctx, ...(fixed ? { offer_id: fixed } : {}) }, key]);
  for (let i = 0; i < (x.before ?? 0); i++) { await call('before' + i); await q(`UPDATE customer_decisions SET decided_at = now() - interval '1 hour' WHERE request_key=$1`, ['before' + i]); }
  const d = await call('golden'); const got = d.action === 'none' ? 'none' : d.offer ? names[d.offer.id] : d.action;
  const others = Object.fromEntries(d.others.map((o) => [names[o.arm.replace('offer:', '')] ?? o.arm, o.reason]));
  const bad = []; if (!(Array.isArray(x.want) ? x.want : [x.want]).includes(got)) bad.push(`gave ${got}`); if (x.why && d.reason !== x.why) bad.push(`reason ${d.reason}`);
  for (const [k, v] of Object.entries(x.not ?? {})) if (others[k] !== v && !(got === k)) bad.push(`${k}: ${others[k]} instead of ${v}`);
  if (x.code !== undefined && !!d.voucher_code !== x.code) bad.push(`code ${d.voucher_code}`); if (x.stage && d.stage !== x.stage) bad.push(`stage ${d.stage}`);
  return { got, why: d.reason_text + (Object.keys(x.not ?? {}).length ? `. ${Object.keys(x.not).map((k) => `${k}: ${d.others.find((o) => (names[o.arm.replace('offer:', '')] ?? o.arm) === k)?.reason_text ?? 'chosen'}`).join('. ')}` : ''), bad };
}

const rows = []; let hard = 0, hardOk = 0;
for (const [i, x] of CASES.entries()) {
  let r; await db.exec('BEGIN'); try { r = await run(x); } catch (e) { r = { got: 'error', why: e.message, bad: [e.message] }; } await db.exec('ROLLBACK');
  if (x.hard) { hard++; hardOk += !r.bad.length; }
  t.ok(!r.bad.length, `${String(i + 1).padStart(2)} ${x.hard ? 'RULE ' : ''}${x.who} -> ${r.got}`, r.bad.join('; '));
  rows.push(`| ${i + 1} | ${x.hard ? 'rule' : 'judgement'} | ${x.who} | ${[x.want].flat().join(' or ')} | ${r.got} | ${r.why.replace(/\|/g, '/')} | ${r.bad.length ? '**FAIL** ' + r.bad.join('; ') : 'pass'}${x.changed ? ' (expectation changed: ' + x.changed + ')' : ''} |`);
}
console.log(`${CASES.length} cases, rules ${hardOk} of ${hard}`);
if (process.argv.includes('--md')) writeFileSync(process.argv.at(-1), `| # | Type | Customer | Expected | Given | Reason given | Result |\n|---|---|---|---|---|---|---|\n${rows.join('\n')}\n`);
t.done('205 golden set');
