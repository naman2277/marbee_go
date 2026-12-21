// "Connect with Google" for connectors (D-063): Gmail, Google Sheets, Google Drive, Google Ads.
//
//   POST { action: 'start', connector_id, origin }  (signed-in user, connectors.manage)  → { url }  (Google consent)
//   GET  /connector-oauth/callback?code&state        (Google redirects here)             → 302 to <origin>/data/connectors/oauth-done
//
// The state is HMAC-signed (connector, user, origin, 10-minute expiry), so the callback needs no JWT and can't be
// replayed for another connector. The refresh token is sealed server-side (connector_secrets); the browser never
// sees any token. Env: GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET, CONNECTOR_WORKER_SECRET (state key),
// optional APP_ORIGINS (comma-separated allowlist for the redirect back).
import { serve } from 'https://deno.land/std@0.208.0/http/server.ts';
import { AuthError, authenticateUser, requirePermission } from '../_shared/auth.ts';
import { corsHeaders, errorResponse, getServiceClient, jsonResponse } from '../_shared/supabase.ts';
import { rateLimited } from '../_shared/ingest-auth.ts';
import { assertTenantActive } from '../_shared/tenant-guard.ts';
import { storeSecret } from '../_shared/connectors/runtime.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SCOPES: Record<string, string[]> = {
  gmail: ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/gmail.send'],
  google_sheets: ['https://www.googleapis.com/auth/spreadsheets'],
  google_drive: ['https://www.googleapis.com/auth/drive'],
  google_ads: ['https://www.googleapis.com/auth/adwords'],
};
const STATE_TTL_MS = 10 * 60_000;
const oauthEnc = new TextEncoder();
const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

async function hmac(data: string): Promise<Uint8Array> {
  const k = Deno.env.get('CONNECTOR_WORKER_SECRET');
  if (!k || k.length < 24) throw new Error('state key missing');
  const key = await crypto.subtle.importKey('raw', oauthEnc.encode(`oauth-state:${k}`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, oauthEnc.encode(data)));
}
function sameBytes(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i += 1) d |= a[i] ^ b[i];
  return d === 0;
}
/** Only send the user back to our own app: an allowlisted origin, or any https origin / localhost when no list is set. */
function allowedOrigin(o: string): boolean {
  let u: URL; try { u = new URL(o); } catch { return false; }
  if (u.origin !== o) return false;
  const list = (Deno.env.get('APP_ORIGINS') ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  if (list.length) return list.includes(o);
  return u.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(u.hostname);
}
const redirectUri = () => `${Deno.env.get('SUPABASE_URL')}/functions/v1/connector-oauth/callback`;
const back = (origin: string, status: 'ok' | 'error', message = '') =>
  new Response(null, { status: 302, headers: { location: `${origin}/data/connectors/oauth-done?status=${status}${message ? `&message=${encodeURIComponent(message.slice(0, 160))}` : ''}`, 'cache-control': 'no-store' } });

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders() });
  const url = new URL(req.url);
  const clientId = Deno.env.get('GOOGLE_OAUTH_CLIENT_ID'), clientSecret = Deno.env.get('GOOGLE_OAUTH_CLIENT_SECRET');

  // ------------------------------------------------------------------ Google redirects back here
  if (req.method === 'GET' && url.pathname.endsWith('/callback')) {
    const [payloadB64, sigB64] = (url.searchParams.get('state') ?? '').split('.');
    let st: { c: string; u: string; o: string; e: number };
    try {
      if (!payloadB64 || !sigB64 || !sameBytes(await hmac(payloadB64), unb64u(sigB64))) throw new Error('bad');
      st = JSON.parse(new TextDecoder().decode(unb64u(payloadB64)));
      if (!UUID.test(st.c) || !allowedOrigin(st.o) || Date.now() > st.e) throw new Error('bad');
    } catch {
      return errorResponse('This sign-in link is invalid or expired. Start again from Marbee.', 400);
    }
    if (url.searchParams.get('error')) return back(st.o, 'error', 'Google sign-in was cancelled');
    const code = url.searchParams.get('code');
    if (!code || !clientId || !clientSecret) return back(st.o, 'error', 'Google sign-in is not set up on this server');
    try {
      const res = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri() }),
        redirect: 'manual',
      });
      const j = await res.json().catch(() => ({})) as { refresh_token?: string; id_token?: string };
      if (!res.ok || !j.refresh_token) return back(st.o, 'error', 'Google did not grant offline access — try again and allow all permissions');
      const service = getServiceClient();
      const { data: row } = await service.from('connectors').select('id, tenant_id, config').eq('id', st.c).maybeSingle();
      if (!row) return back(st.o, 'error', 'Connector not found');
      await assertTenantActive(service, row.tenant_id);
      await storeSecret(service, row.id, 'refresh_token', j.refresh_token);
      // The account email (from Google's id_token, received directly over TLS) is shown in tests and error hints.
      let email = '';
      try { email = String(JSON.parse(new TextDecoder().decode(unb64u(String(j.id_token).split('.')[1]))).email ?? ''); } catch { /* optional */ }
      if (email) await service.from('connectors').update({ config: { ...(row.config ?? {}), google_email: email } }).eq('id', row.id);
      return back(st.o, 'ok');
    } catch (e) {
      console.error('connector-oauth callback', e instanceof Error ? e.message : e);
      return back(st.o, 'error', 'Could not finish Google sign-in');
    }
  }

  // ------------------------------------------------------------------ start (signed-in user)
  if (req.method !== 'POST') return errorResponse('Method not allowed', 405);
  try {
    const user = await authenticateUser(req);
    if (rateLimited(`connector-oauth:${user.userId}`, 20)) return errorResponse('Too many requests — wait a minute', 429);
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    const id = String(body?.connector_id ?? '');
    const origin = String(body?.origin ?? '');
    if (body?.action !== 'start' || !UUID.test(id)) return errorResponse('connector_id must be a UUID', 400);
    if (!allowedOrigin(origin)) return errorResponse('Origin not allowed', 400);
    if (!clientId || !clientSecret) return errorResponse('Google sign-in is not set up on this server yet', 400);
    const { data: row } = await user.db.from('connectors').select('id, tenant_id, connector_type').eq('id', id).maybeSingle();
    if (!row) return errorResponse('Connector not found', 404);
    await requirePermission(user, row.tenant_id, 'connectors.manage', 'manage connectors');
    const scopes = SCOPES[row.connector_type];
    if (!scopes) return errorResponse('This connector does not use Google sign-in', 400);
    const payload = b64u(oauthEnc.encode(JSON.stringify({ c: row.id, u: user.userId, o: origin, e: Date.now() + STATE_TTL_MS, n: crypto.randomUUID() })));
    const state = `${payload}.${b64u(await hmac(payload))}`;
    const auth = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    auth.search = new URLSearchParams({
      client_id: clientId, redirect_uri: redirectUri(), response_type: 'code', access_type: 'offline', prompt: 'consent',
      include_granted_scopes: 'true', scope: ['openid', 'email', ...scopes].join(' '), state,
    }).toString();
    return jsonResponse({ url: auth.toString() });
  } catch (e) {
    if (e instanceof AuthError) return errorResponse(e.message, e.status);
    console.error('connector-oauth start', e instanceof Error ? e.message : e);
    return errorResponse('Internal error', 500);
  }
});
