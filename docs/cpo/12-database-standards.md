# 12 — Database Standards

Rules for every new SQL script. They come from the 2026-11 DBA audit (`db/2026-11-dba-audit.md`) and
extend `09-security-baseline.md` §2. Check a script against them with
`npm run sql:lint` (catalog audit) and its own PGlite test.

## 1. Naming

| Object | Rule | Example |
|---|---|---|
| Table | `snake_case`, plural noun; module prefix only when the module owns many tables | `customers`, `mb_chatbot_sessions` |
| Primary key | `id uuid PRIMARY KEY DEFAULT gen_random_uuid()` (`uuid_generate_v7()` only on v2 partitioned tables) | |
| Foreign key column | `<singular>_id` | `journey_id` |
| Timestamps | `created_at timestamptz NOT NULL DEFAULT now()`; `updated_at` only with the `set_updated_at` trigger | |
| Status / type columns | `text` + `CHECK (col IN (…))`, never a Postgres enum (enums can't drop values) | |
| Index | `idx_<table>_<cols>`; unique: `uq_<table>_<cols>` | `idx_exclusions_customer_id` |
| Policy | `<table>_<who>_<cmd>` | `customers_member_read` |
| Function | verb first; internal helpers start with `_` | `enqueue_web_push`, `_require_roles_manage` |
| Column holding a secret | `*_sealed` (server-sealed) — never `*_encrypted` for plaintext | |

## 2. Every tenant table

```sql
CREATE TABLE IF NOT EXISTS public.things (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment text NOT NULL DEFAULT 'production'
              CHECK (environment IN ('development','staging','production')),
  -- …
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_things_tenant_id_environment ON public.things (tenant_id, environment);
CREATE TRIGGER things_updated_at BEFORE UPDATE ON public.things
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.things ENABLE ROW LEVEL SECURITY;
-- Read: any member. Write: the permission that guards the module (not just membership — DBA-10).
CREATE POLICY things_member_read ON public.things FOR SELECT TO authenticated
  USING (tenant_id IN (SELECT public.user_tenant_ids()));
CREATE POLICY things_manage_write ON public.things FOR ALL TO authenticated
  USING (public.user_has_permission(tenant_id, 'things.manage'))
  WITH CHECK (public.user_has_permission(tenant_id, 'things.manage'));
REVOKE ALL ON public.things FROM anon;          -- public reads go through an edge function or a view
```
- Wrap helper calls in `(SELECT …)` so Postgres evaluates them once per query, not per row.
- Child tables carry their own `tenant_id` (don't rely only on a join to the parent in the policy).
- Server-only tables: RLS on with **no** policies, plus `REVOKE ALL … FROM anon, authenticated`.
- Every new tenant table gets an isolation test (member of B can't read/write A's rows).

## 3. Functions

```sql
CREATE OR REPLACE FUNCTION public.do_thing(p_tenant_id uuid, …)
RETURNS … LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public, extensions   -- always pin
AS $$ BEGIN
  IF NOT public.user_has_permission(p_tenant_id, 'things.manage') THEN RAISE EXCEPTION 'forbidden'; END IF;
  …
END $$;
-- Supabase grants anon + authenticated EXECUTE on every new function by default.
-- REVOKE FROM PUBLIC alone is NOT enough (DBA-01).
REVOKE ALL ON FUNCTION public.do_thing(uuid, …) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.do_thing(uuid, …) TO authenticated;      -- or service_role only
```
- `SECURITY DEFINER` only when the function must see across RLS; then it must check the caller itself
  (membership / permission of the **row's** tenant, never a tenant id it was merely given).
- Server-only (cron, workers, edge functions): `REVOKE ALL … FROM PUBLIC, anon, authenticated; GRANT … TO service_role`.
- A function that writes is `VOLATILE` (SEC-15).
- Anything anon must call is listed in the allow-list in `99_dba_audit_fixes.sql` with a reason.

## 4. Indexes

- Index every foreign-key column (child side), unless the FK points at `auth.users` for an audit field.
- Every tenant table has an index whose **first** column is `tenant_id`.
- Don't add an index that repeats a UNIQUE constraint's columns (it already is an index) or a left prefix of one.
- Large existing tables: `CREATE INDEX CONCURRENTLY` (run on its own, outside a transaction).
- Partitioned tables: unique keys must include the partition key — check every `ON CONFLICT` target in code
  before partitioning a table (DBA-07).

## 5. Migration scripts

1. One path: a new numbered file `supabase/sql/NN_<what>.sql` (next free number, 3 digits from 100 on; check open PRs first). Runner and test harnesses order scripts numerically.
   v2 scale layer: `supabase/sql/v2/NN_*.sql`. Never `supabase/migrations/`.
2. **Never edit a script after it has been applied anywhere** — the runner reports checksum drift. Fix
   forward with a new script. (A script not yet applied in any environment, e.g. v2 today, may be corrected.)
3. Re-runnable: `IF NOT EXISTS`, `CREATE OR REPLACE`, `DROP POLICY IF EXISTS` before `CREATE POLICY`, guarded `DO` blocks.
4. Redefining a function: copy the **latest** body (grep all scripts for it), and write
   `-- supersedes NN` in the header. Re-state its REVOKE/GRANT lines (`CREATE OR REPLACE` keeps grants, a
   new signature does not).
5. Additive by default. Drops, renames, data rewrites and column type changes are **destructive**: they go in
   `supabase/sql/proposed/` with a test, and move into the chain only after a founder verdict, one at a time.
6. Each script has a header (why · what · re-run safety · rollback) and a PGlite test
   `supabase/tests/sql/NN_*.test.mjs` that builds 01..NN-1, runs the script **twice**, and checks the
   behaviour (and, for grants, runs with Supabase's default privileges emulated — see the 99_dba_function_grants test).
7. Cron jobs: schedule idempotently by name, and no-op cleanly if `pg_cron`/`pg_net`/Vault are missing.
8. Before a PR: `npm run sql:dryrun`, `npm run test:sql:chain`, `npm run sql:lint`.

## 6. The ledger

- `node scripts/db/apply.mjs apply --target <env> --yes` applies pending scripts in order and records each
  in `public._marbee_schema_ledger` (script, phase, sha-256 checksum, mode applied/baseline, applied_by,
  duration, applied_at; RLS on, no app access). Only the founder runs it against dev/prod.
- `status` shows pending scripts and checksum drift. A script run by hand in the SQL editor is not in the
  ledger; the next `apply` re-runs it (harmless only because of rule 5.3).
- `supabase/sql/manifest.json` lists scripts the pipeline must skip (recovery and dev-only tools).

## 7. Retention (target)

| Data | Keep |
|---|---|
| Raw events, analytics events | 90 days (rollups keep history) |
| Engagement / delivery logs | 13 months |
| Journey step history | 6 months |
| Audit log: security types (role, member, key, credentials, provider, tenant) | ≥ 365 days |
| Audit log: other types | 90 days |
| Queues / outboxes, finished rows | 30 days |

Purges run from pg_cron (never from the browser) in batches, or as `DROP PARTITION` on v2 tables.
