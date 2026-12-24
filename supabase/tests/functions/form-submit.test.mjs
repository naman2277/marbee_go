// The public door to forms: open, human check, upload, submit. Real handler, real SQL. Run: node supabase/tests/functions/form-submit.test.mjs
import { formLab, reporter, A, B } from './_form_harness.mjs';
import { plainText, applicableFields, fileType, safeRedirect, checkAnswer } from '../../functions/_shared/form-rules.ts';
const L = await formLab(); const { ok, done } = reporter(); const { field: fd } = L;
const EMAIL = fd('email', 'email', { label: 'Email', required: true });

// ---- what a visitor gets
const F = await L.form([EMAIL, fd('name')], { success_message: 'Thanks!', notify_emails: ['boss@shop.test'], security: { bot: { blocked_ips: ['9.9.9.9'] }, captcha: { provider: 'none', secret_variable: 'TS_SECRET' } }, encryption: { key_variable: 'KEY' }, submit_action: 'redirect', redirect_url: 'https://shop.test/thanks' }, { mapping: { target_schema_slug: 'hidden-slug', storage_target: 'customer' } });
let o = await L.open(F); const seen = JSON.stringify(o);
ok(o.status === 200 && o.form.fields.length === 3 && o.form.fields[2].name === 'mb_message_consent' && o.token && o.challenge === null, 'open gives the form', o);
ok(!/boss@|9\.9\.9\.9|TS_SECRET|KEY|hidden-slug|tenant/.test(seen), 'no internal settings, workspace id or names of secrets', seen);
ok((await L.open({ slug: 'nope' })).status === 404 && (await L.open(F, { environment: 'staging' })).status === 404 && (await L.open(F, { tenant_id: B })).status === 404 && (await L.open(F, { tenant_id: 'x' })).status === 404, 'wrong link: not found');
for (const [st, code, name] of [[{ accepting_responses: false }, 'closed', 'closed'], [{ opens_at: '2999-01-01T00:00:00Z' }, 'not_open', 'not open yet'], [{ closes_at: '2020-01-01T00:00:00Z' }, 'expired', 'past its end']]) { const f = await L.form([EMAIL], st); ok((await L.open(f)).code === code && (await L.send(f, { email: 'a@b.test' }, { token: 'x' })).code === code, `${name}: clear answer on open and on send`); }
ok((await L.open(await L.form([EMAIL], {}, { status: 'draft' }))).code === 'draft', 'draft: clear answer');

// ---- a good response
let r = await L.send(F, { email: ' Priya@Shop.test ', name: '<b>Priya</b><img src=x onerror=alert(1)>', extra: 'x', tenant_id: B });
let row = await L.row(r.submissionId);
ok(r.status === 200 && r.message === 'Thanks!' && r.redirect === 'https://shop.test/thanks', 'saved, with message and redirect', r);
ok(row.data.email === 'Priya@Shop.test' && row.data.name === 'Priya' && !('extra' in row.data) && row.tenant_id === A && row.environment === 'production', 'clean answers in the right workspace; unknown ones dropped', row.data);
ok(row.customer_id && await L.one('SELECT email FROM customers WHERE id = $1', [row.customer_id]) === 'priya@shop.test', 'customer linked');
ok(await L.one("SELECT count(*)::int FROM form_submission_attempts WHERE ip LIKE '%.%'") === 0, 'no IP address is stored, only a code');
// ---- the token
o = await L.open(F); L.clock += 2000; const once = { form_id: F.id, token: o.token, data: { email: 'twice@shop.test' } };
const [a, b] = await Promise.all([L.post(once), L.post(once)]);
ok(a.submissionId === b.submissionId && a.status === 200, 'double click: one response', [a, b]);
ok((await L.post({ ...once, token: `${o.token}x` })).code === 'session' && (await L.post({ ...once, token: undefined })).code === 'session', 'no token or a forged one: refused');
const G = await L.form([EMAIL]); ok((await L.post({ ...once, form_id: G.id })).code === 'session', 'token of another form: refused');
o = await L.open(F); r = await L.post({ form_id: F.id, token: o.token, data: { email: 'fast@shop.test' } });
ok(r.code === 'too_fast' && r.wait > 0, 'too fast'); L.clock += 26 * 3600_000; r = await L.post({ form_id: F.id, token: o.token, data: { email: 'slow@shop.test' } });
ok(r.code === 'session' && r.token, 'open for more than a day: new token, answers kept'); L.clock += 2000;
ok((await L.post({ form_id: F.id, token: r.token, data: { email: 'slow@shop.test' } })).status === 200, 'and the new token works');

// ---- the human check: math
const M = await L.form([EMAIL], { captcha_enabled: true, captcha_type: 'smart_math' });
o = await L.open(M); const c = o.challenge, right = await L.solve(c); L.clock += 2000;
ok(!Buffer.from(c.token.split('.')[0], 'base64url').toString().includes(`"${right}"`) && !('a' in await L.unsign('test-secret', c.token)), 'the token does not contain the answer');
const mail = (t, more) => L.post({ form_id: M.id, token: t, data: { email: 'm@shop.test' }, ...more }, { 'cf-connecting-ip': `192.0.2.${Math.floor(Math.random() * 250)}` });
r = await mail(o.token); ok(r.code === 'captcha_needed' && r.challenge.question, 'old forms with the builder switch: check needed on the server');
r = await mail(o.token, { captcha_token: c.token, captcha_answer: '9999' }); ok(r.code === 'captcha_wrong' && r.challenge.token !== c.token, 'wrong answer: new question');
ok((await mail(o.token, { captcha_token: c.token, captcha_answer: right })).code === 'captcha_used', 'the question of a wrong answer cannot be tried again');
const c2 = r.challenge, right2 = await L.solve(c2);
r = await mail(o.token, { captcha_token: c2.token, captcha_answer: right2 }); ok(r.status === 200, 'right answer', r);
const o2 = await L.open(M); L.clock += 2000; ok((await mail(o2.token, { captcha_token: c2.token, captcha_answer: right2 })).code === 'captcha_used', 'a used check cannot be replayed for another response');
const o3 = await L.open(M); const a3 = await L.solve(o3.challenge); L.clock += 700_000; r = await mail(o3.token, { captcha_token: o3.challenge.token, captcha_answer: a3 }); ok(r.code === 'captcha_expired' && r.challenge, 'expired check: a new one comes with the answer');
ok(await L.count(M) === 1, 'only the one right answer was saved');
ok((await mail(o3.token, { captcha_token: 'abc.def', captcha_answer: '1' })).code === 'captcha_wrong', 'forged check');

// ---- the invisible check
const P = await L.form([EMAIL], { captcha_enabled: true, captcha_type: 'turnstile' });
o = await L.open(P); ok(o.challenge.provider === 'proof_of_work', 'the old "smart" tick box is now a real invisible check');
r = await L.send(P, { email: 'p@shop.test' }, { token: o.token, captcha_token: o.challenge.token, captcha_answer: await L.solve(o.challenge) }); ok(r.status === 200, 'solved');
r = await L.send(P, { email: 'p@shop.test' }, { captcha_token: o3.challenge.token, captcha_answer: a3 }); ok(r.code === 'captcha_wrong', 'a check of another form or kind is refused');

// ---- Turnstile
const T = await L.form([EMAIL], { security: { captcha: { provider: 'turnstile', site_key: '1x00000000000000000000AA', secret_variable: 'TS' } } });
o = await L.open(T); ok(o.challenge.provider === 'proof_of_work' && o.challenge.fallback, 'secret missing: the server switches to the invisible check');
r = await L.send(T, { email: 't@shop.test' }, { token: o.token, captcha_token: o.challenge.token, captcha_answer: await L.solve(o.challenge) }); ok(r.status === 200, 'and the form still works');
L.vars.set(`${A}/production/TS`, { kind: 'secret', plaintext: '1x0000000000000000000000000000000AA' });
o = await L.open(T); ok(o.challenge.provider === 'turnstile' && !JSON.stringify(o).includes('1x0000000000000000000000000000000AA'), 'with keys: Turnstile, and the secret stays on the server');
ok((await L.send(T, { email: 't2@shop.test' }, { captcha_token: 'good' })).status === 200 && L.calls.at(-1).url.includes('challenges.cloudflare.com') && L.calls.at(-1).body.includes('response=good'), 'pass, asked at Cloudflare');
const pow = await L.open(P); r = await L.send(T, { email: 't3@shop.test' }, { captcha_token: pow.challenge.token, captcha_answer: await L.solve(pow.challenge) }); ok(r.code === 'captcha_wrong', 'a browser cannot choose the easier check');
L.provider = async () => ({ success: false, 'error-codes': ['invalid-input-response'] }); ok((await L.send(T, { email: 'x@shop.test' }, { captcha_token: 'bad' })).code === 'captcha_wrong', 'fail');
L.provider = async () => ({ success: false, 'error-codes': ['timeout-or-duplicate'] }); ok((await L.send(T, { email: 'x@shop.test' }, { captcha_token: 'old' })).code === 'captcha_expired', 'expired or replayed');
L.provider = async () => ({ success: false, 'error-codes': ['sitekey-secret-mismatch'] }); r = await L.send(T, { email: 'x@shop.test' }, { captcha_token: 'other-site' }); ok(r.code === 'captcha_wrong' && !r.challenge.fallback, "another website's token does not open the easier check", r);
for (const [n, p, code] of [['wrong secret', async () => ({ success: false, 'error-codes': ['invalid-input-secret'] }), 'captcha_setup'], ['service down', async () => { throw new Error('net'); }, 'captcha_down'], ['service error', async () => new Response('x', { status: 502 }), 'captcha_down']]) {
  L.provider = p; o = await L.open(T); r = await L.send(T, { email: `${code}@shop.test` }, { token: o.token, captcha_token: 'tok' }); ok(r.code === code && r.challenge.fallback, `${n}: the invisible check instead`, r);
  r = await L.send(T, { email: `${n.replace(/ /g, '')}@shop.test` }, { token: o.token, captcha_token: r.challenge.token, captcha_answer: await L.solve(r.challenge) }); ok(r.status === 200, `${n}: the response arrives`, r);
}
// ---- only when suspicious
const S = await L.form([EMAIL], { security: { captcha: { provider: 'smart_math', trigger: 'suspicious' } } }); const same = { 'cf-connecting-ip': '192.0.2.77' }; const codes = [];
for (let i = 0; i < 5; i += 1) codes.push((await L.send(S, { email: `s${i}@shop.test` }, {}, same)).code ?? 'ok');
ok(codes.join() === 'ok,ok,ok,captcha_needed,captcha_needed', 'suspicious only: asked after several sends from one address', codes);

// ---- one response per person: nobody learns who answered
const O = await L.form([EMAIL], { allow_multiple_submissions: false }); const ans1 = await L.send(O, { email: 'one@shop.test' }), ans2 = await L.send(O, { email: 'one@shop.test' });
ok(ans1.status === 200 && ans2.status === 200 && ans1.message === ans2.message && /first response/.test(ans1.message) && !(await L.row(ans2.submissionId)), 'the second answer hears the same, and is not kept', [ans1, ans2]);
r = await L.post({ action: 'sweep' }); ok(r.status === 200, 'clean-up can be asked for');
{ const { patternUsable } = await import('../../functions/_shared/form-rules.ts'); ok(['^((a+)b?)+$', '^(a|a)*$', '(x+x+)+y', 'a*a*a*a*b', '(\\w)\\1'].every((x) => !patternUsable(x)) && ['^[A-Z]{5}[0-9]{4}[A-Z]$', '^(\\d{1,3}\\.){3}\\d{1,3}$', '^(?=.*[a-z])(?=.*[A-Z])(?=.*\\d).{8,}$', '^[\\w.]+@[\\w.]+\\.\\w+$'].every(patternUsable), 'patterns that could hang the server are not used, normal ones are'); }

// ---- limits, trap, places
const R = await L.form([EMAIL], { security: { bot: { rate_limit_per_minute: 2 } } }); const res = [];
for (let i = 0; i < 3; i += 1) res.push((await L.send(R, { email: `r${i}@shop.test` }, {}, { 'cf-connecting-ip': '192.0.2.88' })).status); ok(res.join() === '200,200,429', 'limit per visitor');
ok((await L.send(R, { email: 'q@shop.test' }, {}, { 'cf-connecting-ip': '192.0.2.88', 'x-forwarded-for': '1.2.3.4' })).status === 429, 'a faked X-Forwarded-For does not help');
r = await L.send(F, { email: 'bot@shop.test', mb_contact_pref: 'x' }); ok(r.status === 200 && !(await L.row(r.submissionId)), 'trap field: the robot hears yes, nothing is kept');
const D = await L.form([EMAIL], { allowed_domains: ['shop.test'], security: { bot: { enforce_origin: true } } });
ok((await L.send(D, { email: 'a@shop.test' }, { embedded_in: 'https://evil.test' })).code === 'origin' && (await L.send(D, { email: 'a@shop.test' }, { embedded_in: 'https://shop.test' })).status === 200 && (await L.open(D, { embedded_in: 'https://evil.test' })).code === 'origin', 'allowed websites');
const I = await L.form([EMAIL], { require_auth: true }); ok((await L.open(I)).code === 'sign_in', 'members only: signed out'); L.member = B; ok((await L.open(I, {}, { authorization: 'Bearer x' })).code === 'sign_in', 'members only: other workspace'); L.member = A; ok((await L.open(I, {}, { authorization: 'Bearer x' })).status === 200, 'members only: member'); L.member = null;
ok((await L.post('{"a":')).status === 400 && (await L.post('[]')).status === 400 && (await L.post({ form_id: F.id, token: 'x', data: { email: 'x'.repeat(400_000) } })).status === 413, 'broken or huge bodies');

// ---- files
const X = await L.form([EMAIL, fd('cv', 'file', { label: 'CV', required: true, accept: ['pdf'], max_size_mb: 1 })]); const pdf = Buffer.from('%PDF-1.4 hello'); o = await L.open(X);
let up = await L.upload(X, o.token, 'cv', '../../my cv.pdf', pdf); ok(up.status === 200 && up.file.name === '.._.._my cv.pdf' && [...L.files.keys()][0].startsWith(`${A}/${X.id}/`), 'file stored in the own private folder', up);
for (const [n, name, bytes, st] of [['a program named .pdf', 'cv.pdf', Buffer.from('MZ...'), 415], ['a type not asked for', 'a.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]), 415], ['html', 'x.html', Buffer.from('<html>'), 415], ['too big', 'big.pdf', Buffer.concat([pdf, Buffer.alloc(1100000)]), 413], ['empty', 'e.pdf', Buffer.alloc(0), 400]]) ok((await L.upload(X, o.token, 'cv', name, bytes)).status === st, `file refused: ${n}`);
ok((await L.upload(X, 'bad', 'cv', 'a.pdf', pdf)).code === 'session' && (await L.upload(X, o.token, 'email', 'a.pdf', pdf)).status === 400, 'no upload without a token or for another question');
L.storeDown = true; ok((await L.upload(X, o.token, 'cv', 'a.pdf', pdf)).status === 503, 'storage down: told, not lost'); L.storeDown = false;
ok((await L.send(X, { email: 'f@shop.test' })).code === 'answers' && (await L.send(X, { email: 'f@shop.test', cv: [crypto.randomUUID()] })).code === 'files', 'required file; invented file id');
r = await L.send(X, { email: 'f@shop.test', cv: [up.file.id] }, { token: o.token }); row = await L.row(r.submissionId); ok(r.status === 200 && row.data.cv[0] === '.._.._my cv.pdf', 'sent with the file; the name is kept', r);
await L.q("SELECT form__forget(ARRAY[$1]::uuid[])", [r.submissionId]); o = await L.open(X); await L.upload(X, o.token, 'cv', 'b.pdf', pdf); await L.settle(); ok(L.files.size === 1, 'the stored file is removed after its response is deleted', [...L.files.keys()]);

// ---- coded answers
const E = await L.form([EMAIL, fd('pan', 'text', { label: 'PAN' }), fd('city')], { encryption: { enabled: true, key_variable: 'K', fields: ['pan', 'email'] } });
ok((await L.send(E, { email: 'e@shop.test', pan: 'ABCDE1234F' })).status === 503 && await L.count(E) === 0, 'key missing: refused, never stored readable');
const key = L.newKey(); L.vars.set(`${A}/production/K`, { kind: 'encryption_key', plaintext: key }); r = await L.send(E, { email: 'e@shop.test', pan: 'ABCDE1234F', city: 'Pune' }); row = await L.row(r.submissionId);
ok(row.data.pan.startsWith('mbe1.') && row.data.city === 'Pune' && await L.one('SELECT count(*)::int FROM leads WHERE email = $1', ['e@shop.test']) === 0, 'coded in the response and not repeated on the lead', row.data);
ok(JSON.stringify(await L.q('SELECT * FROM leads')).includes('ABCDE') === false, 'nowhere on a lead');

// ---- server trouble
L.failRpc = 'form_save'; r = await L.send(F, { email: 'z@shop.test' }); L.failRpc = null; ok(r.status === 503 && !JSON.stringify(r).includes('10.0.0.5'), 'database down: a kind sentence, no inner detail', r);
// ---- pieces
ok(plainText('<<b>script>alert(1)<</b>/script>', true) === 'alert(1)' && plainText('a < b and 3 > 2', true) === 'a < b and 3 > 2' && plainText('a\u202Eb\x00', true) === 'ab', 'tags go, ordinary signs stay');
const chain = [{ name: 'a', field_type: 'text' }, { name: 'b', field_type: 'text', condition: { field: 'a', operator: 'equals', value: 'x' } }, { name: 'c', field_type: 'text', condition: { field: 'b', operator: 'is_not_empty' } }];
ok(applicableFields(chain, { a: 'y', b: 'old', c: '1' }).length === 1 && applicableFields(chain, { a: 'x', b: 'old' }).length === 3, 'hidden questions hide the ones that depend on them');
ok(safeRedirect('javascript:alert(1)') === null && safeRedirect('//evil.test') === null && safeRedirect('/\\evil') === null && safeRedirect('/thanks') === '/thanks', 'redirects: only real web addresses');
ok(fileType('a.docx', new Uint8Array([0x50, 0x4b, 3, 4]), ['document'])?.ext === 'docx' && fileType('a.svg', Buffer.from('<svg'), ['image']) === null, 'file types');
const t0 = Date.now(); checkAnswer({ name: 'x', label: 'x', field_type: 'text', pattern: '^(a+)+$' }, `${'a'.repeat(60)}!`); ok(Date.now() - t0 < 200, 'a dangerous pattern cannot hang the server');
done('form-submit');
