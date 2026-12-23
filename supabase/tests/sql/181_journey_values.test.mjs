// What each journey activity hands to the steps after it: single values and the whole JSON object (D-084).
// Run: node supabase/tests/sql/181_journey_values.test.mjs
import { setup, push } from './_journey_harness.mjs';
const T = await setup(); const { ok, one, q, cust } = T;
for (let n = 1; n <= 20; n += 1) await T.person(n);
const on = (event_type, more = {}) => ['entry', { kind: 'event', event_type, reentry: 'always', ...more }];
const vars = async (j, n) => (await one('SELECT context->\'vars\' FROM journey_instances WHERE journey_id=$1 AND customer_id=$2 ORDER BY entered_at DESC LIMIT 1', [j, cust(n)])) ?? {};
const title = async (j) => (await T.pushes(j)).map((p) => p.content.title);
const errors = async (steps, links) => { const r = await T.publish(await T.journey(T.canvas(steps, links))); return r.ok ? '' : r.errors.map((e) => e.message).join('; '); };

{ // JSON rules
  const f = (v) => one('SELECT journey__flat($1,$2)', ['event', JSON.stringify(v)]);
  const a = await f({ order: { id: 'A1', total: 5 }, items: [{ sku: 'S1' }, { sku: 'S2' }], paid: true, none: null, empty: {}, 'bad key': 1 });
  ok(a['event.order.id'] === 'A1' && a['event.items.1.sku'] === 'S2' && a['event.paid'] === 'true' && a['event.order'].total === 5 && a.event.order.id === 'A1', 'nested details and the objects themselves', a);
  ok(!Object.keys(a).some((k) => /none|empty|bad/.test(k)), 'empty and unusable names are left out');
  const big = await f({ list: Array.from({ length: 50 }, (_, i) => i), ...Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`k${i}`, i])), text: 'x'.repeat(5000) });
  ok(Object.keys(big).length <= 100 && !('event.list.10' in big) && !('event' in big), 'limits: 100 values, 10 of a list, no huge object', Object.keys(big).length);
  ok(JSON.stringify(await f('text')) === '{}' && JSON.stringify(await f([])) === '{}', 'something else than an object gives nothing');
}
{ // start event, customer_id
  const j = await T.live({ in: on('order'), p: push('{{event.order.id}} {{event.items.0.sku|none}} {{customer_id}}'), x: ['exit'] }, ['in>p', 'p>x']);
  await T.event('order', cust(1), { order: { id: 'A1' }, items: [{ sku: 'S1' }] }); await T.run();
  ok((await title(j))[0] === `A1 S1 ${cust(1)}`, 'start event: nested details and customer_id in a message', await title(j));
}
{ // wait for event
  const j = await T.live({ in: on('cart'), w: ['wait_event', { source: 'event', event_type: 'purchase', timeout_value: 1, timeout_unit: 'days', save_as: 'buy' }], p: push('{{event.id}} {{buy.order.id}}'), x: ['exit'] }, ['in>w', 'w.happened>p', 'w.timeout>x', 'p>x']);
  await T.event('cart', cust(2), { id: 'C1' }); await T.run(); await T.event('purchase', cust(2), { order: { id: 'B9' } }); await T.run();
  ok((await title(j))[0] === 'C1 B9', 'Wait for event keeps its details and leaves the start event alone', [await title(j), await T.where(j)]);
}
{ // condition on a past event
  await T.event('visit', cust(3), { page: 'old' }, { ago: '2 hours' }); await T.event('visit', cust(3), { page: 'new' }, { ago: '1 hour' });
  const j = await T.live({ in: on('go'), c: ['condition', { check: 'event', event_type: 'visit', since: 'days', days: 7 }], p: push('{{found.page|none}}'), n: push('No'), x: ['exit'] }, ['in>c', 'c.yes>p', 'c.no>n', 'p>x', 'n>x']);
  await T.event('go', cust(3)); await T.event('go', cust(4)); await T.run();
  ok((await title(j)).sort().join() === 'No,new', 'Condition keeps the newest matching event', await title(j));
}
{ // splits
  const paths = [{ id: 'a', label: 'Blue', weight: 50 }, { id: 'b', label: 'Red', weight: 50 }];
  for (const t of ['split_ab', 'split_random']) {
    const j = await T.live({ in: on(`go_${t}`), s: [t, { paths, save_as: 'test' }], p: push('{{test.path}}'), x: ['exit'] }, ['in>s', 's.a>p', 's.b>p', 'p>x']);
    await T.event(`go_${t}`, cust(5)); await T.run(); const w = await one("SELECT h.details->>'path' FROM journey_step_history h JOIN journey_instances i ON i.id=h.instance_id WHERE i.journey_id=$1 AND h.node_id='s' AND h.details ? 'path'", [j]); ok(['Blue', 'Red'].includes(w) && (await title(j))[0] === w, `${t}: the path is a value`, await title(j));
  }
}
{ // webhook answer and AI text through the task, then used by update profile, a condition and a message
  const j = await T.live({ in: on('hook'), h: ['webhook', { url: 'https://api.test/x', method: 'POST', save_response: true, save_as: 'crm' }], u: ['update_profile', { fields: [{ field: 'city', value: '{{crm.city}}' }] }],
    c: ['condition', { check: 'value', field: 'crm.tier', operator: 'equals', value: 'gold' }], p: push('{{crm.city}} {{city}}'), x: ['exit'] }, ['in>h', 'h.done>u', 'h.failed>x', 'u>c', 'c.yes>p', 'c.no>x', 'p>x']);
  await T.event('hook', cust(6), { a: { b: 1 } }); await T.run(); const [t] = await T.claim();
  ok(t.config.save_response === true && t.row['event.a'].b === 1 && t.row.event.a.b === 1, 'the worker gets the values and the JSON objects', t.row);
  await T.complete(t, 'done', { crm: { city: 'Delhi' }, 'crm.city': 'Delhi', 'crm.tier': 'gold' }); await T.run(); await T.run();
  ok(await one('SELECT city FROM customers WHERE id=$1', [cust(6)]) === 'Delhi' && (await title(j))[0] === 'Delhi Delhi', 'webhook answer: profile, condition and message use it', [await title(j), await T.where(j), await T.path(j, 6)]);
}
{ // size limit
  const ctx = { vars: { keep: 'x' } }, huge = Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`k${i}`, 'y'.repeat(900)]));
  ok(JSON.stringify(await one('SELECT journey__keep($1,$2)', [ctx, huge])) === JSON.stringify(ctx), 'too much data is left out and what was there stays');
}
{ // name checks
  const w = (c) => errors({ in: on('n'), h: ['webhook', { url: 'https://api.test/x', method: 'POST', ...c }], x: ['exit'] }, ['in>h', 'h.done>x', 'h.failed>x']);
  ok(await w({}) === '' && await w({ save_as: 'crm2' }) === '', 'good names publish');
  for (const bad of ['event', 'my name', '1st', '_x', 'a.b']) ok((await w({ save_as: bad })).includes('cannot be used'), `"${bad}" is refused`);
  const ai = (c) => errors({ in: on('n'), h: ['ai_generate', { mode: 'text', prompt: 'Hi', provider: 'openai', ...c }], x: ['exit'] }, ['in>h', 'h.done>x', 'h.failed>x']);
  ok((await ai({ output_field: '_line' })).includes('cannot') || (await ai({ output_field: '_line' })).includes('not a name'), 'AI: a name that would be dropped is refused', await ai({ output_field: '_line' }));
  ok((await ai({ output_field: 'customer_id' })).includes('Choose another name'), 'AI: never over customer_id');
}
{ // old drawings and access
  const j = await T.live({ in: on('old'), w: ['wait_event', { event_type: 'pay', timeout_value: 1, timeout_unit: 'days' }], x: ['exit'] }, ['in>w', 'w.happened>x', 'w.timeout>x']);
  await T.event('old', cust(7)); await T.run(); await T.event('pay', cust(7), { id: 1 }); await T.run();
  ok((await vars(j, 7))['waited.id'] === '1', 'a step drawn before this uses the default name', await vars(j, 7));
  for (const f of ['journey__flat(text,jsonb)', 'journey__keep(jsonb,jsonb)', 'journey__offers_back()', 'journey__check_names(text,jsonb)'])
    ok((await q(`SELECT 1 WHERE has_function_privilege('anon','public.${f}','EXECUTE') OR has_function_privilege('authenticated','public.${f}','EXECUTE')`)).length === 0, `${f} cannot be called from outside`);
}
T.finish();
