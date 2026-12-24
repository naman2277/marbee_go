// Build an audience from a list (CSV / Excel), D-054 addendum / sql/146.
// The file is read in the browser; only the chosen column's values are sent to the server, in batches.
// Pure helpers first (tested in tests/audience-list.test.ts), then the RPC calls.

export type ListIdKind = 'email' | 'mobile' | 'customer_id' | 'push_token' | 'device_id' | 'other';

export const MATCH_KINDS: { key: ListIdKind; label: string }[] = [
  { key: 'email', label: 'Email' },
  { key: 'mobile', label: 'Mobile number' },
  { key: 'customer_id', label: 'Customer ID' },
];

export const KEEP_KINDS: { key: ListIdKind; label: string }[] = [
  { key: 'email', label: 'Email' },
  { key: 'mobile', label: 'Mobile number' },
  { key: 'push_token', label: 'Push token' },
  { key: 'device_id', label: 'Device ID' },
  { key: 'other', label: 'Other ID' },
];

export const LIST_LIMITS = { maxRows: 50_000, maxBytes: 10 * 1024 * 1024, batch: 1_000, maxValue: 512, maxKeptColumns: 20 } as const;

export type ParsedList = { headers: string[]; rows: string[][] };

const HEADER_HINTS: [ListIdKind, RegExp][] = [
  ['email', /e-?mail/i],
  ['mobile', /mobile|phone|msisdn|whatsapp|contact.?n(o|um)/i],
  ['push_token', /token|fcm|subscription/i],
  ['device_id', /device|idfa|gaid|advertis/i],
  ['customer_id', /customer.?id|cust.?id|external.?id|user.?id|member.?id|^id$/i],
];

const looksLike: Record<'email' | 'mobile', (v: string) => boolean> = {
  email: (v) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.trim()),
  mobile: (v) => /^[+0-9 ()./-]+$/.test(v.trim()) && v.replace(/\D/g, '').length >= 7 && v.replace(/\D/g, '').length <= 15,
};

/** Guess which column holds which kind of identifier: header names first, then the values. */
export function detectColumns(list: ParsedList): Partial<Record<ListIdKind, number>> {
  const out: Partial<Record<ListIdKind, number>> = {};
  list.headers.forEach((h, i) => {
    for (const [kind, re] of HEADER_HINTS) {
      if (out[kind] === undefined && re.test(h)) {
        out[kind] = i;
        break;
      }
    }
  });
  const sample = list.rows.slice(0, 50);
  for (const kind of ['email', 'mobile'] as const) {
    if (out[kind] !== undefined) continue;
    for (let i = 0; i < list.headers.length; i += 1) {
      if (Object.values(out).includes(i)) continue;
      const vals = sample.map((r) => r[i] ?? '').filter((v) => v.trim() !== '');
      if (vals.length && vals.filter(looksLike[kind]).length / vals.length >= 0.8) {
        out[kind] = i;
        break;
      }
    }
  }
  return out;
}

/** The non-empty values of one column, trimmed, first occurrence kept. */
export function columnValues(list: ParsedList, column: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const r of list.rows) {
    const v = String(r[column] ?? '').trim();
    if (v && !seen.has(v)) {
      seen.add(v);
      out.push(v);
    }
  }
  return out;
}

/** Turn a sheet (array of arrays) into headers + rows; blank rows dropped, headers made unique. */
export function toParsedList(matrix: unknown[][]): ParsedList {
  const rows = matrix
    .map((r) => (Array.isArray(r) ? r.map((c) => (c === null || c === undefined ? '' : String(c))) : []))
    .filter((r) => r.some((c) => c.trim() !== ''));
  if (!rows.length) return { headers: [], rows: [] };
  const width = Math.max(...rows.map((r) => r.length));
  const used = new Map<string, number>();
  const headers = Array.from({ length: width }, (_, i) => {
    // Header names are kept as column names on the server: at most 80 characters.
    const base = ((rows[0][i] ?? '').trim() || `Column ${i + 1}`).slice(0, 72).trim();
    const n = (used.get(base) ?? 0) + 1;
    used.set(base, n);
    return n > 1 ? `${base} (${n})` : base;
  });
  return { headers, rows: rows.slice(1) };
}

export function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

export type ProfileField = 'first_name' | 'last_name' | 'email' | 'mobile' | 'city' | 'state' | 'country' | 'pincode' | 'gender' | 'dob';

export const PROFILE_FIELDS: { key: ProfileField; label: string; re: RegExp }[] = [
  { key: 'first_name', label: 'First name', re: /^(first.?name|fname|given.?name|name)$/i },
  { key: 'last_name', label: 'Last name', re: /^(last.?name|lname|surname|family.?name)$/i },
  { key: 'email', label: 'Email', re: /e-?mail/i },
  { key: 'mobile', label: 'Mobile', re: /mobile|phone|msisdn|whatsapp/i },
  { key: 'city', label: 'City', re: /^city|town$/i },
  { key: 'state', label: 'State', re: /^(state|province|region)$/i },
  { key: 'country', label: 'Country', re: /^country/i },
  { key: 'pincode', label: 'Pincode', re: /pin.?code|zip|postal/i },
  { key: 'gender', label: 'Gender', re: /^(gender|sex)$/i },
  { key: 'dob', label: 'Date of birth', re: /^(dob|date.?of.?birth|birth.?date|birthday)$/i },
];

/** Map the other columns to profile fields by their header (identifier column and its own field left out). */
export function detectProfileMapping(list: ParsedList, idColumn: number, idKind: ListIdKind): Record<number, ProfileField> {
  const out: Record<number, ProfileField> = {};
  const used = new Set<ProfileField>(idKind === 'email' || idKind === 'mobile' ? [idKind] : []);
  list.headers.forEach((h, i) => {
    if (i === idColumn) return;
    const f = PROFILE_FIELDS.find((pf) => !used.has(pf.key) && pf.re.test(h.trim()));
    if (f) {
      out[i] = f.key;
      used.add(f.key);
    }
  });
  return out;
}

/**
 * The rows to send: the identifier (trimmed, first occurrence wins) and, when a mapping is given, that row's
 * mapped fields (empty cells left out). Values and profiles line up one to one.
 */
export function buildImportRows(
  list: ParsedList,
  idColumn: number,
  mapping?: Record<number, ProfileField>,
  keepColumns: number[] = [],
): { values: string[]; profiles: Record<string, string>[] | null; attrs: Record<string, string>[] | null } {
  const seen = new Set<string>();
  const values: string[] = [];
  const profiles: Record<string, string>[] = [];
  const attrs: Record<string, string>[] = [];
  const keep = keepColumns.filter((i) => i !== idColumn && i < list.headers.length).slice(0, LIST_LIMITS.maxKeptColumns);
  const cols = Object.entries(mapping ?? {}).map(([i, f]) => [Number(i), f] as const);
  for (const r of list.rows) {
    const v = String(r[idColumn] ?? '').trim();
    if (!v || seen.has(v)) continue;
    seen.add(v);
    values.push(v);
    const prof: Record<string, string> = {};
    for (const [i, f] of cols) {
      const c = String(r[i] ?? '').trim();
      if (c) prof[f] = c.slice(0, 200);
    }
    profiles.push(prof);
    const a: Record<string, string> = {};
    for (const i of keep) {
      const c = String(r[i] ?? '').trim();
      if (c) a[list.headers[i]] = c.slice(0, 500);
    }
    attrs.push(a);
  }
  return { values, profiles: cols.length ? profiles : null, attrs: keep.length ? attrs : null };
}

/** A one-column CSV for download (values quoted when needed). */
export function toCsv(header: string, values: string[]): string {
  const q = (v: string) => (/[",\n\r]/.test(v) || /^[=+\-@]/.test(v) ? `"${v.replace(/"/g, '""').replace(/^([=+\-@])/, "'$1")}"` : v);
  return [q(header), ...values.map(q)].join('\r\n');
}

export function defaultListName(fileName: string): string {
  const base = fileName.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
  return (base || 'Imported list').slice(0, 120);
}

// ---------------------------------------------------------------------------
// File reading (browser) and server calls
// ---------------------------------------------------------------------------

export async function readListFile(file: File): Promise<ParsedList> {
  if (file.size > LIST_LIMITS.maxBytes) throw new Error('The file is larger than 10 MB.');
  const name = file.name.toLowerCase();
  if (name.endsWith('.csv') || name.endsWith('.txt') || file.type === 'text/csv') {
    const Papa = (await import('papaparse')).default;
    const text = await file.text();
    const res = Papa.parse<string[]>(text, { skipEmptyLines: 'greedy' });
    return toParsedList(res.data as unknown[][]);
  }
  if (name.endsWith('.xlsx') || name.endsWith('.xls')) {
    const XLSX = await import('xlsx');
    const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', dense: true });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    if (!sheet) return { headers: [], rows: [] };
    return toParsedList(XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: false, defval: '' }));
  }
  throw new Error('Upload a .csv, .xlsx or .xls file.');
}

/** An empty fixed list of customers. People come in later, for example from a journey. Needs "customers.write"; the database checks it. */
export async function createEmptyList(tenantId: string, environment: string, name: string, description = 'Created in a journey'): Promise<string> {
  const { supabase } = await import('./supabase');
  const { data, error } = await supabase.rpc('audience_list_create', {
    p_tenant_id: tenantId, p_environment: environment, p_name: name.trim(), p_description: description, p_id_kind: 'customer_id', p_match: true,
  });
  if (error || !data) throw new Error(error?.message ?? 'Could not create the audience');
  return data as string;
}

export type ListImportResult = {
  ok: boolean;
  count: number;
  rows: number;
  matched: number;
  invalid: number;
  created?: number;
  updated?: number;
  unmatched: string[];
  error?: { code?: string; message?: string } | null;
};

export async function importAudienceList(input: {
  tenantId: string;
  environment: string;
  name: string;
  description?: string;
  idKind: ListIdKind;
  match: boolean;
  fileName: string;
  values: string[];
  /** Matched lists: each value's mapped profile fields (same order as values). */
  profiles?: Record<string, string>[] | null;
  /** Sheet columns kept in the audience (shown in the member preview) and each value's cells for them. */
  attrColumns?: string[];
  attrs?: Record<string, string>[] | null;
  createProfiles?: boolean;
  updateProfiles?: boolean;
  onProgress?: (sent: number, total: number) => void;
}): Promise<{ audienceId: string; result: ListImportResult }> {
  const { supabase } = await import('./supabase');
  const { data: audienceId, error } = await supabase.rpc('audience_list_create', {
    p_tenant_id: input.tenantId,
    p_environment: input.environment,
    p_name: input.name,
    p_description: input.description ?? null,
    p_id_kind: input.idKind,
    p_match: input.match,
    p_file_name: input.fileName.slice(0, 200),
    p_create_profiles: input.match && Boolean(input.createProfiles),
    p_update_profiles: input.match && Boolean(input.updateProfiles),
    p_attr_columns: input.attrColumns?.length ? input.attrColumns : null,
  });
  if (error || !audienceId) throw new Error(error?.message ?? 'Could not create the audience');
  try {
  let sent = 0;
  const profileParts = input.match && input.profiles ? chunk(input.profiles, LIST_LIMITS.batch) : null;
  const attrParts = input.attrColumns?.length && input.attrs ? chunk(input.attrs, LIST_LIMITS.batch) : null;
  for (const [i, part] of chunk(input.values, LIST_LIMITS.batch).entries()) {
    const { error: e } = await supabase.rpc('audience_list_add', {
      p_audience_id: audienceId,
      p_values: part,
      p_profiles: profileParts ? profileParts[i] : null,
      p_attrs: attrParts ? attrParts[i] : null,
    });
    if (e) throw new Error(e.message);
    sent += part.length;
    input.onProgress?.(sent, input.values.length);
  }
  const { data, error: fe } = await supabase.rpc('audience_list_finish', { p_audience_id: audienceId });
  if (fe) throw new Error(fe.message);
  return { audienceId: audienceId as string, result: data as ListImportResult };
  } catch (e) {
    // Don't leave a half-imported audience behind (its list rows go with it); a retry starts clean.
    await supabase.from('audiences').delete().eq('id', audienceId);
    throw e;
  }
}
