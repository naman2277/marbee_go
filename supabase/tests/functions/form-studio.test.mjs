// Small rules of the form studio (D-099, second part). Run: node supabase/tests/functions/form-studio.test.mjs
import { dependsOn, draftContent, freeFormName, limitChoice, sameName } from '../../../apps/web/src/lib/form-draft.ts';
import { aiTrouble } from '../../../apps/web/src/lib/form-ai-draft.ts';
import { visitorLimit } from '../../functions/_shared/form-rules.ts';
let bad = 0; const ok = (c, l, got) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${l}${c || got === undefined ? '' : `  got ${JSON.stringify(got)}`}`); if (!c) bad += 1; };
const f = (name, condition = null) => ({ id: name, name, label: name, field_type: 'text', sort_order: 0, required: false, condition });

const mine = { fields: [f('a')], settings: { submit_label: 'Go', security: { captcha: { provider: 'none', off: true }, bot: undefined }, live_version: 1 } };
const stored = { fields: [{ condition: null, required: false, sort_order: 0, name: 'a', label: 'a', id: 'a', field_type: 'text' }], settings: { live_version: 2, published_at: 'now', security: { captcha: { off: true, provider: 'none' } }, submit_label: 'Go' } };
ok(draftContent(mine) === draftContent(stored), 'a saved form comes back with its keys in another order: same content, so undo stays');
ok(draftContent(mine) !== draftContent({ ...mine, settings: { ...mine.settings, submit_label: 'Send' } }), 'a real change is seen');
ok(draftContent({ ...mine, fields: [f('a'), f('b')] }) !== draftContent({ ...mine, fields: [f('b'), f('a')] }), 'the order of the questions counts');

const list = [f('kind'), f('company', { field: 'kind', operator: 'equals', value: 'x' }), f('vat', { field: 'kind', operator: 'is_not_empty' }), f('mail')];
ok(dependsOn(list, 'kind').map((x) => x.name).join() === 'company,vat' && !dependsOn(list, 'mail').length && !dependsOn(list, 'nope').length, 'questions that hang on a question are found');

ok(sameName(' My  Form', 'my form') && !sameName('My form', 'My form 2'), 'names: capitals and spaces do not make a difference');
ok(freeFormName('Contact', ['contact', 'Contact 2']) === 'Contact 3' && freeFormName('Contact', []) === 'Contact', 'a suggested name that is taken gets a number');

ok(limitChoice({}) === 'usual' && limitChoice({ rate_limit_per_minute: 0 }) === 'none', 'limits: nothing saved is the usual limit, 0 is no limit');
ok(limitChoice({ rate_limit_per_hour: 5 }) === 'own' && limitChoice({ rate_limit_per_minute: 0, rate_limit_per_day: 9 }) === 'own' && limitChoice({ rate_limit_per_minute: 3 }) === 'own', 'saved numbers are kept as own numbers');
ok(visitorLimit('none') === 20 && visitorLimit('proof_of_work') === 60, 'the usual limit');

for (const [s, e] of [[500, 'Edge Function returned a non-2xx status code'], [0, 'Cannot reach Edge Function "ai-gateway". Deploy the function and turn OFF "Enforce JWT Verification"'], [404, 'Requested function was not found'], [502, '<html>Bad gateway</html>'], [500, ''], [401, 'Invalid JWT'], [503, 'upstream 503']]) { const t = aiTrouble(s, e); ok(!/edge function|non-2xx|jwt|deploy|[<>{}]|\b[45]\d\d\b/i.test(t) && /try|sign in/i.test(t), `plain words for: ${e || '(nothing)'}`, t); }
ok(/Settings, AI Engine/.test(aiTrouble(503, 'No AI key')) && /credits/.test(aiTrouble(402, 'Not enough credits')), 'a missing key or credits still say what to do');
console.log(bad ? `${bad} FAILED` : 'All passed: form-studio'); process.exit(bad ? 1 : 0);
