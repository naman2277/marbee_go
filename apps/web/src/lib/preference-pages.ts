// Marbee's two ready-made public pages: unsubscribe and preference centre (D-106).
// The server (function preference-centre, sql/233) decides everything; this file holds the texts, the types and the calls.
import type { ProfileCondition } from './preferences-model';

export type PageKind = 'unsubscribe' | 'centre';
export type MessageChannel = 'email' | 'sms' | 'whatsapp' | 'web_push';
export const MESSAGE_CHANNELS: Array<{ id: MessageChannel; label: string; hint: string }> = [
  { id: 'email', label: 'Email', hint: 'Offers and news by email' },
  { id: 'sms', label: 'SMS', hint: 'Offers and news by text message' },
  { id: 'whatsapp', label: 'WhatsApp', hint: 'Offers and news on WhatsApp' },
  { id: 'web_push', label: 'Browser notifications', hint: 'Notifications from our website' },
];
export const channelName = (id: string) => MESSAGE_CHANNELS.find((c) => c.id === id)?.label ?? id;
export const PROFILE_FIELDS = [
  { id: 'first_name', label: 'First name', auto: 'given-name' }, { id: 'last_name', label: 'Last name', auto: 'family-name' }, { id: 'city', label: 'City', auto: 'address-level2' },
  { id: 'state', label: 'State', auto: 'address-level1' }, { id: 'country', label: 'Country', auto: 'country-name' }, { id: 'pincode', label: 'PIN / postal code', auto: 'postal-code' },
] as const;

export type PageBrand = { company: string; logo_url: string; color: string; privacy_url: string; footer: string };
export type UnsubscribeSettings = {
  heading: string; text: string; button: string; done_heading: string; done_text: string;
  ask_email: boolean; ask_reason: boolean; reasons: string[]; offer_service: boolean; offer_centre: boolean;
};
export type ServiceRule = { id: string; show: 'all' | 'conditions' | 'hidden'; match?: 'all' | 'any'; conditions?: ProfileCondition[] };
export type CentreSettings = {
  heading: string; text: string; button: string; done_text: string; fields: string[]; channels: string[];
  services: ServiceRule[]; new_services: 'all' | 'hidden'; offer_all_off: boolean;
};
export type PreferencePages = { brand: PageBrand; unsubscribe: UnsubscribeSettings; centre: CentreSettings };

export const PAGE_DEFAULTS: PreferencePages = {
  brand: { company: '', logo_url: '', color: '#4f46e5', privacy_url: '', footer: '' },
  unsubscribe: {
    heading: 'Unsubscribe', text: 'You will no longer receive offers and news from us. Order updates and account messages still reach you.', button: 'Unsubscribe',
    done_heading: 'You are unsubscribed', done_text: 'It works right away. A message that is already on its way may still arrive.',
    ask_email: false, ask_reason: true, reasons: ['Too many messages', 'Not interesting for me', 'I never signed up', 'Something else'], offer_service: true, offer_centre: true,
  },
  centre: {
    heading: 'Your preferences', text: 'Choose what you hear from us, and where.', button: 'Save my choices', done_text: 'Your choices are saved.',
    fields: ['first_name', 'last_name'], channels: MESSAGE_CHANNELS.map((c) => c.id), services: [], new_services: 'all', offer_all_off: true,
  },
};

/** Saved values on top of Marbee's own; a value of the wrong kind counts as not set. */
function withDefaults<T extends object>(base: T, saved: unknown): T {
  const s = (saved && typeof saved === 'object' ? saved : {}) as Record<string, unknown>;
  return Object.fromEntries(Object.entries(base).map(([k, d]) => [k, Array.isArray(d) === Array.isArray(s[k]) && typeof s[k] === typeof d && s[k] !== null ? s[k] : d])) as T;
}
export const pagesOf = (row: { brand?: unknown; unsubscribe?: unknown; centre?: unknown } | null | undefined): PreferencePages => ({
  brand: withDefaults(PAGE_DEFAULTS.brand, row?.brand), unsubscribe: withDefaults(PAGE_DEFAULTS.unsubscribe, row?.unsubscribe), centre: withDefaults(PAGE_DEFAULTS.centre, row?.centre),
});

export const ruleFor = (centre: CentreSettings, serviceId: string): ServiceRule => centre.services.find((s) => s.id === serviceId) ?? { id: serviceId, show: centre.new_services };

/** What is wrong with the settings, in words, or null. The server checks again. */
export function pageProblem(p: PreferencePages): string | null {
  for (const [v, name] of [[p.brand.logo_url, 'The logo'], [p.brand.privacy_url, 'The privacy policy']] as const) if (v && !/^https:\/\/[^\s"'<>]+$/i.test(v)) return `${name} needs a full address that starts with https://`;
  if (!/^#[0-9a-f]{6}$/i.test(p.brand.color)) return 'Choose a colour';
  if (!p.unsubscribe.heading.trim() || !p.unsubscribe.button.trim()) return 'The unsubscribe page needs a heading and a button text';
  if (!p.centre.heading.trim() || !p.centre.button.trim()) return 'The preference centre needs a heading and a button text';
  if (p.centre.services.some((s) => s.show === 'conditions' && !s.conditions?.length)) return 'A subscription is set to "Only some customers" but has no condition';
  return null;
}

// ---- what a visitor's page gets
export type PublicPage = {
  ok: true; found: boolean; test: boolean; company: string; brand: unknown; unsubscribe: unknown; centre: unknown; channel: string; address?: string | null; same_address?: boolean; subscribed?: boolean;
  service?: { id: string; name: string } | null; fields?: Array<{ field: string; value: string }>;
  channels?: Array<{ channel: string; on: boolean; locked: boolean; address: string | null }>;
  services?: Array<{ id: string; name: string; description: string | null; channel: string; on: boolean }>;
};
export type PublicReply = { ok: false; code: string; error: string } | { ok: true; test?: boolean; found?: boolean; path?: string };
export type Choices = { channels?: Record<string, boolean>; services?: Record<string, boolean>; fields?: Record<string, string>; all_off?: boolean };

/** Turning a newsletter on also turns on its channel; turning a channel off leaves its newsletters as they are (nothing arrives). */
export function toggleService(c: Required<Omit<Choices, 'all_off'>>, page: Pick<PublicPage, 'channels'>, service: { id: string; channel: string }, on: boolean) {
  const channel = page.channels?.find((x) => x.channel === service.channel);
  return { ...c, services: { ...c.services, [service.id]: on }, channels: on && channel && !channel.locked ? { ...c.channels, [service.channel]: true } : c.channels };
}
