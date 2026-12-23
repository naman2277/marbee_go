// Run: node --test apps/web/tests/workflow-catalog.test.ts
// Step catalog (D-032): which steps each workflow kind offers, and the removed/merged steps that
// block a run in the builder and are refused by the worker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  MERGED_STEPS, REMOVED_STEPS, retiredStepErrors, stepAllowedIn, workflowKindOf,
} from '../../../supabase/functions/pipeline-run-worker/step-catalog.ts';
import { buildPlan, parseGraph } from '../../../supabase/functions/pipeline-run-worker/graph.ts';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

test('the web copy of the catalog is identical to the worker copy', () => {
  const worker = readFileSync(here('../../../supabase/functions/pipeline-run-worker/step-catalog.ts'), 'utf8');
  const web = readFileSync(here('../src/lib/workflow-catalog.ts'), 'utf8');
  assert.equal(web.replace(/\r\n/g, '\n'), worker.replace(/\r\n/g, '\n'));
});

test('44 live steps: 7 triggers split by kind, every other live step in both', () => {
  const src = readFileSync(here('../src/lib/data-job-nodes.ts'), 'utf8');
  const start = src.indexOf('export const NODE_PALETTE');
  const end = src.indexOf('];', start);
  const types = [...src.slice(start, end).matchAll(/n\('([a-z_]+)'/g)].map((m) => m[1]);
  assert.equal(types.length, 81, `parsed ${types.length} palette types`);
  // Every retired type is a real palette type (catches typos in the catalog).
  for (const t of [...REMOVED_STEPS, ...Object.keys(MERGED_STEPS)]) assert.ok(types.includes(t), `unknown retired type ${t}`);
  for (const t of Object.values(MERGED_STEPS)) assert.ok(stepAllowedIn(t, 'campaign') && stepAllowedIn(t, 'journey'), `merge target ${t} must be live`);
  const live = types.filter((t) => stepAllowedIn(t, 'campaign') || stepAllowedIn(t, 'journey'));
  assert.equal(live.length, 44); // HTTP Request action and Merge Streams hidden; Read Audience added (D-053); Engagement added
  const campaign = types.filter((t) => stepAllowedIn(t, 'campaign'));
  const journey = types.filter((t) => stepAllowedIn(t, 'journey'));
  assert.ok(campaign.includes('trigger_schedule') && campaign.includes('trigger_manual'));
  assert.ok(!campaign.includes('trigger_webhook') && !campaign.includes('trigger_form') && !campaign.includes('trigger_chat'));
  assert.ok(journey.includes('trigger_webhook') && journey.includes('trigger_form') && journey.includes('trigger_chat'));
  assert.ok(!journey.includes('trigger_schedule') && !journey.includes('trigger_manual'));
  assert.equal(campaign.length, 41);
  assert.equal(journey.length, 42);
});

test('kind: saved value wins, then campaign ownership, then journey triggers, else campaign', () => {
  assert.equal(workflowKindOf({ workflow_kind: 'journey', campaign_id: 'c1' }), 'journey');
  assert.equal(workflowKindOf({ campaign_id: 'c1' }, ['trigger_webhook']), 'campaign');
  assert.equal(workflowKindOf({}, ['trigger_form', 'source']), 'journey');
  assert.equal(workflowKindOf({ workflow_kind: 'bogus' }, ['source']), 'campaign');
  assert.equal(workflowKindOf(null), 'campaign');
});

test('enabled removed and merged steps are reported; disabled ones are not', () => {
  const errs = retiredStepErrors([
    { type: 'monitor_log', label: 'Log it' },
    { type: 'decision_condition', label: 'Is VIP' },
    { type: 'target', label: 'Old write', disabled: true },
    { type: 'filter', label: 'Keep' },
  ]);
  assert.equal(errs.length, 2);
  assert.match(errs[0], /"Log it" uses a step that was removed/);
  assert.match(errs[1], /"Is VIP" uses a step that was merged into Filter/);
});

test('the worker refuses a graph with a removed step and accepts the replacement', () => {
  const g = (mid: string) => parseGraph({
    nodes: [
      { id: 'a', data: { stepType: 'trigger_manual', label: 'Start' } },
      { id: 'b', data: { stepType: mid, label: 'Middle' } },
      { id: 'c', data: { stepType: 'action_push', label: 'Send' } },
    ],
    edges: [{ source: 'a', target: 'b' }, { source: 'b', target: 'c' }],
  });
  assert.ok(buildPlan(g('transform_calculate')).errors.some((e) => e.includes('"Middle" uses a step that was removed')));
  assert.ok(buildPlan(g('flow_parallel')).errors.some((e) => e.includes('merged into Split Stream')));
  assert.deepEqual(buildPlan(g('filter')).errors, []);
  // The legacy `transform` alias maps to Map Fields, which is removed.
  assert.ok(buildPlan(g('transform')).errors.length > 0);
});

test('the worker copy of cron.ts is identical to the web copy', () => {
  const worker = readFileSync(here('../../../supabase/functions/pipeline-run-worker/cron.ts'), 'utf8');
  const web = readFileSync(here('../src/lib/cron.ts'), 'utf8');
  assert.equal(web.replace(/\r\n/g, '\n'), worker.replace(/\r\n/g, '\n'));
});
