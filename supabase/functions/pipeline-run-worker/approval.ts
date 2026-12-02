// What a campaign approval covers (D-029 Phase B).
//
// content   = the Send step itself (type + config: title, body, links…).
// targeting = every step upstream of the Send step (trigger, source, filters…) and the edges between them.
//
// The app stores this snapshot when someone approves; the worker recomputes it from the graph it is about
// to execute and refuses to send if the two differ. Labels and canvas positions are left out, so renaming a
// step does not need a new approval.
//
// KEEP IN SYNC with apps/web/src/lib/campaign-approval-snapshot.ts — apps/web/tests/campaign-approval.test.ts
// asserts both produce identical output.

import type { Graph } from './graph.ts';

export type ApprovalKind = 'content' | 'targeting';

/** JSON with object keys sorted at every level; undefined dropped (as JSON.stringify does). */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? 'null' : canonicalJson(v))).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

export function approvalSnapshot(g: Graph, nodeId: string, kind: ApprovalKind): Record<string, unknown> | null {
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const node = byId.get(nodeId);
  if (!node) return null;
  const pick = (n: { id: string; type: string; config: Record<string, unknown>; disabled: boolean }) => ({
    id: n.id,
    type: n.type,
    config: n.config ?? {},
    disabled: Boolean(n.disabled),
  });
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
