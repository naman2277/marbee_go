# Runbook — analytics fixes (v2/60, D-026)

Do the steps in this order. Run each one off-peak: step 2 re-counts 400 days of rollups in one transaction.

1. **Check what dev already has.**
   `node scripts/db/apply.mjs status --target dev`
   Look for v2 scripts 52–59 as applied or pending.
2. **Apply the SQL before the app.**
   - If v2 52–58 are already applied, run:
     `node scripts/db/apply.mjs apply --target dev --phase v2 --yes`
     Only 60 runs.
   - If 58 is still pending, the v2 phase stops at 58 ("cannot specify storage parameters for a
     partitioned table") until the DBA fix lands. In that case, open the Supabase SQL editor for
     `uqffhyaftlwetqigfenp` and paste `supabase/sql/v2/60_analytics_reporting.sql` on its own. It needs only
     the rollup tables from v2/55. Check that they exist first:
     `select to_regclass('public.rollup_engagement_daily');`
     It must not return null. If it does, v2/55 is missing; stop and tell the CTO.
   - The script ends with the notice `v2/60 complete`.
3. **Deploy the app** from this branch, or merge it to `main`.
4. **Check.** Open Home, Insights, a campaign's Reports tab and Web Analytics. None should show a red
   "could not load" banner, and today's numbers should appear on Insights.

**Rollback:** re-run `supabase/sql/v2/55_rollups.sql`, which restores the UTC-day `refresh_rollups`, and
revert the app commits. The new column and functions are additive and can stay.
