# Certification — CSV / Excel upload (`csv_upload`)

Suite version 1.0.0 · run 2026-12-21 · commit `837815f` (branch `claude/connectors-certified`) · D-060

**Result: 10/10 automated cases PASS locally (Node v26.7.0).**
**Status: ready to certify after dev verification** (deploy + SQL on dev, then CTO sign-off below).

Tiers: U = unit (pure logic) · L = against a local HTTP server with fault injection · L mock = local mock of the vendor API · fixture = in-memory transport.

| Case | What it proves | Tier | Result |
|---|---|---|---|
| CS-01 | happy path: CSV and XLSX produce the same records | U | PASS |
| CS-02 | headers only / empty file → 0 rows, no error | U | PASS |
| CS-03 | limits: >20 MB and >100,000 rows refused with a clear error; 100,000 rows accepted | U | PASS |
| CS-04 | encodings: UTF-8 BOM, UTF-16 LE/BE, Windows-1252, Hindi + emoji | U | PASS |
| CS-05 | quoting: commas, quotes and newlines inside quotes; ragged and broken rows rejected with line numbers | U | PASS |
| CS-06 | formula injection neutralised on export; duplicate/blank headers made unique | U | PASS |
| CS-07 | multi-sheet workbook: chosen sheet read; unknown sheet → clear error listing sheets | U | PASS |
| CS-08 | schema drift vs saved mapping: added / missing / renamed columns | U | PASS |
| CS-09 | same file imported twice → 0 duplicates (upsert by key) | U | PASS |
| CS-10 | parsing runs server-side from a Storage path; paths outside the workspace refused; 2,500 rows batched | U | PASS |

## Live / sandbox
Local only (no vendor). Sandbox tier = Storage upload on dev, not yet run.

## Code
`_shared/connectors/files.ts`. Shared: `core.ts` (errors → health), `guard.ts` (SSRF: resolve DNS, then block private/link-local/metadata).

## Re-run
```
node --test apps/web/tests/connectors/csv.test.ts
node scripts/connectors/certify.mjs
```

## Sign-off
- [ ] CTO reviewed cases and evidence
- [ ] Verified on dev (deployed functions, real run recorded in `connector_runs`)
- [ ] `record_suite_run` + `certify_connector_type('csv_upload', '1.0.0', '<report commit sha>')` run by service role
