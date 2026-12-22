// Audiences on the Web Push Subscriber schema (SQL 176): sets of devices, with the known customers behind them.
import { supabase } from './supabase';
import type { CustomerField } from './broadcast-targeting';

export type PushAudience = { id: string; name: string; devices?: number; active?: number; customers?: number; error?: string };

/** Is this audience made of push devices rather than customer profiles? */
export const isPushSchema = (slug?: string | null) => slug === 'web_push_subscriber' || slug === 'web_push_subscribers';

/** Live numbers, for all audiences on this schema or one. Null when SQL 176 has not been run. */
export async function fetchPushAudiences(tenantId: string, environment: string, audienceId?: string): Promise<PushAudience[] | null> {
  const { data, error } = await supabase.rpc('push_audience_stats', { p_tenant_id: tenantId, p_environment: environment, p_audience_id: audienceId ?? null });
  if (error?.code === 'PGRST202' || error?.code === '42883') return null;
  if (error) throw new Error(error.message);
  return data as PushAudience[];
}

const G = 'Web Push subscriber';
const field = (column: string, label: string, type: CustomerField['type'] = 'text'): CustomerField => ({ key: `push.${column}`, label, type, calculated: false, group: G });
/** Subscriber fields for conditions; the server reads "push.<column>" from the subscriber. */
export const PUSH_FIELDS: CustomerField[] = [
  field('browser', 'Browser'), field('os', 'Operating system'), field('device', 'Device type'), field('site_id', 'Website ID'),
  field('created_at', 'Subscribed on', 'timestamp'), field('last_seen', 'Last active', 'timestamp'), field('ecid', 'Browser ID'),
];

const n = (v: number, one: string, many = `${one}s`) => `${v.toLocaleString('en-IN')} ${v === 1 ? one : many}`;
export const pushAudienceText = (a: PushAudience) => `${n(a.active ?? 0, 'device')} can receive · ${n(a.customers ?? 0, 'known customer')}`;
