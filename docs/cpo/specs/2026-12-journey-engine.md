# Journeys: every customer on their own path

- **Status:** approved with conditions (D-072, 2026-12-23) · **Priority:** P1
- **Asked by:** the founder. "Customers enter the journey, each has their own path, once we publish it goes live, like Adobe AJO. Same UI and canvas as Campaigns."

## 1. Problem

Campaigns send one message to many people at one time. Marbee has no way to react to one person over time ("three days
after sign-up, if they did not buy, remind them"). There is a Journeys screen, but its engine ran inside the browser: close
the tab and everybody stops. Nothing recorded who was where, and nothing stopped a message from being sent twice.

## 2. What the customer (the marketer) does

1. **Campaigns > Journeys > Create journey.** Same list, folders, search and status chips as Campaigns.
2. On the canvas, picks who enters (an audience or an event), then drags steps: message, wait, condition, split, action, exit.
3. The checks list says what is missing, in plain words, and clicking a line opens that step.
4. **Test** walks up to 10 chosen profiles through at once. Waits are skipped and nothing is sent.
5. **Publish.** The journey is Live. Each person enters, moves and leaves on their own. The browser can be closed.
6. The canvas shows live numbers on every step. The dashboard lists the people inside; one click shows one person's path.
   The same path is on that person's Customer 360 page.
7. Pause, close to new people, stop, or publish a new version. People inside finish on the version they entered on.

## 3. Screens

| Screen | Route | Notes |
|---|---|---|
| List | `/journeys` | Campaign list look: folders, search, status filter, entered / inside now / finished / messages |
| Dashboard | `/journeys/:id` | Tabs: Overview, Customers, Versions. Buttons: Open canvas, Pause / Resume, Close, Stop |
| Canvas | `/journeys/:id/canvas` | Campaign canvas look: same toolbar, palette, cards, circles, links, dotted grid, inspector |
| Customer path | drawer on the dashboard and Customer 360 | One person, step by step, with times and reasons |

All four have loading, empty, error and ready states and work with the keyboard.

## 4. Decisions

**One builder, one store.** Journeys keep `journeys` + `journey_versions`, drawn on one new canvas that looks like the
campaign canvas. We did not reuse `DataJobDetailPage` / `data_jobs`:

- Campaign steps work on whole lists (Read schema, Join, Union, Remove duplicates). They mean nothing for one person.
- That page is one 4,662-line component bound to runs of a list. Bending it risks campaigns that work today.
- `journeys` already has folders, Customer 360 links and permissions.

What is shared: the look, the push message editor, the customer condition editor, the audience engine, the push outbox and
its worker, and the webhook, AI and Best offer executors. The old journey builder and the browser engine are removed.

**The engine lives in the database.** pg_cron starts it every minute; it works for up to 45 seconds in small batches.
Moving a person and queuing their message happen in **one transaction**, so a crash undoes both or keeps both. Only steps
that must call the internet (webhook, AI, Best offer) go to one small edge function, `journey-worker`.

## 5. Technical design

### Data (SQL 181)

| Table | One row per | Written by |
|---|---|---|
| `journey_runtime` | journey that was ever published: state, live version, entry rules, counters | engine and permission-checked functions |
| `journey_published_versions` | published version, frozen | `journey_publish` only |
| `journey_instances` (extended) | customer in a journey: step, state, next due time, attempts, context, exit reason | engine only |
| `journey_step_history` | thing that happened to a person at a step (kept 90 days) | engine only |
| `journey_step_stats` | step: entered, passed, failed, exited, sent, skipped | engine only |
| `journey_listeners` | event a live journey listens to | `journey_publish` |
| `journey_event_inbox` | event waiting to be looked at (removed once handled) | trigger on `events` |
| `journey_tasks` | webhook / AI / offer call for one person, with a lease | engine and `journey-worker` |

### States

Draft (never published) → **Live** → Paused ⇄ Live · **Closed** (nobody new, people inside continue) · **Stopped**
(everybody leaves) · **Finished** (closed or past its end date and nobody left inside).

### One minute of the engine

1. **Events.** Wake people waiting for that event, apply exit and goal events, let new people in.
2. **Audience entries that are due.** One statement adds everybody who may enter.
3. **People who are due.** For each journey in turn, take up to 200 with `FOR UPDATE SKIP LOCKED`, walk each one until they
   must wait, write history and counters, commit. Journeys take turns, so one large journey cannot block the others.

One person's error is caught alone: retried after 1, 5, 15 and 60 minutes, then marked Failed with the reason.

### Never twice

- A person moves inside one transaction with a row lock. Push rows use the key `j:<instance>:<step>` with a unique index.
- Webhook, AI and offer calls have one task per person and step (unique), a 5-minute lease, at most 3 tries and a stable
  `Idempotency-Key`. A webhook whose worker died after the call but before saving is called again with the **same key**, so
  the receiving system must honour that key. That is the one place we cannot promise "exactly once" alone.
- One active visit per person per journey: a unique index, not a check in code.

### Re-entry, limits, exits

Re-entry: never, always (after leaving), or after N days. Optional: maximum number of entries, start and end date, maximum
time in the journey. Exit events, exit audience and a goal event (optionally ending the journey) are checked for everybody inside: events within a minute, also during a pause; the exit
audience each time a person is moved, so somebody in a long wait leaves when the wait ends, before the next step.
People who are already inside do not count as new entries towards the maximum.

- **During a pause** nobody enters: entry events that happen then are not caught up after Resume.
- **Publishing a paused journey starts it again**; the publish question says so.
- **"Wait 1 day" is 24 hours**, so the local time moves by an hour over a clock change. "Wait until 09:00" stays 09:00.
- An entry event that cannot be handled is tried again after 1, 5, 15 and 60 minutes, then hourly for a day, and the journey shows it.

### At send time (not at entry)

Order: opted out or excluded → skip · no reachable device → skip · quiet hours → hold until they end · frequency cap reached
→ skip · workspace daily limit reached → hold until the next day (more devices than a whole day's limit: the devices used last). "Skip" means the person moves on and the reason is shown.
Consent is the same rule as for campaigns: the browser's own permission and no opt-out or exclusion; the profile field "web push consent" is not read.
Webhook, AI and offer steps never send out a person who was deleted meanwhile.
A message is shown as **Queued**, then Delivered or Failed from the push worker. Never "sent" before it was.

### Merged profiles

`customer_merge` moves journey rows to the kept profile. If the kept profile is already inside the same journey, the other
visit ends with the reason "merged profile", so nobody is in twice. History is kept and shown on the kept profile.

### API (all check a permission and take the workspace from the journey, never from the caller)

`journey_check`, `journey_test` (`journeys.write`) · `journey_publish`, `journey_set_state` (`journeys.publish`) ·
`journey_list_stats`, `journey_stats`, `journey_customers`, `journey_customer_path`, `customer_journey_visits`
(`journeys.read`) · `journey_remove_customer` (`journeys.publish`).
Worker only: `journey_tasks_claim`, `journey_task_complete`.

## 6. Steps

**Live** = works end to end. **Not connected yet** = can be placed on a draft, cannot be published.

| Step | What it does for one person | State | How it is tested |
|---|---|---|---|
| Entry: audience | Everybody in the audience enters once, or again every hour, day, week or month | Live | once, repeat, re-entry rules, limit, start / end date, deleted audience |
| Entry: event | Enters when the event happens, optional rules on the event's details | Live | match, no match, unknown person linked later, two events at once |
| Web push | Queues a personalised push to the person's devices | Live | normal, no device, opted out, quiet hours, cap, daily limit, empty name, no channel, double run |
| Email, SMS, WhatsApp, RCS, In-app, App push | Nothing yet: no provider or not built | Not connected yet | publishing is refused with the step named |
| Wait | Minutes, hours, days or weeks | Live | before due, due, paused past due |
| Wait until | A date and time, or the next chosen time / weekdays | Live | past date passes at once, future holds, weekday |
| Wait for event | Until an event, or a reaction to an earlier push; two exits: Happened, Timed out | Live | happened, details do not match, timed out, event just before arrival |
| Condition | Yes / No on: profile fields, audience membership, event done, push reaction, reachable by push | Live | each kind both ways, empty fields, deleted audience |
| A/B test | 2 to 5 paths by percentage; the same person always gets the same path | Live | shares add up to 100, stable on repeat, 2,000-person spread |
| Random split | 2 to 5 paths by percentage, drawn fresh on every visit | Live | spread, wrong shares |
| Merge | Brings paths together | Live | both paths arrive |
| Webhook | Calls an https address; exits: Done, Failed | Live | done, failed, retry after crash, stopped before the call |
| AI Generate | Writes a text field used by later messages; exits: Done, Failed | Live (needs an AI key or credits) | same as webhook, plus the value in a later push |
| AI Classify | Picks one of your labels; one exit per label, Unsure, Failed | Live (same) | each exit |
| Best offer | Asks a decision policy; exits: Offer, No offer | Live | both exits, fields in a later push |
| Update profile | Sets chosen profile fields | Live | value, template value, field not allowed |
| Add to / Remove from audience | Changes a fixed-list audience | Live, fixed lists only | add, twice, remove, rule-based refused |
| Exit | Ends the journey | Live | exit, and a path that simply ends |

**Not offered:** list steps (Read schema, Join, Union…), database write and file export (campaign workflows do these),
subscribe / unsubscribe to a service, journeys inside journeys, loops. A path may never return to an earlier step.

## 7. Cost

No new vendor or paid service. Database: about 1 KB per person inside and 0.3 KB per step passed, removed after 90 days.
1 million steps a month ≈ 300 MB (*estimate*). AI steps use the existing metered credits.

## 8. Scale

Target 1,000 workspaces and several 100,000 people waiting. Waiting people cost nothing: the engine reads only due rows
through a partial index on `(journey_id, next_run_at)`. No full scans in the minute loop. First limit: one engine run handles
one batch at a time; a second cron line doubles it safely (rows are locked and skipped). Measured numbers are in the test report.

## 9. Security

RLS on every new table, read-only for members of the workspace; no direct writes from the browser. SECURITY DEFINER functions
set `search_path` and are revoked from PUBLIC and anon. The worker accepts only the server key. The webhook step keeps its
private-network guard. Suspended workspaces are skipped. Test runs never write to the outbox, tasks, audiences or profiles.

## 10. Risks and rollback

| Risk | Answer |
|---|---|
| Two engines at once | row locks and unique indexes; tested |
| An old event import starts thousands of journeys | events older than 24 hours never start or wake a journey |
| A wrong journey goes live | Pause is instant; Stop also cancels pushes still queued |
| Engine error slows event collection | the trigger only copies matching events and never raises an error |

Rollback: header of SQL 181 (unschedule the cron line first, then drop; drafts are kept). The app falls back to "not switched on yet".

## 11. Acceptance criteria

- [x] Journeys sits directly below Broadcast; list, dashboard and canvas look like Campaigns.
- [ ] Publish, close the browser: people keep moving. (Needs the cron job: dev check D4.)
- [x] Two people take different paths in the same journey, at their own times.
- [x] A new version does not change the path of people already inside.
- [ ] A crash in the middle, or two engines at once, never sends twice. (Crash: passed. Two at once: dev check D6.)
- [x] Opt-outs, quiet hours, caps are applied at the moment of sending.
- [x] Every step of section 6 is in the test report.
- [x] Another workspace can neither see nor change anything; `86_rls_isolation` passes.

### Production gates

Asked for by the founder ("tested properly and made production ready"). Each is reported in
[the test report](2026-12-journey-test-report.md) as passed, failed or not tested, with the evidence. Until gate 10 has
passed, the work is called "ready for the dev check", not "production ready".

1. **Every step:** normal, missing data, wrong settings, failure and retry, two customers on different paths. A step that does not pass is not offered.
2. **No double send, no lost customer:** the engine is killed at each stage and two run at once; everybody ends in the right place with one send per step.
3. **Send-time safety:** an opt-out, exclusion, missing consent, message limit or quiet hours set after entering still stops the message, with the reason recorded.
4. **Lifecycle:** publish, pause, resume, close, stop, new version with people inside, re-entry, merged profile, deleted customer, deleted audience or channel.
5. **Isolation:** two workspaces, and development against production, on every table, function and worker path. Security review of the whole change with findings fixed.
6. **Load:** 100,000 waiting and 10,000 due together, with times and query plans. One busy workspace does not hold up the others.
7. **Operations:** stuck people recover by themselves, failures are visible with a retry, a quick off switch, engine health visible, step details have an end date, a [runbook](../runbooks/journeys.md).
8. **Time:** time zones, daylight saving, waits across midnight, "until" times already past.
9. **Rollback:** tested for each SQL script; running campaigns are not affected; the campaign, worker and push tests still pass.
10. **Live check on dev:** the ordered checklist in the test report, with test profiles only.
