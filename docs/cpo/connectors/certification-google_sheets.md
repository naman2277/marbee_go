# Certification — Google Sheets (`google_sheets`)

Suite version 1.0.0 · run 2026-12-21 · commit `7b51535` (branch `claude/connectors-certified`) · D-060

**Result: 10/10 automated cases PASS locally (Node v26.7.0).**
**Status: NOT certifiable yet — fixture/mock only; live pending.** Do not run `certify_connector_type` for this type.

Tiers: U = unit (pure logic) · L = against a local HTTP server with fault injection · L mock = local mock of the vendor API · fixture = in-memory transport.

| Case | What it proves | Tier | Result |
|---|---|---|---|
| GS-01 | happy read: URL or ID accepted, JWT verified by Google mock, header row → records | L mock | PASS |
| GS-02 | push: rows appended with valueInputOption=RAW in header order, formulas neutralised | L mock | PASS |
| GS-03 | sheet not shared → red with "share with <service account>"; bad key / wrong tab → clear errors | L mock | PASS |
| GS-04 | empty sheet / header only → 0 rows, no error | L mock | PASS |
| GS-05 | 10,000 rows read in 2,000-row ranges; resume from the saved row after a kill | L mock | PASS |
| GS-06 | header renamed / added / removed → drift detected | L mock | PASS |
| GS-07 | ragged rows padded, blank rows skipped, duplicate headers unique, dates as strings, Unicode intact | U | PASS |
| GS-08 | re-run: same rows upserted by key, 0 duplicates | L mock | PASS |
| GS-09 | 429 quota → waits Retry-After, then continues | L mock | PASS |
| GS-10 | key safety: token_uri in the JSON is ignored (pinned host); private key never in errors | U + L mock | PASS |

## Live / sandbox
**MOCK-ONLY — live test pending account.** Google token + Sheets API mocked locally (real RS256 JWT verified by the mock). Needs a Google service account + test sheet in GitHub Environment `connectors-sandbox`. In the runtime registry since aaf28a3.

## Code
`_shared/connectors/google-sheets.ts`. Shared: `core.ts` (errors → health), `guard.ts` (SSRF: resolve DNS, then block private/link-local/metadata).

## Re-run
```
node --test apps/web/tests/connectors/google-sheets.test.ts
node scripts/connectors/certify.mjs
```

## Sign-off
- [ ] CTO reviewed cases and evidence
- [ ] Verified on dev (deployed functions, real run recorded in `connector_runs`)
- [ ] `record_suite_run` + `certify_connector_type('google_sheets', '1.0.0', '<report commit sha>')` run by service role
