# Subscription & Preference Centre — consent ledger, one eligibility check, suppression hub (D-056, Proposed)

Founder request (2026-12-13, through the CTO session): turn Subscriptions into a subscription & preference centre.
People subscribe from forms, chatbots, campaign workflows, journeys and the API. One screen shows every contact we
must not message, and why. Tenant-written suppression rules are applied when a delivery is prepared.
This spec **extends** D-055 (`2026-12-12-subscriptions-revamp.md`, built on this branch, SQL 150). It does not replace it.

Labels: **[V]** verified in the code or schema · **[A]** assumption · **[R]** recommendation · **[E]** estimate.

## What exists today (audit, 2026-12-13)

| Area | Finding |
|---|---|
| Delivery preparation | Campaign sends are prepared on the server by `campaign_delivery_suppress()` (SQL 105, replaced in 111) and dispatched by `campaign_delivery_dispatch()`, with a per-recipient reason in `customer_delivery_log`. **[V]** This is where the rules plug in. |
| Eligibility logic | Copied into **9 places**: SQL 105, 111, 114, 132, 136, 140, 142 and 150, plus the RTM worker. The copies already differ: some check `channel IS NULL` (global) exclusions and some don't. **[V]** |
| RTM consent | `_shared/rtm-process.ts` reads a `customers.consent` JSON column. No numbered SQL script creates that column; consent lives in `consent_email`, `consent_sms`, `consent_whatsapp` and `consent_web_push`. **[V]** RTM's marketing-consent check therefore probably never passes, or errors, for non-transactional sends. **[A]** Confirm on dev. |
| Forms | `form-submit` has no consent or subscription handling. **[V]** |
| Chatbots | The `chatbot-runtime` function exists; it has no subscribe node. **[V]** |
| Web Push | `complete_web_push(... 'invalid_token')` prunes dead tokens (SQL 95). **[V]** These are a source for the hub, read-only, and frozen Web Push code is not changed (D-023). |
| Email / SMS / WhatsApp / RCS sending | Not live: SES send is pending, and the CPaaS adapters return `CHANNEL_NOT_CONFIGURED`. **[V]** |
| Customer time zone | There is no time-zone column on `customers`. **[V]** Quiet hours would need one, or would fall back to the tenant's time zone. |
| Subscriptions | D-055 (this branch) provides server-side RPCs, the Reachable count, append-only history and RBAC. **[V]** |

## 1 PROBLEM
Consent and "who must not be messaged" are scattered across 9 copies of the logic that disagree with each other. Nothing records where and under which consent text a person opted in. Forms, chatbots and journeys can't subscribe anyone. There is no single list of the people we must not message. Brands can't add their own rules, such as frequency caps or domain blocks. DPDP (India) requires purpose-specific consent records and easy withdrawal **[A: based on our reading of the 2023 Act; not legal advice]**. Gmail and Yahoo require a one-click unsubscribe from bulk senders **[V: their public sender guidelines since Feb 2024; re-check before launch]**.

## 2 RECOMMENDATION
Build it in four phases, all on one database core:
- **One consent ledger.** Extend the D-055 history table into an append-only, purpose-aware ledger.
- **One suppression store.** Address-level entries for email, phone, domain and push token, next to the existing customer-level `exclusions`.
- **Rules stored as data.**
- **ONE eligibility function**, `eligibility_check()`. Every channel, campaign delivery prep, journeys, RTM, the Audience "reachable" count and Subscriptions call it.

Phase 1 is the core plus the hub and rules, wired into campaign delivery prep and RTM. The later phases add sources when each one becomes useful.

## 3 WHY
- **Correctness.** One function means a person excluded in one place is excluded everywhere. That fixes the drift we found, including the RTM consent bug.
- **Lean.** Postgres functions and tables only: no new services, ₹0 infrastructure cost (**[E]**).
- **Safe to build in phases.** Each source added later (forms, chatbot, preference page, provider webhooks) is just another writer to the same ledger.

## 4 PRODUCT DESIGN
Navigation: **Customers → Subscriptions** becomes **Preference centre**, with tabs:
1. **Services** (D-055 screens). Each service also gets a **type**: marketing or transactional. Transactional services can't be unsubscribed by marketing opt-outs; legal opt-outs still apply. Each service has a **consent text** with a version number; editing the text bumps the version. Double opt-in stays on or off per service.
2. **Suppression hub.** One table of every contact we must not message: contact (masked without `customers.read`), channel, reason, source/provider, since, expires. Filters by channel, reason, source and date. A summary row of counts per reason. CSV export, audited and gated to `customers.read` plus a new `suppressions.export` permission. Add or import a list of emails, phones or domains (`customers.write`). Remove an entry: only manual or import entries can be removed. Legal opt-outs can't be removed and show a lock.
3. **Rules.** A list of the tenant's rules with an on/off switch and an order. Each rule is built in a small form:
   - **Unsubscribed from a service or channel.** Built in and locked, not editable.
   - **Bounced in the last N days.**
   - **Frequency cap:** at most N marketing messages per X days, on one channel or all.
   - **Block domains:** e.g. competitors, `@test.*`.
   - **Exclude internal or test profiles:** by a field or tag.
   - **Quiet hours:** Phase 2, which needs a time zone.

   A preview shows how many profiles each rule would suppress today.
4. **Consent log** (per profile, inside Customer 360, and a tenant-wide audit view): what, when, where (source and id), which consent version, IP and user agent where we had them.
5. **Delivery report** (on the existing campaign delivery screen): "1,240 suppressed", broken down by reason: legal opt-out · address suppressed · no consent · unsubscribed from service · rule "Max 3/week" · …

States: empty, loading, error, read-only without `customers.write`. The same visual language as D-055 and Audiences.

## 5 TECHNICAL ARCHITECTURE

**Precedence, fixed in code and not editable by tenants:**
1. **Legal opt-out.** Email unsubscribe, hard bounce or complaint; SMS/WhatsApp STOP; provider opt-out; a profile-level global exclusion. This blocks everything, including transactional messages. Exception: a hard bounce or invalid token blocks the address, not the person.
2. **Address unusable.** No contact, or an invalid token.
3. **Purpose consent.** For marketing: channel consent, plus an active subscription when the send names a service. Transactional sends skip this layer.
4. **Tenant rules,** in order. Each rule says whether it applies to marketing only (the default) or to all sends. Transactional sends skip marketing-only rules.

**`eligibility_check(tenant, env, channel, purpose, service_id, customer_ids[], contacts[], at)`** returns one row per recipient: `(customer_id, contact, eligible, reason_code, rule_id)`.
- It is set-based and STABLE, with all tables indexed. **[R]**
- An internal-only twin, `eligibility_check_internal`, is used by workers.
- Delivery prep calls it once per delivery batch. RTM calls it per event with one id. Audience "reachable" and Subscriptions "Reachable" call its reach layer, so counts and sends agree.

**Writers to the ledger and suppression store,** all through server functions:
- `sub_*` from D-055;
- `consent_record()` for every source, including forms, chatbots, workflows, journeys and the API;
- `suppress_address()` and `unsuppress_address()`;
- a provider adapter, `suppression_ingest(provider, payload)`, that maps each provider's event to `(channel, address, reason)`. It is a table-driven mapping, so adding a provider is data plus a small parser **[R]**.

**Ledger vs current state.** The ledger (`consent_ledger`) is append-only: insert only, no UPDATE or DELETE grants, plus a trigger that blocks both. Current state lives in `service_subscriptions` (per service) and `suppressions` (per address).

## 6 DATABASE & API (SQL 151–155, range reserved 150–159)

| Object | Purpose |
|---|---|
| `information_services` + `purpose` ('marketing'/'transactional'), `consent_text`, `consent_version` | Service type and versioned consent text |
| `consent_ledger` (new; D-055 history backfilled into it; `service_subscription_events` kept as a view for compatibility) | `tenant_id, environment, customer_id NULL, contact_type, contact_hash, contact_masked, service_id NULL, channel, action (subscribe/unsubscribe/confirm/expire/opt_out/opt_in), purpose, source (manual/import/form/chatbot/workflow/journey/api/preference_page/list_unsubscribe/inbound_keyword/provider/system), source_id, consent_version, ip_hash, user_agent, actor_id, created_at`. Monthly partitions later, like v2/52. |
| `suppressions` (new, current state) | `tenant_id, environment, channel ('email'/'sms'/'whatsapp'/'rcs'/'web_push'/'*'), address_type ('email'/'phone'/'domain'/'token'), address_norm, reason (unsubscribe/hard_bounce/complaint/invalid_token/provider_opt_out/inbound_stop/manual/import/dnd), legal BOOLEAN, source, provider, customer_id NULL, created_at, expires_at`; unique `(tenant, env, channel, address_type, address_norm)` |
| `suppression_rules` (new) | `tenant_id, environment, name, kind, params JSONB (validated per kind), applies_to ('marketing'/'all'), channels TEXT[], position, enabled, created_by, updated_at` |
| `eligibility_check(...)` | The single check (§5) |
| `customer_delivery_log.reason_code` + `campaign_delivery_suppression_breakdown(delivery_id)` | Per-delivery "X suppressed: reasons" |
| RPCs | `suppression_list(filters, page)`, `suppression_summary()`, `suppression_add(list)`, `suppression_remove(id)` (non-legal entries only), `suppression_export()` (audited), `rule_save/delete/reorder/preview`, `consent_record(...)`, `consent_log(customer_id \| service_id)` |
| Phase 3 public endpoints | `preference-centre` edge function: signed-token GET page, POST changes; RFC 8058 one-click `POST /unsubscribe`. HMAC token = tenant + recipient + service + expiry, with the secret kept server-side. Rate-limited. |
| Phase 4 webhooks | `suppression-webhook/<provider>` (secret per provider and tenant), plus a CSV import into `suppression_add` |

Security: every table has RLS, with reads gated by `customers.read` and writes only through definer RPCs checked against `customers.write`. Contacts are stored normalised, and on screen they are masked for anyone without `customers.read`. IP addresses are stored as a hash. Public endpoints derive the tenant from the verified token only. Covered by PGlite isolation tests.

## 7 COST IMPACT
₹0 extra infrastructure **[E]**. Two new edge functions sit on the existing free and Pro tiers. Provider webhooks are free to receive.

## 8 SCALABILITY
- **Delivery prep:** one set-based check per batch of 5–10k recipients, with an index on every join **[R]**. Target: under 2 s per 10k recipients **[E, to be measured on dev]**.
- **Frequency caps:** count `customer_delivery_log` rows plus RTM sends in a window, using an index on `(tenant, customer, created_at)`.
- **Ledger growth:** fine to tens of millions of rows before partitioning **[E]**.

## 9 RISKS (+ rollback)
- **Changing live send paths** (campaign delivery prep, RTM) could wrongly block or allow sends.
  - Mitigation: PGlite tests for every reason and precedence case.
  - Mitigation: a **shadow week**. The new check records its reason next to the old one without changing the result, then we switch it on with a flag per tenant (`tenant_settings.eligibility_v2`).
  - Rollback: turn the flag off.
- **Web Push freeze (D-023).** We only *read* its token states and change the campaign-side suppress function. No push-worker changes.
- **Audience counts get slower** if `reachable` calls a function per row. Mitigation: keep the audience compiler inlining the same predicate, generated from one SQL helper, and test that the two agree.
- **Legal claims.** DPDP, TRAI and Gmail rules are summarised from public sources **[A]**. Founder or counsel to confirm before marketing copy claims "compliant".
- **Per-phase rollback:** each SQL script ships a rollback block. The new tables are additive, and data in existing tables is untouched (the backfill copies, it doesn't move).

## 10 IMPLEMENTATION PLAN (each phase: SQL + PGlite tests + UI + build clean + dev check with the founder)
- **Phase 0, built (D-055):** server-side Subscriptions, Reachable, RBAC. *Needs the dev check.*
- **Phase 1 (≈5–6 days [E]): the core.**
  - Service purpose and consent version.
  - `consent_ledger` with the backfill.
  - `suppressions`, `suppression_rules` and `eligibility_check()`.
  - Wired into campaign delivery prep (shadow, then on) and RTM; this fixes the consent bug.
  - Suppression hub, Rules screen and per-delivery breakdown; consent log in Customer 360.
- **Phase 2 (≈4–5 days [E]): subscribe from anywhere.**
  - A "Subscribe / Unsubscribe" activity in the journey builder and in campaign workflow v2 (coordinated with the Campaign dashboard session, which owns the v2 steps).
  - A consent field mapping in forms (checkbox, never pre-ticked, consent version stored).
  - A chatbot action node.
  - API: `POST /consent` using the RTM API key.
  - Quiet hours, with a time-zone field.
- **Phase 3 (≈3 days [E], when SES send ships):** hosted preference page per tenant, signed links, `List-Unsubscribe` and RFC 8058 one-click headers added by the email send worker.
- **Phase 4 (≈1–2 days per provider [E], when each provider goes live):** SES bounce and complaint feedback; CPaaS opt-out webhooks and file import through the adapter; inbound STOP keywords for SMS and WhatsApp. DND/DLT for India SMS is P2.

## 11 ACCEPTANCE CRITERIA
- **One check everywhere.** A single SQL function decides eligibility. Campaign delivery prep, RTM, Audience reachable and Subscriptions Reachable all use it, and a test proves they agree on the same fixtures.
- **Precedence holds.** A legal opt-out blocks transactional sends too. A marketing-only rule never blocks a transactional send. A transactional send still checks address and legal layers.
- **Delivery breakdown adds up.** Each campaign delivery shows suppressed counts by reason, and they sum to the total suppressed.
- **Rules are data.** Each kind of rule has a test, including disabled and ordered rules, and a test that a tenant can't read or change another tenant's rules or suppressions.
- **Ledger is append-only.** UPDATE and DELETE are refused even for admins. Every subscribe and unsubscribe from every source writes exactly one row with source, source id and consent version.
- **Legal suppressions are protected.** They can't be removed from the UI or API. Manual and import entries can be removed, and the removal is audited.
- **Export is safe.** It needs permission, is audited and masks nothing for permitted users. Values are CSV-escaped against formula injection.
- **Shadow mode works.** For one week on dev, old and new decisions are logged side by side and differences reviewed with the founder before the switch.
- `npm run build`, the lint, unit tests and the SQL chain all pass.

## 12 FINAL DECISION
**APPROVE WITH CONDITIONS (CTO).**
- Build in phases, Phase 1 first. Phases 3 and 4 wait for their channels to go live (SES, CPaaS), so we don't build plumbing that can't be tested.
- The eligibility switch-over goes through shadow mode, behind a flag per tenant.
- No changes to frozen Web Push worker code.
- Workflow v2 activity coordinated with the Campaign dashboard session.
- Legal wording reviewed by the founder.
- Priority: **P1** for Phases 1 and 2, because consent correctness is a go-live guardrail. Phases 3 and 4 are P1 once their channel is live.

## Build notes — Phase 1 (2026-12-16)

*Verified* = run here. Nothing below has been run against dev or production yet.

- **SQL `supabase/sql/151_preference_centre_core.sql`** (re-runnable, additive): service `purpose` + versioned `consent_text`;
  `consent_ledger` (append-only trigger; mirrored from `service_subscription_events`, back-filled); `suppressions`; `suppression_rules`;
  `eligibility_check_internal` (service_role) / `eligibility_check` (members, ≤1,000 ids) / `eligibility_summary`; hub, add, remove,
  rule save/delete/reorder, `consent_log`; permission `suppressions.export`; `customer_delivery_log.reason_code` + `shadow_reason_code`.
  Subscriptions' "Reachable" (150's overview/stats/members) now comes from the one check.
- **Delivery prep:** `campaign_delivery_suppress` is renamed `_v1` and wrapped. Default = **shadow** (records `shadow_reason_code`,
  sends unchanged, `deliveries.stats.shadow_would_exclude`). Enforce per tenant with `tenants.settings.eligibility_v2 = 'enforce'`.
  ⚠ Re-running 105/111 later would overwrite the wrapper — re-run 151 after them.
- **Precedence detail:** exclusions with source `regulatory`/`unsubscribe` are legal opt-outs (block transactional); other exclusions
  are marketing-only. Web push needs no profile consent flag (granted browser permission is the opt-in, D-026).
- **RTM:** `_shared/rtm-process.ts` (+ both `web-deploy` copies) now calls `eligibility_check_internal` and selects only real
  customer columns (the old select named `consent` and `location`… `consent` does not exist, so the lookup failed → no checks ran).
  RTM definitions' `require_consent` toggle is no longer read: marketing always needs consent. Contact-only RTM sends (no profile)
  are not yet checked against address suppressions — Phase 2.
- **UI:** Subscriptions → *Suppression hub* (filters, reason chips, paste-add, remove non-legal, CSV export with formula escaping,
  `suppressions.export` gated) and *Rules* (4 kinds, order, on/off, live "who would be suppressed" preview); purpose + consent
  wording in create/settings; consent history in Customer 360's subscriptions panel.
- **Not in this phase:** the per-delivery breakdown card in the campaign dashboard (RPC `campaign_delivery_eligibility` is ready;
  the dashboard belongs to the campaign-dashboard session), unsubscribe/bounce writers (Phase 2–3).
- **Checks (verified):** `node supabase/tests/sql/151_preference_centre_core.test.mjs` — 55 PASS; `node --test apps/web/tests/*.test.ts` —
  12 pass; `tsc -b` clean; `npm run build` clean; oxlint clean on changed files.

### Rule builder widened (2026-12-16, founder request)
- "Profile field equals" (7 fixed fields, one operator) is replaced by **Profile conditions**: any customers column except
  id / tenant_id / environment (custom fields published on the profile schema are real columns, so they appear
  automatically, via `suppression_rule_fields()`), typed operators (text: is / is not / is one of / contains / starts / ends /
  empty; number: = ≠ > ≥ < ≤ between / one of; date: on / before / after / between / in the last / next N days / more than N
  days ago; yes-no), up to 10 conditions joined by all / any.
- One predicate builder in SQL (`pref__rule_predicate`) is used by both save (validation) and the eligibility check; field
  names go through `%I` after matching a real column, values are cast-checked and go through `%L`. A rule whose field was
  later dropped is skipped, not fatal. Old `field_equals` rules keep running and convert on edit.

## Build notes — Phase 3 (2026-12-24, D-106)
- SQL 233: `preference_pages` (settings), `preference_link_keys` (signing key, server only), `preference_events` (who opened, unsubscribed, came back, saved).
- Function `preference-centre`: public pages, one click from the mail app (RFC 8058), and "Get a link" for members. Pages: `/u/<link>` and `/preferences/<link>`.
- The website host must send every address to the app, also addresses with a dot in them (the link has one).
- Not built: page languages, sender headers in real emails (TD-52).
