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
for (const b of ['no_offer', 'holdout']) {  // the engine sends "holdout" to No offer where a drawing has no Control group path
  r = await runTask(task('best_offer'), 'DB', exec((x) => ({ out: { rows: [] }, branches: { [b]: { rows: [x] } } })));
  ok(r.out === b, `${b}: its own exit`, r);
}
// ---- the real webhook step against a stand-in server: what campaigns do stays the same, a journey can keep the answer (D-084)
const { getExecutor } = await import('../../functions/pipeline-run-worker/executors.ts');
const { flattenAnswer } = await import('../../functions/journey-worker/run-task.ts');
globalThis.Deno = { ...globalThis.Deno, resolveDns: async (_h, t) => (t === 'A' ? ['93.184.216.34'] : []) };
const realFetch = globalThis.fetch;
let calls = [], reply;
globalThis.fetch = async (url, init) => { calls.push({ url: String(url), ...init }); return reply(); };
const json = (v, status = 200) => () => new Response(typeof v === 'string' ? v : JSON.stringify(v), { status });
const hook = async (config, row) => { calls = []; return runTask(task('webhook', { url: 'https://api.example.com/{{event.id}}', method: 'POST', retry: 0, ...config }, row), {}, getExecutor); };
const keep = { save_response: true, save_as: 'crm' };
reply = json({ coupon: { code: 'SAVE10' }, list: [{ sku: 'S' }], ok: true });
r = await hook({ ...keep, query_params: '{"city":"{{event.city}}"}', payload_template: '{"order":{{event.order}},"name":"{{first_name}}"}' }, { 'event.id': 'E1', 'event.city': 'Pune', 'event.order': { id: 'A1' } });
ok(r.out === 'done' && r.vars['crm.coupon.code'] === 'SAVE10' && r.vars['crm.list.0.sku'] === 'S' && r.vars.crm.coupon.code === 'SAVE10' && r.vars['crm.http_status'] === 200, 'the answer becomes values and a JSON object', r);
ok(calls[0].url === 'https://api.example.com/E1?city=Pune' && JSON.parse(calls[0].body).order.id === 'A1' && JSON.parse(calls[0].body).name === 'Asha', 'journey values and objects fill address, query and body', calls);
await hook({ payload_template: '{"o":"{{event.order}}","n":"{{note}}"}' }, { 'event.order': { id: 'A1' }, note: 'say "hi"' });
ok(JSON.parse(JSON.parse(calls[0].body).o).id === 'A1' && JSON.parse(calls[0].body).n === 'say "hi"', 'inside quotes an object is text, and quotes in a text stay safe', calls[0].body);
r = await hook({}); ok(r.out === 'done' && !Object.keys(r.vars).length, 'without the setting nothing is kept, as in campaigns', r);
reply = json({ error: 'no such person' }, 404); r = await hook(keep); ok(r.out === 'failed' && r.error === 'HTTP 404' && r.vars['crm.error'] === 'no such person' && r.vars['crm.http_status'] === 404, 'a refusal goes to Failed and its answer can be used too', r);
for (const [n, v] of [['text', 'hello'], ['nothing', ''], ['too much', { x: 'y'.repeat(70_000) }]]) { reply = json(v); r = await hook(keep); ok(r.out === 'done' && JSON.stringify(r.vars) === '{"crm.http_status":200}', `an answer with ${n}: still Done, only the status`, Object.keys(r.vars)); }
reply = json([{ id: 1 }]); r = await hook(keep); ok(r.vars['crm.items.0.id'] === '1', 'a list answer is found under items', r);
reply = json({ tenant_id: 'X', customer_id: 'Y' }); r = await hook(keep); ok(!('customer_id' in r.vars) && !('tenant_id' in r.vars) && r.vars['crm.customer_id'] === 'Y', 'an answer never replaces who the person is', r);
const big = flattenAnswer('w', Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`k${i}`, i]))); ok(Object.keys(big).length <= 100, 'at most 100 values');
globalThis.fetch = realFetch;
r = await runTask(task('nonsense'), 'DB', () => null);
ok(r.out === 'failed' && !r.retry, 'an unknown kind fails cleanly', r);
console.log(failures ? `\n${failures} FAILED` : '\nall passed'); process.exit(failures ? 1 : 0);
