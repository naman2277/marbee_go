# Certification — Inbound webhook (`webhook_in`)

Suite version 1.0.0 · run 2026-12-21 · commit `837815f` (branch `claude/connectors-certified`) · D-060

**Result: 10/10 automated cases PASS locally (Node v26.7.0).**
**Status: ready to certify after dev verification** (deploy + SQL on dev, then CTO sign-off below).

Tiers: U = unit (pure logic) · L = against a local HTTP server with fault injection · L mock = local mock of the vendor API · fixture = in-memory transport.

| Case | What it proves | Tier | Result |
|---|---|---|---|
| WI-01 | happy path: signed JSON event accepted and stored once | U | PASS |
| WI-02 | HMAC: valid passes, wrong secret / tampered body / missing header refused 401 | U | PASS |
| WI-03 | replay: signature older/newer than 5 minutes refused | U | PASS |
| WI-04 | duplicate event id is accepted once, then reported as duplicate (no double insert) | U | PASS |
| WI-05 | secret missing → 409; old secret refused after rotation | U | PASS |
| WI-06 | body over 1 MB refused 413 before verification | U | PASS |
| WI-07 | malformed JSON / invalid UTF-8 refused 400; Hindi + emoji round-trip intact | U | PASS |
| WI-08 | rate limit: 61st request in a minute from one endpoint gets 429 | U | PASS |
| WI-09 | isolation: unknown / paused / malformed endpoint ids get the same 404; events keyed by connector | U + SQL 161 | PASS |
| WI-10 | schema drift on payload: new / missing / renamed fields detected against the saved mapping | U | PASS |

## Live / sandbox
Local only (no vendor). Sandbox tier = deployed `connector-hook` on dev, not yet run.

## Code
`_shared/connectors/webhooks.ts`, `hook-handler.ts`, SQL 161 (`connector_record_inbound`). Shared: `core.ts` (errors → health), `guard.ts` (SSRF: resolve DNS, then block private/link-local/metadata).

## Re-run
```
node --test apps/web/tests/connectors/webhook-in.test.ts
node scripts/connectors/certify.mjs
```

## Sign-off
- [ ] CTO reviewed cases and evidence
- [ ] Verified on dev (deployed functions, real run recorded in `connector_runs`)
- [ ] `record_suite_run` + `certify_connector_type('webhook_in', '1.0.0', '<report commit sha>')` run by service role
