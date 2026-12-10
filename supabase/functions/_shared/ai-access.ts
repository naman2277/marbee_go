// Which AI key a workspace uses, and charging AI credits: shared by ai-gateway and pipeline-run-worker (D-052).
// Moved here from ai-gateway unchanged in behaviour (D-018), so the app and workflows follow one set of rules:
//   1. the workspace's own sealed key (ai_engine_providers), else
//   2. Marbee's platform key from function secrets, charged against AI credits (D-015; a workspace without a
//      wallet is allowed while pre-billing).
// A custom base URL on a workspace key must be a public https/http address (SSRF guard, D-052).

import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { resolveProviderApiKey, type LlmProvider } from './llm.ts';
import { isSealed, last4, openSecret, sealSecret } from './secret-box.ts';
import { assertPublicHttpUrl } from './net-guard.ts';

export const AI_PROVIDERS: readonly LlmProvider[] = ['openai', 'gemini', 'claude', 'grok', 'deepseek', 'groq', 'openrouter', 'jev', 'custom_llm'];
export const AI_DEFAULT_MODEL: Record<string, string> = {
  openai: 'gpt-4o-mini', gemini: 'gemini-2.0-flash', claude: 'claude-3-5-haiku-latest', grok: 'grok-2-latest',
  deepseek: 'deepseek-chat', groq: 'llama-3.1-8b-instant', openrouter: 'openai/gpt-4o-mini', jev: 'jev-latest', custom_llm: 'gpt-4o-mini',
};

export class AiAccessError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export type AiAccess = {
  apiKey: string;
  provider: LlmProvider;
  model: string;
  baseUrl?: string;
  source: 'tenant_key' | 'platform';
};

/** The workspace's key for `wantProvider` (or its default), else the platform key. Throws AiAccessError. */
export async function resolveAiAccess(
  svc: SupabaseClient, tenantId: string, environment: string, wantProvider: LlmProvider | null, wantModel: string,
): Promise<AiAccess> {
  let q = svc.from('ai_engine_providers')
    .select('id, provider, model_name, api_key_encrypted, base_url, is_default')
    .eq('tenant_id', tenantId).eq('environment', environment).not('api_key_encrypted', 'is', null);
  if (wantProvider) q = q.eq('provider', wantProvider);
  const { data: rows } = await q.order('is_default', { ascending: false }).limit(20);
  const row = (rows ?? []).find((r) => !wantModel || r.model_name === wantModel) ?? (rows ?? [])[0];
  if (row?.api_key_encrypted) {
    let key: string | null = null;
    try {
      key = await openSecret(row.api_key_encrypted as string);
    } catch (e) {
      console.error('ai-access: could not open tenant key', e instanceof Error ? e.message : e);
      throw new AiAccessError(500, 'Stored AI key could not be decrypted — re-enter it in Settings → AI Engine');
    }
    if (key) {
      // Re-seal legacy plaintext keys on first use.
      if (!isSealed(row.api_key_encrypted as string)) {
        await svc.from('ai_engine_providers').update({ api_key_encrypted: await sealSecret(key), api_key_last4: last4(key) }).eq('id', row.id);
      }
      const baseUrl = (row.base_url as string) || undefined;
      if (baseUrl) {
        try { await assertPublicHttpUrl(baseUrl); } catch {
          throw new AiAccessError(400, 'The AI provider address in Settings → AI Engine is not a public address');
        }
      }
      const provider = row.provider as LlmProvider;
      return { apiKey: key, provider, model: wantModel || (row.model_name as string) || AI_DEFAULT_MODEL[provider] || 'gpt-4o-mini', baseUrl, source: 'tenant_key' };
    }
  }
  const provider = wantProvider ?? 'openai';
  const apiKey = resolveProviderApiKey(provider, null);
  if (!apiKey) throw new AiAccessError(503, 'No AI key is configured for this workspace');
  return { apiKey, provider, model: wantModel || AI_DEFAULT_MODEL[provider] || 'gpt-4o-mini', source: 'platform' };
}

/** Credits per AI call (rate card 'ai_generation'); 0 = not charged. */
export async function aiCreditsPerCall(svc: SupabaseClient): Promise<number> {
  const { data } = await svc.from('credit_rate_card').select('credits_per_unit').eq('service', 'ai_generation').maybeSingle();
  return Number((data as { credits_per_unit?: unknown } | null)?.credits_per_unit ?? 0) || 0;
}

/** Spendable credits, or null when the workspace has no wallet yet (pre-billing: allowed). */
export async function aiCreditBalance(svc: SupabaseClient, tenantId: string): Promise<number | null> {
  const { data } = await svc.from('credit_wallets').select('allowance_balance, topup_balance').eq('tenant_id', tenantId).maybeSingle();
  if (!data) return null;
  const w = data as { allowance_balance?: unknown; topup_balance?: unknown };
  return Math.max(0, Number(w.allowance_balance ?? 0)) + Number(w.topup_balance ?? 0);
}

/**
 * Charge `calls` AI calls. Idempotent per key. Returns how it went; throws AiAccessError(402) when the
 * workspace is out of credits. A ledger failure is logged and not charged (same as the gateway).
 */
export async function debitAiCredits(
  svc: SupabaseClient, tenantId: string, calls: number, idempotencyKey: string, metadata: Record<string, unknown>,
): Promise<'debited' | 'no_wallet' | 'not_metered'> {
  if (calls <= 0) return 'not_metered';
  const per = await aiCreditsPerCall(svc);
  if (per <= 0) return 'not_metered';
  const { data, error } = await svc.rpc('credit_debit', {
    p_tenant_id: tenantId, p_service: 'ai_generation', p_credits: per * calls, p_quantity: calls,
    p_transactional: false, p_idempotency_key: idempotencyKey, p_metadata: metadata,
  });
  if (error) {
    console.error('ai-access: credit_debit failed', error.message);
    return 'not_metered';
  }
  const r = data as { ok?: boolean; reason?: string } | null;
  if (r?.ok === false && r.reason === 'insufficient_credits') throw new AiAccessError(402, 'Not enough AI credits — top up in your Marbee plan');
  return r?.ok ? 'debited' : 'no_wallet';
}
