-- =============================================================================
-- MARBEE — Audience size trend (D-054, growth graph on the audience cards)
-- Run AFTER 144_audience_recommendations.sql (safe to re-run).
--
-- audience_size_trend(tenant, env, days): one point per audience per day (Asia/Kolkata) — the member count of the
-- last successful refresh that day — for the last N days (max 90). Auto-refresh can log every 5 minutes, so the
-- browser must not read the raw log. Runs as the caller (SECURITY INVOKER): row-level security on audiences and
-- audience_refresh_logs keeps other workspaces out. No table changes.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.audience_size_trend(p_tenant_id UUID, p_environment TEXT, p_days INT DEFAULT 30)
RETURNS TABLE (audience_id UUID, day DATE, member_count INT)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public, pg_temp AS $$
  SELECT DISTINCT ON (l.audience_id, (l.created_at AT TIME ZONE 'Asia/Kolkata')::date)
         l.audience_id, (l.created_at AT TIME ZONE 'Asia/Kolkata')::date AS day, l.member_count
  FROM public.audience_refresh_logs l
  JOIN public.audiences a ON a.id = l.audience_id
  WHERE a.tenant_id = p_tenant_id AND a.environment = p_environment
    AND l.status = 'completed'
    AND l.created_at >= now() - make_interval(days => greatest(1, least(COALESCE(p_days, 30), 90)))
  ORDER BY l.audience_id, (l.created_at AT TIME ZONE 'Asia/Kolkata')::date, l.created_at DESC
$$;

REVOKE ALL ON FUNCTION public.audience_size_trend(uuid, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.audience_size_trend(uuid, text, integer) FROM anon;
GRANT EXECUTE ON FUNCTION public.audience_size_trend(uuid, text, integer) TO authenticated;

-- =============================================================================
-- ROLLBACK (run by hand if needed):
-- DROP FUNCTION IF EXISTS public.audience_size_trend(uuid, text, integer);
-- =============================================================================
