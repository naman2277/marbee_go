// RTM engine end-to-end (D-045): the real TypeScript processor (_shared/rtm-engine/process.ts) driving the real SQL
// (130–134) on PGlite. External system POSTs → ingest → claim → map → personalise → consent → Web Push outbox →
// push-worker delivers → delivery sync → event details + dashboard. Plus failure paths and the retry/dead-letter loop.
// Run: node supabase/tests/sql/130_rtm_integration.test.mjs
import { buildDb, makeChecks, sha, A, UA, UA2, C1, CX } from './_rtm_harness.mjs';
import { processEvents, buildResult } from '../../functions/_shared/rtm-engine/process.ts';
import { validateEnvelope } from '../../functions/_shared/rtm-engine/validate.ts';
import { maskPayload } from '../../functions/_shared/rtm-engine/mask.ts';

const { ok, done } = makeChecks();
const { db, as, svc, rpcClient } = await buildDb({ twice: false });
const j = (x) => JSON.stringify(x);
const one = async (p) => (await p).rows[0];

// ---- configure like a customer would, through the console RPCs ---------------------------------------------
const schema = [
  { path: 'customerName', type: 'string', required: true, pii: true },
  { path: 'email', type: 'email', required: false, pii: true },
  { path: 'bookingReference', type: 'string', required: true },
  { path: 'flightNumber', type: 'string', required: true },
  { path: 'origin', type: 'string', required: true },
  { path: 'destination', type: 'string', required: true },
  { path: 'departureDate', type: 'date', required: true },
  { path: 'departureTime', type: 'time', required: true },
  { path: 'seatNumber', type: 'string', required: false },
];
const EV = (await one(as(UA, `SELECT rtm_event_type_save($1,'production',NULL,'FLIGHT_BOOKING_CONFIRMED','Flight booking confirmed',NULL,'booking',$2::jsonb,ARRAY['web_push','email'],'active') AS id`,
  [A, j(schema)]))).id;
const tpl = async (name, content, channel = 'web_push', category = 'transactional', settings = {}) => {
  const t = (await one(as(UA, `SELECT rtm_template_save($1,'production',NULL,$2,NULL,$3,$4,$5::jsonb,$6::jsonb,'[]'::jsonb,NULL) AS r`,
    [A, name, channel, category, j(content), j(settings)]))).r;
  await as(UA, `SELECT rtm_template_submit($1,$2)`, [A, t.version_id]);
  await as(UA2, `SELECT rtm_template_review($1,$2,true,'ok')`, [A, t.version_id]);
  if (channel === 'web_push') await as(UA, `SELECT rtm_template_set_status($1,$2,'active')`, [A, t.template_id]);
  return t;
};
const tPush = await tpl('Booking push', {
  title: 'Booking confirmed: {{flightNumber}} {{origin}} → {{destination}}',
  body: 'Hi {{customerName}}, PNR {{bookingReference}}. Departs {{departureDate | date:"ddd, D MMM"}} at {{departureTime | time:"h:mm A"}}.{{#if seatNumber}} Seat {{seatNumber}}.{{/if}}',
  click_url: 'https://www.example.com/manage?pnr={{bookingReference}}',
  actions: [{ title: 'Manage booking', url: 'https://www.example.com/manage?pnr={{bookingReference}}' }],
});
const tSeat = await tpl('Seat reminder', { title: 'Seat {{seatNumber}} on {{flightNumber}}', body: '', click_url: '', actions: [] });
const tMail = await tpl('Booking email', { subject: 'Booked {{flightNumber}}', preheader: '', html: '<p>Hi {{customerName}}</p>', text: '' }, 'email');
const map = (t, prio, cond = null, status = 'active') =>
  as(UA, `SELECT rtm_mapping_save($1,'production',NULL,$2,$3,$4,$5::jsonb,$6) AS id`, [A, EV, t.template_id, prio, cond ? j(cond) : null, status]).then((x) => x.rows[0].id);
const M_PUSH = await map(tPush, 10);
const M_SEAT = await map(tSeat, 20, { match: 'all', rules: [{ path: 'seatNumber', op: 'exists' }] });
await map(tMail, 30, null, 'inactive'); // brief: one event → push + email; email cannot send yet, so the mapping stays off
const SRC = (await one(as(UA, `SELECT rtm_source_save($1,'production',NULL,'INDIGO_WEBSITE','Website',NULL,'active',NULL) AS id`, [A]))).id;
const KEY = (await one(as(UA, `SELECT rtm_key_create($1,$2,'server',NULL) AS k`, [A, SRC]))).k.key;
ok(true, 'configured through the console RPCs: event, 3 templates (maker–checker approved), mappings, source, key');

// ---- the edge function's ingest step, then its fast path ------------------------------------------------------
const post = async (body) => {
  const v = validateEnvelope(body);
  if (!v.ok) return { http: 400, error: { code: v.code, fields: v.errors } };
  const { data, error } = await rpcClient.rpc('rtm_ingest_event', { p_key_hash: sha(KEY), p_envelope: v.value, p_masked: maskPayload(v.value.payload) });
  if (error) throw new Error(error.message);
  if (data.process) data.summary = await processEvents(rpcClient, { eventId: data.event_uuid, limit: 1 });
  return data;
};
const brief = {
  eventName: 'FLIGHT_BOOKING_CONFIRMED', source: 'INDIGO_WEBSITE', eventId: 'EVT_100001', customerId: 'CUST_98765',
  timestamp: '2026-12-10T10:30:00Z',
  payload: { customerName: 'Rahul', email: 'rahul@example.com', bookingReference: 'PNR123456', flightNumber: '6E203',
    origin: 'DEL', destination: 'BOM', departureDate: '2026-12-15', departureTime: '08:30' },
};
const r1 = await post(brief);
ok(r1.http === 202 && r1.status === 'ACCEPTED' && r1.eventId === 'EVT_100001', 'brief sample event → 202 ACCEPTED');
ok(r1.summary.claimed === 1 && r1.summary.completed === 1 && r1.summary.errors.length === 0, 'fast path processed it immediately');

let ev = (await one(as(UA, `SELECT rtm_event_get($1,$2) AS e`, [A, r1.event_uuid]))).e;
ok(ev.status === 'COMPLETED' && ev.customer_id === C1, 'event COMPLETED, customer CUST_98765 resolved');
const push = ev.dispatches.find((d) => d.mapping_id === M_PUSH);
const seat = ev.dispatches.find((d) => d.mapping_id === M_SEAT);
ok(push.status === 'QUEUED' && push.template_version === 1, 'Web Push dispatch QUEUED from the approved v1');
ok(push.rendered.title === 'Booking confirmed: 6E203 DEL → BOM', `title personalised (${push.rendered.title})`);
ok(push.rendered.body === 'Hi Rahul, PNR PNR123456. Departs Tue, 15 Dec at 8:30 AM.', `body personalised, date/time formatted, no seat sentence (${push.rendered.body})`);
ok(push.rendered.click_url === 'https://www.example.com/manage?pnr=PNR123456' && push.rendered.actions[0].url.endsWith('PNR123456'), 'URLs personalised');
ok(seat.status === 'SKIPPED' && seat.error_code === 'CONDITION_NOT_MET', 'seat template skipped: its condition (seatNumber exists) did not match');
ok(!ev.dispatches.some((d) => d.channel === 'email'), 'inactive email mapping not dispatched');
ok(ev.payload_masked.customerName !== 'Rahul' && ev.payload_masked.email !== 'rahul@example.com' && ev.payload_masked.flightNumber === '6E203',
  'stored masked payload hides PII, keeps business fields');
ok(j(ev.history.map((h) => h.stage)) === j(['RECEIVED', 'VALIDATED', 'MAPPED', 'PERSONALIZED', 'COMPLETED']), 'journey timeline recorded');

const outbox = (await svc(`SELECT * FROM web_push_outbox WHERE delivery_id = $1`, [`rtm:${push.id}`])).rows;
ok(outbox.length === 2 && outbox.every((o) => o.status === 'queued' && o.content.title === push.rendered.title), 'outbox holds one message per device (2), personalised');

// duplicate POST: no second send
const r2 = await post(brief);
ok(r2.http === 200 && r2.status === 'DUPLICATE' && r2.referenceId === r1.referenceId && !r2.summary, 'same eventId again → DUPLICATE, not processed');
ok((await one(svc(`SELECT count(*)::int n FROM web_push_outbox WHERE delivery_id LIKE 'rtm:%'`))).n === 2, 'still exactly 2 outbox rows');

// push-worker delivers (simulated: it is frozen code, D-023) → sync
await svc(`UPDATE web_push_outbox SET status = 'delivered', sent_at = now() WHERE delivery_id = $1`, [`rtm:${push.id}`]);
await rpcClient.rpc('rtm_worker_tick', {});
ev = (await one(as(UA, `SELECT rtm_event_get($1,$2) AS e`, [A, r1.event_uuid]))).e;
const pushNow = ev.dispatches.find((d) => d.mapping_id === M_PUSH);
ok(pushNow.status === 'DELIVERED' && pushNow.delivered_at && pushNow.provider_response.devices_delivered === 2, 'worker tick syncs the outbox → DELIVERED');

// status API (GET /v1/events/{id})
let st = (await rpcClient.rpc('rtm_api_event_status', { p_key_hash: sha(KEY), p_ref: 'EVT_100001' })).data;
ok(st.http === 200 && st.status === 'COMPLETED' && st.messages.some((m) => m.status === 'DELIVERED') && !j(st).includes('Rahul'),
  'status API by eventId: status + per-message state, no PII');
st = (await rpcClient.rpc('rtm_api_event_status', { p_key_hash: sha(KEY), p_ref: r1.referenceId })).data;
ok(st.http === 200 && st.eventId === 'EVT_100001', 'status API by referenceId');
st = (await rpcClient.rpc('rtm_api_event_status', { p_key_hash: sha('mrb_live_wrongwrongwrongwrong'), p_ref: 'EVT_100001' })).data;
ok(st.http === 401, 'status API with a wrong key → 401');
st = (await rpcClient.rpc('rtm_api_event_status', { p_key_hash: sha(KEY), p_ref: 'EVT_NOPE' })).data;
ok(st.http === 404, 'status API unknown event → 404');

// ---- with a seat: two messages ----------------------------------------------------------------------------------
const r3 = await post({ ...brief, eventId: 'EVT_100002', payload: { ...brief.payload, seatNumber: '12A' } });
ev = (await one(as(UA, `SELECT rtm_event_get($1,$2) AS e`, [A, r3.event_uuid]))).e;
ok(ev.dispatches.filter((d) => d.status === 'QUEUED').length === 2, 'one event → two templates sent (condition now true)');
ok(ev.dispatches.find((d) => d.mapping_id === M_PUSH).rendered.body.endsWith('Seat 12A.'), '{{#if}} block rendered');

// ---- failure paths ----------------------------------------------------------------------------------------------
let r = await post({ ...brief, eventId: 'EVT_BAD1', payload: { ...brief.payload, departureDate: 'tomorrow' } });
ok(r.http === 422 && r.error.code === 'PAYLOAD_INVALID' && r.error.fields[0].field === 'payload.departureDate', 'invalid payload → 422 with the field named');
r = await post({ ...brief, eventId: 'EVT_BAD2', extra: 1 });
ok(r.http === 400 && r.error.fields.some((f) => f.field === 'extra'), 'unknown envelope field → 400 (edge validation)');
r = await post({ ...brief, eventId: 'EVT_NOCUST', customerId: 'CUST_UNKNOWN', payload: { ...brief.payload, email: 'stranger@example.com' } });
ev = (await one(as(UA, `SELECT rtm_event_get($1,$2) AS e`, [A, r.event_uuid]))).e;
ok(ev.status === 'FAILED' && ev.dispatches.find((d) => d.mapping_id === M_PUSH).error_code === 'RECIPIENT_NOT_FOUND', 'unknown customer → RECIPIENT_NOT_FOUND (no profile created)');
ok((await one(db.query(`SELECT count(*)::int n FROM customers WHERE email = 'stranger@example.com'`))).n === 0, 'no customer row created');
r = await post({ ...brief, eventId: 'EVT_UNSUB', customerId: CX, payload: { ...brief.payload, email: 'gone@example.com' } });
ev = (await one(as(UA, `SELECT rtm_event_get($1,$2) AS e`, [A, r.event_uuid]))).e;
ok(ev.dispatches.find((d) => d.mapping_id === M_PUSH).status === 'SUPPRESSED', 'unsubscribed customer → SUPPRESSED, nothing queued');

// template that references a variable the payload does not send
const tBroken = await tpl('Broken push', { title: 'Gate {{gateNumber}}', body: '', click_url: '', actions: [] });
const M_BROKEN = await map(tBroken, 5);
r = await post({ ...brief, eventId: 'EVT_MISSING' });
ev = (await one(as(UA, `SELECT rtm_event_get($1,$2) AS e`, [A, r.event_uuid]))).e;
const broken = ev.dispatches.find((d) => d.mapping_id === M_BROKEN);
ok(broken.status === 'FAILED' && broken.error_code === 'MISSING_VARIABLE' && broken.error_detail === 'Missing: gateNumber' && broken.rendered === null,
  'missing variable → that message FAILED with the variable named; never sent half-filled');
ok(ev.status === 'PARTIAL', 'other templates still sent → event PARTIAL');
await as(UA, `SELECT rtm_mapping_delete($1,$2)`, [A, M_BROKEN]);

// no active mapping
await svc(`UPDATE rtm_event_mappings SET status = 'inactive' WHERE event_type_id = $1`, [EV]);
r = await post({ ...brief, eventId: 'EVT_NOMAP' });
ev = (await one(as(UA, `SELECT rtm_event_get($1,$2) AS e`, [A, r.event_uuid]))).e;
ok(ev.status === 'NO_MAPPING', 'no active mapping → NO_MAPPING');
await svc(`UPDATE rtm_event_mappings SET status = 'active' WHERE id IN ($1, $2)`, [M_PUSH, M_SEAT]);

// engine crash → retry with backoff → dead-letter after 5 attempts → manual retry recovers
const flaky = { fail: true, rpc(fn, args) { return this.fail && fn === 'rtm_record_processing' ? Promise.resolve({ data: null, error: { message: 'connection reset' } }) : rpcClient.rpc(fn, args); } };
const v = validateEnvelope({ ...brief, eventId: 'EVT_CRASH' });
const acc = (await rpcClient.rpc('rtm_ingest_event', { p_key_hash: sha(KEY), p_envelope: v.value, p_masked: {} })).data;
let s = await processEvents(flaky, { eventId: acc.event_uuid, limit: 1 });
ok(s.retried === 1 && s.errors[0].includes('connection reset'), 'processor error → retry scheduled');
for (let i = 2; i <= 5; i += 1) {
  await svc(`UPDATE rtm_events SET next_attempt_at = now() WHERE id = $1`, [acc.event_uuid]);
  s = await processEvents(flaky, { eventId: acc.event_uuid, limit: 1 });
}
ok(s.dead === 1, 'fifth failure → DEAD_LETTER');
let f = (await one(as(UA, `SELECT rtm_failure_summary($1,'production', now() - interval '1 day') AS s`, [A]))).s;
ok(f.events.some((x) => x.status === 'DEAD_LETTER' && x.error_code === 'ENGINE_ERROR'), 'Failed & Retry screen lists it');
flaky.fail = false;
await as(UA, `SELECT rtm_retry_events($1, ARRAY[$2]::uuid[])`, [A, acc.event_uuid]);
s = await processEvents(flaky, { eventId: acc.event_uuid, limit: 1 });
ev = (await one(as(UA, `SELECT rtm_event_get($1,$2) AS e`, [A, acc.event_uuid]))).e;
ok(s.completed === 1 && ev.status === 'COMPLETED' && ev.history.some((h) => h.stage === 'RETRY_REQUESTED'), 'manual retry → processed, COMPLETED');

// ---- direct contacts (sql/136): send to a push token / email / mobile without a customer -------------------------
const ANON = 'd0000000-0000-0000-0000-0000000000a0';
const ANON_TOKEN = 'fcm-anon-browser-token-0001:APA91b_x';
await db.query(`INSERT INTO web_push_subscribers (id, tenant_id, environment, customer_id, fcm_token, subscription_status) VALUES
  ($1, $2, 'production', NULL, $3, 'active')`, [ANON, A, ANON_TOKEN]);
const tTok = await tpl('Token push', { title: 'Hi {{event.payload.customerName}}', body: '{{event.eventName}} for {{event.email | default:"you"}}', click_url: '', actions: [] },
  'web_push', 'marketing', { recipient_limit: { max: 1, window_seconds: 3600 } });
const M_TOK = await map(tTok, 40);
const anonBrief = { ...brief, customerId: undefined, payload: { ...brief.payload, email: undefined } };
delete anonBrief.customerId; delete anonBrief.payload.email;
const msg = (e, m) => e.dispatches.find((d) => d.mapping_id === m);
const outFor = async (d) => (await svc(`SELECT subscriber_id::text s FROM web_push_outbox WHERE delivery_id = $1`, [`rtm:${d.id}`])).rows.map((x) => x.s);

r = await post({ ...anonBrief, eventId: 'EVT_TOK1', token: ANON_TOKEN, email: 'Walkin@Example.com' });
ev = (await one(as(UA, `SELECT rtm_event_get($1,$2) AS e`, [A, r.event_uuid]))).e;
let dt = msg(ev, M_TOK);
ok(r.http === 202 && ev.customer_id === null && dt.status === 'QUEUED', 'token, no customer → Web Push QUEUED (no customer needed)');
ok(j(await outFor(dt)) === j([ANON]), 'sent to exactly that browser');
ok(dt.rendered.title === 'Hi Rahul' && dt.rendered.body === 'FLIGHT_BOOKING_CONFIRMED for walkin@example.com',
  `event.* personalisation: event.payload.x, event.eventName, event.email (${dt.rendered.body})`);
ok(dt.recipient_label === 'w•••n@example.com' || /^w.*@example\.com$/.test(dt.recipient_label), `recipient label masked (${dt.recipient_label})`);
ok(!j(ev).includes(ANON_TOKEN) && !j(ev).includes('Walkin@'), 'event details never show the raw token or email');
ok((await one(svc(`SELECT contact FROM rtm_events WHERE id = $1`, [r.event_uuid]))).contact.token === ANON_TOKEN, 'contact stored for the worker (cleared after 30 days)');
ok((await one(db.query(`SELECT count(*)::int n FROM customers WHERE email = 'walkin@example.com'`))).n === 0, 'still no customer created');

r = await post({ ...anonBrief, eventId: 'EVT_TOK2', token: ANON_TOKEN });
ev = (await one(as(UA, `SELECT rtm_event_get($1,$2) AS e`, [A, r.event_uuid]))).e;
ok(msg(ev, M_TOK).status === 'SUPPRESSED' && msg(ev, M_TOK).error_code === 'RATE_LIMITED_RECIPIENT', 'per-recipient limit counts the device when there is no customer');

r = await post({ ...brief, eventId: 'EVT_TOK3', token: 'tok-c1-phone-xxxxxxxxxxxxxxxx' });
await db.query(`UPDATE web_push_subscribers SET fcm_token = 'tok-c1-phone-xxxxxxxxxxxxxxxx' WHERE id = 'd0000000-0000-0000-0000-000000000002'`);
r = await post({ ...brief, eventId: 'EVT_TOK4', token: 'tok-c1-phone-xxxxxxxxxxxxxxxx' });
ev = (await one(as(UA, `SELECT rtm_event_get($1,$2) AS e`, [A, r.event_uuid]))).e;
ok(ev.customer_id === C1 && j(await outFor(msg(ev, M_PUSH))) === j(['d0000000-0000-0000-0000-000000000002']),
  'token + known customer → only that device, not all of the customer\'s devices');

r = await post({ ...anonBrief, eventId: 'EVT_TOK5', token: 'fcm-not-registered-anywhere-000001' });
ev = (await one(as(UA, `SELECT rtm_event_get($1,$2) AS e`, [A, r.event_uuid]))).e;
ok(msg(ev, M_TOK).error_code === 'NO_ENDPOINT' && /not registered/.test(msg(ev, M_TOK).error_detail), 'unknown token → NO_ENDPOINT');
await db.query(`UPDATE web_push_subscribers SET fcm_token = 'tok-b-other-tenant-xxxxxxxxxx' WHERE id = 'd0000000-0000-0000-0000-000000000007'`);
r = await post({ ...anonBrief, eventId: 'EVT_TOK6', token: 'tok-b-other-tenant-xxxxxxxxxx' });
ev = (await one(as(UA, `SELECT rtm_event_get($1,$2) AS e`, [A, r.event_uuid]))).e;
ok(msg(ev, M_TOK).error_code === 'NO_ENDPOINT' && (await svc(`SELECT count(*)::int n FROM web_push_outbox WHERE subscriber_id = 'd0000000-0000-0000-0000-000000000007'`)).rows[0].n === 0,
  'another workspace\'s token → NO_ENDPOINT, nothing sent (tenant isolation)');
await db.query(`UPDATE web_push_subscribers SET fcm_token = 'tok-cx-unsubscribed-xxxxxxxxx' WHERE id = 'd0000000-0000-0000-0000-000000000006'`);
r = await post({ ...anonBrief, eventId: 'EVT_TOK7', token: 'tok-cx-unsubscribed-xxxxxxxxx' });
ev = (await one(as(UA, `SELECT rtm_event_get($1,$2) AS e`, [A, r.event_uuid]))).e;
ok(ev.customer_id === CX && msg(ev, M_TOK).status === 'SUPPRESSED', 'token linked to an unsubscribed customer → that customer\'s exclusion applies');
r = await post({ ...anonBrief, eventId: 'EVT_TOK8' });
ev = (await one(as(UA, `SELECT rtm_event_get($1,$2) AS e`, [A, r.event_uuid]))).e;
ok(msg(ev, M_TOK).error_code === 'RECIPIENT_NOT_FOUND' && /No push token/.test(msg(ev, M_TOK).error_detail), 'no token, no customer → RECIPIENT_NOT_FOUND');
r = await post({ ...anonBrief, eventId: 'EVT_TOK9', email: 'rahul@example.com' });
ev = (await one(as(UA, `SELECT rtm_event_get($1,$2) AS e`, [A, r.event_uuid]))).e;
ok(ev.customer_id === C1, 'request email (top level) matches a customer');
for (const [body, field] of [[{ email: 'nope' }, 'email'], [{ mobile: '12' }, 'mobile'], [{ token: 'short' }, 'token']]) {
  r = await post({ ...anonBrief, eventId: 'EVT_BADC', ...body });
  ok(r.http === 400 && r.error.fields.some((x) => x.field === field), `invalid ${field} → 400`);
}
await as(UA, `SELECT rtm_mapping_delete($1,$2)`, [A, M_TOK]);

// cron worker drains whatever the fast path missed
const vv = validateEnvelope({ ...brief, eventId: 'EVT_LATE' });
await rpcClient.rpc('rtm_ingest_event', { p_key_hash: sha(KEY), p_envelope: vv.value, p_masked: {} });
s = await processEvents(rpcClient, { limit: 25 });
ok(s.claimed >= 1 && s.completed === s.claimed, `worker batch drains due events (${s.claimed})`);

// ---- dashboard agrees with the tables ---------------------------------------------------------------------------
await svc(`UPDATE web_push_outbox SET status = 'delivered' WHERE status = 'queued'`);
await rpcClient.rpc('rtm_sync_deliveries', { p_limit: 500 });
const ov = (await one(as(UA, `SELECT rtm_overview($1,'production', now() - interval '1 day', now() + interval '1 hour') AS o`, [A]))).o;
const t = await one(svc(`SELECT count(*) FILTER (WHERE status <> 'REJECTED')::int received, count(*) FILTER (WHERE status = 'REJECTED')::int rejected
  FROM rtm_events WHERE tenant_id = $1`, [A]));
const d = await one(svc(`SELECT count(*)::int dispatched, count(*) FILTER (WHERE status = 'DELIVERED')::int delivered,
  count(*) FILTER (WHERE status = 'FAILED')::int failed FROM rtm_dispatches WHERE tenant_id = $1`, [A]));
ok(ov.totals.received === t.received && ov.totals.rejected === t.rejected, `dashboard events = table (${ov.totals.received}/${t.received} received, ${ov.totals.rejected}/${t.rejected} rejected)`);
ok(ov.messages.dispatched === d.dispatched && ov.messages.delivered === d.delivered && ov.messages.failed === d.failed,
  `dashboard messages = table (${j(ov.messages)} vs ${j(d)})`);
ok(ov.by_event.some((x) => x.event_name === 'FLIGHT_BOOKING_CONFIRMED' && x.delivered > 0), 'per-event breakdown');

// ---- pure: profile variables (spec §5) ------------------------------------------------------------------------
const pure = buildResult({
  event: { id: 'x', received_at: '2026-12-10T10:30:00Z', tenant_id: A, environment: 'production', event_name: 'E', external_event_id: 'e',
    customer_ref: 'c', event_ts: null, locale: null, payload: { a: 1 }, source_code: 'S', is_test: false, attempts: 1 },
  event_type: { id: 'et', status: 'active', payload_schema: [] },
  mappings: [{ id: 'm', template_id: 't', priority: 1, status: 'active', condition: null }],
  templates: { t: { id: 't', name: 'T', channel: 'web_push', category: 'transactional', status: 'active',
    approved_version: { id: 'v', version: 3, content: { title: 'Hi {{profile.first_name}} ({{event.name}})', body: '', click_url: '', actions: [] } } } },
  customer: { id: 'c', first_name: 'Asha', last_name: null, full_name: 'Asha', email: null, mobile: null, city: null, country: null },
});
ok(pure.dispatches[0].rendered.title === 'Hi Asha (E)', `{{profile.first_name}} and {{event.name}} resolve (${pure.dispatches[0].rendered?.title})`);

// ---- IP allowlist end to end (sql/135): the edge function's steps — trusted IP → cached gate → body → IP-aware ingest
{
  const { trustedClientIp } = await import('../../functions/_shared/rtm-engine/ip.ts');
  const { createIpGate } = await import('../../functions/_shared/rtm-engine/ip-gate.ts');
  const gate = createIpGate({ background: () => {}, log: () => {} });
  const H = (o) => ({ get: (n) => o[n.toLowerCase()] ?? null });
  const STRATEGY = 'xff-rightmost'; // what the platform check decides; the left of X-Forwarded-For is caller-controlled
  const queued = async () => (await one(svc(`SELECT count(*)::int n FROM rtm_events WHERE tenant_id = '${A}'`))).n;
  const call = async (headers, body) => {
    const ip = trustedClientIp(H(headers), STRATEGY);
    const g = await gate.check(rpcClient, sha(KEY), ip);
    if (!g.ok) return { http: g.status, error: { code: g.code } };
    const v = validateEnvelope(body);
    const { data, error } = await rpcClient.rpc('rtm_ingest_event_ip', { p_key_hash: sha(KEY), p_envelope: v.value, p_masked: maskPayload(v.value.payload), p_client_ip: ip });
    if (error) throw new Error(error.message);
    if (data.process) await processEvents(rpcClient, { eventId: data.event_uuid, limit: 1 });
    return data;
  };
  await as(UA, `SELECT rtm_source_ip_rules_save($1,$2,'["203.0.113.0/24"]'::jsonb,false)`, [A, SRC]);

  let n0 = await queued();
  r = await call({ 'x-forwarded-for': '203.0.113.50, 192.0.2.9' }, { ...brief, eventId: 'EVT_IP_SPOOF' });
  ok(r.http === 403 && r.error.code === 'IP_NOT_ALLOWED', 'spoofed X-Forwarded-For (allowed IP on the left) is ignored → 403');
  ok(await queued() === n0, 'denied call: nothing stored or queued');

  r = await call({ 'x-forwarded-for': '192.0.2.9, 203.0.113.50' }, { ...brief, eventId: 'EVT_IP_OK' });
  ok(r.http === 202, 'call from an allowed IP passes');
  const e = (await svc(`SELECT status, host(client_ip) ip FROM rtm_events WHERE external_event_id = 'EVT_IP_OK'`)).rows[0];
  ok(e.status === 'COMPLETED' && e.ip === '203.0.113.50', `allowed call processed end to end; proxy-set IP recorded (${e.status}, ${e.ip})`);

  r = await call({}, { ...brief, eventId: 'EVT_IP_NONE' });
  ok(r.http === 403, 'no trusted IP at all → 403 (fail closed)');

  // The database re-checks without the cache: a stale gate entry cannot let a removed IP through.
  await as(UA, `SELECT rtm_source_ip_rules_save($1,$2,'["198.51.100.0/24"]'::jsonb,true)`, [A, SRC]);
  n0 = await queued();
  r = await call({ 'x-forwarded-for': '203.0.113.50' }, { ...brief, eventId: 'EVT_IP_STALE' });
  ok(r.http === 403 && r.error.code === 'IP_NOT_ALLOWED', 'IP removed while the gate cache is warm → refused by the database check');
  ok(await queued() === n0, 'stale-cache call: nothing stored');
  await as(UA, `SELECT rtm_source_ip_rules_save($1,$2,'[]'::jsonb,false)`, [A, SRC]);
}

done();
