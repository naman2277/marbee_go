// A visual form as HTML (D-098): the generated code, and the "shown when" script against the server's own rules.
// Run: node supabase/tests/functions/form-html.test.mjs
import vm from 'node:vm';
import { conditionHolds, htmlHasBox, withConsentBox } from '../../functions/_shared/form-rules.ts';
import { addConsentBlock, formToHtml, lostInHtml, SHOW_IF_SCRIPT } from '../../../apps/web/src/lib/form-to-html.ts';
let bad = 0; const ok = (c, l, got) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${l}${c || got === undefined ? '' : `  got ${JSON.stringify(got).slice(0, 600)}`}`); if (!c) bad += 1; };
const f = (name, field_type, more = {}) => ({ id: name, name, label: name, field_type, sort_order: 0, required: false, width: 'full', ...more });
const evil = '"><script>alert(1)</script>';
const fields = [f('email', 'email', { required: true, width: 'half', placeholder: evil }), f('phone', 'phone', { condition: { field: 'email', operator: 'is_not_empty' } }), f('diet', 'select', { options: ['None', evil], default_value: 'None' }), f('days', 'multiselect', { options: ['Mon', 'Tue'], required: true }),
  f('stars', 'rating', { max_value: 3 }), f('src', 'hidden', { default_value: 'ad' }), f('h', 'heading', { label: 'Part <2>' }), f('cv', 'file', { label: 'CV --> x' }), f('terms', 'consent', { placeholder: 'I agree', required: true, default_value: 'true' })];
const html = formToHtml(fields, { submit_label: 'Go & send', banner: { enabled: true, headline: evil, image_url: 'https://x.test/a b").png' }, consent_box: {} });
ok(!html.includes('<script') && !html.includes('b").png'), 'texts of the form cannot become code');
for (const n of ['email', 'phone', 'diet', 'days', 'stars', 'src', 'terms']) ok(html.includes(`name="${n}"`), `question ${n} is in the code`);
ok(lostInHtml(fields).join() === 'CV --> x' && !html.includes('type="file"') && !html.includes('CV -->'), 'file upload is named as lost and its note cannot break out');
ok(html.includes('class="field half"') && html.includes('data-show-if="{&quot;field&quot;:&quot;email&quot;'), 'half width and "shown when" are kept');
ok(!/name="terms"[^>]*checked/.test(html) && !/name="mb_message_consent"[^>]*(checked|required)/.test(html), 'no permission is ticked beforehand');
ok(html.includes('>Go &amp; send</button>') && html.indexOf('mb_message_consent') < html.indexOf('type="submit"') && html.indexOf('mb_message_consent') > html.indexOf('name="terms"'), 'consent box sits right above the button');
const st = { build_mode: 'html', html_content: html };
ok(htmlHasBox(st) && withConsentBox(fields, st, {}, { name: 'Asha' }).at(-1).name === 'mb_message_consent', 'the server finds the box in the generated code');
const added = addConsentBlock('<form><input name="email"><button type="button">x</button><button>Send</button></form>');
ok(htmlHasBox({ html_content: added }) && added.indexOf('consent_text') > added.indexOf('>x<') && added.indexOf('consent_text') < added.indexOf('>Send<'), 'the box can be added to own code, above the send button');
ok(htmlHasBox({ html_content: addConsentBlock('<input name="email">') }), 'also to a fragment without a form');
// the script in the page and the server must agree, or an answer would be asked for and then dropped
const window = { __marbeeCollect: () => ({}) }; vm.runInNewContext(SHOW_IF_SCRIPT, { window, document: { querySelectorAll: () => [], addEventListener() {} }, JSON, Array, String, });
let checked = 0, differ = [];
for (const operator of ['equals', 'not_equals', 'contains', 'is_empty', 'is_not_empty']) for (const value of [undefined, '', 'yes', 'Mon', 'true', ' MON ']) for (const raw of [undefined, '', 'Mon', ' mon', true, false, 'true', ['Mon', 'Tue'], [], 0, 'Monday']) { const c = { field: 'a', operator, value }; checked += 1; if (window.__marbeeHolds(c, { a: raw }) !== conditionHolds(c, { a: raw })) differ.push([operator, value, raw]); }
ok(!differ.length, `${checked} "shown when" cases: page and server agree`, differ);
console.log(bad ? `\n${bad} FAILED in form-html` : '\nAll passed: form-html'); process.exit(bad ? 1 : 0);
