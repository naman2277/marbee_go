## Connectors: one certified module, 15 integrations (D-060)

**Founder morning list (copy-paste steps):** `docs/cpo/status/2026-12-21-connectors-morning.md`

### What's in it
- **SEC-25 (P0):** sql/160 moves secrets out of `connectors.config` into sealed storage (write-only from the UI, masked hints). Reads need membership, writes need `connectors.manage`. `connector_runs.tenant_id` is backfilled and covered by RLS.
- **Runtime:** sql/161 adds a catalogue + certification state, server-only health (never green without a passing test), inbound dedupe, outbox/DLQ, jobs, and idempotent ingest. Edge functions: `connectors`, `connector-hook`, `connector-worker`, plus the dev-only `connector-spike`.
- **UI:** a Catalogue tab with Certified badges and status ticks computed on the server. "Sync now" queues a real server sync; the fake run and the always-green tick are gone.
- **15 connectors**, each with a 10-case suite and a certification report in `docs/cpo/connectors/`.

### Exact numbers (local, `node scripts/connectors/certify.mjs`)
| | Automated | Passed | Failed | Live |
|---|---|---|---|---|
| Webhook in/out, REST pull/push, CSV | 50 | 50 | 0 | dev verification pending |
| Sheets, Shopify, WooCommerce, Razorpay, Zoho CRM, Meta Leads, S3, Drive | 80 | 80 | 0 | mock-only; accounts pending |
| SFTP, Postgres/MySQL | 20 | 20 | 0 | fixture / PGlite; edge spike pending |

Also: SQL 160 → 30/30, 161 → 64/64, worker tests 4/4, `npm run build` clean. **0 of 15 run live; nothing is certified.**

### Reviews
- `/security-review` found and fixed a Storage path traversal (`%2e%2e`) that could reach other Supabase APIs with the service key.
- `/code-review` (medium) found 5 issues, all fixed: UI/server field-name mismatch, inbound run left stuck, inbound backlog not drained, outbox loop with no per-row error handling, Meta handshake order.
- Found by tests: the resume filter in WooCommerce/Razorpay, and ingest batches over 1,000 rows.

### Risk
- **High-risk areas:** RLS changes and secret handling (sql/160), plus three new public/service functions.
- Edge functions have never run on Deno (it isn't installed on the build machine). They are type-checked and bundled only.
- Lint errors in `CohortInspector.tsx` and `FormFieldMappingPanel.tsx` were already there; this PR doesn't touch those files.

### Rollback
- 160/161 are additive. Revert the UI by reverting the branch.
- Disable the cron job `marbee_connector_tick` to stop syncs.
- Delete the three functions.
- Secrets already sealed stay in `connector_secrets` (service-role only).

### Deploy / SQL (founder runs these; see the morning list)
1. Read-only secret scan.
2. `node scripts/db/apply.mjs apply --target dev --yes`.
3. Set the `CONNECTOR_WORKER_SECRET` env.
4. Deploy 3 functions from `supabase/web-deploy/`.
5. Add the Vault entries.
6. Run the spike.
7. Create the sandbox accounts and the `connectors-sandbox` environment.

**Do not merge without the founder's explicit OK.**

🤖 Generated with [Claude Code](https://claude.com/claude-code)

### Dev verification (2026-12-21, project uqffhyaftlwetqigfenp, run by the CTO in the founder's signed-in browser)
| Check | Result |
|---|---|
| Catalogue from DB (15 types) | pass |
| REST pull test / discover | pass (connected, 8 columns) |
| SSRF 169.254.169.254 | blocked, health failing |
| Secret save: masked hint only, not in config; browser read of sealed store | pass; denied 42501 |
| Inbound webhook: no / bad / wrong-key signature | 401 ×3 |
| Sync now → pg_cron → worker → ingest into a published schema (mapping + lowercase) | 10 rows, success |
| Re-sync idempotency | 10 rows, 10 distinct (no duplicates) |
| Outbound webhook signed test delivery | HTTP 200, connected |
| Not run: correctly signed inbound event (tool redacts secrets), CSV upload, outbox retry/DLQ (no enqueue path yet), vendor connectors (no accounts) | pending |
Test connectors and the throwaway schema were deleted afterwards.
