// Connector SDK core (D-060). Pure TypeScript: no Deno-only APIs, so the same code runs in edge functions and in
// `node --test`. Network, clock and sleep are injected so tests can drive faults (timeouts, 429, 5xx) exactly.
//
// Every connector type implements ConnectorType. A run is: test() → discover() → pull()/push(), with errors
// classified into ConnectorError codes the health model understands (auth → red, transient → amber + retry).

export type ErrorCode =
  | 'auth'            // credentials rejected (401/403, bad key, bad signature)  → red, no retry
  | 'config'          // missing/invalid settings                               → red, no retry
  | 'blocked'         // target refused by the SSRF guard                       → red, no retry
  | 'not_found'       // resource missing (404, no such sheet/bucket/table)     → red, no retry
  | 'timeout'         // took longer than the limit                             → amber, retry
  | 'network'         // could not connect / DNS / reset                        → amber, retry
  | 'rate_limited'    // 429 / quota                                            → amber, retry after
  | 'server'          // 5xx                                                    → amber, retry
  | 'too_large'       // over a size/row limit                                  → red for this input
  | 'invalid_data'    // payload can't be parsed                                → row/batch rejected
  | 'replay'          // inbound event outside the replay window / duplicate    → refused
  | 'client';         // other 4xx                                              → red, no retry

export class ConnectorError extends Error {
  code: ErrorCode;
  status?: number;
  retryAfterMs?: number;
  constructor(code: ErrorCode, message: string, opts: { status?: number; retryAfterMs?: number } = {}) {
    super(message);
    this.code = code;
    this.status = opts.status;
    this.retryAfterMs = opts.retryAfterMs;
  }
  get transient(): boolean {
    return this.code === 'timeout' || this.code === 'network' || this.code === 'rate_limited' || this.code === 'server';
  }
}

export type Row = Record<string, unknown>;
export type RejectedRow = { index: number; reason: string; row?: Row };
export type Batch = { rows: Row[]; rejected: RejectedRow[]; cursor: unknown; done: boolean };
export type Check = { label: string; ok: boolean; detail?: string };
export type TestResult = { ok: boolean; checks: Check[]; message: string; code?: ErrorCode };
export type PushResult = { sent: number; failed: RejectedRow[] };
export type SourceColumn = { name: string; type: 'text' | 'number' | 'boolean' | 'date' | 'json' };

export type Env = {
  fetch: typeof fetch;
  /** Throws ConnectorError('blocked') for private / metadata / loopback targets (DNS resolved). */
  guardUrl: (url: string) => Promise<void>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
};

export type Ctx = {
  env: Env;
  config: Record<string, unknown>;
  secrets: Record<string, string>;
  limits: Limits;
  /** The workspace this run belongs to (from the connector row, never from a request). */
  tenantId?: string;
  /** Server-side file access (Storage), for file connectors. Paths must start with `<tenantId>/`. */
  files?: { read(path: string): Promise<Uint8Array>; write?(path: string, data: Uint8Array): Promise<void> };
  /** Spreadsheet reader (SheetJS), injected: node tests pass the npm package, the edge passes esm.sh. */
  xlsx?: XlsxReader;
  log?: (msg: string) => void; // must never be given secrets
};

export type XlsxReader = {
  read(data: Uint8Array, opts: { type: 'array'; cellDates?: boolean; dense?: boolean }): { SheetNames: string[]; Sheets: Record<string, unknown> };
  utils: { sheet_to_json(sheet: unknown, opts: { header: 1; raw?: boolean; defval?: unknown; blankrows?: boolean }): unknown[][] };
};

export type Limits = { maxRowsPerRun: number; maxBytes: number; timeoutMs: number; maxRetries: number };
export const DEFAULT_LIMITS: Limits = { maxRowsPerRun: 100_000, maxBytes: 20 * 1024 * 1024, timeoutMs: 15_000, maxRetries: 4 };

export interface ConnectorType {
  key: string;
  version: string;
  directions: ReadonlyArray<'pull' | 'push'>;
  secretKeys: ReadonlyArray<string>;
  test(ctx: Ctx): Promise<TestResult>;
  discover?(ctx: Ctx): Promise<SourceColumn[]>;
  pull?(ctx: Ctx, cursor: unknown): AsyncGenerator<Batch>;
  push?(ctx: Ctx, rows: Row[], idempotencyKey: string): Promise<PushResult>;
  /** Turn a stored inbound event into rows when the event only carries an id (e.g. Meta leadgen_id). */
  expandInbound?(ctx: Ctx, payload: unknown): Promise<{ rows: Row[]; rejected: RejectedRow[] }>;
}

// ---------------------------------------------------------------------------------------------- helpers

export const str = (v: unknown): string => (v === null || v === undefined ? '' : String(v));

/** Mask a secret for display: last 4 chars only, never the whole value (short values → "set"). */
export function maskSecret(v: string): string {
  return v.length >= 8 ? `••••${v.slice(-4)}` : 'set';
}

/** Remove any secret value that might have ended up in a message (errors from vendors sometimes echo input). */
export function redact(message: string, secrets: Record<string, string>): string {
  let out = message;
  for (const v of Object.values(secrets)) {
    if (v && v.length >= 4) out = out.split(v).join('••••');
  }
  return out.slice(0, 500);
}

export function parseRetryAfter(h: string | null, nowMs: number): number | undefined {
  if (!h) return undefined;
  const s = Number(h);
  if (Number.isFinite(s)) return Math.max(0, Math.min(s * 1000, 120_000));
  const d = Date.parse(h);
  return Number.isFinite(d) ? Math.max(0, Math.min(d - nowMs, 120_000)) : undefined;
}

/** Exponential backoff with full jitter, capped. attempt starts at 0. */
export function backoffMs(attempt: number, baseMs = 500, capMs = 30_000, rand = Math.random): number {
  return Math.floor(rand() * Math.min(capMs, baseMs * 2 ** attempt));
}

export function classifyStatus(status: number, retryAfterMs?: number): ConnectorError | null {
  if (status < 400) return null;
  if (status === 401 || status === 403) return new ConnectorError('auth', `Credentials rejected (HTTP ${status})`, { status });
  if (status === 404) return new ConnectorError('not_found', 'Not found (HTTP 404)', { status });
  if (status === 408) return new ConnectorError('timeout', 'Request timed out (HTTP 408)', { status });
  if (status === 413) return new ConnectorError('too_large', 'Payload too large (HTTP 413)', { status });
  if (status === 429) return new ConnectorError('rate_limited', 'Rate limited (HTTP 429)', { status, retryAfterMs });
  if (status >= 500) return new ConnectorError('server', `Server error (HTTP ${status})`, { status, retryAfterMs });
  return new ConnectorError('client', `Request refused (HTTP ${status})`, { status });
}

export type HttpRequest = { url: string; method?: string; headers?: Record<string, string>; body?: string | Uint8Array };
export type HttpResponse = { status: number; headers: Headers; text: string; /** raw body, for binary files (S3, Drive) */ bytes: Uint8Array };

/**
 * One guarded HTTP call: SSRF guard on the URL, redirects never followed, hard timeout, size cap on the body read.
 * Retries transient failures (timeout, network, 429, 5xx) with backoff, honouring Retry-After.
 */
export async function httpCall(ctx: Ctx, req: HttpRequest, opts: { retries?: number; acceptStatus?: (s: number) => boolean } = {}): Promise<HttpResponse> {
  const retries = opts.retries ?? ctx.limits.maxRetries;
  let last: ConnectorError | null = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await httpOnce(ctx, req, opts.acceptStatus);
    } catch (e) {
      const err = e instanceof ConnectorError ? e : new ConnectorError('network', 'Could not connect');
      if (!err.transient || attempt === retries) throw err;
      last = err;
      await ctx.env.sleep(err.retryAfterMs ?? backoffMs(attempt));
    }
  }
  throw last ?? new ConnectorError('network', 'Could not connect');
}

async function httpOnce(ctx: Ctx, req: HttpRequest, acceptStatus?: (s: number) => boolean): Promise<HttpResponse> {
  await ctx.env.guardUrl(req.url);
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), ctx.limits.timeoutMs);
  let res: Response;
  try {
    res = await ctx.env.fetch(req.url, {
      method: req.method ?? 'GET',
      headers: req.headers,
      body: req.body as BodyInit | undefined,
      redirect: 'manual',
      signal: ac.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    const msg = e instanceof Error ? `${e.name} ${e.message}` : '';
    if (/abort|timeout/i.test(msg)) throw new ConnectorError('timeout', `Timed out after ${Math.round(ctx.limits.timeoutMs / 1000)}s`);
    throw new ConnectorError('network', 'Could not connect');
  }
  let bytes: Uint8Array = new Uint8Array(0);
  try {
    bytes = await readCapped(res, ctx.limits.maxBytes);
  } catch (e) {
    clearTimeout(timer);
    if (e instanceof ConnectorError) throw e;
    throw new ConnectorError('timeout', `Timed out after ${Math.round(ctx.limits.timeoutMs / 1000)}s`);
  }
  clearTimeout(timer);
  const text = new TextDecoder().decode(bytes);
  if (res.status >= 300 && res.status < 400) {
    throw new ConnectorError('client', `Redirect (HTTP ${res.status}) not followed`, { status: res.status });
  }
  if (acceptStatus?.(res.status)) return { status: res.status, headers: res.headers, text, bytes };
  const err = classifyStatus(res.status, parseRetryAfter(res.headers.get('retry-after'), ctx.env.now()));
  if (err) throw err;
  return { status: res.status, headers: res.headers, text, bytes };
}

async function readCapped(res: Response, maxBytes: number): Promise<Uint8Array> {
  const len = Number(res.headers.get('content-length') ?? '0');
  if (len > maxBytes) {
    await res.body?.cancel();
    throw new ConnectorError('too_large', `Response larger than ${Math.round(maxBytes / 1024 / 1024)} MB`);
  }
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new ConnectorError('too_large', `Response larger than ${Math.round(maxBytes / 1024 / 1024)} MB`);
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { all.set(c, off); off += c.byteLength; }
  return all;
}

export function parseJson(text: string, what = 'response'): unknown {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    throw new ConnectorError('invalid_data', `The ${what} is not valid JSON`);
  }
}

/** Read a dotted path ("data.items", "meta.next_cursor", "items[0].id") from a JSON value. "" or "$" = the value. */
export function getPath(v: unknown, path: string): unknown {
  const p = path.replace(/^\$\.?/, '').trim();
  if (!p) return v;
  let cur: unknown = v;
  for (const part of p.split('.').flatMap((s) => s.split(/\[(\d+)\]/).filter(Boolean))) {
    if (cur === null || cur === undefined) return undefined;
    cur = /^\d+$/.test(part) && Array.isArray(cur) ? cur[Number(part)] : (cur as Record<string, unknown>)[part];
  }
  return cur;
}

/** Stable key for idempotency: the mapped key field(s), else a hash-free canonical JSON of the row. */
export function recordKey(row: Row, keyFields: string[]): string {
  if (keyFields.length) {
    const parts = keyFields.map((k) => str(row[k]).trim());
    if (parts.every((p) => p !== '')) return parts.join('\u001f');
  }
  return canonicalJson(row);
}

export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
}

// ---------------------------------------------------------------------------------------------- schema drift

export type Drift = { added: string[]; missing: string[]; renamed: Array<{ from: string; to: string }> };

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Compare incoming columns with the saved (mapped) ones. A rename = one missing + one added with the same normalised name. */
export function detectDrift(saved: string[], incoming: string[]): Drift {
  const inc = new Set(incoming);
  const sav = new Set(saved);
  let missing = saved.filter((c) => !inc.has(c));
  let added = incoming.filter((c) => !sav.has(c));
  const renamed: Drift['renamed'] = [];
  for (const m of [...missing]) {
    const hit = added.find((a) => norm(a) === norm(m));
    if (hit) {
      renamed.push({ from: m, to: hit });
      missing = missing.filter((x) => x !== m);
      added = added.filter((x) => x !== hit);
    }
  }
  return { added, missing, renamed };
}

export function hasDrift(d: Drift): boolean {
  return d.added.length + d.missing.length + d.renamed.length > 0;
}

/** Infer a simple column type from sample values. */
export function inferType(values: unknown[]): SourceColumn['type'] {
  const vs = values.filter((v) => v !== null && v !== undefined && v !== '');
  if (!vs.length) return 'text';
  if (vs.every((v) => typeof v === 'object')) return 'json';
  if (vs.every((v) => typeof v === 'boolean' || /^(true|false)$/i.test(String(v)))) return 'boolean';
  if (vs.every((v) => typeof v === 'number' || /^-?\d+(\.\d+)?$/.test(String(v)))) return 'number';
  if (vs.every((v) => /^\d{4}-\d{2}-\d{2}([T ][\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(String(v)))) return 'date';
  return 'text';
}

export function discoverColumns(rows: Row[]): SourceColumn[] {
  const names: string[] = [];
  for (const r of rows.slice(0, 200)) for (const k of Object.keys(r)) if (!names.includes(k)) names.push(k);
  return names.map((name) => ({ name, type: inferType(rows.slice(0, 200).map((r) => r[name])) }));
}

export function failResult(e: unknown, secrets: Record<string, string>, checks: Check[] = []): TestResult {
  const err = e instanceof ConnectorError ? e : new ConnectorError('network', 'Unexpected error');
  const message = redact(err.message, secrets);
  return { ok: false, checks: [...checks, { label: 'Connection', ok: false, detail: message }], message, code: err.code };
}
