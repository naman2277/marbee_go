// journey-worker: one task runs the workflow step's code for one person. Run: node supabase/tests/functions/journey-worker.test.mjs
let failures = 0;
const ok = (c, l, got) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${l}${c ? '' : `  got ${JSON.stringify(got)}`}`); if (!c) failures += 1; };
const { runTask } = await import('../../functions/journey-worker/run-task.ts');
const task = (kind, config = {}, row = {}) => ({ id: 't', token: 'k', tenant_id: 'T', environment: 'production', journey_id: 'J', instance_id: 'VISIT', node_id: 'N', kind, label: 'Step', config, attempt: 1,
  row: { customer_id: 'C', first_name: 'Asha', tenant_id: 'T', deleted_at: null, ...row } });
let seen;
const exec = (fn) => (type) => async (ctx, node, input) => { seen = { type, ctx, node, input }; return fn(input.rows[0], ctx); };

let r = await runTask(task('webhook', { url: 'https://x.test' }), 'DB', exec((x) => ({ out: { rows: [x] }, branches: { sent: { rows: [x] }, failed: { rows: [] } } })));
ok(r.out === 'done' && !r.error && !r.retry && Object.keys(r.vars).length === 0, 'webhook answered: Done', r);
ok(seen.type === 'action_webhook' && seen.ctx.runId === 'VISIT' && seen.ctx.tenantId === 'T' && seen.ctx.supabase === 'DB', 'the visit is the run id, so a retry has the same Idempotency-Key');
ok(!('tenant_id' in seen.input.rows[0]) && !('deleted_at' in seen.input.rows[0]) && seen.input.rows[0].first_name === 'Asha', 'internal columns are not sent out');
r = await runTask(task('webhook'), 'DB', exec((x) => ({ out: { rows: [] }, branches: { sent: { rows: [] }, failed: { rows: [{ ...x, _webhook_error: 'HTTP 500' }] } } })));
ok(r.out === 'failed' && r.error === 'HTTP 500' && !r.retry && !('_webhook_error' in r.vars), 'webhook refused: Failed with the reason', r);
r = await runTask(task('webhook'), 'DB', exec(() => { throw new Error('Secret variable not found'); }));
ok(r.retry && r.error === 'Secret variable not found', 'an error before the call is tried again', r);
r = await runTask(task('ai_generate', { output_field: 'line' }), 'DB', exec((x) => ({ out: { rows: [] }, branches: { done: { rows: [{ ...x, line: 'Hello Asha' }] }, failed: { rows: [] } } })));
ok(r.out === 'done' && JSON.stringify(r.vars) === '{"line":"Hello Asha"}', 'AI text becomes a journey value, nothing else does', r);
r = await runTask(task('ai_generate'), 'DB', exec((x, ctx) => { ctx.log('warn', 'AI key missing'); return { out: { rows: [] }, branches: { done: { rows: [] }, failed: { rows: [{ ...x, ai_text: 'Fallback', _ai_error: 'auth' }] } } }; }));
ok(r.out === 'failed' && r.vars.ai_text === 'Fallback' && r.error === 'AI key missing', 'AI failed: Failed exit, fallback text kept', r);
r = await runTask(task('ai_classify', {}), 'DB', exec((x) => ({ out: { rows: [] }, branches: { done: { rows: [{ ...x, category: 'Angry customer', category_confidence: 0.9 }] }, failed: { rows: [] }, unsure: { rows: [] } } })));
ok(r.out === 'cat:Angry customer' && r.vars.category_confidence === 0.9, 'the label picks the exit', r);
r = await runTask(task('ai_classify', {}), 'DB', exec((x) => ({ out: { rows: [] }, branches: { done: { rows: [] }, failed: { rows: [] }, unsure: { rows: [{ ...x, category: 'A' }] } } })));
ok(r.out === 'unsure', 'not sure: Unsure exit', r);
r = await runTask(task('best_offer', { policy_slug: 'p' }), 'DB', exec((x) => ({ out: { rows: [] }, branches: { offer: { rows: [{ ...x, offer_name: '10% off' }] }, no_offer: { rows: [] }, holdout: { rows: [] } } })));
ok(r.out === 'offer' && r.vars.offer_name === '10% off' && seen.type === 'decision_engine' && seen.node.config.customer_field === 'customer_id', 'offer found', r);
for (const b of ['no_offer', 'holdout']) {
  r = await runTask(task('best_offer'), 'DB', exec((x) => ({ out: { rows: [] }, branches: { [b]: { rows: [x] } } })));
  ok(r.out === 'no_offer', `${b}: No offer exit`, r);
}
r = await runTask(task('nonsense'), 'DB', () => null);
ok(r.out === 'failed' && !r.retry, 'an unknown kind fails cleanly', r);
console.log(failures ? `\n${failures} FAILED` : '\nall passed'); process.exit(failures ? 1 : 0);
