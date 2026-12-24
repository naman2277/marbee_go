// How a page talks to the public door of forms (function form-submit). Nothing here decides: the server does.
import { supabase, supabaseAnonKey } from './supabase';
import { zeroBits } from '../../../../supabase/functions/_shared/form-rules';
import { isFormId, parseFormFields, parseFormSettings, type MarbeeForm } from './forms';

export type Challenge = { provider: 'smart_math' | 'proof_of_work' | 'turnstile' | 'hcaptcha' | 'recaptcha_v3'; token?: string; question?: string; challenge?: string; bits?: number; site_key?: string; fallback?: boolean };
export type FormReply = {
  status: number; code?: string; error?: string; token?: string; challenge?: Challenge | null; problems?: Array<{ field: string; message: string }>; wait?: number;
  /** permission questions to ask again, when their text changed after the page was opened */ ask?: string[];
  form?: MarbeeForm; submissionId?: string; message?: string | null; redirect?: string | null; file?: { id: string; name: string; size: number }; opens_at?: string;
};
/** The form as the server sends it, ready to show. */
export const formOf = (form: MarbeeForm): MarbeeForm => ({ ...form, fields: parseFormFields(form.fields), schema_mapping: {}, settings: parseFormSettings(form.settings) });
/** What a page has after opening a live form. */
export type FormSession = { token: string; challenge: Challenge | null };

const URL_ = `${import.meta.env.VITE_SUPABASE_URL ?? ''}/functions/v1/form-submit`;

async function call(body: Record<string, unknown> | FormData): Promise<FormReply> {
  try {
    const { data } = await supabase.auth.getSession();
    const headers: Record<string, string> = { apikey: supabaseAnonKey, Authorization: `Bearer ${data.session?.access_token ?? supabaseAnonKey}` };
    if (!(body instanceof FormData)) headers['Content-Type'] = 'application/json';
    const res = await fetch(URL_, { method: 'POST', headers, body: body instanceof FormData ? body : JSON.stringify(body) });
    const reply = await res.json().catch(() => ({})) as FormReply;
    // An old copy of the function does not know "open" and says so in its own words.
    return { ...reply, status: res.status, ...(res.ok || reply.code ? {} : { code: 'server', error: 'This form cannot be reached right now. Please try again in a few minutes.' }) };
  } catch {
    return { status: 0, code: 'offline', error: 'No connection. Your answers are still here: please try again when you are online.' };
  }
}

/** The website around this page, when the form is embedded. Only its address, never the full link. */
export function embeddedIn(): string | undefined {
  if (window.self === window.top) return undefined;
  const from = (window.location as Location & { ancestorOrigins?: DOMStringList }).ancestorOrigins?.[0] ?? document.referrer;
  try { return new URL(from).origin; } catch { return 'unknown'; }
}

const UTM = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];
function cameFrom(): Record<string, string> {
  const q = new URLSearchParams(window.location.search), out: Record<string, string> = { page: embeddedIn() ?? window.location.origin + window.location.pathname };
  for (const k of UTM) { const v = q.get(k); if (v) out[k] = v; }
  try { if (document.referrer) out.referrer_host = new URL(document.referrer).hostname; } catch { /* none */ }
  return out;
}

/** New links hold only the form's id. Older links hold its name, the workspace and the environment; they keep working. */
export const openForm = (idOrSlug: string, tenantId: string, environment: string) =>
  call({ action: 'open', ...(isFormId(idOrSlug) ? { form_id: idOrSlug } : { slug: idOrSlug, tenant_id: tenantId, environment }), embedded_in: embeddedIn() });
export const newChallenge = (formId: string) => call({ action: 'challenge', form_id: formId });
export const sendForm = (formId: string, token: string, data: Record<string, unknown>, more: Record<string, unknown>) =>
  call({ action: 'submit', form_id: formId, token, data, embedded_in: embeddedIn(), source: cameFrom(), ...more });

export function uploadFormFile(formId: string, token: string, field: string, file: File): Promise<FormReply> {
  const body = new FormData();
  body.set('form_id', formId); body.set('token', token); body.set('field', field); body.set('embedded_in', embeddedIn() ?? ''); body.set('file', file);
  return call(body);
}

/** The invisible check: find a number whose hash starts with enough zero bits. */
export async function solvePuzzle(challenge: string, bits: number, stopped: () => boolean): Promise<string | null> {
  const enc = new TextEncoder();
  for (let n = 0; !stopped(); n += 64) {
    // In small groups: many times faster than one by one, and the page stays usable.
    const hit = (await Promise.all(Array.from({ length: 64 }, async (_, i) => zeroBits(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(`${challenge}${n + i}`)))) >= bits))).indexOf(true);
    if (hit >= 0) return String(n + hit);
  }
  return null;
}
