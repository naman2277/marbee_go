-- 215: a customer who withdraws one channel no longer counts as "agreed to everything" (D-103, closes TD-46).
--
-- Real-time messages may be sent when the consent of the channel OR global_consent is on (sql/136). When an import, a pipeline
-- or the API switched one channel off, global_consent stayed on, and that channel stayed open. Now it goes off in the same step.
-- The other channels keep their own consent. Nothing is ever switched on here, and existing rows are not changed.
-- Needs: 20 (consent columns). Safe to run again.
-- ROLLBACK: DROP TRIGGER IF EXISTS customers_global_off ON public.customers; DROP FUNCTION IF EXISTS public.customers_global_off();

CREATE OR REPLACE FUNCTION public.customers_global_off() RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  NEW.global_consent := FALSE;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.customers_global_off() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS customers_global_off ON public.customers;
CREATE TRIGGER customers_global_off BEFORE UPDATE ON public.customers FOR EACH ROW
  WHEN (NEW.global_consent AND (
    (OLD.consent_email IS TRUE AND NEW.consent_email IS NOT TRUE) OR (OLD.consent_sms IS TRUE AND NEW.consent_sms IS NOT TRUE)
    OR (OLD.consent_whatsapp IS TRUE AND NEW.consent_whatsapp IS NOT TRUE) OR (OLD.consent_web_push IS TRUE AND NEW.consent_web_push IS NOT TRUE)))
  EXECUTE FUNCTION public.customers_global_off();
