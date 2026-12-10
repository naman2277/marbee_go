// RTM request + payload validation (D-045, spec §2/§5). Pure TypeScript.
import type { FieldError } from './errors.ts';

export const MAX_BODY_BYTES = 64 * 1024;
export const EVENT_NAME_RE = /^[A-Z][A-Z0-9_]{2,63}$/;
export const SOURCE_CODE_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:\-]{0,127}$/;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;
const PHONE_RE = /^\+?[0-9][0-9 \-()]{5,19}$/;
const ISO_DT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:?\d{2})$/;

export type SchemaFieldType =
  | 'string' | 'number' | 'integer' | 'boolean' | 'date' | 'datetime' | 'time'
  | 'email' | 'phone' | 'url' | 'object' | 'array';

export const SCHEMA_TYPES: SchemaFieldType[] =
  ['string', 'number', 'integer', 'boolean', 'date', 'datetime', 'time', 'email', 'phone', 'url', 'object', 'array'];

export type SchemaField = {
  path: string; // nested with dots: "booking.pnr"
  type: SchemaFieldType;
  required?: boolean;
  pii?: boolean;
  description?: string;
  example?: unknown;
};

export type EventEnvelope = {
  eventName: string;
  source: string | null;
  eventId: string | null;
  customerId: string | null;
  timestamp: string | null;
  locale: string | null;
  /** Direct contacts (optional): Real-time messages need no customer record. */
  email: string | null;
  mobile: string | null;
  /** Device push token (Web Push: the token the Marbee SDK registered in this workspace). Never personalisable. */
  token: string | null;
  payload: Record<string, unknown>;
};

const ENVELOPE_KEYS = new Set(['eventName', 'source', 'eventId', 'customerId', 'timestamp', 'locale', 'email', 'mobile', 'token', 'payload']);
const TOKEN_RE = /^[A-Za-z0-9_.:\-]{20,4096}$/;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Depth/size/forbidden-key check so a payload can't blow up processing or pollute prototypes. */
export function checkJsonShape(v: unknown, path = 'payload', depth = 0, errors: FieldError[] = []): FieldError[] {
  if (errors.length > 20) return errors;
  if (depth > 8) { errors.push({ field: path, message: 'is nested more than 8 levels' }); return errors; }
  if (typeof v === 'string' && v.length > 8000) errors.push({ field: path, message: 'is longer than 8,000 characters' });
  if (Array.isArray(v)) {
    if (v.length > 500) errors.push({ field: path, message: 'has more than 500 items' });
    v.slice(0, 500).forEach((x, i) => checkJsonShape(x, `${path}.${i}`, depth + 1, errors));
  } else if (isObj(v)) {
    const keys = Object.keys(v);
    if (keys.length > 200) errors.push({ field: path, message: 'has more than 200 keys' });
    for (const k of keys.slice(0, 200)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') errors.push({ field: `${path}.${k}`, message: 'is not an allowed key' });
      else checkJsonShape(v[k], `${path}.${k}`, depth + 1, errors);
    }
  }
  return errors;
}

/** Validate the request envelope (brief §2). Unknown top-level keys are refused so typos are visible. */
export function validateEnvelope(body: unknown): { ok: true; value: EventEnvelope } | { ok: false; code: 'MISSING_FIELD' | 'INVALID_FIELD'; errors: FieldError[] } {
  if (!isObj(body)) return { ok: false, code: 'INVALID_FIELD', errors: [{ field: '(body)', message: 'must be a JSON object' }] };
  const errors: FieldError[] = [];
  let missing = false;
  for (const k of Object.keys(body)) if (!ENVELOPE_KEYS.has(k)) errors.push({ field: k, message: 'is not a known field' });

  const str = (k: string, re: RegExp | null, required: boolean, hint: string): string | null => {
    const v = body[k];
    if (v === undefined || v === null || v === '') {
      if (required) { missing = true; errors.push({ field: k, message: 'is required' }); }
      return null;
    }
    if (typeof v !== 'string') { errors.push({ field: k, message: 'must be a string' }); return null; }
    const t = v.trim();
    if (re && !re.test(t)) { errors.push({ field: k, message: hint }); return null; }
    return t;
  };
  const eventName = str('eventName', EVENT_NAME_RE, true, 'must be UPPER_SNAKE_CASE, 3–64 characters');
  const source = str('source', SOURCE_CODE_RE, false, 'must be UPPER_SNAKE_CASE, 2–64 characters');
  const eventId = str('eventId', ID_RE, false, 'must be 1–128 letters, digits or _ . : -');
  const customerId = str('customerId', ID_RE, false, 'must be 1–128 letters, digits or _ . : -');
  const timestamp = str('timestamp', ISO_DT, false, 'must be an ISO 8601 date-time with a time zone, e.g. 2026-12-10T10:30:00Z');
  if (timestamp && isNaN(Date.parse(timestamp))) errors.push({ field: 'timestamp', message: 'is not a real date-time' });
  const locale = str('locale', /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})?$/, false, 'must look like en or en-IN');
  const emailRaw = str('email', EMAIL_RE, false, 'must be an email address');
  const email = emailRaw ? emailRaw.toLowerCase() : null;
  const mobile = str('mobile', PHONE_RE, false, 'must be a phone number, e.g. +919876543210');
  if (mobile && mobile.replace(/\D/g, '').length < 6) errors.push({ field: 'mobile', message: 'must be a phone number, e.g. +919876543210' });
  const token = str('token', TOKEN_RE, false, 'must be the push token from the Marbee SDK (20–4096 letters, digits or _ . : -)');

  let payload: Record<string, unknown> = {};
  if (body.payload === undefined || body.payload === null) { missing = true; errors.push({ field: 'payload', message: 'is required' }); }
  else if (!isObj(body.payload)) errors.push({ field: 'payload', message: 'must be a JSON object' });
  else { payload = body.payload; checkJsonShape(payload, 'payload', 0, errors); }

  if (errors.length) return { ok: false, code: missing ? 'MISSING_FIELD' : 'INVALID_FIELD', errors };
  return { ok: true, value: { eventName: eventName!, source, eventId, customerId, timestamp, locale, email, mobile, token, payload } };
}


export function getPath(root: unknown, path: string): unknown {
  let cur = root;
  for (const p of path.split('.')) {
    if (cur == null || typeof cur !== 'object' || !Object.prototype.hasOwnProperty.call(cur, p)) return undefined;
    cur = (cur as Record<string, unknown>)[p];
  }
  return cur;
}

function typeError(v: unknown, type: SchemaFieldType): string | null {
  switch (type) {
    case 'string': return typeof v === 'string' ? null : 'must be text';
    case 'number': return typeof v === 'number' && isFinite(v) ? null : 'must be a number';
    case 'integer': return Number.isInteger(v) ? null : 'must be a whole number';
    case 'boolean': return typeof v === 'boolean' ? null : 'must be true or false';
    case 'date': {
      const m = typeof v === 'string' && v.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (!m) return 'must be a date like 2026-12-15';
      const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
      return d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] ? null : 'is not a real date';
    }
    case 'datetime': return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(v) && !isNaN(Date.parse(v.replace(' ', 'T'))) ? null : 'must be an ISO date-time';
    case 'time': {
      const m = typeof v === 'string' && v.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
      return m && +m[1] < 24 && +m[2] < 60 ? null : 'must be a time like 08:30';
    }
    case 'email': return typeof v === 'string' && EMAIL_RE.test(v.trim()) ? null : 'must be an email address';
    case 'phone': return typeof v === 'string' && PHONE_RE.test(v.trim()) && v.replace(/\D/g, '').length >= 6 ? null : 'must be a phone number';
    case 'url': return typeof v === 'string' && /^https?:\/\/[^\s]+$/i.test(v) ? null : 'must be an http(s) link';
    case 'object': return isObj(v) ? null : 'must be an object';
    case 'array': return Array.isArray(v) ? null : 'must be a list';
  }
  return null;
}

/** Validate a payload against an event's schema. Extra fields are allowed (forward compatible). */
export function validatePayload(schema: SchemaField[], payload: Record<string, unknown>): FieldError[] {
  const errors: FieldError[] = [];
  for (const f of schema ?? []) {
    if (!f?.path) continue;
    const v = getPath(payload, f.path);
    if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '')) {
      if (f.required) errors.push({ field: `payload.${f.path}`, message: `${f.path} is required` });
      continue;
    }
    const e = typeError(v, f.type);
    if (e) errors.push({ field: `payload.${f.path}`, message: `${f.path} ${e}` });
  }
  return errors;
}

/** Validate a schema definition itself (registry editor + save RPC mirror). */
export function validateSchemaDefinition(schema: unknown): FieldError[] {
  if (!Array.isArray(schema)) return [{ field: 'payload_schema', message: 'must be a list' }];
  const errors: FieldError[] = [];
  const seen = new Set<string>();
  if (schema.length > 200) errors.push({ field: 'payload_schema', message: 'has more than 200 fields' });
  schema.forEach((f, i) => {
    const at = `payload_schema.${i}`;
    if (!isObj(f)) { errors.push({ field: at, message: 'must be an object' }); return; }
    const path = String(f.path ?? '');
    if (!/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z0-9_]+){0,7}$/.test(path)) errors.push({ field: at, message: `"${path}" is not a valid field path` });
    if (seen.has(path)) errors.push({ field: at, message: `${path} is listed twice` });
    seen.add(path);
    if (!SCHEMA_TYPES.includes(f.type as SchemaFieldType)) errors.push({ field: at, message: `${path}: unknown type "${String(f.type)}"` });
  });
  return errors;
}

/** Guess a schema from a sample payload (registry "paste a sample"). */
export function inferSchema(sample: unknown, prefix = ''): SchemaField[] {
  if (!isObj(sample)) return [];
  const out: SchemaField[] = [];
  for (const [k, v] of Object.entries(sample)) {
    const path = prefix ? `${prefix}.${k}` : k;
    let type: SchemaFieldType = 'string';
    if (isObj(v)) { out.push(...inferSchema(v, path)); continue; }
    if (Array.isArray(v)) type = 'array';
    else if (typeof v === 'boolean') type = 'boolean';
    else if (typeof v === 'number') type = Number.isInteger(v) ? 'integer' : 'number';
    else if (typeof v === 'string') {
      if (/^\d{4}-\d{2}-\d{2}$/.test(v)) type = 'date';
      else if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(v)) type = 'datetime';
      else if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(v)) type = 'time';
      else if (EMAIL_RE.test(v)) type = 'email';
      else if (/^https?:\/\//i.test(v)) type = 'url';
      else if (/^\+?\d[\d \-]{7,15}$/.test(v) && /(phone|mobile|msisdn)/i.test(k)) type = 'phone';
    }
    const pii = type === 'email' || type === 'phone' || /(name|email|mobile|phone|address|dob|birth|passport|pan|aadhaar)/i.test(k);
    out.push({ path, type, required: true, pii, example: v });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------- conditions

export type ConditionRule = { path: string; op: 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains' | 'not_contains' | 'in' | 'exists' | 'not_exists'; value?: unknown };
export type Condition = { match?: 'all' | 'any'; rules: ConditionRule[] };

/** Mapping condition against {payload, event, profile}; path roots work like the template engine. */
export function evaluateCondition(cond: Condition | null | undefined, ctx: { payload: Record<string, unknown>; event?: Record<string, unknown>; profile?: Record<string, unknown> | null }): boolean {
  if (!cond || !Array.isArray(cond.rules) || cond.rules.length === 0) return true;
  const val = (path: string) => {
    const [root, ...rest] = path.split('.');
    if (root === 'event') return getPath(ctx.event ?? {}, rest.join('.'));
    if (root === 'profile') return getPath(ctx.profile ?? {}, rest.join('.'));
    if (root === 'payload') return getPath(ctx.payload, rest.join('.'));
    return getPath(ctx.payload, path);
  };
  const test = (r: ConditionRule) => {
    const left = val(String(r.path ?? ''));
    const empty = left === undefined || left === null || left === '';
    switch (r.op) {
      case 'exists': return !empty;
      case 'not_exists': return empty;
      case 'eq': return !empty && String(left) === String(r.value);
      case 'neq': return empty || String(left) !== String(r.value);
      case 'gt': return !empty && Number(left) > Number(r.value);
      case 'gte': return !empty && Number(left) >= Number(r.value);
      case 'lt': return !empty && Number(left) < Number(r.value);
      case 'lte': return !empty && Number(left) <= Number(r.value);
      case 'contains': return !empty && String(left).toLowerCase().includes(String(r.value ?? '').toLowerCase());
      case 'not_contains': return empty || !String(left).toLowerCase().includes(String(r.value ?? '').toLowerCase());
      case 'in': return !empty && Array.isArray(r.value) && r.value.map(String).includes(String(left));
      default: return false; // unknown operator never matches (fail closed)
    }
  };
  return cond.match === 'any' ? cond.rules.some(test) : cond.rules.every(test);
}
