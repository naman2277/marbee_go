// Members table of a saved customer audience: configurable columns, filters, sort and paging, all run in the
// database through row-level security (customers joined to the server's member list, sql/142 / sql/146).
// Pure helpers first (tested in tests/audience-members.test.ts), then the query.

export type MemberFieldType = 'text' | 'bool' | 'date' | 'number';
export type MemberField = { key: string; label: string; type: MemberFieldType; group: string };

/** Customer profile fields: shown, filtered and sorted in the database. */
export const MEMBER_FIELDS: MemberField[] = [
  { key: 'title', label: 'Title', type: 'text', group: 'Profile' },
  { key: 'first_name', label: 'First name', type: 'text', group: 'Profile' },
  { key: 'middle_name', label: 'Middle name', type: 'text', group: 'Profile' },
  { key: 'last_name', label: 'Last name', type: 'text', group: 'Profile' },
  { key: 'email', label: 'Email', type: 'text', group: 'Profile' },
  { key: 'mobile', label: 'Mobile', type: 'text', group: 'Profile' },
  { key: 'mobile_country_code', label: 'Country code', type: 'text', group: 'Profile' },
  { key: 'gender', label: 'Gender', type: 'text', group: 'Profile' },
  { key: 'dob', label: 'Date of birth', type: 'date', group: 'Profile' },
  { key: 'status', label: 'Status', type: 'text', group: 'Profile' },
  { key: 'created_at', label: 'Created', type: 'date', group: 'Profile' },
  { key: 'updated_at', label: 'Updated', type: 'date', group: 'Profile' },
  { key: 'city', label: 'City', type: 'text', group: 'Location' },
  { key: 'state', label: 'State', type: 'text', group: 'Location' },
  { key: 'country', label: 'Country', type: 'text', group: 'Location' },
  { key: 'pincode', label: 'Pincode', type: 'text', group: 'Location' },
  { key: 'global_consent', label: 'Global consent', type: 'bool', group: 'Consent' },
  { key: 'consent_email', label: 'Email consent', type: 'bool', group: 'Consent' },
  { key: 'consent_sms', label: 'SMS consent', type: 'bool', group: 'Consent' },
  { key: 'consent_whatsapp', label: 'WhatsApp consent', type: 'bool', group: 'Consent' },
  { key: 'consent_web_push', label: 'Push consent', type: 'bool', group: 'Consent' },
  { key: 'loyalty_member', label: 'Loyalty member', type: 'bool', group: 'Loyalty' },
  { key: 'loyalty_program_name', label: 'Loyalty program', type: 'text', group: 'Loyalty' },
  { key: 'loyalty_tier_name', label: 'Loyalty tier', type: 'text', group: 'Loyalty' },
  { key: 'loyalty_status', label: 'Loyalty status', type: 'text', group: 'Loyalty' },
  { key: 'loyalty_points_balance', label: 'Points balance', type: 'number', group: 'Loyalty' },
  { key: 'loyalty_lifetime_points', label: 'Lifetime points', type: 'number', group: 'Loyalty' },
  { key: 'loyalty_enrolled_at', label: 'Enrolled', type: 'date', group: 'Loyalty' },
];

/** Linked data (customer_metrics, sql/141): shown as columns (key prefix "m:"); not filtered or sorted here. */
export const LINKED_FIELDS: MemberField[] = [
  { key: 'orders', label: 'Orders', type: 'number', group: 'Purchases & activity' },
  { key: 'revenue', label: 'Revenue', type: 'number', group: 'Purchases & activity' },
  { key: 'aov', label: 'Avg. order value', type: 'number', group: 'Purchases & activity' },
  { key: 'first_purchase_at', label: 'First purchase', type: 'date', group: 'Purchases & activity' },
  { key: 'last_purchase_at', label: 'Last purchase', type: 'date', group: 'Purchases & activity' },
  { key: 'rfm_segment', label: 'RFM segment', type: 'text', group: 'Purchases & activity' },
  { key: 'lifecycle_stage', label: 'Lifecycle stage', type: 'text', group: 'Purchases & activity' },
  { key: 'last_seen_at', label: 'Last seen', type: 'date', group: 'Purchases & activity' },
  { key: 'active_days_30d', label: 'Active days (30d)', type: 'number', group: 'Purchases & activity' },
  { key: 'engagement_score', label: 'Engagement score', type: 'number', group: 'Purchases & activity' },
];

export const DEFAULT_MEMBER_COLUMNS = ['name', 'email', 'mobile', 'city', 'country', 'updated_at'];

const PUSH = 'Web Push subscriber';
/** Members of a Web Push Subscriber audience are devices: their own columns, then the known customer's (sql/177). */
export const PUSH_MEMBER_FIELDS: MemberField[] = [
  { key: 'push.browser', label: 'Browser', type: 'text', group: PUSH },
  { key: 'push.os', label: 'Operating system', type: 'text', group: PUSH },
  { key: 'push.device', label: 'Device type', type: 'text', group: PUSH },
  { key: 'push.site', label: 'Website', type: 'text', group: PUSH },
  { key: 'push.can_receive', label: 'Can receive', type: 'bool', group: PUSH },
  { key: 'push.known', label: 'Known customer', type: 'bool', group: PUSH },
  { key: 'push.subscription_status', label: 'Subscription status', type: 'text', group: PUSH },
  { key: 'push.permission_status', label: 'Browser permission', type: 'text', group: PUSH },
  { key: 'push.created_at', label: 'Subscribed on', type: 'date', group: PUSH },
  { key: 'push.last_seen', label: 'Last active', type: 'date', group: PUSH },
  { key: 'push.token_invalidated_at', label: 'Stopped working on', type: 'date', group: PUSH },
  { key: 'push.ecid', label: 'Browser ID', type: 'text', group: PUSH },
  { key: 'push.token_end', label: 'Push token (end)', type: 'text', group: PUSH },
  ...MEMBER_FIELDS.map((f) => ({ ...f, group: f.group === 'Profile' ? 'Customer profile' : f.group })),
];
export const DEFAULT_PUSH_COLUMNS = ['name', 'push.browser', 'push.os', 'push.device', 'push.can_receive', 'push.created_at', 'push.last_seen'];

export type MemberFilterOp = 'contains' | 'equals' | 'is_empty' | 'not_empty' | 'is_true' | 'is_false' | 'after' | 'before' | 'gte' | 'lte';
export type MemberFilter = { field: string; op: MemberFilterOp; value?: string };
export type MemberSort = { field: string; dir: 'asc' | 'desc' };

export function opsFor(type: MemberFieldType): { key: MemberFilterOp; label: string; needsValue: boolean }[] {
  if (type === 'bool') return [{ key: 'is_true', label: 'is yes', needsValue: false }, { key: 'is_false', label: 'is no', needsValue: false }];
  if (type === 'number')
    return [
      { key: 'gte', label: 'at least', needsValue: true },
      { key: 'lte', label: 'at most', needsValue: true },
      { key: 'is_empty', label: 'is empty', needsValue: false },
      { key: 'not_empty', label: 'is not empty', needsValue: false },
    ];
  if (type === 'date')
    return [
      { key: 'after', label: 'on or after', needsValue: true },
      { key: 'before', label: 'on or before', needsValue: true },
      { key: 'is_empty', label: 'is empty', needsValue: false },
      { key: 'not_empty', label: 'is not empty', needsValue: false },
    ];
  return [
    { key: 'contains', label: 'contains', needsValue: true },
    { key: 'equals', label: 'is', needsValue: true },
    { key: 'is_empty', label: 'is empty', needsValue: false },
    { key: 'not_empty', label: 'is not empty', needsValue: false },
  ];
}

/** Text safe inside a PostgREST ilike / or() value: drops the characters that would change the filter. */
export function safeSearch(q: string): string {
  return q.replace(/[,()*%\\:"']/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
}

const FIELD_KEYS = new Set(MEMBER_FIELDS.map((f) => f.key));
// Same labels and types as MEMBER_FIELDS, plus the push.* ones.
const ANY_FIELD = PUSH_MEMBER_FIELDS;

/** Keep only known fields and valid operators (column prefs and filters come from localStorage / the UI). */
export function cleanFilters(filters: MemberFilter[], fields = MEMBER_FIELDS): MemberFilter[] {
  return filters.filter((f) => {
    const field = fields.find((x) => x.key === f.field);
    if (!field) return false;
    const op = opsFor(field.type).find((o) => o.key === f.op);
    if (!op) return false;
    if (!op.needsValue) return true;
    const v = String(f.value ?? '').trim();
    if (field.type === 'number') return /^-?\d+(\.\d+)?$/.test(v) && v.length <= 15;
    return field.type === 'date' ? /^\d{4}-\d{2}-\d{2}$/.test(v) : v.length > 0 && v.length <= 200;
  });
}

export function cleanColumns(cols: unknown, kept: string[] = [], fields = MEMBER_FIELDS, defaults = DEFAULT_MEMBER_COLUMNS): string[] {
  const ok = new Set(['name', ...fields.map((f) => f.key), ...LINKED_FIELDS.map((f) => `m:${f.key}`), ...kept.map((k) => `sheet:${k}`)]);
  const list = Array.isArray(cols) ? cols.filter((c): c is string => typeof c === 'string' && ok.has(c)) : [];
  return list.length ? [...new Set(list)] : defaults;
}

export function columnLabel(col: string): string {
  if (col === 'name') return 'Name';
  if (col.startsWith('sheet:')) return col.slice(6);
  if (col.startsWith('m:')) return LINKED_FIELDS.find((f) => `m:${f.key}` === col)?.label ?? col.slice(2);
  return ANY_FIELD.find((f) => f.key === col)?.label ?? col;
}

export function formatCell(col: string, v: unknown): string {
  if (v === null || v === undefined || v === '') return '—';
  const type = (col.startsWith('m:') ? LINKED_FIELDS.find((f) => `m:${f.key}` === col) : ANY_FIELD.find((f) => f.key === col))?.type;
  if (type === 'number') return Number(v).toLocaleString(undefined, { maximumFractionDigits: 2 });
  if (type === 'bool') return v ? 'Yes' : 'No';
  if (type === 'date') {
    const d = new Date(String(v));
    return Number.isNaN(d.getTime()) ? String(v) : d.toLocaleDateString();
  }
  return String(v);
}

// ---------------------------------------------------------------------------
// Query
// ---------------------------------------------------------------------------

export type MemberRow = Record<string, unknown> & { id: string; customer_id?: string | null; sheet?: Record<string, string> | null; metrics?: Record<string, unknown> | null };

/** One page of the devices in a Web Push Subscriber audience (sql/177). */
export async function fetchPushMemberPage(opts: {
  tenantId: string;
  environment: string;
  audienceId: string;
  search: string;
  filters: MemberFilter[];
  sort: MemberSort;
  page: number;
  pageSize: number;
}): Promise<{ rows: MemberRow[]; total: number }> {
  const { supabase } = await import('./supabase');
  const { data, error } = await supabase.rpc('push_audience_members', {
    p_tenant_id: opts.tenantId,
    p_environment: opts.environment,
    p_audience_id: opts.audienceId,
    p_search: opts.search,
    p_filters: cleanFilters(opts.filters, PUSH_MEMBER_FIELDS),
    p_sort: opts.sort.field,
    p_dir: opts.sort.dir,
    p_limit: opts.pageSize,
    p_offset: Math.max(0, opts.page) * opts.pageSize,
  });
  if (error?.code === 'PGRST202' || error?.code === '42883') throw new Error('Run SQL 177 first (supabase/sql/177_push_audience_members.sql)');
  if (error) throw new Error(error.message.replace(/^AUD_\w+: /, ''));
  return data as { rows: MemberRow[]; total: number };
}

/** Browser-evaluated members sent to the table at most (keeps the request URL small). */
export const MAX_BROWSER_MEMBERS = 200;

export async function fetchAudienceMemberPage(opts: {
  audienceId: string;
  isList: boolean;
  search: string;
  filters: MemberFilter[];
  sort: MemberSort;
  page: number;
  pageSize: number;
  /** Members worked out in the browser (audiences the server can't run yet); otherwise the server's list. */
  memberIds?: string[];
}): Promise<{ rows: MemberRow[]; total: number }> {
  const { supabase } = await import('./supabase');
  const cols = ['id', ...MEMBER_FIELDS.map((f) => f.key)].join(', ');
  const embed =
    `, customer_metrics(${LINKED_FIELDS.map((f) => f.key).join(', ')})` +
    (opts.isList ? ', audience_list_members(attrs, audience_id)' : '');
  // Members = the server's member list (inner join), or the browser-evaluated ids; RLS keeps both to the
  // caller's workspace.
  const ids = opts.memberIds?.filter((v) => /^[0-9a-f-]{36}$/i.test(v)).slice(0, MAX_BROWSER_MEMBERS);
  if (opts.memberIds && !ids?.length) return { rows: [], total: 0 };
  let q = ids
    ? supabase.from('customers').select(`${cols}${embed}`, { count: 'exact' }).in('id', ids)
    : supabase
        .from('customers')
        .select(`${cols}, cohort_members!inner(cohort_id)${embed}`, { count: 'exact' })
        .eq('cohort_members.cohort_id', opts.audienceId);
  if (opts.isList) q = q.eq('audience_list_members.audience_id', opts.audienceId);

  const s = safeSearch(opts.search);
  if (s) q = q.or(['first_name', 'last_name', 'email', 'mobile', 'city'].map((c) => `${c}.ilike.*${s}*`).join(','));

  for (const f of cleanFilters(opts.filters)) {
    const v = String(f.value ?? '').trim();
    switch (f.op) {
      case 'contains': q = q.ilike(f.field, `%${v.replace(/[%_\\]/g, (m) => `\\${m}`)}%`); break;
      case 'equals': q = q.ilike(f.field, v.replace(/[%_\\]/g, (m) => `\\${m}`)); break;
      case 'is_empty': q = q.is(f.field, null); break;
      case 'not_empty': q = q.not(f.field, 'is', null); break;
      case 'is_true': q = q.eq(f.field, true); break;
      case 'is_false': q = q.eq(f.field, false); break;
      case 'after': q = q.gte(f.field, v); break;
      case 'gte': q = q.gte(f.field, Number(v)); break;
      case 'lte': q = q.lte(f.field, Number(v)); break;
      case 'before': q = q.lte(f.field, `${v}T23:59:59.999Z`); break;
    }
  }

  const sortField = opts.sort.field === 'name' ? 'first_name' : FIELD_KEYS.has(opts.sort.field) ? opts.sort.field : 'updated_at';
  q = q.order(sortField, { ascending: opts.sort.dir === 'asc', nullsFirst: false }).order('id');
  const from = Math.max(0, opts.page) * opts.pageSize;
  const { data, count, error } = await q.range(from, from + opts.pageSize - 1);
  if (error) throw new Error(error.message);
  const rows = ((data ?? []) as unknown as Record<string, unknown>[]).map((r) => {
    const lm = r.audience_list_members as { attrs: Record<string, string> | null }[] | undefined;
    const cm = r.customer_metrics as Record<string, unknown>[] | Record<string, unknown> | null | undefined;
    const { cohort_members: _cm, audience_list_members: _lm, customer_metrics: _m, ...rest } = r;
    return { ...rest, id: String(r.id), sheet: lm?.[0]?.attrs ?? null, metrics: (Array.isArray(cm) ? cm[0] : cm) ?? null } as MemberRow;
  });
  return { rows, total: count ?? rows.length };
}
