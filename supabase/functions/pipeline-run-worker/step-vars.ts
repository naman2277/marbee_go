// Workspace variables in workflow steps (D-046, plan D-044 S2).
//
// Webhook and HTTP Request settings may use {{vars.NAME}}: a global variable from
// Settings → API → Encryption & variables (sql/62, sealed on the server since SEC-05 / D-019).
// Rules, because anyone who can edit a workflow chooses where a call goes:
//   • only variables whose scopes include Workflows (or Everywhere) resolve — the admin opts in per variable;
//   • Secret variables resolve in Headers only (and as the webhook signing key), never in the URL, query or
//     body, so they don't end up in someone's access logs or in a payload;
//   • encryption keys never resolve;
//   • values are never logged, stored on rows, or put in error messages.

import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { loadVariablePlaintext } from '../_shared/global-vars.ts';

export type StepVars = Map<string, { kind: string; value: string }>;

/** Loader signature (the real one reads global_variables and opens sealed values). */
export type VarLoader = (
  svc: SupabaseClient, tenantId: string, environment: string, name: string, scope: 'workflows',
) => Promise<{ kind: string; plaintext: string } | null>;

const VAR_REF = /\{\{\s*vars\.([A-Za-z0-9_]{1,64})\s*\}\}/g;

/** Variable names referenced as {{vars.NAME}} in the given texts, each once. */
export function varRefs(...texts: string[]): string[] {
  const out = new Set<string>();
  for (const t of texts) for (const m of t.matchAll(VAR_REF)) out.add(m[1]);
  return [...out];
}

const WHERE = 'Settings → API → Encryption & variables';

/**
 * Load the variables a step uses. `headerTexts` may use secrets; `otherTexts` (URL, query, body) may not.
 * `signingKey` is a variable name that must be a Secret. Throws a readable error naming the variable only.
 */
export async function loadStepVars(
  svc: SupabaseClient,
  tenantId: string,
  environment: string,
  use: { headerTexts: string[]; otherTexts: string[]; signingKey?: string },
  loader: VarLoader = loadVariablePlaintext as VarLoader,
): Promise<StepVars> {
  const inOther = new Set(varRefs(...use.otherTexts));
  const names = new Set([...varRefs(...use.headerTexts), ...inOther, ...(use.signingKey ? [use.signingKey] : [])]);
  const vars: StepVars = new Map();
  for (const name of names) {
    const v = await loader(svc, tenantId, environment, name, 'workflows');
    if (!v) throw new Error(`Variable {{vars.${name}}} was not found, has no value, or is not allowed in workflows (${WHERE}: add Workflows to its scopes)`);
    if (v.kind === 'encryption_key') throw new Error(`{{vars.${name}}} is an encryption key and can't be used in a workflow step`);
    if (v.kind === 'secret' && inOther.has(name)) throw new Error(`{{vars.${name}}} is a secret: use it only in Headers, not in the URL, query params or body`);
    if (name === use.signingKey && v.kind !== 'secret') throw new Error(`Signing key ${name} must be a Secret variable (${WHERE})`);
    vars.set(name, { kind: v.kind, value: v.plaintext });
  }
  return vars;
}

/** Replace {{vars.NAME}} with loaded values (missing names were refused by loadStepVars). */
export function fillVars(text: string, vars: StepVars): string {
  if (!vars.size || !text.includes('vars.')) return text;
  return text.replace(VAR_REF, (m, name: string) => vars.get(name)?.value ?? m);
}

/** HMAC-SHA256 signature headers for a webhook body: X-Marbee-Timestamp and X-Marbee-Signature: sha256=<hex>. */
export async function signatureHeaders(secret: string, body: string, nowSec = Math.floor(Date.now() / 1000)): Promise<Record<string, string>> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${nowSec}.${body}`)));
  const hex = Array.from(sig, (b) => b.toString(16).padStart(2, '0')).join('');
  return { 'X-Marbee-Timestamp': String(nowSec), 'X-Marbee-Signature': `sha256=${hex}` };
}
