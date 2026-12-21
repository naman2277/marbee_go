// Google Ads connector (D-063). Login: "Connect with Google" (scope adwords) + Marbee's developer token (server env).
// Pull (mode "report"): daily campaign performance via GAQL search, paged; re-reads the last 3 days each run because
// conversions settle late. Push (mode "audience"): Customer Match upload through an offline user data job, with
// emails/phones normalised and SHA-256 hashed on our server (Google never receives plain PII from us).

import { ConnectorError, httpCall, parseJson, str } from './core.ts';
import type { Batch, ConnectorType, Ctx, PushResult, RejectedRow, Row, SourceColumn, TestResult } from './core.ts';
import { googleAccessToken } from './google-sheets.ts';

export type AdsHosts = { tokenUrl: string; api: string };
export const ADS: AdsHosts = { tokenUrl: 'https://oauth2.googleapis.com/token', api: 'https://googleads.googleapis.com/v18' };
const ADS_SETTLE_DAYS = 3;
const ADS_MAX_UPLOAD = 1000;

export const adsCustomerId = (v: unknown) => str(v).replace(/[\s-]/g, '');
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export async function adsSha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
/** Google's Customer Match rules: trim + lowercase; for gmail.com/googlemail.com drop dots before @. */
export function normEmail(v: unknown): string {
  const e = str(v).trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return '';
  const [local, domain] = e.split('@');
  return /^(gmail|googlemail)\.com$/.test(domain) ? `${local.replace(/\./g, '')}@${domain}` : e;
}
/** E.164; bare 10-digit numbers are taken as Indian (+91). */
export function normPhone(v: unknown): string {
  const raw = str(v).trim();
  const d = raw.replace(/\D/g, '');
  if (!d) return '';
  if (raw.startsWith('+')) return d.length >= 8 && d.length <= 15 ? `+${d}` : '';
  if (d.length === 10) return `+91${d}`;
  if (d.length === 12 && d.startsWith('91')) return `+${d}`;
  return '';
}

export function googleAdsType(h: AdsHosts = ADS): ConnectorType {
  function ids(ctx: Ctx) {
    const cid = adsCustomerId(ctx.config.customer_id);
    if (!/^\d{10}$/.test(cid)) throw new ConnectorError('config', 'Ads account ID should be 10 digits, like 123-456-7890');
    const login = adsCustomerId(ctx.config.login_customer_id);
    if (login && !/^\d{10}$/.test(login)) throw new ConnectorError('config', 'Manager account ID should be 10 digits');
    return { cid, login };
  }
  async function call(ctx: Ctx, path: string, body: unknown) {
    if (!ctx.secrets.refresh_token) throw new ConnectorError('config', 'Connect with Google first');
    if (!ctx.secrets.ads_developer_token) throw new ConnectorError('config', 'Google Ads is not enabled on this server yet (developer token missing)');
    const { login } = ids(ctx);
    const t = await googleAccessToken(ctx, h.tokenUrl, 'https://www.googleapis.com/auth/adwords');
    const res = await httpCall(ctx, {
      url: `${h.api}/${path}`, method: 'POST', body: JSON.stringify(body),
      headers: { authorization: `Bearer ${t}`, 'developer-token': ctx.secrets.ads_developer_token, 'content-type': 'application/json', ...(login ? { 'login-customer-id': login } : {}) },
    }).catch((e) => {
      if (e instanceof ConnectorError && (e.status === 401 || e.status === 403)) throw new ConnectorError('auth', 'This Google account cannot access that Ads account', { status: e.status });
      if (e instanceof ConnectorError && e.status === 400) throw new ConnectorError('config', 'Google Ads rejected the request — check the account and audience IDs', { status: 400 });
      throw e;
    });
    return parseJson(res.text, 'Google Ads response') as Record<string, unknown>;
  }
  const search = (ctx: Ctx, query: string, pageToken?: string) =>
    call(ctx, `customers/${ids(ctx).cid}/googleAds:search`, { query, ...(pageToken ? { pageToken } : {}) }) as Promise<{ results?: Array<Record<string, any>>; nextPageToken?: string }>;

  return {
    key: 'google_ads',
    version: '1.0.0',
    directions: ['pull', 'push'],
    secretKeys: ['refresh_token'],
    async test(ctx: Ctx): Promise<TestResult> {
      const checks = [];
      try {
        const r = await search(ctx, 'SELECT customer.id, customer.descriptive_name, customer.currency_code FROM customer LIMIT 1');
        const cu = r.results?.[0]?.customer ?? {};
        checks.push({ label: 'Ads account', ok: true, detail: `${str(cu.descriptiveName) || ids(ctx).cid} (${str(cu.currencyCode)})` });
        if (str(ctx.config.mode) === 'audience') {
          const list = adsCustomerId(ctx.config.user_list_id);
          if (!/^\d+$/.test(list)) throw new ConnectorError('config', 'Audience (user list) ID should be a number');
          const u = await search(ctx, `SELECT user_list.name, user_list.type FROM user_list WHERE user_list.id = ${list}`);
          const ul = u.results?.[0]?.userList;
          if (!ul) throw new ConnectorError('not_found', 'Audience not found in this Ads account');
          if (str(ul.type) !== 'CRM_BASED') throw new ConnectorError('config', 'That audience is not a Customer Match (customer list) audience');
          checks.push({ label: 'Audience', ok: true, detail: str(ul.name) });
        }
        return { ok: true, checks, message: 'Connection test passed' };
      } catch (e) {
        const err = e instanceof ConnectorError ? e : new ConnectorError('network', 'Could not reach Google Ads');
        checks.push({ label: 'Connection', ok: false, detail: err.message });
        return { ok: false, checks, message: err.message, code: err.code };
      }
    },
    async discover(ctx: Ctx): Promise<SourceColumn[]> {
      if (str(ctx.config.mode) === 'audience') return [{ name: 'email', type: 'text' }, { name: 'phone', type: 'text' }];
      return [['date', 'date'], ['campaign_id', 'text'], ['campaign_name', 'text'], ['status', 'text'], ['impressions', 'number'], ['clicks', 'number'], ['cost', 'number'], ['conversions', 'number'], ['conversion_value', 'number']]
        .map(([name, type]) => ({ name, type: type as SourceColumn['type'] }));
    },
    async *pull(ctx: Ctx, cursorIn: unknown): AsyncGenerator<Batch> {
      const cur = (cursorIn ?? {}) as { pageToken?: string; from?: string; to?: string; last?: string };
      const now = ctx.env.now();
      const look = Math.min(Math.max(Number(ctx.config.lookback_days) || 30, 1), 365);
      const from = cur.pageToken ? cur.from! : cur.last ? day(Date.parse(cur.last) - ADS_SETTLE_DAYS * 86_400_000) : day(now - look * 86_400_000);
      const to = cur.pageToken ? cur.to! : day(now);
      let token = cur.pageToken;
      const q = `SELECT segments.date, campaign.id, campaign.name, campaign.status, metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions, metrics.conversions_value FROM campaign WHERE segments.date BETWEEN '${from}' AND '${to}' ORDER BY segments.date`;
      do {
        const r = await search(ctx, q, token);
        const rows: Row[] = (r.results ?? []).map((x) => ({
          date: str(x.segments?.date), campaign_id: str(x.campaign?.id), campaign_name: str(x.campaign?.name), status: str(x.campaign?.status),
          impressions: Number(x.metrics?.impressions ?? 0), clicks: Number(x.metrics?.clicks ?? 0),
          cost: Math.round(Number(x.metrics?.costMicros ?? 0) / 10_000) / 100,
          conversions: Number(x.metrics?.conversions ?? 0), conversion_value: Number(x.metrics?.conversionsValue ?? 0),
          row_key: `${str(x.segments?.date)}:${str(x.campaign?.id)}`,
        }));
        token = r.nextPageToken || undefined;
        yield { rows, rejected: [], cursor: token ? { pageToken: token, from, to } : { last: to }, done: !token };
      } while (token);
    },
    async push(ctx: Ctx, rows: Row[]): Promise<PushResult> {
      const { cid } = ids(ctx);
      const list = adsCustomerId(ctx.config.user_list_id);
      if (!/^\d+$/.test(list)) throw new ConnectorError('config', 'Audience (user list) ID should be a number');
      const failed: RejectedRow[] = [];
      const ops: unknown[] = [];
      for (const [i, r] of rows.entries()) {
        if (i >= ADS_MAX_UPLOAD) { failed.push({ index: i, reason: 'over the per-run limit; sent next run' }); continue; }
        const e = normEmail(r.email), p = normPhone(r.phone);
        if (!e && !p) { failed.push({ index: i, reason: 'no valid email or phone' }); continue; }
        const userIdentifiers = [...(e ? [{ hashedEmail: await adsSha256Hex(e) }] : []), ...(p ? [{ hashedPhoneNumber: await adsSha256Hex(p) }] : [])];
        ops.push({ create: { userIdentifiers } });
      }
      if (!ops.length) return { sent: 0, failed };
      const job = await call(ctx, `customers/${cid}/offlineUserDataJobs:create`, {
        job: { type: 'CUSTOMER_MATCH_USER_LIST', customerMatchUserListMetadata: { userList: `customers/${cid}/userLists/${list}` } },
      }) as { resourceName?: string };
      const rn = str(job.resourceName);
      if (!new RegExp(`^customers/${cid}/offlineUserDataJobs/\\d+$`).test(rn)) throw new ConnectorError('server', 'Google Ads did not return a job');
      await call(ctx, `${rn}:addOperations`, { operations: ops, enablePartialFailure: true });
      await call(ctx, `${rn}:run`, {});
      return { sent: ops.length, failed };
    },
  };
}
