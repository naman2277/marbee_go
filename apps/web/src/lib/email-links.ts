// Every link and picture of an email, for "Check links" and for replacing pictures inside any block (D-106).
import type { EmailBlock } from './email-builder-types';
import { isSamplePicture } from './email-samples.ts';
import { unsubscribeLinks } from './template-checks.ts';

const unescape = (v: string) => v.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const escape = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const attr = (tag: string, name: string) => { const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag); return m ? unescape(m[1] ?? m[2] ?? m[3] ?? '') : null; };
function setAttr(tag: string, name: string, value: string): string {
  const next = ` ${name}="${escape(value)}"`, at = new RegExp(`\\s${name}\\s*=\\s*(?:"[^"]*"|'[^']*'|[^\\s>]+)`, 'i');
  return at.test(tag) ? tag.replace(at, () => next) : tag.replace(/\s*\/?>$/, (end) => `${next}${end}`);
}
const plain = (html: string) => unescape(html.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ')).replace(/\s+/g, ' ').trim();
/** Comments hold copies for Outlook: not listed, but changed together with the rest. */
const COMMENTS = /<!--[\s\S]*?-->/g;

export type EmailLink = { url: string; name: string };
export function findLinks(html: string): EmailLink[] {
  return [...html.replace(COMMENTS, '').matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)].flatMap((m) => {
    const tag = m[0].slice(0, m[0].indexOf('>') + 1), url = attr(tag, 'href');
    if (url === null) return [];
    const picture = /<img\b[^>]*>/i.exec(m[1]);
    return [{ url: url.trim(), name: plain(m[1]) || (picture && attr(picture[0], 'alt') ? `Picture: ${attr(picture[0], 'alt')}` : picture ? 'Picture' : 'No text') }];
  });
}
export type EmailPicture = { src: string; alt: string };
const IMG = /<img\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi;
export const findPictures = (html: string): EmailPicture[] => [...html.replace(COMMENTS, '').matchAll(IMG)].map((m) => ({ src: attr(m[0], 'src') ?? '', alt: attr(m[0], 'alt') ?? '' }));

// ---- pictures inside one block
/** Where a picture sits in a block's content: a field, or the n-th <img> of an HTML text. */
export type PictureSpot = EmailPicture & { path: Array<string | number>; nth?: number };
const PICTURE_KEYS = /^(src|image|image_url|hero_image|thumbnail_url|logo_url)$/;
/** The field that holds a picture's description. */
const altKey = (key: string) => (key === 'src' ? 'alt' : `${key}_alt`);
const altOf = (o: Record<string, unknown>, key: string) => { const v = [o[altKey(key)], o.alt, o.title].find((x) => typeof x === 'string'); return v === undefined ? '' : plain(String(v)); };
/** Kinds that show a sample picture while the field does not exist yet. */
const EXPECTED: Record<string, string> = { video: 'thumbnail_url', product_card: 'image_url', fashion_hero: 'hero_image', image: 'src' };

export function blockPictures(block: Pick<EmailBlock, 'type' | 'content'>): PictureSpot[] {
  const out: PictureSpot[] = [];
  const walk = (value: unknown, path: Array<string | number>) => {
    if (Array.isArray(value)) value.forEach((v, i) => walk(v, [...path, i]));
    else if (value && typeof value === 'object') {
      const o = value as Record<string, unknown>;
      for (const [k, v] of Object.entries(o)) {
        if (typeof v === 'string' && PICTURE_KEYS.test(k) && !/<\w/.test(v)) out.push({ path: [...path, k], src: v, alt: altOf(o, k) });
        else walk(v, [...path, k]);
      }
    } else if (typeof value === 'string') findPictures(value).forEach((p, nth) => out.push({ ...p, path, nth }));
  };
  walk(block.content, []);
  const key = EXPECTED[block.type];
  if (key && !out.some((p) => p.path.length === 1 && p.path[0] === key)) out.unshift({ path: [key], src: block.type === 'image' ? String(block.content.url ?? '') : '', alt: altOf(block.content as Record<string, unknown>, key) });
  // The same text is kept under several names (text, body, heading); show its pictures once.
  return out.filter((p, i) => p.nth === undefined || out.findIndex((x) => x.nth === p.nth && x.src === p.src && x.path.slice(0, -1).join() === p.path.slice(0, -1).join()) === i);
}

const inHtml = (html: string, nth: number, src: string, alt?: string) => {
  let i = -1;
  // Outlook comments keep their place but are not counted.
  return html.split(/(<!--[\s\S]*?-->)/).map((part) => (part.startsWith('<!--') ? part : part.replace(IMG, (tag) => { i += 1; if (i !== nth) return tag; const t = setAttr(tag, 'src', src); return alt === undefined ? t : setAttr(t, 'alt', alt); }))).join('');
};
export function withPicture(content: EmailBlock['content'], spot: PictureSpot, next: { src: string; alt?: string }): EmailBlock['content'] {
  const old = spot.path.reduce<unknown>((v, k) => (v as Record<string, unknown> | undefined)?.[k as string], content);
  const put = (value: unknown, path: Array<string | number>): unknown => {
    const [key, ...rest] = path;
    if (key === undefined) return spot.nth === undefined ? next.src : inHtml(String(value ?? ''), spot.nth, next.src, next.alt);
    if (Array.isArray(value)) return value.map((v, i) => (i === key ? put(v, rest) : v));
    const o = { ...(value as Record<string, unknown> | undefined) }, was = o[key];
    o[key] = put(was, rest);
    if (!rest.length && spot.nth === undefined) { 
      const k = altKey(String(key));
      if (key === 'src') o.url = next.src;
      // A description that is only the product's title is not stored, so it keeps following the title.
      if (next.alt !== undefined && (key === 'src' || k in o || next.alt !== spot.alt)) o[k] = next.alt;
    }
    // text, body, title and heading are copies of one text
    if (!rest.length && spot.nth !== undefined) for (const k of Object.keys(o)) if (k !== key && o[k] === old) o[k] = o[key];
    return o;
  };
  return put(content, spot.path) as EmailBlock['content'];
}
/** The n-th picture of a whole HTML email. */
export const withPictureInHtml = (html: string, nth: number, next: { src: string; alt?: string }) => inHtml(html, nth, next.src, next.alt);

/** Changes the address of one link in a block (or in an HTML text): in link fields and inside HTML. Links with the same name and address change together. */
export function withAddress<T>(value: T, link: EmailLink, to: string): T {
  const named = replaceAddress(value, link, to, true);
  return JSON.stringify(named) === JSON.stringify(value) ? replaceAddress(value, link, to, false) : named;
}
function replaceAddress<T>(value: T, link: EmailLink, to: string, byName: boolean): T {
  if (typeof value === 'string') return value.replace(/<a\b[^>]*>[\s\S]*?<\/a>/gi, (a) => {
    const [found] = findLinks(a), end = a.indexOf('>') + 1;
    return found && found.url === link.url && (!byName || found.name === link.name) ? setAttr(a.slice(0, end), 'href', to) + a.slice(end) : a;
  }) as T;
  if (Array.isArray(value)) return value.map((v) => replaceAddress(v, link, to, byName)) as T;
  if (!value || typeof value !== 'object') return value;
  const here = !byName || Object.values(value).some((v) => typeof v === 'string' && plain(v) === link.name);
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, here && typeof v === 'string' && /(url|href|link)$/i.test(k) && !PICTURE_KEYS.test(k) && (v.trim() === link.url || (!v.trim() && (!link.url || link.url === '#'))) ? to : replaceAddress(v, link, to, byName)])) as T;
}

// ---- what can be said about an address without opening it
export type Verdict = { state: 'ok' | 'fix' | 'warn' | 'ask'; text: string };   // ask: open it to find out
const TOKEN = /\{\{[^}]*\}\}/;
/** An unsubscribe link that is not Marbee's: it would not take the customer off this workspace's list. */
export const isOtherUnsubscribe = (link: EmailLink) => unsubscribeLinks(`<a href="${escape(link.url)}">${escape(link.name)}</a>`).other.length > 0;
export function judgeLink(link: EmailLink): Verdict {
  const u = link.url, token = /^\{\{\s*([\w.]+)\s*\}\}$/.exec(u)?.[1].toLowerCase();
  if (token === 'unsubscribe_url') return { state: 'ok', text: 'Opens your Marbee unsubscribe page' };
  if (token === 'preferences_url') return { state: 'ok', text: 'Opens your Marbee preference centre' };
  if (token === 'view_in_browser') return { state: 'fix', text: 'Marbee cannot fill in this link yet. Remove it' };
  if (!u || u === '#' || /^https?:\/\/$/i.test(u)) return { state: 'fix', text: 'No address yet' };
  if (isOtherUnsubscribe(link)) return { state: 'fix', text: 'Use {{unsubscribe_url}}, so Marbee knows who unsubscribed' };
  if (/^(mailto:[^\s@]+@[^\s@]+\.[^\s@]+|tel:\+?[\d\s()-]{5,}|sms:\+?\d+)/i.test(u)) return { state: 'ok', text: 'Opens the mail or phone app' };
  if (/^\w+:/.test(u) && !/^https?:/i.test(u)) return { state: 'fix', text: 'This kind of link does not work in emails' };
  if (TOKEN.test(u)) return { state: 'warn', text: 'Different for each customer, so it cannot be checked' };
  if (!/^https?:\/\/[^\s/]+\.[^\s/]+/i.test(u)) return { state: 'fix', text: 'Write the full address, starting with https://' };
  return { state: 'ask', text: 'Not checked yet' };
}
export function judgePicture(p: EmailPicture): Verdict {
  if (!p.src || isSamplePicture(p.src)) return { state: 'fix', text: 'Sample picture. Replace it with your own' };
  if (/^data:/i.test(p.src)) return { state: 'fix', text: 'Gmail and Outlook do not show pictures inside the code. Upload it' };
  if (/^blob:/i.test(p.src)) return { state: 'fix', text: 'Only visible on your computer. Upload it' };
  if (TOKEN.test(p.src)) return { state: 'warn', text: 'Different for each customer, so it cannot be checked' };
  if (!/^https?:\/\/[^\s/]+\.[^\s/]+/i.test(p.src) && !/^https?:\/\/(localhost|127\.0\.0\.1)/i.test(p.src)) return { state: 'fix', text: 'Write the full address, starting with https://' };
  return { state: 'ask', text: 'Not checked yet' };
}
export type ServerFinding = { state: 'ok' | 'broken' | 'unsure'; status?: number; final_url?: string; type?: string; size?: number; note?: string };
export function afterCheck(url: string, r: ServerFinding | undefined, picture?: { alt: string; until?: string | null }): Verdict {
  if (!r) return { state: 'warn', text: 'Could not be checked' };
  if (r.state === 'broken') return { state: 'fix', text: r.note ?? 'Does not work' };
  if (r.state === 'unsure') return { state: 'warn', text: r.note ?? 'Could not be checked' };
  if (picture) {
    if (r.type && !r.type.startsWith('image/')) return { state: 'fix', text: 'This address is not a picture' };
    if (r.type === 'image/svg+xml') return { state: 'fix', text: 'Mail apps do not show SVG pictures. Use PNG or JPG' };
    if (picture.until && Date.parse(picture.until) < Date.now()) return { state: 'warn', text: `Works, but its use-until date (${picture.until.slice(0, 10)}) has passed` };
    if ((r.size ?? 0) > 1_000_000) return { state: 'warn', text: `Works, but it is large (${((r.size ?? 0) / 1_000_000).toFixed(1)} MB). Under 1 MB opens faster` };
    if (!picture.alt.trim()) return { state: 'warn', text: 'Works, but it has no description (alt text)' };
  } else if (/^http:/i.test(url)) return { state: 'warn', text: 'Works, but use https:// so mail apps do not warn' };
  return { state: 'ok', text: r.final_url ? 'Works, and leads to another address' : 'Works' };
}

// ---- picture files
export const PICTURE_TYPES = 'image/png,image/jpeg,image/gif,image/webp';
const MAX = 5 * 1024 * 1024;

/** Refused with a reason, or accepted with hints. width 0: could not be read. */
export function judgeFile(file: { type: string; size: number }, width: number, height: number): { error?: string; hints: string[] } {
  if (!PICTURE_TYPES.split(',').includes(file.type)) return { error: 'Use a PNG, JPG, GIF or WebP picture. Mail apps do not show other kinds.', hints: [] };
  if (file.size > MAX) return { error: `This picture has ${(file.size / 1048576).toFixed(1)} MB. The most is 5 MB.`, hints: [] };
  if (!width) return { error: 'This file is not a picture, or it is damaged.', hints: [] };
  const hints = [`${width} × ${height} pixels, ${file.size < 1048576 ? `${Math.max(1, Math.round(file.size / 1024))} KB` : `${(file.size / 1048576).toFixed(1)} MB`}`];
  if (file.size > 1_000_000) hints.push('Under 1 MB opens faster on phones.');
  if (width < 600) hints.push('Narrower than the email (600 pixels), so it can look blurry when shown at full width.');
  if (file.type === 'image/webp') hints.push('Older Outlook versions do not show WebP. JPG or PNG is safer.');
  return { hints };
}
