// RTM request shape for the console (D-045, sql/136). One fixed envelope for every event; only `payload` is yours.
// Templates see the request as {{event.*}} — built by the engine's own eventContext(), so the preview is the server.
import { eventContext, type RenderContext } from '@rtm-engine/personalize.ts';

export type RtmRequest = {
  eventName: string; source?: string; eventId?: string; customerId?: string; timestamp?: string; locale?: string;
  email?: string; mobile?: string; token?: string; payload: Record<string, unknown>;
};

/** The fixed fields, in the order the docs show them. `use` = how a template can use it. */
export const REQUEST_FIELDS: { key: keyof RtmRequest; need: 'required' | 'recommended' | 'optional'; text: string; use?: string }[] = [
  { key: 'eventName', need: 'required', text: 'This event’s name, exactly as registered.', use: '{{event.eventName}}' },
  { key: 'source', need: 'optional', text: 'Your source code (Settings → Connect your systems). Checked against the API key.', use: '{{event.source}}' },
  { key: 'eventId', need: 'recommended', text: 'Your unique id for this event. The same id twice is never sent twice.', use: '{{event.eventId}}' },
  { key: 'customerId', need: 'optional', text: 'A Marbee customer id or your own. Optional: real-time messages do not need a customer.', use: '{{event.customerId}}' },
  { key: 'timestamp', need: 'optional', text: 'When it happened, ISO 8601 (e.g. 2026-12-10T10:30:00Z).', use: '{{event.timestamp}}' },
  { key: 'locale', need: 'optional', text: 'Language/region for dates and numbers, e.g. en-IN.', use: '{{event.locale}}' },
  { key: 'email', need: 'optional', text: 'Send email templates mapped to this event here.', use: '{{event.email}}' },
  { key: 'mobile', need: 'optional', text: 'Send WhatsApp / SMS / RCS templates mapped to this event here (with country code).', use: '{{event.mobile}}' },
  { key: 'token', need: 'optional', text: 'Push token from the Marbee SDK: Web Push goes to exactly this browser. Never shown in messages.' },
  { key: 'payload', need: 'required', text: 'Your data. Use it in messages as {{event.payload.fieldName}}.', use: '{{event.payload.…}}' },
];

/** A complete example request around a payload. */
export function exampleRequest(eventName: string, payload: Record<string, unknown>): RtmRequest {
  return {
    eventName: eventName || 'YOUR_EVENT_NAME', source: 'YOUR_SOURCE', eventId: 'ORDER-10045-CONFIRMED', customerId: 'CUST_98765',
    timestamp: '2026-12-10T10:30:00Z', locale: 'en-IN', email: 'customer@example.com', mobile: '+919876543210',
    token: 'PUSH_TOKEN_FROM_MARBEE_SDK', payload,
  };
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** A stored sample → a request. Samples saved before requests existed were just the payload. */
export function asRequest(sample: unknown, eventName = ''): RtmRequest {
  if (!isObj(sample)) return { eventName, payload: {} };
  if (isObj(sample.payload)) {
    const s = (k: string) => (typeof sample[k] === 'string' && sample[k] !== '' ? (sample[k] as string) : undefined);
    return { eventName: s('eventName') ?? eventName, source: s('source'), eventId: s('eventId'), customerId: s('customerId'),
      timestamp: s('timestamp'), locale: s('locale'), email: s('email'), mobile: s('mobile'), token: s('token'), payload: sample.payload };
  }
  return { eventName, payload: sample };
}

/** What a template can reference, rooted at `event` (no token, no older aliases) — feeds the field picker. */
export function requestFields(r: RtmRequest): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of REQUEST_FIELDS) if (f.use && r[f.key] !== undefined) out[f.key] = r[f.key];
  return { event: out };
}

/** The exact context the server renders with (process.ts builds the same through eventContext). */
export function previewContext(r: RtmRequest, timezone?: string, locale?: string): RenderContext {
  return {
    payload: r.payload,
    event: eventContext({ eventName: r.eventName, eventId: r.eventId ?? 'EVT_PREVIEW', source: r.source, customerId: r.customerId,
      timestamp: r.timestamp ?? new Date().toISOString(), locale: r.locale, email: r.email, mobile: r.mobile, payload: r.payload }),
    timezone, locale,
  };
}

/** Older templates wrote {{customerName}} / {{payload.x}} / {{event.name}}: map to the event.* path the picker shows. */
export function canonicalPath(p: string): string {
  if (p === 'event.name') return 'event.eventName';
  if (p === 'event.id') return 'event.eventId';
  if (p.startsWith('event.')) return p;
  if (p.startsWith('payload.')) return `event.${p}`;
  if (p.startsWith('profile.')) return p;
  return `event.payload.${p}`;
}
