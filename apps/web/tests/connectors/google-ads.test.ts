// Certification suite: Google Ads (D-063). 10 cases.
// Run: node --test apps/web/tests/connectors/google-ads.test.ts
// Tier L (mock): a local server implements the refresh grant, googleAds:search (GAQL, paging) and the offline user
// data job (create → addOperations → run). MOCK-ONLY — live run needs an Ads test account + developer token: PENDING.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { startMock, env, ctx, type Seen, type Reply } from './harness.ts';
import { googleAdsType, normEmail, normPhone } from '../../../../supabase/functions/_shared/connectors/google-ads.ts';
import type { Batch, Ctx } from '../../../../supabase/functions/_shared/connectors/core.ts';

const S = { refresh_token: 'rt-not-real', oauth_client_id: 'cid', oauth_client_secret: 'cs-not-real', ads_developer_token: 'dev-not-real-token' };
const NOW = Date.UTC(2026, 11, 22);
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const perf = Array.from({ length: 25 }, (_, i) => ({ segments: { date: `2026-12-${String((i % 20) + 1).padStart(2, '0')}` }, campaign: { id: String(100 + (i % 5)), name: `C${i % 5}`, status: 'ENABLED' }, metrics: { impressions: '1000', clicks: '50', costMicros: '1234560000', conversions: 2.5, conversionsValue: 999.5 } }));
const seen: Seen[] = [];
let ops: any[] = []; let faults: number[] = [];
function ads(s: Seen): Reply {
  if (s.url === '/token') return { body: { access_token: 'at', expires_in: 3600 } };
  seen.push(s);
  if (faults.length) return { status: faults.shift()!, headers: { 'retry-after': '1' } };
  if (s.headers['developer-token'] !== S.ads_developer_token || s.headers.authorization !== 'Bearer at') return { status: 401 };
  if (!s.url.startsWith('/v/customers/1234567890/')) return { status: 403, body: { error: { status: 'PERMISSION_DENIED' } } };
  const b = JSON.parse(s.body || '{}');
  if (s.url.endsWith('googleAds:search')) {
    if (/FROM customer /.test(b.query)) return { body: { results: [{ customer: { id: '1234567890', descriptiveName: 'Brand India', currencyCode: 'INR' } }] } };
    if (/FROM user_list/.test(b.query)) return { body: { results: /= 55$/.test(b.query) ? [{ userList: { name: 'Buyers', type: 'CRM_BASED' } }] : /= 66$/.test(b.query) ? [{ userList: { name: 'Site visitors', type: 'RULE_BASED' } }] : [] } };
    const start = Number(b.pageToken ?? 0);
    return { body: { results: perf.slice(start, start + 10), ...(start + 10 < perf.length ? { nextPageToken: String(start + 10) } : {}) } };
  }
  if (s.url.endsWith('offlineUserDataJobs:create')) return { body: { resourceName: 'customers/1234567890/offlineUserDataJobs/42' } };
  if (s.url.endsWith(':addOperations')) { ops = b.operations; return { body: {} }; }
  if (s.url.endsWith(':run')) return { body: { name: 'op' } };
  return { status: 404 };
}
const mock = await startMock(ads);
after(() => mock.close());
const T = googleAdsType({ tokenUrl: `${mock.url}/token`, api: `${mock.url}/v` });
const c = (cfg: Record<string, unknown> = { customer_id: '123-456-7890' }, s: Record<string, string> = S): Ctx => ctx(env(mock.url, { now: NOW }), cfg, s);
async function drain(x: Ctx, cur: unknown = {}) { const out: Batch[] = []; for await (const b of T.pull!(x, cur)) out.push(b); return out; }

test('GA-01 test: account name + currency; developer token and bearer sent [L mock]', async () => {
  const t = await T.test(c());
  assert.equal(t.ok, true); assert.equal(t.checks[0].detail, 'Brand India (INR)');
});

test('GA-02 no developer token on server / not connected → config with a clear message [U]', async () => {
  const a = await T.test(c(undefined, { ...S, ads_developer_token: '' }));
  assert.equal(a.code, 'config'); assert.match(a.message, /developer token/);
  const b = await T.test(c(undefined, {}));
  assert.equal(b.code, 'config'); assert.match(b.message, /Connect with Google/);
});

test('GA-03 bad account ID format → config before any call; other account → red auth [U + L mock]', async () => {
  const n = seen.length;
  assert.equal((await T.test(c({ customer_id: '12345' }))).code, 'config'); assert.equal(seen.length, n);
  const t = await T.test(c({ customer_id: '999-999-9999' }));
  assert.equal(t.code, 'auth'); assert.doesNotMatch(JSON.stringify(t), /dev-not-real|rt-not-real/);
});

test('GA-04 report pull: 25 rows over 3 pages; micros → rupees; unique row keys [L mock]', async () => {
  const rows = (await drain(c())).flatMap((b) => b.rows);
  assert.equal(rows.length, 25); assert.equal(rows[0].cost, 1234.56); assert.equal(rows[0].clicks, 50); assert.equal(rows[0].conversion_value, 999.5);
  assert.equal(new Set(rows.map((r) => `${r.row_key}#${rows.indexOf(r)}`)).size, 25);
});

test('GA-05 date window: lookback on first run; next run re-reads the last 3 days (late conversions) [L mock]', async () => {
  const first = await drain(c({ customer_id: '1234567890', lookback_days: 7 }));
  const q1 = JSON.parse(seen.filter((s) => /FROM campaign/.test(s.body)).at(-1)!.body).query as string;
  assert.match(q1, /BETWEEN '2026-12-15' AND '2026-12-22'/);
  await drain(c(), first.at(-1)!.cursor);
  const q2 = JSON.parse(seen.filter((s) => /FROM campaign/.test(s.body)).at(-1)!.body).query as string;
  assert.match(q2, /BETWEEN '2026-12-19' AND '2026-12-22'/);
});

test('GA-06 audience test: Customer Match list accepted; rule-based list or unknown list refused [L mock]', async () => {
  assert.equal((await T.test(c({ customer_id: '1234567890', mode: 'audience', user_list_id: '55' }))).ok, true);
  assert.match((await T.test(c({ customer_id: '1234567890', mode: 'audience', user_list_id: '66' }))).message, /not a Customer Match/);
  assert.equal((await T.test(c({ customer_id: '1234567890', mode: 'audience', user_list_id: '77' }))).code, 'not_found');
});

test('GA-07 upload: emails/phones normalised + SHA-256 hashed; plain PII never sent [L mock]', async () => {
  const r = await T.push!(c({ customer_id: '1234567890', user_list_id: '55' }), [{ email: ' A.Sha@Gmail.com ', phone: '98765 43210' }, { email: 'ravi@brand.in' }], 'k');
  assert.deepEqual(r, { sent: 2, failed: [] });
  assert.deepEqual(ops[0].create.userIdentifiers, [{ hashedEmail: sha('asha@gmail.com') }, { hashedPhoneNumber: sha('+919876543210') }]);
  const body = seen.find((s) => s.url.endsWith(':addOperations'))!.body;
  assert.doesNotMatch(body, /gmail|9876|ravi/i);
});

test('GA-08 rows with no usable identifier → failed, others still uploaded; job steps in order [L mock]', async () => {
  seen.length = 0;
  const r = await T.push!(c({ customer_id: '1234567890', user_list_id: '55' }), [{ email: 'bad' }, { phone: '12' }, { email: 'ok@x.in' }], 'k');
  assert.equal(r.sent, 1); assert.deepEqual(r.failed.map((f) => f.index), [0, 1]);
  assert.deepEqual(seen.map((s) => s.url.split('/').pop()), ['offlineUserDataJobs:create', '42:addOperations', '42:run']);
});

test('GA-09 429 / 5xx retried; manager account sent as login-customer-id [L mock]', async () => {
  faults = [429, 500];
  const t = await T.test(c({ customer_id: '1234567890', login_customer_id: '111-222-3333' }));
  assert.equal(t.ok, true); assert.equal(seen.at(-1)!.headers['login-customer-id'], '1112223333');
});

test('GA-10 normalisation rules [U]', () => {
  assert.equal(normEmail('First.Last@GoogleMail.com'), 'firstlast@googlemail.com');
  assert.equal(normEmail('a.b@brand.in'), 'a.b@brand.in'); assert.equal(normEmail('nope'), '');
  assert.equal(normPhone('+1 (415) 555-0100'), '+14155550100'); assert.equal(normPhone('919876543210'), '+919876543210'); assert.equal(normPhone('123'), '');
});
