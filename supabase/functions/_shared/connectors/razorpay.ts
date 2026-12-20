// Razorpay connector (D-060 #13): pull payments / orders / customers / refunds / settlements (read-only by design:
// Marbee never moves money), incremental by created_at, and receive webhooks (hex HMAC in webhooks.ts).
// API host is pinned to api.razorpay.com; amounts arrive in paise and get an exact rupee column.

import { ConnectorError, discoverColumns, httpCall, parseJson, str } from './core.ts';
import type { Batch, ConnectorType, Ctx, Row, TestResult } from './core.ts';

export const RAZORPAY_API = 'https://api.razorpay.com/v1';
const RZP_RESOURCES = new Set(['payments', 'orders', 'customers', 'refunds', 'settlements']);
const RZP_COUNT = 100;

/** Paise (integer) → rupees string with exactly 2 decimals, without floating-point error. */
export function paiseToRupees(p: unknown): string | null {
  const n = typeof p === 'number' ? p : Number(p);
  if (!Number.isSafeInteger(n)) return null;
  const sign = n < 0 ? '-' : '';
  const a = Math.abs(n);
  return `${sign}${Math.floor(a / 100)}.${String(a % 100).padStart(2, '0')}`;
}

export function razorpayType(base: string = RAZORPAY_API): ConnectorType {
  const call = async (ctx: Ctx, path: string) => {
    const id = ctx.secrets.key_id ?? str(ctx.config.key_id);
    const secret = ctx.secrets.key_secret ?? '';
    if (!/^rzp_(test|live)_[A-Za-z0-9]{8,32}$/.test(id) || !secret) throw new ConnectorError('config', 'Key ID (rzp_test_… / rzp_live_…) and key secret are required');
    return await httpCall(ctx, { url: `${base}/${path}`, headers: { authorization: `Basic ${btoa(`${id}:${secret}`)}`, accept: 'application/json' } });
  };
  const mode = (ctx: Ctx) => ((ctx.secrets.key_id ?? str(ctx.config.key_id)).startsWith('rzp_test_') ? 'test mode' : 'LIVE mode');
  return {
    key: 'razorpay',
    version: '1.0.0',
    directions: ['pull'],
    secretKeys: ['key_id', 'key_secret', 'signing_secret'],
    async test(ctx: Ctx): Promise<TestResult> {
      try {
        await call(ctx, 'payments?count=1');
        return { ok: true, checks: [{ label: 'Razorpay API', ok: true, detail: `Keys accepted (${mode(ctx)})` }], message: 'Connection test passed' };
      } catch (e) {
        const err = e instanceof ConnectorError ? e : new ConnectorError('network', 'Could not reach Razorpay');
        const message = err.code === 'auth' ? 'Razorpay refused the key ID / secret' : err.message;
        return { ok: false, checks: [{ label: 'Razorpay API', ok: false, detail: message }], message, code: err.code };
      }
    },
    async discover(ctx) {
      for await (const b of this.pull!(ctx, {})) return discoverColumns(b.rows);
      return [];
    },
    async *pull(ctx: Ctx, cursorIn: unknown): AsyncGenerator<Batch> {
      const resource = str(ctx.config.resource) || 'payments';
      if (!RZP_RESOURCES.has(resource)) throw new ConnectorError('config', `Unknown resource "${resource}"`);
      const cur = (cursorIn ?? {}) as { skip?: number; from?: number; maxSeen?: number };
      // Mid-run cursor (has skip): keep the run's own filter. Final cursor: next run starts after the high-water mark.
      const from = cur.skip !== undefined ? cur.from : cur.maxSeen;
      let skip = cur.skip ?? 0;
      let maxSeen = cur.maxSeen;
      for (;;) {
        const qs = new URLSearchParams({ count: String(RZP_COUNT), skip: String(skip) });
        if (from) qs.set('from', String(from));
        const j = parseJson((await call(ctx, `${resource}?${qs}`)).text) as { items?: unknown };
        if (!j || !Array.isArray(j.items)) throw new ConnectorError('invalid_data', 'Razorpay returned an unexpected response (no items)');
        const rows: Row[] = [];
        const rejected: Batch['rejected'] = [];
        (j.items as unknown[]).forEach((it, i) => {
          if (!it || typeof it !== 'object') { rejected.push({ index: i, reason: 'Not an object' }); return; }
          const r = it as Row;
          const at = Number(r.created_at);
          if (Number.isFinite(at) && (!maxSeen || at > maxSeen)) maxSeen = at;
          const extra: Row = {};
          for (const k of ['amount', 'amount_paid', 'amount_due', 'amount_refunded', 'fee', 'tax']) if (k in r) extra[`${k}_inr`] = paiseToRupees(r[k]);
          rows.push({ ...r, ...extra });
        });
        skip += j.items.length;
        const done = j.items.length < RZP_COUNT || skip >= ctx.limits.maxRowsPerRun;
        yield { rows, rejected, cursor: done ? { maxSeen } : { skip, from, maxSeen }, done };
        if (done) return;
      }
    },
  };
}
