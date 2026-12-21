// Google Sheets connector (D-060 #9): read a sheet (header row → records) and append rows.
// Auth: a Google service account (JSON key, sealed). The customer shares the sheet with the service account email.
// The JWT is signed here with WebCrypto RS256; the token endpoint and API host are PINNED to Google — a
// token_uri inside a tenant-supplied JSON is ignored, so a key can never be sent to another host.

import { ConnectorError, discoverColumns, getPath, httpCall, parseJson, str } from './core.ts';
import type { Batch, ConnectorType, Ctx, Row, TestResult } from './core.ts';
import { safeCell } from './files.ts';

export type GoogleHosts = { tokenUrl: string; sheetsBase: string };
export const GOOGLE: GoogleHosts = { tokenUrl: 'https://oauth2.googleapis.com/token', sheetsBase: 'https://sheets.googleapis.com/v4/spreadsheets' };
const SCOPE_RW = 'https://www.googleapis.com/auth/spreadsheets';
const CHUNK_ROWS = 2000;

type ServiceAccount = { client_email: string; private_key: string };

export function parseServiceAccount(json: string | undefined): ServiceAccount {
  if (!json) throw new ConnectorError('config', 'Service account key not set');
  let sa: Record<string, unknown>;
  try { sa = JSON.parse(json); } catch { throw new ConnectorError('config', 'Service account key is not valid JSON'); }
  if (sa.type !== 'service_account' || !str(sa.client_email).includes('@') || !str(sa.private_key).includes('PRIVATE KEY')) {
    throw new ConnectorError('config', 'Not a Google service account key (expected type "service_account")');
  }
  return { client_email: str(sa.client_email), private_key: str(sa.private_key) };
}

const b64url = (b: Uint8Array | string) => {
  const bytes = typeof b === 'string' ? new TextEncoder().encode(b) : b;
  let s = '';
  for (const x of bytes) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

async function importPkcs8(pem: string): Promise<CryptoKey> {
  const body = pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  let der: Uint8Array<ArrayBuffer>;
  try { der = Uint8Array.from(atob(body), (ch) => ch.charCodeAt(0)); } catch { throw new ConnectorError('config', 'Service account private key is not valid'); }
  try {
    return await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  } catch {
    throw new ConnectorError('config', 'Service account private key is not valid');
  }
}

export async function signJwt(sa: ServiceAccount, aud: string, scope: string, nowS: number): Promise<string> {
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64url(JSON.stringify({ iss: sa.client_email, scope, aud, iat: nowS, exp: nowS + 3600 }));
  const key = await importPkcs8(sa.private_key);
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${head}.${claim}`)));
  return `${head}.${claim}.${b64url(sig)}`;
}

const tokens = new WeakMap<Ctx, { t: string; exp: number }>();
/** Service-account access token for any Google API (Sheets, Drive), cached per run context. */
export async function googleAccessToken(ctx: Ctx, tokenUrl: string, scope: string): Promise<string> {
  const c = tokens.get(ctx);
  if (c && c.exp > ctx.env.now() + 60_000) return c.t;
  if (ctx.secrets.refresh_token) return googleRefresh(ctx, tokenUrl);
  const sa = parseServiceAccount(ctx.secrets.service_account_json);
  const jwt = await signJwt(sa, tokenUrl, scope, Math.floor(ctx.env.now() / 1000));
  const res = await httpCall(ctx, { url: tokenUrl, method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }).toString() }, { retries: 2 })
    .catch((e) => { if (e instanceof ConnectorError && e.code === 'client') throw new ConnectorError('auth', 'Google refused the service account key'); throw e; });
  const j = parseJson(res.text, 'token response') as { access_token?: string; expires_in?: number };
  if (!j?.access_token) throw new ConnectorError('auth', 'Google returned no access token');
  tokens.set(ctx, { t: j.access_token, exp: ctx.env.now() + (Number(j.expires_in) || 3600) * 1000 });
  return j.access_token;
}

/** "Connect with Google" (OAuth): the stored refresh token + Marbee's OAuth client (injected by the runtime). */
async function googleRefresh(ctx: Ctx, tokenUrl: string): Promise<string> {
  const id = ctx.secrets.oauth_client_id, secret = ctx.secrets.oauth_client_secret;
  if (!id || !secret) throw new ConnectorError('config', 'Google sign-in is not set up on this server yet');
  const res = await httpCall(ctx, { url: tokenUrl, method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: ctx.secrets.refresh_token, client_id: id, client_secret: secret }).toString() }, { retries: 2 })
    .catch((e) => { if (e instanceof ConnectorError && (e.code === 'client' || e.code === 'auth')) throw new ConnectorError('auth', 'Google access was removed or expired — connect with Google again'); throw e; });
  const j = parseJson(res.text, 'token response') as { access_token?: string; expires_in?: number };
  if (!j?.access_token) throw new ConnectorError('auth', 'Google returned no access token');
  tokens.set(ctx, { t: j.access_token, exp: ctx.env.now() + (Number(j.expires_in) || 3600) * 1000 });
  return j.access_token;
}

/** Who to tell the user to share a file with: the service account, or the signed-in Google account. */
export function googleWho(ctx: Ctx): string {
  if (ctx.secrets.refresh_token) return str(ctx.config.google_email) || 'the Google account you connected';
  try { return parseServiceAccount(ctx.secrets.service_account_json).client_email; } catch { return 'the service account'; }
}

function sheetRef(ctx: Ctx): { id: string; sheet: string } {
  const raw = str(ctx.config.spreadsheet_id || ctx.config.spreadsheet_url);
  const id = raw.match(/\/d\/([a-zA-Z0-9_-]{20,})/)?.[1] ?? raw;
  if (!/^[a-zA-Z0-9_-]{20,}$/.test(id)) throw new ConnectorError('config', 'Spreadsheet ID or URL is not valid');
  return { id, sheet: str(ctx.config.sheet) || 'Sheet1' };
}
const a1 = (sheet: string, r1: number, r2: number) => `'${sheet.replace(/'/g, "''")}'!A${r1}:ZZ${r2}`;

async function api(ctx: Ctx, h: GoogleHosts, path: string, init: { method?: string; body?: string } = {}) {
  const t = await googleAccessToken(ctx, h.tokenUrl, SCOPE_RW);
  try {
    return await httpCall(ctx, { url: `${h.sheetsBase}/${path}`, method: init.method ?? 'GET', headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json' }, body: init.body });
  } catch (e) {
    if (e instanceof ConnectorError && (e.status === 403 || e.status === 404)) {
      const email = googleWho(ctx);
      throw new ConnectorError(e.status === 404 ? 'not_found' : 'auth', e.status === 404 ? 'Spreadsheet or sheet not found' : `No access — share the sheet with ${email}`, { status: e.status });
    }
    throw e;
  }
}

/** Header row + data rows → records. Ragged rows are padded; fully empty rows skipped; header names made unique. */
export function gridToRows(values: unknown[][], header: string[]): Row[] {
  return values.filter((r) => r.some((v) => v !== '' && v !== null && v !== undefined)).map((r) => {
    const o: Row = {};
    header.forEach((h, i) => { o[h] = r[i] ?? ''; });
    return o;
  });
}
function headerOf(row: unknown[]): string[] {
  const seen = new Map<string, number>();
  return row.map((h, i) => {
    let n = str(h).trim() || `column_${i + 1}`;
    const k = seen.get(n.toLowerCase()) ?? 0; seen.set(n.toLowerCase(), k + 1);
    if (k) n = `${n}_${k + 1}`;
    return n;
  });
}

export function googleSheetsType(h: GoogleHosts = GOOGLE): ConnectorType {
  const read = async (ctx: Ctx, r1: number, r2: number) => {
    const { id, sheet } = sheetRef(ctx);
    const res = await api(ctx, h, `${id}/values/${encodeURIComponent(a1(sheet, r1, r2))}?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=FORMATTED_STRING&majorDimension=ROWS`);
    return ((getPath(parseJson(res.text), 'values') as unknown[][] | undefined) ?? []);
  };
  return {
    key: 'google_sheets',
    version: '1.0.0',
    directions: ['pull', 'push'],
    secretKeys: ['service_account_json', 'refresh_token'],
    async test(ctx: Ctx): Promise<TestResult> {
      const checks = [];
      try {
        checks.push({ label: ctx.secrets.refresh_token ? 'Google account' : 'Service account', ok: true, detail: googleWho(ctx) });
        const { id } = sheetRef(ctx);
        const res = await api(ctx, h, `${id}?fields=properties.title,sheets.properties.title`);
        const meta = parseJson(res.text) as { properties?: { title?: string }; sheets?: Array<{ properties?: { title?: string } }> };
        const tabs = (meta.sheets ?? []).map((s) => str(s.properties?.title));
        const want = str(ctx.config.sheet) || 'Sheet1';
        if (!tabs.includes(want)) throw new ConnectorError('not_found', `Tab "${want}" not found (tabs: ${tabs.join(', ')})`);
        checks.push({ label: 'Spreadsheet shared', ok: true, detail: `${str(meta.properties?.title)} → ${want}` });
        return { ok: true, checks, message: 'Connection test passed' };
      } catch (e) {
        const err = e instanceof ConnectorError ? e : new ConnectorError('network', 'Could not reach Google');
        checks.push({ label: 'Connection', ok: false, detail: err.message });
        return { ok: false, checks, message: err.message, code: err.code };
      }
    },
    async discover(ctx) {
      const v = await read(ctx, 1, 201);
      return v.length ? discoverColumns(gridToRows(v.slice(1), headerOf(v[0]))) : [];
    },
    async *pull(ctx: Ctx, cursorIn: unknown): AsyncGenerator<Batch> {
      const cur = (cursorIn ?? {}) as { next_row?: number; header?: string[] };
      const headRow = cur.header ?? headerOf((await read(ctx, 1, 1))[0] ?? []);
      if (!headRow.length) { yield { rows: [], rejected: [], cursor: {}, done: true }; return; }
      let start = cur.next_row ?? 2;
      let total = 0;
      for (;;) {
        const v = await read(ctx, start, start + CHUNK_ROWS - 1);
        const rows = gridToRows(v, headRow);
        total += rows.length;
        const done = v.length < CHUNK_ROWS || total >= ctx.limits.maxRowsPerRun;
        yield { rows, rejected: [], cursor: done ? {} : { next_row: start + CHUNK_ROWS, header: headRow }, done };
        if (done) return;
        start += CHUNK_ROWS;
      }
    },
    async push(ctx: Ctx, rows: Row[]) {
      if (!rows.length) return { sent: 0, failed: [] };
      const { id, sheet } = sheetRef(ctx);
      const head = headerOf((await read(ctx, 1, 1))[0] ?? []);
      const cols = head.length ? head : Object.keys(rows[0]);
      const values = rows.map((r) => cols.map((c) => safeCell(r[c] ?? '')));
      if (!head.length) values.unshift(cols);
      // RAW: values are stored as typed, never evaluated as formulas.
      await api(ctx, h, `${id}/values/${encodeURIComponent(a1(sheet, 1, 1))}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, { method: 'POST', body: JSON.stringify({ values }) });
      return { sent: rows.length, failed: [] };
    },
  };
}
