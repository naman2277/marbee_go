# Certification — Zoho CRM (`zoho_crm`)

Suite version 1.0.0 · run 2026-12-21 · commit `7b51535` (branch `claude/connectors-certified`) · D-060

**Result: 10/10 automated cases PASS locally (Node v26.7.0).**
**Status: NOT certifiable yet — fixture/mock only; live pending.** Do not run `certify_connector_type` for this type.

Tiers: U = unit (pure logic) · L = against a local HTTP server with fault injection · L mock = local mock of the vendor API · fixture = in-memory transport.

| Case | What it proves | Tier | Result |
|---|---|---|---|
| ZO-01 | Leads pull: 2,600 records (page 1–10, then page_token); test shows the org; Unicode intact | L mock | PASS |
| ZO-02 | token: one refresh per run (cached); expired token → refreshed once and the call retried | L mock | PASS |
| ZO-03 | bad refresh token (Zoho 200 + {error}) → red auth; secrets never in the message; missing → config | L mock | PASS |
| ZO-04 | hosts pinned per data centre (India default); api_domain from Zoho ignored; bad module/DC refused | U + L mock | PASS |
| ZO-05 | empty module (204) and nothing modified (304) → 0 rows, done | L mock | PASS |
| ZO-06 | resume after a kill inside the page_token range: no gaps, no repeats | L mock | PASS |
| ZO-07 | incremental: If-Modified-Since = last Modified_Time; only changed records come back | L mock | PASS |
| ZO-08 | push upsert: 250 rows in 3 calls of ≤100, duplicate check on Email, row errors mapped; re-run updates | L mock | PASS |
| ZO-09 | 429 rate limit → waits Retry-After, continues, nothing lost | L mock | PASS |
| ZO-10 | re-run → 0 duplicates in the sink (upsert by record id) | L mock | PASS |

## Live / sandbox
**MOCK-ONLY — live test pending account.** Accounts token endpoint + CRM v6 mocked locally. Needs a Zoho CRM free org (India DC) + self-client refresh token. In the runtime registry.

## Code
`_shared/connectors/zoho-crm.ts`. Shared: `core.ts` (errors → health), `guard.ts` (SSRF: resolve DNS, then block private/link-local/metadata).

## Re-run
```
node --test apps/web/tests/connectors/zoho-crm.test.ts
node scripts/connectors/certify.mjs
```

## Sign-off
- [ ] CTO reviewed cases and evidence
- [ ] Verified on dev (deployed functions, real run recorded in `connector_runs`)
- [ ] `record_suite_run` + `certify_connector_type('zoho_crm', '1.0.0', '<report commit sha>')` run by service role
