// The unsubscribe page, the preference centre and the mail app's own "Unsubscribe" button (D-106).
// The signed link is the only proof of who somebody is: workspace, environment and customer are read from it, never from the
// request. Opening a page changes nothing, so mail scanners that follow links cannot unsubscribe anybody.
//   POST {action: open | unsubscribe | undo | save, page, token, ...}   the public pages
//   POST ?t=<token>                                                    one click in the mail app (RFC 8058)
//   POST {action: link, tenant_id, environment, email, page, test}       a signed-in member makes a link for one customer
import { makePrefToken, readPrefToken, type PrefLink } from '../_shared/pref-link.ts';

type Row = Record<string, unknown>;
type Answer = { data: unknown; error: { message: string; code?: string } | null };
export type PrefDeps = {
  /** As the server (service role). */
  rpc: (name: string, args: Row) => Promise<Answer>;
  /** As the signed-in caller, or null when nobody is signed in. */
  asUser: (req: Request) => Promise<((name: string, args: Row) => Promise<Answer>) | null>;
  now: () => number;
};

const HEADERS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: HEADERS });
const refuse = (code: string, error: string, status: number) => reply({ ok: false, code, error }, status);
const BAD_LINK = () => refuse('bad_link', 'This link is not complete. Open it again from the message you received.', 404);
/** The profile is shown for this long. Unsubscribing works for ever. */
const CENTRE_DAYS = 90;
const short = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : undefined);

function callerIp(h: Headers): string {
  const cf = h.get('cf-connecting-ip')?.trim();
  if (cf && /^[0-9a-f.:]{3,45}$/i.test(cf)) return cf;
  return h.get('x-forwarded-for')?.split(',').pop()?.trim() ?? 'unknown';
}

export function createPreferenceHandler(d: PrefDeps) {
  const recent = new Map<string, { at: number; n: number }>();
  const tooMany = (who: string) => {
    const w = recent.get(who), now = d.now();
    if (!w || now - w.at > 60_000) { if (recent.size > 10_000) recent.clear(); recent.set(who, { at: now, n: 1 }); return false; }
    w.n += 1;
    return w.n > 60;
  };
  const call = async (name: string, args: Row) => {
    const { data, error } = await d.rpc(name, args);
    if (error) throw new Error(`${name}: ${error.message}`);
    return data;
  };
  // Every click needs the workspace's key twice; it is asked for once in ten minutes.
  const keys = new Map<string, { at: number; key: string }>();
  const keyOf = async (tenant: string) => {
    const known = keys.get(tenant);
    if (known && d.now() - known.at < 600_000) return known.key;
    const key = (await call('pref_link_key', { p_tenant: tenant })) as string | null;
    if (key) { if (keys.size > 1000) keys.clear(); keys.set(tenant, { at: d.now(), key }); }
    return key;
  };

  async function context(req: Request, link: PrefLink, page: string): Promise<Row> {
    const key = await keyOf(link.tenant_id);
    const mark = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${key}:${callerIp(req.headers)}`)));
    const { made_at, test, ...who } = link;
    return { ...who, test: test === true, page, old: d.now() - (made_at ?? 0) > CENTRE_DAYS * 86_400_000,
      ip_hash: [...mark.slice(0, 12)].map((x) => x.toString(16).padStart(2, '0')).join(''), user_agent: req.headers.get('user-agent')?.slice(0, 300) ?? null };
  }

  return async (req: Request): Promise<Response> => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: HEADERS });
    if (req.method !== 'POST') return refuse('method', 'To unsubscribe, use the link in the message.', 405);
    try {
      const busy = () => refuse('busy', 'Too many tries. Please wait a minute.', 429);
      const oneClick = new URL(req.url).searchParams.get('t');
      if (oneClick !== null) {
        const link = await readPrefToken(oneClick, keyOf);
        // Gmail and Yahoo send everybody's clicks from a few addresses of their own, so a good link is counted per customer.
        if (tooMany(link ? `c:${link.customer_id}` : callerIp(req.headers))) return busy();
        if (!link) return BAD_LINK();
        await call('pref_unsubscribe', { p: { ...await context(req, link, 'one_click'), scope: 'all' } });
        return reply({ ok: true });
      }

      if (tooMany(callerIp(req.headers))) return busy();
      const raw = await req.text();
      if (raw.length > 20_000) return refuse('too_long', 'That is too much text.', 413);
      let b: Row;
      try { b = JSON.parse(raw); } catch { return refuse('request', 'The request could not be read.', 400); }
      if (!b || typeof b !== 'object' || Array.isArray(b)) return refuse('request', 'The request could not be read.', 400);
      const page = b.page === 'centre' ? 'centre' : 'unsubscribe';

      if (b.action === 'link') {
        const user = await d.asUser(req);
        if (!user) return refuse('sign_in', 'Please sign in again.', 401);
        const test = b.test !== false, tenant = String(b.tenant_id ?? ''), environment = String(b.environment ?? '');
        const { data, error } = await user('preference_link_target', { p_tenant_id: tenant, p_environment: environment, p_email: short(b.email, 254) ?? '', p_test: test });
        if (error) return refuse('permission', error.code === '42501' ? error.message : 'The link could not be made.', error.code === '42501' ? 403 : 400);
        if (!data) return refuse('not_found', 'No customer with this email address in this workspace.', 404);
        const who = data as { customer_id: string; email_code: string }, key = await keyOf(tenant);
        if (!key) return refuse('not_found', 'The link could not be made.', 404);
        const token = await makePrefToken(key, { tenant_id: tenant, environment, ...who, channel: 'email', source_type: test ? 'test' : 'by hand', test }, d.now());
        return reply({ ok: true, path: `/${page === 'centre' ? 'preferences' : 'u'}/${token}` });
      }

      const link = await readPrefToken(b.token, keyOf);
      if (!link) return BAD_LINK();
      const p = await context(req, link, page);
      if (b.action === 'open') return reply({ ok: true, ...(await call('pref_page', { p }) as Row) });
      if (b.action === 'unsubscribe') {
        const r = await call('pref_unsubscribe', { p: { ...p, scope: b.scope === 'service' ? 'service' : 'all', reason: short(b.reason, 200), typed_email: short(b.email, 254) } }) as Row;
        return r.code === 'other_email' ? refuse('other_email', 'This is not the email address the message was sent to.', 422) : reply(r);
      }
      if (b.action === 'undo') {
        const r = await call('pref_undo', { p }) as Row;
        return r.ok ? reply(r) : refuse('nothing', 'There is nothing to undo.', 409);
      }
      if (b.action === 'save') {
        const r = await call('pref_save', { p: { ...p, page: 'centre', choices: b.choices && typeof b.choices === 'object' ? b.choices : {} } }) as Row;
        return r.ok ? reply(r) : refuse('old_link', 'This link is too old. Please use the link in a newer message.', 410);
      }
      return refuse('request', 'Unknown action.', 400);
    } catch (e) {
      console.error('preference-centre', e instanceof Error ? e.message : e);
      return refuse('down', 'Something went wrong on our side. Please try again in a minute.', 500);
    }
  };
}
