# Email step: real sends through Marbee Mail (Amazon SES)

Status: **plan, awaiting founder go-ahead** · Priority **P0** (Wave 1, `05-mvp-scope.md`: "Email (SES) — no send") ·
Builds on D-011 / D-016 (managed SES on credits), sql/81 (sending domains), D-030s delivery lifecycle (Web Push).

## Problem
The Email step is in the palette but nothing sends. Since D-041 it blocks the run instead of pretending. Brands in
Wave 1 need campaign email with the same safety as Web Push: audience prepared, reviewed and approved before anything
goes out, and bounces/complaints handled so Marbee's SES reputation (shared by every tenant) stays healthy.

## Recommendation
Reuse the Web Push delivery lifecycle end to end, changing only the channel-specific parts. No new service: one new
edge function (`email-worker`) plus one webhook function (`email-events`), pgmq queue, existing tables extended.

## User journey (same as Web Push today)
1. Builder: Email step — pick sender (verified domain from `/settings/email-domains`), subject, preheader, Email Studio
   template; tokens like `{{first_name}}` allowed in subject/preheader/body.
2. Start the workflow → the step **prepares a delivery** (channel email): one row per person; Suppression rules run
   (exclusion list for email, no marketing consent, no/invalid email, hard-bounced before) → Ready, counts shown.
3. Delivery page: review audience funnel + rendered preview + test send to the approver's own inbox → **Approve** → **Send now** or schedule.
4. Worker sends at the domain's warm-up rate; delivery page shows Sent / Delivered / Bounced / Complaint / Opened / Clicked live.
5. Recipient clicks Unsubscribe (one-click, RFC 8058) → added to `exclusions` (channel email, source `unsubscribe`) → never emailed again by that brand.

## Technical design
| Piece | What |
|---|---|
| Worker step `action_email` | Mirrors `executeCampaignPush`: checks sender domain is sendable (`email_sendable_domain`), template exists, tokens resolvable; calls `campaign_delivery_begin` with channel `email`. |
| SQL (new script 119) | Generalise `campaign_delivery_suppress` reachability per channel (email: valid address, not hard-bounced); `enqueue_email` outbox → pgmq `email_send`; `email_events` table; unsubscribe tokens. All RLS + `tenant_id` from row, server-only writes. |
| `email-worker` (pg_cron every minute) | Pops batches, renders template + tokens server-side, SES v2 `SendEmail` with configuration set + message tags (tenant, delivery, log id), `List-Unsubscribe` + `List-Unsubscribe-Post` headers, respects `email_domain_daily_cap`; writes sent/failed into `customer_delivery_log` (same trigger path as push). |
| `email-events` webhook | SNS → verify SNS signature → `email_events`; Bounce (permanent) and Complaint add an `exclusions` row (channel email). Delivery/Open/Click update counts. |
| Unsubscribe endpoint | Signed token (HMAC, server secret) → exclusion; no login; idempotent. |
| Credits | Each accepted send debits email credits (D-016); stop sending when out. |

## Data / API
New: `email_events`, pgmq queue `email_send`, functions `enqueue_email`, `email_unsubscribe`. Changed:
`campaign_delivery_suppress` (channel-aware). Secrets (edge only): `SES_AWS_ACCESS_KEY_ID/SECRET` (already used by
email-domains; IAM policy must allow `ses:SendEmail` on verified identities only), `SES_CONFIGURATION_SET`, `EMAIL_UNSUB_SECRET`.

## Cost
SES $0.10 / 1,000 emails (~₹8.5), passed through as credits (D-011). SNS → HTTPS free at our volume. Edge
invocations within the free tier. No fixed monthly cost added.

## Risks
- **Reputation is shared**: one bad tenant hurts all. Mitigation: warm-up caps (exist), auto-pause a domain at bounce > 5% or complaint > 0.1%, mandatory unsubscribe, consent required by default.
- **SES sandbox**: until production access is granted only verified recipients receive mail (fine for dev testing).
- **Legal**: unsubscribe + sender identity + physical address footer required (CAN-SPAM; India DPDP consent).
- **Secrets**: AWS key is send-capable — edge secrets only, least-privilege IAM.

## Rollback
Turn the Email step off (blocks again); `DROP` the new functions/queue from script 119; existing push path untouched.

## Implementation plan (increments, each a commit + tests)
- **E1** Email step prepares a delivery (worker + SQL 119 part 1), builder panel with sender/template pickers, preview + test send. ~1.5 days
- **E2** `email-worker`: render, send via SES, rate limit, log results; Send now / schedule wired. ~1.5 days
- **E3** `email-events` + unsubscribe → exclusions; auto-pause thresholds. ~1 day
- **E4** Delivery report for email (opens/clicks/bounces), credits debit. ~0.5–1 day

## Acceptance criteria
- A campaign with Email cannot send before approval; Send now delivers to a verified inbox on dev.
- People excluded for email, without consent, or hard-bounced never get a message; counts match the delivery funnel.
- Unsubscribe link works without login and blocks further email from that brand.
- A bounce/complaint from SES shows on the delivery within a minute and adds an exclusion.
- No AWS secret reachable from the browser; every function derives `tenant_id` from a verified credential.

## Founder inputs needed
1. Is SES production access granted for Marbee's AWS account (or still sandbox)?
2. Confirm the AWS key in edge secrets may get `ses:SendEmail` (IAM change in AWS console — founder action).
3. A verified sending domain on the dev project to test with.

## Verdict
**APPROVE WITH CONDITIONS** — build E1–E2 now; real (non-sandbox) sends only after inputs 1–2 are confirmed.
