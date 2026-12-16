// Preference centre — pure helpers (no Supabase import, unit-tested in apps/web/tests/preferences.test.ts). D-056.

export type SuppressionChannel = 'email' | 'sms' | 'whatsapp' | 'rcs' | 'web_push' | '*';
export type AddressType = 'email' | 'phone' | 'domain';
export type RuleKind = 'recent_bounce' | 'frequency_cap' | 'domain_block' | 'field_equals';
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
  { value: 'field_equals', label: 'Profile field equals', hint: 'Skip profiles where a field has this value (case-insensitive).', defaults: { field: 'city', value: '' } },
];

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
    case 'field_equals': what = `${String(p.field)} = "${String(p.value)}"`; break;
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
