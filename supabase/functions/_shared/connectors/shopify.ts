// Shopify connector (D-060 #11): pull customers / orders / products (Admin REST, cursor pagination via Link
// page_info, incremental by updated_at), push customer tags, and receive webhooks (HMAC, see webhooks.ts).
// The shop host is pinned to *.myshopify.com, so a tenant can't point the token at another server.

import { ConnectorError, discoverColumns, getPath, httpCall, parseJson, str } from './core.ts';
import type { Batch, ConnectorType, Ctx, Row, TestResult } from './core.ts';

export const SHOPIFY_API_VERSION = '2025-10';
const SHOPIFY_RESOURCES = new Set(['customers', 'orders', 'products']);
export type ShopifyHost = (shop: string) => string; // → base URL, e.g. https://<shop>
export const shopifyHost: ShopifyHost = (shop) => `https://${shop}`;

export function shopDomain(raw: unknown): string {
  const d = str(raw).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!/^[a-z0-9][a-z0-9-]{0,60}\.myshopify\.com$/.test(d)) throw new ConnectorError('config', 'Shop must be your-store.myshopify.com');
  return d;
}

function nextPageInfo(h: Headers): string | undefined {
  const link = h.get('link') ?? '';
  const m = link.split(',').map((p) => p.match(/<([^>]+)>\s*;\s*rel="?next"?/)).find(Boolean);
  if (!m) return undefined;
  return new URL(m[1]).searchParams.get('page_info') ?? undefined;
}

export function shopifyType(host: ShopifyHost = shopifyHost): ConnectorType {
  const call = async (ctx: Ctx, path: string, init: { method?: string; body?: string } = {}) => {
    const token = ctx.secrets.access_token ?? '';
    if (!token) throw new ConnectorError('config', 'Admin API access token not set');
    const base = `${host(shopDomain(ctx.config.shop_domain))}/admin/api/${str(ctx.config.api_version) || SHOPIFY_API_VERSION}`;
    const res = await httpCall(ctx, { url: `${base}/${path}`, method: init.method ?? 'GET', headers: { 'x-shopify-access-token': token, 'content-type': 'application/json', accept: 'application/json' }, body: init.body });
    // Leaky bucket: slow down before Shopify has to say 429.
    const [used, max] = (res.headers.get('x-shopify-shop-api-call-limit') ?? '').split('/').map(Number);
    if (used && max && used >= max - 2) await ctx.env.sleep(1000);
    return res;
  };
  return {
    key: 'shopify',
    version: '1.0.0',
    directions: ['pull', 'push'],
    secretKeys: ['access_token', 'signing_secret'],
    async test(ctx: Ctx): Promise<TestResult> {
      try {
        const shop = shopDomain(ctx.config.shop_domain);
        const res = await call(ctx, 'shop.json');
        const name = str(getPath(parseJson(res.text), 'shop.name'));
        return { ok: true, checks: [{ label: 'Store', ok: true, detail: `${name} (${shop})` }], message: 'Connection test passed' };
      } catch (e) {
        const err = e instanceof ConnectorError ? e : new ConnectorError('network', 'Could not reach Shopify');
        const message = err.code === 'auth' ? 'Shopify refused the access token (revoked or missing scopes)' : err.message;
        return { ok: false, checks: [{ label: 'Store', ok: false, detail: message }], message, code: err.code };
      }
    },
    async discover(ctx) {
      for await (const b of this.pull!(ctx, {})) return discoverColumns(b.rows);
      return [];
    },
    async *pull(ctx: Ctx, cursorIn: unknown): AsyncGenerator<Batch> {
      const resource = str(ctx.config.resource) || 'customers';
      if (!SHOPIFY_RESOURCES.has(resource)) throw new ConnectorError('config', `Unknown resource "${resource}"`);
      const cur = (cursorIn ?? {}) as { page_info?: string; since?: string; maxSeen?: string };
      const since = cur.since ?? cur.maxSeen;
      let pageInfo = cur.page_info;
      let maxSeen = cur.maxSeen;
      let total = 0;
      for (;;) {
        const qs = new URLSearchParams({ limit: '250' });
        if (pageInfo) qs.set('page_info', pageInfo); // with page_info Shopify forbids other filters
        else {
          qs.set('order', 'updated_at asc');
          if (since) qs.set('updated_at_min', since);
          if (resource === 'orders') qs.set('status', 'any');
        }
        const res = await call(ctx, `${resource}.json?${qs}`);
        const list = (getPath(parseJson(res.text), resource) as Row[] | undefined) ?? [];
        const rows = list.map((r) => {
          const u = str(r.updated_at); if (u && (!maxSeen || u > maxSeen)) maxSeen = u;
          if (resource === 'orders') return { ...r, total_price_num: Number(r.total_price ?? 0), customer_email: str(getPath(r, 'customer.email') ?? r.email) };
          return r;
        });
        total += rows.length;
        pageInfo = nextPageInfo(res.headers);
        const done = !pageInfo || total >= ctx.limits.maxRowsPerRun;
        yield { rows, rejected: [], cursor: done ? { maxSeen } : { page_info: pageInfo, since, maxSeen }, done };
        if (done) return;
      }
    },
    async push(ctx: Ctx, rows: Row[]) {
      // Add tags to customers: rows need { id (Shopify customer id) , tags: "a, b" }.
      const failed: Array<{ index: number; reason: string }> = [];
      let sent = 0;
      for (let i = 0; i < rows.length; i += 1) {
        const id = str(rows[i].id);
        const add = str(rows[i].tags).split(',').map((t) => t.trim()).filter(Boolean);
        if (!/^\d+$/.test(id) || !add.length) { failed.push({ index: i, reason: 'Needs a numeric customer id and tags' }); continue; }
        try {
          const cur = str(getPath(parseJson((await call(ctx, `customers/${id}.json?fields=id,tags`)).text), 'customer.tags')).split(',').map((t) => t.trim()).filter(Boolean);
          const merged = [...new Set([...cur, ...add])];
          if (merged.length === cur.length) { sent += 1; continue; } // already tagged: idempotent no-op
          await call(ctx, `customers/${id}.json`, { method: 'PUT', body: JSON.stringify({ customer: { id: Number(id), tags: merged.join(', ') } }) });
          sent += 1;
        } catch (e) {
          if (e instanceof ConnectorError && e.code === 'auth') throw e;
          failed.push({ index: i, reason: e instanceof Error ? e.message : 'Failed' });
        }
      }
      return { sent, failed };
    },
  };
}
