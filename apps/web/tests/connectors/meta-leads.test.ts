// Certification suite: Meta Lead Ads (connector #14, D-060). 10 cases.
// Run: node --test apps/web/tests/connectors/meta-leads.test.ts
// Tier L (mock): a local Graph API (me, form, /leads with cursors + time_created filtering, lead by id, error codes
// 190/100/17). MOCK-ONLY — live run with a Meta developer app + Lead Ads Testing tool is PENDING. Not certifiable yet.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { startMock, env, ctx, Sink, type Seen, type Reply } from './harness.ts';
import { metaLeadsType, flattenLead } from '../../../../supabase/functions/_shared/connectors/meta-leads.ts';
import { handleHook, type HookDeps } from '../../../../supabase/functions/_shared/connectors/hook-handler.ts';
import { recordKey, type Batch, type Ctx } from '../../../../supabase/functions/_shared/connectors/core.ts';

const TOKEN = 'EAAG_page_token_0123456789';
const APP_SECRET = 'meta_app_secret_abcdef';
const FORMS = ['111111111111', '222222222222'];
const T0 = Date.UTC(2026, 11, 1) / 1000;
const mk = (form: string, i: number) => ({ id: `9${form.slice(0, 3)}${String(i).padStart(9, '0')}`, form_id: form, ad_id: '555', created_time: new Date((T0 + i) * 1000).toISOString().replace('.000Z', '+0000'),
  field_data: [{ name: 'email', values: [`l${i}@co.in`] }, { name: 'full_name', values: [i === 0 ? 'प्रिया 🙂' : `L${i}`] }, { name: 'Which city?', values: ['Pune', 'Mumbai'] }] });
const leads: Record<string, ReturnType<typeof mk>[]> = { [FORMS[0]]: Array.from({ length: 450 }, (_, i) => mk(FORMS[0], i)), [FORMS[1]]: [] };
let faults: Array<{ code: number }> = []; let tokenOk = true;
function graph(s: Seen): Reply {
  const u = new URL(s.url, 'http://x');
  const want = createHmac('sha256', APP_SECRET).update(TOKEN).digest('hex');
  if (u.searchParams.get('access_token') !== TOKEN || !tokenOk) return { status: 400, body: { error: { message: 'Error validating access token: Session has expired', type: 'OAuthException', code: 190 } } };
  if (u.searchParams.get('appsecret_proof') !== want) return { status: 400, body: { error: { message: 'Invalid appsecret_proof', code: 100 } } };
  if (faults.length) return { status: 400, body: { error: { message: 'User request limit reached', ...faults.shift()! } } };
  const parts = u.pathname.split('/').filter(Boolean);
  if (parts[0] === 'me') return { body: { id: '777', name: 'Acme Page' } };
  if (parts.length === 1 && FORMS.includes(parts[0])) return { body: { id: parts[0], name: `Form ${parts[0]}`, status: 'ACTIVE' } };
  if (parts.length === 1) {
    const l = Object.values(leads).flat().find((x) => x.id === parts[0]);
    return l ? { body: l } : { status: 400, body: { error: { message: 'Unsupported get request', code: 100 } } };
  }
  if (parts[1] !== 'leads' || !(parts[0] in leads)) return { status: 400, body: { error: { message: 'Unknown path', code: 100 } } };
  const f = JSON.parse(u.searchParams.get('filtering') ?? '[]') as Array<{ value: number }>;
  const list = leads[parts[0]].filter((l) => !f.length || Date.parse(l.created_time.replace('+0000', 'Z')) / 1000 > f[0].value).slice().reverse(); // newest first, like Graph
  const off = Number(Buffer.from(u.searchParams.get('after') ?? 'MA', 'base64url').toString() || 0);
  const data = list.slice(off, off + 100);
  const more = off + 100 < list.length;
  const next = Buffer.from(String(off + 100)).toString('base64url');
  return { body: { data, paging: { cursors: { before: 'x', after: next }, ...(more ? { next: `https://graph.facebook.com/v21.0/${parts[0]}/leads?after=${next}` } : {}) } } };
}
const mock = await startMock(graph);
after(() => mock.close());
const T = metaLeadsType(mock.url);
const c = (cfg: Record<string, unknown> = {}, s: Record<string, string> = { page_access_token: TOKEN, signing_secret: APP_SECRET }): Ctx => ctx(env(mock.url), { form_ids: FORMS.join(','), ...cfg }, s);
async function drain(x: Ctx, cur: unknown = {}) { const out: Batch[] = []; for await (const b of T.pull!(x, cur)) out.push(b); return out; }

test('ML-01 pull 2 forms: 450 leads flattened (multi-values joined, names normalised, Unicode); test lists page + forms [L mock]', async () => {
  const rows = (await drain(c())).flatMap((b) => b.rows);
  assert.equal(rows.length, 450);
  const r0 = rows.find((r) => r.full_name === 'प्रिया 🙂')!;
  assert.equal(r0.email, 'l0@co.in'); assert.equal(r0.which_city_, 'Pune, Mumbai'); assert.equal(r0.form_id, FORMS[0]);
  const t = await T.test(c()); assert.equal(t.ok, true); assert.equal(t.checks.length, 3); assert.match(t.checks[0].detail!, /Acme Page/);
});

test('ML-02 appsecret_proof = HMAC-SHA256(token, app secret) on every call [L mock]', async () => {
  mock.set(graph); await T.test(c());
  const want = createHmac('sha256', APP_SECRET).update(TOKEN).digest('hex');
  assert.ok(mock.seen.length > 0 && mock.seen.every((s) => new URL(s.url, 'http://x').searchParams.get('appsecret_proof') === want));
});

test('ML-03 expired token (code 190) → red auth "reconnect", token never in the message [L mock]', async () => {
  tokenOk = false;
  const t = await T.test(c()); tokenOk = true;
  assert.equal(t.ok, false); assert.equal(t.code, 'auth'); assert.match(t.message, /reconnect/); assert.doesNotMatch(t.message, /EAAG/);
});

test('ML-04 Graph host pinned; form ids must be numeric; missing token → config [U]', async () => {
  const seen: string[] = [];
  const e = { ...env(''), fetch: (async (u: string) => { seen.push(String(u)); return new Response('{"id":"1","name":"P"}'); }) as typeof fetch, guardUrl: async () => {} };
  await metaLeadsType().test(ctx(e, { form_ids: FORMS[0], url: 'https://evil.example.com' }, { page_access_token: TOKEN }));
  assert.ok(seen.every((u) => u.startsWith('https://graph.facebook.com/v21.0/')), seen.join());
  assert.equal((await T.test(c({ form_ids: '123;DROP' }))).code, 'config');
  assert.equal((await T.test(c({}, {}))).code, 'config');
});

test('ML-05 form with no leads → 0 rows, no error; unknown form → not_found [L mock]', async () => {
  mock.set(graph);
  const b = await drain(c({ form_ids: FORMS[1] }));
  assert.equal(b.flatMap((x) => x.rows).length, 0); assert.equal(b.at(-1)!.done, true);
  await assert.rejects(drain(c({ form_ids: '333333333333' })), /not found/);
});

test('ML-06 cursor paging (after) + resume after a kill: no gaps, no repeats [L mock]', async () => {
  mock.set(graph);
  const first: Batch[] = [];
  for await (const b of T.pull!(c(), {})) { first.push(b); if (first.length === 2) break; }
  const rest = await drain(c(), first.at(-1)!.cursor);
  const ids = [...first, ...rest].flatMap((b) => b.rows.map((r) => r.lead_id));
  assert.equal(ids.length, 450); assert.equal(new Set(ids).size, 450);
});

test('ML-07 incremental: next run filters time_created > newest seen per form; only new leads [L mock]', async () => {
  mock.set(graph);
  const end = (await drain(c())).at(-1)!.cursor;
  leads[FORMS[0]].push(mk(FORMS[0], 1000));
  const again = (await drain(c(), end)).flatMap((b) => b.rows);
  assert.equal(again.length, 1); assert.equal(again[0].email, 'l1000@co.in');
});

test('ML-08 webhook: X-Hub-Signature-256 valid/tampered; GET handshake echoes challenge only with the verify token [U]', async () => {
  const body = JSON.stringify({ object: 'page', entry: [{ id: '777', changes: [{ field: 'leadgen', value: { leadgen_id: leads[FORMS[0]][3].id, form_id: FORMS[0] } }] }] });
  const sig = 'sha256=' + createHmac('sha256', APP_SECRET).update(body).digest('hex');
  const deps: HookDeps = { lookup: async () => ({ connectorId: 'c1', tenantId: 't1', provider: 'meta', status: 'active', verifyToken: 'vt_marbee_123' }), secret: async () => APP_SECRET, allow: () => true, record: async () => true, now: () => Date.now() };
  const id = '33333333-3333-4333-8333-333333333333';
  const enc = (s: string) => new TextEncoder().encode(s);
  assert.equal((await handleHook(deps, 'POST', id, new Headers({ 'x-hub-signature-256': sig }), enc(body), new URLSearchParams(), '1.1.1.1')).status, 200);
  assert.equal((await handleHook(deps, 'POST', id, new Headers({ 'x-hub-signature-256': sig }), enc(body.replace('777', '778')), new URLSearchParams(), '1.1.1.1')).status, 401);
  const ok = await handleHook(deps, 'GET', id, new Headers(), enc(''), new URLSearchParams({ 'hub.mode': 'subscribe', 'hub.verify_token': 'vt_marbee_123', 'hub.challenge': '42' }), '1.1.1.1');
  assert.deepEqual([ok.status, ok.body], [200, '42']);
  const bad = await handleHook(deps, 'GET', id, new Headers(), enc(''), new URLSearchParams({ 'hub.mode': 'subscribe', 'hub.verify_token': 'nope', 'hub.challenge': '42' }), '1.1.1.1');
  assert.equal(bad.status, 403);
});

test('ML-09 leadgen event → lead fetched and flattened; deleted lead / bad id rejected, not crashed [L mock]', async () => {
  mock.set(graph);
  const payload = { entry: [{ changes: [
    { field: 'leadgen', value: { leadgen_id: leads[FORMS[0]][3].id } },
    { field: 'leadgen', value: { leadgen_id: '999999999999' } },
    { field: 'leadgen', value: { leadgen_id: 'x' } },
    { field: 'feed', value: {} },
  ] }] };
  const r = await T.expandInbound!(c(), payload);
  assert.equal(r.rows.length, 1); assert.equal(r.rows[0].email, 'l3@co.in');
  assert.deepEqual(r.rejected.map((x) => x.index), [1, 2]);
  assert.deepEqual(flattenLead({ id: '1', field_data: 'junk' }).lead_id, '1');
});

test('ML-10 Graph rate limit (code 17 / 4) → backoff then continue; re-run → 0 duplicates in the sink [L mock]', async () => {
  mock.set(graph); faults = [{ code: 17 }, { code: 4 }];
  const x = c(); const e = x.env as ReturnType<typeof env>;
  const sink = new Sink();
  for (let k = 0; k < 2; k += 1) for (const b of await drain(k ? c() : x)) sink.write(b.rows.map((r) => ({ key: recordKey(r, ['lead_id']), row: r })));
  assert.ok(e.sleeps.length >= 2); assert.equal(sink.rows.size, leads[FORMS[0]].length); assert.equal(sink.updated, leads[FORMS[0]].length);
});
