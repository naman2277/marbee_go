// Findings of the acceptance test of forms (D-099, SQL 214), with the real code on the real SQL. Each check failed before its fix.
// Run: node supabase/tests/functions/form-acceptance.test.mjs
import { formLab, reporter, A, UA } from './_form_harness.mjs';
import { CONSENT_BOX as BOX } from '../../functions/_shared/form-rules.ts';
const L = await formLab(), { q, one, field: fd } = L, t = reporter();
let k = 0; const person = () => `a${k += 1}@accept.test`, phone = () => `+9198700${String(10000 + (k += 1))}`;
const mail = () => fd('email', 'email', { label: 'Email', required: true }), tel = () => fd('phone', 'phone', { label: 'Phone' });
const cust = async (e) => (await q('SELECT * FROM customers WHERE email = $1 AND tenant_id = $2', [e, A]))[0];
const leadOf = async (e) => (await q('SELECT * FROM leads WHERE email = $1', [e]))[0];
const ledger = (id) => q('SELECT * FROM consent_ledger WHERE customer_id = $1 ORDER BY created_at, channel', [id]);
const flags = (c) => [c.consent_email, c.consent_sms, c.consent_whatsapp, c.consent_web_push, c.global_consent].map(Number).join('');
const set = (f, s) => q('UPDATE forms SET settings = settings || $2 WHERE id = $1', [f.id, JSON.stringify(s)]);
const shown = (o) => o.form.fields.find((x) => x.name === BOX);

// ---- 1. a trial workspace (every new one) can use its forms
let f = await L.form([mail()]);
for (const [status, want] of [['trial', 200], ['active', 200], ['suspended', 403]]) {
  await q('UPDATE tenants SET status = $2 WHERE id = $1', [A, status]); const o = await L.open(f);
  t.ok(o.status === want, `workspace ${status}: opening gives ${want}`, o);
  if (status === 'trial') t.ok((await L.send(f, { email: person() })).status === 200, 'workspace trial: an answer is saved');
}
await q("UPDATE tenants SET status = 'active' WHERE id = $1", [A]);

// ---- 2. what is stored as consent is what the visitor saw
await q("INSERT INTO form_brand (tenant_id, name) VALUES ($1, 'Asha Shoes') ON CONFLICT (tenant_id) DO UPDATE SET name = 'Asha Shoes'", [A]);
const service = await one("INSERT INTO information_services (tenant_id, environment, name, slug, channel, confirmation_mode, status) VALUES ($1,'production','Weekly','weekly-acc','email','simple','active') RETURNING id", [A]);
const changes = {
  'new words': (x) => set(x, { consent_box: { channels: ['email'], text: 'Anything goes for {brand}' } }),
  'more channels': (x) => set(x, { consent_box: { channels: ['email', 'sms', 'whatsapp', 'web_push'] } }),
  'another brand name': () => q("UPDATE form_brand SET name = 'Other Ltd' WHERE tenant_id = $1", [A]),
  'a subscription added': (x) => set(x, { consent_box: { channels: ['email'], service_ids: [service] } }),
};
for (const [what, change] of Object.entries(changes)) {
  f = await L.form([mail(), tel()], { consent_box: { channels: ['email'] } }); const o = await L.open(f), e = person(), data = { email: e, phone: phone(), [BOX]: true }; await change(f);
  const r = await L.send(f, data, { token: o.token });
  t.ok(r.code === 'consent_changed' && r.form && r.token && r.ask?.includes(BOX) && !await cust(e) && await L.count(f) === 0, `${what} after opening: asked again, nothing saved`, r);
  const again = await L.send(f, data, { token: r.token }), c = await cust(e), row = c && (await ledger(c.id)).find((x) => x.source === 'form' && x.metadata.text);
  t.ok(again.status === 200 && row?.metadata.text === `${shown(r).placeholder}\n\n${shown(r).help_text}`, `${what}: after agreeing to the new text, exactly that text is stored`, [again.status, row?.metadata.text]);
  await q("UPDATE form_brand SET name = 'Asha Shoes' WHERE tenant_id = $1", [A]);
}
f = await L.form([mail()]); let o = await L.open(f), e = person(); await changes['new words'](f);
let r = await L.send(f, { email: e }, { token: o.token });
t.ok(r.status === 200 && flags(await cust(e)) === '00000' && !(await L.row(r.submissionId)).consents.length, 'nothing ticked: sent without a question, and no text is stored that was not seen', r);
f = await L.form([mail()]); o = await L.open(f); e = person(); await set(f, { live_version: 9, submit_label: 'Go', success_message: 'Hi' });
t.ok((await L.send(f, { email: e, [BOX]: true }, { token: o.token })).status === 200, 'another change of the form does not ask again');
const own = (text, more = {}) => fd('news', 'consent', { placeholder: text, consent_purpose: 'marketing', consent_channels: ['email'], ...more });
f = await L.form([mail(), own('News by email?')]); o = await L.open(f); e = person(); await q('UPDATE forms SET fields = $2 WHERE id = $1', [f.id, JSON.stringify([mail(), own('News and calls?', { consent_channels: ['email', 'sms'] })])]);
r = await L.send(f, { email: e, news: true }, { token: o.token }); t.ok(r.code === 'consent_changed' && r.ask.join() === 'news', 'the same for a permission question of the author', r);
f = await L.form([mail()]); o = await L.open(f); await q('UPDATE forms SET fields = $2 WHERE id = $1', [f.id, JSON.stringify([mail(), own('You must agree', { required: true })])]);
r = await L.send(f, { email: person() }, { token: o.token }); t.ok(r.code === 'consent_changed', 'a new permission that must be ticked is shown first, not reported as a mistake', r);
// a page that was open too long gets a new token, but still shows the old text
f = await L.form([mail()], { consent_box: { channels: ['email'] } }); o = await L.open(f); await changes['new words'](f); L.clock += 2 * 86_400_000;
r = await L.post({ form_id: f.id, token: o.token, data: { email: 'old@accept.test', [BOX]: true } }); const s = r; r = await L.send(f, { email: 'old@accept.test', [BOX]: true }, { token: s.token });
t.ok(s.code === 'session' && r.code === 'consent_changed', 'a renewed page does not count as having seen the new text', [s.code, r.code]);

// ---- 3. a yes to messages about an order does not cancel a no to advertising
f = await L.form([mail(), fd('orders', 'consent', { placeholder: 'Order news', consent_purpose: 'transactional', consent_channels: ['email'] })], { consent_box: { enabled: true } });
e = person(); await L.send(f, { email: e }); let c = await cust(e);
await q("INSERT INTO consent_ledger (tenant_id, environment, customer_id, channel, action, purpose, source, created_at) VALUES ($1,'production',$2,'email','opt_out','marketing','link', now() - interval '1 day')", [A, c.id]);
await L.send(f, { email: e, orders: true }); await L.send(f, { email: e, [BOX]: true }); c = await cust(e);
t.ok(c.consent_email === false && await one("SELECT form__opted_out($1,'production',$2,'email')", [A, c.id]) === true, 'opt-out from advertising stays after a tick for order news', c.consent_email);

// ---- 5. a refused permission is not "Agreed to marketing" on the lead
f = await L.form([mail()], { consent_box: { channels: ['email'] } });
r = await L.send(f, { email: e, [BOX]: true }); let l = await leadOf(e);
t.ok(l.marketing_ok === false && !l.score_parts.some((x) => x.label === 'Agreed to marketing'), 'held back: not on the lead, no points', [l.marketing_ok, l.score_parts]);
e = person(); await L.send(f, { email: e, [BOX]: true }); l = await leadOf(e); t.ok(l.marketing_ok === true && l.score_parts.some((x) => x.label === 'Agreed to marketing'), 'really given: on the lead, with points');
f = await L.form([mail(), tel()], { consent_box: { channels: ['email', 'sms'] } }); e = person(); await q("INSERT INTO customers (tenant_id, environment, email, mobile) VALUES ($1,'production',$2,$3)", [A, e, phone()]);
await L.send(f, { email: e, phone: phone(), [BOX]: true }); t.ok((await leadOf(e)).marketing_ok === true, 'one channel held, another one given: agreed');
// the customer step fails first: the lead learns the truth with the retry
for (const no of [true, false]) {
  f = await L.form([mail()], { consent_box: { channels: ['email'] } }); e = person();
  if (no) { await q("INSERT INTO customers (tenant_id, environment, email) VALUES ($1,'production',$2)", [A, e]); await q("INSERT INTO consent_ledger (tenant_id, environment, customer_id, channel, action, purpose, source) VALUES ($1,'production',$2,'email','opt_out','marketing','link')", [A, (await cust(e)).id]); }
  await L.db.exec('ALTER FUNCTION form__customer(forms, jsonb) RENAME TO form__customer_x'); await L.send(f, { email: e, [BOX]: true }); await L.db.exec('ALTER FUNCTION form__customer_x(forms, jsonb) RENAME TO form__customer');
  const first = (await leadOf(e)).marketing_ok; await q("UPDATE form_save_retries SET next_at = now() - interval '1 minute'"); await q('SELECT form_retry_failed()');
  t.ok(first === false && (await leadOf(e)).marketing_ok === !no, `saved in a second try: ${no ? 'refused stays refused' : 'given becomes agreed'}`, [first, (await leadOf(e)).marketing_ok]);
}

// ---- 6. uploads
const fileForm = () => L.form([mail(), fd('cv', 'file', { accept: ['pdf'], max_files: 5, max_size_mb: 10 })]);
const add = (x, ip, mb, token = `t${k += 1}`) => one('SELECT form_file_add($1)', [JSON.stringify({ id: crypto.randomUUID(), form_id: x.id, field_name: 'cv', file_name: 'a.pdf', mime: 'application/pdf', size_bytes: Math.round(mb * 1048576), path: `p/${k += 1}`, token_key: token, ip })]);
const many = async (n, fn) => { let ok = 0; for (let i = 0; i < n; i += 1) if (await fn(i)) ok += 1; return ok; };
const x1 = await fileForm(), x2 = await fileForm();
let got = await many(120, () => add(x1, 'one', 0.01)); t.ok(got === 60, 'one address: 60 unsent small files an hour on one form', got);
got = await many(40, () => add(x2, 'big', 10)); t.ok(got === 20, 'one address: 200 MB unsent, not more', got);
t.ok(!await add(await fileForm(), 'big', 10) && await add(x2, 'other', 10), 'also not on another form; somebody else still can');
const x3 = await fileForm(); got = await many(400, (i) => add(x3, `crowd${Math.floor(i / 20)}`, 10)); const total = await one('SELECT sum(size_bytes)::bigint FROM form_files WHERE form_id = $1', [x3.id]);
t.ok(Number(total) <= 1024 * 1048576 && got >= 50, 'one form: at most 1 GB that was never sent', [got, total]);
const x4 = await fileForm(); got = await many(150, (i) => add(x4, `greedy${Math.floor(i / 25)}`, 10)); t.ok(got < 102 && await add(x4, 'late visitor', 5), 'six greedy addresses do not close the form for the next visitor', got);
await q('DELETE FROM form_files WHERE form_id = $1', [x4.id]);
const sub = (await L.send(x4, { email: person() })).submissionId; await many(60, () => add(x4, 'office', 0.1)); await q('UPDATE form_files SET submission_id = $2 WHERE form_id = $1', [x4.id, sub]); t.ok(await add(x4, 'office', 0.1), 'files that were sent do not count');
t.ok(await many(40, () => add(x4, 'unknown', 1)) === 40, 'without a known address the form still takes files');

// ---- 7. delete for good
f = await L.form([mail()]); e = person(); r = await L.send(f, { email: e }); const r2 = await L.send(f, { email: e });
const ev = () => one("SELECT count(*)::int FROM events WHERE event_type = 'form_submitted' AND properties ->> 'form_id' = $1", [f.id]);
const before = await ev(); await L.as(UA, 'SELECT form_responses_delete($1, $2)', [f.id, [r.submissionId]]);
t.ok(before === 2 && await ev() === 1 && await one("SELECT count(*)::int FROM events WHERE properties ->> 'submission_id' = $1", [r2.submissionId]) === 1, 'the event of a deleted response goes too, others stay', [before, await ev()]);

// ---- 9. an office or mobile network with one address
const net = { 'cf-connecting-ip': '192.0.2.200' }; f = await L.form([mail()], { security: { captcha: { provider: 'smart_math' } } });
let bad = []; for (let i = 0; i < 40; i += 1) { const op = await L.open(f, {}, net); L.clock += 1500; const b = { form_id: f.id, token: op.token, data: { email: person() } }, first = await L.post(b, net), second = first.challenge && await L.post({ ...b, captcha_token: first.challenge.token, captcha_answer: await L.solve(first.challenge) }, net); if (second?.status !== 200) bad.push([i, first.status, second?.status]); }
t.ok(!bad.length, '40 people behind one address in a minute, each with a human check: all saved', bad.slice(0, 3));
f = await L.form([mail()]); for (let i = 0; i < 12; i += 1) await L.send(f, { email: 'wrong' }, {}, net); r = await L.send(f, { email: person() }, {}, net); t.ok(r.status === 200, '12 answers with a typing mistake do not lock the next person out', r);
f = await L.form([mail()], { security: { bot: { rate_limit_per_minute: 3 } } }); let n429 = 0; for (let i = 0; i < 40; i += 1) if ((await L.send(f, { email: 'wrong' }, {}, net)).status === 429) n429 += 1; t.ok(n429 > 0 && n429 < 40, 'a flood of wrong answers is still stopped', n429);
f = await L.form([mail()], { security: { captcha: { provider: 'none' } } }); n429 = 0; for (let i = 0; i < 40; i += 1) if ((await L.send(f, { email: person() }, {}, net)).status === 429) n429 += 1; t.ok(n429 > 0, 'without a human check one address is limited earlier', n429);
const crowd = async (settings, n) => { const c = await L.form([mail()], settings); let no = 0; for (let i = 0; i < n; i += 1) { if (i % 15 === 0) await q("UPDATE form_submission_attempts SET created_at = created_at - interval '61 seconds' WHERE form_id = $1", [c.id]); if ((await L.send(c, { email: person() }, {}, net)).status === 429) no += 1; } return no; };
n429 = await crowd({ security: { captcha: { provider: 'none' } } }, 230); t.ok(n429 === 0, 'an empty hour limit is no hour limit: 230 people of one college within an hour', n429);
f = await L.form([mail()], { security: { captcha: { provider: 'none' }, bot: { rate_limit_per_minute: 0 } } }); n429 = 0; for (let i = 0; i < 40; i += 1) if ((await L.send(f, { email: person() }, {}, net)).status === 429) n429 += 1; t.ok(n429 === 0, '"No limit" for one address: 40 at once at an event are all saved', n429);

t.ok(!await one("SELECT bool_or(has_function_privilege(r, p.oid, 'EXECUTE')) FROM pg_proc p, unnest(ARRAY['anon','authenticated']) r WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('form_find','form_attempt','form_file_add','form__opted_out','form__run_steps','form__forget','lead__from_form','lead__marketing')"), 'none of these functions can be called from a browser');
t.done('form-acceptance');
