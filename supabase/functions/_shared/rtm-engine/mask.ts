// PII masking for RTM logs (D-045, spec §6.1). Pure TypeScript.
import type { SchemaField } from './validate.ts';

const MASK_EMAIL_RE = /^([^\s@]+)@([^\s@]+)$/;

export function maskEmail(s: string): string {
  const m = s.trim().match(MASK_EMAIL_RE);
  if (!m) return maskText(s);
  const local = m[1];
  return `${local.slice(0, Math.min(2, local.length))}***@${m[2]}`;
}

export function maskPhone(s: string): string {
  const d = s.replace(/\D/g, '');
  if (d.length < 6) return '***';
  return `${d.slice(0, 2)}${'*'.repeat(d.length - 4)}${d.slice(-2)}`;
}

export function maskText(s: string): string {
  const t = String(s);
  if (t.length <= 2) return '***';
  return `${t[0]}***${t[t.length - 1]}`;
}

const looksEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim());
const looksPhone = (s: string) => /^\+?[0-9][0-9 \-()]{7,19}$/.test(s.trim()) && s.replace(/\D/g, '').length >= 8;
const PII_WORDS = new Set(['email', 'mobile', 'phone', 'msisdn', 'passport', 'aadhaar', 'pan', 'dob', 'address', 'ssn']);
const NAME_KEY = /^(first|last|full|customer|passenger|guest|user|contact)?_?name$/i;
function isPiiKey(key: string): boolean {
  if (NAME_KEY.test(key)) return true;
  const words = key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9]+/);
  return words.some((w) => PII_WORDS.has(w));
}

function maskValue(v: unknown): unknown {
  if (typeof v === 'string') return looksEmail(v) ? maskEmail(v) : looksPhone(v) ? maskPhone(v) : maskText(v);
  if (typeof v === 'number') return '***';
  if (Array.isArray(v)) return v.map(maskValue);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, maskValue(x)]));
  return v;
}

/**
 * Copy of a payload safe for logs: fields flagged `pii` in the event schema, keys that look like contact
 * details, and any string value that looks like an email or phone number are masked.
 */
export function maskPayload(payload: Record<string, unknown>, schema: SchemaField[] = []): Record<string, unknown> {
  const piiPaths = new Set(schema.filter((f) => f.pii).map((f) => f.path));
  const go = (v: unknown, path: string, key: string): unknown => {
    if (piiPaths.has(path) || (key && isPiiKey(key))) return maskValue(v);
    if (typeof v === 'string') return looksEmail(v) ? maskEmail(v) : looksPhone(v) ? maskPhone(v) : v;
    if (Array.isArray(v)) return v.map((x, i) => go(x, `${path}.${i}`, ''));
    if (v && typeof v === 'object') {
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, go(x, path ? `${path}.${k}` : k, k)]));
    }
    return v;
  };
  return go(payload, '', '') as Record<string, unknown>;
}

/** Short masked label for a recipient (activity log). */
export function maskRecipient(r: { customerRef?: string | null; email?: string | null; mobile?: string | null; token?: string | null }): string {
  if (r.customerRef) return r.customerRef.length > 6 ? `…${r.customerRef.slice(-4)}` : maskText(r.customerRef);
  if (r.email) return maskEmail(r.email);
  if (r.mobile) return maskPhone(r.mobile);
  if (r.token) return `push token …${r.token.slice(-4)}`;
  return 'unknown';
}

