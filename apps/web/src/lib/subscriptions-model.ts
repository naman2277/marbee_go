// Pure helpers for the Subscriptions module (D-055). No Supabase import, so unit tests run in plain node.

export type ServiceChannel = 'email' | 'sms' | 'web_push' | 'whatsapp' | 'mobile_app';
export type SubscriptionStatus = 'pending' | 'active' | 'unsubscribed' | 'expired';
export type ReachReason = 'inactive' | 'excluded' | 'no_contact' | 'no_consent' | 'channel_not_live';
export type MatchKind = 'email' | 'mobile' | 'customer_id';

/** Server result of sub_subscribe / sub_subscribe_contacts / sub_subscribe_audience. */
export type SubscribeResult = {
  added: number;
  resubscribed: number;
  already: number;
  skipped: number;
  status: 'active' | 'pending';
  values?: number;
  matched?: number;
  audience?: string;
};

export const MAX_PASTE_VALUES = 50_000;

const REASON_LABELS: Record<ReachReason, string> = {
  no_consent: 'No consent for this channel',
  no_contact: 'No email / mobile / device',
  excluded: 'Excluded (suppression list)',
  inactive: 'Profile deleted or inactive',
  channel_not_live: 'Channel not live yet',
};

export function reachReasonLabel(reason: string | null | undefined): string {
  if (!reason) return 'Reachable';
  return REASON_LABELS[reason as ReachReason] ?? reason.replace(/_/g, ' ');
}

/** Split pasted text into distinct values (newlines, commas, semicolons, tabs). Order kept, capped. */
export function parsePastedValues(text: string, max = MAX_PASTE_VALUES): { values: string[]; truncated: boolean } {
  const seen = new Set<string>();
  const values: string[] = [];
  for (const raw of text.split(/[\n\r,;\t]+/)) {
    const v = raw.trim().replace(/^["']|["']$/g, '').trim();
    if (!v) continue;
    const key = v.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (values.length >= max) return { values, truncated: true };
    values.push(v);
  }
  return { values, truncated: false };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Guess whether a pasted list is emails, mobiles or customer IDs (majority of the first 200 values). */
export function guessMatchKind(values: string[]): MatchKind {
  const sample = values.slice(0, 200);
  let email = 0, mobile = 0, id = 0;
  for (const v of sample) {
    if (v.includes('@')) email += 1;
    else if (UUID_RE.test(v)) id += 1;
    else if (v.replace(/\D/g, '').length >= 7 && !/[a-z]/i.test(v)) mobile += 1;
  }
  if (id > email && id > mobile) return 'customer_id';
  if (mobile > email) return 'mobile';
  return 'email';
}

/** One plain sentence for a subscribe result. */
export function describeSubscribeResult(r: SubscribeResult): string {
  const parts: string[] = [];
  const added = r.added + r.resubscribed;
  parts.push(`${added.toLocaleString()} ${r.status === 'pending' ? 'added as pending (awaiting confirmation)' : 'subscribed'}`);
  if (r.resubscribed) parts.push(`${r.resubscribed.toLocaleString()} of them re-subscribed`);
  if (r.already) parts.push(`${r.already.toLocaleString()} already subscribed`);
  if (r.values !== undefined && r.matched !== undefined && r.values > r.matched) {
    parts.push(`${(r.values - r.matched).toLocaleString()} not found in this workspace`);
  } else if (r.skipped) {
    parts.push(`${r.skipped.toLocaleString()} skipped (deleted or not in this workspace)`);
  }
  return `${parts.join(' · ')}.`;
}

/** Share of active subscribers that can actually be messaged (0–100, whole number). */
export function reachablePct(reachable: number, active: number): number {
  if (!active) return 0;
  return Math.round((Math.min(reachable, active) / active) * 100);
}

export function netChange(joined: number, left: number): { value: number; label: string; tone: 'up' | 'down' | 'flat' } {
  const value = joined - left;
  return { value, label: `${value > 0 ? '+' : ''}${value.toLocaleString()}`, tone: value > 0 ? 'up' : value < 0 ? 'down' : 'flat' };
}

export function formatRelativeTime(iso: string, now = Date.now()): string {
  const diff = now - new Date(iso).getTime();
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 365) return `${days}d ago`;
  return new Date(iso).toLocaleDateString();
}

export function slugifyServiceName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64) || 'service';
}
