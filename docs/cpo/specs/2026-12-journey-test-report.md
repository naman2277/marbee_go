# Test report: Journeys

Date: 2026-12-23. Covers SQL 181, the function `journey-worker` and the Journeys screens.
Spec: [2026-12-journey-engine.md](2026-12-journey-engine.md) · Runbook: [journeys.md](../runbooks/journeys.md)

**State: ready for the dev check. Not "production ready" until gate 10 has passed on dev.**

## How it was tested

- **Automatic:** the real SQL in a small Postgres (PGlite) on this computer. 656 checks in four files, all passing.
  - By the builder: `181_journey_engine` (48), `181_journey_steps` (117), `181_journey_ops` (70).
  - By an independent tester who did not write the code: `181_journey_independent` (421).
- **In the app:** the real screens on the same SQL with made-up customers (`supabase/tests/app/local-backend.mjs`).
- **Never used:** the dev project, a real push, webhook, AI call or customer.

The independent test first found 37 failing checks from 11 defects. All were fixed and the file now passes. Five checks were
adjusted by the builder, not by the tester: two now wait for the new retry delay, one test list is saved the way the app saves
it, and two expect the new daily limit rule (a person with more devices than the limit gets it on the devices used last).

## Every step

Normal, missing data, wrong settings, failure and retry (where a step can fail), two customers on different paths.

| Step | Tested automatically | Tried in the app | Result |
|---|---|---|---|
| Entry: audience | once, repeating, re-entry, maximum, dates, deleted audience, wrong settings | published, 60 people entered | Passed |
| Entry: event | details match or not, twins, unknown visitor, failing entry | settings panel only | Passed |
| Web push | empty names, 2 devices, opt-out, quiet hours, limits, retries, channel off, double run | message written, published, results shown | Passed up to the push queue |
| Email, SMS, WhatsApp, RCS, In-app, App push | publishing refused with the step named, never counted as sent | shown as "Not connected yet" | Passed: **cannot send** |
| Wait, Wait until | time zones, clock changes, midnight, past dates | settings panel only | Passed |
| Wait for event | happened, timed out, late, during a pause | seen running in the sample journey | Passed |
| Condition | profile, audience, event, reaction, reachable, value; both ways | settings panel only | Passed |
| A/B test, Random split | shares over 2,000 people, same path on return | seen running (A/B) | Passed |
| Merge | nested, both exits to one step | settings panel only | Passed |
| Webhook, AI Generate, AI Classify, Best offer | every exit, retry with the same key, lost worker, deleted customer | settings panel only | Passed **without the real call** |
| Update profile | missing value, odd text, second field failing | settings panel only | Passed |
| Add to / Remove from audience | twice, absent, imported list, rule list refused | seen running (add) | Passed |
| Exit | exit step, path that simply ends | seen running | Passed |

## Production gates

| # | Gate | Result | Evidence and limits |
|---|---|---|---|
| 1 | Every step | **Passed** | Table above |
| 2 | No double send, nobody lost | **Passed in part** | Statements made to fail at each stage; the same step run again gives one message. **Two engines truly at once is not tested:** the test database has one connection. Check D6 below |
| 3 | Safety at send time | **Passed** | Opt-out, exclusion, no device, limit, quiet hours set after entry stop the message with the reason. Consent follows the campaign rule: browser permission and no opt-out |
| 4 | Lifecycle | **Passed** | Publish, pause, resume, close, stop, new version, re-entry, merged and deleted profile, deleted audience and channel. Pause, resume, publish, retry, copy and delete also in the app |
| 5 | Isolation | **Passed** | Two workspaces, view-only, signed-out, development against production; `86_rls_isolation` passes. The security review found and fixed SEC-27 |
| 6 | Load | **Passed on a small database** | See below. Speed on Supabase is not measured |
| 7 | Operations | **Passed** | Retry, off switch, late-engine warning, clean-up, runbook. The cron job itself runs only on dev |
| 8 | Time | **Passed** | London, New York and India; clock changes, midnight, past dates |
| 9 | Rollback | **Passed** | The rollback block was run and 181 installed again. Function tests pass. Five older test files fail, in the same way on a clean `main` |
| 10 | Live check on dev | **Not done** | The checklist below |

### Load (one connection, on a laptop)

| What | Time |
|---|---|
| 100,000 people enter | 43.8 s |
| Those 100,000 take their first step | 93 s (about 64,000 a minute) |
| A quiet minute with 100,000 waiting | 0.1 s |
| 10,000 due together: condition and push | 21.7 s (about 27,000 a minute); 10,000 pushes to 10,000 different people |
| Results of one journey | 0.3 s |
| List with 1,001 journeys | 0.1 s |

Query plans use the indexes for due people, due tasks and one person's path. Workspaces and journeys take turns, so one busy
workspace does not hold up the others (tested in `181_journey_ops`).

## Fixed after the independent test

1. A customer deleted while waiting for a webhook, AI or offer step was still sent out with the call.
2. An event entry that kept failing was dropped without a word. Now tried again for a day and shown on the journey.
3. "Add to audience" froze an imported list, so later imports did not show.
4. People already inside used up places of the maximum number of entries.
5. Publishing accepted incomplete settings (no comparison, no weekday, invalid dates, unknown time zone) or gave a raw database error.
6. A saved list counted as empty in a condition.
7. An event after the deadline counted as "Happened".
8. A person with more devices than the daily limit was held for ever.
9. Unusual step ids lost messages or counts.
10. A journey reopened after it had finished did not hear its entry event.
11. "Update profile" emptied a known field when the event had no value for it.

## Known limits

- Only Web push can send. A reaction to a message exists only for Web push.
- A customer removed for good (not just deleted) while inside leaves the step counters one too high.
- Somebody who joins the exit audience during a long wait leaves when that wait ends.
- Any workspace member may still edit **campaigns** through the API (SEC-27): not changed here.

## Dev check (gate 10)

With test profiles only. Use an audience of 2 or 3 test people with your own browsers.

Prepare (founder):

- **D1.** Run `supabase/sql/181_journey_engine.sql` in the SQL editor. It must end without an error.
- **D2.** Deploy `journey-worker` from `supabase/web-deploy/journey-worker.ts`, with "Enforce JWT Verification" OFF.
- **D3.** Wait 2 minutes and run `SELECT * FROM journey_engine_status;`. `last_finished` must be less than 2 minutes ago.

Check (founder and CTO session):

- **D4.** Publish: entry (test audience) → Web push → Wait 2 minutes → Web push → Exit. Close the browser. Both pushes arrive once.
- **D5.** Publish: Web push → Wait for event (clicked, at most 10 minutes) → different pushes on each exit. One person clicks, one does not. They get different messages.
- **D6.** Two engines at once: while a journey has people due, run `CALL journey_engine_run();` in two SQL editor tabs at the same moment. Then this must return no rows:
  `SELECT idempotency_key, subscriber_id, count(*) FROM web_push_outbox WHERE idempotency_key LIKE 'j:%' GROUP BY 1, 2 HAVING count(*) > 1;`
- **D7.** Pause during a wait: nothing arrives after the wait. Resume: it arrives once.
- **D8.** Opt a test person out during a wait: no message, and the path shows the reason.
- **D9.** Webhook to a test address you own, and one AI Generate step (uses AI credits): both show Done on the path.
- **D10.** Publish a second version while somebody waits: they finish on version 1.
- **D11.** Stop: everybody leaves within a minute. An ordinary campaign still runs and sends as before.
- **D12.** Sign in as a view-only member: they see the journey but have no Publish, Pause or Delete.
