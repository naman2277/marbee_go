// RTM engine public API + worker (D-045). Deploy with JWT verification OFF — every route authenticates here.
//
//   POST /functions/v1/rtm-events/v1/events/trigger   source API key (X-Api-Key or Authorization: Bearer mrb_…)
//   GET  /functions/v1/rtm-events/v1/events/{id}      same key; status of an eventId or referenceId
//   POST /functions/v1/rtm-events/worker               X-Rtm-Worker-Key = RTM_WORKER_SECRET (pg_net from rtm_worker_tick)
//   POST /functions/v1/rtm-events/console/test         signed-in member JWT; { tenant_id, environment, event }
//
// Tenant + environment come ONLY from the verified key (or, for console tests, from a membership the database
// checks as the caller). The raw key never reaches the database: we send its SHA-256.
// After a 202 the event is processed in the background (EdgeRuntime.waitUntil); the cron worker is the safety net.
//
// IP allowlist (sql/135): after the key is recognised and BEFORE the body is read, the caller's IP must be in the
// source's ranges (if it has any). The IP comes only from the header named by RTM_TRUSTED_IP_HEADER (verified per
// platform — see docs/cpo/specs/2026-12-rtm-engine.md §5.3.1); never from the caller-controlled left of X-Forwarded-For.
// Unset → no trusted IP → sources WITH an allowlist fail closed; sources without one are unaffected.
// RTM_IP_DEBUG=1 logs the candidate headers once per isolate (for that verification only — IPs are personal data).
import { serve } from 'https://deno.land/std@0.208.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';
import { getServiceClient } from '../_shared/supabase.ts';
import { constantTimeEqual } from '../_shared/webhook-sig.ts';
import { MAX_BODY_BYTES, validateEnvelope } from '../_shared/rtm-engine/validate.ts';
import { maskPayload } from '../_shared/rtm-engine/mask.ts';
import { processEvents } from '../_shared/rtm-engine/process.ts';
import { asStrategy, trustedClientIp } from '../_shared/rtm-engine/ip.ts';
import { createIpGate } from '../_shared/rtm-engine/ip-gate.ts';

const KEY_RE = /^mrb_(live|test)_[A-Za-z0-9_-]{20,80}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INTERNAL = ['http', 'process', 'event_uuid', 'tenant_id', 'environment', 'source_id', 'retry_after'];

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-api-key',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

function json(body: unknown, status = 200, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status, headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extra },
  });
}

function fail(status: number, code: string, message: string, more: Record<string, unknown> = {}) {
  return json({ success: false, error: { code, message, ...more } }, status);
}

/** SQL result → HTTP response, dropping internal fields. */
function fromSql(r: Record<string, unknown>) {
  const status = typeof r.http === 'number' ? r.http : 500;
  const body: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(r)) if (!INTERNAL.includes(k)) body[k] = v;
  const headers: Record<string, string> = {};
  if (typeof r.retry_after === 'number') { headers['Retry-After'] = String(r.retry_after); body.retryAfter = r.retry_after; }
  return json(body, status, headers);
}

async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function presentedKey(req: Request): string | null {
  const h = req.headers.get('x-api-key')?.trim();
  if (h) return h;
  const a = req.headers.get('authorization') ?? '';
  return a.startsWith('Bearer mrb_') ? a.slice(7).trim() : null;
}

async function readJson(req: Request): Promise<{ ok: true; body: unknown } | { ok: false; res: Response }> {
  const len = Number(req.headers.get('content-length') ?? '0');
  if (len > MAX_BODY_BYTES) return { ok: false, res: fail(413, 'PAYLOAD_TOO_LARGE', 'Request body is larger than 64 KB') };
  const buf = new Uint8Array(await req.arrayBuffer());
  if (buf.byteLength > MAX_BODY_BYTES) return { ok: false, res: fail(413, 'PAYLOAD_TOO_LARGE', 'Request body is larger than 64 KB') };
  try {
    return { ok: true, body: JSON.parse(new TextDecoder().decode(buf)) };
  } catch {
    return { ok: false, res: fail(400, 'INVALID_JSON', 'Body is not valid JSON') };
  }
}

// deno-lint-ignore no-explicit-any
const runInBackground = (p: Promise<unknown>) => { try { (globalThis as any).EdgeRuntime?.waitUntil?.(p); } catch { /* sync fallback below */ } };

const ipGate = createIpGate({ background: runInBackground });
const IP_STRATEGY = asStrategy(Deno.env.get('RTM_TRUSTED_IP_HEADER'));
let ipDebugLogged = false;

function clientIp(req: Request): string | null {
  if (!ipDebugLogged && Deno.env.get('RTM_IP_DEBUG') === '1') {
    ipDebugLogged = true;
    const h = (n: string) => req.headers.get(n);
    console.log('rtm ip debug', JSON.stringify({ strategy: IP_STRATEGY, 'x-forwarded-for': h('x-forwarded-for'), 'x-real-ip': h('x-real-ip'),
      'cf-connecting-ip': h('cf-connecting-ip'), 'true-client-ip': h('true-client-ip'), forwarded: h('forwarded') }));
  }
  return trustedClientIp(req.headers, IP_STRATEGY);
}

/** Key known + caller IP allowed for its source? Runs before the body is touched. */
async function gateRequest(req: Request, keyHash: string): Promise<{ ok: true; ip: string | null } | { ok: false; res: Response }> {
  const ip = clientIp(req);
  const d = await ipGate.check(getServiceClient(), keyHash, ip);
  if (d.ok) return { ok: true, ip };
  if (d.status === 401) return { ok: false, res: fail(401, 'UNAUTHORIZED', 'Missing, invalid, expired or revoked API key') };
  // Generic on purpose: never echo the allowlist or the IP we saw.
  return { ok: false, res: fail(403, 'IP_NOT_ALLOWED', 'Requests from this network are not allowed for this source', { retryable: false }) };
}

async function trigger(req: Request) {
  const key = presentedKey(req);
  if (!key || !KEY_RE.test(key)) return fail(401, 'UNAUTHORIZED', 'Missing, invalid, expired or revoked API key');
  const keyHash = await sha256Hex(key);
  const g = await gateRequest(req, keyHash);
  if (!g.ok) return g.res;
  const parsed = await readJson(req);
  if (!parsed.ok) return parsed.res;
  const env = validateEnvelope(parsed.body);
  if (!env.ok) return fail(400, env.code, env.code === 'MISSING_FIELD' ? 'A required field is missing' : 'A field is invalid', { fields: env.errors });

  const db = getServiceClient();
  const { data, error } = await db.rpc('rtm_ingest_event_ip', {
    p_key_hash: keyHash, p_envelope: env.value, p_masked: maskPayload(env.value.payload), p_client_ip: g.ip,
  });
  if (error || !data) {
    console.error('rtm_ingest_event failed', error?.message);
    return fail(500, 'INTERNAL_ERROR', 'Could not accept the event; it is safe to retry with the same eventId', { retryable: true });
  }
  const r = data as Record<string, unknown>;
  if (r.process === true && typeof r.event_uuid === 'string') {
    runInBackground(processEvents(db, { eventId: r.event_uuid, limit: 1 }).catch((e) => console.error('rtm fast path', e)));
  }
  return fromSql(r);
}

async function status(req: Request, ref: string) {
  const key = presentedKey(req);
  if (!key || !KEY_RE.test(key)) return fail(401, 'UNAUTHORIZED', 'Missing, invalid, expired or revoked API key');
  const keyHash = await sha256Hex(key);
  const g = await gateRequest(req, keyHash);
  if (!g.ok) return g.res;
  const { data, error } = await getServiceClient().rpc('rtm_api_event_status', { p_key_hash: keyHash, p_ref: ref.slice(0, 200) });
  if (error || !data) return fail(500, 'INTERNAL_ERROR', 'Could not read the event status', { retryable: true });
  return fromSql(data as Record<string, unknown>);
}

async function worker(req: Request) {
  const secret = Deno.env.get('RTM_WORKER_SECRET') ?? '';
  const given = req.headers.get('x-rtm-worker-key') ?? '';
  if (secret.length < 32 || !constantTimeEqual(given, secret)) return fail(401, 'UNAUTHORIZED', 'Worker key required');
  const db = getServiceClient();
  const started = Date.now();
  const total = { claimed: 0, completed: 0, retried: 0, dead: 0, errors: [] as string[] };
  // Drain in batches for up to ~40 s; the next tick (10 s) picks up anything left.
  while (Date.now() - started < 40_000) {
    const s = await processEvents(db, { limit: 25 });
    total.claimed += s.claimed; total.completed += s.completed; total.retried += s.retried; total.dead += s.dead;
    total.errors.push(...s.errors.slice(0, 10));
    if (s.claimed < 25) break;
  }
  if (total.errors.length) console.error('rtm worker errors', total.errors.slice(0, 20));
  return json({ ok: true, ...total, errors: total.errors.length });
}

async function consoleTest(req: Request) {
  const auth = req.headers.get('authorization') ?? '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token || token.startsWith('mrb_')) return fail(401, 'UNAUTHORIZED', 'Sign in to send test events');
  const userDb = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_ANON_KEY') ?? '', {
    global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: u, error: ue } = await userDb.auth.getUser(token);
  if (ue || !u?.user) return fail(401, 'UNAUTHORIZED', 'Session is invalid or expired');

  const parsed = await readJson(req);
  if (!parsed.ok) return parsed.res;
  const b = parsed.body as { tenant_id?: unknown; environment?: unknown; event?: unknown };
  if (typeof b?.tenant_id !== 'string' || !UUID_RE.test(b.tenant_id)) return fail(400, 'INVALID_FIELD', 'tenant_id must be a UUID');
  if (b.environment !== undefined && (typeof b.environment !== 'string' || !/^[a-z_]{2,20}$/.test(b.environment))) {
    return fail(400, 'INVALID_FIELD', 'environment must be a lower-case workspace environment name');
  }
  const environment = (b.environment as string | undefined) ?? 'production';
  const env = validateEnvelope(b.event);
  if (!env.ok) return fail(400, env.code, 'The test event is invalid', { fields: env.errors });

  // Runs AS the member: rtm_console_accept checks membership + journeys.publish in the database.
  const { data, error } = await userDb.rpc('rtm_console_accept', {
    p_tenant_id: b.tenant_id, p_environment: environment, p_envelope: env.value, p_masked: maskPayload(env.value.payload),
  });
  if (error) return fail(/denied|permission/i.test(error.message) ? 403 : 400, 'REJECTED', error.message);
  const r = data as Record<string, unknown>;
  if (r?.process === true && typeof r.event_uuid === 'string') {
    // Process now (not in the background) so the console can show the result straight away.
    await processEvents(getServiceClient(), { eventId: r.event_uuid, limit: 1 });
  }
  return fromSql(r);
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const path = new URL(req.url).pathname.replace(/^.*\/rtm-events/, '').replace(/\/+$/, '') || '/';
  try {
    if (req.method === 'POST' && (path === '/worker' || req.headers.has('x-rtm-worker-key'))) return await worker(req);
    if (req.method === 'POST' && (path === '/v1/events/trigger' || path === '/')) return await trigger(req);
    const m = path.match(/^\/v1\/events\/([^/]+)$/);
    if (req.method === 'GET' && m) {
      let ref: string;
      try { ref = decodeURIComponent(m[1]); } catch { return fail(400, 'INVALID_FIELD', 'The event id in the URL is not valid'); }
      return await status(req, ref);
    }
    if (req.method === 'POST' && path === '/console/test') return await consoleTest(req);
    return fail(404, 'NOT_FOUND', 'Unknown route. Use POST /v1/events/trigger or GET /v1/events/{eventId}');
  } catch (e) {
    console.error('rtm-events unhandled', e);
    return fail(500, 'INTERNAL_ERROR', 'Unexpected error; it is safe to retry with the same eventId', { retryable: true });
  }
});
