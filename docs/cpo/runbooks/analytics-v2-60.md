# Runbook — analytics fixes (sql/99 + v2/60, D-027)

## Now: core script 99 (needed by the app on this branch)

Script 99 adds three read-only functions and changes no tables. It is safe to run at any time.

1. Apply the core scripts on dev. The pipeline picks up 99 automatically:
   `node scripts/db/apply.mjs apply --target dev --yes`
   It ends with the notice `99 complete`.
   (Or paste `supabase/sql/99_analytics_reporting.sql` into the Supabase SQL editor for `uqffhyaftlwetqigfenp`.)
2. Deploy or run the app from this branch.
3. Check Home, Insights, a campaign's Reports tab and Web Analytics. None should show a red
   "could not load" banner, and Insights should include today.

**Rollback:** the app commits can be reverted. The three functions are additive and can stay; to remove them:
`DROP FUNCTION public.analytics_engagement_daily(uuid,text,int), public.campaign_engagement_summary(uuid,text,uuid[]), public.analytics_timezone(uuid);`

## Later: v2/60, when the v2 scale layer (52–58) is applied

This needs v2/55 (rollup tables) and core 99. It moves Home/Insights onto the daily rollups, with the same
numbers (tested), and makes `refresh_rollups()` count days in the workspace time zone. Run it off-peak:
it re-counts 400 days of rollups in one transaction. If you paste it before v2/55 exists you get
`relation "public.rollup_engagement_daily" does not exist`. That is harmless: nothing is changed.
**Rollback:** re-run `v2/55_rollups.sql`, then re-run `99` (this restores the direct-count function).
