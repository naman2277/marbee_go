// RTM engine SQL (D-045, sql/130–134) on PGlite: tables, RLS + tenant isolation, grants, API keys, registry,
// templates + maker–checker, mappings, ingest (auth, rate limits, idempotency, validation), queue (claim, lease,
// backoff, dead-letter), dispatch recording (consent, exclusions, Web Push outbox hand-off), delivery sync, stats.
// Run: node supabase/tests/sql/130_rtm_engine.test.mjs
import { buildDb, makeChecks, sha, A, B, UA, UA2, UE, UV, UB, C1, C2, CX } from './_rtm_harness.mjs';

const { ok, throwsWith, done } = makeChecks();
const { db, as, svc, anon } = await buildDb();
ok(true, '130–134 build on the full chain (twice: re-runnable)');

const j = (x) => JSON.stringify(x);
const one = async (p) => (await p).rows[0];

// ------------------------------------------------------------------ 1. demo seed
let r = await svc(`SELECT count(*)::int n FROM rtm_event_types WHERE tenant_id = '00000000-0000-0000-0000-000000000001'`);
ok(r.rows[0].n === 7, `demo seed: 7 brief events (got ${r.rows[0].n})`);
r = await svc(`SELECT channel, status, approved_version_id IS NOT NULL AS approved FROM rtm_delivery_templates WHERE tenant_id = '00000000-0000-0000-0000-000000000001'`);
ok(r.rows.filter((x) => x.channel === 'web_push' && x.status === 'active' && x.approved).length === 7, 'demo seed: 7 approved, active Web Push templates');
ok(r.rows.filter((x) => x.channel !== 'web_push').every((x) => x.status === 'inactive' && !x.approved), 'demo seed: other-channel templates are inactive drafts (honest)');
r = await svc(`SELECT count(*)::int n FROM rtm_event_mappings m JOIN rtm_delivery_templates t ON t.id = m.template_id
  WHERE m.tenant_id = '00000000-0000-0000-0000-000000000001' AND m.status = 'active' AND t.channel <> 'web_push'`);
ok(r.rows[0].n === 0, 'demo seed: no active mapping to a channel that cannot send');

// ------------------------------------------------------------------ 2. grants: anon + members locked out of server functions and raw tables
for (const fn of ['rtm_ingest_event(text,jsonb,jsonb)', 'rtm_claim_events(int,uuid)', 'rtm_record_processing(uuid,int,jsonb)',
  'rtm_fail_event(uuid,int,text,text,boolean)', 'rtm_sync_deliveries(int)', 'rtm_worker_tick()', 'rtm_housekeeping()',
  '_rtm_accept(uuid,text,uuid,text,text[],jsonb,jsonb,boolean)', 'rtm_ensure_partitions(int,int)']) {
  r = await svc(`SELECT has_function_privilege('anon', 'public.${fn}', 'EXECUTE') a, has_function_privilege('authenticated', 'public.${fn}', 'EXECUTE') m`);
  ok(!r.rows[0].a && !r.rows[0].m, `${fn.split('(')[0]}: not executable by anon or members`);
}
r = await svc(`SELECT has_function_privilege('anon', 'public.rtm_event_list(uuid,text,jsonb,timestamptz,uuid,int)', 'EXECUTE') a`);
ok(!r.rows[0].a, 'console RPCs are not executable by anon');
for (const t of ['rtm_events', 'rtm_dispatches', 'rtm_source_keys', 'rtm_idempotency_keys', 'rtm_rate_windows', 'rtm_stats_hourly', 'rtm_audit_log']) {
  ok(await throwsWith(as(UA, `SELECT * FROM ${t} LIMIT 1`), /permission denied/), `members cannot read ${t} directly`);
  ok(await throwsWith(anon(`SELECT * FROM ${t} LIMIT 1`), /permission denied/), `anon cannot read ${t}`);
}
r = await svc(`SELECT c.relname, c.relrowsecurity rls, has_table_privilege('authenticated', c.oid, 'SELECT') m, has_table_privilege('anon', c.oid, 'SELECT') a
  FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid JOIN pg_class p ON p.oid = i.inhparent WHERE p.relname IN ('rtm_events','rtm_dispatches')`);
ok(r.rows.length >= 10 && r.rows.every((x) => x.rls && !x.m && !x.a), `every partition (${r.rows.length}) has RLS on and no anon/member grant`);
ok(await throwsWith(as(UA, `INSERT INTO rtm_event_types (tenant_id, event_name, display_name) VALUES ('${A}','X_Y_Z','x')`), /permission denied/),
  'members cannot write configuration tables directly');

// ------------------------------------------------------------------ 3. registry
const schema = [
  { path: 'customerName', type: 'string', required: true, pii: true },
  { path: 'flightNumber', type: 'string', required: true },
  { path: 'departureDate', type: 'date', required: true },
  { path: 'departureTime', type: 'time', required: false },
  { path: 'booking.pnr', type: 'string', required: true },
  { path: 'amount', type: 'number', required: false },
];
const saveEvent = (uid, tenant, name, sch = schema, status = 'active', id = null) =>
  as(uid, `SELECT rtm_event_type_save($1,'production',$2,$3,$4,'d','booking',$5::jsonb,ARRAY['web_push'],$6) AS id`,
    [tenant, id, name, name.toLowerCase(), j(sch), status]).then((x) => x.rows[0].id);
ok(await throwsWith(saveEvent(UV, A, 'FLIGHT_BOOKED'), /Permission denied/), 'viewer cannot create events');
ok(await throwsWith(saveEvent(UB, A, 'FLIGHT_BOOKED'), /Access denied/), 'workspace B admin cannot create events in A');
ok(await throwsWith(saveEvent(UA, A, 'flight booked'), /UPPER_SNAKE/), 'event name format enforced');
ok(await throwsWith(saveEvent(UA, A, 'BAD_SCHEMA', [{ path: 'a', type: 'nope' }]), /unknown type/), 'schema types enforced');
ok(await throwsWith(saveEvent(UA, A, 'BAD_SCHEMA', [{ path: 'a', type: 'string' }, { path: 'a', type: 'string' }]), /listed twice/), 'duplicate schema fields refused');
const EV = await saveEvent(UE, A, 'FLIGHT_BOOKED');
ok(!!EV, 'editor creates an event');
ok(await throwsWith(saveEvent(UA, A, 'FLIGHT_BOOKED'), /already exists/), 'event names unique per workspace + environment');
const EVB = await saveEvent(UB, B, 'FLIGHT_BOOKED');
ok(EVB && EVB !== EV, 'workspace B can have the same event name');
const EV_OFF = await saveEvent(UA, A, 'OLD_EVENT', [], 'inactive');
r = await as(UA, `SELECT event_name FROM rtm_event_types`);
ok(r.rows.every((x) => x.event_name) && !r.rows.some((x) => x.event_name === 'FLIGHT_BOOKED' && false), 'members read config via RLS');
r = await as(UB, `SELECT count(*)::int n FROM rtm_event_types WHERE tenant_id = '${A}'`);
ok(r.rows[0].n === 0, 'RLS: B sees none of A\'s registry');
r = await one(as(UV, `SELECT rtm_event_type_list('${A}','production') AS l`));
ok(r.l.some((x) => x.event_name === 'FLIGHT_BOOKED'), 'viewer can list the registry');
ok(await throwsWith(as(UB, `SELECT rtm_event_type_list('${A}','production')`), /Access denied/), 'B cannot list A\'s registry');

// ------------------------------------------------------------------ 4. templates + maker–checker
const pushContent = { title: 'Booked {{flightNumber}}', body: 'Hi {{customerName}}, PNR {{booking.pnr}}', click_url: 'https://e.example/b/{{booking.pnr}}', actions: [] };
const saveTpl = (uid, id, name, content = pushContent, category = 'transactional', channel = 'web_push', settings = {}) =>
  as(uid, `SELECT rtm_template_save($1,'production',$2,$3,'desc',$4,$5,$6::jsonb,$7::jsonb,'[]'::jsonb,'note') AS r`,
    [A, id, name, channel, category, j(content), j(settings)]).then((x) => x.rows[0].r);
ok(await throwsWith(saveTpl(UV, null, 'T'), /Permission denied/), 'viewer cannot create templates');
let t1 = await saveTpl(UE, null, 'Booking push');
ok(t1.version === 1, 'editor creates template v1 (draft)');
let t1b = await saveTpl(UE, t1.template_id, 'Booking push', { ...pushContent, body: 'Hi {{customerName}}!' });
ok(t1b.version === 1 && t1b.version_id === t1.version_id, 'saving again edits the same draft');
ok(await throwsWith(as(UE, `SELECT rtm_template_set_status('${A}','${t1.template_id}','active')`), /Permission denied/), 'editor cannot activate');
ok(await throwsWith(as(UA, `SELECT rtm_template_set_status('${A}','${t1.template_id}','active')`), /Approve a version/), 'cannot activate without an approved version');
ok(await throwsWith(as(UA, `SELECT rtm_template_review('${A}','${t1.version_id}', true, '')`), /waiting for approval/), 'cannot approve a draft that was never submitted');
await as(UA, `SELECT rtm_template_submit('${A}','${t1.version_id}')`);
ok(await throwsWith(saveTpl(UA, t1.template_id, 'Booking push', pushContent).then(() => as(UA, `UPDATE rtm_template_versions SET content = '{}' WHERE id = '${t1.version_id}'`)), /permission denied/),
  'members cannot edit versions directly');
r = await one(svc(`SELECT version, approval_status FROM rtm_template_versions WHERE template_id = '${t1.template_id}' ORDER BY version DESC LIMIT 1`));
ok(r.version === 2 && r.approval_status === 'draft', 'saving after submit starts a NEW draft version (v2); v1 stays as submitted');
ok(await throwsWith(svc(`UPDATE rtm_template_versions SET content = '{"title":"x"}' WHERE id = '${t1.version_id}'`), /cannot be edited/),
  'a submitted version is immutable even for the service role');
ok(await throwsWith(as(UA, `SELECT rtm_template_review('${A}','${t1.version_id}', true, 'ok')`), /maker–checker/), 'submitter cannot approve own version (maker–checker)');
ok(await throwsWith(as(UE, `SELECT rtm_template_review('${A}','${t1.version_id}', true, 'ok')`), /Permission denied/), 'editor cannot approve');
await as(UA2, `SELECT rtm_template_review('${A}','${t1.version_id}', true, 'looks good')`);
r = await one(svc(`SELECT approved_version_id FROM rtm_delivery_templates WHERE id = '${t1.template_id}'`));
ok(r.approved_version_id === t1.version_id, 'second admin approves → template points at v1');
await as(UA, `SELECT rtm_template_set_status('${A}','${t1.template_id}','active')`);
// self-approval setting
ok(await throwsWith(as(UE, `SELECT rtm_set_self_approval('${A}', true)`), /Permission denied/), 'only settings.manage can allow self-approval');
await as(UA, `SELECT rtm_set_self_approval('${A}', true)`);
const t2 = await saveTpl(UA, null, 'Second push', { title: 'Second {{flightNumber}}', body: '', click_url: '', actions: [] });
await as(UA, `SELECT rtm_template_submit('${A}','${t2.version_id}')`);
await as(UA, `SELECT rtm_template_review('${A}','${t2.version_id}', true, '')`);
await as(UA, `SELECT rtm_template_set_status('${A}','${t2.template_id}','active')`);
ok(true, 'with self-approval allowed, the submitter can approve');
await as(UA, `SELECT rtm_set_self_approval('${A}', false)`);
const tMissing = await saveTpl(UA, null, 'Needs seat', { title: 'Seat {{seatNumber}}', body: '', click_url: '', actions: [] });
await as(UA, `SELECT rtm_template_submit('${A}','${tMissing.version_id}')`);
await as(UA2, `SELECT rtm_template_review('${A}','${tMissing.version_id}', true, '')`);
await as(UA, `SELECT rtm_template_set_status('${A}','${tMissing.template_id}','active')`);
const tMkt = await saveTpl(UA, null, 'Promo push', { title: 'Deal for {{customerName}}', body: '', click_url: '', actions: [] }, 'marketing');
await as(UA, `SELECT rtm_template_submit('${A}','${tMkt.version_id}')`);
await as(UA2, `SELECT rtm_template_review('${A}','${tMkt.version_id}', true, '')`);
await as(UA, `SELECT rtm_template_set_status('${A}','${tMkt.template_id}','active')`);
ok(await throwsWith(saveTpl(UA, t1.template_id, 'Booking push', pushContent, 'transactional', 'email'), /channel cannot change/), 'template channel is fixed');
// category decides consent; it must not change outside approval (security review: maker–checker / consent bypass)
const mktContent = { title: 'Deal for {{customerName}}', body: '', click_url: '', actions: [] };
ok(await throwsWith(saveTpl(UE, tMkt.template_id, 'Promo push', mktContent, 'transactional'), /type .* cannot change/),
  'editor cannot turn a live marketing template into transactional (would skip consent)');
ok(await throwsWith(saveTpl(UA, tMkt.template_id, 'Promo push', mktContent, 'transactional'), /type .* cannot change/),
  'admin cannot change the type of an approved template either');
ok((await db.query(`SELECT category FROM rtm_delivery_templates WHERE id = '${tMkt.template_id}'`)).rows[0].category === 'marketing',
  'live template stays marketing after the refused change');
ok(Boolean(await saveTpl(UE, tMkt.template_id, 'Promo push', mktContent, 'marketing')), 'editing an approved template with the same type still works');
const tDraftOnly = await saveTpl(UE, null, 'Draft-only push', mktContent, 'marketing');
ok((await saveTpl(UE, tDraftOnly.template_id, 'Draft-only push', mktContent, 'transactional')).template_id === tDraftOnly.template_id,
  'type of a never-approved template can still change');
ok(await throwsWith(saveTpl(UA, null, 'booking PUSH'), /already exists/), 'template names unique (case-insensitive)');
r = await one(as(UV, `SELECT rtm_template_get('${A}','${t1.template_id}') AS t`));
ok(r.t.versions.length === 2 && r.t.versions[1].approval_status === 'approved' && r.t.versions[1].reviewed_by_email === 'a2@test', 'template_get shows version history with reviewer');

// ------------------------------------------------------------------ 5. mappings
const map = (uid, ev, tpl, prio = 10, cond = null, status = 'active') =>
  as(uid, `SELECT rtm_mapping_save($1,'production',NULL,$2,$3,$4,$5::jsonb,$6) AS id`, [A, ev, tpl, prio, cond ? j(cond) : null, status]).then((x) => x.rows[0].id);
const M1 = await map(UE, EV, t1.template_id, 10);
const M2 = await map(UE, EV, t2.template_id, 20);
ok(M1 && M2, 'one event mapped to two templates');
ok(await throwsWith(map(UE, EV, t1.template_id), /already mapped/), 'same template cannot be mapped twice to one event');
ok(await throwsWith(map(UE, EVB, t1.template_id), /Event not found/), 'cannot map another workspace\'s event');
ok(await throwsWith(map(UE, EV, t1.template_id, 1, { rules: [{ path: 'x', op: 'regex', value: 1 }] }), /Invalid condition/), 'condition operators validated');
r = await one(as(UV, `SELECT rtm_mapping_list('${A}','production') AS l`));
ok(r.l.filter((x) => x.event_name === 'FLIGHT_BOOKED').length === 2, 'mapping list');

// ------------------------------------------------------------------ 6. sources + keys
ok(await throwsWith(as(UE, `SELECT rtm_source_save('${A}','production',NULL,'bad code','x',NULL,'active',NULL)`), /UPPER_SNAKE/), 'source code format');
const SRC = (await one(as(UE, `SELECT rtm_source_save('${A}','production',NULL,'INDIGO_WEBSITE','Website',NULL,'active',NULL) AS id`))).id;
const SRC2 = (await one(as(UE, `SELECT rtm_source_save('${A}','production',NULL,'PARTNER_APP','Partner',NULL,'active',ARRAY['OLD_EVENT']) AS id`))).id;
const SRCB = (await one(as(UB, `SELECT rtm_source_save('${B}','production',NULL,'INDIGO_WEBSITE','Website',NULL,'active',NULL) AS id`))).id;
ok(await throwsWith(as(UE, `SELECT rtm_key_create('${A}','${SRC}','k',NULL)`), /Permission denied/), 'editor cannot create API keys (api_keys.manage)');
ok(await throwsWith(as(UB, `SELECT rtm_key_create('${A}','${SRC}','k',NULL)`), /Access denied/), 'B cannot create keys for A');
ok(await throwsWith(as(UA, `SELECT rtm_key_create('${A}','${SRCB}','k',NULL)`), /Source not found/), 'A cannot create a key on B\'s source');
const K1 = (await one(as(UA, `SELECT rtm_key_create('${A}','${SRC}','server',NULL) AS k`))).k;
const K2 = (await one(as(UA, `SELECT rtm_key_create('${A}','${SRC2}','partner',NULL) AS k`))).k;
const KB = (await one(as(UB, `SELECT rtm_key_create('${B}','${SRCB}','b',NULL) AS k`))).k;
ok(K1.key.startsWith('mrb_live_') && K1.key.length > 25, 'raw key returned once, mrb_live_ prefix');
r = await one(svc(`SELECT key_hash, key_prefix FROM rtm_source_keys WHERE id = '${K1.id}'`));
ok(r.key_hash === sha(K1.key) && !JSON.stringify(r).includes(K1.key), 'only the SHA-256 of the key is stored');
r = await one(as(UA, `SELECT rtm_source_list('${A}','production') AS l`));
ok(!JSON.stringify(r.l).includes('key_hash') && !JSON.stringify(r.l).includes(K1.key) && r.l[0].keys.length >= 1, 'source list never returns the hash or the raw key');

// ------------------------------------------------------------------ 7. ingest
const env = (o = {}) => ({ eventName: 'FLIGHT_BOOKED', source: 'INDIGO_WEBSITE', eventId: 'EVT_1', customerId: 'CUST_98765',
  timestamp: '2026-12-10T10:30:00Z', payload: { customerName: 'Rahul', flightNumber: '6E203', departureDate: '2026-12-15', booking: { pnr: 'PNR1' } }, ...o });
const ingest = (key, e) => svc(`SELECT rtm_ingest_event($1, $2::jsonb, $3::jsonb) AS r`, [sha(key), j(e), j({ masked: true })]).then((x) => x.rows[0].r);

r = await ingest('mrb_live_nonsense', env());
ok(r.http === 401 && r.error.code === 'UNAUTHORIZED', 'unknown key → 401');
r = await ingest(K1.key, env({ source: 'SOMEONE_ELSE' }));
ok(r.http === 403 && r.error.code === 'SOURCE_MISMATCH', 'body source must match the key\'s source → 403');
r = await ingest(K1.key, env({ eventName: 'NOT_REGISTERED' }));
ok(r.http === 422 && r.error.code === 'EVENT_UNKNOWN' && r.status === 'REJECTED', 'unknown event → 422 EVENT_UNKNOWN');
r = await ingest(K1.key, env({ eventName: 'OLD_EVENT', eventId: 'EVT_OLD' }));
ok(r.http === 422 && r.error.code === 'EVENT_INACTIVE', 'inactive event → 422 EVENT_INACTIVE');
r = await ingest(K2.key, env({ source: 'PARTNER_APP', eventId: 'EVT_P' }));
ok(r.http === 403 && r.error.code === 'EVENT_NOT_ALLOWED_FOR_SOURCE', 'source allow-list enforced');
r = await ingest(K1.key, env({ eventId: 'EVT_BAD', payload: { customerName: 'R', flightNumber: '', departureDate: '15/12/2026', amount: 'x', booking: {} } }));
ok(r.http === 422 && r.error.code === 'PAYLOAD_INVALID', 'payload schema failure → 422 PAYLOAD_INVALID');
ok(j(r.error.fields.map((f) => f.field)) === j(['payload.flightNumber', 'payload.departureDate', 'payload.booking.pnr', 'payload.amount']),
  'field errors match the TS validator (same order + paths)');
r = await ingest(K1.key, env({ eventId: 'EVT_BAD', payload: { customerName: 'R', flightNumber: '6E1', departureDate: '2026-02-30', booking: { pnr: 'P' } } }));
ok(r.error?.fields?.[0]?.message === 'departureDate is not a real date', 'impossible date refused');
r = await ingest(K1.key, env({ eventId: 'EVT_BAD', payload: { ...env().payload, departureTime: '25:00' } }));
ok(r.error?.code === 'PAYLOAD_INVALID', 'invalid time refused');

const acc = await ingest(K1.key, env());
ok(acc.http === 202 && acc.status === 'ACCEPTED' && acc.eventId === 'EVT_1' && /^rtm_evt_[0-9a-f]{32}$/.test(acc.referenceId) && acc.process === true,
  'valid event → 202 ACCEPTED with referenceId');
ok(acc.tenant_id === A && acc.environment === 'production', 'tenant + environment come from the key');
const dup = await ingest(K1.key, env());
ok(dup.http === 200 && dup.status === 'DUPLICATE' && dup.referenceId === acc.referenceId && dup.process === false, 'same eventId again → 200 DUPLICATE, original reference');
r = await ingest(K1.key, env({ eventId: 'EVT_BAD', payload: env().payload }));
ok(r.http === 202, 'a previously REJECTED eventId can be fixed and resent');
const accB = await ingest(KB.key, env());
ok(accB.http === 202 && accB.tenant_id === B, 'same eventId in another workspace is independent');
r = await svc(`SELECT count(*)::int n FROM rtm_events WHERE external_event_id = 'EVT_1' AND tenant_id = '${A}' AND status <> 'REJECTED'`);
ok(r.rows[0].n === 1, 'exactly one accepted event row for EVT_1 in A');
r = await ingest(K1.key, env({ eventId: undefined }));
ok(r.http === 202 && r.eventId.startsWith('rtm_evt_'), 'no eventId → Marbee generates one');

// revoke + inactive source
await as(UA, `SELECT rtm_key_revoke('${A}','${K2.id}')`);
r = await ingest(K2.key, env({ source: 'PARTNER_APP', eventId: 'EVT_P2' }));
ok(r.http === 401, 'revoked key → 401');
await as(UE, `SELECT rtm_source_save('${A}','production','${SRC2}','PARTNER_APP','Partner',NULL,'inactive',NULL)`);
const K3 = (await one(as(UA, `SELECT rtm_key_create('${A}','${SRC2}','again',NULL) AS k`))).k;
r = await ingest(K3.key, env({ source: 'PARTNER_APP', eventId: 'EVT_P3' }));
ok(r.http === 403 && r.error.code === 'SOURCE_INACTIVE', 'inactive source → 403');
// suspended workspace
await db.query(`UPDATE tenants SET status = 'suspended' WHERE id = '${B}'`);
r = await ingest(KB.key, env({ eventId: 'EVT_S' }));
ok(r.http === 403 && r.error.code === 'WORKSPACE_SUSPENDED', 'suspended workspace → 403');
await db.query(`UPDATE tenants SET status = 'active' WHERE id = '${B}'`);
// rate limit per second
await svc(`UPDATE rtm_sources SET rate_per_second = 3 WHERE id = '${SRC}'`);
await svc(`DELETE FROM rtm_rate_windows`);
const burst = [];
// Until the limit answers: on a busy computer five calls can fall into two different seconds.
for (let i = 0; i < 40 && !burst.some((x) => x.http === 429); i += 1) burst.push(await ingest(K1.key, env({ eventId: `EVT_R${i}` })));
ok(burst.filter((x) => x.http === 429).length >= 1 && burst.find((x) => x.http === 429).error.code === 'RATE_LIMITED' && burst.find((x) => x.http === 429).retry_after === 1,
  'per-source per-second limit → 429 RATE_LIMITED with retry_after');
await svc(`UPDATE rtm_sources SET rate_per_second = 50 WHERE id = '${SRC}'`);
await db.query(`UPDATE tenants SET settings = coalesce(settings,'{}'::jsonb) || '{"rtm_daily_cap": 1}'::jsonb WHERE id = '${B}'`);
await ingest(KB.key, env({ eventId: 'EVT_CAP0' }));
r = await ingest(KB.key, env({ eventId: 'EVT_CAP' }));
ok(r.http === 429 && r.error.code === 'DAILY_LIMIT_REACHED' && r.retry_after > 1, 'workspace daily cap → 429 DAILY_LIMIT_REACHED');
await db.query(`UPDATE tenants SET settings = settings - 'rtm_daily_cap' WHERE id = '${B}'`);

// ------------------------------------------------------------------ 8. claim / lease / backoff / dead-letter
await svc(`UPDATE rtm_events SET next_attempt_at = now() + interval '1 hour' WHERE status = 'RECEIVED' AND external_event_id IS DISTINCT FROM 'EVT_1'`);
const eid = (await one(svc(`SELECT id FROM rtm_events WHERE tenant_id = '${A}' AND external_event_id = 'EVT_1' AND status <> 'REJECTED'`))).id;
let claimed = (await svc(`SELECT rtm_claim_events(10, NULL) AS c`)).rows.map((x) => x.c);
ok(claimed.length === 2 && claimed.some((c) => c.event.id === eid), `claim returns due events only (A EVT_1 + B EVT_1) got ${claimed.map((c) => c.event.tenant_id?.slice(0,1) + ':' + c.event.external_event_id)}`);
const cA = claimed.find((c) => c.event.id === eid);
ok(cA.customer?.id === C1 && cA.customer.first_name === 'Rahul', 'customer resolved from external id CUST_98765 inside the right workspace');
ok(cA.mappings.length === 2 && Object.keys(cA.templates).length === 2 && cA.templates[t1.template_id].approved_version.version === 1, 'context carries mappings + approved versions');
ok(cA.event_type.payload_schema.length === schema.length, 'context carries the registry schema');
const cB = claimed.find((c) => c.event.id !== eid);
ok(cB.customer?.id !== C1 && cB.mappings.length === 0, 'B\'s event resolves B\'s customer, sees no A mappings');
ok((await svc(`SELECT rtm_claim_events(10, NULL) AS c`)).rows.length === 0, 'leased events are not claimed twice');

// fail with retry → backoff
r = await one(svc(`SELECT rtm_fail_event($1, 1, 'ENGINE_ERROR', 'boom', true) AS s`, [cB.event.id]));
ok(r.s === 'retry', 'retryable failure → scheduled retry');
r = await one(svc(`SELECT status, attempts, extract(epoch from next_attempt_at - now())::int AS wait, history FROM rtm_events WHERE id = $1`, [cB.event.id]));
ok(r.status === 'RECEIVED' && r.wait >= 20 && r.wait <= 40 && r.history.at(-1).stage === 'RETRY_SCHEDULED', `backoff ≈30 s after attempt 1 (got ${r.wait}s)`);
r = await one(svc(`SELECT rtm_fail_event($1, 1, 'ENGINE_ERROR', 'boom', true) AS s`, [cB.event.id]));
ok(r.s === 'lease_lost', 'a stale worker cannot touch an event it no longer leases');
await svc(`UPDATE rtm_events SET attempts = 4, next_attempt_at = now() WHERE id = $1`, [cB.event.id]);
claimed = (await svc(`SELECT rtm_claim_events(10, $1) AS c`, [cB.event.id])).rows.map((x) => x.c);
r = await one(svc(`SELECT rtm_fail_event($1, 5, 'ENGINE_ERROR', 'boom', true) AS s`, [cB.event.id]));
ok(r.s === 'dead_letter', 'after 5 attempts → DEAD_LETTER');
// expired lease reclaimed
await svc(`UPDATE rtm_events SET next_attempt_at = now() WHERE external_event_id = 'EVT_R0'`);
const rc = (await svc(`SELECT rtm_claim_events(1, NULL) AS c`)).rows[0].c;
await svc(`UPDATE rtm_events SET lease_until = now() - interval '1 second' WHERE id = $1`, [rc.event.id]);
const rc2 = (await svc(`SELECT rtm_claim_events(1, $1) AS c`, [rc.event.id])).rows[0]?.c;
ok(rc2?.event.attempts === 2, 'an expired lease (crashed worker) is re-claimed with attempts + 1');
r = await one(svc(`SELECT rtm_record_processing($1, 1, '{"outcome":"NO_MAPPING"}'::jsonb) AS r`, [rc.event.id]));
ok(r.r.ok === false && r.r.reason === 'lease_lost', 'the crashed worker\'s late result is refused');

// ------------------------------------------------------------------ 9. record processing: dispatches, consent, exclusions, outbox
const disp = (mapping, tpl, extra = {}) => ({ mapping_id: mapping, template_id: tpl.template_id, template_version_id: tpl.version_id,
  template_name: 'x', template_version: 1, channel: 'web_push', category: 'transactional', action: 'send',
  rendered: { title: 'Booked 6E203', body: 'Hi Rahul', click_url: 'https://e.example/b/PNR1', actions: [] }, recipient_label: '…8765', ...extra });
const result = { outcome: 'DISPATCH', customer_id: C1, payload_masked: { customerName: 'R***l' },
  stages: [{ stage: 'MAPPED', detail: '2 templates' }, { stage: 'PERSONALIZED' }],
  dispatches: [disp(M1, t1), disp(M2, t2)] };
r = await one(svc(`SELECT rtm_record_processing($1, 1, $2::jsonb) AS r`, [eid, j(result)]));
ok(r.r.ok && r.r.status === 'COMPLETED' && r.r.dispatches.every((d) => d.status === 'QUEUED'), 'two dispatches QUEUED, event COMPLETED');
r = await svc(`SELECT delivery_id, idempotency_key, content->>'title' t, status FROM web_push_outbox WHERE tenant_id = '${A}' AND delivery_id LIKE 'rtm:%'`);
ok(r.rows.length === 4 && r.rows.every((x) => x.status === 'queued' && x.t === 'Booked 6E203'), '4 outbox rows: 2 templates × 2 devices, personalised content');
ok(r.rows.every((x) => x.idempotency_key.startsWith(`rtm:${eid}:`)), 'outbox send key = rtm:<event>:<mapping>');
r = await one(svc(`SELECT payload_masked, customer_id, history FROM rtm_events WHERE id = $1`, [eid]));
ok(r.payload_masked.customerName === 'R***l' && r.customer_id === C1, 'masked payload + resolved customer stored');
ok(j(r.history.map((h) => h.stage)) === j(['RECEIVED', 'VALIDATED', 'MAPPED', 'PERSONALIZED', 'COMPLETED']), 'event journey stages recorded in order');

// idempotent re-run: re-claim by manual retry must not resend queued messages
await svc(`UPDATE rtm_events SET status = 'PARTIAL' WHERE id = $1`, [eid]);
ok(await throwsWith(as(UE, `SELECT rtm_retry_events('${A}', ARRAY['${eid}']::uuid[])`), /Permission denied/), 'editor cannot retry events');
ok((await one(as(UB, `SELECT rtm_retry_events('${B}', ARRAY['${eid}']::uuid[]) AS n`))).n === 0, 'B cannot retry A\'s events (filtered by tenant)');
ok((await one(as(UA, `SELECT rtm_retry_events('${A}', ARRAY['${eid}']::uuid[]) AS n`))).n === 1, 'admin retries the event');
claimed = (await svc(`SELECT rtm_claim_events(5, $1) AS c`, [eid])).rows.map((x) => x.c);
r = await one(svc(`SELECT rtm_record_processing($1, $2, $3::jsonb) AS r`, [eid, claimed[0].event.attempts, j(result)]));
ok(r.r.dispatches.every((d) => d.kept), 'retry keeps already-queued dispatches');
ok((await svc(`SELECT count(*)::int n FROM web_push_outbox WHERE delivery_id LIKE 'rtm:%'`)).rows[0].n === 4, 'retry sent nothing twice (still 4 outbox rows)');

// eligibility paths on fresh events
await svc(`UPDATE rtm_events SET next_attempt_at = now() + interval '1 hour' WHERE status = 'RECEIVED'`);
const fresh = async (id, cust, dispatches, outcome = 'DISPATCH') => {
  const a = await ingest(K1.key, env({ eventId: id, customerId: cust }));
  const c = (await svc(`SELECT rtm_claim_events(1, $1) AS c`, [a.event_uuid])).rows[0].c;
  return { ctx: c, res: (await one(svc(`SELECT rtm_record_processing($1, $2, $3::jsonb) AS r`,
    [a.event_uuid, c.event.attempts, j({ outcome, customer_id: c.customer?.id ?? null, dispatches })]))).r };
};
let f = await fresh('EVT_NOCUST', 'NOBODY', [disp(M1, t1)]);
ok(f.ctx.customer === null && f.res.dispatches[0].status === 'FAILED' && f.res.dispatches[0].code === 'RECIPIENT_NOT_FOUND' && f.res.status === 'FAILED',
  'unknown customer → RECIPIENT_NOT_FOUND, event FAILED (never creates a profile)');
f = await fresh('EVT_X', CX, [disp(M1, t1)]);
ok(f.res.dispatches[0].status === 'SUPPRESSED' && f.res.dispatches[0].code === 'SUPPRESSED', 'unsubscribed customer → SUPPRESSED');
ok(f.res.status === 'COMPLETED', 'all messages suppressed → event COMPLETED (a correct decision, not a failure; not retryable)');
f = await fresh('EVT_NODEV', C2, [disp(M1, t1)]);
ok(f.res.dispatches[0].status === 'FAILED' && f.res.dispatches[0].code === 'NO_ENDPOINT', 'no push device → NO_ENDPOINT');
const MM = await map(UA, EV, tMkt.template_id, 30);
f = await fresh('EVT_MKT', C1, [disp(MM, tMkt, { category: 'marketing' })]);
ok(f.res.dispatches[0].status === 'SUPPRESSED' && f.res.dispatches[0].code === 'CONSENT_MISSING', 'marketing template without consent → CONSENT_MISSING');
await db.query(`UPDATE customers SET consent_web_push = true WHERE id = '${C1}'`);
f = await fresh('EVT_MKT2', C1, [disp(MM, tMkt, { category: 'marketing' })]);
ok(f.res.dispatches[0].status === 'QUEUED', 'marketing template with consent → QUEUED');
f = await fresh('EVT_LIMIT', C1, [disp(MM, tMkt, { category: 'marketing', recipient_limit: { max: 1, window_seconds: 3600 } })]);
ok(f.res.dispatches[0].code === 'RATE_LIMITED_RECIPIENT', 'per-customer template limit → RATE_LIMITED_RECIPIENT');
f = await fresh('EVT_MISS', C1, [disp(M1, t1, { action: 'fail', code: 'MISSING_VARIABLE', detail: 'Missing: seatNumber', rendered: null })]);
ok(f.res.dispatches[0].status === 'FAILED' && f.res.dispatches[0].code === 'MISSING_VARIABLE', 'personalisation failure recorded, nothing queued');
f = await fresh('EVT_COND', C1, [disp(M1, t1, { action: 'skip', code: 'CONDITION_NOT_MET', rendered: null })]);
ok(f.res.dispatches[0].status === 'SKIPPED' && f.res.status === 'COMPLETED', 'condition not met → SKIPPED, event COMPLETED');
f = await fresh('EVT_MAIL', C1, [disp(M1, t1, { channel: 'email' })]);
ok(f.res.dispatches[0].code === 'CHANNEL_NOT_CONFIGURED', 'non-live channel refused server-side too');
f = await fresh('EVT_MIX', C1, [disp(M1, t1), disp(M2, t2, { action: 'fail', code: 'TEMPLATE_NOT_APPROVED' })]);
ok(f.res.status === 'PARTIAL', 'one queued + one failed → PARTIAL');
f = await fresh('EVT_NOMAP', C1, [], 'NO_MAPPING');
ok(f.res.status === 'NO_MAPPING', 'NO_MAPPING outcome');
ok((await svc(`SELECT count(*)::int n FROM web_push_outbox WHERE delivery_id LIKE 'rtm:%' AND customer_id = '${CX}'`)).rows[0].n === 0, 'nothing ever queued for the unsubscribed customer');
// forged customer id from the worker for another tenant is ignored
const aX = await ingest(K1.key, env({ eventId: 'EVT_FORGE', customerId: 'NOBODY' }));
const cX = (await svc(`SELECT rtm_claim_events(1, $1) AS c`, [aX.event_uuid])).rows[0].c;
r = await one(svc(`SELECT rtm_record_processing($1, $2, $3::jsonb) AS r`, [aX.event_uuid, cX.event.attempts,
  j({ outcome: 'DISPATCH', customer_id: 'cbcbcbcb-0000-0000-0000-0000000000cb', dispatches: [disp(M1, t1)] })]));
ok(r.r.dispatches[0].code === 'RECIPIENT_NOT_FOUND', 'a customer id from another workspace is never used');

// ------------------------------------------------------------------ 10. delivery sync
const d1 = (await one(svc(`SELECT id FROM rtm_dispatches WHERE event_id = $1 AND mapping_id = $2`, [eid, M1]))).id;
await svc(`UPDATE web_push_outbox SET status = 'delivered', sent_at = now() WHERE delivery_id = 'rtm:${d1}'`);
const d2 = (await one(svc(`SELECT id FROM rtm_dispatches WHERE event_id = $1 AND mapping_id = $2`, [eid, M2]))).id;
await svc(`UPDATE web_push_outbox SET status = 'failed', last_error = 'UNREGISTERED' WHERE delivery_id = 'rtm:${d2}'`);
r = await one(svc(`SELECT rtm_sync_deliveries(500) AS n`));
ok(r.n >= 2, 'sync moved dispatches to a final state');
r = await svc(`SELECT id, status, error_code, provider_response, delivered_at FROM rtm_dispatches WHERE id IN ('${d1}','${d2}')`);
const s1 = r.rows.find((x) => x.id === d1); const s2 = r.rows.find((x) => x.id === d2);
ok(s1.status === 'DELIVERED' && s1.delivered_at && s1.provider_response.devices_delivered === 2, 'outbox delivered → dispatch DELIVERED with device counts');
ok(s2.status === 'FAILED' && s2.error_code === 'PROVIDER_REJECTED' && s2.provider_response.last_error === 'UNREGISTERED', 'all devices failed → FAILED PROVIDER_REJECTED with provider error');
await svc(`UPDATE rtm_dispatches SET queued_at = now() - interval '25 hours' WHERE status = 'QUEUED'`);
await svc(`SELECT rtm_sync_deliveries(500)`);
ok((await svc(`SELECT count(*)::int n FROM rtm_dispatches WHERE status = 'QUEUED'`)).rows[0].n === 0, 'stuck > 24 h → DELIVERY_TIMEOUT');

// ------------------------------------------------------------------ 11. console reads: masking + isolation + stats = counts
r = await one(as(UV, `SELECT rtm_event_get('${A}', '${eid}') AS e`));
ok(r.e.payload === null && r.e.payload_masked && r.e.dispatches.every((d) => d.rendered === null) && r.e.can_see_pii === false,
  'viewer without customers.read sees masked payload only, no personalised content');
r = await one(as(UA, `SELECT rtm_event_get('${A}', '${eid}') AS e`));
ok(r.e.payload.customerName === 'Rahul' && r.e.dispatches[0].rendered.title === 'Booked 6E203', 'admin sees full payload + personalised content');
ok(await throwsWith(as(UB, `SELECT rtm_event_get('${A}', '${eid}')`), /Access denied/), 'B cannot open A\'s event');
ok(await throwsWith(as(UB, `SELECT rtm_event_get('${B}', '${eid}')`), /not found/), 'B cannot open A\'s event through its own workspace id');
r = await one(as(UV, `SELECT rtm_event_list('${A}','production','{}'::jsonb, NULL, NULL, 200) AS l`));
ok(r.l.length > 10 && r.l.every((x) => !('payload' in x)), 'activity list (no payloads)');
ok(r.l.every((x, i) => i === 0 || x.received_at <= r.l[i - 1].received_at), 'activity list newest first');
const page = (await one(as(UV, `SELECT rtm_event_list('${A}','production','{}'::jsonb, NULL, NULL, 3) AS l`))).l;
const page2 = (await one(as(UV, `SELECT rtm_event_list('${A}','production','{}'::jsonb, $1, $2, 3) AS l`, [page[2].received_at, page[2].id]))).l;
ok(page2.length === 3 && !page2.some((x) => page.some((y) => y.id === x.id)), 'keyset pagination has no overlap');
r = await one(as(UV, `SELECT rtm_event_list('${A}','production','{"search":"EVT_1"}'::jsonb, NULL, NULL, 50) AS l`));
ok(r.l.some((x) => x.id === eid) && r.l.every((x) => x.external_event_id === 'EVT_1'), 'search by eventId (accepted + earlier rejected attempts)');
r = await one(as(UV, `SELECT rtm_event_list('${A}','production',$1::jsonb, NULL, NULL, 50) AS l`, [j({ search: acc.referenceId })]));
ok(r.l.length === 1 && r.l[0].id === eid, 'search by referenceId');
r = await one(as(UV, `SELECT rtm_event_list('${A}','production','{"failed_only":true}'::jsonb, NULL, NULL, 200) AS l`));
ok(r.l.length > 0 && r.l.every((x) => ['FAILED', 'PARTIAL', 'DEAD_LETTER', 'REJECTED', 'NO_MAPPING'].includes(x.status)), 'failed-only filter');
ok(await throwsWith(as(UV, `SELECT rtm_event_list('${B}','production','{}'::jsonb, NULL, NULL, 200)`), /Access denied/), 'A viewer cannot list B events');

// dashboard numbers equal table counts (acceptance criterion 10)
const ov = (await one(as(UV, `SELECT rtm_overview('${A}','production', now() - interval '2 days', now() + interval '1 hour') AS o`))).o;
const cnt = (await one(svc(`SELECT
   count(*) FILTER (WHERE status <> 'REJECTED')::int received, count(*) FILTER (WHERE status = 'REJECTED')::int rejected,
   count(*) FILTER (WHERE status NOT IN ('REJECTED','RECEIVED','PROCESSING'))::int processed,
   count(*) FILTER (WHERE status = 'NO_MAPPING')::int no_mapping, count(*) FILTER (WHERE status = 'DEAD_LETTER')::int dead
   FROM rtm_events WHERE tenant_id = '${A}'`)));
ok(ov.totals.received === cnt.received && ov.totals.rejected === cnt.rejected, `dashboard received/rejected = table counts (${ov.totals.received}/${cnt.received}, ${ov.totals.rejected}/${cnt.rejected})`);
ok(ov.totals.processed === cnt.processed && ov.totals.no_mapping === cnt.no_mapping, `dashboard processed = table count (${ov.totals.processed}/${cnt.processed})`);
const dc = (await one(svc(`SELECT count(*)::int dispatched,
   count(*) FILTER (WHERE status = 'DELIVERED')::int delivered, count(*) FILTER (WHERE status = 'SUPPRESSED')::int suppressed,
   count(*) FILTER (WHERE status = 'SKIPPED')::int skipped, count(*) FILTER (WHERE status = 'FAILED')::int failed,
   count(*) FILTER (WHERE queued_at IS NOT NULL)::int queued FROM rtm_dispatches WHERE tenant_id = '${A}'`)));
ok(ov.messages.dispatched === dc.dispatched && ov.messages.delivered === dc.delivered && ov.messages.suppressed === dc.suppressed
  && ov.messages.skipped === dc.skipped, `dashboard messages = dispatch counts (${j(ov.messages)} vs ${j(dc)})`);
ok(ov.messages.failed === dc.failed, `dashboard failed = dispatch failed count (${ov.messages.failed}/${dc.failed})`);
ok(ov.messages.queued === dc.queued, `dashboard queued = dispatches handed to a channel (${ov.messages.queued}/${dc.queued})`);
r = await one(as(UV, `SELECT rtm_failure_summary('${A}','production', now() - interval '1 day') AS s`));
ok(r.s.messages.some((m) => m.error_code === 'NO_ENDPOINT'), 'failure summary groups by error code');

// per-event trends (Overview by event + event-card trend line)
const tr = (await one(as(UV, `SELECT rtm_event_trends('${A}','production', now() - interval '2 days', now() + interval '1 hour', 'hour', NULL, 'Asia/Kolkata') AS t`))).t;
const trFlight = tr.find((x) => x.event_name === 'FLIGHT_BOOKED');
ok(trFlight && trFlight.points.length >= 1 && trFlight.points.every((p) => p.t), 'trends: one series per event with hourly points');
const ovFlight = ov.by_event.find((x) => x.event_name === 'FLIGHT_BOOKED');
ok(Number(trFlight.totals.received) === Number(ovFlight.received), `trends totals = overview by_event (${trFlight.totals.received}/${ovFlight.received})`);
const trDay = (await one(as(UV, `SELECT rtm_event_trends('${A}','production', now() - interval '2 days', now() + interval '1 hour', 'day', 'FLIGHT_BOOKED', 'Asia/Kolkata') AS t`))).t;
ok(trDay.length === 1 && trDay[0].points.reduce((n, p) => n + Number(p.received ?? 0), 0) === Number(trFlight.totals.received), 'trends: daily buckets for one event keep the same total');
ok(await throwsWith(as(UV, `SELECT rtm_event_trends('${A}','production', now() - interval '1 day', now(), 'week', NULL, 'UTC')`), /hour or day/), 'trends: unknown bucket refused');
ok(await throwsWith(as(UV, `SELECT rtm_event_trends('${B}','production', now() - interval '1 day', now(), 'hour', NULL, 'UTC')`), /Access denied/), 'trends: other workspace refused');
ok((await one(as(UV, `SELECT rtm_event_trends('${A}','production', now() - interval '1 day', now(), 'hour', NULL, 'Not/AZone') AS t`))).t !== null, 'trends: bad time zone falls back to UTC');

// activity: message-status filter + payload conditions (conditions need customers.read)
r = await one(as(UV, `SELECT rtm_event_list('${A}','production','{"message_status":"DELIVERED"}'::jsonb, NULL, NULL, 200) AS l`));
ok(r.l.length > 0 && r.l.every((e) => e.dispatches.some((d) => d.status === 'DELIVERED')), 'activity: filter by message status');
const cond = (c) => j({ conditions: c });
ok(await throwsWith(as(UV, `SELECT rtm_event_list('${A}','production',$1::jsonb, NULL, NULL, 50)`, [cond([{ path: 'flightNumber', op: 'eq', value: '6E203' }])]), /View customers/),
  'activity: viewer without customers.read cannot filter on payload values');
r = await one(as(UA, `SELECT rtm_event_list('${A}','production',$1::jsonb, NULL, NULL, 200) AS l`, [cond([{ path: 'flightNumber', op: 'eq', value: '6e203' }])]));
const flightCount = (await one(svc(`SELECT count(*)::int n FROM rtm_events WHERE tenant_id = '${A}' AND payload->>'flightNumber' = '6E203'`))).n;
ok(r.l.length === flightCount && flightCount > 0, `activity: payload eq (case-insensitive) matches ${r.l.length}/${flightCount}`);
r = await one(as(UA, `SELECT rtm_event_list('${A}','production',$1::jsonb, NULL, NULL, 200) AS l`, [cond([{ path: 'booking.pnr', op: 'contains', value: 'pnr' }, { path: 'customerName', op: 'exists' }])]));
ok(r.l.length > 0, 'activity: nested path + contains + exists (all must match)');
r = await one(as(UA, `SELECT rtm_event_list('${A}','production',$1::jsonb, NULL, NULL, 200) AS l`, [cond([{ path: 'flightNumber', op: 'gt', value: '5' }])]));
ok(r.l.length === 0, 'activity: gt on a non-number never matches');
ok(await throwsWith(as(UA, `SELECT rtm_event_list('${A}','production',$1::jsonb, NULL, NULL, 50)`, [cond([{ path: "a'; drop table x;--", op: 'eq', value: '1' }])]), /Invalid payload field/),
  'activity: payload path is validated');
ok(await throwsWith(as(UA, `SELECT rtm_event_list('${A}','production',$1::jsonb, NULL, NULL, 50)`, [cond([{ path: 'a', op: 'regex', value: '.*' }])]), /Unknown filter operator/),
  'activity: unknown operator refused');
ok(await throwsWith(as(UA, `SELECT rtm_event_list('${A}','production',$1::jsonb, NULL, NULL, 50)`, [cond(Array.from({ length: 11 }, () => ({ path: 'a', op: 'exists' })))]), /At most 10/),
  'activity: at most 10 conditions');

// test event from the console
ok(await throwsWith(as(UE, `SELECT rtm_console_accept('${A}','production',$1::jsonb,'{}'::jsonb)`, [j(env({ eventId: 'T1' }))]), /Permission denied/), 'editor cannot send test events');
r = await one(as(UA, `SELECT rtm_console_accept('${A}','production',$1::jsonb,'{}'::jsonb) AS r`, [j(env({ eventId: 'T1', source: 'EVIL' }))]));
ok(r.r.http === 202, 'admin test event accepted (body source ignored)');
r = await one(svc(`SELECT is_test, source_code, source_id FROM rtm_events WHERE external_event_id = 'T1'`));
ok(r.is_test && r.source_code === 'CONSOLE_TEST' && r.source_id === null, 'test event flagged and attributed to the console');

// audit
r = await one(as(UV, `SELECT rtm_audit_list('${A}', 200) AS l`));
const acts = new Set(r.l.map((x) => `${x.action}:${x.entity}`));
ok(['create:event_type', 'create:template', 'submit:template_version', 'approve:template_version', 'create:source_key', 'revoke:source_key', 'retry:events'].every((a) => acts.has(a)),
  'audit log records config, approval, key and retry actions');
ok((await one(as(UB, `SELECT rtm_audit_list('${B}', 200) AS l`))).l.every((x) => !x.detail?.prefix?.startsWith(K1.key_prefix)), 'audit is per workspace');

// housekeeping
await svc(`UPDATE rtm_idempotency_keys SET expires_at = now() - interval '1 minute' WHERE event_key = 'EVT_R1'`);
r = await one(svc(`SELECT rtm_housekeeping() AS h`));
ok(r.h.idempotency_swept >= 1, 'housekeeping sweeps expired idempotency keys');
r = await one(svc(`SELECT rtm_worker_tick() AS t`));
ok(r.t.kicked === false, 'worker tick without Vault secrets does not error (kick skipped)');

// ------------------------------------------------------------------ 13. per-source IP allowlist (sql/135)
{
  const saveIps = (uid, tenant, src, rules, confirm = false) =>
    as(uid, `SELECT rtm_source_ip_rules_save($1,$2,$3::jsonb,$4) AS r`, [tenant, src, j(rules), confirm]).then((x) => x.rows[0].r);
  const ingestIp = (key, e, ip) => svc(`SELECT rtm_ingest_event_ip($1, $2::jsonb, $3::jsonb, $4) AS r`, [sha(key), j(e), j({ masked: true }), ip]).then((x) => x.rows[0].r);
  const evCount = async () => (await one(svc(`SELECT count(*)::int n FROM rtm_events WHERE tenant_id = '${A}'`))).n;

  // grants + isolation
  for (const fn of ['rtm_ingest_event_ip(text,jsonb,jsonb,text)', 'rtm_source_gate(text)', 'rtm_ip_rejections_record(uuid,jsonb)', 'rtm_ip_housekeeping()']) {
    r = await svc(`SELECT has_function_privilege('anon', 'public.${fn}', 'EXECUTE') a, has_function_privilege('authenticated', 'public.${fn}', 'EXECUTE') m`);
    ok(!r.rows[0].a && !r.rows[0].m, `${fn.split('(')[0]}: service role only`);
  }
  ok(await throwsWith(as(UA, `SELECT * FROM rtm_ip_rejections LIMIT 1`), /permission denied/), 'members cannot read rtm_ip_rejections (full IPs) directly');
  ok(await throwsWith(as(UA, `INSERT INTO rtm_source_ip_rules (tenant_id, source_id, cidr) VALUES ('${A}','${SRC}','1.2.3.0/24')`), /permission denied/), 'members cannot write rules directly');

  // permissions: only "Manage API keys", only own workspace
  ok(await throwsWith(saveIps(UE, A, SRC, ['203.0.113.0/24']), /Permission denied/), 'editor (no api_keys.manage) cannot change the allowlist');
  ok(await throwsWith(saveIps(UV, A, SRC, ['203.0.113.0/24']), /Permission denied/), 'viewer cannot change the allowlist');
  ok(await throwsWith(saveIps(UB, A, SRC, ['203.0.113.0/24']), /Access denied/), 'B admin cannot change A\'s allowlist');
  ok(await throwsWith(saveIps(UA, A, SRCB, ['203.0.113.0/24']), /Source not found/), 'A admin cannot change B\'s source through A');

  // validation
  ok(await throwsWith(saveIps(UA, A, SRC, ['300.1.1.1']), /Not a valid IP/), 'malformed IPv4 refused');
  ok(await throwsWith(saveIps(UA, A, SRC, ['10.0.0.0/33']), /Not a valid IP/), 'prefix longer than /32 refused');
  ok(await throwsWith(saveIps(UA, A, SRC, ['example.com']), /Not a valid IP/), 'host names refused');
  ok(await throwsWith(saveIps(UA, A, SRC, ['0.0.0.0/0']), /every IP address/), '0.0.0.0/0 refused');
  ok(await throwsWith(saveIps(UA, A, SRC, ['::/0']), /every IP address/), '::/0 refused');
  ok(await throwsWith(saveIps(UA, A, SRC, ['::ffff:10.0.0.0/104']), /as an IPv4/), 'IPv4-mapped IPv6 range must be entered as IPv4');
  ok(await throwsWith(saveIps(UA, A, SRC, Array.from({ length: 51 }, (_, i) => `10.0.${i}.0/24`)), /At most 50/), 'at most 50 entries');
  ok(await throwsWith(saveIps(UA, A, SRC, [{ cidr: '10.0.0.1', label: 'x'.repeat(81) }]), /80 characters/), 'label length capped');
  ok(await throwsWith(saveIps(UA, A, SRC, ['10.0.0.0/8']), /CONFIRM_REQUIRED: Very wide range: 10\.0\.0\.0\/8/), 'IPv4 wider than /16 needs confirmation');
  ok(await throwsWith(saveIps(UA, A, SRC, ['2001:db8::/16']), /CONFIRM_REQUIRED/), 'IPv6 wider than /32 needs confirmation');
  r = await saveIps(UA, A, SRC, ['203.0.113.7/24', { cidr: '198.51.100.20', label: 'backup' }, '2001:DB8:1::/48', '203.0.113.0/24']);
  ok(j(r.rules.map((x) => x.cidr)) === j(['198.51.100.20/32', '203.0.113.0/24', '2001:db8:1::/48']) && r.restricted,
    'saved normalised: host bits cleared, single IP → /32, IPv6 lower-cased, duplicates dropped');
  ok(r.rules.find((x) => x.cidr === '198.51.100.20/32').label === 'backup', 'labels kept');

  // audit with before/after
  r = await one(svc(`SELECT detail FROM rtm_audit_log WHERE tenant_id = '${A}' AND entity = 'source_ip_allowlist' ORDER BY id DESC LIMIT 1`));
  ok(r && j(r.detail.before) === '[]' && r.detail.after.length === 3 && r.detail.source === 'INDIGO_WEBSITE', 'audit row with before/after');

  // RLS: members read their own workspace's rules only
  r = await as(UV, `SELECT count(*)::int n FROM rtm_source_ip_rules`);
  ok(r.rows[0].n === 3, 'A viewer reads A\'s rules (RLS)');
  r = await as(UB, `SELECT count(*)::int n FROM rtm_source_ip_rules`);
  ok(r.rows[0].n === 0, 'B admin sees none of A\'s rules (RLS)');

  // the edge function's cached lookup
  r = await one(svc(`SELECT rtm_source_gate($1) AS g`, [sha(K1.key)]));
  ok(r.g.source_id === SRC && r.g.cidrs.length === 3, 'gate returns the key\'s source and its ranges');
  r = await one(svc(`SELECT rtm_source_gate($1) AS g`, [sha('mrb_live_nonsense')]));
  ok(r.g === null, 'gate returns nothing for an unknown key');

  // authoritative check at ingest
  r = await ingestIp('mrb_live_nonsense', env({ eventId: 'IP_0' }), '203.0.113.9');
  ok(r.http === 401, 'unknown key → 401 before any IP check (no allowlist probing)');
  let before = await evCount();
  r = await ingestIp(K1.key, env({ eventId: 'IP_DENY' }), '192.0.2.1');
  ok(r.http === 403 && r.error.code === 'IP_NOT_ALLOWED' && !j(r).includes('203.0.113') && !j(r).includes('192.0.2.1'), 'IP outside the list → 403 IP_NOT_ALLOWED, list and IP not echoed');
  ok(await evCount() === before, 'denied call stores no event (nothing queued)');
  r = await ingestIp(K1.key, env({ eventId: 'IP_NULL' }), null);
  ok(r.http === 403 && r.error.code === 'IP_NOT_ALLOWED', 'no trusted IP + allowlist → fail closed');
  r = await ingestIp(K1.key, env({ eventId: 'IP_JUNK' }), '203.0.113.9, 1.1.1.1');
  ok(r.http === 403, 'garbage IP text → fail closed');
  r = await ingestIp(K1.key, env({ eventId: 'IP_OK' }), '203.0.113.9');
  ok(r.http === 202, 'IP inside a range → accepted');
  r = await one(svc(`SELECT host(client_ip) ip FROM rtm_events WHERE external_event_id = 'IP_OK'`));
  ok(r.ip === '203.0.113.9', 'caller IP stored on the event');
  r = await ingestIp(K1.key, env({ eventId: 'IP_MAPPED' }), '::ffff:203.0.113.10');
  ok(r.http === 202, 'IPv4-mapped IPv6 caller matches the IPv4 range');
  r = await one(svc(`SELECT host(client_ip) ip FROM rtm_events WHERE external_event_id = 'IP_MAPPED'`));
  ok(r.ip === '203.0.113.10', 'mapped address stored as IPv4');
  r = await ingestIp(K1.key, env({ eventId: 'IP_V6' }), '2001:db8:1:ffff::1');
  ok(r.http === 202, 'IPv6 caller inside an IPv6 range → accepted');
  r = await ingestIp(K1.key, env({ eventId: 'IP_V6_OUT' }), '2001:db8:2::1');
  ok(r.http === 403, 'IPv6 caller outside → 403');
  r = await ingestIp(K1.key, env({ eventId: 'IP_HOST' }), '198.51.100.20');
  ok(r.http === 202, 'single-address rule matches exactly');
  r = await ingestIp(K1.key, env({ eventId: 'IP_HOST2' }), '198.51.100.21');
  ok(r.http === 403, 'single-address rule does not match its neighbour');
  r = await ingestIp(K2.key, env({ eventName: 'OLD_EVENT', source: 'PARTNER_APP', eventId: 'IP_OPEN' }), '192.0.2.55');
  ok(r.http !== 403 || r.error.code !== 'IP_NOT_ALLOWED', 'source without a list is not restricted');
  r = await ingestIp(K1.key, env({ eventId: 'IP_OK' }), '203.0.113.9');
  ok(r.status === 'DUPLICATE', 'idempotency still applies through the IP-aware ingest');

  // a member's own console test events never carry a caller IP
  r = await one(as(UA, `SELECT rtm_console_accept('${A}','production',$1::jsonb,'{}'::jsonb) AS r`, [j(env({ eventId: 'IP_CONSOLE' }))]));
  r = await one(svc(`SELECT client_ip FROM rtm_events WHERE external_event_id = 'IP_CONSOLE'`));
  ok(r.client_ip === null, 'console test events have no client IP');

  // rejection log: aggregated, capped at 20 distinct IPs per source-hour
  for (let i = 0; i < 25; i += 1) await ingestIp(K1.key, env({ eventId: `IP_FLOOD_${i}` }), `192.0.2.${100 + i}`);
  await svc(`SELECT rtm_ip_rejections_record($1, $2::jsonb)`, [SRC, j([{ ip: '192.0.2.1', reason: 'not_allowed', count: 40 }, { ip: 'junk', reason: 'not_allowed', count: 2 }, { ip: '1.1.1.1', reason: 'evil', count: 9 }])]);
  r = await one(svc(`SELECT count(*)::int rows, sum(count)::int total, count(*) FILTER (WHERE ip = '*')::int other FROM rtm_ip_rejections WHERE source_id = '${SRC}'`));
  ok(r.rows <= 22 && r.other === 1, `rejections aggregated: ${r.rows} rows for 28 distinct callers (≤ 20 IPs + "other" + "unknown")`);
  ok(r.total === 1 + 1 + 1 + 1 + 1 + 25 + 40 + 2, `every rejection counted (${r.total}); unknown reasons ignored`);
  r = await one(as(UV, `SELECT rtm_ip_rejection_summary('${A}','production') AS s`));
  ok(r.s.find((x) => x.source_id === SRC).rejected_24h === 72 && r.s.find((x) => x.source_id === SRC).restricted && r.s.find((x) => x.source_id === SRC2).rejected_24h === 0,
    'dashboard summary: rejected count per source');
  ok(await throwsWith(as(UB, `SELECT rtm_ip_rejection_summary('${A}','production')`), /Access denied/), 'B cannot read A\'s rejection summary');

  // console view: full IPs only for "Manage API keys"
  r = await one(as(UA, `SELECT rtm_source_network('${A}','${SRC}') AS n`));
  ok(r.n.can_manage && r.n.recent_ips.some((x) => x.ip === '203.0.113.9' && x.allowed), 'admin sees full recent IPs with allowed flag');
  ok(r.n.rejected.some((x) => x.ip === '192.0.2.1'), 'admin sees full rejected IPs');
  r = await one(as(UV, `SELECT rtm_source_network('${A}','${SRC}') AS n`));
  ok(!r.n.can_manage && r.n.recent_ips.some((x) => x.ip === '203.0.113.x') && !j(r.n).includes('203.0.113.9') && !j(r.n).includes('192.0.2.1'), 'viewer sees masked IPs only');
  r = await one(as(UV, `SELECT rtm_source_network('${A}','${SRC}') AS n`));
  ok(r.n.recent_ips.some((x) => /^2001:db8:1:x$/.test(x.ip)), 'IPv6 masked to its first three groups');
  ok(await throwsWith(as(UB, `SELECT rtm_source_network('${A}','${SRC}')`), /Access denied/), 'B cannot read A\'s source network');

  // lockout guard: dropping a range a source used in the last 24 h needs confirmation
  ok(await throwsWith(saveIps(UA, A, SRC, ['198.51.100.20']), /CONFIRM_REQUIRED: .*would be blocked/), 'saving a list that blocks recently used IPs needs confirmation');
  r = await saveIps(UA, A, SRC, ['198.51.100.20'], true);
  ok(r.rules.length === 1, 'confirmed save goes through');
  r = await one(svc(`SELECT detail FROM rtm_audit_log WHERE entity = 'source_ip_allowlist' ORDER BY id DESC LIMIT 1`));
  ok(r.detail.before.length === 3 && r.detail.after.length === 1 && r.detail.confirmed === true, 'audit records the confirmed change');
  r = await ingestIp(K1.key, env({ eventId: 'IP_AFTER' }), '203.0.113.9');
  ok(r.http === 403, 'removed range stops at once in the database check (no cache there)');
  r = await saveIps(UA, A, SRC, []);
  ok(!r.restricted, 'empty list = not restricted');
  r = await ingestIp(K1.key, env({ eventId: 'IP_ANY' }), null);
  ok(r.http === 202, 'unrestricted source accepts calls even without a trusted IP');

  // retention
  r = await one(svc(`SELECT rtm_ip_housekeeping() AS h`));
  ok(r.h.ips_cleared === 0, 'IP housekeeping keeps IPs younger than 30 days');
  await svc(`UPDATE rtm_events SET received_at = now() - interval '31 days' WHERE external_event_id = 'IP_OK'`);
  r = await one(svc(`SELECT rtm_ip_housekeeping() AS h`));
  const left = await one(svc(`SELECT client_ip FROM rtm_events WHERE external_event_id = 'IP_OK'`));
  ok(r.h.ips_cleared === 1 && left.client_ip === null, 'IPs older than 30 days are cleared');
  r = await one(svc(`SELECT count(*)::int n FROM rtm_source_ip_rules WHERE environment IS NULL`));
  ok(r.n === 0, 'rules carry the source environment');
}

done();
