# Campaign launch flow: honest status, launch checklist, clear deliveries and reports

Date: 2026-12-02 · Owner: CTO · Decision: D-029 (Phase A built on `claude/campaign-launch-flow`; Phase B approved by the founder 2026-12-02, built on `claude/campaign-send-phase-b`)

## Design review of `/campaigns/:id` (before)

Persona: the CRM/retention marketer (01-product-vision) who sets up a campaign, gets it approved and launches it,
and the growth head who reads the result.

Issues, ranked by user impact (all *verified* in code and on the founder's screenshot of campaign "nn"):

| # | Issue | Why it hurts | Fix |
|---|---|---|---|
| 1 | Header says **Running** and banner says **"Live since Dec 1"** while nothing was ever sent. `deriveCampaignStatus` maps `journeys.status = 'published'` to running, and the banner falls back to `updated_at` for the date. | The marketer believes customers are getting messages. | Status derived only from server state: Live/Sending appear only once a send has executed. |
| 2 | **The server never sends from a campaign workflow.** `pipeline-run-worker` has no executor for `action_email/sms/whatsapp/push`: it marks the step `skipped` and passes the whole input through as `records_out`. The dashboard counts `records_out` as **sent**, so the first run shows "Finished · N sent" with zero messages sent. Dry-run / preview runs are counted the same way. | Fake numbers in reports; a false "Completed". | Count a send only when the step `succeeded`; show a `skipped` send as "Not sent — the server did not run this channel"; ignore dry-run/preview runs for sends (use them for audience counts only). |
| 3 | Email is shown as approvable and launchable, but Marbee Mail (SES) is not built. | The campaign looks ready when it can never send. | Per-channel server readiness: "Email provider not configured" (blocking), with a link to the place to fix it. |
| 4 | No launch sequence: a small "Approval ▾" menu; Health says "Add schedule dates", "Workflow not run yet", but nothing blocks Activate. | The marketer does not know what to do next or in which order. | A launch checklist (stepper) with blocking checks, each linking to where to fix it; Launch is disabled until all pass. |
| 5 | **Save** is the primary button on a read-only dashboard; "Cancel the campaign" is the only banner action (two competing primaries, one destructive). | Breaks "one primary action per view" (06 §2.1). | Save only on the Edit tab. The banner's primary action follows the status (Launch / Resume / Restore); Cancel is a secondary in the ⋯ menu or banner. |
| 6 | Delivery card: Population "—" and Sent "—" with no reason; the third tile switches between "Failed" and "Contact date". | "—" reads as broken. | Fixed tiles: Audience · Sent · Delivered · Opened/Clicked · Failed, each with the reason when empty ("Not counted yet", "Nothing sent yet"). |
| 7 | Reports show zero KPI tiles before sending and say nothing about when data will appear. | Looks broken. | Empty states that explain what appears and when; funnel + per-delivery breakdown. |
| 8 | Status vocabulary differs from 06 §2.5 (Running vs Live). | Inconsistent across modules. | Draft · In review · Approved · Scheduled · Sending · Live · Paused · Completed · Cancelled · Failed · Archived (06 list plus the review states). |
| 9 | Cancel looks the same as Completed afterwards (both are "end date passed"). | History is misleading. | Record `settings.campaign.cancelled_at/by`; status **Cancelled**. |

Kit components that should exist (06 §4): StatusBadge, ConfirmDialog, Stepper/Checklist. Built locally in
`components/campaigns/` for now; promote when a second screen needs them.

## PROBLEM
A marketer cannot tell whether a campaign is sending, what is blocking it, or what happened. The screen
claims "Live" with nothing sent and would show fake sent counts after a run.

## RECOMMENDATION
Two phases.

**Phase A (UI only, ₹0, no SQL, no deploy) — built now, treated as bug fixes:**
1. Honest status model in a pure module `lib/campaign-launch.ts` with unit tests.
2. Delivery truth in `foldExecution`: sends counted only from `succeeded` steps of real runs; `skipped` = not sent;
   dry-run/preview = audience count only.
3. Server send readiness per channel (today: none — email not built; push/SMS/WhatsApp steps have no server executor).
4. Launch checklist on the Overview with blocking checks and fix links; Launch disabled until done.
5. Delivery cards with an explicit two-step approval (content, then targeting) and honest tiles.
6. Reports: funnel, per-delivery table, explanatory empty states. Engagement fetching and the time series stay as
   they are (owned by the Analytics PR #12) to avoid conflicts.
7. Remove Save from the dashboard; record cancellation.

**Phase B (server, needs the founder's verdict):** make Web Push really send from a campaign.
- `pipeline-run-worker`: an `action_push` executor that calls `enqueue_web_push` per customer row
  (idempotency key = run + node + customer), records sent/failed truthfully.
- Approval gate enforced on the server: the worker refuses a send step whose content/targeting approval is not
  `approved` in `journeys.settings.campaign.approvals` (today approvals are UI-only).
- "Count audience" = a dry-run up to the send step (worker must also skip `target_webhook` in dry runs).
- "Send now" / "Schedule" from the dashboard.
- Effort *estimate*: 2–3 days. Cost: ₹0 (existing push queue). Risk: real sends; behind approval gate.

## WHY
The server is the runtime (D-005): the UI must show what the server did, not what the browser hopes. Phase A
removes every false signal without touching the backend; Phase B is the smallest step to a real send.

## PRODUCT DESIGN (Phase A)
- **Header:** name, status badge, campaign ID, owner, dates. Actions: ⋯ menu only (Save appears on Edit when dirty).
- **Status banner:** one sentence saying what is true now and what happens next; one primary action by status.
- **Launch checklist** (Overview, left column, replaces Health): 1 Deliveries · 2 Channel connected ·
  3 Content approved · 4 Targeting approved · 5 Audience counted · 6 Schedule set. Each row: state icon, one-line
  reason, "Fix" link (Edit tab, Targeting tab, delivery card, builder, settings page).
- **Delivery card:** state pill with reason; tiles Audience · Sent · Delivered · Opened · Clicked · Failed;
  approval steps "1 Content → 2 Targeting" with Approve/Reject buttons; blocked-channel notice.
- **Reports:** KPI row, funnel (Audience → Sent → Delivered → Opened → Clicked), per-delivery table, existing
  time series; empty state "Nothing has been sent yet. Numbers appear here after the first send…".
- States: loading/empty/error/success kept; tablet width: two columns collapse to one below `lg`.

## TECHNICAL ARCHITECTURE / DATABASE & API
Phase A: no schema change. `settings.campaign.cancelled_at/cancelled_by` is a new key in existing JSON.
Reads only: `data_job_runs.run_mode` (sql/60, already selected via `*`).

## COST IMPACT
₹0 for both phases.

## SCALABILITY
Unchanged: same queries. Status derivation is O(deliveries).

## RISKS / ROLLBACK
- Campaigns previously shown "Running" now show In review / Approved — intended. List filter values change.
- Rollback: revert the PR; no data migration.

## IMPLEMENTATION PLAN
A1 status lib + tests · A2 fold fixes · A3 checklist + banner · A4 delivery cards · A5 reports · A6 dev harness
scenarios · A7 verify on dev. Phase B after verdict.

## ACCEPTANCE CRITERIA
- Campaign "nn" (published, email delivery, approvals pending, never run) shows **In review**, banner names the
  blockers, Launch disabled, "Email provider not configured" visible.
- A run whose send step was `skipped` shows Sent 0 and "Not sent".
- Status tests pass: `node --test apps/web/tests/campaign-launch.test.ts`.

## FINAL DECISION
Phase A: **APPROVE** (CTO, bug fixes within the approved Campaigns module, ₹0, no backend).
Phase B: **APPROVED by the founder 2026-12-02** with the conditions: server approval gate, idempotency, tested on dev with
the founder before merge.

## Phase B — as built (2026-12-02)

**User journey.** Approve content → approve targeting (needs the `journeys.publish` permission) → **Count audience**
(a test run up to the Send step; nothing is sent) → **Send now** or **Schedule** (date + time, 5 min to 90 days ahead)
from the status banner, after a confirm dialog that shows the last count. The delivery shows Scheduled → Sending → Sent;
Cancel campaign stops a scheduled send.

**Server (SQL 101 + pipeline-run-worker).**
- `campaign_approvals` (journey, delivery key `<job>:<node>`, kind, status, snapshot, who, when): members read it; only
  `set_campaign_approval` writes it. Undoing the content also resets the targeting.
- Snapshot: content = the Send step's type + config; targeting = every step upstream (type, config, disabled) + edges.
  Labels and canvas positions are ignored. App copy: `apps/web/src/lib/campaign-approval-snapshot.ts`; worker copy:
  `pipeline-run-worker/approval.ts`; `apps/web/tests/campaign-approval.test.ts` keeps them identical.
- `start_campaign_send(job, send_at?)`: permission, workspace active, campaign not archived/paused/cancelled/ended, no
  rejected approval, at least one fully approved delivery, no other send queued for that workflow (advisory lock); pins
  a version equal to the current workflow (publishes one if needed); inserts the run with `send_authorization`
  (status `scheduled` + `scheduled_for` for later sends). `release_scheduled_campaign_sends()` (cron, every minute)
  queues them when due; the existing sweep starts the worker (needs the Vault secrets `pipeline_worker_url` /
  `pipeline_worker_key`).
- Trigger on `data_job_runs`: the browser can never set `send_authorization`, and may only cancel a send.
- Worker `action_push`: skip (not sent) without authorisation or when the campaign is paused/archived/cancelled/ended;
  fail without retries when an approval is missing or the graph changed since; refuses `{{personalisation}}`, APNs,
  and audiences over the 50,000-row run cap. Customer id = `customer_id` or `id` of each row. Queues through
  `enqueue_web_push_internal` in 50,000-customer chunks. records_out = devices queued; records_failed = over the daily cap.

**Not in Phase B.** Recurring campaign sends from a workflow schedule (they never send: a member could change the cron),
per-person personalisation, email/SMS/WhatsApp senders.
