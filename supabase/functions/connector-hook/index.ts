// Public inbound webhook receiver for connectors (D-060 #1, and Shopify / Woo / Razorpay / Meta later).
//
//   POST /functions/v1/connector-hook/<inbound_endpoint_id>    (GET for Meta's subscription handshake)
//
// No JWT: the caller proves itself with the endpoint's signature (per-endpoint sealed secret), within a 5-minute
// replay window; events are deduped per connector; per-IP and per-endpoint rate limits; 1 MB body cap. The
// endpoint id decides the connector AND the tenant (connector_endpoint / connector_record_inbound) — nothing in
// the request can pick another workspace. All logic lives in _shared/connectors/hook-handler.ts (tested in node).
import { serve } from 'https://deno.land/std@0.208.0/http/server.ts';
import { getServiceClient } from '../_shared/supabase.ts';
import { clientIp } from '../_shared/ingest-auth.ts';
import { openSecret } from '../_shared/secret-box.ts';
import { handleHook, makeLimiter, type Endpoint } from '../_shared/connectors/hook-handler.ts';
import { INBOUND_MAX_BYTES, type Provider } from '../_shared/connectors/webhooks.ts';

const allow = makeLimiter(120, 60_000);
const PROVIDER: Record<string, Provider> = { webhook_in: 'marbee', webhook: 'marbee', shopify: 'shopify', woocommerce: 'woocommerce', razorpay: 'razorpay', meta_leads: 'meta' };

serve(async (req) => {
  const service = getServiceClient();
  const endpointId = new URL(req.url).pathname.split('/').filter(Boolean).pop() ?? '';
  const len = Number(req.headers.get('content-length') ?? '0');
  if (len > INBOUND_MAX_BYTES) return new Response(JSON.stringify({ error: 'Event larger than 1 MB' }), { status: 413, headers: { 'content-type': 'application/json' } });
  const raw = new Uint8Array(await req.arrayBuffer().catch(() => new ArrayBuffer(0)));
  let ep: Endpoint | null = null;
  const reply = await handleHook({
    lookup: async (id) => {
      const { data } = await service.rpc('connector_endpoint', { p_endpoint: id });
      const row = (data ?? [])[0] as { connector_id: string; tenant_id: string; connector_type: string; status: string; config: Record<string, unknown> } | undefined;
      if (!row || !PROVIDER[row.connector_type]) return null;
      ep = { connectorId: row.connector_id, tenantId: row.tenant_id, provider: PROVIDER[row.connector_type], status: row.status,
        eventIdField: typeof row.config?.event_id_field === 'string' ? row.config.event_id_field : undefined };
      // Meta's GET handshake is checked before the signing secret is loaded, so the verify token is read here.
      if (ep.provider === 'meta') {
        const { data: vt } = await service.from('connector_secrets').select('sealed').eq('connector_id', row.connector_id).eq('key_path', 'verify_token').maybeSingle();
        ep.verifyToken = vt ? (await openSecret((vt as { sealed: string }).sealed)) ?? '' : '';
      }
      return ep;
    },
    secret: async (connectorId) => {
      const { data } = await service.from('connector_secrets').select('key_path, sealed').eq('connector_id', connectorId);
      const rows = (data ?? []) as Array<{ key_path: string; sealed: string }>;
      const s = rows.find((r) => r.key_path === 'signing_secret' || r.key_path.endsWith('.signing_secret'));
      return s ? (await openSecret(s.sealed)) ?? '' : '';
    },
    allow,
    record: async (e, ev) => {
      const { data, error } = await service.rpc('connector_record_inbound', { p_endpoint: endpointId, p_event_id: ev.eventId, p_topic: ev.topic, p_payload: ev.payload ?? null });
      if (error) throw new Error(error.message);
      void e;
      return data === true;
    },
    now: () => Date.now(),
  }, req.method, endpointId, req.headers, raw, new URL(req.url).searchParams, clientIp(req));
  const isText = typeof reply.body === 'string';
  return new Response(isText ? (reply.body as string) : JSON.stringify(reply.body), { status: reply.status, headers: { 'content-type': isText ? 'text/plain' : 'application/json' } });
});
