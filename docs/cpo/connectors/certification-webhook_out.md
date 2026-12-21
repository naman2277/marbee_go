# Certification — Outbound webhook (`webhook_out`)

Suite version 1.0.0 · run 2026-12-21 · commit `7b51535` (branch `claude/connectors-certified`) · D-060

**Result: 10/10 automated cases PASS locally (Node v26.7.0).**
**Status: ready to certify after dev verification** (deploy + SQL on dev, then CTO sign-off below).

Tiers: U = unit (pure logic) · L = against a local HTTP server with fault injection · L mock = local mock of the vendor API · fixture = in-memory transport.

| Case | What it proves | Tier | Result |
|---|---|---|---|
| WO-01 | happy path: receiver gets a signed event it can verify with the same code | L | PASS |
| WO-02 | receiver 5xx → retry with backoff, then delivered on a later attempt | L | PASS |
| WO-03 | 429 with Retry-After: next attempt scheduled after the server-given delay | L | PASS |
| WO-04 | receiver hangs → times out (amber/retry), never blocks the worker | L | PASS |
| WO-05 | 410 / 400 → no retry, straight to DLQ | L | PASS |
| WO-06 | after max attempts a transient failure goes to DLQ; replay delivers exactly once | L | PASS |
| WO-07 | SSRF: private IPs, metadata, internal names, embedded creds, DNS → private all refused | U | PASS |
| WO-08 | payload over 256 KB refused before sending | U | PASS |
| WO-09 | idempotency: push of N rows uses stable per-row event ids; a re-run sends the same ids | L | PASS |
| WO-10 | Unicode payload: signature computed over exact UTF-8 bytes; secret never in errors | U+L | PASS |

## Live / sandbox
Local receiver (real HTTP server in the test). Sandbox tier = deployed `connector-worker` on dev, not yet run.

## Code
`_shared/connectors/webhooks.ts`, SQL 161 outbox. Shared: `core.ts` (errors → health), `guard.ts` (SSRF: resolve DNS, then block private/link-local/metadata).

## Re-run
```
node --test apps/web/tests/connectors/webhook-out.test.ts
node scripts/connectors/certify.mjs
```

## Sign-off
- [ ] CTO reviewed cases and evidence
- [ ] Verified on dev (deployed functions, real run recorded in `connector_runs`)
- [ ] `record_suite_run` + `certify_connector_type('webhook_out', '1.0.0', '<report commit sha>')` run by service role
