# Journeys use the one eligibility check (D-088)

Extends D-056 (preference centre). Status: **Approved 2026-12-23**, built; founder runs the SQL on dev next. Labels: *verified* = read in the code or measured;
*estimate* / *assumption* = not.

## 1. Problem
- A journey checks only the exclusions list, the device and its own quiet hours, message limit and daily limit
  (`journey__push`, sql/181, *verified*). An address in the Suppression hub, or a tenant's suppression rule, does not stop it.
- **Campaigns only record, too.** The check runs in shadow mode unless `tenants.settings.eligibility_v2 = 'enforce'`; no screen
  shows this or can change it (*verified*). A member who adds a rule today will think it blocks. Real-time messages do block.
- **The frequency cap counts devices, not messages.** `complete_web_push` writes one `customer_delivery_log` row per device, and the
  rule counts rows (*verified by a test that fails on the old code*). One push to a phone and a laptop uses 2 of "3 a week". Campaign pushes also have their
  own recipient row, so they can count again. Messages queued but not sent yet are not counted. This affects real-time sends now.
- "Can receive web push" in a journey condition ignores web-push-only exclusions (*verified*).

## 2. Recommendation
Fix the count first. Then ask the one check, once per batch, inside the journey engine, and give the workspace a visible
**Recording only / Blocking** switch that covers campaigns and journeys together.

## 3. Why
- Customer: "do not message this person" must hold wherever the message comes from.
- Business: opt-out handling is a trust and compliance point in every sales conversation (*assumption*).
- One place to change: every journey message passes through `journey__push` at the moment of sending (*verified*).

## 4. Product design
- **Rules and Suppression hub tabs:** a strip at the top. "Recording only: campaigns and journeys note who would be skipped, but still
  send" or "Blocking: people who match are skipped". Real-time messages always block, and the strip says so. Members who may change
  workspace settings get a button; the confirmation shows how many people the check would skip today.
- **Journey, Send Web Push step:** "Type of message": Marketing (default) or Transactional ("order updates, OTP; ignores marketing
  rules, never a legal opt-out").
- **Person's path and journey report:** skipped with the reason ("Suppression rule: Max 3 a week"). In recording mode the message is
  sent and the step shows "would have been skipped: …".
- **Test run:** shows the same result and sends nothing. It counts its own earlier messages towards rules and the journey's message limit, and moves its clock over waits (2026-12-24). Simulated messages are written and undone inside `journey_test`; quiet hours and the workspace daily limit are not simulated.
- States: no permission = strip without a button; preview failed = the switch stays available with a plain error. Mobile: strip stacks.

## 5. Technical architecture
- `journey__batch` moves up to 200 people. If the version has a send step, it calls `eligibility_check_internal` **once for the batch**
  per message type used, and `journey__push` reads the answer. Measured on the local test database: 200 single calls ≈ 1,500 ms, one
  call for 200 ≈ 17 ms. So never one call per person in the normal path.
- One exception: a person who gets a second message in the same move is checked again alone, so the cap sees the first one.
- Blocking: result `skipped`; the person continues in the journey. Recording: sent as today, with the reason in the step history.
  Today's exclusion, device, quiet-hours and limit checks stay in both modes, except that in blocking mode a transactional message
  is held back by legal opt-outs and hub entries only, not by marketing exclusions.
- Anonymous subscribers have no profile, email or phone: only the device checks apply. If the device now belongs to a known
  customer, that customer is checked.
- If the check itself fails: the step is tried again after 1, 5, 15 and 60 minutes, with the error in the person's path. Nothing is sent unchecked.
- The check runs when the first person in the batch reaches a message, so batches without a message cost nothing. Where script 151 is
  not installed, journeys work as before.
- The "can receive" condition also respects web-push exclusions.

## 6. Database & API
- **sql/151 (edited in place; planned as 154):** it still has to be re-run everywhere, so this saves a script and an order to remember. The frequency cap counts distinct messages. For web push it reads `web_push_outbox` by `idempotency_key`
  (queued + sending + delivered), as the journey limit already does. That table keeps 30 days; for a longer window,
  older deliveries of one journey in the same hour count as one. Other channels keep the delivery log. Also `eligibility_mode(tenant)` (read) and `eligibility_mode_set(tenant, mode)`: permission
  checked on the tenant, audited, only `shadow` / `enforce` accepted.
- **sql/181 (edited in place):** that file is re-run by its owners, so a separate override would be lost on the next run.
- **sql/184:** the report also lists "Sent. Blocking would skip it".
- No new tables. No edge-function change. **Run order:** 150, 151, 181, 183, 184 (183 replaces a function of 181, so it always follows 181).

## 7. Cost
₹0. About 0.1 ms of database time per person per batch (*estimate* from the local measurement).

## 8. Scalability
Cost grows per batch, not per person. The outbox already has an index for the per-person count, made for the journey limit
(sql/181, *verified*).

## 9. Risks and rollback
| Risk | Handling |
|---|---|
| Two sessions edit sql/181 | Start after the Journeys session's current work is merged; one small, separate commit |
| Blocking stops more people than expected | Recording is the default; the switch shows today's number first |
| Inactive profiles get journeys today; blocking stops that | Listed in the confirmation |
| Fixing the count lets more real-time messages through | Correct behaviour, stated in the PR |
| Slower batches | Speed test in the suite: 200 people, one check |

Rollback: switch to Recording only (immediate). Full: run the previous 151, 181, 183 and 184.

## 10. Implementation plan
1. sql/151: frequency-cap count, with a test that first shows today's fault (two devices, one message); mode functions.
2. sql/181: batch check, step result, "can receive" condition; tests for both modes, anonymous devices, two messages in one move, tenant isolation.
3. Screens: strip and switch, message type on the step, reasons in the path and report; unit tests.
4. Founder runs 150, 151, 181, 183, 184 on dev; one real journey in each mode; `/code-review`, `/security-review`; PR.

## 11. Acceptance criteria
- One push to a customer with two devices counts as one message.
- Blocking: a hub address and a rule match are skipped with the reason, and the person continues.
- Recording: the same people get the message, and the step shows what would have happened.
- Transactional ignores marketing rules, never a legal opt-out.
- A member of another workspace, or without permission, cannot read or change the mode.
- Existing journey tests pass unchanged; a batch of 200 makes one check per message type.

**Not included:** Web Push campaigns sent from the Web Push screen have their own exclusions and do not use this check either
(frozen module, D-023). That needs its own decision. Requiring a subscription to a service per step waits for D-056 phase 2.

## 12. Final decision
**APPROVE WITH CONDITIONS** (CTO), P1. Conditions: count fixed first; recording stays the default; starts after the Journeys session's
work is merged; founder validates on dev before merge.
