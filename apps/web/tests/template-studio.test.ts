// Run: node --test apps/web/tests/template-studio.test.ts
// Template Studio (D-100): channel rules, SMS length, sample values and links.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { smsSegmentInfo } from '../src/lib/sms-segments.ts';
import { fillSampleTokens, hasBrokenToken, tokenNames } from '../src/lib/template-tokens.ts';
import { escapeAttr, isPhone, isUnsafeUrl, isWebUrl, safeImageUrl, safeLinkUrl } from '../src/lib/safe-url.ts';
import { publishBlockers, pushTtlHours, whatsAppButtonProblems } from '../src/lib/template-checks.ts';
import { normalizeWhatsAppContent } from '../src/lib/whatsapp-template-types.ts';

test('SMS: GSM-7 limits, two-unit characters are never split', () => {
  assert.deepEqual([smsSegmentInfo('').segments, smsSegmentInfo('a'.repeat(160)).segments, smsSegmentInfo('a'.repeat(161)).segments], [0, 1, 2]);
  assert.equal(smsSegmentInfo('€').chars, 2);
  assert.equal(smsSegmentInfo('a'.repeat(153 * 2)).segments, 2);
  // 152 letters + € does not fit in 153: the € moves to part 2, so 306 units need 3 parts.
  assert.equal(smsSegmentInfo(`${'a'.repeat(152)}€${'a'.repeat(152)}`).segments, 3);
});

test('SMS: Hindi and emoji use 70 / 67, an emoji counts 2', () => {
  assert.deepEqual([smsSegmentInfo('🎉').chars, smsSegmentInfo('🎉').encoding], [2, 'UCS-2']);
  assert.equal(smsSegmentInfo('न'.repeat(70)).segments, 1);
  assert.equal(smsSegmentInfo('न'.repeat(71)).segments, 2);
  assert.equal(smsSegmentInfo('🎉'.repeat(36)).segments, 2);
  // 33 emoji per part (66 of 67 units), so 67 emoji need 3 parts.
  assert.equal(smsSegmentInfo('🎉'.repeat(67)).segments, 3);
});

test('sample values: both notations, fallbacks, empty values, system dates', () => {
  const now = new Date('2026-12-25T06:00:00Z');
  const s = { first_name: 'Asha', city: '' };
  assert.equal(fillSampleTokens('Hi {{first_name}}', s), 'Hi Asha');
  assert.equal(fillSampleTokens('Hi {{ customer.first_name | default: "there" }}', s), 'Hi Asha');
  assert.equal(fillSampleTokens('From {{city|your city}}', s), 'From your city');
  assert.equal(fillSampleTokens('Hi {{ customer.nickname | default: "friend" }}', s), 'Hi friend');
  assert.equal(fillSampleTokens('{{unknown_thing}}', s), '{{unknown_thing}}');
  assert.equal(fillSampleTokens('{{firstName}}', s), 'Asha');
  assert.equal(fillSampleTokens('{{system.today+7}}', s, { now, tz: 'Asia/Kolkata' }), '1 Jan 2027');
  assert.equal(fillSampleTokens('नमस्ते {{first_name}} 🎉', s), 'नमस्ते Asha 🎉');
  assert.deepEqual(tokenNames('{{a}} {{ b | x }}', undefined, '{{a}}'), ['a', 'b']);
  assert.deepEqual([hasBrokenToken('Hi {{first_name'), hasBrokenToken('Hi {{first_name}}'), hasBrokenToken('a }}')], [true, false, true]);
});

test('links: code links refused, domains completed, tokens kept', () => {
  for (const bad of ['javascript:alert(1)', ' JaVa\nScript:alert(1)', 'data:text/html,x', 'vbscript:x', '\u0001javascript:x', 'blob:https://a/b']) {
    assert.equal(isUnsafeUrl(bad), true, bad);
    assert.equal(safeLinkUrl(bad), '', bad);
  }
  assert.equal(safeLinkUrl('example.com/a'), 'https://example.com/a');
  assert.equal(safeLinkUrl('{{order.tracking_url}}'), '{{order.tracking_url}}');
  assert.equal(safeLinkUrl('mailto:a@b.co'), 'mailto:a@b.co');
  assert.equal(safeLinkUrl('ms-word:x'), '');
  assert.equal(safeImageUrl('data:image/png;base64,AA'), 'data:image/png;base64,AA');
  assert.equal(safeImageUrl('data:text/html,x'), '');
  assert.deepEqual([isWebUrl('https://a.co/{{id}}'), isWebUrl('https://'), isWebUrl('{{x}}'), isWebUrl('{{x}}', { allowTokenOnly: true }), isWebUrl('http://a b.co')], [true, false, false, true, false]);
  assert.equal(escapeAttr('"><script>'), '&quot;&gt;&lt;script&gt;');
  assert.deepEqual([isPhone('+91 98765 43210'), isPhone('123'), isPhone('call me')], [true, false, false]);
});

test('web push: what the worker refuses cannot be published', () => {
  const ok = { title: 'Sale {{first_name|there}}', body: 'x', action_url: 'https://a.co' };
  assert.deepEqual(publishBlockers('web_push', ok), []);
  assert.equal(publishBlockers('web_push', { ...ok, title: ' ' }).length, 1);
  assert.equal(publishBlockers('web_push', { ...ok, title: 'Hi {{first_name' }).length, 1);
  assert.equal(publishBlockers('web_push', { ...ok, icon_url: 'https://a.co/{{x}}.png' }).length, 1);
  assert.equal(publishBlockers('web_push', { ...ok, action_url: 'a.co' }).length, 1);
  assert.equal(publishBlockers('web_push', { ...ok, actions: [{ title: '', url: '' }] }).length, 1);
  assert.deepEqual([pushTtlHours(0), pushTtlHours('x'), pushTtlHours(9999), pushTtlHours(12)], [24, 24, 672, 12]);
});

test('WhatsApp: limits, footer variables, copy-code keeps the format', () => {
  const btn = (type: string) => ({ type, text: 'x', url: 'https://a.co', phone_number: '+919876543210' });
  assert.deepEqual(whatsAppButtonProblems([btn('URL'), btn('URL')]), []);
  assert.equal(whatsAppButtonProblems([btn('URL'), btn('URL'), btn('URL')]).length, 1);
  assert.deepEqual(publishBlockers('whatsapp', { body: 'Hi', category: 'UTILITY', buttons: [btn('PHONE_NUMBER')] }), []);
  assert.equal(publishBlockers('whatsapp', { body: 'Hi', footer: 'Bye {{name}}' }).length, 1);
  assert.equal(normalizeWhatsAppContent({ body: 'x', template_format: 'standard', category: 'MARKETING', buttons: [btn('COPY_CODE')] }).template_format, 'standard');
  assert.equal(normalizeWhatsAppContent({ body: 'x', buttons: [btn('COPY_CODE')] }).template_format, 'authentication');
});

test('SMS, RCS and email blockers', () => {
  assert.equal(publishBlockers('sms', { message: '' }).length, 1);
  assert.deepEqual(publishBlockers('sms', { message: 'नमस्ते' }), []);
  assert.equal(publishBlockers('rcs', { title: 'a', description: '', suggestions: [{ type: 'open_url', text: 'Go', url: 'https://' }] }).length, 1);
  assert.deepEqual(publishBlockers('rcs', { title: 'a', description: '', suggestions: [{ type: 'reply', text: 'Go' }] }), []);
  assert.deepEqual(publishBlockers('email', { subject: 'Hi', html_body: '<p>Hello</p><a href="{{unsubscribe_url}}">Unsubscribe</a>' }), []);
  assert.equal(publishBlockers('email', { subject: '', html_body: '<html><head><title>x</title></head><body> &nbsp;</body></html>' }).length, 3);
  assert.equal(publishBlockers('email', { subject: 'a', html_body: '<a href="{{unsubscribe_url}}">Unsubscribe</a><p>a<img src="blob:http://x/1" alt="a"></p>' }).length, 1);
});

test('look: Inter comes from the app itself, and the studios use its real weights', () => {
  const read = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  assert.doesNotMatch(read('index.html'), /fonts\.(googleapis|gstatic)/);
  assert.match(read('src/index.css'), /url\("\/fonts\/inter-latin\.woff2"\)/);
  for (const f of ['pages/content/TemplatesPage.tsx', 'components/content-templates/channel-studio/ChannelStudio.tsx', 'components/content-templates/LeftModulesDrawer.tsx']) {
    assert.doesNotMatch(read(`src/${f}`), /font-black|font-mono/, f);
  }
});
