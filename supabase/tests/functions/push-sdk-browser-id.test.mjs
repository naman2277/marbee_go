// The website push SDK gives every browser one stable id and sends it with the subscription (D-069).
// Run: node supabase/tests/functions/push-sdk-browser-id.test.mjs
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';

let failures = 0;
const ok = (c, l, got) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${l}${c ? '' : `  got ${JSON.stringify(got)}`}`); if (!c) failures += 1; };
const src = readFileSync('apps/web/public/sdk/v1/marbee-push.js', 'utf8');

async function visit(store, { blocked = false } = {}) {
  const sent = [];
  const localStorage = {
    getItem: (k) => { if (blocked) throw new Error('blocked'); return store[k] ?? null; },
    setItem: (k, v) => { if (blocked) throw new Error('blocked'); store[k] = v; },
    removeItem: (k) => { delete store[k]; },
  };
  const reg = {};
  const messaging = { getToken: async () => 'token-abcdefghijklmnopqrstuvwxyz' };
  const w = {
    __marbee_site: 'site1', __marbee_write_key: 'k', __marbee_api: 'https://api.test', crypto: webcrypto, isSecureContext: true, console,
    PushManager: {}, Notification: { permission: 'granted' }, localStorage, setTimeout,
    navigator: { userAgent: 'Chrome/1 Windows', serviceWorker: { register: async () => reg, ready: Promise.resolve(reg) } },
    firebase: { apps: [], initializeApp: () => ({}), messaging: Object.assign(() => messaging, {}) },
    fetch: async (_u, o) => { sent.push(JSON.parse(o.body)); return { ok: true, json: async () => ({ firebase: {}, vapid_public_key: 'v' }) }; },
    document: { currentScript: null, querySelector: () => null, readyState: 'complete' },
  };
  w.window = w;
  vm.runInNewContext(src, w);
  await new Promise((r) => setTimeout(r, 50));
  return { id: w.MarbeePush.browserId(), sub: sent.find((b) => b.fcm_token) };
}

const store = {};
const a = await visit(store);
ok(/^mb_[0-9a-f]{32}$/.test(a.id) && a.sub?.ecid === a.id, 'a site with only the push script: the subscription carries a browser id', a);
const b = await visit(store);
ok(b.id === a.id && b.sub?.ecid === a.id, 'the same id on the next visit', b);
ok((await visit({})).id !== a.id, 'another browser gets another id');
const c = await visit({ _mb_aid_site1: 'mb_from-analytics-sdk' });
ok(c.id === 'mb_from-analytics-sdk' && c.sub?.ecid === c.id, 'the analytics script\'s id is reused', c);
const d = await visit({}, { blocked: true });
ok(d.id === null && d.sub && !('ecid' in d.sub), 'storage blocked: still subscribes, without an id', d);
console.log(failures ? `\n${failures} FAILED` : '\nAll passed');
process.exit(failures ? 1 : 0);
