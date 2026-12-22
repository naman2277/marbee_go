-- =============================================================================
-- 170 — 1-Click Campaign drafts for channels that cannot send yet. Run after 97.
-- =============================================================================
-- Web Push campaigns stay in web_push_broadcasts (97) and are untouched. Email, SMS, WhatsApp
-- and RCS campaigns are saved here as DRAFTS only: nothing in this script sends a message.
-- Drafts share the campaign folders of 97 (web_push_campaign_folders): they follow a folder
-- rename, and move up a level when their folder is deleted, exactly like web push campaigns.
--
-- Re-runnable. Rollback: DROP TABLE public.one_click_campaign_drafts CASCADE; and drop the
-- three one_click_* functions (their folder triggers go with them via CASCADE).
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.one_click_campaign_drafts (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment  TEXT NOT NULL CHECK (environment IN ('production', 'staging', 'development')),
  channel      TEXT NOT NULL CHECK (channel IN ('email', 'sms', 'whatsapp', 'rcs')),
  name         TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  content      JSONB NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(content) = 'object' AND octet_length(content::text) <= 1000000),
  audience     JSONB NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(audience) = 'object' AND octet_length(audience::text) <= 10000),
  planned_at   TIMESTAMPTZ,                       -- the time the marketer has in mind; never triggers a send
  folder_path  TEXT NOT NULL DEFAULT '/',
  created_by   UUID DEFAULT auth.uid(),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_one_click_drafts_tenant
  ON public.one_click_campaign_drafts (tenant_id, environment, updated_at DESC);

ALTER TABLE public.one_click_campaign_drafts ENABLE ROW LEVEL SECURITY;

-- Any member reads; creating, editing and deleting needs journeys.publish (same as web push).
DROP POLICY IF EXISTS one_click_drafts_read ON public.one_click_campaign_drafts;
CREATE POLICY one_click_drafts_read ON public.one_click_campaign_drafts FOR SELECT
  USING (tenant_id IN (SELECT public.user_tenant_ids()));
DROP POLICY IF EXISTS one_click_drafts_insert ON public.one_click_campaign_drafts;
CREATE POLICY one_click_drafts_insert ON public.one_click_campaign_drafts FOR INSERT
  WITH CHECK (public.user_has_permission(tenant_id, 'journeys.publish'));
DROP POLICY IF EXISTS one_click_drafts_update ON public.one_click_campaign_drafts;
CREATE POLICY one_click_drafts_update ON public.one_click_campaign_drafts FOR UPDATE
  USING (public.user_has_permission(tenant_id, 'journeys.publish'))
  WITH CHECK (public.user_has_permission(tenant_id, 'journeys.publish'));
DROP POLICY IF EXISTS one_click_drafts_delete ON public.one_click_campaign_drafts;
CREATE POLICY one_click_drafts_delete ON public.one_click_campaign_drafts FOR DELETE
  USING (public.user_has_permission(tenant_id, 'journeys.publish'));

-- Column grants: workspace, environment, channel and author can never be changed or forged.
REVOKE ALL ON public.one_click_campaign_drafts FROM PUBLIC;
DO $$ BEGIN
  EXECUTE 'REVOKE ALL ON public.one_click_campaign_drafts FROM anon, authenticated';
  EXECUTE 'GRANT SELECT, DELETE ON public.one_click_campaign_drafts TO authenticated';
  EXECUTE 'GRANT INSERT (tenant_id, environment, channel, name, content, audience, planned_at, folder_path) ON public.one_click_campaign_drafts TO authenticated';
  EXECUTE 'GRANT UPDATE (name, content, audience, planned_at, folder_path) ON public.one_click_campaign_drafts TO authenticated';
EXCEPTION WHEN undefined_object THEN NULL; END $$;
GRANT ALL ON public.one_click_campaign_drafts TO service_role;

-- A draft sits in a folder that exists in its own workspace.
CREATE OR REPLACE FUNCTION public.one_click_draft_before_write()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.updated_at := NOW();
  NEW.folder_path := public.web_push_folder_norm(NEW.folder_path);
  IF NEW.folder_path <> '/' AND (TG_OP = 'INSERT' OR NEW.folder_path IS DISTINCT FROM OLD.folder_path)
     AND NOT EXISTS (SELECT 1 FROM public.web_push_campaign_folders f
       WHERE f.tenant_id = NEW.tenant_id AND f.environment = NEW.environment AND f.path = NEW.folder_path) THEN
    RAISE EXCEPTION 'folder not found' USING ERRCODE = 'no_data_found';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS one_click_draft_before_write ON public.one_click_campaign_drafts;
CREATE TRIGGER one_click_draft_before_write BEFORE INSERT OR UPDATE ON public.one_click_campaign_drafts
  FOR EACH ROW EXECUTE FUNCTION public.one_click_draft_before_write();

-- Folder renamed (97 rewrites the path of the folder and of everything under it).
CREATE OR REPLACE FUNCTION public.one_click_folder_renamed()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE public.one_click_campaign_drafts d SET folder_path = NEW.path
  WHERE d.tenant_id = OLD.tenant_id AND d.environment = OLD.environment AND d.folder_path = OLD.path;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS one_click_folder_renamed ON public.web_push_campaign_folders;
CREATE TRIGGER one_click_folder_renamed AFTER UPDATE OF path ON public.web_push_campaign_folders
  FOR EACH ROW WHEN (OLD.path IS DISTINCT FROM NEW.path) EXECUTE FUNCTION public.one_click_folder_renamed();

-- Folder deleted (97 deletes it and everything under it): drafts go to the parent of the top
-- folder deleted, never away.
CREATE OR REPLACE FUNCTION public.one_click_folder_deleted()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE public.one_click_campaign_drafts d SET folder_path = (
    SELECT o.parent_path FROM gone o
    WHERE o.tenant_id = d.tenant_id AND o.environment = d.environment
      AND (o.path = d.folder_path OR left(d.folder_path, length(o.path) + 1) = o.path || '/')
    ORDER BY length(o.path) LIMIT 1)
  WHERE EXISTS (SELECT 1 FROM gone o
    WHERE o.tenant_id = d.tenant_id AND o.environment = d.environment AND o.path = d.folder_path);
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS one_click_folder_deleted ON public.web_push_campaign_folders;
CREATE TRIGGER one_click_folder_deleted AFTER DELETE ON public.web_push_campaign_folders
  REFERENCING OLD TABLE AS gone FOR EACH STATEMENT EXECUTE FUNCTION public.one_click_folder_deleted();

REVOKE ALL ON FUNCTION public.one_click_folder_renamed() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.one_click_folder_deleted() FROM PUBLIC;
DO $$ BEGIN
  EXECUTE 'REVOKE ALL ON FUNCTION public.one_click_folder_renamed() FROM anon, authenticated';
  EXECUTE 'REVOKE ALL ON FUNCTION public.one_click_folder_deleted() FROM anon, authenticated';
EXCEPTION WHEN undefined_object THEN NULL; END $$;

NOTIFY pgrst, 'reload schema';
