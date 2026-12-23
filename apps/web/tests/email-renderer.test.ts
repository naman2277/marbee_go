// Run: node --test apps/web/tests/email-renderer.test.ts
// Email Studio renderer (D-100): what a saved design becomes when it is sent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buttonColors, countdownParts, renderBlocksToAmpHtml, renderBlocksToHtml, renderBlocksToPlainText } from '../src/lib/email-renderer.ts';
import { DEFAULT_EMAIL_THEME, type EmailBlock } from '../src/lib/email-builder-types.ts';

const block = (type: string, content: Record<string, unknown>, styles: Record<string, unknown> = {}) => ({ id: type, type, content, styles }) as unknown as EmailBlock;
const body = (...b: EmailBlock[]) => { const h = renderBlocksToHtml(b); return h.slice(h.indexOf('<body')); };

test('unsafe links and attribute breaks never reach the email', () => {
  const html = body(
    block('button', { label: 'Buy', url: 'javascript:alert(1)' }),
    block('image', { src: 'https://a.example/x.png"onerror="alert(1)', alt: 'a" onload="x' }),
    block('image', { src: 'data:text/html,<script>1</script>', alt: 'x' }),
    block('social', { links: [{ platform: 'X', url: 'vbscript:x' }] }),
  );
  assert.doesNotMatch(html, /javascript:|vbscript:|data:text/i);
  assert.doesNotMatch(html, /"\s*onerror=|"\s*onload=/i);
});

test('personalisation tokens survive in text and in links', () => {
  const html = body(block('title', { text: 'Hi {{first_name}}' }), block('button', { label: 'Go', url: 'https://shop.example/?c={{customer_id}}' }));
  assert.match(html, /Hi \{\{first_name\}\}/);
  assert.match(html, /c=\{\{customer_id\}\}/);
});

test('Hindi and emoji are kept', () => {
  assert.match(body(block('title', { text: 'नमस्ते 🎉' })), /नमस्ते 🎉/);
});

test('buttons: label or the older text key, old colour key, centred by default', () => {
  assert.match(body(block('button', { text: 'Old label', url: 'https://a.example' })), /Old label/);
  assert.equal(buttonColors({ bg_color: '#123456' } as EmailBlock['styles'], DEFAULT_EMAIL_THEME).button, '#123456');
  assert.match(body(block('button', { label: 'x', url: 'https://a.example' })), /align="center"/);
});

test('the timer shows its real end, never invented digits', () => {
  assert.deepEqual(countdownParts('2026-12-26T18:30').map((p) => p.value), ['26', 'DEC', '18:30']);
  assert.match(renderBlocksToPlainText([block('countdown', { label: 'Sale ends', deadline: '2026-12-26T18:30' })]), /Sale ends\s+26 DEC 18:30/);
  assert.doesNotMatch(body(block('countdown', { label: 'Sale ends' })), /12:45:30/);
});

test('an empty footer invents nothing and keeps the unsubscribe token', () => {
  const html = body(block('footer', { company: 'Test Shop' }));
  assert.match(html, /\{\{unsubscribe_url\}\}/);
  assert.doesNotMatch(html, /Marbee|San Francisco/);
});

test('AMP version uses amp-img only', () => {
  const amp = renderBlocksToAmpHtml([block('image', { src: 'https://a.example/x.png', alt: 'x' })]);
  assert.match(amp, /<amp-img/);
  assert.doesNotMatch(amp, /<img\b/);
});
