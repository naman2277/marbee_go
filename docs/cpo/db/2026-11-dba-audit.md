# DBA audit — live Postgres schema (2026-11-27)

**Scope:** the numbered scripts `supabase/sql/01–96` (core, as applied to dev) and the pending scale layer
`supabase/sql/v2/52–58`. `supabase/migrations/` is stale and was ignored. Nothing was run against dev or
production; every check below ran on a throwaway in-memory Postgres 16 (PGlite).

**How it was checked:**
- `node supabase/tests/sql/schema_lint.mjs [--v2]` (new) builds the whole chain on PGlite, **emulates Supabase's
  default privileges** (every new function and table in `public` is granted to `anon` and `authenticated`), then
  reads the catalog: RLS, policies, grants, SECURITY DEFINER settings, FKs vs indexes, duplicate indexes, types,
  triggers and overloads.
- Usage was checked with `grep` over `apps/web/src`, `apps/console/src` and `supabase/functions` (tables by
  name, RPCs by `rpc('…')`) before anything was called dead.

**Labels:** *verified* = seen in code or reproduced on PGlite · *assumption* = not yet confirmed on the live
project · *recommendation* = CTO proposal · *estimate* = effort or number to be measured.

**Numbering note:** the fixes were drafted as `97`/`98`; main used those numbers for Web Push broadcasts, so they are now one script, `99_dba_audit_fixes.sql` (part A = grants, part B = indexes). Applied on dev 2026-12-02 by the founder (SQL Editor; the runner could not connect, so the ledger does not list it yet and the next apply re-runs it harmlessly). Q1 before: 89 anon-callable definer functions incl. all 13; Q1 after: 14 = the 8 allow-listed + 6 trigger functions. Because it runs after main's 97/98, part A also closes the broadcast functions they create.

**Big picture (verified):** the schema is in better shape than most at this stage. Core builds cleanly from an
empty database (0 errors). 129 tables, every one with RLS on. 107 tenant tables, all with a NOT NULL `tenant_id`
except `data_job_runs`. Every timestamp is `timestamptz`, every uuid default is `gen_random_uuid()`, there are no
enums (CHECKs are used), and every table has a primary key. The serious problems are in **function grants**, a
few **public write paths**, and **three bugs in the pending v2 layer**.

---

## Findings, ranked

| ID | P | Finding | Fix | Needs from founder |
|---|---|---|---|---|
| DBA-01 | **P0** | 13 "server-only" SECURITY DEFINER functions are callable with the public anon key, including two that add any user to any workspace | `sql/99` | **Applied on dev 2026-12-02**, Q1 clean |
| DBA-05 | **P0 (v2 gate)** | `v2/58` fails on Postgres (storage params on a partitioned table) | edit v2/58 before v2 is applied | Nothing now: v2 stays pending |
| DBA-06 | **P0 (v2 gate)** | `v2/58` §3 blanket GRANT re-opens the AI key and secret-variable columns (undoes SEC-05 / SEC-07) | edit v2/58 | Same |
| DBA-07 | **P0 (v2 gate)** | `v2/53` breaks web-analytics ingest (ON CONFLICT target no longer unique) | edit v2/53 | Same |
| DBA-02 | P1 | Anonymous direct insert into `form_submissions` bypasses `form-submit` and allows cross-workspace rows | `sql/99` | (with 99) |
| DBA-03 | P1 | 5 SECURITY DEFINER functions have no pinned `search_path` | `sql/99` | (with 99) |
| DBA-04 | P1 | 6 member-callable definer functions act on any workspace's rows (no tenant check in the body) | function rewrites, next increment | Nothing |
| DBA-10 | P1 | RLS is membership-only: any member (even read-only roles) can write or delete any row of their workspace over the REST API | design + phased policies | Verdict on approach |
| DBA-11 | P1 | Retention: audit logs deleted after **7 days**; pre-v2 event tables never purged; core cron jobs probably not scheduled on dev | new script + cron check | Run Q3; decide audit retention |
| DBA-17 | P1 (v2 gate) | `job_queue` and `_partition_policy` (v2) have RLS off | edit v2/52, v2/56 | Nothing now |
| DBA-08 | P2 | 56 FK / tenant-filter index gaps remain after v2/54 | `sql/99` | (merge + apply) |
| DBA-13 | P2 | Overlapping models (audit ×3, idempotency ×2, files ×2, decision engines ×3) | decision per pair | Verdicts later |
| DBA-14 | P2 | 6 tenant tables without a FK to `tenants`; `data_job_runs.tenant_id` nullable | script after orphan check | — |
| DBA-15 | P2 | `environment` unconstrained on 85 columns; `status`/`channel` CHECK gaps; 22 tables with `updated_at` but no trigger | domain + triggers script | — |
| DBA-16 | P2 | 26 functions redefined across scripts (`CREATE OR REPLACE` chains) | standard + lint | — |
| DBA-09 | P3 | 5 redundant indexes in core (+6 more added by v2/54) | `proposed/P01` (drop) | Separate verdict |
| DBA-12 | P3 | Dead objects: decision engine v2/v3 (10 tables + 2 RPCs), `mb_chatbot_audit_logs`, old 4-arg `update_tenant_member_account`, `touch_variable_usage` | drop, later | Separate verdict each |
| DBA-18 | info | Growth hot spots and their retention | table below | — |

---

### DBA-01 · P0 · Server-only functions are callable by anyone with the anon key

**What (verified).** On Supabase every function created in `public` is EXECUTE-able by `anon` and `authenticated`
through the platform's default privileges, not only through `PUBLIC`. Scripts from 91 onward handle this
correctly (`REVOKE … FROM anon, authenticated`, e.g. `91_tenant_suspension.sql:45-48`). Older ones only did
`REVOKE … FROM PUBLIC` and/or `GRANT … TO service_role`, which leaves anon's own grant in place:

| Function | Defined | What an anonymous caller can do |
|---|---|---|
| `link_active_tenant_user` | `40_admin_password_provision.sql:4,45-46` | make any existing user an **active member of any workspace with any of its roles** (e.g. Admin) |
| `link_provisioned_tenant_user` | `38_provisioned_users.sql:50,115-116` | same, as an invited member + a pending invite |
| `user_has_permission_as` | `38:31,48-49` (redefined `91`) | ask whether any user has any permission in any workspace |
| `rtm_bump_usage` | `51_realtime_messages.sql:161,189` | inflate any workspace's real-time usage and credit counters |
| `execute_chatbot_schema_mapping` | `79_chatbot_data_processing_queue.sql:106,231` | write chatbot data into a workspace's schema table (tenant id is a parameter) |
| `process_chatbot_data_queue` | `79:55,101` | drain every workspace's chatbot queue |
| `enqueue_due_pipeline_runs`, `sweep_queued_pipeline_runs`, `resume_waiting_pipeline_runs` | `91:270,316,364` | start pipeline runs and pg_net calls on demand (cost / DoS) |
| `email_domains_recheck_tick`, `email_sendable_domain` | `81:179,160` | trigger SES re-checks; probe another workspace's sending domains |
| `prune_form_security_state`, `touch_variable_usage` | `63:83`, `62:96` | minor (cleanup / timestamp writes) |

Reproduced on PGlite with Supabase's grants emulated: an anonymous caller ran
`link_active_tenant_user(<workspace A>, <stranger>, …, <A's admin role>)` and the stranger became an active
Admin of A (`99_dba_function_grants.test.mjs`, "before 99" checks). Exploiting it needs a workspace id, a
role id and the target user's id. These are UUIDs, but they are not secrets: they appear in URLs, logs and the
public repo's seed (the demo workspace and its roles). Public signup is off (SEC-03), which limits whose account
can be promoted, but it does not close the hole.

About 70 further definer functions are anon-callable but check `auth.uid()` / `user_has_permission` inside, so anon
calls fail today. Removing anon from them is defence in depth.

**Live state (verified on dev 2026-12-02).** Before the fix, Q1 (run by the founder) listed 89 anon-callable definer functions, including all 13 above. It also showed two objects that no repo script creates: `rls_auto_enable()` (most likely the dashboard's automatic-RLS event trigger) and an older 8-argument `fetch_audit_logs_page` overload. Both are schema drift; part A removed anon access from them too. After 99 was applied, Q1 showed only the 8 allow-listed functions plus 6 trigger functions.

**Why it matters.** This is a privilege-escalation and cross-tenant write path, the class of bug the charter's
non-negotiable #1 forbids. Dev holds dummy data only and nothing is public, so treat this as a launch blocker
(gate G1), not an incident. Run **Q2** to confirm nobody unexpected is a member.

**Fix (`supabase/sql/99_dba_audit_fixes.sql`, part A).** (1) Every SECURITY DEFINER function in `public` stops being
anon-callable, except trigger functions and an allow-list of 8 that public pages and RLS policies need
(`user_tenant_ids`, `user_has_permission`, `user_has_tenant_access`, `user_is_tenant_admin`, `current_*` ×3,
`get_invite_by_token`). Signed-in access is kept exactly where it existed. (2) The 13 functions above become
service_role-only. Callers were checked: edge functions use the service-role client (`create-tenant-user:144,203`,
`platform-admin:174`, `email-domains:488`, `reset-tenant-user-password:67`, `rtm-ingest:160`,
`_shared/rtm-process.ts:306`), cron runs as `postgres`, and no browser code calls them.

**Test (verified, 18/18 PASS).** Reproduces the hole, applies 99 twice. Then: anon and other-workspace members are
refused, service_role still links members, no definer function outside the allow-list stays anon-callable,
signed-in users keep every function they had, anon still reads published forms, and the signed-out invite page still works.

**Risk.** A browser path that calls one of these as anon and that grep missed would get "permission denied".
Mitigation: the allow-list, plus the browser RPC list (61 names) cross-checked. **Rollback:**
`GRANT EXECUTE ON FUNCTION public.<fn>(<args>) TO anon, authenticated;` per function (block at the end of 99).
**Effort:** done (script + test). Apply: 1 command.

### DBA-02 · P1 · `form_submissions` accepts anonymous inserts, including into other workspaces

**What (verified).** `14_forms_public_access.sql:9-17` grants anon INSERT and adds the policy
`form_submissions_public_insert … WITH CHECK (form_id IN (published forms))`. The policy does not check that
`tenant_id` matches the form's workspace, and it applies to role `public`, so signed-in users get it too. Since
SEC-05, published forms submit through the `form-submit` edge function with the service role
(`apps/web/src/lib/forms.ts:564-575`). The direct path is only used for draft tests by members, and those go
through `form_submissions_tenant_access`.

**Why.** Anyone can write rows straight into the table. Those rows skip captcha, the rate limit and field encryption,
and can be filed under another workspace's `tenant_id`.
**Fix (in 99 §4).** `REVOKE INSERT … FROM anon` and scope the policy `TO anon`, which makes it inert. It is not
dropped, so rollback is one ALTER. Tested: anon refused; a member of B can't file under A; a member's own
draft submission still works.
**Rollback:** two lines at the end of 99. **Effort:** done.

### DBA-03 · P1 · SECURITY DEFINER functions without `search_path`

**What (verified).** `chatbot_process_captured_data` (`80:291`), `trg_fn_chatbot_schema_mapping_on_complete` (80),
`collect_web_analytics_batch` (`50:118`), `execute_chatbot_schema_mapping` (`79:106`),
`process_chatbot_data_queue` (`79:55`). Without a pinned path, a definer function can be made to resolve an
object the caller created first. **Fix:** 99 §3 pins `public, extensions`. That is the same as the session default,
so behaviour is unchanged. After 99, all 104 definer functions pin it (tested).

### DBA-04 · P1 · Member-callable definer functions that ignore the caller's workspace

**What (verified, code reading).** These stay callable by signed-in users after 99, and their bodies take a
row/site id without checking the caller's membership:
`chatbot_process_captured_data(conversation_id)` (`80:291`, called from `TestTab.tsx:189`);
`collect_web_analytics_batch(site_id, origin, events)` (`50:118`): a caller supplies `origin` and the function never
checks the write key, so it bypasses SEC-02 for signed-in users;
`refresh_service_subscriber_count` (`29:111`);
`purge_old_audit_logs` (`67:62`): runs the global purge for every workspace; `email_domain_daily_cap` (`81:145`);
`is_campaign_code_available` (`83`): reveals codes used in other workspaces.
**Why.** These are cross-tenant reads and writes by a member of any workspace. They need a signed-in account, so they
are P1, not P0. **Fix (recommendation):** add `IF NOT public.user_has_tenant_access(<row's tenant>) THEN RAISE`
to each body, in a later script. Retire `collect_web_analytics_batch` (`web-analytics-ingest` is the real
path) and move `purge_old_audit_logs` to cron only. **Risk:** low. **Effort:** estimate 0.5 day + test.

### DBA-05 · P0 for v2 · `v2/58` does not run on Postgres

**What (verified on PG16).** `58_tuning_grants.sql:21-40` runs `ALTER TABLE … SET (autovacuum_…)` on
`events`, `engagement_log`, `customer_delivery_log`, `journey_instance_events`, `audit_logs` and
`web_analytics_events`, which v2/53 turned into **partitioned** tables. Postgres rejects that with "cannot
specify storage parameters for a partitioned table". The whole script aborts, so the timeouts, grants and
revokes after it never apply. *Assumption:* Supabase's Postgres 15/17 behaves the same (no version accepts
these parameters on a partitioned parent).
**Fix (recommendation, before v2 is applied).** Skip `relkind = 'p'` and apply the settings to each leaf
partition. `_ensure_time_partitions` should set them on new partitions. **Effort:** estimate 1–2 h.

### DBA-06 · P0 for v2 · `v2/58` re-opens the server-only key columns

**What (verified).** `58:66-70` runs `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES … TO authenticated` and
`GRANT SELECT ON ALL TABLES … TO anon`. Table-level grants override the column-level lock-downs from
`89_ai_provider_keys_server_only.sql:43-48` and `90_global_variables_server_only.sql:30-33`. Reproduced: before §3,
authenticated can't read `ai_engine_providers.api_key_encrypted` or `global_variables.value`; after §3, it can
read both. The values are sealed (AES-GCM) since SEC-05/07, but the "app users never touch the key" control
is gone. It also hands table grants back to the RLS-without-policy tables (`channel_provider_secrets`, credits,
platform), which now rely on RLS alone.
**Why.** Applying v2 as written would silently undo two Phase 0 security fixes.
**Fix (recommendation).** Delete the two blanket GRANT lines. Supabase's default privileges already cover new
tables. Keep the anon write revoke, and add a check at the end that fails if `authenticated` can read either key
column. **Effort:** estimate 1 h + test.

### DBA-07 · P0 for v2 · `v2/53` breaks web-analytics ingestion

**What (verified).** After `53:321-345`, the only unique index on `web_analytics_events` is
`(tenant_id, site_id, event_id, server_timestamp)`. A partitioned table's unique key must include the partition
key. `web-analytics-ingest/index.ts:260` upserts with `onConflict: 'tenant_id,site_id,event_id'`, and so do
`collect_web_analytics_batch` (`50:226`) and `apps/web/src/lib/web-analytics.ts:382`. Reproduced: "there is no
unique or exclusion constraint matching the ON CONFLICT specification". Since TD-19 the function returns 500 on
storage errors, so **every website's analytics would stop**. Even with matching code, a retried event gets a
new `server_timestamp`, so dedupe would not work.
**Fix (recommendation).** Either leave `web_analytics_events` out of v2/53 until volume needs it (simplest), or
dedupe through a small `web_analytics_event_ids` table with a TTL and insert the event only when the id is new.
**Effort:** estimate 0.5 day (option 1: 30 min).

### DBA-17 · P1 for v2 · v2 tables with RLS off

**What (verified).** `job_queue` (v2/56) and `_partition_policy` (v2/52/53) are created without RLS. Only `58:93-100`
revokes app access, and 58 never runs (DBA-05). With Supabase's default grants, anon could read and write the job
queue. **Fix:** `ENABLE ROW LEVEL SECURITY` (no policies) where they are created. **Effort:** 15 min.

### DBA-10 · P1 · RLS checks membership, not role

**What (verified).** 97 policies are `FOR ALL USING (tenant_id IN (SELECT user_tenant_ids()))` (e.g.
`customers_tenant_access`, `journeys_tenant_access`, `channel_providers_tenant_access`, `deliveries_tenant_access`).
The RBAC from sql/37 (`user_has_permission`) is enforced only in RPCs and the UI. Exceptions that do check
permissions: `global_variables`, `email_senders`. A member with a read-only role can therefore
`DELETE /rest/v1/customers?tenant_id=eq.<own>` and change channel providers.
**Why.** This is privilege escalation inside a workspace (09 §4 "user → admin"). Customers will expect viewer roles
to be read-only.
**Fix (recommendation).** Split write policies per command for the high-value tables first (customers, journeys,
channel_providers, connectors, data_jobs, schema_definitions, api-facing config): `SELECT` stays
membership-only, while `INSERT/UPDATE/DELETE` require `user_has_permission(tenant_id, '<area>.manage')`. Ship one
module per increment with an isolation + role test. **Risk:** medium, because a missing permission breaks a
screen. The test matrix must cover each seeded role. **Effort:** estimate 2–3 days over several PRs.
Needs a decision-log entry (D-027 records the proposal).

### DBA-11 · P1 · Retention

**What (verified).** `audit_retention_days()` (`67:43-55`) keeps audit rows **7 days** (30 for loyalty/offer
types), and cron `marbee-purge-audit-logs` deletes the rest daily (`67:84-96`). Role changes, key
creation and member changes therefore disappear after a week. That conflicts with 09 §2 rule 8 and the
"Detection & response" commitment. v2/53 would keep 24 months, but the 7-day DELETE would still run.
Before v2, `events`, `engagement_log`, `customer_delivery_log`, `journey_instance_events` and `web_analytics_events`
have **no** retention at all. Core cron jobs (28, 51, 61, 63, 67, 73, 79, 81, 84) only schedule themselves if
pg_cron was enabled when the script ran. *Assumption:* on dev pg_cron was enabled on 2026-11-26 (Web Push), after
those scripts ran, so they are probably not scheduled. **Q3** shows the truth.
**Fix (recommendation).** (a) Audit retention: ≥ 365 days for security resource types (role, member, api_key,
credentials, provider, tenant), 90 days for the rest. Founder: confirm the policy (it's also a DPDP question).
(b) A `99_cron_reconcile.sql` that idempotently (re)schedules every expected job and prints what it did. (c)
Pre-v2 batch purge of raw events at 90 days (09 §4) until partitions take over. **Effort:** estimate 0.5 day.

### DBA-08 · P2 · Missing FK and tenant-filter indexes

**What (verified).** Core: 108 FKs whose columns don't lead any index; v2/54 fixes 20 of them. 36 tenant tables
have no index starting with `tenant_id`, so every RLS check scans the table. Highest value:
`exclusions(customer_id)` (checked on every send), `web_push_outbox(customer_id|subscriber_id)` (the largest
non-partitioned table; customer deletion scans it), `tenant_users(role_id)`,
`journey_instances(version_id)`, the 11 `mb_chatbot_*` tables and the loyalty/offer FKs.
**Fix (`supabase/sql/99_dba_audit_fixes.sql`, part B).** 56 `CREATE INDEX` statements, each created only if no
existing index already starts with the same columns. The list was computed after v2/54, so nothing duplicates
it. **Large tables (Codex, PR #13):** a plain `CREATE INDEX` blocks writes while it builds, so on a table over 100,000 rows or 100 MB part B does not build the index. A NOTICE prints the exact `CREATE INDEX CONCURRENTLY IF NOT EXISTS …` statement to run on its own; re-running 99 then skips it. **Test (verified, 10/10 PASS):** core FK gaps drop from 108 to 52, with no new duplicate index, including with v2/52–57 run
on top. The 32 gaps left are intentional (`created_by → auth.users`, dead decision tables, `*_v1_backup`).
**Risk:** a little write overhead per index. Tables are tiny today. **Rollback:** `DROP INDEX` per name (no data).
**Effort:** done.

### DBA-09 · P3 · Redundant indexes

**What (verified).** These are identical to a UNIQUE index on the same columns: `idx_schema_versions_schema`
(`08:39`), `idx_tenant_invites_token` (`37:154`), `idx_data_job_versions_job` (`60:120`), `idx_global_variables_name`
(`62:43`), `idx_mb_chatbot_versions_bot` (`75:128`). v2/54 would add 6 more (`idx_audiences_list`, `idx_jver_journey`,
`idx_roles_tenant`, `idx_rtm_templates_def`, `idx_dq_violations_tenant`, `idx_service_subs_customer`). There are
also 7 left-prefix indexes covered by a wider one (e.g. `idx_customers_tenant_env` ⊂ the email unique index).
**Fix.** `supabase/sql/proposed/P01_drop_redundant_indexes.sql` (test 5/5 PASS) is **outside the pipeline**,
because a drop needs its own verdict. Remove the 6 lines from v2/54 before v2 is applied (free).
**Risk:** none functionally. **Rollback:** recreate from the original line. **Effort:** done / 10 min.

### DBA-12 · P3 · Dead objects (no code reference)

**Verified by grep (apps/web, apps/console, supabase/functions):**
- **Decision engine v2/v3**: `decision_items`, `decision_placements`, `decision_guardrails`, `decision_traces`,
  `decision_events` (61), and `decision_model_versions`, `decision_traces_v3`, `decision_feature_snapshots`,
  `decision_outcomes`, `decision_rfm_snapshots` (70). Also the RPCs `decide_next_best`, `decide_next_best_v3`. None of these is referenced.
  `decision_policies` is referenced only as an audit type name. The Decision Engine page keeps its state elsewhere (TD-02).
- `mb_chatbot_audit_logs` (75) has no reader or writer. `touch_variable_usage` (62) has no caller.
- The 4-argument `update_tenant_member_account` (41) is superseded by the 5-argument version (`42:100`). The app
  always passes `p_avatar_url` (`access-management.ts:615-619`), so the old overload is dead, and it is ambiguous for PostgREST.
**Fix (recommendation).** Drop them one verdict at a time, after confirming dev has 0 rows (`SELECT count(*)`).
Decision engine: decide first whether v3 is the future (TD-06). Until then, the tables cost nothing.
**Effort:** estimate 1 h each.

### DBA-13 · P2 · Overlapping models (pick one each, per TD-06)

*Verified that each pair exists and is referenced as shown:* `audit_logs` (app, 25+ refs) vs `platform_audit_log`
(console) vs `mb_chatbot_audit_logs` (dead). `rtm_idempotency` (51, rtm-ingest) vs `idempotency_keys` (v2/56).
`assets`/`asset_folders` (17, 25 refs) vs `file_entries`/`file_folders` (74, 1–2 refs). `decision_*` v2 vs v3 vs
`offer_decision_*` (47, in use). `web_push_outbox` (95) vs v2 `q_rtm_send`. *Recommendation:* keep the first of each
pair, migrate and retire the second in its module's next increment. Log each in 10.

### DBA-14 · P2 · Integrity gaps

*Verified:* `tenant_id` without a FK to `tenants` on `notifications`, `tasks`, `task_comments` (65), `rtm_idempotency`,
`rtm_usage_daily` (51) and `platform_audit_log` (84; deliberate, since it outlives workspaces). Rows in those
tables survive a workspace deletion. `data_job_runs.tenant_id` is nullable (60). *Fix:* after a read-only orphan
check, `ADD CONSTRAINT … FOREIGN KEY … ON DELETE CASCADE NOT VALID` then `VALIDATE`, and set `NOT NULL` on
`data_job_runs.tenant_id`. **Effort:** estimate 1 h + test.

### DBA-15 · P2 · Type and naming consistency

*Verified good:* 0 `timestamp without time zone` columns, all uuid defaults `gen_random_uuid()`, no enums. *Gaps:*
`environment` is free text on 85 columns. Only `environments.name` has a CHECK, so a typo such as
`'prod'` creates an invisible parallel environment. 18 `status` and 16 `channel` text columns have no CHECK.
22 tables have `updated_at` but no update trigger (e.g. `forms`, `landing_pages`, `connectors`, `data_jobs`,
`audiences`, `web_push_outbox`), so the value goes stale unless the app sets it. The shared trigger function
`set_updated_at` is defined twice (`01:27`, `75`). *Recommendation:* a `marbee_environment` domain
(CHECK in `development|staging|production`) adopted table by table with `NOT VALID` first, plus one script adding
`set_updated_at` triggers to the 22 tables. Naming: `*_encrypted` columns hold sealed or even plain values
(`channel_providers.credentials_encrypted`, TD-28); rename when each moves server-side.

### DBA-16 · P2 · `CREATE OR REPLACE` chains

*Verified:* 26 functions are defined in more than one script. Most redefined: `list_tenant_members` (36, 37,
38, 42), `verify_api_key` (46, 85, 91), `user_tenant_ids` / `user_has_permission` / `user_is_tenant_admin`
(01/37, 91, v2/52), `handle_new_user` (01, 05, 88), `tenant_is_active` (91, v2/52), `purge_old_audit_logs` /
`fetch_audit_logs_page` (28, 67). The last script wins, so a fix in an earlier one is lost if a later copy
was made from an older body. TD-15 already hit this with 36/37 vs 42. The v2/52 rewrite of the tenant helpers is
covered by `91_tenant_suspension.test.mjs`. *Recommendation:* the rule in `12-database-standards.md` §5 (copy the
**latest** body, write "supersedes NN" in the header, add a test).

### DBA-18 · Growth hot spots (info)

| Table | Grows with | Partitioned (v2/53) | Retention today | Recommendation |
|---|---|---|---|---|
| `events` | every tracked event | yes, monthly | none (v2: 13 months) | 90 days raw (09 §4), rollups keep history |
| `engagement_log`, `customer_delivery_log` | every send / open / click | yes | none (v2: 13 months) | 13 months |
| `web_analytics_events` | every page view | yes (but DBA-07) | none (v2: 6 months) | fix DBA-07 first |
| `journey_instance_events` | every journey step | yes | none (v2: 6 months) | 6 months |
| `audit_logs` | admin actions | yes | **7 days** | DBA-11 |
| `web_push_outbox` | every push | no | 30 days for finished rows (`95:514`) | OK; index customer/subscriber (99) |
| `rtm_messages`, `data_job_run_logs`, `data_job_node_runs`, `mb_chatbot_messages`, `form_submissions`, `notifications`, `web_analytics_sessions`, `offer_decision_log` | traffic | no | none | per-table retention in `99_cron_reconcile` once volumes are measured (estimate: none exceeds 1M rows before ~50 active workspaces) |

---

## Read-only checks for the founder (SQL editor on dev, SELECT only)

**Q1 · which definer functions can the public key call?** (PGlite with Supabase grants: 89 rows today; after 99: the 8 allow-listed names plus 6 trigger functions)
```sql
SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS args
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.prosecdef AND has_function_privilege('anon', p.oid, 'EXECUTE')
ORDER BY 1;
```
**Q2 · anyone unexpected in a workspace?** (look for emails you don't know, especially with an admin role)
```sql
SELECT t.name AS workspace, p.email, r.slug AS role, tu.status, tu.created_at
FROM tenant_users tu JOIN tenants t ON t.id = tu.tenant_id
LEFT JOIN profiles p ON p.id = tu.user_id LEFT JOIN roles r ON r.id = tu.role_id
ORDER BY tu.created_at DESC LIMIT 50;
```
**Q3 · which scheduled jobs exist?**
```sql
SELECT jobname, schedule, active FROM cron.job ORDER BY jobname;
```

## Smoke test on dev (2026-12-02) and follow-ups

After 99 was applied, a smoke test on dev passed (verified):
- The public key is refused on the closed functions, and so is a signed-in member.
- Signed out, a published form loads and submits, and the invite page works.
- Signed in, 19 member RPCs and 16 screens work.

It also found two older bugs that predate 99 (both reproduced without 99). Both are fixed in `supabase/sql/100_fix_form_name_mapping_and_rtm_usage.sql`, test 12/12:
- The demo "Contact Us" forms on dev still mapped `name → customers.name` (seeded before sql/13 used `first_name`; the column was dropped in sql/21), so they couldn't submit. 100 remaps every customer-target form from `name` to `first_name`.
- `rtm_usage_summary` (sql/51) errored on every call because `SUM(bigint)` returns `numeric`. 100 adds `::bigint` casts.

The PGlite test harnesses now sort script names numerically (`100_` used to sort before `11_`).

## Tooling added

- `supabase/tests/sql/schema_lint.mjs`: the catalog audit above, repeatable (`npm run sql:lint`, `-- --v2`).
- Tests: `99_dba_function_grants.test.mjs` (18), `99_dba_fk_tenant_indexes.test.mjs` (10),
  `P01_drop_redundant_indexes.test.mjs` (5). The first two are added to `npm run test:sql:chain`.
