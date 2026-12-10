# PR: RTM event engine, Phase 1 (D-045)

Branch `claude/rtm-engine` → `main`.

## What this does
External systems POST events to a new `rtm-events` API. Marbee:
1. Validates each event against its registered schema.
2. Maps it to approved message templates (1 event → many messages, with priority and conditions).
3. Personalises the message, checks consent and unsubscribes, and sends Web Push through the existing (frozen) outbox.
4. Records every step.

**Per-source IP allowlist** (sql/135): each source can list the IP addresses or ranges allowed to call with its keys, on top of the key. Other IPs get `403 IP_NOT_ALLOWED`. It is checked before the body is read (45 s cache) and again in SQL at ingest. Only admins can change it, every change is audited, and wide ranges or lockouts need a confirm.

**Template authoring:** editors and device previews for all six channels; only Web Push sends today. Each template keeps a sample **request**; personalisation offers only its fields (`event.email`, `event.mobile`, `event.eventName`, `event.payload.x` …), with format and fallback options. A condition builder shows text or hides a whole block (button, image, chip) based on any of them.

**Direct contacts** (sql/136): a request may carry `email`, `mobile` and `token`. No customer is needed: a `token` sends Web Push to exactly that browser; email/mobile are used by those channels once they go live. Customers are still never created; when one matches, its consent and exclusions apply. Verified on dev 2026-12-11: SQL 136 run, rtm-events redeployed, a token-only test event delivered a push with no customer.

The `/real-time` page is replaced by a 5-tab console: Overview, Activity (with "Needs attention"), Events, Templates and Settings. Templates use maker–checker approval, with an opt-in self-approval setting.

## Validated on dev (2026-12-10)
- The founder ran SQL 130–134, deployed `rtm-events` with JWT verification off, and set `RTM_WORKER_SECRET` plus the Vault values `rtm_worker_url` and `rtm_worker_key`.
- The worker answered 200.
- A console test event `TEST_PING` was received, validated, mapped, personalised and **delivered to Chrome**.
- Not yet exercised live: an external call to the trigger API with a source key (covered by the integration test), and retries or dead-letter under real provider errors.

## Tests
- SQL (PGlite): 237/237 (includes IP allowlist: RLS/tenant isolation, permissions, validation, audit, fail-closed, aggregation)
- Integration: 63/63 (includes a spoofed X-Forwarded-For being ignored; an allowed IP passing end to end; a denied call getting 403 with nothing stored; token-only Web Push with no customer, only that device, unknown and other-workspace tokens refused, exclusions via the token's customer, per-device limit, `event.*` personalisation)
- Engine unit tests: 170/170 (includes and/or/not/contains/else-if conditions, show/hide blocks, every channel); IP helper + gate: 91/91
- `sql:dryrun` passes; build passes.

## Security
- API keys are stored only as SHA-256 hashes and shown once.
- Workspace, environment and source come only from the verified key, never from the request body.
- No secrets in the browser.
- The worker endpoint needs a secret of at least 32 characters, compared in constant time.
- Maker–checker approval on templates. A template's type (marketing/transactional) is locked once a version is approved, which closes a consent bypass.
- Customers are never created from events. A push token is looked up only inside the key's workspace and environment, and is never exposed to templates or screens (masked label only). Request contacts are cleared after 30 days.
- Payloads are masked unless the member has `customers.read`.
- IP allowlist: the client IP comes only from the proxy header chosen after the dev check (`RTM_TRUSTED_IP_HEADER`), never from the caller-controlled left of `X-Forwarded-For`. Private or loopback results are never trusted. With no trusted IP, restricted sources fail closed. IPs are personal data: they are masked for non-admins and cleared after 30 days.

## Risk
Medium. The change is new tables and functions only; existing Web Push code is unchanged. The old `rtm-ingest` function and the sql/51 tables are untouched, but their old screens are replaced.

## Rollback
1. Revert the merge to bring back the old `/real-time` screens.
2. Undeploy `rtm-events` (or remove `RTM_WORKER_SECRET` so the worker refuses all calls).
3. The SQL is additive. The RTM tables can stay, or be dropped following the rollback notes at the top of scripts 136 → 130.

## Steps after merge (staging/production, when those exist)
1. Run SQL 130 → 136, in order.
2. Deploy `rtm-events` by pasting `supabase/web-deploy/rtm-events.ts`, with **JWT verification OFF**.
3. Set the `RTM_WORKER_SECRET` edge secret (64-character random string).
4. Add Vault secrets `rtm_worker_url` (`https://<project>.supabase.co/functions/v1/rtm-events/worker`) and `rtm_worker_key` (the same secret).
5. In the console, add a source and create an API key.
6. IP check, once per platform: set the secret `RTM_IP_DEBUG=1`. Send one test call with the header `X-Forwarded-For: 1.2.3.4`. In the function logs, read the line `rtm ip debug` and pick the header that shows your real IP and not 1.2.3.4. Set `RTM_TRUSTED_IP_HEADER` to that header, then delete `RTM_IP_DEBUG`. Until this is set, only sources that have an allowlist are refused. Dev result (2026-12-10): `cf-connecting-ip`; use the same on prod and re-check once.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
