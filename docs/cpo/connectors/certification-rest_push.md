# Certification — REST API — push (`rest_push`)

Suite version 1.0.0 · run 2026-12-21 · commit `837815f` (branch `claude/connectors-certified`) · D-060

**Result: 10/10 automated cases PASS locally (Node v26.7.0).**
**Status: ready to certify after dev verification** (deploy + SQL on dev, then CTO sign-off below).

Tiers: U = unit (pure logic) · L = against a local HTTP server with fault injection · L mock = local mock of the vendor API · fixture = in-memory transport.

| Case | What it proves | Tier | Result |
|---|---|---|---|
| PU-01 | happy path: batch POST with wrap key, auth header and idempotency key | L | PASS |
| PU-02 | per-row mode with PUT: one request per row, idempotency key per row index | L | PASS |
| PU-03 | bad credentials → whole push fails red (auth), not row-by-row | L | PASS |
| PU-04 | receiver timeout → retried with backoff, then rows reported failed (amber), run continues | L | PASS |
| PU-05 | empty input sends nothing | U | PASS |
| PU-06 | 10k rows chunked under the byte limit; oversize single row rejected | L | PASS |
| PU-07 | row-level 4xx errors from the API are mapped back to the right rows | L | PASS |
| PU-08 | SSRF: private / metadata push targets refused before any request | U | PASS |
| PU-09 | retry after a 5xx re-sends the same idempotency key, so the receiver can dedupe | L | PASS |
| PU-10 | 429 → honours Retry-After then succeeds; Unicode bodies sent byte-exact | L | PASS |

## Live / sandbox
Local fault-injecting API server. Sandbox tier = deployed worker on dev, not yet run.

## Code
`_shared/connectors/rest.ts`. Shared: `core.ts` (errors → health), `guard.ts` (SSRF: resolve DNS, then block private/link-local/metadata).

## Re-run
```
node --test apps/web/tests/connectors/rest.test.ts
node scripts/connectors/certify.mjs
```

## Sign-off
- [ ] CTO reviewed cases and evidence
- [ ] Verified on dev (deployed functions, real run recorded in `connector_runs`)
- [ ] `record_suite_run` + `certify_connector_type('rest_push', '1.0.0', '<report commit sha>')` run by service role
