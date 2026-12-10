# Spec · Real-Time Messaging (RTM) event engine

- **Date:** 2026-12-10 · **Author:** AI CTO · **Decision:** D-045 (Proposed) · **Priority:** P1
- **Founder brief (verbatim):** [`2026-12-rtm-engine-founder-brief.md`](2026-12-rtm-engine-founder-brief.md)
- **API contract:** [`2026-12-rtm-engine-openapi.yaml`](2026-12-rtm-engine-openapi.yaml)
- **Status:** Approved by the founder 2026-12-10 (A–D as recommended). In build on `claude/rtm-engine`.

Labels used: *verified* (read in the code on `main` @ ee6c936), *assumption*, *recommendation*, *estimate*.

---

## 0. Summary for the founder (one screen)

**What you get.** Any system you connect (an airline website, a booking backend, Shopify) calls one Marbee
URL with an event such as `FLIGHT_BOOKING_CONFIRMED`. Marbee checks the key, checks the event, finds every
template linked to that event, fills in the customer's details, checks consent, and sends it. You see every
event and its full journey on a dashboard: received → validated → mapped → personalised → queued → sent →
delivered, or exactly why it failed.

**What changes from today.** Marbee already has an RTM module, but it is half real and half demo (§2).
I recommend we build the engine as a new, clean set of tables and two server functions, reuse the
Web Push sending pipeline that already works in production, and replace the RTM screens with ones that only
show real data.

**Phase 1 (≈ 9–11 working days, estimate)** works end to end on **Web Push**, the only channel that really
sends today. Email, SMS, WhatsApp and RCS plug in later as their providers land, without touching the engine.

**Cost.** ₹0 extra up to about 1 million events a month on Supabase Pro (already in the budget).
About ₹2–4k a month extra at 10 million events a month (estimate, §7).

**Verdict:** APPROVE WITH CONDITIONS (§12). I need your OK on 4 decisions listed in §12.

---

## 1. PROBLEM

Brands need **transactional, event-triggered messages** (booking confirmed, payment failed, cart abandoned)
sent within seconds, without anyone running a campaign. This is a core buying reason for the ICP (travel,
e-commerce, fintech) and is how Marbee becomes "the communication engine" rather than "a campaign tool".

Today's RTM cannot be sold: the screens show invented numbers, API keys made in the browser do not work,
there is no real queue, one event can trigger only one message, and templates cannot be versioned or approved.

## 2. What exists today (audit, *verified*)

| Area | What is there | Verdict |
|---|---|---|
| **SQL** `51_realtime_messages.sql` | `rtm_definitions` (event + payload schema + filters + guardrails + **one** default channel), `rtm_templates` (one per definition × channel × locale), `rtm_messages` (one row per call, `state_history` JSONB), `rtm_idempotency` (24 h), `rtm_usage_daily`, console RPCs with `require_permission`, demo seed `order_shipped`. RLS is SELECT-only for members; writes via RPCs. | Solid base, but the model is "one definition = one event = one message". Templates belong to a definition, so they cannot be shared or mapped 1:N. No versioning or approval. Not partitioned. `rtm_usage_summary` has a type bug (fixed by open PR #14, sql/100). |
| **`rtm-ingest`** function | Bearer API key via `verify_api_key` (bcrypt) **or** user JWT + `x-tenant-id`. Validates `{event, to, data}`, idempotency by header, inserts `rtm_messages`, processes with `EdgeRuntime.waitUntil`. | Tenant comes from the key (good). But: `x-environment` header overrides the key's environment (**SEC-16**, open). bcrypt on every request (~50–100 ms CPU, *estimate*) caps throughput. No rate limit. If the isolate dies after the 202, the message is stuck in `accepted` forever — **no durable queue, no retry, no DLQ**. |
| **`_shared/rtm-process.ts`** | match → resolve customer → filters → template → exclusions / consent / dedupe / per-recipient rate / spend cap → render → **sync call to `channel-send`** → write trace. Non-web-push channels are logged as `channel_unsupported`. | Good guardrail logic worth porting. But it sends through `channel-send` directly, **bypassing the production Web Push outbox** (D-023 says all sends must use `enqueue_web_push*`): no retries, no token pruning, no daily cap, no click tracking. Missing variables default to "fallback" (sends incomplete content). |
| **`_shared/rtm.ts`** | Payload validator, sandboxed `{{…}}` renderer (paths, `| "fallback"`, helpers date/currency/number/upper/lower/truncate), filters, `scrubPii`. | Port and extend: no conditionals, no strict mode, no HTML/URL escaping. |
| **`rtm-worker`** | Replay endpoint (service role or active member). | Becomes the real queue worker. |
| **Web UI** `/real-time/*` (10 components, ~6.6k lines; `lib/rtm.ts` 1.1k lines) | Overview, Templates, Events, Deliveries, Triggers, Settings. | **Not trustworthy.** Overview **invents** funnel numbers (`accepted * 0.96`, `* 0.91`, `delivered * 0.42`). Templates screen **generates "API keys" in the browser with `Math.random` and stores them in localStorage** — they never work against the server. `dispatchRealTimeEvent` **simulates** an event pipeline in the browser with fake timings. Folders in localStorage. Replace, don't patch. |
| **API keys** `46_api_hub.sql`, `85_…` | `api_keys` (bcrypt hash, prefix, scopes `events:write` …, environment), `verify_api_key` (service role only). | Reuse the key **management** screen idea; RTM needs keys bound to a **source system** and a fast hash (§5.3). |
| **Web Push** (D-022/23/24/26) | `enqueue_web_push_internal` → `web_push_outbox` (idempotent per key × device) → `push_worker_kick` (pg_net) + pg_cron → `push-worker` → FCM; retries 30 s → 32 min × 5, token pruning, daily cap, exclusions, click tracking in `engagement_log`. Measured 39.6k pushes/min. | **Production. Frozen.** RTM must call it, not reimplement it. |
| **Email (SES)** | Domain onboarding only (sql/81, `email-domains`). No send worker. | Not available → Phase 3. |
| **SMS / WhatsApp / RCS** | `channel-send` has generic provider code paths; no production provider, no credential vault (TD-28), no delivery callbacks. *Verified as "not production"*; exact provider status to be confirmed with you. | Not available → Phase 3+. |
| **Queues** v2 layer (`v2/56` pgmq, `v2/53` partitioning) | Written, **not applied**; the DBA audit (DBA-05/06/07/17) says it must not be applied as written. | Don't depend on it. |
| **Consent** | `customers.consent_email/sms/web_push/whatsapp/global_consent` (sql/20), `exclusions` (source regulatory / unsubscribe / manual, per channel, date range). | Reuse. |
| **Identity** | `customer_identities.external_id` exists, no index. | Reuse for the brand's own customer id (`CUST_98765`). |

## 3. Brief → plan map

| Brief section | Status | Plan |
|---|---|---|
| §2 Ingestion API | **Extend** | New `rtm-events` function; envelope exactly as the brief; source-bound keys; rate limits; durable queue. Old `rtm-ingest` kept as a thin compatibility adapter, then retired (Phase 2). |
| §3 Event registry | **Build** (from `rtm_definitions`) | `rtm_event_types`: all brief fields; JSON-schema-lite with required/optional, types, PII flag; allowed sources; supported channels. |
| §4 Event → template mapping | **Build** | `rtm_event_mappings` (1 event → N templates, priority, optional condition, active flag). This is the heart of the engine. |
| §5 Delivery templates | **Build** | `rtm_delivery_templates` + immutable `rtm_template_versions` with approval (draft → pending → approved). Variables auto-extracted; required vs optional. |
| §6 Personalisation | **Extend** | New pure-TS engine: nested paths, defaults, filters/formatting, `{{#if}}…{{else}}…{{/if}}`, strict missing-variable rule, escaping per channel, optional profile enrichment. Same file powers the UI preview. |
| §7 Channel delivery | **Build** (interface) / **Exists** (Web Push) | `ChannelAdapter` interface; Phase 1 ships `webPushAdapter` over the frozen outbox. Other adapters later. |
| §8 Queue & processing | **Build** | Postgres table queue (`SKIP LOCKED` + lease), immediate kick + 10-second sweeper, exponential backoff, dead-letter, idempotency on (tenant, source, eventId). |
| §9 Dashboard | **Replace** | Real numbers only, from hourly rollups + live tables. |
| §10 Error handling | **Build** | One error catalogue (§5.8) with code, message, retryable flag; stored per event and per dispatch. |
| §11 Security & governance | **Extend** | Source keys (hashed), env bound to key (closes SEC-16), sanitisation, rate limits, RBAC on every RPC, audit log, PII masking, consent. OAuth 2.0 client-credentials → **Defer** (Phase 4; the key model is built to add it). |
| §12 UI (8 nav items) | **Replace** | All 8 in Phase 1 except Channel Configuration, which in Phase 1 is a read-only status page linking to the existing Web Push settings. |
| §13–14 Modular, DB-driven, end-to-end | **Build** | Nothing hard-coded; demo data is seed rows, not code. |
| §15 Tests & docs | **Build** | §11 acceptance criteria. |
| App Push (native) | **Defer** | Wave 3 (D-023 out-of-scope). |
| Multi-template "configurable rules" | **Phase 1: basic** | Each mapping can have one condition (same rule format as the D-039 filter engine) and a priority; "send only the first matching" mode in Phase 2. |

## 4. RECOMMENDATION & WHY

**Recommendation.** Build the engine as a **module inside the existing Supabase monolith**: 2 edge functions
(`rtm-events` ingest API, `rtm-worker` processor), 1 SQL script range (130–13x), a new pure-TS core
(`_shared/rtm-engine/*`) shared with the UI preview, and a rebuilt `/real-time` console.
Send through the **existing Web Push outbox**. Keep the old tables untouched (read-only) so nothing breaks.

**Why.**
1. **Charter:** server is the runtime; no microservices or new databases without measured need (non-negotiables 2–3).
2. **Reuse what works:** Web Push already has retries, idempotency, pruning, caps and click tracking at 39.6k/min. A second send path would be duplicate code and a second set of bugs.
3. **Table queue, not pgmq:** pgmq is not enabled anywhere and the v2 layer that adds it is blocked by the DBA audit. A Postgres table with `FOR UPDATE SKIP LOCKED` is the same proven pattern as `web_push_outbox` (measured), and the event row *is* the queue record, so there is no second copy of state to keep in sync. pgmq can replace it later behind the same functions if a load test shows the need.
4. **New tables instead of reshaping `rtm_definitions`:** the brief's model (independent templates, 1:N mappings, versions, approvals, sources) does not fit "template belongs to a definition". Changing it in place would break the deployed `rtm-ingest`. New tables + a compatibility adapter is safer and reversible. This supersedes the data model of sql/51 (recorded in D-045, per charter rule "never silently reverse").

## 5. TECHNICAL ARCHITECTURE

### 5.1 Flow

```
External system
   │  POST /functions/v1/rtm-events/v1/events/trigger   (X-Api-Key: mrb_live_…)
   ▼
rtm-events (edge fn, verify_jwt OFF, auth in code)
   1. key → (tenant, environment, source)  [SHA-256 lookup, 60 s isolate cache]
   2. size ≤ 64 KB, JSON, envelope types, sanitise
   3. ONE RPC rtm_ingest_event(...):  rate-limit · idempotency · registry check · insert rtm_events(RECEIVED/VALIDATED or REJECTED)
   4. 202 {success, eventId, referenceId, status:"ACCEPTED"}   (200 DUPLICATE · 4xx REJECTED · 429)
   5. waitUntil → process this event now (fast path)
   ▼
rtm-worker (same code, also called by pg_cron every 10 s for anything not finished)
   claim (lease 60 s, SKIP LOCKED)
   → MAPPED: active mappings → active + approved template version
   → resolve recipient (Marbee id | external_id | email/mobile) + optional profile enrichment
   → per mapping: eligibility (consent, exclusions, channel reachable, per-recipient rate)
                  personalise (strict) → PERSONALIZED
                  adapter.send() → QUEUED            (Web Push: enqueue_web_push_internal, key rtm:<dispatch>)
   → engine error? retry with backoff 30 s·2^n (max 5) → DEAD_LETTER
   ▼
push-worker (frozen) → FCM → web_push_outbox.status
   ▼
rtm_sync_deliveries() (pg_cron, every 10 s): outbox status → dispatch SENT / DELIVERED / FAILED (+ provider response)
   ▼
rtm_stats_hourly rollup → dashboard
```

### 5.2 Components (one folder each, so each can change alone)

| Component | Where | Notes |
|---|---|---|
| API gateway + ingestion | `functions/rtm-events/index.ts` | Thin: auth, shape, one RPC. No customer data read. |
| Registry, mappings, templates | SQL 130–131 + console RPCs | All writes through permission-checked RPCs. |
| Validation | `_shared/rtm-engine/validate.ts` | Same rules run in the console "Test event". |
| Personalisation | `_shared/rtm-engine/personalize.ts` | Pure TS, no I/O, no Deno APIs → imported by Node tests and the web preview (Vite alias). |
| Mapping resolution | `_shared/rtm-engine/mapping.ts` | Pure: (event, mappings, templates) → plan. |
| Processor | `_shared/rtm-engine/process.ts` | Orchestrates; the only part that touches the DB. |
| Channel adapters | `_shared/rtm-engine/adapters/{index,web-push}.ts` | Registry `channel → adapter`. Adding SMS = one new file + provider config, no engine change. |
| Delivery tracking | SQL `rtm_sync_deliveries()` (Web Push); `rtm-callbacks` function for providers with webhooks (Phase 3) | |
| Reporting | `rtm_stats_hourly` + RPCs | |

**Channel adapter interface** (*recommendation*):

```ts
interface ChannelAdapter {
  channel: 'web_push' | 'email' | 'sms' | 'whatsapp' | 'rcs' | 'app_push';
  /** Can this recipient be reached on this channel at all? (has a device / email / phone) */
  reachability(ctx: AdapterContext, r: Recipient): Promise<{ ok: true } | { ok: false; code: ErrorCode }>;
  /** Channel-specific checks on rendered content (length, required fields, URL safety). */
  validate(content: RenderedContent): ErrorCode | null;
  /** Hand to the provider or its outbox. Must be idempotent on dispatchKey. */
  send(ctx: AdapterContext, d: { dispatchKey: string; recipient: Recipient; content: RenderedContent; sender: SenderConfig }):
    Promise<{ status: 'QUEUED' | 'SENT'; providerRef?: string; providerResponse?: unknown }
           | { status: 'FAILED'; code: ErrorCode; retryable: boolean; providerResponse?: unknown }>;
}
```

### 5.3 Authentication and source systems

- `rtm_sources`: a connected system (e.g. `INDIGO_WEBSITE`), per tenant + environment, status, allowed events
  (optional), rate limit per second and per day, optional IP allowlist (built — see 5.3.1).
- `rtm_source_keys`: `mrb_live_` / `mrb_test_` + 40 random chars (≥ 238 bits). Stored as **SHA-256 hash + 12-char
  prefix**, never plaintext. Shown once at creation. Rotation = create new, revoke old (both valid during overlap).
  *Why SHA-256, not bcrypt:* for long random keys a fast hash is industry practice (GitHub, Stripe); bcrypt only
  helps for guessable passwords and would cost ~50–100 ms of CPU per event (*estimate*).
- Tenant, environment and source come **only from the key**. If the body's `source` differs from the key's
  source → `403 SOURCE_MISMATCH`. Header `x-environment` is ignored (closes SEC-16 for the new path).
- Console "Test event" button calls the same function with the member's JWT; the function checks membership +
  `journeys.publish` and marks the event `is_test = true`.
- OAuth 2.0 client credentials: Phase 4 (`rtm_sources` gets a client id; the token maps to the same source).

### 5.3.1 Source IP allowlist (D-045 addendum, sql/135 — built 2026-12-10)

Requested by the founder: "allow only selected IP calls … inside creating source". **Defence in depth, never a
replacement for the key** — the API key is always required.

- **Where:** Settings → Connect your systems → a source → *Allowed IPs / ranges*. Empty list = **not restricted**
  (the source card and editor show an amber "Not restricted" warning). With entries, every other IP is refused.
- **Storage:** `rtm_source_ip_rules (tenant_id, source_id, cidr CIDR, label)`; Postgres `cidr`/`inet` types, IPv4 +
  IPv6. RLS: members read their workspace's rules; no write grant — only `rtm_source_ip_rules_save`, which needs
  **Manage API keys** (workspace admins), replaces the list atomically and writes an audit row with `before`/`after`.
- **Validation (server):** malformed entries refused; plain IP → /32 or /128; host bits cleared (`10.1.2.3/24` →
  `10.1.2.0/24`); duplicates dropped; `0.0.0.0/0` and `::/0` refused; IPv4-mapped IPv6 ranges must be entered as IPv4;
  ≤ 50 entries; label ≤ 80 chars. **Needs explicit confirmation** (`p_confirm`) when a range is wider than /16 (IPv4)
  or /32 (IPv6), or when the new list would block an IP the source sent events from in the last 24 h (lockout guard).
- **Order of checks in `rtm-events`:** key format → key known (`rtm_source_gate`, cached) → **caller IP allowed** →
  read + parse body → validate → `rtm_ingest_event_ip`, which **re-checks the IP uncached in SQL** (`inet <<= cidr`)
  before accepting. Unknown keys get 401 before any IP logic, so nobody can probe allowlists without a key.
  The `GET /v1/events/{id}` status route has the same gate.
- **Rejection:** `403 IP_NOT_ALLOWED`, generic message; never echoes the list or the IP seen.
- **Caching:** the function caches each key's source + ranges for **45 s** (unknown keys never cached). The UI says
  "changes apply within a minute". Removing an IP is effective at once (the SQL check has no cache).
- **Matching:** `_shared/rtm-engine/ip.ts` (BigInt CIDR math, RFC 5952 formatting; IPv4-mapped `::ffff:a.b.c.d` is
  treated as IPv4) in the function and console; `inet <<= cidr` in SQL with the same mapped-address rule.
- **The real client IP — verify, don't assume.** The function sits behind Supabase's proxy. The left-most
  `X-Forwarded-For` value is **written by the caller** and is never used. The trusted source is chosen per platform
  with the function secret `RTM_TRUSTED_IP_HEADER` = `x-real-ip` | `cf-connecting-ip` | `xff-rightmost` |
  `xff-rightmost-2`, **after** a dev check: set `RTM_IP_DEBUG=1`, send one request with a forged
  `X-Forwarded-For: 1.2.3.4`, read the single `rtm ip debug` log line, pick the header that shows the real egress IP
  and not 1.2.3.4, record the result here, then remove `RTM_IP_DEBUG`. **Until set, no IP is trusted: sources with an
  allowlist fail closed (403); sources without one are unaffected.** A private, loopback, CGNAT or link-local result is never trusted either (it would be an internal proxy hop shared by every caller). *Result of the dev check (2026-12-10, Supabase hosted, founder):* the forged `1.2.3.4` did not appear anywhere: the platform rewrote `X-Forwarded-For` to `<client>, <client>, <AWS proxy hop>`, so its right-most value is a shared proxy and `xff-rightmost` would be wrong. `cf-connecting-ip` held the real egress IP, and `x-real-ip` was empty. **Setting: `RTM_TRUSTED_IP_HEADER=cf-connecting-ip`.** Re-check if Supabase changes its edge.
- **Logging & privacy:** each accepted event stores `rtm_events.client_ip` (personal data): full addresses are shown
  only to *Manage API keys* holders (to add them), masked (`203.0.113.x`, `2001:db8:85a3:x`) to everyone else, and
  cleared after 30 days (`rtm_ip_housekeeping`, daily cron). Rejections are **aggregated** in
  `rtm_ip_rejections (source, hour, ip, reason, count)` — at most 20 distinct IPs per source-hour, the rest counted as
  `*` — and the function batches its writes (≤ 1 per source per 5 s) and logs at most one line per source per minute,
  so a flood cannot fill the database or the logs. Kept 90 days.
- **Console:** source editor shows the IPs the source called from in the last 24 h with **Add this IP**, the lockout
  warning, and refused calls; source cards show *IP restricted* / *Not restricted* and refused calls (24 h); the
  Overview shows a "Calls refused by IP allowlist" card when there are any.
- **Deferred — HMAC request signing** (P2): for callers without fixed egress IPs (serverless), sign
  `timestamp + "." + body` with a per-source secret (`X-Marbee-Signature: t=…,v1=…`), 5-minute replay window,
  constant-time compare, secret shown once like keys. Not built; recommend when the first serverless customer asks.
- **Tests:** `supabase/tests/functions/rtm-ip.test.mjs` (CIDR v4/v6/mapped, malformed input, empty list, spoofed XFF,
  gate cache + aggregation), `130_rtm_engine.test.mjs` §13 (RLS/tenant isolation, permissions, validation, audit,
  fail-closed, stale-cache, aggregation cap, masking), `130_rtm_integration.test.mjs` (spoofed XFF ignored, allowed
  passes end to end, denied → 403 and nothing stored).

### 5.4 Queue, retries, idempotency, DLQ

- **Idempotency:** `rtm_idempotency_keys (tenant_id, source_id, event_key) PRIMARY KEY` where `event_key` = the
  caller's `eventId`, or a Marbee-generated id if missing (then no dedup is possible — documented). Kept 7 days
  (*recommendation*; configurable). Separate table because a unique index on a partitioned table must include
  the partition key. Same `eventId` again → `200 DUPLICATE` with the original `referenceId`; **never** sends twice.
- **Second guard:** each dispatch's send key is `rtm:<dispatch_id>` and dispatches are unique on
  `(event_id, mapping_id)`, so a worker crash between steps can't send twice (outbox is idempotent per key × device).
- **Claim:** `rtm_claim_events(limit)` → `UPDATE … WHERE id IN (SELECT … FOR UPDATE SKIP LOCKED) SET lease_until = now()+60s, attempts+1`.
- **Retry:** only for retryable errors (DB timeout, provider 5xx, adapter unavailable). Delay `30 s × 2^(attempt-1)`
  + jitter, max 5 attempts (30 s, 1 m, 2 m, 4 m, 8 m), then `DEAD_LETTER`. Configurable per tenant later.
- **DLQ:** status `DEAD_LETTER` on the event/dispatch + "Failed events" screen with **Retry** (single and bulk)
  for members with `journeys.publish`. Retry resets attempts and keeps the full history.
- **Latency:** fast path processes in the same isolate right after the 202; the 10-second cron sweeper picks up
  anything the fast path missed (isolate killed, error). pg_cron supports sub-minute schedules on Supabase
  (*assumption — verify on dev*; fallback: 1-minute cron + `pg_net` kick on insert as Web Push does).

### 5.5 Personalisation engine (pure TS)

Grammar (Handlebars-like, safe subset, no code execution, no loops in Phase 1):

| Syntax | Meaning |
|---|---|
| `{{event.payload.customerName}}` / `{{event.payload.booking.pnr}}` / `{{event.payload.items.0.name}}` | Path into `payload`; nested; array index. **Recommended form** (the console inserts it); the short `{{customerName}}` / `{{payload.x}}` still work |
| `{{event.eventName}}` `{{event.eventId}}` `{{event.source}}` `{{event.customerId}}` `{{event.timestamp}}` `{{event.locale}}` `{{event.email}}` `{{event.mobile}}` | The request's own fields (sql/136). `{{event.name}}` / `{{event.id}}` are older aliases. The push `token` is **never** available to templates |
| `{{profile.first_name}}` | Marbee customer profile, when a customer matched (enrichment) |
| `{{customerName \| default:"there"}}` | Default for missing / empty |
| `{{departureDate \| date:"DD MMM YYYY"}}` `{{departureTime \| time:"h:mm A"}}` `{{amount \| currency:"INR"}}` `\| upper` `\| lower` `\| title` `\| truncate:40` `\| number` | Formatting filters, chainable; timezone from template setting (default Asia/Kolkata) |
| `{{#if seatNumber}}Seat {{seatNumber}}{{else}}Seat on check-in{{/if}}` | Conditional (truthy); `{{#if status == "CONFIRMED"}}` with `== != > < >= <= contains`; `not`; `and` / `or` (one kind per condition, ≤ 10 checks); `{{else if …}}` chains |
| `show_if` on a block (button, image, RCS chip, WhatsApp header) | Structured condition (same operators as mapping conditions, plus `not_contains`). A hidden block is removed **before** personalisation, so its fields are not required |

Rules:
- **Strict:** every variable used without `default` is *required*. If any required variable is missing or the
  wrong type → dispatch `FAILED` with `MISSING_VARIABLE` / `INVALID_VARIABLE` listing the names. **Nothing is sent.**
- Variables inside an `{{#if}}` branch that is not taken are not required.
- **Authoring (console):** each template stores a *sample payload* (`settings.sample_payload`, ≤ 16 KB, preview only — never sent). The field picker offers only its fields, with format and “if missing, show” options; a condition builder writes the `{{#if}}` syntax; blocks get “Show only when…”. All six channels have editors and device previews; only Web Push sends in Phase 1.
- **One pass**: inserted values are never re-parsed (a payload value `{{x}}` stays literal → no template injection).
- **Escaping per field:** HTML-escape for email HTML; percent-encode inside URL fields; strip control chars everywhere;
  URL fields must render to `https://` (or the template's allowed domains) else `INVALID_VARIABLE`.
- Variables are auto-extracted on template save and stored on the version (`variables: [{path, required, used_in}]`).
- Size caps: template ≤ 32 KB; rendered content checked by the adapter (Web Push 4 KB payload trim already in push-worker).

### 5.6 Consent and eligibility (before every send)

Per template **category**: `transactional` (default for RTM) or `marketing`.
1. Workspace active (`tenant_is_active`).
2. Hard opt-out: `exclusions` with source `regulatory` / `unsubscribe` for this channel → `SUPPRESSED` (both categories).
3. Marketing only: `customers.consent_<channel>` or `global_consent` must be true; other `exclusions` apply.
4. Reachable: Web Push needs an active, permission-granted device (checked by the outbox; "no device" → `NO_ENDPOINT`).
   With a request `token` that device only; an unknown or other-workspace token → `NO_ENDPOINT`.
   **No customer** (token / email / mobile only, sql/136): steps 2–3 apply only when a customer matched (including
   the customer the token's device is linked to). A bare push token is the browser's own opt-in to that site, as for
   Web Push broadcasts; email / SMS / WhatsApp marketing to a bare contact will need its own consent rule before those
   channels go live (Phase 3).
5. Per-recipient rate (template setting, e.g. max 5 / hour) → `RATE_LIMITED_RECIPIENT`.
6. Quiet hours: marketing only, Phase 2.

### 5.7 Rate limits

- **Per key/source:** default 50 requests/s and 1M/day (*recommendation*), set per source by Marbee platform
  admin (Phase 1: SQL; Phase 2: console). Implemented in the same `rtm_ingest_event` RPC as a fixed-window counter
  (`rtm_rate_windows (source_id, window_start)`), so it costs no extra round trip.
- **Per tenant:** daily event cap (`tenants.settings.rtm_daily_cap`, default 500k) + Web Push daily cap already enforced by the outbox.
- `429 RATE_LIMITED` with `Retry-After`. Rejected requests are counted, not stored with payload.

### 5.8 Error catalogue

| Code | HTTP / stage | Retryable | Meaning |
|---|---|---|---|
| `INVALID_JSON` | 400 ingest | no | Body is not JSON |
| `PAYLOAD_TOO_LARGE` | 413 ingest | no | > 64 KB |
| `MISSING_FIELD` / `INVALID_FIELD` | 422 ingest | no | Envelope field missing or wrong type (lists fields) |
| `UNAUTHORIZED` | 401 | no | Missing/invalid/revoked key |
| `IP_NOT_ALLOWED` | 403 | no | Caller IP not in the source's allowlist (or no trusted IP while a list exists) — §5.3.1 |
| `SOURCE_MISMATCH` / `SOURCE_INACTIVE` / `EVENT_NOT_ALLOWED_FOR_SOURCE` | 403 | no | |
| `EVENT_UNKNOWN` | 422 ingest | no | Not in registry (logged as REJECTED) |
| `EVENT_INACTIVE` | 422 ingest | no | |
| `PAYLOAD_INVALID` | 422 ingest | no | Fails event schema (lists fields) |
| `DUPLICATE_EVENT` | 200 ingest | — | Same eventId already accepted; original reference returned |
| `RATE_LIMITED` | 429 | yes (client) | |
| `NO_MAPPING` | async | no | Event valid, no active mapping |
| `TEMPLATE_INACTIVE` / `TEMPLATE_NOT_APPROVED` | async | no | |
| `RECIPIENT_NOT_FOUND` | async | no | No customer and no contact for the channel |
| `INVALID_CONTACT` | async | no | Bad email/phone format |
| `NO_ENDPOINT` | async | no | No active push device |
| `CONSENT_MISSING` / `SUPPRESSED` | async | no | |
| `MISSING_VARIABLE` / `INVALID_VARIABLE` | async | no | Personalisation strict rule |
| `CHANNEL_NOT_CONFIGURED` | async | no | No provider for the channel (e.g. Email before Phase 3) |
| `PROVIDER_ERROR` | async | yes | 5xx / network |
| `PROVIDER_REJECTED` | async | no | 4xx from provider |
| `DELIVERY_TIMEOUT` | async | no | No final status after 24 h |
| `ENGINE_ERROR` | async | yes | Unexpected; goes to DLQ after max attempts |

## 6. DATABASE & API

### 6.1 Tables (SQL 130–133, *recommendation*)

| Table | Key columns | Notes |
|---|---|---|
| `rtm_sources` | id, tenant_id, environment, code (`INDIGO_WEBSITE`), name, status, allowed_event_types uuid[] null, rate_per_sec, rate_per_day | unique (tenant, env, code) |
| `rtm_source_keys` | id, source_id, tenant_id, environment, key_prefix, key_hash (sha256 hex), label, created_by, last_used_at, revoked_at, expires_at | unique key_hash; never selectable by members (column grants) |
| `rtm_event_types` | id, tenant_id, environment, event_name (`^[A-Z][A-Z0-9_]{2,63}$`), display_name, description, category, payload_schema jsonb (`[{path,type,required,pii,example}]`), supported_channels text[], status active/inactive, created_by/at | unique (tenant, env, event_name) |
| `rtm_delivery_templates` | id, tenant_id, environment, name, description, channel, category transactional/marketing, status active/inactive, current_version_id, approved_version_id | |
| `rtm_template_versions` | id, template_id, version int, content jsonb (per channel), sender jsonb, subject, variables jsonb, approval_status draft/pending/approved/rejected, submitted_by, approved_by/at, settings (timezone, enrichment, recipient_rate) | **immutable** once submitted; edits create a new version |
| `rtm_event_mappings` | id, tenant_id, event_type_id, template_id, priority, condition jsonb null, status active/inactive, created_by | unique (event_type_id, template_id) |
| `rtm_events` | id, received_at (**partition key**), tenant_id, environment, source_id, event_type_id, event_name, external_event_id, customer_ref, event_ts, payload jsonb, payload_masked jsonb, status, error_code, error_detail, validation jsonb, attempts, lease_until, next_attempt_at, is_test, history jsonb, completed_at | **monthly RANGE partitions**; PK (id, received_at) |
| `rtm_dispatches` | id, created_at (partition key), event_id, tenant_id, environment, mapping_id, template_id, template_version_id, channel, customer_id, recipient_masked, rendered jsonb, status, error_code, error_detail, retryable, attempts, provider, provider_ref, provider_response jsonb, history jsonb, queued_at, sent_at, delivered_at | monthly partitions; unique (event_id, mapping_id, created_at) + lookup idx |
| `rtm_idempotency_keys` | (tenant_id, source_id, event_key) PK, event_id, received_at, expires_at | swept daily |
| `rtm_rate_windows` | (source_id, window_start) PK, count | swept hourly |
| `rtm_stats_hourly` | (tenant, env, hour, event_type_id, channel) PK, received, rejected, processed, dispatched, sent, delivered, failed, suppressed, pending | updated incrementally by the status RPCs |
| `rtm_audit_log` | who, what, before/after, at | config changes (registry, mappings, templates, keys, approvals, retries) |

All tables: `tenant_id NOT NULL`, RLS on, members SELECT own tenant only (`user_tenant_ids()`), **no direct
writes** by `authenticated` (RPCs with `require_permission`), service-role functions revoked from
`PUBLIC, anon, authenticated` (lesson of DBA audit/sql 99). Permissions reuse `journeys.read / write / publish`;
template approval needs `journeys.publish` and cannot be done by the version's submitter (*recommendation*;
can be relaxed per workspace).

**Retention & PII** (*recommendation*): full `payload` kept 30 days then nulled (masked copy stays);
events/dispatches metadata 13 months (drop partitions); `payload_masked` masks fields flagged `pii` in the
registry plus email/phone patterns (`ra***@example.com`, `98******10`). Logs (`console.*`) never print payloads.

**Partitioning on PGlite/Supabase:** native declarative partitioning; `rtm_ensure_partitions()` creates the next
2 months, run by cron daily and once in the script. No ON CONFLICT on the partitioned parents (idempotency lives
in the small table) — avoids the DBA-05 failure.

**Old tables** (`rtm_definitions`, `rtm_templates`, `rtm_messages`) untouched. Phase 2 migrates any real
definitions into the new model and makes `rtm-ingest` call `rtm_ingest_event`.

### 6.2 API (full contract in the OpenAPI file)

`Base: https://<project>.supabase.co/functions/v1/rtm-events` (a custom `api.marbee…` domain later, decision pending #1).

| Method & path | Scope | Purpose |
|---|---|---|
| `POST /v1/events/trigger` | events:write | Brief §2 envelope; 202 ACCEPTED / 200 DUPLICATE / 4xx |
| `GET /v1/events/{eventId}` | events:read | Status + dispatches (masked) for the caller's own source |
| `POST /v1/events/batch` | events:write | Up to 100 events, per-item result (Phase 2) |
| `POST /v1/callbacks/{provider}` | provider signature | Delivery receipts (Phase 3) |

Request: `eventName`, `source`, `eventId`, `customerId`, `timestamp`, `locale`, **`email`, `mobile`, `token`** (sql/136,
optional), `payload`. Unknown top-level fields are refused. Response adds `referenceId` (Marbee's id) and `receivedAt`:

```json
{ "success": true, "eventId": "EVT_10001234", "referenceId": "rtm_evt_01JF…", "status": "ACCEPTED",
  "message": "Event received successfully", "receivedAt": "2026-12-10T10:30:00.412Z" }
```

**Recipient resolution (per channel, sql/136):** real-time messages do **not** need a customer.
- Web Push → the request `token` (that browser only, looked up in this workspace + environment), else the matched
  customer's devices. Neither → `RECIPIENT_NOT_FOUND`.
- Email → request `email`, else the customer's. SMS / WhatsApp / RCS → request `mobile`, else the customer's.
  (Not live yet: `CHANNEL_NOT_CONFIGURED` after the recipient check.)
- Customer match (for consent, exclusions, `profile.*`): `customerId` → (1) Marbee customer UUID, (2)
  `customer_identities.external_id`, then request `email` / `mobile`, then `payload.email` / `payload.mobile`, then the
  customer linked to the token's device.
- Contacts are stored in `rtm_events.contact` and cleared with the payload after 30 days; screens show only the masked
  recipient label. Per-recipient limits count by customer, or by device when there is none (`recipient_key`). Marbee never creates customers from RTM events in Phase 1 (*recommendation* — avoids
an unauthenticated way to write profiles; Phase 2 option "upsert profile from event", per source).

### 6.3 Console RPCs (all `require_permission`, tenant from argument + membership check)

Registry: `rtm_event_type_list/get/save/set_status`. Templates: `rtm_template_list/get/save_draft/submit/approve/reject/set_status`.
Mappings: `rtm_mapping_list/save/set_status/delete`. Sources & keys: `rtm_source_list/save`, `rtm_key_create` (returns the raw key once), `rtm_key_revoke`.
Activity: `rtm_event_list` (filters: date, event, source, status, channel, customer ref, search by eventId; keyset pagination), `rtm_event_get` (journey: event + dispatches + history + masked payload; full payload only with `customers.read_pii` *assumption: permission exists or is added*), `rtm_retry` (single/bulk). Dashboard: `rtm_overview(range)`.

## 7. COST IMPACT (*estimate*)

Assumes Supabase **Pro** ($25 ≈ ₹2,200/mo, already in the plan, 08): 2M edge invocations, 8 GB DB, 250 GB egress included.

| Volume / month | Invocations (≈1.1 per event) | DB growth (≈2.5 KB/event incl. dispatch + indexes, 30-day payload) | Extra cost |
|---|---|---|---|
| 100k | 0.11M | ~0.25 GB | ₹0 |
| 1M | 1.1M | ~2.5 GB (steady state with retention) | ₹0 |
| 10M | 11M → 9M over = $18 | ~25 GB live → over 8 GB ≈ $2 + compute upgrade likely (Small $15) | ≈ ₹3k |

Web Push via FCM is free. No new paid service. Fits ₹5–10k/month.

## 8. SCALABILITY (*estimate*, to be measured)

- **Ingest path:** 1 edge invocation + 1 RPC (~10 ms DB). On Pro default compute, **~100–200 events/s sustained,
  bursts ~300/s** (*estimate*), i.e. 8–17M events/day — well above a first airline customer
  (a large Indian airline does ~0.5M bookings/day ≈ 6/s average, maybe 60/s at peak).
- **Processing:** ~6–8 row writes per event per mapping → at 100 events/s ≈ 800 writes/s; comfortable on Micro/Small.
- **Send:** Web Push measured at 660/s (39.6k/min) — not the bottleneck.
- **Bottlenecks in order:** (1) DB write IOPS on Micro; (2) per-source rate window row under very hot single keys
  (fine below ~500/s); (3) edge invocation count (cost, not speed).
- **Next step if needed:** batch endpoint (100 events/call → 100× fewer invocations); move queue to pgmq; bigger compute.
- **Phase 1 target (acceptance):** 50 events/s sustained for 10 minutes on dev with p95 ack ≤ 300 ms and
  p95 event → outbox-queued ≤ 3 s; zero duplicates; zero lost events.

## 9. PRODUCT DESIGN

> **As built (2026-12-10, founder ask "make it simple and clean"):** the 8 screens below are folded into **5 tabs** —
> **Overview** (6-step setup checklist until connected, 4 KPIs, volume chart, busiest events) · **Activity** (All events |
> Needs attention — the Failed & Retry view) · **Events** (registry + mapping on one card per event: "Sends" list with
> on/off switches and "Add a message") · **Templates** (one plain status per template: Live / Waiting for approval /
> Draft / Approved · off) · **Settings** (Connect your systems = sources, keys, API docs | Channels & approvals).
> Error codes show a plain title first (`ERROR_TITLE`), the code stays visible for developers. Old URLs redirect.

Navigation under **Real-Time** (left sub-nav, design system 06: tables, drawers, status pills, empty states, no invented numbers):

1. **Dashboard** — KPI row (events received, processed, messages triggered, delivered, failed, pending, success rate);
   funnel RECEIVED → … → DELIVERED with real counts; per-channel bars; top events table; live feed (last 20,
   realtime refresh 10 s). Range: 1 h / 24 h / 7 d / 30 d. Empty state: "Send your first event" with copy-paste curl.
2. **Event Registry** — table (name, display name, category, sources, channels, mapped templates count, 7-day volume, status) + drawer editor: schema builder (paste sample JSON → infer; mark required / PII), supported channels, status. Validation: unique UPPER_SNAKE name.
3. **Event → Template Mapping** — per event, list of mapped templates (channel icon, version, approval, priority, condition, active toggle); "Add template" picker filtered by supported channel; warnings: template not approved, required variable not in event schema (shown before save).
4. **Delivery Templates** — list (name, channel, category, approved version, status) + full-screen editor: channel-specific fields (Web Push: title, body, icon, image, click URL, up to 2 buttons), variable panel from the event schema (click to insert), live preview with a sample payload using the **same** personalise engine as the server, "missing variable" errors inline; Save draft → Submit for approval → Approve (another member) → Active. Version history with diff.
5. **Event Activity Log** — filterable, paginated table (eventId, event name, source, customer ref (masked), received, templates/channels, processing status, delivery status). Row → **Event Details**: timeline of every stage with timestamps and durations, original payload (masked; reveal with permission), validation result, matched mappings, per-template personalised preview, provider response, retry history, final status.
6. **Failed Events & Retry** — grouped by error code with counts; filter retryable; select → Retry (confirm dialog, in-app, not browser pop-up); DLQ tab.
7. **Channel Configuration** — per channel card: Web Push "Connected" (link to existing settings), Email/SMS/WhatsApp/RCS "Not available yet" (honest).
8. **API & Sources** — sources table, create key (shown once, copy button), revoke; **API documentation** (rendered from the OpenAPI file: endpoint, headers, request/response samples per event in the registry, error codes, curl/Node/Python snippets with the chosen event's sample payload).

States: loading skeletons, empty, error with retry, permission-denied read-only. Responsive: tables collapse to cards < 768 px; editor stacks preview below.

## 10. RISKS & ROLLBACK

| Risk | Mitigation |
|---|---|
| Duplicate sends on retries/crashes | Two idempotency layers (event key + dispatch key into idempotent outbox); PGlite tests |
| Wrong tenant data | Tenant only from key/JWT; RLS + isolation tests for every new table; RPCs re-check membership |
| Leaked API key spams customers | Per-source rate limit, per-recipient rate, revocation in one click, keys hashed, `last_used_at` visible |
| Template injection / phishing via payload | One-pass render, escaping, URL fields must be https and optionally on an allow-list |
| PII in logs | Masked payload copy; console logs never include payload; 30-day full-payload retention |
| Web Push freeze (D-023) | Only calls `enqueue_web_push_internal` (its public server API). Reads outbox status. **No change** to Web Push code or SQL. |
| sub-minute pg_cron not available | Fallback: pg_net kick on insert + 1-minute cron (proven Web Push pattern) |
| Collides with campaign/workflow sessions | Own SQL range 130–139 and D-045, reserved in shared notes; no shared files edited except `App.tsx` route lines and docs |
| Scope creep (8 screens) | Phase 1 screens use existing design-system components; no new UI library |

**Rollback:** each SQL script ships a rollback block (drop new functions, unschedule crons, drop new tables —
the old RTM tables are untouched). Functions: undeploy `rtm-events`; old `rtm-ingest` keeps working throughout
Phase 1. UI: the old `/real-time` screens stay in git history; revert the PR.

## 11. IMPLEMENTATION PLAN & ACCEPTANCE CRITERIA

### Phase 1 — end to end on Web Push (≈ 9–11 days, *estimate*)

| # | Increment | Done when |
|---|---|---|
| 1a | Pure core: `personalize.ts`, `validate.ts`, `mapping.ts`, `errors.ts`, `mask.ts` | Node unit tests ≥ 60 cases pass (paths, defaults, filters, conditionals, strict missing, escaping, injection, mapping priority/conditions, masking) |
| 1b | SQL 130 (registry, templates, versions, mappings, sources, keys, audit) + 131 (events, dispatches partitions, idempotency, rate windows, stats) + 132 (ingest/claim/complete/sync RPCs, crons) + 133 (console RPCs) + 134 (demo seed) | PGlite tests: tables, RLS isolation A↔B, idempotency (same eventId → 1 event, 1 dispatch), claim/lease/backoff/DLQ, rate limit, partition creation, grants (anon/authenticated can't call service functions); `sql:dryrun` + `test:sql:chain` green |
| 1c | `rtm-events` + `rtm-worker` + Web Push adapter + sync | Integration test (Node, PGlite + mocked fetch): trigger → ACCEPTED → MAPPED → PERSONALIZED → QUEUED → outbox row → simulated push-worker completion → DELIVERED; failure paths for every async error code |
| 1d | Console: Dashboard, Registry, Mapping, Templates (+approval), Activity + Details, Failed & Retry, Channel status, API & Sources + docs | `npm run build` + `npm run lint` clean; dev harness `/dev/rtm-console`; screenshots |
| 1e | Demo data: 7 brief events (FLIGHT_BOOKING_CONFIRMED …), 7 templates (Web Push live; Email/WhatsApp/SMS ones created **inactive** with "channel not available" so the demo is honest), mappings, a demo source | Seed is re-runnable, demo tenant only |
| 1f | Review + dev validation with founder | `/code-review` + `/security-review` clean; founder runs SQL + deploys; **curl an event → push arrives on the founder's Chrome → journey visible on dashboard**; 50 events/s load test |
| 1g | PR | Risk + rollback + copy-paste SQL/deploy steps; API docs; D-045 → Approved; 02/05/07/09/11 updated |

### Phase 2 — hardening (≈ 4–5 days): batch endpoint, old `rtm-ingest` → adapter then retire, migrate sql/51 definitions, quiet hours, "first match only" mapping mode, HMAC request signing (§5.3.1), per-source limits in console, profile upsert option, delivery timeout job.

### Phase 3 — channels as providers land: Email (SES, after the SES send worker — `marbee-mail-ses-platform`), SMS and WhatsApp (after provider + credential vault TD-28 + D-entry each), `rtm-callbacks` webhooks with signature checks.

### Phase 4 — OAuth 2.0 client credentials, App Push (Wave 3), RCS.

### Phase 1 acceptance criteria (all must pass)

1. A valid brief-format request returns 202 in ≤ 300 ms p95 (dev), with `referenceId`.
2. Same `eventId` + source again → 200 `DUPLICATE`, original reference, no second dispatch, no second push.
3. Unknown / inactive event, bad JSON, missing envelope field, failed schema → correct 4xx code and body; logged as REJECTED (except auth failures and 429, which are counted only).
4. Tenant, environment and source are never taken from the body or headers; a key for workspace A can never create, read or send anything in workspace B (PGlite test + dev curl).
5. One event mapped to 2 Web Push templates → 2 dispatches, 2 pushes.
6. A template missing a required variable → dispatch FAILED `MISSING_VARIABLE`, nothing queued.
7. Unsubscribed / hard-excluded customer → SUPPRESSED, nothing queued; marketing template without consent → `CONSENT_MISSING`.
8. Engine error → retried with backoff, then DEAD_LETTER; Retry from the console processes it once.
9. Push-worker outcome appears on the dispatch (DELIVERED or FAILED with provider response) within 20 s.
10. Dashboard numbers equal `SELECT count(*)` on the tables for the same range (no invented numbers anywhere).
11. Personalised preview in the template editor equals what the server sends for the same payload.
12. PII: masked in Activity Log by default; full payload only with permission; no payload in function logs.
13. Unit, PGlite and integration tests green; `npm run build` clean; `/code-review` and `/security-review` clean.
14. 50 events/s for 10 minutes on dev: zero lost, zero duplicated, p95 event→queued ≤ 3 s.

## 12. FINAL DECISION

**APPROVE WITH CONDITIONS · P1.**

Value is high (core ICP use case, makes Marbee "the engine"), feasible on the current stack, ₹0 extra at launch
volumes, and it fixes a module that today shows invented data. Conditions:

1. Phase 1 ships on **Web Push only**; other channels are real only when their providers exist (no fake "sent").
2. **No change to frozen Web Push code**; RTM uses `enqueue_web_push_internal` as its public server API.
3. The old RTM screens are **replaced** (they show invented numbers and browser-made keys); old tables and the
   deployed `rtm-ingest` stay until Phase 2 migrates them.
4. Founder validates on dev (curl → push → dashboard) before the PR is opened for merge.

**Decisions I need from you (one click each):**

| # | Question | My recommendation |
|---|---|---|
| A | Approve Phase 1 as above (≈ 9–11 days)? | Yes |
| B | Replace the old `/real-time` screens (not keep both)? | Yes — they show fake data |
| C | RTM events never create customer profiles in Phase 1 (unknown customer → `RECIPIENT_NOT_FOUND`)? | Yes; profile upsert as a per-source option in Phase 2 |
| D | Template approval needs a second person (maker–checker)? | Yes, with a workspace setting to allow self-approval for small teams |
