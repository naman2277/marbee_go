// Reads and actions for prepared campaign deliveries (D-030, SQL 105).
// Reads go through RLS (members of the workspace); Send now / Cancel are server functions that
// check journeys.publish. Nothing here writes deliveries or their log rows directly.

import { supabase } from './supabase';
import {
  foldDeliveryCounts,
  type CampaignDeliveryRow,
  type DeliveryCountRow,
  type DeliveryCounts,
} from './campaign-delivery-lifecycle';

const COLUMNS =
  'id, tenant_id, environment, campaign_id, run_id, job_id, node_id, delivery_key, name, channel, status, stats, content, content_snapshot, created_at, started_at, ready_at, confirmed_at, confirmed_by_name, cancelled_at, cancelled_by_name, completed_at, error, provider_id';

/** Columns, functions or tables from SQL 105 are missing: the app shows the older per-step view only. */
export function lifecycleNotInstalled(e: { code?: string; message?: string } | null): boolean {
  return (
    Boolean(e) &&
    (e!.code === 'PGRST202' || e!.code === 'PGRST204' || e!.code === '42883' || e!.code === '42703' || e!.code === 'PGRST205' ||
      /campaign_delivery|send_campaign_delivery|column .*(kind|delivery_key|ready_at)|schema cache/i.test(e!.message ?? ''))
  );
}

export type DeliveriesSnapshot = {
  /** false = SQL 105 has not been run on this database. */
  installed: boolean;
  deliveries: CampaignDeliveryRow[];
  counts: Map<string, DeliveryCounts>;
};

export async function fetchCampaignDeliveries(campaignId: string, limit = 100): Promise<DeliveriesSnapshot> {
  const { data, error } = await supabase
    .from('deliveries')
    .select(COLUMNS)
    .eq('campaign_id', campaignId)
    .eq('kind', 'campaign')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) {
    if (lifecycleNotInstalled(error)) return { installed: false, deliveries: [], counts: new Map() };
    throw new Error(error.message);
  }
  const deliveries = (data ?? []) as CampaignDeliveryRow[];
  const counts = await fetchDeliveryCounts(deliveries.map((d) => d.id));
  return { installed: true, deliveries, counts };
}

export async function fetchDeliveryCounts(ids: string[]): Promise<Map<string, DeliveryCounts>> {
  if (!ids.length) return new Map();
  const { data, error } = await supabase.rpc('campaign_delivery_counts', { p_delivery_ids: ids.slice(0, 200) });
  if (error) {
    if (lifecycleNotInstalled(error)) return new Map();
    throw new Error(error.message);
  }
  return foldDeliveryCounts((data ?? []) as DeliveryCountRow[]);
}

export async function fetchDelivery(id: string): Promise<CampaignDeliveryRow | null> {
  const { data, error } = await supabase.from('deliveries').select(COLUMNS).eq('id', id).eq('kind', 'campaign').maybeSingle();
  if (error) throw new Error(lifecycleNotInstalled(error) ? 'Deliveries need database script 105. Ask an admin to run it.' : error.message);
  return (data ?? null) as CampaignDeliveryRow | null;
}

export type RecipientRow = {
  log_id: string;
  customer_id: string | null;
  /** Set for an anonymous Web Push device row (sql/111): the delivery reaches that browser, not a person. */
  subscriber_id?: string | null;
  status: string;
  reason: string | null;
  rule: string | null;
  message_id: string | null;
  updated_at: string | null;
  /** The customers row (minus tenant/environment), or null if the profile no longer exists. */
  customer: Record<string, unknown> | null;
  /** Browser details of a device row (never the push token). */
  device?: { browser?: string | null; os?: string | null; device?: string | null; ecid?: string | null; last_seen?: string | null } | null;
};

export type RecipientQuery = {
  view: 'targetable' | 'excluded';
  status?: string | null;
  reason?: string | null;
  search?: string;
  /** Sort column (sql/115); none = customers first, as before. */
  sort?: RecipientSort | null;
  dir?: 'asc' | 'desc';
  limit: number;
  offset: number;
};
export type RecipientSort = 'customer' | 'status' | 'reason' | 'updated';

export type RecipientPage = { rows: RecipientRow[]; total: number };

export async function fetchRecipients(deliveryId: string, q: RecipientQuery): Promise<RecipientPage> {
  const { data, error } = await supabase.rpc('campaign_delivery_recipients', {
    p_delivery_id: deliveryId,
    p_view: q.view,
    p_status: q.status ?? null,
    p_reason: q.reason ?? null,
    p_search: q.search?.trim() || null,
    p_limit: q.limit,
    p_offset: q.offset,
    // Sent only when sorting, so the list keeps working before sql/115 is run.
    ...(q.sort ? { p_sort: q.sort, p_dir: q.dir ?? 'asc' } : {}),
  });
  if (error) {
    if (q.sort && /PGRST202|schema cache|campaign_delivery_recipients/i.test(`${error.code ?? ''} ${error.message}`)) {
      throw new Error('Sorting needs database script 115. Ask an admin to run supabase/sql/115_delivery_engagement_and_sorting.sql.');
    }
    throw new Error(lifecycleNotInstalled(error) ? 'Deliveries need database script 105. Ask an admin to run it.' : error.message);
  }
  const rows = (data ?? []) as Array<RecipientRow & { total: number | string }>;
  return { rows, total: rows.length ? Number(rows[0].total) : 0 };
}

export async function sendCampaignDelivery(deliveryId: string): Promise<{ targetable: number }> {
  const { data, error } = await supabase.rpc('send_campaign_delivery', { p_delivery_id: deliveryId });
  if (error) throw new Error(lifecycleNotInstalled(error) ? 'Send now needs database script 105. Ask an admin to run it.' : error.message);
  const r = (data ?? {}) as { targetable?: number };
  return { targetable: Number(r.targetable ?? 0) };
}

export async function cancelCampaignDelivery(deliveryId: string): Promise<void> {
  const { error } = await supabase.rpc('cancel_campaign_delivery', { p_delivery_id: deliveryId });
  if (error) throw new Error(lifecycleNotInstalled(error) ? 'Cancelling needs database script 105. Ask an admin to run it.' : error.message);
}

/** Deletes a delivery that was never sent (Ready, Cancelled or Failed) and its people rows (sql/118). */
export async function deleteCampaignDelivery(deliveryId: string): Promise<void> {
  const { error } = await supabase.rpc('delete_campaign_delivery', { p_delivery_id: deliveryId });
  if (error) {
    const missing = error.code === 'PGRST202' || /delete_campaign_delivery/.test(error.message ?? '') && /not find|does not exist/i.test(error.message ?? '');
    throw new Error(missing ? 'Deleting needs database script 118. Ask an admin to run it.' : error.message);
  }
}

/** CSV of the current recipient view (up to 50,000 rows, fetched 200 at a time). */
export async function exportRecipientsCsv(deliveryId: string, q: Omit<RecipientQuery, 'limit' | 'offset'>, columns: string[]): Promise<string> {
  const out: RecipientRow[] = [];
  for (let offset = 0; offset < 50_000; offset += 200) {
    const page = await fetchRecipients(deliveryId, { ...q, limit: 200, offset });
    out.push(...page.rows);
    if (page.rows.length < 200) break;
  }
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    // Neutralise spreadsheet formulas (CSV injection) and quote every cell.
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const head = ['customer_id', 'device_id', ...columns, 'status', 'reason', 'rule', 'message_id', 'updated_at'];
  const lines = [head.map(esc).join(',')];
  for (const r of out) {
    lines.push([r.customer_id, r.subscriber_id ?? '', ...columns.map((c) => r.customer?.[c]), r.status, r.reason, r.rule, r.message_id, r.updated_at].map(esc).join(','));
  }
  return lines.join('\n');
}

/** Configure message (sql/113): writes the Web Push step (name + config) into its workflow, and — when the delivery
 *  is Ready — what that delivery sends. The step's approval resets: approve it again before Send now. */
export async function configureCampaignSendStep(input: { jobId: string; nodeId: string; label: string; config: Record<string, unknown>; deliveryId?: string }): Promise<{ deliveryUpdated: boolean; note?: string }> {
  const { data, error } = await supabase.rpc('configure_campaign_send_step', {
    p_job_id: input.jobId,
    p_node_id: input.nodeId,
    p_label: input.label,
    p_config: input.config,
    p_delivery_id: input.deliveryId ?? null,
  });
  if (error) {
    if (/configure_campaign_send_step|PGRST202|schema cache/i.test(`${error.code ?? ''} ${error.message}`)) {
      throw new Error('Configuring the message needs database script 113. Ask an admin to run supabase/sql/113_campaign_configure_send_step.sql.');
    }
    throw new Error(error.message);
  }
  const r = data as { delivery_updated?: boolean; note?: string } | null;
  return { deliveryUpdated: Boolean(r?.delivery_updated), note: r?.note || undefined };
}

// ---- Engagement of a delivery (D-036, sql/115): opens and clicks, every event or one row per person ----
export type EngagementRow = {
  event_id: string;
  event: 'opened' | 'clicked';
  occurred_at: string;
  /** A repeat of the person's first open / click of that message. */
  repeat: boolean;
  channel: string;
  message_id: string;
  customer_id: string | null;
  subscriber_id: string | null;
  customer: { first_name?: string | null; last_name?: string | null; email?: string | null; mobile?: string | null } | null;
  device: { browser?: string | null; os?: string | null; device?: string | null } | null;
  detail: { click_url?: string; action?: string; title?: string };
  /** How many events (of the filtered kind) this person has on the delivery. */
  person_events: number;
};
export type EngagementQuery = {
  event?: 'opened' | 'clicked' | null;
  unique?: boolean;
  pick?: 'latest' | 'oldest';
  search?: string;
  sort?: 'time' | 'event' | 'person';
  dir?: 'asc' | 'desc';
  limit: number;
  offset: number;
};

export async function fetchDeliveryEngagement(deliveryId: string, q: EngagementQuery): Promise<{ rows: EngagementRow[]; total: number }> {
  const { data, error } = await supabase.rpc('campaign_delivery_engagement', {
    p_delivery_id: deliveryId,
    p_event: q.event ?? null,
    p_unique: Boolean(q.unique),
    p_pick: q.pick ?? 'latest',
    p_search: q.search?.trim() || null,
    p_sort: q.sort ?? 'time',
    p_dir: q.dir ?? 'desc',
    p_limit: q.limit,
    p_offset: q.offset,
  });
  if (error) {
    if (/PGRST202|schema cache|campaign_delivery_engagement/i.test(`${error.code ?? ''} ${error.message}`)) {
      throw new Error('The engagement log needs database script 115. Ask an admin to run supabase/sql/115_delivery_engagement_and_sorting.sql.');
    }
    throw new Error(error.message);
  }
  const rows = (data ?? []) as Array<EngagementRow & { total: number | string; person_events: number | string }>;
  return {
    rows: rows.map((r) => ({ ...r, person_events: Number(r.person_events) })),
    total: rows.length ? Number(rows[0].total) : 0,
  };
}
