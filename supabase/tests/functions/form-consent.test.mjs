// The consent box above the button, brand and policy, subscriptions and audiences (D-097, SQL 213), with the real code on the real SQL.
// Run: node supabase/tests/functions/form-consent.test.mjs
import { formLab, reporter, A, B, UA, UV, UB } from './_form_harness.mjs';
import { CONSENT_BOX as BOX, privacyNotice, withConsentBox } from '../../functions/_shared/form-rules.ts';
const L = await formLab(), { db, q, one, as, field: fd } = L, t = reporter();
let k = 0; const person = () => `p${k += 1}@consent.test`, phone = () => `+9198765${String(10000 + (k += 1))}`;
const mail = () => fd('email', 'email', { label: 'Email', required: true }), tel = () => fd('phone', 'phone', { label: 'Phone' });
const cust = async (e, tenant = A) => (await q('SELECT * FROM customers WHERE email = $1 AND tenant_id = $2', [e, tenant]))[0];
const boxOf = async (f, more) => { const o = await L.open(f, more); return { o, box: o.form?.fields.find((x) => x.name === BOX) }; };
const flags = (c) => [c.consent_email, c.consent_sms, c.consent_whatsapp, c.consent_web_push, c.global_consent].map(Number).join('');

// ---- when it shows, and what it says
await q("INSERT INTO form_brand (tenant_id, name, policy_text, policy_url) VALUES ($1, 'Asha Shoes', 'Our long policy.', 'https://asha.test/privacy')", [A]);
let f = await L.form([mail(), tel()]), r = await boxOf(f);
t.ok(r.box?.placeholder === 'I authorise Asha Shoes to send me offers and updates by email, SMS, WhatsApp and notifications.' && r.box.help_text === 'By ticking this box, you authorise Asha Shoes to send you promotional and informational messages by email, SMS, WhatsApp and notifications. You can withdraw this permission at any time.', 'email and phone: brand and channels in the statement', r.box);
t.ok(r.box.required === false && r.o.form.fields.at(-1).name === BOX && !('default_value' in r.box), 'last, optional, not ticked beforehand');
t.ok(r.o.form.settings.privacy.policy === 'Our long policy.' && r.o.form.settings.privacy.url === 'https://asha.test/privacy' && r.o.form.settings.privacy.brand === 'Asha Shoes', 'the policy comes along', r.o.form.settings.privacy);
t.ok(privacyNotice(r.o.form.settings).url === 'https://asha.test/privacy', 'the page of a visitor finds the link in what the server sent', privacyNotice(r.o.form.settings));
t.ok((await boxOf(await L.form([mail()]))).box.placeholder.endsWith('updates by email.'), 'only email asked: only email named');
t.ok((await boxOf(await L.form([tel()]))).box.placeholder.includes('by SMS and WhatsApp.'), 'only phone asked: SMS and WhatsApp');
t.ok(!(await boxOf(await L.form([fd('name'), fd('stars', 'rating')]))).box, 'no email or phone: no box');
t.ok(!(await boxOf(await L.form([mail()], { consent_box: { enabled: false } }))).box, 'switched off: no box');
t.ok(!(await boxOf(await L.form([mail()], { consent_box: { channels: [] } }))).box, 'no channel chosen: no box');
t.ok(!(await boxOf(await L.form([mail()], { build_mode: 'html', html_content: '<form><input name="email"></form>' }))).box, 'pasted HTML form: no box');
const coded = (h) => L.form([mail(), tel()], { build_mode: 'html', html_content: h });
t.ok(!(await boxOf(await coded(`<form><input name="email"><input type="checkbox" name="${BOX}"> My own words</form>`))).box, 'HTML with the input but other words: not used, the proof would be wrong');
{ const fh = await coded(`<form><input name="email"><input name="phone"><label><input type="checkbox" name="${BOX}" value="true"> {{consent_text}}</label></form>`), w = person(), rh = await L.send(fh, { email: w, phone: phone(), [BOX]: true }), wn = person(); await L.send(fh, { email: wn });
  t.ok((await boxOf(fh)).box && flags(await cust(w)) === '11111' && !(BOX in (await L.row(rh.submissionId)).data) && flags(await cust(wn)) === '00000', 'HTML with the box of Marbee: works like in the visual form', flags(await cust(w))); }
const own = fd('news', 'consent', { placeholder: 'News?', consent_purpose: 'marketing', consent_channels: ['email'] });
t.ok(!(await boxOf(await L.form([mail(), own]))).box && (await boxOf(await L.form([mail(), own], { consent_box: { enabled: true } }))).box, 'own marketing question: not asked twice, unless switched on');
t.ok((await boxOf(await L.form([mail()], { consent_box: { text: 'OK for {brand} on {channels}? $& $1' } }))).box.placeholder === 'OK for Asha Shoes on email? $& $1', 'own statement; odd signs stay as typed');
const fb = await L.form([mail()], {}, { tenant: B }), ob = await L.post({ action: 'open', form_id: fb.id });
t.ok(ob.form.fields.at(-1).placeholder.includes('authorise B to') && !JSON.stringify(ob).includes('Asha'), 'other workspace: its own name, nothing of A', ob.form.fields.at(-1));

// ---- ticked
f = await L.form([mail(), tel()]); let e = person(), m = phone();
r = await L.send(f, { email: e, phone: m, [BOX]: true }); let c = await cust(e), row = await L.row(r.submissionId);
t.ok(flags(c) === '11111', 'ticked with email and phone: every channel and global consent on', flags(c));
let led = await q('SELECT * FROM consent_ledger WHERE customer_id = $1 ORDER BY channel', [c.id]);
t.ok(led.map((x) => x.channel).join() === 'email,sms,web_push,whatsapp' && led.every((x) => x.metadata.text.startsWith('I authorise Asha Shoes') && x.metadata.text.endsWith('withdraw this permission at any time.') && x.metadata.notice_url === 'https://asha.test/privacy' && x.purpose === 'marketing'), 'proof per channel with the exact text', led);
t.ok(!(BOX in row.data) && row.consents[0].given === true && row.consents[0].text.includes('Asha Shoes'), 'kept as consent on the response, not as an answer', row);
// ---- not ticked, or only a part given
e = person(); r = await L.send(f, { email: e, phone: phone() }); c = await cust(e);
t.ok(r.status === 200 && flags(c) === '00000' && await one('SELECT count(*)::int FROM consent_ledger WHERE customer_id = $1', [c.id]) === 0 && (await L.row(r.submissionId)).consents[0]?.given !== true, 'not ticked: sent fine, nothing switched on', flags(c));
e = person(); await L.send(f, { email: e, [BOX]: true }); c = await cust(e);
t.ok(flags(c) === '10010' && await one("SELECT count(*)::int FROM consent_ledger WHERE customer_id = $1 AND channel IN ('sms','whatsapp')", [c.id]) === 0, 'ticked without a phone number: no SMS, WhatsApp or global consent', flags(c));
e = person(); await L.send(await L.form([mail()]), { email: e, [BOX]: true }); t.ok(flags(await cust(e)) === '10000', 'email only form: only email');
r = await L.send(f, { [BOX]: true }); t.ok(r.status === 422, 'the box alone is not a response', r);
r = await L.send(await L.form([mail()], { consent_box: { enabled: false } }), { email: (e = person()), [BOX]: true }); t.ok(flags(await cust(e)) === '00000', 'a tick sent to a form without the box does nothing');
// ---- somebody else's number, and a no from before
e = person(); await q("INSERT INTO customers (tenant_id, environment, email, mobile) VALUES ($1,'production',$2,$3)", [A, e, phone()]);
await L.send(f, { email: e, phone: phone(), [BOX]: true }); t.ok(flags(await cust(e)) === '10010', 'another phone than the known one: SMS, WhatsApp and global stay off', flags(await cust(e)));
e = person(); m = phone(); await L.send(f, { email: e, phone: m, [BOX]: true }); c = await cust(e);
await q("INSERT INTO consent_ledger (tenant_id, environment, customer_id, channel, action, purpose, source) VALUES ($1,'production',$2,'sms','opt_out','marketing','link')", [A, c.id]);
t.ok((await cust(e)).global_consent === false, 'a later no to one channel switches global consent off');
await q('UPDATE customers SET consent_sms = false WHERE id = $1', [c.id]); await L.send(f, { email: e, phone: m, [BOX]: true });
t.ok(flags(await cust(e)) === '11010'.replace('11010', '10110'), 'who said no to SMS stays off SMS and global, also after a new tick', flags(await cust(e)));
// ---- answers go to an own table: the permission still reaches the customer
f = await L.form([mail(), tel()], {}, { mapping: { storage_target: 'schema', target_schema_slug: '', upsert_customer: false } });
e = person(); await L.send(f, { email: e, phone: phone() }); const before = await cust(e); await L.send(f, { email: e, phone: phone(), [BOX]: true });
t.ok(!before && (await cust(e))?.consent_email === true, 'no profile wanted: made only for somebody who agreed');

// ---- subscriptions
const service = (name, tenant = A, status = 'active', channel = 'email') => one("INSERT INTO information_services (tenant_id, environment, name, slug, channel, confirmation_mode, status) VALUES ($1,'production',$2,$3,$4,'simple',$5) RETURNING id", [tenant, name, name.toLowerCase().replace(/\W/g, '-'), channel, status]);
const s1 = await service('Weekly News'), s2 = await service('Offers'), sOld = await service('Old', A, 'archived'), sB = await service('Foreign', B);
f = await L.form([mail(), tel()], { consent_box: { service_ids: [s1, s2, sOld, sB, 'x'] } }); r = await boxOf(f);
t.ok(r.box.help_text.includes('This includes: Offers and Weekly News.') && !r.box.placeholder.includes('Offers') && !JSON.stringify(r.o).includes(s1) && !JSON.stringify(r.o).includes('Foreign'), 'chosen services are named; archived and foreign ones are not, no ids', r.box);
e = person(); await L.send(f, { email: e, phone: phone(), [BOX]: true }); c = await cust(e);
const subs = (id) => q('SELECT s.name, x.status, x.source FROM service_subscriptions x JOIN information_services s ON s.id = x.service_id WHERE x.customer_id = $1 ORDER BY 1', [id]);
t.ok(JSON.stringify(await subs(c.id)) === '[{"name":"Offers","status":"active","source":"form"},{"name":"Weekly News","status":"active","source":"form"}]', 'ticked: subscribed to both', await subs(c.id));
await q("UPDATE service_subscriptions SET status = 'unsubscribed' WHERE customer_id = $1 AND service_id = $2", [c.id, s1]); await L.send(f, { email: e, [BOX]: true });
t.ok((await subs(c.id))[1].status === 'unsubscribed', 'who left a service is not put back by a form');
e = person(); await L.send(f, { email: e }); t.ok(!(await subs((await cust(e)).id)).length, 'not ticked: not subscribed');

// ---- audiences
const list = async (name, uid = UA, tenant = A) => Object.values((await as(uid, "SELECT audience_list_create($1,'production',$2,NULL,'customer_id',TRUE)", [tenant, name]))[0])[0];
const l1 = await list('Webinar guests'), l2 = await list('Agreed only'), lB = await list('Of B', UB, B);
const rules = await one("INSERT INTO audiences (tenant_id, environment, name, slug, schema_slug) VALUES ($1,'production','Rules','rules','customer') RETURNING id", [A]);
const on = async (a, id) => await one('SELECT count(*)::int FROM cohort_members WHERE cohort_id = $1 AND customer_id = $2', [a, id]) === 1 && await one('SELECT count(*)::int FROM audience_list_members WHERE audience_id = $1 AND customer_id = $2', [a, id]) === 1;
f = await L.form([mail()], { audiences: { ids: [l1, lB, rules, '99999999-9999-4999-8999-999999999999', 'x'] } });
e = person(); r = await L.send(f, { email: e }); c = await cust(e); row = await L.row(r.submissionId);
t.ok(await on(l1, c.id) && JSON.stringify(row.steps.failed) === '{}', 'without a tick: on the chosen list', row.steps);
t.ok(await one('SELECT count(*)::int FROM cohort_members WHERE cohort_id = ANY ($1)', [[lB, rules]]) === 0, 'a list of another workspace and one with rules are left alone');
await L.send(f, { email: e }); t.ok(await on(l1, c.id), 'twice: still once on the list');
f = await L.form([mail()], { audiences: { ids: [l2], only_consented: true } });
const no = person(), yes = person(); await L.send(f, { email: no }); await L.send(f, { email: yes, [BOX]: true });
t.ok(!await on(l2, (await cust(no)).id) && await on(l2, (await cust(yes)).id), '"only who ticks": only them');
await q('SELECT journey__audience_sync_out()'); t.ok(await one('SELECT member_count FROM audiences WHERE id = $1', [l1]) === 1, 'the size of the list is brought up to date', await one('SELECT member_count FROM audiences WHERE id = $1', [l1]));
// customer step fails first: the audience waits for the retry
f = await L.form([mail()], { audiences: { ids: [l1] } }); e = person();
await db.exec('ALTER FUNCTION form__customer(forms, jsonb) RENAME TO form__customer_x'); r = await L.send(f, { email: e, [BOX]: true }); await db.exec('ALTER FUNCTION form__customer_x(forms, jsonb) RENAME TO form__customer');
await q("UPDATE form_save_retries SET next_at = now() - interval '1 minute'"); await q('SELECT form_retry_failed()'); c = await cust(e);
t.ok(r.status === 200 && c && c.consent_email && await on(l1, c.id), 'customer step failed: the retry adds customer, consent and list', c);

// ---- who may read and change brand and policy
t.ok((await as(UV, 'SELECT * FROM form_brand')).length === 1 && (await as(UB, 'SELECT * FROM form_brand')).length === 0, 'members read their own brand, not another one');
await t.refused(as(UV, "UPDATE form_brand SET name = 'x' WHERE tenant_id = $1 RETURNING 1", [A]).then((x) => { if (!x.length) throw new Error('no row'); }), 'a viewer cannot change it');
await t.refused(as(UB, "INSERT INTO form_brand (tenant_id, name) VALUES ($1, 'Evil') ON CONFLICT (tenant_id) DO UPDATE SET name = 'Evil'", [A]), 'another workspace cannot change it');
await as(UA, "INSERT INTO form_brand (tenant_id, name) VALUES ($1, 'New name') ON CONFLICT (tenant_id) DO UPDATE SET name = EXCLUDED.name", [A]); t.ok((await boxOf(await L.form([mail()]))).box.placeholder.includes('New name'), 'an editor changes it; forms follow at once');
await t.refused(q("UPDATE form_brand SET policy_url = 'javascript:alert(1)' WHERE tenant_id = $1", [A]), 'a policy address must be a web address');
t.ok(!await one("SELECT has_table_privilege('anon','form_brand','SELECT') OR has_function_privilege('anon','form_find(jsonb)','EXECUTE') OR has_function_privilege('authenticated','form__consent(forms,uuid,uuid,jsonb,jsonb)','EXECUTE') OR has_function_privilege('authenticated','form__run_steps(uuid,jsonb,jsonb)','EXECUTE')"), 'visitors and members cannot call the inside functions');
t.ok(withConsentBox([{ name: 'email', label: 'Email', field_type: 'email' }], {}, {}, null).length === 1, 'database step 213 not run yet: no box, the form still works');
t.done('form-consent');
