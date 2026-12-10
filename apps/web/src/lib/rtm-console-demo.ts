// In-memory RtmApi for the /dev/rtm-console harness only (no sign-in, no database). It runs the same pure
// engine code as the server (validate → plan → personalise → mask) so the screens behave like production;
// sending is simulated (QUEUED → DELIVERED after a few seconds). Never used by the real /real-time route.
import { buildResult } from '@rtm-engine/process.ts';
import { validateEnvelope, validatePayload } from '@rtm-engine/validate.ts';
import { maskPayload } from '@rtm-engine/mask.ts';
import { cidrWidth, isIpAllowed, normalizeCidr } from '@rtm-engine/ip.ts';
import type {
  AuditRow, Channel, ChannelStatus, EventDetail, EventRow, EventStatus, EventTrend, EventType, IngestResponse, Mapping, Overview, PayloadCondition, RtmApi,
  Source, SourceNetwork, TemplateDetail, TemplateSummary, TemplateVersion,
} from './rtm-console';

const T = 'demo-tenant';
const now = () => new Date().toISOString();
const uid = () => crypto.randomUUID();
const ref = (id: string) => `rtm_evt_${id.replace(/-/g, '')}`;
const ME = 'you@demo.marbee';
const CHECKER = 'checker@demo.marbee';

type DemoTemplate = Omit<TemplateDetail, 'self_approval'> & { description: string | null; updated_at: string };

const db = {
  selfApproval: false,
  eventTypes: [] as EventType[],
  templates: [] as DemoTemplate[],
  mappings: [] as Mapping[],
  sources: [] as Source[],
  network: {} as Record<string, SourceNetwork>,
  events: [] as EventDetail[],
  audit: [] as AuditRow[],
  seeded: false,
};

const audit = (action: string, entity: string, entity_id: string | null, detail: Record<string, unknown> = {}) =>
  db.audit.unshift({ at: now(), actor: ME, action, entity, entity_id, detail });

function version(templateId: string, n: number, content: Record<string, unknown>, status: TemplateVersion['approval_status']): TemplateVersion {
  const at = now();
  return {
    id: uid(), template_id: templateId, version: n, content, settings: { timezone: 'Asia/Kolkata', locale: 'en-IN' }, variables: [],
    approval_status: status, change_note: 'Demo seed', created_by: null, created_by_email: ME, created_at: at,
    submitted_by: status === 'draft' ? null : 'me', submitted_by_email: status === 'draft' ? null : ME, submitted_at: status === 'draft' ? null : at,
    reviewed_by: status === 'approved' ? 'checker' : null, reviewed_by_email: status === 'approved' ? CHECKER : null,
    reviewed_at: status === 'approved' ? at : null, review_note: null,
  };
}

const SEED: { name: string; display: string; category: string; schema: EventType['payload_schema']; push: Record<string, unknown>;
  other?: { channel: Channel; name: string; content: Record<string, unknown> }; marketing?: boolean; sample: Record<string, unknown> }[] = [
  {
    name: 'FLIGHT_BOOKING_CONFIRMED', display: 'Flight booking confirmed', category: 'booking',
    schema: [
      { path: 'customerName', type: 'string', required: true, pii: true, example: 'Rahul' },
      { path: 'email', type: 'email', required: false, pii: true, example: 'rahul@example.com' },
      { path: 'mobile', type: 'phone', required: false, pii: true, example: '9876543210' },
      { path: 'bookingReference', type: 'string', required: true, example: 'PNR123456' },
      { path: 'flightNumber', type: 'string', required: true, example: '6E203' },
      { path: 'origin', type: 'string', required: true, example: 'DEL' },
      { path: 'destination', type: 'string', required: true, example: 'BOM' },
      { path: 'departureDate', type: 'date', required: true, example: '2026-12-15' },
      { path: 'departureTime', type: 'time', required: true, example: '08:30' },
    ],
    push: {
      title: 'Booking confirmed: {{flightNumber}} {{origin}} → {{destination}}',
      body: 'Hi {{customerName | default:"there"}}, your PNR is {{bookingReference}}. Departs {{departureDate | date:"ddd, D MMM"}} at {{departureTime | time:"h:mm A"}}.',
      click_url: 'https://www.example.com/manage-booking?pnr={{bookingReference}}',
      actions: [{ title: 'Manage booking', url: 'https://www.example.com/manage-booking?pnr={{bookingReference}}' }],
    },
    other: { channel: 'email', name: 'Flight Booking Confirmation (Email)', content: { subject: 'Booking confirmed — {{flightNumber}}', preheader: 'PNR {{bookingReference}}', html: '<p>Hi {{customerName}},</p>', text: '' } },
    sample: { customerName: 'Rahul', email: 'rahul@example.com', mobile: '9876543210', bookingReference: 'PNR123456', flightNumber: '6E203', origin: 'DEL', destination: 'BOM', departureDate: '2026-12-15', departureTime: '08:30' },
  },
  {
    name: 'FLIGHT_CANCELLED', display: 'Flight cancelled', category: 'booking',
    schema: [
      { path: 'customerName', type: 'string', required: true, pii: true, example: 'Rahul' },
      { path: 'bookingReference', type: 'string', required: true, example: 'PNR123456' },
      { path: 'flightNumber', type: 'string', required: true, example: '6E203' },
      { path: 'departureDate', type: 'date', required: true, example: '2026-12-15' },
      { path: 'refundAmount', type: 'number', required: false, example: 5400 },
    ],
    push: {
      title: 'Flight {{flightNumber}} on {{departureDate | date:"D MMM"}} is cancelled',
      body: 'Sorry{{#if customerName}}, {{customerName}}{{/if}}. {{#if refundAmount}}A refund of {{refundAmount | currency:"INR"}} is on its way.{{else}}Choose a new flight or a refund.{{/if}}',
      click_url: 'https://www.example.com/manage-booking?pnr={{bookingReference}}', actions: [],
    },
    other: { channel: 'whatsapp', name: 'Flight Cancellation Alert (WhatsApp)', content: { template_name: 'flight_cancelled', language: 'en', variables: ['{{customerName}}', '{{flightNumber}}'] } },
    sample: { customerName: 'Rahul', bookingReference: 'PNR123456', flightNumber: '6E203', departureDate: '2026-12-15', refundAmount: 5400 },
  },
  {
    name: 'PAYMENT_SUCCESS', display: 'Payment successful', category: 'payment',
    schema: [
      { path: 'amount', type: 'number', required: true, example: 4599.5 }, { path: 'paymentId', type: 'string', required: true, example: 'PAY_77812' },
      { path: 'customerName', type: 'string', required: false, pii: true, example: 'Rahul' },
    ],
    push: { title: 'Payment received: {{amount | currency:"INR"}}', body: 'Thanks{{#if customerName}}, {{customerName}}{{/if}}! Reference {{paymentId}}.', click_url: 'https://www.example.com/payments/{{paymentId}}', actions: [] },
    other: { channel: 'sms', name: 'Payment Success Notification (SMS)', content: { body: 'Payment of {{amount | currency:"INR"}} received. Ref {{paymentId}}.', dlt_template_id: '' } },
    sample: { amount: 4599.5, paymentId: 'PAY_77812', customerName: 'Rahul' },
  },
  {
    name: 'PAYMENT_FAILED', display: 'Payment failed', category: 'payment',
    schema: [
      { path: 'amount', type: 'number', required: true, example: 4599.5 }, { path: 'paymentId', type: 'string', required: true, example: 'PAY_77813' },
      { path: 'retryUrl', type: 'url', required: true, example: 'https://www.example.com/pay/PAY_77813' },
    ],
    push: { title: 'Payment of {{amount | currency:"INR"}} did not go through', body: 'No money was taken. Tap to try again.', click_url: '{{retryUrl}}', actions: [{ title: 'Try again', url: '{{retryUrl}}' }] },
    sample: { amount: 4599.5, paymentId: 'PAY_77813', retryUrl: 'https://www.example.com/pay/PAY_77813' },
  },
  {
    name: 'CHECKIN_COMPLETED', display: 'Check-in completed', category: 'booking',
    schema: [
      { path: 'customerName', type: 'string', required: true, pii: true, example: 'Rahul' }, { path: 'flightNumber', type: 'string', required: true, example: '6E203' },
      { path: 'seatNumber', type: 'string', required: false, example: '12A' }, { path: 'boardingPassUrl', type: 'url', required: true, example: 'https://www.example.com/bp/PNR123456' },
    ],
    push: { title: "You're checked in for {{flightNumber}}", body: '{{#if seatNumber}}Seat {{seatNumber}}. {{/if}}Your boarding pass is ready, {{customerName}}.', click_url: '{{boardingPassUrl}}', actions: [{ title: 'Boarding pass', url: '{{boardingPassUrl}}' }] },
    sample: { customerName: 'Rahul', flightNumber: '6E203', seatNumber: '12A', boardingPassUrl: 'https://www.example.com/bp/PNR123456' },
  },
  {
    name: 'CART_ABANDONED', display: 'Cart abandoned', category: 'commerce', marketing: true,
    schema: [
      { path: 'customerName', type: 'string', required: false, pii: true, example: 'Rahul' }, { path: 'itemCount', type: 'integer', required: true, example: 2 },
      { path: 'cartValue', type: 'number', required: true, example: 7999 }, { path: 'cartUrl', type: 'url', required: true, example: 'https://www.example.com/cart' },
    ],
    push: { title: 'You left {{itemCount}} item{{#if itemCount > 1}}s{{/if}} in your cart', body: '{{cartValue | currency:"INR"}} waiting for you, {{customerName | default:"friend"}}.', click_url: '{{cartUrl}}', actions: [] },
    sample: { customerName: 'Rahul', itemCount: 2, cartValue: 7999, cartUrl: 'https://www.example.com/cart' },
  },
  {
    name: 'HOTEL_BOOKING_CONFIRMED', display: 'Hotel booking confirmed', category: 'booking',
    schema: [
      { path: 'customerName', type: 'string', required: true, pii: true, example: 'Rahul' }, { path: 'hotel.name', type: 'string', required: true, example: 'Sea View Resort' },
      { path: 'checkIn', type: 'date', required: true, example: '2026-12-20' }, { path: 'nights', type: 'integer', required: true, example: 3 },
      { path: 'confirmationNo', type: 'string', required: true, example: 'HTL-55102' },
    ],
    push: { title: '{{hotel.name}} is booked', body: '{{nights}} night{{#if nights > 1}}s{{/if}} from {{checkIn | date:"ddd, D MMM"}}. Confirmation {{confirmationNo}}.', click_url: 'https://www.example.com/stays/{{confirmationNo}}', actions: [] },
    sample: { customerName: 'Rahul', hotel: { name: 'Sea View Resort' }, checkIn: '2026-12-20', nights: 3, confirmationNo: 'HTL-55102' },
  },
];

export const DEMO_SAMPLES: Record<string, Record<string, unknown>> = Object.fromEntries(SEED.map((s) => [s.name, s.sample]));

function addTemplate(name: string, channel: Channel, category: 'transactional' | 'marketing', content: Record<string, unknown>, approved: boolean, desc: string) {
  const id = uid();
  const v = version(id, 1, content, approved ? 'approved' : 'draft');
  db.templates.push({
    id, name, description: desc, channel, category, status: approved ? 'active' : 'inactive', approved_version_id: approved ? v.id : null,
    latest_version: 1, environment: 'production', versions: [v], updated_at: now(),
  });
  return id;
}

function seed() {
  if (db.seeded) return;
  db.seeded = true;
  db.sources.push({
    id: uid(), code: 'INDIGO_WEBSITE', name: 'Airline website (demo)', description: 'Demo source', status: 'active', allowed_events: null,
    rate_per_second: 50, daily_limit: 1_000_000, created_at: now(),
    keys: [{ id: uid(), label: 'Server', key_prefix: 'mrb_live_Ab12Cd', created_at: now(), last_used_at: now(), expires_at: null, revoked_at: null }],
  });
  db.network[db.sources[0].id] = { can_manage: true, rules: [], rejected: [], recent_ips: [
    { ip: '203.0.113.10', events: 412, last_seen: now(), allowed: true },
    { ip: '203.0.113.11', events: 388, last_seen: new Date(Date.now() - 6 * 60_000).toISOString(), allowed: true },
    { ip: '2001:db8:85a3::8a2e:370:7334', events: 9, last_seen: new Date(Date.now() - 3 * 3600_000).toISOString(), allowed: true },
  ] };
  for (const s of SEED) {
    const etId = uid();
    db.eventTypes.push({
      id: etId, event_name: s.name, display_name: s.display, description: null, category: s.category, payload_schema: s.schema,
      supported_channels: s.other ? ['web_push', s.other.channel] : ['web_push'], status: 'active', created_at: now(), updated_at: now(),
      mapping_count: 0, active_mapping_count: 0, received_7d: 0,
    });
    const pushId = addTemplate(`${s.display} (Web Push)`, 'web_push', s.marketing ? 'marketing' : 'transactional', s.push, true, `Demo: Web Push for ${s.name}`);
    mapTo(etId, s.name, pushId, 10, 'active');
    if (s.other) {
      const oId = addTemplate(s.other.name, s.other.channel, 'transactional', s.other.content, false, 'Demo — channel not live yet');
      mapTo(etId, s.name, oId, 20, 'inactive');
    }
  }
  // a little history so the dashboard is not empty
  const names = ['FLIGHT_BOOKING_CONFIRMED', 'PAYMENT_SUCCESS', 'CHECKIN_COMPLETED', 'FLIGHT_BOOKING_CONFIRMED', 'CART_ABANDONED', 'PAYMENT_FAILED'];
  names.forEach((n, i) => { void ingest({ eventName: n, source: 'INDIGO_WEBSITE', eventId: `EVT_DEMO_${i + 1}`, customerId: i === 4 ? 'CUST_00001' : 'CUST_98765', payload: DEMO_SAMPLES[n] }, false, true); });
  void ingest({ eventName: 'FLIGHT_BOOKING_CONFIRMED', source: 'INDIGO_WEBSITE', eventId: 'EVT_DEMO_BAD', customerId: 'CUST_98765', payload: { ...DEMO_SAMPLES.FLIGHT_BOOKING_CONFIRMED, departureDate: '15/12/2026' } }, false, true);
  void ingest({ eventName: 'LOYALTY_POINTS_EARNED', source: 'INDIGO_WEBSITE', eventId: 'EVT_DEMO_UNK', payload: { points: 120 } }, false, true);
  // a week of background traffic (busier in the day) so trend lines have a shape; timestamps are moved back once processed
  const pool = ['FLIGHT_BOOKING_CONFIRMED', 'PAYMENT_SUCCESS', 'CHECKIN_COMPLETED', 'CART_ABANDONED', 'PAYMENT_FAILED', 'HOTEL_BOOKING_CONFIRMED'].filter((n) => DEMO_SAMPLES[n]);
  const stamps = new Map<string, string>(); const runs: Promise<IngestResponse>[] = []; let n = 0;
  for (let h = 1; h <= 7 * 24; h += 1) {
    const at = Date.now() - h * 3_600_000; const hod = new Date(at).getHours();
    const k = (hod >= 8 && hod <= 22 ? 2 : 0) + ((h * 7) % 5 === 0 ? 1 : 0);
    for (let i = 0; i < k; i += 1) {
      const id = `EVT_HIST_${++n}`; stamps.set(id, new Date(at - i * 600_000).toISOString());
      runs.push(ingest({ eventName: pool[(h + i) % pool.length], source: 'INDIGO_WEBSITE', eventId: id, customerId: n % 3 ? 'CUST_00001' : 'CUST_98765', payload: DEMO_SAMPLES[pool[(h + i) % pool.length]] }, false, true));
    }
  }
  void Promise.all(runs).then(() => {
    for (const e of db.events) {
      const ts = e.external_event_id ? stamps.get(e.external_event_id) : undefined;
      if (!ts) continue;
      e.received_at = ts; if (e.completed_at) e.completed_at = ts; for (const x of e.history) x.at = ts;
      for (const d of e.dispatches) { for (const x of d.history) x.at = ts; if (d.queued_at) d.queued_at = ts; if (d.sent_at) d.sent_at = ts; if (d.delivered_at) d.delivered_at = ts; if (d.failed_at) d.failed_at = ts; }
    }
    db.events.sort((a, b) => b.received_at.localeCompare(a.received_at) || b.id.localeCompare(a.id));
  });
}

/** Same rules as SQL _rtm_payload_match (133). */
function payloadMatch(payload: Record<string, unknown> | null, conds: PayloadCondition[] | undefined): boolean {
  if (!conds?.length) return true;
  if (!payload) return false;
  const num = /^\s*-?[0-9]+(\.[0-9]+)?\s*$/;
  return conds.every((c) => {
    const raw = c.path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), payload);
    const v = raw === undefined || raw === null ? null : typeof raw === 'object' ? JSON.stringify(raw) : String(raw);
    const want = c.value ?? '';
    if (c.op === 'exists') return v !== null;
    if (c.op === 'not_exists') return v === null;
    if (v === null) return false;
    if (c.op === 'eq') return v.toLowerCase() === want.toLowerCase();
    if (c.op === 'neq') return v.toLowerCase() !== want.toLowerCase();
    if (c.op === 'contains') return v.toLowerCase().includes(want.toLowerCase());
    if (!num.test(v) || !num.test(want)) return false;
    const a = Number(v), b = Number(want);
    return c.op === 'gt' ? a > b : c.op === 'gte' ? a >= b : c.op === 'lt' ? a < b : a <= b;
  });
}

function mapTo(etId: string, eventName: string, templateId: string, priority: number, status: 'active' | 'inactive', id = uid()) {
  const t = db.templates.find((x) => x.id === templateId)!;
  db.mappings.push({
    id, event_type_id: etId, event_name: eventName, template_id: templateId, template_name: t.name, channel: t.channel,
    template_status: t.status, approved: Boolean(t.approved_version_id), priority, condition: null, status, updated_at: now(),
  });
  return id;
}

const CUSTOMERS: Record<string, { id: string; first_name: string; last_name: string | null; full_name: string; email: string; mobile: string | null; city: string | null; country: string | null; consent: boolean }> = {
  CUST_98765: { id: 'c-98765', first_name: 'Rahul', last_name: 'Verma', full_name: 'Rahul Verma', email: 'rahul@example.com', mobile: '9876543210', city: 'Delhi', country: 'IN', consent: false },
  CUST_00001: { id: 'c-00001', first_name: 'Asha', last_name: null, full_name: 'Asha', email: 'asha@example.com', mobile: null, city: 'Pune', country: 'IN', consent: true },
};

function finish(e: EventDetail) {
  const live = e.dispatches.filter((d) => d.status !== 'SKIPPED' && d.status !== 'SUPPRESSED'); // suppressed = correct decision, not a failure (SQL 132)
  const ok = live.filter((d) => ['QUEUED', 'SENT', 'DELIVERED'].includes(d.status));
  e.status = live.length === 0 || ok.length === live.length ? 'COMPLETED' : ok.length === 0 ? 'FAILED' : 'PARTIAL';
  e.completed_at = now();
  e.history.push({ stage: e.status, at: now() });
}

async function ingest(body: unknown, isTest: boolean, instant = false): Promise<IngestResponse> {
  const v = validateEnvelope(body);
  if (!v.ok) return { success: false, error: { code: v.code, message: 'The event is invalid', fields: v.errors } };
  const env = v.value;
  const existing = env.eventId ? db.events.find((x) => x.external_event_id === env.eventId && x.status !== 'REJECTED') : null;
  if (existing) return { success: true, status: 'DUPLICATE', eventId: env.eventId!, referenceId: existing.reference_id, message: 'Event already received; not processed again' };
  const id = uid();
  const et = db.eventTypes.find((x) => x.event_name === env.eventName);
  const base: EventDetail = {
    id, reference_id: ref(id), received_at: now(), environment: 'production', event_name: env.eventName, event_type_id: et?.id ?? null,
    external_event_id: env.eventId ?? ref(id), source_code: isTest ? 'CONSOLE_TEST' : env.source, customer_ref: env.customerId,
    customer_id: null, event_ts: env.timestamp, status: 'RECEIVED', error_code: null, error_detail: null, validation: null, attempts: 0,
    next_attempt_at: null, is_test: isTest, history: [{ stage: 'RECEIVED', at: now() }], completed_at: null, can_see_pii: true,
    payload: env.payload, payload_masked: maskPayload(env.payload, et?.payload_schema ?? []), payload_retained: true, dispatches: [],
  };
  const reject = (code: string, message: string, fields?: { field: string; message: string }[]) => {
    base.status = 'REJECTED'; base.error_code = code; base.error_detail = message; base.validation = fields ?? null; base.payload = null;
    base.history.push({ stage: 'REJECTED', at: now(), detail: code });
    db.events.unshift(base);
    return { success: false, error: { code, message, fields } } satisfies IngestResponse;
  };
  if (!et) return reject('EVENT_UNKNOWN', `${env.eventName} is not in the event registry`);
  if (et.status !== 'active') return reject('EVENT_INACTIVE', `${env.eventName} is switched off`);
  const errs = validatePayload(et.payload_schema, env.payload);
  if (errs.length) return reject('PAYLOAD_INVALID', 'Payload does not match the event schema', errs);
  base.history.push({ stage: 'VALIDATED', at: now() });
  db.events.unshift(base);
  et.received_7d += 1;

  const process = () => {
    const cust = env.customerId ? CUSTOMERS[env.customerId] ?? null : null;
    base.status = 'PROCESSING'; base.attempts = 1; base.customer_id = cust?.id ?? null;
    const templates = Object.fromEntries(db.templates.map((t) => [t.id, {
      id: t.id, name: t.name, channel: t.channel, category: t.category, status: t.status,
      approved_version: t.versions.find((x) => x.id === t.approved_version_id) ?? null,
    }]));
    const result = buildResult({
      event: { id, received_at: base.received_at, tenant_id: T, environment: 'production', event_name: env.eventName, external_event_id: base.external_event_id,
        customer_ref: env.customerId, event_ts: env.timestamp, locale: env.locale, payload: env.payload, source_code: base.source_code, is_test: isTest, attempts: 1,
        contact: { email: env.email, mobile: env.mobile, token: env.token } },
      event_type: { id: et.id, status: et.status, payload_schema: et.payload_schema },
      mappings: db.mappings.filter((m) => m.event_type_id === et.id).map((m) => ({ id: m.id, template_id: m.template_id, priority: m.priority, status: m.status, condition: m.condition })),
      // deno-lint-ignore no-explicit-any
      templates: templates as any,
      customer: cust,
    }) as { outcome: string; stages?: { stage: string; detail?: string }[]; dispatches?: Record<string, unknown>[] };
    for (const s of result.stages ?? []) base.history.push({ ...s, at: now() });
    if (result.outcome === 'NO_MAPPING') {
      base.status = 'NO_MAPPING'; base.error_code = 'NO_MAPPING'; base.completed_at = now(); base.history.push({ stage: 'NO_MAPPING', at: now() });
      return;
    }
    for (const d of result.dispatches ?? []) {
      let status: EventDetail['dispatches'][number]['status'] = d.action === 'skip' ? 'SKIPPED' : d.action === 'fail' ? 'FAILED' : 'QUEUED';
      let code = (d.code as string) ?? null;
      // Same rules as sql/136: a push token needs no customer; consent applies when a customer is known.
      if (status === 'QUEUED' && !cust && !(d.channel === 'web_push' && env.token)) { status = 'FAILED'; code = 'RECIPIENT_NOT_FOUND'; }
      else if (status === 'QUEUED' && d.category === 'marketing' && cust && !cust.consent) { status = 'SUPPRESSED'; code = 'CONSENT_MISSING'; }
      base.dispatches.push({
        id: uid(), mapping_id: d.mapping_id as string, template_id: d.template_id as string, template_name: d.template_name as string,
        template_version: (d.template_version as number) ?? null, channel: d.channel as Channel, category: d.category as string, status,
        error_code: code, error_detail: (d.detail as string) ?? (code ? null : null), recipient_label: d.recipient_label as string,
        rendered: status === 'QUEUED' ? (d.rendered as Record<string, unknown>) : null, provider: status === 'QUEUED' ? 'firebase' : null, provider_ref: null,
        provider_response: null, history: status === 'QUEUED' ? [{ stage: 'QUEUED', at: now() }] : [], queued_at: status === 'QUEUED' ? now() : null,
        sent_at: null, delivered_at: null, failed_at: status === 'FAILED' ? now() : null,
      });
    }
    finish(base);
    // simulated push-worker report
    setTimeout(() => {
      for (const d of base.dispatches.filter((x) => x.status === 'QUEUED')) {
        d.status = 'DELIVERED'; d.sent_at = now(); d.delivered_at = now();
        d.provider_response = { devices: 2, devices_delivered: 2, devices_failed: 0 };
        d.history.push({ stage: 'DELIVERED', at: now() });
      }
    }, instant ? 0 : 3000);
  };
  if (instant) process(); else setTimeout(process, 600);
  return { success: true, status: 'ACCEPTED', eventId: base.external_event_id!, referenceId: base.reference_id, receivedAt: base.received_at, message: 'Event received successfully' };
}

function summarise(t: DemoTemplate): TemplateSummary {
  const latest = [...t.versions].sort((a, b) => b.version - a.version)[0] ?? null;
  return {
    id: t.id, name: t.name, description: t.description, channel: t.channel, category: t.category, status: t.status, latest_version: t.latest_version,
    updated_at: t.updated_at, approved_version: t.versions.find((v) => v.id === t.approved_version_id) ?? null, latest,
    events: db.mappings.filter((m) => m.template_id === t.id).map((m) => ({ mapping_id: m.id, event_name: m.event_name, status: m.status })),
  };
}

const delay = <T,>(v: T) => new Promise<T>((r) => setTimeout(() => r(structuredClone(v)), 120));
const fail = (m: string) => Promise.reject(new Error(m));

export function demoRtmApi(): RtmApi {
  seed();
  return {
    apiBaseUrl: 'https://<project>.supabase.co/functions/v1/rtm-events',
    overview(from) {
      const evs = db.events.filter((e) => e.received_at >= from);
      const ds = evs.flatMap((e) => e.dispatches.map((d) => ({ ...d, event_name: e.event_name, received_at: e.received_at })));
      const count = (s: EventStatus[]) => evs.filter((e) => s.includes(e.status)).length;
      const hours = new Map<string, Overview['series'][number]>();
      for (const e of evs) {
        const h = new Date(e.received_at); h.setMinutes(0, 0, 0); const k = h.toISOString();
        const row = hours.get(k) ?? { hour: k, received: 0, rejected: 0, queued: 0, delivered: 0, failed: 0 };
        if (e.status === 'REJECTED') row.rejected += 1; else row.received += 1;
        for (const d of e.dispatches) { if (d.queued_at) row.queued += 1; if (d.status === 'DELIVERED') row.delivered += 1; if (d.status === 'FAILED') row.failed += 1; }
        hours.set(k, row);
      }
      const names = [...new Set(evs.map((e) => e.event_name))];
      return delay<Overview>({
        from, to: now(),
        totals: { received: evs.length - count(['REJECTED']), rejected: count(['REJECTED']), processed: count(['COMPLETED', 'PARTIAL', 'FAILED', 'NO_MAPPING', 'DEAD_LETTER']),
          no_mapping: count(['NO_MAPPING']), dead_letter: count(['DEAD_LETTER']) },
        messages: { dispatched: ds.length, queued: ds.filter((d) => d.queued_at).length, delivered: ds.filter((d) => d.status === 'DELIVERED').length,
          failed: ds.filter((d) => d.status === 'FAILED').length, suppressed: ds.filter((d) => d.status === 'SUPPRESSED').length, skipped: ds.filter((d) => d.status === 'SKIPPED').length },
        pending: { events: count(['RECEIVED', 'PROCESSING']), messages: ds.filter((d) => d.status === 'QUEUED' || d.status === 'SENT').length },
        by_channel: [...new Set(ds.map((d) => d.channel))].map((c) => ({ channel: c, queued: ds.filter((d) => d.channel === c && d.queued_at).length,
          delivered: ds.filter((d) => d.channel === c && d.status === 'DELIVERED').length, failed: ds.filter((d) => d.channel === c && d.status === 'FAILED').length,
          suppressed: ds.filter((d) => d.channel === c && d.status === 'SUPPRESSED').length })),
        by_event: names.map((n) => ({ event_name: n, received: evs.filter((e) => e.event_name === n && e.status !== 'REJECTED').length,
          rejected: evs.filter((e) => e.event_name === n && e.status === 'REJECTED').length, queued: ds.filter((d) => d.event_name === n && d.queued_at).length,
          delivered: ds.filter((d) => d.event_name === n && d.status === 'DELIVERED').length, failed: ds.filter((d) => d.event_name === n && d.status === 'FAILED').length }))
          .sort((a, b) => b.received - a.received),
        series: [...hours.values()].sort((a, b) => a.hour.localeCompare(b.hour)),
      });
    },
    trends(from, to, bucket, eventName) {
      const key = (iso: string) => { const d = new Date(iso); if (bucket === 'day') d.setHours(0, 0, 0, 0); else d.setMinutes(0, 0, 0); return d.toISOString(); };
      const by = new Map<string, EventTrend>();
      for (const e of db.events) {
        if (e.received_at < from || e.received_at > to || (eventName && e.event_name !== eventName)) continue;
        const tr = by.get(e.event_name) ?? { event_name: e.event_name, totals: { received: 0, rejected: 0, queued: 0, delivered: 0, failed: 0 }, points: [] };
        const t = key(e.received_at); let pt = tr.points.find((x) => x.t === t);
        if (!pt) { pt = { t, received: 0, rejected: 0, delivered: 0, failed: 0 }; tr.points.push(pt); }
        if (e.status === 'REJECTED') { pt.rejected = (pt.rejected ?? 0) + 1; tr.totals.rejected = (tr.totals.rejected ?? 0) + 1; }
        else { pt.received = (pt.received ?? 0) + 1; tr.totals.received = (tr.totals.received ?? 0) + 1; }
        for (const d of e.dispatches) {
          if (d.queued_at) tr.totals.queued += 1;
          if (d.status === 'DELIVERED') { pt.delivered += 1; tr.totals.delivered += 1; }
          if (d.status === 'FAILED') { pt.failed += 1; tr.totals.failed += 1; }
        }
        by.set(e.event_name, tr);
      }
      const out = [...by.values()];
      for (const tr of out) tr.points.sort((a, b) => a.t.localeCompare(b.t));
      return delay(out.sort((a, b) => (b.totals.received ?? 0) - (a.totals.received ?? 0) || a.event_name.localeCompare(b.event_name)));
    },
    eventTypes() {
      for (const e of db.eventTypes) {
        e.mapping_count = db.mappings.filter((m) => m.event_type_id === e.id).length;
        e.active_mapping_count = db.mappings.filter((m) => m.event_type_id === e.id && m.status === 'active').length;
      }
      return delay([...db.eventTypes].sort((a, b) => a.event_name.localeCompare(b.event_name)));
    },
    saveEventType(e) {
      if (!/^[A-Z][A-Z0-9_]{2,63}$/.test(e.event_name)) return fail('Event name must be UPPER_SNAKE_CASE, 3–64 characters');
      if (db.eventTypes.some((x) => x.event_name === e.event_name && x.id !== e.id)) return fail(`An event called ${e.event_name} already exists`);
      if (e.id) {
        const x = db.eventTypes.find((y) => y.id === e.id)!;
        Object.assign(x, { ...e, description: e.description ?? null, category: e.category ?? 'general', updated_at: now() });
        for (const m of db.mappings) if (m.event_type_id === x.id) m.event_name = x.event_name;
        audit('update', 'event_type', x.id, { event_name: x.event_name });
        return delay(x.id);
      }
      const id = uid();
      db.eventTypes.push({ ...e, id, description: e.description ?? null, category: e.category ?? 'general', created_at: now(), updated_at: now(), mapping_count: 0, active_mapping_count: 0, received_7d: 0 });
      audit('create', 'event_type', id, { event_name: e.event_name });
      return delay(id);
    },
    deleteEventType(id) {
      db.eventTypes = db.eventTypes.filter((x) => x.id !== id);
      db.mappings = db.mappings.filter((m) => m.event_type_id !== id);
      audit('delete', 'event_type', id);
      return delay(undefined);
    },
    templates: () => delay(db.templates.map(summarise).sort((a, b) => a.name.localeCompare(b.name))),
    template(id) {
      const t = db.templates.find((x) => x.id === id);
      if (!t) return fail('Template not found');
      return delay<TemplateDetail>({ ...t, versions: [...t.versions].sort((a, b) => b.version - a.version), self_approval: db.selfApproval });
    },
    saveTemplate(x) {
      if (db.templates.some((t) => t.name.toLowerCase() === x.name.trim().toLowerCase() && t.id !== x.id)) return fail(`A template called "${x.name}" already exists`);
      let t = x.id ? db.templates.find((y) => y.id === x.id) : undefined;
      if (!t) {
        const id = uid();
        t = { id, name: x.name.trim(), description: x.description ?? null, channel: x.channel, category: x.category, status: 'inactive', approved_version_id: null,
          latest_version: 0, environment: 'production', versions: [], updated_at: now() };
        db.templates.push(t);
        audit('create', 'template', id, { name: x.name });
      }
      if (x.category !== t.category && (t.approved_version_id || t.versions.some((v) => v.approval_status === 'approved' || v.approval_status === 'superseded'))) {
        return fail('The type (transactional / marketing) of an approved template cannot change; create a new template'); // mirrors sql/133
      }
      t.name = x.name.trim(); t.description = x.description ?? null; t.category = x.category; t.updated_at = now();
      const latest = [...t.versions].sort((a, b) => b.version - a.version)[0];
      if (latest?.approval_status === 'draft') {
        latest.content = x.content; latest.settings = x.settings ?? {}; latest.change_note = x.change_note ?? null;
        return delay({ template_id: t.id, version_id: latest.id, version: latest.version });
      }
      const v = version(t.id, (latest?.version ?? 0) + 1, x.content, 'draft');
      v.settings = x.settings ?? {}; v.change_note = x.change_note ?? null;
      t.versions.push(v); t.latest_version = v.version;
      return delay({ template_id: t.id, version_id: v.id, version: v.version });
    },
    submitVersion(versionId) {
      const v = db.templates.flatMap((t) => t.versions).find((x) => x.id === versionId);
      if (!v || !['draft', 'rejected'].includes(v.approval_status)) return fail('Only a draft or rejected version can be submitted');
      Object.assign(v, { approval_status: 'pending', submitted_by: 'me', submitted_by_email: ME, submitted_at: now() });
      audit('submit', 'template_version', versionId);
      return delay(undefined);
    },
    reviewVersion(versionId, approve, note) {
      const t = db.templates.find((x) => x.versions.some((v) => v.id === versionId))!;
      const v = t.versions.find((x) => x.id === versionId)!;
      if (v.approval_status !== 'pending') return fail('Only a version waiting for approval can be reviewed');
      // Demo: the submitter is always "you"; a real workspace enforces maker–checker on the server.
      if (approve && v.submitted_by_email === ME && !db.selfApproval) {
        return fail('Another member must approve this version (maker–checker). In the demo, turn on self-approval in Channel Configuration.');
      }
      if (approve) {
        for (const o of t.versions) if (o.approval_status === 'approved') o.approval_status = 'superseded';
        t.approved_version_id = v.id;
      }
      Object.assign(v, { approval_status: approve ? 'approved' : 'rejected', reviewed_by: 'me', reviewed_by_email: ME, reviewed_at: now(), review_note: note ?? null });
      audit(approve ? 'approve' : 'reject', 'template_version', versionId);
      return delay(undefined);
    },
    setTemplateStatus(id, status) {
      const t = db.templates.find((x) => x.id === id)!;
      if (status === 'active' && !t.approved_version_id) return fail('Approve a version before activating this template');
      t.status = status;
      for (const m of db.mappings) if (m.template_id === id) m.template_status = status;
      audit('set_status', 'template', id, { status });
      return delay(undefined);
    },
    deleteTemplate(id) {
      db.templates = db.templates.filter((x) => x.id !== id);
      db.mappings = db.mappings.filter((m) => m.template_id !== id);
      audit('delete', 'template', id);
      return delay(undefined);
    },
    mappings() {
      for (const m of db.mappings) {
        const t = db.templates.find((x) => x.id === m.template_id);
        if (t) Object.assign(m, { template_name: t.name, template_status: t.status, approved: Boolean(t.approved_version_id), channel: t.channel });
      }
      return delay([...db.mappings].sort((a, b) => a.event_name.localeCompare(b.event_name) || a.priority - b.priority));
    },
    saveMapping(m) {
      const et = db.eventTypes.find((e) => e.id === m.event_type_id);
      if (!et) return fail('Event not found');
      if (db.mappings.some((x) => x.event_type_id === m.event_type_id && x.template_id === m.template_id && x.id !== m.id)) return fail('This template is already mapped to this event');
      const cond = m.condition && m.condition.rules.length ? m.condition : null;
      if (m.id) {
        const x = db.mappings.find((y) => y.id === m.id)!;
        Object.assign(x, { event_type_id: m.event_type_id, event_name: et.event_name, template_id: m.template_id, priority: m.priority, condition: cond, status: m.status, updated_at: now() });
        audit('update', 'mapping', x.id);
        return this.mappings().then(() => x.id);
      }
      const id = mapTo(m.event_type_id, et.event_name, m.template_id, m.priority, m.status);
      db.mappings.find((x) => x.id === id)!.condition = cond;
      audit('create', 'mapping', id);
      return delay(id);
    },
    deleteMapping(id) { db.mappings = db.mappings.filter((x) => x.id !== id); audit('delete', 'mapping', id); return delay(undefined); },
    sources: () => delay(db.sources),
    saveSource(s) {
      if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(s.code)) return fail('Source code must be UPPER_SNAKE_CASE (e.g. INDIGO_WEBSITE)');
      if (s.id) { Object.assign(db.sources.find((x) => x.id === s.id)!, s); return delay(s.id); }
      const id = uid();
      db.sources.push({ ...s, id, description: s.description ?? null, rate_per_second: 50, daily_limit: 1_000_000, created_at: now(), keys: [] });
      audit('create', 'source', id, { code: s.code });
      return delay(id);
    },
    createKey(sourceId, label) {
      const bytes = crypto.getRandomValues(new Uint8Array(30));
      const key = `mrb_live_${btoa(String.fromCharCode(...bytes)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')}`;
      const id = uid();
      db.sources.find((s) => s.id === sourceId)!.keys.unshift({ id, label: label || 'Key', key_prefix: key.slice(0, 15), created_at: now(), last_used_at: null, expires_at: null, revoked_at: null });
      audit('create', 'source_key', id, { prefix: key.slice(0, 15) });
      return delay({ id, key, key_prefix: key.slice(0, 15) });
    },
    sourceNetwork(sourceId) {
      const n = db.network[sourceId] ?? (db.network[sourceId] = { can_manage: true, rules: [], recent_ips: [], rejected: [] });
      const cidrs = n.rules.map((r) => r.cidr);
      n.recent_ips = n.recent_ips.map((x) => ({ ...x, allowed: isIpAllowed(x.ip, cidrs) }));
      return delay(n);
    },
    saveIpRules(sourceId, rules, confirm) {
      if (rules.length > 50) return fail('At most 50 IP addresses or ranges per source');
      const out: { cidr: string; label: string | null }[] = [];
      const wide: string[] = [];
      for (const r of rules) {
        const c = normalizeCidr(r.cidr);
        const w = cidrWidth(r.cidr);
        if (!c || w === 'invalid') return fail(`Not a valid IP address or range: ${String(r.cidr).slice(0, 50)}`);
        if (w === 'everything') return fail(`${r.cidr} would allow every IP address — leave the list empty instead, or enter your own ranges`);
        if (w === 'wide') wide.push(c);
        if (!out.some((x) => x.cidr === c)) out.push({ cidr: c, label: r.label?.trim() || null });
      }
      const n = db.network[sourceId] ?? (db.network[sourceId] = { can_manage: true, rules: [], recent_ips: [], rejected: [] });
      const blocked = out.length ? n.recent_ips.filter((x) => !isIpAllowed(x.ip, out.map((o) => o.cidr))) : [];
      if (!confirm && (wide.length || blocked.length)) {
        const parts = [wide.length ? `Very wide range: ${wide.join(', ')}.` : '', blocked.length ? `${blocked.length} IP address(es) that sent events in the last 24 hours would be blocked.` : ''];
        return fail(`CONFIRM_REQUIRED: ${parts.filter(Boolean).join(' ')}`);
      }
      audit('update', 'source_ip_allowlist', sourceId, { before: n.rules.map((r) => r.cidr), after: out.map((r) => r.cidr), confirmed: confirm });
      n.rules = out.map((r) => ({ ...r, created_at: now() }));
      return delay({ rules: n.rules, restricted: n.rules.length > 0 });
    },
    ipRejections: () => delay(db.sources.map((s) => {
      const rej = db.network[s.id]?.rejected ?? [];
      return { source_id: s.id, code: s.code, name: s.name, restricted: Boolean(db.network[s.id]?.rules.length),
        rejected_24h: rej.reduce((a, r) => a + r.count, 0), last_rejected_at: rej[0]?.last_at ?? null };
    })),
    revokeKey(keyId) {
      for (const s of db.sources) for (const k of s.keys) if (k.id === keyId) k.revoked_at = now();
      audit('revoke', 'source_key', keyId);
      return delay(undefined);
    },
    events(f, before, limit = 50) {
      const q = f.search?.trim();
      let rows = db.events.filter((e) =>
        (!f.status || e.status === f.status) && (!f.event_name || e.event_name === f.event_name) && (!f.source_code || e.source_code === f.source_code)
        && (!f.channel || e.dispatches.some((d) => d.channel === f.channel))
        && (!f.error_code || e.error_code === f.error_code || e.dispatches.some((d) => d.error_code === f.error_code))
        && (!f.failed_only || ['FAILED', 'PARTIAL', 'DEAD_LETTER', 'REJECTED', 'NO_MAPPING'].includes(e.status))
        && (!f.message_status || e.dispatches.some((d) => d.status === f.message_status))
        && (f.is_test === undefined || e.is_test === f.is_test)
        && (!f.from || e.received_at >= f.from) && (!f.to || e.received_at <= f.to)
        && payloadMatch(e.payload, f.conditions)
        && (!q || e.reference_id === q || e.external_event_id === q || e.customer_ref === q));
      if (before) rows = rows.filter((e) => e.received_at < before.at || (e.received_at === before.at && e.id < before.id));
      return delay(rows.slice(0, limit).map<EventRow>((e) => ({
        id: e.id, reference_id: e.reference_id, received_at: e.received_at, event_name: e.event_name, external_event_id: e.external_event_id,
        source_code: e.source_code, customer_ref: e.customer_ref && e.customer_ref.length > 6 ? `…${e.customer_ref.slice(-4)}` : e.customer_ref,
        status: e.status, error_code: e.error_code, is_test: e.is_test, attempts: e.attempts, completed_at: e.completed_at,
        dispatches: e.dispatches.map((d) => ({ template_name: d.template_name, channel: d.channel, status: d.status, error_code: d.error_code })),
      })));
    },
    event(id) { const e = db.events.find((x) => x.id === id); return e ? delay(e) : fail('Event not found'); },
    failureSummary() {
      const ev = new Map<string, { status: EventStatus; error_code: string | null; count: number }>();
      for (const e of db.events) if (['FAILED', 'PARTIAL', 'DEAD_LETTER', 'REJECTED', 'NO_MAPPING'].includes(e.status)) {
        const k = `${e.status}|${e.error_code}`; const r = ev.get(k) ?? { status: e.status, error_code: e.error_code, count: 0 }; r.count += 1; ev.set(k, r);
      }
      const ms = new Map<string, { status: EventDetail['dispatches'][number]['status']; error_code: string | null; channel: Channel; count: number }>();
      for (const d of db.events.flatMap((e) => e.dispatches)) if (['FAILED', 'SUPPRESSED', 'DEAD_LETTER'].includes(d.status)) {
        const k = `${d.status}|${d.error_code}|${d.channel}`; const r = ms.get(k) ?? { status: d.status, error_code: d.error_code, channel: d.channel, count: 0 }; r.count += 1; ms.set(k, r);
      }
      return delay({ events: [...ev.values()].sort((a, b) => b.count - a.count), messages: [...ms.values()].sort((a, b) => b.count - a.count) });
    },
    retry(ids) {
      let n = 0;
      for (const e of db.events) if (ids.includes(e.id) && ['FAILED', 'PARTIAL', 'DEAD_LETTER'].includes(e.status)) {
        n += 1; e.history.push({ stage: 'RETRY_REQUESTED', at: now(), detail: `by ${ME}` });
        for (const d of e.dispatches) if (d.status === 'FAILED' && d.error_code === 'RECIPIENT_NOT_FOUND') d.error_detail = 'Still no matching customer';
        finish(e);
      }
      audit('retry', 'events', null, { count: n });
      return delay(n);
    },
    sendTest: (event) => ingest(event, true),
    channelStatus: () => delay<ChannelStatus>({
      web_push: { live: true, provider_configured: true, active_devices: 2, daily_cap: 100000 },
      email: { live: false }, sms: { live: false }, whatsapp: { live: false }, rcs: { live: false }, app_push: { live: false }, self_approval: db.selfApproval,
    }),
    setSelfApproval(allow) { db.selfApproval = allow; audit('set_self_approval', 'workspace', null, { allow }); return delay(undefined); },
    audit: (limit = 100) => delay(db.audit.slice(0, limit)),
  };
}
