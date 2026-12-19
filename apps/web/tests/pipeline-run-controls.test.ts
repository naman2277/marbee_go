// Run: node --test apps/web/tests/pipeline-run-controls.test.ts
// The worker's graph module imports only local .ts files, so Node can load it directly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPlan, heldPaths, parseGraph, unreachedNodes } from '../../../supabase/functions/pipeline-run-worker/graph.ts';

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

test('a step set to pause holds only its own path; other paths keep running', () => {
  // read -> dedupe -> (unique) end1 ; (dups) aggregate[pause] -> end2
  const g = graph([['read'], ['dedupe'], ['end1'], ['agg', { pauseBefore: true }], ['end2']],
    [['read', 'dedupe'], ['dedupe', 'end1'], ['dedupe', 'agg'], ['agg', 'end2']]);
  const order = ['read', 'dedupe', 'end1', 'agg', 'end2'];
  const r = heldPaths(g, order, new Set());
  assert.deepEqual(r.held, ['agg']);
  assert.deepEqual([...r.waiting].sort(), ['agg', 'end2']);
  // Resume releases the held step: nothing waits.
  assert.deepEqual(heldPaths(g, order, new Set(['agg'])).held, []);
});

test('two paused paths both wait; a merge after a paused path waits; a later pause holds again after Resume', () => {
  const g = graph([['read'], ['a', { pauseBefore: true }], ['b', { pauseBefore: true }], ['c'], ['merge'], ['send', { pauseBefore: true }]],
    [['read', 'a'], ['read', 'b'], ['read', 'c'], ['a', 'merge'], ['c', 'merge'], ['merge', 'send']]);
  const order = ['read', 'a', 'b', 'c', 'merge', 'send'];
  const r = heldPaths(g, order, new Set());
  assert.deepEqual(r.held, ['a', 'b']);
  assert.ok(r.waiting.has('merge') && r.waiting.has('send') && !r.waiting.has('c'));
  const after = heldPaths(g, order, new Set(['a', 'b']));
  assert.deepEqual(after.held, ['send']);
  // A disabled / cut-off step never holds.
  assert.deepEqual(heldPaths(g, order, new Set(), new Map([['a', 'x'], ['b', 'x']])).held, ['send']);
});
