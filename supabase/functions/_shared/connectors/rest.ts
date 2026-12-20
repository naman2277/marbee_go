// Generic REST API pull + push (D-060 connectors #3 and #4).
//
// Auth: none · api_key (header or query) · bearer · basic · oauth2_cc (client credentials, refreshed once on 401).
// Pagination: none · page · offset · cursor (next token at a JSON path) · link (RFC 5988 Link: rel="next").
// Incremental: `since_param` + `cursor_field` → only records changed since the highest value seen last run.
// Resume: the cursor saved after every batch says where to continue if a run is killed mid-way.

import { ConnectorError, discoverColumns, failResult, getPath, httpCall, parseJson, str } from './core.ts';
import type { Batch, ConnectorType, Ctx, PushResult, RejectedRow, Row, TestResult } from './core.ts';

export type RestCursor = { since?: string; page?: number; offset?: number; token?: string; nextUrl?: string; maxSeen?: string };

const MAX_PAGES_PER_RUN = 1000;

// ------------------------------------------------------------------------------------------------ auth

const tokenCache = new WeakMap<Ctx, { token: string; exp: number }>();

async function oauthToken(ctx: Ctx, force = false): Promise<string> {
  const cached = tokenCache.get(ctx);
  if (!force && cached && cached.exp > ctx.env.now() + 30_000) return cached.token;
  const tokenUrl = str(ctx.config.token_url);
  const clientId = str(ctx.config.client_id);
  const secret = ctx.secrets.client_secret ?? '';
  if (!tokenUrl || !clientId || !secret) throw new ConnectorError('config', 'OAuth2 needs token URL, client ID and client secret');
  const form = new URLSearchParams({ grant_type: 'client_credentials' });
  if (str(ctx.config.scope)) form.set('scope', str(ctx.config.scope));
  const res = await httpCall(ctx, {
    url: tokenUrl,
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${btoa(`${clientId}:${secret}`)}` },
    body: form.toString(),
  }, { retries: 2 });
  const j = parseJson(res.text, 'token response') as { access_token?: string; expires_in?: number };
  if (!j?.access_token) throw new ConnectorError('auth', 'Token endpoint returned no access_token');
  tokenCache.set(ctx, { token: j.access_token, exp: ctx.env.now() + (Number(j.expires_in) || 3600) * 1000 });
  return j.access_token;
}

async function authorize(ctx: Ctx, url: URL, headers: Record<string, string>, forceRefresh = false): Promise<void> {
  // `auth_type` / `auth_token` are the names the config panel (connector-meta.ts) uses.
  const mode = str(ctx.config.auth) || str(ctx.config.auth_type) || 'none';
  if (mode === 'api_key') {
    const key = ctx.secrets.api_key ?? ctx.secrets.auth_token ?? '';
    if (!key) throw new ConnectorError('config', 'API key not set');
    if (str(ctx.config.api_key_in) === 'query') url.searchParams.set(str(ctx.config.api_key_name) || 'api_key', key);
    else headers[(str(ctx.config.api_key_name) || 'x-api-key').toLowerCase()] = key;
  } else if (mode === 'bearer') {
    const bearer = ctx.secrets.bearer_token ?? ctx.secrets.auth_token;
    if (!bearer) throw new ConnectorError('config', 'Bearer token not set');
    headers.authorization = `Bearer ${bearer}`;
  } else if (mode === 'basic') {
    if (!str(ctx.config.username)) throw new ConnectorError('config', 'Username not set');
    headers.authorization = `Basic ${btoa(unescape(encodeURIComponent(`${str(ctx.config.username)}:${ctx.secrets.password ?? ctx.secrets.auth_token ?? ''}`)))}`;
  } else if (mode === 'oauth2_cc') {
    headers.authorization = `Bearer ${await oauthToken(ctx, forceRefresh)}`;
  } else if (mode !== 'none') {
    throw new ConnectorError('config', `Unknown auth mode "${mode}"`);
  }
}

function staticHeaders(ctx: Ctx): Record<string, string> {
  const h: Record<string, string> = { accept: 'application/json', 'user-agent': 'Marbee-Connectors/1' };
  const extra = ctx.config.headers;
  if (extra && typeof extra === 'object') {
    for (const [k, v] of Object.entries(extra as Record<string, unknown>)) {
      const name = k.toLowerCase();
      if (name === 'host' || name === 'authorization' || name.startsWith('x-forwarded')) continue;
      h[name] = str(v);
    }
  }
  return h;
}

/** Authenticated request; on 401 with OAuth2, refresh the token once and retry. */
async function authedCall(ctx: Ctx, rawUrl: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}) {
  for (let pass = 0; pass < 2; pass += 1) {
    const url = new URL(rawUrl);
    const headers = { ...staticHeaders(ctx), ...init.headers };
    await authorize(ctx, url, headers, pass === 1);
    try {
      return await httpCall(ctx, { url: url.toString(), method: init.method ?? 'GET', headers, body: init.body });
    } catch (e) {
      if (pass === 0 && e instanceof ConnectorError && e.code === 'auth' && (str(ctx.config.auth) || str(ctx.config.auth_type)) === 'oauth2_cc') continue;
      throw e;
    }
  }
  throw new ConnectorError('auth', 'Credentials rejected');
}

// ------------------------------------------------------------------------------------------------ pull

function nextLink(h: Headers): string | undefined {
  const link = h.get('link');
  if (!link) return undefined;
  for (const part of link.split(',')) {
    const m = part.match(/<([^>]+)>\s*;\s*rel="?next"?/i);
    if (m) return m[1];
  }
  return undefined;
}

function pageUrl(ctx: Ctx, cur: RestCursor): string {
  if (cur.nextUrl) return cur.nextUrl;
  const u = new URL(str(ctx.config.url));
  const pg = str(ctx.config.pagination) || 'none';
  const size = Number(ctx.config.page_size) || 100;
  if (pg === 'page') {
    u.searchParams.set(str(ctx.config.page_param) || 'page', String(cur.page ?? (Number(ctx.config.page_start ?? 1))));
    u.searchParams.set(str(ctx.config.size_param) || 'per_page', String(size));
  } else if (pg === 'offset') {
    u.searchParams.set(str(ctx.config.offset_param) || 'offset', String(cur.offset ?? 0));
    u.searchParams.set(str(ctx.config.limit_param) || 'limit', String(size));
  } else if (pg === 'cursor' && cur.token) {
    u.searchParams.set(str(ctx.config.cursor_param) || 'cursor', cur.token);
  } else if (pg === 'link') {
    u.searchParams.set(str(ctx.config.size_param) || 'per_page', String(size));
  }
  if (cur.since && str(ctx.config.since_param)) u.searchParams.set(str(ctx.config.since_param), cur.since);
  return u.toString();
}

function extractRows(ctx: Ctx, body: unknown): { rows: Row[]; rejected: RejectedRow[] } {
  const path = str(ctx.config.records_path) || str(ctx.config.payload_path);
  const v = getPath(body, path);
  if (v === undefined || v === null) {
    if (path) throw new ConnectorError('invalid_data', `No records at "${path}" in the response`);
    return { rows: [], rejected: [] };
  }
  const list = Array.isArray(v) ? v : [v];
  const rows: Row[] = [];
  const rejected: RejectedRow[] = [];
  list.forEach((r, i) => {
    if (r && typeof r === 'object' && !Array.isArray(r)) rows.push(r as Row);
    else rejected.push({ index: i, reason: 'Record is not an object' });
  });
  return { rows, rejected };
}

export async function* restPull(ctx: Ctx, cursorIn: unknown): AsyncGenerator<Batch> {
  if (!str(ctx.config.url)) throw new ConnectorError('config', 'URL not set');
  const saved = (cursorIn ?? {}) as RestCursor;
  // A fresh run starts from the high-water mark of the last completed run.
  let cur: RestCursor = { ...saved, since: saved.since ?? saved.maxSeen };
  const pg = str(ctx.config.pagination) || 'none';
  const size = Number(ctx.config.page_size) || 100;
  const cursorField = str(ctx.config.cursor_field);
  let total = 0;
  for (let i = 0; i < MAX_PAGES_PER_RUN; i += 1) {
    const res = await authedCall(ctx, pageUrl(ctx, cur));
    const body = parseJson(res.text);
    const { rows, rejected } = extractRows(ctx, body);
    total += rows.length;
    let maxSeen = cur.maxSeen;
    if (cursorField) for (const r of rows) { const v = str(r[cursorField]); if (v && (!maxSeen || v > maxSeen)) maxSeen = v; }

    let next: RestCursor | null = null;
    if (pg === 'page' && rows.length >= size) next = { ...cur, page: (cur.page ?? Number(ctx.config.page_start ?? 1)) + 1, maxSeen };
    else if (pg === 'offset' && rows.length >= size) next = { ...cur, offset: (cur.offset ?? 0) + rows.length, maxSeen };
    else if (pg === 'cursor') {
      const t = str(getPath(body, str(ctx.config.next_cursor_path) || 'next_cursor'));
      if (t && t !== cur.token && rows.length) next = { ...cur, token: t, maxSeen };
    } else if (pg === 'link') {
      const n = nextLink(res.headers);
      if (n) next = { ...cur, nextUrl: n, maxSeen };
    }
    const over = total >= ctx.limits.maxRowsPerRun;
    const done = !next || over;
    // When done, the saved cursor keeps only the high-water mark for the next incremental run.
    const outCursor: RestCursor = done ? { maxSeen } : next!;
    yield { rows: over ? rows.slice(0, rows.length - (total - ctx.limits.maxRowsPerRun)) : rows, rejected, cursor: outCursor, done };
    if (done) return;
    cur = next!;
  }
}

// ------------------------------------------------------------------------------------------------ push

export async function restPush(ctx: Ctx, rows: Row[], idempotencyKey: string): Promise<PushResult> {
  const url = str(ctx.config.url);
  if (!url) throw new ConnectorError('config', 'URL not set');
  if (!rows.length) return { sent: 0, failed: [] };
  const method = (str(ctx.config.method) || 'POST').toUpperCase();
  if (!['POST', 'PUT', 'PATCH'].includes(method)) throw new ConnectorError('config', `Method ${method} not allowed for push`);
  const mode = str(ctx.config.mode) || 'batch';
  const wrap = str(ctx.config.wrap_key);
  const maxBody = Math.min(Number(ctx.config.max_body_bytes) || 1024 * 1024, 5 * 1024 * 1024);
  const batchSize = Math.max(1, Math.min(Number(ctx.config.batch_size) || 100, 1000));
  const failed: RejectedRow[] = [];
  let sent = 0;

  // Build chunks by count AND byte size.
  const chunks: Array<{ start: number; rows: Row[] }> = [];
  if (mode === 'row') rows.forEach((r, i) => chunks.push({ start: i, rows: [r] }));
  else {
    let cur: Row[] = [];
    let start = 0;
    let bytes = 2;
    rows.forEach((r, i) => {
      const b = new TextEncoder().encode(JSON.stringify(r)).byteLength + 1;
      if (b + 2 > maxBody) { failed.push({ index: i, reason: 'Row larger than the request size limit' }); return; }
      if (cur.length && (cur.length >= batchSize || bytes + b > maxBody)) { chunks.push({ start, rows: cur }); cur = []; bytes = 2; }
      if (!cur.length) start = i;
      cur.push(r);
      bytes += b;
    });
    if (cur.length) chunks.push({ start, rows: cur });
  }

  for (let c = 0; c < chunks.length; c += 1) {
    const ch = chunks[c];
    const payload = mode === 'row' ? ch.rows[0] : wrap ? { [wrap]: ch.rows } : ch.rows;
    try {
      const res = await authedCall(ctx, url, {
        method,
        body: JSON.stringify(payload),
        headers: { 'content-type': 'application/json', 'idempotency-key': `${idempotencyKey}:${mode === 'row' ? ch.start : c}` },
      });
      // Row-level errors reported by the API: {"errors":[{"index":1,"message":"…"}]}
      const j = res.text ? (() => { try { return JSON.parse(res.text); } catch { return null; } })() : null;
      const errs = Array.isArray(j?.errors) ? (j.errors as Array<{ index?: number; message?: string }>) : [];
      const bad = new Set<number>();
      for (const e of errs) {
        const idx = Number(e.index);
        if (Number.isInteger(idx) && idx >= 0 && idx < ch.rows.length) { bad.add(idx); failed.push({ index: ch.start + idx, reason: str(e.message).slice(0, 200) || 'Rejected by API' }); }
      }
      sent += ch.rows.length - bad.size;
    } catch (e) {
      const err = e instanceof ConnectorError ? e : new ConnectorError('network', 'Could not connect');
      if (err.code === 'auth' || err.code === 'config' || err.code === 'blocked') throw err; // whole run fails red
      ch.rows.forEach((_r, i) => failed.push({ index: ch.start + i, reason: err.message }));
    }
  }
  return { sent, failed };
}

// ------------------------------------------------------------------------------------------------ types

async function restTest(ctx: Ctx, direction: 'pull' | 'push'): Promise<TestResult> {
  const checks = [{ label: 'URL', ok: Boolean(str(ctx.config.url)), detail: str(ctx.config.url) ? new URL(str(ctx.config.url)).host : 'Not set' }];
  try {
    if (!checks[0].ok) throw new ConnectorError('config', 'URL not set');
    await ctx.env.guardUrl(str(ctx.config.url));
    checks.push({ label: 'Public address', ok: true, detail: 'Not a private or internal host' });
    if (direction === 'pull') {
      const res = await authedCall(ctx, pageUrl(ctx, {}));
      checks.push({ label: 'Authenticated request', ok: true, detail: `HTTP ${res.status}` });
      const { rows } = extractRows(ctx, parseJson(res.text));
      checks.push({ label: 'Records found', ok: true, detail: `${rows.length} on the first page` });
    } else {
      // Push test: a HEAD/OPTIONS-free check that auth is accepted, without writing data.
      const testUrl = str(ctx.config.test_url) || str(ctx.config.url);
      const res = await authedCall(ctx, testUrl, { method: 'GET' }).catch((e) => {
        if (e instanceof ConnectorError && (e.code === 'client' || e.code === 'not_found') && (e.status === 405 || e.status === 404)) return { status: e.status };
        throw e;
      });
      checks.push({ label: 'Credentials accepted', ok: true, detail: `HTTP ${res.status} (no data written)` });
    }
    return { ok: true, checks, message: 'Connection test passed' };
  } catch (e) {
    return failResult(e, ctx.secrets, checks);
  }
}

export const restPullType: ConnectorType = {
  key: 'rest_pull',
  version: '1.0.0',
  directions: ['pull'],
  secretKeys: ['api_key', 'bearer_token', 'password', 'client_secret', 'auth_token'],
  test: (ctx) => restTest(ctx, 'pull'),
  async discover(ctx) {
    for await (const b of restPull(ctx, {})) return discoverColumns(b.rows);
    return [];
  },
  pull: restPull,
};

export const restPushType: ConnectorType = {
  key: 'rest_push',
  version: '1.0.0',
  directions: ['push'],
  secretKeys: ['api_key', 'bearer_token', 'password', 'client_secret', 'auth_token'],
  test: (ctx) => restTest(ctx, 'push'),
  push: restPush,
};
