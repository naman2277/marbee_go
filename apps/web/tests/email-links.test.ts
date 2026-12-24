// Run: node --test apps/web/tests/email-links.test.ts
// Pictures and links of an email (D-106): found, judged and replaced inside any block.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { afterCheck, blockPictures, findLinks, findPictures, judgeFile, judgeLink, judgePicture, withAddress, withPicture, withPictureInHtml } from '../src/lib/email-links.ts';
import { renderBlockHtml } from '../src/lib/email-renderer.ts';
import { SAMPLE_IMAGE, hasSamplePicture, isSamplePicture } from '../src/lib/email-samples.ts';
import { PAGE_DEFAULTS, pageProblem, pagesOf, ruleFor, toggleService } from '../src/lib/preference-pages.ts';

const html = `<!--[if mso]><a href="https://a.test/outlook"><img src="o.png"></a><![endif]--><a class="x" href='https://a.test/?a=1&amp;b=2'>Shop <b>now</b></a><a href="#"><img alt="Shoe" src="https://a.test/1.png"/></a><img src="https://a.test/2.png" title="a > b"><a name="top">no link</a>`;

test('links and pictures of the HTML, without the Outlook copies', () => {
  assert.deepEqual(findLinks(html), [{ url: 'https://a.test/?a=1&b=2', name: 'Shop now' }, { url: '#', name: 'Picture: Shoe' }]);
  assert.deepEqual(findPictures(html).map((p) => [p.src, p.alt]), [['https://a.test/1.png', 'Shoe'], ['https://a.test/2.png', '']]);
});

test('one picture is replaced, the others and the rest of the code stay', () => {
  const out = withPictureInHtml(html, 1, { src: 'https://b.test/n.png?a=1&b="2"', alt: '$& <new>' });
  assert.deepEqual(findPictures(out).map((p) => [p.src, p.alt]), [['https://a.test/1.png', 'Shoe'], ['https://b.test/n.png?a=1&b="2"', '$& <new>']]);
  assert.ok(out.includes('<img src="o.png">') && out.includes('title="a > b"'));
});

test('pictures inside every kind of block', () => {
  const image = { type: 'image', content: { src: 'https://a.test/a.png', url: 'https://a.test/a.png', alt: 'Old' } } as never;
  let [spot] = blockPictures(image);
  assert.deepEqual(withPicture({ src: 'x', url: 'x', alt: 'Old' }, spot, { src: 'n', alt: 'New' }), { src: 'n', url: 'n', alt: 'New' });
  const code = { type: 'html', content: { code: html } } as { type: 'html'; content: Record<string, unknown> };
  assert.equal(blockPictures(code).length, 2);
  assert.match(String(withPicture(code.content, blockPictures(code)[0], { src: 'https://n.test/z.png' }).code), /alt="Shoe" src="https:\/\/n\.test\/z\.png"/);
  const columns = { type: 'columns', content: { columns: [{ width: 50, content: { type: 'text', text: 'Hi' } }, { width: 50, content: { type: 'image', src: 's1', url: 's1' } }] } } as never;
  [spot] = blockPictures(columns);
  const next = withPicture((columns as { content: Record<string, unknown> }).content, spot, { src: 's2', alt: 'A' }) as { columns: Array<{ width: number; content: Record<string, string> }> };
  assert.deepEqual([next.columns[0].content.text, next.columns[1].content.src, next.columns[1].content.url, next.columns[1].width], ['Hi', 's2', 's2', 50]);
  assert.equal(blockPictures({ type: 'product_card', content: { title: 'Shoe' } }).length, 1);
  // a picture field without its own description keeps one next to it
  const hero = { type: 'fashion_hero', content: { hero_image: '' } } as never;
  const set = withPicture({ hero_image: '' }, blockPictures(hero)[0], { src: 'https://a.test/h.png', alt: 'Two bags' });
  assert.deepEqual(set, { hero_image: 'https://a.test/h.png', hero_image_alt: 'Two bags' });
  assert.equal(blockPictures({ type: 'fashion_hero', content: set } as never)[0].alt, 'Two bags');
  assert.match(renderBlockHtml({ id: 'h', type: 'fashion_hero', content: set, styles: {} } as never, {} as never), /alt="Two bags"/);
  // the product's own title is not copied, so it can still change
  const card = { type: 'product_card', content: { title: 'Shoe', image_url: '' } } as never;
  assert.deepEqual(withPicture({ title: 'Shoe', image_url: '' }, blockPictures(card)[0], { src: 's', alt: 'Shoe' }), { title: 'Shoe', image_url: 's' });
  // text, body and heading are copies of one text: shown once, changed together
  const t = '<img src="https://a.test/t.png">', text = { type: 'text', content: { text: t, body: t, heading: t } } as { type: 'text'; content: Record<string, unknown> };
  assert.equal(blockPictures(text).length, 1);
  assert.equal(new Set(Object.values(withPicture(text.content, blockPictures(text)[0], { src: 'https://a.test/u.png' }))).size, 1);
});

test('one link is changed, others with the same address stay', () => {
  const two = '<a href="#">One</a><a href="#">Two</a>';
  assert.equal(withAddress(two, { url: '#', name: 'Two' }, 'https://a.test/?x=$1&y'), '<a href="#">One</a><a href="https://a.test/?x=$1&amp;y">Two</a>');
  assert.deepEqual(withAddress({ items: [{ text: 'Buy', url: '#' }, { text: 'Read', url: '#' }] }, { url: '#', name: 'Read' }, 'https://r.test'), { items: [{ text: 'Buy', url: '#' }, { text: 'Read', url: 'https://r.test' }] });
  assert.deepEqual(withAddress({ text: 'Buy', url: '', image_url: '' }, { url: '#', name: 'Buy' }, 'https://r.test'), { text: 'Buy', url: 'https://r.test', image_url: '' });
});

test('what is said about an address before and after opening it', () => {
  const s = (url: string, name = 'x') => judgeLink({ url, name }).state;
  assert.deepEqual([s('{{unsubscribe_url}}'), s('{{ preferences_url }}'), s('{{view_in_browser}}'), s('#'), s('https://'), s('example.com'), s('javascript:alert(1)'), s('mailto:a@b.co'), s('https://a.test/{{id}}'), s('https://a.test')],
    ['ok', 'ok', 'fix', 'fix', 'fix', 'fix', 'fix', 'ok', 'warn', 'ask']);
  assert.equal(s('https://other.test/leave', 'Unsubscribe'), 'fix');   // never opened, and not Marbee's
  const p = (src: string) => judgePicture({ src, alt: '' }).state;
  assert.deepEqual([p(''), p(SAMPLE_IMAGE), p('data:image/png;base64,AA'), p('https://a.test/a.png')], ['fix', 'fix', 'fix', 'ask']);
  assert.equal(afterCheck('https://a.test', { state: 'broken', note: 'Not found (404)' }).text, 'Not found (404)');
  assert.equal(afterCheck('x', { state: 'ok', type: 'text/html' }, { alt: 'a' }).state, 'fix');
  assert.match(afterCheck('x', { state: 'ok', type: 'image/png' }, { alt: 'a', until: '2020-01-01T00:00:00Z' }).text, /2020-01-01/);
  assert.equal(afterCheck('https://a.test', undefined).state, 'warn');
});

test('the sample picture is found in its new and in its first version', () => {
  const old = `data:image/svg+xml;base64,${btoa(atob(SAMPLE_IMAGE.split(',')[1]).replace('y="75"', 'y="455"'))}`;
  assert.notEqual(old, SAMPLE_IMAGE);
  assert.ok(isSamplePicture(old) && isSamplePicture(SAMPLE_IMAGE) && hasSamplePicture(`<img src="${old}">`) && !hasSamplePicture('<img src="https://a.test/a.png">'));
});

test('picture files: type, size and width', () => {
  assert.match(judgeFile({ type: 'image/svg+xml', size: 10 }, 10, 10).error!, /PNG/);
  assert.match(judgeFile({ type: 'image/png', size: 6 * 1048576 }, 10, 10).error!, /5 MB/);
  assert.match(judgeFile({ type: 'image/png', size: 10 }, 0, 0).error!, /not a picture/);
  assert.equal(judgeFile({ type: 'image/jpeg', size: 90_000 }, 1200, 600).hints.length, 1);
  assert.equal(judgeFile({ type: 'image/webp', size: 2_000_000 }, 300, 100).hints.length, 4);
});

test('page settings: defaults, checks and who sees a subscription', () => {
  const p = pagesOf({ brand: { color: '#112233', company: null }, unsubscribe: { reasons: 'x', ask_email: true }, centre: { fields: [] } });
  assert.deepEqual([p.brand.color, p.brand.company, p.unsubscribe.reasons, p.unsubscribe.ask_email, p.centre.fields], ['#112233', '', PAGE_DEFAULTS.unsubscribe.reasons, true, []]);
  assert.equal(pageProblem(pagesOf(null)), null);
  assert.match(pageProblem(pagesOf({ brand: { privacy_url: 'javascript:alert(1)' } }))!, /https/);
  assert.match(pageProblem(pagesOf({ centre: { services: [{ id: 'a', show: 'conditions', conditions: [] }] } }))!, /condition/);
  assert.equal(ruleFor(pagesOf({ centre: { new_services: 'hidden' } }).centre, 'a').show, 'hidden');
  const c = { channels: { email: false }, services: { a: false }, fields: {} };
  assert.deepEqual(toggleService(c, { channels: [{ channel: 'email', on: false, locked: false, address: null }] }, { id: 'a', channel: 'email' }, true), { channels: { email: true }, services: { a: true }, fields: {} });
  assert.deepEqual(toggleService(c, { channels: [{ channel: 'email', on: false, locked: true, address: null }] }, { id: 'a', channel: 'email' }, true).channels, { email: false });
});
