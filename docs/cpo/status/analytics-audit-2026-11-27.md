# Analytics audit — 27 Nov 2026

Branch `claude/analytics-fixes`. Scope: every analytics screen in `apps/web` and the data under it.

## Map of analytics surfaces

| Screen | Route | Data before this fix | Data after |
|---|---|---|---|
| Home ("Pulse") | `/dashboard` | raw `engagement_log` rows counted in the browser | `analytics_engagement_daily()` (sql/99, from `engagement_log`; v2/60 switches it to `rollup_engagement_daily`) |
| Insights | `/insights` | `rollup_engagement_daily` read directly, keyed on browser days | same function, server days |
| Campaigns list | `/campaigns` | raw `engagement_log`, `limit(20000)` | `campaign_engagement_summary()` (sql/99) |
| Campaign → Reports / Performance | `/campaigns/:id` | same raw rows | same function |
| Web Analytics | `/reporting/web-analytics` | oldest 1,000 `web_analytics_events` + localStorage cache, filtered in the browser | the selected range, newest first, up to 10,000 events, from the database only |
| Journey Analytics, Reporting/* | `/journey-analytics`, `/reporting/*` | placeholder pages | unchanged (enhancement E2) |

Writers of `engagement_log`: `complete_web_push` (sql/95, delivered/failed), `channel-send` (delivered/failed),
`push-engage` (clicked, deduped per message), `events-ingest` / `events-worker` (a "sent" row per matched trigger).
Rollups: `refresh_rollups()` every 2 minutes (v2/57 cron).

## What was broken

| # | Pri | Where | What the user saw | Cause | Status |
|---|---|---|---|---|---|
| A1 | P1 | Home, Insights, campaign charts | In India every daily bar was one day off; Insights never included today | Server counted UTC days, the browser keyed buckets on `toISOString()` of local midnight | **Fixed**: days counted on the server in the workspace's time zone |
| A2 | P1 | Home | "Today" counts stopped at 1,000 | Raw rows downloaded with no limit; PostgREST returns at most 1,000 | **Fixed**: server counts |
| A3 | P1 | Home, Insights | Engagement rate could pass 100% | Engaged = opened + clicked (one message counted twice) | **Fixed**: unique messages opened or clicked |
| A4 | P1 | Home, Insights | Web Push "Sent" = 0, delivery rate blank | The push worker logs delivered/failed but never "sent" | **Fixed**: sent = max(sent, delivered + failed) per day and channel |
| A5 | P1 | Campaigns list + Reports | Older or bigger campaigns showed too few sends/opens/clicks | `limit(20000)` is silently capped at 1,000 | **Fixed**: server counts, 500 campaigns per call |
| A6 | P1 | Web Analytics | A site past 1,000 events never showed new data | Query took the oldest 1,000 events, then filtered by date in the browser | **Fixed** |
| A7 | P1 | Web Analytics | Made-up values shown as real: campaign "Active_Campaign" / "Main_Funnel", "+15% Conversion Potential", every page showing the site bounce rate | Hard-coded strings | **Fixed**: real UTM names, per-landing-page bounce, factual insights |
| A8 | P1 | Web Analytics | Filtering by device/browser/source scaled totals by a ratio (estimates shown as counts); several cards ignored filters | Ratio scaling | **Fixed**: filters select sessions, every number recomputed |
| A9 | P2 | Web Analytics | Sources/devices labelled "sessions" were event counts; bounce sessions given a fake 15 s; 2-day hourly chart merged both days' hours | Definitions | **Fixed** |
| A10 | P2 | Home, Insights | "+100%" when the previous period was 0; rates showed "0%" when there was no data | Display | **Fixed**: no delta / "—" |
| A11 | P2 | Home, Insights, Campaigns | Errors were silent (blank or zero) | No error UI | **Fixed**: visible error message |
| A12 | P2 | Web Analytics → AI Brain / Agent Hub tabs | Heuristic figures ("+12% conversion velocity", revenue attribution 90) look like measurements | Hard-coded | **Removed** at the founder's request (tabs and components deleted). The Setup tab's "visitor simulator", which wrote fake visits into real data, was removed too. |
| A13 | P2 | Insights footer | Links to "Journey Analytics" and "Channel Performance" open placeholder pages | Not built | **Open**: E2 |
| A14 | P3 | Web Analytics | More than 10,000 events in a range → numbers use the newest 10,000 (a banner says so) | Browser-side aggregation | **Open**: E3 (server-side web rollups) |

**Security note found in passing:** the main checkout's `apps/web/.env.local` has `VITE_OPENAI_API_KEY`.
Every `VITE_*` value ends up in the browser bundle. Remove it (D-018: the browser never holds an AI key).

## Metric definitions (now one source: `apps/web/src/lib/analytics-metrics.ts`)

- **Sent**: messages Marbee tried to send. Per day × channel = max(sent rows, delivered + failed).
- **Delivered**: accepted by the provider. **Engaged**: unique messages opened or clicked.
- **Rates**: delivery = delivered/sent · engagement = engaged/delivered · click = clicked/delivered · conversion = converted/delivered.
- **Days**: the workspace's reporting time zone, `tenants.settings.timezone`, default `Asia/Kolkata` (D-027).
- **Campaign "Sent"** = max(pipeline send totals + logged "sent" events, delivered + failed). It is never below the outcomes (Web Push logs only outcomes), and pipeline push sends are not double counted. Found on dev on 1 Dec: campaign "ads" showed Sent 0 / Delivered 5; it now shows Sent 7 (5 delivered + 2 failed).
- **Web Analytics**: session = events sharing a session id; bounce = at most one pageview; duration = last − first event (30 min cap); shares are shares of sessions.

## UI (founder request, 27 Nov)

The Web Analytics Overview was rebuilt as `components/analytics/WebAnalyticsOverview.tsx`. It has one filter row, six KPI tiles, one single-colour trend chart with hover details, and ranked lists for pages, sources, devices, browsers and locations, plus events and UTM tables. Tabs are now Overview · Setup & Web Push · Settings, with no emoji. The Sessions tab (heuristic session "replays" partly built from browser-cached events) was removed at the founder's request on 1 Dec. Dev preview with sample data: `/dev/web-analytics`.

## Tests

- `npm run test:sql:v2`: PGlite, 34 checks (time-zone days, unique engaged, incremental = full refresh, permissions, campaign summary, revenue).
- `npm run test:web`: 17 checks for the metric definitions and the Web Analytics computations.

## Checked on dev (1 Dec, founder's Chrome, workspace "Demo Organization")

- **Home:** Web Push 8 sent, 7 delivered (88%), 1 engaged. Before the fix, Sent was 0 for push.
- **Insights:** "Days are counted in Asia/Kolkata time. Today is included." 7-day view: 52 sent, 85% delivery, 23% engagement; today (Tue) has a bar. `analytics_engagement_daily` returns 200.
- **Campaign "ads" → Reports:** `campaign_engagement_summary` returns 200; Sent 7 / Delivered 5 / Failed 2; the sent-per-day chart shows the 29 Sep sends.
- **Web Analytics:** the new Overview loads real events (2 sessions, 1 visitor, /pricing). No error banners or console errors on any screen.
