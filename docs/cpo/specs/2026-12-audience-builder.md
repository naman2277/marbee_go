# Audience Builder & Server Cohort Engine — spec

- **Date:** 2026-12-11 · **Owner:** CTO (AI) · **Decision:** D-054 (Proposed) · **Priority:** P1
- **Reservations:** SQL **140–149**, decision **D-054**.
- **Founder brief (his words, lightly cleaned):** "Revamp the Audience tab under Customers; I need the strongest engine
  to build cohorts. A cleaner home page with two options, **Build Audience** and **Build with AI**, plus a tab of
  **AI Recommended Audiences**. One-click create, based on the schema and the business. AI keeps recommending the
  logic, with conditions fully written; the customer just reviews and creates it. This should be the most powerful
  asset of my product."
- **Mockup:** `docs/cpo/specs/mockups/audience-builder/index.html` (open it in a browser; five screens).
- **Related:** D-047 (Audience step), D-053 (Read Audience, phase A; phase B is this spec), TD-06, TD-31, TD-41,
  SEC-24, MVP scope row "Audiences: one builder".

---

## 1. PROBLEM

**Verified (code read 2026-12-11):**

1. **Marbee has two audience builders, and customers see the weaker one.**
   - `/customers/audiences` uses the old filter builder (`AudienceDiyBuilder`, `AudienceAiPanel`, `lib/audiences.ts`):
     flat field filters only.
   - The strong builder (`components/cohorts/*` and `lib/cohorts/*`) only runs on the dev page `/dev/cohort-studio`.
     It has:
     - an IR (intermediate representation) with 8 condition types: property, event, sequence, retention, metric,
       cohort, relative event and account rollup;
     - AND/OR/NOT groups and relative time windows;
     - a validator, a 3-tier AI agent and 17 templates.
2. **No audience is computed on the server.**
   - Every count and member list is worked out in the browser over a sample: 5,000 profiles and 20,000 events
     (`lib/cohorts/evaluate.ts`).
   - On a brand with 200,000 customers, the number on screen is a guess from 2.5% of them, and people outside the
     sample can never be members.
   - `compileToSql()` in `lib/cohorts/compile.ts` produces SQL text for display only. Nothing runs it.
3. **"Scheduled refresh" only runs while somebody has the page open.** `useAudienceScheduler` is a browser
   `setInterval`, so a dynamic audience is stale whenever nobody is looking at it.
4. **Downstream steps can't use rule-based audiences.**
   - Read Audience (D-053) refuses behaviour rules and calculated fields.
   - Web Push audiences resolve at most 1,000 rows in the browser (TD-31).
   - Journeys and RTM can't target a live audience at all.
5. **The AI is weak and partly unsafe.**
   - The studio calls an edge function `cohort-ai` that **does not exist**, so it always falls back to the local
     keyword parser.
   - The production page calls `audience-ai`, which:
     - has **no caller authentication** (SEC-24);
     - uses Marbee's platform OpenAI key;
     - **debits no credits**;
     - returns flat rules, not IR.
6. **There are no recommendations.** `discoverCohorts()` suggests templates by matching catalog names in the browser.
   It doesn't use real field statistics, business type or data volumes, and nothing estimates a size.
7. **Membership table is writable by any member.** The `cohort_members` policy is `FOR ALL` with `GRANT ALL` to
   `authenticated` (sql/64). Any signed-in user of a workspace can write membership rows that campaigns trust.

### Design review of today's Audience tab (against `06-design-system.md`)

| # | Finding | Rule |
|---|---|---|
| UX-1 | The page is titled "Audience Cohorts". The creation modes are **tabs** (Cohorts / DIY / AI) next to the list, so "make one" and "find one" compete. A "Choose Cohort Creation Mode" screen adds another step before any work. | §2.1 one primary action; §2.3 list pattern |
| UX-2 | Mixed colours: `bg-purple-100 text-purple-600` icons next to `brand-600` buttons. | §1, §3 tokens |
| UX-3 | `font-bold` / `font-black` on almost every label and button, so nothing stands out. | §3 type scale |
| UX-4 | The rule builder is flat (field · operator · value · and/or). It has no groups, no "did / didn't do", no time windows and no plain-English summary. | §2.7 progressive disclosure, done wrong way round |
| UX-5 | Counts carry no label saying they are sampled. A marketer can't tell a guess from a fact. | Charter: verify, don't assume |
| UX-6 | The list cards have no reachability by channel. A marketer learns that 40% of an audience can't be emailed only after the send. | Product |
| UX-7 | The studio (dev) has the right 3-panel pattern, but `CohortInspector` calls `useMemo` conditionally (TD-26), which can crash. | §2.2 studio pattern |

---

## 2. RECOMMENDATION

Build **one audience product on one server engine**, in four increments, and retire the old builder once the new one
matches it.

1. **Server cohort engine (the foundation).** A whitelist compiler that turns IR into SQL. It runs **inside Postgres**
   and sits behind RPCs that take IR, never SQL. It provides:
   - exact counts, with a labelled estimate for very large brands;
   - member lists;
   - scheduled refresh into `cohort_members` by `pg_cron`;
   - per-customer rollups (activity per day, and RFM/lifecycle) so behaviour rules stay fast.

   Every consumer uses it: the studio, Read Audience, Web Push, journeys, RTM and Buddy/MCP.
2. **A new Audience home.** It has a list with search and two primary actions, **Build audience** and **Build with
   AI**, plus a **Recommended for you** tab.
3. **Build** = the existing cohort studio, promoted and polished. **Build with AI** = natural language to IR, using a
   rewritten, authenticated `audience-ai` that charges credits. The result opens in the same studio with a
   plain-English explanation and a live server count.
4. **AI Recommended Audiences.** Two layers:
   - a free, deterministic library of D2C recipes, matched to *this* brand's schema, events and business type;
   - an optional weekly AI pass that ranks them, explains why each matters for this brand, and proposes a few custom
     ones.

   Every recommendation is IR, validated on the server, with an estimated size and a suggested channel. One click
   opens a review, and **Create** saves it.

## 3. WHY

- Audience precision is what the other modules spend. Every campaign, journey and RTM message is only as good as
  who it reaches, so a strong engine raises every module at once.
- The expensive part, the IR, the validator, the studio UI and the templates, **already exists and is good**.
  What's missing is the server runtime (charter non-negotiable #2) and the product shell around it. This is
  finishing work, not a rewrite (#6 protect what works).
- **Compiling inside Postgres is the safest design:**
  - no SQL text ever crosses the network;
  - the tenant comes from the JWT;
  - identifiers come only from a catalog whitelist;
  - values are always literals made by `format('%L')`;
  - it is testable with PGlite like the rest of `supabase/sql`.
- Recommendations from a **recipe library first, AI second** cost ₹0 for most of the value. The AI adds wording and
  ranking for a few paise per brand per week.

**Rejected:**
- **A separate analytics database such as ClickHouse.** It breaks the "lean" rule and has no measured need at our
  volumes.
- **Compiling in Deno and executing the SQL string.** That needs a "run this SQL" function, which is the exact hole
  we must never build.
- **Keeping the browser evaluator as the source of truth.** It is sampled, it doesn't scale and it breaks rule #2.
- **Letting the LLM write SQL.** It is unsafe and unverifiable.

---

## 4. PRODUCT DESIGN

> **Founder direction (2026-12-11) — this overrides §4.2 where they differ:**
> "Keep the UI same, and also the look and feel, with features looking as they are. Just wanted a cleaner UI with
> strong backend."
>
> So the existing Audience screens keep their components, styling and features:
> - `AudiencePage`, `AudienceCohortCard`, `AudienceDiyBuilder`, `AudienceAiPanel` and `AudienceDetailPage`;
> - the rounded cards, stat tiles, slate/brand colours, filter pills and refresh panel.
>
> The dev-only cohort studio is **not** promoted to replace them. The HTML mockup only shows the *flow*; it is not
> the visual target.
>
> **The clean-up, and nothing more:**
> 1. **Header:**
>    - title "Audiences";
>    - **Build audience** (opens today's DIY builder) and **Build with AI** (opens today's AI panel) replace
>      "Create Cohort";
>    - the "Choose Cohort Creation Mode" pop-up goes, so creating takes one click less;
>    - "Refresh All" stays as a secondary button.
> 2. **Tabs:** today's Cohorts / DIY / AI tabs become **Audiences** and **Recommended**. DIY and AI are reached from
>    the two header buttons and keep their current screens, with a "← Audiences" back link.
> 3. **Stat tiles:** the same 4 tiles. "Connected Schemas: Customer +" (a placeholder) shows the real schema count.
>    "Total Reachable Members" becomes the real server count.
> 4. **Templates bar:** "1-Click Ready Cohort Templates" moves into the Recommended tab. It shows as the same
>    card style as today's cohort cards, each with its written conditions, size and a **Review → Create** button.
> 5. **Cards:**
>    - the same `AudienceCohortCard`;
>    - sizes now come from the server engine, and an estimate shows "≈";
>    - a small reachability line (Email · WhatsApp · SMS · Push) is added inside the existing card.
> 6. **Builders:**
>    - `AudienceDiyBuilder` keeps its look. Its row picker gains the engine's extra condition types (did / didn't
>      do an event, in a time window, RFM / lifecycle, reachable on a channel, in / not in another audience,
>      groups) as more options **in the same row style**;
>    - the count under the builder becomes the exact server count;
>    - `AudienceAiPanel` keeps its look and calls the rewritten, authenticated `audience-ai`.
>
> **Backend:** §5–§6 are unchanged. This is where the work goes.

### 4.1 User journeys

**A. "I know what I want"** (Build audience)
Home → **Build audience** → studio opens on an empty rule tree, with quick-start chips (Bought in last 30 days ·
Hasn't bought in 90 days · Abandoned cart · Opted in to WhatsApp) → add conditions → the live count updates
(debounced 600 ms) → **Review & create**.

**B. "I can describe it"** (Build with AI)
Home → **Build with AI** → a prompt box with examples. For example, the marketer types: "Women in Mumbai who bought
skincare twice in the last 90 days but nothing in the last 30, reachable on WhatsApp".
→ The AI returns:
- a rule tree;
- a plain-English summary;
- any assumptions ("skincare = product_category 'Skincare'");
- unresolved words with suggestions.

→ The marketer edits the tree, or chats further ("exclude people who got a message this week") → **Review & create**.

**C. "Tell me what I should target"** (Recommended)
Home → **Recommended** tab → cards ranked by value, for example: "High-value at risk: 1,240 people · ₹18.6L
lifetime revenue · Suggested: WhatsApp win-back with offer".
→ **Review** shows:
- the full written conditions;
- why it matters;
- size and reachability per channel;
- a sample of 10 members.

→ **Create audience** is one click, or **Customise** to open it in the studio first.

**D. Use it.** The audience detail page has these actions: **Use in campaign**, **Use in journey**, **Use in RTM**,
**Export CSV** and **Compare**.

### 4.2 Screens

The mockup shows each screen. Patterns come from `06-design-system.md`.

**S1. Audience home** (list pattern)
- **PageHeader.** Title "Audiences", subtitle "Who you can reach, and how many". On the right: **Build with AI**
  (outline, sparkle icon) and **Build audience** (primary `brand-600`).

  This page has two primary actions on purpose. The founder asked for both, and they are the two ways in. "Build" is
  the filled one so §2.1 still holds visually.
- **Segmented tabs:** All audiences (n) · Recommended (n, with a "new" dot when the weekly refresh adds some) ·
  Archived.
- **Filter bar:** search · type (Dynamic / Static) · status · folder · tag · owner · sort (updated, size, name).
- **Table** (default; grid toggle). Columns:
  - Name + one-line summary;
  - Size, with ▲▼ change since last refresh;
  - Reachable (mini bars for Email / WhatsApp / SMS / Push);
  - Type;
  - Refreshed (relative time, with "Estimate" when sampled);
  - Used in (campaign/journey count);
  - ⋯ menu: Open, Duplicate, Compare, Export, Archive.
- **Bulk:** archive, delete (confirm), add tag.
- **Empty state:** "No audiences yet." The two CTAs plus the top 3 recommendations inline. A new brand should
  never see an empty page.
- **States:** skeleton rows; error with retry; "Counting…" shimmer on size while a refresh runs.

**S2. Build audience** (studio pattern, full-screen)
- **Top bar:** name (inline edit) · Dynamic/Static switch · undo/redo · **Save draft** · **Review & create**
  (primary).
- **Left, "Add condition" library**, grouped as:
  - Profile (fields from the schema registry);
  - Behaviour (events);
  - Purchases (RFM, revenue, orders);
  - Engagement (opened, clicked, delivered by channel);
  - Reachability;
  - Other audiences.

  There is search across all of them, and "Popular" shows the 6 most-used fields and events for this brand.
- **Centre:** the rule tree.
  - Groups show as cards with an AND/OR pill and a NOT toggle.
  - Each condition reads as a sentence: "**Did** `Order placed` **at least 2 times** in the **last 90 days** where
    `category` is `Skincare`".
  - Drag to reorder; collapse.
  - Each condition shows its own match count ("−3,410 people"), so the marketer sees which rule shrinks the
    audience most.
- **Right, live panel:**
  - **Size** (big number, exact or "≈ 12,400 ± 2%");
  - trend sparkline (once refreshed);
  - reachability per channel;
  - a sample of members (name, last activity), where clicking one shows *why* they match;
  - a plain-English summary;
  - warnings from the validator ("No events of this type in the last 90 days").
- **Advanced (collapsed):** "Show SQL" (read-only, server-compiled), refresh schedule, holdout %, folder/tags.

**S3. Build with AI**
A large prompt box with 6 example chips drawn from this brand's catalog. The result comes back in 2–6 s: the studio
(S2) opens with the rule tree filled in, plus an **AI card** above the tree showing:
- *Understood:* the restated request;
- *Assumptions;*
- *Couldn't match:* a word with "did you mean" buttons;
- a confidence badge.

A chat line under the card ("Refine…") edits the current IR, for example "only people who opted in to WhatsApp".
The footer shows credits used ("1 AI credit · 482 left").

**S4. Recommended audiences**
- Cards in a responsive grid (3 / 2 / 1 columns). Each card has:
  - a goal tag (Win back · Grow · Retain · Convert · Reach);
  - the name;
  - why it matters (1 line);
  - the size and its value (₹ revenue at stake when purchase data exists);
  - a suggested channel chip;
  - **Review** (primary) and **Dismiss**.
- "Why these?" shows what Marbee looked at: data sources, business type and last refresh date.
- **Refresh recommendations** (rate-limited to once per day) shows its credit cost.
- **Not enough data:** "Connect your store or send purchase events to unlock 9 more recommendations." It links to
  the Connectors screen.

**S5. Review & create** (side sheet from S2/S3/S4, or a page)
- The name (editable) and description.
- **Conditions, fully written** as numbered sentences, with exclusions listed separately.
- Size, reachability per channel, and a sample of 10.
- Dynamic or Static:
  - Dynamic refreshes on a schedule (every hour / 6 hours / daily, default daily);
  - Static freezes today's members.
- **Global guardrails** are always on and visible:
  - excludes unsubscribed people and the exclusion list;
  - excludes deleted and merged profiles.
- **Create audience** (primary) · **Edit conditions** (outline).
- After creating: a toast plus "Use it now" chips (Campaign · Journey · RTM).

**S6. Audience detail** (object dashboard pattern)
- Header: name, status pill, mono meta line (ID, type, size, refreshed, owner).
- **Tabs:**
  - Overview (size trend, reachability, top attributes of members);
  - Members (paged, searchable, Export CSV);
  - Rules (read-only tree + "Edit");
  - Versions (each save, a diff and a restore);
  - Usage (campaigns, journeys, RTM using it);
  - Activity (refresh log, audit).
- **Compare** opens a two-audience overlap: a Venn diagram with "only A / both / only B", each part saveable as a
  new audience.

### 4.3 Interactions and states

- Counts are server calls, debounced, and the latest request wins (abort the earlier ones). While counting, the old
  number stays greyed with a spinner, so it never jumps to 0.
- An invalid IR (from the validator) blocks Create and highlights the node; the count shows "Fix 1 rule to see the
  size".
- Undo/redo cover tree edits, AI edits included.
- Keyboard:
  - `/` focuses the library search;
  - `Enter` adds the highlighted condition;
  - `⌘/Ctrl+Z` undoes.
- **Responsive:** home and Recommended work at tablet width. The studio needs ≥ 1024 px; below that, the right panel
  becomes a bottom sheet.

---

## 5. TECHNICAL ARCHITECTURE

```
Browser (designs, previews)                    Postgres (runs)                          Edge functions
──────────────────────────                     ───────────────                          ──────────────
Studio / AI / Recommended UI                    audience_catalog()  ─ whitelist          audience-ai      (NL → IR, credits)
  │  IR (JSON) only                             audience_compile(ir) ─ IR → SQL text     audience-recommend (weekly + on demand)
  ├─ rpc audience_count(ir)        ─────────▶  audience_count / audience_sample           │ both: JWT auth, tenant from
  ├─ rpc audience_sample(ir, n)                audience_condition_counts                  │ membership, ai-access credits,
  ├─ rpc audience_explain_member(ir, id)       audience_refresh(id)  ← pg_cron            │ IR validated server-side
  └─ rpc audience_save / create                cohort_members  (server-written only)      ▼
                                               customer_activity_daily  ← cron rollup   rpc audience_validate(ir)
Workflow worker / RTM / Web Push / MCP ─────▶  audience_members_for(…)  (service only)
```

### 5.1 The compiler: `audience_compile(p_ir jsonb, p_tenant uuid, p_env text) → text` (PL/pgSQL, internal)

- **Never callable by clients.** `REVOKE` from `PUBLIC`, `anon` and `authenticated` (anon is revoked explicitly,
  per DBA-01). Only the public wrapper RPCs call it.
- **The tenant is never a parameter of a public RPC.** Wrappers resolve it with `user_tenant_ids()` plus
  `user_has_permission(tenant, 'audiences.view')`. Service-only variants take it from the worker.
- It walks the IR JSON recursively, with a maximum depth of 6, at most 60 conditions and a 64 KB IR.
- **Identifiers:** only from `audience_catalog(tenant, env)`. That is:
  - the schema registry (`schema_definitions` / `schema_fields`) for this tenant, where field keys must also exist
    as real columns (`information_schema`) of the whitelisted table;
  - plus a fixed list of built-in metrics.

  Everything is emitted with `format('%I')`. An unknown field is an error, never a pass-through.
- **Values:** always `format('%L')` and cast to the field's declared type (`::numeric`, `::timestamptz`, …).
  - Lists are at most 500 items.
  - Strings are at most 500 characters.
  - `contains` uses `ILIKE` with `%`, `_` and `\` escaped.
- **Operators:** looked up in a `CASE` table. An unknown operator raises an error.
- **Output:** one `SELECT c.id FROM customers c WHERE c.tenant_id = $t AND c.environment = $e AND c.deleted_at IS
  NULL AND c.status <> 'merged' AND (<tree>)`. Each condition becomes an `EXISTS` or `NOT EXISTS` subquery, or a
  predicate on `c`.
- The wrappers run it with `EXECUTE … USING` (tenant and environment are bind parameters, not text), under:
  - `SET LOCAL statement_timeout = '8s'` for previews and `'120s'` for refresh;
  - `SET LOCAL work_mem = '64MB'`.

### 5.2 What each condition compiles to

| IR kind | SQL shape | Data |
|---|---|---|
| property | `c.<col> <op> <lit>`; date windows → `c.<col> >= now() - interval` | `customers` (or the schema's table) |
| event (count / sum / avg / min / max / distinct_days, did / did_not, window, filters) | day-grain window and no property filter → `customer_activity_daily`; otherwise `(SELECT agg FROM events e WHERE e.tenant_id=… AND e.customer_id=c.id AND e.event_type=%L AND e.timestamp >= … AND e.properties->>%L …) <op> n` | `events` (index `idx_events_customer`) |
| metric (RFM, revenue, orders, AOV, engagement score, last seen) | `m.<metric> <op> n` via `LEFT JOIN customer_metrics m` | `customer_metrics` (new) |
| cohort (member / not member) | `[NOT] EXISTS (SELECT 1 FROM cohort_members WHERE cohort_id = %L …)`; cycles refused | `cohort_members` |
| **reachable** *(new)* {channel} | consent column + contact present + `NOT EXISTS exclusions` + (push: an active `web_push_subscribers` row) | existing tables |
| **engagement** *(new)* {channel, action: delivered / opened / clicked / bounced, count, window} | `EXISTS` on `engagement_log` | `engagement_log` |
| **related_record** *(new)* {schema, filters, count / sum} | `EXISTS` / aggregate on the related custom-schema table via its registered `customer_id` link | custom schema tables |
| sequence, relative_event, retention | window functions over `events` per customer (Phase 4) | `events` |
| account_rollup | **not compiled**; the validator refuses it on the server until B2B is in scope (P3) | — |

### 5.3 Missing condition types and operators to add

| Add | Why (D2C) | Phase |
|---|---|---|
| `reachable` condition per channel | "Who can I actually message?": the most common filter | 1 |
| Global guardrails (unsubscribed / exclusion list / deleted / merged) always applied | Can't be forgotten | 1 |
| Property: `in_last` / `in_next N days` on dates; `anniversary_in` (birthday or signup this week or month); `is_true` / `is_false`; `is_empty` for text; case-insensitive `equals` | Birthday campaigns, recency on profile dates | 1 |
| `metric` on built-in RFM: `recency_days`, `frequency_orders`, `monetary_total`, `aov`, `rfm_segment` (Champions … Lost, 11 segments), `lifecycle_stage` (New / Active / At risk / Lapsed / Churned) | Win-back, VIP and loyalty: the core D2C plays | 1 |
| `engagement` condition | "Clicked an email but didn't buy" | 2 |
| `metric_percentile` (top / bottom N% by a metric) | "Top 10% spenders" without guessing a ₹ number | 2 |
| `related_record` (cross-schema) | Orders, subscriptions or tickets kept in custom schemas | 3 |
| Event property `most_frequent` (favourite category or brand) | Category affinity | 3 |
| Sequence / relative event / retention compiled to SQL | Cart abandonment with "no purchase within 2 h"; funnels | 4 |
| Holdout split (random N% control group, stable hash of customer_id) | Measuring lift | 4 |

### 5.4 Purchase roles ("semantic roles"): how the engine adapts to each brand

Brands name events differently: `order_placed`, `Order Completed`, `purchase`, `checkout_success`.
- A small table, `audience_semantic_roles`, maps roles to this tenant's events and properties. The roles are
  `purchase`, `add_to_cart`, `checkout_started`, `product_viewed`, `session_start`, `refund`, and for the purchase
  event also `amount_property` and `category_property`.
- The roles are **auto-detected** from event names and property statistics (`events` sample on the server) and shown
  for confirmation in Settings → Audiences ("We think `order_placed.total` is your order value. Correct?").
- RFM, lifecycle and recommendations read roles, not hard-coded names. That is how one recipe library fits every
  brand.
- **Business type** is stored as `tenants.settings.business_type` (fashion, beauty, food & beverage, electronics,
  home, health, other). It is asked once in that settings card, defaults to "other", and changes which recipes rank
  first.

### 5.5 Rollups (performance)

- **`customer_activity_daily`** (tenant, env, customer_id, event_type, day, cnt, amount_sum):
  - an incremental `pg_cron` job every 10 min reads `events` since a watermark (`audience_rollup_state`);
  - late events are re-aggregated for the last 2 days;
  - it serves event conditions at day grain, which is most of them.
- **`customer_metrics`** (tenant, env, customer_id, first / last purchase, orders, revenue, aov, recency_days, r / f
  / m scores 1–5, rfm_segment, lifecycle_stage, last_seen_at, engagement_score):
  - recomputed nightly from the daily rollup, and per customer on demand;
  - R / F / M scores use quintiles **within the tenant** (`ntile(5)`).
- Both tables are RLS'd SELECT-only for members, written only by definer functions.
- They don't depend on the v2 layer (52–58), which the DBA audit blocks (DBA-05/06/07). If v2 partitioning lands
  later, only the rollup job's source query changes.

### 5.6 Counts preview, sampling and refresh

- **Exact count** when the tenant has ≤ 300k profiles or the IR uses only indexed profile fields and rollups. That
  is the expected case for every customer in the next 12 months.
- **Estimate** otherwise, or when the exact count hits its 8 s timeout:
  - the same compiled predicate over `customers TABLESAMPLE SYSTEM (p)`, with `p` chosen for about 50k rows;
  - returned as `{estimate, margin}` and labelled "≈" on screen.
- **Per-condition counts:** each top-level condition is counted alone for the "−n people" hint, computed lazily
  after the main count.
- **Refresh (dynamic audiences):**
  - `pg_cron` every 5 min picks due audiences: `next_refresh_at <= now()`, at most 3 per tick, oldest first,
    `FOR UPDATE SKIP LOCKED`, one per tenant at a time;
  - it diffs into `cohort_members` (insert new, delete gone), sets `member_count` and `last_refreshed_at`, and
    writes `audience_refresh_logs` (added / removed / duration / exact);
  - schedules are hourly, 6-hourly or daily.
- **Static audiences:** "Snapshot now" writes `cohort_snapshots` plus `cohort_members` once. There is no schedule.
- **The browser scheduler is removed** (problem #3).

### 5.7 AI: Build with AI (`audience-ai`, rewritten)

- **Auth:**
  - JWT required (deploy with verify JWT ON);
  - `authenticateUser`, then `requireTenantMember` and the `audiences.manage` permission;
  - the tenant comes from membership, never from the body.

  This closes SEC-24 for this function.
- **Catalog:** built **on the server** from `audience_catalog()`: field keys, types, top values for low-cardinality
  fields, event names and properties, and roles. No PII is sent; only names, types and aggregate statistics. This
  is about 1–3k tokens.
- **The call:** through `_shared/ai-access.ts` (`resolveAiAccess` then `debitAiCredits`), with the tenant key if
  set, otherwise the platform key with credits.
  - The model is the tenant's default (`AI_DEFAULT_MODEL`, a small model).
  - `max_tokens` is 1,200 and the input is at most 24k characters.
  - Rate limit: 20 calls per user per 10 min.
- **Output:** IR JSON only. It is coerced (the same rules as `coerceNode` in `lib/cohorts/ai.ts`, moved to a shared
  pure module) and then **validated by the server validator** (`audience_validate(ir)` in SQL). On failure it
  retries once with the errors attached, then returns what is valid plus the "couldn't match" terms.
- **Fallbacks:**
  - no credits / out of credits → the local parser in the browser (today's tier 3), clearly labelled "Basic
    understanding";
  - no SQL path at all.

### 5.8 AI: Recommended audiences (`audience-recommend` + SQL)

- **Tier 1, recipes (₹0).** Twenty-five or so D2C recipes in `_shared/audience-recipes.ts` and mirrored in the
  web code. Each recipe is a parametrised IR using **roles**, with requirements (needs `purchase` +
  `amount_property`, …), a goal, a reason template and a suggested channel rule. Examples:
  - Win back lapsed buyers;
  - High-value at risk;
  - Cart abandoners (24 h / 7 d);
  - Browse abandoners;
  - First-time buyers (nurture to 2nd order);
  - One-and-done;
  - VIP / Champions;
  - Loyal;
  - Potential loyalists;
  - New sign-ups who never bought;
  - Discount seekers;
  - Big spenders (top 10%);
  - Category affinity (top 3 categories);
  - Birthday this month;
  - Dormant subscribers;
  - Engaged but not buying;
  - Reachable on WhatsApp only;
  - Web push subscribers not identified;
  - Refund-prone;
  - plus the 11 RFM segments as a set.

  The job keeps the recipes whose requirements this brand meets, compiles each and counts it. It drops empty or
  near-whole-base audiences (< 20 or > 90% of profiles) and stores the rest.
- **Tier 2, AI (credits).** Weekly, or on "Refresh", one LLM call per tenant gets aggregate stats only (counts per
  recipe, revenue at stake, business type, top categories). It returns:
  - a ranking;
  - a one-line "why it matters for you" per card;
  - **up to 5 custom audiences as IR**, each validated server-side and counted.

  It is skipped when the tenant has no credits; tier-1 cards still show with template wording.
- **Storage:** `audience_recommendations` (tenant, env, recipe_key or `ai`, name, goal, why, ir, estimated_size,
  value_inr, suggested_channel, status: new / dismissed / created, generated_at, expires_at).
- **Schedule:** `pg_cron` weekly per tenant, staggered, calling the edge function with the worker secret (the same
  pattern as push-worker). It also runs on the first visit when none exist.
- **One click:** "Review" loads the stored IR into S5. "Create" calls `audience_create(ir, …)`, which **re-validates
  and re-counts**: the stored IR is not trusted, because the schema may have changed since.

### 5.9 Consumers

| Consumer | Change |
|---|---|
| Read Audience step (D-053) | Calls `audience_members_for(tenant, env, audience_id)` (service only): dynamic → the fresh `cohort_members` (refreshes first if older than the step's max age); static → the snapshot. **Removes the D-053 refusals.** |
| Web Push audiences (TD-31) | The same function, server-side; drops the 1,000-row browser limit. |
| Journeys entry "audience" | Enter on join, via the refresh diff ("added" rows emit `audience.joined`). Phase 4; the journey session owns the wiring. |
| RTM | "Only send if the customer is in audience X" = `EXISTS cohort_members`. |
| Buddy / MCP (PR #20) | `list_audiences` = the list RPC; `preview_audience_size` = `audience_count(ir)`. The same tenant derivation. |

---

## 6. DATABASE & API

All additive. SQL **140–14x** (reserved 140–149), each with a PGlite test in `supabase/tests/sql/`.

| Script | Contents |
|---|---|
| `140_audience_engine_core.sql` | `audience_catalog`, `audience_validate`, `audience_compile` (internal), wrappers `audience_count`, `audience_sample`, `audience_condition_counts`, `audience_explain_member`, `audience_sql_preview` (returns the compiled SQL text for "Show SQL"; display only, never executed from it); global guardrails; **tightens `cohort_members`** to SELECT-only for `authenticated` (writes through definer functions). |
| `141_audience_rollups.sql` | `customer_activity_daily`, `customer_metrics`, `audience_rollup_state`, rollup functions + `pg_cron` jobs, indexes (`(tenant_id, environment, event_type, day)`, `(tenant_id, environment, customer_id)`). Backfill runs in batches of 50k rows per call. |
| `142_audience_lifecycle.sql` | `audiences`: `ir jsonb`, `ir_version`, `refresh_every`, `next_refresh_at`, `is_estimate`, `holdout_pct`; RPCs `audience_create`, `audience_update` (writes `cohort_versions`), `audience_refresh(id)`, `audience_snapshot(id)`; refresh cron; service-only `audience_members_for`. Legacy rules → IR on read (`irFromFilterRoot` already exists) and on first save. |
| `143_audience_rule_rows.sql` | *(2026-12-11; the planned roles script was merged into 141.)* Builder rows that carry an engine rule — `event` (did / didn't, at least N times, in the last N days), `cohort` (in / not in another audience), `reachable` — inside today's `filter_json`; `audience__legacy_node` / `_root` take the workspace; `audience_compile` redefined to pass it. |
| `144_audience_recommendations.sql` | `audience_recommendations` table + RLS, `audience_recommendation_dismiss`, cron trigger for the edge job. |
| `145_audience_overlap.sql` | `audience_overlap(a, b)` → counts of only-A / both / only-B; save a part as a new audience. |

**Permissions:**
- `audiences.view` covers count, sample, list and overlap.
- `audiences.manage` covers create, update, refresh, snapshot and the AI calls. These are existing RBAC helpers
  from sql/37; we add the two permission keys if missing.
- Every public RPC is `SECURITY DEFINER` with `SET search_path = public, pg_temp`, and checks permission first.

**Edge functions:**
- `audience-ai` (rewritten);
- `audience-recommend` (new; JWT for "Refresh", worker secret for cron).

Both have `supabase/web-deploy/` copies for dashboard paste.

---

## 7. COST IMPACT (estimates)

| Item | Estimate |
|---|---|
| Infra | **₹0.** Runs in the existing Supabase Postgres. Rollups add about 5–15% to DB size for active tenants. |
| Build with AI | About 3k input + 600 output tokens on a small model ≈ **₹0.05–0.10 per request**. Debited as credits (D-015), so covered by the tenant. |
| Recommendations, tier 2 | 1 call per tenant per week ≈ ₹0.2 per tenant per month. At 50 tenants that is **₹10/month**, inside the ₹1,000 AI cap. Tier 1 is free. |
| Compute risk | Heavy counts are capped by timeouts and per-tenant concurrency. The refresh cron is bounded to 3 audiences per 5-min tick. |

No new vendor, no new paid service.

## 8. SCALABILITY

- **Target:** 1M profiles and 50M events in one tenant, and 1,000 tenants.
- **Profile-only rules:** an index scan or a seq scan of one tenant's rows. Under 1 s at 1M (estimate; to be
  measured with the 59 load-test seed on dev).
- **Behaviour rules:**
  - on `customer_activity_daily`, the row count is about active customers × event types × active days, far smaller
    than `events`;
  - raw-event conditions (property filters, minute windows) use `idx_events_customer` per customer via
    `EXISTS`/`LATERAL`;
  - on very large tenants they fall back to an estimate in the preview and run exact in the refresh (120 s budget).
- **Refresh:** a bounded cron; one heavy tenant can't starve others (one per tenant per tick).
- **Next bottleneck:** `events` without partitioning. When a tenant passes about 20M events, revisit v2
  partitioning, which first needs the DBA-05/06/07 fixes.

## 9. RISKS (and rollback)

| Risk | Mitigation |
|---|---|
| SQL injection through the compiler | Identifiers only from the catalog whitelist + `%I`; values only through `%L` + casts; operators from a fixed table; tenant and environment as bind parameters; a PGlite test suite with hostile IR (quotes, `;`, unicode, nested depth, unknown keys, other-tenant cohort ids). |
| Cross-tenant leak | The tenant is derived inside the RPC; cohort references are checked to belong to the tenant; an RLS isolation test (two tenants, the same IR, disjoint results). |
| Heavy queries slow the DB | statement_timeout, estimates, per-tenant refresh concurrency, rollups. |
| Server and old browser counts differ | The server is the truth. We show "Updated count" once after migration and keep the browser evaluator only for the dev harness. |
| The AI proposes nonsense | IR-only, server validation, the marketer reviews before Create, and an explanation is always shown. |
| Legacy audiences break | Old `rules` are converted to IR on read; the old page stays behind a flag (`audience_v2`) until parity is checked on dev. |
| Role detection is wrong | The Settings card asks for confirmation; RFM shows "Not set up" until a purchase role exists. |

**Rollback:**
- Flip `audience_v2` off: the old page returns.
- All scripts are additive, so the new tables and functions can stay unused. A `14x_rollback.sql` drops them.
- The `cohort_members` grant tightening is reversed by one `GRANT` line, included in the rollback script.

## 10. IMPLEMENTATION PLAN (small, testable increments)

| # | Increment | Days (est.) | Ships |
|---|---|---|---|
| 1 | **Engine core.** `140` compiler + count / sample / explain, guardrails, `reachable`, new property operators; PGlite tests (correctness, hostile IR, RLS); shared pure-TS validator + unit tests. | 3–4 | Server counts in the dev studio |
| 2 | **Rollups + RFM.** `141` (roles merged in); metrics exposed as audience fields (builder + IR `property`); load test on dev with the 59 seed. **Built 2026-12-11** (PGlite 36/36). Deferred: IR `metric` kind and serving event rules from `customer_activity_daily` (correctness first; raw `events` with `idx_events_customer` until the load test says otherwise). | 2–3 | Fast behaviour rules, RFM |
| 3 | **Lifecycle.** `142` create / update / refresh / snapshot / versions; server refresh cron; remove the browser scheduler; Read Audience and Web Push use `audience_members_for`. | 2–3 | Real dynamic audiences |
|   | *Built 2026-12-11 as `142` (PGlite 47/47): `audience_refresh` (server recount + `cohort_members` diff + log with joined / left), the 5-minute refresh job reading the existing `refresh_cron` schedules (India time), service-only `audience_members_for`; the browser scheduler now only covers non-customer schemas; Read Audience uses the engine for customer audiences. Deferred: `audience_create` / `audience_update` / versions / `audience_snapshot` RPCs (the app keeps writing audiences under RLS) and the Web Push consumer (TD-31).* | | |
| 4 | **Cleaner home (same look).** The clean-up in §4's founder-direction box: header buttons, 2 tabs, real stat values, server sizes and reachability on the existing cards; extra condition types in the existing DIY builder rows. | 2–3 | What the founder asked for, part 1 |
|   | *Builder rows built 2026-12-11 as `143` (PGlite 29/29): "+ Activity" rows in the same style — did / didn't do an event (times, window), is / isn't in another audience, reachable on a channel. The browser never evaluates them (no match), the Read Audience fallback refuses them, Web Push now takes the server's full member list. Deferred: reachability line on the cards.* | | |
| 5 | **Build with AI.** Rewritten `audience-ai` (auth, credits, IR, validation) behind the existing AI panel. | 2 | Part 2 |
|   | *Built 2026-12-11 (no SQL; node tests 8/8). `audience-ai` rewritten: signed-in member with customers.read, catalog built on the server (field keys/types, event names, audience names — no customer data), workspace key or platform key with AI credits, 20 calls / user / 10 min. **Change from §5.7:** the model answers in builder rows (field + activity rows), not IR, because the existing screens edit builder rows (founder: same UI); the engine's `audience_preview` (as the caller) is the validator, with one retry on its error. The panel calls it first; the browser parser stays as the labelled "Basic understanding" fallback. The old unauthenticated contract is retired now (was planned for increment 8).* | | |
| 6 | **Recommended.** Recipes, `144`, `audience-recommend`, S4 → S5 one-click. | 3–4 | Part 3 |
|   | *Tier 1 built 2026-12-11 as `144` (PGlite 26/26; node 6/6). 22 recipes (`lib/audience-recipes.ts`) as builder rows filled with the workspace's roles; locked recipes say what data they need. `audience_recommend_stats` counts them in one call with ₹ spent (customer_metrics); cards drop empty / >90% and rank by ₹ then size; Dismiss and "Created · Open" persist in `audience_recommendation_state`. **Changes from §5.8:** counted live when the tab opens instead of a stored weekly table + cron (cheap at this scale; revisit at 100k+ profiles); "Create" is one click (no review sheet) like today. **Deferred:** tier 2 AI ranking / custom audiences, business-type setting, category affinity, birthday, discount seekers.* | | |
| 7 | **Power.** `145` overlap / compare, engagement, percentile, holdout, then sequence / relative / retention in SQL; `related_record`. | 4–6 | Phase 4 |
| 8 | **One engine.** The existing screens stay; the dev cohort studio and the browser evaluator are kept only as the dev harness. The old unauthenticated `audience-ai` contract is retired (TD-06 closes on the engine side). | 0.5 | One engine |

Total about **20–27 days** (estimate). Increments 1–6 are the MVP (about 15–20 days). Each increment is a PR that
the founder validates on dev.

## 11. ACCEPTANCE CRITERIA

1. **Home:**
   - The Audience home shows the list, search, **Build audience** and **Build with AI**, and the **Recommended** tab.
   - A brand with no audiences sees recommendations instead of an empty page.
2. **Counts:**
   - Counts come from the server and match a hand-written SQL count on dev for at least 10 real audiences;
     estimates are labelled "≈".
   - On a 1M-profile load-test tenant, a profile-only count returns in < 2 s and a 2-condition behaviour count in
     < 5 s (preview), measured on dev.
3. **Refresh:**
   - A dynamic audience refreshes on schedule with no browser open; the refresh log shows added / removed.
   - Static audiences never change after their snapshot.
4. **Build with AI:**
   - A prompt like the one in §4.1 B returns an editable tree, an explanation and a count within 6 s.
   - The function refuses calls without a valid user JWT or the `audiences.manage` permission.
   - Credits are debited, and the call is refused cleanly when they run out.
5. **Recommended:**
   - Shows at least 8 recipes for a brand with purchase events, each with written conditions, size, reason and
     channel.
   - Review → Create works in 2 clicks, and the created audience equals the recommendation's count (±
     refresh-time drift).
6. **Security:**
   - The compiler rejects every hostile-IR test.
   - Two-tenant tests prove no cross-tenant member, count or cohort reference.
   - No RPC accepts SQL text or a tenant id from the client.
   - `cohort_members` is not writable by `authenticated`.
7. **Downstream:** Read Audience accepts behaviour-rule audiences (the D-053 refusals are gone), and Web Push
   resolves audiences on the server.
8. **Quality gates:**
   - unit tests for the validator, the coercion of AI output and the recipe matcher;
   - PGlite tests for 140–145;
   - `npm run build` clean;
   - lint no worse than main;
   - `/code-review` and `/security-review` clean.
9. **Founder check:** the founder validates S1–S6 on dev with real schemas; there are screenshots in the PR.

## 12. FINAL DECISION

**Verdict: APPROVE WITH CONDITIONS** (P1).

Conditions:
1. Build in the order above. The engine (1–3) comes before the new screens (4–6), because a beautiful page on a
   sampled count would be dishonest.
2. Increments 1–3 need **SQL review and the founder running 140–143 on dev**. Each touches tenant data paths (RLS,
   definer functions), so they need explicit approval per the charter.
3. The `audience-ai` rewrite ships in the same release as the new UI, and the old unauthenticated function is
   retired. This closes SEC-24 for audiences.
4. No customer sees recommendations until purchase roles are confirmed for their workspace.

**Founder decisions needed (recommended option first):**
- **A. Phasing:** build increments 1–6 now (the MVP); 7–8 next.
- **B. Business type:** ask once in Settings → Audiences (one dropdown). The alternative is to infer it from
  data only.
- **C. Old builder:** retire it after dev parity (one builder, per the MVP scope).
- **D. AI cost:** tier-1 recipes free for everyone. Build with AI and the weekly AI ranking draw from the tenant's
  AI credits.

## Addendum 2026-12-11 — growth graph, Create chooser, Build from a list

**Shipped on the branch (small, no new decision):**
- *Growth graph* on each audience card: a 30-day line of daily member counts and the % change. Server: `audience_size_trend` (sql/145, runs as the caller, row-level security keeps workspaces apart, max 90 days, failed refreshes ignored). Shows "No trend yet" until two days have a refresh.
- *Create audience* chooser: one primary button opens four ways — Build with rules · Templates & recommendations · Build with AI · Build from a list.

**Build from a list (CSV / Excel) — verdict APPROVE WITH CONDITIONS; built as sql/146 + `ListImportDialog`.** As built: one table `audience_lists` (kind, match, counts) + `audience_list_members` (value, matched customer); RPCs `audience_list_create` / `audience_list_add` / `audience_list_finish`; no extra columns are stored (only the identifier); list audiences are not rule-editable. Plan as approved:
- *Problem.* Marketers already hold lists (event attendees, a sales team's leads, an offline store's buyers) and want to message exactly those people.
- *Journey.* Create audience → Build from a list → drop a CSV/XLSX (max 50k rows, 10 MB) → preview the first rows → choose:
  1. **Match to customers** — pick the column that holds email, mobile or customer ID. Marbee normalises it (lower-case email, E.164 mobile) and matches inside the workspace. Result: "8,412 of 9,000 matched · 588 not found (download)". The audience is the matched customers; it is a *static* audience (no rules, no auto-refresh), can be used in every rule, journey and campaign.
  2. **Keep as a list (no matching)** — for lists that carry their own address (a push token, device ID, email or mobile not yet a customer). Each row stays a list member with the chosen columns; no customer profiles are created. Usable only by the channel whose address the list carries.
- *Technical design.* The browser parses (papaparse / xlsx are already in the app) and sends only the chosen identifier column(s) in batches of 1,000 to RPCs; the server is the matcher. New: `audience_list_members` (tenant, env, audience_id, customer_id NULL, identifier kind, identifier value, extra jsonb ≤ 2 KB) with RLS by tenant; RPCs `audience_list_import(audience_id, kind, values[])` (checks `customers.write`, caps batch size, dedupes, returns matched/unmatched counts) and `audience_list_unmatched(audience_id)`. The engine gets one new rule kind `{list: audience_id}` so list audiences work in "is / isn't in audience" rows. Refresh of a list audience recounts members only.
- *Security conditions.* PII stays in the tenant's own rows under RLS — never in storage files, logs or the URL; the original file is not uploaded or kept. Values are validated server-side (email/phone formats, 256-char cap). Delete audience deletes its list rows (cascade). Tenant-isolation test in PGlite (workspace B cannot read or import into A's list). The "unmatched" download is generated in the browser from the user's own file, not stored.
- *Cost.* None beyond database rows (50k rows ≈ 10 MB). No new services.
- *Risks.* Big lists slow the browser → stream parse and batch. Consent: a list import does not create consent; sends still require consent per channel (the engine's reachable rules apply).
- *Rollback.* Drop the two RPCs and the table; list audiences disappear, rule audiences untouched.
- *Acceptance.* 10k-row CSV with emails imports in < 30 s on dev, counts match, unmatched file downloads, list audience works in a rule row and in a campaign, PGlite isolation test passes.
