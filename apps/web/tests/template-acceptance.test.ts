// Run: node --test apps/web/tests/template-acceptance.test.ts
// Template Studio, acceptance review of 24 Dec 2026 (D-104): one test per finding.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createServer, type ViteDevServer } from 'vite';
import { publishBlockers, templateChecks } from '../src/lib/template-checks.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
let vite: ViteDevServer;
Object.assign(process.env, { VITE_SUPABASE_URL: 'http://localhost:1', VITE_SUPABASE_ANON_KEY: 'test' }); // nothing is called
before(async () => { vite = await createServer({ root, configFile: false, resolve: { alias: { '@': fileURLToPath(new URL('../src', import.meta.url)).replace(/\\/g, '/') } }, logLevel: 'error', server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true }, appType: 'custom' }); });
after(() => vite.close());

const email = (html_body: string, more = {}) => ({ subject: 'Hello', preheader: 'x', from_name: 'A', from_email: 'a@b.example', html_body, ...more });
const OK_FOOTER = '<p>Hello</p><a href="{{unsubscribe_url}}">Unsubscribe</a>';

test('1. a long name gives way, the status menu and Save & publish stay on screen', () => {
  const src = read('components/content-templates/channel-studio/ChannelStudio.tsx');
  const header = src.slice(src.indexOf('<header'), src.indexOf('</header>'));
  assert.doesNotMatch(header, /lg:flex-none/, 'the name side may shrink on wide screens');
  assert.match(header, /title=\{template\.name\}/, 'the full name shows on hover');
});

test('2. the reasons for a refused publish are kept apart from the message that saving clears', () => {
  const hook = read('components/content-templates/useTemplateDraft.ts');
  assert.match(hook, /const \[refused, setRefused\]/);
  // Only a publish that passes, closing, or fixing the text ends it. Autosave does not.
  assert.equal((hook.match(/setRefused\(false\)/g) ?? []).length, 3);
  assert.match(read('pages/content/TemplateDetailPage.tsx'), /problems\.length > 0 && \(\s*<div role="alert"/);
});

test('3. publishing needs Marbee’s own unsubscribe link, not one that only looks like it', () => {
  const blocked = (html: string, more = {}) => publishBlockers('email', email(html, more)).join(' | ');
  assert.equal(blocked(OK_FOOTER), '');
  assert.equal(blocked("<p>Hi</p><a class=x href='{{ unsubscribe_url }}'>Abmelden</a>"), '');
  assert.match(blocked('<p>Hi</p><a href="https://themyracool.com/unsub">Unsubscribe</a>'), /themyracool\.com/);
  assert.match(blocked(`${OK_FOOTER}<a href="https://other.example/optout">Leave</a>`), /other\.example/, 'also next to a real one');
  assert.match(blocked('<p>Hi</p><a href="*|UNSUB|*">Unsubscribe</a>'), /UNSUB/);
  assert.match(blocked('<p>To unsubscribe, reply to us.</p>'), /missing/);
  assert.match(blocked(`<p>Hi</p><!-- ${OK_FOOTER} -->`), /missing/, 'a link in a comment is no link');
  assert.match(blocked(OK_FOOTER, { amp_html: '<a href="https://other.example/unsub">x</a>' }), /other\.example/);
  assert.equal(blocked('<p>Your receipt</p>', { service_message: true }), '', 'a service message may go without');
  assert.match(blocked('<a href="https://x.example/unsubscribe">Unsubscribe</a>', { service_message: true }), /x\.example/);
});

test('3. sample pictures, company and address stop a publish until they are replaced', async () => {
  const { SAMPLE_ADDRESS, SAMPLE_BRAND, SAMPLE_IMAGE, fillBrand } = await vite.ssrLoadModule('/src/lib/email-samples.ts');
  assert.match(publishBlockers('email', email(`${OK_FOOTER}<img src="${SAMPLE_IMAGE}" alt="x">`)).join(), /Replace the sample pictures/);
  assert.match(publishBlockers('email', email(`${OK_FOOTER}${SAMPLE_ADDRESS}`)).join(), /postal address/);
  const [text, footer] = fillBrand([{ id: 'a', type: 'text', content: { text: `<b>${SAMPLE_BRAND}</b>` } }, { id: 'b', type: 'footer', content: { company: SAMPLE_BRAND } }], 'Tom & <i>Co');
  assert.equal(text.content.text, '<b>Tom &amp; &lt;i&gt;Co</b>');
  assert.equal(footer.content.company, 'Tom & iCo');
});

/** Everything somebody else owns, or that is made up: addresses on the web, companies, streets, phone numbers, people. */
const FOREIGN = /https?:\/\/(?!cdn\.ampproject\.org|www\.w3\.org|schemas?\.|example\.com)[a-z0-9]|themyra|unsplash|logo-ipsum|acme|northwind|contoso|globex|marbee|san francisco|new york|portland|\+\d[\d\s().-]{6,}|[\w.]+@[\w-]+\.\w+|SOC 2|fedex/i;

test('3. every block, module and ready-made email: no foreign link, company, address, phone or picture', async () => {
  const modules = await vite.ssrLoadModule('/src/components/content-templates/email-module-library.tsx');
  const drawer = await vite.ssrLoadModule('/src/components/content-templates/LeftModulesDrawer.tsx');
  const { renderBlocksToHtml, renderBlocksToAmpHtml, renderBlocksToPlainText } = await vite.ssrLoadModule('/src/lib/email-renderer.ts');
  const { PREBUILT_EMAIL_TEMPLATES } = await vite.ssrLoadModule('/src/lib/email-templates-library.ts');
  const { CONTENT_TEMPLATE_LIBRARY } = await vite.ssrLoadModule('/src/lib/content-template-library.generated.ts');
  const { unsubscribeLinks } = await import('../src/lib/template-checks.ts');
  type Set = { name: string; blocks: Array<{ id: string; type: string; content: Record<string, unknown> }> };
  const sets: Set[] = [
    ...modules.EMAIL_MODULE_LIBRARY.flatMap((c: any) => c.modules.map((m: any) => ({ name: `module ${m.id}`, blocks: m.build() }))),
    ...['TITLE', 'PARAGRAPH', 'LIST', 'BUTTON', 'IMAGE', 'DIVIDER', 'SPACER', 'TABLE', 'SOCIAL', 'HTML', 'VIDEO', 'ICONS', 'COUPON', 'COUNTDOWN', 'PRODUCT_CARD', 'TESTIMONIAL', 'FOOTER'].map((id) => ({ name: `block ${id}`, blocks: [drawer.createBlockForTile(id)] })),
    ...PREBUILT_EMAIL_TEMPLATES.map((t: any) => ({ name: `ready-made ${t.id}`, blocks: t.blocks })),
    // a block with nothing filled in uses the defaults of the renderer
    ...['header', 'hero', 'video', 'image', 'product_card', 'social', 'fashion_hero', 'recommendation_grid', 'columns_2', 'columns_3', 'testimonial', 'coupon', 'footer', 'icons'].map((type) => ({ name: `empty ${type}`, blocks: [{ id: 'x', type, content: {} }] })),
  ];
  assert.ok(sets.length > 100, `${sets.length} checked`);
  const wrong: string[] = [];
  for (const s of sets) {
    const html: string = renderBlocksToHtml(s.blocks);
    if (html.length < 200) wrong.push(`${s.name}: empty`);
    for (const out of [html, renderBlocksToAmpHtml(s.blocks), renderBlocksToPlainText(s.blocks), JSON.stringify(s.blocks)]) {
      const hit = FOREIGN.exec(out.replace(/data:image[^"')\s]*/g, ''));
      if (hit) wrong.push(`${s.name}: ${hit[0]}`);
    }
    if (unsubscribeLinks(html).other.length) wrong.push(`${s.name}: ${unsubscribeLinks(html).other[0]}`);
  }
  for (const t of CONTENT_TEMPLATE_LIBRARY) {
    const hit = FOREIGN.exec(JSON.stringify(t.content ?? t));
    if (hit) wrong.push(`${t.channel} ${t.id}: ${hit[0]}`);
  }
  for (const f of ['SmsTemplateBuilder', 'RcsTemplateBuilder', 'WhatsAppTemplateBuilder', 'EmailTemplateBuilder']) if (/https?:\/\/(?:marbee|themyra)/.test(read(`components/content-templates/${f}.tsx`))) wrong.push(f);
  assert.deepEqual([...new Set(wrong)], []);
});

test('3. the ready-made emails have Marbee’s unsubscribe link', async () => {
  const { renderBlocksToHtml } = await vite.ssrLoadModule('/src/lib/email-renderer.ts');
  const { PREBUILT_EMAIL_TEMPLATES } = await vite.ssrLoadModule('/src/lib/email-templates-library.ts');
  for (const t of PREBUILT_EMAIL_TEMPLATES) {
    const c = templateChecks('email', email(renderBlocksToHtml(t.blocks))).map((x) => x.label);
    assert.ok(c.includes('Marbee unsubscribe link present'), t.id);
  }
});

test('4. the test window counts the pictures in the HTML, like the publish check', () => {
  const label = (html: string) => templateChecks('email', email(html)).find((c) => /images/.test(c.label))?.label;
  assert.equal(label('<img src="https://a.example/1.png" alt="a"><IMG src="x"><img alt="" src="y"><table><tr><td><img src="z" alt="b"></td></tr></table>'), 'Alt text on 2/4 images');
  const studio = read('components/content-templates/EmailTemplateStudio.tsx');
  assert.doesNotMatch(studio, /'No images to check'/, 'no second list of checks in the window');
  assert.match(studio, /templateChecks\('email', payloadOf\(doc\)\)/);
});

test('5. email header: buttons and view tabs never shrink into each other', () => {
  const src = read('components/content-templates/EmailTemplateStudio.tsx');
  const header = src.slice(src.indexOf('{/* 1. TOP HEADER'), src.indexOf('{/* 2. BODY CONTENT'));
  assert.match(header, /<div className="flex shrink-0 items-center rounded-lg border border-slate-200 bg-slate-100/);
  assert.match(header, /<div className="flex shrink-0 items-center gap-1\.5">/);
});

test('6. links with the new-tab icon open a new tab', () => {
  const src = read('components/content-templates/TemplateDelivery.tsx');
  const links = [...src.matchAll(/<Link [^>]*>[^<]*<ExternalLink/g)].map((m) => m[0]);
  assert.equal(links.length, 2);
  for (const l of links) assert.match(l, /target="_blank"/);
});

test('6. unsaved changes survive a reload: for the same person and template, once', async () => {
  const { keepForReload, takeAfterReload } = await vite.ssrLoadModule('/src/components/content-templates/useTemplateDraft.ts');
  const m = new Map<string, string>();
  const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
  const kept = { base: { id: 't1', updated_at: '2026-12-24' }, draft: { name: 'A', content: { message: 'new' }, settings: {} } };
  keepForReload(store, 'me', kept);
  assert.equal(takeAfterReload(store, 'someone-else', 't1'), undefined);
  assert.equal(takeAfterReload(store, 'me', 't2'), undefined);
  assert.deepEqual(takeAfterReload(store, 'me', 't1'), kept);
  assert.equal(takeAfterReload(store, 'me', 't1'), undefined, 'used once');
  m.set('marbee.unsaved-template.me.t1', '{broken');
  assert.equal(takeAfterReload(store, 'me', 't1'), undefined);
  assert.doesNotThrow(() => keepForReload({ setItem: () => { throw new Error('full'); } }, 'me', kept));
});

test('7. "Leave without saving?" also offers Save and leave', () => {
  assert.match(read('pages/content/TemplateDetailPage.tsx'), /saveLabel="Save and leave"/);
  assert.match(read('components/audiences/ConfirmDialog.tsx'), /\{onSave && \(/);
});

test('6. a saved change is not offered again later', () => {
  const hook = read('components/content-templates/useTemplateDraft.ts');
  assert.match(hook, /if \(!live\.current\.dirty\) takeAfterReload\(sessionStorage, userId, base\.id\)/);
});

test('coverage: the email step of a campaign keeps the "Service message" mark', () => {
  const src = read('components/channels/SendEmailActivityConfigurator.tsx');
  assert.match(src, /service_message: c\.service_message/);
  assert.match(src, /service_message: config\.service_message/);
});

test('coverage: lists show their bullets or numbers in the email', async () => {
  const { renderBlockHtml, DEFAULT_EMAIL_THEME } = await vite.ssrLoadModule('/src/lib/email-renderer.ts');
  const list = (list_type: string) => renderBlockHtml({ id: 'l', type: 'list', content: { list_type, items: ['One'] }, styles: {} }, DEFAULT_EMAIL_THEME ?? {});
  assert.match(list('bullet'), /<ul style="[^"]*list-style-type:disc/);
  assert.match(list('numbered'), /<ol style="[^"]*list-style-type:decimal/);
});
