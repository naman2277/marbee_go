import { supabase } from './supabase';
import {
  byChannel,
  dailySeries,
  splitPeriods,
  sumCounts,
  withUniqueEngaged,
  type ChannelStats,
  type DailyChannelRow,
  type DailyVolume,
  type EngagementCounts,
} from './analytics-metrics';

// Metric definitions live in analytics-metrics.ts (pure, unit-tested).
export type { EngagementCounts, ChannelStats, DailyVolume, DailyChannelRow } from './analytics-metrics';
export { deltaPercent, deliveryRate, engagementRate, conversionRate, clickRate } from './analytics-metrics';

export type JourneySummary = {
  id: string;
  name: string;
  status: string;
};

export type ActivityItem = {
  id: string;
  event: string;
  channel: string;
  timestamp: string;
};

export type PlatformSnapshot = {
  customers: number;
  events: number;
  journeys: number;
  audiences: number;
};

export type PulseMetrics = {
  today: EngagementCounts;
  yesterday: EngagementCounts;
  channels: ChannelStats[];
  journeys: JourneySummary[];
  recentActivity: ActivityItem[];
  customersLastDay: number;
  customersPreviousDay: number;
  totalCustomers: number;
};

export type InsightsMetrics = {
  period: EngagementCounts;
  previousPeriod: EngagementCounts;
  dailyVolume: DailyVolume[];
  channels: ChannelStats[];
  snapshot: PlatformSnapshot;
  timezone: string;
};

/** Server-side daily counts (sql/99 analytics_engagement_daily; v2/60 reads rollups), days in the workspace time zone. */
export type EngagementDaily = {
  timezone: string;
  today: string;
  from: string;
  rows: DailyChannelRow[];
  /** Unique engaged messages per channel over the current / previous period. */
  engaged_unique?: { current: Record<string, number>; previous: Record<string, number> };
};

export async function fetchEngagementDaily(tenantId: string, environment: string, days: number): Promise<EngagementDaily> {
  const { data, error } = await supabase.rpc('analytics_engagement_daily', {
    p_tenant_id: tenantId,
    p_environment: environment,
    p_days: days,
  });
  if (error) {
    if (/analytics_engagement_daily/.test(error.message) && /(does not exist|Could not find)/i.test(error.message)) {
      throw new Error('Analytics needs the database update supabase/sql/99_analytics_reporting.sql — ask your admin to run it.');
    }
    throw error;
  }
  return data as EngagementDaily;
}

export async function fetchPulseMetrics(tenantId: string, environment: string): Promise<PulseMetrics> {
  const now = Date.now();
  const twentyFourHoursAgo = new Date(now - 24 * 60 * 60 * 1000).toISOString();
  const fortyEightHoursAgo = new Date(now - 48 * 60 * 60 * 1000).toISOString();

  const [
    daily,
    journeysResult,
    recentResult,
    customersLastDayResult,
    customersPreviousDayResult,
    totalCustomersResult,
  ] = await Promise.all([
    fetchEngagementDaily(tenantId, environment, 1),
    supabase
      .from('journeys')
      .select('id, name, status')
      .eq('tenant_id', tenantId)
      .eq('environment', environment)
      .in('status', ['published', 'draft', 'paused'])
      .order('updated_at', { ascending: false })
      .limit(6),
    supabase
      .from('engagement_log')
      .select('id, event, channel, timestamp')
      .eq('tenant_id', tenantId)
      .eq('environment', environment)
      .order('timestamp', { ascending: false })
      .limit(10),
    supabase
      .from('customers')
      .select('*', { count: 'exact', head: true })
      .eq('tenant_id', tenantId)
      .eq('environment', environment)
      .gte('created_at', twentyFourHoursAgo)
      .is('deleted_at', null),
    supabase
      .from('customers')
      .select('*', { count: 'exact', head: true })
      .eq('tenant_id', tenantId)
      .eq('environment', environment)
      .gte('created_at', fortyEightHoursAgo)
      .lt('created_at', twentyFourHoursAgo)
      .is('deleted_at', null),
    supabase
      .from('customers')
      .select('*', { count: 'exact', head: true })
      .eq('tenant_id', tenantId)
      .eq('environment', environment)
      .is('deleted_at', null)
      .neq('status', 'merged'),
  ]);

  if (journeysResult.error) throw journeysResult.error;
  if (recentResult.error) throw recentResult.error;

  // "Today" / "yesterday" are the workspace's calendar days, counted on the server.
  const todayRows = daily.rows.filter((r) => r.day === daily.today);
  const yesterdayRows = daily.rows.filter((r) => r.day < daily.today);

  return {
    today: withUniqueEngaged(sumCounts(todayRows), daily.engaged_unique?.current),
    yesterday: withUniqueEngaged(sumCounts(yesterdayRows), daily.engaged_unique?.previous),
    channels: byChannel(todayRows).map((c) => withUniqueEngaged(c, daily.engaged_unique?.current, c.channel)),
    journeys: journeysResult.data ?? [],
    recentActivity: recentResult.data ?? [],
    customersLastDay: customersLastDayResult.count ?? 0,
    customersPreviousDay: customersPreviousDayResult.count ?? 0,
    totalCustomers: totalCustomersResult.count ?? 0,
  };
}

async function fetchCount(
  table: string,
  tenantId: string,
  environment: string,
  mode: 'exact' | 'estimated' = 'exact',
): Promise<number> {
  const { count, error } = await supabase
    .from(table)
    .select('*', { count: mode, head: true })
    .eq('tenant_id', tenantId)
    .eq('environment', environment);
  if (error) throw error;
  return count ?? 0;
}

async function fetchSnapshot(tenantId: string, environment: string): Promise<PlatformSnapshot> {
  const [customers, events, journeys, audiences] = await Promise.all([
    fetchCount('customers', tenantId, environment),
    // events is partitioned & unbounded — an estimate is plenty for a KPI tile
    fetchCount('events', tenantId, environment, 'estimated'),
    fetchCount('journeys', tenantId, environment),
    fetchCount('audiences', tenantId, environment),
  ]);
  return { customers, events, journeys, audiences };
}

export async function fetchInsightsMetrics(
  tenantId: string,
  environment: string,
  days: 7 | 30 | 90,
): Promise<InsightsMetrics> {
  const [daily, snapshot] = await Promise.all([
    fetchEngagementDaily(tenantId, environment, days),
    fetchSnapshot(tenantId, environment),
  ]);
  const { current, previous } = splitPeriods(daily.rows, daily.today, days);
  return {
    period: withUniqueEngaged(sumCounts(current), daily.engaged_unique?.current),
    previousPeriod: withUniqueEngaged(sumCounts(previous), daily.engaged_unique?.previous),
    dailyVolume: dailySeries(current, daily.today, Math.min(days, 14)),
    channels: byChannel(current).map((c) => withUniqueEngaged(c, daily.engaged_unique?.current, c.channel)),
    snapshot,
    timezone: daily.timezone,
  };
}
