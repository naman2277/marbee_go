// Pipeline graph parsing + planning (Phase B).
// Ports the shape produced by apps/web `serializeWorkflowGraph` and the legacy
// `{ steps: [...] }` seed format.

import { notOnServerErrors, retiredStepErrors } from './step-catalog.ts';

export type GNode = {
  id: string;
  type: string;
  label: string;
  config: Record<string, unknown>;
  /** Disabled: the step does not run, and neither does anything that only it leads to (the branch ends here). */
  disabled: boolean;
  /** "Pause before running": the run pauses when it reaches this step; Resume runs it. */
  pauseBefore?: boolean;
};

export type GEdge = {
  source: string;
  target: string;
  sourceHandle: string | null;
};

export type Graph = { nodes: GNode[]; edges: GEdge[] };

const LEGACY_TYPE: Record<string, string> = { transform: 'transform_map', sql: 'source_query' };
const norm = (t: string) => LEGACY_TYPE[t] ?? t;

function push<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const arr = map.get(key);
  if (arr) arr.push(value);
  else map.set(key, [value]);
}

export function parseGraph(raw: unknown): Graph {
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
        pauseBefore: Boolean(data.pauseBefore),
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
      pauseBefore: Boolean(s.pauseBefore),
    }));
    const edges: GEdge[] = nodes.slice(1).map((s, i) => ({
      source: nodes[i].id,
      target: s.id,
      sourceHandle: null,
    }));
    return { nodes, edges };
  }

  return { nodes: [], edges: [] };
}

export type Plan = {
  order: string[];
  bySource: Map<string, GEdge[]>;
  byTarget: Map<string, GEdge[]>;
  errors: string[];
  /** Checks that are worth telling the user but do not stop the run (logged as warnings). */
  warnings: string[];
};

/** Topological plan + the validation checks that block a run. */
export function buildPlan(g: Graph): Plan {
  const errors: string[] = [];
  const warnings: string[] = [];
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const indeg = new Map<string, number>();
  const bySource = new Map<string, GEdge[]>();
  const byTarget = new Map<string, GEdge[]>();

  g.nodes.forEach((n) => indeg.set(n.id, 0));
  for (const e of g.edges) {
    if (!byId.has(e.source) || !byId.has(e.target)) continue;
    indeg.set(e.target, (indeg.get(e.target) ?? 0) + 1);
    push(bySource, e.source, e);
    push(byTarget, e.target, e);
  }

  const queue = g.nodes.filter((n) => (indeg.get(n.id) ?? 0) === 0).map((n) => n.id);
  const work = new Map(indeg);
  const order: string[] = [];
  while (queue.length) {
    const id = queue.shift()!;
    order.push(id);
    for (const e of bySource.get(id) ?? []) {
      work.set(e.target, (work.get(e.target) ?? 1) - 1);
      if ((work.get(e.target) ?? 0) === 0) queue.push(e.target);
    }
  }

  if (!g.nodes.length) errors.push('Workflow has no nodes');
  if (order.length < g.nodes.length) errors.push('Workflow graph has a cycle');
  if (g.nodes.length && !g.nodes.some((n) => n.type.startsWith('source') || n.type.startsWith('trigger')))
    errors.push('Add at least one trigger or source node');
  if (g.nodes.length && !g.nodes.some((n) => n.type.startsWith('target') || n.type.startsWith('action_')))
    // A workflow without a Send / destination step still runs (e.g. reading and filtering to check counts);
    // its rows just go nowhere, so it is a warning, not a reason to refuse the run.
    warnings.push('No destination or Send step: rows are read and processed but not sent or saved anywhere');
  // D-032: removed and merged steps have no engine code any more; refuse them instead of skipping them.
  errors.push(...retiredStepErrors(g.nodes));
  // D-041: steps with no server code yet are refused too, never silently passed through.
  errors.push(...notOnServerErrors(g.nodes));

  return { order, bySource, byTarget, errors, warnings };
}

/**
 * Steps the run will not reach: disabled steps, plus every step whose inputs all come from steps
 * that are not reached (so a disabled step ends its branch, and a linear workflow finishes there).
 * A step with no inputs (a source) is reached unless it is disabled itself.
 * `ended` (D-043): steps that ran but ended their path (Read Schema found nothing, set to End workflow);
 * what only they lead to is cut too, with the reason `ended:<label>`.
 */
export function unreachedNodes(graph: Graph, order: string[], ended: ReadonlyMap<string, string> = new Map()): Map<string, string> {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const incoming = new Map<string, string[]>();
  for (const e of graph.edges) push(incoming, e.target, e.source);
  const out = new Map<string, string>(); // node id -> the disabled step that cut it off
  for (const id of order) {
    const n = byId.get(id);
    if (!n) continue;
    if (n.disabled) { out.set(id, n.label); continue; }
    const parents = (incoming.get(id) ?? []).filter((p) => byId.has(p));
    const cut = (p: string) => out.has(p) || ended.has(p);
    if (parents.length && parents.every(cut)) {
      const first = parents[0];
      out.set(id, out.get(first) ?? `ended:${ended.get(first)}`);
    }
  }
  return out;
}

/**
 * Pause on a step holds only its own path. `held`: steps set to pause (and not released by Resume) that the run
 * reaches; `waiting`: those steps plus every step after them (a step with any input from a waiting step waits too,
 * so a merge waits for all its inputs). Every other step runs; the run parks before `held` once they are done.
 * `skip`: steps the run does not reach (disabled / cut off); they never hold or wait.
 */
export function heldPaths(graph: Graph, order: string[], released: ReadonlySet<string>, skip: ReadonlyMap<string, string> = new Map()): { held: string[]; waiting: Set<string> } {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const incoming = new Map<string, string[]>();
  for (const e of graph.edges) push(incoming, e.target, e.source);
  const held: string[] = [];
  const waiting = new Set<string>();
  for (const id of order) {
    const n = byId.get(id);
    if (!n || skip.has(id)) continue;
    if ((incoming.get(id) ?? []).some((p) => waiting.has(p))) { waiting.add(id); continue; }
    if (n.pauseBefore && !released.has(id)) { held.push(id); waiting.add(id); }
  }
  return { held, waiting };
}
