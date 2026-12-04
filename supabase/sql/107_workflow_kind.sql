-- =============================================================================
-- MARBEE — 107 · Workflow kind: campaign or journey (D-032)
-- Run after 106. Re-runnable. Schema only; no function changes. Needs nothing else deployed first:
-- the app works without this column (it infers the kind) and starts saving it once this has run.
--
-- One builder for every workflow. The kind decides which steps the palette offers:
--   campaign — Start / Schedule triggers; one run moves the whole population.
--   journey  — Webhook / Form / Chat triggers; one run per person or payload.
-- Backfill: a workflow owned by a campaign (campaign_id, sql/82) is a campaign; one that has a
-- Webhook, Form or Chat trigger step is a journey; everything else is a campaign.
-- Rollback: ALTER TABLE public.data_jobs DROP COLUMN workflow_kind;  (the app falls back to inferring)
-- =============================================================================

ALTER TABLE public.data_jobs
  ADD COLUMN IF NOT EXISTS workflow_kind TEXT;

UPDATE public.data_jobs j
   SET workflow_kind = CASE
     WHEN j.campaign_id IS NOT NULL THEN 'campaign'
     WHEN EXISTS (
       SELECT 1
         FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(j.workflow_json -> 'nodes') = 'array' THEN j.workflow_json -> 'nodes' ELSE '[]'::jsonb END
              ) AS n
        WHERE coalesce(n -> 'data' ->> 'stepType', n ->> 'type') IN ('trigger_webhook', 'trigger_form', 'trigger_chat')
     ) THEN 'journey'
     ELSE 'campaign'
   END
 WHERE j.workflow_kind IS NULL;

ALTER TABLE public.data_jobs ALTER COLUMN workflow_kind SET DEFAULT 'campaign';
ALTER TABLE public.data_jobs ALTER COLUMN workflow_kind SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'data_jobs_workflow_kind_check') THEN
    ALTER TABLE public.data_jobs
      ADD CONSTRAINT data_jobs_workflow_kind_check CHECK (workflow_kind IN ('campaign', 'journey'));
  END IF;
END $$;

-- A campaign-owned workflow is always treated as a campaign by the app; no constraint here, so
-- attaching an existing workflow to a campaign (campaigns.ts) never fails on its saved kind.

COMMENT ON COLUMN public.data_jobs.workflow_kind IS
  'D-032: campaign | journey. Decides which steps the builder offers. Campaign-owned workflows are campaigns.';
