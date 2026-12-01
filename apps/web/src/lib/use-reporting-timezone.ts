import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from './supabase';

/** Default used by the server too (sql/99 analytics_timezone) until the workspace sets one. */
export const DEFAULT_REPORTING_TIMEZONE = 'Asia/Kolkata';

/** The workspace's reporting time zone; server-side day buckets use the same zone. */
export function useReportingTimezone(): string {
  const { tenantId } = useAuth();
  const { data } = useQuery({
    queryKey: ['reporting-timezone', tenantId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('analytics_timezone', { p_tenant_id: tenantId });
      if (error) throw error;
      return typeof data === 'string' && data ? data : DEFAULT_REPORTING_TIMEZONE;
    },
    enabled: Boolean(tenantId),
    staleTime: 10 * 60_000,
  });
  return data ?? DEFAULT_REPORTING_TIMEZONE;
}
