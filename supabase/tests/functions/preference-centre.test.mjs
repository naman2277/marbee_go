// Unsubscribe page, preference centre, one-click and the link checker: the real function code on the real SQL (233).
// Run: node supabase/tests/functions/preference-centre.test.mjs
import { setup, reporter, A, B, UA, UV, UB } from '../sql/_loyalty_harness.mjs';
import { rpcOn } from './_form_harness.mjs';
import { createPreferenceHandler } from '../../functions/preference-centre/handler.ts';
import { makePrefToken, preferenceLinks, readPrefToken } from '../../functions/_shared/pref-link.ts';
import { checkOne, createLinkHandler } from '../../functions/link-check/handler.ts';

const T = await setup(); const { db, q, one } = T; const { ok, done } = reporter();
await db.exec("INSERT INTO role_permissions (role_id, permission_id) SELECT r, id FROM permissions, (VALUES ('aaaaaaaa-0000-0000-0000-0000000000a1'::uuid), ('bbbbbbbb-0000-0000-0000-0000000000b1')) x(r) ON CONFLICT DO NOTHING");
const server = rpcOn(db); let clock = 0;
const as = async (uid, fn) => { await db.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${uid}', false);`); try { return await fn(); } finally { await db.exec("RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', false);"); } };
const handler = createPreferenceHandler({
  rpc: server, now: () => Date.now() + clock,
  asUser: async (req) => { const uid = req.headers.get('authorization'); return uid ? (n, a) => as(uid, async () => { const r = await server(n, a); return r.error ? { ...r, error: { ...r.error, code: /permission/.test(r.error.message) ? '42501' : 'X' } } : r; }) : null; },
});
let ip = 0;
const post = async (body, { query = '', headers = {} } = {}) => { const r = await handler(new Request(`http://x/preference-centre${query}`, { method: 'POST', headers: { 'cf-connecting-ip': `198.51.100.${ip++ % 250}`, 'user-agent': 'Test mail app', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) })); return { status: r.status, ...(await r.json()) }; };

let n = 0;
const person = async (more = {}, t = A) => { n += 1; const f = { tenant_id: t, environment: 'production', email: `p${n}@shop.test`, mobile: `98765432${10 + n}`, first_name: 'Asha', last_name: 'Rao', city: 'Pune', consent_email: true, consent_sms: true, consent_whatsapp: false, global_consent: false, ...more }; const k = Object.keys(f); return (await q(`INSERT INTO customers (${k}) VALUES (${k.map((_, i) => `$${i + 1}`)}) RETURNING *`, Object.values(f)))[0]; };
const service = async (name, channel = 'email', more = {}, t = A) => (await q('INSERT INTO information_services (tenant_id, environment, name, slug, channel, purpose, confirmation_mode) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id', [t, 'production', name, name.toLowerCase().replace(/\W/g, '-'), channel, more.purpose ?? 'marketing', more.mode ?? 'none']))[0].id;
const code = (c) => one("SELECT left(md5($1 || ':' || lower($2)), 12)", [c.tenant_id, c.email]);
const keyA = await one('SELECT pref_link_key($1)', [A]);
const tokenFor = async (c, more = {}, now) => makePrefToken(await one('SELECT pref_link_key($1)', [c.tenant_id]), { tenant_id: c.tenant_id, environment: 'production', customer_id: c.id, email_code: await code(c), channel: 'email', source_type: 'campaign', source_id: 'summer-1', ...more }, now);
const cust = async (c) => (await q('SELECT * FROM customers WHERE id = $1', [c.id]))[0];
const events = (c) => q('SELECT * FROM preference_events WHERE customer_id = $1 ORDER BY created_at', [c.id]);
const may = async (c, ch = 'email', purpose = 'marketing') => (await q('SELECT eligible FROM eligibility_check_internal($1,$2,$3,$4,NULL,$5::uuid[])', [c.tenant_id, 'production', ch, purpose, `{${c.id}}`]))[0].eligible;
const status = (c, s) => one('SELECT status FROM service_subscriptions WHERE customer_id = $1 AND service_id = $2', [c.id, s]);
const save = (brand, unsub, centre, uid = UA, t = A) => as(uid, () => server('preference_pages_save', { p_tenant_id: t, p_environment: 'production', p_brand: brand, p_unsubscribe: unsub, p_centre: centre }));
const sub = (c, s) => q("SELECT sub__subscribe(s, ARRAY[$1::uuid], 'manual') FROM information_services s WHERE id = $2", [c.id, s]);

// ---- the link
const news = await service('Weekly news'), deals = await service('Deals'), smsDeals = await service('SMS deals', 'sms', { mode: 'double_opt_in' }), receipts = await service('Receipts', 'email', { purpose: 'transactional' });
let c = await person({ global_consent: true }); await sub(c, news); await sub(c, receipts); let t = await tokenFor(c);
ok(!t.includes(c.email) && !Buffer.from(t.split('.')[0], 'base64url').toString().includes('shop.test'), 'the link holds no email address');
ok(keyA.length === 64 && await one('SELECT pref_link_key($1)', [A]) === keyA && await one('SELECT pref_link_key($1)', [B]) !== keyA, 'one lasting key per workspace');
for (const [bad, name] of [[`${t}x`, 'changed signature'], ['a.b', 'nonsense'], [undefined, 'none'], [`${Buffer.from(Buffer.from(t.split('.')[0], 'base64url').toString().replace(c.id, crypto.randomUUID())).toString('base64url')}.${t.split('.')[1]}`, 'another customer in it'],
  [await makePrefToken(await one('SELECT pref_link_key($1)', [B]), { tenant_id: A, environment: 'production', customer_id: c.id }), 'signed with the key of another workspace']]) ok((await post({ action: 'open', token: bad })).code === 'bad_link', `link refused: ${name}`);
let r = await post({ action: 'open', token: t });
ok(r.ok && r.found && r.address === 'p1@shop.test'.replace('p1', 'p***') && r.subscribed && !r.fields && !r.services, 'opening shows only a covered address', r);
ok(!JSON.stringify(r).includes('Asha') && !JSON.stringify(r).includes(A), 'no name and no workspace id on the unsubscribe page');
ok((await cust(c)).consent_email && await may(c), 'opening changes nothing');
await post({ action: 'open', token: t }); let ev = await events(c);
ok(ev.length === 1 && ev[0].action === 'opened' && ev[0].source_id === 'summer-1' && ev[0].ip_hash && !/198\.51/.test(JSON.stringify(ev)), 'one visit is noted, with the message it came from and no IP address', ev);

// ---- unsubscribe
r = await post({ action: 'unsubscribe', token: t, reason: 'Too many <b>' }); let now = await cust(c);
ok(r.ok && !now.consent_email && now.consent_sms && !now.global_consent, 'email consent is off, SMS stays, "agreed to everything" is off', r);
ok(await status(c, news) === 'unsubscribed' && await status(c, receipts) === 'active', 'email newsletters stop, receipts do not');
ok(!(await may(c)) && await may(c, 'email', 'transactional') && await may(c, 'sms'), 'the send check blocks marketing email only');
let led = (await q("SELECT * FROM consent_ledger WHERE customer_id = $1 AND action = 'opt_out'", [c.id]));
ok(led.length === 1 && led[0].source === 'preference_page' && led[0].source_id === 'summer-1' && led[0].contact_masked === 'p***@shop.test', 'one line in the consent ledger', led);
ev = await events(c); ok(ev[1].action === 'unsubscribed' && ev[1].changes.reason === 'Too many <b>' && ev[1].changes.services[0] === news, 'who unsubscribed, why and from what', ev[1]);
await post({ action: 'unsubscribe', token: t }); ok((await events(c)).length === 2 && await one('SELECT count(*)::int FROM exclusions WHERE customer_id = $1', [c.id]) === 1, 'a second click changes nothing');
await q('UPDATE customers SET consent_email = TRUE WHERE id = $1', [c.id]); ok(!(await may(c)), 'an import that switches consent on again does not bring the person back');
ok(await one("SELECT form__opted_out($1, 'production', $2, 'email')", [A, c.id]), 'forms see the opt-out too');
r = await post({ action: 'open', token: t }); ok(!r.subscribed, 'the page then says: already unsubscribed');
// ---- undo
r = await post({ action: 'undo', token: t }); ok(r.ok && await may(c) && (await cust(c)).consent_email && await status(c, news) === 'active', 'undo puts it back', r);
ok((await post({ action: 'undo', token: t })).code === 'nothing', 'only once');
// ---- one service only
await sub(c, deals); const ts = await tokenFor(c, { service_id: deals }); r = await post({ action: 'open', token: ts }); ok(r.service?.name === 'Deals', 'the page knows the newsletter');
await post({ action: 'unsubscribe', token: ts, scope: 'service' }); ok(await status(c, deals) === 'unsubscribed' && await status(c, news) === 'active' && await may(c), 'only this newsletter stops');
// ---- the mail app's button
c = await person(); t = await tokenFor(c); r = await post('List-Unsubscribe=One-Click', { query: `?t=${t}`, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
ok(r.status === 200 && !(await may(c)) && await one("SELECT source FROM consent_ledger WHERE customer_id = $1 AND action = 'opt_out'", [c.id]) === 'list_unsubscribe', 'one click in the mail app', r);
{ const mail = { headers: { 'cf-connecting-ip': '203.0.113.9' } }, seen = []; for (let i = 0; i < 70; i += 1) seen.push((await post('', { query: `?t=${await tokenFor({ ...c, id: crypto.randomUUID() })}`, ...mail })).status);
  ok(seen.every((x) => x === 200), 'many customers of one mail service, from the same address, are all served');
  const bad = []; for (let i = 0; i < 70; i += 1) bad.push((await post('', { query: '?t=a.b', ...mail })).status); ok(bad.includes(429), 'guessing links is slowed down'); }
ok((await handler(new Request(`http://x/?t=${t}`))).status === 405, 'a GET (mail scanner) does nothing');
const links = await preferenceLinks(keyA, { tenant_id: A, environment: 'production', customer_id: c.id }, 'https://app.test', 'https://fn.test/functions/v1');
ok(links.unsubscribe_url.startsWith('https://app.test/u/') && links.headers['List-Unsubscribe-Post'] === 'List-Unsubscribe=One-Click' && (await readPrefToken(links.preferences_url.split('/preferences/')[1], async () => keyA)).customer_id === c.id, 'addresses and mail headers for senders');
// ---- typing the address
ok(!(await save({}, { ask_email: true }, {})).error, 'settings saved'); c = await person({ email: 'typed@shop.test' }); t = await tokenFor(c);
ok((await post({ action: 'unsubscribe', token: t, email: 'other@shop.test' })).code === 'other_email' && (await post({ action: 'unsubscribe', token: t })).code === 'other_email' && await may(c), 'with "type your address" on: a wrong one is refused');
ok((await post({ action: 'unsubscribe', token: t, email: ' Typed@Shop.test ' })).ok && !(await may(c)), 'the right one works');
c = await person(); await post('', { query: `?t=${await tokenFor(c)}` }); ok(!(await may(c)), 'the mail app button works without typing');
// ---- test link
c = await person(); t = await tokenFor(c, { test: true }); r = await post({ action: 'open', token: t }); await post({ action: 'unsubscribe', token: t, email: c.email }); await post({ action: 'save', token: t, page: 'centre', choices: { all_off: true } });
ok(r.test && await may(c) && (await events(c)).length === 0, 'a test link changes and notes nothing');

// ---- preference centre
const cond = await service('Pune events'), hidden = await service('Hidden'), foreign = await service('Foreign', 'email', {}, B);
const centre = { fields: ['first_name', 'city'], channels: ['email', 'sms'], services: [{ id: cond, show: 'conditions', match: 'all', conditions: [{ field: 'city', op: 'equals', value: 'pune' }] }, { id: hidden, show: 'hidden' }] };
r = await save({ color: '#112233', logo_url: 'https://shop.test/l.png' }, {}, centre); ok(!r.error, 'centre saved', r);
c = await person(); t = await tokenFor(c); r = await post({ action: 'open', page: 'centre', token: t }); const names = (x) => x.services.map((s) => s.name).join();
ok(names(r) === 'Deals,Pune events,SMS deals,Weekly news', 'services: all, by condition, not the hidden, transactional or foreign one', names(r));
ok(r.fields.map((f) => f.value).join() === 'Asha,Pune' && r.channels.map((x) => `${x.channel}:${x.on}`).join() === 'email:true,sms:true' && r.channels[1].address.startsWith('******'), 'fields and channels as set', r.channels);
ok(!('services' in r.centre), 'conditions stay on the server');
const delhi = await person({ city: 'Delhi' }); r = await post({ action: 'open', page: 'centre', token: await tokenFor(delhi) }); ok(!names(r).includes('Pune events'), 'condition not met: not shown');
await sub(delhi, cond); r = await post({ action: 'open', page: 'centre', token: await tokenFor(delhi) }); ok(names(r).includes('Pune events'), 'but somebody who has it can always stop it');
r = await post({ action: 'save', page: 'centre', token: t, choices: { channels: { sms: false, whatsapp: true }, services: { [news]: true, [cond]: true, [hidden]: true, [foreign]: true, [receipts]: false }, fields: { first_name: ' <b>Ana</b> ', city: '', last_name: 'Hacked', email: 'x@evil.test', status: 'inactive', tenant_id: B } } }); now = await cust(c);
ok(r.ok && r.changed && now.first_name === 'bAna/b' && now.city === null && now.last_name === 'Rao' && now.email === c.email && now.status === 'active' && now.tenant_id === A, 'only the fields on the page change', now);
ok(!now.consent_sms && !now.consent_whatsapp && now.consent_email && await status(c, news) === 'active' && !(await status(c, hidden)) && !(await status(c, foreign)), 'only the channels and services on the page change');
ok((await events(c)).at(-1).changes.fields.length === 2, 'the change is noted', (await events(c)).at(-1));
await post({ action: 'save', page: 'centre', token: t, choices: { services: { [smsDeals]: true } } }); ok(await status(c, smsDeals) === 'pending' && await may(c, 'sms'), 'an SMS newsletter waits for confirmation of the number, and asking for it is a yes to SMS');
const fresh = await person({ consent_email: false }); await post({ action: 'save', page: 'centre', token: await tokenFor(fresh), choices: { channels: { email: true }, services: { [news]: true } } });
ok((await events(fresh)).at(-1).changes.on.join() === 'email,Weekly news' && await one("SELECT count(*)::int FROM consent_ledger WHERE customer_id = $1 AND channel = 'email' AND action = 'opt_in' AND source = 'preference_page'", [fresh.id]) === 1, 'email and a newsletter in one save: one consent record', (await events(fresh)).at(-1));
{ const names = [], h = createPreferenceHandler({ rpc: (n, a) => { names.push(n); return server(n, a); }, now: Date.now, asUser: async () => null }), tk = await tokenFor(fresh); for (let i = 0; i < 2; i++) await h(new Request('http://x/', { method: 'POST', body: JSON.stringify({ action: 'open', page: 'unsubscribe', token: tk }) })); ok(names.join() === 'pref_link_key,pref_page,pref_page', 'the signing key is asked for once', names); }
await post({ action: 'save', page: 'centre', token: t, choices: { all_off: true } }); ok(!(await may(c)) && !(await may(c, 'sms')) && await status(c, news) === 'unsubscribed', '"stop everything" stops everything');
await post({ action: 'save', page: 'centre', token: t, choices: { channels: { email: true } } }); ok(await may(c), 'and email can be switched on again');
await q("INSERT INTO exclusions (tenant_id, environment, customer_id, channel, reason, source) VALUES ($1,'production',$2,'email','Complaint','regulatory')", [A, c.id]); r = await post({ action: 'open', page: 'centre', token: t }); await post({ action: 'save', page: 'centre', token: t, choices: { channels: { email: true } } });
ok(r.channels[0].locked && !(await may(c)), 'a block by the company cannot be lifted here');
// ---- old links, changed address, merged and deleted profiles
c = await person(); t = await tokenFor(c, {}, Date.now() - 200 * 86400_000); r = await post({ action: 'open', page: 'centre', token: t }); ok(r.found && !r.fields && (await post({ action: 'save', page: 'centre', token: t, choices: { all_off: true } })).code === 'old_link', 'after 90 days the profile is closed');
ok((await post({ action: 'unsubscribe', token: t })).ok && !(await may(c)), 'but unsubscribing always works');
c = await person(); t = await tokenFor(c); await q("UPDATE customers SET email = 'moved@shop.test' WHERE id = $1", [c.id]); r = await post({ action: 'open', page: 'centre', token: t }); ok(!r.same_address && !r.fields, 'the old mailbox does not see the profile of the new address');
c = await person(); const master = await person(); t = await tokenFor(c); await q("INSERT INTO customer_merges (tenant_id, environment, master_id, merged_id, merged_profile, moved) VALUES ($1,'production',$2,$3,'{}','{}')", [A, master.id, c.id]); await q("UPDATE customers SET status = 'merged' WHERE id = $1", [c.id]);
await post({ action: 'unsubscribe', token: t }); ok(!(await may(master)), 'after a merge the link reaches the kept profile');
c = await person(); t = await tokenFor(c); await q('DELETE FROM customers WHERE id = $1', [c.id]); r = await post({ action: 'open', token: t }); ok(r.ok && !r.found && (await post({ action: 'unsubscribe', token: t })).ok, 'deleted customer: a calm answer');

// ---- members
c = await person({ email: 'member@shop.test' }); const link = (b, uid) => post({ action: 'link', tenant_id: A, environment: 'production', email: 'Member@shop.test', ...b }, uid ? { headers: { authorization: uid } } : {});
r = await link({ page: 'centre' }, UA); ok(r.ok && r.path.startsWith('/preferences/') && (await post({ action: 'open', page: 'centre', token: r.path.split('/')[2] })).test, 'a member gets a test link', r);
r = await link({ test: false }, UA); ok(r.path.startsWith('/u/') && !(await post({ action: 'open', token: r.path.split('/')[2] })).test, 'and a real one');
ok((await link({})).status === 401 && (await link({}, UB)).status === 403 && (await link({ test: false }, UV)).status === 403 && (await link({ email: 'none@shop.test' }, UA)).status === 404, 'not signed in, another workspace, view only (real link), unknown customer');
ok((await save({}, {}, {}, UB)).error && (await save({}, {}, {}, UV)).error, 'only editors of this workspace save the pages');
for (const [b, ce, name] of [[{ logo_url: 'javascript:alert(1)' }, {}, 'script as picture'], [{ color: 'red;}' }, {}, 'code as colour'], [{}, { services: [{ id: foreign, show: 'all' }] }, 'service of another workspace'], [{}, { services: [{ id: news, show: 'conditions', conditions: [{ field: 'tenant_id', op: 'equals', value: 'x' }] }] }, 'condition on an internal field']]) ok((await save(b, {}, ce)).error, `refused: ${name}`);
r = await as(UA, () => server('preference_activity', { p_tenant_id: A, p_environment: 'production', p_search: 'member@' })); ok(r.data?.rows.length >= 1 && r.data.rows[0].name === 'Asha Rao', 'activity: who, found by address', r);
ok((await as(UB, () => server('preference_activity', { p_tenant_id: A, p_environment: 'production' }))).error, 'activity of another workspace: refused');
for (const sql of ['SELECT * FROM preference_link_keys', 'SELECT pref_link_key($1)', "SELECT pref_save('{}')", "UPDATE preference_pages SET brand = '{}' WHERE true"]) ok(await as(UA, () => q(sql, sql.includes('$1') ? [A] : []).then(() => false, () => true)), `members cannot: ${sql}`);
ok(await as(UB, async () => (await q('SELECT * FROM preference_events')).length + (await q('SELECT * FROM preference_pages')).length) === 0, 'other workspaces see no events and no settings');
ok(await one("SELECT count(*)::int FROM pg_proc p WHERE (proname LIKE 'pref\\_%' OR proname LIKE 'preference\\_%') AND proname NOT IN ('pref__norm','pref__mask','pref__field_kind','pref__rule_predicate') AND has_function_privilege('anon', oid, 'EXECUTE')") === 0, 'nothing is open to visitors directly');
let busy = 0; for (let i = 0; i < 70; i += 1) if ((await post({ action: 'open', token: 'a.b' }, { headers: { 'cf-connecting-ip': '192.0.2.9' } })).status === 429) busy += 1; ok(busy === 10, 'too many tries from one place', busy);

// ---- link checker
const web = { 'https://ok.test/': [200], 'https://gone.test/': [404], 'https://wall.test/': [403], 'https://go.test/': [302, 'https://ok.test/'], 'https://loop.test/': [302, 'https://loop.test/'], 'https://in.test/': [302, 'http://169.254.169.254/'], 'https://nohead.test/': [405, null, 200], 'https://pic.test/a.png': [200] };
const seen = []; const d = { allowed: async (u) => { if (/169\.254|localhost/.test(u)) throw new Error('blocked'); }, fetch: async (u, i) => { seen.push(`${i.method} ${u}`); if (!web[u]) throw new TypeError('dns'); const [s, to, get] = web[u]; return new Response(null, { status: i.method === 'GET' && get ? get : s, headers: { ...(to ? { location: to } : {}), 'content-type': /png/.test(u) ? 'image/png' : 'text/html; charset=utf-8', 'content-length': '2048' } }); } };
const states = {}; for (const u of [...Object.keys(web), 'https://nowhere.test/', 'http://localhost/']) states[u] = await checkOne(d, u);
ok(states['https://ok.test/'].state === 'ok' && states['https://gone.test/'].state === 'broken' && states['https://wall.test/'].state === 'unsure' && states['https://nohead.test/'].state === 'ok' && states['https://nowhere.test/'].state === 'broken', 'works, broken, cannot say', states);
ok(states['https://go.test/'].final_url === 'https://ok.test/' && states['https://loop.test/'].state === 'broken' && states['https://pic.test/a.png'].type === 'image/png' && states['https://pic.test/a.png'].size === 2048, 'where a redirect ends, endless redirects, type and size of a picture');
ok(states['https://in.test/'].state === 'broken' && states['http://localhost/'].state === 'broken' && !seen.some((x) => /169\.254|localhost/.test(x)), 'inner addresses are never asked, also after a redirect');
const lh = (signedIn) => createLinkHandler({ ...d, signedIn: async () => signedIn, now: Date.now }); const ask = async (h, urls) => { const x = await h(new Request('http://x', { method: 'POST', body: JSON.stringify({ urls }) })); return { status: x.status, ...(await x.json()) }; };
ok((await ask(lh(false), ['https://ok.test/'])).status === 401 && (await ask(lh(true), Array.from({ length: 61 }, (_, i) => `https://a${i}.test/`))).status === 400 && (await ask(lh(true), ['https://ok.test/', 'https://ok.test/', 'mailto:x', 'https://gone.test/'])).results.length === 2, 'members only, at most 60, each once');
done('unsubscribe and preference centre');
