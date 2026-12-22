# Loyalty and decision engine: specification (2026-12-23)

Verdict: **APPROVE** (founder request, D-075). Evidence for the problem: `2026-12-loyalty-audit.md`.

## 1. Problem

A D2C brand wants to know what to do next for each customer: which offer, a loyalty reminder, or nothing. Discounts given to
people who would have bought anyway are pure cost. Today's screens cannot answer this and partly show invented numbers.

## 2. Who does what

- **Marketer** sets a goal and limits (policy), tries a customer, uses "Let Marbee decide" in a campaign, reads the results.
- **Loyalty manager** runs programs, tiers and vouchers, and corrects a member's points with a reason.
- **Customer** gets one relevant offer with their own code, or is left alone.

## 3. Screens

Loyalty: Overview · Program and tiers · Members (points history) · Offers · Vouchers · Decision engine (Policies · Try a
customer · Results). Customer 360 shows a "Best next action" card. One primary action per view; loading, empty, error and
success states. A number that is not known shows a dash.

## 4. One engine, on the server

`decide_actions(tenant, environment, policy, customers[], context, request_key, preview)`: one set-based database function,
up to 5,000 customers a call. One customer is a batch of one.

1. **Collect** the policy's offers and loyalty nudges, plus "do nothing".
2. **Hard rules.** A model can never override these. Each removed action keeps its reason.
3. **Predict** the chance of an order in the next N days with the action, and without it.
4. **Rank** by expected gain: `chance with × (value − cost) − chance without × value`. "Do nothing" is 0.
5. **Explore** within limits, and log the exact chance with which the choice was made.
6. **Reserve** budget, stock and the voucher code, in the same transaction.
7. **Explain, log, learn.**

### Actions

| Action | When it is possible |
|---|---|
| Offer | A live offer without a voucher campaign |
| Voucher | A live offer linked to a voucher campaign; a code of the customer's own is reserved |
| Points bonus | Offer of type points bonus; members only |
| Tier nudge | Member within 20% of the next tier; costs nothing |
| Expiry nudge | Member with points expiring within 30 days; costs nothing |
| Nothing | Always |
| Product recommendation | Not built: no catalogue data |

### Hard rules, in order

Customer: deleted or merged → do nothing; blocked (exclusion on all channels) → nothing; no permission or address on the
asked channel → nothing; customer had the policy's maximum number of actions in its period → nothing; last action too recent → nothing;
bought in the last N days → no discount (`cooldown_days`).
Offer: status and dates; channel and place; not in the policy; budget; total redemptions; voucher stock; per-customer limit;
offer frequency cap; audience; tier; eligibility rules; minimum cart (when a cart is given); cost unknown; margin floor.
A rule the engine cannot read, or one that uses gender, fails closed: the offer is not given.

**Consent** follows D-065: email, SMS and WhatsApp need the channel's opt-in and an address; RCS uses SMS; Web Push needs an
active device; exclusions always win. If no channel is asked, the best reachable one is suggested.

**Control group.** `md5(policy salt + customer id)` gives each customer a fixed number from 0 to 9,999. The same customer is
always in or out, also after the percentage is raised, and after a merge the kept profile keeps its place.

### Data, as of the moment of the decision

Orders, value and recency (`customer_metrics` plus the last three days of events), activity, loyalty balance, tier and
expiring points, share of orders with a voucher, actions in the last 30 days. Stored with the decision, so training never
sees the future. Missing = "unknown", stored as null. Gender, age and similar are never read.

### Money

Order value = the customer's average, pulled towards the workspace's when there are few orders. With no orders at all the
policy's "typical order value" is used. Cost: percent of the order (up to its maximum), fixed amount, or the offer's "cost per
use"; points × the program's value of a point. If the cost cannot be worked out, the offer is not given and the reason says so.

## 5. Models

Everything is learned in units of 7 days and converted to the policy's window (`decision__window`), so policies with different windows can share it.

| Level | Used when | What it is |
|---|---|---|
| Rules | No outcomes yet | Starting assumptions per customer stage (table in SQL 202), shown as such |
| Early data | Finished outcomes exist | The assumptions updated by real results (Beta-Binomial), per stage and offer. Older results count less (half-life 45 days) |
| Trained | ≥ 500 finished decisions with ≥ 150 orders, ≥ 50 of them left alone by chance | One regularised logistic regression for one question only: **who orders anyway** |

- **What an action adds** comes only from the comparison with customers who got nothing by chance (control group, or an
  explored "nothing"). A policy without a control group therefore learns little, and the screen says so.
- **Fair comparison.** People with an offer can differ from people without one (points only go to members). Orders after an action are
  corrected for how often the same sort of customer (stage, member, usual pace) orders without one. Several decisions for one customer
  in one week count as one.
- **An offer must prove itself.** As control data grows (fully from 200 people per stage), the expected gain must also be larger than
  its own uncertainty. Otherwise the answer is "do nothing", with the reason "not clear enough".
- **Orders come from purchase events only**, the same source for people with and without an offer.
- An offer's results never count for more than 10 times the control data, so a large group with an offer cannot outweigh a small comparison.
- Test: train on the oldest 80%, compare on the newest 20%. In use only if the error is at least 1% smaller than Early data
  and, for people left alone in the newest 20% (at least 30 orders in the test), the prediction is right on average within the range of chance. Otherwise Early data stays in use.
- Exploration: Thompson sampling with probability ε (default 10%, at most 20%), only among actions that pass every rule and
  whose expected loss is at most 1% of an order.
- Changing the size of the control group starts the comparison on the Results screen again (`holdout_since`). Learning keeps its data.
- The goal "profit" needs the margin on an order. An older policy without one becomes "sales value", which is what it really counted.
- Trained in the database at night: no new service, no cost. No deep learning, no language model in the ranking.

## 6. Measuring

An action counts as successful if the customer orders within the attribution window (default 7 days). Uplift = order rate of
people given an action minus that of the control group *who would have been given one*, with a 95% range. Below 100 people or 5 orders
in either group the screen says "not enough data yet". People look at results many times, so "it works" needs a difference of 2.8
standard errors, not the usual 2. The cost of every offer used in the window is counted.

- **Everyone counts who was chosen**, also when the message was not opened or the offer was taken back. Only a broadcast that was
  cancelled before anything went out is left out.
- **One order uses at most one discount and one points offer**, the newest of each.
- A refund takes back points (the same refund sent twice counts once). A finished result stays: refunds are not removed from either group.
- If someone else uses a customer's code, its cost counts, but not as an order of that customer.
- An offer without a voucher code counts as used by the next order that qualifies: Marbee cannot see it in the shop.

## 7. Data and functions

| Script | Contents |
|---|---|
| 200 | Points ledger, earning, refunds, expiry, tiers, safe permissions, combining members in a merge |
| 201 | Voucher campaigns, issue, redeem, take back |
| 202 | Engine, decision log, reservations, retires older engines |
| 203 | Outcomes, statistics, training, results |
| 204 | Offers and vouchers in Web Push broadcasts; which message carried which offer |

The scripts must go in **together with the new app**: they close functions and write paths that the older loyalty screens used.

All tables have row-level security; changes only through functions that check permission. Life of a decision:
reserved → confirmed → (redeemed), or released (gives budget and code back), or expired (gives the budget back). A personal code keeps its
budget until the code itself ends, so an expired hold never leaves a working code behind. A code without an end date keeps it until used.

**Offers in messages.** Broadcast: the offer is chosen when it is sent, 20 minutes before a planned time, and large audiences in
parts every minute. Workflow: the Decision Engine step gives columns such as `offer_text` and `voucher_code`. What nobody received
is given back within about 20 minutes. How journeys use it: `2026-12-decision-integration.md`.

**Consent is per channel** and stricter than the profile's general flag: a general "yes" without the channel's own opt-in is not enough.

**Old customer ids.** One decision follows a merge to the kept profile. A batch with an old id answers "customer not found" for it.

**Budget.** Every open offer reserves its expected cost, also against the voucher's own budget, so Marbee never *promises* more than
the budget. When a code is entered in Marbee, a discount that no longer fits is refused. **Limit:** when the brand's own shop has
already given the discount, Marbee can only record it. Then a budget can be passed: with a percentage on an order much larger than
expected, or a shared code used by others. A maximum discount and personal codes keep this small. A budget may be under-used while
many offers are open.

## 8. Joining two loyalty members

Points and lifetime points are added, ledger rows move with their dates and expiry, the earlier enrolment date is kept, the
tier is worked out again and never lower than the better of the two. If either membership is suspended, the result is suspended.

## 9. Cost, scale, risks

- **Cost:** ₹0. No new service.
- **Scale:** target under 150 ms for one decision, and 100,000 customers in calls of 5,000. About 1 KB per decision; details are
  removed after 180 days.
- **Risks:** little real data, so most brands start on assumptions (said on screen); results depend on purchase events arriving;
  same-stage customers who got different offers differ in other ways, so per-offer rates are indications, only the control group proves uplift.
- **Rollback:** each script's header. Older functions stay in the database, without access.

## 10. Accepted when

Golden set of 60+ cases with 100% on hard rules (`node supabase/tests/sql/205_golden_set.test.mjs`) · simulator beats random and the best fixed offer and recovers after a change
(test code only, not proof on real customers) · budgets and codes hold · ledger adds up under repeats and refunds · isolation and
permission tests pass · single decision under 150 ms · live check on dev by the founder.
