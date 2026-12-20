// WooCommerce connector (D-060 #12): pull customers / orders / products over the WC REST API v3 (page pagination
// via X-WP-TotalPages, incremental by modified_after), push order notes, and receive webhooks (HMAC in webhooks.ts).
// The store is any public HTTPS site, so every call goes through the SSRF guard; plain http is refused because the
// consumer key/secret travel in a Basic header.

import { ConnectorError, discoverColumns, httpCall, parseJson, str } from './core.ts';
import type { Batch, ConnectorType, Ctx, Row, TestResult } from './core.ts';

const WOO_RESOURCES = new Set(['customers', 'orders', 'products']);
const WOO_PER_PAGE = 100;

export function storeBase(raw: unknown, allowHttp = false): string {
  let u: URL;
  try { u = new URL(str(raw).trim()); } catch { throw new ConnectorError('config', 'Store URL is not valid (e.g. https://shop.example.com)'); }
  if (u.protocol !== 'https:' && !(allowHttp && u.protocol === 'http:')) throw new ConnectorError('config', 'Store URL must use https');
  if (u.username || u.password) throw new ConnectorError('config', 'Store URL must not contain credentials');
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}/wp-json/wc/v3`;
}

/** `allowHttp` exists only so tests can talk to the local mock server. */
export function wooType(opts: { allowHttp?: boolean } = {}): ConnectorType {
  const call = async (ctx: Ctx, path: string, init: { method?: string; body?: string } = {}) => {
    const key = ctx.secrets.consumer_key ?? '';
    const secret = ctx.secrets.consumer_secret ?? '';
    if (!key || !secret) throw new ConnectorError('config', 'Consumer key and secret not set');
    return await httpCall(ctx, {
      url: `${storeBase(ctx.config.store_url, opts.allowHttp)}/${path}`, method: init.method ?? 'GET', body: init.body,
      headers: { authorization: `Basic ${btoa(`${key}:${secret}`)}`, 'content-type': 'application/json', accept: 'application/json' },
    });
  };
  return {
    key: 'woocommerce',
    version: '1.0.0',
    directions: ['pull', 'push'],
    secretKeys: ['consumer_key', 'consumer_secret', 'signing_secret'],
    async test(ctx: Ctx): Promise<TestResult> {
      try {
        const res = await call(ctx, 'system_status?_fields=environment');
        const v = str((parseJson(res.text) as { environment?: { version?: string } })?.environment?.version);
        return { ok: true, checks: [{ label: 'Store API', ok: true, detail: v ? `WooCommerce ${v}` : 'reachable' }], message: 'Connection test passed' };
      } catch (e) {
        const err = e instanceof ConnectorError ? e : new ConnectorError('network', 'Could not reach the store');
        const message = err.code === 'auth' ? 'The store refused the consumer key/secret (needs Read or Read/Write)' : err.message;
        return { ok: false, checks: [{ label: 'Store API', ok: false, detail: message }], message, code: err.code };
      }
    },
    async discover(ctx) {
      for await (const b of this.pull!(ctx, {})) return discoverColumns(b.rows);
      return [];
    },
    async *pull(ctx: Ctx, cursorIn: unknown): AsyncGenerator<Batch> {
      const resource = str(ctx.config.resource) || 'customers';
      if (!WOO_RESOURCES.has(resource)) throw new ConnectorError('config', `Unknown resource "${resource}"`);
      const cur = (cursorIn ?? {}) as { page?: number; since?: string; maxSeen?: string };
      // Mid-run cursor (has page): keep the run's own filter. Final cursor: next run starts after the high-water mark.
      const since = cur.page !== undefined ? cur.since : cur.maxSeen;
      let page = cur.page ?? 1;
      let maxSeen = cur.maxSeen;
      let total = 0;
      for (;;) {
        const qs = new URLSearchParams({ per_page: String(WOO_PER_PAGE), page: String(page), orderby: resource === 'customers' ? 'id' : 'modified', order: 'asc' });
        if (since && resource !== 'customers') qs.set('modified_after', since);
        if (resource === 'orders') qs.set('status', 'any');
        const res = await call(ctx, `${resource}?${qs}`);
        const list = parseJson(res.text);
        if (!Array.isArray(list)) throw new ConnectorError('invalid_data', 'Store returned an unexpected response (not a list)');
        const rejected: Batch['rejected'] = [];
        const rows: Row[] = [];
        list.forEach((r: unknown, i: number) => {
          if (!r || typeof r !== 'object') { rejected.push({ index: i, reason: 'Not an object' }); return; }
          const row = r as Row;
          const m = str(row.date_modified_gmt || row.date_modified);
          if (m && (!maxSeen || m > maxSeen)) maxSeen = m;
          if (resource === 'orders') rows.push({ ...row, total_num: Number(row.total ?? 0), customer_email: str((row.billing as Row | undefined)?.email) });
          else rows.push(row);
        });
        total += rows.length;
        const pages = Number(res.headers.get('x-wp-totalpages') ?? '1') || 1;
        const done = page >= pages || list.length === 0 || total >= ctx.limits.maxRowsPerRun;
        page += 1;
        yield { rows, rejected, cursor: done ? { maxSeen } : { page, since, maxSeen }, done };
        if (done) return;
      }
    },
    async push(ctx: Ctx, rows: Row[]) {
      // Add a private note to orders: rows need { id (order id), note }. Idempotent per note text.
      const failed: Array<{ index: number; reason: string }> = [];
      let sent = 0;
      for (let i = 0; i < rows.length; i += 1) {
        const id = str(rows[i].id);
        const note = str(rows[i].note).trim();
        if (!/^\d+$/.test(id) || !note || note.length > 2000) { failed.push({ index: i, reason: 'Needs a numeric order id and a note (≤2000 chars)' }); continue; }
        try {
          const existing = parseJson((await call(ctx, `orders/${id}/notes?type=internal`)).text) as Array<{ note?: string }>;
          if (Array.isArray(existing) && existing.some((n) => str(n.note) === note)) { sent += 1; continue; }
          await call(ctx, `orders/${id}/notes`, { method: 'POST', body: JSON.stringify({ note, customer_note: false }) });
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
