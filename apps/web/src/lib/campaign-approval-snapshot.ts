/* ================================================================
   What a campaign approval covers (D-029 Phase B), computed in the app.

   KEEP IN SYNC with supabase/functions/pipeline-run-worker/approval.ts
   (+ parseGraph in graph.ts). The worker recomputes this snapshot from the
   graph it executes and refuses to send when it differs from the approved
   one. apps/web/tests/campaign-approval.test.ts checks both give the same
   output. Pure, no runtime imports (node --test loads it directly).
   ================================================================ */

export type ApprovalKind = 'content' | 'targeting';

type GNode = { id: string; type: string; label: string; config: Record<string, unknown>; disabled: boolean };
type GEdge = { source: string; target: string; sourceHandle: string | null };
export type SnapshotGraph = { nodes: GNode[]; edges: GEdge[] };

const LEGACY_TYPE: Record<string, string> = { transform: 'transform_map', sql: 'source_query' };
const norm = (t: string) => LEGACY_TYPE[t] ?? t;

/** Same parsing as the worker's parseGraph (React Flow nodes/edges, or legacy steps[]). */
export function parseWorkflowGraph(raw: unknown): SnapshotGraph {
  const g = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const rawNodes = g.nodes as Array<Record<string, unknown>> | undefined;
  if (Array.isArray(rawNodes) && rawNodes.length) {
    const nodes: GNode[] = rawNodes.map((n) => {
      const data = (n.data ?? {}) as Record<string, unknown>;
      return {
        id: String(n.id),
        type: norm(String(data.stepType ?? n.type ?? 'source')),
        label: String(data.label ?? n.id),
        config: (data.config ?? {}) as Record<string, unknown>,
        disabled: Boolean(data.disabled),
      };
    });
    const edges: GEdge[] = ((g.edges as Array<Record<string, unknown>>) ?? []).map((e) => ({
      source: String(e.source),
      target: String(e.target),
      sourceHandle: e.sourceHandle ? String(e.sourceHandle) : null,
    }));
    return { nodes, edges };
  }
  const rawSteps = g.steps as Array<Record<string, unknown>> | undefined;
  if (Array.isArray(rawSteps) && rawSteps.length) {
    const nodes: GNode[] = rawSteps.map((s) => ({
      id: String(s.id),
      type: norm(String(s.type ?? 'source')),
      label: String(s.label ?? s.id),
      config: (s.config ?? {}) as Record<string, unknown>,
      disabled: Boolean(s.disabled),
    }));
    const edges: GEdge[] = nodes.slice(1).map((s, i) => ({ source: nodes[i].id, target: s.id, sourceHandle: null }));
    return { nodes, edges };
  }
  return { nodes: [], edges: [] };
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? 'null' : canonicalJson(v))).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

export function approvalSnapshot(g: SnapshotGraph, nodeId: string, kind: ApprovalKind): Record<string, unknown> | null {
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const node = byId.get(nodeId);
  if (!node) return null;
  const pick = (n: GNode) => ({ id: n.id, type: n.type, config: n.config ?? {}, disabled: Boolean(n.disabled) });
  if (kind === 'content') return { v: 1, node: pick(node) };

  const edges = g.edges.filter((e) => byId.has(e.source) && byId.has(e.target));
  const upstream = new Set<string>();
  const stack = [nodeId];
  while (stack.length) {
    const t = stack.pop()!;
    for (const e of edges) {
      if (e.target === t && !upstream.has(e.source) && e.source !== nodeId) {
        upstream.add(e.source);
        stack.push(e.source);
      }
    }
  }
  const nodes = g.nodes
    .filter((n) => upstream.has(n.id))
    .map(pick)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const keptEdges = edges
    .filter((e) => upstream.has(e.source) && (upstream.has(e.target) || e.target === nodeId))
    .map((e) => ({ source: e.source, target: e.target, sourceHandle: e.sourceHandle ?? null }))
    .sort((a, b) => {
      const ka = `${a.source}\u0000${a.target}\u0000${a.sourceHandle ?? ''}`;
      const kb = `${b.source}\u0000${b.target}\u0000${b.sourceHandle ?? ''}`;
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });
  return { v: 1, nodes, edges: keptEdges };
}

export function snapshotsEqual(a: unknown, b: unknown): boolean {
  return a !== null && a !== undefined && b !== null && b !== undefined && canonicalJson(a) === canonicalJson(b);
}

/** Snapshot of one delivery ('<jobId>:<nodeId>') from its workflow_json. */
export function deliverySnapshot(workflowJson: unknown, nodeId: string, kind: ApprovalKind) {
  return approvalSnapshot(parseWorkflowGraph(workflowJson), nodeId, kind);
}
