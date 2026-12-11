import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  fetchAudiences,
  refreshAudience,
  isRefreshDue,
  isServerRefreshed,
  refreshPollIntervalMs,
  type Audience,
} from '@/lib/audiences';

const DEFAULT_TICK_MS = 60_000;

/**
 * Scheduled refreshes run on the server (sql/142, every 5 minutes) for audiences on customer
 * profiles. This browser fallback only covers the schemas the server can't run yet, and only
 * while an Audience page is open.
 */
export function useAudienceScheduler(tenantId: string, environment: string, enabled = true) {
  const queryClient = useQueryClient();
  const runningRef = useRef(false);

  useEffect(() => {
    if (!enabled || !tenantId) return;

    const tick = async () => {
      if (runningRef.current) return;
      runningRef.current = true;
      try {
        const audiences = await fetchAudiences(tenantId, environment);
        const due = audiences.filter((a) => a.auto_refresh && !isServerRefreshed(a) && isRefreshDue(a));
        for (const audience of due) {
          await refreshAudience(audience, tenantId, environment, 'scheduled');
        }
        if (due.length) {
          queryClient.invalidateQueries({ queryKey: ['audiences'] });
          queryClient.invalidateQueries({ queryKey: ['audience'] });
        }
      } catch {
        // tables may not exist until migration runs
      } finally {
        runningRef.current = false;
      }
    };

    tick();
    const id = window.setInterval(tick, DEFAULT_TICK_MS);
    return () => window.clearInterval(id);
  }, [tenantId, environment, enabled, queryClient]);
}

/**
 * Keeps an open audience fresh. Server-refreshed audiences are only re-read (the server job
 * does the work); the others are recounted in the browser when due.
 */
export function useAudienceLiveRefresh(
  audience: Audience | null | undefined,
  tenantId: string,
  environment: string,
  onRefreshed?: () => void,
) {
  const queryClient = useQueryClient();
  const onRefreshedRef = useRef(onRefreshed);
  onRefreshedRef.current = onRefreshed;

  useEffect(() => {
    if (!audience?.auto_refresh || !tenantId) return;

    if (isServerRefreshed(audience)) {
      const id = window.setInterval(() => onRefreshedRef.current?.(), DEFAULT_TICK_MS);
      return () => window.clearInterval(id);
    }

    const intervalMs = Math.min(refreshPollIntervalMs(audience), DEFAULT_TICK_MS);

    const id = window.setInterval(async () => {
      if (!isRefreshDue(audience)) return;
      await refreshAudience(audience, tenantId, environment, 'auto');
      queryClient.invalidateQueries({ queryKey: ['audience', audience.id] });
      queryClient.invalidateQueries({ queryKey: ['audience-members'] });
      queryClient.invalidateQueries({ queryKey: ['audience-refresh-logs'] });
      onRefreshedRef.current?.();
    }, intervalMs);

    return () => window.clearInterval(id);
  }, [audience, tenantId, environment, queryClient]);
}
