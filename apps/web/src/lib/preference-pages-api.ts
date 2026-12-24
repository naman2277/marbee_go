// Calls for the unsubscribe page and the preference centre (D-106).
import { supabase, supabaseAnonKey } from './supabase';
import { logAudit } from './audit';
import { pagesOf, type PageKind, type PreferencePages, type PublicPage, type PublicReply } from './preference-pages';

const FUNCTION = `${import.meta.env.VITE_SUPABASE_URL ?? ''}/functions/v1/preference-centre`;

async function call<T>(body: Record<string, unknown>, bearer = supabaseAnonKey): Promise<T | Extract<PublicReply, { ok: false }>> {
  try {
    const res = await fetch(FUNCTION, { method: 'POST', referrerPolicy: 'no-referrer', headers: { apikey: supabaseAnonKey, Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const r = await res.json().catch(() => null);
    if (r && typeof r.ok === 'boolean') return r;
    return { ok: false, code: 'down', error: 'This page cannot be reached right now. Please try again in a few minutes.' };
  } catch {
    return { ok: false, code: 'offline', error: 'No connection. Please try again when you are online.' };
  }
}

export const openPreferencePage = (page: PageKind, token: string) => call<PublicPage>({ action: 'open', page, token });
export const sendPreference = (action: 'unsubscribe' | 'undo' | 'save', page: PageKind, token: string, more: Record<string, unknown> = {}) => call<Extract<PublicReply, { ok: true }>>({ action, page, token, ...more });

/** A link for one customer. A test link shows the page but changes nothing. */
export async function makePersonLink(tenantId: string, environment: string, page: PageKind, email: string, test: boolean) {
  const { data } = await supabase.auth.getSession();
  const r = await call<Extract<PublicReply, { ok: true }>>({ action: 'link', tenant_id: tenantId, environment, page, email, test }, data.session?.access_token);
  if (r.ok && !test) void logAudit({ tenantId, environment, action: 'create', resourceType: 'landing_page', summary: 'Made a personal unsubscribe or preference link' });
  return r;
}

export async function fetchPreferencePages(tenantId: string, environment: string): Promise<{ pages: PreferencePages; savedAt: string | null }> {
  const { data, error } = await supabase.from('preference_pages').select('brand, unsubscribe, centre, updated_at').eq('tenant_id', tenantId).eq('environment', environment).maybeSingle();
  if (error) throw new Error(/preference_pages/.test(error.message) ? 'These pages are not ready in this workspace yet. SQL script 233 must be run first.' : error.message);
  return { pages: pagesOf(data), savedAt: data?.updated_at ?? null };
}

export async function savePreferencePages(tenantId: string, environment: string, p: PreferencePages): Promise<void> {
  const { error } = await supabase.rpc('preference_pages_save', { p_tenant_id: tenantId, p_environment: environment, p_brand: p.brand, p_unsubscribe: p.unsubscribe, p_centre: p.centre });
  if (error) throw new Error(error.message);
  void logAudit({ tenantId, environment, action: 'update', resourceType: 'landing_page', summary: 'Changed the unsubscribe page or preference centre' });
}

export type PreferenceEvent = {
  id: string; customer_id: string | null; name: string; email: string | null; page: 'unsubscribe' | 'centre' | 'one_click'; action: 'opened' | 'unsubscribed' | 'undone' | 'saved';
  channel: string | null; service: string | null; source_type: string | null; source_id: string | null; created_at: string;
  changes: { scope?: string; reason?: string; on?: string[]; off?: string[]; fields?: string[] };
};
export async function fetchPreferenceActivity(tenantId: string, environment: string, action: string | null, search: string, offset: number) {
  const { data, error } = await supabase.rpc('preference_activity', { p_tenant_id: tenantId, p_environment: environment, p_action: action, p_search: search.trim() || null, p_limit: 50, p_offset: offset });
  if (error) throw new Error(error.message);
  return data as { counts: Record<string, number>; rows: PreferenceEvent[] };
}
