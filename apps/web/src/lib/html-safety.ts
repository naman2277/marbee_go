// Removes code that could run from HTML people paste, import or receive from a colleague.
// Two layers use it: templates are cleaned when they are saved, and again whenever they are shown inside Marbee.
// Whole emails are previewed in a sandboxed frame as well, so a miss here still cannot act as the signed-in user.
import { isUnsafeUrl } from './safe-url.ts';

const DROP = 'script,iframe,frame,frameset,object,embed,applet,base,portal,noscript,meta[http-equiv="refresh" i],link[rel="import" i],link[rel="preload" i],link[as="script" i]';
/** Extra for markup placed straight into a Marbee page (the canvas), not into a frame. */
const DROP_INLINE = 'svg,math,style,link,meta,title,form,input,textarea,select,template,dialog,audio,video';
const URL_ATTRS = new Set(['href', 'src', 'action', 'formaction', 'background', 'poster', 'xlink:href', 'cite', 'longdesc', 'lowsrc', 'dynsrc', 'ping', 'data', 'srcset', 'to', 'from', 'values']);
const IMAGE_ATTRS = new Set(['src', 'background', 'poster', 'srcset']);
const BAD_CSS = /expression\s*\(|javascript\s*:|vbscript\s*:|-moz-binding|behavior\s*:/i;

export type CleanResult = { html: string; removed: string[] };

function parse(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

function scrub(root: ParentNode, mode: 'email' | 'amp' | 'inline', keepPosition = false): string[] {
  const removed = new Set<string>();
  const drop = mode === 'inline' ? `${DROP},${DROP_INLINE}` : DROP;
  root.querySelectorAll(drop).forEach((el) => {
    const tag = el.tagName.toLowerCase();
    // AMP needs Google's own scripts and may carry plain data; nothing else.
    if (mode === 'amp' && tag === 'script') {
      const src = el.getAttribute('src');
      if (src ? /^https:\/\/cdn\.ampproject\.org\//.test(src) : /^application\/(ld\+)?json$/i.test(el.getAttribute('type') ?? '')) return;
    }
    if (mode === 'amp' && tag === 'noscript') return;
    if (tag === 'meta' && /refresh/i.test(el.getAttribute('http-equiv') ?? '')) removed.add('page redirect');
    else if (tag !== 'title' && tag !== 'meta') removed.add(tag);
    el.remove();
  });
  root.querySelectorAll('*').forEach((el) => {
    for (const { name, value } of [...el.attributes]) {
      const n = name.toLowerCase();
      if (n.startsWith('on') && !(mode === 'amp' && n === 'on')) {
        removed.add('event code');
        el.removeAttribute(name);
      } else if (n === 'srcdoc') {
        removed.add('embedded page');
        el.removeAttribute(name);
      } else if (URL_ATTRS.has(n) && isUnsafeUrl(value, { allowDataImage: IMAGE_ATTRS.has(n) }) && !/^\s*blob:/i.test(value)) {
        removed.add('unsafe link');
        el.removeAttribute(name);
      } else if (n === 'style' && BAD_CSS.test(value)) {
        removed.add('unsafe style');
        el.removeAttribute(name);
      } else if (n === 'style' && mode === 'inline' && !keepPosition && /position\s*:\s*(fixed|sticky|absolute)/i.test(value)) {
        (el as HTMLElement).style.position = '';
      }
    }
  });
  // What is inside <template> is not part of the page, so the searches above do not see it.
  root.querySelectorAll('template').forEach((el) => scrub(el.content, mode, keepPosition).forEach((r) => removed.add(r)));
  if (mode !== 'inline') {
    root.querySelectorAll('style').forEach((el) => {
      if (BAD_CSS.test(el.textContent ?? '')) {
        removed.add('unsafe style');
        el.remove();
      }
    });
  }
  return [...removed];
}

function clean(html: string, mode: 'email' | 'amp'): CleanResult {
  if (!html || !/[<&]/.test(html)) return { html: html ?? '', removed: [] };
  const removed = new Set<string>();
  let current = html;
  // Cleaning once can join pieces into something new, so repeat until nothing is found.
  for (let i = 0; i < 4; i++) {
    const doc = parse(current);
    const found = scrub(doc, mode);
    if (found.length === 0) return { html: current, removed: [...removed] };
    found.forEach((f) => removed.add(f));
    const whole = /<(?:!doctype|html|head|body)\b/i.test(current);
    const doctype = /^\s*<!doctype[^>]*>/i.exec(current)?.[0].trim();
    current = whole ? `${doctype ? `${doctype}\n` : ''}${doc.documentElement.outerHTML}` : doc.head.innerHTML + doc.body.innerHTML;
  }
  return { html: parse(current).body.textContent ?? '', removed: [...removed] };
}

/** An email document or fragment. Returned exactly as given when there is nothing unsafe in it. */
export const cleanEmailHtml = (html: string): CleanResult => clean(html, 'email');
/** An AMP email. Keeps Google's AMP scripts, which AMP needs. */
export const cleanAmpHtml = (html: string): CleanResult => clean(html, 'amp');

/**
 * Formatted text for a Marbee page (the canvas): text styling, links and images only.
 * `keepPosition` is for a box that clips its content (CSS contain: paint), where overlays cannot cover Marbee.
 */
export function inlineHtml(html: string, opts: { keepPosition?: boolean } = {}): string {
  if (!html || !/[<&]/.test(html)) return html ?? '';
  let current = html;
  for (let i = 0; i < 4; i++) {
    const doc = parse(`<body>${current}</body>`);
    scrub(doc, 'inline', opts.keepPosition);
    const next = doc.body.innerHTML;
    if (next === current) return next;
    current = next;
  }
  return current;
}

type Json = unknown;

/** Cleans every HTML text inside a template's blocks. */
function cleanDeep(value: Json, removed: Set<string>): Json {
  if (typeof value === 'string') {
    if (isUnsafeUrl(value, { allowDataImage: true }) && !/^\s*blob:/i.test(value) && !/^\s*(?:data|about|file)\s*:\s/i.test(value)) {
      removed.add('unsafe link');
      return '';
    }
    if (!/<[a-z!/]/i.test(value)) return value;
    const r = cleanEmailHtml(value);
    r.removed.forEach((x) => removed.add(x));
    return r.html;
  }
  if (Array.isArray(value)) return value.map((v) => cleanDeep(v, removed));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cleanDeep(v, removed)]));
  }
  return value;
}

type EmailLike = { html_body?: string; amp_html?: string; blocks?: unknown; builder_state?: { blocks?: unknown } };

/** An email template ready to save. `removed` names what was taken out, for a notice. */
export function cleanEmailContent<T extends EmailLike>(content: T): { content: T; removed: string[] } {
  const removed = new Set<string>();
  const next = { ...content };
  if (next.html_body) {
    const r = cleanEmailHtml(next.html_body);
    next.html_body = r.html;
    r.removed.forEach((x) => removed.add(x));
  }
  if (next.amp_html) {
    const r = cleanAmpHtml(next.amp_html);
    next.amp_html = r.html;
    r.removed.forEach((x) => removed.add(x));
  }
  if (Array.isArray(next.blocks)) next.blocks = cleanDeep(next.blocks, removed);
  if (Array.isArray(next.builder_state?.blocks)) {
    next.builder_state = { ...next.builder_state, blocks: cleanDeep(next.builder_state.blocks, removed) };
  }
  return { content: removed.size ? next : content, removed: [...removed] };
}
