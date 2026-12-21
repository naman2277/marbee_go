// One-click sign-in for connectors (D-063, D-064): Google (Gmail, Sheets, Drive, Ads), Slack, Meta Lead Ads, Shopify.
//
//   POST { action: 'start', connector_id, origin }        signed-in user with connectors.manage → { url } (vendor consent)
//   GET  /connector-oauth/callback?code&state              vendor redirects here → 302 to <origin>/data/connectors/oauth-done
//   POST { action: 'meta_pages', connector_id }            → { pages: [{ id, name }] }   (after Meta sign-in)
//   POST { action: 'meta_select', connector_id, page_id }  → { forms: [{ id, name, status }] } (stores that Page's token)
//
// Marbee registers ONE app per vendor (env below); customers only click "Connect" and approve. The state is
// HMAC-signed (provider, connector, user, origin, shop, 10-minute expiry), so the callback needs no JWT and can't be
// replayed for another connector. Tokens are sealed server-side (connector_secrets); the browser never sees one.
// Env: GOOGLE_OAUTH_CLIENT_ID/SECRET · SLACK_CLIENT_ID/SECRET · META_APP_ID/META_APP_SECRET ·
//      SHOPIFY_CLIENT_ID/SECRET · CONNECTOR_WORKER_SECRET (state key) · optional APP_ORIGINS (redirect-back allowlist).
import { serve } from 'https://deno.land/std@0.208.0/http/server.ts';
import { AuthError, authenticateUser, requirePermission } from '../_shared/auth.ts';
import { corsHeaders, errorResponse, getServiceClient, jsonResponse } from '../_shared/supabase.ts';
import { rateLimited } from '../_shared/ingest-auth.ts';
import { assertTenantActive } from '../_shared/tenant-guard.ts';
import { loadSecrets, storeSecret } from '../_shared/connectors/runtime.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHOP = /^[a-z0-9][a-z0-9-]{0,60}\.myshopify\.com$/;
const GRAPH_API = 'https://graph.facebook.com/v21.0';
type Provider = 'google' | 'slack' | 'meta' | 'shopify';
const PROVIDER: Record<string, Provider> = { gmail: 'google', google_sheets: 'google', google_drive: 'google', google_ads: 'google', slack: 'slack', meta_leads: 'meta', shopify: 'shopify' };
const GOOGLE_SCOPES: Record<string, string[]> = {
  gmail: ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/gmail.send'],
  google_sheets: ['https://www.googleapis.com/auth/spreadsheets'],
  google_drive: ['https://www.googleapis.com/auth/drive'],
  google_ads: ['https://www.googleapis.com/auth/adwords'],
};
const NAMES: Record<Provider, string> = { google: 'Google', slack: 'Slack', meta: 'Facebook', shopify: 'Shopify' };
const ENV: Record<Provider, [string, string]> = {
  google: ['GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET'], slack: ['SLACK_CLIENT_ID', 'SLACK_CLIENT_SECRET'],
  meta: ['META_APP_ID', 'META_APP_SECRET'], shopify: ['SHOPIFY_CLIENT_ID', 'SHOPIFY_CLIENT_SECRET'],
};
const appCreds = (p: Provider) => { const id = Deno.env.get(ENV[p][0]), secret = Deno.env.get(ENV[p][1]); return id && secret ? { id, secret } : null; };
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
async function hmacHex(key: string, data: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', oauthEnc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return Array.from(new Uint8Array(await crypto.subtle.sign('HMAC', k, oauthEnc.encode(data))), (b) => b.toString(16).padStart(2, '0')).join('');
}
const redirectUri = () => `${Deno.env.get('SUPABASE_URL')}/functions/v1/connector-oauth/callback`;
const back = (origin: string, status: 'ok' | 'error', message = '') =>
  new Response(null, { status: 302, headers: { location: `${origin}/data/connectors/oauth-done?status=${status}${message ? `&message=${encodeURIComponent(message.slice(0, 160))}` : ''}`, 'cache-control': 'no-store' } });
const json = async (res: Response) => (await res.json().catch(() => ({}))) as Record<string, unknown>;
const post = (url: string, body: Record<string, string>) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body), redirect: 'manual' });

/** Graph call with appsecret_proof (Marbee's app secret). Fixed host; ids are validated by the callers. */
async function graph(path: string, token: string, params: Record<string, string> = {}): Promise<Record<string, unknown>> {
  const creds = appCreds('meta');
  const u = new URL(`${GRAPH_API}/${path}`);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  u.searchParams.set('access_token', token);
  if (creds) u.searchParams.set('appsecret_proof', await hmacHex(creds.secret, token));
  const j = await json(await fetch(u, { redirect: 'manual' }));
  if (j.error) throw new Error(`Facebook: ${String((j.error as { message?: string }).message ?? 'error').slice(0, 120)}`);
  return j;
}

type State = { p: Provider; c: string; u: string; o: string; e: number; s?: string };

/** Exchange the code and seal what each vendor returns. Returns extra non-secret config to merge. */
async function finish(st: State, url: URL, connectorId: string, type: string): Promise<Record<string, unknown>> {
  const service = getServiceClient();
  const creds = appCreds(st.p);
  const code = url.searchParams.get('code');
  if (!creds || !code) throw new Error(`${NAMES[st.p]} sign-in is not set up on this server`);
  if (st.p === 'google') {
    const j = await json(await post('https://oauth2.googleapis.com/token', { grant_type: 'authorization_code', code, client_id: creds.id, client_secret: creds.secret, redirect_uri: redirectUri() }));
    if (typeof j.refresh_token !== 'string') throw new Error('Google did not grant offline access — try again and allow all permissions');
    await storeSecret(service, connectorId, 'refresh_token', j.refresh_token);
    let email = '';
    try { email = String(JSON.parse(new TextDecoder().decode(unb64u(String(j.id_token).split('.')[1]))).email ?? ''); } catch { /* optional */ }
    return email ? { google_email: email, connected_via: 'google' } : { connected_via: 'google' };
  }
  if (st.p === 'slack') {
    const j = await json(await post('https://slack.com/api/oauth.v2.access', { code, client_id: creds.id, client_secret: creds.secret, redirect_uri: redirectUri() }));
    if (j.ok !== true || typeof j.access_token !== 'string' || !j.access_token.startsWith('xoxb-')) throw new Error(`Slack did not grant access (${String(j.error ?? 'unknown')})`);
    await storeSecret(service, connectorId, 'bot_token', j.access_token);
    return { slack_team: String((j.team as { name?: string } | undefined)?.name ?? ''), connected_via: 'slack' };
  }
  if (st.p === 'meta') {
    const short = await json(await fetch(`${GRAPH_API}/oauth/access_token?${new URLSearchParams({ client_id: creds.id, client_secret: creds.secret, redirect_uri: redirectUri(), code })}`, { redirect: 'manual' }));
    if (typeof short.access_token !== 'string') throw new Error('Facebook did not grant access');
    const long = await json(await fetch(`${GRAPH_API}/oauth/access_token?${new URLSearchParams({ grant_type: 'fb_exchange_token', client_id: creds.id, client_secret: creds.secret, fb_exchange_token: short.access_token })}`, { redirect: 'manual' }));
    await storeSecret(service, connectorId, 'meta_user_token', typeof long.access_token === 'string' ? long.access_token : short.access_token);
    return { connected_via: 'meta' };
  }
  // Shopify: the callback is signed by Shopify (hmac over the other query params) and must be for the shop we started with.
  const shop = url.searchParams.get('shop') ?? '';
  if (!st.s || shop !== st.s || !SHOP.test(shop)) throw new Error('Shopify sent a different store');
  const params = [...url.searchParams.entries()].filter(([k]) => k !== 'hmac' && k !== 'signature').sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const expect = await hmacHex(creds.secret, params.map(([k, v]) => `${k}=${v}`).join('&'));
  if (!sameBytes(oauthEnc.encode(expect), oauthEnc.encode(url.searchParams.get('hmac') ?? ''))) throw new Error('Shopify signature did not match');
  const res = await fetch(`https://${shop}/admin/oauth/access_token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_id: creds.id, client_secret: creds.secret, code }), redirect: 'manual' });
  const j = await json(res);
  if (!res.ok || typeof j.access_token !== 'string') throw new Error('Shopify did not grant access');
  await storeSecret(service, connectorId, 'access_token', j.access_token);
  void type;
  return { shop_domain: shop, connected_via: 'shopify' };
}

function authorizeUrl(st: State, type: string, creds: { id: string }, state: string): string {
  const q = (base: string, p: Record<string, string>) => { const u = new URL(base); u.search = new URLSearchParams(p).toString(); return u.toString(); };
  if (st.p === 'google') return q('https://accounts.google.com/o/oauth2/v2/auth', { client_id: creds.id, redirect_uri: redirectUri(), response_type: 'code', access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', scope: ['openid', 'email', ...GOOGLE_SCOPES[type]].join(' '), state });
  if (st.p === 'slack') return q('https://slack.com/oauth/v2/authorize', { client_id: creds.id, scope: 'chat:write,chat:write.public,channels:read', redirect_uri: redirectUri(), state });
  if (st.p === 'meta') return q('https://www.facebook.com/v21.0/dialog/oauth', { client_id: creds.id, redirect_uri: redirectUri(), state, response_type: 'code', scope: 'pages_show_list,pages_read_engagement,pages_manage_metadata,pages_manage_ads,leads_retrieval,business_management' });
  return q(`https://${st.s}/admin/oauth/authorize`, { client_id: creds.id, scope: 'read_customers,write_customers,read_orders,read_products', redirect_uri: redirectUri(), state });
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders() });
  const url = new URL(req.url);

  // ------------------------------------------------------------------ vendor redirects back here
  if (req.method === 'GET' && url.pathname.endsWith('/callback')) {
    const [payloadB64, sigB64] = (url.searchParams.get('state') ?? '').split('.');
    let st: State;
    try {
      if (!payloadB64 || !sigB64 || !sameBytes(await hmac(payloadB64), unb64u(sigB64))) throw new Error('bad');
      st = JSON.parse(new TextDecoder().decode(unb64u(payloadB64)));
      if (!UUID.test(st.c) || !NAMES[st.p] || !allowedOrigin(st.o) || Date.now() > st.e) throw new Error('bad');
    } catch {
      return errorResponse('This sign-in link is invalid or expired. Start again from Marbee.', 400);
    }
    if (url.searchParams.get('error')) return back(st.o, 'error', `${NAMES[st.p]} sign-in was cancelled`);
    try {
      const service = getServiceClient();
      const { data: row } = await service.from('connectors').select('id, tenant_id, connector_type, config').eq('id', st.c).maybeSingle();
      if (!row || PROVIDER[row.connector_type] !== st.p) return back(st.o, 'error', 'Connector not found');
      await assertTenantActive(service, row.tenant_id);
      const extra = await finish(st, url, row.id, row.connector_type);
      await service.from('connectors').update({ config: { ...(row.config ?? {}), ...extra } }).eq('id', row.id);
      return back(st.o, 'ok');
    } catch (e) {
      const msg = e instanceof Error ? e.message : '';
      console.error('connector-oauth callback', st.p, msg.slice(0, 200));
      return back(st.o, 'error', /^(Google|Slack|Facebook|Shopify)\b/.test(msg) ? msg : `Could not finish ${NAMES[st.p]} sign-in`);
    }
  }

  // ------------------------------------------------------------------ signed-in user actions
  if (req.method !== 'POST') return errorResponse('Method not allowed', 405);
  try {
    const user = await authenticateUser(req);
    if (rateLimited(`connector-oauth:${user.userId}`, 30)) return errorResponse('Too many requests — wait a minute', 429);
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    const id = String(body?.connector_id ?? '');
    if (!UUID.test(id)) return errorResponse('connector_id must be a UUID', 400);
    const { data: row } = await user.db.from('connectors').select('id, tenant_id, connector_type, config').eq('id', id).maybeSingle();
    if (!row) return errorResponse('Connector not found', 404);
    await requirePermission(user, row.tenant_id, 'connectors.manage', 'manage connectors');
    const p = PROVIDER[row.connector_type];
    if (!p) return errorResponse('This connector does not use one-click sign-in', 400);

    if (body?.action === 'start') {
      const origin = String(body?.origin ?? '');
      if (!allowedOrigin(origin)) return errorResponse('Origin not allowed', 400);
      const creds = appCreds(p);
      if (!creds) return errorResponse(`${NAMES[p]} sign-in is not set up on this server yet`, 400);
      const shop = String((row.config ?? {}).shop_domain ?? '').trim().toLowerCase();
      if (p === 'shopify' && !SHOP.test(shop)) return errorResponse('Enter your store address (your-store.myshopify.com) first', 400);
      const st: State = { p, c: row.id, u: user.userId, o: origin, e: Date.now() + STATE_TTL_MS, ...(p === 'shopify' ? { s: shop } : {}) };
      const payload = b64u(oauthEnc.encode(JSON.stringify({ ...st, n: crypto.randomUUID() })));
      return jsonResponse({ url: authorizeUrl(st, row.connector_type, creds, `${payload}.${b64u(await hmac(payload))}`) });
    }

    if (p === 'meta' && (body?.action === 'meta_pages' || body?.action === 'meta_select')) {
      const service = getServiceClient();
      const userToken = (await loadSecrets(service, row.id)).meta_user_token;
      if (!userToken) return errorResponse('Connect with Facebook first', 400);
      const acc = await graph('me/accounts', userToken, { fields: 'id,name,access_token', limit: '100' });
      const pages = (Array.isArray(acc.data) ? acc.data : []) as Array<{ id: string; name: string; access_token?: string }>;
      if (body.action === 'meta_pages') return jsonResponse({ pages: pages.map((x) => ({ id: String(x.id), name: String(x.name) })) });
      const page = pages.find((x) => String(x.id) === String(body.page_id ?? ''));
      if (!page?.access_token || !/^\d{5,25}$/.test(String(page.id))) return errorResponse('Page not found for this Facebook account', 404);
      await storeSecret(service, row.id, 'page_access_token', page.access_token);
      await service.from('connectors').update({ config: { ...(row.config ?? {}), page_id: String(page.id), page_name: String(page.name) } }).eq('id', row.id);
      const forms = await graph(`${page.id}/leadgen_forms`, page.access_token, { fields: 'id,name,status', limit: '100' });
      return jsonResponse({ forms: ((Array.isArray(forms.data) ? forms.data : []) as Array<Record<string, unknown>>).map((x) => ({ id: String(x.id), name: String(x.name), status: String(x.status ?? '') })) });
    }
    return errorResponse('Unknown action', 400);
  } catch (e) {
    if (e instanceof AuthError) return errorResponse(e.message, e.status);
    const msg = e instanceof Error ? e.message : '';
    if (msg.startsWith('Facebook:')) return errorResponse(msg, 502);
    console.error('connector-oauth', msg.slice(0, 200));
    return errorResponse('Internal error', 500);
  }
});
