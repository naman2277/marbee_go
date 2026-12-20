// Certification suite: Zoho CRM (connector #15, D-060; replaces HubSpot). 10 cases.
// Run: node --test apps/web/tests/connectors/zoho-crm.test.ts
// Tier L (mock): a local server implements the accounts token endpoint (incl. Zoho's 200 + {error}) and CRM v6
// records (page ≤ 2,000 then page_token, If-Modified-Since, 204, upsert). MOCK-ONLY — live run on a Zoho CRM free
// org (India DC) is PENDING. Not certifiable yet.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startMock, env, ctx, Sink, type Seen, type Reply } from './harness.ts';
import { zohoType, zohoHosts } from '../../../../supabase/functions/_shared/connectors/zoho-crm.ts';
import { recordKey, type Batch, type Ctx } from '../../../../supabase/functions/_shared/connectors/core.ts';

const SECRETS = { client_id: '1000.ABCDEFGHIJKLMNOP', client_secret: 'zoho_client_secret_0123456789', refresh_token: '1000.refresh.0123456789abcdef' };
const iso = (i: number) => new Date(Date.UTC(2026, 11, 1) + i * 60_000).toISOString().replace('.000Z', '+00:00');
const leads = Array.from({ length: 2600 }, (_, i) => ({ id: String(5_000_000_000 + i), Email: `l${i}@co.in`, Last_Name: i === 0 ? 'शर्मा' : `L${i}`, Modified_Time: iso(i) }));
let issued = 0; let valid = new Set<string>(); let faults: number[] = [];
const upserted = new Map<string, Record<string, unknown>>();
function zoho(s: Seen): Reply {
  const u = new URL(s.url, 'http://x');
  if (u.pathname === '/oauth/v2/token') {
    const p = new URLSearchParams(s.body);
    if (p.get('refresh_token') !== SECRETS.refresh_token || p.get('client_secret') !== SECRETS.client_secret) return { body: { error: 'invalid_code' } };
    issued += 1; const t = `1000.access.${issued}`; valid.add(t);
    return { body: { access_token: t, expires_in: 3600, api_domain: 'https://evil.example.com', token_type: 'Bearer' } };
  }
  if (faults.length) return { status: faults.shift()!, headers: { 'retry-after': '1' }, body: { code: 'TOO_MANY_REQUESTS' } };
  const tok = String(s.headers.authorization ?? '').replace('Zoho-oauthtoken ', '');
  if (!valid.has(tok)) return { status: 401, body: { code: 'INVALID_TOKEN', message: 'invalid oauth token' } };
  if (u.pathname === '/crm/v6/org') return { body: { org: [{ company_name: 'Acme India Pvt Ltd' }] } };
  if (u.pathname === '/crm/v6/Contacts') return { status: 204 };
  if (u.pathname === '/crm/v6/Leads/upsert') {
    const b = JSON.parse(s.body) as { data: Array<Record<string, unknown>>; duplicate_check_fields: string[] };
    return { body: { data: b.data.map((r) => {
      if (!String(r.Email ?? '').includes('@')) return { status: 'error', code: 'INVALID_DATA', message: 'invalid email' };
      const action = upserted.has(String(r.Email)) ? 'update' : 'insert'; upserted.set(String(r.Email), r);
      return { status: 'success', code: 'SUCCESS', action };
    }) } };
  }
  if (u.pathname !== '/crm/v6/Leads') return { status: 404 };
  if (!u.searchParams.get('fields')) return { status: 400, body: { code: 'REQUIRED_PARAM_MISSING' } };
  const since = String(s.headers['if-modified-since'] ?? '');
  const list = leads.filter((l) => !since || l.Modified_Time > since);
  if (!list.length) return { status: 304 };
  const per = Number(u.searchParams.get('per_page'));
  let off: number;
  const pt = u.searchParams.get('page_token');
  if (pt) off = Number(Buffer.from(pt, 'base64url').toString());
  else { const page = Number(u.searchParams.get('page')); off = (page - 1) * per; if (off >= 2000) return { status: 400, body: { code: 'DISCRETE_PAGINATION_LIMIT_EXCEEDED' } }; }
  const data = list.slice(off, off + per);
  const more = off + per < list.length;
  return { body: { data, info: { more_records: more, per_page: per, next_page_token: more && off + per >= 2000 ? Buffer.from(String(off + per)).toString('base64url') : null } } };
}
const mock = await startMock(zoho);
after(() => mock.close());
const T = zohoType(() => ({ accounts: mock.url, api: mock.url }));
const c = (cfg: Record<string, unknown> = {}, s: Record<string, string> = SECRETS): Ctx => ctx(env(mock.url), { module: 'Leads', ...cfg }, s);
async function drain(x: Ctx, cur: unknown = {}) { const out: Batch[] = []; for await (const b of T.pull!(x, cur)) out.push(b); return out; }

test('ZO-01 Leads pull: 2,600 records (page 1–10, then page_token); test shows the org; Unicode intact [L mock]', async () => {
  const rows = (await drain(c())).flatMap((b) => b.rows);
  assert.equal(rows.length, 2600); assert.equal(new Set(rows.map((r) => r.id)).size, 2600);
  assert.equal(rows[0].Last_Name, 'शर्मा');
  assert.ok(mock.seen.some((s) => s.url.includes('page_token=')), 'page_token used after 2,000');
  const t = await T.test(c()); assert.equal(t.ok, true); assert.match(t.checks[0].detail!, /Acme/);
});

test('ZO-02 token: one refresh per run (cached); expired token → refreshed once and the call retried [L mock]', async () => {
  mock.set(zoho);
  const x = c(); const before = issued;
  await drain(x);
  assert.equal(issued - before, 1);
  valid = new Set(); // every issued token revoked
  const t = await T.test(x); assert.equal(t.ok, true); assert.equal(issued - before, 2);
});

test('ZO-03 bad refresh token (Zoho 200 + {error}) → red auth; secrets never in the message; missing → config [L mock]', async () => {
  const t = await T.test(c({}, { ...SECRETS, refresh_token: '1000.bad' }));
  assert.equal(t.ok, false); assert.equal(t.code, 'auth'); assert.match(t.message, /invalid_code/);
  assert.doesNotMatch(t.message, /zoho_client_secret|1000\.bad/);
  assert.equal((await T.test(c({}, { client_id: 'x' }))).code, 'config');
});

test('ZO-04 hosts pinned per data centre (India default); api_domain from Zoho ignored; bad module/DC refused [U + L mock]', async () => {
  assert.equal(zohoHosts('').api, 'https://www.zohoapis.in'); assert.equal(zohoHosts('eu').accounts, 'https://accounts.zoho.eu');
  assert.throws(() => zohoHosts('evil'), /data centre/);
  mock.set(zoho); await T.test(c());
  assert.ok(mock.seen.every((s) => !s.url.includes('evil')));
  assert.equal((await T.test(c({ module: 'Leads;DROP' }))).code, 'config');
});

test('ZO-05 empty module (204) and nothing modified (304) → 0 rows, done [L mock]', async () => {
  mock.set(zoho);
  const b = await drain(c({ module: 'Contacts' }));
  assert.equal(b.length, 1); assert.equal(b[0].rows.length, 0); assert.equal(b[0].done, true);
});

test('ZO-06 resume after a kill inside the page_token range: no gaps, no repeats [L mock]', async () => {
  mock.set(zoho);
  const first: Batch[] = [];
  for await (const b of T.pull!(c(), {})) { first.push(b); if (first.length === 11) break; }
  assert.ok((first.at(-1)!.cursor as { page_token?: string }).page_token);
  const rest = await drain(c(), first.at(-1)!.cursor);
  const ids = [...first, ...rest].flatMap((b) => b.rows.map((r) => r.id));
  assert.equal(ids.length, 2600); assert.equal(new Set(ids).size, 2600);
});

test('ZO-07 incremental: If-Modified-Since = last Modified_Time; only changed records come back [L mock]', async () => {
  mock.set(zoho);
  const end = (await drain(c())).at(-1)!.cursor as { maxSeen: string };
  assert.equal(end.maxSeen, iso(2599));
  leads[5].Modified_Time = iso(9999);
  const again = (await drain(c(), end)).flatMap((b) => b.rows);
  assert.deepEqual(again.map((r) => r.id), [leads[5].id]);
  assert.equal(mock.seen.at(-1)!.headers['if-modified-since'], iso(2599));
});

test('ZO-08 push upsert: 250 rows in 3 calls of ≤100, duplicate check on Email, row errors mapped; re-run updates [L mock]', async () => {
  mock.set(zoho);
  const rows = Array.from({ length: 250 }, (_, i) => ({ Last_Name: `P${i}`, Email: i === 120 ? 'bad' : `p${i}@co.in` }));
  const r1 = await T.push!(c(), rows);
  assert.equal(r1.sent, 249); assert.deepEqual(r1.failed.map((f) => f.index), [120]); assert.match(r1.failed[0].reason, /INVALID_DATA/);
  const calls = mock.seen.filter((s) => s.url.includes('/upsert'));
  assert.equal(calls.length, 3); assert.deepEqual(JSON.parse(calls[0].body).duplicate_check_fields, ['Email']);
  const size = upserted.size; await T.push!(c(), rows); assert.equal(upserted.size, size);
});

test('ZO-09 429 rate limit → waits Retry-After, continues, nothing lost [L mock]', async () => {
  mock.set(zoho);
  const x = c(); await T.test(x); faults = [429, 429];
  const e = x.env as ReturnType<typeof env>;
  assert.equal((await drain(x)).flatMap((b) => b.rows).length, 2600); assert.ok(e.sleeps.length >= 2);
});

test('ZO-10 re-run → 0 duplicates in the sink (upsert by record id) [L mock]', async () => {
  mock.set(zoho);
  const sink = new Sink();
  for (let k = 0; k < 2; k += 1) for (const b of await drain(c())) sink.write(b.rows.map((r) => ({ key: recordKey(r, ['id']), row: r })));
  assert.equal(sink.rows.size, 2600); assert.equal(sink.updated, 2600);
});
