// Zoho CRM connector (D-060 #15, replaces HubSpot): pull any module (Leads, Contacts, Deals, custom) with
// If-Modified-Since incremental and page / page_token pagination; push = upsert (≤100 per call, duplicate check).
// OAuth: self-client refresh token → short-lived access token, refreshed once on INVALID_TOKEN.
// Hosts are pinned per data centre (India first); the api_domain in Zoho's token response is ignored.

import { ConnectorError, discoverColumns, httpCall, parseJson, str } from './core.ts';
import type { Batch, ConnectorType, Ctx, Row, TestResult } from './core.ts';

export type ZohoHosts = { accounts: string; api: string };
const ZOHO_DC: Record<string, ZohoHosts> = {
  in: { accounts: 'https://accounts.zoho.in', api: 'https://www.zohoapis.in' },
  com: { accounts: 'https://accounts.zoho.com', api: 'https://www.zohoapis.com' },
  eu: { accounts: 'https://accounts.zoho.eu', api: 'https://www.zohoapis.eu' },
  au: { accounts: 'https://accounts.zoho.com.au', api: 'https://www.zohoapis.com.au' },
  jp: { accounts: 'https://accounts.zoho.jp', api: 'https://www.zohoapis.jp' },
  ca: { accounts: 'https://accounts.zohocloud.ca', api: 'https://www.zohoapis.ca' },
};
export const zohoHosts = (dc: string): ZohoHosts => {
  const h = ZOHO_DC[dc || 'in'];
  if (!h) throw new ConnectorError('config', `Unknown Zoho data centre "${dc}" (in, com, eu, au, jp, ca)`);
  return h;
};
const ZOHO_PER_PAGE = 200;
const ZOHO_DEFAULT_FIELDS = 'Email,First_Name,Last_Name,Phone,Mobile,Lead_Source,Modified_Time';

function moduleName(ctx: Ctx): string {
  const m = str(ctx.config.module) || 'Leads';
  if (!/^[A-Za-z][A-Za-z0-9_]{1,50}$/.test(m)) throw new ConnectorError('config', 'Module name is not valid');
  return m;
}

export function zohoType(hostsFor: (dc: string) => ZohoHosts = zohoHosts): ConnectorType {
  const tokens = new WeakMap<Ctx, { t: string; exp: number }>();
  const accessToken = async (ctx: Ctx, force = false): Promise<string> => {
    const c = tokens.get(ctx);
    if (c && !force && c.exp > ctx.env.now() + 60_000) return c.t;
    const { client_id: id = '', client_secret: secret = '', refresh_token: rt = '' } = ctx.secrets;
    if (!id || !secret || !rt) throw new ConnectorError('config', 'Client ID, client secret and refresh token are required');
    const h = hostsFor(str(ctx.config.dc));
    const res = await httpCall(ctx, { url: `${h.accounts}/oauth/v2/token`, method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', client_id: id, client_secret: secret, refresh_token: rt }).toString() }, { retries: 2 })
      .catch((e) => { if (e instanceof ConnectorError && e.code === 'client') throw new ConnectorError('auth', 'Zoho refused the OAuth credentials'); throw e; });
    // Zoho answers 200 with { error: "invalid_code" | "invalid_client" } for bad credentials.
    const j = parseJson(res.text, 'token response') as { access_token?: string; expires_in?: number; error?: string };
    if (!j?.access_token) throw new ConnectorError('auth', `Zoho refused the OAuth credentials${j?.error ? ` (${str(j.error).slice(0, 40)})` : ''}`);
    tokens.set(ctx, { t: j.access_token, exp: ctx.env.now() + (Number(j.expires_in) || 3600) * 1000 });
    return j.access_token;
  };
  const api = async (ctx: Ctx, path: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}) => {
    const h = hostsFor(str(ctx.config.dc));
    for (let pass = 0; ; pass += 1) {
      const t = await accessToken(ctx, pass > 0);
      try {
        return await httpCall(ctx, { url: `${h.api}/crm/v6/${path}`, method: init.method ?? 'GET', body: init.body,
          headers: { authorization: `Zoho-oauthtoken ${t}`, 'content-type': 'application/json', ...init.headers } }, { acceptStatus: (s) => s === 204 || s === 304 });
      } catch (e) {
        if (pass === 0 && e instanceof ConnectorError && e.code === 'auth') continue; // expired/revoked token: refresh once
        throw e;
      }
    }
  };
  return {
    key: 'zoho_crm',
    version: '1.0.0',
    directions: ['pull', 'push'],
    secretKeys: ['client_id', 'client_secret', 'refresh_token'],
    async test(ctx: Ctx): Promise<TestResult> {
      try {
        const j = parseJson((await api(ctx, 'org')).text) as { org?: Array<{ company_name?: string }> };
        moduleName(ctx);
        return { ok: true, checks: [{ label: 'Zoho CRM', ok: true, detail: str(j?.org?.[0]?.company_name) || 'connected' }], message: 'Connection test passed' };
      } catch (e) {
        const err = e instanceof ConnectorError ? e : new ConnectorError('network', 'Could not reach Zoho');
        return { ok: false, checks: [{ label: 'Zoho CRM', ok: false, detail: err.message }], message: err.message, code: err.code };
      }
    },
    async discover(ctx) {
      for await (const b of this.pull!(ctx, {})) return discoverColumns(b.rows);
      return [];
    },
    async *pull(ctx: Ctx, cursorIn: unknown): AsyncGenerator<Batch> {
      const mod = moduleName(ctx);
      const fields = (str(ctx.config.fields) || ZOHO_DEFAULT_FIELDS).split(',').map((f) => f.trim()).filter((f) => /^[A-Za-z0-9_]{1,60}$/.test(f));
      if (!fields.includes('Modified_Time')) fields.push('Modified_Time');
      const cur = (cursorIn ?? {}) as { page?: number; page_token?: string; since?: string; maxSeen?: string };
      const mid = cur.page !== undefined || cur.page_token !== undefined;
      const since = mid ? cur.since : cur.maxSeen;
      let page = cur.page ?? 1;
      let token = cur.page_token;
      let maxSeen = cur.maxSeen;
      let total = 0;
      for (;;) {
        const qs = new URLSearchParams({ fields: fields.join(','), per_page: String(ZOHO_PER_PAGE), sort_by: 'Modified_Time', sort_order: 'asc' });
        if (token) qs.set('page_token', token); else qs.set('page', String(page));
        const res = await api(ctx, `${mod}?${qs}`, { headers: since ? { 'if-modified-since': since } : {} });
        if (res.status === 204 || res.status === 304 || !res.text) { yield { rows: [], rejected: [], cursor: { maxSeen }, done: true }; return; }
        const j = parseJson(res.text) as { data?: Row[]; info?: { more_records?: boolean; next_page_token?: string } };
        const rows = Array.isArray(j?.data) ? j.data : [];
        for (const r of rows) { const m = str(r.Modified_Time); if (m && (!maxSeen || m > maxSeen)) maxSeen = m; }
        total += rows.length;
        const more = Boolean(j?.info?.more_records) && total < ctx.limits.maxRowsPerRun;
        token = j?.info?.next_page_token || undefined;
        page += 1;
        yield { rows, rejected: [], cursor: more ? { page: token ? undefined : page, page_token: token, since, maxSeen } : { maxSeen }, done: !more };
        if (!more) return;
      }
    },
    async push(ctx: Ctx, rows: Row[]) {
      const mod = moduleName(ctx);
      const dup = (str(ctx.config.duplicate_check_fields) || 'Email').split(',').map((f) => f.trim()).filter(Boolean);
      const failed: Array<{ index: number; reason: string }> = [];
      let sent = 0;
      for (let i = 0; i < rows.length; i += 100) {
        const chunk = rows.slice(i, i + 100);
        const res = await api(ctx, `${mod}/upsert`, { method: 'POST', body: JSON.stringify({ data: chunk, duplicate_check_fields: dup }) });
        const out = (parseJson(res.text) as { data?: Array<{ status?: string; code?: string; message?: string }> })?.data ?? [];
        chunk.forEach((_, k) => {
          const r = out[k];
          if (r?.status === 'success') sent += 1;
          else failed.push({ index: i + k, reason: `${str(r?.code) || 'ERROR'}: ${str(r?.message).slice(0, 200)}` });
        });
      }
      return { sent, failed };
    },
  };
}
