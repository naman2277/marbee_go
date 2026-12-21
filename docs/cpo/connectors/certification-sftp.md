# Certification — SFTP (`sftp`)

Suite version 1.0.0 · run 2026-12-21 · commit `7b51535` (branch `claude/connectors-certified`) · D-060

**Result: 10/10 automated cases PASS locally (Node v26.7.0).**
**Status: NOT certifiable yet — fixture/mock only; live pending.** Do not run `certify_connector_type` for this type.

Tiers: U = unit (pure logic) · L = against a local HTTP server with fault injection · L mock = local mock of the vendor API · fixture = in-memory transport.

| Case | What it proves | Tier | Result |
|---|---|---|---|
| SF-01 | happy path (password): matching CSVs pulled oldest first, rows tagged with file name | U fixture | PASS |
| SF-02 | SSH key auth, incl. encrypted key with passphrase; host key pinned | U fixture | PASS |
| SF-03 | bad password / changed host key → red auth error, secret never in the message | U fixture | PASS |
| SF-04 | host down / handshake timeout → amber (network / timeout) | U fixture | PASS |
| SF-05 | empty folder / no matching files → success with 0 rows | U fixture | PASS |
| SF-06 | large files: 100k-row file parsed; >20 MB file skipped with a reason, not crashed; resume after a kill | U fixture | PASS |
| SF-07 | partial upload: temp names ignored, files younger than min age wait, .done marker honoured | U fixture | PASS |
| SF-08 | name patterns: dates in IST, yesterday, wildcards, no path traversal | U | PASS |
| SF-09 | idempotent: unchanged files not re-ingested; a changed file is; sink has no duplicates | U fixture | PASS |
| SF-10 | push: CSV written to a temp name then renamed atomically; re-run does not write twice; formula-safe; SSRF on host | U fixture | PASS |

## Live / sandbox
**FIXTURE-ONLY — live test pending.** Transport is an in-memory fixture. Needs (1) Docker SFTP job in CI, (2) the Deno edge TCP/SSH spike (D-060 ruling c). Not in the runtime registry yet.

## Code
`_shared/connectors/sftp.ts`. Shared: `core.ts` (errors → health), `guard.ts` (SSRF: resolve DNS, then block private/link-local/metadata).

## Re-run
```
node --test apps/web/tests/connectors/sftp.test.ts
node scripts/connectors/certify.mjs
```

## Sign-off
- [ ] CTO reviewed cases and evidence
- [ ] Verified on dev (deployed functions, real run recorded in `connector_runs`)
- [ ] `record_suite_run` + `certify_connector_type('sftp', '1.0.0', '<report commit sha>')` run by service role
