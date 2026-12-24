// Forms and leads in the database (sql/210-212): saving, limits, known people, consent, retries, journeys, privacy, isolation,
// 100,000 responses, rollback. Run: node supabase/tests/sql/211_forms_leads.test.mjs
import { readFileSync } from 'node:fs';
import { setup, reporter, sqlFile, A, B, UA, UV, UB } from './_loyalty_harness.mjs';
const T = await setup({ upTo: 209, twice: false }); const { db, q, one, as } = T; const { ok, refused, done } = reporter();
const has = (n, u = UA) => as(u, `SELECT * FROM ${n}`);
for (const n of [210, 211, 212]) { await db.exec(sqlFile(n)); await db.exec(sqlFile(n)); }
ok(true, '210-212 run twice');
await db.exec("INSERT INTO role_permissions (role_id, permission_id) SELECT 'aaaaaaaa-0000-0000-0000-0000000000a1', id FROM permissions ON CONFLICT DO NOTHING; INSERT INTO role_permissions (role_id, permission_id) SELECT 'bbbbbbbb-0000-0000-0000-0000000000b1', id FROM permissions ON CONFLICT DO NOTHING;");
await db.exec("GRANT USAGE ON SCHEMA storage TO authenticated; GRANT ALL ON storage.objects TO authenticated");

let k = 0; const token = () => `tok-${k += 1}`;
const form = async (settings = {}, over = {}) => one('INSERT INTO forms (tenant_id, environment, name, slug, fields, settings, status) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
  [over.tenant ?? A, over.env ?? 'production', over.name ?? 'Contact', `f-${k += 1}`, '[{"name":"email","label":"Email","field_type":"email"}]', JSON.stringify(settings), over.status ?? 'published']);
const save = (form_id, p = {}) => one('SELECT form_save($1)', [JSON.stringify({ form_id, token_key: token(), data: { email: p.customer?.email ?? 'x@y.test' }, lead: { enabled: true, name: p.customer?.first_name, email: p.customer?.email, phone: p.customer?.mobile }, ...p })]);
const cust = (email) => q('SELECT * FROM customers WHERE email = $1 AND tenant_id = $2', [email, A]).then((r) => r[0]);
const leadOf = (email) => q("SELECT * FROM leads WHERE email = $1 ORDER BY created_at DESC", [email]).then((r) => r[0]);

// ---- a new person
const F = await form();
let r = await save(F, { customer: { email: 'Asha@Example.test', first_name: 'Asha', dob: 'not a date', loyalty_tier_name: 'Gold', status: 'inactive', tenant_id: B } });
let c = await cust('asha@example.test');
ok(r.ok && c && c.first_name === 'Asha' && c.dob === null && c.loyalty_tier_name === null && c.status === 'active' && c.tenant_id === A, 'new person saved; a wrong date is left out; protected columns are ignored', r);
let s = (await q('SELECT * FROM form_submissions WHERE id = $1', [r.submission_id]))[0];
ok(s.customer_id === c.id && Object.keys(s.steps.failed).length === 0 && s.steps.done.length === 6, 'all steps done', s.steps);
let l = await leadOf('asha@example.test');
ok(l?.customer_id === c.id && l.stage === 'new' && l.score === 20, 'lead made, linked, scored', l);
ok(await one("SELECT count(*)::int FROM events WHERE event_type = 'form_submitted' AND customer_id = $1", [c.id]) === 1, 'event on the customer');
ok(await one("SELECT count(*)::int FROM notifications WHERE title = 'New form response'") === 1, 'one notice');

// ---- a known person
r = await save(F, { customer: { email: 'asha@example.test', first_name: 'Attacker', city: 'Pune', mobile: '+919999999999' } });
c = await cust('asha@example.test'); l = await leadOf('asha@example.test');
ok(c.first_name === 'Asha' && c.mobile === null, 'a known person is not overwritten and gets no new contact detail from a visitor', c);
ok(c.city === 'Pune', 'an empty detail is filled');
ok(l.suggestions.first_name === 'Attacker' && l.suggestions.mobile === '+919999999999' && l.responses === 2, 'differences wait on the same lead', l);
ok(await one("SELECT count(*)::int FROM notifications WHERE title = 'New form response'") === 1, 'no second notice within ten minutes');
await as(UA, "SELECT lead_apply_detail($1, 'mobile', true)", [l.id]);
ok((await cust('asha@example.test')).mobile === '+919999999999', 'a person can accept a difference');

// ---- one token, one response
const t = token(); const [r1, r2] = [await save(F, { token_key: t }), await save(F, { token_key: t })];
ok(r1.submission_id === r2.submission_id && r2.again, 'double click: the same response');
// ---- limits
const F2 = await form({ max_submissions: 2 });
await save(F2); await save(F2); r = await save(F2);
ok(!r.ok && r.reason === 'full', 'maximum number of responses');
ok((await one('SELECT form_find($1)', [JSON.stringify({ form_id: F2 })])).full === true, 'the link knows the form is full');
const F3 = await form();
await save(F3, { person_key: 'p1', one_per_person: true }); r = await save(F3, { person_key: 'p1', one_per_person: true });
ok(r.reason === 'already_answered', 'one response per person');
await save(F3, { fingerprint: 'fp', duplicate_minutes: 5 }); r = await save(F3, { fingerprint: 'fp', duplicate_minutes: 5 });
ok(r.reason === 'duplicate', 'same answers again');
ok((await save(await form({}, { status: 'draft' }))).reason === 'not_published', 'a draft takes nothing');
const lim = []; for (let i = 0; i < 4; i += 1) lim.push((await one("SELECT form_attempt($1, 'ip-a', 3, 100, 1000, 100)", [F3])).limited);
ok(lim.join() === ',,,minute', 'limit per visitor per minute', lim);
ok((await one("SELECT form_attempt($1, 'ip-b', 3, 100, 1000, 3)", [F3])).limited === 'form' && (await one("SELECT form_attempt($1, 'unknown', 1, 1, 1, 0)", [F3])).limited === null, 'limit per form; no shared counter for unknown addresses');
const F4 = await form(); let flood = []; for (let i = 0; i < 30; i += 1) flood.push(await one("SELECT form_attempt($1, 'junk', 5, 100, 1000, 6)", [F4]));
ok(await one('SELECT count(*)::int FROM form_submission_attempts WHERE form_id = $1', [F4]) === 6 && (await one("SELECT form_attempt($1, 'real', 5, 100, 1000, 6)", [F4])).limited === null, 'a flood from one visitor adds few lines and does not close the form for others');
await refused(q('UPDATE forms SET tenant_id = $2 WHERE id = $1', [F4, B]), 'a form cannot move to another workspace', /cannot be moved/);
const nonce = (h) => one("SELECT form_nonce_use('n1', $1, now(), $2)", [F, h]);
ok(await nonce('a') === true && await nonce('b') === false && await nonce('a') === true, 'a check belongs to one opened form');

// ---- unclear person
await q("INSERT INTO customers (tenant_id, environment, mobile) VALUES ($1,'production','+918888888888'), ($1,'production','918888888888')", [A]);
r = await save(F, { customer: { mobile: '+918888888888' } });
ok(r.ok && await one('SELECT customer_id FROM form_submissions WHERE id = $1', [r.submission_id]) === null && await one("SELECT count(*)::int FROM leads WHERE phone = '+918888888888'") === 1, 'two customers with this number: not guessed, lead kept');

// ---- consent
const yes = (channels, over = {}) => [{ field: 'news', purpose: 'marketing', channels, text: 'Send me offers', version: 3, given: true, ...over }];
r = await save(F, { customer: { email: 'new@c.test', mobile: '+919811111111' }, consents: yes(['email', 'whatsapp']) }); c = await cust('new@c.test');
let led = await q('SELECT * FROM consent_ledger WHERE customer_id = $1 ORDER BY channel', [c.id]);
await save(F, { customer: { email: 'new@c.test', mobile: '+919822222222' }, consents: yes(['sms']) });
{ const x = (await q("SELECT * FROM consent_ledger WHERE customer_id = $1 AND channel = 'sms'", [c.id]))[0], y = await leadOf('new@c.test');
  ok(!(await cust('new@c.test')).consent_sms && x.metadata.applied === false && x.metadata.why_not === 'other_address' && x.contact_masked !== null, 'somebody else\'s email with another number: the known number is not switched on', x);
  ok(JSON.stringify((await q("SELECT detail FROM lead_activities WHERE lead_id = $1 AND detail ? 'held'", [y.id]))[0]?.detail.held) === '["sms"]', 'the lead says so'); }
ok(c.consent_email && c.consent_whatsapp && !c.consent_sms && led.length === 2 && led[0].consent_version === 3 && led[0].metadata.text === 'Send me offers' && led[0].source_id === r.submission_id && led[0].contact_masked === 'n***@c.test', 'consent per channel with text and version', led);
await save(F, { customer: { email: 'no@c.test' }, consents: yes(['email'], { given: false }) });
ok((await cust('no@c.test')).consent_email === false && await one("SELECT count(*)::int FROM consent_ledger WHERE metadata->>'field'='news' AND customer_id = $1", [(await cust('no@c.test')).id]) === 0, 'no tick, no consent');
await q("INSERT INTO suppressions (tenant_id, environment, channel, address_type, address_norm, reason, legal) VALUES ($1,'production','email','email','stop@c.test','unsubscribe',true)", [A]);
await q("INSERT INTO customers (tenant_id, environment, email) VALUES ($1,'production','stop@c.test')", [A]);
await save(F, { customer: { email: 'stop@c.test' }, consents: yes(['email']) }); c = await cust('stop@c.test');
ok(c.consent_email === false && await one("SELECT metadata->>'applied' FROM consent_ledger WHERE customer_id = $1", [c.id]) === 'false', 'unsubscribed stays unsubscribed; the tick is only recorded');
ok((await as(UA, 'SELECT lead_detail($1) AS d', [(await leadOf('stop@c.test')).id]))[0].d.activities.some((a) => a.detail.held?.[0] === 'email'), 'the lead says so');
await save(F, { customer: { email: 'stop@c.test' }, consents: yes(['email']) });
ok((await cust('stop@c.test')).consent_email === false, 'also the second time');
const svc = await one("INSERT INTO information_services (tenant_id, environment, name, slug, channel, status) VALUES ($1,'production','News','news','email','active') RETURNING id", [A]).catch((e) => { ok(false, 'service', e.message); });
await save(F, { customer: { email: 'svc@c.test' }, consents: yes(['email'], { service_id: svc }) });
ok(await one('SELECT status FROM service_subscriptions WHERE service_id = $1 AND customer_id = $2', [svc, (await cust('svc@c.test')).id]) === 'active', 'subscribed to the chosen service');

// ---- journeys and pipelines
await q("INSERT INTO journeys (id, tenant_id, environment, name, status) VALUES ('99999999-0000-0000-0000-000000000001',$1,'production','J','active')", [A]).catch(() => {});
const listen = async (ev) => { const cols = (await q("SELECT column_name FROM information_schema.columns WHERE table_name = 'journey_listeners'")).map((x) => x.column_name); await db.exec('ALTER TABLE journey_listeners DISABLE TRIGGER ALL'); await q(`INSERT INTO journey_listeners (tenant_id, environment, event_type, journey_id${cols.includes('version_id') ? ', version_id' : ''}) VALUES ($1,'production',$2,'99999999-0000-0000-0000-000000000001'${cols.includes('version_id') ? ', gen_random_uuid()' : ''})`, [A, ev]); };
let listening = true; try { await listen(`marbee.form:${F}`); } catch (e) { listening = false; console.log('listener:', e.message); }
r = await save(F, { customer: { email: 'j@c.test' }, data: { email: 'j@c.test', pan: 'mbe1.secret' } });
let inbox = (await q('SELECT * FROM journey_event_inbox WHERE event_id = $1', [r.submission_id]))[0];
ok(listening && inbox?.customer_id === (await cust('j@c.test')).id && !('pan' in inbox.properties), 'journey start with the person, without coded answers', inbox);

// ---- a step fails, the response is kept, and it is tried again
await db.exec("CREATE FUNCTION public.boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'boom'; END $$; CREATE TRIGGER boom BEFORE INSERT ON customers FOR EACH ROW EXECUTE FUNCTION boom();");
r = await save(F, { customer: { email: 'late@c.test', first_name: 'Late', city: 'Secret' }, coded_keys: ['city'], consents: yes(['email']) });
s = (await q('SELECT * FROM form_submissions WHERE id = $1', [r.submission_id]))[0];
ok(r.ok && s.customer_id === null && s.steps.failed.customer === 'boom', 'customer step fails: response kept and noted', s.steps);
ok((await leadOf('late@c.test'))?.customer_id === null, 'the lead is there already');
ok(!JSON.stringify(await one('SELECT payload FROM form_save_retries WHERE submission_id = $1', [r.submission_id])).includes('Secret'), 'coded answers are not kept in the retry list');
await db.exec("DROP TRIGGER boom ON customers; UPDATE form_save_retries SET next_at = now() WHERE TRUE");
ok(await one('SELECT form_retry_failed()') === 1, 'tried again');
s = (await q('SELECT * FROM form_submissions WHERE id = $1', [r.submission_id]))[0]; c = await cust('late@c.test');
ok(c && s.customer_id === c.id && Object.keys(s.steps.failed).length === 0 && c.consent_email, 'customer, consent and event caught up', s.steps);
ok((await leadOf('late@c.test')).customer_id === c.id && await one('SELECT count(*)::int FROM leads WHERE email = $1', ['late@c.test']) === 1, 'the lead is linked, not doubled');
ok(!listening || await one('SELECT count(*)::int FROM journey_event_inbox WHERE event_id = $1', [r.submission_id]) === 1, 'the journey starts once, late');
ok(await one('SELECT count(*)::int FROM events WHERE customer_id = $1', [c.id]) === 1 && await one('SELECT count(*)::int FROM form_save_retries') === 0, 'event once, list empty');
for (const st of ['events', 'notifications', 'leads']) {
  await db.exec(`DELETE FROM notifications WHERE TRUE; CREATE TRIGGER boom BEFORE INSERT ON ${st} FOR EACH ROW EXECUTE FUNCTION boom();`);
  r = await save(F, { customer: { email: `${st}@c.test` } }); await db.exec(`DROP TRIGGER boom ON ${st}`);
  s = (await q('SELECT * FROM form_submissions WHERE id = $1', [r.submission_id]))[0];
  ok(r.ok && s.customer_id && Object.keys(s.steps.failed).length === 1 && s.steps.done.length === 5, `${st} fails alone`, s.steps);
}
await db.exec('UPDATE form_save_retries SET next_at = now() WHERE TRUE'); await one('SELECT form_retry_failed()');
ok(await one('SELECT count(*)::int FROM form_save_retries') === 0 && await leadOf('leads@c.test'), 'all caught up');

// ---- own table
await db.exec(`CREATE TABLE cs_test_visits (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid, environment text, guests int, note text)`);
await q("INSERT INTO schema_definitions (tenant_id, environment, name, slug, table_name, status) VALUES ($1,'production','Visits','visits','cs_test_visits','published'), ($1,'production','Evil','evil','customers','published')", [A]);
await save(F, { own_table: { slug: 'visits', record: { guests: '4', note: 'hi', tenant_id: B, nope: 1 } } });
ok(JSON.stringify(await q('SELECT tenant_id, guests, note FROM cs_test_visits')) === JSON.stringify([{ tenant_id: A, guests: 4, note: 'hi' }]), 'own table row, in the right workspace');
r = await save(F, { customer: { email: 'own@c.test' }, own_table: { slug: 'visits', record: { note: 'mine' } } });
await q("INSERT INTO customers (tenant_id, environment, email, first_name) VALUES ($1,'production','dif@c.test','Old')", [A]);
const dif = await save(F, { customer: { email: 'dif@c.test', first_name: 'New' } });
{ const e = (await as(UA, "SELECT form_person_export($1,'production','{\"email\":\"own@c.test\"}') AS r", [A]))[0].r; ok(e.own_tables.length === 1 && e.own_tables[0].row.note === 'mine', 'export has the row in the own table', e);
  const x = (await as(UA, "SELECT form_person_erase($1,'production','{\"email\":\"own@c.test\"}') AS r", [A]))[0].r; ok(x.own_rows === 1 && await one("SELECT count(*)::int FROM cs_test_visits WHERE note = 'mine'") === 0 && await one('SELECT count(*)::int FROM cs_test_visits') === 1, 'erase removes that row and only that row', x);
  const before = await leadOf('dif@c.test'); await as(UA, 'SELECT form_responses_delete($1, ARRAY[$2]::uuid[])', [F, dif.submission_id]);
  const after = await leadOf('dif@c.test'); ok(before.suggestions.first_name === 'New' && !after.suggestions.first_name && !JSON.stringify(await q('SELECT detail FROM lead_activities WHERE lead_id = $1', [after.id])).includes('"New"'), 'a deleted response leaves no answers on the lead', after.suggestions); }
r = await save(F, { own_table: { slug: 'evil', record: { email: 'evil@x.test' } } });
ok(r.ok && r.failed[0] === 'own_table' && !(await cust('evil@x.test')), 'a form cannot write to built-in tables');
await db.exec('DELETE FROM form_save_retries WHERE TRUE');

// ---- files
const file = async (f = F) => { const id = await one('SELECT gen_random_uuid()'); await one('SELECT form_file_add($1)', [JSON.stringify({ id, form_id: f, field_name: 'cv', file_name: 'cv.pdf', mime: 'application/pdf', size_bytes: 10, path: `${A}/${f}/${id}.pdf` })]); return id; };
const f1 = await file(); r = await save(F, { files: [f1], customer: { email: 'file@c.test' } });
ok(r.ok && await one('SELECT submission_id FROM form_files WHERE id = $1', [f1]) === r.submission_id, 'file belongs to the response');
ok((await save(F, { files: [f1] })).reason === 'files' && (await save(F3, { files: [await file()] })).reason === 'files', "somebody else's file, or a file of another form, is refused");
await q("INSERT INTO storage.objects (bucket_id, name) VALUES ('form-files', $1)", [`${A}/${F}/${f1}.pdf`]);
ok((await has('storage.objects')).length === 1 && (await has('storage.objects', UB)).length === 0 && (await has('storage.objects', UV)).length === 0, 'file: readable with permission, not by another workspace, not without permission');

const many = []; for (let i = 0; i < 41; i += 1) many.push(await one('SELECT form_file_add($1)', [JSON.stringify({ id: await one('SELECT gen_random_uuid()'), form_id: F, field_name: 'cv', file_name: 'a.pdf', mime: 'application/pdf', size_bytes: 1, path: `x/${i}`, token_key: 'one', ip: 'n1' })]));
ok(many.filter(Boolean).length === 40 && many[40] === null, 'unsent files per opened form are limited');
{ const D = await form(); await save(D, { customer: { email: 'gone@c.test' } });
  await refused(as(UB, 'SELECT form_delete($1)', [D]), 'another workspace cannot delete a form', /permission/); await refused(as(UV, 'SELECT form_delete($1)', [D]), 'without permission no deletion', /permission/);
  await refused(as(UA, 'DELETE FROM forms WHERE id = $1', [D]), 'no direct deletion of forms', /denied/);
  ok((await as(UA, 'SELECT form_delete($1) AS n', [D]))[0].n === 1 && await one('SELECT count(*)::int FROM forms WHERE id = $1', [D]) === 0, 'a form is deleted with its responses'); }

// ---- app functions and isolation
const page = async (u, f, ...a) => (await as(u, 'SELECT form_responses($1,$2,NULL,NULL,$3,$4) AS r', [f, ...a]))[0].r;
let p = await page(UA, F, 'file@c', 50, 0);
ok(p.total === 1 && p.rows[0].files[0].name === 'cv.pdf', 'search in responses', p);
ok((await page(UA, F, '%', 50, 0)).total === 0, 'a % in the search is only a %');
await refused(page(UB, F, null, 50, 0), 'another workspace cannot read responses', /permission/);
await refused(page(UV, F, null, 50, 0), 'without permission no responses', /permission/);
const lead = (await leadOf('asha@example.test')).id;
await refused(as(UB, `SELECT leads_update(ARRAY[$1]::uuid[], '{"stage":"won"}')`, [lead]), 'another workspace cannot change a lead', /permission/);
await refused(as(UV, 'SELECT lead_note($1, $2)', [lead, 'x']), 'without permission no note', /permission/);
await refused(as(UB, 'SELECT leads_delete(ARRAY[$1]::uuid[])', [lead]), 'another workspace cannot delete a lead', /permission/);
await refused(as(UB, "SELECT leads_page($1,'production')", [A]), 'another workspace cannot list leads', /permission/);
await refused(as(UB, "SELECT form_person_erase($1,'production','{\"email\":\"asha@example.test\"}')", [A]), 'another workspace cannot erase', /permission/);
await refused(as(UB, 'SELECT * FROM forms_stats($1, $2)', [A, 'production']), 'another workspace cannot count', /denied/);
ok((await as(UB, 'SELECT lead_detail($1) AS d', [lead]))[0].d === null, 'another workspace gets no lead detail');
for (const tb of ['leads', 'lead_activities', 'form_files', 'form_submissions']) ok((await has(tb, UB)).length === 0 && (await has(tb, UV)).length === 0 && (await has(tb)).length > 0, `${tb}: only the own workspace, only with permission`);
await refused(as(UA, "UPDATE leads SET stage = 'won' WHERE TRUE"), 'leads change only through functions', /denied/);
await refused(as(UA, 'INSERT INTO form_submissions (form_id, tenant_id, data) VALUES ($1,$2,$3)', [F, A, '{}']), 'nobody adds responses directly', /denied/);
ok((await as(UV, "UPDATE forms SET name = 'x' WHERE TRUE RETURNING id")).length === 0, 'changing a form needs permission');
ok((await as(UB, 'SELECT id FROM forms')).length === 0, 'forms of another workspace are not visible');
const anon = async (sql) => { await db.exec('SET ROLE anon'); try { return (await db.query(sql)).rows; } finally { await db.exec('RESET ROLE'); } };
for (const tb of ['forms', 'form_submissions', 'leads', 'lead_activities', 'form_files', 'form_save_retries', 'form_files_trash']) await refused(anon(`SELECT * FROM ${tb}`), `visitor cannot read ${tb}`, /denied/);
await refused(anon(`INSERT INTO form_submissions (form_id, tenant_id, data) VALUES ('${F}','${A}','{}')`), 'visitor cannot add rows', /denied/);
const open = await q("SELECT p.proname FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname ~ '^(forms?_|leads?_)' AND has_function_privilege('anon', p.oid, 'EXECUTE')");
ok(open.length === 0, 'visitor cannot call any forms or leads function', open);
const mem = await q("SELECT p.proname FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname IN ('form_save','form_find','form_attempt','form__forget','lead__from_form','form_retry_failed','leads__person') AND has_function_privilege('authenticated', p.oid, 'EXECUTE')");
ok(mem.length === 0, 'members cannot call the server functions', mem);

// ---- lead workflow
await as(UA, `SELECT leads_update(ARRAY[$1]::uuid[], $2)`, [lead, JSON.stringify({ stage: 'contacted', owner_id: UV })]);
await as(UA, 'SELECT lead_note($1, $2)', [lead, '  Called, will think about it ']);
let d = (await as(UA, 'SELECT lead_detail($1) AS d', [lead]))[0].d;
ok(d.stage === 'contacted' && d.owner_id === UV && d.activities.some((a) => a.kind === 'note' && a.body === 'Called, will think about it') && d.activities.some((a) => a.kind === 'stage' && a.detail.to === 'contacted') && d.answers.length === 2, 'stage, owner, note, timeline, answers', d.activities);
ok(await one('SELECT count(*)::int FROM notifications WHERE recipient_user_id = $1', [UV]) === 1, 'the new owner is told');
await refused(as(UA, `SELECT leads_update(ARRAY[$1]::uuid[], $2)`, [lead, JSON.stringify({ owner_id: UB })]), 'owner must be in the workspace', /not in the workspace/);
await refused(as(UA, `SELECT leads_update(ARRAY[$1]::uuid[], '{"stage":"hot"}')`, [lead]), 'unknown stage', /stage/);
await as(UA, `SELECT leads_update(ARRAY[$1]::uuid[], '{"stage":"lost","lost_reason":"Too expensive"}')`, [lead]);
await save(F, { customer: { email: 'asha@example.test' } });
ok(await one("SELECT count(*)::int FROM leads WHERE email = 'asha@example.test'") === 2 && (await leadOf('asha@example.test')).stage === 'new', 'after Lost a new response opens a new lead');
const made = (await as(UA, "SELECT lead_create($1,'production',$2) AS id", [A, JSON.stringify({ name: 'Walk in', phone: '12345678' })]))[0].id;
ok(made && await one('SELECT source FROM leads WHERE id = $1', [made]) === 'manual', 'lead by hand');
p = (await as(UA, "SELECT leads_page($1,'production',$2,10,0) AS r", [A, JSON.stringify({ search: 'walk', stage: ['new'], owner_id: UA, sort: 'score' })]))[0].r;
ok(p.total === 1 && p.rows[0].id === made, 'search and filters');
const sum = (await as(UA, "SELECT leads_summary($1,'production') AS r", [A]))[0].r;
ok(sum.total === await one('SELECT count(*)::int FROM leads') && sum.stages.lost === 1, 'summary counts', sum);

// ---- privacy
const exp = (await as(UA, "SELECT form_person_export($1,'production',$2) AS r", [A, JSON.stringify({ email: 'file@c.test' })]))[0].r;
ok(exp.responses.length === 1 && exp.responses[0].files[0] === 'cv.pdf' && exp.leads.length === 1, 'export of one person', exp);
const er = (await as(UA, "SELECT form_person_erase($1,'production',$2) AS r", [A, JSON.stringify({ email: 'file@c.test' })]))[0].r;
ok(er.responses === 1 && er.files === 1 && er.leads === 1 && await one('SELECT count(*)::int FROM form_files_trash') === 1 && await cust('file@c.test'), 'erase: response, file and lead gone; customer profile stays', er);
ok((await q('SELECT * FROM form_files_expired(10)')).length === 1, 'the function is told which stored file to delete');
const Fr = await form({ retention_days: 30 }); await save(Fr); await save(Fr); await q("UPDATE form_submissions SET created_at = now() - interval '31 days' WHERE id = (SELECT id FROM form_submissions WHERE form_id = $1 LIMIT 1)", [Fr]);
ok(await one('SELECT form_retention_run()') === 1 && await one('SELECT count(*)::int FROM form_submissions WHERE form_id = $1', [Fr]) === 1, 'old responses are deleted after the chosen days');

// ---- 100,000 responses
const Fv = await form(); await db.exec('ALTER TABLE form_submissions DISABLE TRIGGER USER');
await q(`INSERT INTO form_submissions (form_id, tenant_id, environment, data, created_at) SELECT $1, $2, 'production', jsonb_build_object('email', 'p' || i || '@v.test', 'name', 'Person ' || i, 'city', 'Pune'), now() - i * interval '1 second' FROM generate_series(1, 100000) i`, [Fv, A]);
await q(`INSERT INTO leads (tenant_id, environment, form_id, email, name) SELECT $1, 'production', $2, 'p' || i || '@v.test', 'Person ' || i FROM generate_series(1, 100000) i`, [A, Fv]);
await db.exec('ALTER TABLE form_submissions ENABLE TRIGGER USER; ANALYZE form_submissions; ANALYZE leads;');
const time = async (label, max, fn) => { const t0 = Date.now(); const x = await fn(); const ms = Date.now() - t0; ok(ms < max, `100,000: ${label} in ${ms} ms`); return x; };
p = await time('first page', 1500, () => page(UA, Fv, null, 50, 0)); ok(p.total === 100000 && p.rows.length === 50 && p.rows[0].data.email === 'p1@v.test', 'right count and order');
await time('last page', 3000, () => page(UA, Fv, null, 50, 99950));
ok((await time('search', 4000, () => page(UA, Fv, 'p99999@', 50, 0))).total === 1, 'search finds the one');
await time('counts per form', 2000, () => as(UA, 'SELECT * FROM forms_stats($1,$2)', [A, 'production']));
await time('one more response', 1000, () => save(Fv, { customer: { email: 'one@v.test' } }));
await time('leads page', 2000, () => as(UA, "SELECT leads_page($1,'production','{\"search\":\"person 777\"}',50,0)", [A]));

// ---- rollback
const lines = (n) => readFileSync(`supabase/sql/${{ 210: '210_form_studio', 211: '211_leads', 212: '212_form_public_access_closed', 213: '213_form_consent_box', 214: '214_form_acceptance_fixes' }[n]}.sql`, 'utf8').split(/\r?\n/).filter((x) => x.startsWith('--ROLLBACK ')).map((x) => x.slice(11)).join('\n');
const before = await one('SELECT count(*)::int FROM form_submissions');
for (const n of [214, 213, 212, 211, 210]) await db.exec(lines(n).replace(/SELECT cron\.unschedule[^;]*;/, ''));
ok(await one('SELECT count(*)::int FROM form_submissions') === before && (await q("SELECT 1 FROM pg_proc WHERE pronamespace='public'::regnamespace AND (proname LIKE 'form\\_\\_%' OR proname LIKE 'lead\\_%' OR proname LIKE 'leads\\_%' OR proname = 'form_save')")).length === 0, 'rollback keeps every response and leaves no function behind');
await q("INSERT INTO form_submissions (form_id, tenant_id, environment, data) VALUES ($1,$2,'production','{}')", [F, A]);
ok((await anon('SELECT id FROM forms')).length > 0, 'after rollback the old way works again');
for (const n of [210, 211, 212, 213, 214, 214]) await db.exec(sqlFile(n));
ok((await save(F, { customer: { email: 'again@c.test' } })).ok, 'and the scripts can be run again');
done('forms and leads');
