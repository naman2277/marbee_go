// Unsubscribe page, preference centre and "Check links" for tools/local-db/serve.mjs: the real function code on the local database.
// The link checker does not go to the internet here: addresses with "broken" or "moved" in them answer that way, all others work.
import { rpcOn } from '../../supabase/tests/functions/_form_harness.mjs';
import { createPreferenceHandler } from '../../supabase/functions/preference-centre/handler.ts';
import { createLinkHandler } from '../../supabase/functions/link-check/handler.ts';

export function startPreferences({ db }, uidOf) {
  const server = rpcOn(db);
  const asUser = async (req) => {
    const uid = uidOf({ headers: { authorization: req.headers.get('authorization') } });
    return async (name, args) => {
      await db.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${uid}', false);`);
      try { return await server(name, args); } finally { await db.exec("RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', false);"); }
    };
  };
  const pretend = async (input) => {
    const url = String(input);
    if (/broken/.test(url)) return new Response('', { status: 404 });
    if (/moved/.test(url)) return new Response('', { status: 301, headers: { location: 'https://example.com/new-address' } });
    const picture = /\.(png|jpe?g|gif|webp)$/i.test(url);
    return new Response('x', { status: 200, headers: { 'content-type': picture ? 'image/png' : 'text/html', 'content-length': '20480' } });
  };
  const run = {
    'preference-centre': createPreferenceHandler({ rpc: server, asUser, now: () => Date.now() }),
    'link-check': createLinkHandler({ signedIn: async () => true, allowed: async () => {}, fetch: pretend, now: () => Date.now() }),
  };
  return async (name, req, url, bytes) => {
    const headers = new Headers({ 'cf-connecting-ip': '192.0.2.10' });
    for (const k of ['content-type', 'user-agent', 'authorization']) if (typeof req.headers[k] === 'string') headers.set(k, req.headers[k]);
    const r = await run[name](new Request(`http://local${url.pathname}${url.search}`, { method: req.method, headers, body: bytes.length ? bytes : undefined }));
    return { status: r.status, body: Buffer.from(await r.arrayBuffer()) };
  };
}
