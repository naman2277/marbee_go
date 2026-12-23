// identify — tell Marbee which customer a website browser belongs to (D-069, SEC-13).
//
//   POST  x-api-key: mk_…   (secret key, scope events:write; call it from YOUR server after a login)
//   { anonymous_id, customer_id? | external_id? | email? | mobile? }
//     anonymous_id = the Marbee browser id: localStorage "_mb_aid_<site_id>" on your website.
//   → { linked: true, customer_id, matched_by, stitched: { devices, events, website_events } }
//   → { linked: false, reason: "not_found" | "ambiguous" }   nothing is linked or created
//
// The public website key is refused here: anyone could copy it and attach their own browser to somebody
// else's profile, and so receive that person's notifications. Tenant comes from the API key only.
// Deploy with "Enforce JWT Verification" OFF (callers have no Supabase login).

import { serve } from 'https://deno.land/std@0.208.0/http/server.ts';
import { getServiceClient, corsHeaders, jsonResponse, errorResponse } from '../_shared/supabase.ts';
import { AuthError } from '../_shared/auth.ts';
import { authenticateApiKey, readApiKey, rateLimited, tooLarge } from '../_shared/ingest-auth.ts';

const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders() });
  if (req.method !== 'POST') return errorResponse('Method not allowed', 405);
  if (tooLarge(req, 8 * 1024)) return errorResponse('Payload too large', 413);
  try {
    const key = readApiKey(req);
    if (!key) return errorResponse('A secret API key is required. Call this from your server, not from the browser.', 401);
    const supabase = getServiceClient();
    const ctx = await authenticateApiKey(supabase, key, 'events:write');
    if (rateLimited(`identify:${ctx.tenantId}`, 6000)) return errorResponse('Rate limit exceeded', 429);

    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return errorResponse('JSON body required', 400);
    const anonymousId = str(body.anonymous_id, 201);
    if (!anonymousId || !/^[A-Za-z0-9_.-]{8,200}$/.test(anonymousId)) return errorResponse('A valid anonymous_id is required', 400);
    const ref = { customer_id: str(body.customer_id, 64), external_id: str(body.external_id, 200), email: str(body.email, 320), mobile: str(body.mobile, 32) };
    if (!Object.values(ref).some(Boolean)) return errorResponse('Send customer_id, external_id, email or mobile', 400);

    const { data, error } = await supabase.rpc('identity_link', {
      p_tenant_id: ctx.tenantId, p_environment: ctx.environment, p_ref: ref, p_anonymous_id: anonymousId, p_source: 'identify_api',
    });
    if (error) {
      console.error('identity_link failed', error.message);
      return errorResponse('Could not link this browser', 500);
    }
    const r = data as { ok: boolean; reason?: string; customer_id?: string; matched_by?: string; stitched?: unknown };
    return jsonResponse(r.ok
      ? { linked: true, customer_id: r.customer_id, matched_by: r.matched_by, stitched: r.stitched }
      : { linked: false, reason: r.reason });
  } catch (err) {
    if (err instanceof AuthError) return errorResponse(err.message, err.status);
    console.error('identify unhandled', err instanceof Error ? err.message : err);
    return errorResponse('Internal error', 500);
  }
});
