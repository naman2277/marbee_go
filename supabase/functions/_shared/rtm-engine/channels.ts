// Channel content specs (D-045, spec §5.2/§7). Pure TypeScript: which fields a template has per channel,
// how each field is rendered (text / html / url), and checks on the rendered result before handing it to an
// adapter. Adding a channel = one entry here + one adapter; the engine does not change.
import type { FieldModes } from './personalize.ts';
import { evaluateCondition, type Condition, type ConditionRule } from './validate.ts';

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
  /** Single fields that can be shown / hidden by a condition (show_if map). */
  blocks: string[];
};

const s = (v: unknown) => (typeof v === 'string' ? v : '');
const len = (field: string, v: unknown, max: number, required = false): ContentIssue[] => {
  const t = s(v);
  if (required && t.trim() === '') return [{ field, message: `${field} is required` }];
  if ([...t].length > max) return [{ field, message: `${field} is longer than ${max} characters` }];
  return [];
};
const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const list = (v: unknown) => (Array.isArray(v) ? v : []);

// ---------------------------------------------------------------------------------------------- block visibility
// A block (a button, an image, a chip…) can carry `show_if`, a structured condition on payload fields (same shape
// and operators as mapping conditions). Array items carry it on the item; single fields in a `show_if` map keyed by
// field name. Blocks whose condition fails are removed BEFORE personalisation, so their fields are not required.

const COND_OPS = new Set(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'not_contains', 'in', 'exists', 'not_exists']);

/** Keep only a well-formed condition (max 10 rules); anything else = always shown. */
export function cleanCondition(v: unknown): Condition | undefined {
  const c = obj(v);
  const rules = list(c.rules).slice(0, 10).map(obj)
    .filter((r) => typeof r.path === 'string' && /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)*$/.test(r.path) && COND_OPS.has(String(r.op)))
    .map((r) => {
      const rule: ConditionRule = { path: String(r.path), op: r.op as ConditionRule['op'] };
      if (r.op !== 'exists' && r.op !== 'not_exists') {
        rule.value = Array.isArray(r.value) ? r.value.slice(0, 50).map((x) => (typeof x === 'object' ? '' : x))
          : typeof r.value === 'object' && r.value !== null ? '' : r.value ?? '';
      }
      return rule;
    });
  return rules.length ? { match: c.match === 'any' ? 'any' : 'all', rules } : undefined;
}

function showIfMap(v: unknown, keys: string[]): Record<string, Condition> | undefined {
  const out: Record<string, Condition> = {};
  for (const k of keys) { const c = cleanCondition(obj(v)[k]); if (c) out[k] = c; }
  return Object.keys(out).length ? out : undefined;
}

const withShowIf = <T extends Record<string, unknown>>(o: T, raw: Record<string, unknown>): T => {
  const c = cleanCondition(raw.show_if);
  return c ? { ...o, show_if: c } : o;
};

/** Remove hidden blocks for this event and strip every show_if. Pure; returns a new object. */
export function applyVisibility(content: Record<string, unknown>, ctx: VisibilityContext): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const hidden = obj(content.show_if);
  const visible = (c: Condition) => ctx.always === true || evaluateCondition(c, ctx);
  for (const [k, v] of Object.entries(content)) {
    if (k === 'show_if') continue;
    const cond = hidden[k] as Condition | undefined;
    if (cond && !visible(cond)) { out[k] = Array.isArray(v) ? [] : typeof v === 'string' ? '' : v; continue; }
    out[k] = Array.isArray(v)
      ? v.filter((it) => !(it && typeof it === 'object' && (it as Record<string, unknown>).show_if)
          || visible((it as Record<string, unknown>).show_if as Condition))
        .map((it) => {
          if (!it || typeof it !== 'object' || Array.isArray(it)) return it;
          const { show_if: _drop, ...rest } = it as Record<string, unknown>;
          return rest;
        })
      : v;
  }
  return out;
}

/** Content without any show_if (for listing the personalisation variables a template uses). */
export function withoutVisibility(content: Record<string, unknown>): Record<string, unknown> {
  return applyVisibility(content, { payload: {}, always: true });
}

type VisibilityContext = { payload: Record<string, unknown>; event?: Record<string, unknown>; profile?: Record<string, unknown> | null; always?: boolean };

// ---------------------------------------------------------------------------------------------- channels

const webPush: Spec = {
  modes: { click_url: 'url', icon_url: 'url', image_url: 'url', 'actions.*.url': 'url' },
  blocks: ['icon_url', 'image_url'],
  shape: (c) => {
    const out: Record<string, unknown> = {
      title: s(c.title), body: s(c.body), icon_url: s(c.icon_url), image_url: s(c.image_url), click_url: s(c.click_url),
      actions: list(c.actions).slice(0, 2).map((a, i) => withShowIf({ action: `btn_${i + 1}`, title: s(obj(a).title), url: s(obj(a).url) }, obj(a))),
      require_interaction: c.require_interaction === true,
      ttl_seconds: Number.isInteger(c.ttl_seconds) ? Math.min(Math.max(Number(c.ttl_seconds), 60), 2419200) : 86400,
    };
    const sh = showIfMap(c.show_if, ['icon_url', 'image_url']);
    if (sh) out.show_if = sh;
    return out;
  },
  check: (c) => {
    const out = [...len('title', c.title, 120, true), ...len('body', c.body, 400)];
    const actions = list(c.actions) as Record<string, unknown>[];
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
  blocks: [],
  shape: (c) => ({ subject: s(c.subject), preheader: s(c.preheader), from_name: s(c.from_name), html: s(c.html), text: s(c.text) }),
  check: (c) => [...len('subject', c.subject, 200, true), ...len('preheader', c.preheader, 200), ...len('from_name', c.from_name, 80),
    ...len('html', c.html, 100_000, true), ...len('text', c.text, 100_000)],
  example: {
    subject: 'Your booking {{bookingReference}} is confirmed', preheader: 'Flight {{flightNumber}} — see your trip details', from_name: '',
    html: '<h2>Hi {{customerName | default:"there"}},</h2>\n<p>Your booking <b>{{bookingReference}}</b> is confirmed.</p>\n<p>Flight {{flightNumber}} departs on {{departureDate | date:"ddd, D MMM YYYY"}}.</p>',
    text: '',
  },
};

const sms: Spec = {
  modes: {},
  blocks: [],
  shape: (c) => ({ body: s(c.body), sender_id: s(c.sender_id), dlt_template_id: s(c.dlt_template_id) }),
  check: (c) => [...len('body', c.body, 1000, true), ...len('sender_id', c.sender_id, 11)],
  example: { body: 'Payment of {{amount | currency:"INR"}} received. Ref {{paymentId}}.', sender_id: '', dlt_template_id: '' },
};

const whatsapp: Spec = {
  modes: { header_media_url: 'url' },
  blocks: ['header_media_url'],
  shape: (c) => {
    const out: Record<string, unknown> = {
      template_name: s(c.template_name), language: s(c.language) || 'en', header_media_url: s(c.header_media_url),
      variables: list(c.variables).slice(0, 20).map(s),
      button_variables: list(c.button_variables).slice(0, 2).map(s),
    };
    const sh = showIfMap(c.show_if, ['header_media_url']);
    if (sh) out.show_if = sh;
    return out;
  },
  check: (c) => {
    const out = len('template_name', c.template_name, 512, true);
    list(c.variables).forEach((v, i) => out.push(...len(`variables.${i}`, v, 1024, true)));
    list(c.button_variables).forEach((v, i) => out.push(...len(`button_variables.${i}`, v, 2000)));
    return out;
  },
  example: { template_name: 'flight_cancelled', language: 'en', header_media_url: '', variables: ['{{customerName}}', '{{flightNumber}}'], button_variables: [] },
};

const rcs: Spec = {
  modes: { media_url: 'url', 'suggestions.*.url': 'url' },
  blocks: ['media_url'],
  shape: (c) => {
    const out: Record<string, unknown> = {
      format: c.format === 'text' ? 'text' : 'rich_card', title: s(c.title), description: s(c.description), media_url: s(c.media_url),
      suggestions: list(c.suggestions).slice(0, 4).map((x) => {
        const o = obj(x);
        const type = o.type === 'url' ? 'url' : 'reply';
        return withShowIf(type === 'url' ? { type, text: s(o.text), url: s(o.url) } : { type, text: s(o.text) }, o);
      }),
      fallback_text: s(c.fallback_text),
    };
    const sh = showIfMap(c.show_if, ['media_url']);
    if (sh) out.show_if = sh;
    return out;
  },
  check: (c) => {
    const out = [...len('title', c.title, 200), ...len('description', c.description, 2000, true), ...len('fallback_text', c.fallback_text, 1000)];
    (list(c.suggestions) as Record<string, unknown>[]).forEach((x, i) => {
      out.push(...len(`suggestions.${i}.text`, x.text, 25, true));
      if (x.type === 'url' && s(x.url).trim() === '') out.push({ field: `suggestions.${i}.url`, message: 'chip link is required' });
    });
    return out;
  },
  example: {
    format: 'rich_card', title: 'Flight {{flightNumber}} is confirmed', description: 'Hi {{customerName | default:"there"}}, PNR {{bookingReference}}.',
    media_url: '', suggestions: [{ type: 'url', text: 'View booking', url: 'https://example.com/booking/{{bookingReference}}' }], fallback_text: '',
  },
};

const appPush: Spec = {
  modes: { image_url: 'url' },
  blocks: ['image_url'],
  shape: (c) => {
    const out: Record<string, unknown> = { title: s(c.title), body: s(c.body), image_url: s(c.image_url), deep_link: s(c.deep_link) };
    const sh = showIfMap(c.show_if, ['image_url']);
    if (sh) out.show_if = sh;
    return out;
  },
  check: (c) => [...len('title', c.title, 65), ...len('body', c.body, 240, true), ...len('deep_link', c.deep_link, 2000)],
  example: { title: 'Booking confirmed', body: 'Hi {{customerName | default:"there"}}, flight {{flightNumber}} is confirmed.', image_url: '', deep_link: '' },
};

export const CHANNEL_SPECS: Record<Channel, Spec> = {
  web_push: webPush, email, sms, whatsapp, rcs, app_push: appPush,
};

export function isChannel(x: unknown): x is Channel {
  return typeof x === 'string' && (CHANNELS as string[]).includes(x);
}
