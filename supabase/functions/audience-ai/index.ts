// audience-ai — Build with AI for audiences (D-054 increment 5; closes SEC-24 for this function).
//
// POST JSON, signed-in user JWT required (deploy with JWT verification ON):
//   { tenant_id, environment?, prompt, current? }   current = the builder rows being refined (optional)
// → { name, description, understood, filter, lines, unresolved, preview, source, model, metered }
//
// Rules:
//   • the caller must be a member of tenant_id with customers.read (checked by the database as the caller);
//   • the catalog (field keys and types, event names, other audiences) is built here; no customer data is sent
//     to the model;
//   • the model answers in a small row language; audience-ai-core keeps only catalog names, then the engine
//     (audience_preview, run as the caller) checks and counts it. One retry with the engine's error;
//   • the workspace's own AI key, else Marbee's platform key charged to AI credits (ai-access.ts);
//   • at most 20 calls per user per 10 minutes.

import { serve } from 'https://deno.land/std@0.208.0/http/server.ts';
import { corsHeaders, errorResponse, getServiceClient, jsonResponse } from '../_shared/supabase.ts';
import { AuthError, authenticateUser, requireTenantMember, type AuthedUser } from '../_shared/auth.ts';
import { rateLimited } from '../_shared/ingest-auth.ts';
import { callLlm } from '../_shared/llm.ts';
import { AiAccessError, debitAiCredits, resolveAiAccess } from '../_shared/ai-access.ts';
import {
  coerceAiAnswer, MAX_PROMPT_CHARS, mergeRefinement, parseModelJson, SYSTEM_PROMPT, userMessage,
  type AiCatalog, type BuilderGroup,
} from '../_shared/audience-ai-core.ts';

const ENVIRONMENTS = ['production', 'staging', 'development'];
type Json = Record<string, unknown>;

async function loadCatalog(user: AuthedUser, tenantId: string, environment: string): Promise<AiCatalog> {
  // audience_field_catalog also enforces customers.read for the caller.
  const { data: fields, error } = await user.db.rpc('audience_field_catalog', { p_tenant_id: tenantId, p_environment: environment });
  if (error) {
    if (error.code === '42501') throw new AuthError(403, 'You need permission to view customers in this workspace');
    console.error('audience-ai: field catalog failed', error.message);
    throw new AuthError(500, 'Could not read the audience fields');
  }
  const [{ data: ev }, { data: auds }] = await Promise.all([
    user.db.from('events').select('event_type').eq('tenant_id', tenantId).eq('environment', environment)
      .order('timestamp', { ascending: false }).limit(2000),
    user.db.from('audiences').select('id, name, schema_slug').eq('tenant_id', tenantId).eq('environment', environment)
      .order('updated_at', { ascending: false }).limit(200),
  ]);
  return {
    fields: ((fields ?? []) as { key: string; dtype: string }[]).map((f) => ({ key: f.key, dtype: f.dtype })),
    events: [...new Set((ev ?? []).map((r) => String((r as { event_type?: unknown }).event_type ?? '')).filter(Boolean))].sort(),
    audiences: ((auds ?? []) as { id: string; name: string; schema_slug: string | null }[])
      .filter((a) => ['customer', 'customers'].includes(a.schema_slug || 'customer'))
      .map((a) => ({ id: a.id, name: String(a.name ?? '') })),
  };
}

function currentFilter(v: unknown): BuilderGroup | null {
  if (!v || typeof v !== 'object') return null;
  const g = v as BuilderGroup;
  if (g.type !== 'group' || !Array.isArray(g.children)) return null;
  return JSON.stringify(g).length > 30_000 ? null : g;
}

async function build(user: AuthedUser, p: Json) {
  const tenantId = await requireTenantMember(user, p.tenant_id);
  const environment = typeof p.environment === 'string' ? p.environment : 'production';
  if (!ENVIRONMENTS.includes(environment)) throw new AuthError(400, 'Invalid environment');
  const prompt = typeof p.prompt === 'string' ? p.prompt.trim().slice(0, MAX_PROMPT_CHARS) : '';
  if (!prompt) throw new AuthError(400, 'Describe the audience you want');
  if (rateLimited(`audience-ai:${user.userId}`, 20, 10 * 60_000)) throw new AuthError(429, 'Too many AI requests — wait a few minutes');

  const catalog = await loadCatalog(user, tenantId, environment);
  const current = currentFilter(p.current);

  const svc = getServiceClient();
  let access;
  try {
    access = await resolveAiAccess(svc, tenantId, environment, null, '');
  } catch (e) {
    if (e instanceof AiAccessError) throw new AuthError(e.status, e.message);
    throw e;
  }
  let metered: 'debited' | 'no_wallet' | 'not_metered' = 'not_metered';
  if (access.source === 'platform') {
    try {
      metered = await debitAiCredits(svc, tenantId, 1, `audience-ai:${crypto.randomUUID()}`, { user_id: user.userId, model: access.model, feature: 'audience_ai' });
    } catch (e) {
      if (e instanceof AiAccessError) throw new AuthError(e.status, e.message);
      throw e;
    }
  }

  let engineError: string | null = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let text: string;
    try {
      const r = await callLlm({
        provider: access.provider, model: access.model, apiKey: access.apiKey, baseUrl: access.baseUrl,
        systemPrompt: SYSTEM_PROMPT, userMessage: userMessage(catalog, prompt, current, engineError),
        temperature: 0.2, maxTokens: 1200, timeoutMs: 40_000,
      }, 1);
      text = r.text;
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'LLM call failed';
      console.error('audience-ai: provider call failed', access.provider, msg.slice(0, 300));
      if (/401|403|invalid.*key|unauthori/i.test(msg)) throw new AuthError(502, `The ${access.provider} key was rejected by the provider`);
      throw new AuthError(502, 'The AI request failed — try again');
    }

    const parsed = parseModelJson(text);
    const answer = coerceAiAnswer(current ? mergeRefinement(parsed, current, prompt) : parsed, catalog, prompt);
    if (!answer.rowCount) {
      return { ...answer, preview: null, source: access.source, model: access.model, metered };
    }
    // The engine checks and counts it, as the caller (customers.read, RLS, guardrails).
    const { data: preview, error } = await user.db.rpc('audience_preview', {
      p_tenant_id: tenantId, p_environment: environment,
      p_definition: { filter: answer.filter, schema_slug: 'customer' }, p_sample_size: 0, p_include_reach: true,
    });
    if (error) {
      console.error('audience-ai: preview failed', error.message);
      throw new AuthError(500, 'Could not check the audience');
    }
    const pv = preview as { ok?: boolean; error?: { message?: string } } | null;
    if (pv?.ok) return { ...answer, preview: pv, source: access.source, model: access.model, metered };
    engineError = pv?.error?.message ?? 'The audience could not be checked';
  }
  throw new AuthError(422, `The AI's audience could not be used: ${engineError}`);
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders() });
  if (req.method !== 'POST') return errorResponse('Method not allowed', 405);
  try {
    const user = await authenticateUser(req);
    let body: Json;
    try {
      body = await req.json();
    } catch {
      return errorResponse('Invalid JSON body', 400);
    }
    return jsonResponse(await build(user, body));
  } catch (e) {
    if (e instanceof AuthError) return errorResponse(e.message, e.status);
    console.error('audience-ai: unexpected error', e instanceof Error ? e.message : e);
    return errorResponse('Internal error', 500);
  }
});
