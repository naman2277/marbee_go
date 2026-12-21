# Certification — Database — Postgres / MySQL (`database`)

Suite version 1.0.0 · run 2026-12-21 · commit `7b51535` (branch `claude/connectors-certified`) · D-060

**Result: 10/10 automated cases PASS locally (Node v26.7.0).**
**Status: NOT certifiable yet — fixture/mock only; live pending.** Do not run `certify_connector_type` for this type.

Tiers: U = unit (pure logic) · L = against a local HTTP server with fault injection · L mock = local mock of the vendor API · fixture = in-memory transport.

| Case | What it proves | Tier | Result |
|---|---|---|---|
| DB-01 | Postgres (real engine): 2,500 rows in 1,000-row keyset pages; test passes; Unicode + numeric + json intact | L PGlite | PASS |
| DB-02 | 600 rows sharing one updated_at across page boundaries: no gaps, no repeats (keyset on cursor + key) | L PGlite | PASS |
| DB-03 | wrong password → red auth, password never in the message; unknown database → not_found | L PGlite | PASS |
| DB-04 | SSRF: hosts resolving to private / metadata / loopback refused before connecting | U | PASS |
| DB-05 | empty table → success with 0 rows; missing table / column → not_found with a clear reason | L PGlite | PASS |
| DB-06 | resume after a kill: continue from the saved (cursor, key) with nothing lost | L PGlite | PASS |
| DB-07 | identifiers: injection attempts in table / column / cursor / schema refused; never reaches the database | U | PASS |
| DB-08 | every read runs in START TRANSACTION READ ONLY — a write in that mode is refused by Postgres | L PGlite | PASS |
| DB-09 | MySQL dialect: backtick quoting, ? placeholders, keyset compare, LIMIT; connection string parsed | U fixture | PASS |
| DB-10 | incremental re-run: only changed rows come back; sink has 0 duplicates | L PGlite | PASS |

## Live / sandbox
**FIXTURE-ONLY — live test pending spike.** The Postgres half runs against a real Postgres engine (PGlite) through the driver interface; MySQL is checked at SQL-shape level only. The edge network driver depends on the SFTP/MySQL spike; NOT in the runtime registry yet.

## Code
`_shared/connectors/database.ts`. Shared: `core.ts` (errors → health), `guard.ts` (SSRF: resolve DNS, then block private/link-local/metadata).

## Re-run
```
node --test apps/web/tests/connectors/database.test.ts
node scripts/connectors/certify.mjs
```

## Sign-off
- [ ] CTO reviewed cases and evidence
- [ ] Verified on dev (deployed functions, real run recorded in `connector_runs`)
- [ ] `record_suite_run` + `certify_connector_type('database', '1.0.0', '<report commit sha>')` run by service role
