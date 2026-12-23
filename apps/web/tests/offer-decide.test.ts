// Run: node --test apps/web/tests/offer-decide.test.ts
// D-075: the Decision Engine step asks the database engine (decide_actions, sql/202, tested in supabase/tests/sql) and only shapes the answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decisionSettings } from '../../../supabase/functions/pipeline-run-worker/offer-decide.ts';
import { getExecutor, type ExecContext } from '../../../supabase/functions/pipeline-run-worker/executors.ts';
import { NOT_ON_SERVER_YET } from '../../../supabase/functions/pipeline-run-worker/step-catalog.ts';
import type { GNode } from '../../../supabase/functions/pipeline-run-worker/graph.ts';

type Row = Record<string, unknown>;
const id = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`;
const OFFER = '22222222-2222-4222-8222-222222222222';

const run = (config: Row, rows: Row[], answer: (id: string) => Row | null, runMode = 'full', error: Row | null = null) => {
  const calls: Row[] = []; const logs: string[] = [];
  const supabase = { rpc: async (fn: string, a: Row) => { calls.push({ fn, ...a }); return error ? { data: null, error } : { data: (a.p_customer_ids as string[]).map((c) => { const x = answer(c); return x && { customer_id: c, ...x }; }).filter(Boolean), error: null }; } };
  const ctx = { supabase, tenantId: 't1', environment: 'production', runId: 'r1', run: { runMode }, log: async (_l: string, m: string) => { logs.push(m); } } as unknown as ExecContext;
  const node = { id: 'n_dec', type: 'decision_engine', label: 'Decide', config, disabled: false } as GNode;
  return { calls, logs, res: getExecutor('decision_engine')!(ctx, node, { rows, truncated: false }) };
};
const yes = (n = 1) => ({ decision_id: `d${n}`, offer_id: OFFER, offer_name: 'Ten off', offer_type: 'discount_percent', offer_value: 10, offer_text: '10% off', voucher_code: `TEN-${n}`, voucher_expires_at: '2027-01-01', reason: 'best_gain', is_control: false });

test('people go to offer, no offer and control group; codes and texts become columns', async () => {
  const { res, calls, logs } = run({ policy_slug: 'best' }, [{ customer_id: id(1), city: 'Pune' }, { customer_id: id(2) }, { customer_id: id(3) }, { customer_id: 'x' }, { customer_id: id(1), city: 'Goa' }],
    (c) => (c === id(1) ? yes() : c === id(2) ? { decision_id: 'd2', offer_id: null, reason: 'nothing_better', is_control: false } : { decision_id: 'd3', offer_id: null, reason: 'control', is_control: true }));
  const r = await res; const b = r.branches!;
  assert.deepEqual(b.offer.rows.map((x) => [x.city, x.offer_name, x.offer_text, x.voucher_code, x.offer_decision_id]), [['Pune', 'Ten off', '10% off', 'TEN-1', 'd1'], ['Goa', 'Ten off', '10% off', 'TEN-1', 'd1']]);
  assert.deepEqual(b.no_offer.rows.map((x) => [x.customer_id, x.offer_reason]), [[id(2), 'nothing_better'], ['x', 'customer_missing']]);
  assert.equal(b.holdout.rows.length, 1);
  assert.equal(calls.length, 1); assert.equal(calls[0].fn, 'decide_actions'); assert.equal(calls[0].p_tenant_id, 't1');
  assert.equal(calls[0].p_request_key, 'run:r1:n_dec'); assert.equal(calls[0].p_preview, false); assert.equal((calls[0].p_customer_ids as string[]).length, 3);
  assert.match(logs[0], /2 with an offer, 2 without, 1 in the control group/);
});

test('a test run reserves nothing; large lists go in parts of 500 in a fixed order', async () => {
  const p = run({ policy_slug: 'best' }, [{ customer_id: id(1) }], () => yes(), 'preview'); await p.res;
  assert.equal(p.calls[0].p_preview, true); assert.equal(p.calls[0].p_request_key, null);
  const rows = Array.from({ length: 1201 }, (_, i) => ({ customer_id: id(1201 - i) })); const l = run({ policy_slug: 'best' }, rows, () => yes()); const r = await l.res;
  assert.deepEqual(l.calls.map((c) => (c.p_customer_ids as string[]).length), [500, 500, 201]); assert.equal((l.calls[0].p_customer_ids as string[])[0], id(1)); assert.equal(r.recordsOut, 1201);
});

test('fixed offer, channel names of older steps, highest cart value per person, unknown cart stays unknown', async () => {
  const f = run({ mode: 'fixed', offer_id: OFFER, channel: 'push', cart_value_field: 'cart' }, [{ customer_id: id(1), cart: '100' }, { customer_id: id(1), cart: 900 }, { customer_id: id(2), cart: '' }], () => yes()); await f.res;
  assert.equal(f.calls[0].p_policy, null); assert.deepEqual(f.calls[0].p_context, { only_offers: true, channel: 'web_push', offer_id: OFFER, carts: { [id(1)]: 900 } });
});

test('settings and errors are said plainly', async () => {
  assert.throws(() => decisionSettings({}), /choose the decision policy/); assert.throws(() => decisionSettings({ mode: 'fixed' }), /choose the offer/);
  await assert.rejects(run({ policy_slug: 'x' }, [{ customer_id: id(1) }], () => null, 'full', { code: 'PGRST202', message: 'Could not find the function' }).res, /run supabase\/sql\/200 to 204/);
  await assert.rejects(run({ policy_slug: 'x' }, [{ customer_id: id(1) }], () => null, 'full', { code: 'P0001', message: 'The decision policy "X" is not live' }).res, /is not live/);
  assert.equal(NOT_ON_SERVER_YET.includes('decision_engine'), false);
});
