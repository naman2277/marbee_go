// Run: node --test apps/web/tests/offer-decide.test.ts
// D-050 (plan D-044 S6): Decision Engine step picks the best offer per person with an Offers decision policy.
// Score formulas mirror public.decide_best_offer (sql/47); offers' own eligibility rules and audience apply too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decideFor, decisionSettings, matchesOfferRule, offerScore, passesOfferRules, policyCandidates,
  type Offer, type Policy,
} from '../../../supabase/functions/pipeline-run-worker/offer-decide.ts';
import { getExecutor, type ExecContext } from '../../../supabase/functions/pipeline-run-worker/executors.ts';
import { NOT_ON_SERVER_YET } from '../../../supabase/functions/pipeline-run-worker/step-catalog.ts';
import type { GNode } from '../../../supabase/functions/pipeline-run-worker/graph.ts';

type Row = Record<string, unknown>;
const offer = (o: Partial<Offer>): Offer => ({
  id: 'o', name: 'O', slug: 'o', offer_type: 'discount_percent', offer_value: 10, priority: 50, channel: 'any', placement: 'any',
  starts_at: null, ends_at: null, budget_total: null, budget_spent: 0, max_redemptions: null, redemption_count: 0,
  min_purchase: null, required_tier_slug: null, frequency_cap_hours: null, audience_id: null, eligibility_rules: [],
  expected_lift: 0, margin_impact: 0, propensity_weight: 1, ...o,
});
const policy = (p: Partial<Policy> = {}): Policy => ({
  id: 'pol', slug: 'best', name: 'Best', strategy: 'highest_value', channel: 'any', placement: 'any', fallback_offer_id: null,
  settings: { holdout_percent: 0 }, ...p,
});
const person = (extra: Row = {}) => ({ person: { id: 'c1', city: 'Pune', ...extra }, cartValue: 0, propensity: 1, recentWins: new Set<string>(), audiences: new Set<string>() });

const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);
test('scores match decide_best_offer per strategy', () => {
  const o = offer({ offer_value: 100, expected_lift: 10, margin_impact: 5, priority: 40, propensity_weight: 2 });
  near(offerScore(o, policy({ strategy: 'highest_value' }), 0, 1), 110 + 40);
  assert.ok(Math.abs(offerScore(o, policy({ strategy: 'margin_aware' }), 0, 1) - (110 - 5 + 20)) < 1e-9);
  near(offerScore(o, policy({ strategy: 'personalized' }), 3, 1.5), 110 * 3 + 3 + 40);
  near(offerScore(o, policy({ strategy: 'explore_exploit' }), 0, 1, () => 0.5), 110 + 10);
  const bal = offerScore(o, policy({ strategy: 'balanced', settings: { value_weight: 0.4, margin_weight: 0.3, propensity_weight: 0.3 } }), 2, 1);
  assert.ok(Math.abs(bal - (110 * 0.4 + 2 * 10 * 0.3 - 5 * 0.3 + 2 + 40)) < 1e-9);
});

test('policy filters: dates, channel, placement, budget, redemptions, policy links', () => {
  const now = new Date('2026-12-10T00:00:00Z');
  const offers = [
    offer({ id: 'ok' }),
    offer({ id: 'future', starts_at: '2027-01-01T00:00:00Z' }),
    offer({ id: 'ended', ends_at: '2026-12-01T00:00:00Z' }),
    offer({ id: 'sms', channel: 'sms' }),
    offer({ id: 'cart', placement: 'cart' }),
    offer({ id: 'spent', budget_total: 100, budget_spent: 100 }),
    offer({ id: 'maxed', max_redemptions: 5, redemption_count: 5 }),
  ];
  assert.deepEqual(policyCandidates(offers, new Map(), { channel: 'email', placement: 'homepage' }, now).map((o) => o.id), ['ok']);
  assert.deepEqual(policyCandidates(offers, new Map(), { channel: 'any', placement: 'any' }, now).map((o) => o.id), ['ok', 'sms', 'cart']);
  assert.deepEqual(policyCandidates(offers, new Map([['sms', 0]]), { channel: 'any', placement: 'any' }, now).map((o) => o.id), ['sms']);
});

test('per-person targeting: min purchase, tier, frequency cap, audience, eligibility rules; holdout; fallback', () => {
  const pol = policy();
  const links = new Map<string, number>();
  const big = offer({ id: 'big', offer_value: 500, min_purchase: 1000 });
  const gold = offer({ id: 'gold', offer_value: 400, required_tier_slug: 'Gold' });
  const capped = offer({ id: 'capped', offer_value: 300, frequency_cap_hours: 24 });
  const vip = offer({ id: 'vip', offer_value: 200, audience_id: 'aud-vip' });
  const pune = offer({ id: 'pune', offer_value: 100, eligibility_rules: [{ match: 'all' }, { field: 'city', operator: 'eq', value: 'pune' }] });
  const all = [big, gold, capped, vip, pune];
  const pick = (p: ReturnType<typeof person>) => { const d = decideFor(p, pol, all, links, null, () => 0.99); return d.kind === 'offer' ? d.offer.id : d.kind; };
  const base = person();
  base.recentWins.add('capped');
  assert.equal(pick(base), 'pune');
  assert.equal(pick({ ...base, cartValue: 1500 }), 'big');
  assert.equal(pick({ ...base, person: { ...base.person, loyalty_tier_slug: 'gold' } }), 'gold');
  assert.equal(pick({ ...base, audiences: new Set(['aud-vip']) }), 'vip');
  assert.equal(pick(person()), 'capped', 'no recent win → cap does not apply');
  const nobody = { ...base, person: { id: 'c2', city: 'Goa' } };
  assert.equal(pick(nobody), 'none');
  const fb = decideFor(nobody, pol, all, links, offer({ id: 'fb' }), () => 0.99);
  assert.equal(fb.kind === 'offer' && fb.fallback && fb.offer.id, 'fb');
  assert.equal(decideFor(base, policy({ settings: { holdout_percent: 10 } }), all, links, null, () => 0.05).kind, 'holdout');
});

test('eligibility rules match the offers editor', () => {
  assert.equal(matchesOfferRule({ field: 'loyalty_points', operator: 'gte', value: '100' }, { loyalty_points: 150 }), true);
  assert.equal(matchesOfferRule({ field: 'created_at', operator: 'lte', value: '2026-01-01' }, { created_at: '2025-06-01' }), true);
  assert.equal(matchesOfferRule({ field: 'consent_email', operator: 'is_true', value: '' }, { consent_email: true }), true);
  assert.equal(matchesOfferRule({ field: 'email', operator: 'contains', value: '@ACME' }, { email: 'a@acme.com' }), true);
  assert.equal(matchesOfferRule({ field: 'city', operator: 'eq', value: 'pune' }, {}), false);
  assert.equal(passesOfferRules([{ match: 'any' }, { field: 'city', operator: 'eq', value: 'x' }, { field: 'city', operator: 'eq', value: 'pune' }], { city: 'Pune' }), true);
  assert.equal(passesOfferRules([], {}), true);
  assert.throws(() => decisionSettings({}), /pick the offer decision policy/);
});

/** Minimal database: eq / in / gte filters, maybeSingle, insert recorded. */
function decideDb(tables: Record<string, Row[]>) {
  const inserts: Row[] = [];
  return {
    inserts,
    client: {
      from(table: string) {
        const f: Array<(r: Row) => boolean> = [];
        const rows = () => (tables[table] ?? []).filter((r) => f.every((x) => x(r)));
        const q: Record<string, unknown> = {};
        Object.assign(q, {
          select: () => q,
          eq: (c: string, v: unknown) => { f.push((r) => r[c] === v); return q; },
          in: (c: string, vs: unknown[]) => { f.push((r) => vs.includes(r[c])); return q; },
          gte: (c: string, v: string) => { f.push((r) => String(r[c]) >= v); return q; },
          maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
          insert: async (r: Row[]) => { inserts.push(...r); return { error: null }; },
          then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: rows(), error: null }).then(ok),
        });
        return q;
      },
    },
  };
}

const C1 = '11111111-1111-4111-8111-111111111111';
const C2 = '22222222-2222-4222-8222-222222222222';
const OTHER = '99999999-9999-4999-8999-999999999999';
const seedDb = () => decideDb({
  offer_decision_policies: [
    { id: 'pol', tenant_id: 't1', environment: 'production', slug: 'best', name: 'Best', strategy: 'highest_value', channel: 'any', placement: 'any', fallback_offer_id: null, settings: { holdout_percent: 0 }, status: 'active' },
    { id: 'pol2', tenant_id: 't2', environment: 'production', slug: 'theirs', name: 'T', strategy: 'highest_value', status: 'active', settings: {} },
    { id: 'pol3', tenant_id: 't1', environment: 'production', slug: 'draft', name: 'D', strategy: 'balanced', status: 'draft', settings: {} },
  ],
  offer_policy_links: [],
  loyalty_offers: [
    { ...offer({ id: 'o-pune', name: 'Pune 20', offer_value: 20, eligibility_rules: [{ field: 'city', operator: 'eq', value: 'Pune' }] }), tenant_id: 't1', environment: 'production', status: 'active' },
    { ...offer({ id: 'o-t2', name: 'Other workspace', offer_value: 999 }), tenant_id: 't2', environment: 'production', status: 'active' },
  ],
  customers: [
    { id: C1, tenant_id: 't1', environment: 'production', city: 'Pune' },
    { id: C2, tenant_id: 't1', environment: 'production', city: 'Goa' },
    { id: OTHER, tenant_id: 't2', environment: 'production', city: 'Pune' },
  ],
});
const run = (db: ReturnType<typeof decideDb>, config: Row, rows: Row[], runMode = 'full') => {
  const logs: string[] = [];
  const ctx = { supabase: db.client, tenantId: 't1', environment: 'production', runId: 'r1', run: { runMode }, log: async (_l: string, m: string) => { logs.push(m); } } as unknown as ExecContext;
  const node = { id: 'n_dec', type: 'decision_engine', label: 'Decide', config, disabled: false } as GNode;
  return { logs, res: getExecutor('decision_engine')!(ctx, node, { rows, truncated: false }) };
};

test('step: offers only from this workspace, unknown people get no offer, decisions recorded on real runs only', async () => {
  const db = seedDb();
  const { res, logs } = run(db, { policy_slug: 'best' }, [{ customer_id: C1 }, { customer_id: C2 }, { customer_id: OTHER }]);
  const r = await res;
  assert.deepEqual(r.branches!.offer.rows.map((x) => [x.customer_id, x.offer_id, x.offer_name]), [[C1, 'o-pune', 'Pune 20']]);
  assert.deepEqual(r.branches!.no_offer.rows.map((x) => [x.customer_id, x.offer_reason]), [[C2, 'no_eligible_offer'], [OTHER, 'no_profile']]);
  assert.equal(db.inserts.length, 1);
  assert.equal(db.inserts[0].tenant_id, 't1');
  assert.equal(db.inserts[0].winner_offer_id, 'o-pune');
  assert.match(logs[0], /1 with an offer, 2 without/);
  const preview = seedDb();
  await run(preview, { policy_slug: 'best' }, [{ customer_id: C1 }], 'preview').res;
  assert.equal(preview.inserts.length, 0, 'tests record nothing');
});

test('step refuses a missing, other-workspace or inactive policy; runs on the server now', async () => {
  await assert.rejects(run(seedDb(), { policy_slug: 'theirs' }, []).res, /was not found in this workspace/);
  await assert.rejects(run(seedDb(), { policy_slug: 'draft' }, []).res, /is not active/);
  assert.equal(NOT_ON_SERVER_YET.includes('decision_engine'), false);
});
