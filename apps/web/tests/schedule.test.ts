// Run: node --test apps/web/tests/schedule.test.ts
// D-043: the Schedule step is the workflow's schedule. Its settings become a cron in the step's timezone,
// with start / end dates and Once; the worker and the builder use the same code (cron.ts, copied).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cronDescribe, cronNext, scheduleNext, scheduleToCron } from '../../../supabase/functions/pipeline-run-worker/cron.ts';
import { parseGraph, unreachedNodes } from '../../../supabase/functions/pipeline-run-worker/graph.ts';

const at = (iso: string) => new Date(iso);

test('cron runs in the chosen timezone: 09:00 Asia/Kolkata is 03:30 UTC', () => {
  assert.equal(cronNext('0 9 * * *', at('2026-12-09T00:00:00Z'), 'Asia/Kolkata')?.toISOString(), '2026-12-09T03:30:00.000Z');
  // Already past 09:00 IST today → tomorrow.
  assert.equal(cronNext('0 9 * * *', at('2026-12-09T04:00:00Z'), 'Asia/Kolkata')?.toISOString(), '2026-12-10T03:30:00.000Z');
  // UTC default unchanged.
  assert.equal(cronNext('0 9 * * *', at('2026-12-09T00:00:00Z'))?.toISOString(), '2026-12-09T09:00:00.000Z');
  // Daylight saving: 09:00 New York is 14:00 UTC in winter, 13:00 UTC in summer.
  assert.equal(cronNext('0 9 * * *', at('2026-12-09T00:00:00Z'), 'America/New_York')?.toISOString(), '2026-12-09T14:00:00.000Z');
  assert.equal(cronNext('0 9 * * *', at('2026-07-01T00:00:00Z'), 'America/New_York')?.toISOString(), '2026-07-01T13:00:00.000Z');
  // Weekday in the zone, not in UTC: Mon 00:30 IST is still Sunday in UTC.
  assert.equal(cronNext('30 0 * * 1', at('2026-12-05T00:00:00Z'), 'Asia/Kolkata')?.toISOString(), '2026-12-06T19:00:00.000Z');
  assert.equal(cronNext('0 9 * * *', at('2026-12-09T00:00:00Z'), 'Not/AZone'), null);
});

test('scheduleToCron: every frequency', () => {
  const c = (cfg: Record<string, unknown>) => scheduleToCron({ timezone: 'Asia/Kolkata', run_time: '09:15', ...cfg }).cron;
  assert.equal(c({ frequency: 'every_n_minutes', interval_minutes: 15 }), '*/15 * * * *');
  assert.equal(c({ frequency: 'every_n_minutes', interval_minutes: 120 }), '0 */2 * * *');
  assert.equal(c({ frequency: 'every_n_minutes', interval_minutes: 1440 }), '0 0 * * *');
  assert.equal(c({ frequency: 'hourly' }), '15 * * * *');
  assert.equal(c({ frequency: 'daily' }), '15 9 * * *');
  assert.equal(c({ frequency: 'weekdays' }), '15 9 * * 1-5');
  assert.equal(c({ frequency: 'weekly', days_of_week: [5, 1, 1] }), '15 9 * * 1,5');
  assert.equal(c({ frequency: 'weekly' }), '15 9 * * 1');
  assert.equal(c({ frequency: 'monthly', day_of_month: 28 }), '15 9 28 * *');
  assert.equal(c({ frequency: 'custom_cron', cron: '0 8 * * 1-5' }), '0 8 * * 1-5');
  const once = scheduleToCron({ frequency: 'once', run_time: '10:00', start_date: '2026-12-25', timezone: 'UTC' });
  assert.deepEqual([once.cron, once.once], ['0 10 25 12 *', true]);
  assert.equal(scheduleToCron({}).tz, 'UTC');
});

test('scheduleToCron: settings cron cannot express are refused with a reason', () => {
  const bad = (cfg: Record<string, unknown>, re: RegExp) => assert.throws(() => scheduleToCron(cfg), re);
  bad({ frequency: 'every_n_minutes', interval_minutes: 2 }, /every 5 minutes/);
  bad({ frequency: 'every_n_minutes', interval_minutes: 7 }, /evenly/);
  bad({ frequency: 'every_n_minutes', interval_minutes: 90 }, /evenly/);
  bad({ frequency: 'monthly', day_of_month: 31 }, /1 to 28/);
  bad({ frequency: 'custom_cron', cron: 'every day' }, /not valid/);
  bad({ frequency: 'once' }, /date to run on/);
  bad({ frequency: 'daily', timezone: 'Mars/Base' }, /unknown timezone/);
  bad({ frequency: 'daily', run_time: '25:00' }, /not a valid time/);
  bad({ frequency: 'daily', start_date: '2026-12-10', end_date: '2026-12-01' }, /end date is before/);
  bad({ frequency: 'fortnightly' }, /unknown frequency/);
});

test('scheduleNext: start date, end date (inclusive, in the zone), once', () => {
  const daily = scheduleToCron({ frequency: 'daily', run_time: '09:00', timezone: 'Asia/Kolkata', start_date: '2026-12-20', end_date: '2026-12-22' });
  // Before the start: the first run is on the start date.
  assert.equal(scheduleNext(daily, at('2026-12-09T00:00:00Z'))?.toISOString(), '2026-12-20T03:30:00.000Z');
  // The end date still runs …
  assert.equal(scheduleNext(daily, at('2026-12-21T05:00:00Z'))?.toISOString(), '2026-12-22T03:30:00.000Z');
  // … but nothing after it.
  assert.equal(scheduleNext(daily, at('2026-12-22T05:00:00Z')), null);

  const once = scheduleToCron({ frequency: 'once', run_time: '10:00', start_date: '2026-12-25', timezone: 'Asia/Kolkata' });
  assert.equal(scheduleNext(once, at('2026-12-09T00:00:00Z'))?.toISOString(), '2026-12-25T04:30:00.000Z');
  assert.equal(scheduleNext(once, at('2026-12-25T05:00:00Z')), null, 'past its time: never again (not next year)');
  assert.equal(scheduleNext(once, at('2026-12-09T00:00:00Z'), at('2026-12-25T04:30:00Z')), null, 'already ran');
});

test('cronDescribe names the schedule timezone', () => {
  assert.equal(cronDescribe('0 9 * * *', 'Asia/Kolkata'), 'Daily at 09:00 Asia/Kolkata');
  assert.equal(cronDescribe('0 9 * * *'), 'Daily at 09:00 UTC');
});

test('a step that ends its path cuts off only what it alone leads to', () => {
  const graph = parseGraph({
    nodes: [
      { id: 'a', type: 'source', label: 'Read A', config: {} },
      { id: 'b', type: 'source', label: 'Read B', config: {} },
      { id: 'x', type: 'transform_select', label: 'After A', config: {} },
      { id: 'u', type: 'set_union', label: 'Union', config: {} },
      { id: 'y', type: 'flow_end', label: 'End', config: {} },
    ],
    edges: [
      { id: 'e1', source: 'a', target: 'x' },
      { id: 'e2', source: 'x', target: 'u' },
      { id: 'e3', source: 'b', target: 'u' },
      { id: 'e4', source: 'u', target: 'y' },
    ],
  });
  const order = ['a', 'b', 'x', 'u', 'y'];
  const cut = unreachedNodes(graph, order, new Map([['a', 'Read A']]));
  assert.equal(cut.get('x'), 'ended:Read A');
  assert.equal(cut.has('u'), false, 'Union still has Read B');
  const both = unreachedNodes(graph, order, new Map([['a', 'Read A'], ['b', 'Read B']]));
  assert.deepEqual([...both.keys()].sort(), ['u', 'x', 'y']);
});
