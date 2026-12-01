# Analytics enhancements E1–E4 (proposed, D-028)

Follows the D-027 fixes (audit: `status/analytics-audit-2026-11-27.md`). One verdict per item; the founder decides.

| # | Enhancement | Verdict | Effort (estimate) | Cost |
|---|---|---|---|---|
| E1 | Workspace reporting time zone setting | **APPROVE** | ½ day | ₹0 |
| E2 | Channel & journey performance reports (replace the placeholder pages) | **APPROVE WITH CONDITIONS** | 2–3 days | ₹0 |
| E3 | Server-side Web Analytics rollups (remove the 10,000-event browser cap) | **DEFER** | 2 days | ₹0 |
| E4 | Conversion & revenue attribution per journey/campaign | **APPROVE WITH CONDITIONS** (most valuable) | 3 days | ₹0 |

---

## PROBLEM

- *Verified:* **nothing writes `converted` rows** into `engagement_log` (grep of `supabase/functions` and `supabase/sql`). So "Conversions" and "Revenue" are 0 on every screen. That breaks MVP acceptance criterion 5 ("sends → clicks → conversions → revenue per journey", `05-mvp-scope.md`).
- *Verified:* the reporting time zone is fixed at Asia/Kolkata unless someone edits `tenants.settings.timezone` in SQL. A brand selling in the UAE sees India days.
- *Verified:* `/journey-analytics` and `/reporting/*` (Channel Performance, Customer Analytics, Revenue Attribution) are placeholder pages, but the sidebar and Insights link to them.
- *Verified:* Web Analytics aggregates up to 10,000 events in the browser per load (TD-35). The module is frozen (`05-mvp-scope.md`).

## RECOMMENDATION

Build **E4 first**, then **E1**, then **E2** (channel report now, journey report once journeys run server-side, D-005). **Defer E3** until a paying customer uses Web Analytics at volume.

## WHY

- E4 turns "we sent pushes" into "we made ₹X", which is the number a D2C marketer pays for (D-007 ICP). It's on the January roadmap (`07-roadmap.md`) and is an MVP criterion.
- E1 is tiny and removes a hidden assumption (India time) before the first non-India customer.
- E2's channel view can be built today from data we already have. The journey view needs real journey runs, which is why it is conditional.
- E3 optimises a frozen module that no customer uses yet. The cap banner already makes truncation visible.

## PRODUCT DESIGN

**E1 Time zone** · Settings → Workspace → "Reporting time zone" select (searchable, IANA list), default Asia/Kolkata. Helper text: "Days on dashboards are counted in this time zone." Only owners/admins can edit; others see it read-only. States: saving, saved, error.

**E4 Attribution** · Settings → Attribution: a conversion event (default `purchase`), a revenue property (default `revenue` / `value`), a window (default 7 days) and a model (last click; last delivered as fallback, labelled as such).
- The campaign Reports tab and the journey report then show Conversions, Conversion rate (of delivered), Revenue, and Revenue per 1,000 delivered.
- Customer 360 timeline: "Converted (attributed to <campaign>)".
- Empty state: "No purchase events yet. Send `purchase` from your site or API to see revenue here."

**E2 Reports** · Reporting → Channel performance: one table per channel (sent, delivered %, click %, conversions, revenue) with a date range, plus a trend chart of one chosen metric (one axis). Journey performance (when D-005 lands): per-journey funnel entered → sent → clicked → converted → revenue, and a per-step table. Until then the Journey item is hidden, not a placeholder. Desktop-first; tables stay usable at tablet width.

## TECHNICAL ARCHITECTURE

- **E4:** a server job (pg_cron every 5 minutes, SQL function `attribute_conversions(p_since)`, SECURITY DEFINER, service_role only).
  - It scans new conversion events in `events` and finds the latest `clicked` row in `engagement_log` for the same customer within the window, falling back to `delivered`.
  - For each match it inserts one `converted` row with `metadata.revenue`, `attributed_to` (message id) and `model`.
  - It is idempotent: a unique key on (tenant, source event id) means the same order is never counted twice.
  - Everything runs on the server (non-negotiable 2); the browser only reads `campaign_engagement_summary` and `analytics_engagement_daily`, which already sum `converted` and revenue.
- **E1:** RPC `set_reporting_timezone(tz)` validates the zone against `pg_timezone_names` and the caller's role (owner/admin) before updating `tenants.settings`. Day buckets already follow the setting (sql/99, v2/60).
- **E2:** a new read function `channel_performance(p_tenant, p_env, p_from, p_to)`, SECURITY INVOKER with a membership check like sql/99. The journey report reads `rollup_journey_daily` plus the campaign summary.
- **E3 (deferred):** `rollup_web_daily` (site × day × page/source/device), refreshed by the existing rollup cron.

## DATABASE & API

- Additive only: a unique partial index on `engagement_log` for attributed rows (`tenant_id, (metadata->>'source_event_id')` where `event = 'converted'`), a `tenants.settings.attribution` JSON block (no new table), and three functions (`attribute_conversions`, `set_reporting_timezone`, `channel_performance`).
- RLS unchanged: reads go through existing tenant policies, and writes happen only in service-role jobs or role-checked RPCs. New scripts are `100_*` onward with PGlite tests (tenant isolation, idempotency, window edges, time zone).

## COST IMPACT

₹0. Everything runs in the existing Postgres and pg_cron. *Estimate:* the attribution job reads only new events since the last run, which is milliseconds per tenant at the current scale.

## SCALABILITY

- The attribution job uses an index on `(tenant_id, customer_id, timestamp)` on `engagement_log` (exists: `idx_engagement_customer`) and processes the new events incrementally.
- Reports read from the rollups once v2 is applied.
- *Assumption:* fine up to ~1M events per day across tenants; beyond that, batch per tenant through pgmq (v2/56 already exists).

## RISKS (+ rollback)

- **Wrong credit.** Last-click over-credits push for organic buyers. Mitigation: the model is shown on screen, the window is configurable, and a holdout group is a later option. Rollback: unschedule the job and delete rows where `metadata.model` is set (they are tagged).
- **Double counting.** Prevented by the unique index on the source event, with a test for it.
- **Time zone change.** Changing the zone re-buckets future days only, until a rollup re-count is run (v2/60 provides it). The settings screen says so.
- **Placeholder links removed (E2).** Low risk; restore with a flag.

## IMPLEMENTATION PLAN (small, testable increments)

1. **E4a:** SQL `attribute_conversions` + unique index + cron + PGlite tests (idempotent, window edges, tenant isolation). Dev check: send a test `purchase` event after clicking a test push and see revenue on the campaign Reports tab.
2. **E4b:** Attribution settings UI + empty states + Customer 360 line.
3. **E1:** `set_reporting_timezone` + settings field + test.
4. **E2a:** Channel performance report; hide the Journey / Customer / Revenue placeholder links until each exists.
5. **E2b** (after the D-005 journey worker): Journey performance report.
6. **E3:** only on a `/feature-planning` refresh citing a customer.

## ACCEPTANCE CRITERIA

- A `purchase` event with `revenue: 1499` within 7 days of a push click shows once (also after re-runs) as 1 conversion and ₹1,499 on that campaign's Reports tab and on Insights.
- A purchase without a prior message in the window is not attributed.
- Another workspace can never see or trigger attribution for this one (test).
- After switching the workspace time zone to Asia/Dubai, today's bucket follows Dubai midnight.
- No placeholder page is reachable from the sidebar.
- `npm run build`, the PGlite tests, `/code-review` and `/security-review` are clean, and the change has been checked on dev with the founder.

## FINAL DECISION

- **E4: APPROVE WITH CONDITIONS.** Server-side job only, last-click 7-day default shown on screen, idempotent with a test. Build first.
- **E1: APPROVE.** Owner/admin only, validated zone.
- **E2: APPROVE WITH CONDITIONS.** The channel report now; the journey report only after D-005 ships; hide placeholder links meanwhile.
- **E3: DEFER.** Web Analytics is frozen; revisit with a customer using it at volume.

Waiting for the founder's verdict before any code.
