// Step samples of server runs (D-037). After each step of a workflow succeeds, pipeline-run-worker keeps the
// first rows it produced in data-artifacts/<tenant>/samples/<job>/<step>.json (overwritten by the next run).
// Reading is limited to the tenant's own folder (sql/116).
import { supabase } from '@/lib/supabase';

export type SamplePart = { rows: Record<string, unknown>[]; total: number };
export type StepSample = {
  run_id: string;
  node_id: string;
  captured_at: string;
  default: SamplePart;
  branches: Record<string, SamplePart>;
  /** True when the run also saved every row of the step (<step>.all.gz), for Show Data "Load all". */
  has_all?: boolean;
};

/**
 * Every row a step produced in its last server run (default output and branches), from <step>.all.gz. Null when
 * there is none, or when it belongs to another run than expectRunId (a newer run is still writing).
 */
export async function fetchStepAllRows(
  tenantId: string,
  jobId: string,
  nodeId: string,
  expectRunId?: string,
): Promise<{ default: Record<string, unknown>[]; branches: Record<string, Record<string, unknown>[]> } | null> {
  if (!tenantId || !jobId || !nodeId) return null;
  const safeNode = nodeId.replace(/[^A-Za-z0-9_-]/g, '_');
  const { data: signed } = await supabase.storage.from(BUCKET).createSignedUrl(`${tenantId}/samples/${jobId}/${safeNode}.all.gz`, 60);
  if (!signed?.signedUrl) return null;
  const sep = signed.signedUrl.includes('?') ? '&' : '?';
  const res = await fetch(`${signed.signedUrl}${sep}v=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok || !res.body) return null;
  // Stored gzip-compressed and served as-is (no Content-Encoding), so unzip here.
  const text = await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).text();
  const all = JSON.parse(text) as { run_id?: string; default?: { rows?: Record<string, unknown>[] }; branches?: Record<string, { rows?: Record<string, unknown>[] }> };
  if (expectRunId && all.run_id && all.run_id !== expectRunId) return null;
  return {
    default: all.default?.rows ?? [],
    branches: Object.fromEntries(Object.entries(all.branches ?? {}).map(([k, v]) => [k, v.rows ?? []])),
  };
}

const BUCKET = 'data-artifacts';

/** Every step sample of a workflow, keyed by step id. Empty when the workflow has not run on the server yet. */
export async function fetchStepSamples(tenantId: string, jobId: string): Promise<Map<string, StepSample>> {
  const out = new Map<string, StepSample>();
  if (!tenantId || !jobId) return out;
  const folder = `${tenantId}/samples/${jobId}`;
  const { data: files } = await supabase.storage.from(BUCKET).list(folder, { limit: 200 });
  // Each file is overwritten by the next run under the same name, so storage.download() can return an old cached
  // copy (seen on dev: a sample from an earlier run after a newer one was saved). Read through short-lived signed
  // URLs with a fresh query string and no browser cache instead.
  const names = (files ?? []).filter((f) => f.name.endsWith('.json')).map((f) => `${folder}/${f.name}`);
  if (!names.length) return out;
  const { data: signed } = await supabase.storage.from(BUCKET).createSignedUrls(names, 60);
  const stamp = Date.now();
  const loaded = await Promise.all(
    (signed ?? []).map(async (u) => {
      if (!u.signedUrl) return null;
      try {
        const sep = u.signedUrl.includes('?') ? '&' : '?';
        const res = await fetch(`${u.signedUrl}${sep}v=${stamp}`, { cache: 'no-store' });
        if (!res.ok) return null;
        return (await res.json()) as StepSample;
      } catch {
        return null;
      }
    }),
  );
  for (const s of loaded) if (s?.node_id) out.set(s.node_id, s);
  return out;
}

/**
 * Rows reaching a step: the samples of the steps (and branch handles) with an edge into it. A step before it
 * that has not run since it was added has no sample; then the nearest earlier step that has one is used, so a
 * preview still shows real people (a step added in between may change them; the next run corrects it).
 */
export function inboundSampleRows(
  samples: Map<string, StepSample>,
  edges: Array<{ fromId: string; toId: string; fromHandle?: string | null }>,
  stepId: string,
): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  const seen = new Set<string>([stepId]);
  let frontier = edges.filter((x) => x.toId === stepId);
  while (frontier.length && !rows.length) {
    const next: typeof frontier = [];
    for (const e of frontier) {
      if (seen.has(e.fromId)) continue;
      seen.add(e.fromId);
      const s = samples.get(e.fromId);
      if (s) {
        const part = e.fromHandle ? s.branches?.[e.fromHandle] ?? s.default : s.default;
        rows.push(...(part?.rows ?? []));
      } else {
        next.push(...edges.filter((x) => x.toId === e.fromId));
      }
    }
    frontier = next;
  }
  return rows;
}
