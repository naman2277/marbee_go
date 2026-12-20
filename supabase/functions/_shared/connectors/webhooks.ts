// Inbound + outbound webhooks (D-060 connectors #1 and #2), and the provider signature schemes reused by
// Shopify, WooCommerce, Razorpay and Meta Lead Ads.
//
// Inbound (Marbee scheme): header `X-Marbee-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">`,
// event id in `X-Marbee-Event-Id` (or a configured body field). Events older/newer than the replay window are
// refused; the event id is deduplicated by the database (unique per connector).
//
// Outbound: the same scheme, so a receiver verifies Marbee with the same code. Delivery outcome is classified for
// the outbox: delivered, retry (5xx / 429 / timeout / network, with backoff) or dead (4xx, blocked, too large) → DLQ.

import { constantTimeEqual, hmacDigests } from '../webhook-sig.ts';
import { backoffMs, ConnectorError, getPath, httpCall, maskSecret, redact, str } from './core.ts';
import type { ConnectorType, Ctx, Row, TestResult } from './core.ts';

export const INBOUND_MAX_BYTES = 1024 * 1024;   // 1 MB per event
export const OUTBOUND_MAX_BYTES = 256 * 1024;   // 256 KB per delivery
export const REPLAY_WINDOW_S = 300;             // 5 minutes
export const OUTBOX_MAX_ATTEMPTS = 6;           // first try + 5 retries, then DLQ

export type Provider = 'marbee' | 'shopify' | 'woocommerce' | 'razorpay' | 'meta';

export type InboundRequest = { headers: Headers; rawBody: Uint8Array };
export type VerifiedEvent = { eventId: string; topic: string; payload: unknown; receivedAt: number };

const utf8Fatal = new TextDecoder('utf-8', { fatal: true });

function header(h: Headers, name: string): string {
  return (h.get(name) ?? '').trim();
}

export async function signMarbee(secret: string, body: string, unixSeconds: number): Promise<string> {
  const { hex } = await hmacDigests(secret, `${unixSeconds}.${body}`, 'SHA256');
  return `t=${unixSeconds},v1=${hex}`;
}

/**
 * Verify an inbound webhook. Throws ConnectorError: too_large, auth (bad/missing signature), replay (outside the
 * window), invalid_data (not UTF-8 JSON). Returns the event id the caller must deduplicate on.
 */
export async function verifyInbound(
  provider: Provider,
  req: InboundRequest,
  secret: string,
  nowMs: number,
  opts: { eventIdField?: string; windowS?: number } = {},
): Promise<VerifiedEvent> {
  if (!secret) throw new ConnectorError('config', 'This endpoint has no signing secret yet');
  if (req.rawBody.byteLength > INBOUND_MAX_BYTES) throw new ConnectorError('too_large', 'Event larger than 1 MB');
  let body: string;
  try {
    body = utf8Fatal.decode(req.rawBody);
  } catch {
    throw new ConnectorError('invalid_data', 'Body is not valid UTF-8');
  }
  const h = req.headers;
  let eventId = '';
  let topic = '';
  const windowS = opts.windowS ?? REPLAY_WINDOW_S;

  if (provider === 'marbee') {
    const sig = header(h, 'x-marbee-signature');
    const parts = Object.fromEntries(sig.split(',').map((p) => p.trim().split('=', 2) as [string, string]));
    const t = Number(parts.t);
    if (!sig || !Number.isFinite(t) || !parts.v1) throw new ConnectorError('auth', 'Missing or malformed X-Marbee-Signature');
    const { hex } = await hmacDigests(secret, `${t}.${body}`, 'SHA256');
    if (!constantTimeEqual(parts.v1.toLowerCase(), hex)) throw new ConnectorError('auth', 'Signature does not match');
    if (Math.abs(nowMs / 1000 - t) > windowS) throw new ConnectorError('replay', `Signed ${Math.round(Math.abs(nowMs / 1000 - t))}s away from now (window ${windowS}s)`);
    eventId = header(h, 'x-marbee-event-id');
    topic = header(h, 'x-marbee-topic');
  } else if (provider === 'shopify') {
    const { b64 } = await hmacDigests(secret, req.rawBody, 'SHA256');
    if (!constantTimeEqual(header(h, 'x-shopify-hmac-sha256'), b64)) throw new ConnectorError('auth', 'Shopify HMAC does not match');
    eventId = header(h, 'x-shopify-webhook-id') || header(h, 'x-shopify-event-id');
    topic = header(h, 'x-shopify-topic');
    const at = Date.parse(header(h, 'x-shopify-triggered-at'));
    if (Number.isFinite(at) && Math.abs(nowMs - at) / 1000 > Math.max(windowS, 3600)) throw new ConnectorError('replay', 'Shopify event too old');
  } else if (provider === 'woocommerce') {
    const { b64 } = await hmacDigests(secret, req.rawBody, 'SHA256');
    if (!constantTimeEqual(header(h, 'x-wc-webhook-signature'), b64)) throw new ConnectorError('auth', 'WooCommerce signature does not match');
    eventId = header(h, 'x-wc-webhook-delivery-id');
    topic = header(h, 'x-wc-webhook-topic');
  } else if (provider === 'razorpay') {
    const { hex } = await hmacDigests(secret, req.rawBody, 'SHA256');
    if (!constantTimeEqual(header(h, 'x-razorpay-signature').toLowerCase(), hex)) throw new ConnectorError('auth', 'Razorpay signature does not match');
    eventId = header(h, 'x-razorpay-event-id');
  } else if (provider === 'meta') {
    const { hex } = await hmacDigests(secret, req.rawBody, 'SHA256');
    const given = header(h, 'x-hub-signature-256').replace(/^sha256=/i, '').toLowerCase();
    if (!constantTimeEqual(given, hex)) throw new ConnectorError('auth', 'X-Hub-Signature-256 does not match');
  }

  let payload: unknown;
  try {
    payload = body ? JSON.parse(body) : null;
  } catch {
    throw new ConnectorError('invalid_data', 'Body is not valid JSON');
  }
  if (!eventId && opts.eventIdField) eventId = str(getPath(payload, opts.eventIdField));
  if (!eventId && provider === 'razorpay') eventId = str(getPath(payload, 'payload.payment.entity.id')) + ':' + str(getPath(payload, 'event'));
  if (!eventId && provider === 'meta') eventId = str(getPath(payload, 'entry[0].changes[0].value.leadgen_id'));
  if (!topic) topic = str(getPath(payload, 'event') || getPath(payload, 'type') || getPath(payload, 'topic'));
  if (!eventId) {
    // No id from the sender: derive one from the signed content, so an exact resend is still a duplicate.
    const { hex } = await hmacDigests('event-id', req.rawBody, 'SHA256');
    eventId = `sha256:${hex.slice(0, 32)}`;
  }
  return { eventId: eventId.slice(0, 200), topic: topic.slice(0, 100), payload, receivedAt: nowMs };
}

/** Meta's subscription handshake (GET ?hub.mode=subscribe&hub.verify_token=…&hub.challenge=…). */
export function metaHandshake(params: URLSearchParams, verifyToken: string): string | null {
  if (params.get('hub.mode') !== 'subscribe' || !verifyToken) return null;
  return constantTimeEqual(params.get('hub.verify_token') ?? '', verifyToken) ? params.get('hub.challenge') : null;
}

/** Turn an event payload into rows: the payload itself, or the array at `recordsPath`. */
export function eventRows(payload: unknown, recordsPath = ''): Row[] {
  const v = recordsPath ? getPath(payload, recordsPath) : payload;
  if (Array.isArray(v)) return v.filter((x) => x && typeof x === 'object') as Row[];
  return v && typeof v === 'object' ? [v as Row] : [];
}

// ---------------------------------------------------------------------------------------------- outbound

export type Delivery = { eventId: string; topic: string; payload: unknown; attempt: number };
export type DeliveryOutcome = { outcome: 'delivered' | 'retry' | 'dead'; status?: number; error?: string; retryInMs?: number };

export async function deliverOnce(ctx: Ctx, d: Delivery): Promise<DeliveryOutcome> {
  const url = str(ctx.config.url);
  const secret = ctx.secrets.signing_secret ?? '';
  const body = JSON.stringify(d.payload ?? null);
  if (new TextEncoder().encode(body).byteLength > OUTBOUND_MAX_BYTES) return { outcome: 'dead', error: 'Payload larger than 256 KB' };
  if (!url) return { outcome: 'dead', error: 'No URL configured' };
  const t = Math.floor(ctx.env.now() / 1000);
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'user-agent': 'Marbee-Webhooks/1',
    'x-marbee-event-id': d.eventId,
    'x-marbee-topic': d.topic,
    'x-marbee-attempt': String(d.attempt + 1),
  };
  if (secret) headers['x-marbee-signature'] = await signMarbee(secret, body, t);
  try {
    const res = await httpCall(ctx, { url, method: 'POST', headers, body }, { retries: 0 });
    return { outcome: 'delivered', status: res.status };
  } catch (e) {
    const err = e instanceof ConnectorError ? e : new ConnectorError('network', 'Could not connect');
    const error = redact(err.message, ctx.secrets);
    if (err.transient && d.attempt + 1 < OUTBOX_MAX_ATTEMPTS) {
      return { outcome: 'retry', status: err.status, error, retryInMs: err.retryAfterMs ?? Math.max(1000, backoffMs(d.attempt, 2000, 15 * 60_000)) };
    }
    return { outcome: 'dead', status: err.status, error };
  }
}

// ---------------------------------------------------------------------------------------------- types

export const webhookIn: ConnectorType = {
  key: 'webhook_in',
  version: '1.0.0',
  directions: ['pull'],
  secretKeys: ['signing_secret'],
  async test(ctx: Ctx): Promise<TestResult> {
    const s = ctx.secrets.signing_secret ?? '';
    const checks = [
      { label: 'Signing secret', ok: s.length >= 24, detail: s ? maskSecret(s) : 'Not set — rotate to create one' },
    ];
    // Self-check: sign and verify a sample event with the real code path.
    if (s) {
      const body = '{"ping":true}';
      const now = ctx.env.now();
      const headers = new Headers({ 'x-marbee-signature': await signMarbee(s, body, Math.floor(now / 1000)), 'x-marbee-event-id': 'test' });
      const okSig = await verifyInbound('marbee', { headers, rawBody: new TextEncoder().encode(body) }, s, now).then(() => true, () => false);
      checks.push({ label: 'Signature check', ok: okSig, detail: okSig ? 'Signed sample verified' : 'Sample failed to verify' });
    }
    const ok = checks.every((c) => c.ok);
    return { ok, checks, message: ok ? 'Endpoint ready to receive signed events' : checks.find((c) => !c.ok)!.detail ?? 'Not ready' };
  },
};

export const webhookOut: ConnectorType = {
  key: 'webhook_out',
  version: '1.0.0',
  directions: ['push'],
  secretKeys: ['signing_secret'],
  async test(ctx: Ctx): Promise<TestResult> {
    const r = await deliverOnce(ctx, { eventId: `test-${ctx.env.now()}`, topic: 'marbee.test', payload: { test: true }, attempt: OUTBOX_MAX_ATTEMPTS - 1 });
    const ok = r.outcome === 'delivered';
    return {
      ok,
      checks: [{ label: 'Signed test delivery', ok, detail: ok ? `HTTP ${r.status}` : r.error }],
      message: ok ? `Receiver accepted a signed test event (HTTP ${r.status})` : r.error ?? 'Delivery failed',
    };
  },
  async push(ctx: Ctx, rows: Row[], idempotencyKey: string) {
    const failed: Array<{ index: number; reason: string }> = [];
    let sent = 0;
    for (let i = 0; i < rows.length; i += 1) {
      const r = await deliverOnce(ctx, { eventId: `${idempotencyKey}:${i}`, topic: str(ctx.config.topic) || 'marbee.record', payload: rows[i], attempt: 0 });
      if (r.outcome === 'delivered') sent += 1;
      else failed.push({ index: i, reason: r.error ?? r.outcome });
    }
    return { sent, failed };
  },
};
