// Decision Engine step (decision_engine): D-050, plan D-044 S6.
//
// Picks the best offer per person with an Offers decision policy (offer_decision_policies, in the database).
// Same ranking as public.decide_best_offer (sql/47): same candidate filters, the same score per strategy, the
// policy's links and boosts, holdout and fallback offer. On top of that it applies each offer's own targeting,
// which decide_best_offer skips: eligibility rules (offers editor, lib/offer-eligibility.ts) and the audience limit.
// Everything is read with the service role, so every query is scoped to the run's workspace, and each person is
// looked up in this workspace's customers (an id from another workspace gets no offer).
// Real runs record each decision in offer_decision_log (frequency caps read it); tests and previews record nothing.

import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';

type Row = Record<string, unknown>;
type Ctx = {
  supabase: SupabaseClient;
  tenantId: string;
  environment: string;
  runId: string;
  run?: { runMode: string };
  log: (level: 'debug' | 'info' | 'warn' | 'error', message: string, nodeId?: string) => Promise<void>;
};

export type Offer = {
  id: string; name: string; slug: string; offer_type: string; offer_value: number; priority: number;
  channel: string; placement: string; starts_at: string | null; ends_at: string | null;
  budget_total: number | null; budget_spent: number; max_redemptions: number | null; redemption_count: number;
  min_purchase: number | null; required_tier_slug: string | null; frequency_cap_hours: number | null;
  audience_id: string | null; eligibility_rules: unknown; expected_lift: number; margin_impact: number;
  propensity_weight: number; image_url?: string | null;
};
export type Policy = {
  id: string; slug: string; name: string; strategy: string; channel: string; placement: string;
  fallback_offer_id: string | null; settings: Row;
};
export type Person = Row & { id: string; loyalty_tier_slug?: string | null };
export type Decision =
  | { kind: 'offer'; offer: Offer; score: number; fallback: boolean; candidates: Array<{ offer_id: string; score: number }> }
  | { kind: 'holdout' }
  | { kind: 'none'; reason: string };

const OD_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const odTxt = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim());
const num = (v: unknown, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const odChunks = <T>(a: T[], n: number) => { const o: T[][] = []; for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n)); return o; };

// ─── Offer eligibility (same rules as apps/web/src/lib/offer-eligibility.ts) ──

type Rule = { field: string; operator: string; value: string };
const NUMBER_FIELDS = new Set(['loyalty_points', 'lifetime_points']);
const DATE_FIELDS = new Set(['created_at']);

export function matchesOfferRule(rule: Rule, ctx: Row): boolean {
  const raw = ctx[rule.field];
  switch (rule.operator) {
    case 'is_set': return raw != null && raw !== '';
    case 'is_not_set': return raw == null || raw === '';
    case 'is_true': return raw === true;
    case 'is_false': return raw === false;
  }
  if (raw == null) return false;
  if (NUMBER_FIELDS.has(rule.field)) {
    const a = Number(raw), b = Number(rule.value);
    if (Number.isNaN(a) || Number.isNaN(b)) return false;
    return ({ eq: a === b, neq: a !== b, gt: a > b, gte: a >= b, lt: a < b, lte: a <= b } as Record<string, boolean>)[rule.operator] ?? false;
  }
  if (DATE_FIELDS.has(rule.field)) {
    const a = new Date(String(raw)).getTime(), b = new Date(rule.value).getTime();
    if (Number.isNaN(a) || Number.isNaN(b)) return false;
    return rule.operator === 'gte' ? a >= b : a <= b;
  }
  const a = String(raw).toLowerCase(), b = String(rule.value).toLowerCase();
  return ({ eq: a === b, neq: a !== b, contains: a.includes(b) } as Record<string, boolean>)[rule.operator] ?? false;
}

/** Offer rules are stored as [{ match }, ...rules]. No rules = open to everyone. */
export function passesOfferRules(stored: unknown, ctx: Row): boolean {
  const raw = Array.isArray(stored) ? stored : [];
  const match = (raw.find((r) => r && typeof r === 'object' && 'match' in (r as Row)) as { match?: string } | undefined)?.match ?? 'all';
  const rules = raw.filter((r) => r && typeof r === 'object' && 'field' in (r as Row)) as Rule[];
  if (!rules.length) return true;
  return match === 'any' ? rules.some((r) => matchesOfferRule(r, ctx)) : rules.every((r) => matchesOfferRule(r, ctx));
}

// ─── Ranking (mirrors decide_best_offer, sql/47) ──────────────────────────────

/** Offers that pass the policy-wide filters (status/dates already applied by the query). */
export function policyCandidates(offers: Offer[], links: Map<string, number>, s: { channel: string; placement: string }, now = new Date()): Offer[] {
  const t = now.getTime();
  return offers.filter((o) =>
    (!o.starts_at || new Date(o.starts_at).getTime() <= t) &&
    (!o.ends_at || new Date(o.ends_at).getTime() >= t) &&
    (s.channel === 'any' || ['any', 'all', s.channel].includes(o.channel)) &&
    (s.placement === 'any' || ['any', s.placement].includes(o.placement)) &&
    (o.budget_total == null || num(o.budget_spent) < num(o.budget_total)) &&
    (o.max_redemptions == null || num(o.redemption_count) < num(o.max_redemptions)) &&
    (links.size === 0 || links.has(o.id)));
}

export function offerScore(o: Offer, policy: Policy, boost: number, propensityCtx: number, rnd: () => number = Math.random): number {
  const st = policy.settings ?? {};
  const vw = num(st.value_weight, 0.4), mw = num(st.margin_weight, 0.3), pw = num(st.propensity_weight, 0.3);
  const value = num(o.offer_value) * (1 + num(o.expected_lift) / 100);
  const margin = num(o.margin_impact);
  const propensity = num(o.propensity_weight, 1) * propensityCtx;
  const pri = num(o.priority, 50);
  switch (policy.strategy) {
    case 'highest_value': return value + pri;
    case 'margin_aware': return value - margin + pri * 0.5;
    case 'explore_exploit': return value + rnd() * 20;
    case 'personalized': return value * propensity + boost + pri;
    default: return value * vw + propensity * 10 * pw - margin * mw + boost + pri;
  }
}

export type PersonInputs = {
  person: Person;
  cartValue: number;
  propensity: number;
  /** offer ids this person won within each offer's frequency cap */
  recentWins: Set<string>;
  /** audience ids this person belongs to */
  audiences: Set<string>;
};

export function decideFor(
  p: PersonInputs, policy: Policy, candidates: Offer[], links: Map<string, number>, fallback: Offer | null,
  rnd: () => number = Math.random,
): Decision {
  const holdout = num(policy.settings?.holdout_percent, 0);
  if (holdout > 0 && rnd() * 100 < holdout) return { kind: 'holdout' };
  const tier = odTxt(p.person.loyalty_tier_slug).toLowerCase();
  const scored: Array<{ offer: Offer; score: number }> = [];
  for (const o of candidates) {
    if (o.min_purchase != null && p.cartValue < num(o.min_purchase)) continue;
    if (o.required_tier_slug && o.required_tier_slug.toLowerCase() !== tier) continue;
    if (o.frequency_cap_hours != null && p.recentWins.has(o.id)) continue;
    if (o.audience_id && !p.audiences.has(o.audience_id)) continue;
    if (!passesOfferRules(o.eligibility_rules, p.person)) continue;
    scored.push({ offer: o, score: Math.round(offerScore(o, policy, links.get(o.id) ?? 0, p.propensity, rnd) * 100) / 100 });
  }
  scored.sort((a, b) => b.score - a.score || num(b.offer.priority) - num(a.offer.priority));
  const top = scored.slice(0, 5).map((s) => ({ offer_id: s.offer.id, score: s.score }));
  if (scored.length) return { kind: 'offer', offer: scored[0].offer, score: scored[0].score, fallback: false, candidates: top };
  if (fallback) return { kind: 'offer', offer: fallback, score: 0, fallback: true, candidates: [] };
  return { kind: 'none', reason: 'no_eligible_offer' };
}

// ─── Step settings ────────────────────────────────────────────────────────────

export function decisionSettings(c: Row) {
  const policy = odTxt(c.policy_slug ?? c.policy);
  if (!policy) throw new Error('Decision Engine: pick the offer decision policy (Offers → Decision policies)');
  return {
    policy,
    channel: odTxt(c.channel) || '',
    placement: odTxt(c.placement) || '',
    idField: odTxt(c.customer_field) || 'customer_id',
    cartField: odTxt(c.cart_value_field),
    propensityField: odTxt(c.propensity_field),
    prefix: odTxt(c.output_prefix) || 'offer_',
  };
}

const OFFER_COLS = 'id, name, slug, offer_type, offer_value, priority, channel, placement, starts_at, ends_at, budget_total, budget_spent, max_redemptions, redemption_count, min_purchase, required_tier_slug, frequency_cap_hours, audience_id, eligibility_rules, expected_lift, margin_impact, propensity_weight, image_url';
const PERSON_COLS = 'id, email, mobile, first_name, last_name, city, state, country, pincode, gender, status, consent_email, consent_sms, consent_whatsapp, created_at';

export async function runDecisionStep(ctx: Ctx, node: { id: string; config: Row }, input: { rows: Row[]; truncated: boolean }) {
  const s = decisionSettings(node.config ?? {});
  const db = ctx.supabase;
  const T = ctx.tenantId, E = ctx.environment;

  const { data: pol } = await db.from('offer_decision_policies')
    .select('id, slug, name, strategy, channel, placement, fallback_offer_id, settings, status')
    .eq('tenant_id', T).eq('environment', E).eq('slug', s.policy).maybeSingle();
  if (!pol) throw new Error(`Decision Engine: policy "${s.policy}" was not found in this workspace`);
  if ((pol as Row).status !== 'active') throw new Error(`Decision Engine: policy "${s.policy}" is not active`);
  const policy = pol as unknown as Policy;
  const channel = s.channel || odTxt(policy.channel) || 'any';
  const placement = s.placement || odTxt(policy.placement) || 'any';

  const { data: linkRows } = await db.from('offer_policy_links').select('offer_id, boost_score').eq('policy_id', policy.id);
  const links = new Map(((linkRows ?? []) as Row[]).map((l) => [odTxt(l.offer_id), num(l.boost_score)]));
  const { data: offerRows } = await db.from('loyalty_offers').select(OFFER_COLS)
    .eq('tenant_id', T).eq('environment', E).eq('status', 'active');
  const candidates = policyCandidates((offerRows ?? []) as Offer[], links, { channel, placement });
  let fallback: Offer | null = null;
  if (policy.fallback_offer_id) {
    const { data: fb } = await db.from('loyalty_offers').select(OFFER_COLS)
      .eq('tenant_id', T).eq('environment', E).eq('id', policy.fallback_offer_id).maybeSingle();
    fallback = (fb as Offer | null) ?? null;
  }

  // People: the row's customer id, looked up in this workspace.
  const idOf = (r: Row) => odTxt(r[s.idField] ?? r.customer_id ?? r.id);
  const ids = [...new Set(input.rows.map(idOf).filter((v) => OD_UUID.test(v)))];
  const people = new Map<string, Person>();
  const audiences = new Map<string, Set<string>>();
  const wins = new Map<string, Set<string>>();
  const capHours = Math.max(0, ...candidates.map((o) => num(o.frequency_cap_hours, 0)));
  const audienceIds = [...new Set(candidates.map((o) => o.audience_id).filter(Boolean) as string[])];
  const needsTier = candidates.some((o) => o.required_tier_slug) || candidates.some((o) => JSON.stringify(o.eligibility_rules ?? '').includes('loyalty_'));
  for (const chunk of odChunks(ids, 200)) {
    const { data: ppl } = await db.from('customers').select(PERSON_COLS).eq('tenant_id', T).eq('environment', E).in('id', chunk);
    for (const p of (ppl ?? []) as Person[]) people.set(p.id, { ...p });
    const found = chunk.filter((id) => people.has(id));
    if (!found.length) continue;
    if (needsTier) {
      const { data: lm } = await db.from('loyalty_members')
        .select('customer_id, points_balance, lifetime_points, status, loyalty_tiers(slug)')
        .eq('tenant_id', T).eq('environment', E).in('customer_id', found);
      for (const m of (lm ?? []) as Row[]) {
        const p = people.get(odTxt(m.customer_id));
        if (!p) continue;
        const tierRel = m.loyalty_tiers as Row | Row[] | null;
        const tier = Array.isArray(tierRel) ? tierRel[0] : tierRel;
        Object.assign(p, { loyalty_points: m.points_balance, lifetime_points: m.lifetime_points, loyalty_status: m.status, loyalty_tier_slug: tier?.slug ?? null });
      }
    }
    if (audienceIds.length) {
      const { data: cm } = await db.from('cohort_members').select('cohort_id, customer_id')
        .eq('tenant_id', T).in('cohort_id', audienceIds).in('customer_id', found);
      for (const m of (cm ?? []) as Row[]) {
        const k = odTxt(m.customer_id);
        (audiences.get(k) ?? audiences.set(k, new Set()).get(k)!).add(odTxt(m.cohort_id));
      }
    }
    if (capHours > 0) {
      const since = new Date(Date.now() - capHours * 3600_000).toISOString();
      const { data: log } = await db.from('offer_decision_log').select('customer_id, winner_offer_id, created_at')
        .eq('tenant_id', T).in('customer_id', found).gte('created_at', since);
      const capOf = new Map(candidates.map((o) => [o.id, num(o.frequency_cap_hours, 0)]));
      for (const l of (log ?? []) as Row[]) {
        const offer = odTxt(l.winner_offer_id);
        const cap = capOf.get(offer);
        if (!cap || new Date(String(l.created_at)).getTime() < Date.now() - cap * 3600_000) continue;
        const k = odTxt(l.customer_id);
        (wins.get(k) ?? wins.set(k, new Set()).get(k)!).add(offer);
      }
    }
  }

  const offerOut: Row[] = [], noOffer: Row[] = [], holdout: Row[] = [];
  const logRows: Row[] = [];
  const decided = new Map<string, Decision>(); // one decision per person per run
  const P = s.prefix;
  for (const r of input.rows) {
    const id = idOf(r);
    const person = people.get(id);
    if (!person) { noOffer.push({ ...r, [`${P}reason`]: 'no_profile' }); continue; }
    let d = decided.get(id);
    if (!d) {
      d = decideFor({
        person,
        cartValue: s.cartField ? num(r[s.cartField]) : 0,
        propensity: s.propensityField ? num(r[s.propensityField], 1) : 1,
        recentWins: wins.get(id) ?? new Set(),
        audiences: audiences.get(id) ?? new Set(),
      }, policy, candidates, links, fallback);
      decided.set(id, d);
      if (d.kind === 'offer') {
        logRows.push({
          tenant_id: T, environment: E, policy_id: policy.id, customer_id: id, placement, channel,
          context: { source: 'workflow', run_id: ctx.runId, step_id: node.id }, candidates: d.candidates,
          winner_offer_id: d.offer.id, score_breakdown: { strategy: policy.strategy, fallback: d.fallback, score: d.score },
          strategy: policy.strategy,
        });
      }
    }
    if (d.kind === 'holdout') holdout.push({ ...r, [`${P}reason`]: 'holdout' });
    else if (d.kind === 'none') noOffer.push({ ...r, [`${P}reason`]: d.reason });
    else offerOut.push({
      ...r,
      [`${P}id`]: d.offer.id, [`${P}name`]: d.offer.name, [`${P}slug`]: d.offer.slug, [`${P}type`]: d.offer.offer_type,
      [`${P}value`]: d.offer.offer_value, [`${P}image_url`]: d.offer.image_url ?? null, [`${P}score`]: d.score,
      [`${P}fallback`]: d.fallback,
    });
  }

  const recording = !['preview', 'dry_run'].includes(ctx.run?.runMode ?? '');
  if (recording) {
    for (const chunk of odChunks(logRows, 500)) {
      const { error } = await db.from('offer_decision_log').insert(chunk);
      if (error) await ctx.log('warn', `Decisions were made but not all were recorded (frequency caps may not see them): ${error.message}`, node.id);
    }
  }
  await ctx.log('info',
    `Policy "${policy.name || policy.slug}" (${policy.strategy}): ${offerOut.length} with an offer, ${noOffer.length} without, ${holdout.length} in holdout · ${candidates.length} offer(s) considered${recording ? '' : ' · test run: decisions not recorded'}`,
    node.id);

  return {
    out: { rows: offerOut, truncated: input.truncated },
    branches: {
      offer: { rows: offerOut, truncated: input.truncated },
      no_offer: { rows: noOffer, truncated: input.truncated },
      holdout: { rows: holdout, truncated: input.truncated },
    },
    recordsIn: input.rows.length,
    recordsOut: offerOut.length,
    recordsFailed: 0,
    checkpoint: { policy: policy.slug, offered: offerOut.length, no_offer: noOffer.length, holdout: holdout.length },
  };
}
