# Workflow nodes v2: one builder, Campaign + Journey, 44 steps (D-032)

**Date:** 2026-12-05 · **Status:** Proposed. The founder reviewed the step inventory on 2026-12-05 and gave this direction
(`docs/cpo/system/Marbee-Node-Inventory.xlsx`, columns "Show in" and "Functionality"). This spec restates that review
so the founder can confirm it, and plans the build. · **Target:** live by 31 Dec 2026.

> **Founder: please check §3 line by line.** It says, in my words, what each step will do. Wherever I had to choose,
> the line is marked **[assumption]**. Correct anything that is wrong before that step is built. Most of our past
> misalignment came from building before this kind of check.

## 1. Problem

Marbee has four workflow builders and four engines today. A run often behaves differently from the preview, and 52 of
the 79 steps do nothing on the server (see `docs/cpo/system/Marbee-Workflow-and-Campaign-Execution.docx`).

The founder's direction (sheet "Sheet1"): **one workflow builder for the whole platform**. When a user creates either a
**Campaign workflow** or a **Journey**, they see only the steps that belong to that type. There is no legacy builder.

## 2. Decisions (CTO)

| # | Decision | Why |
|---|---|---|
| 1 | **One builder** (the current Pipeline builder at `/data/jobs/:id`). Each workflow has a **kind**: `campaign` or `journey` (new column `data_jobs.workflow_kind`). The palette shows only the steps whose "Show in" matches the kind. | Founder direction; keeps the builder that already has versions, runs and Start/Pause/Stop. |
| 2 | **One engine: the server worker.** The browser engine (`pipeline-engine.ts`) is removed. Preview becomes a server run in preview mode (max 500 records, no writes, no sends). The legacy engines (`workflow-engine.ts`, `journey-runner.ts`) and the legacy canvases (`/journeys`, `/campaigns/:id/legacy`, `/data/automations`) are retired. | Preview must equal the real run. Non-negotiable #2: the server is the runtime. Closes the browser email-credentials security issue. |
| 3 | **Every record set between steps is a "transition" with known columns.** Each step's settings panel shows the columns arriving on its incoming transition(s). The columns come from the step's last preview or run, and Read Schema's columns are known before any run. | Founder: Select Fields, Filter, Format, Join and others "check what columns are coming from inbound". |
| 4 | **Steps can have several named outputs.** Filter tabs, "Exclusions" outputs and Split branches each become their own transition (dynamic output handles). | Founder: Filter tabs plus an exclusions output; Dedupe, Frequency Cap, Suppression and Eligibility show excluded people on their own transition. |
| 5 | **Campaign** = one run moves the whole population step by step. **Journey** = one run per person (or per payload), started by a Webhook, Form or Chat event, or entered in bulk by Read Schema. Same worker for both. | Matches the "Show in" split: Webhook, Form and Chat are Journey triggers; Schedule and Start are Campaign. |
| 6 | **Waits, Batch cadence and Pause all save the records between steps** to storage (the D-031 pause-state mechanism), and a cron sweep resumes them. | Fixes the bug where a long Wait loses everyone. |
| 7 | **One delivery lifecycle for every channel** (Email, SMS, WhatsApp, Web Push): Draft → Validating → Suppressing → Preparing → **Send now** → Sending → Finished. A channel without a connected account stops at Validating with a clear reason. | Founder's wording for all four Send steps. Generalises D-030. |
| 8 | **Removed steps** disappear from the palette. A saved workflow that still has one shows the step as "Removed: replace it" and cannot be started. Merged steps show "Merged into X: replace it" and also block Start; their settings don't carry over, so they are replaced, not converted (changed 2026-12-05, Phase 1a). A disabled removed step does not block. The worker refuses the same steps. | Founder marked 30 steps Remove, Park or Merge. |

## 3. The 44 steps: what each will do

"Show in": **C** = Campaign, **J** = Journey, **C+J** = both.

### Triggers and start

| Step | Show in | What it will do |
|---|---|---|
| **Schedule** | C | Starts the campaign workflow on its timetable: frequency, time, days, timezone, start and end date, max executions. It carries no records; the run moves to the next step. Runs on the server only; the browser copy is removed. Holiday calendar and "if execution is missed" come later **[assumption]**. |
| **Start** (Manual Trigger) | C | The first step of every campaign workflow; Start begins here. Only a Schedule may come before it. When the schedule fires, the run moves through Start to the next step. |
| **Webhook** | J | Starts a journey each time a webhook call arrives that carries this step's identifier. The payload becomes the journey's record. Setup shows a guide: the URL, the method, the identifier, a sample `curl` and the expected payload. |
| **Form Submission** | J | Starts a journey for each submission of the chosen form; the submitted fields are the record. Server only. |
| **Chat Submission** | J | Starts a journey for each chatbot conversation submission; the message and person are the record. |
| **File Arrival** | C+J | Campaign: when the run reaches this step, it checks the configured path once. Journey: it checks the path every set interval. Every file matching the name pattern is read, all rows are combined, and they pass on. Only trigger steps may come before it. Source: Marbee storage **[assumption: SFTP later, with connectors]**. |
| **Workflow Trigger** | C+J | Starts this workflow when another workflow sends it a signal. The other workflow's **End** step gets "Then start workflow …" **[assumption on how the signal is sent]**. Passes no records. |

*Parked (removed now): Event Trigger, API Trigger.*

### Sources (who)

| Step | Show in | What it will do |
|---|---|---|
| **Read Schema** ("Query") | C+J | Reads records from a schema with filters and conditions. You choose which columns go forward on the transition. If you choose none, the **primary key** goes forward, plus the contact fields the schema has: email, mobile, push token. Only Schedule, Start or trigger steps may come before it, never File Arrival. |
| **Read Connector** | C+J | Reads records from a connected connector's data (its synced schema). |
| **HTTP Request** | C+J | Pulls records from an external API: URL, method, headers, auth from a server-side credential, pagination, timeout, retry. **API Source (GraphQL) and Object Storage are merged into it.** |
| **Read File** | C+J | Parses CSV, JSON, Excel or Parquet from Marbee storage into records **[assumption: Parquet last, if time allows]**. |

*Removed: SQL Query, Database Query.*

### Transform

| Step | Show in | What it will do |
|---|---|---|
| **Select Fields** | C+J | Shows the incoming columns. Choose all, or a custom set, with an optional **alias** for each column. |
| **Filter** | C+J | Two switches that can be used together, applied in this order:<br>1. **By condition**: conditions on the incoming columns, organised in **tabs**. Each tab becomes its own output transition.<br>2. **By number**: limit each tab to N records, N %, or N random records.<br>An **Exclusions** checkbox adds one more output with everyone who matched no tab. Example: tab 1 = Female, tab 2 = Male, Exclusions on → three outputs.<br>**[assumption] A record goes to the first tab it matches only**, so tabs never overlap. **[assumption] "By number" applies to each tab**; without tabs it applies to the whole input.<br>**Condition, Audience Split and A/B Test are merged into Filter**: an "in audience" condition and a random-% tab. |
| **Format** | C+J | Applies functions (dates, numbers, text, case) to incoming columns. Without an alias the column is replaced; with an alias both the original and the new column go forward. |
| **Join** | C+J | Takes two incoming streams. You pick the primary stream and join columns (with an optional transformation on each key, such as lower-case or trim) and inner, left or right join. |
| **Aggregate** | C+J | Groups by columns and computes count, sum, average, min and max. Unchanged, with a proper settings panel. |
| **Deduplicate** | C+J | Finds duplicates by key fields. Within each group, keeps by the **smallest, greatest or random** value of a chosen column, and keeps **N rows** per group. An optional **Exclusions** output carries the removed rows. |
| **Lookup** | C+J | Adds a value from a reference schema, matched by key. *(Enrich is removed; Lookup covers it.)* |
| **Split Stream** | C+J | Routes records to branches by a field value. **Parallel is merged into it** as "copy everyone to every branch". |
| **Merge Streams** | C+J | Combines several branches into one, optionally removing duplicates by key. **Merge is merged into it.** |
| **Union** | C+J | Everyone from all inputs, with duplicates removed by key. |
| **Intersection** | C+J | Only the records whose key is in every input. |
| **Exclusion** | C+J | A primary and a secondary stream. Keeps the primary records whose key is **not** in the secondary. |

*Removed: Map Fields, Rename Fields, Calculate, Enrich, Expression, If/Else (Filter covers it).*

### Decisioning

| Step | Show in | What it will do |
|---|---|---|
| **Eligibility** | C+J | Checks each person against the offer rules (SQL 66). Adds columns: **number of eligible offers** and **eligible offers as JSON**. Settings: keep people eligible for at least N offers, or for one specific offer. Optional **Not eligible** output. |
| **Frequency Cap** | C+J | Removes people who already received more than X messages (per channel, per day, week or month) according to the delivery log. Optional **Excluded** output. |
| **Suppression** | C+J | Removes people on the suppression lists (the exclusions table plus a new **Settings › Suppression** page). Optional **Excluded** output. |
| **Decisioning** | C+J | Picks the next best action from a criteria matrix. No detail in the review: built last, as specified in the inventory **[assumption]**. |
| **Score** | C+J | Computes an engagement score from weighted fields. Built last **[assumption]**. |

### AI (through `ai-gateway`, metered and capped per workspace)

| Step | Show in | What it will do |
|---|---|---|
| **AI Generate** | C+J | Generates whatever the prompt asks for (text, subject lines…) into new column(s). |
| **AI Classify** | C+J | One or more classifications, each with a name, a prompt and the columns to read (or all columns). Each adds one column. |
| **AI Translate** | C+J | Translates a chosen field into a new translated column. |
| **AI Personalize** | C+J | One or more personalisations, each with a name, a prompt and the columns used. Each adds a content column. |

*Removed: AI Extract, Recommendation.*

### Send and actions

| Step | Show in | What it will do |
|---|---|---|
| **Send Email / SMS / WhatsApp / Web Push** | C+J | Pick a template. A **copy** goes into the step and can be edited and saved there; the original template is not changed. The delivery runs:<br>1. When the run reaches the step, the delivery appears on the dashboard as **Draft**.<br>2. **Validating**: checks content, account and settings, with a clear reason if something is missing.<br>3. **Suppressing**: applies the Settings › Suppression rules and past failures.<br>4. **Preparing**: writes one *Pending confirmation* row per person into the customer delivery log.<br>5. **Send now**: shown when preparing is complete. It asks for confirmation.<br>6. **Sending / In progress**: sends through the account chosen in the template.<br>7. **Finished**, once everyone has been sent or tried. |
| **Webhook POST** | C+J | Posts each record or batch to a URL (payload template, headers, retry). |
| **HTTP API** | C+J | Calls any REST API per record or batch: auth from a server-side credential, body, success codes. |
| **Database Write** | C+J | Insert, update or upsert into a schema, with a left/right column mapping panel. *(Write Schema is merged into it.)* |
| **Add to Audience** | C+J | Adds people to an audience, or removes them. |
| **Export File** | C+J **[assumption: "Show in" was blank]** | Writes a CSV, JSON or Excel file to Marbee storage. |

*Removed: CRM Update, Send Connector, Email Report, Export (Legacy), Webhook (Legacy), Log, Track Event, Update Profile,
Workflow Status, Alert, Validate Rules, Schema Check, Anomaly Detect.*

### Flow

| Step | Show in | What it will do |
|---|---|---|
| **Wait / Delay** | C+J | Campaign: the whole population waits. Journey: each person waits. The records are saved and the run resumes on time (fixes the long-Wait bug). |
| **Batch** | C+J | Releases records to the next step in batches of N, one batch every set interval, until all have gone. |
| **End** | C+J **[assumption: blank]** | Ends this path. Optionally starts another workflow (see Workflow Trigger). |

*Removed: Loop, Sub-workflow. Parallel and Merge are merged (see Transform).*

## 4. Phases to 31 December (estimates)

Each phase ships as its own PR with tests, a self-review and SQL/deploy steps. The founder deploys each phase to dev
(`uqffhyaftlwetqigfenp`) and checks it with me before the next phase builds on it.

| Phase | Dates | Contents | Done when |
|---|---|---|---|
| **0. Land what exists** | Dec 5–6 | Merge #15→#19, run SQL 101, 105, 106, redeploy the worker. | A campaign workflow on dev prepares a Web Push delivery, and Send now sends it. |
| **1. Foundation** | Dec 6–10 | Workflow kind (C/J) and the filtered palette; removed and merged steps; one engine (server preview); incoming-columns panel; named multi-outputs; Wait/Batch state saved; legacy builders retired. | The preview equals the run on a test workflow. No browser engine is left. |
| **2. Campaign core** | Dec 10–15 | Start, Schedule, Read Schema (default columns), Filter (tabs, by number, exclusions), Select Fields, Split, Merge, Union, Intersection, Exclusion, Deduplicate, Wait, Batch, End. | Each step has tests against the §3 wording. A gender-split campaign runs end to end on dev. |
| **3. Delivery v2** | Dec 14–19 | Lifecycle statuses for all channels; template copy-and-edit in the step; Settings › Suppression; Suppression and Frequency Cap steps; Web Push on v2; **Email on SES** (if AWS is ready). | A Web Push and an Email campaign go Draft → Finished on dev. |
| **4. Journeys and data** | Dec 18–23 | Webhook (with guide), Form, Chat, Workflow Trigger, File Arrival, Read File, Read Connector, HTTP Request (merged), Webhook POST, HTTP API, Database Write (mapping), Add to Audience, Export File, Join, Aggregate, Format, Lookup. | A webhook journey runs per payload on dev. |
| **5. Decisioning and AI** | Dec 22–27 | Eligibility, AI Generate, Classify, Translate, Personalize; Decisioning and Score if time allows; **SMS and WhatsApp** if a provider is connected. | AI steps stay within the workspace cap. |
| **6. Harden and go live** | Dec 28–31 | Security review, tenant-isolation tests, load test (50k-person campaign), founder acceptance on dev, production deploy. | Founder sign-off. |

**Honest risk:** this is tight for 44 steps. If we slip, I propose this cut line for 31 Dec: Phases 0–3 plus the
Journey triggers. Then AI, Decisioning, Score and SMS/WhatsApp land in the first week of January. I will tell you at the
end of each phase whether we are on track.

## 5. Founder actions (only you can do these)

1. **Merge PRs #15 → #19 and run their SQL and deploy steps (Phase 0).** Everything else builds on them.
2. **Email:** request **AWS SES production access** for the Marbee sending account (sandbox only sends to verified
   addresses). Without it, Email stops at "Validating: email account not ready".
3. **SMS and WhatsApp:** choose providers and create the accounts (for India, for example MSG91 or Gupshup for
   SMS/WhatsApp). Without them, those steps stop at Validating. Cost: a decision-log entry once you choose.
4. **Confirm §3**, especially the **[assumption]** lines (Filter tabs exclusive, "by number" per tab, the Workflow
   Trigger signal from End, Export File and End in both kinds).

## 6. Security (part of done)

- No credentials in the browser. Provider and API secrets are used only by the worker or edge functions.
- Every query filters by the run's `tenant_id`.
- Identifiers (column and schema names) are validated before they reach the database.
- No free-form SQL.
- AI steps send only the columns the user chose, and are metered.
- The webhook trigger verifies its identifier and an HMAC signature when one is set.

## 7. Rollback

Each phase is its own PR, SQL changes only add, and the worker can be redeployed from the previous bundle. The legacy
canvases are retired by route only in Phase 1; their code is deleted in Phase 6, after sign-off.
