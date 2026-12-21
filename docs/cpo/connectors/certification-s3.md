# Certification — Amazon S3 / S3-compatible (`s3`)

Suite version 1.0.0 · run 2026-12-21 · commit `7b51535` (branch `claude/connectors-certified`) · D-060

**Result: 10/10 automated cases PASS locally (Node v26.7.0).**
**Status: NOT certifiable yet — fixture/mock only; live pending.** Do not run `certify_connector_type` for this type.

Tiers: U = unit (pure logic) · L = against a local HTTP server with fault injection · L mock = local mock of the vendor API · fixture = in-memory transport.

| Case | What it proves | Tier | Result |
|---|---|---|---|
| S3-01 | SigV4 matches AWS\ | - | PASS |
| S3-02 | happy path: paginated listing, only *.csv, oldest first, rows tagged with key; test passes | L mock | PASS |
| S3-03 | wrong secret → 403 → red auth; secret never in the message; missing keys → config | L mock | PASS |
| S3-04 | endpoints: AWS host built from bucket+region; custom endpoint https-only, no path/creds; private / metadata blocked; bad names refused | U | PASS |
| S3-05 | empty prefix / no matching files → success, 0 rows | L mock | PASS |
| S3-06 | large: 2,500-row file in ≤1,000-row slices; resume mid-file after a kill; >20 MB file skipped from listing size, never downloaded | L mock | PASS |
| S3-07 | ledger + partial uploads: unchanged ETag not re-read, changed file re-read, files younger than min age wait | L mock | PASS |
| S3-08 | keys with spaces, Unicode, & and + are listed, signed and fetched correctly | L mock | PASS |
| S3-09 | 503 SlowDown / 500 → retried with backoff, then completes | L mock | PASS |
| S3-10 | push: signed PUT with payload hash, formula-safe CSV, If-None-Match makes re-runs idempotent; re-pull → 0 duplicates | L mock | PASS |

## Live / sandbox
**MOCK-ONLY — live test pending account.** SigV4 matches AWS's published example (S3-01); the mock re-verifies every signature with an independent node:crypto implementation. Needs a real bucket (AWS free tier) or a MinIO service in CI. In the runtime registry.

## Code
`_shared/connectors/s3.ts`. Shared: `core.ts` (errors → health), `guard.ts` (SSRF: resolve DNS, then block private/link-local/metadata).

## Re-run
```
node --test apps/web/tests/connectors/s3.test.ts
node scripts/connectors/certify.mjs
```

## Sign-off
- [ ] CTO reviewed cases and evidence
- [ ] Verified on dev (deployed functions, real run recorded in `connector_runs`)
- [ ] `record_suite_run` + `certify_connector_type('s3', '1.0.0', '<report commit sha>')` run by service role
