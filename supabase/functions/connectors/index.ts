// Connectors API for signed-in users (D-060). Replaces connector-test for the new module.
//
//   POST { action: 'save_secrets', connector_id, secrets: { key: value } }   → { hints }   (write-only, never echoed)
//   POST { action: 'test', connector_id }                                    → { ok, checks, message, health }
//   POST { action: 'discover', connector_id }                                → { columns }
//   POST { action: 'rotate_inbound_secret', connector_id }                   → { secret (shown once), endpoint_url }
//   POST { action: 'sync_now', connector_id }                                → { queued }
//
// The caller's JWT is verified; the connector is read AS THE CALLER (RLS: same workspace) and connectors.manage
// is required. Tenant, config and secrets always come from the database row, never from the request body.
import { serve } from 'https://deno.land/std@0.208.0/http/server.ts';
import { AuthError, authenticateUser, requirePermission } from '../_shared/auth.ts';
import { corsHeaders, errorResponse, getServiceClient, jsonResponse } from '../_shared/supabase.ts';
import { rateLimited } from '../_shared/ingest-auth.ts';
import { assertTenantActive } from '../_shared/tenant-guard.ts';
import { connectorType } from '../_shared/connectors/registry.ts';
import { redact } from '../_shared/connectors/core.ts';
import { buildCtx, CONNECTOR_COLS, randomSecret, sealInbox, storeSecret, type ConnectorRow } from '../_shared/connectors/runtime.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SECRET_KEY = /^[a-z][a-z0-9_]{1,40}$/;

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders() });
  if (req.method !== 'POST') return errorResponse('Method not allowed', 405);
  try {
    const user = await authenticateUser(req);
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object') return errorResponse('JSON body required', 400);
    const id = String(body.connector_id ?? '');
    if (!UUID.test(id)) return errorResponse('connector_id must be a UUID', 400);
    if (rateLimited(`connectors:${user.userId}`, 30)) return errorResponse('Too many requests — wait a minute', 429);

    // Read as the caller: RLS returns the row only inside the caller's workspaces.
    const { data: row, error } = await user.db.from('connectors').select(CONNECTOR_COLS).eq('id', id).maybeSingle();
    if (error || !row) return errorResponse('Connector not found', 404);
    const c = row as ConnectorRow;
    await requirePermission(user, c.tenant_id, 'connectors.manage', 'manage connectors');
    const service = getServiceClient();
    await assertTenantActive(service, c.tenant_id);
    await sealInbox(service).catch((e) => console.error('sealInbox', e instanceof Error ? e.message : e));

    const type = connectorType(c.connector_type);
    const action = String(body.action ?? '');

    if (action === 'save_secrets') {
      const secrets = body.secrets as Record<string, unknown> | undefined;
      if (!secrets || typeof secrets !== 'object') return errorResponse('secrets required', 400);
      const allowed = new Set(type?.secretKeys ?? []);
      const hints: Record<string, string> = {};
      for (const [k, v] of Object.entries(secrets)) {
        if (!SECRET_KEY.test(k) || (allowed.size && !allowed.has(k))) return errorResponse(`Unknown secret "${k.slice(0, 40)}"`, 400);
        if (typeof v !== 'string' || !v.trim() || v.length > 16_384) return errorResponse(`Secret "${k}" must be 1–16384 characters`, 400);
        hints[k] = await storeSecret(service, c.id, k, v.trim());
      }
      return jsonResponse({ hints });
    }

    if (action === 'rotate_inbound_secret') {
      if (!['webhook_in', 'webhook', 'shopify', 'woocommerce', 'razorpay', 'meta_leads'].includes(c.connector_type)) return errorResponse('Not an inbound connector', 400);
      const secret = randomSecret();
      await storeSecret(service, c.id, 'signing_secret', secret);
      const url = `${Deno.env.get('SUPABASE_URL')}/functions/v1/connector-hook/${c.inbound_endpoint_id}`;
      return jsonResponse({ secret, endpoint_url: url, note: 'Copy the secret now; it is not shown again.' });
    }

    if (action === 'sync_now') {
      const { data, error: e } = await user.db.rpc('connector_request_sync', { p_connector: c.id });
      if (e) return errorResponse(e.message.replace(/^.*?: /, ''), 400);
      return jsonResponse({ queued: data === true });
    }

    if (!type) return errorResponse(`"${c.connector_type}" is not available yet`, 400);
    const ctx = await buildCtx(service, c, { needsXlsx: /\.(xlsx|xlsm|xls)$/i.test(String(c.config?.file_path ?? '')) });

    if (action === 'test') {
      const t0 = Date.now();
      const r = await type.test(ctx);
      const message = redact(r.message, ctx.secrets);
      const checks = r.checks.map((x) => ({ ...x, detail: x.detail ? redact(x.detail, ctx.secrets) : x.detail }));
      const { data: health, error: e } = await service.rpc('connector_record_test', {
        p_connector: c.id, p_ok: r.ok, p_code: r.code ?? null, p_message: message, p_checks: checks, p_latency_ms: Date.now() - t0,
      });
      if (e) throw new Error(e.message);
      return jsonResponse({ ok: r.ok, message, checks, health });
    }

    if (action === 'discover') {
      if (!type.discover) return errorResponse('This connector has no source columns to discover', 400);
      try {
        return jsonResponse({ columns: await type.discover(ctx) });
      } catch (e) {
        return errorResponse(redact(e instanceof Error ? e.message : 'Discover failed', ctx.secrets), 400);
      }
    }
    return errorResponse('Unknown action', 400);
  } catch (e) {
    if (e instanceof AuthError) return errorResponse(e.message, e.status);
    console.error('connectors unhandled', e instanceof Error ? e.message : e);
    return errorResponse('Internal error', 500);
  }
});
