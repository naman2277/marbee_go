-- =============================================================================
-- 178 — One name per operating system on push devices. Run after 177.
-- =============================================================================
-- Marbee's own app saved the browser's raw platform ("Win32") while the website script saves "Windows", so the
-- "Windows" filter of Web Push missed those devices. The app is fixed; this renames the rows already saved.
-- Changes only web_push_subscribers.os. Safe to run again. No rollback needed (the old values carried no more meaning).
-- =============================================================================
UPDATE public.web_push_subscribers SET os = CASE
    WHEN os ~* '^Win(32|64|dows.+)$' THEN 'Windows'
    WHEN os ~* '^Mac(Intel|PPC|68K)$' THEN 'macOS'
    WHEN os ~* '^(iPhone|iPad|iPod)' THEN 'iOS'
    WHEN os ~* '^Linux (arm|aarch)' THEN 'Android'
    ELSE 'Linux' END
WHERE os ~* '^(Win(32|64|dows.+)|Mac(Intel|PPC|68K)|(iPhone|iPad|iPod).*|Linux .+)$';

SELECT os, count(*) AS devices FROM public.web_push_subscribers GROUP BY os ORDER BY 2 DESC;
