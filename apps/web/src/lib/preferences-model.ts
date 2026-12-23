// Preference centre — pure helpers (no Supabase import, unit-tested in apps/web/tests/preferences.test.ts). D-056.

export type SuppressionChannel = 'email' | 'sms' | 'whatsapp' | 'rcs' | 'web_push' | '*';
export type AddressType = 'email' | 'phone' | 'domain';
export type RuleKind = 'recent_bounce' | 'frequency_cap' | 'domain_block' | 'field_equals' | 'profile_condition';
/** Value family of a profile column, from suppression_rule_fields(). */
export type FieldKind = 'text' | 'number' | 'date' | 'datetime' | 'boolean' | 'json';
export type RuleField = { field: string; kind: FieldKind };
export type ProfileCondition = { field: string; op: string; value?: string; value2?: string; values?: string[] };
/** What the value box(es) look like for an operator. */
export type OperatorInput = 'none' | 'text' | 'number' | 'date' | 'days' | 'list' | 'number_range' | 'date_range';
export type RuleOperator = { value: string; label: string; input: OperatorInput };
export type RuleAppliesTo = 'marketing' | 'all';

export type HubRow = {
  id: string;
  kind: 'address' | 'profile' | 'device' | 'service';
  channel: string;
  contact_type: string;
  contact: string;
  customer_id: string | null;
  reason: string;
  source: string | null;
  detail: string | null;
  legal: boolean;
  removable: boolean;
  since: string;
  expires_at: string | null;
};

export type HubPage = { total: number; summary: Record<string, number>; rows: HubRow[] };

export type SuppressionRule = {
  id: string;
  name: string;
  kind: RuleKind;
  params: Record<string, unknown>;
  applies_to: RuleAppliesTo;
  channels: string[];
  position: number;
  enabled: boolean;
};

export type AddSuppressionResult = { added: number; duplicates: number; invalid: number; repeated: number };

export type ConsentLogEntry = {
  id: string;
  action: string;
  channel: string | null;
  purpose: string | null;
  source: string;
  source_id: string | null;
  consent_version: number | null;
  service: string | null;
  contact: string | null;
  created_at: string;
};

const REASONS: Record<string, string> = {
  unsubscribe: 'Unsubscribed',
  hard_bounce: 'Hard bounce',
  complaint: 'Spam complaint',
  invalid_token: 'Invalid push token',
  push_unsubscribed: 'Push turned off',
  provider_opt_out: 'Opted out at provider',
  inbound_stop: 'Replied STOP',
  manual: 'Added manually',
  import: 'Imported list',
  dnd: 'Do-not-disturb',
  opted_out: 'Opted out (legal)',
  excluded: 'Exclusion list',
  service_unsubscribe: 'Left a service',
  profile_inactive: 'Profile inactive',
  no_contact: 'No address',
  no_consent: 'No consent',
  not_subscribed: 'Not subscribed',
  rule: 'Suppression rule',
  channel_not_live: 'Channel not live',
  other: 'Other',
};

export function suppressionReasonLabel(code: string | null | undefined): string {
  if (!code) return '—';
  return REASONS[code] ?? code.replace(/_/g, ' ');
}

export const SUPPRESSION_CHANNELS: { value: SuppressionChannel; label: string }[] = [
  { value: '*', label: 'All channels' },
  { value: 'email', label: 'Email' },
  { value: 'sms', label: 'SMS' },
  { value: 'whatsapp', label: 'WhatsApp' },
  { value: 'rcs', label: 'RCS' },
  { value: 'web_push', label: 'Web push' },
];

export function channelName(ch: string | null | undefined): string {
  return SUPPRESSION_CHANNELS.find((c) => c.value === ch)?.label ?? (ch || '—');
}

export const RULE_KINDS: { value: RuleKind; label: string; hint: string; defaults: Record<string, unknown> }[] = [
  { value: 'frequency_cap', label: 'Frequency cap', hint: 'Skip people who already got N messages in the last D days.', defaults: { max: 3, days: 7, scope: 'channel' } },
  { value: 'recent_bounce', label: 'Recent failure', hint: 'Skip people whose last send failed in the last D days.', defaults: { days: 30 } },
  { value: 'domain_block', label: 'Block domains', hint: 'Skip email addresses at these domains (sub-domains included).', defaults: { domains: [] } },
  { value: 'profile_condition', label: 'Profile conditions', hint: 'Skip profiles that match conditions on any profile field, custom fields included.', defaults: { match: 'all', conditions: [{ field: 'city', op: 'equals', value: '' }] } },
];
/** Older single-field rules still run and display; editing one turns it into a profile-conditions rule. */
export const LEGACY_RULE_KINDS: Record<string, string> = { field_equals: 'Profile field equals' };
export const ruleKindLabel = (kind: string) => RULE_KINDS.find((k) => k.value === kind)?.label ?? LEGACY_RULE_KINDS[kind] ?? kind;

const EMPTY_OPS: RuleOperator[] = [{ value: 'is_empty', label: 'is empty', input: 'none' }, { value: 'not_empty', label: 'is not empty', input: 'none' }];
/** Operators per field type; mirrors pref__rule_predicate in SQL 151. */
export const OPERATORS: Record<FieldKind, RuleOperator[]> = {
  text: [
    { value: 'equals', label: 'is', input: 'text' }, { value: 'not_equals', label: 'is not', input: 'text' },
    { value: 'in', label: 'is one of', input: 'list' }, { value: 'not_in', label: 'is not one of', input: 'list' },
    { value: 'contains', label: 'contains', input: 'text' }, { value: 'not_contains', label: 'does not contain', input: 'text' },
    { value: 'starts_with', label: 'starts with', input: 'text' }, { value: 'ends_with', label: 'ends with', input: 'text' },
    ...EMPTY_OPS,
  ],
  json: [
    { value: 'contains', label: 'contains', input: 'text' }, { value: 'not_contains', label: 'does not contain', input: 'text' },
    { value: 'equals', label: 'is exactly', input: 'text' }, ...EMPTY_OPS,
  ],
  number: [
    { value: 'equals', label: '=', input: 'number' }, { value: 'not_equals', label: '≠', input: 'number' },
    { value: 'gt', label: 'greater than', input: 'number' }, { value: 'gte', label: 'at least', input: 'number' },
    { value: 'lt', label: 'less than', input: 'number' }, { value: 'lte', label: 'at most', input: 'number' },
    { value: 'between', label: 'between', input: 'number_range' },
    { value: 'in', label: 'is one of', input: 'list' }, { value: 'not_in', label: 'is not one of', input: 'list' },
    ...EMPTY_OPS,
  ],
  date: [
    { value: 'equals', label: 'is on', input: 'date' }, { value: 'not_equals', label: 'is not on', input: 'date' },
    { value: 'before', label: 'is before', input: 'date' }, { value: 'after', label: 'is after', input: 'date' },
    { value: 'between', label: 'is between', input: 'date_range' },
    { value: 'within_last_days', label: 'in the last … days', input: 'days' },
    { value: 'more_than_days_ago', label: 'more than … days ago', input: 'days' },
    { value: 'within_next_days', label: 'in the next … days', input: 'days' },
    ...EMPTY_OPS,
  ],
  datetime: [],
  boolean: [
    { value: 'is_true', label: 'is yes', input: 'none' }, { value: 'is_false', label: 'is no', input: 'none' },
    { value: 'is_empty', label: 'is not set', input: 'none' }, { value: 'not_empty', label: 'is set', input: 'none' },
  ],
};
OPERATORS.datetime = OPERATORS.date;

export const operatorsFor = (kind: FieldKind | undefined): RuleOperator[] => OPERATORS[kind ?? 'text'] ?? OPERATORS.text;

/** "mobile_country_code" → "Mobile country code". */
export function fieldLabel(field: string): string {
  const s = field.replace(/_/g, ' ').trim();
  return s ? s[0].toUpperCase() + s.slice(1) : field;
}

/** Split a pasted list (commas or new lines) into trimmed, non-empty values. */
export function parseValueList(text: string): string[] {
  return [...new Set(text.split(/[,\n]/).map((v) => v.trim()).filter(Boolean))];
}

/** Turn an older field_equals rule into the conditions shape the editor uses. */
export function toConditionParams(kind: RuleKind, params: Record<string, unknown>): { match: 'all' | 'any'; conditions: ProfileCondition[] } {
  if (kind === 'field_equals') return { match: 'all', conditions: [{ field: String(params.field ?? 'city'), op: 'equals', value: String(params.value ?? '') }] };
  const conditions = Array.isArray(params.conditions) ? (params.conditions as ProfileCondition[]) : [];
  return { match: params.match === 'any' ? 'any' : 'all', conditions: conditions.length ? conditions : [{ field: 'city', op: 'equals', value: '' }] };
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const isNum = (v: string | undefined) => v !== undefined && v.trim() !== '' && Number.isFinite(Number(v));

/** Client-side check of one condition; returns an error or null. The server re-checks everything. */
export function validateCondition(c: ProfileCondition, fields: RuleField[]): string | null {
  const f = fields.find((x) => x.field === c.field);
  if (!f) return 'Pick a profile field.';
  const op = operatorsFor(f.kind).find((o) => o.value === c.op);
  if (!op) return `Pick a condition for ${fieldLabel(c.field)}.`;
  const v = (c.value ?? '').trim(), v2 = (c.value2 ?? '').trim();
  if (v.length > 500 || v2.length > 500) return 'Values are limited to 500 characters.';
  switch (op.input) {
    case 'text': return v ? null : `Enter a value for ${fieldLabel(c.field)}.`;
    case 'number': return isNum(v) ? null : `Enter a number for ${fieldLabel(c.field)}.`;
    case 'date': return DATE_RE.test(v) ? null : `Pick a date for ${fieldLabel(c.field)}.`;
    case 'days': return /^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 36500 ? null : 'Days must be a whole number from 1.';
    case 'number_range': return isNum(v) && isNum(v2) && Number(v) <= Number(v2) ? null : 'Enter a range: from ≤ to.';
    case 'date_range': return DATE_RE.test(v) && DATE_RE.test(v2) && v <= v2 ? null : 'Pick a date range: from ≤ to.';
    case 'list': {
      const list = c.values ?? [];
      if (!list.length || list.length > 500) return 'List 1–500 values.';
      if (f.kind === 'number' && !list.every((x) => isNum(x))) return 'Every value in the list must be a number.';
      return null;
    }
    default: return null;
  }
}

/** Keep only the keys the operator needs, so the stored rule is clean. */
export function cleanCondition(c: ProfileCondition, fields: RuleField[]): ProfileCondition {
  const kind = fields.find((x) => x.field === c.field)?.kind;
  const input = operatorsFor(kind).find((o) => o.value === c.op)?.input ?? 'none';
  const out: ProfileCondition = { field: c.field, op: c.op };
  if (input === 'list') out.values = c.values ?? [];
  else if (input !== 'none') out.value = (c.value ?? '').trim();
  if (input === 'number_range' || input === 'date_range') out.value2 = (c.value2 ?? '').trim();
  return out;
}

export function describeCondition(c: ProfileCondition): string {
  const all = Object.values(OPERATORS).flat();
  const op = all.find((o) => o.value === c.op);
  const label = op?.label ?? c.op;
  const name = fieldLabel(c.field);
  if (c.values?.length) return `${name} ${label} ${c.values.slice(0, 3).join(', ')}${c.values.length > 3 ? ` +${c.values.length - 3}` : ''}`;
  if (c.value2) return `${name} ${label} ${c.value} and ${c.value2}`;
  if (op?.input === 'days' || label.includes('…')) return `${name} ${label.replace('…', String(c.value ?? ''))}`;
  if (c.value === undefined || c.value === '') return `${name} ${label}`;
  return op?.input === 'text' ? `${name} ${label} "${c.value}"` : `${name} ${label} ${c.value}`;
}

const num = (v: unknown) => (typeof v === 'number' ? v : Number(v));

/** Client-side check mirroring suppression_rule_save's validation; returns an error message or null. */
export function validateRule(kind: RuleKind, params: Record<string, unknown>, name: string): string | null {
  if (!name.trim()) return 'Give the rule a name.';
  if (name.trim().length > 120) return 'Name is too long (max 120).';
  if (kind === 'frequency_cap') {
    const max = num(params.max), days = num(params.days);
    if (!Number.isInteger(max) || max < 1 || max > 100) return 'Max messages must be 1–100.';
    if (!Number.isInteger(days) || days < 1 || days > 90) return 'Window must be 1–90 days.';
  } else if (kind === 'recent_bounce') {
    const days = num(params.days);
    if (!Number.isInteger(days) || days < 1 || days > 365) return 'Window must be 1–365 days.';
  } else if (kind === 'domain_block') {
    const list = Array.isArray(params.domains) ? params.domains : [];
    if (!list.length || list.length > 200) return 'List 1–200 domains.';
    if (list.some((d) => !/^@?(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(String(d).trim()))) return 'One of the domains is not valid.';
  } else if (kind === 'profile_condition') {
    const list = Array.isArray(params.conditions) ? params.conditions : [];
    if (!list.length) return 'Add at least one condition.';
    if (list.length > 10) return 'A rule can have up to 10 conditions.';
  } else if (kind === 'field_equals') {
    if (!/^[a-z_][a-z0-9_]{0,62}$/.test(String(params.field ?? ''))) return 'Pick a profile field.';
    const v = String(params.value ?? '');
    if (!v.trim() || v.length > 200) return 'Enter a value (max 200 characters).';
  }
  return null;
}

export function describeRule(rule: Pick<SuppressionRule, 'kind' | 'params' | 'applies_to' | 'channels'>): string {
  const p = rule.params;
  let what: string;
  switch (rule.kind) {
    case 'frequency_cap':
      what = `${p.max}+ messages in the last ${p.days} days${p.scope === 'all' ? ' (any channel)' : ''}`;
      break;
    case 'recent_bounce': what = `A failed send in the last ${p.days} days`; break;
    case 'domain_block': what = `Email at ${(Array.isArray(p.domains) ? p.domains : []).slice(0, 3).join(', ')}${Array.isArray(p.domains) && p.domains.length > 3 ? ` +${p.domains.length - 3}` : ''}`; break;
    case 'field_equals': what = `${fieldLabel(String(p.field))} is "${String(p.value)}"`; break;
    case 'profile_condition': {
      const conds = Array.isArray(p.conditions) ? (p.conditions as ProfileCondition[]) : [];
      what = conds.map(describeCondition).join(p.match === 'any' ? ' or ' : ' and ');
      break;
    }
    default: what = rule.kind;
  }
  const scope = rule.channels.length ? rule.channels.map(channelName).join(', ') : 'all channels';
  return `${what} · ${scope} · ${rule.applies_to === 'all' ? 'marketing + transactional' : 'marketing only'}`;
}

/** Split a pasted domain list (commas, spaces, new lines) into clean entries. */
export function parseDomains(text: string): string[] {
  return Array.from(new Set(text.split(/[\s,;]+/).map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean)));
}

/** CSV cell, safe against spreadsheet formula injection (=, +, -, @, tab, CR prefixed with '). */
export function csvCell(value: unknown): string {
  let s = value == null ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function hubRowsToCsv(rows: HubRow[]): string {
  const head = ['contact', 'channel', 'reason', 'legal', 'source', 'detail', 'since', 'expires_at', 'customer_id'];
  const lines = rows.map((r) => [r.contact, r.channel, r.reason, r.legal ? 'yes' : 'no', r.source, r.detail, r.since, r.expires_at, r.customer_id].map(csvCell).join(','));
  return [head.join(','), ...lines].join('\r\n');
}

export function consentActionLabel(action: string): string {
  return ({ subscribe: 'Subscribed', resubscribe: 'Re-subscribed', unsubscribe: 'Unsubscribed', confirm: 'Confirmed', expire: 'Expired', opt_out: 'Opted out', opt_in: 'Opt-out removed' } as Record<string, string>)[action] ?? action;
}

export type EligibilityMode = 'shadow' | 'enforce';
export type EligibilitySummary = { checked: number; eligible: number; reasons: Record<string, number>; rules: Record<string, number> };

/** "By web push: 12 of 300 people." People without an address on the channel are left out: they get nothing either way. */
export function wouldSkipText(channel: string, s: EligibilitySummary): string {
  const could = s.checked - (s.reasons.no_contact ?? 0);
  return `By ${channel} today: ${(could - s.eligible).toLocaleString()} of ${could.toLocaleString()} people would be skipped.`;
}
