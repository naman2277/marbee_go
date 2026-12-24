// Personal links to the unsubscribe page and the preference centre (D-106).
//
// A link carries a small signed note: which workspace, which customer, which channel and which message it came from. It holds no
// name or address, and it cannot be changed or guessed without the workspace's key (preference_link_keys, server only).
// Senders: preferenceLinks() gives the addresses for {{unsubscribe_url}} and {{preferences_url}}, and the two mail headers
// that make Gmail and Yahoo show their own "Unsubscribe" button (RFC 8058).

export type PrefLink = {
  tenant_id: string; environment: string; customer_id: string;
  /** First 12 characters of md5(tenant:address), so an old mailbox cannot read a profile that has a new address. */
  email_code?: string; channel?: string; service_id?: string; source_type?: string; source_id?: string;
  test?: boolean; made_at?: number;
};

const utf8 = new TextEncoder();
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const PREF_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PREF_FIELDS = ['tenant_id', 'environment', 'customer_id', 'email_code', 'channel', 'service_id', 'source_type', 'source_id'] as const;

async function prefKey(key: string, use: 'sign' | 'verify') {
  return await crypto.subtle.importKey('raw', utf8.encode(`pref-link:${key}`), { name: 'HMAC', hash: 'SHA-256' }, false, [use]);
}

export async function makePrefToken(key: string, link: PrefLink, now = Date.now()): Promise<string> {
  const note = [1, ...PREF_FIELDS.map((f) => link[f] ?? 0), link.test ? 1 : 0, Math.floor((link.made_at ?? now) / 1000)];
  const body = b64(utf8.encode(JSON.stringify(note)));
  return `${body}.${b64(new Uint8Array(await crypto.subtle.sign('HMAC', await prefKey(key, 'sign'), utf8.encode(body))))}`;
}

/** The note inside a link, or null when it is damaged, changed or not ours. keyOf reads the key of the workspace it names. */
export async function readPrefToken(token: unknown, keyOf: (tenantId: string) => Promise<string | null>): Promise<PrefLink | null> {
  if (typeof token !== 'string' || token.length > 900 || !/^[\w-]+\.[\w-]+$/.test(token)) return null;
  const [body, mark] = token.split('.');
  try {
    const v = JSON.parse(new TextDecoder().decode(unb64(body)));
    if (!Array.isArray(v) || v[0] !== 1 || v.length !== PREF_FIELDS.length + 3) return null;
    const out = Object.fromEntries(PREF_FIELDS.flatMap((f, i) => (typeof v[i + 1] === 'string' ? [[f, v[i + 1]]] : []))) as unknown as PrefLink;
    if (!PREF_UUID.test(out.tenant_id ?? '') || !PREF_UUID.test(out.customer_id ?? '')) return null;
    const key = await keyOf(out.tenant_id);
    if (!key || !(await crypto.subtle.verify('HMAC', await prefKey(key, 'verify'), unb64(mark), utf8.encode(body)))) return null;
    return { ...out, test: v[PREF_FIELDS.length + 1] === 1, made_at: Number(v[PREF_FIELDS.length + 2]) * 1000 };
  } catch { return null; }
}

/** For senders. app: the address of the Marbee app; functions: https://<project>.supabase.co/functions/v1 */
export async function preferenceLinks(key: string, link: PrefLink, app: string, functions: string) {
  const token = await makePrefToken(key, link);
  return {
    unsubscribe_url: `${app}/u/${token}`,
    preferences_url: `${app}/preferences/${token}`,
    headers: { 'List-Unsubscribe': `<${functions}/preference-centre?t=${token}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
  };
}
