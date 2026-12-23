import { supabase } from './supabase';
import { rpc } from './rpc';
import { logAudit } from './audit';
import type { LoyaltyProgram, LoyaltyTier } from './loyalty-types';

function mapProgram(row: Record<string, unknown>): LoyaltyProgram {
  return {
    id: row.id as string,
    tenantId: row.tenant_id as string,
    environment: row.environment as string,
    name: row.name as string,
    slug: row.slug as string,
    description: (row.description as string | null) ?? null,
    pointsCurrency: row.points_currency as string,
    earnRate: Number(row.earn_rate),
    status: row.status as LoyaltyProgram['status'],
    settings: (row.settings as LoyaltyProgram['settings'] | null) ?? {},
    memberCount: Number(row.member_count ?? 0),
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

function mapTier(row: Record<string, unknown>): LoyaltyTier {
  return {
    id: row.id as string,
    programId: row.program_id as string,
    name: row.name as string,
    slug: row.slug as string,
    minPoints: Number(row.min_points),
    pointsMultiplier: Number(row.points_multiplier),
    color: row.color as string,
    benefits: (row.benefits as unknown[]) ?? [],
    sortOrder: Number(row.sort_order),
  };
}

export async function fetchLoyaltyPrograms(tenantId: string, environment: string): Promise<LoyaltyProgram[]> {
  const { data, error } = await supabase.rpc('list_loyalty_programs', {
    p_tenant_id: tenantId,
    p_environment: environment,
  });
  if (error) throw error;
  return (data ?? []).map((r: Record<string, unknown>) => mapProgram(r));
}

export async function saveLoyaltyProgram(input: {
  tenantId: string;
  environment: string;
  id?: string;
  name: string;
  slug: string;
  description?: string;
  pointsCurrency?: string;
  earnRate?: number;
  status: LoyaltyProgram['status'];
}): Promise<string> {
  const { data, error } = await supabase.rpc('upsert_loyalty_program', {
    p_tenant_id: input.tenantId,
    p_environment: input.environment,
    p_id: input.id ?? null,
    p_name: input.name.trim(),
    p_slug: input.slug.trim().toLowerCase(),
    p_description: input.description ?? null,
    p_points_currency: input.pointsCurrency ?? 'Points',
    p_earn_rate: input.earnRate ?? 1,
    p_status: input.status,
  });
  if (error) throw error;
  void logAudit({
    tenantId: input.tenantId,
    environment: input.environment,
    action: input.id ? 'update' : 'create',
    resourceType: 'loyalty_program',
    resourceId: data as string,
    resourceName: input.name,
  });
  return data as string;
}

export async function fetchLoyaltyTiers(programId: string): Promise<LoyaltyTier[]> {
  const { data, error } = await supabase
    .from('loyalty_tiers')
    .select('*')
    .eq('program_id', programId)
    .order('sort_order');
  if (error) throw error;
  return (data ?? []).map((r) => mapTier(r as Record<string, unknown>));
}

export async function enrollCustomerLoyalty(
  tenantId: string,
  environment: string,
  customerId: string,
  programId: string,
): Promise<string> {
  const { data, error } = await supabase.rpc('enroll_customer_loyalty', {
    p_tenant_id: tenantId,
    p_environment: environment,
    p_customer_id: customerId,
    p_program_id: programId,
  });
  if (error) throw error;
  return data as string;
}

/* ---- Points ledger, tiers and members (sql/200) ---- */
export type LoyaltyOverview = { programs_live: number; members: number; points_open: number; offers_live: number; earned_30d: number; redeemed_30d: number; expired_30d: number };
export type LedgerMember = { id: string; customer_id: string; name: string | null; email: string | null; mobile: string | null; tier: string | null; tier_color: string | null; balance: number; lifetime: number; status: string; enrolled_at: string; last_activity_at: string | null; expiring_30d: number };
export type LedgerEntry = { id: string; entry_type: string; points: number; balance_after: number; reason: string | null; reference: string | null; expires_at: string | null; created_at: string };
export type ProgramSettings = { auto_earn?: boolean; points_expiry_days?: number | null; tier_window_days?: number | null; point_value?: number | null };

const scope = (t: string, e: string) => ({ p_tenant_id: t, p_environment: e });
export const fetchLoyaltyOverview = (t: string, e: string) => rpc<LoyaltyOverview>('loyalty_overview', scope(t, e));
export const fetchMembers = (t: string, e: string, program: string, search: string, tier: string, page: number) =>
  rpc<{ total: number; rows: LedgerMember[] }>('loyalty_members_list', { ...scope(t, e), p_program_id: program, p_search: search || null, p_tier: tier || null, p_page: page, p_page_size: 25 });
export async function fetchLedger(memberId: string): Promise<LedgerEntry[]> {
  const { data, error } = await supabase.from('loyalty_points_ledger').select('id, entry_type, points, balance_after, reason, reference, expires_at, created_at').eq('member_id', memberId).order('created_at', { ascending: false }).limit(100);
  if (error) throw error;
  return data as LedgerEntry[];
}
/** `key` makes a double click harmless: the same key changes the points once. */
export const changePoints = (t: string, e: string, member: string, action: 'bonus' | 'redeem' | 'adjust', points: number, key: string, reason: string) =>
  rpc<{ balance: number }>('loyalty_points_change', { ...scope(t, e), p_member_id: member, p_action: action, p_points: points, p_key: key, p_reason: reason || null });
export const setMemberStatus = (t: string, e: string, member: string, status: string) => rpc<void>('loyalty_member_set_status', { ...scope(t, e), p_member_id: member, p_status: status });
export const enrollMembers = (t: string, e: string, program: string, scopeName: 'buyers' | 'all') => rpc<number>('loyalty_enroll', { ...scope(t, e), p_program_id: program, p_scope: scopeName });
export const saveProgramSettings = (t: string, e: string, program: string, s: ProgramSettings) => rpc<ProgramSettings>('loyalty_program_settings_save', { ...scope(t, e), p_program_id: program, p_settings: s });
export const saveTiers = (t: string, e: string, program: string, tiers: Array<{ id?: string; name: string; min_points: number; points_multiplier: number; color: string }>) =>
  rpc<number>('loyalty_tiers_save', { ...scope(t, e), p_program_id: program, p_tiers: tiers });
