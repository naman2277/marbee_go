# PR: RTM event engine, Phase 1 (D-045)

Branch `claude/rtm-engine` → `main`.

## What this does
External systems POST events to a new `rtm-events` API. Marbee:
1. Validates each event against its registered schema.
2. Maps it to approved message templates (1 event → many messages, with priority and conditions).
3. Personalises the message, checks consent and unsubscribes, and sends Web Push through the existing (frozen) outbox.
4. Records every step.

The `/real-time` page is replaced by a 5-tab console: Overview, Activity (with "Needs attention"), Events, Templates and Settings. Templates use maker–checker approval, with an opt-in self-approval setting.

## Validated on dev (2026-12-10)
- The founder ran SQL 130–134, deployed `rtm-events` with JWT verification off, and set `RTM_WORKER_SECRET` plus the Vault values `rtm_worker_url` and `rtm_worker_key`.
- The worker answered 200.
- A console test event `TEST_PING` was received, validated, mapped, personalised and **delivered to Chrome**.
- Not yet exercised live: an external call to the trigger API with a source key (covered by the integration test), and retries or dead-letter under real provider errors.

## Tests
- SQL (PGlite): 162/162
- Integration: 39/39
- Engine unit tests: 120/120
- `sql:dryrun` passes; build passes.

## Security
- API keys are stored only as SHA-256 hashes and shown once.
- Workspace, environment and source come only from the verified key, never from the request body.
- No secrets in the browser.
- The worker endpoint needs a secret of at least 32 characters, compared in constant time.
- Maker–checker approval on templates. A template's type (marketing/transactional) is locked once a version is approved, which closes a consent bypass.
- Customers are never created from events.
- Payloads are masked unless the member has `customers.read`.

## Risk
Medium. The change is new tables and functions only; existing Web Push code is unchanged. The old `rtm-ingest` function and the sql/51 tables are untouched, but their old screens are replaced.

## Rollback
1. Revert the merge to bring back the old `/real-time` screens.
2. Undeploy `rtm-events` (or remove `RTM_WORKER_SECRET` so the worker refuses all calls).
3. The SQL is additive. The RTM tables can stay, or be dropped following the rollback notes at the top of scripts 130–134.

## Steps after merge (staging/production, when those exist)
1. Run SQL 130 → 134, in order.
2. Deploy `rtm-events` by pasting `supabase/web-deploy/rtm-events.ts`, with **JWT verification OFF**.
3. Set the `RTM_WORKER_SECRET` edge secret (64-character random string).
4. Add Vault secrets `rtm_worker_url` (`https://<project>.supabase.co/functions/v1/rtm-events/worker`) and `rtm_worker_key` (the same secret).
5. In the console, add a source and create an API key.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
