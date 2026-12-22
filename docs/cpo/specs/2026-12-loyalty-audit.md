# Loyalty, offers, vouchers and decisions: audit (2026-12-23)

Read on `main` at `9108cfa`. "Reproduced" = run on a test copy of the database (all scripts up to 180). Nothing was run on dev.

## Summary

- **There is no points ledger.** Balances are two numbers that nothing changes: no earning, spending, expiry or refunds.
- **Vouchers are not real.** The page saves them with an id the database refuses, hides the error, and keeps the codes in
  one browser's storage. No code can be issued to a customer or redeemed.
- **Offer budgets and limits never count down**, so an offer with a budget runs for ever.
- **Three decision engines, only one used**: the workflow step. The screen called Decision Engine uses invented numbers.
- **Two security faults** (P0): writing into another workspace's customer, and view-only members changing points.

## Every function

| # | Function | Status | Evidence | Priority | Fixed in |
|---|---|---|---|---|---|
| 1 | Create or edit a program | Works | `upsert_loyalty_program`, permission checked | – | – |
| 2 | Tiers | Only looks | Read-only panel, no way to add or change one; only the demo workspace has tiers | P1 | 200 |
| 3 | Enrol a customer | **Broken, unsafe** | Reproduced: an admin of A enrolled B's customer; the trigger then writes on B's profile. No screen calls it | **P0** | 200 |
| 4 | Earn points from orders | Missing | No code changes `points_balance` | P0 | 200 |
| 5 | Spend points | Missing | – | P0 | 200 |
| 6 | Expire points | Missing | – | P1 | 200 |
| 7 | Tier up / down | Missing | Tier is set once, at enrolment | P1 | 200 |
| 8 | Refund takes points back | Missing | – | P1 | 200 |
| 9 | Members list | Partly | First 100 only, no search or history. The tab is called "Member Ledger" but there is no ledger | P1 | screens |
| 10 | Who can change points | **Broken, unsafe** | Reproduced: a view-only member set balances to 999,999 (`GRANT ALL`, rule checks workspace only) | **P0** | 200 |
| 11 | Overview numbers | Partly | Counts at most 1,000 members (the row limit) and adds points from those | P1 | screens |
| 12 | Merge two loyalty members | Refused | `customer_merge` stops: "Combine those first", but there is no way to combine | P1 | 200 |
| 13 | Create or edit an offer | Partly | SQL 62 replaced the permission check of 47 with "is a member"; a viewer passes it. The saved audience limit is dropped | **P0** | 200 |
| 14 | Offer budget and redemption limits | Only looks | `budget_spent` and `redemption_count` are read but never increased anywhere | P0 | 201, 202 |
| 15 | Voucher campaign | Only looks | Reproduced: id `camp_…` is refused (`invalid input syntax for type uuid`); the page ignores the error | P0 | 201 |
| 16 | Voucher codes | Only looks | Made with `Math.random()` in the browser, never checked for repeats, kept in `localStorage` | P0 | 201 |
| 17 | Give a code to a customer | Missing | – | P0 | 201 |
| 18 | Redeem a code, once | Missing | Nothing redeems; so neither "two people" nor "twice" is prevented | P0 | 201 |
| 19 | Voucher expiry | Only looks | The date is stored and never checked | P1 | 201 |
| 20 | `decide_best_offer` (47) | Partly, unsafe | Reproduced: 20 calls for one customer gave `HHHHoooHHHHHoooooHoo` (H = control group). Ignores consent, audience and eligibility rules. Not used by the app's workflows | P0 | retired by 202 |
| 21 | Workflow step "Decision Engine" | Partly | Server side, tested. Same random control group; adds up an offer's "value" of 15 (%) and 200 (₹) as if they were the same unit; ignores consent; does not reserve budgets | P0 | 202 + worker |
| 22 | Decision Studio page | Only looks | Policies in the browser; `customerToFeatures` fills missing data with `Math.random()`, including **consent** | **P0** | removed |
| 23 | Older `DecisionEnginePage` | Unreachable | No route | P2 | removed |
| 24 | `decide_next_best`, `_v3` (61, 70) | Unused | No real caller | P1 | retired by 202 |
| 25 | Machine learning | Only looks | `lib/decisions/ml.ts` runs in the browser on invented values; its table of models is empty | P0 | 203 |
| 26 | Uplift, results | Missing | No outcome is ever joined to a decision | P0 | 203 |
| 27 | Offer in a workflow campaign | Partly | Offer name and value reach the message through `{{offer_name}}`; no voucher code | P0 | worker |
| 28 | Offer in a Web Push broadcast | Missing | Any `{{token}}` is refused by the server | P1 | 204 |
| 29 | Offer in Email, SMS, WhatsApp, RCS broadcasts | Drafts only | These channels cannot send yet | P2 | – |
| 30 | Customer 360 "Offers & Eligibility" | Partly | Real profile data, but judged in the browser by a third copy of the rules, without consent, budget or limits | P1 | screens |

## Customer lifecycle

| Step | Before | After this work |
|---|---|---|
| Enrol | Function only, unsafe | Safe function and a button |
| Earn | – | From purchase events (switch per program) or by hand |
| Burn | – | Only up to the balance, never twice |
| Expire | – | Oldest points first, daily job |
| Tier up / down | – | After every change and daily; down only if the program has a qualifying period |
| Refund | – | Takes back the order's points in proportion; the balance may go below zero |
| Voucher issue / redeem / expire | – | One code, one customer, one use; expiry checked |

## Things worth knowing

- Purchases are not a table: they are `events` with the role "purchase" (SQL 141). Orders, value and recency come from there.
- There is no product catalogue, so product recommendations are not built.
- Marbee cannot create a discount inside the brand's shop. For a code to work at checkout it must exist there: the brand
  uploads its shop's codes to Marbee, or exports Marbee's codes and adds them to the shop.
