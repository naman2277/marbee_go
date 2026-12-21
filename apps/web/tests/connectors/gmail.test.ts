// Certification suite: Gmail (D-063). 10 cases.
// Run: node --test apps/web/tests/connectors/gmail.test.ts
// Tier L (mock): a local server implements Google's refresh-token grant and the Gmail v1 profile / messages / send API.
// MOCK-ONLY — live run with a Google account (OAuth client from the founder) is PENDING. Not certifiable yet.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startMock, env, ctx, type Seen, type Reply } from './harness.ts';
import { gmailType, buildMime, parseAddress, messageToRow } from '../../../../supabase/functions/_shared/connectors/gmail.ts';
import type { Batch, Ctx } from '../../../../supabase/functions/_shared/connectors/core.ts';

const RT = 'refresh-not-real-0001';
const S = { refresh_token: RT, oauth_client_id: 'cid.apps.googleusercontent.com', oauth_client_secret: 'csecret-not-real' };
const b64 = (s: string) => Buffer.from(s).toString('base64url');
const T0 = 1_766_000_000_000;
const msgs = Array.from({ length: 120 }, (_, i) => ({
  id: `m${i}`, threadId: `t${i}`, snippet: `hello ${i}`, internalDate: String(T0 + i * 1000), labelIds: ['INBOX', 'Label_leads'],
  payload: { mimeType: 'multipart/alternative', headers: [{ name: 'From', value: `"Lead ${i}" <Lead${i}@Mail.in>` }, { name: 'To', value: 'me@brand.in' }, { name: 'Subject', value: `Enquiry ${i}` }],
    parts: [{ mimeType: 'text/html', body: { data: b64('<p>html</p>') } }, { mimeType: 'text/plain', body: { data: b64(`Interested in plan ${i} ✓`) } }] },
}));
const sent: string[] = [];
let tokenCalls = 0; let revoked = false; let faults: number[] = []; let ghost = false;
function g(s: Seen): Reply {
  if (s.url === '/token') {
    tokenCalls += 1;
    const p = new URLSearchParams(s.body);
    if (revoked || p.get('grant_type') !== 'refresh_token' || p.get('refresh_token') !== RT || p.get('client_secret') !== S.oauth_client_secret) return { status: 400, body: { error: 'invalid_grant' } };
    return { body: { access_token: 'at-1', expires_in: 3600 } };
  }
  if (faults.length) return { status: faults.shift()!, headers: { 'retry-after': '1' } };
  if (s.headers.authorization !== 'Bearer at-1') return { status: 401 };
  const u = new URL(s.url, 'http://x');
  if (u.pathname === '/g/profile') return { body: { emailAddress: 'me@brand.in', messagesTotal: 120 } };
  if (u.pathname === '/g/messages/send') { sent.push(JSON.parse(s.body).raw); return { body: { id: `s${sent.length}` } }; }
  if (u.pathname === '/g/messages') {
    const q = u.searchParams.get('q') ?? ''; const after = Number(q.match(/after:(\d+)/)?.[1] ?? 0) * 1000;
    const list = msgs.filter((m) => Number(m.internalDate) > after).reverse();
    const start = Number(u.searchParams.get('pageToken') ?? 0); const n = Number(u.searchParams.get('maxResults'));
    const page = list.slice(start, start + n);
    return { body: { messages: [...(ghost && start === 0 ? [{ id: 'm999' }] : []), ...page.map((m) => ({ id: m.id }))], resultSizeEstimate: list.length, ...(start + n < list.length ? { nextPageToken: String(start + n) } : {}) } };
  }
  const m = u.pathname.match(/^\/g\/messages\/(m\d+)$/);
  if (m) { const x = msgs.find((y) => y.id === m[1]); return x ? { body: x } : { status: 404 }; }
  return { status: 404 };
}
const mock = await startMock(g);
after(() => mock.close());
const T = gmailType({ tokenUrl: `${mock.url}/token`, api: `${mock.url}/g` });
const c = (cfg: Record<string, unknown> = { query: 'label:leads' }, s: Record<string, string> = S): Ctx => ctx(env(mock.url), cfg, s);
async function drain(x: Ctx, cur: unknown = {}) { const out: Batch[] = []; for await (const b of T.pull!(x, cur)) out.push(b); return out; }

test('GM-01 test: account + search estimate; refresh-token login [L mock]', async () => {
  const t = await T.test(c());
  assert.equal(t.ok, true); assert.equal(t.checks[0].detail, 'me@brand.in'); assert.match(t.checks[1].detail!, /about 120/);
});

test('GM-02 not connected / revoked Google access → red, clear fix, no secret echoed [L mock]', async () => {
  const t1 = await T.test(c({}, {}));
  assert.equal(t1.code, 'config'); assert.match(t1.message, /Connect with Google/);
  revoked = true; const t2 = await T.test(c()); revoked = false;
  assert.equal(t2.code, 'auth'); assert.match(t2.message, /connect with Google again/); assert.doesNotMatch(JSON.stringify(t2), /refresh-not-real|csecret/);
});

test('GM-03 pull: 120 messages across 3 pages, all fields parsed, plain text preferred over html [L mock]', async () => {
  const rows = (await drain(c())).flatMap((b) => b.rows);
  assert.equal(rows.length, 120); assert.equal(new Set(rows.map((r) => r.id)).size, 120);
  const r = rows.find((x) => x.id === 'm7')!;
  assert.equal(r.from_email, 'lead7@mail.in'); assert.equal(r.from_name, 'Lead 7'); assert.equal(r.subject, 'Enquiry 7');
  assert.equal(r.body_text, 'Interested in plan 7 ✓'); assert.equal(r.date, new Date(T0 + 7000).toISOString());
});

test('GM-04 incremental: next run only fetches messages newer than the newest seen [L mock]', async () => {
  const first = await drain(c());
  const next = await drain(c(), first.at(-1)!.cursor);
  assert.equal(next.flatMap((b) => b.rows).length, 0);
});

test('GM-05 resume mid-run keeps the run lower bound (no skipped pages) [L mock]', async () => {
  const it = T.pull!(c(), {});
  const b1 = (await it.next()).value as Batch;
  const rest = await drain(c(), b1.cursor);
  assert.equal(b1.rows.length + rest.flatMap((b) => b.rows).length, 120);
});

test('GM-06 send: MIME with UTF-8 subject/body and sender name; one message per record [L mock]', async () => {
  sent.length = 0;
  const r = await T.push!(c({ mode: 'send', from_name: 'Brand Café' }), [{ to: 'a@x.in', subject: 'Namaste ✓', body: 'Hi Asha' }], 'k');
  assert.deepEqual(r, { sent: 1, failed: [] });
  const mime = Buffer.from(sent[0], 'base64url').toString();
  assert.match(mime, /^From: =\?UTF-8\?B\?[^?]+\?= <me@brand\.in>\r\n/); assert.match(mime, /To: a@x\.in/);
  assert.equal(Buffer.from(mime.match(/Subject: =\?UTF-8\?B\?([^?]+)\?=/)![1], 'base64').toString(), 'Namaste ✓');
  assert.equal(Buffer.from(mime.split('\r\n\r\n')[1].replace(/\r\n/g, ''), 'base64').toString(), 'Hi Asha');
});

test('GM-07 header injection refused (CR/LF in to / subject / name); bad recipient → row failed [U + L mock]', async () => {
  assert.throws(() => buildMime('a@x.in', 'Hi\r\nBcc: all@x.in', 'b'), /Line breaks/);
  assert.throws(() => buildMime('a@x.in\r\nBcc: z@x.in', 'Hi', 'b'), /Line breaks/);
  const r = await T.push!(c({ mode: 'send' }), [{ to: 'not-an-email', subject: 's', body: 'b' }, { to: 'ok@x.in', subject: 's', body: 'b' }], 'k');
  assert.equal(r.sent, 1); assert.equal(r.failed[0].index, 0);
});

test('GM-08 access token cached across calls (one refresh per run) [L mock]', async () => {
  tokenCalls = 0;
  const x = c();
  await T.test(x); await T.test(x);
  assert.equal(tokenCalls, 1);
});

test('GM-09 429/5xx retried; deleted message mid-page → rejected, run continues [L mock]', async () => {
  faults = [429, 503];
  const t = await T.test(c());
  assert.equal(t.ok, true);
  ghost = true; const b = await drain(c()); ghost = false;
  assert.equal(b.flatMap((x) => x.rows).length, 120); assert.equal(b[0].rejected[0].reason, 'message deleted');
});

test('GM-10 address parsing and send-mode discovery columns [U]', async () => {
  assert.deepEqual(parseAddress('"Rao, Asha" <ASHA@X.IN>'), { name: 'Rao, Asha', email: 'asha@x.in' });
  assert.deepEqual(parseAddress('plain@x.in'), { name: '', email: 'plain@x.in' });
  assert.deepEqual((await T.discover!(c({ mode: 'send' }))).map((x) => x.name), ['to', 'subject', 'body']);
  assert.equal(messageToRow({ id: 'x', payload: { headers: [] } }).subject, '');
});
