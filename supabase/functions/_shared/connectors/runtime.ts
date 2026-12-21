// Edge-runtime wiring for connectors (D-060): Deno env, sealed secrets, Storage files, SheetJS.
// Everything tenant-specific is read from the connector row with the service role; nothing comes from a request.
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { openSecret, sealSecret } from '../secret-box.ts';
import { ConnectorError, DEFAULT_LIMITS, maskSecret } from './core.ts';
import type { Ctx, Env, XlsxReader } from './core.ts';
import { denoResolver, guardUrlWith } from './guard.ts';
import { isSafeTenantPath } from './files.ts';

export const denoEnv: Env = {
  fetch: (input, init) => fetch(input, init),
  guardUrl: (u: string) => guardUrlWith(u, denoResolver),
  sleep: (ms: number) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now(),
};

export type ConnectorRow = {
  id: string; tenant_id: string; environment: string; name: string; connector_type: string; direction: string;
  config: Record<string, unknown>; mapping: unknown; status: string; sync_cursor: Record<string, unknown> | null;
  inbound_endpoint_id: string | null; last_test_ok: boolean | null;
};
export const CONNECTOR_COLS = 'id, tenant_id, environment, name, connector_type, direction, config, mapping, status, sync_cursor, inbound_endpoint_id, last_test_ok';

/** Seal any plaintext secrets the 160 trigger moved out of `config` (service role). */
export async function sealInbox(service: SupabaseClient): Promise<number> {
  const { data, error } = await service.rpc('connector_take_secret_inbox', { p_limit: 200 });
  if (error) throw new Error(`secret inbox: ${error.message}`);
  let n = 0;
  for (const row of (data ?? []) as Array<{ connector_id: string; key_path: string; value: unknown }>) {
    const plain = typeof row.value === 'string' ? row.value : JSON.stringify(row.value);
    const { error: e2 } = await service.rpc('connector_store_sealed', { p_connector: row.connector_id, p_key: row.key_path, p_sealed: await sealSecret(plain), p_hint: maskSecret(plain) });
    if (e2) throw new Error(`seal: ${e2.message}`);
    n += 1;
  }
  return n;
}

export async function storeSecret(service: SupabaseClient, connectorId: string, key: string, plaintext: string): Promise<string> {
  const hint = maskSecret(plaintext);
  const { error } = await service.rpc('connector_store_sealed', { p_connector: connectorId, p_key: key, p_sealed: await sealSecret(plaintext), p_hint: hint });
  if (error) throw new Error(`seal: ${error.message}`);
  return hint;
}

export async function loadSecrets(service: SupabaseClient, connectorId: string): Promise<Record<string, string>> {
  const { data, error } = await service.from('connector_secrets').select('key_path, sealed').eq('connector_id', connectorId);
  if (error) throw new Error(`secrets: ${error.message}`);
  const out: Record<string, string> = {};
  for (const r of (data ?? []) as Array<{ key_path: string; sealed: string }>) {
    const v = await openSecret(r.sealed);
    // "auth.api_key" (nested, from the scrub) and "api_key" both resolve to the short name the SDK uses.
    if (v !== null) out[r.key_path.split('.').pop()!] = v;
  }
  return out;
}

let xlsxMod: XlsxReader | null = null;
async function xlsx(): Promise<XlsxReader> {
  // deno-lint-ignore no-explicit-any
  if (!xlsxMod) xlsxMod = (await import('https://esm.sh/xlsx@0.18.5')) as any as XlsxReader;
  return xlsxMod;
}

/** Marbee-level credentials an app login needs (env only, never stored per tenant). Redaction covers them too. */
function withPlatformSecrets(s: Record<string, string>, config: Record<string, unknown> = {}): Record<string, string> {
  const out = { ...s };
  // Connected through Marbee's own Meta / Shopify app: that app's secret signs API calls and webhooks.
  if (config.connected_via === 'meta' && !s.signing_secret) { const k = Deno.env.get('META_APP_SECRET'); if (k) out.signing_secret = k; }
  if (config.connected_via === 'shopify' && !s.signing_secret) { const k = Deno.env.get('SHOPIFY_CLIENT_SECRET'); if (k) out.signing_secret = k; }
  if (s.refresh_token) {
    const id = Deno.env.get('GOOGLE_OAUTH_CLIENT_ID'), secret = Deno.env.get('GOOGLE_OAUTH_CLIENT_SECRET');
    if (id && secret) { out.oauth_client_id = id; out.oauth_client_secret = secret; }
    const dev = Deno.env.get('GOOGLE_ADS_DEVELOPER_TOKEN');
    if (dev) out.ads_developer_token = dev;
  }
  return out;
}

export async function buildCtx(service: SupabaseClient, c: ConnectorRow, opts: { needsXlsx?: boolean } = {}): Promise<Ctx> {
  return {
    env: denoEnv,
    config: c.config ?? {},
    secrets: withPlatformSecrets(await loadSecrets(service, c.id), c.config ?? {}),
    limits: DEFAULT_LIMITS,
    tenantId: c.tenant_id,
    xlsx: opts.needsXlsx ? await xlsx() : undefined,
    files: {
      read: async (path: string) => {
        if (!isSafeTenantPath(c.tenant_id, path)) throw new ConnectorError('blocked', 'File is outside this workspace');
        const { data, error } = await service.storage.from('files').download(path);
        if (error || !data) throw new ConnectorError('not_found', 'File not found in storage');
        if (data.size > DEFAULT_LIMITS.maxBytes) throw new ConnectorError('too_large', 'File larger than 20 MB');
        return new Uint8Array(await data.arrayBuffer());
      },
    },
  };
}

export function randomSecret(prefix = 'whsec_'): string {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return prefix + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}
