# Proposed SQL — NOT part of the pipeline

Scripts here are **destructive or need a separate founder verdict** (drops, renames, data rewrites).
`scripts/db` only reads `supabase/sql/NN_*.sql` and `supabase/sql/v2/NN_*.sql`, so nothing in this folder
is ever applied by `npm run db:apply` / `node scripts/db/apply.mjs`.

To adopt one: the founder gives the verdict (logged in `docs/cpo/10-decision-log.md`), then the CTO moves it
to the next free number in `supabase/sql/` in its own PR, with its test.

| File | Audit finding | What it drops | Verdict |
|---|---|---|---|
| `P01_drop_redundant_indexes.sql` | DBA-09 | 5 indexes that duplicate a UNIQUE index on the same columns | pending |
