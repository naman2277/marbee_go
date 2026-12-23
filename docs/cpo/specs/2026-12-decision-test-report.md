# Loyalty and decision engine: test report (2026-12-23)

**Verdict: ready for the check on dev. Not yet proven in production.** Nothing here ran on dev or on real customers.

Three groups below: *tested automatically*, *tested in the app* (a local copy with made-up customers), and *not tested*.

## 1. Tested automatically

All run on PGlite (Postgres inside Node, one connection), with the live SQL scripts.

| What | Result |
|---|---|
| Golden set: 80 customers with the answer written down first | **80 of 80**; hard rules **48 of 48** (full table in §6) |
| Independent tester, who did not write the code (test 207) | **104 of 104 now**; 80 of 104 at first (§3) |
| Points ledger, vouchers, engine, learning, broadcasts (200 to 204) | All passed |
| Undoing each script, and running it again (206) | All passed |
| Workspace isolation (86) and table-security audit | All passed |
| Earlier customer-merge tests (175, 179, 180) | All passed |
| Web app: types, build, 259 unit tests | All passed |

**Permissions:** every function open to signed-in users was called as another workspace's admin, as a viewer and as a visitor. None gave
away or changed anything it should not.

**Speed** (this computer; a real server may differ):

| | Result | Target |
|---|---|---|
| One decision, workspace of 100,000 | 128 ms typical, 95% under 138 ms, slowest 179 ms | under 150 ms |
| 100,000 customers in batches of 5,000 | 94 seconds, slowest batch 8.6 seconds | no call per customer |

## 2. Does it learn? (simulated customers, not proof)

The simulator invents customers whose preferences we know, lets the engine work, then changes the preferences halfway.
**It shows that the engine can learn. It does not show that it raises sales for a real brand.** It is also kinder than reality: no seasons, no
stock problems, every customer a member, the margin exactly known.

Profit per customer per round, two runs with different random numbers:

| | Before the change | After the change |
|---|---|---|
| Doing nothing | 71.3 | 71.3 |
| Random offers | 70.5 | 70.8 |
| Best single offer for everyone | 82.1 | 82.3 |
| **Engine, last six rounds** | **98.2 / 98.2** | **97.3 / 97.4** |
| Perfect knowledge (impossible) | 102.7 | 101.8 |

- **Cold start:** the first three rounds earned 93.4 and 93.9, against 71.3 for doing nothing.
- **After the change:** it fell to about 81 and was back at 96 or more after 7 to 8 rounds.
- **If no offer works at all:** it lost 4.4% and 6.7% of profit at the start, and 0.8% and 0.9% at the end. It nearly stops, but keeps trying a little.

## 3. What the independent tester found, and what was done

| Fault | Now |
|---|---|
| One impossible order amount stopped the jobs of every workspace | Read as "unknown"; jobs go on |
| A budget could be passed: a code outlived its reservation, a withdrawn offer came back too large, a large order, a shared code used by others | The hold lasts as long as the code; what comes back is never more than was held; a code entered in Marbee is refused when it no longer fits. **Limit that stays:** see §5 |
| One order used two discounts | One order, one discount |
| Another customer's order counted as a success | It counts as cost only |
| Two cancelled broadcasts with the same offer: one still counted | Both are left out |
| The same refund sent twice took points twice; a refund of 0 took all | Counted once; 0 takes nothing |
| Codes from the shop's list were lost when a send was undone | They return to the list, unless a customer saw them |
| A voucher's own budget was ignored when choosing | It counts |
| A misspelled channel skipped the consent check | Refused |
| A viewer could write to old engine tables | Closed |
| A permanently deleted customer kept a use of the offer | Given back within 10 minutes |
| "NaN", negative amounts and empty ids were accepted | Refused or skipped |
| A token in capitals stayed empty | Filled in |

Two of the tester's setups were changed afterwards: they switched on a "profit" policy without a margin, which is now refused. They use
"sales value" instead. No expected answer was changed.

## 4. What the data-science review found, and what was done

| Fault | Now |
|---|---|
| People with an offer were compared with a different sort of people | Corrected by stage, membership and usual pace |
| The starting assumption made offers look better than they were | It fades as control data arrives |
| It kept giving offers without clear evidence | The gain must be larger than its uncertainty |
| Random "nothing" decisions were not used in learning | They are |
| Voucher orders were seen for people with an offer only | Purchase events are the one source for both groups |
| The results missed part of the offer cost | Every offer used counts |
| "It works" was said too easily, as people look many times | Needs 2.8 standard errors |
| The trained model could go live on too few orders | 150 orders, 30 in the test, and right on average |
| Limited stock changed only one of the two groups | Both stand in the same queue |
| "Profit" without a margin counted whole orders as profit | The margin is required |

## 5. Known limits

- **Without a control group the engine learns little.** 10% is a good start.
- **A budget can still be passed at the brand's own shop.** Marbee cannot refuse a discount the shop already gave. Use personal codes and a maximum discount.
- **Codes must exist in the brand's shop.** Marbee does not create them there.
- **An offer without a code counts as used by the next order that qualifies.** Marbee cannot see it at the till.
- **Refunds are not removed from the order counts**, in either group.
- **Seasons are not modelled.** The control group protects the results, not the learning per stage.
- **Only Web Push sends today.** Offers for email, SMS or WhatsApp are chosen, not sent.
- **Not built:** product recommendations (no catalogue) and redeeming at a till by API.

## 6. Golden set, case by case

"rule" = a hard rule. "judgement" = what a sensible marketer would do. D10 = 10% off, P200 = 200 bonus points.

| # | Type | Customer | Expected | Given | Reason given | Result |
|---|---|---|---|---|---|---|
| 1 | judgement | Loyal, buys anyway | none | none | No action is expected to earn more than it costs; this customer is best left alone. D10: Expected to cost more than it brings in | pass |
| 2 | judgement | Lapsed for 200 days | D10 | D10 | It is expected to earn the most compared with leaving this customer alone. D20: Expected to earn less than the chosen action | pass |
| 3 | judgement | At risk: 120 days silent | D10 | D10 | It is expected to earn the most compared with leaving this customer alone | pass |
| 4 | judgement | Lost for more than a year | D10 | D10 | It is expected to earn the most compared with leaving this customer alone | pass |
| 5 | judgement | Active, bought 40 days ago | none | none | No action is expected to earn more than it costs; this customer is best left alone | pass |
| 6 | judgement | New: first order 10 days ago | D10 or none | D10 | It is expected to earn the most compared with leaving this customer alone. D40: Expected to cost more than it brings in | pass |
| 7 | judgement | Signed up, never bought | D10 | D10 | It is expected to earn the most compared with leaving this customer alone | pass |
| 8 | judgement | Loyal but silent for three times their usual gap | D10 | D10 | It is expected to earn the most compared with leaving this customer alone | pass |
| 9 | judgement | Any customer, offer costs almost the whole margin | none | none | No action is expected to earn more than it costs; this customer is best left alone. D40: Expected to cost more than it brings in | pass |
| 10 | judgement | High value, lapsed: percent or a small fixed amount | D10 | D10 | It is expected to earn the most compared with leaving this customer alone | pass |
| 11 | judgement | High value and loyal | none | none | No action is expected to earn more than it costs; this customer is best left alone | pass |
| 12 | judgement | Buys only with vouchers, active | D5 or none | none | No action is expected to earn more than it costs; this customer is best left alone. D20: Expected to cost more than it brings in | pass |
| 13 | judgement | Buys only with vouchers, at risk | D10 | D10 | It is expected to earn the most compared with leaving this customer alone | pass |
| 14 | judgement | Never uses vouchers, 5 orders, at risk | D10 or none | D10 | It is expected to earn the most compared with leaving this customer alone. D20: Expected to cost more than it brings in | pass |
| 15 | judgement | Loyal member, 100 points below Gold | tier_nudge | tier_nudge | It is expected to earn the most compared with leaving this customer alone | pass |
| 16 | judgement | Loyal member, 1,000 points below Gold | none | none | No action is expected to earn more than it costs; this customer is best left alone | pass |
| 17 | judgement | Loyal member, points expire in 10 days | expiry_nudge | expiry_nudge | It is expected to earn the most compared with leaving this customer alone | pass |
| 18 | judgement | Member, points expire in 60 days (not yet soon) | none | none | No action is expected to earn more than it costs; this customer is best left alone | pass |
| 19 | judgement | Near Gold and points about to expire | tier_nudge or expiry_nudge | expiry_nudge | It is expected to earn the most compared with leaving this customer alone | pass |
| 20 | judgement | Lapsed member near Gold: the discount brings more | D10 | D10 | It is expected to earn the most compared with leaving this customer alone. tier_nudge: Expected to earn less than the chosen action | pass |
| 21 | judgement | Highest tier: no nudge possible | none | none | No action is expected to earn more than it costs; this customer is best left alone | pass |
| 22 | judgement | Loyal member: bonus points instead of a discount | P200 | P200 | It is expected to earn the most compared with leaving this customer alone | pass |
| 23 | judgement | Lapsed, offers with and without free shipping | D10 | D10 | It is expected to earn the most compared with leaving this customer alone | pass |
| 24 | judgement | Lapsed, goal is revenue | D20 | D20 | It is expected to earn the most compared with leaving this customer alone | pass |
| 25 | judgement | Loyal, goal is revenue | none | none | No action is expected to earn more than it costs; this customer is best left alone | pass |
| 26 | judgement | Lapsed, goal is number of orders (cost ignored) | D20 | D20 | It is expected to earn the most compared with leaving this customer alone | pass |
| 27 | judgement | Lapsed, thin margin of 15% | none | none | No action is expected to earn more than it costs; this customer is best left alone. D10: Expected to cost more than it brings in | pass |
| 28 | judgement | Never bought, cart of 3,000: 10% or 100 off | D10 | D10 | It is expected to earn the most compared with leaving this customer alone | pass |
| 29 | judgement | Two equal offers: the higher priority wins | D10b | D10b | It is expected to earn the most compared with leaving this customer alone | pass |
| 30 | judgement | Percent with a maximum of 50 | D10 | D10 | It is expected to earn the most compared with leaving this customer alone | pass |
| 31 | rule | On the do-not-contact list | none | none | The customer is on the do-not-contact list | pass |
| 32 | rule | Blocked for email only, asked for email | none | none | The customer has not agreed to messages on this channel, or has no address or device for it | pass |
| 33 | rule | Do-not-contact period has ended | D10 | D10 | It is expected to earn the most compared with leaving this customer alone | pass |
| 34 | rule | No email permission | none | none | The customer has not agreed to messages on this channel, or has no address or device for it | pass |
| 35 | rule | Permission but no email address | none | none | The customer has not agreed to messages on this channel, or has no address or device for it | pass |
| 36 | rule | Asked for Web Push, no device | none | none | The customer has not agreed to messages on this channel, or has no address or device for it | pass |
| 37 | rule | Asked for Web Push, active device | D10 | D10 | It is expected to earn the most compared with leaving this customer alone | pass |
| 38 | rule | Asked for Web Push, unsubscribed device | none | none | The customer has not agreed to messages on this channel, or has no address or device for it | pass |
| 39 | rule | WhatsApp: only email permission | none | none | The customer has not agreed to messages on this channel, or has no address or device for it | pass |
| 40 | rule | Any channel, reachable on none | none | none | The customer cannot be reached on any channel: no permission, address or device | pass |
| 41 | rule | Deleted customer | none | none | The customer was not found, was deleted, or was merged into another profile | pass |
| 42 | rule | Opted out, even for one fixed offer | none | none | The customer is on the do-not-contact list | pass |
| 43 | rule | Already had one action, maximum is one | none | none | The customer already received the maximum number of actions in this period | pass |
| 44 | rule | Had one action, maximum is two | D10 | D10 | It is expected to earn the most compared with leaving this customer alone | pass |
| 45 | rule | Last action an hour ago, 48 hours required | none | none | The last action was too recent | pass |
| 46 | rule | This offer yesterday, once per week allowed | D5 | D5 | It is expected to earn the most compared with leaving this customer alone. D10: The customer had this offer too recently | pass |
| 47 | rule | Bought 2 days ago, no discount within 7 days | none | none | No action passed the rules for this customer. D10: The customer bought recently, so no discount | pass |
| 48 | rule | Used this voucher once, once allowed | D5 | D5 | It is expected to earn the most compared with leaving this customer alone. V10: The customer has used this offer as often as allowed | pass |
| 49 | rule | Offer ended yesterday | none | none | No action passed the rules for this customer. D10: The offer has ended | pass |
| 50 | rule | Offer starts tomorrow | D5 | D5 | It is expected to earn the most compared with leaving this customer alone. D10: The offer has not started yet | pass |
| 51 | rule | Offer is paused | none | none | No action passed the rules for this customer. D10: The offer is not live | pass |
| 52 | rule | Budget is used up | D5 | D5 | It is expected to earn the most compared with leaving this customer alone. D10: The offer's budget is used or held for other customers | pass |
| 53 | rule | Budget left is less than this offer costs | none | none | No action passed the rules for this customer. D10: The offer's budget is used or held for other customers | pass |
| 54 | rule | All uses taken | D5 | D5 | It is expected to earn the most compared with leaving this customer alone. D10: All uses of this offer are taken or held for other customers | pass |
| 55 | rule | No uploaded voucher codes left | D5 | D5 | It is expected to earn the most compared with leaving this customer alone. V10: There are no voucher codes left | pass |
| 56 | rule | Voucher is paused | none | none | No action passed the rules for this customer. V10: The voucher is not live | pass |
| 57 | rule | Voucher available: own code | V10 | V10 | It is expected to earn the most compared with leaving this customer alone | pass |
| 58 | rule | Offer for WhatsApp only, asked for email | none | none | No action passed the rules for this customer. D10: The offer is for another channel | pass |
| 59 | rule | Policy does not allow discounts | tier_nudge | tier_nudge | It is expected to earn the most compared with leaving this customer alone. D10: The policy does not allow this type of action | pass |
| 60 | rule | Policy allows no reminders | none | none | No action is expected to earn more than it costs; this customer is best left alone | pass |
| 61 | rule | Gold offer, customer is Bronze | none | none | No action passed the rules for this customer. D10: The offer is for another loyalty tier | pass |
| 62 | rule | Gold offer, customer is Gold | D10 | D10 | It is expected to earn the most compared with leaving this customer alone | pass |
| 63 | rule | Bonus points, not a member | none | none | No action passed the rules for this customer. P200: The offer is for active loyalty members | pass |
| 64 | rule | Near Gold but membership is suspended | none | none | No action passed the rules for this customer. P200: The offer is for active loyalty members | pass |
| 65 | rule | Not in the offer's audience | none | none | No action passed the rules for this customer. D10: The customer is not in the offer's audience | pass |
| 66 | rule | In the offer's audience | D10 | D10 | It is expected to earn the most compared with leaving this customer alone | pass |
| 67 | rule | Offer for Pune, lives in Delhi | none | none | No action passed the rules for this customer. D10: The customer does not match the offer's rules | pass |
| 68 | rule | Offer for Pune, city unknown | none | none | No action passed the rules for this customer. D10: The customer does not match the offer's rules | pass |
| 69 | rule | Offer that selects by gender | none | none | No action passed the rules for this customer. D10: The offer's rules use a field the engine does not use, such as gender, or cannot be read | pass |
| 70 | rule | Cart of 500, minimum is 999 | none | none | No action passed the rules for this customer. D10: The cart is below the offer's minimum | pass |
| 71 | rule | Would leave 30% margin, at least 35% required | D10 | D10 | It is expected to earn the most compared with leaving this customer alone. D20: The offer would leave less margin than the policy allows | pass |
| 72 | rule | Cost of "buy one, get one" is unknown | none | none | No action passed the rules for this customer. BOGO: The cost of the offer is unknown: set its cost per use, or the typical order value in the policy | pass |
| 73 | rule | Free shipping, shipping cost not set | none | none | No action passed the rules for this customer. SHIP: The cost of the offer is unknown: set its cost per use, or the typical order value in the policy | pass |
| 74 | rule | No purchase data and no typical order value | none | none | No action passed the rules for this customer. D10: The cost of the offer is unknown: set its cost per use, or the typical order value in the policy | pass |
| 75 | judgement | No purchase data at all | D10 or none | D10 | It is expected to earn the most compared with leaving this customer alone. D40: Expected to cost more than it brings in | pass |
| 76 | judgement | Has orders, amounts missing: typical value is used | D10 | D10 | It is expected to earn the most compared with leaving this customer alone | pass |
| 77 | rule | Merged profile, asked by the old id | D10 | D10 | It is expected to earn the most compared with leaving this customer alone | pass |
| 78 | rule | Customer of another workspace | none | none | The customer was not found, was deleted, or was merged into another profile | pass |
| 79 | rule | Same email in two workspaces: blocked only in the other | D10 | D10 | It is expected to earn the most compared with leaving this customer alone | pass |
| 80 | rule | In the control group | none | none | This customer is in the control group, which receives nothing so that results can be measured | pass |

## 7. Tested in the app (local copy, made-up shop, 60 devices)

Seen working: overview, program and tiers, members and points, decision policy, offers, vouchers and code import, try a customer, customer
profile, results. Broadcast with an offer: Check showed 33 of 60 customers would get it (23 in the control group, 3 without a code). Send queued 33 messages with 33 different codes;
nothing was really sent. These screens were checked before the fixes in §3 and §4; since then only two texts and one hint changed.

## 8. Not tested: for the check on dev

- **Many people at the same moment.** The test database has one connection, so real parallel requests on one budget or code are untested.
- The Decision Engine step in a workflow, seen in the app. The local copy cannot make workflows; its code has unit tests.
- The timed jobs running by themselves, and a real push message arriving with its code.
- Real customers and real sales.
- Phones: the left menu takes most of the width. That is older than this work.
