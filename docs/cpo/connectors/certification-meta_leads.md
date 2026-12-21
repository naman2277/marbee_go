# Certification — Meta Lead Ads (`meta_leads`)

Suite version 1.0.0 · run 2026-12-21 · commit `7b51535` (branch `claude/connectors-certified`) · D-060

**Result: 10/10 automated cases PASS locally (Node v26.7.0).**
**Status: NOT certifiable yet — fixture/mock only; live pending.** Do not run `certify_connector_type` for this type.

Tiers: U = unit (pure logic) · L = against a local HTTP server with fault injection · L mock = local mock of the vendor API · fixture = in-memory transport.

| Case | What it proves | Tier | Result |
|---|---|---|---|
| ML-01 | pull 2 forms: 450 leads flattened (multi-values joined, names normalised, Unicode); test lists page + forms | L mock | PASS |
| ML-02 | appsecret_proof = HMAC-SHA256(token, app secret) on every call | L mock | PASS |
| ML-03 | expired token (code 190) → red auth "reconnect", token never in the message | L mock | PASS |
| ML-04 | Graph host pinned; form ids must be numeric; missing token → config | U | PASS |
| ML-05 | form with no leads → 0 rows, no error; unknown form → not_found | L mock | PASS |
| ML-06 | cursor paging (after) + resume after a kill: no gaps, no repeats | L mock | PASS |
| ML-07 | incremental: next run filters time_created > newest seen per form; only new leads | L mock | PASS |
| ML-08 | webhook: X-Hub-Signature-256 valid/tampered; GET handshake echoes challenge only with the verify token | U | PASS |
| ML-09 | leadgen event → lead fetched and flattened; deleted lead / bad id rejected, not crashed | L mock | PASS |
| ML-10 | Graph rate limit (code 17 / 4) → backoff then continue; re-run → 0 duplicates in the sink | L mock | PASS |

## Live / sandbox
**MOCK-ONLY — live test pending account.** Graph API mocked locally. Needs a Meta developer app, a test Page and the Lead Ads Testing tool. In the runtime registry; webhook → lead fetch via `expandInbound`.

## Code
`_shared/connectors/meta-leads.ts`; webhooks via `webhooks.ts` (X-Hub-Signature-256) + `connector-hook` handshake. Shared: `core.ts` (errors → health), `guard.ts` (SSRF: resolve DNS, then block private/link-local/metadata).

## Re-run
```
node --test apps/web/tests/connectors/meta-leads.test.ts
node scripts/connectors/certify.mjs
```

## Sign-off
- [ ] CTO reviewed cases and evidence
- [ ] Verified on dev (deployed functions, real run recorded in `connector_runs`)
- [ ] `record_suite_run` + `certify_connector_type('meta_leads', '1.0.0', '<report commit sha>')` run by service role
