// Opens the links and pictures of an email and says whether they work (Email Studio, "Check links", D-106).
// Signed-in members only. Addresses come from the user, so every step, also after a redirect, goes through the SSRF guard.
// Only the status, the final address, the type and the size go back, never the content.

type LinkDeps = { signedIn: (req: Request) => Promise<boolean>; allowed: (url: string) => Promise<unknown>; fetch: typeof fetch; now: () => number };
export type LinkResult = { url: string; state: 'ok' | 'broken' | 'unsure'; status?: number; final_url?: string; type?: string; size?: number; note?: string };

const MAX_LINKS = 60, MAX_HOPS = 5, TIMEOUT = 8000;
const LINK_HEADERS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Content-Type': 'application/json' };
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: LINK_HEADERS });

export async function checkOne(d: Pick<LinkDeps, 'allowed' | 'fetch'>, url: string): Promise<LinkResult> {
  let at = url;
  try {
    for (let hop = 0; hop <= MAX_HOPS; hop += 1) {
      try { await d.allowed(at); } catch { return { url, state: 'broken', note: hop ? 'It redirects to an address that is not public' : 'This is not a public web address' }; }
      const ask = (method: string) => d.fetch(at, { method, redirect: 'manual', headers: { 'User-Agent': 'Mozilla/5.0 (compatible; LinkCheck/1.0)', Accept: '*/*' }, signal: AbortSignal.timeout(TIMEOUT) });
      let res = await ask('HEAD');
      // Many sites do not answer HEAD properly.
      if (res.status >= 400) { await res.body?.cancel(); res = await ask('GET'); }
      await res.body?.cancel();
      const to = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && to) { at = new URL(to, at).href; continue; }
      const found = { url, status: res.status, final_url: at !== url ? at : undefined, type: res.headers.get('content-type')?.split(';')[0] || undefined, size: Number(res.headers.get('content-length')) || undefined };
      if (res.status < 400) return { ...found, state: 'ok' };
      if (res.status === 404 || res.status === 410) return { ...found, state: 'broken', note: 'Page not found' };
      if ([401, 403, 405, 429].includes(res.status)) return { ...found, state: 'unsure', note: 'The website does not let us check. Open it yourself' };
      return { ...found, state: res.status >= 500 ? 'unsure' : 'broken', note: `The website answered with error ${res.status}` };
    }
    return { url, state: 'broken', note: 'It redirects too many times' };
  } catch (e) {
    return e instanceof Error && e.name === 'TimeoutError' ? { url, state: 'unsure', note: 'The website did not answer in time' } : { url, state: 'broken', note: 'The website could not be reached' };
  }
}

export function createLinkHandler(d: LinkDeps) {
  return async (req: Request): Promise<Response> => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: LINK_HEADERS });
    if (req.method !== 'POST') return answer({ error: 'POST only' }, 405);
    if (!(await d.signedIn(req))) return answer({ error: 'Please sign in again.' }, 401);
    let urls: string[] = [];
    try {
      const b = await req.json();
      if (Array.isArray(b?.urls)) urls = [...new Set(b.urls.filter((u: unknown): u is string => typeof u === 'string' && /^https?:\/\//i.test(u) && u.length <= 2000))] as string[];
    } catch { /* no list */ }
    if (!urls.length) return answer({ error: 'No links to check.' }, 400);
    if (urls.length > MAX_LINKS) return answer({ error: `At most ${MAX_LINKS} links at once.` }, 400);
    const results: LinkResult[] = new Array(urls.length);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(8, urls.length) }, async () => { while (next < urls.length) { const i = next; next += 1; results[i] = await checkOne(d, urls[i]); } }));
    return answer({ results });
  };
}
