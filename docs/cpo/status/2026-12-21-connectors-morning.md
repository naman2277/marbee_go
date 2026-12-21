# Founder morning list — Connectors certified (D-060), 2026-12-21

Branch `claude/connectors-certified` (pushed only when you OK it; **do not merge without reviewing the PR**).
Do the steps in order, on **dev** (`uqffhyaftlwetqigfenp`) only. Each step is copy-paste.

## What's done (exact numbers, all run locally)
| Connector | Automated | Passed | Failed | Pending live |
|---|---|---|---|---|
| Webhook in / out, REST pull / push, CSV-Excel | 10 each | 10 each | 0 | dev verification after the steps below |
| Google Sheets, Shopify, WooCommerce, Razorpay, Zoho CRM, Meta Lead Ads, S3, Google Drive | 10 each | 10 each | 0 | **mock-only** — sandbox accounts (step 7) |
| SFTP, Postgres/MySQL | 10 each | 10 each | 0 | **fixture-only** — edge spike (step 6b) |

**150 of 150 cases automated and passing**; SQL tests 160 → 30/30, 161 → 64/64; worker tests 4/4; `npm run build` clean.
`/security-review` and `/code-review` (medium) run; all findings fixed. **Nothing has been run on dev, no function is
deployed, no connector is certified, 0 of 15 live runs.**

## 1. Read-only: do real secrets sit in plaintext on dev? (run FIRST)
Supabase SQL editor (dev), paste `supabase/sql/tools/connectors_secret_scan.sql`. It shows counts only, never values.
- `rows_with_secret_keys = 0` → nothing exposed. Anything above 0 → tell the CTO; SQL 160 moves them into sealed storage
  on the next edge call, and those credentials should be rotated at the vendor (treat as a SEC-25 exposure).

## 2. Run SQL 160 + 161 on dev (changes schema; RLS)
```powershell
node scripts/db/apply.mjs status --target dev
```
```powershell
node scripts/db/apply.mjs apply --target dev --yes
```
Rollback: 160/161 are additive; to undo the UI effect revert the branch. Policies are recreated, not removed.

## 3. Edge secrets (Dashboard → Edge Functions → Secrets)
- `MARBEE_SECRETS_KEY` — already set (used by push/AI). Do not change it.
- `CONNECTOR_WORKER_SECRET` — new, a random 48+ character string:
```powershell
node -e "console.log(require('crypto').randomBytes(36).toString('base64url'))"
```

## 4. Deploy 3 functions (Dashboard → Edge Functions → paste from `supabase/web-deploy/`)
| Function | File | Enforce JWT |
|---|---|---|
| `connectors` | `supabase/web-deploy/connectors.ts` | **ON** |
| `connector-hook` | `supabase/web-deploy/connector-hook.ts` | OFF (signature checked in code) |
| `connector-worker` | `supabase/web-deploy/connector-worker.ts` | OFF (worker key checked in code) |

## 5. Vault entries so pg_cron can call the worker (SQL editor, dev)
```sql
select vault.create_secret('https://uqffhyaftlwetqigfenp.supabase.co/functions/v1/connector-worker', 'connector_worker_url');
select vault.create_secret('<the CONNECTOR_WORKER_SECRET from step 3>', 'connector_worker_key');
```
Until this exists the tick is a no-op (safe).

## 6b. SFTP / MySQL spike (3 minutes, dev only)
Follow `docs/cpo/connectors/spike-sftp-mysql-deno.md`: deploy `supabase/web-deploy/connector-spike.ts` as `connector-spike`
(Enforce JWT OFF), call it once with the service-role key, paste the JSON result to the CTO, delete the function.

## 6. Tell the CTO "dev ready" → CTO verifies on dev
Test each Phase 1 connector end to end, then records the suite runs. Certification SQL is printed by
`node scripts/connectors/certify.mjs --sql`; `certify_connector_type` runs only after the CTO signs `docs/cpo/connectors/certification-*.md`.

## 7. Vendor sandbox accounts (₹0; you create them, the CTO never sees passwords)
- Shopify Partner account + development store; Admin API token (read customers/orders/products, write customers).
- Google Cloud project → one service account JSON key; share a test Sheet and a test Drive folder with its email.
- WooCommerce: a free test WordPress site (e.g. InstaWP) with WooCommerce; REST key (Read/Write).
- Razorpay test mode keys (rzp_test_…).
- Zoho CRM free edition (India DC) + API console self-client refresh token (scope ZohoCRM.modules.ALL, ZohoCRM.org.READ).
- Meta developer app + test Page + Lead Ads Testing tool; page token with leads_retrieval.
- AWS free tier: one bucket + IAM user with read/write on it (or skip: CI can use MinIO).

## 8. GitHub (repo Settings → Environments)
Create environment `connectors-sandbox` (required reviewer: you). Secrets: `SHOPIFY_DEV_STORE`, `SHOPIFY_DEV_TOKEN`,
`GOOGLE_SA_JSON`, `GOOGLE_TEST_SHEET_ID`, `GOOGLE_TEST_FOLDER_ID`, `WOO_STORE_URL`, `WOO_KEY`, `WOO_SECRET`, `RAZORPAY_KEY_ID`,
`RAZORPAY_KEY_SECRET`, `ZOHO_CLIENT_ID`, `ZOHO_CLIENT_SECRET`, `ZOHO_REFRESH_TOKEN`, `META_PAGE_TOKEN`, `META_FORM_ID`, `S3_BUCKET`, `S3_KEY_ID`, `S3_SECRET`. PR runs never receive these (`.github/workflows/connectors.yml`).

## 9. Merge
Only after you read the PR and say OK. The CTO will not merge.

## 2026-12-22 additions (D-063: new app list + setup flow)
1. **SQL 162** (dev): paste `supabase/sql/162_connectors_apps.sql` in the SQL editor → Run. Adds Gmail, Google Ads, Slack.
2. **Redeploy** from `supabase/web-deploy/`: `connectors`, `connector-worker`, `connector-hook` (same JWT settings as
   before) and **new** `connector-oauth` with **Enforce JWT OFF** (Google calls it back without a login).
3. **Google sign-in (for Gmail / Sheets / Drive / Ads):** Google Cloud Console → APIs & Services →
   - enable Gmail API, Google Sheets API, Google Drive API, Google Ads API;
   - OAuth consent screen: External, add yourself as a test user;
   - Credentials → Create OAuth client ID → Web application → Authorized redirect URI:
     `https://uqffhyaftlwetqigfenp.supabase.co/functions/v1/connector-oauth/callback`;
   - Supabase → Edge Functions → Secrets: `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`,
     and `APP_ORIGINS` = `http://localhost:5186` (comma-separate your real app URL later).
4. **Google Ads (optional now):** Ads API Center → developer token → Supabase secret `GOOGLE_ADS_DEVELOPER_TOKEN`.
5. **Slack (optional now):** api.slack.com/apps → Create app → OAuth scopes: chat:write → Install → copy the Bot token
   and paste it in Connectors → Slack (never in chat).

## One-time Marbee app registrations (D-064) — redirect URL for ALL vendors:
`https://uqffhyaftlwetqigfenp.supabase.co/functions/v1/connector-oauth/callback`
Put each value in Supabase → Edge Functions → Secrets. Never in chat.
- **Slack** — api.slack.com/apps → Create New App → From scratch. OAuth & Permissions → Redirect URLs: add the URL above;
  Bot Token Scopes: chat:write, chat:write.public, channels:read. Basic Information → `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`.
  (Manage Distribution → Activate Public Distribution so other workspaces can install.)
- **Meta** — developers.facebook.com → My Apps → Create app → Business type. Add "Facebook Login for Business";
  Valid OAuth Redirect URIs: the URL above. Settings → Basic → `META_APP_ID`, `META_APP_SECRET`.
  Permissions needed: pages_show_list, pages_read_engagement, pages_manage_metadata, pages_manage_ads, leads_retrieval,
  business_management (work for app admins/testers now; App Review for customers).
- **Shopify** — partners.shopify.com → Apps → Create app manually. Allowed redirection URL: the URL above.
  Scopes asked: read_customers, write_customers, read_orders, read_products. `SHOPIFY_CLIENT_ID`, `SHOPIFY_CLIENT_SECRET`.
- Then redeploy `connector-oauth` (JWT OFF), `connectors`, `connector-worker` from supabase/web-deploy/.

