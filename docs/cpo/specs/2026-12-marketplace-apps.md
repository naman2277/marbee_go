# Marketplace: 15 app integrations, modelled on n8n app nodes (D-062, proposed)

Status: **PROPOSED**, waiting for the CEO's go-ahead. Builds on D-060 (certified connectors) and D-061 (Connectors =
setup; Automations = use).

## Problem
The CEO wants the Connectors module renamed to **Marketplace**. It should hold the apps Marbee customers actually use,
each set up the way n8n sets up its app nodes. Today we have 15 *connector types*, but 6 of them are generic plumbing
(webhook in/out, REST pull/push, CSV, SFTP/DB/S3), not apps.

## What n8n does (verified from docs.n8n.io/integrations/builtin/app-nodes, 270 app nodes)
1. **Credential** (separate from the node): one per app account, with the auth type the app supports (API key, private
   app token, OAuth2). It is reusable across workflows.
2. **Node = Resource → Operation.** Example, HubSpot: Contact (create/update, get, get all, get recently updated,
   search, delete), Contact List (add/remove), Company, Deal, Engagement, Form, Ticket.
3. **Trigger nodes** are separate (e.g. "HubSpot Trigger", "Facebook Lead Ads Trigger").
4. **Fallback**: an HTTP Request node that reuses the app's credential for any operation the node lacks.

Marbee mapping: **Marketplace = credentials + test + a read-only list of what the app can do** (resources, operations,
triggers). **Automations = the nodes that use them** (later, D-061). Our generic REST connector plays the role of
n8n's HTTP Request fallback.

## The 15 apps (recommendation)
Chosen for Marbee's ICP (Indian SMB / D2C marketing teams): where their customers, orders, leads and payments live.
Every app except Razorpay is an n8n app node; Meta Lead Ads is an n8n trigger node.

| # | App | Category | Auth (phase 1) | Pull (into Marbee) | Push / actions | Status today |
|---|---|---|---|---|---|---|
| 1 | Shopify | Commerce | Admin API token | customers, orders, products | tag customer | built, mock 10/10 |
| 2 | WooCommerce | Commerce | consumer key/secret | customers, orders, products | order note | built, mock 10/10 |
| 3 | Razorpay | Payments | key id/secret | payments, orders, refunds | (read-only) | built, mock 10/10 |
| 4 | Stripe | Payments | restricted key | customers, charges, invoices | (read-only) | new |
| 5 | Zoho CRM | CRM | refresh-token OAuth (self client) | leads, contacts, deals | upsert lead/contact | built, mock 10/10 |
| 6 | HubSpot | CRM | private app token | contacts, companies, deals | create/update contact, add to list | new |
| 7 | Salesforce | CRM | OAuth client credentials | leads, contacts, opportunities | upsert lead/contact | new |
| 8 | Pipedrive | CRM | API token | persons, deals, organizations | create/update person | new |
| 9 | Freshworks CRM | CRM | API key + domain | contacts, deals | create/update contact | new |
| 10 | Freshdesk | Support | API key + domain | contacts, tickets | create ticket | new |
| 11 | Meta Lead Ads | Advertising | page token (+ app secret) | leads (trigger + backfill) | — | built, mock 10/10 |
| 12 | Google Sheets | Productivity | service account | rows | append row | built, mock 10/10 |
| 13 | Airtable | Productivity | personal access token | records | create/update record | new |
| 14 | Mailchimp | Email marketing | API key | audience members | add/update member, tag | new |
| 15 | Slack | Team alerts | bot token | — | post message | new |

**Not in the 15, but kept as "Core" in the Marketplace** (they already pass tests): Inbound/Outbound webhook,
REST (pull/push), CSV/Excel, Google Drive, S3, SFTP and Postgres/MySQL (the last two wait for the spike).

Considered but left out: Gmail / Google Calendar (personal-account scopes, heavier Google verification); WhatsApp
Business Cloud (Marbee already has its own WhatsApp channel); Zendesk (Freshdesk fits Indian SMBs better); Notion
(rarely holds customer data).

## Product design
- **Marketplace** replaces "Connectors" in the nav: `/marketplace`, with the old `/data/connectors*` routes redirecting.
  Tabs: **Apps** (the 15) · **Core** · **My connections**.
- **App page**: logo, what it does, auth type, then the **Setup form** for that auth type only (e.g. HubSpot asks just
  for a private app token, with a "how to get it" link), then **Test connection** (green tick only after a real pass),
  then a **Capabilities** panel listing Resources → Operations and Triggers, like n8n's docs, marked "Use in Automations
  (coming)".
- No mapping, schedules or field pickers on the app page (D-061). "Sync now" stays on the connection page until
  Automations ship.

## Technical design
- Same SDK and runtime as D-060: each app is a `ConnectorType` with `test` / `pull` / `push` and secrets sealed
  server-side. New: a declarative `capabilities` block (resources, operations, triggers) that the UI renders and that
  Automations nodes will later bind to.
- **Token-first auth.** Every phase-1 app works with a token or key the customer pastes, so there's no OAuth app
  registration and no vendor review. OAuth "Connect with…" buttons for HubSpot, Salesforce and Slack come in phase 2.
  That needs a `connector-oauth` callback function and one vendor app per provider, each a CEO action.
- Host pinning per app (api.hubapi.com, *.salesforce.com, api.pipedrive.com, *.myfreshworks.com, *.freshdesk.com,
  api.stripe.com, api.airtable.com, *.api.mailchimp.com, slack.com), plus the existing SSRF guard.
- SQL: one additive script, **162**, that adds the 7 new catalogue rows, a `kind` column (app / core), and `capabilities`
  jsonb. No change to tenant data.

## Testing
10 automated cases per new app, against a mock server that mirrors the vendor's documented responses: auth failure,
pagination, rate limit 429 with backoff, incremental cursor, malformed rows, push idempotency, SSRF/host pinning,
secrets never echoed, schema discovery, and resume. That's 70 new cases, for 22 types × 10 = **220** in total. Live runs need free
sandbox accounts (HubSpot developer, Salesforce Developer Edition, Pipedrive trial, Freshworks trial, Stripe test mode,
Airtable free, Mailchimp free, a Slack workspace); the CEO creates them.

## Cost
₹0. All vendors have free developer or test tiers; nothing new runs on our side beyond the existing worker.

## Risks
- Vendor APIs change. Mitigation: pinned API versions plus the certification suite in CI.
- The OAuth-only apps (Salesforce) need a connected app even for tokens. Mitigation: client-credentials flow, and the
  CEO creates one connected app.
- 7 new apps is about 1.5–2 days of build. Each app is committed and tested on its own, so the work can stop safely
  after any of them.

## Rollback
UI: revert the branch; routes redirect back. SQL 162 is additive: the new catalogue rows can be disabled with
`enabled = false`.

## Acceptance criteria
- Marketplace nav item; old routes redirect.
- 15 app cards plus a Core section. Each app page shows its setup form, Test and Capabilities.
- 7 new apps × 10 cases pass locally. Nothing turns green without a real test pass.
- Secrets never reach the browser. Strict type-check, build, `/code-review` and `/security-review` clean.

## Verdict
**APPROVE WITH CONDITIONS** (CTO). Conditions: token-first auth now and OAuth later; capabilities are display-only
until Automations; each new app ships with its 10-case suite; the merge to main stays the CEO's click.
