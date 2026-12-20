// Shared harness for connector certification suites (D-060).
// - startMock(): a local HTTP server whose behaviour each test scripts per request (status, headers, body, delay,
//   hang, reset). This is the "mock fault server": faults that real sandboxes can't produce on demand.
// - env(): a connector Env that allows ONLY the mock's origin through the real SSRF guard (everything else is
//   checked by the real guard with a fake resolver), with a recorded, instant sleep.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DEFAULT_LIMITS, type Ctx, type Env, type Limits } from '../../../../supabase/functions/_shared/connectors/core.ts';
import { guardUrlWith, type Resolver } from '../../../../supabase/functions/_shared/connectors/guard.ts';

export type Seen = { method: string; url: string; headers: IncomingMessage['headers']; body: string };
export type Reply = { status?: number; headers?: Record<string, string>; body?: string | object; delayMs?: number; hang?: boolean; reset?: boolean };
export type Handler = (req: Seen, n: number) => Reply | Promise<Reply>;

export async function startMock(handler: Handler) {
  const seen: Seen[] = [];
  let h = handler;
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const s: Seen = { method: req.method ?? 'GET', url: req.url ?? '/', headers: req.headers, body: Buffer.concat(chunks).toString('utf8') };
    seen.push(s);
    const r = await h(s, seen.length);
    if (r.reset) { req.socket.destroy(); return; }
    if (r.hang) return; // never answers: client must time out
    if (r.delayMs) await new Promise((x) => setTimeout(x, r.delayMs));
    const body = typeof r.body === 'string' ? r.body : r.body === undefined ? '' : JSON.stringify(r.body);
    res.writeHead(r.status ?? 200, { 'content-type': typeof r.body === 'string' ? 'text/plain' : 'application/json', ...r.headers });
    res.end(body);
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    seen,
    set(next: Handler) { h = next; seen.length = 0; },
    close: () => new Promise<void>((ok) => { server.closeAllConnections(); server.close(() => ok()); }),
  };
}

export const publicResolver: Resolver = async (host) => (host.endsWith('.example.com') ? ['93.184.216.34'] : ['93.184.216.34']);

export function env(mockOrigin: string, opts: { resolver?: Resolver; now?: number } = {}): Env & { sleeps: number[] } {
  const sleeps: number[] = [];
  return {
    fetch: globalThis.fetch,
    guardUrl: async (u: string) => {
      if (mockOrigin && u.startsWith(mockOrigin)) return; // the local mock only; every other URL gets the real guard
      await guardUrlWith(u, opts.resolver ?? publicResolver);
    },
    sleep: async (ms: number) => { sleeps.push(ms); },
    now: () => opts.now ?? Date.now(),
    sleeps,
  };
}

export function ctx(e: Env, config: Record<string, unknown>, secrets: Record<string, string> = {}, limits: Partial<Limits> = {}): Ctx {
  return { env: e, config, secrets, limits: { ...DEFAULT_LIMITS, timeoutMs: 800, ...limits } };
}

/** In-memory sink with the same upsert-by-key semantics as connector_ingest_batch (sql/161). */
export class Sink {
  rows = new Map<string, Record<string, unknown>>();
  inserted = 0;
  updated = 0;
  write(keyed: Array<{ key: string; row: Record<string, unknown> }>) {
    for (const { key, row } of keyed) {
      if (this.rows.has(key)) { this.updated += 1; } else { this.inserted += 1; }
      this.rows.set(key, row);
    }
  }
}
