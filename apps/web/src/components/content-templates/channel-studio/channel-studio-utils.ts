/**
 * Shared helpers for the multi-channel message studios (WhatsApp / RCS / SMS /
 * Web Push). Kept framework-free so both the composers and the device previews
 * can use them.
 */

// Unified lifecycle status lives in lib/content-templates so the list page and
// every studio agree. Re-exported here for the channel-studio components.
import { TEMPLATE_STATUS_FLOW, normalizeTemplateStatus } from '@/lib/content-templates';
import { fillSampleTokens, tokenNames } from '@/lib/template-tokens';

export { smsSegmentInfo, type SmsSegmentInfo } from '@/lib/sms-segments';

export {
  TEMPLATE_STATUS_FLOW,
  normalizeTemplateStatus,
  templateStatusMeta,
  type TemplateStatus,
} from '@/lib/content-templates';

export function statusIndex(status: string | undefined): number {
  const norm = normalizeTemplateStatus(status);
  const i = TEMPLATE_STATUS_FLOW.findIndex((s) => s.id === norm);
  return i < 0 ? 0 : i;
}

/* ------------------------------------------------------------------ *
 * Personalization — resolve {{ tokens }} against a sample profile so
 * the previews look like a real send. Mirrors the behaviour of the
 * email studio's applyPersonalization but data-driven.
 * ------------------------------------------------------------------ */

export function applyPersonalization(input: string, sample?: Record<string, unknown>): string {
  return fillSampleTokens(input, sample);
}

/** Detect the {{ variables }} referenced by a piece of copy, in order, deduped. */
export const extractVariables = tokenNames;

/** Common merge tags offered in every channel's variable menu. */
export const COMMON_VARIABLE_GROUPS: Array<{ group: string; tags: Array<{ label: string; token: string }> }> = [
  {
    group: 'Contact',
    tags: [
      { label: 'First name', token: '{{first_name}}' },
      { label: 'Last name', token: '{{last_name}}' },
      { label: 'Full name', token: '{{full_name}}' },
      { label: 'City', token: '{{city}}' },
      { label: 'Company', token: '{{company}}' },
    ],
  },
  {
    group: 'Commerce',
    tags: [
      { label: 'Order ID', token: '{{order_id}}' },
      { label: 'Order total', token: '{{order_total}}' },
      { label: 'Discount code', token: '{{discount_code}}' },
      { label: 'Loyalty points', token: '{{loyalty_points}}' },
      { label: 'Loyalty tier', token: '{{loyalty_tier}}' },
    ],
  },
];

/** Insert a token into `value` at [start,end], returning next value + caret. */
export function spliceToken(
  value: string,
  start: number,
  end: number,
  token: string,
): { value: string; caret: number } {
  const needsSpaceBefore = start > 0 && !/\s$/.test(value.slice(0, start));
  const snippet = (needsSpaceBefore ? ' ' : '') + token;
  const next = value.slice(0, start) + snippet + value.slice(end);
  return { value: next, caret: start + snippet.length };
}

/** WhatsApp / RCS lightweight markdown → safe HTML for previews. */
export function waMarkdownToHtml(text: string): string {
  const esc = text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const format = (t: string) =>
    t
      .replace(/\*(?!\s)([^*\n]+?)(?<!\s)\*/g, '<strong>$1</strong>')
      .replace(/(^|[^\p{L}\p{N}_])_(?!\s)([^_\n]+?)(?<!\s)_(?![\p{L}\p{N}_])/gu, '$1<em>$2</em>')
      .replace(/~(?!\s)([^~\n]+?)(?<!\s)~/g, '<s>$1</s>');
  // Monospace text is shown as typed, so nothing inside it is formatted.
  return esc
    .split(/(```[^`]+?```)/)
    .map((part) => (/^```[^`]+```$/.test(part) ? `<code>${part.slice(3, -3)}</code>` : format(part)))
    .join('')
    .replace(/\n/g, '<br/>');
}

export function nowLabel(): string {
  return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
