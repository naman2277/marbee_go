// Certification suite: Shopify (connector #11, D-060). 10 cases.
// Run: node --test apps/web/tests/connectors/shopify.test.ts
// Tier L (mock): a local server implements the Admin REST endpoints, Link/page_info pagination, the call-limit
// header and 429. Webhook HMAC uses Shopify's documented scheme. FIXTURE-ONLY — the live run against a Shopify
// development store is PENDING the founder's Partner account. Not certifiable yet.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { startMock, env, ctx, Sink, type Seen, type Reply } from './harness.ts';
import { shopifyType, shopDomain } from '../../../../supabase/functions/_shared/connectors/shopify.ts';
import { handleHook, type HookDeps } from '../../../../supabase/functions/_shared/connectors/hook-handler.ts';
import { recordKey, type Batch, type Ctx } from '../../../../supabase/functions/_shared/connectors/core.ts';

const TOKEN = 'test-admin-token-not-real-0001';
const iso = (i: number) => new Date(Date.UTC(2026, 11, 1) + i * 60_000).toISOString();
let customers = Array.from({ length: 600 }, (_, i) => ({ id: 1000 + i, email: `c${i}@shop.in`, tags: i === 0 ? 'vip' : '', updated_at: iso(i) }));
const orders = Array.from({ length: 5000 }, (_, i) => ({ id: 9000 + i, email: `c${i % 600}@shop.in`, total_price: '499.00', updated_at: iso(i) }));
const products = [{ id: 1, title: 'कुर्ता Cotton 🧵', updated_at: iso(1) }];
let throttle = 0;
function shop(s: Seen): Reply {
  if (s.headers['x-shopify-access-token'] !== TOKEN) return { status: 401, body: { errors: '[API] Invalid API key or access token' } };
  if (throttle > 0) { throttle -= 1; return { status: 429, headers: { 'retry-after': '2.0' } }; }
  const u = new URL(s.url, 'http://x');
  const m = u.pathname.match(/^\/admin\/api\/2025-10\/(\w+)(?:\/(\d+))?\.json$/);
  if (!m) return { status: 404 };
  if (m[1] === 'shop') return { body: { shop: { name: 'Test Store' } } };
  if (m[2] && m[1] === 'customers') {
    const cst = customers.find((x) => x.id === Number(m[2]));
    if (!cst) return { status: 404 };
    if (s.method === 'PUT') { cst.tags = JSON.parse(s.body).customer.tags; return { body: { customer: cst } }; }
    return { body: { customer: { id: cst.id, tags: cst.tags } } };
  }
  const all = (m[1] === 'customers' ? customers : m[1] === 'orders' ? orders : products) as Array<{ updated_at: string }>;
  const pi = u.searchParams.get('page_info');
  if (pi && (u.searchParams.get('updated_at_min') || u.searchParams.get('order'))) return { status: 400, body: { errors: 'page_info with filters' } };
  const [since, off] = pi ? JSON.parse(Buffer.from(pi, 'base64url').toString()) : [u.searchParams.get('updated_at_min') ?? '', 0];
  const list = all.filter((r) => !since || r.updated_at >= since);
  const page = list.slice(off, off + 250);
  const headers: Record<string, string> = { 'x-shopify-shop-api-call-limit': '3/40' };
  if (off + 250 < list.length) headers.link = `<https://test-store.myshopify.com${u.pathname}?limit=250&page_info=${Buffer.from(JSON.stringify([since, off + 250])).toString('base64url')}>; rel="next"`;
  return { body: { [m[1]]: page }, headers };
}
const mock = await startMock(shop);
after(() => mock.close());
const T = shopifyType(() => mock.url);
const c = (cfg: Record<string, unknown> = {}, token = TOKEN): Ctx => ctx(env(mock.url), { shop_domain: 'test-store.myshopify.com', ...cfg }, { access_token: token });
async function drain(x: Ctx, cur: unknown = {}) { const out: Batch[] = []; for await (const b of T.pull!(x, cur)) out.push(b); return out; }

test('SH-01 customers pull: all 600 across pages, store test passes [L mock]', async () => {
  const rows = (await drain(c({ resource: 'customers' }))).flatMap((b) => b.rows);
  assert.equal(rows.length, 600); assert.equal(new Set(rows.map((r) => r.id)).size, 600);
  assert.equal((await T.test(c())).ok, true);
});

test('SH-02 orders pull: status=any, amount and customer email derived [L mock]', async () => {
  mock.set(shop);
  const b = await drain(c({ resource: 'orders' }));
  assert.equal(b[0].rows[0].total_price_num, 499);
  assert.equal(b[0].rows[0].customer_email, 'c0@shop.in');
  assert.match(mock.seen[0].url, /status=any/);
});

test('SH-03 products pull: Unicode titles intact [L mock]', async () => {
  const rows = (await drain(c({ resource: 'products' }))).flatMap((b) => b.rows);
  assert.equal(rows[0].title, 'कुर्ता Cotton 🧵');
});

test('SH-04 bad / revoked token → red, clear reason, token not leaked; shop domain pinned to *.myshopify.com [L mock]', async () => {
  const r = await T.test(c({}, 'test-admin-token-revoked-0002'));
  assert.equal(r.code, 'auth'); assert.match(r.message, /revoked or missing scopes/);
  assert.ok(!JSON.stringify(r).includes('token-revoked-0002'));
  assert.equal(shopDomain('a.myshopify.com/../x'), 'a.myshopify.com', 'any path is dropped');
  for (const d of ['evil.com', 'test-store.myshopify.com.evil.com', '169.254.169.254', 'user@a.myshopify.com', 'a.myshopify.com:8080']) {
    assert.throws(() => shopDomain(d), /myshopify\.com/, d);
  }
  assert.equal(shopDomain('https://Test-Store.myshopify.com/admin'), 'test-store.myshopify.com');
});

test('SH-05 webhook HMAC (X-Shopify-Hmac-Sha256, base64 of raw body): valid accepted, tampered refused [U]', async () => {
  const secret = 'shpss_webhook_secret_0123456789';
  const body = JSON.stringify({ id: 820982911946154500, email: 'jon@example.com', total_price: '199.00' });
  const good = createHmac('sha256', secret).update(body).digest('base64');
  const deps: HookDeps = { lookup: async () => ({ connectorId: 'c', tenantId: 't', provider: 'shopify', status: 'active' }), secret: async () => secret, allow: () => true, record: async () => true, now: () => Date.now() };
  const ep = '11111111-2222-4333-8444-555555555555';
  const ok = await handleHook(deps, 'POST', ep, new Headers({ 'x-shopify-hmac-sha256': good, 'x-shopify-webhook-id': 'wh-1', 'x-shopify-topic': 'orders/create' }), new TextEncoder().encode(body), new URLSearchParams(), '1.1.1.1');
  assert.equal(ok.status, 200);
  const bad = await handleHook(deps, 'POST', ep, new Headers({ 'x-shopify-hmac-sha256': good }), new TextEncoder().encode(body.replace('199', '1')), new URLSearchParams(), '1.1.1.1');
  assert.equal(bad.status, 401);
});

test('SH-06 webhook retries with the same X-Shopify-Webhook-Id are deduped [U]', async () => {
  const secret = 'shpss_webhook_secret_0123456789';
  const seen = new Set<string>();
  const deps: HookDeps = { lookup: async () => ({ connectorId: 'c', tenantId: 't', provider: 'shopify', status: 'active' }), secret: async () => secret, allow: () => true, record: async (_e, ev) => { if (seen.has(ev.eventId)) return false; seen.add(ev.eventId); return true; }, now: () => Date.now() };
  const body = '{"id":1}';
  const h = () => new Headers({ 'x-shopify-hmac-sha256': createHmac('sha256', secret).update(body).digest('base64'), 'x-shopify-webhook-id': 'b54557e4-bdd9-4b37-8a5f-bf7d70bcd043' });
  const ep = '11111111-2222-4333-8444-555555555555';
  const r1 = await handleHook(deps, 'POST', ep, h(), new TextEncoder().encode(body), new URLSearchParams(), '1.1.1.1');
  const r2 = await handleHook(deps, 'POST', ep, h(), new TextEncoder().encode(body), new URLSearchParams(), '1.1.1.1');
  assert.deepEqual([(r1.body as { duplicate: boolean }).duplicate, (r2.body as { duplicate: boolean }).duplicate], [false, true]);
});

test('SH-07 5,000 orders via page_info cursor (no filters with page_info); resume after a kill [L mock]', async () => {
  mock.set(shop);
  const rows = (await drain(c({ resource: 'orders' }))).flatMap((b) => b.rows);
  assert.equal(rows.length, 5000);
  const it = T.pull!(c({ resource: 'orders' }), {});
  const b1 = (await it.next()).value as Batch; await it.return?.(undefined);
  const rest = (await drain(c({ resource: 'orders' }), b1.cursor)).flatMap((b) => b.rows);
  assert.equal(b1.rows.length + rest.length, 5000);
});

test('SH-08 429 leaky bucket: honours Retry-After 2.0 s and continues; slows down near the call limit [L mock]', async () => {
  throttle = 2;
  const e = env(mock.url);
  const x = ctx(e, { shop_domain: 'test-store.myshopify.com', resource: 'products' }, { access_token: TOKEN });
  const rows = []; for await (const b of T.pull!(x, {})) rows.push(...b.rows);
  assert.equal(rows.length, 1); assert.deepEqual(e.sleeps, [2000, 2000]);
  mock.set((s) => { const r = shop(s); r.headers = { ...r.headers, 'x-shopify-shop-api-call-limit': '39/40' }; return r; });
  const e2 = env(mock.url);
  for await (const _ of T.pull!(ctx(e2, { shop_domain: 'test-store.myshopify.com', resource: 'products' }, { access_token: TOKEN }), {})) { /* */ }
  assert.deepEqual(e2.sleeps, [1000]);
  mock.set(shop);
});

test('SH-09 push: add tags to customers (merged with existing, idempotent on re-run, bad rows rejected) [L mock]', async () => {
  mock.set(shop);
  const r = await T.push!(c(), [{ id: 1000, tags: 'winback, vip' }, { id: 1001, tags: 'winback' }, { id: 'x', tags: 'a' }], 'k');
  assert.equal(r.sent, 2); assert.equal(r.failed.length, 1);
  assert.equal(customers[0].tags, 'vip, winback');
  const puts = mock.seen.filter((s) => s.method === 'PUT').length;
  await T.push!(c(), [{ id: 1000, tags: 'winback' }], 'k');
  assert.equal(mock.seen.filter((s) => s.method === 'PUT').length, puts, 'already tagged → no second write');
});

test('SH-10 incremental: re-run from updated_at high-water mark fetches only changed rows; 0 duplicates [L mock]', async () => {
  mock.set(shop);
  customers = customers.map((x) => ({ ...x }));
  const sink = new Sink();
  const r1 = await drain(c({ resource: 'customers' }));
  sink.write(r1.flatMap((b) => b.rows).map((r) => ({ key: recordKey(r, ['id']), row: r })));
  customers[5] = { ...customers[5], email: 'changed@shop.in', updated_at: iso(10_000) };
  const r2 = await drain(c({ resource: 'customers' }), r1[r1.length - 1].cursor);
  const changed = r2.flatMap((b) => b.rows);
  assert.ok(changed.length <= 2 && changed.some((r) => r.email === 'changed@shop.in'), `only changed rows (${changed.length})`);
  sink.write(changed.map((r) => ({ key: recordKey(r, ['id']), row: r })));
  assert.equal(sink.rows.size, 600);
});
