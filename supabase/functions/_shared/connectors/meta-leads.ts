// Meta Lead Ads connector (D-060 #14): leads from Facebook / Instagram lead forms.
// - Webhook (leadgen): verified with X-Hub-Signature-256 (app secret) in webhooks.ts; the event only carries a
//   leadgen_id, so expandInbound fetches the lead from the Graph API.
// - Pull: back-fill / catch-up per form with time_created filtering and cursor paging.
// Graph host is pinned; every call carries appsecret_proof when the app secret is set.

import { ConnectorError, backoffMs, discoverColumns, getPath, httpCall, parseJson, str } from './core.ts';
import type { Batch, ConnectorType, Ctx, RejectedRow, Row, TestResult } from './core.ts';

export const GRAPH = 'https://graph.facebook.com/v21.0';
const META_LEAD_FIELDS = 'id,created_time,form_id,ad_id,campaign_id,platform,field_data';
const META_RATE_CODES = new Set([4, 17, 32, 613, 80001]);

/** field_data [{ name, values: [] }] → flat columns; values joined with ", ". */
export function flattenLead(lead: Row): Row {
  const out: Row = { lead_id: str(lead.id), created_time: str(lead.created_time), form_id: str(lead.form_id), ad_id: str(lead.ad_id), campaign_id: str(lead.campaign_id), platform: str(lead.platform) };
  const fd = Array.isArray(lead.field_data) ? (lead.field_data as Array<{ name?: unknown; values?: unknown }>) : [];
  for (const f of fd) {
    const name = str(f.name).trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_').slice(0, 60);
    if (!name || name in out) continue;
    out[name] = Array.isArray(f.values) ? f.values.map(str).join(', ') : str(f.values);
  }
  return out;
}

async function proof(token: string, appSecret: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(appSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(token)));
  return Array.from(sig, (b) => b.toString(16).padStart(2, '0')).join('');
}

const formIds = (ctx: Ctx): string[] => {
  const ids = str(ctx.config.form_ids).split(',').map((s) => s.trim()).filter(Boolean);
  if (!ids.length || ids.some((i) => !/^\d{5,25}$/.test(i))) throw new ConnectorError('config', 'Form IDs must be numeric, comma-separated');
  return ids;
};

export function metaLeadsType(base: string = GRAPH): ConnectorType {
  const graph = async (ctx: Ctx, pathAndQuery: string): Promise<Record<string, unknown>> => {
    const token = ctx.secrets.page_access_token ?? '';
    if (!token) throw new ConnectorError('config', 'Page access token not set');
    const u = new URL(`${base}/${pathAndQuery}`);
    u.searchParams.set('access_token', token);
    if (ctx.secrets.signing_secret) u.searchParams.set('appsecret_proof', await proof(token, ctx.secrets.signing_secret));
    for (let attempt = 0; ; attempt += 1) {
      const res = await httpCall(ctx, { url: u.toString() }, { acceptStatus: (s) => s === 400 || s === 403 });
      const j = (parseJson(res.text) ?? {}) as Record<string, unknown>;
      const err = j.error as { code?: number; message?: string; error_subcode?: number } | undefined;
      if (!err) return j;
      if (META_RATE_CODES.has(Number(err.code)) && attempt < ctx.limits.maxRetries) { await ctx.env.sleep(backoffMs(attempt, 2000)); continue; }
      if (META_RATE_CODES.has(Number(err.code))) throw new ConnectorError('rate_limited', 'Meta rate limit reached');
      if (Number(err.code) === 190 || Number(err.code) === 102) throw new ConnectorError('auth', 'Meta token expired or revoked — reconnect the Page');
      if (Number(err.code) === 10 || Number(err.code) === 200) throw new ConnectorError('auth', 'Missing permission (leads_retrieval / pages_manage_ads)');
      if (Number(err.code) === 100) throw new ConnectorError('not_found', 'Form or lead not found (or not visible to this token)');
      throw new ConnectorError('client', `Meta error ${Number(err.code) || ''}`.trim());
    }
  };
  return {
    key: 'meta_leads',
    version: '1.0.0',
    directions: ['pull'],
    secretKeys: ['page_access_token', 'signing_secret', 'verify_token'],
    async test(ctx: Ctx): Promise<TestResult> {
      const checks: TestResult['checks'] = [];
      try {
        const me = await graph(ctx, 'me?fields=id,name');
        checks.push({ label: 'Page token', ok: true, detail: str(me.name) || str(me.id) });
        for (const f of formIds(ctx)) {
          const form = await graph(ctx, `${f}?fields=id,name,status`);
          checks.push({ label: `Form ${f}`, ok: true, detail: `${str(form.name)} (${str(form.status)})` });
        }
        return { ok: true, checks, message: 'Connection test passed' };
      } catch (e) {
        const err = e instanceof ConnectorError ? e : new ConnectorError('network', 'Could not reach Meta');
        checks.push({ label: 'Meta Graph API', ok: false, detail: err.message });
        return { ok: false, checks, message: err.message, code: err.code };
      }
    },
    async discover(ctx) {
      for await (const b of this.pull!(ctx, {})) return discoverColumns(b.rows);
      return [];
    },
    async *pull(ctx: Ctx, cursorIn: unknown): AsyncGenerator<Batch> {
      const forms = formIds(ctx);
      const cur = (cursorIn ?? {}) as { form?: number; after?: string; since?: Record<string, number>; maxSeen?: Record<string, number> };
      const maxSeen = { ...(cur.maxSeen ?? {}) };
      const since = cur.form !== undefined ? (cur.since ?? {}) : { ...maxSeen };
      for (let fi = cur.form ?? 0; fi < forms.length; fi += 1) {
        const form = forms[fi];
        let after = fi === cur.form ? cur.after : undefined;
        for (;;) {
          const q = new URLSearchParams({ fields: META_LEAD_FIELDS, limit: '100' });
          if (since[form]) q.set('filtering', JSON.stringify([{ field: 'time_created', operator: 'GREATER_THAN', value: since[form] }]));
          if (after) q.set('after', after);
          const j = await graph(ctx, `${form}/leads?${q}`);
          const data = Array.isArray(j.data) ? (j.data as Row[]) : [];
          const rows = data.map(flattenLead);
          for (const r of rows) { const t = Math.floor(Date.parse(str(r.created_time)) / 1000); if (t && (!maxSeen[form] || t > maxSeen[form])) maxSeen[form] = t; }
          after = getPath(j, 'paging.next') ? str(getPath(j, 'paging.cursors.after')) || undefined : undefined;
          const lastForm = fi === forms.length - 1;
          const done = !after && lastForm; // no row cap here: leads come newest-first, so stopping early would skip older ones (the worker's time budget resumes instead)
          const cursor = done ? { maxSeen } : after ? { form: fi, after, since, maxSeen } : { form: fi + 1, since, maxSeen };
          yield { rows, rejected: [], cursor, done };
          if (done) return;
          if (!after) break;
        }
      }
    },
    async expandInbound(ctx: Ctx, payload: unknown) {
      const rows: Row[] = [];
      const rejected: RejectedRow[] = [];
      const changes = ((getPath(payload, 'entry') as Array<{ changes?: Array<{ field?: string; value?: { leadgen_id?: unknown } }> }> | undefined) ?? [])
        .flatMap((e) => e.changes ?? []).filter((ch) => ch.field === 'leadgen');
      for (let i = 0; i < changes.length; i += 1) {
        const id = str(changes[i].value?.leadgen_id);
        if (!/^\d{5,25}$/.test(id)) { rejected.push({ index: i, reason: 'leadgen_id missing or invalid' }); continue; }
        try {
          rows.push(flattenLead(await graph(ctx, `${id}?fields=${META_LEAD_FIELDS}`)));
        } catch (e) {
          if (e instanceof ConnectorError && (e.code === 'auth' || e.transient)) throw e;
          rejected.push({ index: i, reason: e instanceof Error ? e.message : 'Lead fetch failed' });
        }
      }
      return { rows, rejected };
    },
  };
}
