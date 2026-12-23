-- =============================================================================
-- 172 — Broadcast: deleting a folder deletes the campaigns inside it (D-066). Run after 170.
-- =============================================================================
-- Replaces the "campaigns move up a level" behaviour of 97/170 in the app. One transaction: the
-- folder, its subfolders, their web push campaigns and their drafts all go, or nothing does.
-- Pushes not yet sent are stopped first. Click and delivery history of customers is kept, as when
-- a single campaign is deleted (97). p_dry_run only counts, for the confirmation popup.
--
-- Re-runnable. Rollback: DROP FUNCTION public.broadcast_folder_delete(uuid, text, text, boolean);
--   (deleted campaigns cannot be brought back).
-- =============================================================================

CREATE OR REPLACE FUNCTION public.broadcast_folder_delete(
  p_tenant_id UUID, p_environment TEXT, p_path TEXT, p_dry_run BOOLEAN DEFAULT TRUE)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_path TEXT := public.web_push_folder_norm(p_path);
  sent INT; drafts INT; folders INT; unsent INT;
BEGIN
  IF auth.uid() IS NULL OR public.user_has_permission(p_tenant_id, 'journeys.publish') IS NOT TRUE THEN
    RAISE EXCEPTION 'You do not have permission to manage campaigns in this workspace' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_environment IS NULL OR p_environment NOT IN ('production', 'staging', 'development') THEN
    RAISE EXCEPTION 'invalid environment' USING ERRCODE = 'check_violation';
  END IF;
  IF v_path IS NULL OR v_path = '/' THEN
    RAISE EXCEPTION 'the root folder cannot be deleted' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.web_push_campaign_folders f
    WHERE f.tenant_id = p_tenant_id AND f.environment = p_environment AND f.path = v_path) THEN
    RAISE EXCEPTION 'folder not found' USING ERRCODE = 'no_data_found';
  END IF;

  IF p_dry_run IS NOT FALSE THEN
    SELECT count(*) INTO sent FROM public.web_push_broadcasts b
    WHERE b.tenant_id = p_tenant_id AND b.environment = p_environment AND (b.folder_path = v_path OR left(b.folder_path, length(v_path) + 1) = v_path || '/');
    SELECT count(*) INTO drafts FROM public.broadcast_drafts d
    WHERE d.tenant_id = p_tenant_id AND d.environment = p_environment AND (d.folder_path = v_path OR left(d.folder_path, length(v_path) + 1) = v_path || '/');
    SELECT count(*) - 1 INTO folders FROM public.web_push_campaign_folders f
    WHERE f.tenant_id = p_tenant_id AND f.environment = p_environment AND (f.path = v_path OR left(f.path, length(v_path) + 1) = v_path || '/');
    SELECT count(*) INTO unsent FROM public.web_push_outbox o
    WHERE o.tenant_id = p_tenant_id AND o.environment = p_environment AND o.status = 'queued' AND o.delivery_id IN (
      SELECT b.id::text FROM public.web_push_broadcasts b
      WHERE b.tenant_id = p_tenant_id AND b.environment = p_environment AND (b.folder_path = v_path OR left(b.folder_path, length(v_path) + 1) = v_path || '/'));
    RETURN jsonb_build_object('deleted', FALSE, 'campaigns', sent + drafts, 'subfolders', folders, 'unsent', unsent);
  END IF;

  UPDATE public.web_push_outbox o SET status = 'skipped', last_error = 'campaign deleted', locked_until = NULL, updated_at = NOW()
  WHERE o.tenant_id = p_tenant_id AND o.environment = p_environment AND o.status = 'queued' AND o.delivery_id IN (
    SELECT b.id::text FROM public.web_push_broadcasts b
    WHERE b.tenant_id = p_tenant_id AND b.environment = p_environment AND (b.folder_path = v_path OR left(b.folder_path, length(v_path) + 1) = v_path || '/'));
  GET DIAGNOSTICS unsent = ROW_COUNT;
  DELETE FROM public.web_push_broadcasts b
  WHERE b.tenant_id = p_tenant_id AND b.environment = p_environment AND (b.folder_path = v_path OR left(b.folder_path, length(v_path) + 1) = v_path || '/');
  GET DIAGNOSTICS sent = ROW_COUNT;
  DELETE FROM public.broadcast_drafts d
  WHERE d.tenant_id = p_tenant_id AND d.environment = p_environment AND (d.folder_path = v_path OR left(d.folder_path, length(v_path) + 1) = v_path || '/');
  GET DIAGNOSTICS drafts = ROW_COUNT;
  DELETE FROM public.web_push_campaign_folders f
  WHERE f.tenant_id = p_tenant_id AND f.environment = p_environment AND (f.path = v_path OR left(f.path, length(v_path) + 1) = v_path || '/');
  GET DIAGNOSTICS folders = ROW_COUNT;
  RETURN jsonb_build_object('deleted', TRUE, 'campaigns', sent + drafts, 'subfolders', folders - 1, 'unsent', unsent,
    'path', public.web_push_folder_norm(regexp_replace(v_path, '/[^/]*$', '')));
END $$;

REVOKE ALL ON FUNCTION public.broadcast_folder_delete(uuid, text, text, boolean) FROM PUBLIC;
DO $$ BEGIN EXECUTE 'REVOKE ALL ON FUNCTION public.broadcast_folder_delete(uuid, text, text, boolean) FROM anon';
EXCEPTION WHEN undefined_object THEN NULL; END $$;
GRANT EXECUTE ON FUNCTION public.broadcast_folder_delete(uuid, text, text, boolean) TO authenticated;

NOTIFY pgrst, 'reload schema';
