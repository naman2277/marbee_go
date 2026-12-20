// Certification suite: Inbound webhook (connector #1, D-060). 10 cases.
// Run: node --test apps/web/tests/connectors/webhook-in.test.ts
// Tier U = unit through the real handler/verification code with injected DB calls. Case 9 (tenant isolation at the
// database) is proven by supabase/tests/sql/161_connectors_runtime.test.mjs and referenced here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleHook, makeLimiter, type Endpoint, type HookDeps } from '../../../../supabase/functions/_shared/connectors/hook-handler.ts';
import { signMarbee, eventRows, verifyInbound } from '../../../../supabase/functions/_shared/connectors/webhooks.ts';
import { detectDrift } from '../../../../supabase/functions/_shared/connectors/core.ts';

const EP = '11111111-2222-4333-8444-555555555555';
const SECRET = 'whsec_test_0123456789abcdef0123';
const NOW = 1_766_300_000_000;
const enc = (s: string) => new TextEncoder().encode(s);

function deps(over: Partial<HookDeps> = {}) {
  const events = new Map<string, unknown>();
  const ep: Endpoint = { connectorId: 'c-1', tenantId: 't-a', provider: 'marbee', status: 'active', eventIdField: 'id' };
  const d: HookDeps & { events: typeof events } = {
    lookup: async (id) => (id === EP ? ep : null),
    secret: async () => SECRET,
    allow: () => true,
    record: async (e, ev) => { const k = `${e.connectorId}|${ev.eventId}`; if (events.has(k)) return false; events.set(k, ev.payload); return true; },
    now: () => NOW,
    events,
    ...over,
  };
  return d;
}
async function signed(body: string, t = Math.floor(NOW / 1000), extra: Record<string, string> = {}) {
  return new Headers({ 'content-type': 'application/json', 'x-marbee-signature': await signMarbee(SECRET, body, t), ...extra });
}
const call = (d: HookDeps, h: Headers, body: string, method = 'POST') => handleHook(d, method, EP, h, enc(body), new URLSearchParams(), '203.0.113.9');

test('WI-01 happy path: signed JSON event accepted and stored once [U]', async () => {
  const d = deps();
  const body = JSON.stringify({ id: 'evt_1', email: 'a@x.in', amount: 499 });
  const r = await call(d, await signed(body), body);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, duplicate: false, event_id: 'evt_1' });
  assert.equal(d.events.size, 1);
  assert.deepEqual(eventRows(JSON.parse(body)), [{ id: 'evt_1', email: 'a@x.in', amount: 499 }]);
});

test('WI-02 HMAC: valid passes, wrong secret / tampered body / missing header refused 401 [U]', async () => {
  const d = deps();
  const body = '{"id":"evt_2"}';
  const bad = new Headers({ 'x-marbee-signature': await signMarbee('other-secret-xxxxxxxxxxxxxxxx', body, Math.floor(NOW / 1000)) });
  assert.equal((await call(d, bad, body)).status, 401);
  assert.equal((await call(d, await signed(body), '{"id":"evt_2","x":1}')).status, 401, 'tampered body');
  assert.equal((await call(d, new Headers(), body)).status, 401, 'no signature');
  assert.equal((await call(d, new Headers({ 'x-marbee-signature': 'garbage' }), body)).status, 401, 'malformed');
  assert.equal(d.events.size, 0);
});

test('WI-03 replay: signature older/newer than 5 minutes refused [U]', async () => {
  const d = deps();
  const body = '{"id":"evt_3"}';
  assert.equal((await call(d, await signed(body, Math.floor(NOW / 1000) - 301), body)).status, 401);
  assert.equal((await call(d, await signed(body, Math.floor(NOW / 1000) + 301), body)).status, 401);
  assert.equal((await call(d, await signed(body, Math.floor(NOW / 1000) - 299), body)).status, 200, 'inside window');
});

test('WI-04 duplicate event id is accepted once, then reported as duplicate (no double insert) [U]', async () => {
  const d = deps();
  const body = '{"id":"evt_4"}';
  const r1 = await call(d, await signed(body), body);
  const r2 = await call(d, await signed(body, Math.floor(NOW / 1000) - 10), body);
  assert.equal((r1.body as { duplicate: boolean }).duplicate, false);
  assert.equal((r2.body as { duplicate: boolean }).duplicate, true);
  assert.equal(d.events.size, 1);
  // No id from the sender: identical bytes → same derived id → still deduped.
  const d2 = deps({ lookup: async () => ({ connectorId: 'c-2', tenantId: 't-a', provider: 'marbee', status: 'active' }) });
  const b = '{"no":"id"}';
  await call(d2, await signed(b), b);
  const again = await call(d2, await signed(b), b);
  assert.equal((again.body as { duplicate: boolean }).duplicate, true);
});

test('WI-05 secret missing → 409; old secret refused after rotation [U]', async () => {
  const body = '{"id":"evt_5"}';
  assert.equal((await call(deps({ secret: async () => '' }), await signed(body), body)).status, 409);
  const rotated = deps({ secret: async () => 'whsec_rotated_9999999999999999999' });
  assert.equal((await call(rotated, await signed(body), body)).status, 401, 'signed with old secret');
});

test('WI-06 body over 1 MB refused 413 before verification [U]', async () => {
  const d = deps();
  const body = JSON.stringify({ id: 'big', pad: 'x'.repeat(1024 * 1024) });
  const r = await call(d, await signed(body), body);
  assert.equal(r.status, 413);
  assert.equal(d.events.size, 0);
});

test('WI-07 malformed JSON / invalid UTF-8 refused 400; Hindi + emoji round-trip intact [U]', async () => {
  const d = deps();
  const bad = '{"id": "evt_7", ';
  assert.equal((await call(d, await signed(bad), bad)).status, 400);
  const bytes = new Uint8Array([0x7b, 0x22, 0xff, 0xfe, 0x22, 0x7d]);
  const r = await handleHook(d, 'POST', EP, await signed('x'), bytes, new URLSearchParams(), '1.1.1.1');
  assert.equal(r.status, 400);
  const uni = JSON.stringify({ id: 'evt_7u', name: 'नमन शर्मा 🎉', city: 'Zürich' });
  const ok = await call(d, await signed(uni), uni);
  assert.equal(ok.status, 200);
  assert.equal((d.events.get('c-1|evt_7u') as { name: string }).name, 'नमन शर्मा 🎉');
});

test('WI-08 rate limit: 61st request in a minute from one endpoint gets 429 [U]', async () => {
  let t = NOW;
  const limiter = makeLimiter(60, 60_000, () => t);
  const d = deps({ allow: limiter });
  const body = '{"id":"r"}';
  const h = await signed(body);
  let last = 0;
  for (let i = 0; i < 61; i += 1) last = (await call(d, h, body)).status;
  assert.equal(last, 429);
  t += 60_000;
  assert.equal((await call(d, h, body)).status, 200, 'window resets');
});

test('WI-09 isolation: unknown / paused / malformed endpoint ids get the same 404; events keyed by connector [U + SQL 161]', async () => {
  const d = deps({ lookup: async (id) => (id === EP ? { connectorId: 'c-1', tenantId: 't-a', provider: 'marbee', status: 'paused' } : null) });
  const body = '{"id":"x"}';
  assert.equal((await call(d, await signed(body), body)).status, 404, 'paused');
  const other = await handleHook(deps(), 'POST', '99999999-2222-4333-8444-555555555555', await signed(body), enc(body), new URLSearchParams(), '1.1.1.1');
  assert.equal(other.status, 404, 'unknown');
  const junk = await handleHook(deps(), 'POST', "x' or 1=1--", await signed(body), enc(body), new URLSearchParams(), '1.1.1.1');
  assert.equal(junk.status, 404, 'malformed id never reaches the DB');
  assert.equal((await call(deps(), await signed(body), body, 'PUT')).status, 405);
});

test('WI-10 schema drift on payload: new / missing / renamed fields detected against the saved mapping [U]', async () => {
  const saved = ['id', 'email', 'phone', 'first_name'];
  const payload = { id: 1, email: 'a@x', 'First Name': 'A', utm_source: 'ig' };
  const d = detectDrift(saved, Object.keys(payload));
  assert.deepEqual(d.added, ['utm_source']);
  assert.deepEqual(d.missing, ['phone']);
  assert.deepEqual(d.renamed, [{ from: 'first_name', to: 'First Name' }]);
  // verifyInbound keeps unknown fields (never silently drops them)
  const body = JSON.stringify(payload);
  const ev = await verifyInbound('marbee', { headers: await signed(body), rawBody: enc(body) }, SECRET, NOW);
  assert.deepEqual(Object.keys(ev.payload as object), Object.keys(payload));
});
