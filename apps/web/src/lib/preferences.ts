// Preference centre data access — D-056. Every read and write goes through tenant- and permission-checked
// server functions in supabase/sql/151_preference_centre_core.sql. The browser never writes suppressions,
// rules or the consent ledger directly (the database refuses it).
import { supabase } from './supabase';
import { logAudit } from './audit';
import type {
  EligibilityMode, EligibilitySummary, RuleField, AddSuppressionResult, AddressType, ConsentLogEntry, HubPage, HubRow, RuleAppliesTo, RuleKind, SuppressionChannel, SuppressionRule,
} from './preferences-model';

export * from './preferences-model';

const fail = (e: { message: string } | null) => { if (e) throw new Error(e.message); };

export type HubQuery = { channel?: string | null; reason?: string | null; search?: string; limit?: number; offset?: number };

export async function fetchSuppressionHub(tenantId: string, environment: string, q: HubQuery = {}): Promise<HubPage> {
  const { data, error } = await supabase.rpc('suppression_hub', {
    p_tenant_id: tenantId, p_environment: environment, p_channel: q.channel || null, p_reason: q.reason || null,
    p_search: q.search?.trim() || null, p_limit: q.limit ?? 50, p_offset: q.offset ?? 0, p_export: false,
  });
  fail(error);
  return (data ?? { total: 0, summary: {}, rows: [] }) as HubPage;
}

/** Full list (≤50k rows) for CSV export. Needs the suppressions.export permission. */
export async function exportSuppressions(tenantId: string, environment: string, q: HubQuery = {}): Promise<HubRow[]> {
  const { data, error } = await supabase.rpc('suppression_hub', {
    p_tenant_id: tenantId, p_environment: environment, p_channel: q.channel || null, p_reason: q.reason || null,
    p_search: q.search?.trim() || null, p_limit: 50000, p_offset: 0, p_export: true,
  });
  fail(error);
  const page = data as HubPage;
  void logAudit({ tenantId, environment, action: 'export', resourceType: 'suppression_list', summary: `Exported ${page.rows.length} suppressions` });
  return page.rows;
}

export async function addSuppressions(input: {
  tenantId: string; environment: string; channel: SuppressionChannel; addressType: AddressType; values: string[];
  reason?: 'manual' | 'import'; note?: string;
}): Promise<AddSuppressionResult> {
  const { data, error } = await supabase.rpc('suppression_add', {
    p_tenant_id: input.tenantId, p_environment: input.environment, p_channel: input.channel, p_address_type: input.addressType,
    p_values: input.values, p_reason: input.reason ?? 'manual', p_note: input.note?.trim() || null,
  });
  fail(error);
  const r = data as AddSuppressionResult;
  void logAudit({ tenantId: input.tenantId, environment: input.environment, action: 'create', resourceType: 'suppression_list',
    summary: `Added ${r.added} ${input.addressType} suppression${r.added === 1 ? '' : 's'}` });
  return r;
}

export async function removeSuppression(tenantId: string, environment: string, row: HubRow): Promise<void> {
  const { error } = await supabase.rpc('suppression_remove', { p_id: row.id });
  fail(error);
  void logAudit({ tenantId, environment, action: 'delete', resourceType: 'suppression_list', resourceId: row.id, summary: `Removed suppression for ${row.contact}` });
}

export async function fetchSuppressionRules(tenantId: string, environment: string): Promise<SuppressionRule[]> {
  const { data, error } = await supabase.from('suppression_rules')
    .select('id, name, kind, params, applies_to, channels, position, enabled')
    .eq('tenant_id', tenantId).eq('environment', environment).order('position').order('created_at');
  fail(error);
  return (data ?? []) as SuppressionRule[];
}

/** Profile fields a rule can test (every customers column but the internal keys; custom fields included). */
export async function fetchRuleFields(): Promise<RuleField[]> {
  const { data, error } = await supabase.rpc('suppression_rule_fields');
  fail(error);
  return (data ?? []) as RuleField[];
}

export async function saveSuppressionRule(input: {
  tenantId: string; environment: string; id?: string | null; name: string; kind: RuleKind; params: Record<string, unknown>;
  appliesTo: RuleAppliesTo; channels: string[]; enabled: boolean;
}): Promise<string> {
  const { data, error } = await supabase.rpc('suppression_rule_save', {
    p_tenant_id: input.tenantId, p_environment: input.environment, p_id: input.id ?? null, p_name: input.name.trim(), p_kind: input.kind,
    p_params: input.params, p_applies_to: input.appliesTo, p_channels: input.channels, p_enabled: input.enabled,
  });
  fail(error);
  void logAudit({ tenantId: input.tenantId, environment: input.environment, action: input.id ? 'update' : 'create',
    resourceType: 'suppression_rule', resourceId: data as string, resourceName: input.name, summary: `${input.id ? 'Updated' : 'Created'} suppression rule "${input.name}"` });
  return data as string;
}

export async function deleteSuppressionRule(tenantId: string, environment: string, rule: SuppressionRule): Promise<void> {
  const { error } = await supabase.rpc('suppression_rule_delete', { p_id: rule.id });
  fail(error);
  void logAudit({ tenantId, environment, action: 'delete', resourceType: 'suppression_rule', resourceId: rule.id, resourceName: rule.name, summary: `Deleted suppression rule "${rule.name}"` });
}

export async function reorderSuppressionRules(tenantId: string, environment: string, ids: string[]): Promise<void> {
  const { error } = await supabase.rpc('suppression_rule_reorder', { p_tenant_id: tenantId, p_environment: environment, p_ids: ids });
  fail(error);
}

/** Recording only ('shadow') or Blocking ('enforce'), for campaigns and journeys (D-088). */
export async function fetchEligibilityMode(tenantId: string): Promise<EligibilityMode> {
  const { data, error } = await supabase.rpc('eligibility_mode', { p_tenant_id: tenantId });
  fail(error);
  return data as EligibilityMode;
}
export async function setEligibilityMode(tenantId: string, mode: EligibilityMode): Promise<EligibilityMode> {
  const { data, error } = await supabase.rpc('eligibility_mode_set', { p_tenant_id: tenantId, p_mode: mode });
  fail(error);
  return data as EligibilityMode;
}

/** Workspace-wide "who would be suppressed" for one channel + purpose (≤200k profiles). */
export async function fetchEligibilitySummary(tenantId: string, environment: string, channel: string, purpose: 'marketing' | 'transactional'): Promise<EligibilitySummary> {
  const { data, error } = await supabase.rpc('eligibility_summary', { p_tenant_id: tenantId, p_environment: environment, p_channel: channel, p_purpose: purpose });
  fail(error);
  return data as EligibilitySummary;
}

export async function fetchConsentLog(customerId: string, limit = 50): Promise<ConsentLogEntry[]> {
  const { data, error } = await supabase.rpc('consent_log', { p_customer_id: customerId, p_limit: limit });
  fail(error);
  return (data ?? []) as ConsentLogEntry[];
}
