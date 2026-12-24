// What ready-made emails use until the author fills in their own: one neutral picture, the workspace's name and an address to complete.
// The publish check (template-checks.ts) looks for these, so a sample cannot reach a customer.
import type { EmailBlock } from './email-builder-types';

/** Written in ready-made content where the company name goes; fillBrand puts the workspace's name there. */
export const SAMPLE_BRAND = 'YourBrand';
export const SAMPLE_ADDRESS = 'Your postal address';

/** A drawn picture inside the email itself, so nothing is loaded from somebody else's server. */
// The words sit at the top, because ready-made emails put a headline over the lower part.
const drawing = (textY: number) => `data:image/svg+xml;base64,${btoa(
  '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="500" viewBox="0 0 800 500"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="#c4b5fd"/><stop offset="1" stop-color="#93c5fd"/></linearGradient></defs>'
  + '<rect width="800" height="500" fill="url(#g)"/><path d="M0 390 210 230l150 110 130-90 310 180v70H0z" fill="#fff" fill-opacity=".45"/><circle cx="590" cy="130" r="46" fill="#fff" fill-opacity=".6"/>'
  + '<text x="400" y="' + textY + '" font-family="Arial,sans-serif" font-size="34" font-weight="700" fill="#4c1d95" text-anchor="middle">Add your picture</text></svg>',
)}`;
export const SAMPLE_IMAGE = drawing(75);
/** Also the first version of the drawing, which emails saved before December 2026 still hold. */
const SAMPLES = [SAMPLE_IMAGE, drawing(455)];
export const isSamplePicture = (src: string) => SAMPLES.includes(src);
export const hasSamplePicture = (html: string) => SAMPLES.some((s) => html.includes(s));

const escapeHtml = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The blocks with the workspace's own company name in them. */
export function fillBrand(blocks: EmailBlock[], company: string | null | undefined): EmailBlock[] {
  const name = String(company ?? '').trim();
  if (!name) return blocks;
  const put = (v: unknown, text: string): unknown =>
    typeof v === 'string' ? v.split(SAMPLE_BRAND).join(text)
      : Array.isArray(v) ? v.map((x) => put(x, text))
        : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, put(x, text)])) : v;
  // Text and HTML blocks hold markup, the others hold plain fields.
  return blocks.map((b) => ({ ...b, content: put(b.content, b.type === 'text' || b.type === 'html' ? escapeHtml(name) : name.replace(/[<>]/g, '')) as EmailBlock['content'] }));
}
