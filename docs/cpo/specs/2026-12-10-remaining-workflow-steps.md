# Plan — the 13 workflow steps that still block the run (D-044)

Date: 2026-12-10 · Owner: AI CTO · Status: S1 built (D-045); S2 built on the existing global variables, no new table (D-046); S3 built (D-047); S4 built with no SQL: the match is found in the workspace's started workflows, like webhook-trigger (D-048); S5 built (D-049, sql/119); S6 built in the worker with no SQL (D-050); S7 built in the worker with no SQL; AI Translate and Personalize are presets of AI Generate (D-052) · Channel steps (Email, SMS, WhatsApp) are on hold
and not in this plan.

## PROBLEM

After D-041–D-043, every step in the palette either runs on the server or blocks Start. Thirteen non-channel
steps still block:

| Step | What a user expects |
|---|---|
| File Arrival (`trigger_file`) | Start the workflow when a file lands in a folder. |
| Workflow Finished (`trigger_workflow`) | Start when another workflow finishes. |
| Connector (`source_connector`) | Read records straight from a connected app. |
| File (`source_file`) | Read rows from an uploaded CSV/JSON file. |
| Decision Engine (`decision_engine`) | Pick the best offer per person. |
| AI Generate / Classify / Translate / Personalize (`ai_*`) | Write or label text per row with an LLM. |
| Webhook (`action_webhook`) | POST each row to a URL. |
| HTTP Request action (`action_http`) | Call an API per row. |
| Audience (`action_audience`) | Add or remove the people in the stream to/from an audience. |
| Export (`action_export`) | Save the rows as a file. |

## What already exists (verified in code, 2026-12-10)

- **Webhook / Export:** working server code already exists under the old, removed step types `target_webhook` and
  `target_export` (`executors.ts`). `action_webhook` / `action_export` can reuse it.
- **SSRF guard:** `_shared/net-guard.ts` `assertPublicHttpUrl()` resolves DNS and refuses private addresses
  (SEC-08). Neither the worker's `target_webhook` nor `source_api` uses it.
- **Secrets:** `_shared/secret-box.ts` seals secrets (`MARBEE_SECRETS_KEY`); the AI gateway already stores tenant
  keys this way (D-018).
- **AI:** `_shared/llm.ts` `callLlm()` plus key choice and credit metering in `ai-gateway` (D-015, D-018). The
  metering is inside the gateway function, not shared.
- **Audiences:** `audiences` with `cohort_type` dynamic/static, and `cohort_members` (sql/64). Static cohorts can
  hold a member list.
- **Offers:** `decide_best_offer()` (sql/47) ranks offers by policy. It calls `require_permission()`, which needs
  a signed-in user, so the worker (service role) **cannot** call it today.
- **Files:** `file_entries` / `file_folders` (sql/74) is the file manager; `data-artifacts` bucket holds exports.
- **Connectors:** `connectors` table + `connector-test` function only. There is no sync engine that reads records
  from an external app.
- **Run sources:** `data_job_runs.trigger_source` allows `workflow`, not `file`.

## Security findings (fix first)

1. **Live Webhook step reaches internal addresses.** The worker's `target_webhook` code (which `action_webhook`
   will reuse, and which old workflows still run) fetches the URL with no SSRF guard. A workspace user could make
   Marbee's server call internal hosts. Severity: high; exploit needs a workspace account.
2. **HTTP Request (`source_api`) checks the URL text only.** `refusedUrlReason` (D-043) blocks private IPs and
   names typed in, but a public hostname that resolves to a private IP gets through. Fix: also call
   `assertPublicHttpUrl()` (DNS check) and keep `redirect: 'manual'`.

## RECOMMENDATION and verdict per step

| # | Step | Verdict | How |
|---|---|---|---|
| 1 | Webhook | **APPROVE** | Reuse `target_webhook` code + DNS SSRF guard, headers, payload template, retries, optional HMAC signature (`X-Marbee-Signature`). Dry runs never call out. |
| 2 | HTTP Request action | **MERGE into Webhook** | Same thing (one call per row). Webhook gains method + query params + auth from the vault (#4). Old steps convert automatically on open (same config keys). |
| 3 | Export | **APPROVE (storage only)** | Reuse `target_export`: CSV / JSON into the tenant's `data-artifacts` folder, download link on the run. Email/SFTP destinations: DEFER (P2). |
| 4 | Secrets vault (enabler) | **APPROVE** | New `tenant_secrets` table, values sealed with secret-box, write-only from the app via an edge function, used as `{{secret.NAME}}` in headers. Removes plaintext keys from workflow JSON (HTTP Request, Webhook). |
| 5 | Audience | **APPROVE** | Add / remove / replace members of a **static** audience (`cohort_members`); create one by name if asked. Refuses dynamic audiences (their members come from rules). Needs a customer id on each row. |
| 6 | Workflow Finished | **APPROVE** | When a run succeeds, the worker queues runs for workflows whose trigger points at it (`trigger_source='workflow'`). Loop guard: chain depth ≤ 5, no self-trigger. Passes the finished run's id and counts; data is read with Read Schema. |
| 7 | File (source) | **APPROVE (CSV/JSON/JSONL)** | Read a file-manager file in the worker; caps 20 MB / 50,000 rows; header, delimiter, skip rows. Excel: DEFER (needs a parser dependency). |
| 8 | File Arrival | **APPROVE** | DB trigger on `file_entries` insert queues runs for workflows watching that folder; adds `file` to `trigger_source`. Uses a queue, not "skip while running" (the flaw in the form trigger, fixed in the same change). |
| 9 | Decision Engine | **APPROVE WITH CONDITIONS** | Uses Offer policies (`offer_decision_policies`, in the DB), not Decision Studio (its policies are in browser localStorage). Needs a service-only batch version of `decide_best_offer`. Adds the chosen offer's fields to each row; people with no offer go to a "No offer" output. Condition: one decisioning system; Decision Studio's local policies are not used by workflows. |
| 10 | AI Generate | **APPROVE WITH CONDITIONS** | Per-row prompt with `{{field}}`, result into an output field. Conditions: shared key + credit metering moved from the gateway into `_shared`; hard caps (1,000 rows per step per run by default, max 10,000); credit check before the step; preview uses 5 rows. |
| 11 | AI Classify | **APPROVE WITH CONDITIONS** | Label from a category list + confidence; below the threshold goes to an "Unsure" output. Same conditions as #10. |
| 12 | AI Translate, AI Personalize | **MERGE into AI Generate** | They are AI Generate with a fixed prompt. Shown as presets of AI Generate. |
| 13 | Connector | **DEFER (P2)** | No sync engine exists; reading live from each app is a project per connector. Use Read Schema on the schema a connector syncs into. Stays blocked with that message. |

## Build order (one PR-sized increment each)

| Inc | Contents | SQL? | Size |
|---|---|---|---|
| **S1** | SSRF fixes (both findings); Webhook (#1); merge HTTP Request action (#2); Export (#3) | No | S |
| **S2** | Secrets vault (#4) + `{{secret.X}}` in Webhook and HTTP Request headers | Yes: table + RLS | M |
| **S3** | Audience (#5) | No | S |
| **S4** | Workflow Finished (#6) | Small: column `trigger_job_id` + index | S |
| **S5** | File source + File Arrival (#7, #8), form-trigger queue fix | Yes: trigger, CHECK | M |
| **S6** | Decision Engine (#9) | Yes: batch decide function | M |
| **S7** | AI Generate + Classify, presets (#10–12) | Maybe: per-run AI usage rows | L |

S1 first because it fixes a live security hole. S2 before anyone puts real API keys in webhooks.

## DATABASE & API (new)

- S2 `tenant_secrets(id, tenant_id, environment, name, value_sealed, last4, created_by, created_at)`;
  RLS: members read names/last4 only; values never leave the server. Edge op `save_secret` / `delete_secret`
  (settings.manage).
- S4 `data_jobs.trigger_job_id uuid null` (set on save from the trigger step) + index. **Superseded by D-048:** no column; the worker scans the workspace's started workflows when a run finishes. Add the column only if that scan gets slow.
- S5 trigger function on `file_entries` → enqueue `data_job_runs` (`trigger_source='file'`, payload: path, name,
  size); `data_jobs.trigger_folder text null`.
- S6 **Superseded by D-050:** no SQL; the worker ranks offers (same formulas) and also applies offer eligibility rules and audiences. Planned was: `decide_best_offer_batch(tenant, env, policy_slug, customer_ids uuid[], context jsonb)` →
  `{customer_id, offer}` rows; EXECUTE granted to `service_role` only; same ranking as `decide_best_offer`.

## COST IMPACT

- S1–S6: none beyond existing Supabase usage (storage for exports is small; cleaned up by the run-retention
  sweep).
- S7: real money per row (*estimate*). A small model at ~$0.15–0.60 per 1M tokens, 300 tokens per row:
  1,000 rows ≈ $0.05–0.20; 10,000 rows ≈ $0.50–2. Platform-key calls are debited from AI credits (D-015);
  tenant keys cost Marbee nothing. The caps keep a mistake bounded.

## RISKS

- **SSRF:** every outbound URL goes through the DNS guard, with no redirects.
- **Loops:** Workflow Finished chains are capped by depth.
- **AI:**
  - prompt injection from customer data, so the output is text only and never runs as instructions;
  - runaway cost, bounded by the caps and the credit check;
  - personal data sent to a provider, so the step shows which fields go out.
- **Audience:** a wrong match field could empty a list, so Replace shows a dry-run count first and refuses
  zero-row input.
- **File:** large files are refused at the cap with a clear message rather than truncated silently.

## ACCEPTANCE CRITERIA (each increment)

- Server code + tests with a fake database or fetch.
- The step leaves `NOT_ON_SERVER_YET`, and the coverage test passes.
- Builder checks block bad settings using the server code.
- Dry run on dev workflow 36246539 shows the right counts.
- Decision log updated.
- Founder redeploys `pipeline-run-worker` and runs any listed SQL.

## FINAL DECISION

**APPROVE WITH CONDITIONS** as a plan:
- Build S1–S7 in order.
- Defer Connector (P2), Excel files and non-storage export destinations.
- Merge HTTP Request action into Webhook, and AI Translate / Personalize into AI Generate.
