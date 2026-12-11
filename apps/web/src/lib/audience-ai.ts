// Build with AI for audiences: client for the `audience-ai` edge function (D-054 increment 5).
// The server builds the catalog, calls the model with the workspace's key or AI credits, keeps only names that
// exist, and has the engine check and count the result. The answer is plain builder rows (filter_json).
import { invokeFunction } from './functions';
import type { FilterRoot } from './schema-filters';

export type ServerAiPreview = {
  ok: true;
  count: number;
  exact: boolean;
  total_profiles?: number;
  reachable?: Record<string, number>;
};

export type ServerAiAudience = {
  name: string;
  description: string;
  understood: string;
  filter: FilterRoot;
  lines: string[];
  unresolved: string[];
  rowCount: number;
  preview: ServerAiPreview | null;
  source: 'tenant_key' | 'platform';
  model: string;
};

export type ServerAiResult = { ok: true; data: ServerAiAudience } | { ok: false; error: string };

/** Ask the server to build (or, with `current`, change) an audience from a description. */
export async function buildAudienceWithAi(opts: {
  tenantId: string;
  environment: string;
  prompt: string;
  current?: FilterRoot | null;
}): Promise<ServerAiResult> {
  const res = await invokeFunction<ServerAiAudience>('audience-ai', {
    tenant_id: opts.tenantId,
    environment: opts.environment,
    prompt: opts.prompt,
    current: opts.current ?? null,
  });
  if (res.ok && res.data && res.data.filter?.type === 'group') return { ok: true, data: res.data };
  return { ok: false, error: res.ok ? 'The AI returned nothing usable' : (res.error ?? 'The AI is not available') };
}

export { irToFilterRoot } from './audience-ai-rows.ts';
