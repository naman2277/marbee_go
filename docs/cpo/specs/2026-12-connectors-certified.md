# Connectors: one module, 15 certified integrations (spec, 2026-12-21)

Status: **APPROVED WITH CONDITIONS 2026-12-21 (CTO, under founder delegation) — Phase 1 built; see status table below.** Zoho CRM replaces HubSpot (HubSpot = backlog #16).

| Connector | Automated | Passed | Failed | Live |
|---|---|---|---|---|
| webhook_in, webhook_out, rest_pull, rest_push, csv_upload | 10 each | 10 each | 0 | local servers; dev verification pending |
| sftp | 10 | 10 | 0 | fixture-only; Docker + Deno spike pending |
| google_sheets | 10 | 10 | 0 | mock; service account pending |
| shopify | 10 | 10 | 0 | mock; dev store pending |
| s3, database, google_drive, woocommerce, razorpay, meta_leads, zoho_crm | 0 | 0 | 0 | not started |
Owner: integration session (branch `claude/connectors-certified`). Decision: **D-060** (proposed, below).
SQL claim: **160–169** (150/151 Subscriptions, 152/153 main, 154/155 Console).

Labels: *verified* = read in code on `main` @ ba01f95 · *assumption* · *recommendation* · *estimate*.

---

## PROBLEM

The founder wants one **Connectors** module: a catalogue of integrations that really pull data in and push it out,
each proven by an automated 10-case suite, with honest status. A connection shows a green tick only when it works.

Today the module looks finished but mostly isn't. Customers will notice the first time they connect SFTP or Shopify.

## 1. Audit (what exists on `main`)

| Area | Finding | Label |
|---|---|---|
| UI | ~3,000 lines: `ConnectorsPage`, `ConnectorMarketplacePage`, `AddConnectorWizardPage` (6 steps: Source → Auth → Discover → Map → Sync → Review), `ConnectorDetailPage`, `SyncMonitorPage`, `JobCenterPage`, `SchemaRegistryPage`, plus `components/connectors/*` and `lib/connector-catalog.ts`. Connectors and Marketplace are separate routes (`/data/connectors`, `/data/connectors/marketplace`). | verified |
| Tables | `connectors` (tenant_id, environment, connector_type, direction `inbound`/`outbound` only, `config jsonb`, `mapping`, `schedule_cron`, status, last_sync_at), `connector_runs` (**no tenant_id**; RLS via subquery on connectors), `connector_links`, `connector_test_logs` (sql/01, sql/24). Demo rows in sql/09. | verified |
| RLS | `connectors_tenant_access FOR ALL USING tenant_id IN user_tenant_ids()`: any workspace member can read and change every column, including `config`. No `connectors.manage` check at row level (permission exists in sql/37 but isn't enforced here). | verified |
| Secrets | Wizard keeps only `{connected:true, method}` (good). But `ConnectorConfigPanel` renders `password`-kind fields and saves into `connectors.config`, so a DB `connection_string` or password can sit **plaintext in a column every member can read**. `connector-test` also takes `config` from the request body. | verified (panel + test); scale of real rows on dev: to check |
| Test connection | `connector-test` edge function: authenticates the user and resolves the tenant (good). For REST/webhook-out it does a single HEAD/GET probe behind `assertPublicHttpUrl` (DNS-resolving SSRF guard, `redirect:'manual'`; good). **SFTP = "host is not empty". Database = "string starts with postgres/mysql".** No credential check, no login, no listing. | verified |
| Sync engine | **No connector sync runs anywhere.** `source_connector` is on the worker's `NOT_ON_SERVER_YET` list (blocks Start). Export destination is Storage only ("SFTP / S3 deferred", D-044). No SFTP, S3, Sheets, Shopify, DB or CRM client exists in `supabase/functions`. CSV/Excel ingest (`lib/file-ingestion-engine.ts`) parses **in the browser**. | verified |
| Real today | (a) Inbound webhook → workflow (`webhook-trigger`: API key / HMAC verified, idempotency, IP allowlist). (b) Outbound webhook step (`callWebhook`: SSRF guard, HMAC signing secret, retries on 429/5xx). (c) File Arrival from the Files bucket. (d) RTM API-key event ingest (`rtm-ingest`). (e) Shared helpers ready to reuse: `_shared/net-guard.ts`, `secret-box.ts` (sealSecret/openSecret/last4), `webhook-sig.ts` (constant-time HMAC). | verified |
| Certification / health | Nothing. Status badges in the UI are derived from `status`/demo data, not from a passing check. | verified |
| Tests | `apps/web/tests/*.test.ts` run with `node --test` (no Vitest, no CI workflow; `.github/` absent). | verified |

**Bottom line:** keep the UI shell and the shared security helpers; the connector *runtime* has to be built. That is
the work, not a redesign of screens.

## 2. RECOMMENDATION: the final 15

Picked for Indian D2C/enterprise demand **and** a free, automatable sandbox. Direction: ⬇ pull · ⬆ push · ⬍ both.

| # | Connector | Dir | Phase | Why / change from the suggested list |
|---|---|---|---|---|
| 1 | Inbound webhook | ⬇ | 1 | Exists for workflows; generalise to a per-connector endpoint. |
| 2 | Outbound webhook | ⬆ | 1 | Exists as a step; add outbox, DLQ, replay. |
| 3 | REST API pull (generic) | ⬇ | 1 | Covers the long tail (Shiprocket, Unicommerce, custom ERPs) without per-vendor code. |
| 4 | REST API push (generic) | ⬆ | 1 | Same, outbound. |
| 5 | CSV / Excel upload | ⬇ | 1 | Most-used import. **Moves parsing to the server** (today it's browser-side). |
| 6 | SFTP | ⬍ | 2 | Enterprise batch standard (banks, retailers). |
| 7 | Amazon S3 / S3-compatible | ⬍ | 2 | Also R2, MinIO, Supabase Storage. |
| 8 | PostgreSQL / MySQL pull | ⬇ | 2 | Read-only, incremental by cursor column. |
| 9 | Google Sheets | ⬍ | 2 | Ubiquitous in Indian SMB ops. |
| 10 | Google Drive (files) | ⬇ | 2 | Shares the Google service account with Sheets; near-zero marginal cost. |
| 11 | Shopify | ⬍ | 3 | #1 D2C platform; customers/orders/products + webhooks (HMAC). Reuses the web-push Shopify spec's app work where possible. |
| 12 | WooCommerce | ⬍ | 3 | #2 D2C platform in India. Testable fully in Docker (no account). |
| 13 | Razorpay | ⬇ | 3 | Dominant Indian gateway; payment/refund events (webhook + API backfill). |
| 14 | Meta Lead Ads | ⬇ | 3 | Top lead source for Indian brands; uses Meta's Lead Ads Testing Tool. |
| 15 | **Zoho CRM** (instead of HubSpot) | ⬍ | 3 | Far more common with Indian SMB/enterprise; free edition has API; India data-centre (`.in`) handled. HubSpot becomes the first post-15 add (same OAuth adapter). |

Not in the 15 (P2 later, reasons): Shiprocket/Unicommerce (covered by generic REST first), Salesforce (no free
sandbox that is quick to automate), Snowflake/BigQuery (paid), Kafka (not lean).

## 3. Two honest states

**Certified** (catalogue badge, per connector *type*, Marbee-wide)
- Grey "Not certified" → green "Certified · 21 Dec 2026 · suite v1".
- Set **only** by `certify_connector_type(type, suite_version, report_sha)`, a `service_role`-only SQL function the
  founder runs after (1) the suite passes in CI and (2) the CTO has re-run it and signed
  `docs/cpo/connectors/certification-<type>.md`. Tenants can't write it (no grant).
- Drops back to grey "Re-certifying" automatically when the latest CI suite run for that type fails or the suite
  version is newer than the certified one. Shows the last certified date always.

**Connected** (green tick in a green circle, per tenant connection), computed **server-side** by
`connector_health(connector_id)`, never by the browser:

| State | Rule |
|---|---|
| 🟢 Connected | Last live **Test connection** passed (≤30 days) **and** last sync/delivery succeeded (push-only/webhook: last delivery or test passed). |
| 🟠 Needs attention | Last run partial (some rows failed), one transient failure (timeout/429/5xx) with retry pending, test older than 30 days, or schema drift detected. Reason shown. |
| 🔴 Failing | Test failed, auth rejected (401/403/bad key), 3 consecutive failed runs, or paused by the system. Reason + "Fix" link. |
| ⚪ Not tested | Never tested. No tick. |

A failed run updates health in the same transaction as the run row, so the tick can't stay green after a failure.

## 4. Test matrix: 10 cases × 15 connectors = 150

Each case is an automated test. Tier: **U** unit with recorded/synthetic fixtures (`node --test`, runs everywhere) ·
**L** local integration against Docker services (SFTP `atmoz/sftp`, Postgres, MySQL, MinIO, WordPress+Woo, a local
webhook receiver and a fault-injecting mock HTTP server) · **S** real vendor sandbox (needs GitHub secrets).
Faults that a real sandbox can't trigger on demand (429, timeouts, 5xx) use the mock server, said so honestly.

Common meaning of the base cases: **happy** = correct rows land in the mapped schema, counts match;
**bad creds** = clear reason, 🔴, no retry storm, secret not in the error/log; **timeout** = aborts at limit, 🟠, retry
with backoff; **empty** = success with 0 rows, no error; **volume** = 50k rows / paginated, resumes from checkpoint
after a forced mid-run kill, under row/size limits; **drift** = new column flagged (not dropped silently), missing
mapped column → row error with reason, rename detected via Schema Registry diff; **malformed** = bad rows to the
reject list with line numbers, Unicode/Hindi/emoji round-trip, BOM/encodings; **idempotent** = re-run inserts 0
duplicates; **429** = honours Retry-After, resumes, no data loss.

| # | Connector | 10 cases |
|---|---|---|
| 1 | Inbound webhook | happy JSON (L) · HMAC valid/invalid (U) · replay outside 5-min window refused (U) · duplicate event id deduped (U+L) · missing/rotated secret (U) · oversize body >1 MB refused (U) · malformed JSON/Unicode (U) · rate limit per endpoint → 429 (L) · cross-tenant endpoint id can't write other tenant (L) · schema drift on payload (U) |
| 2 | Outbound webhook | happy signed delivery verified by receiver (L) · receiver 5xx → retries with backoff (L) · 429 Retry-After (L) · timeout (L) · 410/4xx → no retry, DLQ (L) · DLQ replay delivers once (L) · SSRF: private IP / DNS-rebind / redirect to 169.254 refused (U+L) · payload >256 KB refused (U) · idempotency key prevents double send on worker crash (L) · Unicode payload byte-exact signature (U) |
| 3 | REST pull | happy with API key / Bearer / Basic (L) · OAuth2 client-credentials + token refresh on 401 (L) · bad creds (L) · timeout (L) · empty page (L) · pagination: page, offset, cursor, Link header; 50k rows + resume (L) · drift (U) · malformed JSON / wrong JSONPath (U) · incremental cursor re-run = 0 dupes (L) · 429 (L) |
| 4 | REST push | happy batch POST (L) · per-row vs batch mode (L) · bad creds (L) · timeout (L) · empty input sends nothing (U) · 10k rows chunked under body limit (L) · 4xx row-level errors mapped back to rows (L) · SSRF guard (U) · idempotency header on retry, no double write (L) · 429 (L) |
| 5 | CSV / Excel | happy CSV + XLSX (U) · headers only (U) · 20 MB / 100k rows limit enforced with clear error (U) · BOM, UTF-16, Windows-1252, Hindi/emoji (U) · quoted commas/newlines, ragged rows → rejects with line no. (U) · formula injection `=cmd` neutralised on export (U) · multi-sheet pick (U) · drift vs saved mapping (U) · same file twice → 0 dupes by key (L) · parsing runs server-side, browser only uploads (L) |
| 6 | SFTP | happy password pull (L) · **SSH key auth** incl. passphrase (L) · bad creds / wrong host key fingerprint refused (L) · host down / timeout (L) · empty folder (L) · 200 MB file streamed in chunks + resume (L) · **partial file still uploading** skipped until size stable / `.done` marker (L) · glob + date-named files (U) · same file not processed twice (L) · push: write to temp name then atomic rename (L) |
| 7 | S3 | happy pull (L, MinIO) · push (L) · bad keys (L) · wrong region / bucket missing (L) · empty prefix (L) · 1,000+ objects pagination (L) · multipart upload large file (L) · CSV/JSONL/gz formats (U) · ETag-based dedupe re-run (L) · SlowDown/503 backoff (L) |
| 8 | Postgres / MySQL | happy Postgres (L) · happy MySQL (L) · **SSL required / verify-full** (L) · bad creds (L) · host down (L) · empty table (L) · 100k rows keyset pagination + resume (L) · drift: column added/dropped (L) · read-only enforced: write statements refused, query timeout (U+L) · SSRF: private/metadata host refused (U) |
| 9 | Google Sheets | happy read (S) · append/write rows (S) · sheet not shared / bad SA key (S) · empty sheet (S) · 10k rows ranged reads (S) · header renamed (S) · merged cells/dates/formulas/Unicode (U) · re-run 0 dupes (S) · 429 quota backoff (U, mock) · SA key never leaves server (U) |
| 10 | Google Drive | happy list + download CSV (S) · folder not shared (S) · bad key (U) · empty folder (S) · 1,000+ files pagination (U, fixture) · Google-native Sheet export to CSV (S) · file over size limit skipped with reason (U) · modified-since cursor (S) · same file not re-ingested (S) · 429 (U, mock) |
| 11 | Shopify | customers pull (S) · orders pull (S) · products pull (S) · bad / revoked token (S) · **webhook HMAC valid/invalid** (U+S) · webhook duplicate (`X-Shopify-Webhook-Id`) deduped (U) · 5k orders cursor pagination (S) · 429 leaky-bucket backoff (U, mock) · push: tag customer / metafield (S) · re-run by `updated_at` cursor 0 dupes (S) |
| 12 | WooCommerce | customers/orders pull (L) · products pull (L) · bad consumer key (L) · site down (L) · empty store (L) · pagination headers `X-WP-TotalPages` (L) · webhook signature valid/invalid (L) · push: update order note/customer meta (L) · Unicode product names (L) · re-run 0 dupes (L) |
| 13 | Razorpay | payment.captured webhook (S) · refund.processed (S) · **webhook signature** valid/invalid (U) · duplicate event id (U) · bad key (S) · API backfill with `from/to` + `skip/count` pagination (S) · empty range (S) · amounts in paise → ₹ correct (U) · 429 (U, mock) · re-run 0 dupes (S) |
| 14 | Meta Lead Ads | test lead via Lead Ads Testing Tool arrives (S) · webhook verify-token handshake (U) · `X-Hub-Signature-256` valid/invalid (U) · fetch lead fields by id (S) · expired page token → 🔴 reconnect (U) · custom questions mapped (U) · backfill paginated (S) · duplicate leadgen id deduped (U) · Unicode answers (U) · rate limit (U, mock) |
| 15 | Zoho CRM | contacts/leads pull (S) · push: upsert lead (S) · **OAuth refresh-token flow**, India DC `.in` (S) · revoked token (S) · empty module (S) · 2,000+ records page tokens (S) · custom field drift (S) · duplicate upsert by email (S) · 429 / API credit exhausted (U, mock) · invalid field value error mapped to row (S) |

Plus **3 cross-cutting suites** that every connector must also pass (not counted in the 150): tenant isolation
(tenant B cannot read/test/run tenant A's connection or see its runs); secrets (never returned by any API, never in
logs/run errors, masked as `••••1234`); limits (row, file-size, run-time, concurrency per tenant).

## 5. TECHNICAL ARCHITECTURE

**Connector SDK** (pure TypeScript in `supabase/functions/_shared/connectors/`, no Deno-only APIs in the core, so
the same code runs in the edge function and in `node --test`/CI). Transports (fetch, TCP/SSH, DB driver) are injected.

```ts
interface ConnectorType {
  key: string; version: string; directions: ('pull'|'push')[];
  configSchema: FieldSpec[];          // non-secret fields
  secretSchema: FieldSpec[];          // sealed, write-only
  test(ctx): Promise<TestResult>;     // real login + minimal read/list; never "format OK"
  discover?(ctx): Promise<SourceSchema>;              // columns/types for Schema Registry mapping
  pull?(ctx, cursor): AsyncIterable<Batch>;           // yields ≤1k-row batches + next cursor
  push?(ctx, rows, idemKey): Promise<PushResult>;     // per-row results
  verifyInbound?(req, secret): Promise<VerifiedEvent>; // signature + replay + dedupe id
}
```

**Runtime (server only, non-negotiable 2):**
- `connectors` edge function (user JWT): `save_secrets` (seals with `secret-box`, returns only `last4`), `test`,
  `discover`, `run_now`, `rotate_inbound_secret`. Tenant from verified JWT + `connectors.manage`; config read from
  the DB row, **never from the request body**. Replaces `connector-test`.
- `connector-worker` (service role only): pgmq queue `connector_jobs`; pg_cron tick every minute enqueues due
  schedules. Each invocation processes batches until ~100 s, checkpoints the cursor, re-enqueues itself
  (edge wall-clock limit; same pattern as `push-worker`). Writes rows into the mapped schema via existing
  schema-records paths; updates run + health in one transaction.
- `connector-hook/<endpoint_id>` (public): inbound webhooks for generic / Shopify / Woo / Razorpay / Meta. Verifies
  signature, 5-min replay window, dedupes on event id, rate-limits per endpoint, enqueues; returns 200 fast.
- Outbound: rows → `connector_outbox` + pgmq `connector_push`; HMAC-signed; 5 retries with jittered backoff;
  then DLQ with one-click replay.
- Every outbound network call: `assertPublicHttpUrl`/`assertPublicHost` (DNS resolve then check, re-checked at
  connect time against rebinding), `redirect:'manual'`, timeouts. DB and SFTP hosts go through the same guard.

**UX** (follows `06-design-system.md`; reuse existing components, no new UI library):
- `/data/connectors` becomes the single module with tabs **Catalogue** (search, categories, Pull/Push filter,
  Certified badge + date) and **My connections** (tick, last sync, records in/out, last error). The old
  `/marketplace` route redirects to the Catalogue tab.
- Connection detail: Config (secrets shown masked, "Replace" only), **Test connection** (step-by-step checks with
  reasons), Sync history, Logs (secret-free), Field mapping into the Schema Registry, Inbound URL + secret rotate.
- Setup wizard: the existing 6-step wizard, wired to the real SDK (Auth = save_secrets + live test; Discover = real
  `discover`). Uncertified types show "Beta: not yet certified" and can't be scheduled (manual run only).

## 6. DATABASE & API (sql/160–163, additive, re-runnable)

- **160** `connector_types` (global catalogue: key, name, category, directions, suite_version, certified_at,
  certified_suite_version, report_sha, last_suite_run_at, last_suite_passed). Readable by authenticated; writable
  only via `certify_connector_type()` / `record_suite_run()` (service_role).
- **161** `connectors` additions: `secrets_sealed text` (column-level `REVOKE SELECT` from authenticated; only
  edge functions read it), `secret_hints jsonb` (last4), `health`, `health_reason`, `last_test_at`, `last_test_ok`,
  `last_success_at`, `consecutive_failures`, `cursor jsonb`, `inbound_endpoint_id uuid`, `inbound_secret_sealed`.
  `direction` widened to include `both`. RLS tightened: read = member, write = `connectors.manage`.
  **Migration of plaintext:** a one-off function moves any secret-looking keys out of `config` into
  `secrets_sealed` (sealed by the edge function, since the seal key lives there) and blanks them.
- **162** `connector_runs` + `tenant_id` (backfilled) and direct-tenant RLS; `rows_in/out/rejected`, `bytes`,
  `error_code`, `attempt`; `connector_inbound_events` (unique `(connector_id, event_id)`, 7-day retention);
  `connector_outbox` + DLQ view; pgmq queues; `connector_health()`; cron jobs (Vault URL/key, no-op if missing).
- **163** limits per tenant/plan (rows per run, file MB, concurrent runs) read by the worker.

## 7. COST IMPACT (estimate)

₹0 new spend. GitHub Actions is free for a public repo (Docker services included). Edge invocations and pgmq stay
inside the current plan for MVP volumes (assumption: <100 tenants × hourly syncs ≈ 75k invocations/month). All
sandboxes below are free. S3 is tested on MinIO and on Supabase Storage's S3 endpoint (no AWS bill).

**Sandbox accounts the founder creates (all free) — his steps:**
1. Shopify Partner account + one development store.
2. Google Cloud project with Sheets + Drive APIs and one service account (JSON key); a test Sheet and Drive folder shared with it.
3. Razorpay account in **test mode** (test keys only).
4. Meta developer app + a test Facebook Page (Lead Ads Testing Tool).
5. Zoho CRM free edition (India DC) + a Self Client in the Zoho API console.
6. Add those keys as **GitHub Actions secrets** on the repo (CTO gives the exact names; secrets never go in code
   or chat). No accounts needed for SFTP, Postgres, MySQL, S3, WooCommerce, webhooks or REST: Docker in CI.

## 8. SCALABILITY

Chunked, checkpointed pulls (≤1k rows per batch, resume on crash) keep each invocation under edge limits. pgmq
gives back-pressure; per-tenant concurrency cap (default 2) stops one tenant starving others. Large files stream;
no whole-file buffering over 20 MB. Ceiling (estimate): a few million rows/day on the current plan; beyond that the
worker moves to a container (the escape hatch in 04-target-architecture), only after measured need and a decision-log entry.

## 9. RISKS

| Risk | Mitigation |
|---|---|
| **SFTP from Deno edge runtime** (raw TCP + SSH library under npm compat) may not work. | Spike first in Phase 2 (1 day) against a public test SFTP; if it fails, SFTP runs only in the Docker worker path and is flagged, decision back to the founder before building more. |
| MySQL driver in Deno edge. | Same spike; Postgres first. |
| Vendor sandboxes can't produce 429/timeout on demand. | Mock fault server, labelled **U/L (mock)** in the report; never claimed as sandbox-proven. |
| Existing plaintext secrets in `config`. | Migration in Phase 1 before anything else; security review gate. |
| Scope: 15 connectors is ~6–8 weeks of focused work (estimate). | 3 phases of 5; each phase is shippable on its own. |
| Public repo leaks. | Fixtures synthetic only; sandbox keys only in GitHub secrets; secret-scan in CI. |
| Shopify app review for production stores. | Dev store for certification; custom-app tokens for first customers; public app later. |

## 10. IMPLEMENTATION PLAN

- **Phase 1 — foundation + 5 (no vendor accounts):** SQL 160–163 (on dev), secret migration, SDK + test
  harness + CI workflow (Docker services), `connectors` / `connector-worker` / `connector-hook` functions, health,
  merged Catalogue/My connections UI; connectors 1–5.
- **Phase 2 — files & data (needs Google SA):** SFTP spike, then SFTP, S3, Postgres/MySQL, Sheets, Drive.
- **Phase 3 — commerce & CRM (needs Shopify, Razorpay, Meta, Zoho):** Shopify, WooCommerce, Razorpay, Meta Lead
  Ads, Zoho CRM.

Per phase, **done** = all its cases automated and passing in CI · `docs/cpo/connectors/certification-<type>.md`
(case, tier, result, date, commit, CI run link, how to re-run locally) · verified on dev · `npm run build` clean ·
`/code-review` medium + `/security-review` + 09 checklist · PR with risk, rollback, copy-paste SQL and deploy steps ·
CTO re-runs and signs each report · founder runs `certify_connector_type` · founder merges.

## 11. ROLLBACK

All SQL additive; the old columns stay until Phase 3 is stable. Turning off the cron job stops all syncs. Each
connector type has an `enabled` flag in `connector_types`; disabling hides it from the catalogue and the worker
refuses its jobs. Function rollback = re-paste the previous version. The old `connector-test` stays deployed until
the new `connectors` function is verified.

## 12. ACCEPTANCE CRITERIA

1. One Connectors module; Marketplace route redirects; catalogue lists all 15 with Pull/Push marks.
2. No connector shows **Certified** without a signed report and a passing latest CI suite run.
3. No connection shows the **green tick** without a live passing test and a successful last run; failures flip it
   to amber/red with a reason within the same run.
4. 150 cases + 3 cross-cutting suites automated; every report lists tier (U/L/S) honestly.
5. No secret is readable by `authenticated` via any table, API, log or run error (tested).
6. Tenant B can't see, test, run or receive webhooks for tenant A's connections (tested).
7. All syncs run server-side; closing the browser doesn't stop a run.

## FINAL DECISION (proposed)

**APPROVE WITH CONDITIONS** — conditions: (1) Phase 1 security migration ships first; (2) SFTP/MySQL spike result
goes back to the founder before Phase 2 builds on it; (3) HubSpot replaced by Zoho CRM unless the founder prefers
HubSpot; (4) founder creates the five free sandboxes before Phases 2 and 3.
