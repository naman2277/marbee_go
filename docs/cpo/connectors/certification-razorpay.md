# Certification — Razorpay (`razorpay`)

Suite version 1.0.0 · run 2026-12-21 · commit `7b51535` (branch `claude/connectors-certified`) · D-060

**Result: 10/10 automated cases PASS locally (Node v26.7.0).**
**Status: NOT certifiable yet — fixture/mock only; live pending.** Do not run `certify_connector_type` for this type.

Tiers: U = unit (pure logic) · L = against a local HTTP server with fault injection · L mock = local mock of the vendor API · fixture = in-memory transport.

| Case | What it proves | Tier | Result |
|---|---|---|---|
| RZ-01 | payments pull: 350 across count/skip pages; test passes and shows test mode | L mock | PASS |
| RZ-02 | paise → rupees exact (no float error), negatives, non-integers → null; notes kept | U + L mock | PASS |
| RZ-03 | wrong secret → red auth, secret never in the message | L mock | PASS |
| RZ-04 | host pinned (config cannot redirect calls); malformed key id → config error | U | PASS |
| RZ-05 | empty resource → 0 rows, done; unknown resource → clear error | L mock | PASS |
| RZ-06 | incremental: re-run from created_at high-water mark fetches only new payments | L mock | PASS |
| RZ-07 | resume after a kill mid-run: continues from saved skip, no gaps | L mock | PASS |
| RZ-08 | webhook: hex HMAC valid accepted; tampered refused; same X-Razorpay-Event-Id → duplicate | U | PASS |
| RZ-09 | 429 / 502 → backoff + Retry-After, then completes | L mock | PASS |
| RZ-10 | re-run → 0 duplicates in the sink (upsert by payment id) | L mock | PASS |

## Live / sandbox
**MOCK-ONLY — live test pending account.** v1 collection API mocked locally. Needs Razorpay test-mode keys in `connectors-sandbox`. Read-only by design. In the runtime registry.

## Code
`_shared/connectors/razorpay.ts`; webhooks via `webhooks.ts` (X-Razorpay-Signature). Shared: `core.ts` (errors → health), `guard.ts` (SSRF: resolve DNS, then block private/link-local/metadata).

## Re-run
```
node --test apps/web/tests/connectors/razorpay.test.ts
node scripts/connectors/certify.mjs
```

## Sign-off
- [ ] CTO reviewed cases and evidence
- [ ] Verified on dev (deployed functions, real run recorded in `connector_runs`)
- [ ] `record_suite_run` + `certify_connector_type('razorpay', '1.0.0', '<report commit sha>')` run by service role
