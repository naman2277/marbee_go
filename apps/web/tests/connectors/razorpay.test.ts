// Certification suite: Razorpay (connector #13, D-060). 10 cases.
// Run: node --test apps/web/tests/connectors/razorpay.test.ts
// Tier L (mock): a local server implements the v1 collection API (Basic auth, count/skip, from) and faults.
// MOCK-ONLY — live run with a Razorpay test-mode account is PENDING. Not certifiable yet.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { startMock, env, ctx, Sink, type Seen, type Reply } from './harness.ts';
import { razorpayType, paiseToRupees } from '../../../../supabase/functions/_shared/connectors/razorpay.ts';
import { handleHook, type HookDeps } from '../../../../supabase/functions/_shared/connectors/hook-handler.ts';
import { recordKey, type Batch, type Ctx } from '../../../../supabase/functions/_shared/connectors/core.ts';

const KID = 'rzp_test_AbCdEf1234567890';
const KS = 'test_secret_0123456789abcdef';
const AUTH = `Basic ${Buffer.from(`${KID}:${KS}`).toString('base64')}`;
const T0 = 1_765_000_000;
const payments = Array.from({ length: 350 }, (_, i) => ({ id: `pay_${String(i).padStart(14, '0')}`, entity: 'payment', amount: 49999 + i, currency: 'INR', email: `c${i}@shop.in`, notes: { campaign: 'diwali' }, created_at: T0 + i }));
let faults: number[] = [];
function rzp(s: Seen): Reply {
  if (faults.length) return { status: faults.shift()!, headers: { 'retry-after': '1' } };
  if (s.headers.authorization !== AUTH) return { status: 401, body: { error: { code: 'BAD_REQUEST_ERROR', description: 'The api key provided is invalid' } } };
  const u = new URL(s.url, 'http://x');
  if (u.pathname !== '/payments' && u.pathname !== '/orders') return { status: 404 };
  const from = Number(u.searchParams.get('from') ?? 0);
  const list = u.pathname === '/orders' ? [] : payments.filter((p) => p.created_at >= from).sort((a, b) => b.created_at - a.created_at);
  const skip = Number(u.searchParams.get('skip')); const count = Number(u.searchParams.get('count'));
  const items = list.slice(skip, skip + count);
  return { body: { entity: 'collection', count: items.length, items } };
}
const mock = await startMock(rzp);
after(() => mock.close());
const T = razorpayType(mock.url);
const c = (cfg: Record<string, unknown> = {}, s: Record<string, string> = { key_id: KID, key_secret: KS }): Ctx => ctx(env(mock.url), cfg, s);
async function drain(x: Ctx, cur: unknown = {}) { const out: Batch[] = []; for await (const b of T.pull!(x, cur)) out.push(b); return out; }

test('RZ-01 payments pull: 350 across count/skip pages; test passes and shows test mode [L mock]', async () => {
  const rows = (await drain(c())).flatMap((b) => b.rows);
  assert.equal(rows.length, 350); assert.equal(new Set(rows.map((r) => r.id)).size, 350);
  const t = await T.test(c()); assert.equal(t.ok, true); assert.match(t.checks[0].detail!, /test mode/);
});

test('RZ-02 paise → rupees exact (no float error), negatives, non-integers → null; notes kept [U + L mock]', async () => {
  assert.equal(paiseToRupees(49999), '499.99'); assert.equal(paiseToRupees(5), '0.05'); assert.equal(paiseToRupees(-1050), '-10.50');
  assert.equal(paiseToRupees(1.5), null); assert.equal(paiseToRupees('abc'), null);
  mock.set(rzp);
  const r = (await drain(c())).flatMap((b) => b.rows).find((x) => x.amount === 49999)!;
  assert.equal(r.amount_inr, '499.99'); assert.deepEqual(r.notes, { campaign: 'diwali' });
});

test('RZ-03 wrong secret → red auth, secret never in the message [L mock]', async () => {
  const t = await T.test(c({}, { key_id: KID, key_secret: 'nope_nope_nope' }));
  assert.equal(t.ok, false); assert.equal(t.code, 'auth'); assert.doesNotMatch(t.message, /nope|test_secret/);
});

test('RZ-04 host pinned (config cannot redirect calls); malformed key id → config error [U]', async () => {
  const prod = razorpayType();
  const seen: string[] = [];
  const e = { ...env(''), fetch: (async (u: string) => { seen.push(String(u)); return new Response('{"items":[]}', { status: 200 }); }) as typeof fetch, guardUrl: async () => {} };
  await prod.test(ctx(e, { base_url: 'https://evil.example.com', url: 'https://evil.example.com' }, { key_id: KID, key_secret: KS }));
  assert.ok(seen.length === 1 && seen[0].startsWith('https://api.razorpay.com/v1/'), seen.join());
  assert.equal((await T.test(c({}, { key_id: 'pk_live_x', key_secret: KS }))).code, 'config');
});

test('RZ-05 empty resource → 0 rows, done; unknown resource → clear error [L mock]', async () => {
  mock.set(rzp);
  const b = await drain(c({ resource: 'orders' }));
  assert.equal(b.length, 1); assert.equal(b[0].rows.length, 0);
  await assert.rejects(drain(c({ resource: 'transfers_all' })), /Unknown resource/);
});

test('RZ-06 incremental: re-run from created_at high-water mark fetches only new payments [L mock]', async () => {
  mock.set(rzp);
  const end = (await drain(c())).at(-1)!.cursor as { maxSeen: number };
  assert.equal(end.maxSeen, T0 + 349);
  payments.push({ ...payments[0], id: 'pay_new00000000001', created_at: T0 + 400 });
  const again = (await drain(c(), end)).flatMap((b) => b.rows);
  assert.ok(again.length <= 2 && again.some((r) => r.id === 'pay_new00000000001'), String(again.length));
});

test('RZ-07 resume after a kill mid-run: continues from saved skip, no gaps [L mock]', async () => {
  mock.set(rzp);
  const first: Batch[] = [];
  for await (const b of T.pull!(c(), {})) { first.push(b); if (first.length === 2) break; }
  const rest = await drain(c(), first.at(-1)!.cursor);
  const ids = [...first, ...rest].flatMap((b) => b.rows.map((r) => r.id));
  assert.equal(new Set(ids).size, payments.length);
});

test('RZ-08 webhook: hex HMAC valid accepted; tampered refused; same X-Razorpay-Event-Id → duplicate [U]', async () => {
  const secret = 'rzp_hook_secret';
  const body = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_1', amount: 100 } } } });
  const sig = createHmac('sha256', secret).update(body).digest('hex');
  const ids = new Set<string>();
  const deps: HookDeps = { lookup: async () => ({ connectorId: 'c1', tenantId: 't1', provider: 'razorpay', status: 'active' }), secret: async () => secret, allow: () => true,
    record: async (_e, ev) => { if (ids.has(ev.eventId)) return false; ids.add(ev.eventId); return true; }, now: () => Date.now() };
  const id = '22222222-2222-4222-8222-222222222222';
  const h = (s: string) => new Headers({ 'x-razorpay-signature': s, 'x-razorpay-event-id': 'evt_1' });
  const r1 = await handleHook(deps, 'POST', id, h(sig), new TextEncoder().encode(body), new URLSearchParams(), '1.1.1.1');
  const r2 = await handleHook(deps, 'POST', id, h(sig), new TextEncoder().encode(body), new URLSearchParams(), '1.1.1.1');
  assert.equal(r1.status, 200); assert.equal((r2.body as { duplicate: boolean }).duplicate, true);
  assert.equal((await handleHook(deps, 'POST', id, h(sig), new TextEncoder().encode(body.replace('100', '1')), new URLSearchParams(), '1.1.1.1')).status, 401);
});

test('RZ-09 429 / 502 → backoff + Retry-After, then completes [L mock]', async () => {
  mock.set(rzp); faults = [429, 502];
  const x = c(); const e = x.env as ReturnType<typeof env>;
  assert.equal((await drain(x)).flatMap((b) => b.rows).length, payments.length); assert.ok(e.sleeps.length >= 2);
});

test('RZ-10 re-run → 0 duplicates in the sink (upsert by payment id) [L mock]', async () => {
  mock.set(rzp);
  const sink = new Sink();
  for (let k = 0; k < 2; k += 1) for (const b of await drain(c())) sink.write(b.rows.map((r) => ({ key: recordKey(r, ['id']), row: r })));
  assert.equal(sink.rows.size, payments.length); assert.equal(sink.updated, payments.length);
});
