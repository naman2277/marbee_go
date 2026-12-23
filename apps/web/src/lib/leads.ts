import { supabase } from './supabase';
import type { FormField, FormSettings, FormSubmission } from './forms';

export type LeadStage = 'new' | 'contacted' | 'qualified' | 'proposal' | 'won' | 'lost';
export const LEAD_STAGES: Array<{ id: LeadStage; label: string; dot: string; badge: 'info' | 'warning' | 'success' | 'neutral' | 'default' }> = [
  { id: 'new', label: 'New', dot: 'bg-sky-500', badge: 'info' }, { id: 'contacted', label: 'Contacted', dot: 'bg-amber-500', badge: 'warning' },
  { id: 'qualified', label: 'Qualified', dot: 'bg-brand-500', badge: 'default' }, { id: 'proposal', label: 'Proposal', dot: 'bg-teal-500', badge: 'default' },
  { id: 'won', label: 'Won', dot: 'bg-emerald-600', badge: 'success' }, { id: 'lost', label: 'Lost', dot: 'bg-slate-400', badge: 'neutral' },
];
export const stageOf = (id: string) => LEAD_STAGES.find((s) => s.id === id) ?? LEAD_STAGES[0];

export type Lead = {
  id: string; tenant_id: string; environment: string; customer_id: string | null; form_id: string | null; form_name: string | null; source: 'form' | 'manual';
  name: string | null; email: string | null; phone: string | null; company: string | null; stage: LeadStage; lost_reason: string | null; owner_id: string | null;
  score: number; score_parts: Array<{ label: string; points: number }>; responses: number; marketing_ok: boolean; suggestions: Record<string, unknown>;
  stage_at: string; last_activity_at: string; created_at: string; updated_at: string;
};
export type LeadActivity = { id: number; kind: 'created' | 'response' | 'stage' | 'owner' | 'note' | 'profile'; body: string | null; detail: Record<string, unknown>; submission_id: string | null; actor_name: string | null; created_at: string };
export type LeadAnswers = { id: string; form_id: string; form_name: string; fields: FormField[]; encryption: FormSettings['encryption'] | null; data: Record<string, unknown>; consents: FormSubmission['consents']; meta: Record<string, string> | null; at: string; files: NonNullable<FormSubmission['files']> };
export type LeadDetail = Lead & { customer: Record<string, unknown> & { id: string } | null; activities: LeadActivity[]; answers: LeadAnswers[] };
export type LeadFilter = { search?: string; stage?: LeadStage | ''; owner_id?: string; form_id?: string; from?: string; to?: string; min_score?: number; sort?: 'recent' | 'newest' | 'score' | 'name' };
export type LeadSummary = { stages: Partial<Record<LeadStage, number>>; total: number; last_7_days: number; no_owner: number };
export type LeadPatch = Partial<{ stage: LeadStage; lost_reason: string; owner_id: string | null; name: string; email: string; phone: string; company: string }>;

async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw error;
  return data as T;
}
export const leadName = (l: Pick<Lead, 'name' | 'email' | 'phone'>) => l.name || l.email || l.phone || 'No name';
export const fetchLeads = (tenantId: string, environment: string, filter: LeadFilter, limit = 50, offset = 0) => rpc<{ total: number; rows: Lead[] }>('leads_page', { p_tenant_id: tenantId, p_environment: environment, p_filter: filter, p_limit: limit, p_offset: offset });
export const fetchLeadSummary = (tenantId: string, environment: string, formId?: string) => rpc<LeadSummary>('leads_summary', { p_tenant_id: tenantId, p_environment: environment, p_filter: formId ? { form_id: formId } : {} });
export const fetchLead = (id: string) => rpc<LeadDetail | null>('lead_detail', { p_id: id });
export const fetchLeadMembers = (tenantId: string) => rpc<Array<{ user_id: string; name: string }>>('lead_members', { p_tenant_id: tenantId });
export const updateLeads = (ids: string[], patch: LeadPatch) => rpc<number>('leads_update', { p_ids: ids, p_patch: patch });
export const addLeadNote = (id: string, text: string) => rpc<void>('lead_note', { p_id: id, p_text: text });
export const createLead = (tenantId: string, environment: string, p: { name?: string; email?: string; phone?: string; company?: string }) => rpc<string>('lead_create', { p_tenant_id: tenantId, p_environment: environment, p });
export const deleteLeads = (ids: string[]) => rpc<number>('leads_delete', { p_ids: ids });
export const applyLeadDetail = (id: string, field: string, use: boolean) => rpc<void>('lead_apply_detail', { p_id: id, p_field: field, p_use: use });
