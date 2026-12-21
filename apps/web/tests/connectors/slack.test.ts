// Certification suite: Slack (D-063). 10 cases.
// Run: node --test apps/web/tests/connectors/slack.test.ts
// Tier L (mock): a local server implements auth.test and chat.postMessage (HTTP 200 + {ok:false} errors, 429).
// MOCK-ONLY — live run with a Slack workspace + bot token is PENDING. Not certifiable yet.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startMock, env, ctx, type Seen, type Reply } from './harness.ts';
import { slackType, renderSlack, slackEscape } from '../../../../supabase/functions/_shared/connectors/slack.ts';
import type { Ctx } from '../../../../supabase/functions/_shared/connectors/core.ts';

const TOKEN = 'xoxb-test-not-a-real-token-0001';
const posted: Array<Record<string, unknown>> = [];
let scopes = 'chat:write,channels:read';
let faults: Array<number | string> = [];
function slack(s: Seen): Reply {
  const f = faults.shift();
  if (typeof f === 'number') return { status: f, headers: { 'retry-after': '1' } };
  if (typeof f === 'string') return { body: { ok: false, error: f } };
  if (s.headers.authorization !== `Bearer ${TOKEN}`) return { body: { ok: false, error: 'invalid_auth' } };
  if (s.url === '/auth.test') return { headers: { 'x-oauth-scopes': scopes }, body: { ok: true, team: 'Acme', user: 'marbee' } };
  if (s.url === '/chat.postMessage') {
    const b = JSON.parse(s.body); if (b.channel === '#ghost') return { body: { ok: false, error: 'channel_not_found' } };
    posted.push(b); return { body: { ok: true, ts: String(posted.length) } };
  }
  return { status: 404 };
}
const mock = await startMock(slack);
after(() => mock.close());
const T = slackType(mock.url);
const c = (cfg: Record<string, unknown> = { channel: '#leads' }, s: Record<string, string> = { bot_token: TOKEN }): Ctx => ctx(env(mock.url), cfg, s);

test('SL-01 test passes: workspace, scope and channel checked [L mock]', async () => {
  const t = await T.test(c());
  assert.equal(t.ok, true); assert.match(t.checks[0].detail!, /Acme/); assert.equal(t.checks[1].detail, '#leads');
});

test('SL-02 revoked / wrong token → red auth; token never in the message [L mock]', async () => {
  const t = await T.test(c({ channel: '#leads' }, { bot_token: 'xoxb-wrong-wrong-wrong' }));
  assert.equal(t.ok, false); assert.equal(t.code, 'auth'); assert.doesNotMatch(JSON.stringify(t), /xoxb-wrong/);
});

test('SL-03 token in the wrong format (user/legacy) → config error before any call [U]', async () => {
  const t = await T.test(c({ channel: '#leads' }, { bot_token: 'abc123' }));
  assert.equal(t.code, 'config'); assert.match(t.message, /xoxb-/);
});

test('SL-04 missing chat:write scope → red auth with a clear fix [L mock]', async () => {
  scopes = 'channels:read';
  const t = await T.test(c()); scopes = 'chat:write,channels:read';
  assert.equal(t.ok, false); assert.match(t.message, /chat:write/);
});

test('SL-05 push renders the template per record, one message each [L mock]', async () => {
  posted.length = 0;
  const r = await T.push!(c({ channel: '#leads', message: 'New lead: {{name}} ({{email}})' }), [{ name: 'Asha', email: 'asha@x.in' }, { name: 'Ravi', email: 'ravi@x.in' }], 'k1');
  assert.deepEqual(r, { sent: 2, failed: [] });
  assert.equal(posted[0].text, 'New lead: Asha (asha@x.in)'); assert.equal(posted[1].channel, '#leads'); assert.equal(posted[0].unfurl_links, false);
});

test('SL-06 record values cannot @-mention channels or inject links (escaped) [U]', () => {
  assert.equal(renderSlack('Hi {{n}}', { n: '<!channel> <https://evil|click>' }), 'Hi &lt;!channel&gt; &lt;https://evil|click&gt;');
  assert.equal(slackEscape('a & b'), 'a &amp; b');
});

test('SL-07 no template → readable "key: value" lines; missing field → empty [U]', () => {
  assert.equal(renderSlack('', { name: 'Asha', city: 'Pune' }), '*name*: Asha\n*city*: Pune');
  assert.equal(renderSlack('{{missing}}!', {}), '!');
});

test('SL-08 bot not in channel / unknown channel → whole run stops with a config fix [L mock]', async () => {
  faults = ['not_in_channel'];
  await assert.rejects(T.push!(c(), [{ a: 1 }], 'k2'), (e: Error & { code?: string }) => e.code === 'config' && /invite/i.test(e.message));
  await assert.rejects(T.push!(c({ channel: '#ghost' }), [{ a: 1 }], 'k3'), (e: Error & { code?: string }) => e.code === 'config');
});

test('SL-09 429 rate limit is retried; ~1 msg/sec pacing between messages [L mock]', async () => {
  posted.length = 0; faults = [429];
  const e = env(mock.url);
  const r = await T.push!(ctx(e, { channel: '#leads' }, { bot_token: TOKEN }), [{ a: 1 }, { a: 2 }, { a: 3 }], 'k4');
  assert.equal(r.sent, 3); assert.ok(e.sleeps.filter((s) => s >= 1000).length >= 2, e.sleeps.join());
});

test('SL-10 per-run cap: 60 records → 50 sent, 10 deferred; bad channel name rejected [L mock]', async () => {
  posted.length = 0;
  const rows = Array.from({ length: 60 }, (_, i) => ({ i }));
  const r = await T.push!(c(), rows, 'k5');
  assert.equal(r.sent, 50); assert.equal(r.failed.length, 10); assert.match(r.failed[0].reason, /next run/);
  const t = await T.test(c({ channel: 'https://evil.example.com' }));
  assert.equal(t.code, 'config');
});
