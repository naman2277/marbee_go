// Members table of a saved customer audience: configurable columns, filters, sort and paging, all run in the
// database through row-level security (customers joined to the server's member list, sql/142 / sql/146).
// Pure helpers first (tested in tests/audience-members.test.ts), then the query.

export type MemberFieldType = 'text' | 'bool' | 'date';
export type MemberField = { key: string; label: string; type: MemberFieldType };

export const MEMBER_FIELDS: MemberField[] = [
  { key: 'first_name', label: 'First name', type: 'text' },
  { key: 'last_name', label: 'Last name', type: 'text' },
  { key: 'email', label: 'Email', type: 'text' },
  { key: 'mobile', label: 'Mobile', type: 'text' },
  { key: 'city', label: 'City', type: 'text' },
  { key: 'state', label: 'State', type: 'text' },
  { key: 'country', label: 'Country', type: 'text' },
  { key: 'pincode', label: 'Pincode', type: 'text' },
  { key: 'gender', label: 'Gender', type: 'text' },
  { key: 'dob', label: 'Date of birth', type: 'date' },
  { key: 'status', label: 'Status', type: 'text' },
  { key: 'consent_email', label: 'Email consent', type: 'bool' },
  { key: 'consent_sms', label: 'SMS consent', type: 'bool' },
  { key: 'consent_whatsapp', label: 'WhatsApp consent', type: 'bool' },
  { key: 'consent_web_push', label: 'Push consent', type: 'bool' },
  { key: 'created_at', label: 'Created', type: 'date' },
  { key: 'updated_at', label: 'Updated', type: 'date' },
];

export const DEFAULT_MEMBER_COLUMNS = ['name', 'email', 'mobile', 'city', 'country', 'updated_at'];

export type MemberFilterOp = 'contains' | 'equals' | 'is_empty' | 'not_empty' | 'is_true' | 'is_false' | 'after' | 'before';
export type MemberFilter = { field: string; op: MemberFilterOp; value?: string };
export type MemberSort = { field: string; dir: 'asc' | 'desc' };

export function opsFor(type: MemberFieldType): { key: MemberFilterOp; label: string; needsValue: boolean }[] {
  if (type === 'bool') return [{ key: 'is_true', label: 'is yes', needsValue: false }, { key: 'is_false', label: 'is no', needsValue: false }];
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

/** Keep only known fields and valid operators (column prefs and filters come from localStorage / the UI). */
export function cleanFilters(filters: MemberFilter[]): MemberFilter[] {
  return filters.filter((f) => {
    const field = MEMBER_FIELDS.find((x) => x.key === f.field);
    if (!field) return false;
    const op = opsFor(field.type).find((o) => o.key === f.op);
    if (!op) return false;
    if (!op.needsValue) return true;
    const v = String(f.value ?? '').trim();
    return field.type === 'date' ? /^\d{4}-\d{2}-\d{2}$/.test(v) : v.length > 0 && v.length <= 200;
  });
}

export function cleanColumns(cols: unknown, kept: string[] = []): string[] {
  const ok = new Set(['name', ...FIELD_KEYS, ...kept.map((k) => `sheet:${k}`)]);
  const list = Array.isArray(cols) ? cols.filter((c): c is string => typeof c === 'string' && ok.has(c)) : [];
  return list.length ? [...new Set(list)] : DEFAULT_MEMBER_COLUMNS;
}

export function columnLabel(col: string): string {
  if (col === 'name') return 'Name';
  if (col.startsWith('sheet:')) return col.slice(6);
  return MEMBER_FIELDS.find((f) => f.key === col)?.label ?? col;
}

export function formatCell(col: string, v: unknown): string {
  if (v === null || v === undefined || v === '') return '—';
  const type = MEMBER_FIELDS.find((f) => f.key === col)?.type;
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

export type MemberRow = Record<string, unknown> & { id: string; sheet?: Record<string, string> | null };

export async function fetchAudienceMemberPage(opts: {
  audienceId: string;
  isList: boolean;
  search: string;
  filters: MemberFilter[];
  sort: MemberSort;
  page: number;
  pageSize: number;
}): Promise<{ rows: MemberRow[]; total: number }> {
  const { supabase } = await import('./supabase');
  const cols = ['id', ...MEMBER_FIELDS.map((f) => f.key)].join(', ');
  const embed = opts.isList ? ', audience_list_members(attrs, audience_id)' : '';
  // Members = the server's member list (inner join); RLS keeps it to the caller's workspace.
  let q = supabase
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
    const { cohort_members: _cm, audience_list_members: _lm, ...rest } = r;
    return { ...rest, id: String(r.id), sheet: lm?.[0]?.attrs ?? null } as MemberRow;
  });
  return { rows, total: count ?? rows.length };
}
