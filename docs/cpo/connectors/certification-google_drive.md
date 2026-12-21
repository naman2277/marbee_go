# Certification — Google Drive (`google_drive`)

Suite version 1.0.0 · run 2026-12-21 · commit `7b51535` (branch `claude/connectors-certified`) · D-060

**Result: 10/10 automated cases PASS locally (Node v26.7.0).**
**Status: NOT certifiable yet — fixture/mock only; live pending.** Do not run `certify_connector_type` for this type.

Tiers: U = unit (pure logic) · L = against a local HTTP server with fault injection · L mock = local mock of the vendor API · fixture = in-memory transport.

| Case | What it proves | Tier | Result |
|---|---|---|---|
| GD-01 | folder: CSV + native Google Sheet (exported as CSV) ingested, PDF ignored, rows tagged; test names the folder | L mock | PASS |
| GD-02 | service-account JWT verified by Google mock; Drive scope requested; token_uri in the key ignored | L mock | PASS |
| GD-03 | folder not shared → clear "share the folder with <service account>"; bad key → config; file ID given → config | L mock | PASS |
| GD-04 | empty folder / only unsupported files → 0 rows, no error | L mock | PASS |
| GD-05 | 1,500-row file in ≤1,000-row slices; resume mid-file after a kill; list pages followed | L mock | PASS |
| GD-06 | ledger: unchanged files skipped on re-run; edited file (new md5) re-read; brand-new upload waits for min age | L mock | PASS |
| GD-07 | >20 MB file skipped from listing size with a reason; never downloaded | L mock | PASS |
| GD-08 | 429 / 503 → backoff with Retry-After, then completes | L mock | PASS |
| GD-09 | push: multipart upload into the folder, formula-safe, re-run with the same name not duplicated; quotes in names refused | L mock | PASS |
| GD-10 | re-run full pull → 0 duplicates in the sink (upsert by email) | L mock | PASS |

## Live / sandbox
**MOCK-ONLY — live test pending account.** Token endpoint verifies the RS256 JWT; Drive v3 mocked locally. Needs a Google service account + shared test folder. In the runtime registry.

## Code
`_shared/connectors/google-drive.ts` (login shared with `google-sheets.ts`). Shared: `core.ts` (errors → health), `guard.ts` (SSRF: resolve DNS, then block private/link-local/metadata).

## Re-run
```
node --test apps/web/tests/connectors/google-drive.test.ts
node scripts/connectors/certify.mjs
```

## Sign-off
- [ ] CTO reviewed cases and evidence
- [ ] Verified on dev (deployed functions, real run recorded in `connector_runs`)
- [ ] `record_suite_run` + `certify_connector_type('google_drive', '1.0.0', '<report commit sha>')` run by service role
