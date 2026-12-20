// Certification suite: WooCommerce (connector #12, D-060). 10 cases.
// Run: node --test apps/web/tests/connectors/woocommerce.test.ts
// Tier L (mock): a local server implements WC REST v3 (Basic auth, page/X-WP-TotalPages, modified_after, notes)
// and 429/503 faults. MOCK-ONLY — live run against a test WordPress + WooCommerce store is PENDING. Not certifiable yet.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { startMock, env, ctx, Sink, type Seen, type Reply } from './harness.ts';
import { wooType, storeBase } from '../../../../supabase/functions/_shared/connectors/woocommerce.ts';
import { handleHook, type HookDeps } from '../../../../supabase/functions/_shared/connectors/hook-handler.ts';
import { recordKey, type Batch, type Ctx } from '../../../../supabase/functions/_shared/connectors/core.ts';

const CK = 'ck_0123456789abcdef0123456789abcdef01234567';
const CS = 'cs_fedcba9876543210fedcba9876543210fedcba98';
const AUTH = `Basic ${Buffer.from(`${CK}:${CS}`).toString('base64')}`;
const iso = (i: number) => new Date(Date.UTC(2026, 11, 1) + i * 60_000).toISOString().slice(0, 19);
const customers = Array.from({ length: 1050 }, (_, i) => ({ id: i + 1, email: `c${i}@shop.in`, first_name: i === 0 ? 'अनन्या 🌸' : `C${i}` }));
const orders = Array.from({ length: 250 }, (_, i) => ({ id: 5000 + i, total: '1299.50', billing: { email: `c${i}@shop.in` }, date_modified_gmt: iso(i) }));
const notes = new Map<number, Array<{ note: string }>>();
let faults: number[] = [];
function woo(s: Seen): Reply {
  if (faults.length) return { status: faults.shift()!, headers: { 'retry-after': '1' } };
  if (s.headers.authorization !== AUTH) return { status: 401, body: { code: 'woocommerce_rest_cannot_view', message: 'Sorry, you cannot list resources.' } };
  const u = new URL(s.url, 'http://x');
  const p = u.pathname.replace(/^\/wp-json\/wc\/v3\//, '');
  if (p === 'system_status') return { body: { environment: { version: '9.4.0' } } };
  const nm = p.match(/^orders\/(\d+)\/notes$/);
  if (nm) {
    const id = Number(nm[1]);
    if (!orders.some((o) => o.id === id)) return { status: 404, body: { code: 'woocommerce_rest_shop_order_invalid_id' } };
    if (s.method === 'POST') { notes.set(id, [...(notes.get(id) ?? []), { note: JSON.parse(s.body).note }]); return { status: 201, body: {} }; }
    return { body: notes.get(id) ?? [] };
  }
  const all = (p === 'customers' ? customers : p === 'orders' ? orders : []) as Array<Record<string, unknown>>;
  const since = u.searchParams.get('modified_after');
  const list = all.filter((r) => !since || String(r.date_modified_gmt) > since);
  const per = Number(u.searchParams.get('per_page')); const page = Number(u.searchParams.get('page'));
  return { body: list.slice((page - 1) * per, page * per), headers: { 'x-wp-totalpages': String(Math.max(1, Math.ceil(list.length / per))), 'x-wp-total': String(list.length) } };
}
const mock = await startMock(woo);
after(() => mock.close());
const T = wooType({ allowHttp: true });
const c = (cfg: Record<string, unknown> = {}, s: Record<string, string> = { consumer_key: CK, consumer_secret: CS }): Ctx => ctx(env(mock.url), { store_url: mock.url, ...cfg }, s);
async function drain(x: Ctx, cur: unknown = {}) { const out: Batch[] = []; for await (const b of T.pull!(x, cur)) out.push(b); return out; }

test('WC-01 customers pull: 1,050 across 11 pages; store test passes; Unicode intact [L mock]', async () => {
  const rows = (await drain(c())).flatMap((b) => b.rows);
  assert.equal(rows.length, 1050); assert.equal(new Set(rows.map((r) => r.id)).size, 1050);
  assert.equal(rows[0].first_name, 'अनन्या 🌸');
  const t = await T.test(c()); assert.equal(t.ok, true); assert.match(t.checks[0].detail!, /9\.4\.0/);
});

test('WC-02 orders: status=any, amount + billing email derived, modified_after incremental [L mock]', async () => {
  mock.set(woo);
  const b = await drain(c({ resource: 'orders' }));
  assert.equal(b[0].rows[0].total_num, 1299.5); assert.equal(b[0].rows[0].customer_email, 'c0@shop.in');
  assert.match(mock.seen[0].url, /status=any/);
  const end = b.at(-1)!.cursor as { maxSeen: string };
  assert.equal(end.maxSeen, iso(249));
  assert.equal((await drain(c({ resource: 'orders' }), end)).flatMap((x) => x.rows).length, 0);
});

test('WC-03 bad key/secret → red auth, secret not in message; missing secret → config [L mock]', async () => {
  const t = await T.test(c({}, { consumer_key: CK, consumer_secret: 'cs_wrong_wrong_wrong' }));
  assert.equal(t.ok, false); assert.equal(t.code, 'auth'); assert.doesNotMatch(t.message, /cs_/);
  const m = await T.test(c({}, {})); assert.equal(m.code, 'config');
});

test('WC-04 store URL: http refused, credentials in URL refused, private / metadata hosts blocked by SSRF guard [U]', async () => {
  assert.throws(() => storeBase('http://shop.example.com'), /https/);
  assert.throws(() => storeBase('https://u:p@shop.example.com'), /credentials/);
  assert.equal(storeBase('https://shop.example.com/store/'), 'https://shop.example.com/store/wp-json/wc/v3');
  const prod = wooType();
  for (const u of ['https://169.254.169.254', 'https://10.0.0.5', 'https://localhost']) {
    const r = await prod.test(ctx(env(''), { store_url: u }, { consumer_key: CK, consumer_secret: CS }));
    assert.equal(r.ok, false); assert.equal(r.code, 'blocked', u);
  }
});

test('WC-05 empty store / non-list response → 0 rows or clear invalid_data error [L mock]', async () => {
  mock.set((s) => (s.url.includes('products') ? { body: [], headers: { 'x-wp-totalpages': '0' } } : { body: { not: 'a list' } }));
  const b = await drain(c({ resource: 'products' }));
  assert.equal(b.length, 1); assert.equal(b[0].rows.length, 0); assert.equal(b[0].done, true);
  await assert.rejects(drain(c({ resource: 'customers' })), /not a list/);
});

test('WC-06 resume: stop after page 3, continue from the saved page with no gaps or repeats [L mock]', async () => {
  mock.set(woo);
  const first: Batch[] = [];
  for await (const b of T.pull!(c(), {})) { first.push(b); if (first.length === 3) break; }
  const rest = await drain(c(), first.at(-1)!.cursor);
  const ids = [...first, ...rest].flatMap((b) => b.rows.map((r) => r.id));
  assert.equal(ids.length, 1050); assert.equal(new Set(ids).size, 1050);
  const o1: Batch[] = [];
  for await (const b of T.pull!(c({ resource: 'orders', }), {})) { o1.push(b); if (o1.length === 1) break; }
  const o2 = await drain(c({ resource: 'orders' }), o1[0].cursor);
  assert.equal(new Set([...o1, ...o2].flatMap((b) => b.rows.map((r) => r.id))).size, 250);
});

test('WC-07 webhook: X-WC-Webhook-Signature (base64 HMAC of raw body) valid accepted, tampered refused [U]', async () => {
  const secret = 'wc_hook_secret_123';
  const body = JSON.stringify({ id: 5001, status: 'processing' });
  const sig = createHmac('sha256', secret).update(body).digest('base64');
  const deps: HookDeps = { lookup: async () => ({ connectorId: 'c1', tenantId: 't1', provider: 'woocommerce', status: 'active' }), secret: async () => secret, allow: () => true, record: async () => true, now: () => Date.now() };
  const id = '11111111-1111-4111-8111-111111111111';
  const h = (s: string) => new Headers({ 'x-wc-webhook-signature': s, 'x-wc-webhook-delivery-id': 'd-1', 'x-wc-webhook-topic': 'order.updated' });
  assert.equal((await handleHook(deps, 'POST', id, h(sig), new TextEncoder().encode(body), new URLSearchParams(), '1.2.3.4')).status, 200);
  assert.equal((await handleHook(deps, 'POST', id, h(sig), new TextEncoder().encode(body.replace('5001', '5002')), new URLSearchParams(), '1.2.3.4')).status, 401);
});

test('WC-08 429 / 503 → waits (Retry-After) and continues; no rows lost [L mock]', async () => {
  mock.set(woo); faults = [429, 503];
  const x = c(); const e = x.env as ReturnType<typeof env>;
  const rows = (await drain(x)).flatMap((b) => b.rows);
  assert.equal(rows.length, 1050); assert.ok(e.sleeps.length >= 2);
});

test('WC-09 push: order note added once (idempotent re-run), bad rows rejected, unknown order reported [L mock]', async () => {
  mock.set(woo);
  const r1 = await T.push!(c(), [{ id: 5000, note: 'Marbee: VIP follow-up' }, { id: 'x', note: '' }, { id: 999999, note: 'n' }]);
  assert.equal(r1.sent, 1); assert.deepEqual(r1.failed.map((f) => f.index), [1, 2]);
  const r2 = await T.push!(c(), [{ id: 5000, note: 'Marbee: VIP follow-up' }]);
  assert.equal(r2.sent, 1); assert.equal(notes.get(5000)!.length, 1);
});

test('WC-10 re-run full pull → 0 duplicates in the sink (upsert by id) [L mock]', async () => {
  mock.set(woo);
  const sink = new Sink();
  for (let k = 0; k < 2; k += 1) for (const b of await drain(c())) sink.write(b.rows.map((r) => ({ key: recordKey(r, ['id']), row: r })));
  assert.equal(sink.rows.size, 1050); assert.equal(sink.inserted, 1050); assert.equal(sink.updated, 1050);
});
