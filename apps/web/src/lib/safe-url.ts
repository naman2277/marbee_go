// Links typed into templates. Pure (no imports) so the tests can run it.

const TOKEN = /\{\{[^{}]*\}\}/g;
/** Spaces and control characters browsers ignore inside "java\nscript:". */
const squash = (v: string) => v.replace(/[\u0000-\u0020\u007f-\u00a0\u200b-\u200f\u2028\u2029\ufeff]/g, '');

const BLOCKED = /^(?:javascript|vbscript|livescript|data|file|blob|about|view-source|filesystem):/i;

/** True when following the link could run code or read a local file. */
export function isUnsafeUrl(url: string, opts: { allowDataImage?: boolean } = {}): boolean {
  const v = squash(url);
  if (opts.allowDataImage && /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp|svg\+xml)[;,]/i.test(v)) return false;
  return BLOCKED.test(v);
}

/** The link to put in a message: '' when it is unsafe, "https://" added when only a domain was typed. */
export function safeLinkUrl(url: unknown): string {
  const v = String(url ?? '').trim();
  if (!v || isUnsafeUrl(v)) return '';
  if (/^(?:https?:|mailto:|tel:|sms:|#|\/|\{\{|\*\||%)/i.test(v)) return v;
  if (/^[a-z][a-z0-9+.-]*:/i.test(v) && !/^[^/:]+\.[a-z]{2,}:\d+/i.test(v)) return '';
  return /^[^\s/]+\.[^\s/]{2,}/.test(v) ? `https://${v}` : v;
}

/** An image address: like safeLinkUrl, and embedded pictures (data:image/…) are allowed. */
export function safeImageUrl(url: unknown): string {
  const v = String(url ?? '').trim();
  if (!v) return '';
  if (/^data:/i.test(squash(v))) return isUnsafeUrl(v, { allowDataImage: true }) ? '' : v;
  return safeLinkUrl(v);
}

/** A full http(s) address. Personalisation inside the address is fine; `allowTokenOnly` also accepts "{{link}}". */
export function isWebUrl(url: unknown, opts: { allowTokenOnly?: boolean } = {}): boolean {
  const v = String(url ?? '').trim();
  if (!v) return false;
  if (/^\{\{[^{}]*\}\}/.test(v)) return Boolean(opts.allowTokenOnly);
  if (/\s/.test(v.replace(TOKEN, 'x'))) return false;
  try {
    const u = new URL(v.replace(TOKEN, 'x'));
    return (u.protocol === 'https:' || u.protocol === 'http:') && (u.hostname.includes('.') || u.hostname === 'localhost');
  } catch {
    return false;
  }
}

/** International phone number, e.g. +91 98765 43210. */
export function isPhone(v: unknown): boolean {
  const s = String(v ?? '').trim();
  return /^\+?[\d\s().-]+$/.test(s) && s.replace(/\D/g, '').length >= 7 && s.replace(/\D/g, '').length <= 15;
}

/** Text placed inside a double-quoted HTML attribute. "&" is left alone, so "&amp;" already typed stays right. */
export function escapeAttr(v: unknown): string {
  return String(v ?? '').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
