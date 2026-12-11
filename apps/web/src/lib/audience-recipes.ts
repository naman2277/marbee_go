// Recommended audiences (D-054 increment 6): ready audiences for online brands, written as the same builder rows
// Build audience edits. Each recipe names what it needs (a purchase event, a cart event, purchase history…) and is
// filled in with this workspace's own event names (audience_semantic_roles, sql/141). The server counts them all
// at once (audience_recommend_stats, sql/144). Pure code: no network, so node tests can load it.
import type { FilterCondition, FilterLogic, FilterRoot } from './schema-filters.ts';
import { describeRowRule } from './schema-expressions.ts';

export type RecipeGoal = 'Win back' | 'Retain' | 'Grow' | 'Convert' | 'Reach';
export type RecipeNeed = 'purchase' | 'cart' | 'view' | 'refund' | 'history';
export type RecipeChannel = 'email' | 'whatsapp' | 'sms' | 'web_push';

/** Event names this workspace uses for each role, plus whether purchase history (customer_metrics) exists. */
export type RecipeContext = {
  purchase?: string;
  add_to_cart?: string;
  product_viewed?: string;
  refund?: string;
  /** customer_metrics has buyers (the nightly job has run with a purchase role). */
  history: boolean;
};

export type AudienceRecipe = {
  key: string;
  name: string;
  description: string;
  goal: RecipeGoal;
  channel: RecipeChannel;
  needs: RecipeNeed[];
  rows: (ctx: Required<Omit<RecipeContext, 'history'>>) => FilterCondition[];
};

const NEED_WORDS: Record<RecipeNeed, string> = {
  purchase: 'purchase events',
  cart: 'add-to-cart events',
  view: 'product-view events',
  refund: 'refund events',
  history: 'purchase history',
};
export const CHANNEL_LABEL: Record<RecipeChannel, string> = { email: 'Email', whatsapp: 'WhatsApp', sms: 'SMS', web_push: 'Web push' };

// ---------------------------------------------------------------- row helpers
function cond(left: FilterCondition['left'], operator: FilterCondition['operator'], value: string, join?: FilterLogic): FilterCondition {
  return { type: 'condition', id: crypto.randomUUID(), join, left, operator, right: { kind: 'literal', value } };
}
const field = (f: string, op: FilterCondition['operator'], v: string, join?: FilterLogic) => cond({ kind: 'field', field: f }, op, v, join);
const did = (event: string, times: number, days: number | null, join?: FilterLogic) => cond({
  kind: 'rule',
  rule: { kind: 'event', event, performed: 'did', operator: 'count_gte', value: times, window: days ? { kind: 'last', value: days, unit: 'day' } : { kind: 'all_time' } },
}, 'equals', 'true', join);
const didNot = (event: string, days: number | null, join?: FilterLogic) => cond({
  kind: 'rule',
  rule: { kind: 'event', event, performed: 'did_not', operator: 'count_gte', value: 1, window: days ? { kind: 'last', value: days, unit: 'day' } : { kind: 'all_time' } },
}, 'equals', 'true', join);
const reach = (channel: RecipeChannel, join?: FilterLogic) => cond({ kind: 'rule', rule: { kind: 'reachable', channel } }, 'equals', 'true', join);
const segment = (...names: string[]) => names.map((n, i) => field('rfm_segment', 'equals', n, i ? 'or' : undefined));

// ---------------------------------------------------------------- recipes
export const AUDIENCE_RECIPES: AudienceRecipe[] = [
  { key: 'cart_abandoners_1d', name: 'Abandoned cart today', goal: 'Convert', channel: 'whatsapp', needs: ['cart', 'purchase'],
    description: 'Added to cart in the last day and did not buy. The fastest win: remind them now.',
    rows: (c) => [did(c.add_to_cart, 1, 1), didNot(c.purchase, 1, 'and')] },
  { key: 'cart_abandoners_7d', name: 'Abandoned cart this week', goal: 'Convert', channel: 'whatsapp', needs: ['cart', 'purchase'],
    description: 'Added to cart in the last 7 days without buying.',
    rows: (c) => [did(c.add_to_cart, 1, 7), didNot(c.purchase, 7, 'and')] },
  { key: 'browse_abandoners', name: 'Browsed but did not add to cart', goal: 'Convert', channel: 'web_push', needs: ['view', 'cart'],
    description: 'Viewed products in the last 7 days but added nothing to cart.',
    rows: (c) => [did(c.product_viewed, 1, 7), didNot(c.add_to_cart, 7, 'and')] },
  { key: 'engaged_not_buying', name: 'Engaged but not buying', goal: 'Convert', channel: 'web_push', needs: ['view', 'purchase'],
    description: 'Viewed products 3+ times in 30 days and bought nothing.',
    rows: (c) => [did(c.product_viewed, 3, 30), didNot(c.purchase, 30, 'and')] },
  { key: 'never_bought', name: 'Subscribers who never bought', goal: 'Convert', channel: 'email', needs: ['purchase'],
    description: 'Can be emailed but have never placed an order.',
    rows: (c) => [reach('email'), didNot(c.purchase, null, 'and')] },
  { key: 'first_time_buyers', name: 'First-time buyers', goal: 'Grow', channel: 'email', needs: ['purchase', 'history'],
    description: 'One order, placed in the last 30 days. Nurture them to a second order.',
    rows: () => [field('orders_count', 'equals', '1'), field('days_since_last_purchase', 'lte', '30', 'and')] },
  { key: 'one_and_done', name: 'One-and-done buyers', goal: 'Grow', channel: 'email', needs: ['purchase', 'history'],
    description: 'Bought once, more than 60 days ago, and never came back.',
    rows: () => [field('orders_count', 'equals', '1'), field('days_since_last_purchase', 'gt', '60', 'and')] },
  { key: 'recent_buyers', name: 'Bought this week', goal: 'Grow', channel: 'email', needs: ['purchase'],
    description: 'Ordered in the last 7 days. Good moment for a review request or cross-sell.',
    rows: (c) => [did(c.purchase, 1, 7)] },
  { key: 'potential_loyalists', name: 'Potential loyalists', goal: 'Grow', channel: 'email', needs: ['purchase', 'history'],
    description: 'Recent buyers with a few orders: one more push makes them loyal.',
    rows: () => segment('Potential loyalists', 'Promising') },
  { key: 'repeat_buyers_90d', name: 'Repeat buyers (90 days)', goal: 'Retain', channel: 'email', needs: ['purchase'],
    description: 'Ordered at least twice in the last 90 days.',
    rows: (c) => [did(c.purchase, 2, 90)] },
  { key: 'champions', name: 'Champions', goal: 'Retain', channel: 'whatsapp', needs: ['purchase', 'history'],
    description: 'Your best customers: bought recently and often. Reward them first.',
    rows: () => segment('Champions') },
  { key: 'loyal', name: 'Loyal customers', goal: 'Retain', channel: 'email', needs: ['purchase', 'history'],
    description: 'Buy often, though not in the last few weeks.',
    rows: () => segment('Loyal') },
  { key: 'big_spenders', name: 'Big spenders (top 20%)', goal: 'Retain', channel: 'whatsapp', needs: ['purchase', 'history'],
    description: 'The top fifth of buyers by money spent.',
    rows: () => [field('rfm_monetary_score', 'equals', '5')] },
  { key: 'high_value_at_risk', name: 'High-value customers at risk', goal: 'Win back', channel: 'email', needs: ['purchase', 'history'],
    description: 'Used to buy often but have gone quiet. Worth a personal offer.',
    rows: () => segment("Can't lose them", 'At risk') },
  { key: 'about_to_sleep', name: 'About to go quiet', goal: 'Win back', channel: 'email', needs: ['purchase', 'history'],
    description: 'Buyers whose last order is slipping into the past.',
    rows: () => segment('About to sleep', 'Need attention') },
  { key: 'winback_lapsed', name: 'Win back lapsed buyers', goal: 'Win back', channel: 'email', needs: ['purchase', 'history'],
    description: 'Bought before, but not in the last 90 days (within a year).',
    rows: () => [field('orders_count', 'gte', '1'), field('days_since_last_purchase', 'gt', '90', 'and'), field('days_since_last_purchase', 'lte', '365', 'and')] },
  { key: 'hibernating', name: 'Hibernating buyers', goal: 'Win back', channel: 'email', needs: ['purchase', 'history'],
    description: 'Long gone, low spend. A last-chance offer, or leave them be.',
    rows: () => segment('Hibernating', 'Lost') },
  { key: 'refund_prone', name: 'Frequent refunds', goal: 'Retain', channel: 'email', needs: ['refund'],
    description: 'Asked for 2+ refunds in 180 days. Keep them out of discount pushes.',
    rows: (c) => [did(c.refund, 2, 180)] },
  { key: 'email_engaged', name: 'Opened an email this week', goal: 'Reach', channel: 'email', needs: [],
    description: 'Opened an email in the last 7 days: your most attentive readers.',
    rows: () => [field('email_opened_7d', 'equals', 'true')] },
  { key: 'whatsapp_only', name: 'Reachable on WhatsApp only', goal: 'Reach', channel: 'whatsapp', needs: [],
    description: 'Opted in to WhatsApp but cannot be emailed.',
    rows: () => [reach('whatsapp'), reach('email', 'except')] },
  { key: 'push_subscribers', name: 'Web push subscribers', goal: 'Reach', channel: 'web_push', needs: [],
    description: 'Subscribed to browser notifications.',
    rows: () => [reach('web_push')] },
  { key: 'omnichannel', name: 'Reachable on email and SMS', goal: 'Reach', channel: 'sms', needs: [],
    description: 'Can be reached on both email and SMS.',
    rows: () => [reach('email'), reach('sms', 'and')] },
];

export type RecipeReady = { recipe: AudienceRecipe; filter: FilterRoot };

/** Recipes this workspace can run, with their rows filled in; the rest are `locked` with what they need. */
export function resolveRecipes(ctx: RecipeContext, recipes = AUDIENCE_RECIPES): { ready: RecipeReady[]; locked: { recipe: AudienceRecipe; missing: string[] }[] } {
  const have: Record<RecipeNeed, boolean> = {
    purchase: Boolean(ctx.purchase), cart: Boolean(ctx.add_to_cart), view: Boolean(ctx.product_viewed),
    refund: Boolean(ctx.refund), history: ctx.history,
  };
  const names = {
    purchase: ctx.purchase ?? '', add_to_cart: ctx.add_to_cart ?? '', product_viewed: ctx.product_viewed ?? '', refund: ctx.refund ?? '',
  };
  const ready: RecipeReady[] = [];
  const locked: { recipe: AudienceRecipe; missing: string[] }[] = [];
  for (const recipe of recipes) {
    const missing = recipe.needs.filter((n) => !have[n]).map((n) => NEED_WORDS[n]);
    if (missing.length) { locked.push({ recipe, missing }); continue; }
    ready.push({ recipe, filter: { type: 'group', id: crypto.randomUUID(), logic: 'and', children: recipe.rows(names) } });
  }
  return { ready, locked };
}

export type RecipeStat = { key: string; ok: boolean; count?: number; exact?: boolean; revenue?: number | null };

/**
 * Which cards to show and in what order: drop empty ones and ones that are nearly everyone (over 90% of a base of
 * 50+ profiles: not a segment). Highest money at stake first, then the most people.
 */
export function rankRecipes(ready: RecipeReady[], stats: RecipeStat[], totalProfiles: number): (RecipeReady & { stat: RecipeStat })[] {
  const byKey = new Map(stats.map((s) => [s.key, s]));
  return ready
    .map((r) => ({ ...r, stat: byKey.get(r.recipe.key) ?? { key: r.recipe.key, ok: false } }))
    .filter(({ stat }) => stat.ok && (stat.count ?? 0) > 0 && !(totalProfiles >= 50 && (stat.count ?? 0) > 0.9 * totalProfiles))
    .sort((a, b) => (b.stat.revenue ?? 0) - (a.stat.revenue ?? 0) || (b.stat.count ?? 0) - (a.stat.count ?? 0));
}

/** "₹1.2L", "₹45.3K", "₹900" */
export function formatInr(n: number): string {
  if (n >= 1e7) return `₹${(n / 1e7).toFixed(1)}Cr`;
  if (n >= 1e5) return `₹${(n / 1e5).toFixed(1)}L`;
  if (n >= 1e3) return `₹${(n / 1e3).toFixed(1)}K`;
  return `₹${Math.round(n)}`;
}

const OPERATOR_WORDS: Record<string, string> = {
  contains: 'contains', not_contains: 'does not contain', equals: 'is', not_equals: 'is not', starts_with: 'starts with',
  ends_with: 'ends with', gt: 'is more than', gte: 'is at least', lt: 'is less than', lte: 'is at most',
  is_empty: 'is empty', is_not_empty: 'is not empty',
};
const FIELD_WORDS: Record<string, string> = {
  rfm_segment: 'Customer segment', rfm_monetary_score: 'Spend score (1–5)', orders_count: 'Orders',
  days_since_last_purchase: 'Days since last order', email_opened_7d: 'Opened an email in 7 days',
};

/** The rows as numbered sentences for a card: "Orders is 1", "and Days since last order is at most 30". */
export function writtenRows(filter: FilterRoot): string[] {
  return filter.children.map((n, i) => {
    if (n.type !== 'condition') return '…';
    const join = i === 0 ? '' : n.join === 'or' ? 'or ' : n.join === 'except' || n.join === 'not' ? 'except ' : 'and ';
    let body: string;
    if (n.left.kind === 'rule') body = describeRowRule(n.left.rule);
    else {
      const f = n.left.kind === 'field' ? n.left.field : '';
      const v = n.right.kind === 'literal' ? n.right.value : '';
      const op = OPERATOR_WORDS[n.operator] ?? n.operator;
      const value = n.operator === 'is_empty' || n.operator === 'is_not_empty' ? '' : ` ${v === 'true' ? 'yes' : v === 'false' ? 'no' : v}`;
      body = `${FIELD_WORDS[f] ?? f.replace(/_/g, ' ')} ${op}${value}`;
    }
    const text = join + (join ? body.charAt(0).toLowerCase() + body.slice(1) : body);
    return text.charAt(0).toUpperCase() + text.slice(1);
  });
}
