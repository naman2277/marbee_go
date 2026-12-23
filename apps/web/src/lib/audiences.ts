import { supabase } from './supabase';
import { fetchSchemasWithFields, type SchemaWithFields } from './fetch-schemas';
import { fetchPushAudiences, isPushSchema } from './push-audiences';
import { fetchSchemaRows } from './schema-records';
import { SCHEMA_TABLE_CONFIG, listAvailableDataFields } from './schema-data';
import {
  applyFilterRoot,
  buildFilterFields,
  createFilterRoot,
  type FilterOperator,
  type FilterRoot,
  type SchemaFilterField,
} from './schema-filters';
import { applyQuickSearch } from '@/components/schemas/SchemaFilterEditor';
import { logAudit, diffChanges } from './audit';
import {
  isScheduleDue,
  scheduleLabel,
  schedulePollIntervalMs,
} from './audience-schedule';

export type { RefreshSchedule, ScheduleFrequency } from './audience-schedule';
export {
  defaultSchedule,
  describeSchedule,
  parseRefreshSchedule,
  serializeRefreshSchedule,
  SCHEDULE_FREQUENCY_OPTIONS,
  WEEKDAY_LABELS,
} from './audience-schedule';

export type Audience = {
  id: string;
  tenant_id: string;
  environment: string;
  name: string;
  slug: string;
  description: string | null;
  schema_slug: string;
  filter_json: FilterRoot;
  quick_search: string | null;
  creation_mode: 'diy' | 'ai' | 'template' | 'agent' | 'list';
  ai_prompt: string | null;
  member_count: number;
  status: string;
  auto_refresh: boolean;
  refresh_cron: string | null;
  last_refreshed_at: string | null;
  /** Server refresh (sql/142): when the server last rebuilt the member list (not set by browser refreshes) */
  members_refreshed_at?: string | null;
  /** Server refresh (sql/142): last error, if the last attempt failed */
  refresh_error?: string | null;
  created_at: string;
  updated_at: string;
};

export type AudienceRefreshLog = {
  id: string;
  audience_id: string;
  member_count: number;
  previous_count: number | null;
  status: string;
  triggered_by: 'manual' | 'scheduled' | 'auto' | 'workflow';
  message: string | null;
  added?: number | null;
  removed?: number | null;
  duration_ms?: number | null;
  created_at: string;
};

export const AUDIENCE_REFRESH_PRESETS = [
  { label: 'Manual only', value: '' },
  { label: 'Every 15 minutes', value: '*/15 * * * *' },
  { label: 'Every hour', value: '0 * * * *' },
  { label: 'Every 6 hours', value: '0 */6 * * *' },
  { label: 'Daily at 2 AM', value: '0 2 * * *' },
  { label: 'Weekly (Mon 3 AM)', value: '0 3 * * 1' },
] as const;

/** Human-readable label for stored cron or @sch: JSON schedule */
export function cronLabel(cron: string | null | undefined): string | null {
  return scheduleLabel(cron);
}

export function formatRelativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

/** Whether a scheduled refresh is due based on custom or legacy schedule */
export function isRefreshDue(audience: Audience): boolean {
  return isScheduleDue(audience.refresh_cron, audience.last_refreshed_at, audience.auto_refresh);
}

export function refreshPollIntervalMs(audience: Audience): number {
  return schedulePollIntervalMs(audience.refresh_cron);
}

export type SimpleAudienceRule = {
  field: string;
  operator: FilterOperator;
  value: string;
  join?: 'and' | 'or';
};

export function slugifyAudienceName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64) || 'cohort';
}

export function parseFilterRoot(json: unknown): FilterRoot {
  if (json && typeof json === 'object' && (json as FilterRoot).type === 'group') {
    return json as FilterRoot;
  }
  return createFilterRoot();
}

export function filterRootFromRules(rules: SimpleAudienceRule[]): FilterRoot {
  const root = createFilterRoot();
  root.children = rules.map((rule, i) => ({
    type: 'condition' as const,
    id: crypto.randomUUID(),
    join: i === 0 ? undefined : (rule.join ?? 'and'),
    left: { kind: 'field' as const, field: rule.field },
    operator: rule.operator,
    right: { kind: 'literal' as const, value: rule.value },
  }));
  return root;
}

export const LINKED_DELIVERY_RELATION_FIELDS: SchemaFilterField[] = [
  // 1. Deliveries & Message Activity (Linked)
  {
    key: 'delivery_code',
    label: 'Delivery Code (Sent / Received)',
    type: 'string',
    group: 'Deliveries & Message Activity (Linked)',
    getValue: (row) => row.delivery_code || row.received_delivery_codes || '',
  },
  {
    key: 'last_delivery_code',
    label: 'Last Delivery Code',
    type: 'string',
    group: 'Deliveries & Message Activity (Linked)',
    getValue: (row) => row.last_delivery_code || '',
  },
  {
    key: 'last_delivery_channel',
    label: 'Last Delivery Channel',
    type: 'enum',
    group: 'Deliveries & Message Activity (Linked)',
    getValue: (row) => row.last_delivery_channel || '',
  },
  {
    key: 'last_delivery_status',
    label: 'Last Delivery Status',
    type: 'enum',
    group: 'Deliveries & Message Activity (Linked)',
    getValue: (row) => row.last_delivery_status || '',
  },
  {
    key: 'last_delivery_at',
    label: 'Last Delivery Received Date',
    type: 'timestamp',
    group: 'Deliveries & Message Activity (Linked)',
    getValue: (row) => row.last_delivery_at || null,
  },
  {
    key: 'deliveries_received_7d_count',
    label: 'Deliveries Received in Last 7 Days',
    type: 'number',
    group: 'Deliveries & Message Activity (Linked)',
    getValue: (row) => row.deliveries_received_7d_count ?? 0,
  },
  {
    key: 'deliveries_received_30d_count',
    label: 'Deliveries Received in Last 30 Days',
    type: 'number',
    group: 'Deliveries & Message Activity (Linked)',
    getValue: (row) => row.deliveries_received_30d_count ?? 0,
  },
  {
    key: 'email_opened_7d',
    label: 'Email Opened in Last 7 Days',
    type: 'boolean',
    group: 'Deliveries & Message Activity (Linked)',
    getValue: (row) => row.email_opened_7d ?? false,
  },
  {
    key: 'email_clicked_7d',
    label: 'Email Clicked in Last 7 Days',
    type: 'boolean',
    group: 'Deliveries & Message Activity (Linked)',
    getValue: (row) => row.email_clicked_7d ?? false,
  },

  // 2. Customer Events (Linked)
  {
    key: 'last_event_name',
    label: 'Last Triggered Event Name',
    type: 'string',
    group: 'Customer Events (Linked)',
    getValue: (row) => row.last_event_name || '',
  },
  {
    key: 'last_event_at',
    label: 'Last Event Date',
    type: 'timestamp',
    group: 'Customer Events (Linked)',
    getValue: (row) => row.last_event_at || null,
  },
  {
    key: 'events_7d_count',
    label: 'Total Events in Last 7 Days',
    type: 'number',
    group: 'Customer Events (Linked)',
    getValue: (row) => row.events_7d_count ?? 0,
  },
  {
    key: 'event_names',
    label: 'Triggered Event Names List',
    type: 'string',
    group: 'Customer Events (Linked)',
    getValue: (row) => row.event_names || '',
  },

  // 3. Channels & Reachability (Linked)
  {
    key: 'is_email_reachable',
    label: 'Email Reachable (Valid Email)',
    type: 'boolean',
    group: 'Channels & Reachability (Linked)',
    getValue: (row) => row.is_email_reachable ?? false,
  },
  {
    key: 'is_sms_reachable',
    label: 'SMS Reachable (Valid Phone)',
    type: 'boolean',
    group: 'Channels & Reachability (Linked)',
    getValue: (row) => row.is_sms_reachable ?? false,
  },
  {
    key: 'is_push_subscribed',
    label: 'Web Push Subscribed',
    type: 'boolean',
    group: 'Channels & Reachability (Linked)',
    getValue: (row) => row.is_push_subscribed ?? false,
  },
];

/** Purchase and RFM metrics (sql/141). Computed on the server only: the browser fallback cannot evaluate them. */
const PURCHASE_GROUP = 'Purchases & RFM (server)';
export const PURCHASE_METRIC_FIELDS: SchemaFilterField[] = (
  [
    ['orders_count', 'Orders (all time)', 'number'],
    ['revenue_total', 'Revenue (all time)', 'number'],
    ['average_order_value', 'Average order value', 'number'],
    ['first_purchase_at', 'First purchase date', 'date'],
    ['last_purchase_at', 'Last purchase date', 'date'],
    ['days_since_last_purchase', 'Days since last purchase', 'number'],
    ['rfm_segment', 'RFM segment', 'enum'],
    ['lifecycle_stage', 'Lifecycle stage', 'enum'],
    ['rfm_recency_score', 'RFM recency score (1-5)', 'number'],
    ['rfm_frequency_score', 'RFM frequency score (1-5)', 'number'],
    ['rfm_monetary_score', 'RFM monetary score (1-5)', 'number'],
    ['last_seen_at', 'Last seen date', 'date'],
    ['active_days_30d', 'Active days (last 30)', 'number'],
    ['engagement_score', 'Engagement score (0-100)', 'number'],
  ] as const
).map(([key, label, type]) => ({ key, label, type, group: PURCHASE_GROUP, getValue: (row) => row[key] }));

const SERVER_ONLY_KEYS = new Set(PURCHASE_METRIC_FIELDS.map((f) => f.key));

/** True when any rule uses a field or an activity row (sql/143) only the server engine can evaluate. */
export function usesServerOnlyFields(root: FilterRoot | null | undefined): boolean {
  const walk = (n: unknown): boolean => {
    if (!n || typeof n !== 'object') return false;
    const o = n as { left?: { field?: string; kind?: string }; right?: { field?: string }; children?: unknown[] };
    if (o.left?.kind === 'rule') return true;
    if (o.left?.field && SERVER_ONLY_KEYS.has(o.left.field)) return true;
    if (o.right?.field && SERVER_ONLY_KEYS.has(o.right.field)) return true;
    return Array.isArray(o.children) && o.children.some(walk);
  };
  return walk(root);
}

export function buildAudienceFilterFields(
  schema: SchemaWithFields,
  rows: Record<string, unknown>[],
): SchemaFilterField[] {
  const tableConfig = schema.table_name ? SCHEMA_TABLE_CONFIG[schema.table_name] : undefined;
  const schemaFields = (schema.schema_fields ?? []) as {
    name: string;
    field_type: string;
    sort_order: number;
  }[];
  const available = listAvailableDataFields(
    schema.table_name ?? schema.slug,
    schemaFields,
    rows,
    tableConfig,
  );
  const baseFields = buildFilterFields(
    available.map((f) => f.key),
    schemaFields,
    tableConfig?.relationFields ?? [],
  ).map((f) => ({
    ...f,
    group: f.group || `${schema.name || 'Customer'} Attributes`,
  }));

  const isCustomerSchema =
    schema.slug === 'customer' ||
    schema.slug === 'customers' ||
    schema.table_name === 'customers';

  if (isCustomerSchema) {
    const existingKeys = new Set(baseFields.map((f) => f.key));
    const extraLinked = [...LINKED_DELIVERY_RELATION_FIELDS, ...PURCHASE_METRIC_FIELDS].filter(
      (f) => !existingKeys.has(f.key),
    );
    return [...baseFields, ...extraLinked];
  }

  return baseFields;
}

/* ------------------------------------------------------------------ *
 * Server audience engine (sql/140, D-054). Counts every profile on the
 * server; the browser evaluation below is only the fallback and the
 * source of the member rows shown on screen.
 * ------------------------------------------------------------------ */

export type AudienceChannel = 'email' | 'sms' | 'whatsapp' | 'web_push';

export type ServerAudiencePreview =
  | {
      ok: true;
      count: number;
      exact: boolean;
      margin: number;
      total_profiles: number;
      reachable: Partial<Record<AudienceChannel, number>>;
      sample: { id: string; first_name: string | null; last_name: string | null; email: string | null }[];
      ms: number;
    }
  | { ok: false; error: { code: string; message: string; node_id?: string | null } };

/** What the engine accepts: today's builder rules, or a saved audience. */
export type AudienceDefinition =
  | { filter: FilterRoot; schema_slug: string; quick_search?: string }
  | { audience_id: string };

/**
 * Ask the server engine for size, reachability and a few members. Returns null when the
 * engine is not available (sql/140 not run yet, or the call failed), so callers fall back.
 */
export async function previewAudienceOnServer(
  tenantId: string,
  environment: string,
  definition: AudienceDefinition,
  opts: { sampleSize?: number; includeReach?: boolean } = {},
): Promise<ServerAudiencePreview | null> {
  if (!tenantId) return null;
  try {
    const { data, error } = await supabase.rpc('audience_preview', {
      p_tenant_id: tenantId,
      p_environment: environment,
      p_definition: definition,
      p_sample_size: opts.sampleSize ?? 10,
      p_include_reach: opts.includeReach ?? true,
    });
    if (error || !data) return null;
    return data as ServerAudiencePreview;
  } catch {
    return null;
  }
}

/** "1,240" for exact counts, "≈ 12,400" for estimates. */
export function formatAudienceCount(count: number, exact = true): string {
  return `${exact ? '' : '≈ '}${count.toLocaleString()}`;
}

export async function evaluateAudienceMembers(opts: {
  tenantId: string;
  environment: string;
  schema: SchemaWithFields;
  filterRoot: FilterRoot;
  quickSearch?: string;
  limit?: number;
}): Promise<{
  members: Record<string, unknown>[];
  total: number;
  filterFields: SchemaFilterField[];
  /** The server engine's answer; `total` comes from it when it is ok. */
  server?: ServerAudiencePreview | null;
}> {
  const tableName = opts.schema.table_name;
  if (!tableName) {
    return { members: [], total: 0, filterFields: [] };
  }

  const serverPromise = previewAudienceOnServer(opts.tenantId, opts.environment, {
    filter: opts.filterRoot,
    schema_slug: opts.schema.slug,
    quick_search: opts.quickSearch ?? '',
  });

  // Activity rows (sql/143) only run on the server. Without its answer the browser can't
  // evaluate them (an EXCEPT on one would widen the audience), so nobody matches.
  if (JSON.stringify(opts.filterRoot ?? {}).includes('"kind":"rule"')) {
    const server = await serverPromise;
    if (!server?.ok) return { members: [], total: 0, filterFields: [], server };
  }

  const rows = await fetchSchemaRows(tableName, opts.tenantId, opts.environment, 5000);

  const isCustomerSchema =
    opts.schema.slug === 'customer' ||
    opts.schema.slug === 'customers' ||
    tableName === 'customers';

  if (isCustomerSchema && rows.length > 0) {
    const now = Date.now();
    const sevenDaysAgo = now - 7 * 24 * 60 * 60 * 1000;
    const thirtyDaysAgo = now - 30 * 24 * 60 * 60 * 1000;

    // In parallel, query events, engagement logs, push subscribers, and workflow delivery runs
    const [eventsRes, engLogsRes, pushRes, workflowRunsRes] = await Promise.all([
      supabase
        .from('events')
        // the column is event_type; aliased to the name the code below uses
        .select('customer_id, event_name:event_type, timestamp')
        .eq('tenant_id', opts.tenantId)
        .eq('environment', opts.environment)
        .order('timestamp', { ascending: false })
        .limit(10000),
      supabase
        .from('engagement_log')
        // the column is event; aliased to the name the code below uses
        .select('customer_id, channel, event_type:event, timestamp, metadata')
        .eq('tenant_id', opts.tenantId)
        .eq('environment', opts.environment)
        .order('timestamp', { ascending: false })
        .limit(10000),
      supabase
        .from('web_push_subscribers')
        .select('customer_id, permission_status, subscription_status')
        .eq('tenant_id', opts.tenantId)
        .eq('environment', opts.environment)
        .limit(5000),
      supabase
        .from('journey_workflow_runs')
        .select('node_results, started_at')
        .eq('tenant_id', opts.tenantId)
        .eq('environment', opts.environment)
        .order('started_at', { ascending: false })
        .limit(50),
    ]);

    // Map Events by customer
    const eventsByCust = new Map<
      string,
      { lastEvent?: string; lastAt?: string; count7d: number; names: Set<string> }
    >();
    for (const ev of eventsRes.data ?? []) {
      if (!ev.customer_id) continue;
      const ts = ev.timestamp ? new Date(ev.timestamp).getTime() : 0;
      let agg = eventsByCust.get(ev.customer_id);
      if (!agg) {
        agg = { lastEvent: ev.event_name, lastAt: ev.timestamp, count7d: 0, names: new Set() };
        eventsByCust.set(ev.customer_id, agg);
      }
      if (ev.event_name) agg.names.add(ev.event_name);
      if (ts >= sevenDaysAgo) agg.count7d += 1;
    }

    // Map Engagement & Delivery Logs by customer
    const delivsByCust = new Map<
      string,
      {
        codes: Set<string>;
        lastCode?: string;
        lastChannel?: string;
        lastStatus?: string;
        lastAt?: string;
        count7d: number;
        count30d: number;
        opened7d: boolean;
        clicked7d: boolean;
      }
    >();

    // 1. Ingest engagement_log entries
    for (const eng of engLogsRes.data ?? []) {
      if (!eng.customer_id) continue;
      const ts = eng.timestamp ? new Date(eng.timestamp).getTime() : 0;
      const meta = (eng.metadata as Record<string, unknown>) || {};
      const delivCode = String(meta.delivery_code || meta.code || '');

      let agg = delivsByCust.get(eng.customer_id);
      if (!agg) {
        agg = {
          codes: new Set(),
          lastCode: delivCode || undefined,
          lastChannel: eng.channel,
          lastStatus: eng.event_type,
          lastAt: eng.timestamp,
          count7d: 0,
          count30d: 0,
          opened7d: false,
          clicked7d: false,
        };
        delivsByCust.set(eng.customer_id, agg);
      }
      if (delivCode) agg.codes.add(delivCode);
      if (ts >= sevenDaysAgo) {
        agg.count7d += 1;
        if (eng.event_type === 'open' || eng.event_type === 'opened') agg.opened7d = true;
        if (eng.event_type === 'click' || eng.event_type === 'clicked') agg.clicked7d = true;
      }
      if (ts >= thirtyDaysAgo) agg.count30d += 1;
    }

    // 2. Ingest workflow run delivery results (e.g. delivery code XYZA, DELIV_001)
    for (const run of workflowRunsRes.data ?? []) {
      const nodeResults = (run.node_results as Record<string, any>) || {};
      const runTs = run.started_at ? new Date(run.started_at).getTime() : 0;
      for (const node of Object.values(nodeResults)) {
        const dRec = node?.delivery;
        const dCode = dRec?.name || dRec?.id || node?.label;
        const custIds = Array.isArray(node?.customerIds) ? node.customerIds : [];
        if (dCode && custIds.length > 0) {
          for (const cid of custIds) {
            let agg = delivsByCust.get(cid);
            if (!agg) {
              agg = {
                codes: new Set(),
                lastCode: dCode,
                lastChannel: dRec?.channel || 'email',
                lastStatus: 'delivered',
                lastAt: run.started_at,
                count7d: 0,
                count30d: 0,
                opened7d: false,
                clicked7d: false,
              };
              delivsByCust.set(cid, agg);
            }
            agg.codes.add(dCode);
            if (dRec?.stepType) agg.codes.add(dRec.stepType);
            if (runTs >= sevenDaysAgo) agg.count7d += 1;
            if (runTs >= thirtyDaysAgo) agg.count30d += 1;
          }
        }
      }
    }

    // Map Web Push Subscriptions
    const pushByCust = new Set<string>();
    for (const p of pushRes.data ?? []) {
      if (
        p.customer_id &&
        (p.permission_status === 'granted' || p.subscription_status === 'subscribed')
      ) {
        pushByCust.add(p.customer_id);
      }
    }

    // Enrich customer rows with joined linked data
    for (const row of rows) {
      const cid = String(row.id || '');
      const d = delivsByCust.get(cid);
      const e = eventsByCust.get(cid);

      const dCodesArray = d ? [...d.codes] : [];
      row.delivery_code = dCodesArray.join(', ');
      row.received_delivery_codes = dCodesArray.join(', ');
      row.last_delivery_code = d?.lastCode || '';
      row.last_delivery_channel = d?.lastChannel || '';
      row.last_delivery_status = d?.lastStatus || '';
      row.last_delivery_at = d?.lastAt || null;
      row.deliveries_received_7d_count = d?.count7d ?? 0;
      row.deliveries_received_30d_count = d?.count30d ?? 0;
      row.email_opened_7d = d?.opened7d ?? false;
      row.email_clicked_7d = d?.clicked7d ?? false;

      row.last_event_name = e?.lastEvent || '';
      row.last_event_at = e?.lastAt || null;
      row.events_7d_count = e?.count7d ?? 0;
      row.event_names = e ? [...e.names].join(', ') : '';

      row.is_email_reachable = Boolean(row.email && String(row.email).includes('@'));
      row.is_sms_reachable = Boolean(
        row.mobile && String(row.mobile).replace(/\D/g, '').length >= 7,
      );
      row.is_push_subscribed = pushByCust.has(cid);
    }
  }

  const filterFields = buildAudienceFilterFields(opts.schema, rows);
  let filtered = applyFilterRoot(rows, opts.filterRoot, filterFields);
  if (opts.quickSearch?.trim()) {
    filtered = applyQuickSearch(filtered, opts.quickSearch, filterFields);
  }
  const server = await serverPromise;
  // The server counts every profile; the browser only sees up to 5,000 rows.
  const total = server?.ok ? server.count : filtered.length;
  const limit = opts.limit ?? 500;
  // Purchase / RFM fields exist only on the server: show the server's sample members then.
  if (server?.ok && usesServerOnlyFields(opts.filterRoot)) {
    return { members: server.sample.slice(0, limit), total, filterFields, server };
  }
  return { members: filtered.slice(0, limit), total, filterFields, server };
}

export async function fetchAudiences(tenantId: string, environment: string): Promise<Audience[]> {
  const { data, error } = await supabase
    .from('audiences')
    .select('*')
    .eq('tenant_id', tenantId)
    .eq('environment', environment)
    .order('updated_at', { ascending: false });
  if (error) throw error;
  return (data ?? []).map(normalizeAudience);
}

export async function fetchAudience(id: string): Promise<Audience | null> {
  const { data, error } = await supabase.from('audiences').select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  return data ? normalizeAudience(data) : null;
}

function normalizeAudience(row: Record<string, unknown>): Audience {
  return {
    ...(row as unknown as Audience),
    filter_json: parseFilterRoot(row.filter_json),
    quick_search: (row.quick_search as string) ?? '',
    auto_refresh: Boolean(row.auto_refresh),
    refresh_cron: (row.refresh_cron as string) ?? null,
    last_refreshed_at: (row.last_refreshed_at as string) ?? null,
  };
}

export async function createAudience(input: {
  tenant_id: string;
  environment: string;
  name: string;
  slug?: string;
  description?: string;
  schema_slug: string;
  filter_json: FilterRoot;
  quick_search?: string;
  creation_mode: Audience['creation_mode'];
  ai_prompt?: string;
  member_count?: number;
}) {
  const slug = input.slug ?? slugifyAudienceName(input.name);
  const { data, error } = await supabase
    .from('audiences')
    .insert({
      ...input,
      slug,
      filter_json: input.filter_json,
      member_count: input.member_count ?? 0,
    })
    .select()
    .single();
  if (error) throw error;
  const audience = normalizeAudience(data);
  void logAudit({
    tenantId: input.tenant_id,
    environment: input.environment,
    action: 'create',
    resourceType: 'audience',
    resourceId: audience.id,
    resourceName: audience.name,
    summary: `Created cohort on ${input.schema_slug} schema`,
  });
  return audience;
}

export async function updateAudience(
  id: string,
  patch: Partial<{
    name: string;
    description: string;
    schema_slug: string;
    filter_json: FilterRoot;
    quick_search: string;
    member_count: number;
    status: string;
    auto_refresh: boolean;
    refresh_cron: string | null;
    last_refreshed_at: string;
    refresh_error: null;
  }>,
) {
  const prev = await fetchAudience(id);
  const { data, error } = await supabase
    .from('audiences')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  const updated = normalizeAudience(data);
  const auditKeys = Object.keys(patch).filter(
    (k) => !['member_count', 'last_refreshed_at', 'refresh_error'].includes(k),
  );
  if (prev && auditKeys.length) {
    void logAudit({
      tenantId: updated.tenant_id,
      environment: updated.environment,
      action: 'update',
      resourceType: 'audience',
      resourceId: updated.id,
      resourceName: updated.name,
      summary: `Updated ${auditKeys.join(', ')}`,
      changes: diffChanges(
        prev as unknown as Record<string, unknown>,
        patch as Record<string, unknown>,
        auditKeys,
      ),
    });
  }
  return updated;
}

export async function deleteAudience(id: string) {
  const prev = await fetchAudience(id);
  const { error } = await supabase.from('audiences').delete().eq('id', id);
  if (error) throw error;
  if (prev) {
    void logAudit({
      tenantId: prev.tenant_id,
      environment: prev.environment,
      action: 'delete',
      resourceType: 'audience',
      resourceId: id,
      resourceName: prev.name,
    });
  }
}

export type ServerAudienceRefresh =
  | { ok: true; count: number; previous: number; added: number; removed: number; ms: number }
  | { ok: false; error: { code: string; message: string } };

/** Server-side recount + member list (sql/142). Null when the RPC is unavailable or refused. */
export async function refreshAudienceOnServer(
  audienceId: string,
  triggeredBy: 'manual' | 'auto' = 'manual',
): Promise<ServerAudienceRefresh | null> {
  try {
    const { data, error } = await supabase.rpc('audience_refresh', {
      p_audience_id: audienceId,
      p_triggered_by: triggeredBy,
    });
    if (error || !data) return null;
    return data as ServerAudienceRefresh;
  } catch {
    return null;
  }
}

/**
 * Every member id of a saved customer audience, from the server: refreshed first, then read
 * from its kept member list (cohort_members, sql/142) in pages of 1,000. Null when the server
 * can't do it (sql/142 not installed, or a schema the engine can't run).
 */
export async function fetchServerAudienceMemberIds(
  audienceId: string,
  maxIds = 100_000,
): Promise<{ ids: string[]; total: number } | null> {
  const refreshed = await refreshAudienceOnServer(audienceId, 'manual');
  if (!refreshed?.ok) return null;
  const ids: string[] = [];
  for (let from = 0; ids.length < Math.min(refreshed.count, maxIds); from += 1000) {
    const { data, error } = await supabase
      .from('cohort_members')
      .select('customer_id')
      .eq('cohort_id', audienceId)
      .order('customer_id', { ascending: true })
      .range(from, from + 999);
    if (error) return null;
    const page = (data ?? []).map((r) => String((r as { customer_id: string }).customer_id));
    ids.push(...page);
    if (page.length < 1000) break;
  }
  return { ids: ids.slice(0, maxIds), total: refreshed.count };
}

/** Choices for the builder's activity rows: recent event names and the other customer audiences. */
export async function fetchAudienceActivityOptions(
  tenantId: string,
  environment: string,
  excludeAudienceId?: string,
): Promise<{ events: string[]; audiences: { id: string; name: string }[] }> {
  const [{ data: ev }, audiences] = await Promise.all([
    supabase
      .from('events')
      .select('event_type')
      .eq('tenant_id', tenantId)
      .eq('environment', environment)
      .order('timestamp', { ascending: false })
      .limit(2000),
    fetchAudiences(tenantId, environment).catch(() => [] as Audience[]),
  ]);
  const events = [...new Set((ev ?? []).map((r) => String((r as { event_type: string }).event_type ?? '')).filter(Boolean))].sort();
  return {
    events,
    audiences: audiences
      .filter((a) => a.id !== excludeAudienceId && isServerRefreshed(a))
      .map((a) => ({ id: a.id, name: a.name }))
      .sort((x, y) => x.name.localeCompare(y.name)),
  };
}

/** Audiences the server refreshes on its own schedule (customer profiles). */
export function isServerRefreshed(audience: Pick<Audience, 'schema_slug'>): boolean {
  return ['customer', 'customers'].includes(audience.schema_slug || 'customer');
}

export async function refreshAudience(
  audience: Audience,
  tenantId: string,
  environment: string,
  triggeredBy: 'manual' | 'scheduled' | 'auto' = 'manual',
): Promise<number> {
  const previous = audience.member_count;

  // The server recounts every profile, keeps the member list in step and writes the refresh
  // log (sql/142). The browser evaluation below is only for schemas the server can't run yet
  // (e.g. non-customer schemas), or before sql/142 is installed.
  const server = isServerRefreshed(audience)
    ? await refreshAudienceOnServer(audience.id, triggeredBy === 'scheduled' ? 'auto' : triggeredBy)
    : null;
  if (server?.ok) {
    void logAudit({
      tenantId,
      environment,
      action: 'refresh',
      resourceType: 'audience',
      resourceId: audience.id,
      resourceName: audience.name,
      summary: `${server.count.toLocaleString()} members (${triggeredBy})`,
      metadata: {
        triggered_by: triggeredBy,
        previous_count: previous,
        member_count: server.count,
        added: server.added,
        removed: server.removed,
      },
    });
    return server.count;
  }

  const schemas = await fetchSchemasWithFields(tenantId, environment);
  const schema = schemas.find((s) => s.slug === audience.schema_slug);
  if (!schema) return audience.member_count;
  // Push devices are counted on the server too (sql/176); the browser count is the fallback.
  const push = isPushSchema(audience.schema_slug) ? (await fetchPushAudiences(tenantId, environment, audience.id).catch(() => null))?.[0] : null;
  if (push?.error) throw new Error(push.error);
  const total = push?.devices ?? (
    await evaluateAudienceMembers({
      tenantId,
      environment,
      schema,
      filterRoot: audience.filter_json,
      quickSearch: audience.quick_search ?? '',
    })
  ).total;

  const now = new Date().toISOString();
  await updateAudience(audience.id, {
    member_count: total,
    last_refreshed_at: now,
    ...(push && !push.error ? { refresh_error: null } : {}),
  });

  try {
    await supabase.from('audience_refresh_logs').insert({
      audience_id: audience.id,
      member_count: total,
      previous_count: previous,
      status: 'completed',
      triggered_by: triggeredBy,
      message:
        total === previous ? 'No change' : `${total - previous >= 0 ? '+' : ''}${total - previous} members`,
    });
  } catch {
    // log table may not exist yet
  }

  void logAudit({
    tenantId,
    environment,
    action: 'refresh',
    resourceType: 'audience',
    resourceId: audience.id,
    resourceName: audience.name,
    summary: `${total.toLocaleString()} members (${triggeredBy})`,
    metadata: { triggered_by: triggeredBy, previous_count: previous, member_count: total },
  });

  return total;
}

/** @deprecated use refreshAudience */
export async function refreshAudienceCount(
  audience: Audience,
  tenantId: string,
  environment: string,
): Promise<number> {
  return refreshAudience(audience, tenantId, environment, 'manual');
}

export async function fetchAudienceRefreshLogs(
  audienceId: string,
  limit = 10,
): Promise<AudienceRefreshLog[]> {
  const { data, error } = await supabase
    .from('audience_refresh_logs')
    .select('*')
    .eq('audience_id', audienceId)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) return [];
  return (data ?? []) as AudienceRefreshLog[];
}



/** Daily member counts per audience for the last `days` days (sql/145); empty when unavailable. */
export async function fetchAudienceSizeTrends(
  tenantId: string,
  environment: string,
  days = 30,
): Promise<Record<string, number[]>> {
  const { data, error } = await supabase.rpc('audience_size_trend', {
    p_tenant_id: tenantId,
    p_environment: environment,
    p_days: days,
  });
  if (error || !Array.isArray(data)) return {};
  const out: Record<string, number[]> = {};
  for (const r of data as { audience_id: string; day: string; member_count: number }[]) {
    (out[r.audience_id] ??= []).push(Number(r.member_count) || 0);
  }
  return out;
}

/**
 * Members of a saved audience as the server keeps them (sql/142 refresh, sql/146 lists): the same people the
 * count, journeys and campaigns use. Customer audiences → profile columns; lists kept without matching → their
 * values. Returns null when the server has no member list for it (non-customer schemas, never refreshed).
 */
export async function fetchSavedAudienceMembers(
  audience: Audience,
  limit = 100,
): Promise<{ members: Record<string, unknown>[]; total: number } | null> {
  const isCustomer = ['customer', 'customers'].includes(audience.schema_slug);
  if (!isCustomer) return null;
  if (audience.creation_mode === 'list') {
    // Lists: members in import order with the sheet columns kept for them (sql/146 attrs).
    const { data: lst } = await supabase
      .from('audience_lists')
      .select('match, id_kind, attr_columns')
      .eq('audience_id', audience.id)
      .maybeSingle();
    if (lst) {
      const cols = ((lst.attr_columns as string[] | null) ?? []).slice(0, 20);
      let q = supabase
        .from('audience_list_members')
        .select('identifier, attrs, customer_id, created_at')
        .eq('audience_id', audience.id)
        .order('created_at')
        .limit(limit);
      if (lst.match) q = q.not('customer_id', 'is', null);
      const { data, error } = await q;
      if (error) return { members: [], total: audience.member_count };
      const rows = (data ?? []) as { identifier: string; attrs: Record<string, string> | null; customer_id: string | null; created_at: string }[];
      const attrCells = (r: (typeof rows)[number]) =>
        Object.fromEntries(cols.map((c) => [c, r.attrs?.[c] ?? '—']));
      if (!lst.match) {
        const kind = String(lst.id_kind).replace('_', ' ');
        return {
          members: rows.map((r, i) => ({ id: `${i}`, [kind]: r.identifier, ...attrCells(r), added: new Date(r.created_at).toLocaleDateString() })),
          total: audience.member_count,
        };
      }
      const ids = [...new Set(rows.map((r) => r.customer_id!).filter(Boolean))];
      const { data: custs } = ids.length
        ? await supabase.from('customers').select('id, first_name, last_name, email, mobile').in('id', ids)
        : { data: [] as { id: string; first_name: string | null; last_name: string | null; email: string | null; mobile: string | null }[] };
      const byId = new Map((custs ?? []).map((c) => [c.id, c]));
      const seen = new Set<string>();
      const members = rows
        .filter((r) => r.customer_id && !seen.has(r.customer_id) && seen.add(r.customer_id))
        .map((r) => {
          const c = byId.get(r.customer_id!);
          return {
            id: r.customer_id,
            name: [c?.first_name, c?.last_name].filter(Boolean).join(' ') || '—',
            email: c?.email ?? '—',
            mobile: c?.mobile ?? '—',
            ...attrCells(r),
          };
        });
      return { members, total: audience.member_count };
    }
  } else if (!audience.members_refreshed_at || (audience.last_refreshed_at ?? '') > audience.members_refreshed_at) {
    // The server's member list is missing or older than the count (a browser refresh happened since).
    return null;
  }
  const { data: ids, error } = await supabase
    .from('cohort_members')
    .select('customer_id')
    .eq('cohort_id', audience.id)
    .limit(limit);
  if (error) return null;
  const list = (ids ?? []).map((r) => r.customer_id as string);
  if (!list.length) return { members: [], total: audience.member_count };
  const { data: rows } = await supabase
    .from('customers')
    .select('id, first_name, last_name, email, mobile, city, country, updated_at')
    .in('id', list);
  const members = (rows ?? []).map((c) => ({
    id: c.id,
    name: [c.first_name, c.last_name].filter(Boolean).join(' ') || '—',
    email: c.email ?? '—',
    mobile: c.mobile ?? '—',
    city: c.city ?? '—',
    country: c.country ?? '—',
    updated: c.updated_at ? new Date(c.updated_at).toLocaleDateString() : '—',
  }));
  return { members, total: audience.member_count };
}

export type AudienceGrowth = {
  points: { day: string; count: number }[];
  joined: number;
  left: number;
  refreshes: number;
};

/** One audience's daily sizes (sql/145, up to 90 days) and who joined / left in the last `days` days. */
export async function fetchAudienceGrowth(
  tenantId: string,
  environment: string,
  audienceId: string,
  days = 30,
): Promise<AudienceGrowth> {
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const [trend, logs] = await Promise.all([
    supabase.rpc('audience_size_trend', { p_tenant_id: tenantId, p_environment: environment, p_days: days }),
    supabase
      .from('audience_refresh_logs')
      .select('added, removed, status')
      .eq('audience_id', audienceId)
      .gte('created_at', since)
      .limit(5000),
  ]);
  const points = ((trend.data ?? []) as { audience_id: string; day: string; member_count: number }[])
    .filter((r) => r.audience_id === audienceId)
    .map((r) => ({ day: r.day, count: Number(r.member_count) || 0 }))
    .sort((a, b) => a.day.localeCompare(b.day));
  const ok = ((logs.data ?? []) as { added: number | null; removed: number | null; status: string }[]).filter((l) => l.status === 'completed');
  return {
    points,
    joined: ok.reduce((n, l) => n + (l.added ?? 0), 0),
    left: ok.reduce((n, l) => n + (l.removed ?? 0), 0),
    refreshes: ok.length,
  };
}

