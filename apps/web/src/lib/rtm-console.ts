// Real-Time Messaging console (D-045): typed client over the sql/133 console RPCs.
// The browser only designs, previews and monitors — validation, mapping, personalisation, consent and sending
// run on the server (rtm-events edge function + sql/132). Every call carries the workspace id; the database
// checks membership and permission for it (require_permission), so nothing here is a security boundary.
import { supabase } from './supabase';

export type RtmEnv = string;
export type Channel = 'web_push' | 'email' | 'sms' | 'whatsapp' | 'rcs' | 'app_push';

export type SchemaField = {
  path: string;
  type: 'string' | 'number' | 'integer' | 'boolean' | 'date' | 'datetime' | 'time' | 'email' | 'phone' | 'url' | 'object' | 'array';
  required?: boolean;
  pii?: boolean;
  example?: unknown;
  description?: string;
  enum?: unknown[];
  max_length?: number;
};

export type EventType = {
  id: string; event_name: string; display_name: string; description: string | null; category: string;
  payload_schema: SchemaField[]; supported_channels: Channel[]; status: 'active' | 'inactive';
  created_at: string; updated_at: string; mapping_count: number; active_mapping_count: number; received_7d: number;
};

export type TemplateVersion = {
  id: string; template_id: string; version: number; content: Record<string, unknown>; settings: Record<string, unknown>;
  variables: unknown[]; approval_status: 'draft' | 'pending' | 'approved' | 'rejected' | 'superseded'; change_note: string | null;
  created_by: string | null; created_by_email: string | null; created_at: string;
  submitted_by: string | null; submitted_by_email: string | null; submitted_at: string | null;
  reviewed_by: string | null; reviewed_by_email: string | null; reviewed_at: string | null; review_note: string | null;
};

export type TemplateSummary = {
  id: string; name: string; description: string | null; channel: Channel; category: 'transactional' | 'marketing';
  status: 'active' | 'inactive'; latest_version: number; updated_at: string;
  approved_version: TemplateVersion | null; latest: TemplateVersion | null;
  events: { mapping_id: string; event_name: string; status: string }[];
};

export type TemplateDetail = {
  id: string; name: string; description: string | null; channel: Channel; category: 'transactional' | 'marketing';
  status: 'active' | 'inactive'; approved_version_id: string | null; latest_version: number; environment: string;
  versions: TemplateVersion[]; self_approval: boolean;
};

export type ConditionRule = { path: string; op: 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains' | 'in' | 'exists' | 'not_exists'; value?: unknown };
export type Condition = { match: 'all' | 'any'; rules: ConditionRule[] };

export type Mapping = {
  id: string; event_type_id: string; event_name: string; template_id: string; template_name: string; channel: Channel;
  template_status: 'active' | 'inactive'; approved: boolean; priority: number; condition: Condition | null;
  status: 'active' | 'inactive'; updated_at: string;
};

export type SourceKey = { id: string; label: string; key_prefix: string; created_at: string; last_used_at: string | null; expires_at: string | null; revoked_at: string | null };
export type Source = {
  id: string; code: string; name: string; description: string | null; status: 'active' | 'inactive'; allowed_events: string[] | null;
  rate_per_second: number; daily_limit: number; created_at: string; keys: SourceKey[];
};

/** Per-source IP allowlist (sql/135). ip values are full only for "Manage API keys"; masked otherwise. */
export type IpRule = { cidr: string; label: string | null; created_at?: string };
export type SourceNetwork = {
  can_manage: boolean;
  rules: IpRule[];
  recent_ips: { ip: string; events: number; last_seen: string; allowed: boolean }[];
  rejected: { ip: string; reason: 'not_allowed' | 'no_trusted_ip'; count: number; last_at: string }[];
};
export type IpRejectionRow = { source_id: string; code: string; name: string; restricted: boolean; rejected_24h: number; last_rejected_at: string | null };

export type EventStatus = 'RECEIVED' | 'PROCESSING' | 'COMPLETED' | 'PARTIAL' | 'FAILED' | 'NO_MAPPING' | 'REJECTED' | 'DEAD_LETTER';
export type DispatchStatus = 'SKIPPED' | 'FAILED' | 'SUPPRESSED' | 'QUEUED' | 'SENT' | 'DELIVERED' | 'DEAD_LETTER';

export type EventRow = {
  id: string; reference_id: string; received_at: string; event_name: string; external_event_id: string | null;
  source_code: string | null; customer_ref: string | null; status: EventStatus; error_code: string | null; is_test: boolean;
  attempts: number; completed_at: string | null;
  dispatches: { template_name: string; channel: Channel; status: DispatchStatus; error_code: string | null }[];
};

export type HistoryEntry = { stage: string; at: string; detail?: string };

export type EventDetail = {
  id: string; reference_id: string; received_at: string; environment: string; event_name: string; event_type_id: string | null;
  external_event_id: string | null; source_code: string | null; customer_ref: string | null; customer_id: string | null;
  event_ts: string | null; status: EventStatus; error_code: string | null; error_detail: string | null;
  validation: { field: string; message: string }[] | null; attempts: number; next_attempt_at: string | null; is_test: boolean;
  history: HistoryEntry[]; completed_at: string | null; can_see_pii: boolean;
  payload: Record<string, unknown> | null; payload_masked: Record<string, unknown> | null; payload_retained: boolean;
  dispatches: {
    id: string; mapping_id: string; template_id: string | null; template_name: string; template_version: number | null;
    channel: Channel; category: string; status: DispatchStatus; error_code: string | null; error_detail: string | null;
    recipient_label: string | null; rendered: Record<string, unknown> | null; provider: string | null; provider_ref: string | null;
    provider_response: Record<string, unknown> | null; history: HistoryEntry[]; queued_at: string | null; sent_at: string | null;
    delivered_at: string | null; failed_at: string | null;
  }[];
};

export type Overview = {
  from: string; to: string;
  totals: { received: number; rejected: number; processed: number; no_mapping: number; dead_letter: number };
  messages: { dispatched: number; queued: number; delivered: number; failed: number; suppressed: number; skipped: number };
  pending: { events: number; messages: number };
  by_channel: { channel: Channel; queued: number; delivered: number; failed: number; suppressed: number }[];
  by_event: { event_name: string; received: number | null; rejected: number | null; queued: number | null; delivered: number | null; failed: number | null }[];
  series: { hour: string; received: number; rejected: number; queued: number; delivered: number; failed: number }[];
};

export type FailureSummary = {
  events: { status: EventStatus; error_code: string | null; count: number }[];
  messages: { status: DispatchStatus; error_code: string | null; channel: Channel; count: number }[];
};

export type ChannelStatus = {
  web_push: { live: true; provider_configured: boolean; active_devices: number; daily_cap: number };
  email: { live: false }; sms: { live: false }; whatsapp: { live: false }; rcs: { live: false }; app_push: { live: false };
  self_approval: boolean;
};

export type AuditRow = { at: string; actor: string | null; action: string; entity: string; entity_id: string | null; detail: Record<string, unknown> };

export type PayloadOp = 'eq' | 'neq' | 'contains' | 'gt' | 'gte' | 'lt' | 'lte' | 'exists' | 'not_exists';
export type PayloadCondition = { path: string; op: PayloadOp; value?: string };

export type EventFilters = {
  status?: EventStatus | ''; event_name?: string; source_code?: string; channel?: Channel | ''; error_code?: string;
  message_status?: DispatchStatus | ''; search?: string; from?: string; to?: string; failed_only?: boolean; is_test?: boolean;
  /** Payload-field conditions (all must match). Needs the View customers permission. */
  conditions?: PayloadCondition[];
};

export type TrendPoint = { t: string; received: number | null; rejected: number | null; delivered: number; failed: number };
export type EventTrend = { event_name: string; totals: { received: number | null; rejected: number | null; queued: number; delivered: number; failed: number }; points: TrendPoint[] };

export type IngestResponse = {
  success: boolean; status?: 'ACCEPTED' | 'DUPLICATE'; eventId?: string; referenceId?: string; receivedAt?: string; message?: string;
  error?: { code: string; message: string; fields?: { field: string; message: string }[] };
};

/** Everything the console screens need. `liveRtmApi` talks to Supabase; the dev harness passes `demoRtmApi`. */
export type RtmApi = {
  overview(from: string, to?: string): Promise<Overview>;
  /** Traffic per event over time; bucket 'hour' or 'day' (days in the browser's time zone). */
  trends(from: string, to: string, bucket: 'hour' | 'day', eventName?: string | null): Promise<EventTrend[]>;
  eventTypes(): Promise<EventType[]>;
  saveEventType(e: { id?: string | null; event_name: string; display_name: string; description?: string | null; category?: string;
    payload_schema: SchemaField[]; supported_channels: Channel[]; status: 'active' | 'inactive' }): Promise<string>;
  deleteEventType(id: string): Promise<void>;
  templates(): Promise<TemplateSummary[]>;
  template(id: string): Promise<TemplateDetail>;
  saveTemplate(t: { id?: string | null; name: string; description?: string | null; channel: Channel; category: 'transactional' | 'marketing';
    content: Record<string, unknown>; settings?: Record<string, unknown>; change_note?: string | null }): Promise<{ template_id: string; version_id: string; version: number }>;
  submitVersion(versionId: string): Promise<void>;
  reviewVersion(versionId: string, approve: boolean, note?: string): Promise<void>;
  setTemplateStatus(id: string, status: 'active' | 'inactive'): Promise<void>;
  deleteTemplate(id: string): Promise<void>;
  mappings(): Promise<Mapping[]>;
  saveMapping(m: { id?: string | null; event_type_id: string; template_id: string; priority: number; condition: Condition | null; status: 'active' | 'inactive' }): Promise<string>;
  deleteMapping(id: string): Promise<void>;
  sources(): Promise<Source[]>;
  saveSource(s: { id?: string | null; code: string; name: string; description?: string | null; status: 'active' | 'inactive'; allowed_events: string[] | null }): Promise<string>;
  createKey(sourceId: string, label: string, expiresAt?: string | null): Promise<{ id: string; key: string; key_prefix: string }>;
  revokeKey(keyId: string): Promise<void>;
  sourceNetwork(sourceId: string): Promise<SourceNetwork>;
  /** Replaces the list. Throws "CONFIRM_REQUIRED: …" when a range is very wide or recent IPs would be blocked, unless confirm. */
  saveIpRules(sourceId: string, rules: { cidr: string; label?: string | null }[], confirm: boolean): Promise<{ rules: IpRule[]; restricted: boolean }>;
  ipRejections(): Promise<IpRejectionRow[]>;
  events(filters: EventFilters, before?: { at: string; id: string } | null, limit?: number): Promise<EventRow[]>;
  event(id: string): Promise<EventDetail>;
  failureSummary(since: string): Promise<FailureSummary>;
  retry(ids: string[]): Promise<number>;
  sendTest(event: Record<string, unknown>): Promise<IngestResponse>;
  channelStatus(): Promise<ChannelStatus>;
  setSelfApproval(allow: boolean): Promise<void>;
  audit(limit?: number): Promise<AuditRow[]>;
  /** Base URL of the public API, for the docs screen. */
  apiBaseUrl: string;
};

async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(error.message.replace(/^Permission denied: /, 'You need the permission: '));
  return data as T;
}

export function liveRtmApi(tenantId: string, environment: RtmEnv): RtmApi {
  const t = { p_tenant_id: tenantId };
  const te = { p_tenant_id: tenantId, p_environment: environment };
  const base = (import.meta.env.VITE_SUPABASE_URL ?? '').replace(/\/+$/, '');
  return {
    apiBaseUrl: `${base}/functions/v1/rtm-events`,
    overview: (from, to) => rpc('rtm_overview', { ...te, p_from: from, p_to: to ?? new Date().toISOString() }),
    trends: (from, to, bucket, eventName) => rpc('rtm_event_trends', {
      ...te, p_from: from, p_to: to, p_bucket: bucket, p_event_name: eventName ?? null, p_tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    }),
    eventTypes: () => rpc('rtm_event_type_list', te),
    saveEventType: (e) => rpc('rtm_event_type_save', {
      ...te, p_id: e.id ?? null, p_event_name: e.event_name, p_display_name: e.display_name, p_description: e.description ?? null,
      p_category: e.category ?? 'general', p_payload_schema: e.payload_schema, p_supported_channels: e.supported_channels, p_status: e.status,
    }),
    deleteEventType: (id) => rpc('rtm_event_type_delete', { ...t, p_id: id }),
    templates: () => rpc('rtm_template_list', te),
    template: (id) => rpc('rtm_template_get', { ...t, p_id: id }),
    saveTemplate: (x) => rpc('rtm_template_save', {
      ...te, p_id: x.id ?? null, p_name: x.name, p_description: x.description ?? null, p_channel: x.channel, p_category: x.category,
      p_content: x.content, p_settings: x.settings ?? {}, p_variables: [], p_change_note: x.change_note ?? null,
    }),
    submitVersion: (v) => rpc('rtm_template_submit', { ...t, p_version_id: v }),
    reviewVersion: (v, approve, note) => rpc('rtm_template_review', { ...t, p_version_id: v, p_approve: approve, p_note: note ?? null }),
    setTemplateStatus: (id, status) => rpc('rtm_template_set_status', { ...t, p_id: id, p_status: status }),
    deleteTemplate: (id) => rpc('rtm_template_delete', { ...t, p_id: id }),
    mappings: () => rpc('rtm_mapping_list', te),
    saveMapping: (m) => rpc('rtm_mapping_save', {
      ...te, p_id: m.id ?? null, p_event_type_id: m.event_type_id, p_template_id: m.template_id, p_priority: m.priority,
      p_condition: m.condition, p_status: m.status,
    }),
    deleteMapping: (id) => rpc('rtm_mapping_delete', { ...t, p_id: id }),
    sources: () => rpc('rtm_source_list', te),
    saveSource: (s) => rpc('rtm_source_save', {
      ...te, p_id: s.id ?? null, p_code: s.code, p_name: s.name, p_description: s.description ?? null, p_status: s.status, p_allowed_events: s.allowed_events,
    }),
    createKey: (sourceId, label, expiresAt) => rpc('rtm_key_create', { ...t, p_source_id: sourceId, p_label: label, p_expires_at: expiresAt ?? null }),
    revokeKey: (keyId) => rpc('rtm_key_revoke', { ...t, p_key_id: keyId }),
    sourceNetwork: (sourceId) => rpc('rtm_source_network', { ...t, p_source_id: sourceId }),
    saveIpRules: (sourceId, rules, confirm) => rpc('rtm_source_ip_rules_save', { ...t, p_source_id: sourceId, p_rules: rules, p_confirm: confirm }),
    ipRejections: () => rpc('rtm_ip_rejection_summary', te),
    events: (filters, before, limit = 50) => rpc('rtm_event_list', {
      ...te, p_filters: filters, p_before_at: before?.at ?? null, p_before_id: before?.id ?? null, p_limit: limit,
    }),
    event: (id) => rpc('rtm_event_get', { ...t, p_event_id: id }),
    failureSummary: (since) => rpc('rtm_failure_summary', { ...te, p_since: since }),
    retry: (ids) => rpc('rtm_retry_events', { ...t, p_event_ids: ids }),
    async sendTest(event) {
      const { data, error } = await supabase.functions.invoke('rtm-events/console/test', {
        body: { tenant_id: tenantId, environment, event },
      });
      if (error) {
        // FunctionsHttpError carries the JSON body on .context
        const ctx = (error as { context?: Response }).context;
        if (ctx && typeof ctx.json === 'function') {
          try { return (await ctx.json()) as IngestResponse; } catch { /* fall through */ }
        }
        return { success: false, error: { code: 'REQUEST_FAILED', message: error.message } };
      }
      return data as IngestResponse;
    },
    channelStatus: () => rpc('rtm_channel_status', te),
    setSelfApproval: (allow) => rpc('rtm_set_self_approval', { ...t, p_allow: allow }),
    audit: (limit = 100) => rpc('rtm_audit_list', { ...t, p_limit: limit }),
  };
}

// ---------------------------------------------------------------- display helpers
export const CHANNEL_LABEL: Record<Channel, string> = {
  web_push: 'Web Push', email: 'Email', sms: 'SMS', whatsapp: 'WhatsApp', rcs: 'RCS', app_push: 'App Push',
};
export const LIVE_CHANNELS: Channel[] = ['web_push'];

export const EVENT_STATUS_TONE: Record<EventStatus, string> = {
  RECEIVED: 'bg-sky-50 text-sky-700 border-sky-200',
  PROCESSING: 'bg-sky-50 text-sky-700 border-sky-200',
  COMPLETED: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  PARTIAL: 'bg-amber-50 text-amber-800 border-amber-200',
  FAILED: 'bg-red-50 text-red-700 border-red-200',
  NO_MAPPING: 'bg-slate-100 text-slate-600 border-slate-200',
  REJECTED: 'bg-red-50 text-red-700 border-red-200',
  DEAD_LETTER: 'bg-red-100 text-red-800 border-red-300',
};
export const DISPATCH_STATUS_TONE: Record<DispatchStatus, string> = {
  QUEUED: 'bg-sky-50 text-sky-700 border-sky-200',
  SENT: 'bg-sky-50 text-sky-700 border-sky-200',
  DELIVERED: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  SKIPPED: 'bg-slate-100 text-slate-600 border-slate-200',
  SUPPRESSED: 'bg-amber-50 text-amber-800 border-amber-200',
  FAILED: 'bg-red-50 text-red-700 border-red-200',
  DEAD_LETTER: 'bg-red-100 text-red-800 border-red-300',
};

/** Plain-language explanations for the error catalogue (spec §7). */
export const ERROR_HELP: Record<string, string> = {
  UNAUTHORIZED: 'The API key is missing, wrong, expired or revoked.',
  SOURCE_MISMATCH: 'The "source" in the request is not the source this API key belongs to.',
  SOURCE_INACTIVE: 'The sending system is switched off in Settings → Connect your systems.',
  EVENT_UNKNOWN: 'Marbee doesn’t know this event name. Add it under Events first.',
  EVENT_INACTIVE: 'The event is registered but switched off.',
  EVENT_NOT_ALLOWED_FOR_SOURCE: 'This system isn’t allowed to send this event (see its allowed events in Settings).',
  PAYLOAD_INVALID: 'The event’s data didn’t match what was expected — open it to see which field.',
  RATE_LIMITED: 'Too many events per second from this source. Retry after a second.',
  IP_NOT_ALLOWED: 'The request came from an IP address that is not in this source’s allowed list (Settings → the source → Allowed IPs).',
  DAILY_LIMIT_REACHED: 'The daily event limit was reached. It resets at midnight UTC.',
  NO_MAPPING: 'No message is set up for this event, so nothing was sent. Add one under Events.',
  CONDITION_NOT_MET: 'The message’s condition didn’t match this event, so it was skipped.',
  TEMPLATE_INACTIVE: 'The message template is switched off.',
  TEMPLATE_NOT_APPROVED: 'The message template hasn’t been approved yet.',
  CHANNEL_NOT_CONFIGURED: 'This channel cannot send from the RTM engine yet (only Web Push is live).',
  RECIPIENT_NOT_FOUND: 'No Marbee customer matches the event’s customerId, email or mobile. Marbee never creates customers from events.',
  NO_ENDPOINT: 'The customer has no active Web Push subscription on any device.',
  CONSENT_MISSING: 'Marketing template, and the customer has not opted in to this channel.',
  SUPPRESSED: 'The customer unsubscribed or is on an exclusion list.',
  RATE_LIMITED_RECIPIENT: 'This customer already got this template too many times recently (template frequency limit).',
  CHANNEL_DAILY_CAP: 'The workspace’s daily Web Push limit was reached.',
  MISSING_VARIABLE: 'The template uses a variable the event did not send. Nothing half-filled is ever sent.',
  INVALID_VARIABLE: 'A variable had a value that could not be used here (for example, a non-https link).',
  TEMPLATE_SYNTAX: 'The template has a syntax error.',
  CONTENT_INVALID: 'The personalised message breaks a channel rule (for example, a title that is too long).',
  PROVIDER_REJECTED: 'The push service rejected the message on every device.',
  PROVIDER_ERROR: 'Handing the message to the channel failed. It will be retried.',
  DELIVERY_TIMEOUT: 'No delivery report within 24 hours.',
  ENGINE_ERROR: 'An internal processing error. The engine retries automatically, then shows it under Activity → Needs attention.',
};

/** Short plain-language name for each code (the code itself stays visible for developers). */
export const ERROR_TITLE: Record<string, string> = {
  UNAUTHORIZED: 'Wrong or revoked API key', SOURCE_MISMATCH: 'Wrong sending system', SOURCE_INACTIVE: 'Sending system switched off',
  EVENT_UNKNOWN: 'Unknown event', EVENT_INACTIVE: 'Event switched off', EVENT_NOT_ALLOWED_FOR_SOURCE: 'Event not allowed for this system',
  PAYLOAD_INVALID: 'Event data didn’t match', RATE_LIMITED: 'Too many events at once', DAILY_LIMIT_REACHED: 'Daily event limit reached',
  NO_MAPPING: 'No message set up', CONDITION_NOT_MET: 'Condition not met', TEMPLATE_INACTIVE: 'Template switched off',
  TEMPLATE_NOT_APPROVED: 'Template not approved', CHANNEL_NOT_CONFIGURED: 'Channel not live yet', RECIPIENT_NOT_FOUND: 'Customer not found',
  NO_ENDPOINT: 'Customer has no device subscribed', CONSENT_MISSING: 'No marketing consent', SUPPRESSED: 'Customer opted out',
  RATE_LIMITED_RECIPIENT: 'Sent too often to this customer', CHANNEL_DAILY_CAP: 'Daily push limit reached', MISSING_VARIABLE: 'Missing personal detail',
  INVALID_VARIABLE: 'Unusable personal detail', TEMPLATE_SYNTAX: 'Template error', CONTENT_INVALID: 'Message breaks a channel rule',
  PROVIDER_REJECTED: 'Push service refused it', PROVIDER_ERROR: 'Couldn’t reach the push service', DELIVERY_TIMEOUT: 'No delivery report',
  ENGINE_ERROR: 'Internal error',
};

export const fmtNum = (n: number | null | undefined) => (n ?? 0).toLocaleString('en-IN');
export const fmtTime = (s: string | null | undefined) =>
  s ? new Date(s).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—';
export const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 1000) / 10}%` : '—');
