// The inbound webhook request handler (connector-hook edge function), with its database calls injected so the
// whole path — endpoint lookup, rate limit, size limit, signature, replay window, dedupe, enqueue — is tested in
// node. The edge function only wires real dependencies.

import { ConnectorError } from './core.ts';
import { INBOUND_MAX_BYTES, verifyInbound, metaHandshake, type Provider, type VerifiedEvent } from './webhooks.ts';

export type Endpoint = {
  connectorId: string;
  tenantId: string;
  provider: Provider;
  status: string;            // 'active' | 'paused' | 'draft' | …
  eventIdField?: string;
  verifyToken?: string;      // Meta handshake
};

export type HookDeps = {
  lookup: (endpointId: string) => Promise<Endpoint | null>;
  secret: (connectorId: string) => Promise<string>;         // opened signing secret ('' if none)
  allow: (key: string) => boolean;                          // rate limiter (per endpoint, per IP)
  /** Insert the event; returns false if (connector_id, event_id) already exists. Must be tenant-scoped. */
  record: (ep: Endpoint, ev: VerifiedEvent) => Promise<boolean>;
  now: () => number;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type HookReply = { status: number; body: Record<string, unknown> | string };

export async function handleHook(deps: HookDeps, method: string, endpointId: string, headers: Headers, rawBody: Uint8Array, params: URLSearchParams, ip: string): Promise<HookReply> {
  if (!UUID.test(endpointId)) return { status: 404, body: { error: 'Unknown endpoint' } };
  if (!deps.allow(`ip:${ip}`) || !deps.allow(`ep:${endpointId}`)) return { status: 429, body: { error: 'Too many requests' } };
  const ep = await deps.lookup(endpointId);
  // Same answer for unknown and paused endpoints: don't reveal which ids exist.
  if (!ep || ep.status !== 'active') return { status: 404, body: { error: 'Unknown endpoint' } };

  if (method === 'GET' && ep.provider === 'meta') {
    const challenge = metaHandshake(params, ep.verifyToken ?? '');
    return challenge === null ? { status: 403, body: { error: 'Verification failed' } } : { status: 200, body: challenge };
  }
  if (method !== 'POST') return { status: 405, body: { error: 'Method not allowed' } };
  if (rawBody.byteLength > INBOUND_MAX_BYTES) return { status: 413, body: { error: 'Event larger than 1 MB' } };

  let ev: VerifiedEvent;
  try {
    ev = await verifyInbound(ep.provider, { headers, rawBody }, await deps.secret(ep.connectorId), deps.now(), { eventIdField: ep.eventIdField });
  } catch (e) {
    const err = e instanceof ConnectorError ? e : new ConnectorError('invalid_data', 'Bad request');
    const status = err.code === 'auth' || err.code === 'replay' ? 401 : err.code === 'too_large' ? 413 : err.code === 'config' ? 409 : 400;
    return { status, body: { error: err.message } };
  }
  const fresh = await deps.record(ep, ev);
  return { status: 200, body: { ok: true, duplicate: !fresh, event_id: ev.eventId } };
}

/** Fixed-window limiter (per isolate). Good enough as a first line; the DB dedupe is the real guarantee. */
export function makeLimiter(max: number, windowMs: number, now: () => number = Date.now) {
  const hits = new Map<string, { n: number; at: number }>();
  return (key: string): boolean => {
    const t = now();
    const h = hits.get(key);
    if (!h || t - h.at >= windowMs) { hits.set(key, { n: 1, at: t }); return true; }
    h.n += 1;
    return h.n <= max;
  };
}
