# Pending items (come back to these)

Started 2026-11-27. Each item is either an open decision or open work. Keep each one short, and
remove it here when it lands in the decision log or a PR.

| # | Item | Why it matters | What's needed | Owner | Status |
|---|---|---|---|---|---|
| 1 | **Marbee's permanent SDK domain**, e.g. `cdn.marbee.in` | Every brand's website points at it (the script tag and `marbee-push-sw.js`), so changing it later breaks every install. | Pick a domain and serve `/sdk/v1/*` from it (Cloudflare Pages, D-008). Then set it in the snippet generator. | CEO picks the domain, CTO wires it | Open |
| 2 | **Web Push on Shopify stores** (D-025, proposed) | Shopify can't host a file at the site root, so the standard install doesn't work there. | Plan ready: `specs/2026-11-27-web-push-shopify.md`, one Marbee Shopify app (app proxy + app embed), ~2.5–3 days, ₹0. Needs: CEO verdict, a Shopify Partner account and a dev store; then a ½-day spike before building. | CEO decides; CTO builds | **Parked 2026-11-27**: plan done, waiting for verdict |
| 3 | **Roll out Web Push to staging/production** | Only dev runs it today. | `runbooks/web-push-rollout.md`: deploy functions, SQL 95 + 96, worker secret, mark the default provider. | CEO runs, CTO verifies | Waiting for staging/prod projects |
| 4 | **Campaign UI calls `enqueue_web_push`** | The campaign screens don't exist yet; journeys still step in the browser (D-005). | When the campaign/journey worker is built, wire its push step to `enqueue_web_push`. | CTO | Later (D-005) |
| 5 | **Signed "identify" from the website** | Today only the brand's server (secret API key) can link a browser to a customer. | A signed-identity design (SEC-13) before allowing browser-side identify. | CTO | Later |
| 6 | **Daily fair-use cap per plan** | 100,000 pushes per workspace per day by default. Big brands will need more. | Decide caps per plan (pricing) and set `tenants.settings.web_push_daily_cap`. | CEO | Open |
| 7 | **Restore your normal dev server** | Port 5173 runs the branch worktree, which matches `main` now. | Optional: restart from the main folder after `git pull`. | CEO | Optional |
| 8 | **Analytics fixes on dev** (D-026) | Home, Insights, Campaign and Web Analytics numbers were wrong (audit: `analytics-audit-2026-11-27.md`). | Apply core script `sql/97` on dev (runbook `runbooks/analytics-v2-60.md`), check the screens, merge. `v2/60` (rollups) follows whenever the v2 scale layer is applied; v2/58 currently fails on partitioned tables (DBA fixing it). | CEO runs SQL, CTO verifies | Open |
| 9 | **Analytics enhancements** (E1–E4) | Marketers expect a time-zone setting, journey/channel reports, conversion attribution. | Verdict on `specs/2026-11-27-analytics-enhancements.md`. | CEO decides | Open |
