# Marbee MCP server for ChatGPT and Claude, on one campaign tool layer shared with Buddy AI

Date: 2026-12-09 · Owner: CTO (AI integration) · Decision: **D-043** · Priority: **P2 (post-launch)**
Verdict: **APPROVE WITH CONDITIONS**. This is a plan only. No feature code is written until the founder
approves this spec **and** condition (a) below is met.

Labels used: *verified* (seen in code, docs or the vendor's page on 2026-12-09) · *assumption* ·
*recommendation* · *estimate*.

---

## 1. PROBLEM

The founder's idea (2026-12-09): marketers already work in ChatGPT and Claude, and they should be able to build
Marbee campaigns from there, for example: "Build a win-back push for people who haven't bought in 60 days".
Marbee's own assistant, **Buddy AI**, should be able to do the same inside the app.

What exists today (*verified*):

| Area | Today | Where |
|---|---|---|
| Buddy AI | A chat that can **only talk**. The browser counts rows in 7 tables (`getLiveCrmStats`), pastes the counts into a system prompt, and makes one text call through `ai-gateway`. There are no tools, no actions and no tool calling. When no AI key is set, it falls back to a keyword-matching "context engine" in the browser. | `apps/web/src/lib/ai-crm-context.ts` (`executeIntelligentReasoning`), `components/ai/AiAgentSidebar.tsx`, `pages/AiAssistantPage.tsx` |
| AI gateway | One edge function makes every app LLM call. It checks the user, picks the key (tenant's sealed key, else Marbee's key metered against AI credits) and rate-limits 40 calls per minute per user (per isolate). It sends text only; `_shared/llm.ts` has no tool-calling support. | `supabase/functions/ai-gateway`, `_shared/llm.ts` (D-018) |
| Campaigns | A campaign is a `journeys` row with `settings.journey_type = 'campaign'`. Its work runs as `data_jobs` workflows (`campaign_id`, sql/82). The browser creates and edits campaigns with direct table writes under RLS. | `apps/web/src/lib/campaigns.ts` (`createCampaign`, `updateCampaign`) |
| Campaign send path | Being built in another session (not merged). PR #15 covers the launch flow (D-029/D-033). PR #16 is Phase B: the server approval gate (`set_campaign_approval`, `start_campaign_send`, `protect_run_send_authorization`, sql/101). After those come the delivery lifecycle (sql/105–118) and one server engine (D-032). Of the workflow steps, **17 still have no server code and block the run** (D-041, `NOT_ON_SERVER_YET`). They include Audience, Email/SMS/WhatsApp, AI steps and Webhook. | branches `claude/campaign-launch-flow`, `claude/campaign-send-phase-b`, `claude/workflow-v2-foundation` |
| Audiences | Cohorts (sql/64) and legacy audiences (sql/25) exist, but cohort membership is worked out **in the browser** over at most 1,000 rows (TD-31). The only server-side count is `web_push_audience_count` for push subscribers (sql/97). | `lib/cohorts/`, `supabase/sql/97` |
| Permissions | RBAC slugs include `journeys.read`, `journeys.write`, `journeys.publish`, `customers.read`, `reporting.read` and `content.manage`. They are checked by `user_has_permission()`. | `supabase/sql/37` |
| Audit | The `audit_logs` table (tenant, env, user, action, resource, metadata) is already used by `ai-gateway`. | `supabase/sql/01`, `ai-gateway/index.ts` |

So two things are missing: a **server-side, permission-checked set of campaign actions** that an AI can call,
and a **secure way for ChatGPT and Claude to sign a Marbee user in**.

## 2. RECOMMENDATION

Build **one server-side campaign tool layer** with two front doors:

1. **Buddy AI** (in the app, using the user's normal Marbee session).
2. **A remote MCP server** (Streamable HTTP, hosted as a Supabase edge function). ChatGPT and Claude connect to
   it with **per-user OAuth 2.1**. The authorization server is **Supabase Auth's OAuth 2.1 server** (beta, free).

v1 is **reads and drafts only**. Nothing an AI calls can send, launch, approve, cancel or delete. Approval and
launch stay a human click inside Marbee, behind the server gate the campaign session is building (D-029/D-030).

Order: **after** the campaign send path is stable (condition a), and after launch (P2).

## 3. WHY

- **One tool layer, two doors.** The tool logic is written once and the security rules are enforced once, in
  Postgres. Buddy and MCP can't drift apart, and Buddy finally gets real actions instead of only text.
- **₹0 extra infra.** When a marketer uses ChatGPT or Claude, their own subscription pays for the AI reasoning.
  Marbee only runs cheap database calls. Buddy keeps using `ai-gateway` and AI credits (D-015/D-018), so nothing
  new is billed.
- **Drafts are safe; sends are not.** An AI can be tricked by text it reads (prompt injection). If the worst it
  can do is make a draft that a human must approve, the risk is small and recoverable.
- **Waiting is right.** An AI that drafts campaigns the engine can't send yet only produces "Can't send" drafts
  and support tickets. The send path is the product; this is a growth channel on top of it.

## 4. PRODUCT DESIGN

### 4.1 User journeys

**A. Marketer in ChatGPT or Claude (first time)**
1. Adds the "Marbee" app (ChatGPT) or connector (Claude). Before the directory listing, it is added by URL as a
   custom connector.
2. A sign-in window opens on Marbee: the normal Marbee login, then a **Connect screen** (§4.2).
3. Picks the workspace and environment, sees what the AI will be allowed to do, and clicks **Allow**.
4. Back in the chat: "Find people who added to cart but didn't buy in the last 7 days and draft a web push for
   them." The AI calls `list_audiences`, then `preview_audience_size` ("4,210 people, 3,870 with push on"),
   writes the copy itself, then calls `create_campaign_draft` and `set_campaign_content`.
5. The AI replies with an **"Open in Marbee to review"** link. Nothing has been sent.
6. In Marbee, the campaign shows **Draft** with a badge "Drafted by ChatGPT for Asha". The usual approval and
   launch flow applies (D-029/D-030/D-033).

**B. Marketer in Marbee (Buddy)**: the same requests in the Buddy sidebar, with the same tools. Results show as
cards (audience size, draft created → Open) instead of plain text.

**C. Workspace admin**: **Settings → Connected AI apps** lists every connection (person, app, workspace,
permissions, last used, calls today). Admins can disconnect one connection or all of them; every member can
disconnect their own.

### 4.2 Screens

| Screen | Route | Contents | States |
|---|---|---|---|
| Connect (OAuth consent) | `/oauth/consent` (SPA, must match the Supabase "authorization path") | App name and icon (from the registered client), "wants to access Marbee as **you**"; workspace picker (only workspaces where the user is an active member); environment picker; permission list in plain words: "See campaigns, audiences (counts only) and reports" plus "Create and edit **draft** campaigns" (checkbox, on by default when the user has `journeys.write`); the fixed line "It can never send, launch or approve a campaign"; Allow / Cancel. | loading · not signed in (→ login, then back) · no workspace · redirect URI not on the allow-list ("This app isn't allowed to connect to Marbee") · error |
| Connected AI apps | `/settings/ai-connections` | A table of person, app, workspace/env, permissions, connected on, last used, calls (24 h), and Disconnect. Admins see everyone; members see their own. "Disconnect all" for admins, with an in-app confirm dialog (no browser pop-ups, as in the web push campaigns UI). | empty ("No AI apps connected yet. How to connect ChatGPT or Claude →") · list · revoked rows greyed for 30 days |
| Draft badge | campaign list and `/campaigns/:id` header | "Drafted by ChatGPT · Asha · 9 Dec 14:02" (from the audit row). | — |
| Buddy tool cards | Buddy sidebar | Audience size card · Draft created card (Open, Edit) · Report card (KPIs) · Error card in plain words ("You don't have permission to edit campaigns"). | — |

Responsive: the Connect screen must work at 360 px, because ChatGPT and Claude open it in a phone browser too.
Follow `06-design-system.md` (status words, single primary colour).

## 5. TECHNICAL ARCHITECTURE

```
 ChatGPT / Claude (their servers)                Marbee SPA (Buddy sidebar)
        │ OAuth 2.1 (PKCE S256) access token            │ normal Supabase session JWT
        ▼                                               ▼
 mcp.<marbee-domain>  ──(Cloudflare proxy)──►  edge fn `mcp`          edge fn `buddy-chat`
                                               (Streamable HTTP,      (LLM loop via ai-gateway
                                                JSON-RPC, stateless)   helpers + tool calling)
                                                        │                     │
                                                        └──── _shared/tools/ registry ────┘
                                                              (schemas · annotations · permission ·
                                                               rate class · handler)
                                                                         │ calls as the caller's JWT
                                                                         ▼
                                                 Postgres `ai_*` RPCs (business logic + checks)
                                                 ├─ reuse campaign/delivery RPCs from the campaign session
                                                 ├─ ai_connections (who connected what, revocation)
                                                 └─ ai_tool_calls (audit, idempotency, quotas)
 Authorization server: Supabase Auth OAuth 2.1 server (/auth/v1/oauth/*), consent UI = /oauth/consent in the SPA
```

### 5.1 The shared tool layer (one source of truth)

- **`supabase/functions/_shared/tools/`** (*recommendation*): one file per tool. Each tool is
  `{ name, title, description, inputSchema, outputSchema, annotations, permission, scope, rateClass, handler }`.
  The JSON Schemas are what MCP `tools/list` returns and what Buddy's LLM receives. They are the same objects,
  so the two doors cannot drift. Inputs are validated against the schema before the handler runs (unknown fields
  rejected, sizes capped).
- **Handlers are thin.** Each one calls a single Postgres RPC named `ai_<tool>` and shapes the result. The
  business rules (tenant, permission, draft-only, limits, audit, idempotency) live **in SQL**, so they hold even
  if a handler has a bug. Postgres is also where the campaign UI's own rules live.
- **The `ai_*` RPCs reuse the campaign session's functions** rather than re-implementing them. For example, the
  content tool calls `update_campaign_delivery_content` / `configure_campaign_send_step` (sql/112–117), and status
  reads `campaign_delivery_counts`. Where the UI does a write today with a direct table insert
  (`createCampaign`), a server RPC `ai_create_campaign_draft` produces the **same row shape**. The campaign UI can
  later switch to it too. This is coordinated with the campaign session, and none of its files are edited in this
  work.
- **Context object** passed to every handler: `{ db (client carrying the caller's JWT), userId, channel:
  'buddy'|'mcp', connectionId?, clientName? }`. The tenant and environment are **not** in the context as
  free values. Each `ai_*` RPC derives them itself (§6.1).

### 5.2 Door 1: Buddy AI migration

Buddy becomes a server-side tool-using agent. The browser only shows the chat.

1. New edge function **`buddy-chat`**. It authenticates the user (`authenticateUser`), loads tool definitions
   from the registry, and runs the loop: LLM call → tool calls → execute through the registry → back to the LLM.
   The loop stops after at most **6 tool calls per message** and **30 s**. LLM calls reuse `ai-gateway`'s key
   selection and credit metering, moved into a shared module so both functions use it.
2. **Add tool calling to `_shared/llm.ts`** for OpenAI and Claude first (the two default providers). Other
   providers keep text-only mode: Buddy answers but can't act, and says so.
3. `AiAgentSidebar` / `AiAssistantPage` call `buddy-chat` instead of `executeIntelligentReasoning`. They render
   tool results as cards. `getLiveCrmStats` (7 count queries from the browser on every message) is replaced by
   the `get_workspace_info` tool.
4. The keyword "context engine" fallback stays for the no-key case (D-018 rule: AI down ≠ app down).
5. Buddy uses `channel = 'buddy'` and the workspace from the app's current workspace, which is verified as an
   active membership (`resolveTenant`). It uses the same `ai_*` RPCs and the same audit.

### 5.3 Door 2: the remote MCP server

- **Transport:** MCP **Streamable HTTP**, stateless (*recommendation*): every POST carries a JSON-RPC request and
  gets a JSON response. No SSE streams or server sessions are needed for request/response tools, which suits
  edge functions. Methods: `initialize`, `tools/list`, `tools/call`, `ping`.
- **Library:** the official MCP TypeScript SDK, pinned to an exact version (TD-08 rule), in stateless mode
  (*recommendation*). Fallback: a ~250-line hand-written JSON-RPC handler if the SDK doesn't bundle cleanly in
  Supabase's Deno runtime. Decided in the Phase 1 spike.
- **Edge function `mcp`:** `verify_jwt = false` at the platform, because it must return a proper
  `401 + WWW-Authenticate` itself. It verifies the token in code (§6.1).
- **Stable public URL** (*recommendation*): `https://mcp.<marbee-domain>/` proxied by a free Cloudflare Worker to
  `https://<ref>.supabase.co/functions/v1/mcp`. Why: (1) a directory listing and every customer's connection is
  bound to this URL, so it must never change (the same reason as pending item #1, the SDK domain); (2) OAuth
  protected-resource metadata belongs at the origin root
  (`/.well-known/oauth-protected-resource`), which the supabase.co origin can't serve. The function also serves it
  on its own path and points to it from the 401 `WWW-Authenticate: Bearer resource_metadata="…"` header. Claude
  requires that header, and ChatGPT accepts it (*verified*, vendor docs).
- **Protected resource metadata** (RFC 9728): `resource` = the exact MCP URL; `authorization_servers` = the
  Supabase Auth issuer; `scopes_supported` = `campaigns.read`, `campaigns.draft`.
- **Tool annotations** on every tool (both directories check them, *verified*): `title`, `readOnlyHint`,
  `destructiveHint`, `openWorldHint` (always `false`, because tools touch only the user's Marbee workspace), and
  `idempotentHint`.
- **Kill switch:** function secret `MCP_ENABLED`. When it isn't `true`, every call returns 503 "Marbee AI
  connections are paused".

### 5.4 Auth: OAuth 2.1 (what the MCP spec, ChatGPT and Claude require)

**Requirements** (*verified* from the vendors' pages on 2026-12-09):

| Requirement | MCP spec | ChatGPT | Claude |
|---|---|---|---|
| Authorization code + **PKCE S256**, advertised in AS metadata | required | required (`code_challenge_methods_supported` must include S256) | required |
| Protected resource metadata (RFC 9728) | required | `/.well-known/oauth-protected-resource` or the 401 header pointer | **401 `WWW-Authenticate` with `resource_metadata` required**; `resource` must equal the MCP URL; only the first AS is used |
| Client registration | CIMD preferred, DCR allowed | prefers **CIMD**, falls back to **DCR** or a predefined client | `oauth_cimd` or `oauth_dcr` by default; Anthropic-held credentials possible |
| `resource` parameter (RFC 8707) → token `aud` | required | sends `resource=<MCP URL>`; the server must check `iss`, `aud`, `exp` and scopes | — |
| Redirect URI | — | `https://chatgpt.com/connector_platform_oauth_redirect` (with RFC 9207 `iss`) or `https://chatgpt.com/connector/oauth/{id}` | `https://claude.ai/api/mcp/auth_callback`; Claude Code uses `http://localhost:<port>/callback` |
| Refresh | — | — | refreshes on 401 and before expiry; rotate refresh tokens; return `invalid_grant` when dead |

**Options considered:**

| Option | Fit | Cost | Verdict |
|---|---|---|---|
| **A. Supabase Auth OAuth 2.1 server** | Same users and passwords; PKCE; DCR (off by default, can be enabled); consent UI hosted by us; the token is a normal Supabase JWT carrying `client_id`; the custom access token hook runs for OAuth tokens; RLS applies (*verified*, Supabase docs). Gaps: **beta**; CIMD and the RFC 8707 `resource` parameter are **not documented**; no documented revocation endpoint. | ₹0 (free during beta, on all plans) | **Recommended**, subject to a 1-day spike |
| B. Our own small authorization server in an edge function (Supabase login, then opaque tokens hashed in our DB) | Full control over CIMD, `resource`/`aud` and revocation | ₹0, but ~3–4 more dev days, and we own a security-critical component | Fallback only if the spike fails |
| C. Hosted auth (Stytch, WorkOS, Auth0) | Mature MCP support | Paid per MAU beyond free tiers; a second user directory | Rejected (budget, extra vendor) |

**How option A is made safe (recommendation):**

1. **Tenant binding at consent, never from client input.** The Connect screen calls
   `ai_connection_grant(client_id, tenant_id, environment, scopes)` **as the signed-in user**. It checks active
   membership and that the user holds the permissions behind each scope, then stores a row in `ai_connections`.
   Then it calls Supabase `approveAuthorization`. On every MCP call the tenant comes from that row, found by the
   **token's `sub` + `client_id`**. A `tenant_id` in tool arguments doesn't exist in any schema and would be
   rejected.
2. **A restricted database role for AI tokens.** The custom access token hook (v2/52 already stamps
   `tenant_id`/role/perms) is extended. When the token is an OAuth token (has `client_id`), it sets `role =
   'marbee_ai'` and stamps the connection's tenant. `marbee_ai` is a new role with **no table grants**, only
   `EXECUTE` on the `ai_*` RPCs. So if a token leaks or a malicious client registers itself by DCR, the token
   can't use PostgREST to read tables or call the launch/approve/send RPCs. It can do only what the tools can do.
   *To verify in the spike:* that the hook can override `role` for OAuth-issued tokens and PostgREST honours it.
3. **Defence in depth on the send path.** The send/approve/launch/cancel/delete RPCs (`set_campaign_approval`,
   `start_campaign_send`, `send_campaign_delivery`, `cancel_campaign_delivery`, `delete_campaign_delivery`, …)
   get a one-line guard that refuses when the JWT has a `client_id` claim. Coordinated with the campaign session,
   as a separate small SQL script.
4. **Audience check.** Because Supabase doesn't document RFC 8707, the hook sets `aud` to the MCP URL for OAuth
   tokens, and the `mcp` function rejects any token whose `aud`/`iss` don't match. *To verify:* that Supabase
   accepts (or ignores without error) the `resource` parameter ChatGPT sends.
5. **Client registration.** Turn on DCR (both clients fall back to it). Supabase's own advice is to require user
   approval for every client and to check redirect URIs (*verified*). The Connect screen therefore refuses any
   client whose redirect URI isn't on an allow-list: `chatgpt.com/connector_platform_oauth_redirect`,
   `chatgpt.com/connector/oauth/*`, `claude.ai/api/mcp/auth_callback`, and loopback `localhost` (Claude Code /
   MCP Inspector). Later, if Supabase adds CIMD, advertise it and keep DCR for older clients.
6. **Lifetimes and revocation.** Access token 1 h (Supabase default); refresh tokens rotate. Revocation is ours
   and **immediate**: Disconnect sets `ai_connections.revoked_at`, and every call checks the row. Disconnect also
   signs out that OAuth session through the Supabase admin API (*assumption*: per-session sign-out works for
   OAuth sessions; to verify in the spike). Removing a member, suspending a workspace (D-020 `tenant_is_active`)
   or losing a permission takes effect on the next call, because every RPC re-checks.

**Buddy** doesn't use OAuth. It runs with the user's normal session, `channel = 'buddy'`, and the same RPCs. The
`ai_*` RPCs accept either the `marbee_ai` role (tenant from the connection) or `authenticated` (tenant from the
app's verified workspace membership).

## 6. DATABASE & API

All SQL is additive. It goes in the next free numbered script(s) at build time, after the campaign session's
scripts (sql/101–118 exist on its branches today, so expect ~119+). The scripts are written by the CTO and run by
the founder (D-014).

### 6.1 New tables

| Table | Columns (key ones) | RLS |
|---|---|---|
| `ai_connections` | `id`, `tenant_id`, `environment`, `user_id`, `client_id` (Supabase OAuth client), `client_name`, `redirect_host`, `scopes text[]` (`campaigns.read`, `campaigns.draft`), `created_at`, `last_used_at`, `revoked_at`, `revoked_by`; unique (`user_id`, `client_id`, `tenant_id`) where not revoked | Members read their own rows; admins (`access.manage`) read all and can revoke. Insert/update only through `ai_connection_grant` / `ai_connection_revoke` (SECURITY DEFINER, checked). |
| `ai_tool_calls` | `id`, `tenant_id`, `environment`, `user_id`, `connection_id` (null for Buddy), `channel` (`buddy`/`mcp`), `client_name`, `tool`, `idempotency_key`, `args_hash`, `args_redacted jsonb` (≤4 KB), `status` (`ok`/`denied`/`rate_limited`/`invalid`/`error`), `error_code`, `result_ref jsonb` (ids created), `latency_ms`, `created_at`; unique (`tenant_id`, `user_id`, `tool`, `idempotency_key`) | Read with `audit.read`; no client writes (written by the RPCs). Kept 180 days (pg_cron prune). Partitioned monthly only if volume needs it. |

Writes also insert a row into the existing **`audit_logs`** (`resource_type = 'campaign'`,
`metadata.via = 'mcp:ChatGPT'` / `'buddy'`), so AI actions appear in the normal audit trail. That row also drives
the "Drafted by" badge.

### 6.2 Tool catalogue

Common rules for every tool:
- **Tenant/env** come only from the connection (MCP) or the verified workspace (Buddy). No tool accepts them.
- **Permission** = the user's RBAC permission **and** the connection's scope. Both are checked at call time, in
  SQL.
- **Rate limits** are counted in Postgres from `ai_tool_calls`, not in per-isolate memory (the weakness noted in
  TD-14/SEC-11). Classes: **R** = 60/min per user; **W** = 20/min per user and 500/day per workspace;
  **C** (counting) = 10/min per user and 300/day per workspace. Each workspace also has a daily cap of 5,000 tool
  calls (`tenants.settings.ai_tool_daily_cap`), changeable per plan. Over the limit, the tool returns a clear
  "Try again in N seconds" (HTTP 429 for Buddy; an MCP tool error with `isError: true`).
- **Idempotency:** every write tool **requires** `idempotency_key` (8–64 chars). The same key with the same
  arguments within 24 h returns the first result. The same key with different arguments returns an error. Some
  clients may resend without a stable key, so the server also treats an identical `(connection, tool,
  canonical args)` within 10 minutes as a repeat.
- **Output limits:** at most 50 items per list (cursor paging); at most 32 KB per result; free-text fields we
  return are cut to 500 chars and wrapped as data (§7.1). **No customer-level data in v1**: no names, emails,
  phones, device tokens or sample rows. Only counts and aggregates.
- **Errors** say plainly what is wrong and what to do (the Claude directory rejects generic errors, *verified*),
  e.g. "This campaign is Scheduled, so it can't be edited here. Open it in Marbee."

#### v1: read tools (`readOnlyHint: true`, `destructiveHint: false`, `openWorldHint: false`)

| Tool | Input | Output | Permission · scope | Rate |
|---|---|---|---|---|
| `get_workspace_info` | `{}` | `{ workspace_name, environment, you: {name, role}, connection_scopes[], channels: [{channel, can_send: bool, reason?}], limits: {calls_today, daily_cap} }` | any member · `campaigns.read` | R |
| `list_audiences` | `{ query?: string ≤100, kind?: 'cohort'\|'audience'\|'all' = 'all', limit?: 1–50 = 20, cursor?: string }` | `{ items: [{ id, name, kind, description (≤500), last_size?, last_sized_at?, updated_at }], next_cursor? }` | `customers.read` · `campaigns.read` | R |
| `preview_audience_size` | `{ audience_id: uuid, channel?: 'web_push'\|'email'\|'sms'\|'whatsapp' }` | `{ total, reachable: {web_push?, email?, …}, excluded: {no_consent, on_exclusion_list}, is_estimate: bool, computed_at }` (counts only) | `customers.read` · `campaigns.read` | C |
| `list_campaigns` | `{ query?: ≤100, status?: 'draft'\|'scheduled'\|'live'\|'paused'\|'completed'\|'cancelled'\|'archived', limit?: 1–50 = 20, cursor? }` | `{ items: [{ id, name, status, channels[], starts_at?, updated_at, drafted_by_ai: bool, url }], next_cursor? }` | `journeys.read` · `campaigns.read` | R |
| `get_campaign_status` | `{ campaign_id: uuid }` | `{ id, name, status (D-033 words), needs_attention: [{code, message}], audience: {id, name, last_size}, deliveries: [{id, channel, state (D-030 lifecycle), counts: {recipients, sent, failed, suppressed}}], content: {channel, title, body, url}?, next_run_at?, url }` | `journeys.read` · `campaigns.read` | R |
| `get_campaign_report` | `{ campaign_id: uuid, from?: date, to?: date }` (≤90 days) | `{ totals: {sent, delivered, failed, clicks, ctr, conversions?}, by_channel: [...], by_day: [{date, sent, clicks}] (≤90), top_failure_reasons: [{reason, count}] (≤5) }` (aggregates only) | `reporting.read` · `campaigns.read` | R |

#### v1: draft tools (`readOnlyHint: false`, `destructiveHint: false`, `openWorldHint: false`, `idempotentHint: true`)

| Tool | Input | Output | Permission · scope | Rate |
|---|---|---|---|---|
| `create_campaign_draft` | `{ idempotency_key, name: 1–120, description?: ≤2000, channel: 'web_push'\|'email'\|'sms'\|'whatsapp', audience_id?: uuid, starts_at?: datetime, ends_at?: datetime }` | `{ campaign_id, status: 'draft', can_send: bool, warnings: [string], url }` | `journeys.write` · `campaigns.draft` | W |
| `update_campaign_draft` | `{ idempotency_key, campaign_id, expected_updated_at: datetime, changes: { name?, description?, audience_id?, starts_at?, ends_at? } }` | `{ campaign_id, updated_at, warnings[], url }`. Refused unless the campaign is **Draft** and was never launched; refused with "changed since you read it" if `expected_updated_at` is stale. | `journeys.write` · `campaigns.draft` | W |
| `set_campaign_content` (the "generate or rewrite content" tool) | `{ idempotency_key, campaign_id, expected_updated_at, channel, content: { title ≤65, body ≤240, url?: https only, image_url?: https only, buttons?: ≤2 × {label ≤20, url https} } }` (web push v1; email/SMS/WhatsApp shapes added when their send steps exist) | `{ saved: true, preview: {…as the device shows it}, warnings: ["Title is cut after 50 chars on Android", …], url }` | `journeys.write` (+ `content.manage` if saved as a template later) · `campaigns.draft` | W |

**Why "generate content" is a save-and-check tool, not an LLM call.** In ChatGPT or Claude, the host model is
already a strong copywriter, and its reasoning is paid by the customer's own subscription. That is the ₹0 cost
condition. So the model writes the copy, and Marbee **checks and stores** it: lengths, https-only links,
personalisation tokens (the same rules as `push_token_check`, sql/114), and a device preview. In Buddy, the same
tool is called after Buddy's own LLM (metered through `ai-gateway`) writes the copy. A Marbee-side "rewrite with
Marbee AI" tool would spend Marbee AI credits from an external client, so it is **not** in v1 (see §9).

#### v2 (after v1 is stable and the founder confirms)

| Tool | What it does | Hints | Permission · scope |
|---|---|---|---|
| `schedule_campaign` | Sets or changes the start time and delivery schedule on a **draft or approved-but-not-launched** campaign. It **does not launch**: the human still clicks Launch. Changing the schedule of an approved campaign **resets its approval** (server-enforced). | `destructiveHint: false`, `idempotentHint: true` | `journeys.write` · new scope `campaigns.schedule` (opt-in on Connect) |
| `create_audience_draft` (candidate) | Saves a cohort definition the AI wrote, as a draft cohort. | same | `customers.write` · `campaigns.draft` |
| Rich previews (candidate) | An MCP Apps / ChatGPT Apps SDK UI component that shows the device preview inside the chat. | — | — |

#### Never (not in any version without a new decision-log entry)

Send, launch, approve, cancel, pause, delete, export recipients or customer rows, change channel credentials,
change roles or permissions, read the audit log or chat history. These are absent from the tool list **and**
blocked at the database (§5.4 points 2–3).

### 6.3 Endpoints

| Endpoint | Auth | Purpose |
|---|---|---|
| `POST https://mcp.<domain>/` (→ `functions/v1/mcp`) | OAuth access token (Bearer) | MCP Streamable HTTP |
| `GET https://mcp.<domain>/.well-known/oauth-protected-resource` (also served on the function path) | none | RFC 9728 metadata |
| `https://<ref>.supabase.co/.well-known/oauth-authorization-server/auth/v1` | none | Supabase AS metadata (*verified* location) |
| `POST functions/v1/buddy-chat` | app session JWT | Buddy chat with tools |
| `/oauth/consent` (SPA) | signed-in user | Connect screen |
| RPCs `ai_connection_grant`, `ai_connection_revoke`, `ai_connections_list`, `ai_<tool>` × 9 | as caller | see above |

## 7. SECURITY

### 7.1 Threat model: prompt injection (drafts are harmless, sends are not)

Text the AI reads can contain instructions. Sources: customer data fields, event properties, campaign names and
descriptions written by teammates, template text, and web pages or files the user gave the AI in the same chat.

| Threat | Impact if it worked | Controls |
|---|---|---|
| Injected text makes the AI **send or launch** a campaign | High: real messages to real customers | **Not possible in v1**: no such tool exists; the `marbee_ai` role has no grants beyond `ai_*`; the send/approve RPCs refuse OAuth tokens; launch needs a human click in Marbee behind the server approval gate (D-029/D-030). |
| Injected text makes the AI create or alter **drafts** | Low: a wrong draft, visible and reversible | Drafts are labelled "Drafted by <app> for <person>"; every write is in the audit log; edits are refused once a campaign leaves Draft; idempotency limits duplicates; write rate limits cap the flood. |
| **Data exfiltration**: the AI is tricked into reading Marbee data and passing it to another tool in the same chat (e.g. an email connector) | Medium: business data leaves | v1 results contain **no PII**, only counts and aggregates; lists are capped at 50; the user consented to that AI seeing this workspace's campaign data. Documented in the privacy policy (§10). |
| Our own tool output carries injected text back into the AI | Medium | Free text we return (names, descriptions, content) is cut to 500 chars and returned in clearly labelled data fields, never in the `description` of a tool. Tool descriptions are static strings in code, reviewed for injection patterns (a Claude review criterion, *verified*). |
| A malicious client registers by DCR and phishes a user into Allow | Medium | The Connect screen always shows the real app name and redirect host, refuses redirect URIs that aren't allow-listed, defaults to the least scope, and the token is `marbee_ai`-limited. Registered clients are reviewed weekly in the Platform Console (D-016). |
| A stolen access token | Medium | 1 h lifetime; `marbee_ai` role (no table access); `aud`/`iss` checked; instant revocation via `ai_connections`; tokens never logged (§2 rule 4 of the baseline). |
| Cost abuse (a loop calling tools) | Low: DB load | Postgres-counted per-user and per-workspace limits; daily cap; `MCP_ENABLED` kill switch. |
| Cross-tenant access | Critical | Tenant from the connection row only; every `ai_*` RPC filters by it and re-checks membership + `tenant_is_active`; **isolation tests** (tenant A's token vs tenant B's ids → "not found"), as in the SEC-01 tests. |

### 7.2 PII and output limits

v1 returns no customer-level data. Counts below 10 are shown exactly, because a member can already see these
customers in Marbee; nothing about an individual is exposed. If a later version returns sample rows, it needs a
new decision: masked fields, ≤5 rows, `customers.read`, and a privacy-policy update.

### 7.3 Audit, quotas, revocation (summary)

- **Audit:** every call → `ai_tool_calls`; every write → also `audit_logs`. Tokens and full arguments are never
  logged; arguments are redacted (content text is kept for the draft, ≤4 KB).
- **Quotas:** per user per minute, per workspace per day, plus a plan cap. All are counted in Postgres.
- **Revocation:** user or admin Disconnect (immediate); member removal, permission loss and workspace suspension
  (next call); platform kill switch (`MCP_ENABLED`); emergency SQL "revoke all connections"
  (`update ai_connections set revoked_at = now() where revoked_at is null;`), run by the founder.

### 7.4 Checklist items added to `09-security-baseline.md` when built

Isolation test for `ai_*` RPCs; `marbee_ai` role grant audit (no table grants); send-RPC refusal test for OAuth
tokens; redirect allow-list test; rate-limit test; no tokens in logs.

## 8. CHATGPT vs CLAUDE: differences and directory review

| | ChatGPT (Apps SDK; listings are now "plugins") | Claude (Connectors Directory) |
|---|---|---|
| Protocol | Remote MCP over HTTPS at a stable public endpoint (a tunnel is not accepted for public submission) | Remote MCP, Streamable HTTP |
| Client registration | CIMD preferred → DCR → predefined | CIMD or DCR by default; Anthropic can hold client credentials (`oauth_anthropic_creds`), preferred for high-traffic servers |
| Redirect URI | `https://chatgpt.com/connector_platform_oauth_redirect` (when the AS advertises RFC 9207 `iss`) or `https://chatgpt.com/connector/oauth/{id}` | `https://claude.ai/api/mcp/auth_callback`; Claude Code: `http://localhost:<port>/callback` |
| Token checks | Must honour `resource` and check `aud`/`iss`/`exp`/scopes | Refresh on 401 and before expiry; rotate refresh tokens; 10 s timeouts on discovery and token calls |
| Annotations | Explicit `readOnlyHint`, `destructiveHint`, `openWorldHint` on every tool (with written justifications in the form) | `title` on every tool plus `readOnlyHint` / `destructiveHint` as applicable |
| Tool design | Each tool independent, no generic executor | Separate read and write tools; a catch-all `api_request` is rejected; names ≤64 chars |
| Publisher | **OpenAI org verification** in the OpenAI Platform dashboard; name must not include "MCP"/"Plugin"; support contact | Submitted through the Claude.ai admin/directory portal |
| Policies | Published **privacy policy** (data categories, purposes, recipients, retention, user controls); minimum data | Software Directory Policy; public docs by publish date |
| Test access | **Fully featured demo account with sample data**; no sign-up or 2FA barrier for the reviewer | Reviewers may ask for test access |
| Not allowed | Digital-goods commerce, ads | Money transfer, crypto, AI image/video/audio generation |
| Rich UI | Optional Apps SDK components (v2) | Optional MCP Apps (v2) |

Source pages (read 2026-12-09): developers.openai.com/apps-sdk/build/auth,
developers.openai.com/apps-sdk/app-submission-guidelines, claude.com/docs/connectors/building/authentication,
claude.com/docs/connectors/building/review-criteria, supabase.com/docs/guides/auth/oauth-server. These rules
change often, so they are re-read at Phase 6.

**Before listing:** both products let a user add a server **by URL** as a custom connector, so the private beta
(Phase 5) needs no directory approval. ChatGPT needs developer mode or a plan that allows custom connectors
(*assumption*; check the plan rules at Phase 5).

**Demo workspace for reviewers:** a dedicated "Marbee Demo" workspace on production with dummy data only, a
reviewer user with `journeys.read/write` + `reporting.read`, no 2FA, and no live channel credentials, so nothing
can ever send. The founder creates the user; the credentials go only into the review form.

## 9. COST IMPACT

| Item | Cost | Note |
|---|---|---|
| AI reasoning for ChatGPT/Claude users | **₹0 to Marbee** | Runs on the customer's own ChatGPT/Claude subscription |
| Edge function calls (`mcp`, `buddy-chat`) + RPCs | ₹0 | Inside Supabase Pro's included invocations (*estimate*: 2M/month included; even 100 users × 200 calls/day ≈ 0.6M/month) |
| Supabase OAuth 2.1 server | ₹0 now | Free in beta (*verified*). **Risk:** may become paid after beta; re-check before GA, and option B is the exit |
| MAUs | ₹0 | Connected users are existing Marbee users |
| Cloudflare Worker proxy for `mcp.<domain>` | ₹0 | Free tier, 100k requests/day (*estimate*; check) |
| Buddy LLM calls | unchanged | Already metered through `ai-gateway` and AI credits (D-015/D-018); tool calling adds roughly 1–3 extra LLM turns per action (*estimate*) |
| A "rewrite with Marbee AI" tool for external clients | not in v1 | Would spend Marbee credits; needs its own entry |
| Directory listings | ₹0 vendor fees | OpenAI org verification and Anthropic submission are free (*assumption*: verify at Phase 6) |
| Privacy policy / terms | founder's legal cost, if any | Outside infra |

**Effort (*estimate*):** ~9–10 dev days in total, plus 1–2 weeks of calendar time for the beta and reviews.

## 10. SCALABILITY

- Stateless MCP, so any edge-function instance serves any call. There are no sessions to pin.
- The hot path per call: token verify (local JWT check with the project JWKS, *recommendation*: asymmetric keys,
  as Supabase advises) + 1 connection lookup + 1 RPC + 1 audit insert. That is fine to thousands of calls per
  minute on Stage 1–2 compute.
- `preview_audience_size` is the only heavy call. It is limited to class C, and it needs a server-side count
  (below), which must use indexes and the v2 rollups, never full scans per call. It caches the result on the
  audience (`last_size`, `last_sized_at`) for 10 minutes.
- **Dependency:** server-side audience counting doesn't exist for cohorts today (TD-31; the Audience step is one
  of the 17 D-041 steps). The tool reuses whatever server count the campaign engine ships for its Audience step.
  It is **not** built separately here. Until then, v1 can count only `web_push` subscribers
  (`web_push_audience_count`) and legacy audiences with a server refresh.

## 11. RISKS (+ rollback)

| Risk | Likelihood | Mitigation |
|---|---|---|
| Supabase OAuth server (beta) lacks something ChatGPT/Claude need (`resource`, CIMD, role override, revocation) | Medium | 1-day spike first (Phase 1) with a written go/no-go; fallback option B (+3–4 days) |
| Drafts the engine can't send create confusion | Medium | Condition (a); `can_send` + warnings in every draft result; channels without a server send path are labelled "Can't send yet" |
| Directory review rejects or delays | Medium | Private beta by URL first; follow both checklists; demo workspace ready |
| Vendor rules change (fast-moving area) | High | Re-read the vendor pages at Phase 6; the shared layer isolates protocol changes to the `mcp` function |
| Prompt injection finds a write path we missed | Low | No send tools, restricted role, database guards, audit; security review before beta |
| Campaign session changes RPC names or shapes | Medium | Coordinate at build time; `ai_*` RPCs are thin wrappers, so only they change |
| Buddy migration breaks the current chat | Low | The keyword fallback is kept; Buddy is switched behind a feature flag and the old path stays until verified |

**Rollback (each phase is its own PR; SQL only adds):**
1. Set `MCP_ENABLED=false` → MCP returns 503 at once (founder: one function secret).
2. Revoke all connections (one SQL line, §7.3); turn the OAuth server off in the Supabase dashboard.
3. Buddy: flip the flag back to the current text-only path.
4. The `ai_*` objects can stay in place unused or be dropped by a provided script; campaigns and drafts are
   normal rows and are untouched.

## 12. IMPLEMENTATION PLAN (small, testable increments)

| Phase | When | Work | Done when |
|---|---|---|---|
| **0. Gate (condition a)** | after launch | Check the send path is stable: PR #15 + #16 merged and deployed; delivery lifecycle SQL (105–118) on dev and production; **one real campaign sent end-to-end on production**; the steps an AI draft produces (Start, Audience, Filter, Suppression, Web Push send) **run on the server**, so the Audience step is off the D-041 blocked list; no P0 send bug open for 2 weeks | CTO writes a short gate check in `status/`; founder approves this spec |
| **1. Auth spike** | 1 day | On **dev** only: enable the OAuth server + DCR; a bare `/oauth/consent`; a hello-world `mcp` function; connect from Claude.ai (custom connector), Claude Code and ChatGPT developer mode. Verify PKCE S256 metadata, the `resource` → `aud` handling, `role = marbee_ai` via the hook, refresh, per-session sign-out | Go/no-go note: option A or B |
| **2. Shared tool layer + SQL** | 2.5 days | `ai_connections`, `ai_tool_calls`, role `marbee_ai`, the 9 `ai_*` RPCs, send-RPC guards (with the campaign session), `_shared/tools/` registry. Tests: SQL isolation (tenant A vs B), scope × permission matrix, send RPCs refuse OAuth tokens, idempotency, rate limits, schema validation | `npm run build` + tests pass; `/code-review`, `/security-review` |
| **3. Buddy on the tool layer** | 2 days | Tool calling in `_shared/llm.ts` (OpenAI, Claude); `buddy-chat` function; sidebar cards; feature flag; remove the browser `getLiveCrmStats` context | Buddy drafts a web-push campaign on dev end-to-end; nothing sends |
| **4. MCP endpoint + Connect + Connected apps** | 2.5 days | `mcp` function (Streamable HTTP, annotations, 401 metadata header), `/oauth/consent`, `/settings/ai-connections`, "Drafted by" badge, Cloudflare proxy | MCP Inspector passes; Claude and ChatGPT connect on dev and run all 9 tools |
| **5. Private beta** | 1–2 weeks calendar | Founder + 1 design partner via custom connector on production | No security or quality issue for 2 weeks; feedback logged |
| **6. Directory submissions** | founder actions + ~1 day CTO | Privacy policy, terms, public docs page, demo workspace, OpenAI org verification, submissions | Listed in ChatGPT and Claude directories |
| **v2** | later | `schedule_campaign`, `create_audience_draft`, rich previews | own spec addendum |

## 13. ACCEPTANCE CRITERIA

1. In Claude.ai **and** ChatGPT, a user connects with Marbee login + Connect, then lists audiences, previews a
   size, creates a web-push draft with content, and reads a campaign's status and report. Each step returns in
   under 3 s (p95, excluding the AI's own thinking).
2. The draft appears in Marbee as **Draft** with "Drafted by <app> for <person>". It can be launched only by a
   human through the normal approval flow.
3. With an AI token, every send/approve/launch/cancel/delete RPC is refused, and PostgREST table reads/writes are
   refused (`marbee_ai` role). Proven by automated tests.
4. Tenant A's connection can't read or change tenant B's campaigns or audiences, even with B's ids: "not found".
   Proven by an isolation test.
5. A connection with only `campaigns.read`, or a user without `journeys.write`, can't create or edit drafts. A
   clear permission message is shown.
6. Disconnect in Settings stops the very next call (no wait for token expiry). Removing the member or suspending
   the workspace does the same.
7. Retrying a write with the same idempotency key creates nothing new.
8. Rate limits and the workspace daily cap return a clear "try again" message and are counted in the database.
9. No tool result contains a customer's name, email, phone or device token (automated check over all tools with
   seeded PII).
10. Every call is in `ai_tool_calls`; every write is also in `audit_logs`; no token appears in any log.
11. Buddy uses the same tools and produces the same results as MCP for the same request; without an AI key it
    still answers with the fallback.
12. `MCP_ENABLED=false` returns 503 within one minute of being set.
13. Both directory checklists (§8) are met before submission.

## 14. WHAT THE FOUNDER NEEDS TO DO (in order, when we get there)

1. **Now:** approve or change this spec (verdict and conditions).
2. **Gate:** merge PR #15/#16 and run the send-path steps, as already planned by the campaign session.
3. **Phase 1:** in the Supabase **dev** dashboard, turn on Authentication → OAuth Server (+ dynamic
   registration). Scripted click-steps will be given.
4. **Phase 2–4:** run the listed SQL scripts and deploy the functions on dev, then production (copy-paste steps,
   one at a time).
5. **Phase 4:** pick the MCP domain (e.g. `mcp.<marbee-domain>`, decided together with pending item #1, the SDK
   domain) and add the DNS record on Cloudflare.
6. **Phase 6 (accounts and legal):**
   - Publish a **privacy policy** and **terms of service** on the Marbee website. They must say what data AI apps
     can see, who receives it (OpenAI/Anthropic under the customer's own account), retention, and how to
     disconnect.
   - Create and verify the **OpenAI Platform organisation** (Marbee's legal entity) and provide a support
     contact.
   - Get access to the **Claude directory submission** portal (Claude.ai admin settings).
   - Create the **reviewer demo user** in the Marbee Demo workspace and enter its credentials only in the review
     forms (never in chat or the repo).
   - Approve the listing text and logo.

## 15. FINAL DECISION

**APPROVE WITH CONDITIONS, P2 (post-launch)**, recorded as **D-043**.

Conditions:
- **(a)** Build only after the campaign server-side send path is stable: PR #15/#16, Phase B, and the workflow
  steps an AI draft depends on running server-side (17 of the live steps can't today, D-041). The Phase 0 gate
  above defines "stable".
- **(b)** v1 is reads + drafts only. No send or launch through AI; approval and launch stay a human click in
  Marbee.
- **(c)** Per-user OAuth, scoped to one workspace and the user's role under the existing RLS/RBAC, with every
  action in the audit log.
- **(d)** The ChatGPT/Claude directory listings need founder actions: privacy policy, terms, developer/org
  accounts.

Cost: **₹0 extra infra**. The AI reasoning runs on the customer's own ChatGPT/Claude subscription.
