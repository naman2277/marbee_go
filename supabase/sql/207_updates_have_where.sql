-- 207: Repairs "UPDATE requires a WHERE clause" in the decision engine and in shared-code vouchers (D-082). Run after 201 and 202. Safe to run again.
--
-- Supabase refuses an UPDATE without WHERE in every call from the app. Two functions had one, on their own temporary table.
-- This adds WHERE TRUE to exactly those two statements; no result changes, and rights stay as they are. Does nothing where 201 and 202 are already corrected.
--
-- ROLLBACK: not needed.

DO $$
DECLARE r RECORD; v_def TEXT;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('public.voucher__issue(uuid,text,uuid,uuid[],text,jsonb)', 'THEN ''voucher_stock'' END'),
      ('public.decision__run(uuid,text,uuid,uuid[],jsonb,boolean,text,timestamptz)', 'ELSE c.base END, 0.0005), 0.9)')) AS x(fn, stmt) LOOP
    IF to_regprocedure(r.fn) IS NULL THEN RAISE EXCEPTION '% is missing. Run SQL 200 to 204 first.', r.fn; END IF;
    v_def := pg_get_functiondef(to_regprocedure(r.fn));
    IF strpos(v_def, r.stmt || ' WHERE TRUE;') > 0 THEN CONTINUE; END IF;
    IF strpos(v_def, r.stmt || ';') = 0 THEN RAISE EXCEPTION '% is another version than expected. Nothing was changed.', r.fn; END IF;
    EXECUTE replace(v_def, r.stmt || ';', r.stmt || ' WHERE TRUE;');
  END LOOP;
END $$;
