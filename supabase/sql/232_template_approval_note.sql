-- =============================================================================
-- 232 · Approving a template needs a note, and the server records who approved it (D-102)
--
-- When a template's status changes to "approved", settings.approval.note must have 3 to 500 characters. The server adds
-- who approved it (from the signed-in account, never from the browser) and when. After that nobody can change the
-- approval by saving the template; only approving again replaces it. Changing the content of an approved template cancels
-- the approval: it goes back to "in review". A published template stays published, without the old note. A copy of a template starts without an approval.
-- Templates that are approved already stay approved.
--
-- PUBLISH THE NEW APP FIRST, then run this: the older app has no box for the note, so approving would be refused.
-- Run after 33. Re-runnable. No data changes.
--
-- ROLLBACK:
--ROLLBACK DROP TRIGGER IF EXISTS template_approval ON public.content_templates;
--ROLLBACK DROP FUNCTION IF EXISTS public.template_approval_guard();
-- =============================================================================
BEGIN;

CREATE OR REPLACE FUNCTION public.template_approval_guard()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_note TEXT; v_before JSONB; v_who TEXT;
BEGIN
  IF auth.uid() IS NULL THEN RETURN NEW; END IF;  -- the server itself and the SQL editor; people always have an account here
  IF jsonb_typeof(NEW.settings) IS DISTINCT FROM 'object' THEN NEW.settings := '{}'; END IF;
  IF NEW.status = 'approved' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'approved') THEN
    v_note := btrim(COALESCE(NEW.settings #>> '{approval,note}', ''));
    IF length(v_note) NOT BETWEEN 3 AND 500 THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Add an approval note (3 to 500 characters)';
    END IF;
    SELECT COALESCE(NULLIF(btrim(u.raw_user_meta_data ->> 'full_name'), ''), u.email) INTO v_who FROM auth.users u WHERE u.id = auth.uid();
    NEW.settings := NEW.settings || jsonb_build_object('approval',
      jsonb_build_object('note', v_note, 'by', auth.uid(), 'by_name', v_who, 'at', now()));
  ELSE
    IF TG_OP = 'UPDATE' AND NEW.content IS NOT DISTINCT FROM OLD.content THEN
      v_before := OLD.settings -> 'approval';
    ELSIF TG_OP = 'UPDATE' AND NEW.status = 'approved' THEN
      NEW.status := 'in_review';  -- approved content was changed: it has to be checked again
    END IF;
    NEW.settings := (NEW.settings - 'approval') || CASE WHEN v_before IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('approval', v_before) END;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.template_approval_guard() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS template_approval ON public.content_templates;
CREATE TRIGGER template_approval BEFORE INSERT OR UPDATE ON public.content_templates
  FOR EACH ROW EXECUTE FUNCTION public.template_approval_guard();
COMMIT;

-- Check (one row): approval_rule must be 1.
SELECT count(*) AS approval_rule FROM pg_trigger WHERE tgname = 'template_approval' AND tgrelid = 'public.content_templates'::regclass;
