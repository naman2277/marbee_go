# Runbook: Journeys

How the journey engine runs, how to see that it is healthy, and what to do when it is not.
Design: [spec](../specs/2026-12-journey-engine.md). SQL: `supabase/sql/181_journey_engine.sql`. Function: `journey-worker`.

## What runs

| Part | When | What it does |
|---|---|---|
| Cron job `marbee_journey_engine` | every minute, up to 45 seconds | lets people in, moves people who are due, puts pushes in the push queue |
| Function `journey-worker` | started by the engine when needed | webhook, AI and Best offer steps |
| Push worker (already there) | started by the engine when needed | sends the pushes in the queue |
| Cron job `marbee_journey_cleanup` | 21:35 UTC every day | deletes step details older than 90 days of people who have left, and finished tasks after 30 days |

## Is it healthy?

The canvas and the results page show a yellow line when the engine has not run for 5 minutes, when webhook / AI steps are
10 minutes behind, or when one journey has a problem. In the SQL editor:

```sql
-- last_finished should be less than two minutes ago
SELECT * FROM journey_engine_status;

-- people who should have moved already, per journey
SELECT r.journey_id, j.name, r.state, count(*) AS late, min(i.next_run_at) AS since, r.last_error
FROM journey_instances i JOIN journey_runtime r USING (journey_id) JOIN journeys j ON j.id = i.journey_id
WHERE i.published_version_id IS NOT NULL AND i.status IN ('entered','active','waiting') AND i.next_run_at < now() - interval '5 minutes' AND r.state IN ('live','closed')
GROUP BY 1, 2, 3, 6 ORDER BY late DESC;

-- webhook, AI and offer calls
SELECT status, count(*), min(run_after) FROM journey_tasks WHERE status IN ('queued','running') GROUP BY 1;

-- the last runs of the cron job
SELECT status, return_message, start_time FROM cron.job_run_details d JOIN cron.job j USING (jobid)
WHERE j.jobname = 'marbee_journey_engine' ORDER BY start_time DESC LIMIT 5;
```

## Stop quickly

- **One journey:** Pause (nobody enters or moves; an exit event still takes a person out) or Stop (everybody leaves; pushes still in the queue are cancelled). It works at once.
- **All journeys of all workspaces:** `UPDATE journey_engine_status SET enabled = FALSE;` Nobody enters, moves or is called within seconds. Nothing is lost; set it back to `TRUE` to go on. Every live journey shows that it is switched off.

A push that the push worker has already taken cannot be called back.

## When something is wrong

| You see | Usual cause | Do |
|---|---|---|
| "The journey engine has not run" | cron job missing or failing | look at the cron runs above; run section 13 of script 181 again |
| "Webhook, AI and offer steps are … minutes behind" | `journey-worker` not deployed, or the worker key is wrong | deploy it; check the Vault names `pipeline_worker_url` and `pipeline_worker_key` (names only, never paste the values) |
| "Reading the audience failed" | the audience was deleted or has a rule that is not valid any more | choose another audience on the entry step and publish; it is tried again every 15 minutes |
| "Moving people failed" | a database problem in one batch | the batch was undone and is tried again every minute; send the text to the CTO |
| People under **Failed** | the step says why, on the person's path | fix the cause, then **Retry** one person or everybody on the results page. The step that failed is run again; steps that worked are not |
| Message "Not sent" | opt-out, message limit, no device | nothing: this is the rule working |
| Messages "held" | quiet hours, or the daily limit of the workspace | they go out by themselves at the time shown |

## Things that recover by themselves

A failed step is tried again after 1, 5, 15 and 60 minutes. A call whose worker disappeared is given to another worker
after 5 minutes, three times at most. A batch that was interrupted is undone completely, so nobody is half moved.
Every push has a key made of the visit and the step, so it cannot be queued twice.

## Undo

The steps are at the top of script 181 (tested in `181_journey_ops.test.mjs`). It removes the engine and the visits; journeys,
drawings, campaigns and sent messages stay. Pause live journeys first.

## Starting from a form or chatbot (script 183)

Run `183_journey_starts.sql` after 181, and again whenever 181 is run again (it replaces two of its functions).

| Nobody enters from | Check |
|---|---|
| a form | the form is live; the person left an email or mobile number; the form is linked to Customer 360; the answers match the rules |
| a chatbot | the chatbot is live and collects details; the chat has ended (closed pages: after the chatbot's time-out, checked every 5 minutes by `marbee_journey_chats`); the person gave an email or mobile number |
| an audience, "as they join" | wait up to 15 minutes; "Next entry" on the canvas shows the time |

Known: script 80 cannot add a new customer from a chat (it inserts a row without an id). The chatbot function does it a moment
later, and 183 does it for chats whose visitor closed the page.

## Values from earlier steps (D-084)

- Each step lists what it passes on at the bottom of its settings. A value is `{{name.detail}}`, the whole object is `{{name}}`.
- **Webhook:** turn on "Use the answer in later steps". The service must answer with JSON. Paste an example answer to pick from its names; the example is not saved.
- **A value is empty in a message:** the step was skipped, the answer was not JSON or too big, or the name is different. Add a replacement: `{{webhook.name|there}}`.
- **Update an installed database:** run 181 and then 183 directly after it (183 replaces two functions of 181), then paste `web-deploy/journey-worker.ts`. In this order: the new function uses an exit the old script does not know.
