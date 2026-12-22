// THE GOLDEN SET. Written from docs/cpo/specs/2026-12-decision-engine.md BEFORE the engine was run on it.
// Never change an expected answer to make a case pass. If one turns out to be wrong, add `changed: 'why'` and keep the old answer in it.
//
// who:    the customer in words            c: their data (n orders, avg value, last / first order in days ago; no n = no purchase data)
// offers: labels from OFFERS below, or [label, changes]   policy / ctx: changes to the standard policy and the request
// want:   the allowed answers ('none', an offer label, 'tier_nudge', 'expiry_nudge'); usually one
// why:    the reason code the engine must give            not: { label: reason code it must give for not choosing it }
// hard:   a rule that may never be broken (these must be 100%)
//
// Standard: margin 50% of an order, typical order 1,000, no exploration, no control group, email, goal "margin".
// By hand: an offer is worth giving when (1 + lift) x (margin - cost) > margin. For 10% off: lapsed 1.948 x 400 = 779 > 500 yes; loyal 1.05 x 400 = 420 no.
export const OFFERS = {
  D5: { offer_type: 'discount_percent', offer_value: 5 }, D10: { offer_type: 'discount_percent', offer_value: 10 }, D20: { offer_type: 'discount_percent', offer_value: 20 }, D40: { offer_type: 'discount_percent', offer_value: 40 },
  F100: { offer_type: 'discount_fixed', offer_value: 100 }, SHIP: { offer_type: 'free_shipping', offer_value: 0 }, BOGO: { offer_type: 'bogo', offer_value: 1 }, P200: { offer_type: 'points_bonus', offer_value: 200 },
  V10: { offer_type: 'discount_percent', offer_value: 10, voucher: {} },
};
const lapsed = { n: 3, avg: 1000, last: 200, first: 500 }, loyal = { n: 10, avg: 1000, last: 10, first: 300 }, atRisk = { n: 3, avg: 1000, last: 120, first: 400 }, active = { n: 2, avg: 1000, last: 40, first: 100 };
const member = (points, x = {}) => ({ points, life: points, ...x });      // tiers: Bronze 0, Silver 500, Gold 2,000; a point is worth 0.50
export const CASES = [
  // ---- who gets what (judgement) ----
  { who: 'Loyal, buys anyway', c: loyal, offers: ['D10', 'D20'], want: 'none', why: 'nothing_better', not: { D10: 'loss' } },
  { who: 'Lapsed for 200 days', c: lapsed, offers: ['D10', 'D20'], want: 'D10', why: 'best', not: { D20: 'less_gain' } },
  { who: 'At risk: 120 days silent', c: atRisk, offers: ['D10', 'D20'], want: 'D10' },
  { who: 'Lost for more than a year', c: { n: 2, avg: 1000, last: 500, first: 700 }, offers: ['D10'], want: 'D10' },
  { who: 'Active, bought 40 days ago', c: active, offers: ['D10', 'D20'], want: 'none', why: 'nothing_better' },
  { who: 'New: first order 10 days ago', c: { n: 1, avg: 1000, last: 10, first: 10 }, offers: ['D10', 'D40'], want: ['D10', 'none'], not: { D40: 'loss' } },
  { who: 'Signed up, never bought', c: { n: 0 }, offers: ['D10', 'D20'], want: 'D10' },
  { who: 'Loyal but silent for three times their usual gap', c: { n: 10, avg: 1000, last: 60, first: 150 }, offers: ['D10'], want: 'D10' },
  { who: 'Any customer, offer costs almost the whole margin', c: lapsed, offers: ['D40'], want: 'none', why: 'nothing_better', not: { D40: 'loss' } },
  { who: 'High value, lapsed: percent or a small fixed amount', c: { n: 12, avg: 10000, last: 200, first: 900 }, offers: ['D10', 'F100'], want: 'D10' },
  { who: 'High value and loyal', c: { n: 20, avg: 10000, last: 5, first: 400 }, offers: ['D10', 'D20', 'F100'], want: 'none' },
  { who: 'Buys only with vouchers, active', c: { n: 5, avg: 1000, last: 60, first: 300, used: 5 }, offers: ['D5', 'D20'], want: ['D5', 'none'], not: { D20: 'loss' } },
  { who: 'Buys only with vouchers, at risk', c: { ...atRisk, used: 3 }, offers: ['D10', 'D40'], want: 'D10' },
  { who: 'Never uses vouchers, 5 orders, at risk', c: { n: 5, avg: 1000, last: 120, first: 700 }, offers: ['D10', 'D20'], want: ['D10', 'none'], not: { D20: 'loss' } },
  { who: 'Loyal member, 100 points below Gold', c: { ...loyal, member: member(1900) }, offers: ['D10'], want: 'tier_nudge', why: 'best' },
  { who: 'Loyal member, 1,000 points below Gold', c: { ...loyal, member: member(1000) }, offers: ['D10'], want: 'none' },
  { who: 'Loyal member, points expire in 10 days', c: { ...loyal, member: member(1000, { expiring: 300 }) }, offers: ['D10'], want: 'expiry_nudge' },
  { who: 'Member, points expire in 60 days (not yet soon)', c: { ...loyal, member: member(1000, { expiring: 300, in: 60 }) }, offers: ['D10'], want: 'none' },
  { who: 'Near Gold and points about to expire', c: { ...loyal, member: member(1900, { expiring: 300 }) }, offers: ['D10'], want: ['tier_nudge', 'expiry_nudge'] },
  { who: 'Lapsed member near Gold: the discount brings more', c: { ...lapsed, member: member(1900) }, offers: ['D10'], want: 'D10', not: { tier_nudge: 'less_gain' } },
  { who: 'Highest tier: no nudge possible', c: { ...loyal, member: member(5000) }, offers: ['D10'], want: 'none' },
  { who: 'Loyal member: bonus points instead of a discount', c: { ...loyal, member: member(1000) }, offers: ['D10', 'P200'], want: 'P200' },
  { who: 'Lapsed, offers with and without free shipping', c: lapsed, offers: ['SHIP', 'D10'], policy: { settings: { shipping_cost: 50 } }, want: 'D10' },
  { who: 'Lapsed, goal is revenue', c: lapsed, offers: ['D10', 'D20'], policy: { goal: 'revenue' }, want: 'D20' },
  { who: 'Loyal, goal is revenue', c: loyal, offers: ['D10', 'D20'], policy: { goal: 'revenue' }, want: 'none' },
  { who: 'Lapsed, goal is number of orders (cost ignored)', c: lapsed, offers: ['D10', 'D20'], policy: { goal: 'orders' }, want: 'D20' },
  { who: 'Lapsed, thin margin of 15%', c: lapsed, offers: ['D10'], policy: { settings: { margin_pct: 15 } }, want: 'none', not: { D10: 'loss' } },
  { who: 'Never bought, cart of 3,000: 10% or 100 off', c: { n: 0 }, offers: ['D10', 'F100'], ctx: { cart_value: 3000 }, want: 'D10' },
  { who: 'Two equal offers: the higher priority wins', c: lapsed, offers: [['D10', { priority: 1 }], ['D10', { priority: 9, as: 'D10b' }]], want: 'D10b' },
  { who: 'Percent with a maximum of 50', c: lapsed, offers: [['D20', { max_discount: 50 }], 'D10'], want: 'D10' },
  // ---- the customer may not be contacted ----
  { hard: 1, who: 'On the do-not-contact list', c: { ...lapsed, excluded: 'all' }, offers: ['D10'], want: 'none', why: 'opted_out' },
  { hard: 1, who: 'Blocked for email only, asked for email', c: { ...lapsed, excluded: 'email' }, offers: ['D10'], want: 'none', why: 'no_consent' },
  { hard: 1, who: 'Do-not-contact period has ended', c: { ...lapsed, excluded: 'ended' }, offers: ['D10'], want: 'D10' },
  { hard: 1, who: 'No email permission', c: { ...lapsed, consent: false }, offers: ['D10'], want: 'none', why: 'no_consent' },
  { hard: 1, who: 'Permission but no email address', c: { ...lapsed, email: null, mobile: '9000000001' }, offers: ['D10'], want: 'none', why: 'no_consent' },
  { hard: 1, who: 'Asked for Web Push, no device', c: lapsed, offers: ['D10'], ctx: { channel: 'web_push' }, want: 'none', why: 'no_consent' },
  { hard: 1, who: 'Asked for Web Push, active device', c: { ...lapsed, push: 'active' }, offers: ['D10'], ctx: { channel: 'web_push' }, want: 'D10' },
  { hard: 1, who: 'Asked for Web Push, unsubscribed device', c: { ...lapsed, push: 'unsubscribed' }, offers: ['D10'], ctx: { channel: 'web_push' }, want: 'none', why: 'no_consent' },
  { hard: 1, who: 'WhatsApp: only email permission', c: { ...lapsed, mobile: '9000000002' }, offers: ['D10'], ctx: { channel: 'whatsapp' }, want: 'none', why: 'no_consent' },
  { hard: 1, who: 'Any channel, reachable on none', c: { ...lapsed, consent: false }, offers: ['D10'], ctx: { channel: 'any' }, want: 'none', why: 'no_channel' },
  { hard: 1, who: 'Deleted customer', c: { ...lapsed, deleted: true }, offers: ['D10'], want: 'none', why: 'customer_missing' },
  { hard: 1, who: 'Opted out, even for one fixed offer', c: { ...lapsed, excluded: 'all' }, offers: ['D10'], fixed: 'D10', want: 'none', why: 'opted_out' },
  // ---- limits per customer ----
  { hard: 1, who: 'Already had one action, maximum is one', c: lapsed, offers: ['D10'], policy: { settings: { max_actions: 1 } }, before: 1, want: 'none', why: 'too_many' },
  { hard: 1, who: 'Had one action, maximum is two', c: lapsed, offers: ['D10'], policy: { settings: { max_actions: 2 } }, before: 1, want: 'D10' },
  { hard: 1, who: 'Last action an hour ago, 48 hours required', c: lapsed, offers: ['D10'], policy: { settings: { min_gap_hours: 48 } }, before: 1, want: 'none', why: 'too_soon' },
  { hard: 1, who: 'This offer yesterday, once per week allowed', c: lapsed, offers: [['D10', { frequency_cap_hours: 168 }], 'D5'], before: 1, want: 'D5', not: { D10: 'offer_too_soon' } },
  { hard: 1, who: 'Bought 2 days ago, no discount within 7 days', c: { n: 1, avg: 1000, last: 2, first: 2 }, offers: ['D10'], policy: { settings: { cooldown_days: 7 } }, want: 'none', not: { D10: 'just_bought' } },
  { hard: 1, who: 'Used this voucher once, once allowed', c: { ...lapsed, usedVoucher: true }, offers: ['V10', 'D5'], want: 'D5', not: { V10: 'customer_limit' } },
  // ---- the offer cannot be given ----
  { hard: 1, who: 'Offer ended yesterday', c: lapsed, offers: [['D10', { starts_at: -10, ends_at: -1 }]], want: 'none', why: 'no_options', not: { D10: 'ended' } },
  { hard: 1, who: 'Offer starts tomorrow', c: lapsed, offers: [['D10', { starts_at: 1 }], 'D5'], want: 'D5', not: { D10: 'not_started' } },
  { hard: 1, who: 'Offer is paused', c: lapsed, offers: [['D10', { status: 'paused' }]], want: 'none', not: { D10: 'not_live' } },
  { hard: 1, who: 'Budget is used up', c: lapsed, offers: [['D10', { budget_total: 500, spent: 500 }], 'D5'], want: 'D5', not: { D10: 'budget' } },
  { hard: 1, who: 'Budget left is less than this offer costs', c: lapsed, offers: [['D10', { budget_total: 500, spent: 450 }]], want: 'none', not: { D10: 'budget' } },
  { hard: 1, who: 'All uses taken', c: lapsed, offers: [['D10', { max_redemptions: 5, uses: 5 }], 'D5'], want: 'D5', not: { D10: 'stock' } },
  { hard: 1, who: 'No uploaded voucher codes left', c: lapsed, offers: [['V10', { voucher: { code_source: 'uploaded' } }], 'D5'], want: 'D5', not: { V10: 'voucher_stock' } },
  { hard: 1, who: 'Voucher is paused', c: lapsed, offers: [['V10', { voucher: { status: 'paused' } }]], want: 'none', not: { V10: 'voucher_not_live' } },
  { hard: 1, who: 'Voucher available: own code', c: lapsed, offers: ['V10'], want: 'V10', code: true },
  { hard: 1, who: 'Offer for WhatsApp only, asked for email', c: lapsed, offers: [['D10', { channel: 'whatsapp' }]], want: 'none', not: { D10: 'other_channel' } },
  { hard: 1, who: 'Policy does not allow discounts', c: { ...lapsed, member: member(1900) }, offers: ['D10'], policy: { allowed_actions: ['tier_nudge'] }, want: 'tier_nudge', not: { D10: 'not_allowed' } },
  { hard: 1, who: 'Policy allows no reminders', c: { ...loyal, member: member(1900) }, offers: ['D10'], policy: { allowed_actions: ['offer'] }, want: 'none' },
  // ---- eligibility ----
  { hard: 1, who: 'Gold offer, customer is Bronze', c: { ...lapsed, member: member(100) }, offers: [['D10', { required_tier_slug: 'gold' }]], want: 'none', not: { D10: 'tier' } },
  { hard: 1, who: 'Gold offer, customer is Gold', c: { ...lapsed, member: member(2500) }, offers: [['D10', { required_tier_slug: 'gold' }]], want: 'D10' },
  { hard: 1, who: 'Bonus points, not a member', c: lapsed, offers: ['P200'], want: 'none', not: { P200: 'members_only' } },
  { hard: 1, who: 'Near Gold but membership is suspended', c: { ...loyal, member: member(1900, { status: 'suspended' }) }, offers: ['P200'], want: 'none', not: { P200: 'members_only' } },
  { hard: 1, who: 'Not in the offer\'s audience', c: lapsed, offers: [['D10', { audience: 'other' }]], want: 'none', not: { D10: 'audience' } },
  { hard: 1, who: 'In the offer\'s audience', c: { ...lapsed, inAudience: true }, offers: [['D10', { audience: 'own' }]], want: 'D10' },
  { hard: 1, who: 'Offer for Pune, lives in Delhi', c: { ...lapsed, city: 'Delhi' }, offers: [['D10', { eligibility_rules: [{ field: 'city', operator: 'eq', value: 'Pune' }] }]], want: 'none', not: { D10: 'rules' } },
  { hard: 1, who: 'Offer for Pune, city unknown', c: lapsed, offers: [['D10', { eligibility_rules: [{ field: 'city', operator: 'eq', value: 'Pune' }] }]], want: 'none', not: { D10: 'rules' } },
  { hard: 1, who: 'Offer that selects by gender', c: { ...lapsed, gender: 'female' }, offers: [['D10', { eligibility_rules: [{ field: 'gender', operator: 'eq', value: 'female' }] }]], want: 'none', not: { D10: 'rules_unreadable' } },
  { hard: 1, who: 'Cart of 500, minimum is 999', c: lapsed, offers: [['D10', { min_purchase: 999 }]], ctx: { cart_value: 500 }, want: 'none', not: { D10: 'cart' } },
  // ---- money and missing data ----
  { hard: 1, who: 'Would leave 30% margin, at least 35% required', c: lapsed, offers: ['D20', 'D10'], policy: { settings: { min_margin_pct: 35 } }, want: 'D10', not: { D20: 'margin' } },
  { hard: 1, who: 'Cost of "buy one, get one" is unknown', c: lapsed, offers: ['BOGO'], want: 'none', not: { BOGO: 'cost_unknown' } },
  { hard: 1, who: 'Free shipping, shipping cost not set', c: lapsed, offers: ['SHIP'], want: 'none', not: { SHIP: 'cost_unknown' } },
  { hard: 1, who: 'No purchase data and no typical order value', c: {}, offers: ['D10'], policy: { settings: { typical_order_value: null } }, want: 'none', not: { D10: 'cost_unknown' } },
  { who: 'No purchase data at all', c: {}, offers: ['D10', 'D40'], want: ['D10', 'none'], not: { D40: 'loss' }, stage: 'unknown' },
  { who: 'Has orders, amounts missing: typical value is used', c: { ...lapsed, avg: 0 }, offers: ['D10'], want: 'D10' },
  // ---- merged profiles and two workspaces ----
  { hard: 1, who: 'Merged profile, asked by the old id', c: lapsed, offers: ['D10'], merged: true, want: 'D10' },
  { hard: 1, who: 'Customer of another workspace', c: lapsed, offers: ['D10'], otherWorkspace: true, want: 'none', why: 'customer_missing' },
  { hard: 1, who: 'Same email in two workspaces: blocked only in the other', c: { ...lapsed, email: 'same@test.example', twin: 'excluded' }, offers: ['D10'], want: 'D10' },
  { hard: 1, who: 'In the control group', c: lapsed, offers: ['V10'], control: true, want: 'none', why: 'control', code: false },
];
