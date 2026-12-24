# 10 — Product & Technology Decision Log

Statuses: **Proposed** (awaiting founder) · **Approved** · **Superseded by D-xxx** · **Rejected**.
Validation: Not started · In progress · Validated · Failed. Never edit a past decision's substance —
supersede it with a new entry.

---

### D-001 · AI CTO operating model and living docs
- **Date:** 2026-11-10 · **Status:** Approved (founder request) · **Validation:** In progress
- **Problem:** Decisions lived in chat history and per-feature memory; different AI agents could contradict each other.
- **Options:** (a) keep chat history; (b) external wiki; (c) docs in repo + `CLAUDE.md` charter.
- **Selected:** (c). `CLAUDE.md` + `docs/cpo/01–11` + `.claude/skills/` review commands.
- **Reason:** Versioned with code, read by every agent automatically, free.
- **Cost:** ₹0. **Risks:** docs go stale → every decision updates docs in the same change.
- **Authority:** Advisory mode until founder defines execution authority (to be recorded as a new decision).

### D-002 · Keep Supabase + React SPA modular monolith
- **Date:** 2026-11-10 · **Status:** Proposed · **Validation:** Not started
- **Problem:** Should Marbee migrate (e.g. to Next.js, microservices, separate backend)?
- **Options:** (a) keep; (b) Next.js rewrite; (c) Node/Nest backend + Postgres; (d) microservices.
- **Selected:** (a). **Reason:** 222k lines already built on it; Supabase covers auth, RLS, storage, queues, cron at ~₹2k/month; a rewrite would cost months and fix none of the real problems (security, server execution, tests). Next.js adds nothing for an authenticated SPA; the marketing site can be separate.
- **Migration path:** workers move to a container runtime only if edge-function limits are measured as a bottleneck.

### D-003 · Security hardening (Phase 0) before any new feature
- **Date:** 2026-11-10 · **Status:** Proposed · **Validation:** Not started
- **Problem:** SEC-01..07 allow cross-tenant access and secret leakage.
- **Selected:** Fix SEC-01..07 first; immediate dashboard action to disable signups.
- **Cost:** ~1–2 weeks effort (estimate), ₹0 infra. **Risk if deferred:** data breach ends the company's credibility with its first customers.

### D-004 · Freeze non-core modules behind feature flags
- **Date:** 2026-11-10 · **Status:** Proposed · **Validation:** Not started
- **Problem:** ~25 modules, few hardened; maintenance load grows with every module.
- **Selected:** Freeze Social, Tasks/Projects, Chatbots, Loyalty/Coupons, Decisioning/Offers, Landing AI, voice/avatar. Hide, don't delete.
- **Reason:** Focus effort on the core loop that sells. **Reversible:** yes, flip a flag.
- **Condition:** unfreeze only with a `/feature-planning` spec citing customer demand.

### D-005 · Server is the execution runtime
- **Date:** 2026-11-10 · **Status:** Proposed · **Validation:** Not started
- **Problem:** Blast campaigns and pipeline runs execute in the browser (A5).
- **Selected:** journey-worker + existing pipeline-run-worker via pgmq + pg_cron; browser launches/monitors and previews ≤100 rows.
- **Cost:** ₹0 extra at Stage 1 (edge-function invocations within Pro quota — estimate).

### D-006 · One schema-change path with staging
- **Date:** 2026-11-10 · **Status:** Proposed · **Validation:** Not started
- **Problem:** Live schema in `supabase/sql/`, stale `supabase/migrations/`, manual paste, no staging.
- **Selected:** Short term — keep numbered scripts, add a staging project and a `schema_migrations` record table, mark `migrations/` deprecated. Medium term — baseline the live schema into Supabase CLI migrations and apply via CI.
- **Risk:** baselining is a high-risk step; requires approval and a backup.

### D-007 · First ICP: Indian D2C / e-commerce brands
- **Date:** 2026-11-10 · **Status:** Approved — India first; region expansion in D-010 · **Validation:** In progress (5 customer commitments for Dec)
- **Reason:** Measurable ROI (recovered carts), short sales cycle, matches existing channels.
- **Validation plan:** 10 discovery calls; ≥3 agree to a paid design-partner pilot.

### D-008 · Hosting: Cloudflare Pages for the SPA
- **Date:** 2026-11-10 · **Status:** Proposed · **Validation:** Not started
- **Reason:** Free with commercial use allowed (Vercel Hobby is non-commercial — verify current terms).

### D-009 · December go-live plan with release gates
- **Date:** 2026-11-10 · **Status:** Proposed · **Validation:** Not started
- **Problem:** 5 committed customers (~100k profiles each) by 31 Dec; 15 by March. Team of two. Nothing deployed.
- **Options:** (a) keep building features and harden later; (b) gated plan, staggered onboarding; (c) delay all customers to Q1.
- **Selected:** (b). Gates G1–G4 in `07-roadmap.md`; customers onboarded one at a time from 15 Dec; scope frozen (D-004).
- **Reason:** (a) puts real data on an insecure system; (c) risks the commitments. (b) meets most of the date without risking a breach.
- **Risk:** customers 4–5 may slip into early January — tell them early.

### D-010 · Region expansion: one Supabase project per region
- **Date:** 2026-11-10 · **Status:** Proposed · **Validation:** Not started
- **Problem:** Founder's sequence is India → MENA → APAC → EMEA → NA. Data-protection laws (DPDP India, PDPL UAE/Saudi, GDPR) increasingly expect data to stay in-region.
- **Selected:** Launch India on a Supabase project in **ap-south-1 (Mumbai)**. Each later region gets its own project in-region with the same schema; the app routes a tenant to its region's project. No cross-region data in one database.
- **Why not one global database:** can't satisfy residency, and one outage hits every region.
- **Cost:** each region adds roughly one Pro project (~₹2,200+/month, estimate) — only when that region's first customer signs.
- **Design impact now (P1, cheap):** keep tenant → region mapping in config; never hard-code the Supabase URL beyond one env var; keep schema scripts reproducible (D-006) so a new region is a scripted setup.

### D-011 · Email sending cost is passed through to customers
- **Date:** 2026-11-10 · **Status:** Proposed · **Validation:** Not started
- **Problem:** At committed volumes, managed email via SES (~₹17.5k/month in Dec, ~₹53k in Mar, estimate) exceeds the whole infra budget.
- **Selected:** Each plan includes an email quota; above it, billed per 1,000. Offer BYOP (customer's own ESP/SMTP) as the alternative. Agree this with each customer before their first email send.
- **Reason:** Keeps Marbee's margin positive and the infra budget intact.

### D-012 · December launch scope: Wave 1 / 2 / 3 instead of "all channels, all sources"
- **Date:** 2026-11-10 · **Status:** Proposed · **Validation:** Not started
- **Request (founder):** all channels and all sources for the 5 customers; paid by mid-December.
- **Verdict on the request as stated:** **REJECT.** Verified: only Web Push sends today; no connector syncs real data. All of it is ~6–8 extra weeks of build *on top of* the 4 weeks of security + reliability gates, for a team of two, inside 5 weeks — and three channels depend on approvals Marbee doesn't control (Meta, TRAI DLT, Google RBM).
- **Selected (APPROVE WITH CONDITIONS):**
  - **Wave 1 (15 Dec):** Web Push, Email (SES), WhatsApp (Meta Cloud API, BYOP); sources Web SDK, REST API, server-side CSV import, webhooks (incl. Shopify webhooks), forms.
  - **Wave 2 (early Jan):** SMS (one Indian aggregator, BYOP), Shopify native connector.
  - **Wave 3 (Q1):** RCS, mobile app push, other connectors in order of paying-customer demand.
- **Conditions:** (1) start external approvals this week: SES production access, each customer's Meta Business verification and WhatsApp templates, DLT registration; (2) contracts list Wave 1 as day-1 scope with dated Wave 2; (3) gates G1–G3 still apply; (4) manual invoicing.
- **Why:** Wave 1 covers the channels Indian D2C retention actually runs on (WhatsApp, email, push) and every customer can load data via API/CSV/webhook on day 1, so nobody is blocked; it fits the calendar with the gates intact.
- **Effort (estimate):** Wave 1 channel/source work ~2.5 weeks, done in parallel with the reliability phase (24 Nov – 12 Dec).
- **Risk:** a customer whose main channel is SMS, or who only has a non-Shopify CRM, isn't fully served until January → identify them this week.

### D-013 · Build go-ahead, 10 Dec readiness target
- **Date:** 2026-11-10 · **Status:** Approved (founder) · **Validation:** In progress
- **Decision:** Start building the December plan now (Phase 0 security → reliability + Wave 1). Target: Wave 1 ready **10 Dec**; founder checks with customers **11–15 Dec** and go-live dates are set from that check.
- **Authority:** AI CTO implements approved roadmap items. Running SQL, deploying functions or the app, and anything touching the live project stay with the founder after review. Supersedes the "advisory mode" note in D-001.
- **Risk:** 10 Dec is 2 days tighter than D-009's 12 Dec go-live-readiness → the week-5 buffer is gone; slippage shows up in the weekly status, not at the deadline.

### D-014 · CEO / CTO working model
- **Date:** 2026-11-10 · **Status:** Approved (founder) · **Validation:** In progress
- **Decision:** Founder acts as CEO (ideas, customers, money, contracts); AI acts as CTO and owns feasibility, architecture, cost, security and full development, making the technical call on each idea. The CEO's single action is needed only for: spend / vendor accounts, live-system execution (SQL, deploys, dashboard settings, customer data), merges to `main`, commercial/legal commitments, and security incidents.
- **Delivery loop:** branch → tests → self-review (code + security) → PR with risk/rollback → CEO merges → CEO runs scripted deploy steps → CTO verifies. Security is part of "done" (`09` §4).
- **Supersedes:** the authority notes in D-001 and D-013.
- **Honest limit:** the CTO cannot guarantee zero vulnerabilities; it commits to defence in depth, tests, and immediate reporting.

### D-015 · Monetisation model: hybrid — BYOP for telecom channels, prepaid credits for what Marbee pays for
- **Date:** 2026-11-10 · **Status:** Approved (CTO decision on CEO's question) · **Validation:** Not started
- **Refines:** D-011 (email pass-through becomes email credits).
- **Problem:** Should channels and AI be BYOP, or a credit system (plan fee + monthly credits + prepaid top-ups)?
- **Rule:** *whoever pays the vendor bill decides the model.* If Marbee would carry the vendor cost → prepaid credits. If the vendor bills the customer's own legal entity → BYOP.

| Service | Model | Why |
|---|---|---|
| WhatsApp | **BYOP** (customer's own WhatsApp Business Account on Meta Cloud API; Meta bills the customer) | Reselling requires becoming a Meta BSP/credit-line partner; Meta's per-message pricing changes often; the WABA and templates belong to the brand anyway |
| SMS | **BYOP** (customer's aggregator account, e.g. MSG91/Gupshup/Kaleyra) | DLT registration is in the brand's name; thin margins; telecom compliance stays with the brand |
| RCS | **BYOP** via aggregator | Same as SMS; agent approval is per brand |
| Email | **Managed (Marbee SES) on credits**, plus optional **BYOP** SMTP/ESP | Most D2C brands don't run SES; domain onboarding already built; cost is low and predictable |
| Web Push | **Included**, fair-use | FCM is free |
| AI features | **Credits** (Marbee-managed models); BYOK option for enterprise later | Marbee pays the LLM bill; credits cap abuse and cost |

- **Credit mechanics:**
  - One wallet per tenant, in **Marbee credits (1 credit = ₹1)**, with a published rate card per action (e.g. per 1,000 emails, per AI generation).
  - The plan fee includes a **monthly allowance** that resets each month. **Top-up packs** are prepaid and valid 12 months.
  - Spend order: allowance first, then top-ups.
  - Every debit is an immutable ledger row, atomically checked at send time (the server-side send worker, never the browser).
  - Alerts at 20% and 5% balance. Optional auto top-up later.
  - **At zero balance:** marketing sends pause; **transactional sends** (OTP, order updates) continue against a small overdraft buffer so a brand's customers aren't hurt. Recovered on the next top-up.
  - BYOP channels cost no credits per message; they count toward a plan fair-use limit of "messages orchestrated per month" to cover Marbee's infra.
- **Why not all-BYOP:** email setup friction kills time-to-first-journey, and AI can't sensibly be BYOP for SMBs.
- **Why not all-credits:** reselling WhatsApp/SMS adds partner contracts, telecom compliance, working capital and thin margins. It's a business we'd be forced into, and it's a bad one at our size.
- **Legal/tax (to confirm with CA):** credits usable only for Marbee services, non-transferable, no cash-out → closed-system prepaid instrument (no RBI PPI licence, to confirm). 18% GST invoiced at top-up. Refund policy in the terms.
- **Build plan:** Dec — wallet + ledger + rate card + send-time enforcement + admin "grant credits" (CEO invoices manually via Razorpay link/bank transfer). Feb — self-serve Razorpay top-ups and plan billing.
- **Effort (estimate):** ledger + enforcement ~4–5 days, within Wave 1. Reuses `rtm_usage_daily` and the existing daily spend-cap logic as the starting point.

### D-016 · Marbee Platform Console (internal CEO/CTO dashboard)
- **Date:** 2026-11-10 · **Status:** Approved with conditions (CTO decision on CEO idea) · **Validation:** In progress — v1 built 2026-11-10 (SQL 84 + `platform-admin` + `apps/console`), awaiting staging deploy
- **Problem:** To run 5 → 15 paying tenants we need one place to see every tenant, their usage and credits, manage their admins, and bill them. Nothing like this exists (verified: no platform-admin role in SQL or app).
- **Verdict per requested item:**

| Requested | Verdict | How |
|---|---|---|
| List of all customers (tenants) with every detail: plan, status, users, profiles, created date, region | APPROVE | Tenants table + tenant detail page |
| Sends per channel per month, AI usage, credits balance & history | APPROVE | From the credits ledger (D-015) + daily usage rollups |
| Assign / grant credits | APPROVE | Ledger entry with reason; two-step confirm; audited |
| DB usage | APPROVE WITH CHANGE | Per-tenant **row counts and estimated storage** from a nightly job (Postgres has no exact per-tenant size); total DB size from Postgres |
| Generate bill, generate & send invoices | APPROVE WITH CHANGE | Console builds the **bill summary** (plan + usage + top-ups). The GST invoice is created and sent by **Razorpay Invoices** (or Zoho Books): GST-compliant numbering, PDF, email and payment link without us building tax logic. Dec: CEO clicks through manually; Feb: via API |
| "Customer of customers in the table" | **APPROVE WITH CHANGE — aggregates only** | Counts, growth, consent rates, channel reach. **No browsing of end-customer PII rows.** Marbee is the *data processor* under DPDP; staff reading a brand's customer list is a privacy breach risk and a sales objection. Support access to rows only via break-glass (below) |
| "Admin credentials to login" | **REJECT** | Marbee must never know or store customer passwords. **Replacement:** "Support access": time-boxed (e.g. 60 min), read-only by default, requires the tenant admin's consent toggle, banner shown inside the tenant, every action audited. Built Feb, not Dec |
| Reset password for admin | APPROVE WITH CHANGE | Console **sends a password-reset link** to the admin's email (and can resend invites). It never sets or sees a password |
| Number of users | APPROVE | Part of tenant detail |
| Suspend / reactivate tenant | ADD (CTO) | Needed for non-payment or abuse |

- **Security conditions (non-negotiable):**
  1. **Separate app** `apps/console` on its own subdomain (e.g. `console.marbee.io`). Tenant users never download its code.
  2. **Cloudflare Access** (Zero Trust free tier, to verify) in front: only the CEO's and CTO's identities can even load the page.
  3. **`platform_admins` table**, separate from tenant roles; MFA required. Nobody can make themselves a platform admin from the app; rows are added only by SQL run by the CEO.
  4. All data goes through one **`platform-admin` edge function**. It verifies the platform-admin JWT, then uses the service role, and has an explicit allow-list of operations. The browser never holds the service-role key.
  5. Every console action is written to a **platform audit log** (who, what, which tenant, before/after) that cannot be edited from the console.
  6. Credit grants above a threshold need a typed confirmation; refunds/negative adjustments need a reason.
- **Phasing:**
  - **Dec (Wave 1, ~4–5 days, estimate):** tenant list + detail, usage & credits view, grant credits, suspend, reset-link/resend invite, bill summary export, audit log, security conditions 1–5.
  - **Feb:** Razorpay invoice API, MRR/revenue dashboard, support access (break-glass), DB-usage trends, alerts (low credits, failed sends, abuse).
- **Why build, not buy:** the data is ours and in our database; admin-panel builders (Retool etc.) would need direct database credentials outside our security boundary and add cost. Invoicing *is* bought (Razorpay/Zoho) because GST compliance isn't our product.
- **Capacity impact:** Wave 1 grows by ~4–5 days. To protect 10 Dec, the Shopify webhook presets move to Wave 2 if the schedule slips; reported in the weekly status.

### D-017 · Invite-only access; tenants created by platform admins
- **Date:** 2026-11-20 · **Status:** Approved (CTO decision) · **Validation:** In progress
- **Problem:** Public signup auto-joined every new account to the demo tenant as Tenant Admin (SEC-03). There is also no tenant-provisioning function at all — the demo tenant (script 02) is the only one ever created.
- **Options:** (a) self-serve signup with "create your workspace"; (b) invite-only, tenants created by Marbee platform admins.
- **Selected:** (b). First 5–15 clients are sales-led with assisted onboarding and manual invoicing — nobody needs to self-create a workspace, and every self-serve path is attack surface. Signup disabled; login page sign-in only; people join via invitation.
- **Consequence:** the Platform Console needs **"Create tenant + invite owner"** (tenant provisioning: tenant, environments, roles/permissions, OOTB schemas) — next increment, required before client 1.
- **Revisit:** self-serve signup + trial when inbound demand justifies it (P2).
- **Implementation (2026-11-25):** Platform Console → **New workspace** (owner role only) calls `platform-admin` op `create_tenant` → `platform_provision_tenant()` (sql/94, service role only) creates in ONE transaction: tenant, 3 environments, the 4 system roles (Tenant Admin always gets every permission), the OOTB schemas + fields in all 3 environments, default folders, credit wallet, platform account (region). Template = the demo workspace's **system rows only** (no demo content). Then the owner is invited as Tenant Admin with the same rules as SEC-12 (email only; existing accounts linked + emailed). If the email fails the workspace is kept and **Invite admin** (Members tab, op `invite_owner`) retries. Both actions are audited; the "tenant.create" entry is written inside the same transaction as the workspace (no workspace without its audit row). Tested on PGlite (38 checks incl. isolation, "only service role may call" and audit-failure rollback); live validation pending (run sql/94 on dev, deploy platform-admin).

### D-018 · AI gateway: the browser never holds an AI key
- **Date:** 2026-11-21 · **Status:** Approved (CTO decision) · **Validation:** In progress
- **Problem:** AI provider keys were (a) readable from `VITE_*` variables that get bundled into public JS, (b) stored in plain text in `ai_engine_providers` and readable by every tenant member, (c) cached in localStorage, and (d) used by the browser to call 9 providers directly (SEC-06, SEC-07).
- **Selected:** one edge function, `ai-gateway`, makes every app LLM call. Key order: key typed for testing (settings.manage only, never stored) → tenant's sealed key → Marbee platform key from function secrets, **metered against AI credits** (D-015; tenants without a wallet are allowed while pre-billing). Keys sealed with one server secret `MARBEE_SECRETS_KEY` (AES-256-GCM); column-level privileges stop app users reading/writing the key column.
- **Why:** one choke point for keys, cost metering, rate limits and future model routing; removes 9 browser→provider integrations.
- **Cost:** ₹0 infra. **Risk:** gateway down = AI features down (falls back to the built-in context engine for the assistant).

### D-019 · Global-variable secrets and data keys live only on the server
- **Date:** 2026-11-21 · **Status:** Approved (CTO decision) · **Validation:** In progress
- **Problem (SEC-05):** secret variables and encryption keys were sealed in the browser with a master key kept in ONE admin's localStorage — lost if that storage was cleared, invisible to teammates, and unusable by the server. Consequences found: hosted CAPTCHA could never verify (the sealed envelope was sent to the provider) and public form submissions were stored unencrypted.
- **Selected:** a `global-variables` edge function owns all variable writes and secret access, sealing with the same server master key as AI keys (`MARBEE_SECRETS_KEY`, D-018). Encryption keys are generated server-side and never leave it; field encryption/decryption of form data happens on the server (decrypt needs `customers.read`). Column-level privileges hide the value column from app users.
- **Risk:** losing `MARBEE_SECRETS_KEY` makes every sealed secret and encrypted field unreadable → it must be backed up outside Supabase (password manager) and rotated only with a re-seal plan.

### D-020 · What a suspended workspace means
- **Date:** 2026-11-21 · **Status:** Approved (CTO decision) · **Validation:** Validated on dev 2026-11-21 (sql/91)
- **Problem (TD-12):** the Platform Console can suspend a workspace, but nothing enforced it — members, API/website keys and scheduled pipelines all kept working.
- **Selected:** suspension is a **freeze, not a deletion**: members get no access (immediately — checked on every request, not at token refresh); API keys and website keys stop verifying; no new scheduled runs, and queued/waiting runs are **held** and resume on reactivation; data is kept; the Platform Console still sees everything. `trial` and `active` are unaffected.
- **How:** one `tenant_is_active()` check inside the five tenant-access helpers that every RLS policy and permission check already uses (sql/91; v2/52 fast path + token hook carry the same check).
- **Not yet covered (TD-12b):** public endpoints that find the tenant without a key (form-submit, chatbot-runtime, webhook-trigger, web-analytics-ingest, asset-gate) and the channel/social workers — they still accept work for a suspended tenant. Next increment, via one shared server check.
- **Cost:** ₹0; one primary-key lookup per request.

### D-021 · Environment setup pipeline: scripted SQL with an applied-scripts ledger
- **Date:** 2026-11-24 · **Status:** Approved (CTO decision) · **Validation:** Real-database path validated on dev 2026-11-25 (status → untracked; baseline → 87 recorded; status → tracked, 0 core pending). Codex review fixes: TLS now verified against the pinned Supabase Root 2021 CA (fails closed; wrong CA refused), 100+ script numbers in numeric order. First apply run = staging.
- **Problem:** staging/production must be built from ~95 numbered SQL scripts pasted by hand into the SQL editor, in the right order, skipping three that must never run there (`00_cleanup` drops tables, `03_link_your_user` links one real person, `v2/59` load-test data), plus 27 edge functions pasted one by one with the right JWT setting. Nothing records what a database already has — dev drifted once already (2026-11-20). One mistake on production is a data incident.
- **Options:** (a) keep the manual runbook; (b) move to `supabase/migrations` + `supabase db push` — rewrites the live history and contradicts the "numbered scripts are the schema" rule; (c) **a small runner over the existing numbered scripts** with a ledger table in the database.
- **Selected:** (c). `supabase/sql/manifest.json` defines the order and exclusions; `npm run db:status|db:apply` (Node + `pg`) applies only scripts not yet in `public._marbee_schema_ledger`, each in its own transaction, stops at the first error, records a checksum, warns when an applied script was edited later, and refuses to touch a non-empty database without a ledger unless told to `--baseline` it. Functions: `supabase/functions/manifest.json` lists every function with its JWT setting; `npm run fn:deploy` deploys them with the Supabase CLI (no Docker).
- **Why:** keeps the scripts that are already validated on dev; adds the two missing guarantees (order + "what's applied") with ~300 lines and no paid service.
- **Cost:** ₹0 (`pg` and the Supabase CLI are free). **Risk:** the runner runs SQL as the database owner — it only ever runs on the CEO's machine with a connection string the CEO pastes locally (never committed). v2 layer has never run on a real database; staging is its first run, done as a separate `--phase v2` step.

### D-022 · Web Push: production-ready, then frozen
- **Date:** 2026-11-25 · **Status:** Approved by the founder 2026-11-25 · **Validation:** End-to-end on dev 2026-11-26 with the founder (website subscribe → server-side send → received with the tab closed → click recorded; see D-023)
- **Problem:** the audit (spec `specs/2026-11-25-web-push-production.md`) found 6 P0 gaps. The Firebase service-account private key is readable by every member from the browser. Campaign and journey pushes are sent from the browser with no retries or idempotency. One code path falls back to pushing every anonymous subscriber. There's no website SDK, so brands can't collect subscribers on their own site. The public site key can link a browser to any customer. Expired tokens are never pruned.
- **Selected:** keep FCM; add a server-side outbox (`web_push_outbox`) drained by a `push-worker` edge function on pg_cron; keep the service-account key server-only and sealed (`channel_provider_secrets`); add a plain-JS website SDK + service worker; prune expired tokens, retry with backoff, add a daily fair-use cap (no credit debit, per D-015). After the end-to-end validation, Web Push is **frozen** (bug fixes only).
- **Cost:** ₹0. **Risk / rollback:** see the spec.

### D-023 · Web Push is frozen (feature-complete, bug fixes only)
- **Date:** 2026-11-26 · **Status:** Approved (CTO decision under D-022) · **Validation:** Validated on dev `uqffhyaftlwetqigfenp` with the founder 2026-11-26
- **Evidence:** test site on `localhost:5500` subscribed through the website SDK (site key, origin-checked) → welcome push and a campaign-style push queued with `enqueue_web_push` → pg_cron → `push-worker` → FCM → shown in Chrome with the test tab closed → click recorded as `clicked` in `engagement_log`. Expired token marked failed/pruned; unsubscribed browsers skipped. Tests: `95_web_push.test.mjs` (SQL, PGlite chain), `web-push.test.mjs` (FCM logic). `/code-review` (9 findings fixed) and `/security-review` (none ≥ 8/10; low-confidence trigger hardening applied).
- **What "frozen" means:** no new Web Push features without a new decision entry. Bug fixes, security fixes and copy changes are allowed. The send API that other modules call is `enqueue_web_push(...)` (members) / `enqueue_web_push_internal(...)` (server); campaigns and journeys must use it — never send from the browser.
- **In scope (done):** website SDK + service worker (`/sdk/v1/marbee-push.js`, `marbee-push-sw-core.js`), soft prompt + opt-out that sticks, server-side outbox with idempotency, retries (30 s → 32 min, 5 tries), pruning of 404/410/invalid tokens, daily fair-use cap (100,000 per workspace, `tenants.settings.web_push_daily_cap`), exclusions honoured, server-only sealed Firebase key, welcome push, click tracking, test push, delivery logs.
- **Explicitly out of scope:**
  - Campaign / journey **UI and orchestration** (campaigns UI not built yet; journeys still step in the browser — D-005). They call `enqueue_web_push` when built.
  - **Linking a website visitor to a customer from the browser** ("identify"): unsafe without signed identity (SEC-13). Supported today: the brand's server calls `push-subscribe` with a secret API key + `customer_id`. Signed identify is a future decision.
  - Native mobile app push (Wave 3); Safari/iOS beyond what FCM web supports.
  - Per-customer frequency caps, quiet hours, send-time optimisation, A/B tests, segments/topics broadcast.
  - Per-recipient personalisation rendered on the server (content is snapshotted at enqueue).
  - Open/dismiss analytics and conversion attribution (separate MVP item).
  - Global (cross-isolate) rate limiter (TD-14); moving the outbox to pgmq (v2 layer); other channels' credentials (TD-28).
- **Operational notes:** the worker authenticates cron calls with `PUSH_WORKER_SECRET` (function secret) = Vault `push_worker_key`; staging/production follow `runbooks/web-push-rollout.md`.

### D-024 · Web Push bulk throughput (exception to the D-023 freeze)
- **Date:** 2026-11-26 · **Status:** Approved (CTO decision; founder asked for it and approved the merge 2026-11-26) · **Validation:** Validated on dev 2026-11-27 with the founder: **~39,600 pushes/minute** (20,000 in 30 s) after the revision below
- **Problem:** one worker per minute sending 20 pushes in parallel, with one database call per push, drains roughly 5–9k pushes/minute (estimate). A 1M-subscriber blast would take 2–3 hours.
- **Selected:** (1) the worker records a whole batch's results in one call (`complete_web_push_batch`, same per-row logic); (2) pg_cron starts one worker per ~3,000 due pushes, up to 10 in parallel, and each worker re-starts itself while work remains; (3) per worker: batches of 500, 40 sends in flight, at most 3,000 per run (stays inside the per-invocation CPU limit). Parallel workers are safe because claiming uses SKIP LOCKED.
- **Measured on dev 2026-11-27 (20,000 fake devices, `tools/push-loadtest`):** **~4,700 pushes/minute**, far below the estimate. Cause: Supabase stops a function run after ~2 s of CPU (HTTP **546**). The 5 extra workers started by the cron were all killed, so one worker chain drained the blast; their claimed rows waited 2 minutes before retry. Nothing was lost. pg_net's default 5 s timeout also hid every long run's result.
- **Revised (same decision):** small runs — 250 per claim, 25 in flight, at most 500 per run, 25 s budget; a send starts one worker per ~1,000 pushes (max 10) immediately; the cron tops up to the same target; pg_net waits 60 s for each reply. Re-measured with the same load test: **20,000 pushes in 30.3 s ≈ 39,600/minute** (8.4× the first settings), no retries, no stuck rows → ~1M in ~25 minutes. Remaining headroom: raise the 10-worker cap if a customer needs faster blasts (Firebase allows ~600k/min per project); watch Supabase function-invocation quota on the free tier (~40 invocations per 20k pushes).
- **First estimate (superseded by the measurement below):** ~50k–100k pushes/minute. FCM allows ~600k/minute per Firebase project. Measure on dev with a synthetic load before relying on it.
- **Not changed:** the API (`enqueue_web_push`), idempotency, retries, pruning, the daily cap (100k per workspace; raise per workspace in `tenants.settings.web_push_daily_cap` for bulk senders).
- **Cost:** ₹0 at current volumes; up to 10 function invocations per minute only while a blast drains (free tier: 500k/month). **Risk:** more concurrent database connections during a blast (10 workers × a few connections) — fine on the current plan; watch during the first real blast. **Rollback:** redeploy the previous push-worker; `select cron.unschedule('marbee_push_worker_tick')` stops everything; the 95 functions still work without 96.
- **Why it does not break the freeze:** performance only — no new feature, no API change. The freeze (D-023) stands for everything else.

### D-025 · Web Push on Shopify stores via one Marbee Shopify app
- **Date:** 2026-11-27 · **Status:** Proposed, parked by the founder 2026-11-27 (see status/pending.md #2) · **Validation:** Not started
- **Problem:** Shopify can't host the push worker file at the store's root, so Shopify brands (our ICP) cannot use Web Push.
- **Selected:** a Marbee Shopify app (the same app the Wave 2 Shopify connector needs) with an app proxy (`/apps/marbee/sw.js` → new edge function `shopify-proxy`, Shopify-signed) and an app embed block that adds the push script without theme edits. The SDK uses the worker's folder as its scope. Spec: `specs/2026-11-27-web-push-shopify.md`.
- **Freeze:** a distribution adapter for frozen Web Push (D-023), not a new push feature.
- **Cost:** ₹0 (Shopify Partner account and dev stores are free). **Needs:** the founder creates a Shopify Partner account and a dev store; a ½-day spike confirms the proxy serves the worker unchanged before the rest is built.

### D-026 · Web Push broadcast to subscribers (launch-blocking exception to the D-023 freeze)
- **Date:** 2026-11-27 · **Status:** Approved by the founder 2026-11-27 · **Validation:** In build
- **Problem:** marketers can't send a push from the UI; anonymous website subscribers can't be targeted (sends target customers only); the campaign UI isn't built (D-005).
- **Selected:** a Broadcasts screen in the Web Push hub (compose, audience = all / filters / Marbee cohort, live device count, test send, schedule, results) on the existing outbox and worker; new SQL 97 with member- and permission-checked RPCs. Spec: `specs/2026-11-27-web-push-broadcast.md`.
- **Freeze:** an exception because it blocks launch; the campaign builder later reuses the same server functions (no second send path).
- **Cost:** ₹0. **Effort:** ~2.5–3 days.
- **Add-on (founder request, 2026-11-27):** moved out of Web Analytics to **Campaigns → Web Push Campaigns** (`/campaigns/web-push`), plus a per-campaign **Report** (`/campaigns/web-push/:id`): delivery funnel, clicks per CTA (body vs. each button), browser/OS/device split, activity timeline, time to click, failure reasons, recent clicks with customer. SQL 98 (read-only, member-checked). The service worker now sends which button was clicked; push-engage stores it as `clicked_action` (shape-checked id only, never a URL). CTO verdict: APPROVE (small, ₹0, no new send path).
- **Add-on 2 (founder request, 2026-11-27):** campaign **folders** (`web_push_campaign_folders` + `web_push_broadcasts.folder_path`; create/rename/delete/move RPCs, delete never deletes campaigns) and **per-website targeting**: new `web_push_subscribers.site_id` = the `web_analytics_sites.site_id` the browser subscribed on, set by push-subscribe only from the verified site key; campaign filter `sites`. Existing subscribers get it on their next visit (SDK re-registers on load); single-website workspaces are back-filled. All in re-runnable SQL 97.

### D-029 · Campaign launch flow: status from server state only
- **Date:** 2026-12-02 · **Status:** Phase A approved (CTO, bug fixes, ₹0, no backend); Phase B approved by the founder 2026-12-02 (built on `claude/campaign-send-phase-b`, needs SQL 101 + worker deploy) · **Validation:** Phase A checked on dev (`uqffhyaftlwetqigfenp`) with the founder's campaign "nn", 2026-12-02
- **Problem:** the campaign dashboard showed "Running / Live since…" for a campaign that had sent nothing (published was treated as running). It would also have shown fake sent counts: `pipeline-run-worker` has no executor for `action_email/sms/whatsapp/push`, so it marks the step `skipped` but passes its whole input on as `records_out`, which the dashboard counted as sent.
- **Selected (Phase A):** statuses Draft · In review · Approved · Can't send · Scheduled · Sending · Live · Paused · Completed · Cancelled · Failed · Archived, derived only from server state (`lib/campaign-launch.ts`, 19 unit tests). A send counts only when the step `succeeded` in a real run; preview/dry-run runs count the audience only. Per-channel server readiness: none today (email = SES not built; push/SMS/WhatsApp = no server step). Launch checklist with blocking checks, two-step approval per delivery, honest Reports empty states, Save only on Edit, cancellation recorded as Cancelled. Spec: `specs/2026-12-02-campaign-launch-flow.md`.
- **Phase B (approved by the founder 2026-12-02):** Web Push really sends from a campaign. `pipeline-run-worker` runs `action_push` through `enqueue_web_push_internal` (same outbox, exclusions, daily cap, idempotency `campaign:<run>:<node>:<chunk>` as broadcasts). The gate, all server-side (SQL 101):
  - approvals live in `campaign_approvals` (read-only to members; written only by `set_campaign_approval`, which needs `journeys.publish`). Each approval stores a snapshot of what was approved (content = the Send step; targeting = every step upstream of it); the worker recomputes it from the graph it executes and refuses to send if anything changed. The old `settings.campaign.approvals` JSON is no longer trusted;
  - only runs started by `start_campaign_send` (Send now / Schedule, needs `journeys.publish`, one at a time per workflow) carry `data_job_runs.send_authorization`; a trigger stops the browser from setting it or re-queueing a send. Test runs, dry runs and **workflow schedules never send** (members can edit a workflow's cron; recurring campaign sends need their own approved frequency — later);
  - "Count audience" = a dry run up to the Send step; dry runs now skip every `action_*` and `target_webhook` step.
  Email / SMS / WhatsApp still have no server sender. Spec: `specs/2026-12-02-campaign-launch-flow.md` §Phase B.
- **Supersedes:** the campaign status model in the 2026-09-29 Campaigns-over-Pipelines work (published ⇒ running).

### D-030 · Delivery lifecycle: prepare and suppress first, send only on Send now
- **Date:** 2026-12-03 · **Status:** approved by the founder 2026-12-03 ("build it completely proper functional"). Built on `claude/delivery-lifecycle-prototype`; needs SQL 105 and a `pipeline-run-worker` deploy.
- **Problem:** with D-029 Phase B, a campaign run sends as soon as it reaches the Send step, after content and targeting were approved up front. The founder wants to see the real recipients and who was suppressed and why, then confirm the send there.
- **Selected:**
  - A run that reaches a Web Push Send step creates a delivery in `deliveries`, one per run and step, and prepares it:
    1. one `customer_delivery_log` row per person, marked *Pending confirmation*;
    2. suppression, in this order: exclusion list, then deleted or merged customers, then people with no active Web Push subscription;
    3. the delivery becomes *Ready to send*.
  - Nothing leaves until **Send now** (`send_campaign_delivery`). It needs all of: `journeys.publish`, a live campaign, a Ready delivery, and a content approval snapshot equal to the delivery's content.
  - Sending reuses the push outbox. A trigger turns each outbox result into Sent, or Failed with a reason, on the person's row.
  - Each delivery has a full page with three tabs: Content · Targetable audience (configurable customer columns) · Exclusions (grouped by reason).
  - Spec: `specs/2026-12-03-delivery-lifecycle.md`.
- **Supersedes (part of D-029 Phase B):**
  - Targeting approval is retired. The prepared audience plus Send now replace it.
  - Send now / Schedule on the campaign become **Run now / Schedule run** and no longer need approvals, because a run only prepares.
  - Content approval stays.
  - Workflow schedules may now run campaign workflows. They prepare deliveries; they never send.
- **Cost:** ₹0. **Rollback:** revert, redeploy the worker, and restore `start_campaign_send` from SQL 101.

### D-031 · Workflow run controls: autosave, Start / Pause / Stop on the server, per-step run modes
- **Date:** 2026-12-04 · **Status:** requested by the founder 2026-12-04 ("Revamp and change the start pause and stop button properly"). Built on `claude/workflow-run-controls`, stacked on D-030. Needs SQL 106 and a `pipeline-run-worker` deploy.
- **Problem:**
  - The workflow toolbar mixed several things: a Test/Live toggle, a Publish button and Save.
  - Its Pause and Stop only changed state in the browser. A real server run could not be paused, and Stop did not stop it.
- **Selected:**
  - **Toolbar:** autosave plus Save, and Start · Pause · Stop. The Test/Live toggle and Publish are gone.
    - Autosave runs 1.5 s after the last change, and only when the graph actually changed.
    - Start saves, publishes a new version only if the workflow changed since the last one, and queues a server run. You stay in the builder.
  - **Pause and Stop are cooperative**, checked between steps. The step that is running always finishes first, because stopping a step halfway could leave a half-done write or send.
    - On Pause, the worker saves what the run has produced so far to `data-artifacts/<tenant>/<run>/pause-state.json`. The path is derived on the server and never read from the row.
    - Resume continues from that step.
    - Stop cancels a queued, running or paused run.
  - **Step modes**, on right-click or in the step's settings:
    - *Enabled*.
    - *Enabled, pause before running*: the run reaches the step and pauses, and Resume runs it.
    - *Disabled*: the step does not run, nor does anything that only it leads to, so the workflow finishes there on that path.
  - **This changes what Disabled means.** Before, a disabled step passed its input through and the steps after it still ran. **Existing workflows with a disabled step will now stop at that step.**
  - Workflows with a trigger step keep their listen on/off Start/Pause/Stop unchanged.
- **Why:** Non-negotiable #2: the server is the runtime, so Pause and Stop must act on the real run, not the browser.
- **Risk:**
  - Pause state can be large, up to the 50k-row cap per step output. It is stored once per pause and overwritten on the next.
  - A paused run does not count as active for the scheduled-run overlap check (TD-36).
- **Rollback:**
  1. Re-deploy the previous `pipeline-run-worker`.
  2. The SQL 106 columns and functions are additive and can stay.
  3. Paused runs can be stopped with `stop_pipeline_run`.
- **Addendum (2026-12-04): the Query step now runs on the server.** The founder reported that the Query activity returned no results and no delivery was prepared.
  - **What was wrong with the server's Read Schema step:**
    - It ignored the step's filters, sort, offset, max records, dedupe and selected fields.
    - It read at most one PostgREST page, about 1,000 rows.
    - It refused the built-in schemas such as Customer and Web Push Subscriber, because their status is `active`, not `published`.
    - "SQL Query" and "Database Query" had no executor, so they were skipped silently and passed on nobody.
  - **What it does now:**
    - It pages through up to 250,000 records and applies the filter tree with the same operators as the builder preview.
    - It reads built-in and published schemas; writes still need a published schema.
    - It logs how many records matched.
    - "SQL Query" and "Database Query" now fail with a clear message.
  - **Ships with the same worker redeploy.** Code is in `supabase/functions/pipeline-run-worker/read-schema.ts`; tests are in `apps/web/tests/read-schema-filter.test.ts`.

### D-032 · One workflow builder: Campaign and Journey kinds, 44 steps, one server engine
- **Date:** 2026-12-05 · **Status:** Proposed. The direction is the founder's (the reviewed step inventory, 2026-12-05); the step-by-step wording in the spec is awaiting the founder's confirmation. Target: live 31 Dec 2026.
- **Problem:** four builders and four engines, a preview that differs from the real run, and 52 of 79 steps doing nothing on the server.
- **Selected:**
  - One builder, with a workflow kind: `campaign` or `journey`. The palette shows only that kind's steps.
  - 44 steps; 30 are removed or merged.
  - One engine: the server worker. The preview runs on the server too, so it equals the real run.
  - Each step's panel shows the columns arriving on its incoming transitions.
  - Steps can have several named outputs, including Exclusions outputs.
  - Waits and Batch save their records.
  - One delivery lifecycle for every channel: Draft → Validating → Suppressing → Preparing → Send now → Sending → Finished.
  - Legacy canvases, Automations and the browser engines are retired.
  - Spec: `specs/2026-12-05-workflow-nodes-v2.md`.
- **Supersedes:** the browser test engine (`pipeline-engine.ts`), the legacy campaign and journey engines, and the parts of D-030 that apply only to Web Push (they are generalised to every channel).
- **Founder actions:**
  - Phase 0 merges and deploys.
  - AWS SES production access.
  - SMS and WhatsApp provider accounts.
  - Confirm spec §3.
- **Cost:** ₹0 for the build. Channel providers and AI usage are billed per use; each gets its own entry when chosen.
- **Rollback:** each phase is its own PR, and its SQL only adds. Legacy code is deleted only after sign-off.
- **Phase 1a (2026-12-05, branch `claude/workflow-v2-foundation`):**
  - **Step catalog.** `supabase/functions/pipeline-run-worker/step-catalog.ts`, with an identical web copy at `apps/web/src/lib/workflow-catalog.ts`. A test fails if the two copies differ.
  - **Palette by kind.** The palette shows only the kind's steps: Campaign 41, Journey 42, 44 live steps in all.
  - **Kind.** It is saved in `data_jobs.workflow_kind` (sql/107). Until 107 runs, the kind is inferred. Workflows that no campaign owns get a Campaign/Journey switch.
  - **Blocking.** An enabled removed or merged step blocks Start, and the worker refuses it.
  - **Change to decision 8.** Merged steps are not converted automatically, because their settings don't map. They show "Merged into X: replace it" instead.
  - **Rename.** "Manual Trigger" is now **Start**.
  - **Database Write runs on the server.** Before this it had no server code, so removing Write Schema would have left schema imports with no step that writes.
    - Modes: Upsert/Merge, Insert only, Update only.
    - It is tenant-safe: existing rows are matched only inside the workspace and updated by their own id. New rows are plain inserts, and an upstream `id` is dropped unless the match key is `id`.
    - The old Write Schema step now shows "Merged into Database Write: replace it".
    - Built-in schemas `customer`, `events` and `exclusion` are writable, for customer, event and suppression-list imports. Other built-ins are system-managed and stay read-only.
  - **Live test on dev (2026-12-05) found the server worker has never run there.**
    - The worker's claim/lease functions and columns existed only in the stale `supabase/migrations/` folder, so every server run stayed "queued".
    - **sql/108** adds them and cancels runs that have been queued for more than 1 hour, so 2-day-old sends never fire.
    - SQL 101 and 105 have not run on dev either.
    - `sql/tools/check_worker_setup.sql` checks the Vault secrets and cron jobs the sweep needs.
    - The pre-deploy check (`sql/tools/check_retired_steps.sql`, run 2026-12-05) found 3 workflows that still use retired steps, none scheduled: "Imprt New" (Write Schema) and two "jkjkjjkj" test workflows.

### D-033 · Campaign status is the campaign's own; workflows finish only after their deliveries are sent
- **Date:** 2026-12-05 · **Status:** Approved (founder's direction, 2026-12-05; CTO agrees: no backend, ₹0) · **Supersedes:** the derived campaign status of D-029 (Phase A).
- **Problem:** the campaign badge followed its workflows (one failed run made the whole campaign "Failed"); a workflow showed "Finished" while its delivery still waited for Send now, and showed "Draft" again after it had run or been stopped; approval sat in a separate "Send steps" table away from the delivery it gates.
- **Selected:**
  - **Campaign status** = its own lifecycle only (`lib/campaign-launch.ts` `deriveCampaignStatus`): Draft (not launched) · Scheduled (launched, start date ahead) · Live · Paused · Completed (end date passed) · Cancelled · Archived. Workflow and delivery problems (failed run, deliveries to approve or waiting for Send now) show as "Needs attention" in the banner (`campaignAttention`), never as the status. The old derived values (In review, Approved, Can't send, Ready to send, Sending, Failed) are no longer produced.
  - **Workflow status** (`lib/workflow-status.ts`): Draft only until its first run; Running / Paused / Waiting / Scheduled while a run is in progress; "Waiting for Send now" while a delivery its last run prepared is not sent; then Finished (also after Stop) or Failed. Builder toolbar and the campaign's Workflows tab use the same rule.
  - **Approval** moves beside each prepared delivery's status (Approve / Reject; Send now is disabled until approved). The "Send steps" table is removed from the Overview. The launch checklist no longer blocks Run now on content approval (runs only prepare; the server still refuses Send now without a matching approval, sql/101/105).
  - "Recent delivery batches" moves to the Activity tab as **Activities and Jobs**.
  - **Delete workflow** in the builder and the Workflows tab. Refused while a run is active or scheduled, or a delivery it prepared waits for Send now. Runs, versions, logs and approvals go with it (ON DELETE CASCADE); deliveries and who-got-what stay (no foreign key to the workflow).
  - The canvas opens at 100%, centred (smaller only if the steps do not fit); a zoom the user picks is remembered per workflow until Fit View.
- **Risk / rollback:** front-end only; revert the commit. Campaign list counts by status change meaning (fewer statuses).

## D-034 · Campaign Web Push reaches anonymous devices; a prepared message can be configured (2026-12-05)
- **Context:** a browser gets a push token when it allows notifications, usually before anyone logs in, so most `web_push_subscribers` rows have no customer. A delivery held one row per customer (D-030), so a workflow targeting subscribers reached only linked devices (27 rows → 1 recipient), and the dropped rows were invisible.
- **Decision (CEO request, CTO approved):**
  - A delivery row is a customer (all their devices) **or** an anonymous device (`customer_delivery_log.subscriber_id`, customer_id NULL). Same lifecycle, same Send now, approval, daily cap and idempotency (outbox key per delivery + device). Exclusion lists and profile checks apply to customer rows; device rows are checked for an active, granted subscription. sql/111.
  - Rows that are neither (and duplicates) are counted on the delivery and listed on its Exclusions tab, so every workflow row is accounted for.
  - **Configure message** on a Ready delivery edits title / body / link / icon / image in a popup. One server function (sql/112) updates the Send step in the workflow and the prepared delivery together and resets the step's approval; Send now needs a new approval.
  - Superseded the same day by **sql/113** `configure_campaign_send_step`: the popup is the builder's complete Web Push editor (name, channel, template, message) and works on any delivery: a Ready one is updated with the step (content, channel, template); a sent one is history, so only the step changes for the next run. Approval of the step resets either way.
  - The campaign status bar is removed; its actions (Run now, Schedule run, Resume, Restore, Cancel) sit in the campaign header.
- **Risk:** anonymous devices have no exclusion list (exclusions are per customer). Deploy order: sql/111 → sql/112 → redeploy pipeline-run-worker (the worker falls back to the old behaviour if 111 is missing).
- **Rollback:** re-run the matching blocks of sql/105 and 110; `DROP FUNCTION update_campaign_delivery_content`; revert the commit. The new column can stay.

## D-035 · Web Push personalisation in campaigns (2026-12-05)
- **Verdict:** APPROVE (P1; the founder asked for it, it uses the existing send path, no new service, no cost).
- **What:** a Send step's title, body and click link may hold tokens. A **Personalise** button beside each field searches the columns of the step before it and the system values. A **Configure message** button under MESSAGE in the builder's Send step opens the whole message in a popup with a live preview.
  - `{{column}}`, `{{column|fallback}}`: a column of the rows reaching the step.
  - `{{system.today}}`, `{{system.today+N}}` (add days), `{{system.today-N}}` (days back), `{{system.weekday}}`, `{{system.month}}`, `{{system.year}}`, `{{system.time}}`: in the step's time zone (`personalization_tz`, defaulting to the editor's browser zone).
- **How:**
  - When the delivery is prepared, the worker saves each recipient's values of only the used columns on `customer_delivery_log.personalization`. A token for a column the rows do not have stops the step.
  - At Send now, `campaign_delivery_dispatch` fills each queued outbox row in the same transaction. Values in a link are percent-encoded; filling is one left-to-right pass, so a value can never inject a token. Saved values are cleared once a recipient is queued.
  - Grammar is shared: `supabase/functions/_shared/push-personalization.ts` (byte-identical copy in `apps/web/src/lib`, checked by a test) and `push_render_text` in sql/114.
  - A Ready delivery prepared without a newly used column keeps its message; the step change waits for the next run.
- **Risk:** personal values sit on delivery rows between prepare and send (tenant-scoped, cleared at send). Icon and image links cannot be personalised. Deploy order: sql/114 → redeploy pipeline-run-worker. Without 114, a personalised step fails to prepare with "run sql/114"; plain messages are unaffected.
- **Rollback:** see the header of sql/114 (re-run the dispatch block of 111 and all of 113, drop the new functions and column); revert the commit.

## D-036 · Delivery engagement log, sortable recipients, cleaner Send step (2026-12-08)
- **Verdict:** APPROVE (P1; the founder asked for it; built for every channel, not only Web Push).
- **Engagement tab on a delivery:**
  - Every open and click, newest first; a person who clicks 5 times shows 5 rows (repeats are marked).
  - **Unique people** shows one row per person, with their latest or first event and how many they had.
  - Filters for opens or clicks, a person search, and sorting by person, event or time.
- **How repeats are kept without changing any count:**
  - `engagement_log` stays one row per message per event, so every rate and total is unchanged.
  - Repeats go to a new append-only table `engagement_hits`, written by the channel's tracker through `record_engagement_repeat`. It drops double-fires within 2 s and keeps at most 50 per message + event (the tracker is a public endpoint).
  - `campaign_delivery_engagement` reads both. It finds a delivery's messages from its outbox rows and from the message ids on its delivery log rows; the second is how SMS, email and WhatsApp plug in.
  - Opens and clicks recorded before sql/115 show once per message.
- **Recipients:** column headers sort by customer, status, reason and updated time (sql/115). The app only sends the sort when one is picked, so the list works before 115 is run.
- **Send step panel:** with Configure message, the panel shows a read-only summary of the message instead of the edit fields.
- **Not added:** the Web Push token as a personalisation column. It is a credential that lets anyone push to that browser. Putting it in message text or links would leak it to the device, analytics and redirects, so it stays hidden (security baseline: no secrets in content).
- **Deploy order:** sql/115 → redeploy push-engage (`supabase/web-deploy/push-engage.ts`).
- **Rollback:** see the header of sql/115; revert the commit.

## D-037 · Show data after server runs, real device preview, full Web Push options, run-file isolation (2026-12-09)
- **Verdict:** APPROVE (P1; the founder asked for it). The security fix is P0.
- **Show data after a server run:**
  - Before, Show data only worked after a run inside the builder.
  - Now, each time a step succeeds on the server, the worker keeps its first 200 rows (and the total) in `data-artifacts/<tenant>/samples/<job>/<step>.json`. There is one file per step, and the next run overwrites it, so storage stays bounded.
  - The builder loads these files, so Show data, the column lists and Personalise work for every step that ran, including while a later step waits for Send now or is paused. It says which run the data comes from, and "first 200 of N" when it is cut.
  - A run made in the builder since the page opened wins.
- **Message preview:**
  - Shows the push as Chrome draws it on Windows 11, macOS and Android, in the Send step panel, Configure message and the delivery's Message tab.
  - It is filled in for real people from the rows of the last run (step samples), and you can step through them. It uses the same token grammar as the send; without rows, a column shows as ‹column›.
  - Layouts are close to each OS's notification centre; the device decides exact line breaks.
- **Configure message now has the template studio's options:**
  - badge;
  - up to 2 buttons (label ≤ 40, optional link);
  - require interaction;
  - time to live (1–672 h, default 24).
  - push-worker already sent these. The worker (campaign-send.ts) now puts them in the delivery, and `configure_campaign_send_step` validates and saves them (sql/117).
  - None of these fields can be personalised.
- **Deliveries card:** a status filter (with counts) beside refresh.
- **Security fix:**
  - `data-artifacts` allowed any signed-in user of any tenant to list, read and overwrite any tenant's run files. That covers previews, exports and pause states; a changed pause state could alter what a resumed run sends.
  - sql/116 limits reading to the caller's own tenant folder and removes browser write access; only edge functions (service role) write.
  - No evidence of misuse was checked or found. The founder can check storage logs.
- **Deploy order:** sql/116 → sql/117 → redeploy pipeline-run-worker (`supabase/web-deploy/pipeline-run-worker.ts`).
  - Without 117, saving Configure message on a delivery ignores the new options.
  - Without the redeploy, there are no step samples.
- **Rollback:** see the headers of sql/116 and sql/117; revert the commit. Sample files can be deleted from storage at any time.

## D-038 · Delete never-sent deliveries; delivery report as funnel + insights (2026-12-09)

**Decision.** A member who may send (`journeys.publish`) can delete a campaign delivery that is Ready, Cancelled
or Failed (`delete_campaign_delivery`, sql/118): its people rows go with it, an audit row is written. Sending/Sent
deliveries cannot be deleted (they are the send record that opens/clicks point at); Preparing/Suppressing cannot
either (the worker is writing them). The four KPI cards on the delivery page are replaced by an **Audience funnel**
(workflow rows → people → targetable → sent, each drop labelled and linked to Exclusions), a live **people by
status** bar and an **Insights** column (reach, biggest exclusion reason, duplicate rows, delivery rate, top
failure), computed by pure, tested functions in `lib/campaign-delivery-lifecycle.ts`.
**Why.** The cards mixed rows and people ("Targeted 30 · 27 recipients", "Excluded 21") and repeated Targetable
as "Pending confirmation"; founders had no way to clear test deliveries. **Rollback.** `DROP FUNCTION
public.delete_campaign_delivery(UUID);` and revert the commit.
**Also (D-037 addendum).** Deduplicate on the server now routes removed rows to its Duplicates output (red dashed
link with a count) instead of counting them as failed.

## D-039 · Filter step: one rule engine on server and builder, real Match / No match outputs (2026-12-09)

**Problem (verified).** The server Filter read only the free-text `conditions_text` box (empty unless typed; the
visible text was a placeholder), ignored the "Expression (advanced)" box (nothing evaluated it anywhere) and the
"Emit non-matching" checkbox (the step had no No match output on the canvas), and counted non-matching rows as
failed. **Decision.** Filter saves `{ filter_group, emit_no_match }`: the same nested AND/OR rule tree as Read
Schema, evaluated by `pipeline-run-worker/read-schema.ts` on the server and by its copy `apps/web/src/lib/filter-rules.ts`
in the builder (a test fails if they drift). Rules can compare with a typed value or with another column of the
same row (`valueType: 'field'`). The step has Match and No match outputs; No match is drawn red and dashed, and its
rows are not failures. Older configs (`mode` + `conditions` / `conditions_text`) still run unchanged and are
converted on first edit; the expression box is removed. New panel: `components/data-jobs/FilterConfig.tsx` with
type-aware operators and a live "N of M rows match" count from the last run's sample.
**Rollback.** Revert the commit and redeploy pipeline-run-worker; saved `filter_group` configs would then pass
every row (the old worker ignores them), so re-enter rules as text if rolled back.

## D-040 · Filter paths: up to 8 rule sets, each its own output (2026-12-09)

**Decision.** A Filter step can have up to 8 paths (tabs in its panel). Each path has its own name, its own AND/OR
rules and its own output link; a row takes the **first** path whose rules it meets (left to right), else No match.
Path 1 keeps the original keys (`filter_group`, `match_label`, handle `match`) so existing links keep working;
paths 2–8 are `config.paths[] = { id: 'path_N', label, filter_group }`. Routing (`filterStepPaths`,
`routeFilterRow`) lives in the shared rule file used by the worker and the builder. A step with more than three
outputs grows taller and shows each output's name; removing a path removes its link.
**Why first-match.** Every row goes down exactly one path, so counts add up and nobody gets two messages from one
split. **Rollback.** Revert; extra paths would be ignored by the old worker (their rows go nowhere).

## D-041 · Every workflow step runs on the server or blocks the run (2026-12-09)

**Problem.** 29 of the 44 live steps had no server code. The worker passed their rows straight through and marked
them "skipped", so a Suppression step suppressed no one and an Email step sent nothing, with no error.
**Decision.** (1) Server code, with tests, for Select Fields, Format, Union, Intersection, Exclusion, Eligibility,
Score, Batch, Lookup and Frequency Cap. The pure ones live in `row-steps.ts`, copied exactly to
`apps/web/src/lib/row-steps.ts` so the builder preview gives the same answer (drift test). Set steps now get one
input per incoming link (first link = kept, for Exclusion). Frequency Cap counts real sends
(`customer_delivery_log` status queued/sent/delivered/opened/clicked) in the last 1/7/30 days; a limit of 0 means
no limit. Lookup reads one column from a published schema. Bad settings now fail the step instead of passing rows.
(2) The remaining 17 (`NOT_ON_SERVER_YET` in the step catalog: file/connector sources, workflow trigger,
Suppression (no suppression-list table exists), Decision Engine, AI steps, Email/SMS/WhatsApp, Webhook/HTTP action,
Audience, Export) stay in the palette but an enabled one is an error in the builder and the worker refuses the run.
A test fails if a live step is neither on the server nor on that list.
**Effect on existing data.** Six dev workflows (file sources, Suppression + Email templates) will now be refused
until those steps are turned off; they were producing fake results before.
**Rollback.** Revert and redeploy the worker; steps go back to silent pass-through.

## D-042 · Suppression step uses the exclusion list and consent (2026-12-09)

**Decision.** The Suppression step runs on the server. It moves to its Suppressed output anyone with an active
`exclusions` row for the chosen channel (or for all channels): the same rule the delivery's suppress step applies.
With "Only people who gave marketing consent" on (default for new steps), it also suppresses people whose
`customers.global_consent` is false and rows with no customer profile. Each suppressed row carries a reason. The
made-up "suppression list ID" setting is gone; no new table is needed. Lookup and rule are shared by the worker and
the builder preview (`row-steps.ts`). **Note.** On dev today no customer has consent, so a consent-required step
suppresses everyone; turn the toggle off to test. There is no screen to add exclusions yet (Customer 360 only shows
them). **Rollback.** Revert; the step goes back to being blocked (D-041).

## D-043 · Workflow settings do what they say; the builder never runs workflows (2026-12-10)

**Problem.** A step-by-step check of every panel setting against the server found settings the server ignored:
- The Schedule step's frequency, time, timezone and dates were never used. Only the separate Schedule tab's
  cron drove runs, and cron ran in UTC.
- The builder page ran workflows itself in the browser on its own schedule timer, on trigger broadcasts
  and on form polling, writing real data. These were duplicates of the server runs.
- Aggregate, Deduplicate, Split and Merge behaved differently in the preview than on the server.
- HTTP Request could call internal addresses.
- About a dozen settings had no effect.

**Decision.**
1. **The Schedule step is the workflow's schedule.**
   - On save, the step becomes `schedule_cron` + `schedule_tz` + `next_run_at` (`scheduleToCron` / `scheduleNext`
     in `cron.ts`, one copy shared by the worker and the builder).
   - Cron runs in the chosen timezone, honouring daylight saving.
   - The start and end dates are honoured, and the end date is inclusive in that timezone.
   - Once runs a single time.
   - Settings cron can't express are refused when you save or start, with the reason. Examples: every 7
     minutes, or day 31 of the month.
   - The countdown on the canvas uses the same code, so it matches the server.
2. **The browser never runs a workflow.** The browser engine (`pipeline-engine.ts`) and every auto-run path in the
   builder are removed: the schedule timer, the trigger broadcast listener, form polling and the "Fire" button.
   Schedules, webhooks and forms start server runs, and the canvas shows those.
3. **Shared step code.** Aggregate, Deduplicate, Split and Merge run the same `row-steps.ts` code as the server.
   HTTP Request:
   - is limited to GET/POST and public http(s) addresses, including every page URL;
   - follows no redirects;
   - fails on bad headers or a reply that isn't JSON;
   - retries 429/5xx with backoff.
4. **Read Schema settings now work.**
   - Incremental reads only records newer than the last successful full run.
   - When no records found → "End the workflow on this path" skips the steps only it leads to.
   - On query error → "Continue with no records".
5. **Settings removed because nothing implemented them.**
   - Schedule: misfire, max concurrent, max executions, holiday calendar/behaviour.
   - Eligibility: check offers / campaigns.
   - Frequency cap: lookback hours.
   - Batch: parallel batches, delay.
   - Read Schema: processing mode, alternate branch / notify / retry / error-branch options.
   - HTTP Request: auth credential.
6. **More builder checks that block Start**, using the server's code:
   - Schedule, Eligibility rules, Score weights, Aggregate metrics, Split, Format and Merge settings;
   - HTTP Request URL, method and headers;
   - Intersection/Exclusion with fewer than 2 inputs;
   - Lookup missing its schema or keys.

**Not done / follow-ups.**
- The form trigger (sql/72) skips a submission while another run of the workflow is queued or running.
- HTTP Request headers still hold secrets in plain text in the workflow; a credential vault is needed.
- The Schedules page toggle recomputes the next run from the stored cron, not from start/end dates.

**Rollback.** Revert the commit and redeploy `pipeline-run-worker`. Existing `schedule_cron` values keep working.

## D-044 · Plan for the 13 steps that still block the run (2026-12-10)

**Decision.** Build the remaining non-channel steps in seven increments (`specs/2026-12-10-remaining-workflow-steps.md`):

| Increment | Contents |
|---|---|
| S1 | SSRF fixes, Webhook, Export |
| S2 | Secrets vault |
| S3 | Audience |
| S4 | Workflow Finished |
| S5 | File source + File Arrival |
| S6 | Decision Engine |
| S7 | AI Generate + Classify — built (D-052) |

**Merged.** HTTP Request action into Webhook; AI Translate and AI Personalize into AI Generate as presets.

**Deferred (P2).**
- Connector source, because there is no sync engine.
- Excel files.
- Export destinations other than storage.

**Rules.**
- Decision Engine uses the Offer policies held in the DB, not Decision Studio's browser-stored policies.
- AI steps have hard row caps and a credit check.

**Why.** Two security findings come first:
- The worker's webhook code calls any URL a workspace enters, with no SSRF guard.
- The HTTP Request URL check (D-043) doesn't resolve DNS.

Both are fixed in S1. **Rollback.** Per increment.

## D-045 · S1: SSRF fixes, Webhook and Export run on the server (2026-12-10)

**Security fixes.**
- The worker's webhook code (old `target_webhook`) fetched any URL with no SSRF guard.
- The HTTP Request URL check (D-043) didn't resolve DNS.
- Every workspace-supplied URL now passes `assertSafeUrl`: the shared URL rules plus `_shared/net-guard`'s DNS
  check. Requests use `redirect: 'manual'`.

**Webhook** (`action_webhook`).
- One call per row: POST / PUT / PATCH / DELETE / GET.
- `{{field}}` works in the URL, query params, headers and body. Values are escaped for where they land (JSON
  string, URL path, header line).
- `{{row}}` sends the whole row.
- Retries network errors, 429 and 5xx with backoff; a 4xx fails the row at once. Timeout is 1–30 s.
- Each call carries an `Idempotency-Key`.
- Outputs: **Sent** and **Failed**. Failed rows carry `_webhook_error`, and the run log shows the top reasons.
- Dry runs never call out (unchanged).

**HTTP Request action** (`action_http`).
- Hidden from the palette (new `HIDDEN_STEPS`).
- Existing steps run the same Webhook code with their settings (`body` is still read).

**Export** (`action_export`; old `target_export` shares the code).
- Formats: CSV, JSON, JSONL. Gzip optional.
- File-name tokens `{date}`, `{time}`, `{run_id}`. Saved to the tenant's folder in `data-artifacts`, with a
  7-day link on the run.
- CSV cells starting with `= + - @` get a leading `'`, so spreadsheets don't run them as formulas.
- Destinations other than storage, and Parquet / Excel / XML, are refused with a reason. Those options were
  removed from the panel.
- The artifact row was written with an ignored `onConflict`. It is now an insert where a duplicate on retry is
  fine.

**Builder checks** for Webhook (URL, method, Headers / Query JSON) and Export (format, destination).

**Still open.** Webhook headers hold secrets in plain text until the S2 secrets vault ships. HMAC signing waits
for S2 too.

**Rollback.** Revert the commit and redeploy `pipeline-run-worker`. Webhook / Export go back to blocked, and
`target_webhook` goes back to unguarded, so don't roll back without a reason.

## D-046 · S2: workflow steps use workspace variables for keys (2026-12-10)

**Decision.** No new secrets table. The vault already exists: global variables (sql/62, D-019 / SEC-05), with
Secret values sealed on the server with `MARBEE_SECRETS_KEY`, per-variable scopes, and the Settings screen
(Settings → API → Encryption & variables). This changes the plan (D-044 S2 proposed `tenant_secrets`).

Webhook, the older HTTP Request action and HTTP Request (source) now resolve `{{vars.NAME}}`
(`pipeline-run-worker/step-vars.ts`).

**Rules.** Anyone who can edit a workflow chooses where a call goes, so:
- only variables scoped to Workflows (or Everywhere) resolve;
- Secret variables work in Headers only, never in the URL, query or body;
- encryption keys never resolve;
- values are never logged, put on rows, or included in error messages (tested).

**Signing.** Webhook gains an optional signing key (a Secret variable). Each call then carries:
- `X-Marbee-Timestamp`;
- `X-Marbee-Signature: sha256=HMAC(key, "timestamp.body")`.

**Builder.** Warns when a header such as Authorization / API key / token holds a literal value instead of
`{{vars.NAME}}`.

**Residual risk.** Someone who can edit workflows can send a Workflows-scoped secret, in a header, to a URL they
choose. An admin limits this by scoping only the secrets workflows need. A per-variable allowed-host list is a
possible later hardening (not built).

**Deploy.** No SQL. `pipeline-run-worker` needs the `MARBEE_SECRETS_KEY` function secret, which is already set
for `global-variables`.

**Rollback.** Revert the commit. `{{vars.X}}` then stays literal text in headers.

## D-047 · S3: Audience step runs on the server (2026-12-10)

**Decision.** The Audience step can add, remove or replace the people in the stream in a **static** audience.
- It can create the audience if it doesn't exist; rule-based audiences are refused.
- People are matched by customer ID, email or mobile. Each row is looked up in this workspace's customers, so
  ids from another workspace never get in.
- It writes a new `cohort_snapshots` row (what the cohort studio shows), keeps `cohort_members` (what "in cohort"
  rules read) in step, and updates `member_count`.
- Replace with nobody is refused. The cap is 250,000 members.
- Outputs: **Matched** and **No profile**. Older settings (`purge_refresh`, `create`) map onto the new ones.

**Known limits.**
- Emails match as written in the row or in lower case, because customer emails are not normalised. A
  `lower(email)` index would allow true case-insensitive matching.
- Two runs writing the same audience at once can race, because the update is read-then-write.

**Verified.** Typecheck, lint and the builder checks on dev (after fixing a panel-text syntax error the first commit shipped).

**Rollback.** Revert; the step goes back to being blocked.

## D-048 · S4: Workflow Finished trigger runs on the server; run-alert URL guarded (2026-12-10)

**Decision.** When a full run of workflow A finishes, the worker starts every **Started** workflow in the same
workspace and environment whose enabled Workflow Finished step names A.
- The step's options: start when A succeeds (the default), also when some rows failed, or whenever it finishes.
- The new run uses the follower's published version and has `trigger_source = 'workflow'`.
- Its first row holds the finished run's facts (id, status, counts). No customer data is passed between workflows.
- Test, preview and partial runs start nothing.
- Loop and depth guards: a workflow never starts itself, a chain never revisits a workflow, and a chain stops after
  five workflows.
- The worker starts the new run straight away. If that call is missed, the queue sweep starts it within about two minutes.
- Problems starting a follower are logged and never change A's result.

**No SQL.** This supersedes the column planned in D-044. The follower is found by reading the workspace's
started workflows, the same way webhook-trigger finds its workflow. Add an indexed column only if that read gets slow.

**Security fix found on the way.** The run-alert webhook (`alert_config.webhook`) was fetched with no SSRF check.
It now goes through `assertSafeUrl` with redirects off, and a refusal is logged.

**Verified.** Tests (149), typecheck, lint, bundle, and the builder checks on dev. The chain was not run live,
because the worker is not redeployed.

**Rollback.** Revert; Workflow Finished goes back to being blocked.

## D-049 · S5: File source and File Arrival run on the server; Files isolated per workspace; form trigger queues (2026-12-10)

**Security fixes, found while building this.**
- **Files bucket.** The `files` bucket policy (sql/74) only checked the bucket id. Any signed-in user of any
  workspace could read, overwrite or delete every workspace's files. sql/119 limits each user to their own
  workspace's folder, using the same rule as data-artifacts (D-037).
- **File rows.** New `file_entries` rows must point inside their own workspace.
- **Other buckets.** `assets`, `form-uploads`, `cdn-public` and `landing-pages` have the same flaw. They are
  logged as TD-40 and are out of scope here.

**Files uploads were simulated.** The Files page showed a fake progress bar and stored no bytes, so its rows
pointed at nothing. It now uploads to the `files` bucket under `<workspace id>/<file id>/<name>`. Pause is
removed, because a storage upload cannot be paused. Delete also removes the object. Copy URL is hidden, because
private files have no public link.

**File source (`source_file`).**
- Reads CSV (quotes, delimiter, header, skip lines), JSON (an array or `data`/`rows`/`items`) or JSONL.
  Encodings: UTF-8, Latin-1 and UTF-16.
- Two ways to pick the file: the file that started the run, or a path in Files (the newest file with that name
  is read).
- A test run with no file uses the newest matching file in the File Arrival folder.
- Limits: 20 MB and 50,000 rows. Bigger files are refused, not cut short. Excel, Parquet and XML are refused
  with "save as CSV".
- The worker looks up the file id again inside the run's workspace, and refuses a stored path outside that
  workspace. The trigger's payload is never trusted for the path.

**File Arrival (`trigger_file`).**
- A new file in a watched Files folder queues a run of every Started workflow in that workspace and environment
  whose step matches the name.
- Name options: exact, with today's date (UTC), or a * pattern.
- Polling and the SFTP/S3/Azure/GCS options are removed. Starts are event-driven, and Marbee Files is the only
  source for now.

**Form trigger fix.** Submissions that arrived while the workflow was busy were dropped (sql/72).
- Form and file events are now queued and run one at a time per workflow, oldest first.
- The sweep starts them on the next minute.
- At most 1000 can wait per workflow; beyond that new events are not queued, and a warning is raised.
- A trigger error never blocks the upload or the submission.

**Verified.**
- Tests (157), typecheck, lint, bundle, and the builder checks on dev.
- A real upload on dev: the object is stored under the workspace folder, the row is written, and the file
  downloads back.

**Not verified.**
- sql/119 has not been run; no Postgres was available locally.
- Delete-removes-the-object was refused by dev's current policies; this needs sql/119 first.
- File Arrival end-to-end needs sql/119 and the worker redeploy.

**Rollback.** See the header of sql/119. Reverting the app restores the simulated uploader.

## D-050 · S6: Decision Engine step picks the best offer on the server (2026-12-10)

**Decision.** The Decision Engine step picks the best offer per person using an Offers decision policy
(`offer_decision_policies`).
- It uses the same candidate filters and the same score per strategy as `decide_best_offer` (sql/47): highest
  value, margin aware, balanced, explore/exploit, personalized. It also applies the policy's offer links and
  boosts, holdout and fallback offer.
- It adds each offer's own targeting, which `decide_best_offer` skips: eligibility rules and the audience limit.
  Audience membership is read from `cohort_members`.
- Each person is looked up in this workspace's customers. Every query is scoped to the run's workspace, so an id
  from another workspace gets no offer.
- Outputs: **Offer** (adds `offer_id`, `offer_name`, `offer_value`, `offer_score` and others), **No offer**
  (with a reason) and **Holdout**.
- Real runs record each decision in `offer_decision_log`, which frequency caps read. Tests and previews record nothing.

**No SQL.** This supersedes the batch function planned in D-044. The ranking runs in the worker, so it can apply
offers' eligibility rules (stored as JSON and evaluated in TypeScript) and can be unit-tested.

**Cost of that choice.** The score formulas now exist twice, here and in sql/47. Tests pin each formula, and
any change to one must change the other.

**Policy editor now reachable.** The editor for database offer policies (`OfferDecisioningPanel`) existed but
was mounted nowhere. It is now the **Decision policies** tab on Loyalty → Offers. Decision Studio
(`/loyalty/decision-engine`) keeps its policies in the browser and is not used by workflows. Having two
"decision" screens is a known source of confusion; merging them is for later.

**Verified.** Tests (163), typecheck, lint, bundle, the builder check and the new tab on dev.

**Not verified.** No live decision was run: dev has no decision policy, and the worker is not redeployed.

**Rollback.** Revert; Decision Engine goes back to being blocked.

## D-051 · Storage buckets isolated per workspace (TD-40) (2026-12-10)

**Problem.** The policies on four storage buckets only checked the bucket id (sql/04, sql/15, sql/16), so a
signed-in user of any workspace could reach other workspaces' objects:
- `assets` (private library): read, upload and delete every workspace's files, drafts included.
- `form-uploads` (private): read, overwrite and delete everything (`FOR ALL`).
- `cdn-public` (public): upload into and delete from every workspace's folder; anyone, even signed out, could
  list every workspace's object names.
- `landing-pages` (public): upload into any folder; anyone could list every object.

**Decision.** sql/120 applies the rule already used for `data-artifacts` (sql/116, D-037) and `files`
(sql/119, D-049): a signed-in user may read, upload, overwrite or delete only objects whose first folder is
one of their workspaces. Each bucket gets four policies (read / insert / update / delete); the update policy is
new for three buckets and is what lets an upsert replace the user's own object.

**Public reads.** `cdn-public` and `landing-pages` stay public buckets, so published images, form banners,
avatars and landing-page media keep loading from their public URL (Supabase serves public-bucket URLs without
checking storage policies). The blanket "anyone may SELECT" policies are removed: they were not needed for
public URLs and only allowed listing every workspace's files.

**Upload paths checked.** Library uploads and publish copies (`lib/assets.ts`) and form banners
(`lib/form-ai.ts`, `lib/form-design.ts`) already start with the tenant id. Two did not, and are fixed in the same
change through `lib/storage-paths.ts`:
- Workflow trigger-tester sample files: `workflow-samples/<job>/…` → `<tenant>/workflow-samples/<job>/…`.
- Avatars: `avatars/<user>/…` → `<tenant>/avatars/<user>/…`. Avatars go in the workspace folder (not a
  per-user exception) because admins upload pictures for other members, and one rule is simpler to reason about.

**Existing objects.** Old sample files stop being readable from the browser (only the tester preview used
them; re-upload to test). Old avatars keep displaying by public URL. The check query in sql/120 counts objects
outside any workspace folder.

**Verified.** 54-check PGlite test (`supabase/tests/sql/120_storage_isolation.test.mjs`): own-folder access works,
cross-workspace and loose paths are refused for all four buckets, signed-out callers list nothing, 120 re-runs
safely, `files` policies untouched; path unit tests; typecheck and lint.

**Not verified.** sql/120 has not been run on dev; that public URLs still serve after the SELECT policies go
(expected from how Supabase public buckets work) must be checked on dev by opening a published asset in a
private window.

**Follow-up (not in this change).** The `form-ai` edge function uploads AI banners to the private `assets`
bucket and returns its public URL, which cannot load since sql/16 made the bucket private. Pre-existing, not
caused or worsened by sql/120.

**Rollback.** See the header of sql/120 (re-creates the old policies; re-opens the hole). The app change works
with the old policies too.

## D-052 · S7: AI Generate and AI Classify run on the server; Translate and Personalize are presets (2026-12-10)

(D-051 is taken by the storage-isolation branch, TD-40.)

**Decision.** Workflows can call AI per row on the server.
- **AI Generate** writes one answer per row into a column. Outputs: **Done** and **Failed** (with `_ai_error`).
- **AI Classify** picks one of the listed categories (one per line, 2–50) and saves a confidence. A row below the
  min confidence, or one where the AI answered a category that is not listed, leaves on **Unsure**.
  Outputs: Classified, Unsure, Failed.
- **AI Translate** and **AI Personalize** are AI Generate with a fixed prompt (presets), not separate engines.
- AI Extract and AI Recommend stay retired.

**Keys and credits: one set of rules.** The key choice and credit charging moved out of `ai-gateway` into
`_shared/ai-access.ts`, used by both the app and workflows: the workspace's own sealed key first, else Marbee's
platform key charged to AI credits (D-015, D-018). Gateway behaviour is unchanged, plus one fix: a workspace's
custom provider address must be a public address (SSRF guard).

**Limits (protect money).**
- 1,000 rows per step per run by default, at most 10,000. More rows refuses the step rather than silently
  cutting the list.
- With the platform key, the credit balance is checked before the first call. Calls are charged in batches of
  25, only for calls that succeeded, idempotent per run and step. Running out mid-run stops further calls; the
  rest leave on Failed (`out_of_credits`).
- Test and preview runs call the AI for the first 5 rows only and are not charged.
- A step stops calling after 110 seconds so the run can finish (`time_limit`). A rejected key stops it too.

**Customer data and prompt injection.** Only the columns the prompt names (`{{column}}`) are sent, as a JSON data
block the model is told to treat as data, never as instructions. The answer is stored as text and never run.
Logs carry counts and token totals only, never row values or answers. The panels say which columns are sent.

**Not done.** No per-run AI usage table (the credit ledger records each batch with run and step ids). Answers
are not cached across runs.

**Verified.** Tests (172), typecheck, lint, both bundles, builder checks on dev.

**Not verified.** No live AI call from a workflow: the worker and gateway are not redeployed.

**Rollback.** Revert; the AI steps go back to being blocked, and the gateway uses its own copy of the rules.

## D-053 · Read Audience source step, phase A (2026-12-11)

**Idea (CEO).** A step under Sources that starts a workflow with the members of a Marbee audience.
**Verdict: APPROVE WITH CONDITIONS.** No part of Marbee works out an audience's members on the server. The
audience screen evaluates rules in the browser over a 5,000-row sample, adding calculated fields as it loads.
Behaviour rules only run in the browser cohort engine. So the step is built in two phases.

**Phase A (built).** `source_audience`, "Read Audience":
- **Static audiences:** the latest saved member list (`cohort_snapshots`), in order. Ids not in this workspace's
  table are skipped.
- **Rule-based audiences:** their rules are evaluated in the worker over every record (up to 250,000 checked),
  not a sample, with the app's own evaluator. The worker imports `apps/web/src/lib/schema-filters.ts` and
  `schema-expressions.ts` directly (their imports became relative `.ts` paths), so there is no second copy to
  keep in sync.
- **Refused, never half-run:** behaviour rules; rules the plain-filter form drops (for example "between", or an
  incomplete rule; detected when the cohort rule count and the plain rule count differ); rules on calculated
  fields the browser adds (events in the last 7 days, reachability, linked deliveries…); quick search. The
  message says to make the audience static (snapshot) to use it.
- Settings: audience (a dropdown that marks which audiences are readable), columns to keep, max members, and
  "end the workflow on this path" when empty. Campaign reports count it as a source.
- Every read is scoped to the run's workspace and environment.

**Phase B (next, needs feature planning).** One server audience engine: calculated fields, behaviour rules, and
scheduled refresh into `cohort_members`. Read Audience, Web Push campaign audiences (TD-31) and journeys would
all use it.

**Verified.**
- 181 tests (9 new), typecheck, lint, bundle.
- On dev, the step ran against all 12 real audiences. Eight read the same members as their saved counts. Two
  differ only because the saved counts are old: "created today" Web Push subscribers is now 0, and there are no
  staging customers. Three are refused with the right reason (retention behaviour, reachability, delivery
  counts).
- The builder check refuses a step with no audience.

**Not verified.** The audience dropdown was not seen on screen: Chrome is not signed in on this branch's dev
server port. The worker with this step is not deployed.

**Rollback.** Revert; there's no SQL.

## D-054 · Audience builder on one server cohort engine (2026-12-11) — Proposed

**Idea (CEO).** Revamp Customers → Audiences:
- a cleaner home with **Build audience**, **Build with AI** and an **AI Recommended Audiences** tab;
- one-click create from fully written recommended conditions;
- the strongest cohort engine.

**Verdict (CTO): APPROVE WITH CONDITIONS, P1.** Spec: `specs/2026-12-audience-builder.md`. Mockup:
`specs/mockups/audience-builder/index.html`.

**Found (verified):**
- Customers see the old flat builder. The strong IR cohort studio only runs at `/dev/cohort-studio`.
- Every count comes from a browser sample of 5,000 profiles.
- "Scheduled refresh" only runs while someone has the page open.
- The studio's AI edge function `cohort-ai` doesn't exist.
- `audience-ai` has no caller auth and debits no credits (SEC-24).
- Any member of a workspace can write to `cohort_members`.

**Selected:**
- An IR → SQL whitelist compiler **inside Postgres**, behind RPCs that take IR and never SQL:
  - the tenant comes from the JWT;
  - identifiers come from the schema-registry catalog;
  - values are added with `%L`.
- Rollups: `customer_activity_daily` and `customer_metrics` (RFM, lifecycle).
- Server refresh by `pg_cron` into `cohort_members`.
- Purchase "semantic roles", so recipes fit each brand.
- Recommendations: a free recipe library, plus an optional weekly AI ranking paid for in credits.
- A rewritten, authenticated `audience-ai`.
- Read Audience (D-053 phase B), Web Push (TD-31), journeys, RTM and MCP all read this same engine.

**Rejected:**
- a separate analytics database;
- compiling in Deno and executing the SQL text;
- SQL written by the LLM;
- the browser evaluator as the source of truth.

**Cost (estimate):**
- ₹0 for infrastructure.
- AI costs about ₹0.05–0.10 per Build-with-AI request and about ₹0.2 per tenant per month for recommendations. Both
  are debited as credits.

**Effort (estimate):** increments 1–6 (the MVP) take about 15–20 days; increments 7–8 about 5–7 more. SQL range
**140–149** is reserved.

**Conditions:**
- The engine (increments 1–3) is built before the new screens.
- The founder runs 140–143 on dev.
- The `audience-ai` rewrite ships with the UI, and the old function retires.
- No recommendations are shown until the purchase roles are confirmed.

**Status:** Proposed.

**Founder direction (2026-12-11):** "Keep the UI the same, with the same look and feel and features. I just want a
cleaner UI with a strong backend."
- **C is decided:** the existing Audience screens stay as they are. They get a clean-up only (spec §4, the
  founder-direction box), and the dev cohort studio is not promoted.
- **A, B and D:** the CTO's recommendations apply unless the founder says otherwise:
  - A: build increments 1–6;
  - B: a business-type dropdown in Settings;
  - D: recipes are free, and the AI features use credits.
- The engine build (increment 1) has started on `claude/audience-builder`.

**Progress (2026-12-11):**
- Increment 1 (`140`): run on dev by the founder. Counts are checked in the app against real audiences.
- The cleaner home page (part of increment 4) reads its counts from the engine.
- Increment 2 is built as `141`:
  - it adds the rollups, purchase roles and RFM / lifecycle metrics, which the rule builder can use as fields;
  - PGlite: 36/36 checks pass;
  - run on dev 2026-12-11; the purchase event was detected and the new fields count on the server.
- `143` is merged into `141`, so 143 is free. The business-type setting moves to increment 6.
- Increment 3 is built as `142`. It moves audience refresh to the server:
  - a 5-minute job reads the existing schedules;
  - Refresh keeps the member list in step and logs who joined and who left;
  - workflows read members through the service-only `audience_members_for`;
  - PGlite: 47/47 checks pass; run on dev 2026-12-11 and verified (refresh, the 5-minute job, Read Audience via the engine).
  The browser scheduler remains only for non-customer schemas, which the engine cannot run yet.
- Increment 4 builder rows are built as `143`. Build audience gets "+ Activity" rows:
  - did / didn't do an event, how many times, and in what time window;
  - is / isn't in another audience;
  - reachable on a channel.
  The server evaluates these rows; the browser never treats one as a match. PGlite: 29/29 checks pass; verified on dev 2026-12-11.
- Increment 5 (Build with AI) is built; it needs no SQL. `audience-ai` is rewritten:
  - only signed-in members with customer read access can call it; the workspace comes from a verified membership;
  - it uses the workspace's AI key, or Marbee's key charged to AI credits;
  - it is limited to 20 calls per user per 10 minutes.
  This closes SEC-24 for this function. The model answers in builder rows rather than IR, so the existing Build audience screens can open and edit what it makes. Catalog names are checked first, then the engine checks and counts the rows. The model only gets workspace field, event and audience names, never customer data. Verified on dev 2026-12-11. On follow-ups the model returns only the rules to remove and the rules to add, and the server merges them. Rules are removed only when the request uses a removal word.
- Increment 6, Recommended audiences (tier 1), is built as `144`. 22 ready recipes for online stores:
  - filled in with the workspace's own purchase, cart, view and refund events;
  - counted together on the server, with the ₹ those customers have spent;
  - shown highest ₹ first, with Dismiss and one-click Create.
  Recipes that need missing data say so. The weekly AI ranking (tier 2) is deferred until real purchase data exists. PGlite: 26/26 checks pass; verified on dev 2026-12-11.
- Addendum (founder request, 2026-12-11): a 30-day growth line on each audience card (`145`, verified on dev) and one "Create audience" button with four ways to build (rules, templates & recommendations, AI, list).
- **Build from a list (CSV / Excel) — APPROVE WITH CONDITIONS, built as `146`** (spec addendum). The file is read in the browser and never uploaded; only the chosen column goes to the server, 1,000 values a call, at most 50,000 rows. Two ways: *match to customers* (email, mobile on its last 10 digits, or customer / external ID, inside the workspace only; refresh also matches customers who arrive later) or *keep as a list* (push tokens, device IDs, other IDs; counted, no customer profiles created). Conditions: importing needs `customers.write`, reading the values needs `customers.read`, no direct writes, delete cascades, an import never grants consent. Founder refinement (same day): *match* also upserts customer profiles — mapped columns (a fixed whitelist: name, city, state, country, pincode, gender, date of birth; email / mobile only fill an empty one) update matched profiles, and people not found are created as customers (email / mobile lists only; never consent, never another workspace); mapped values are cleared from the list table once applied. *Kept* lists are shown as unable to send messages (by design: they add no customer members, so no channel can reach them); they can still be picked in journeys and campaigns. Explore members now reads the server's member list; the audience page shows 30-day growth insights. Sheet columns the user ticks (up to 20, values up to 500 characters) are kept per member as list data and shown in the member preview; they are not profile fields and need customers.read to see. PGlite: 40/40 checks pass.

> **Numbering note (2026-12-11):** two decisions were numbered D-045 on parallel branches: S1 (SSRF fixes, Webhook and Export, above) and Real-Time Messaging (below). Both keep their number because code and commits cite them; read "D-045 (RTM)" for the entry below. The next free number is D-055 (D-054 is the audience builder, proposed).

### D-045 · Real-Time Messaging becomes an event-driven engine (supersedes the sql/51 data model)
- **Date:** 2026-12-10 · **Status:** Approved by the founder 2026-12-10 (Phase 1; A–D as recommended: build Phase 1, replace the old screens, no profile creation from events, maker–checker approval with a self-approve workspace setting) · **Validation:** Validated on dev 2026-12-10: SQL 130–134 run, `rtm-events` deployed (JWT off), worker secret + Vault set, worker answered 200; a console test event (TEST_PING) was received, validated, mapped to an approved + active Web Push template, personalised and delivered to the founder's Chrome. Not yet exercised live: an external system calling the trigger API with a source key (covered by the integration test); retries / dead-letter under real provider errors.
- **Problem:** brands need event-triggered transactional messages without running campaigns. Today's RTM has a real but fragile server path (no durable queue, no retries, one message per event, sends around the Web Push outbox) and a console that shows invented numbers and browser-made API keys.
- **Selected:** a module in the monolith: `rtm-events` ingest API (source-bound hashed keys; tenant/env/source only from the key), event registry, independent versioned + approved templates, 1:N event→template mappings, Postgres table queue (SKIP LOCKED, lease, backoff, dead-letter), strict pure-TS personalisation, channel-adapter interface, Web Push adapter over the frozen outbox (`enqueue_web_push_internal`), monthly-partitioned event/dispatch logs, rebuilt console. Spec: `specs/2026-12-rtm-engine.md`; API: `specs/2026-12-rtm-engine-openapi.yaml`.
- **Supersedes:** the sql/51 model ("one definition = one event = one message"). Old tables and `rtm-ingest` stay untouched in Phase 1 and are migrated/retired in Phase 2.
- **Rejected:** pgmq (not enabled; v2 layer blocked by the DBA audit; table queue is measured on Web Push); separate microservices (charter); reshaping `rtm_definitions` in place (breaks the deployed ingest).
- **Cost:** ₹0 extra up to ~1M events/month on Pro; ~₹3k/month at 10M (estimate). **Effort:** Phase 1 ≈ 9–11 days (estimate). **Priority:** P1.
- **Verdict (CTO):** APPROVE WITH CONDITIONS — Web Push only in Phase 1; no change to frozen Web Push code; old screens replaced; founder validates on dev before merge. SQL range 130–139 reserved.
- **Addendum 2026-12-10 — per-source IP allowlist (founder request, via the CTO session):** built as defence in depth on top of the API key (sql/135, spec §5.3.1). Empty list = not restricted; with entries, other IPs and calls without a trusted IP get `403 IP_NOT_ALLOWED`. Checked after key recognition and before the body is read (45 s cache), and again uncached in SQL at ingest. Admin-only (*Manage API keys*), audited before/after, wide ranges and lockouts need confirmation, `/0` refused, ≤ 50 entries. Client IP comes only from the platform header set in `RTM_TRUSTED_IP_HEADER` after a dev check with a forged `X-Forwarded-For` (**done 2026-12-10: `cf-connecting-ip`**; the forged value was dropped and the right-most XFF value is a proxy hop); unset = fail closed for restricted sources. Rejections aggregated (≤ 20 IPs per source-hour), IPs masked for non-admins and cleared after 30 days. **Deferred:** HMAC request signing for callers without fixed egress IPs (P2). **Rejected:** allowlist instead of keys; trusting the left-most `X-Forwarded-For`.
- **Addendum 2026-12-10 — template authoring (founder request):** template editors and device previews for every channel (Email, SMS, WhatsApp, RCS, App Push), designed and approved now, sent once their adapters ship. Personalisation offers only fields from the template’s saved sample payload. Conditions on any payload field: conditional text (`and`/`or`/`not`/`contains`/`else if` added to the engine) and show/hide for whole blocks (`show_if`, evaluated server-side before rendering). Same engine code in the preview and the worker, so the preview is exactly what is sent.
- **Addendum 2026-12-10 — direct contacts, no customer needed (founder request; refines decision C, does not reverse it):** the request may carry `email`, `mobile` and `token` next to `payload` (sql/136). Each channel goes to the request's contact first, then a matched customer's: a `token` sends Web Push to exactly that browser (looked up only in the key's workspace + environment), `email` → email templates, `mobile` → WhatsApp/SMS/RCS (those still `CHANNEL_NOT_CONFIGURED` until live). **Still never creates a customer.** When a customer matches (incl. the one linked to the token's device), its exclusions and marketing consent apply; a bare push token counts as the browser's opt-in, like Web Push broadcasts. Templates reference the request as `{{event.email}}`, `{{event.eventName}}`, `{{event.payload.x}}` (old forms still work); the token is never exposed to templates. Contacts are personal data: stored in `rtm_events.contact`, cleared after 30 days, masked on screen. Per-recipient limits count by device when there is no customer. Web Push code untouched (D-023): its server API already accepts subscriber ids. **Open:** consent rule for marketing email/SMS/WhatsApp to a bare contact — decide before those channels go live (Phase 3).

## D-055 · Subscriptions on a server engine (2026-12-12) — Plan approved by the founder 2026-12-12; dev validation pending
- **Problem:** the Subscriptions module counts in the browser (downloads every row), subscribes in a per-customer loop, shows a fake web-push service with invented emails, lets any member change subscriptions and edit the history, never expires subscriptions, and ignores consent/exclusions. Spec: `specs/2026-12-12-subscriptions-revamp.md`.
- **Selected:** keep the look; move reads and writes to tenant- and permission-checked RPCs in `supabase/sql/150_subscription_engine.sql` (range 150–159 reserved), append-only server-written history, daily pg_cron expiry, "reachable" = subscribed + channel consent + not excluded + has contact. Remove the fake web-push service (link to Web Push instead; D-023 code untouched).
- **Deferred:** public preference centre and unsubscribe link — until Email send (SES) is live.
- **Cost:** ₹0. **Effort:** ≈ 3–4 days (estimate). **Priority:** P1.
- **Verdict (CTO):** APPROVE WITH CONDITIONS — founder approves the plan, runs SQL 150 on dev and validates before merge.

## D-056 · Subscription & Preference Centre: one consent ledger, one eligibility check, suppression hub (2026-12-13) — Phase 1 approved by the founder 2026-12-13 ("Approve, start Phase 1"); built, dev validation pending
- **Problem:** eligibility ("may we message this person?") is copied in 9 places that disagree; RTM reads a `customers.consent` column no script creates (consent check likely broken — confirm on dev); no consent provenance; forms/chatbots/journeys can't subscribe; no central suppression list; no tenant rules. Spec: `specs/2026-12-13-subscription-preference-centre.md` (extends D-055).
- **Selected:** append-only `consent_ledger` (D-055 history backfilled), address-level `suppressions`, data-driven `suppression_rules`, and ONE `eligibility_check()` with fixed precedence (legal opt-out > address > purpose consent > tenant rules; transactional skips marketing-only layers) used by campaign delivery prep, RTM, Audience reachable and Subscriptions. Switch-over in shadow mode behind a per-tenant flag. SQL 151–155.
- **Phases:** 1 core + hub + rules (P1) · 2 subscribe activities for journeys / workflow v2 (with the Campaign dashboard session) / forms / chatbot / API, quiet hours (P1) · 3 hosted preference page + RFC 8058 one-click, when SES send ships · 4 SES feedback, CPaaS opt-out adapter, inbound STOP, per provider as it goes live; DND/DLT P2.
- **Cost:** ₹0 infra (estimate). **Effort:** ≈ 5–6 d (P1), 4–5 d (P2), 3 d (P3), 1–2 d per provider (P4) — estimates.
- **Verdict (CTO):** APPROVE WITH CONDITIONS — phased; shadow mode before enforcing; frozen Web Push worker untouched; legal wording (DPDP, TRAI, Gmail/Yahoo) is our reading of public sources, founder to confirm.

## D-057 · File Arrival: built file names, files already in the folder, repeats (2026-12-19)

> D-055 and D-056 are taken on open branches (subscriptions, worker load check); this entry uses D-057.

**Idea (founder):** a file already in the watched folder was never picked up; let the customer build any file
name (mostly a date in any format), choose how often the same file name is processed, and configure the step in
a large popup like the Filter. Also asked: a short JavaScript snippet for dynamic names, and polling schedules
(every minute / day, fixed times and days, a date range).

**Verdict: APPROVE WITH CONDITIONS.**
- Built now (sql/152, `_shared/file-name-template.ts`, `FileArrivalConfig`): a name builder (text + dates such as
  today, yesterday, N days ago or ahead, month start / end, last month, in any format, India time by default, plus
  `*`); "pick up files already in the folder on Start" (up to 200, oldest first); "same file name": once / up to N
  times / every upload (failed or stopped runs don't count; one Files entry never starts a workflow twice).
  The editor preview, the worker and the SQL trigger share one rule set, tested with the same cases.
- **JavaScript for names: REJECTED for now.** Running customer code on the server needs a separate sandbox
  (cost, and a way for one workspace's code to reach shared resources). Date patterns cover the stated need
  (dated daily / monthly files). Revisit only with a real customer case that patterns cannot express.
- **Polling schedules (part B): DEFERRED to the next increment.** Upload and Start already cover Marbee Files;
  schedules matter once files arrive from outside (SFTP / S3) or must wait for a time window.
- Cost: none (database triggers, no new service). Rollback: the bottom of sql/152.

## D-058 · Database Write: Configure popup with actions, reconcile keys and column transforms (2026-12-19)

**Idea (founder):** configure Database Write in a popup like Adobe Campaign's "Update data": what to do
(Insert / Update / Delete), which table (the inbound data or a picked table), reconcile columns (inbound = table
column, with a case-sensitivity option) and a column mapping where each source can be transformed (case, date
formats, add / subtract days, substring and the other standard data transforms).

**Verdict: APPROVE.** Extends a working step; no new service.
- Built: `DatabaseWriteConfig` (summary + popup), `pipeline-run-worker/db-write.ts`, and
  `_shared/transform-expr.ts`. The transforms are a small parser with a fixed list of functions (text, date,
  number, other), no eval and no customer code. The browser preview and the run use the same file, so the
  preview shows what the run writes.
- Actions: Insert, Update, Insert or update, Delete. "Inbound data" changes the rows in the stream (set, fill
  where empty, or remove columns) and writes nothing to a table.
- Tenant safety unchanged and tightened: rows are found inside the run's tenant **and environment**, then
  changed or deleted by their own id. `id`, `tenant_id` and `environment` cannot be mapped. Delete removes only
  matched rows of this workspace. The editor shows a warning when Delete is picked.
- Older settings (`mode` + `match_key`) still run as before, apart from the environment rule.
- Cost: none. Rollback: revert the commit and redeploy pipeline-run-worker; old step settings keep working.

**Addendum (2026-12-19, founder review):** the table is always required (the "Inbound data" option is gone from
the popup; steps saved with it still run). Rows are found either **on the table's own key** (the inbound rows
were read from that same table: matched on its primary key fields, else `id`, no setup) or **on reconcile
columns** (inbound = table column pairs, each case sensitive or not). With no reconcile columns the step uses the
table's own key. The popup is laid out as numbered steps: table, what to do, how to find rows, columns.

**Addendum to D-052 (2026-12-19, founder request): AI step Configure popup and output columns.** The four AI steps
(Generate, Classify, Translate, Personalize) get one Configure popup: AI provider (only this workspace's connected
providers, green tick; none → Marbee AI on credits), "What should the AI do for you?" (context, sent as the system
prompt), a prompt with inbound columns inserted as {{column}} and previewed on the first inbound row, and the new
columns it fills. Generate / Personalize can fill up to 20 columns at once, each with a name and a data type
(text, number, yes/no, date): the model answers one JSON object, values are checked by type (unreadable → empty),
an answer in the wrong format sends the row to Failed. Engine, keys, credits, limits and data/prompt separation are
unchanged (pipeline-run-worker/ai-step.ts). No new service or cost.

## D-061 · Broadcast: one quick-campaign screen for every channel (2026-12-22)

- **Verdict:** APPROVE WITH CONDITIONS (founder request). "Web Push Campaigns" becomes **Broadcast**
  (`/campaigns/broadcast`; old addresses forward). Name chosen by the founder; first built as "1-Click Campaign".
- **Flow:** New campaign opens a popup for the channel and the folder, then the composer: template, quick
  edit, audience, send now or schedule.
- **Web Push:** composer, sending, folders and reports are unchanged (D-026).
- **Email, WhatsApp, SMS, RCS:** same layout, reusing the template studio's editors and previews. They save
  **drafts only** (`broadcast_drafts`, SQL 170) and show no Send button, because the server has no
  bulk sending for them yet. A planned time is a note on the draft; nothing sends from it.
- **Email editor:** three tabs (Preview, HTML Version, Text Version). Preview text has no field; it lives in
  the HTML, and a template's preview text is written into the HTML when the template is picked.
- **App Push, In-App:** shown as "Coming soon"; they need the mobile SDK.
- **Condition for unlocking a channel:** server-side sending with consent/suppression checks, caps and a report.
- **Cost:** none. **Rollback:** revert the merge; SQL 170 is additive (drop the table and its three functions).

## D-065 · Broadcast targeting: customer-linked only, exclusions and a waterfall (2026-12-23)

- **Verdict:** APPROVE (founder request). Email, WhatsApp, SMS and RCS campaigns; Web Push is unchanged.
- **Customer-linked only:** billing works on customer profiles, so the picker lists only audiences made of
  customers (customer schema, or an imported list matched to customers). The server refuses any other.
- **Who:** everyone opted in, a Marbee audience, or custom conditions on customer fields.
- **Exclusions:** received a message, clicked, or opted out of another channel; any or selected channels; last
  X hours to years, between dates, since, before, or any time. Do-not-contact, missing contact details and
  opt-out of the campaign's own channel are always removed and cannot be switched off.
- **Waterfall:** each customer is counted once, at the first step that removes them. Rules are compiled by the
  audience engine (SQL 140/146), so numbers agree with the Audience page. Above 300,000 profiles it is an
  estimate from a sample and says so.
- **RCS** has no consent field: it uses the SMS consent.
- **Condition:** when a channel gets sending, the send must apply these same rules on the server at send time.
- **Cost:** none. **Rollback:** revert the merge; SQL 171 is additive (header lists what to drop).

## D-066 · Broadcast: deleting a folder deletes its campaigns (2026-12-23)

- **Verdict:** APPROVE (founder request). Supersedes "campaigns move up a level" (SQL 97/170) for Broadcast.
- **How:** SQL 172 deletes the folder, subfolders, campaigns and drafts in one step, and stops unsent pushes. The
  popup first shows how many campaigns will go. Customer click and delivery history is kept.
- **"All"** is the default folder: it cannot be renamed or deleted, on screen or on the server.
- **Risk:** a deleted campaign and its report cannot be restored. **Cost:** none.
- **List:** the Campaign column shows the name only; the path line above the page title is removed.

## D-067 · Web Push campaigns: exclusions, waterfall and a plain-English summary (2026-12-23)

- **Verdict:** APPROVE (founder request). Reopens the frozen Web Push composer for targeting only.
- **Exclusions** are the ones of D-065. SQL 173 applies them where devices are picked, which both the count and
  the send use, so what is counted is what is sent. Anonymous browsers are matched by device.
- **Units:** Web Push counts devices, not customers: one customer can have several, and some are anonymous.
- **Safety:** a bad exclusion stops the send. If SQL 173 is missing, the app refuses to send with exclusions.
- **Scheduled sends:** the audience and exclusions are fixed when the campaign is scheduled, not at send time.
- **Summary box** in "Who" on every channel: who is targeted, who is left out, final targetable audience.
- **Cost:** none. **Rollback:** revert the merge and run the two functions of SQL 97 again.
- **Nested AND / OR (same day):** custom conditions can hold groups inside groups, five levels deep and 60 rules and
  groups (the engine's limits). The summary spells out every AND / OR with brackets, also for a saved audience's
  own rules, following the server's joining order.

## D-068 · Web Push campaigns: custom conditions with nested AND / OR (2026-12-23)

- **Verdict:** APPROVE (founder request). Same builder, limits and wording as the other channels.
- **How:** SQL 174 applies the conditions where devices are picked, so the count and the send match. Only subscribers
  linked to a customer can match; anonymous browsers never do. Empty or bad conditions stop the send.
- **Safety:** without SQL 174 the app refuses to send with custom conditions.
- **Bug fixed on the way:** SQL 173 as first merged broke the count and send for every browser, device, system or
  website filter ("column reference x is ambiguous"). It failed closed: nothing wrong was sent. 174 contains the fix,
  173 is corrected too, and its test now covers every filter.
- **Cost:** none. **Rollback:** run the corrected 173 again and revert the merge.

## D-069 · Identity resolution, and audiences on the Web Push Subscriber schema (2026-12-23)

- **Verdict:** APPROVE (founder request; a selling point, owned by the CTO). Roadmap priority P1.
- **Found:** `customer_identities` was read by push, campaigns and the 360 view, but nothing ever wrote to it (0 rows on
  dev). Joining duplicate profiles ran in the browser and deleted the duplicate's opt-outs.
- **Links need proof.** Only the brand's own server (secret API key, new `identify` function) can say which customer a
  browser belongs to. A public website key or a typed email never links: that browser would receive the customer's
  messages. A customer id sent by the website SDK with an event is now ignored. This is the first part of SEC-13.
- **Matching:** Marbee id → the brand's own id → email → mobile. Exactly one match is required. Unclear or conflicting
  matches go to `identity_reviews`; nothing is merged or created automatically.
- **Stitching (SQL 175):** a link moves the browser's push devices, events and website visits to the customer; triggers do
  the same for everything after it. Shared browser: the device follows the last sign-in, old activity stays.
- **Merging (SQL 175, `customer_merge`):** one transaction, every table that points at a customer, opt-outs kept, consent
  never switched on, copy kept in `customer_merges`. It stops if both profiles have, for example, a loyalty balance.
- **Push audiences (SQL 176)** are sets of devices, with the known customers behind them. Web Push lists only audiences on
  that schema (changes D-065 for this channel) and custom conditions use subscriber fields first, then the known
  customer's fields (changes D-068). The count and the send work the audience out on the server.
- **Members table (SQL 177):** a push audience shows the same table as a customer audience (search, filters, sort,
  columns, paging), one row per device, with the known customer's profile, consent, loyalty and purchase columns.
- **Found in the live check:** only the analytics script created the browser id, so none of dev's 49 push devices had one
  and none could be linked. The push script now creates it too (`MarbeePush.browserId()`); existing subscribers get it
  on their next visit.
- **Not built yet:** linking from a Marbee form, signed browser tokens, a screen for reviews, app push devices, an undo
  button for merges.
- **Known limit:** any member of a workspace can still write to `customer_identities` directly (older access rule). Tighten
  it once the data imports that may use it are checked.
- **Cost:** none. **Risk:** each website event does one more indexed lookup; include it in the load test (gate G3).
- **Rollback:** SQL headers of 175 and 176.

## D-070 · A screen for possible duplicate customers (2026-12-23)

- **Verdict:** APPROVE (founder request). Second part of identity resolution (D-069). Priority P1.
- **Where:** Customer Profiles → Possible duplicates. Two profiles side by side: Merge, or Not the same person.
- **Finding pairs (SQL 179, `identity_scan`):** a person starts it. Same email, same mobile (with or without the country
  code), or same full name with the same date of birth. A value shared by more than 50 customers is left out. Unclear
  logins (D-069) appear in the same list.
- **Nothing merges by itself.** "Not the same person" is remembered, so a pair is never suggested again.
- **Merging** uses `customer_merge` (D-069). The screen shows beforehand which values are filled and which are not kept.
- **Who:** viewing needs `customers.read`; looking for duplicates and deciding need `customers.write`.
- **Known limits:** no undo button (a copy of the removed profile is kept in `customer_merges`).
- **Cost:** none. **Rollback:** SQL header of 179.

## D-071 · A merged profile's old contact details still find the person (2026-12-23)

- **Verdict:** APPROVE (founder request). Closes the gap left in D-070. Priority P1.
- **Logins (SQL 180):** when no customer has the id, email or mobile, `identity_link` looks at merged profiles and follows
  them to the kept one, through several merges. A customer who has the value today always wins.
- **Forms, imports, API:** these still create a new customer for the old email; that pair now goes to Possible duplicates
  by itself. We do not redirect the write: an import row silently landing on another profile is harder to notice and undo.
- **Privacy:** `customer_merges` keeps the removed profile's details. Deleting a person on request must delete those rows too
  (to add to the erasure flow).
- **Cost:** none; one indexed lookup per import statement or unmatched login. **Rollback:** SQL header of 180.

## D-072 · Journeys: every customer on their own path (2026-12-23)

- **Verdict:** APPROVE WITH CONDITIONS (founder request). Priority P1. Spec: `specs/2026-12-journey-engine.md`.
- **One journey builder.** Journeys stay on `journeys` / `journey_versions` with one new canvas that looks like the campaign
  canvas. Campaign workflows (`data_jobs`) stay as they are: their steps work on lists, not on one person. This replaces the
  part of D-032 that made "Journey" a kind of workflow. The old journey builder and its browser engine are removed (D-005).
- **The engine is in Postgres**, started every minute by pg_cron, so moving a person and queuing their push is one
  transaction. One new edge function (`journey-worker`) only for webhook, AI and Best offer. No new service, no new cost.
- **Conditions:** consent, opt-out, quiet hours and caps are checked when sending; published versions are frozen; only Web Push
  can be published, every other channel says "Not connected yet"; steps are tested one by one before it is called done.
- **Limits accepted:** no loops, no journeys inside journeys, one engine run at a time, step history kept 90 days, webhooks
  rely on the receiver honouring our idempotency key after a crash.
- **Rollback:** SQL header of 181.

## D-073 · Only campaign editors can change campaigns (2026-12-23)

- **Verdict:** APPROVE (founder request). Closes the campaign half of SEC-27. Priority P0. Running it on dev needs the founder's yes (RLS).
- **Rule (SQL 182):** creating, editing and deleting campaigns, journeys, their canvases and folders needs `journeys.write`
  ("Edit journeys"). Everybody still sees them. Sending and approving keep `journeys.publish`.
- **Effect:** Tenant Admin and Marketing Manager notice nothing. Data Engineer and Analyst can no longer edit campaigns. A
  custom role that may publish but not edit can still approve and send, but not pause or activate a campaign.
- **App:** without the permission the campaign screens are read-only and say so. A blocked edit changes nothing without an
  error message, so the buttons must not be there.
- **Workflows (added the same day, founder request):** a workflow that belongs to a campaign, and its saved versions, follow the
  same rule; linking one to a campaign or taking it out counts as changing it. Starting or cancelling its runs directly needs
  `journeys.write` or `journeys.publish`. A Data Engineer keeps full use of pipelines without a campaign, can open a campaign's
  workflow but not change it, and can still pause or stop its runs through the server functions of 106 (not from the read-only page).
- **Not covered:** pipelines without a campaign can still be changed by every member; see SEC-27. **Cost:** none. **Rollback:** SQL header of 182.

## D-075 · Loyalty, offers, vouchers and one decision engine (2026-12-23)

(072 to 074 are left free for the journeys work running at the same time.)

- **Verdict:** APPROVE (founder request). Priority P1. **Supersedes the part of D-004** that froze Loyalty/Coupons and
  Decisioning/Offers, and D-050's "ranking runs in the worker". The other modules of D-004 stay frozen.
- **Why now:** the founder asked for it. The audit found vouchers that exist only in a browser, no points ledger, and two security faults.
- **One engine:** a database function decides for one customer or a batch. The v2, v3, `decide_best_offer` and browser engines are
  retired. Existing offer policies keep their names, so workflows keep working.
- **"Do nothing" is a real answer.** An offer must be expected to earn more than it costs, compared with leaving the customer alone.
- **Hard rules come before any model:** consent, limits, budget, stock, margin floor. Unknown means unknown: no value is ever made up.
- **Honest levels:** starting assumptions → early data → trained model, shown on every decision. No paid service, no new database.
- **Fairness:** gender and age are never used, also not in an offer's own rules: such an offer is not given and the reason says so.
- **Points ledger:** a balance is always the sum of its entries. Refunds may take a balance below zero. Merging two members adds
  their points (spec §8).
- **Budgets are strict:** each open offer holds its cost until used or expired.
- **Not built:** product recommendations (no catalogue), creating codes inside a shop (codes are uploaded or exported), redeeming from a till by API.
- **Cost:** none. **Rollback:** headers of SQL 200 to 204. **Spec:** `specs/2026-12-decision-engine.md`.

## D-076 · Decision engine: stricter after two independent checks (2026-12-23)

- **Verdict:** APPROVE. Adds to D-075; where they differ, this entry counts.
- **Why:** a data-science review and an independent tester, neither of whom wrote the code, found 10 and 13 faults. All 23 were handled.
- **Budgets:** D-075 said a budget is strict. Precisely: Marbee never *promises* more than the budget, and refuses a code entered in Marbee that no
  longer fits. A discount the brand's own shop already gave is recorded, even if it passes the budget.
- **"It works" needs stronger proof** (2.8 standard errors), because results are looked at many times. Without clear evidence the engine does nothing.
- **Goal "profit" needs a margin.** Older policies without one become "sales value", which is what they really counted.
- **A failed order amount is "unknown"**, never a reason for a job to stop for all workspaces.
- **Cost:** none. **Rollback:** as in D-075. **Evidence:** `specs/2026-12-decision-test-report.md`.

## D-077 · Loyalty and decision screens: the rich look is back (2026-12-23)

- **Verdict:** APPROVE. Changes only how the screens of D-075 look; the engine and the SQL stay the same.
- **Why:** the founder found the new screens too basic next to the old ones, and was right: plain tables had replaced the banner, cards and pictures.
- **What:** one dark banner with the four areas; offers as picture cards (a list is one click away); vouchers as tickets with their codes beside them; a
  tier ladder and member card; a live preview beside every form; the best next action and the results as large panels.
- **Kept:** brand indigo for the main action, text of 12px or more, and no number on a screen that does not come from the database.
- **Cost:** none. **Rollback:** revert the commit; no SQL or function is involved.

## D-078 · Loyalty settings open full screen (2026-12-23)

- **Verdict:** APPROVE (founder request). Replaces the right-hand panel of D-077 for offers, vouchers, policies and members. The cross is at the top right.
- **Also:** offers show a separate start date and end date, on cards, in the list and in the form.
- **Cost:** none. **Rollback:** revert the commit.

## D-079 · Vouchers in a store: codes, "mark as used" and the store app (2026-12-23)

- **Verdict:** APPROVE WITH CONDITIONS (founder request). Conditions: SQL 205 and the function `store-redeem` are installed, and store links are made from Marbee's public https address.
- **Add codes:** every voucher with personal codes takes codes that are typed, pasted, uploaded or made by Marbee. "I give these codes out myself" is for printed codes: they work at once and the decision engine leaves them alone.
- **Mark as used / Undo:** on each code. The order number is optional for a personal code and needed for a shared one.
- **Store app (`/store#key`):** staff enter the order number, scan or type the code, and optionally the amount. Works only for vouchers with "Allow use in store". A code is always needed: an order number alone does not say which voucher was used.
- **Security:** no sign-in, because counter staff have no accounts. The link holds a 244-bit key after the "#", so it is not sent in addresses or logs. Only its hash is stored, so it is shown once.
  A key can read the store's name and use vouchers, nothing else; the answer never holds customer details. 30 unknown codes in 15 minutes pause the link. It can be turned off or replaced at once.
  Accepted risk: whoever has the link can use codes they also hold. The rule "no secrets in URLs" is met in its purpose, not to the letter.
- **New packages:** `jsqr` (Apache-2.0, loaded only when an iPhone or other browser has no scanner of its own; QR codes only) and `qrcode-generator` (MIT). Codes and links are never sent to an outside picture service.
- **Cost:** none. **Rollback:** revert the commit; SQL steps are in the header of 205; delete the function. **Tests:** `208_store_redemption.test.mjs`, `207_independent.test.mjs`, `voucher-qr.test.ts`.

## D-080 · Store links can be shown again, stores can be edited, codes can be marked as given (2026-12-23)

- **Verdict:** APPROVE (founder request). Supersedes one point of D-079: "only its hash is stored, so it is shown once". Condition: SQL 206 is run after 205.
- **Why:** a store needed a new link each time someone wanted to see it, and each new link stopped the old one for the staff.
- **Edit store:** name, and on or off. The link stays the same. "Replace link" is only for a link that reached the wrong person.
- **Show link:** the key is also kept encrypted in Supabase Vault. Only people with `loyalty.publish` can read it, one store at a time, and it is written to the audit log. The table still holds only the hash, and the store app checks only that.
  Trade-off: somebody who takes over a publisher's account can now read a link instead of only replacing it. Accepted: that person could already make a new link.
- **Stores from before 206** need one new link, because only their hash exists.
- **Mark as given:** one code, or all codes in stock of a voucher. Before this, a code added without "I give these codes out myself" could never be used in a store.
- **Cost:** none (Vault is part of Supabase). **Rollback:** header of 206. **Tests:** `209_store_links.test.mjs`, `207_independent.test.mjs`.

## D-081 · Vouchers show how many uses are taken, and warn before too many codes go out (2026-12-23)

- **Verdict:** APPROVE (founder request). A store refused a good code because "Uses in total" was reached, and nothing in Marbee had said so.
- **What:** "3 of 3 uses taken" on each voucher with a limit, the reason and where to change it above the codes, and a warning in Add codes, Mark as given and Edit voucher.
  Both limits count: the voucher's own and its offer's, where uses promised to customers are taken too. The one reached first is shown.
- **A warning, not a block:** handing out more codes than uses ("first 100 customers") can be on purpose.
- **Cost:** none, no SQL. **Rollback:** revert the commit. **Tests:** `voucher-limits.test.ts`.

## D-082 · The decision engine failed on Supabase with "UPDATE requires a WHERE clause" (2026-12-23)

- **What happened:** "Try a customer" stopped with this message. Supabase loads the extension `safeupdate` for every call from the app and refuses an UPDATE or DELETE without WHERE, also on a temporary table inside a function. Two statements had none: one in `decision__run` (every decision), one in `voucher__issue` (vouchers with one shared code).
- **Why the tests missed it:** the test database (PGlite) does not have that extension. Earlier test results of the engine stand for its choices, not for this rule.
- **Fix:** `WHERE TRUE` in both; the result is the same. SQL 207 repairs a database that already has 201 and 202; the two scripts are corrected for new installs.
- **So it does not return:** `210_updates_have_where.test.mjs` reads every function of the database and fails on such a statement.
- **Cost:** none. **Rollback:** not needed; the change does not alter any result.

## D-083 · A journey starts in one of four ways: Audience Entry, Event Trigger, Form Lead, Chatbot Lead (2026-12-23)

- **Status:** Approved (founder request) · **Validation:** tested on this computer, not yet on dev
- **Problem:** one "Entry" step hid who enters behind a drop-down, and forms and chatbots could not start a journey.
- **Decision:** four separate items under "Start" in the steps list. A journey still has exactly one start; choosing another one changes it. "Wait" and "Wait until" are one step in the list. The canvas opens with everything on screen, at 95% when it fits.
- **How:** a form or chatbot is an event of its own (`marbee.form:<id>`, `marbee.chatbot:<id>`), so the engine of 181 is reused. SQL 183 writes it down when a live form is submitted or a chat with details ends. No function to deploy.
- **As people join an audience:** the audience is read every 15 minutes. Reading it continuously was rejected for cost.
- **Security:** script 14 lets the public key add rows to `form_submissions` with any customer id. Those rows never start a journey; only submissions accepted by `form-submit` do.
- **Limits:** only people known as customers can enter. Opening a form without submitting it starts nothing, because the person is not known yet.
- **Rollback:** top of `supabase/sql/183_journey_starts.sql`.

## D-084 · Every journey activity hands its details to the next ones, and has the same settings as in campaigns (2026-12-23)

- **Status:** Approved (founder request) · **Validation:** tested on this computer, not yet on dev
- **Problem:** the answer of a webhook was thrown away, the details of "Wait for event" were offered but never saved, nested event details were dropped, voucher codes were not offered, and an offer sent by a journey was never counted as shown or clicked. Webhook and Best offer had fewer settings than in campaigns; Email, SMS and WhatsApp had none.
- **Decision:** a step keeps its values under a name the user can change: single values (`{{webhook.coupon.code}}`) and the whole JSON object (`{{webhook}}`). The canvas offers only values of earlier steps and shows what each step passes on.
- **Limits:** 100 values, 5 levels, 10 items of a list and 4 KB per object for each step; 300 KB per visit; a webhook answer up to 64 KB, JSON only. What does not fit is left out.
- **Best offer:** the message after it carries the decision, so shown and clicked reach the decision engine. Offers nobody was told about are given back when the visit ends, unless a webhook was called in it.
- **Email, SMS, WhatsApp:** the campaign settings, as a draft. Marbee cannot send them yet, so publishing stays blocked.
- **Also for campaigns:** in a webhook body, an object outside quotes is sent as JSON. Before, it gave a broken body.
- **Cost:** none. **Rollback:** revert the commit, run 181 and 183 of the version before, paste its `journey-worker`.
- **Tests:** `181_journey_values.test.mjs`, `181_journey_offers.test.mjs`, `journey-worker.test.mjs`.

## D-085 · Journey canvas is edited like a campaign; push subscriber audiences can enter (2026-12-23)

- **Status:** Approved (founder request) · **Validation:** tested on this computer, not yet on dev
- **Canvas:** start and end are solid. Delete and Backspace remove the selected steps with their links, the start included. Shift/Ctrl-click, Ctrl+A, copy, cut and paste work. Dragging the dot of a linked step takes the link off: drop it on another step to move it, on empty canvas to remove it. Deleting a step no longer joins its neighbours, the same as in campaigns.
- **A/B test stays, Random split and Merge leave the steps list.** Each person follows their own path, but an A/B test decides which path that is, so two messages can be compared. Random split did almost the same. Merge did nothing: several links can end at any step. The engine still runs both in journeys that already use them.
- **Audiences on the Web Push Subscriber schema** can start a journey, be checked in a condition and end a visit. Only devices linked to a known customer count, because a journey follows a customer. Web push then goes only to the devices that matched when the person entered. Conditions can use subscriber fields (browser, operating system ...) next to profile fields.
- **Add to audience can create the fixed list itself:** a name is enough. The list starts empty and is made by the existing `audience_list_create` (SQL 146), which asks for the permission to edit customers.
- **Rejected:** anonymous devices in a journey. Waits, conditions, offers and history all belong to a customer; Broadcast reaches anonymous devices.
- **Cost:** none. **Rollback:** revert the commit and run 181 and 183 of the version before. **Tests:** `181_journey_push_audience.test.mjs`.

## D-086 · Web push journeys: anonymous subscribers travel too; every step shows its data (2026-12-23)

- **Asked by the founder.** Supersedes the "Rejected: anonymous devices in a journey" line of D-085.
- **Audience Entry asks who the journey is for.** *Known customers* (default, as before): one path per customer. *Web push subscribers*: one path per browser, known or anonymous, from an audience on the Web Push Subscriber schema. Only devices that can receive web push now enter. Event, form and chatbot starts stay for known customers.
- **How:** a visit has a `subscriber_id` and an optional `customer_id`. When the visitor becomes known, the visit gets the customer and goes on. Messages go to that one device; frequency caps count per customer if known, else per device.
- **For anonymous subscribers:** device conditions, waits, opens and clicks, AI, webhooks and tests work. Profile conditions go to No. Update profile, Add to / Remove from audience and Best offer are skipped with the reason. Events count only when the event carries the same browser id (ecid) as the subscriber.
- **A person's path shows what AI wrote** (or the category, or the offer) and the message text. Each step has a JSON view with Copy, and the whole visit can be copied as JSON. Values over 20,000 characters are not stored a second time. History is deleted with the visit's other details after 90 days, as before. The push token is never shown.
- **Cost:** none. **Rollback:** revert the commit and run 181 and 183 of the version before; first run the two `subscriber_id` rollback lines at the top of 181 (they delete the visits of anonymous subscribers). **Tests:** `181_journey_devices.test.mjs`.

## D-087 · Journey overview shows the live canvas; a Report page (2026-12-23)

- **Asked by the founder:** see on the journey how many people are at which place, and a detailed report.
- **Overview:** the published drawing, read only, with entered, here now, passed, left and failed at each step and the number of people on each link. A click on a step lists who is there. It refreshes every 15 seconds.
- **Report** (button between Pause or stop and Open canvas): people, day by day, live canvas, where people are and when they go on, every step with time spent, messages, clicks by hour, browsers, ways taken, AI and webhook calls, reasons, versions, CSV download.
- **How:** one read-only function, `journey_report` (SQL 184), for members who may read journeys. Counts cover everybody in the period. Times, ways and reasons use the newest 5,000 people, and the page says so.
- **Many people at once:** a journey is one drawing; each person has their own visit with their own step and time. Measured on a PC, not on Supabase: 200,000 people inside one journey, report 0.7 s, a quiet engine minute under 0.1 s. Known limits: about 27,000 people a minute through a condition and a push on one engine line, and at most 800 AI or webhook calls a minute. Raise both only after measuring on dev.
- **Cost:** none. **Rollback:** revert the commit; the function can stay or be dropped. **Tests:** `184_journey_report.test.mjs`.

## D-090 · AI steps write a text also when the person's name is unknown (2026-12-24)

- **Problem (seen on dev):** a prompt with only `{{first_name}}` skipped 10 of 11 people, because anonymous push subscribers have no name. They got the fallback text.
- **Now:** when all blank fields are personal details (name, city, country, language, age and so on), the AI is called and told the value is unknown: write without it, never print the placeholder, never make up a value.
- **Not changed:** when what the text is about is blank (a review, a ticket, a product, or `{{name}}`, which can be a product), the AI is still not called. Translate and Classify still need their input.
- **Applies to** AI Generate and AI Personalize in campaigns, pipelines and journeys. **Cost:** one AI call more for each such person; "Max rows" still caps it.
- **Rollback:** revert the commit and deploy `journey-worker` and `pipeline-run-worker` again. No SQL.

## D-088 · Journeys use the one eligibility check (2026-12-23) — APPROVED by the founder 2026-12-23
- **Problem:** journeys ignore the Suppression hub and suppression rules; campaigns only record matches and no screen says so; the frequency-cap rule counts one row per device, so one push to two devices counts twice. Spec: `specs/2026-12-23-journeys-eligibility.md` (extends D-056).
- **Selected:** fix the count (sql/151, edited in place); one check per batch inside the journey engine (sql/181); a visible Recording only / Blocking switch for campaigns and journeys; marketing or transactional per message step.
- **Rejected:** a check per person (about 90 times slower in the local measurement); a separate override of sql/181 (lost when 181 is re-run); blocking by default (would change live sends without warning).
- **Cost:** ₹0. **Priority:** P1.
- **Verdict (CTO):** APPROVE WITH CONDITIONS — recording stays the default; starts after the Journeys session's current work is merged; founder validates on dev.
- **Addition (2026-12-24):** a journey test run counts its own earlier messages towards suppression rules and the journey message limit, and moves its clock over waits. The simulated messages are written and always undone inside `journey_test` (sql/181 only).

## D-089 · Stop asks what happens to the people inside (2026-12-24)

- **Asked by the founder,** who clicked Stop and saw nothing happen. The question before stopping used the browser's own confirm box. A browser can block that box, and then the app took it as "Cancel" without a word. This is the likely cause, not a proven one. Journeys now ask inside the app: stop, publish, take a person out, delete a folder.
- **Stop offers two ways.** *Let them finish:* nobody new enters, people inside go through the remaining steps, status "Stopped, people finishing", then "Stopped". *Take everybody out now:* everybody leaves at the step where they are; waits, AI calls and messages not sent yet are cancelled. The first 2,000 people leave at once, the engine takes out the rest.
- **"Close to new people" left the menu:** "Let them finish" does the same and ends as Stopped. Journeys closed before keep working.
- **How:** `journey_set_state` knows `finish`; `journey_runtime.stopping` marks a journey that is ending (SQL 181). Same permission as before (`journeys.publish`).
- **Cost:** none. **Rollback:** revert the commit, run 181, 183 and 184 of the version before; the extra column can stay. **Tests:** `181_journey_stop.test.mjs`.

## D-091 · Public forms go only through the form function (2026-12-24)

- **Problem:** anybody could read whole form rows (settings included) and write responses straight into the table, past every rule. The rules lived in the visitor's browser only.
- **Now:** the page asks the function `form-submit` for the published form and sends the answers there. The same rule file runs in the browser (quick help) and on the server (the decision). Workspace and environment come from the stored form, never from the link or the body. Direct public access to forms and responses is closed (SQL 212, run last).
- **One response, then separate steps:** the response is always saved. Customer, lead, event, consent and notice each run on their own; a failed one is noted and tried again.
- **Cost:** none. **Rollback:** the old access is in SQL 212 as commented lines; put back the earlier function. Spec: `specs/2026-12-form-lead-studio.md`. **Tests:** `211_forms_leads`, `form-submit`, `form-cases`.

## D-092 · Captcha: works without an account; Turnstile recommended (2026-12-24)

- **Problem:** two captcha settings that did not know each other. The page never asked for or sent the check, so every form with it on refused everybody. On a pasted HTML form the page even said "thank you" first.
- **Selected:** a simple question or an invisible check, both made and checked by the server, no account needed. Cloudflare Turnstile (free) for a form that is attacked. hCaptcha and reCAPTCHA v3 stay possible. The secret key is stored encrypted and never returned to a browser.
- **Keys missing, wrong, or the service down:** the server switches to the invisible check and the form's settings say so. A visitor cannot ask for that switch.
- **Cost:** ₹0.

## D-093 · A form never overwrites a known customer (2026-12-24)

- **Why:** anybody can type somebody else's email. A form fills empty details of a known customer and offers differences on the lead; a team member decides. A tick in a form never brings back a person who unsubscribed.
- **Also:** one open lead per person; a second response is added to it.

## D-094 · Leads module, first version (2026-12-24)

- Fixed stages: New, Contacted, Qualified, Proposal, Won, Lost (with a reason). Owner, notes, history, a score with its reasons, list, board, CSV.
- Permissions: the ones for customers (`customers.read`, `customers.write`). Forms need `content.manage`.
- **Not now:** own stages, several pipelines, tasks per lead, email from the lead.

## D-095 · AI forms go through the AI gateway; the function form-ai is retired (2026-12-24)

- **Problem (founder, on dev):** "Create with AI" ended in "Edge Function returned a non-2xx status code". The function `form-ai` used a key of its own, ignored the key of the workspace, and answered anybody without a login, so a stranger could spend our AI credit.
- **Now:** the app asks `ai-gateway`: signed-in members, the key of the workspace or Marbee credits. The answer is checked before it becomes a form. Errors from Supabase itself are shown in words.
- **Founder:** delete `form-ai` in Supabase after the new app is live. `landing-ai` has the same weakness; do not deploy it before it is moved too.
- **Cost:** one AI call per form. **Rollback:** revert the commit. **Tests:** `form-ai-draft.test.mjs`.

## D-096 · Form links name only the form (2026-12-24)

- **Problem (founder):** the public link showed the workspace id and the environment. An id is not a key and access never rests on it, but visitors do not need it, and it lets anybody see which forms belong to the same customer.
- **Now:** `/forms/<form id>`. The server finds workspace and environment itself. Old links and codes on websites keep working. Landing pages use the id for newly chosen forms.
- **What really protects the data:** the database rules. Until `212` has run, the older rules still let visitors list published forms and add responses directly, so `212` must not be left out.
- **Cost:** none. No SQL, no function change. **Rollback:** revert the commit; short links already shared would then stop opening.

## D-097 · Forms: consent box, brand policy, subscriptions, audiences (2026-12-24)

- **Idea (founder):** a consent checkbox above the button of forms that ask for personal data, with the brand's name and a policy popup; ticking updates the customer's consent; choose or create subscriptions and audiences in the form's settings.
- **Verdict:** APPROVE WITH CONDITIONS. The conditions are built in:
  - Never ticked beforehand and never required. Only a free choice counts as consent (DPDP, GDPR).
  - A channel is switched on only for an address typed in this form that is the customer's own. Someone who opted out before stays opted out.
  - `global_consent` lets every channel through elsewhere in Marbee, so it is set only when email, SMS, WhatsApp and notifications were all agreed to and applied. A later opt-out from any channel switches it off.
  - Being on an audience is not permission to send.
- **How:** the server adds the box when the form is opened and checked (`_shared/form-rules.ts`), so existing forms get it without being edited. On by default when a form asks for email or phone; off if it has its own marketing question. Next to the box is one short line; the full statement and the names of the subscriptions are behind "Read more" (founder, 2026-12-24: the first text was too long). Both go to the consent ledger.
- **Brand and policy:** one record per workspace (`form_brand`, changed with `content.manage`). The starter policy text needs legal review.
- **Limits:** pasted HTML forms cannot get the box. Only fixed audiences can take people.
- **Also fixed:** the privacy link of a form never showed to visitors (the page read another name than the server sent).
- **Cost:** none. **Security:** row rules per workspace; inside functions closed to visitors and members. **Rollback:** run 210 (then 212) again and the `--ROLLBACK` lines of 213; put back the earlier `form-submit`.

## D-098 · Forms can be edited as HTML (2026-12-24)

- **Idea (founder):** edit an existing form in code too. **Verdict:** APPROVE.
- **How:** a switch Visual / HTML in the builder. HTML first only shows the code of the form (to look at or copy). "Edit the code" turns the form into an HTML form; the questions follow the code. "Visual" goes back and keeps questions, choices and rules, but not the author's own layout, styles and scripts.
- **Kept in code:** "shown when" rules (`data-show-if`), the consent box and privacy link (`{{consent_text}}` and similar, filled in by Marbee so that the saved proof matches what was shown), the human check, mapping by question key.
- **Not possible in code:** file upload (the author is asked first), pages one after another, progress bar and resume.
- **Security:** unchanged. The code runs in a closed frame without access to Marbee or the session; the server checks every answer.
- **Cost:** none, no new library, no SQL. **Rollback:** revert the commit; forms already in HTML mode keep working in the earlier version, without the consent box.

## D-099 · Forms: fixes after the acceptance test (2026-12-24)

- **From:** the CTO's acceptance test of D-091 to D-098. SQL 214 (210 to 213 are not edited), `form-submit`, the visitor page. Each fix has a check that failed before it: `supabase/tests/functions/form-acceptance.test.mjs`.
- **Trial workspaces:** their forms were closed to visitors (only `active` was let through). Now only a suspended workspace is closed, as everywhere else (`tenant_is_active`).
- **Consent proof:** the signed token of an opened form now holds a code of the permission text, channels, subscriptions and policy link that were shown. When the author changes these meanwhile and the visitor ticked a box, nothing is saved: the page shows the new text, keeps the other answers and asks again. Nothing ticked: the response is saved without a consent text.
- **Opt-out:** a yes to order messages no longer cancels a no to advertising.
- **Leads:** "Agreed to marketing" (and its points) only when at least one marketing channel was really switched on. If the customer could be saved only in a second try, the lead learns it then.
- **Uploads that are never sent:** per address 60 files an hour on a form and 200 MB a day on all forms; per form 1,000 files an hour and 1 GB a day. Above 512 MB each address gets at most 20 MB, so a few addresses cannot close a form for everybody. Sent files do not count.
- **Delete for good:** also deletes the "form submitted" events of these responses, so audiences built on them change. The dialog and the automatic deletion setting say so.
- **Speed of deleting:** measured with 200,000 pipeline runs and 200,000 events: about 310 ms per response without, 5 ms with the two new indexes.
- **Shared addresses:** five people behind one address could send in a minute with a human check, the sixth was refused. New default per address: 60 a minute with a human check, 20 without, and no hour or day limit unless the author sets one. An empty hour box always meant "no limit" and does again. In Settings, Protection the author chooses: usual limit, own numbers, or no limit (saved as 0). The form as a whole always takes at most 600 a minute. Typing mistakes and the first half of the check only count towards five times that. A number set by the author still wins.
- **Studio, after the UI review:** undo survives Save and Publish (the database returned the settings with keys in another order, which looked like somebody else's change). Leaving with unsaved edits asks first for every link of the app and for the browser's Back (`hooks/useLeaveGuard.ts`; the app has no data router, so React Router's own blocker cannot be used). Deleting a question names the questions whose rule would go, and offers Undo. Undo and Redo are visible on a phone. AI errors use plain words.
- **Names:** two forms of a workspace cannot have the same name, ignoring capitals. A name suggested by a template or the AI gets a number instead. Checked in the app, not by a database rule: it prevents mix-ups and is not a security limit. Older twins show the end of their address in the list. Tests: `supabase/tests/functions/form-studio.test.mjs`.
- **Not changed, needs a decision:** see TD-46 (global consent) and TD-47 (suppression list).
- **Cost:** none. **Rollback:** run 210, 211, 213 (then 212) again and the `--ROLLBACK` lines of 214; put back the earlier `form-submit`.

## D-100 · Template Studio: same layout, honest behaviour, safe content (2026-12-24)

- **Asked by the founder:** keep the studio's layout, flow and features exactly as they are; make text, fonts and colours match Marbee; test every feature and fix what is broken. Inventory with before and now: `specs/2026-12-template-studio.md`.
- **Saving is real.** One save path for all studios: automatic for drafts, by hand for published templates. A failed save is shown and tried again; leaving with unsaved edits asks first. If a colleague saved in between, the second person chooses which version to keep (compared on the last-changed time, no new column).
- **One font everywhere.** Inter came from Google Fonts; when Google was slow or blocked, every page (not only Templates) was drawn in the Windows system font. This was reproduced by blocking Google. Inter is now served by the app (`apps/web/public/fonts`, OFL licence, 48 KB for Latin text), which also means visitors' addresses no longer go to Google for it. Templates use the page width, weights and buttons of Journeys.
- **Nothing is faked.** Web Push tests go through the workspace's own channel. Email, SMS, WhatsApp and RCS say that sending is not connected. Provider approval is a record the marketer keeps, not an application. Made-up sender names, numbers and test sends are gone.
- **The email is what the canvas shows.** Settings that only changed the canvas now reach the email. Saved templates keep their content; opening one does not change it.
- **Safe content.** Scripts, event code and unsafe links are removed when an email is saved and again when it is shown. Whole emails are previewed in a frame that cannot reach Marbee.
- **Who may edit.** Script 230 limits creating, changing and deleting templates to roles with "Manage content"; the screens follow the same rule. Everybody can still read and use templates.
- **Rejected:** folders for templates (never existed; outside the fixed limit); locking a template while somebody has it open (locks get stuck).
- **Cost:** none. **Rollback:** revert the merge; script 230 has its own rollback lines. No data changes. **Priority:** P0.
- **Tests:** `template-studio.test.ts`, `email-renderer.test.ts`, `230_template_edit_permission.test.mjs`, `specs/2026-12-template-test-report.md`.

## D-101 · Templates choose their sending account and suppression rules (2026-12-24)

- **Asked by the founder** (screenshots of the Email Studio settings): a dropdown with the configured sending accounts that fills in the sender; and per template, which suppression rules to apply, the same in every studio.
- **Verdict: APPROVE.** Both use what exists: accounts from Settings > Channels, rules from Subscriptions > Suppression rules (D-056). No second rule system.
- **A template can only be stricter.** A ticked rule leaves people out also when it is off for the workspace or the workspace is on "Recording only", because somebody chose it on purpose for this message. A template cannot let anybody through whom another rule stops. "Once per person" and the exclusion list are always on.
- **Enforced on the server** by `sql/231`: campaigns (when the delivery is prepared) and Web Push broadcasts (in both the count and the send). It adds one line to three installed functions instead of copying them, and stops if they are not as expected. The current template counts, so ticking a rule also works for the next run of an existing campaign. No function deploy.
- **Honest limits.** Email, SMS, WhatsApp and RCS choices are saved and shown as "not switched on yet". Without `sql/231` the app says so and a broadcast with such a template cannot be sent. Journeys write their push in the journey itself and use no templates.
- **Header and sender, asked by the founder the same day:** the channel studios show the status as a progress bar (finished steps green with a tick) and have the Email Studio's status menu beside "Save & publish". The account in use has a green tick; it says "Live" for Web Push and "Configured" for channels that cannot send yet. Sender details are read-only; a switch, with a warning first, allows editing until the template is closed. The lock prevents mistakes, it is not a permission.
- **Keys stay out:** the dropdown reads name and sender only, never the credentials column.
- **Cost:** none. **Rollback:** the two function lines at the top of `sql/231`. **Priority:** P1. **Tests:** `231_template_suppression_rules.test.mjs`, `template-sending.test.ts`.

## D-102 · Approving a template needs a note (2026-12-24)

- **Asked by the founder:** a mandatory note when a template is approved, showing who approved it.
- **Verdict: APPROVE.** The studios ask for 3 to 500 characters. With `sql/232` the server refuses an approval without a note and writes who and when itself, so neither can be made up or changed later. Copies start without an approval.
- **Changing the content cancels the approval** (founder's decision, same day). An approved template whose content changes goes back to "In review" without its note, in the app and in `sql/232`. Renaming it or changing its settings (account, suppression rules) does not. A published template stays published, because campaigns use it, but loses the old note.
- **Not included (P2):** requiring approval before publishing, a second person as approver, and a history of all approvals (the audit log has each status change).
- **Order:** new app first, then `sql/232`; the older app has no box for the note. **Rollback:** two lines at the top of `sql/232`. **Cost:** none. **Priority:** P1.

## D-103 · Global consent follows the channels; captcha inside HTML forms (2026-12-24)

- **Global consent (approved by the founder):** when any channel of a customer goes from yes to no, `global_consent` goes off in the same step (trigger on `customers`, SQL 215). Before, an import, pipeline or the API could withdraw a channel and real-time messages could still use it. The other channels keep their own consent; nothing is ever switched on; existing rows are not changed, because the table does not show whether a missing consent was withdrawn or never given. Pipelines that send only to customers with global consent reach such a customer no longer. Closes TD-46; TD-47 (suppression list) stays open. Test: `supabase/tests/sql/215_global_consent.test.mjs`.
- **Captcha in HTML forms (reported by the founder):** it stood below the form with a second button, because the form's own code runs in a closed frame. The form now keeps a gap above its send button, and the page draws the captcha and messages there. The code of the form still cannot read or skip the check. An author can choose the place with `<div data-marbee-captcha></div>`. The builder shows it too.
- **Cost:** none. **Rollback:** the ROLLBACK line of 215; revert the commit.

## D-104 · Templates: only Marbee's unsubscribe link, only the workspace's own details (2026-12-24)

- **Why:** the acceptance review found that the ready-made "Basic" email carried another company's unsubscribe link, name and address, and could be published. A reader who clicked it would not have been taken off our customer's list.
- **Verdict: APPROVE (P0).** A marketing email can be published only with `{{unsubscribe_url}}`, and with no other unsubscribe link in the HTML or AMP version. Receipts and password emails can be marked "Service message" in Settings and then need no link; a foreign link is refused there too. The mark is part of the content, so changing it cancels an approval.
- **Ready-made content is neutral.** Every ready-made email, block and module was cleaned of foreign links, companies, people, addresses and picture hosts. The workspace's own name is filled in. Marbee does not store a workspace's postal address, so the author types it. Sample pictures and sample details stop publishing until they are replaced.
- **Reasons stay.** Why publishing was refused stays on screen until it is fixed or closed. Unsaved edits to a published template survive a reload (kept in the browser tab, for the same person only); "Leave without saving?" also offers "Save and leave".
- **Honest limits.** The publish check runs in the app, not on the server. Email sending does not exist yet; its server must check again and fill in the link (TD-52). Emails saved earlier are not changed: `sql/tools/check_template_unsubscribe_links.sql` (read-only) lists them, and they are refused at their next publish.
- **Not built, listed for later (P2):** undo in the channel studios, a visible Redo button in the Email Studio, version history. Draft straight to Published without an approval note stays allowed until the founder decides.
- **Shared component:** `ConfirmDialog` has an optional third button; other uses are unchanged.
- **Cost:** none. **SQL to run:** none. **Rollback:** revert the merge; no data changes. **Tests:** `template-acceptance.test.ts`, `check_template_unsubscribe_links.test.mjs`.

## D-105 · Customer list: creation date, sorting, and which form a customer came from (2026-12-24)

- **Asked by the founder. Verdict: APPROVE (P1).** The list gets a Creation Date column. Identity, contact, location, loyalty points, creation date and source can be sorted over all customers, not only the page shown.
- **Source:** a form now writes `form:<form name>`, like `chatbot:<name>` already does (SQL 216, function `form__customer`). It is the name at that moment; renaming the form does not change it. Earlier customers get the name of the first form they answered.
- **Watch out:** an audience rule "source is form" must become "source starts with form".
- **Not included:** sorting by Events, Journeys and Last Seen. These are counted for the visible page only; sorting on them would order one page and look like the whole list.
- **Cost:** none. **Rollback:** the ROLLBACK lines of 216; revert the commit. **Tests:** `216_customer_source_form.test.mjs`, `customer-list.test.ts`.

## D-106 · Unsubscribe page, preference centre, Check Links and easy pictures (2026-12-24)

- **Asked by the founder. Verdict: APPROVE (P0 for unsubscribe, P1 for the rest).** It is phase 3 of D-056.
- **Two default pages** under Landing Pages → Marbee Default Pages: "Unsubscribe page" and "Preference centre". Always live, with texts, logo and colour per workspace. For each subscription the author chooses Everyone, Only some customers (profile conditions, the same builder as the suppression rules) or Nobody. A person who already has a subscription always sees it, so they can stop it.
- **The link knows the customer.** It is signed with a key per workspace that only the server can read, and holds ids, never a name or address. A changed link does not open. Opening changes nothing, because mail scanners open links; the person has to confirm. The page shows a covered address (a***@shop.com). Typing the address again is an option, off by default: Gmail and Yahoo ask for an unsubscribe in one click.
- **What unsubscribing does:** marketing on that channel stops at once, for all senders (consent off, a line on the exclusion list so an import cannot bring the person back, a line in the consent ledger). Receipts and account messages continue. One-day undo. "Who used it" lists who opened, who confirmed, the reason and the message it came from.
- **Old links:** unsubscribing works for ever. The profile shows for 90 days and only while the email address is the same.
- **Email Studio:** Replace picture for every block (upload, Assets, web address; type, size, use-until date), a large HTML editor for every block, and a Check Links tab. Unsubscribe links are never opened by the check.
- **Honest limits.** Email sending does not exist yet, so nobody receives these links by email; the sender must call `preferenceLinks()` (TD-52). "Get a link" makes a working link for one customer today. A forwarded email lets the reader unsubscribe the first person, like everywhere; "type your address" closes that.
- **Security:** key and events tables are closed to the browser; internal functions run only as the server; analytics is off on both pages; no referrer, no search engines. The link checker is for signed-in members and refuses internal addresses.
- **Cost:** none. **SQL to run:** 233. **Functions to deploy:** `preference-centre` (Verify JWT off), `link-check` (Verify JWT on). **Rollback:** the ROLLBACK lines of 233; revert the merge. **Tests:** `preference-centre.test.mjs`, `email-links.test.ts`.
- **Live test (2026-12-25), with a made-up customer:** links, consent, subscriptions, name change, history, upload and the link checker work. Fixed: a customer who never agreed was told "You are unsubscribed" (now "You are not subscribed", and a test link always shows the real page); email plus a newsletter in one save wrote the consent twice; each click asked for the signing key twice; the description of a hero, product or column picture was lost. Needs 233 run again, `preference-centre` deployed again and the web app updated.
