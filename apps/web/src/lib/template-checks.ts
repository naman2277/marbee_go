// Checks shown before a template is published. A failed blocking check stops publishing; the others are advice.
// The Web Push rules match the send worker, so a published template is one it accepts.
import type { ContentChannel, EmailContent, RcsContent, RcsSuggestion, SmsContent, TemplateContent, WebPushContent, WhatsAppContent } from './content-templates';
import { SAMPLE_ADDRESS, SAMPLE_BRAND, SAMPLE_IMAGE } from './email-samples.ts';
import { scanTokens } from './push-personalization.ts';
import { normalizeRcsContent } from './rcs-template-types.ts';
import { isPhone, isUnsafeUrl, isWebUrl } from './safe-url.ts';
import { smsSegmentInfo } from './sms-segments.ts';
import { hasBrokenToken } from './template-tokens.ts';
import { normalizeWhatsAppContent, WHATSAPP_BUTTON_TYPE_OPTIONS } from './whatsapp-template-types.ts';

export type TemplateCheck = { ok: boolean; label: string; blocking?: boolean };

export const PUSH_LIMITS = { title: 60, body: 160, button: 20, buttons: 2, ttlMin: 1, ttlMax: 672 } as const;
const TOKEN_LABEL = 'Personalisation tokens are complete, like {{first_name}}';

/** Email style, {{name | default: "there"}}: a push or message would show the word default and the quotes. */
const EMAIL_STYLE_FALLBACK = /\{\{[^{}|]*\|\s*(?:default\s*:|["'])/i;

const filled = (v: unknown) => String(v ?? '').trim().length > 0;

export function pushTtlHours(v: unknown): number {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n > 0 ? Math.min(Math.max(n, PUSH_LIMITS.ttlMin), PUSH_LIMITS.ttlMax) : 24;
}

function pushChecks(c: WebPushContent): TemplateCheck[] {
  const actions = c.actions ?? [];
  const scan = scanTokens(c.title ?? '', c.body ?? '', c.action_url ?? '');
  const fixed = [c.icon_url, c.image_url, c.badge_url, ...actions.flatMap((a) => [a.title, a.url])];
  const images = [c.icon_url, c.image_url, c.badge_url].filter(filled);
  return [
    { ok: filled(c.title), label: 'Title present', blocking: true },
    { ok: filled(c.body), label: 'Body present' },
    { ok: scan.problems.length === 0, label: scan.problems[0] ?? TOKEN_LABEL, blocking: true },
    { ok: !EMAIL_STYLE_FALLBACK.test(`${c.title ?? ''}${c.body ?? ''}${c.action_url ?? ''}`), label: 'Fallbacks are written like {{first_name|there}}, without default: or quotes', blocking: true },
    { ok: !fixed.some((t) => (t ?? '').includes('{{')), label: 'No personalisation in images and buttons', blocking: true },
    { ok: !filled(c.action_url) || isWebUrl(c.action_url), label: 'Landing URL is a full https:// address', blocking: true },
    { ok: images.every((u) => isWebUrl(u)), label: 'Image addresses are full https:// addresses', blocking: true },
    ...(actions.length
      ? [
          { ok: actions.every((a) => filled(a.title)), label: 'Every button has a label', blocking: true },
          { ok: actions.every((a) => !filled(a.url) || isWebUrl(a.url)), label: 'Button links are full https:// addresses', blocking: true },
        ]
      : []),
    { ok: filled(c.action_url), label: 'Landing URL set' },
    { ok: filled(c.icon_url), label: 'Icon image set' },
  ];
}

function smsChecks(c: SmsContent): TemplateCheck[] {
  const seg = smsSegmentInfo(c.message ?? '');
  return [
    { ok: filled(c.message), label: 'Message not empty', blocking: true },
    { ok: !hasBrokenToken(c.message), label: TOKEN_LABEL, blocking: true },
    { ok: seg.segments <= 1, label: `Single segment (${seg.segments} now)` },
    { ok: /\bstop\b/i.test(c.message ?? ''), label: 'Opt-out language present' },
  ];
}

/** Button kinds used more often than WhatsApp allows, e.g. "Quick reply: 4 of 3". */
export function whatsAppButtonProblems(buttons: WhatsAppContent['buttons']): string[] {
  return WHATSAPP_BUTTON_TYPE_OPTIONS.flatMap((o) => {
    const n = (buttons ?? []).filter((b) => String(b.type).toUpperCase() === o.id).length;
    return o.max !== undefined && n > o.max ? [`${o.label}: ${n} of ${o.max}`] : [];
  });
}

function whatsAppChecks(raw: WhatsAppContent): TemplateCheck[] {
  const c = normalizeWhatsAppContent(raw);
  const cards = c.carousel_cards ?? [];
  const carousel = c.template_format === 'carousel';
  const groups = carousel ? cards.map((x) => x.buttons ?? []) : [c.buttons ?? []];
  const buttons = groups.flat();
  const kind = (b: { type: string }) => String(b.type).toUpperCase();
  const over = groups.flatMap((g) => whatsAppButtonProblems(g));
  const media = carousel ? cards.map((x) => x.header_media_url) : [c.header && !['NONE', 'TEXT'].includes(c.header.format) ? c.header.media_url : ''];
  return [
    { ok: filled(c.body), label: carousel ? 'Intro message present' : 'Body text present', blocking: true },
    { ok: c.body.length <= 1024, label: 'Body within 1024 characters', blocking: true },
    { ok: !hasBrokenToken(c.body, c.header?.text, ...cards.map((x) => x.body), ...buttons.flatMap((b) => [b.text, b.url])), label: TOKEN_LABEL, blocking: true },
    ...(!carousel
      ? [
          { ok: (c.footer ?? '').length <= 60, label: 'Footer within 60 characters', blocking: true },
          { ok: !/\{\{|\}\}/.test(c.footer ?? ''), label: 'No variables in the footer', blocking: true },
        ]
      : [
          { ok: cards.length >= 2 && cards.length <= 10, label: '2 to 10 carousel cards', blocking: true },
          { ok: cards.every((x) => filled(x.body)), label: 'Every card has text', blocking: true },
        ]),
    ...(c.header?.format === 'TEXT' && !carousel ? [{ ok: filled(c.header.text), label: 'Header text present', blocking: true }] : []),
    { ok: media.filter(filled).every((u) => isWebUrl(u)), label: 'Media addresses are full https:// addresses', blocking: true },
    { ok: over.length === 0, label: over.length ? `Too many buttons. ${over[0]}` : 'Buttons within WhatsApp limits', blocking: true },
    ...(buttons.length
      ? [
          { ok: buttons.every((b) => filled(b.text)), label: 'Every button has a label', blocking: true },
          { ok: buttons.every((b) => kind(b) !== 'URL' || isWebUrl(b.url)), label: 'Button links are full https:// addresses', blocking: true },
          { ok: buttons.every((b) => kind(b) !== 'PHONE_NUMBER' || isPhone(b.phone_number)), label: 'Button phone numbers are complete', blocking: true },
        ]
      : []),
    { ok: !!c.category, label: 'Category selected for Meta review' },
  ];
}

const suggestionOk = (s: RcsSuggestion) =>
  s.type === 'open_url' ? isWebUrl(s.url, { allowTokenOnly: true }) : s.type === 'dial' ? isPhone(s.url) : true;

function rcsChecks(raw: RcsContent): TemplateCheck[] {
  const c = normalizeRcsContent(raw);
  const cards = c.carousel_cards ?? [];
  const carousel = c.format === 'carousel';
  const groups = carousel ? cards.map((x) => x.suggestions ?? []) : [c.suggestions ?? []];
  const all = groups.flat();
  const media = carousel ? cards.map((x) => x.media?.url) : c.format === 'rich_card' ? [c.media?.url] : [];
  return [
    carousel
      ? { ok: cards.length >= 2 && cards.length <= 10, label: '2 to 10 carousel cards', blocking: true }
      : { ok: filled(c.format === 'text' ? c.description || c.title : c.title || c.description), label: c.format === 'text' ? 'Message not empty' : 'Card has title or text', blocking: true },
    ...(carousel ? [{ ok: cards.every((x) => filled(x.title) || filled(x.description)), label: 'Every card has title or text', blocking: true }] : []),
    { ok: !hasBrokenToken(c.title, c.description, c.fallback?.text, ...cards.flatMap((x) => [x.title, x.description]), ...all.flatMap((s) => [s.text, s.url])), label: TOKEN_LABEL, blocking: true },
    { ok: groups.every((g) => g.length <= 4), label: 'Max 4 suggestions per card', blocking: true },
    ...(all.length
      ? [
          { ok: all.every((s) => filled(s.text)), label: 'Every suggestion has a label', blocking: true },
          { ok: all.every(suggestionOk), label: 'Suggestion links and phone numbers are complete', blocking: true },
        ]
      : []),
    { ok: media.filter(filled).every((u) => isWebUrl(u, { allowTokenOnly: true })), label: 'Media addresses are full https:// addresses', blocking: true },
    { ok: filled(c.fallback?.text), label: 'SMS fallback text set' },
  ];
}

const MARBEE_UNSUBSCRIBE = /^\s*\{\{\s*unsubscribe_url\s*\}\}\s*$/i;

/**
 * Unsubscribe links in the email: Marbee's own ({{unsubscribe_url}}, filled in for each person when sending),
 * and links that only look like one. Those would not take the person off this workspace's list.
 */
export function unsubscribeLinks(html: string): { marbee: number; other: string[] } {
  let marbee = 0;
  const other: string[] = [];
  for (const m of html.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(m[1]);
    const url = href?.[1] ?? href?.[2] ?? href?.[3] ?? '';
    if (MARBEE_UNSUBSCRIBE.test(url)) marbee += 1;
    else if (/unsub|opt-?out/i.test(url) || /\bunsubscribe\b/i.test(m[2].replace(/<[^>]*>/g, ' '))) other.push(url);
  }
  return { marbee, other };
}

function emailChecks(c: EmailContent): TemplateCheck[] {
  const html = c.html_body ?? '';
  const amp = c.amp_html ?? '';
  const unsubscribe = unsubscribeLinks(html);
  const foreign = [...unsubscribe.other, ...unsubscribeLinks(amp).other];
  const samplePictures = html.includes(SAMPLE_IMAGE);
  const sampleCompany = [SAMPLE_BRAND, SAMPLE_ADDRESS].some((s) => `${c.subject ?? ''}${html}`.includes(s));
  const unfinished = [...html.matchAll(/<a\b[^>]*\bhref\s*=\s*["']\s*(?:#|https?:\/\/)?\s*["']/gi)].length;
  const links = [...html.matchAll(/(?:href|src)\s*=\s*["']([^"']*)["']/gi)].map((m) => m[1]);
  const images = [...html.matchAll(/<img\b[^>]*>/gi)].map((m) => m[0]);
  const withAlt = images.filter((i) => /\balt\s*=\s*(?:"[^"]*[^"\s][^"]*"|'[^']*[^'\s][^']*')/i.test(i)).length;
  const hasContent = filled(html.replace(/<(style|head|title)\b[\s\S]*?<\/\1>/gi, '').replace(/<(?!img)[^>]+>/gi, '').replace(/&nbsp;/g, ' '));
  return [
    { ok: filled(c.subject), label: 'Subject line is set', blocking: true },
    { ok: hasContent, label: 'The email has content', blocking: true },
    { ok: !hasBrokenToken(c.subject, c.preheader, html.replace(/<(style|script)\b[\s\S]*?<\/\1>|<!--[\s\S]*?-->/gi, '')), label: TOKEN_LABEL, blocking: true },
    { ok: !links.some((u) => isUnsafeUrl(u, { allowDataImage: true }) && !/^blob:/i.test(u)), label: 'No unsafe links', blocking: true },
    { ok: !links.some((u) => /^blob:/i.test(u.trim())), label: 'Every image has a permanent address', blocking: true },
    { ok: filled(c.preheader), label: 'Preheader / preview text is set' },
    { ok: filled(c.from_name) && filled(c.from_email), label: 'Sender name and address are set' },
    {
      ok: foreign.length === 0,
      label: foreign.length ? `Unsubscribe links must use Marbee’s {{unsubscribe_url}}, not ${foreign[0].slice(0, 60) || 'an empty link'}` : 'No unsubscribe link of another company',
      blocking: true,
    },
    c.service_message
      ? { ok: true, label: 'Service message: no unsubscribe link needed' }
      : { ok: unsubscribe.marbee > 0, label: unsubscribe.marbee ? 'Marbee unsubscribe link present' : 'Marbee unsubscribe link missing. Add a Footer, or mark it as a service message in Settings', blocking: true },
    { ok: !samplePictures, label: samplePictures ? 'Replace the sample pictures with your own' : 'No sample pictures left', blocking: true },
    { ok: !sampleCompany, label: sampleCompany ? 'Fill in your company name and postal address' : 'No sample company or address left', blocking: true },
    { ok: unfinished === 0, label: unfinished ? `${unfinished} link${unfinished === 1 ? ' has' : 's have'} no address yet` : 'Every link has an address' },
    { ok: withAlt === images.length, label: images.length ? `Alt text on ${withAlt}/${images.length} images` : 'No images to check' },
  ];
}

export function templateChecks(channel: ContentChannel, content: TemplateContent): TemplateCheck[] {
  switch (channel) {
    case 'web_push': return pushChecks(content as WebPushContent);
    case 'sms': return smsChecks(content as SmsContent);
    case 'whatsapp': return whatsAppChecks(content as WhatsAppContent);
    case 'rcs': return rcsChecks(content as RcsContent);
    case 'email': return emailChecks(content as EmailContent);
  }
}

/** The message that stays above the studio until the reasons are gone. */
export const notPublishedText = (problems: string[]) => `Not published. Please fix: ${problems.join(' · ')}.`;

/** What must be fixed before the template can be published. */
export function publishBlockers(channel: ContentChannel, content: TemplateContent): string[] {
  return templateChecks(channel, content).filter((c) => c.blocking && !c.ok).map((c) => c.label);
}
