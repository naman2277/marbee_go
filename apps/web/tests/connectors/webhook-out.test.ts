// Certification suite: Outbound webhook (connector #2, D-060). 10 cases.
// Run: node --test apps/web/tests/connectors/webhook-out.test.ts
// Tier L = real HTTP to a local receiver (mock fault server). Case 6/9 outbox + DLQ state is proven in SQL 161's test.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startMock, env, ctx } from './harness.ts';
import { deliverOnce, signMarbee, verifyInbound, webhookOut, OUTBOX_MAX_ATTEMPTS } from '../../../../supabase/functions/_shared/connectors/webhooks.ts';
import { guardUrlWith } from '../../../../supabase/functions/_shared/connectors/guard.ts';
import { ConnectorError } from '../../../../supabase/functions/_shared/connectors/core.ts';

const SECRET = 'whsec_out_abcdefghijklmnopqrstuvwx';
const mock = await startMock(() => ({ status: 200, body: { ok: true } }));
after(() => mock.close());
const c = (cfg: Record<string, unknown> = {}, lim = {}) => ctx(env(mock.url), { url: `${mock.url}/hook`, ...cfg }, { signing_secret: SECRET }, lim);

test('WO-01 happy path: receiver gets a signed event it can verify with the same code [L]', async () => {
  mock.set(() => ({ status: 200, body: { ok: true } }));
  const r = await deliverOnce(c(), { eventId: 'e1', topic: 'customer.updated', payload: { id: 7, name: 'Asha' }, attempt: 0 });
  assert.equal(r.outcome, 'delivered');
  const s = mock.seen[0];
  assert.equal(s.headers['x-marbee-event-id'], 'e1');
  const ev = await verifyInbound('marbee', { headers: new Headers(s.headers as Record<string, string>), rawBody: new TextEncoder().encode(s.body) }, SECRET, Date.now());
  assert.deepEqual(ev.payload, { id: 7, name: 'Asha' });
});

test('WO-02 receiver 5xx → retry with backoff, then delivered on a later attempt [L]', async () => {
  mock.set((_r, n) => (n < 3 ? { status: 503 } : { status: 200 }));
  let attempt = 0;
  const outcomes: string[] = [];
  for (;;) {
    const r = await deliverOnce(c(), { eventId: 'e2', topic: 't', payload: {}, attempt });
    outcomes.push(r.outcome);
    if (r.outcome !== 'retry') break;
    assert.ok((r.retryInMs ?? 0) >= 1000, 'backoff at least 1s');
    attempt += 1;
  }
  assert.deepEqual(outcomes, ['retry', 'retry', 'delivered']);
  assert.equal(mock.seen.length, 3);
  assert.equal(mock.seen[2].headers['x-marbee-attempt'], '3');
});

test('WO-03 429 with Retry-After: next attempt scheduled after the server-given delay [L]', async () => {
  mock.set(() => ({ status: 429, headers: { 'retry-after': '7' } }));
  const r = await deliverOnce(c(), { eventId: 'e3', topic: 't', payload: {}, attempt: 0 });
  assert.equal(r.outcome, 'retry');
  assert.equal(r.retryInMs, 7000);
});

test('WO-04 receiver hangs → times out (amber/retry), never blocks the worker [L]', async () => {
  mock.set(() => ({ hang: true }));
  const t0 = Date.now();
  const r = await deliverOnce(c({}, { timeoutMs: 300 }), { eventId: 'e4', topic: 't', payload: {}, attempt: 0 });
  assert.equal(r.outcome, 'retry');
  assert.match(r.error ?? '', /Timed out/);
  assert.ok(Date.now() - t0 < 2000);
});

test('WO-05 410 / 400 → no retry, straight to DLQ [L]', async () => {
  for (const status of [410, 400, 401]) {
    mock.set(() => ({ status }));
    const r = await deliverOnce(c(), { eventId: 'e5', topic: 't', payload: {}, attempt: 0 });
    assert.equal(r.outcome, 'dead', `HTTP ${status}`);
    assert.equal(mock.seen.length, 1);
  }
});

test('WO-06 after max attempts a transient failure goes to DLQ; replay delivers exactly once [L]', async () => {
  mock.set(() => ({ status: 500 }));
  const r = await deliverOnce(c(), { eventId: 'e6', topic: 't', payload: {}, attempt: OUTBOX_MAX_ATTEMPTS - 1 });
  assert.equal(r.outcome, 'dead');
  mock.set(() => ({ status: 200 }));
  const replay = await deliverOnce(c(), { eventId: 'e6', topic: 't', payload: {}, attempt: 0 });
  assert.equal(replay.outcome, 'delivered');
  assert.equal(mock.seen.length, 1);
  assert.equal(mock.seen[0].headers['x-marbee-event-id'], 'e6', 'same event id on replay so the receiver can dedupe');
});

test('WO-07 SSRF: private IPs, metadata, internal names, embedded creds, DNS → private all refused [U]', async () => {
  const pub = async () => ['93.184.216.34'];
  const blocked = [
    'http://127.0.0.1/x', 'http://10.0.0.5/x', 'http://169.254.169.254/latest/meta-data', 'http://[::1]/', 'http://[::ffff:7f00:1]/',
    'http://localhost:8080/', 'http://metadata.google.internal/', 'http://db.internal/', 'http://user:pw@example.com/',
    'ftp://example.com/', 'http://2130706433/', 'http://example.com:6379/',
  ];
  for (const u of blocked) await assert.rejects(guardUrlWith(u, pub), (e) => e instanceof ConnectorError && (e.code === 'blocked' || e.code === 'config'), u);
  await assert.rejects(guardUrlWith('https://rebind.example.com/', async () => ['93.184.216.34', '10.1.2.3']), /private/, 'any private answer blocks');
  await guardUrlWith('https://hooks.example.com/x', pub);
  // a redirect from a public receiver to the metadata IP is never followed
  mock.set(() => ({ status: 302, headers: { location: 'http://169.254.169.254/' } }));
  const r = await deliverOnce(c(), { eventId: 'e7', topic: 't', payload: {}, attempt: 0 });
  assert.equal(r.outcome, 'dead');
  assert.match(r.error ?? '', /Redirect/);
});

test('WO-08 payload over 256 KB refused before sending [U]', async () => {
  mock.set(() => ({ status: 200 }));
  const r = await deliverOnce(c(), { eventId: 'e8', topic: 't', payload: { pad: 'x'.repeat(256 * 1024) }, attempt: 0 });
  assert.equal(r.outcome, 'dead');
  assert.equal(mock.seen.length, 0);
});

test('WO-09 idempotency: push of N rows uses stable per-row event ids; a re-run sends the same ids [L]', async () => {
  mock.set(() => ({ status: 200 }));
  const rows = [{ id: 1 }, { id: 2 }, { id: 3 }];
  const r1 = await webhookOut.push!(c(), rows, 'run-42');
  const ids1 = mock.seen.map((s) => s.headers['x-marbee-event-id']);
  mock.set(() => ({ status: 200 }));
  await webhookOut.push!(c(), rows, 'run-42');
  const ids2 = mock.seen.map((s) => s.headers['x-marbee-event-id']);
  assert.equal(r1.sent, 3);
  assert.deepEqual(ids1, ['run-42:0', 'run-42:1', 'run-42:2']);
  assert.deepEqual(ids2, ids1);
});

test('WO-10 Unicode payload: signature computed over exact UTF-8 bytes; secret never in errors [U+L]', async () => {
  const body = JSON.stringify({ name: 'प्रिया 🛍️', note: 'café' });
  const sig = await signMarbee(SECRET, body, 1_700_000_000);
  const ev = await verifyInbound('marbee', { headers: new Headers({ 'x-marbee-signature': sig }), rawBody: new TextEncoder().encode(body) }, SECRET, 1_700_000_000_000);
  assert.equal((ev.payload as { name: string }).name, 'प्रिया 🛍️');
  mock.set(() => ({ status: 200 }));
  const r = await deliverOnce(c(), { eventId: 'e10', topic: 't', payload: JSON.parse(body), attempt: 0 });
  assert.equal(r.outcome, 'delivered');
  assert.equal(JSON.parse(mock.seen[0].body).name, 'प्रिया 🛍️');
  mock.set(() => ({ status: 400, body: `bad secret ${SECRET}` }));
  const bad = await deliverOnce(c(), { eventId: 'e10b', topic: 't', payload: {}, attempt: 0 });
  assert.ok(!JSON.stringify(bad).includes(SECRET));
});
