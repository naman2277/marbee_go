// Filling {{tokens}} with sample values for previews and tests, in both notations the studios offer:
//   {{first_name}}  {{first_name|there}}  {{system.today+7}}          (messages, sent by the push worker)
//   {{ customer.first_name | default: "there" }}                      (email)
import { SYSTEM_TOKENS, systemValue } from './push-personalization.ts';

const TOKEN =
  /\{\{\s*([A-Za-z0-9_][A-Za-z0-9_.]*)\s*(?:([+-])\s*(\d{1,4}))?\s*(?:\|\s*(?:default\s*:\s*)?("[^"]*"|'[^']*'|[^{}|]*?)\s*)?\}\}/g;

/** Invented values, only ever shown in previews. */
export const SAMPLE_VALUES: Record<string, string> = {
  first_name: 'Alex',
  last_name: 'Morgan',
  full_name: 'Alex Morgan',
  name: 'Alex Morgan',
  email: 'alex.morgan@example.com',
  phone: '+1 555 0100',
  company: 'Northwind',
  city: 'Austin',
  country: 'United States',
  zip: '78701',
  order_id: 'MB-48213',
  'order.id': 'MB-48213',
  order_total: '$128.40',
  'order.total': '$128.40',
  discount_code: 'SAVE20',
  'coupon.code': 'SAVE20',
  loyalty_points: '1,240',
  loyalty_tier: 'Gold',
  tier: 'Gold',
  '1': '482913',
  '2': 'Alex',
};

/** Other names for the same value. */
const ALIASES: Record<string, string> = {
  firstname: 'first_name', fname: 'first_name', lastname: 'last_name', lname: 'last_name', fullname: 'full_name',
  points: 'loyalty_points', orderid: 'order_id', 'order.number': 'order_id', 'order.id': 'order_id', 'order.total': 'order_total',
  discountcode: 'discount_code', promo_code: 'discount_code', coupon: 'discount_code', 'coupon.code': 'discount_code',
  tier: 'loyalty_tier', name: 'full_name', full_name: 'name',
};

function lookup(source: Record<string, unknown> | undefined, key: string): string | undefined {
  if (!source) return undefined;
  const lower = key.toLowerCase();
  const bare = lower.replace(/^(customer|user|recipient|contact)\./, '');
  for (const k of [key, lower, bare, ALIASES[lower], ALIASES[bare]]) {
    if (!k || !(k in source)) continue;
    const v = source[k];
    if (v !== null && v !== undefined && typeof v !== 'object') return String(v);
    return '';
  }
  return undefined;
}

/** `sample` wins over the invented values. A value that is there but empty shows the fallback, as a real send would. */
export function fillSampleTokens(
  text: string,
  sample?: Record<string, unknown>,
  opts: { now?: Date; tz?: string } = {},
): string {
  if (!text || !text.includes('{{')) return text ?? '';
  return text.replace(TOKEN, (all: string, name: string, sign?: string, n?: string, rawFallback?: string) => {
    const fallback = rawFallback?.replace(/^(["'])([\s\S]*)\1$/, '$2');
    const system = name.toLowerCase();
    if ((SYSTEM_TOKENS as readonly string[]).includes(system)) {
      const tz = opts.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
      return systemValue(system, sign ? (sign === '-' ? -1 : 1) * Number(n) : 0, opts.now ?? new Date(), tz);
    }
    const value = lookup(sample, name) ?? (fallback === undefined ? lookup(SAMPLE_VALUES, name) : undefined);
    if (value) return value;
    if (fallback !== undefined) return fallback;
    return value === '' ? '' : all;
  });
}

/** The names used in some texts, in order, without duplicates. */
export function tokenNames(...texts: Array<string | null | undefined>): string[] {
  const names = new Set<string>();
  for (const t of texts) for (const m of (t ?? '').matchAll(/\{\{\s*([^{}|]+?)\s*(?:\|[^{}]*)?\}\}/g)) names.add(m[1].trim());
  return [...names];
}

/** "{{" without its "}}" (or the other way round): it would reach people as typed. */
export function hasBrokenToken(...texts: Array<string | null | undefined>): boolean {
  return texts.some((t) => /\{\{|\}\}/.test((t ?? '').replace(/\{\{[^{}]+\}\}/g, '')));
}
