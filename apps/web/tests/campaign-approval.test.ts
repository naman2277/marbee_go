// Run: node --test apps/web/tests/campaign-approval.test.ts
// The app and the worker must compute the same approval snapshot, or every campaign send is refused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as web from '../src/lib/campaign-approval-snapshot.ts';
import { parseGraph } from '../../../supabase/functions/pipeline-run-worker/graph.ts';
import * as worker from '../../../supabase/functions/pipeline-run-worker/approval.ts';

const reactFlow = {
  nodes: [
    { id: 'trg', type: 'pipeline', position: { x: 0, y: 0 }, data: { stepType: 'trigger_schedule', label: 'Every morning', config: { frequency: 'daily', run_time: '09:00' } } },
    { id: 'src', type: 'pipeline', position: { x: 10, y: 0 }, data: { stepType: 'source', label: 'Customers', config: { schema: 'customer' } } },
    { id: 'flt', type: 'pipeline', position: { x: 20, y: 0 }, data: { stepType: 'filter', label: 'City', config: { mode: 'and', conditions_text: 'city = Pune' } } },
    { id: 'push', type: 'pipeline', position: { x: 30, y: 0 }, data: { stepType: 'action_push', label: 'Sale push', config: { provider: 'fcm', title: 'Sale', body: 'Today only', url: 'https://x.test' } } },
    { id: 'after', type: 'pipeline', position: { x: 40, y: 0 }, data: { stepType: 'target_export', label: 'Log', config: {} } },
    { id: 'other', type: 'pipeline', position: { x: 0, y: 50 }, data: { stepType: 'source', label: 'Unrelated', config: { schema: 'orders' } } },
  ],
  edges: [
    { id: 'e1', source: 'trg', target: 'src' },
    { id: 'e2', source: 'src', target: 'flt' },
    { id: 'e3', source: 'flt', target: 'push', sourceHandle: null },
    { id: 'e4', source: 'push', target: 'after' },
    { id: 'e5', source: 'ghost', target: 'push' },
  ],
};
const steps = {
  steps: [
    { id: 's1', type: 'trigger_manual', label: 'Manual start', config: {} },
    { id: 's2', type: 'source', label: 'Target devices', config: { schema: 'customer' } },
    { id: 's3', type: 'action_push', label: 'nn — Push', config: { title: 'nn', body: '', icon: '' } },
  ],
};

for (const [name, raw, nodeId] of [['react flow', reactFlow, 'push'], ['legacy steps', steps, 's3']] as const) {
  for (const kind of ['content', 'targeting'] as const) {
    test(`${name}: app and worker snapshots match (${kind})`, () => {
      const a = web.deliverySnapshot(raw, nodeId, kind);
      const b = worker.approvalSnapshot(parseGraph(raw), nodeId, kind);
      assert.ok(a);
      assert.equal(web.canonicalJson(a), worker.canonicalJson(b));
      assert.ok(worker.snapshotsEqual(JSON.parse(JSON.stringify(a)), b));
    });
  }
}

test('targeting covers only steps upstream of the Send step', () => {
  const t = web.deliverySnapshot(reactFlow, 'push', 'targeting') as { nodes: Array<{ id: string }>; edges: unknown[] };
  assert.deepEqual(t.nodes.map((n) => n.id), ['flt', 'src', 'trg']);
  assert.equal(t.edges.length, 3); // ghost edge and downstream edge left out
});

test('moving a step or renaming it does not invalidate an approval', () => {
  const before = web.deliverySnapshot(reactFlow, 'push', 'targeting');
  const moved = structuredClone(reactFlow);
  moved.nodes[1].position = { x: 999, y: 999 };
  moved.nodes[1].data.label = 'All customers';
  assert.ok(web.snapshotsEqual(before, web.deliverySnapshot(moved, 'push', 'targeting')));
});

test('changing the message or the audience invalidates the approval', () => {
  const content = web.deliverySnapshot(reactFlow, 'push', 'content');
  const targeting = web.deliverySnapshot(reactFlow, 'push', 'targeting');
  const edited = structuredClone(reactFlow);
  (edited.nodes[3].data.config as Record<string, unknown>).title = 'Sale!!';
  (edited.nodes[2].data.config as Record<string, unknown>).conditions_text = 'city = Delhi';
  const g = parseGraph(edited);
  assert.ok(!worker.snapshotsEqual(content, worker.approvalSnapshot(g, 'push', 'content')));
  assert.ok(!worker.snapshotsEqual(targeting, worker.approvalSnapshot(g, 'push', 'targeting')));
});

test('key order and missing snapshots', () => {
  assert.equal(web.canonicalJson({ b: 1, a: { d: [1, { y: 2, x: 1 }], c: null } }), '{"a":{"c":null,"d":[1,{"x":1,"y":2}]},"b":1}');
  assert.ok(!web.snapshotsEqual(null, null));
  assert.equal(web.deliverySnapshot(steps, 'nope', 'content'), null);
});
