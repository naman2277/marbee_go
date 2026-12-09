// Channel content specs (D-045, spec §5.2/§7). Pure TypeScript: which fields a template has per channel,
// how each field is rendered (text / html / url), and checks on the rendered result before handing it to an
// adapter. Adding a channel = one entry here + one adapter; the engine does not change.
import type { FieldModes } from './personalize.ts';

export type Channel = 'web_push' | 'email' | 'sms' | 'whatsapp' | 'rcs' | 'app_push';
export const CHANNELS: Channel[] = ['web_push', 'email', 'sms', 'whatsapp', 'rcs', 'app_push'];

export const CHANNEL_LABEL: Record<Channel, string> = {
  web_push: 'Web Push', email: 'Email', sms: 'SMS', whatsapp: 'WhatsApp', rcs: 'RCS', app_push: 'App Push',
};

/** Channels whose adapter really sends today (Phase 1). Everything else fails honestly with CHANNEL_NOT_CONFIGURED. */
export const LIVE_CHANNELS: Channel[] = ['web_push'];

export type ContentIssue = { field: string; message: string };

type Spec = {
  modes: FieldModes;
  /** Validate RENDERED content. */
  check: (c: Record<string, unknown>) => ContentIssue[];
  /** Normalise stored template content to the channel shape (drops unknown keys). */
  shape: (c: Record<string, unknown>) => Record<string, unknown>;
  example: Record<string, unknown>;
};

const s = (v: unknown) => (typeof v === 'string' ? v : '');
const len = (field: string, v: unknown, max: number, required = false): ContentIssue[] => {
  const t = s(v);
  if (required && t.trim() === '') return [{ field, message: `${field} is required` }];
  if ([...t].length > max) return [{ field, message: `${field} is longer than ${max} characters` }];
  return [];
};

const webPush: Spec = {
  modes: { click_url: 'url', icon_url: 'url', image_url: 'url', 'actions.*.url': 'url' },
  shape: (c) => ({
    title: s(c.title), body: s(c.body), icon_url: s(c.icon_url), image_url: s(c.image_url), click_url: s(c.click_url),
    actions: (Array.isArray(c.actions) ? c.actions : []).slice(0, 2).map((a, i) => {
      const o = (a && typeof a === 'object' ? a : {}) as Record<string, unknown>;
      return { action: `btn_${i + 1}`, title: s(o.title), url: s(o.url) };
    }),
    require_interaction: c.require_interaction === true,
    ttl_seconds: Number.isInteger(c.ttl_seconds) ? Math.min(Math.max(Number(c.ttl_seconds), 60), 2419200) : 86400,
  }),
  check: (c) => {
    const out = [...len('title', c.title, 120, true), ...len('body', c.body, 400)];
    const actions = Array.isArray(c.actions) ? c.actions as Record<string, unknown>[] : [];
    if (actions.length > 2) out.push({ field: 'actions', message: 'at most 2 buttons' });
    actions.forEach((a, i) => {
      out.push(...len(`actions.${i}.title`, a.title, 40, true));
      if (s(a.url).trim() === '') out.push({ field: `actions.${i}.url`, message: 'button link is required' });
    });
    return out;
  },
  example: {
    title: 'Booking confirmed: {{flightNumber}} {{origin}} → {{destination}}',
    body: 'Hi {{customerName | default:"there"}}, PNR {{bookingReference}}. Departs {{departureDate | date:"ddd, D MMM"}} at {{departureTime | time:"h:mm A"}}.',
    click_url: 'https://example.com/booking/{{bookingReference}}',
    icon_url: '', image_url: '', actions: [],
  },
};

const email: Spec = {
  modes: { html: 'html' },
  shape: (c) => ({ subject: s(c.subject), preheader: s(c.preheader), html: s(c.html), text: s(c.text) }),
  check: (c) => [...len('subject', c.subject, 200, true), ...len('preheader', c.preheader, 200), ...len('html', c.html, 100_000, true)],
  example: { subject: 'Your booking {{bookingReference}} is confirmed', preheader: '', html: '<p>Hi {{customerName}},</p>', text: '' },
};

const sms: Spec = {
  modes: {},
  shape: (c) => ({ body: s(c.body), dlt_template_id: s(c.dlt_template_id) }),
  check: (c) => len('body', c.body, 1000, true),
  example: { body: 'Payment of {{amount | currency:"INR"}} received. Ref {{paymentId}}.', dlt_template_id: '' },
};

const whatsapp: Spec = {
  modes: {},
  shape: (c) => ({
    template_name: s(c.template_name), language: s(c.language) || 'en',
    variables: (Array.isArray(c.variables) ? c.variables : []).slice(0, 20).map(s),
  }),
  check: (c) => {
    const out = len('template_name', c.template_name, 512, true);
    (Array.isArray(c.variables) ? c.variables : []).forEach((v, i) => out.push(...len(`variables.${i}`, v, 1024, true)));
    return out;
  },
  example: { template_name: 'flight_cancelled', language: 'en', variables: ['{{customerName}}', '{{flightNumber}}'] },
};

const generic: Spec = {
  modes: {},
  shape: (c) => ({ title: s(c.title), body: s(c.body) }),
  check: (c) => [...len('title', c.title, 120), ...len('body', c.body, 1000, true)],
  example: { title: '', body: '' },
};

export const CHANNEL_SPECS: Record<Channel, Spec> = {
  web_push: webPush, email, sms, whatsapp, rcs: generic, app_push: generic,
};

export function isChannel(x: unknown): x is Channel {
  return typeof x === 'string' && (CHANNELS as string[]).includes(x);
}
