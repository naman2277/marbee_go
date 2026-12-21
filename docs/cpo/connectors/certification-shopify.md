# Certification — Shopify (`shopify`)

Suite version 1.0.0 · run 2026-12-21 · commit `7b51535` (branch `claude/connectors-certified`) · D-060

**Result: 10/10 automated cases PASS locally (Node v26.7.0).**
**Status: NOT certifiable yet — fixture/mock only; live pending.** Do not run `certify_connector_type` for this type.

Tiers: U = unit (pure logic) · L = against a local HTTP server with fault injection · L mock = local mock of the vendor API · fixture = in-memory transport.

| Case | What it proves | Tier | Result |
|---|---|---|---|
| SH-01 | customers pull: all 600 across pages, store test passes | L mock | PASS |
| SH-02 | orders pull: status=any, amount and customer email derived | L mock | PASS |
| SH-03 | products pull: Unicode titles intact | L mock | PASS |
| SH-04 | bad / revoked token → red, clear reason, token not leaked; shop domain pinned to *.myshopify.com | L mock | PASS |
| SH-05 | webhook HMAC (X-Shopify-Hmac-Sha256, base64 of raw body): valid accepted, tampered refused | U | PASS |
| SH-06 | webhook retries with the same X-Shopify-Webhook-Id are deduped | U | PASS |
| SH-07 | 5,000 orders via page_info cursor (no filters with page_info); resume after a kill | L mock | PASS |
| SH-08 | 429 leaky bucket: honours Retry-After 2.0 s and continues; slows down near the call limit | L mock | PASS |
| SH-09 | push: add tags to customers (merged with existing, idempotent on re-run, bad rows rejected) | L mock | PASS |
| SH-10 | incremental: re-run from updated_at high-water mark fetches only changed rows; 0 duplicates | L mock | PASS |

## Live / sandbox
**MOCK-ONLY — live test pending account.** Shopify Admin REST mocked locally. Needs a Shopify Partner dev store + Admin token in `connectors-sandbox`. In the runtime registry since aaf28a3.

## Code
`_shared/connectors/shopify.ts`. Shared: `core.ts` (errors → health), `guard.ts` (SSRF: resolve DNS, then block private/link-local/metadata).

## Re-run
```
node --test apps/web/tests/connectors/shopify.test.ts
node scripts/connectors/certify.mjs
```

## Sign-off
- [ ] CTO reviewed cases and evidence
- [ ] Verified on dev (deployed functions, real run recorded in `connector_runs`)
- [ ] `record_suite_run` + `certify_connector_type('shopify', '1.0.0', '<report commit sha>')` run by service role
