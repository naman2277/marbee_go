# Certification — WooCommerce (`woocommerce`)

Suite version 1.0.0 · run 2026-12-21 · commit `7b51535` (branch `claude/connectors-certified`) · D-060

**Result: 10/10 automated cases PASS locally (Node v26.7.0).**
**Status: NOT certifiable yet — fixture/mock only; live pending.** Do not run `certify_connector_type` for this type.

Tiers: U = unit (pure logic) · L = against a local HTTP server with fault injection · L mock = local mock of the vendor API · fixture = in-memory transport.

| Case | What it proves | Tier | Result |
|---|---|---|---|
| WC-01 | customers pull: 1,050 across 11 pages; store test passes; Unicode intact | L mock | PASS |
| WC-02 | orders: status=any, amount + billing email derived, modified_after incremental | L mock | PASS |
| WC-03 | bad key/secret → red auth, secret not in message; missing secret → config | L mock | PASS |
| WC-04 | store URL: http refused, credentials in URL refused, private / metadata hosts blocked by SSRF guard | U | PASS |
| WC-05 | empty store / non-list response → 0 rows or clear invalid_data error | L mock | PASS |
| WC-06 | resume: stop after page 3, continue from the saved page with no gaps or repeats | L mock | PASS |
| WC-07 | webhook: X-WC-Webhook-Signature (base64 HMAC of raw body) valid accepted, tampered refused | U | PASS |
| WC-08 | 429 / 503 → waits (Retry-After) and continues; no rows lost | L mock | PASS |
| WC-09 | push: order note added once (idempotent re-run), bad rows rejected, unknown order reported | L mock | PASS |
| WC-10 | re-run full pull → 0 duplicates in the sink (upsert by id) | L mock | PASS |

## Live / sandbox
**MOCK-ONLY — live test pending account.** WC REST v3 mocked locally (Basic auth, X-WP-TotalPages, notes). Needs a test WordPress + WooCommerce store (e.g. InstaWP free) in `connectors-sandbox`. In the runtime registry.

## Code
`_shared/connectors/woocommerce.ts`; webhooks via `webhooks.ts` (X-WC-Webhook-Signature). Shared: `core.ts` (errors → health), `guard.ts` (SSRF: resolve DNS, then block private/link-local/metadata).

## Re-run
```
node --test apps/web/tests/connectors/woocommerce.test.ts
node scripts/connectors/certify.mjs
```

## Sign-off
- [ ] CTO reviewed cases and evidence
- [ ] Verified on dev (deployed functions, real run recorded in `connector_runs`)
- [ ] `record_suite_run` + `certify_connector_type('woocommerce', '1.0.0', '<report commit sha>')` run by service role
