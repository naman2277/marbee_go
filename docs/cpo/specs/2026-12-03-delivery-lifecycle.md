# Delivery lifecycle: prepare, suppress, then Send now (D-030)

**Date:** 2026-12-03 · **Status:** approved by the founder ("build it completely, properly functional", 2026-12-03) ·
**Mockups:** `mockups/delivery-lifecycle/` (dev page `/dev/delivery-lifecycle`) · **Builds on:** D-029 Phase B (SQL 101).

## Problem

Today a campaign workflow run sends Web Push the moment it reaches the Send step. It only does that if someone approved
both content and targeting up front and started the run with Send now. The founder wants to see who will get the
message *before* anything leaves: the real list of people, who was suppressed and why. They also want to confirm the
send there.

## User journey

1. A campaign workflow runs: manually, on its schedule, or with **Run now** / **Schedule run** on the campaign. When
   the run reaches a Send step, a **delivery** appears on the campaign Overview.
2. The delivery moves through these statuses:
   - **Preparing**: one row per person is inserted into `customer_delivery_log`, with status *Pending confirmation*;
   - **Suppressing exclusions**: rows that fail a rule are marked *Excluded*, with a reason and the rule;
   - **Ready to send**.
3. The user opens the delivery. The full page has three tabs:
   - **Content**: the message, a preview, and who approved it;
   - **Targetable audience**: the log rows that are not excluded, with status, reason and message ID. Configure
     columns adds any customer field, linked through `customer_id`;
   - **Exclusions**: counts grouped by reason, plus the excluded people with reason and rule.
4. **Send now** opens a confirm dialog showing targeted, excluded and will-receive counts, and warns it can't be
   recalled. **Yes, send now** sends it.
5. While it sends, each row moves *Pending confirmation* → *Sending* → **Sent** (reason "Sent") or **Failed**
   (reason = why). The delivery moves Sending → **Sent**.
6. A ready delivery can be **Cancelled** instead. Its rows become *Cancelled*.

## Rules (server-side)

- **Preparing never sends.** Any real run of a workflow that belongs to a live campaign prepares its Web Push steps.
  Dry runs and previews skip Send steps, as before. A workflow outside a campaign is skipped, as before.
- **Send now** is the only thing that sends, through `send_campaign_delivery`. It requires all of the following:
  - a signed-in user with `journeys.publish`;
  - an active workspace;
  - a campaign that is not archived, paused, cancelled or ended;
  - a delivery that is *Ready*;
  - the delivery's **content approved**, with the approved snapshot equal to the content the delivery captured.
- **Targeting approval is retired.** Reviewing the prepared audience and pressing Send now replaces it.
  `start_campaign_send` (Run now / Schedule run) no longer needs approvals, because a run only prepares.
- **Suppression rules**, in order. Each excluded person gets the first rule that matched:
  1. *On exclusion list*: an active row in `exclusions` for Web Push or all channels. The rule shows that row's reason;
  2. *Customer deleted or merged*;
  3. *No active Web Push subscription*: no active, granted browser linked directly or through an identity.
  These match what the push outbox enforces. Rows without a customer ID and duplicate rows are only counted.
- **Sending** reuses the push outbox (`enqueue_web_push_internal`), with idempotency key `cdlv:<delivery id>`. The
  outbox keeps its usual guarantees: exclusions re-checked at send time, the daily cap, one push per device, and retries.
  - The first 5,000 people are queued immediately; a cron job queues the rest within a minute.
  - People the outbox would not queue are marked *Failed* with the reason: excluded since preparation, no active
    device any more, or the daily Web Push limit was reached.
- **Results**: a trigger on `web_push_outbox` updates the person's log row:
  - *delivered* → Sent;
  - *failed* or *skipped* → Failed with the error, unless another of their devices already got it.
- **Delivery finishes** when nothing is left to queue or in flight. The cron job sets it to *Sent*.

## Data

- `deliveries` (existing, unused until now) gets new columns: `kind = 'campaign'`, `run_id`, `job_id`,
  `node_id`, `delivery_key`, `name`, `content`, `content_snapshot`, `confirmed_by`, `confirmed_by_name`,
  `confirmed_at`, `cancelled_by`, `cancelled_at`, `error`. `stats` holds targeted, excluded, rows without a customer
  ID, and duplicates. `status` carries the lifecycle (preparing · suppressing · ready · sending · sent · cancelled · failed). Unique per `(run_id, node_id)`, so a retried step never makes a second delivery.
- `customer_delivery_log` gets `reason`, `rule` and `updated_at`. Status values for campaign rows: `pending`,
  `excluded`, `sending`, `sent`, `failed`, `cancelled`.
- **Security:**
  - members may only *read* `deliveries`; the old write policy is replaced;
  - members can no longer insert, update or delete log rows that belong to a delivery (`delivery_id` set) — a
    trigger blocks it. Older log rows without a delivery keep today's behaviour;
  - prepare, suppress and dispatch functions are `service_role` only;
  - the read RPCs are `SECURITY INVOKER`, so normal tenant RLS applies.
- **Reads:** `campaign_delivery_counts(ids[])` returns counts by status and exclusion reason.
  `campaign_delivery_recipients(id, view, status, reason, search, limit, offset)` returns log rows with the
  customer row as JSON, which is where the configurable columns come from.

## Cost · scale · risks

- **Cost:** ₹0, with no new services. At most 50,000 rows per delivery (the worker's row cap). Log rows are
  partitioned by month where the v2 scale layer is installed.
- **Throughput:** the status trigger adds one indexed update per push result; there are no counters on hot rows,
  because counts are read on demand.
- **Risks:**
  - a workflow on a frequent schedule creates many deliveries waiting to be sent. They can be cancelled, and nothing
    sends without a click;
  - Customer 360 still gets the generic per-device log row that `complete_web_push` writes, alongside the campaign row
    (debt, see the register).
- **Rollback:** revert the PR and redeploy the previous worker. In SQL, `start_campaign_send` can be restored from 101,
  and the new columns and functions are additive.

## Acceptance criteria

1. A real run of a campaign workflow with a Web Push step creates exactly one delivery per step per run. It goes
   Preparing → Suppressing exclusions → Ready, and sends nothing.
2. Every targeted person has one log row. Excluded rows carry a reason and a rule. Counts match the delivery header.
3. Send now refuses a user without `journeys.publish`, a delivery that isn't Ready, content that isn't approved or
   changed after approval, and a paused, archived, cancelled or ended campaign.
4. After Send now, rows end Sent (reason "Sent") or Failed (with a reason), and the delivery ends Sent.
5. A member cannot change a delivery or its log rows through the API.
6. Configure columns shows customer fields, and the choice is remembered per browser.

## Addendum (2026-12-04): Web Push step picks a channel and a template

- The Web Push Send step (`action_push`) has its own setup screen (`SendPushActivityConfigurator`), like Email:
  - **Channel**: your Web Push channels (`channel_providers`, channel `web_push`) in this environment; empty = the default channel.
  - **Template**: Web Push templates; picking one copies its message into the step, where it can still be edited.
  - Removed: the Apple/FCM provider dropdown (Apple was always refused) and the unused "Token field".
- The worker resolves the channel at preparation (picked, else default; must exist and be enabled) and pins it on the delivery (`deliveries.provider_id`). It also records the channel and template names in `stats`.
- Send now refuses if that channel was deleted or disabled since. Dispatch passes `provider_id` to `enqueue_web_push_internal`, so the push worker uses that channel's Firebase project.
- The step's channel and template are part of its config, which is part of the content approval snapshot. Changing either after approval needs approval again.
- Screenshot: `mockups/delivery-lifecycle/6-web-push-step-channel-template.jpg`. Dev harness: `/dev/delivery-lifecycle?screen=push-step`.
