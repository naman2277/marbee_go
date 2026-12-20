# Founder morning list — Connectors certified (D-060), 2026-12-21

Branch `claude/connectors-certified` (pushed only when you OK it; **do not merge without reviewing the PR**).
Do the steps in order, on **dev** (`uqffhyaftlwetqigfenp`) only. Each step is copy-paste.

## What's done (exact numbers, all run locally)
| Connector | Automated | Passed | Failed | Pending live |
|---|---|---|---|---|
| Webhook in / Webhook out / REST pull / REST push / CSV-Excel | 10 each | 10 each | 0 | dev verification after steps below |
| SFTP | 10 | 10 | 0 | **fixture-only** — Docker + Deno spike |
| Google Sheets | 10 | 10 | 0 | **mock-only** — needs service account |
| Shopify | 10 | 10 | 0 | **mock-only** — needs dev store |
| S3, Postgres/MySQL, Drive, WooCommerce, Razorpay, Meta Leads, Zoho CRM | 0 | 0 | 0 | not started |

80 of 150 cases automated and passing; SQL tests 160 → 30/30, 161 → 64/64; `npm run build` clean.
**Nothing has been run on dev, no function is deployed, no connector is certified.** Not yet done: `/code-review`, `/security-review`.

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

## 6. Tell the CTO "dev ready" → CTO verifies on dev
Test each Phase 1 connector end to end, then records the suite runs. Certification SQL is printed by
`node scripts/connectors/certify.mjs --sql`; `certify_connector_type` runs only after the CTO signs `docs/cpo/connectors/certification-*.md`.

## 7. Vendor sandbox accounts (₹0; you create, CTO never sees the passwords)
- Shopify Partner account + development store; Admin API token with read customers/orders/products, write customers.
- Google Cloud project → service account JSON key; share one test sheet with its email.
- Later (Phase 3): Razorpay test mode, Meta developer app (Lead Ads test), Zoho CRM free (India DC).

## 8. GitHub (repo Settings → Environments)
Create environment `connectors-sandbox` (required reviewer: you). Secrets: `SHOPIFY_DEV_STORE`, `SHOPIFY_DEV_TOKEN`,
`GOOGLE_SA_JSON`, `GOOGLE_TEST_SHEET_ID`. PR runs never receive these (`.github/workflows/connectors.yml`).

## 9. Merge
Only after you read the PR and say OK. The CTO will not merge.
