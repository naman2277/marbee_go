// Possible duplicate customers (sql/179): the pairs, the decision, and what a merge would keep.
// Pure helpers first (tested in tests/identity-reviews.test.ts), then the calls.

export type ReviewProfile = {
  id: string;
  first_name: string | null; last_name: string | null; email: string | null; mobile: string | null;
  gender: string | null; dob: string | null; city: string | null; state: string | null; country: string | null;
  status: string | null; created_at: string; loyalty_points_balance: number | null;
  devices: number; browsers: number; events: number; opt_outs: number; orders: number; revenue: number;
};
export type ReviewPair = { id: string; reason: string; created_at: string; decided_at: string | null; a: ReviewProfile; b: ReviewProfile };
export type MergedRow = {
  id: string; created_at: string; moved: Record<string, number>;
  removed: Pick<ReviewProfile, 'first_name' | 'last_name' | 'email' | 'mobile'>;
  kept: Pick<ReviewProfile, 'id' | 'first_name' | 'last_name' | 'email'> | null;
};
export type ReviewStatus = 'open' | 'not_same' | 'merged';

const REASONS: Record<string, string> = {
  same_email: 'Same email', merged_email: 'Email of a merged profile', merged_mobile: 'Mobile of a merged profile', same_mobile: 'Same mobile', same_name_dob: 'Same name and date of birth', same_external_id: 'Same customer ID', same_customer_id: 'Same customer ID',
};
export const reasonLabel = (r: string) => REASONS[r] ?? 'Possible match';

type NameParts = { first_name: string | null; last_name: string | null; email?: string | null; mobile?: string | null };
export const profileName = (p: NameParts) => [p.first_name, p.last_name].filter(Boolean).join(' ') || p.email || p.mobile || 'Unnamed customer';

/** The profile with more behind it is kept by default; on a tie, the older one. */
export function suggestKeep(a: ReviewProfile, b: ReviewProfile): string {
  const score = (p: ReviewProfile) => [p.orders, Number(p.loyalty_points_balance ?? 0), p.devices, p.events, -new Date(p.created_at).getTime()];
  const x = score(a), y = score(b);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] > y[i] ? a.id : b.id;
  return a.id;
}

export const COMPARE_FIELDS: { key: keyof ReviewProfile; label: string }[] = [
  { key: 'first_name', label: 'First name' }, { key: 'last_name', label: 'Last name' }, { key: 'email', label: 'Email' }, { key: 'mobile', label: 'Mobile' },
  { key: 'dob', label: 'Date of birth' }, { key: 'gender', label: 'Gender' }, { key: 'city', label: 'City' }, { key: 'state', label: 'State' }, { key: 'country', label: 'Country' },
];

const empty = (v: unknown) => v === null || v === undefined || v === '';
/** Same rule as customer_merge (sql/175): the kept profile's own values stay, its blanks are filled from the other one. */
export function mergeOutcome(keep: ReviewProfile, drop: ReviewProfile) {
  const filled: string[] = [], lost: string[] = [];
  for (const f of COMPARE_FIELDS) {
    const k = keep[f.key], d = drop[f.key];
    if (empty(d) || k === d) continue;
    (empty(k) ? filled : lost).push(f.key);
  }
  return { filled, lost };
}

export const plural = (v: number, one: string, many = `${one}s`) => `${v.toLocaleString('en-IN')} ${v === 1 ? one : many}`;
export function movedText(moved: Record<string, number>): string {
  const names: Record<string, [string, string?]> = {
    web_push_subscribers: ['device'], events: ['event'], customer_identities: ['identity', 'identities'], engagement_log: ['message record'], exclusions: ['opt-out'],
  };
  const parts = Object.entries(names).filter(([t]) => moved[t]).map(([t, w]) => plural(moved[t], w[0], w[1]));
  const other = Object.entries(moved).filter(([t]) => !names[t]).reduce((s, [, v]) => s + v, 0);
  if (other) parts.push(plural(other, 'other record'));
  return parts.length ? parts.join(', ') : 'Nothing else to move';
}

// ---------------------------------------------------------------------------

async function call<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { supabase } = await import('./supabase');
  const { data, error } = await supabase.rpc(fn, args);
  if (error?.code === 'PGRST202' || error?.code === '42883') throw new Error('Run SQL 179 first (supabase/sql/179_identity_reviews.sql)');
  if (error) throw new Error(error.message);
  return data as T;
}

export const REVIEW_PAGE = 10;
export const fetchReviews = <T = ReviewPair>(tenantId: string, environment: string, status: ReviewStatus, page = 0, limit = REVIEW_PAGE) =>
  call<{ total: number; rows: T[] }>('identity_review_list', { p_tenant_id: tenantId, p_environment: environment, p_status: status, p_limit: limit, p_offset: page * limit });
export const scanDuplicates = (tenantId: string, environment: string) =>
  call<{ added: number; skipped_groups: number }>('identity_scan', { p_tenant_id: tenantId, p_environment: environment });
export const decideReview = (tenantId: string, environment: string, id: string, status: 'open' | 'not_same') =>
  call('identity_review_decide', { p_tenant_id: tenantId, p_environment: environment, p_review_id: id, p_status: status });
