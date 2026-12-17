// Run: node --test apps/web/tests/pipeline-run-controls.test.ts
// The worker's graph module imports only local .ts files, so Node can load it directly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPlan, parseGraph, unreachedNodes } from '../../../supabase/functions/pipeline-run-worker/graph.ts';

const graph = (nodes: Array<[string, Record<string, unknown>?]>, edges: Array<[string, string]>) =>
  parseGraph({
    nodes: nodes.map(([id, data]) => ({ id, data: { stepType: 'filter', label: id, ...(data ?? {}) } })),
    edges: edges.map(([source, target]) => ({ source, target })),
  });

test('a disabled step ends a linear workflow there', () => {
  const g = graph([['read'], ['filter', { disabled: true }], ['send']], [['read', 'filter'], ['filter', 'send']]);
  const u = unreachedNodes(g, buildPlan(g).order);
  assert.deepEqual([...u.keys()].sort(), ['filter', 'send']);
  assert.equal(u.get('send'), 'filter');
});

test('a disabled step ends only its own branch; a merge still runs from the other branch', () => {
  const g = graph(
    [['read'], ['a', { disabled: true }], ['a2'], ['b'], ['merge']],
    [['read', 'a'], ['a', 'a2'], ['read', 'b'], ['a2', 'merge'], ['b', 'merge']],
  );
  const u = unreachedNodes(g, buildPlan(g).order);
  assert.deepEqual([...u.keys()].sort(), ['a', 'a2']);
});

test('a disabled source cuts off everything after it', () => {
  const g = graph([['read', { disabled: true }], ['send']], [['read', 'send']]);
  assert.deepEqual([...unreachedNodes(g, buildPlan(g).order).keys()].sort(), ['read', 'send']);
});

test('pauseBefore is read from the saved graph', () => {
  const g = graph([['read'], ['send', { pauseBefore: true }]], [['read', 'send']]);
  assert.equal(g.nodes.find((n) => n.id === 'send')?.pauseBefore, true);
  assert.equal(g.nodes.find((n) => n.id === 'read')?.pauseBefore, false);
  assert.equal(unreachedNodes(g, buildPlan(g).order).size, 0);
});

test('no destination or Send step is a warning, not a reason to refuse the run', () => {
  const g = parseGraph({
    nodes: [
      { id: 'read', type: 'dataJobStep', data: { stepType: 'source', label: 'Read', config: {} } },
      { id: 'end', type: 'dataJobStep', data: { stepType: 'flow_end', label: 'End', config: {} } },
    ],
    edges: [{ id: 'e', source: 'read', target: 'end' }],
  });
  const plan = buildPlan(g);
  assert.ok(!plan.errors.some((e) => e.includes('destination')));
  assert.ok(plan.warnings.some((w) => w.includes('No destination or Send step')));
});
