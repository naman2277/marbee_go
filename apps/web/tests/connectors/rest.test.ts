// Certification suites: REST API pull (connector #3) and REST API push (connector #4), D-060. 10 cases each.
// Run: node --test apps/web/tests/connectors/rest.test.ts
// Tier L = real HTTP against a local API server that implements the auth modes, pagination styles and faults.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startMock, env, ctx, Sink, type Seen, type Reply } from './harness.ts';
import { restPull, restPush, restPullType, restPushType, type RestCursor } from '../../../../supabase/functions/_shared/connectors/rest.ts';
import { ConnectorError, detectDrift, discoverColumns, recordKey, type Batch, type Ctx } from '../../../../supabase/functions/_shared/connectors/core.ts';

const N = 50_000;
const DATA = Array.from({ length: N }, (_, i) => ({ id: i + 1, email: `user${i + 1}@shop.in`, updated_at: `2026-12-${String(1 + (i % 20)).padStart(2, '0')}T10:00:00Z` }));

function api(s: Seen, opts: { auth?: (s: Seen) => boolean; data?: typeof DATA } = {}): Reply {
  const u = new URL(s.url, 'http://x');
  if (opts.auth && !opts.auth(s)) return { status: 401, body: { error: 'unauthorized' } };
  let data = opts.data ?? DATA;
  const since = u.searchParams.get('updated_since');
  if (since) data = data.filter((r) => r.updated_at > since);
  const size = Number(u.searchParams.get('per_page') ?? u.searchParams.get('limit') ?? 100);
  if (u.pathname === '/page') { const p = Number(u.searchParams.get('page') ?? 1); return { body: { data: data.slice((p - 1) * size, p * size) } }; }
  if (u.pathname === '/offset') { const o = Number(u.searchParams.get('offset') ?? 0); return { body: { items: data.slice(o, o + size) } }; }
  if (u.pathname === '/cursor') {
    const c = Number(u.searchParams.get('cursor') ?? 0);
    const items = data.slice(c, c + size);
    return { body: { results: items, meta: { next: c + size < data.length ? String(c + size) : null } } };
  }
  if (u.pathname === '/link') {
    const p = Number(u.searchParams.get('p') ?? 1);
    const items = data.slice((p - 1) * size, p * size);
    const more = p * size < data.length;
    return { body: items, headers: more ? { link: `<http://${s.headers.host}/link?p=${p + 1}&per_page=${size}>; rel="next"` } : {} };
  }
  return { status: 404 };
}

const mock = await startMock((s) => api(s));
after(() => mock.close());
const pullCtx = (cfg: Record<string, unknown>, secrets: Record<string, string> = {}, lim = {}): Ctx =>
  ctx(env(mock.url), { ...cfg, url: `${mock.url}${cfg.url ?? '/page'}` }, secrets, lim);

async function drain(c: Ctx, cursor: unknown = {}, stopAfter = Infinity) {
  const batches: Batch[] = [];
  for await (const b of restPull(c, cursor)) { batches.push(b); if (batches.length >= stopAfter) break; }
  return { batches, rows: batches.flatMap((b) => b.rows), last: batches[batches.length - 1] };
}

// ================================================================== REST pull

test('RP-01 happy path with API key / Bearer / Basic: each auth mode sends the right credential [L]', async () => {
  const cases: Array<[Record<string, unknown>, Record<string, string>, (s: Seen) => boolean]> = [
    [{ auth: 'api_key', api_key_name: 'X-Api-Key' }, { api_key: 'key-123456789' }, (s) => s.headers['x-api-key'] === 'key-123456789'],
    [{ auth: 'api_key', api_key_in: 'query', api_key_name: 'token' }, { api_key: 'qk-987654321' }, (s) => s.url.includes('token=qk-987654321')],
    [{ auth: 'bearer' }, { bearer_token: 'tok-abcdefgh' }, (s) => s.headers.authorization === 'Bearer tok-abcdefgh'],
    [{ auth: 'basic', username: 'shop' }, { password: 'pässwörd' }, (s) => s.headers.authorization === `Basic ${Buffer.from('shop:pässwörd').toString('base64')}`],
  ];
  for (const [cfg, sec, check] of cases) {
    mock.set((s) => api(s, { auth: check, data: DATA.slice(0, 250) }));
    const { rows, last } = await drain(pullCtx({ ...cfg, pagination: 'page', page_size: 100, records_path: 'data' }, sec));
    assert.equal(rows.length, 250, JSON.stringify(cfg));
    assert.equal(last.done, true);
  }
});

test('RP-02 OAuth2 client credentials: token fetched, cached, refreshed once on 401 [L]', async () => {
  let issued = 0;
  let valid = '';
  mock.set((s) => {
    if (s.url.startsWith('/token')) {
      assert.equal(s.headers.authorization, `Basic ${Buffer.from('cid:csecret-xyz').toString('base64')}`);
      assert.match(s.body, /grant_type=client_credentials/);
      issued += 1; valid = `at-${issued}`;
      return { body: { access_token: valid, expires_in: 3600 } };
    }
    return api(s, { auth: (q) => q.headers.authorization === `Bearer ${valid}`, data: DATA.slice(0, 300) });
  });
  const c = pullCtx({ auth: 'oauth2_cc', token_url: `${mock.url}/token`, client_id: 'cid', pagination: 'page', page_size: 100, records_path: 'data' }, { client_secret: 'csecret-xyz' });
  const first = await drain(c);
  assert.equal(first.rows.length, 300);
  assert.equal(issued, 1, 'one token for the whole run');
  valid = 'revoked'; // server rotates: next call 401 → refresh → retry
  const again = await drain(c);
  assert.equal(again.rows.length, 300);
  assert.equal(issued, 2);
});

test('RP-03 bad credentials → auth error (red), no retry storm, secret not in message [L]', async () => {
  mock.set((s) => api(s, { auth: () => false }));
  const c = pullCtx({ auth: 'bearer', records_path: 'data' }, { bearer_token: 'wrong-token-123' });
  await assert.rejects(drain(c), (e) => e instanceof ConnectorError && e.code === 'auth');
  assert.equal(mock.seen.length, 1, 'auth errors are not retried');
  const t = await restPullType.test(c);
  assert.equal(t.ok, false);
  assert.equal(t.code, 'auth');
  assert.ok(!JSON.stringify(t).includes('wrong-token-123'));
});

test('RP-04 host down / hanging → timeout or network error after bounded retries (amber) [L]', async () => {
  mock.set(() => ({ hang: true }));
  const c = pullCtx({ records_path: 'data' }, {}, { timeoutMs: 200, maxRetries: 2 });
  await assert.rejects(drain(c), (e) => e instanceof ConnectorError && e.code === 'timeout' && e.transient);
  assert.equal(mock.seen.length, 3, 'first try + 2 retries');
  const down = ctx(env('http://127.0.0.1:1'), { url: 'http://127.0.0.1:1/x' }, {}, { maxRetries: 1, timeoutMs: 500 });
  await assert.rejects(drain(down), (e) => e instanceof ConnectorError && (e.code === 'network' || e.code === 'timeout'));
});

test('RP-05 empty source → success with 0 rows, done, no error [L]', async () => {
  mock.set((s) => api(s, { data: [] }));
  for (const [url, pg, path] of [['/page', 'page', 'data'], ['/cursor', 'cursor', 'results'], ['/link', 'link', '']]) {
    const { rows, batches } = await drain(pullCtx({ url, pagination: pg, records_path: path, next_cursor_path: 'meta.next' }));
    assert.equal(rows.length, 0);
    assert.equal(batches.length, 1);
    assert.equal(batches[0].done, true);
  }
});

test('RP-06 50k rows across page / offset / cursor / Link pagination, and resume after a mid-run kill [L]', async () => {
  mock.set((s) => api(s));
  const styles: Array<[string, Record<string, unknown>]> = [
    ['/page', { pagination: 'page', records_path: 'data' }],
    ['/offset', { pagination: 'offset', records_path: 'items' }],
    ['/cursor', { pagination: 'cursor', records_path: 'results', next_cursor_path: 'meta.next' }],
    ['/link', { pagination: 'link', records_path: '' }],
  ];
  for (const [url, cfg] of styles) {
    const { rows } = await drain(pullCtx({ url, page_size: 1000, ...cfg }));
    assert.equal(rows.length, N, url);
    assert.equal(new Set(rows.map((r) => r.id)).size, N, `${url}: no duplicates`);
  }
  // Kill after 7 batches; resume from the saved cursor; the union is exactly the dataset.
  const c = pullCtx({ url: '/page', page_size: 1000, pagination: 'page', records_path: 'data' });
  const part1 = await drain(c, {}, 7);
  const part2 = await drain(c, part1.last.cursor);
  const ids = [...part1.rows, ...part2.rows].map((r) => r.id);
  assert.equal(ids.length, N);
  assert.equal(new Set(ids).size, N);
  // Row cap per run is enforced.
  const capped = await drain(pullCtx({ url: '/page', page_size: 1000, pagination: 'page', records_path: 'data' }, {}, { maxRowsPerRun: 2500 }));
  assert.equal(capped.rows.length, 2500);
});

test('RP-07 schema drift: new / missing / renamed columns detected from discovered columns [L]', async () => {
  mock.set((s) => api(s, { data: [{ id: 1, Email: 'a@x', phone_number: '9', created: '2026-12-01' }] as never }));
  const cols = await restPullType.discover!(pullCtx({ records_path: 'data' }));
  assert.deepEqual(cols.map((c) => c.name), ['id', 'Email', 'phone_number', 'created']);
  assert.equal(cols.find((c) => c.name === 'id')!.type, 'number');
  assert.equal(cols.find((c) => c.name === 'created')!.type, 'date');
  const d = detectDrift(['id', 'email', 'updated_at'], cols.map((c) => c.name));
  assert.deepEqual(d, { added: ['phone_number', 'created'], missing: ['updated_at'], renamed: [{ from: 'email', to: 'Email' }] });
});

test('RP-08 malformed JSON / wrong records path / non-object records → clear errors and row rejects [L]', async () => {
  mock.set(() => ({ status: 200, body: '{"data": [1, 2' }));
  await assert.rejects(drain(pullCtx({ records_path: 'data' })), (e) => e instanceof ConnectorError && e.code === 'invalid_data');
  mock.set(() => ({ body: { results: [] } }));
  await assert.rejects(drain(pullCtx({ records_path: 'data' })), /No records at "data"/);
  mock.set(() => ({ body: { data: [{ id: 1, name: 'राहुल 😀' }, 'oops', null, { id: 2 }] } }));
  const { batches } = await drain(pullCtx({ records_path: 'data' }));
  assert.equal(batches[0].rows.length, 2);
  assert.equal(batches[0].rows[0].name, 'राहुल 😀');
  assert.deepEqual(batches[0].rejected.map((r) => r.index), [1, 2]);
});

test('RP-09 incremental cursor: re-run fetches only newer records; sink sees 0 duplicates [L]', async () => {
  const data = DATA.slice(0, 1000);
  mock.set((s) => api(s, { data }));
  const c = pullCtx({ pagination: 'page', page_size: 200, records_path: 'data', since_param: 'updated_since', cursor_field: 'updated_at' });
  const sink = new Sink();
  const run1 = await drain(c);
  sink.write(run1.rows.map((r) => ({ key: recordKey(r, ['id']), row: r })));
  const saved = run1.last.cursor as RestCursor;
  assert.equal(saved.maxSeen, '2026-12-20T10:00:00Z');
  const run2 = await drain(c, saved);
  assert.equal(run2.rows.length, 0, 'nothing newer');
  sink.write(run2.rows.map((r) => ({ key: recordKey(r, ['id']), row: r })));
  // Even a full re-run (no cursor) inserts nothing new: upsert by key.
  const run3 = await drain(c, {});
  sink.write(run3.rows.map((r) => ({ key: recordKey(r, ['id']), row: r })));
  assert.equal(sink.inserted, 1000);
  assert.equal(sink.rows.size, 1000);
});

test('RP-10 429 with Retry-After → waits as told, resumes, no data lost [L]', async () => {
  let n = 0;
  mock.set((s) => { n += 1; return n === 2 || n === 3 ? { status: 429, headers: { 'retry-after': '2' } } : api(s, { data: DATA.slice(0, 500) }); });
  const e = env(mock.url);
  const c = ctx(e, { url: `${mock.url}/page`, pagination: 'page', page_size: 100, records_path: 'data' });
  const { rows } = await drain(c);
  assert.equal(rows.length, 500);
  assert.deepEqual(e.sleeps, [2000, 2000]);
});

// ================================================================== REST push

const pushCtx = (cfg: Record<string, unknown> = {}, secrets: Record<string, string> = { bearer_token: 'push-token-1234' }, lim = {}) =>
  ctx(env(mock.url), { url: `${mock.url}/ingest`, auth: 'bearer', ...cfg }, secrets, lim);
const ROWS = Array.from({ length: 250 }, (_, i) => ({ id: i, email: `p${i}@x.in` }));

test('PU-01 happy path: batch POST with wrap key, auth header and idempotency key [L]', async () => {
  mock.set(() => ({ status: 200, body: { ok: true } }));
  const r = await restPush(pushCtx({ wrap_key: 'records', batch_size: 100 }), ROWS, 'job-1');
  assert.deepEqual(r, { sent: 250, failed: [] });
  assert.equal(mock.seen.length, 3);
  assert.equal(JSON.parse(mock.seen[0].body).records.length, 100);
  assert.equal(mock.seen[0].headers.authorization, 'Bearer push-token-1234');
  assert.deepEqual(mock.seen.map((s) => s.headers['idempotency-key']), ['job-1:0', 'job-1:1', 'job-1:2']);
});

test('PU-02 per-row mode with PUT: one request per row, idempotency key per row index [L]', async () => {
  mock.set(() => ({ status: 204 }));
  const r = await restPush(pushCtx({ mode: 'row', method: 'PUT' }), ROWS.slice(0, 5), 'job-2');
  assert.equal(r.sent, 5);
  assert.ok(mock.seen.every((s) => s.method === 'PUT'));
  assert.equal(mock.seen[4].headers['idempotency-key'], 'job-2:4');
  await assert.rejects(restPush(pushCtx({ method: 'DELETE' }), ROWS, 'x'), /not allowed/);
});

test('PU-03 bad credentials → whole push fails red (auth), not row-by-row [L]', async () => {
  mock.set(() => ({ status: 403 }));
  await assert.rejects(restPush(pushCtx(), ROWS, 'job-3'), (e) => e instanceof ConnectorError && e.code === 'auth');
  assert.equal(mock.seen.length, 1);
  const t = await restPushType.test(pushCtx());
  assert.equal(t.ok, false);
});

test('PU-04 receiver timeout → retried with backoff, then rows reported failed (amber), run continues [L]', async () => {
  let n = 0;
  mock.set(() => { n += 1; return n <= 3 ? { hang: true } : { status: 200 }; });
  const r = await restPush(pushCtx({ batch_size: 100 }, undefined, { timeoutMs: 200, maxRetries: 2 }), ROWS, 'job-4');
  assert.equal(r.failed.length, 100, 'first chunk failed after 3 tries');
  assert.equal(r.sent, 150, 'later chunks still sent');
  assert.match(r.failed[0].reason, /Timed out/);
});

test('PU-05 empty input sends nothing [U]', async () => {
  mock.set(() => ({ status: 200 }));
  assert.deepEqual(await restPush(pushCtx(), [], 'job-5'), { sent: 0, failed: [] });
  assert.equal(mock.seen.length, 0);
});

test('PU-06 10k rows chunked under the byte limit; oversize single row rejected [L]', async () => {
  mock.set(() => ({ status: 200 }));
  const many = Array.from({ length: 10_000 }, (_, i) => ({ id: i, note: 'x'.repeat(200) }));
  const huge = { id: 'big', note: 'y'.repeat(70_000) };
  const r = await restPush(pushCtx({ batch_size: 1000, max_body_bytes: 64 * 1024 }), [...many, huge], 'job-6');
  assert.equal(r.sent, 10_000);
  assert.deepEqual(r.failed.map((f) => f.index), [10_000]);
  assert.ok(mock.seen.every((s) => Buffer.byteLength(s.body) <= 64 * 1024));
  assert.equal(mock.seen.reduce((a, s) => a + JSON.parse(s.body).length, 0), 10_000);
});

test('PU-07 row-level 4xx errors from the API are mapped back to the right rows [L]', async () => {
  mock.set(() => ({ status: 200, body: { errors: [{ index: 1, message: 'email invalid' }, { index: 3, message: 'duplicate' }] } }));
  const r = await restPush(pushCtx({ batch_size: 5 }), ROWS.slice(0, 10), 'job-7');
  assert.equal(r.sent, 6);
  assert.deepEqual(r.failed.map((f) => [f.index, f.reason]), [[1, 'email invalid'], [3, 'duplicate'], [6, 'email invalid'], [8, 'duplicate']]);
  mock.set(() => ({ status: 422, body: { error: 'bad' } }));
  const r2 = await restPush(pushCtx({ batch_size: 5 }), ROWS.slice(0, 5), 'job-7b');
  assert.equal(r2.failed.length, 5);
});

test('PU-08 SSRF: private / metadata push targets refused before any request [U]', async () => {
  for (const url of ['http://169.254.169.254/latest', 'http://10.0.0.1/', 'http://localhost/', 'http://[fd00::1]/']) {
    const c = ctx(env(''), { url, auth: 'none' });
    await assert.rejects(restPush(c, ROWS.slice(0, 1), 'x'), (e) => e instanceof ConnectorError && e.code === 'blocked', url);
  }
});

test('PU-09 retry after a 5xx re-sends the same idempotency key, so the receiver can dedupe [L]', async () => {
  let n = 0;
  mock.set(() => { n += 1; return n === 1 ? { status: 502 } : { status: 200 }; });
  const r = await restPush(pushCtx({ batch_size: 250 }), ROWS, 'job-9');
  assert.equal(r.sent, 250);
  assert.equal(mock.seen.length, 2);
  assert.equal(mock.seen[0].headers['idempotency-key'], mock.seen[1].headers['idempotency-key']);
});

test('PU-10 429 → honours Retry-After then succeeds; Unicode bodies sent byte-exact [L]', async () => {
  let n = 0;
  mock.set(() => { n += 1; return n === 1 ? { status: 429, headers: { 'retry-after': '3' } } : { status: 200 }; });
  const e = env(mock.url);
  const c = ctx(e, { url: `${mock.url}/ingest`, auth: 'none' });
  const r = await restPush(c, [{ name: 'अनन्या 🌸' }], 'job-10');
  assert.equal(r.sent, 1);
  assert.deepEqual(e.sleeps, [3000]);
  assert.equal(JSON.parse(mock.seen[1].body)[0].name, 'अनन्या 🌸');
  assert.ok(discoverColumns([{ a: 1 }]).length === 1);
});
