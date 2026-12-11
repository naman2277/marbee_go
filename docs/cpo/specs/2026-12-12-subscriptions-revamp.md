# Subscriptions revamp — information services on a server engine (D-055, Proposed)

Founder request (2026-12-12): "could we revamp subscriptions now". Not a frozen module (D-004 list in `05-mvp-scope.md`).

## Audit — what exists today (verified 2026-12-12)

| Area | Today | Problem |
|---|---|---|
| Pages | `/subscriptions` (Overview · Services · Analytics tabs, grid/table), `/subscriptions/:id` (Active subscriptions · History · Reports · Settings · Audit), `CustomerSubscriptionsPanel` in Customer 360 | Look is fine; data behind it is not |
| Data access | `lib/subscriptions.ts` writes tables directly from the browser | Subscribe = 3–4 round trips **per customer** in a loop (1,000 people ≈ 4,000 calls); no atomicity |
| Stats | `fetchServiceStats` downloads **every** subscription row to count in the browser | Breaks at ~10k+ subscribers; Overview does this per service |
| Web push | A **fake service** (`svc_web_push_…`) is injected client-side; its "subscribers" are browsers with invented emails like `<id>@marbee.io`; default tenant id `0000…0001` hard-coded as a fallback | Misleading numbers, fake PII, wrong-tenant fallback |
| SQL `29_subscriptions.sql` | 3 tables, RLS = "member of tenant", `GRANT ALL` to every member | No permission check (a viewer can unsubscribe people); **history is editable/forgeable** from the browser (actor_email set by client); `refresh_service_subscriber_count` is SECURITY DEFINER with no tenant check (any member can recount another tenant's service) |
| Lifecycle | `validity` sets `expires_at` | **Nothing ever expires** them (no job); double opt-in "pending" can never be confirmed by the customer |
| Consent | `customers.consent_email/sms/web_push/whatsapp`, `global_consent`, `exclusions` exist | Subscriptions ignore them: the count says "1,200 subscribers" when only 800 can actually be messaged |
| Engines | `journey-runner.ts` (browser) subscribes via the loop; `workflow-engine.ts` targeting reads all active rows; cohorts count active subs | Keep working; they should call the server API |
| Preference centre / unsubscribe link | Does not exist | Needs Email sending (SES, not live yet) to be useful |

## 1 PROBLEM
Marketers can create newsletters/alerts and add people, but the numbers are wrong at scale, the web-push figures are invented, history can be edited, anyone in the workspace can change subscriptions, expiry never happens, and the screen doesn't say how many subscribers are actually reachable given consent.

## 2 RECOMMENDATION
Keep the screens' look; rebuild the backend as a **server subscription engine** (one SQL script of tenant-checked functions), make every number come from the server, and show **reachable** subscribers (subscribed + channel consent + not excluded). Remove the fake web-push service. Defer the public preference centre / unsubscribe link until Email send ships.

## 3 WHY
Same pattern as the audience builder (D-054): correctness and security live in Postgres, the browser only displays. It fixes real defects (forgeable history, missing permission checks, browser-side counting) without new services or cost.

## 4 PRODUCT DESIGN
**Journey:** Marketer opens Customers → Subscriptions → sees services (grid or list) with Active / Reachable / Pending / 30-day net growth → opens one → members table (search, status filter, paging, profile links) → adds people (pick customers, paste emails/mobiles, or **add an audience**) → removes / confirms pending in bulk → sees growth trend and history.

**Screens (same visual language as today / Audiences):**
1. **Subscriptions list** — header + KPI tiles (services, active, reachable, net 30d), grid/list toggle, filter by channel/status, search. Web push shown as a link card "Website push subscribers live in Web Push →" (real numbers from that module), not as a fake service.
2. **Service detail** — header with Active · Reachable · Pending · Unsubscribed · Net 30d; tabs:
   - *Subscribers*: server-paged table (name/email/mobile masked per permission, status, source, subscribed, expires, reachable ✓/reason), search, status filter, multi-select bulk unsubscribe/confirm.
   - *Add subscribers* modal: customers picker · paste list (email/mobile/ID, matched inside the workspace only) · an audience.
   - *History*: server-paged, append-only events.
   - *Reports*: daily subscribe/unsubscribe trend (30/90 days), sources breakdown, reachability breakdown (no consent / excluded / no contact).
   - *Settings*, *Audit trail*: as today.
3. **Customer 360 panel** — same panel, adds subscribe/unsubscribe for that customer (server RPC).
**States:** loading skeletons, empty (no services / no subscribers with clear CTA), error with retry, read-only for users without `customers.write`.

## 5 TECHNICAL ARCHITECTURE
- New `supabase/sql/150_subscription_engine.sql` (re-runnable, additive). Number range 150–159 reserved for subscriptions.
- All writes go through SECURITY DEFINER RPCs that check `user_has_permission(tenant,'customers.write')`; reads need `customers.read`. Events are written only by the server (actor from `auth.uid()`), never by the client.
- `subscriber_count` kept correct by the RPCs (set-based recount), not by the browser.
- Expiry: `sub_expire_due()` runs daily via pg_cron (writes `expire` events).
- `lib/subscriptions.ts` becomes thin RPC wrappers; journey-runner / workflow-engine call the same RPCs (no behaviour change for them besides speed).
- Web push: remove the injected fake service and the `svc_web_push` branches; link to the Web Push module (frozen, D-023 — not touched).

## 6 DATABASE & API (all tenant-checked)
| RPC | Purpose |
|---|---|
| `sub_services_overview(tenant, env)` | each service + active/pending/unsubscribed/expired, reachable, new & lost 30d (one query) |
| `sub_service_stats(service, days)` | KPIs + daily trend + sources + reachability reasons |
| `sub_members(service, search, status, limit, offset)` | paged members with reachable flag/reason; contact values only with `customers.read` |
| `sub_subscribe(service, customer_ids[], source)` | set-based upsert, pending for double opt-in, expiry, `subscribe`/`resubscribe` events; ≤ 50k ids per call |
| `sub_subscribe_audience(service, audience_id)` | subscribes current audience members via the audience engine (same tenant only) |
| `sub_subscribe_contacts(service, values[], match)` | paste list: match email/mobile/ID inside the workspace; returns matched/unmatched counts |
| `sub_unsubscribe(service, subscription_ids[], reason)` / `sub_confirm(service, ids[])` | bulk, events written server-side |
| `sub_events(service, limit, offset)` | paged history |
| `sub_expire_due()` | cron job, no client grant |

Schema changes (additive): `service_subscription_events.event_type` stays; add `actor_id UUID`; tighten policies: SELECT needs `customers.read`; direct INSERT/UPDATE/DELETE on `service_subscriptions` and events revoked from `authenticated` (RPC only); services table writes need `customers.write`. `refresh_service_subscriber_count` gets a tenant check. Indexes: `(tenant_id, service_id, status)`, events `(service_id, created_at desc)` exist.

## 7 COST IMPACT
₹0 — Postgres functions + one daily cron. No new service.

## 8 SCALABILITY
Counting is in SQL with indexes; members/history paged; bulk subscribe is one statement. Target: 500k subscribers per service, overview < 1 s (estimate; proven on PGlite only for correctness, not speed).

## 9 RISKS (+ rollback)
- Revoking direct writes could break an unknown caller → grep shows only `lib/subscriptions.ts`, `journey-runner.ts`, `workflow-engine.ts`, cohorts (read only); all moved to RPCs in the same PR.
- Reachability rule may not match how sends will decide later → the rule lives in one SQL function, reused by sends when Email ships.
- Removing the fake web-push card changes a number the founder may have shown customers → replaced by a link to real Web Push numbers.
- **Rollback:** `150_subscription_engine_rollback.sql` restores the 29 policies/grants and drops the new functions; data is untouched (no destructive change). Revert the PR for the UI.

## 10 IMPLEMENTATION PLAN
1. **Engine SQL** 150 + PGlite test `150_subscription_engine.test.mjs` (permissions, tenant isolation, set-based subscribe, double opt-in, resubscribe, expiry, reachability, append-only history).
2. **Data layer**: `lib/subscriptions.ts` on RPCs; remove fake web push; journey-runner/workflow-engine switched; unit tests in `apps/web/tests/subscriptions.test.ts`.
3. **List page**: server overview, KPI tiles, grid/list, filters, web-push link card.
4. **Detail page**: paged members table, bulk actions, add-subscribers modal (customers / paste / audience), history paging, reports trend.
5. **Customer 360 panel** on RPCs; docs + decision log; `/code-review`, `/security-review`; dev verification with the founder; PR.

## 11 ACCEPTANCE CRITERIA
- A member of tenant A cannot read or change tenant B's services/subscriptions/events (PGlite test).
- A user without `customers.write` cannot subscribe/unsubscribe/edit services; events can't be inserted or edited from the browser.
- Subscribing 10,000 customers is one call; counts on list and detail match SQL.
- Double opt-in creates pending; confirm makes active; expired subscriptions flip to `expired` with an event after the daily job.
- Reachable count excludes no-consent, excluded and no-contact members, with reasons shown.
- No fake web-push service or invented emails anywhere.
- `npm run build`, `npm run lint` (changed files), unit + SQL tests pass.

## 12 FINAL DECISION
**APPROVE WITH CONDITIONS** (CTO) — conditions: no change to frozen Web Push code; public preference centre & unsubscribe link **deferred** until Email send (SES) is live; founder runs SQL 150 on dev and validates before merge. Effort ≈ 3–4 working days (estimate). Priority P1 (consent correctness feeds the go-live guardrails).

## Build notes (2026-12-12)
- Founder approved the plan 2026-12-12 ("Approve, build it").
- Built: `supabase/sql/150_subscription_engine.sql` + `supabase/tests/sql/150_subscription_engine.test.mjs` (in `test:sql:chain`);
  `lib/subscriptions.ts` on RPCs, pure helpers in `lib/subscriptions-model.ts` (`apps/web/tests/subscriptions.test.ts`);
  list page (server overview, Reachable + Net 30d, delete confirmation, grid/table remembered), detail page (server-paged
  members with search/status/reachability, bulk unsubscribe + confirm, add by profiles / pasted list / audience, paged
  history, daily join/leave chart, sources and unreachable reasons), Customer 360 panel (subscribe/unsubscribe).
- Removed: the injected fake web-push service and invented subscriber emails; the old per-customer subscribe loop;
  `SubscriberPickerModal` (replaced by `AddSubscribersModal`).
- `customers.global_consent` is **not** used by reachability, matching the audience engine's reach rule (its meaning is
  ambiguous after sql/22 — defaults FALSE). Global (channel-less) exclusions **are** honoured.
- `components/subscriptions/ServiceCard.tsx` was already unused before this change; left in place.
