# Certification — REST API — pull (`rest_pull`)

Suite version 1.0.0 · run 2026-12-21 · commit `837815f` (branch `claude/connectors-certified`) · D-060

**Result: 10/10 automated cases PASS locally (Node v26.7.0).**
**Status: ready to certify after dev verification** (deploy + SQL on dev, then CTO sign-off below).

Tiers: U = unit (pure logic) · L = against a local HTTP server with fault injection · L mock = local mock of the vendor API · fixture = in-memory transport.

| Case | What it proves | Tier | Result |
|---|---|---|---|
| RP-01 | happy path with API key / Bearer / Basic: each auth mode sends the right credential | L | PASS |
| RP-02 | OAuth2 client credentials: token fetched, cached, refreshed once on 401 | L | PASS |
| RP-03 | bad credentials → auth error (red), no retry storm, secret not in message | L | PASS |
| RP-04 | host down / hanging → timeout or network error after bounded retries (amber) | L | PASS |
| RP-05 | empty source → success with 0 rows, done, no error | L | PASS |
| RP-06 | 50k rows across page / offset / cursor / Link pagination, and resume after a mid-run kill | L | PASS |
| RP-07 | schema drift: new / missing / renamed columns detected from discovered columns | L | PASS |
| RP-08 | malformed JSON / wrong records path / non-object records → clear errors and row rejects | L | PASS |
| RP-09 | incremental cursor: re-run fetches only newer records; sink sees 0 duplicates | L | PASS |
| RP-10 | 429 with Retry-After → waits as told, resumes, no data lost | L | PASS |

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
- [ ] `record_suite_run` + `certify_connector_type('rest_pull', '1.0.0', '<report commit sha>')` run by service role
