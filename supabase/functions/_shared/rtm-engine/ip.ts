// RTM engine — client IP + CIDR helpers for the per-source IP allowlist (D-045 addendum, sql/135).
// Pure, dependency-free; shared by the rtm-events edge function, the console (lockout warnings) and the tests.
//
// Rules
//   * IPv4 and IPv6; an IPv4-mapped IPv6 address (::ffff:a.b.c.d) is treated as the IPv4 address it carries.
//   * IPv4 octets must be plain decimals 0–255 (no leading zeros — "010" is ambiguous, so it is refused).
//   * A range may be written with host bits set (10.1.2.3/24); it is normalised to its network (10.1.2.0/24).
//   * The allowlist is OFF when empty (any IP allowed). With entries, an unknown/missing IP is denied (fail closed).

export type Ip = { v: 4 | 6; n: bigint };
export type Cidr = { v: 4 | 6; n: bigint; len: number };

const MAX_LEN = { 4: 32, 6: 128 } as const;
const MAPPED_PREFIX = 0xffffn << 32n; // ::ffff:0:0/96

function parseV4(s: string): bigint | null {
  const parts = s.split('.');
  if (parts.length !== 4) return null;
  let n = 0n;
  for (const p of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(p)) return null;
    const x = Number(p);
    if (x > 255) return null;
    n = (n << 8n) | BigInt(x);
  }
  return n;
}

function parseV6(s: string): bigint | null {
  if (!/^[0-9a-fA-F:.]+$/.test(s) || s.length > 45) return null;
  let tail: bigint | null = null;
  let body = s;
  // Embedded IPv4 at the end (::ffff:1.2.3.4, 64:ff9b::1.2.3.4)
  const lastColon = s.lastIndexOf(':');
  if (s.includes('.')) {
    tail = parseV4(s.slice(lastColon + 1));
    if (tail === null) return null;
    body = s.slice(0, lastColon + 1) + '0:0';
  }
  const dbl = body.split('::');
  if (dbl.length > 2) return null;
  const groups = (x: string) => (x === '' ? [] : x.split(':'));
  const head = groups(dbl[0]);
  const rest = dbl.length === 2 ? groups(dbl[1]) : [];
  const total = head.length + rest.length;
  if (dbl.length === 1 ? total !== 8 : total > 7) return null;
  const all = [...head, ...Array(8 - total).fill('0'), ...rest];
  let n = 0n;
  for (const g of all) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null;
    n = (n << 16n) | BigInt(parseInt(g, 16));
  }
  if (tail !== null) n = (n & ~0xffffffffn) | tail;
  return n;
}

/** Parse one IP address (no port, no zone, no brackets). IPv4-mapped IPv6 → IPv4. */
export function parseIp(raw: unknown): Ip | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s || s.length > 45) return null;
  if (!s.includes(':')) { const n = parseV4(s); return n === null ? null : { v: 4, n }; }
  const n = parseV6(s);
  if (n === null) return null;
  if (n >> 32n === MAPPED_PREFIX >> 32n) return { v: 4, n: n & 0xffffffffn };
  return { v: 6, n };
}

/** Parse "ip" or "ip/len". Host bits are cleared. Mapped IPv6 ranges are refused (enter them as IPv4). */
export function parseCidr(raw: unknown): Cidr | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  const [addr, len, extra] = s.split('/');
  if (extra !== undefined || !addr) return null;
  const v: 4 | 6 = addr.includes(':') ? 6 : 4;
  const n0 = v === 4 ? parseV4(addr) : parseV6(addr);
  if (n0 === null) return null;
  let l: number = MAX_LEN[v];
  if (len !== undefined) {
    if (!/^\d{1,3}$/.test(len)) return null;
    l = Number(len);
    if (l > MAX_LEN[v]) return null;
  }
  if (v === 6 && n0 >> 32n === MAPPED_PREFIX >> 32n) return null;
  const bits = BigInt(MAX_LEN[v]);
  const mask = l === 0 ? 0n : ((1n << BigInt(l)) - 1n) << (bits - BigInt(l));
  return { v, n: n0 & mask, len: l };
}

export function ipInCidr(ip: Ip, c: Cidr): boolean {
  if (ip.v !== c.v) return false;
  if (c.len === 0) return true;
  const shift = BigInt(MAX_LEN[c.v] - c.len);
  return ip.n >> shift === c.n >> shift;
}

/**
 * The allowlist decision. Empty / missing list → allowed (feature off). Otherwise the IP must parse and fall in
 * one of the ranges; anything else (no trusted IP, garbage, other family) is denied.
 */
export function isIpAllowed(ip: string | null | undefined, cidrs: readonly string[] | null | undefined): boolean {
  if (!cidrs || cidrs.length === 0) return true;
  const p = parseIp(ip);
  if (!p) return false;
  for (const c of cidrs) {
    const r = parseCidr(c);
    if (r && ipInCidr(p, r)) return true;
  }
  return false;
}

export function formatIp(ip: Ip): string {
  if (ip.v === 4) return [24n, 16n, 8n, 0n].map((s) => String((ip.n >> s) & 0xffn)).join('.');
  const g = Array.from({ length: 8 }, (_, i) => Number((ip.n >> BigInt((7 - i) * 16)) & 0xffffn));
  // longest run of ≥ 2 zero groups → "::" (RFC 5952)
  let best = -1, bestLen = 0;
  for (let i = 0; i < 8;) {
    if (g[i] !== 0) { i++; continue; }
    let j = i; while (j < 8 && g[j] === 0) j++;
    if (j - i > bestLen && j - i >= 2) { best = i; bestLen = j - i; }
    i = j;
  }
  const hex = (a: number[]) => a.map((x) => x.toString(16)).join(':');
  return best < 0 ? hex(g) : `${hex(g.slice(0, best))}::${hex(g.slice(best + bestLen))}`;
}

/** Canonical text of a range ("10.1.2.0/24", "2001:db8::/32", single hosts as /32 or /128), or null if invalid. */
export function normalizeCidr(raw: unknown): string | null {
  const c = parseCidr(raw);
  return c ? `${formatIp({ v: c.v, n: c.n })}/${c.len}` : null;
}

/** Canonical text of an address, or null. */
export function normalizeIp(raw: unknown): string | null {
  const p = parseIp(raw);
  return p ? formatIp(p) : null;
}

/** Wider than /16 (IPv4) or /32 (IPv6) needs an explicit confirmation; /0 is never allowed. */
export function cidrWidth(raw: unknown): 'invalid' | 'everything' | 'wide' | 'ok' {
  const c = parseCidr(raw);
  if (!c) return 'invalid';
  if (c.len === 0) return 'everything';
  return c.len < (c.v === 4 ? 16 : 32) ? 'wide' : 'ok';
}

/** For lists in the UI: 203.0.113.x / 2001:db8:85a3:x. Full addresses only where an admin needs them. */
export function maskIp(raw: unknown): string {
  const p = parseIp(raw);
  if (!p) return '—';
  if (p.v === 4) return formatIp(p).split('.').slice(0, 3).join('.') + '.x';
  const g = Array.from({ length: 3 }, (_, i) => Number((p.n >> BigInt((7 - i) * 16)) & 0xffffn).toString(16));
  return `${g.join(':')}:x`;
}

// ------------------------------------------------------------------------------------------- the caller's IP

/**
 * Where the trustworthy client IP comes from. NEVER the left-most X-Forwarded-For entry — the caller writes that.
 *   'x-real-ip'          the edge proxy's own header (overwritten, not appended)
 *   'cf-connecting-ip'   Cloudflare's header (overwritten by Cloudflare)
 *   'xff-rightmost'      the last X-Forwarded-For entry — the one appended by the proxy closest to us
 *   'xff-rightmost-2'    the second-to-last entry (when two proxies append)
 * Chosen per deployment after checking on the real platform (RTM_TRUSTED_IP_HEADER); unset → no trusted IP,
 * so sources WITH an allowlist fail closed and sources without one are unaffected.
 */
export type IpStrategy = 'x-real-ip' | 'cf-connecting-ip' | 'xff-rightmost' | 'xff-rightmost-2';
export const IP_STRATEGIES: readonly IpStrategy[] = ['x-real-ip', 'cf-connecting-ip', 'xff-rightmost', 'xff-rightmost-2'];

export function asStrategy(v: unknown): IpStrategy | null {
  return typeof v === 'string' && (IP_STRATEGIES as readonly string[]).includes(v.trim().toLowerCase()) ? (v.trim().toLowerCase() as IpStrategy) : null;
}

type HeaderBag = { get(name: string): string | null };

// Addresses a public API caller can never have as seen from the platform edge: if the chosen header yields one, the
// strategy is picking an internal proxy hop (every caller would share it), so it is not trusted.
const NON_PUBLIC = ['0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.168.0.0/16',
  '::/128', '::1/128', 'fc00::/7', 'fe80::/10'].map((c) => parseCidr(c)!);

export function isPublicIp(raw: unknown): boolean {
  const p = parseIp(raw);
  return Boolean(p) && !NON_PUBLIC.some((c) => ipInCidr(p!, c));
}

export function trustedClientIp(headers: HeaderBag, strategy: IpStrategy | null): string | null {
  if (!strategy) return null;
  let v: string | null = null;
  if (strategy === 'x-real-ip' || strategy === 'cf-connecting-ip') {
    const h = headers.get(strategy);
    // A single value is expected; a list means something upstream appended — do not guess.
    if (!h || h.includes(',')) return null;
    v = normalizeIp(h);
  } else {
    const xff = headers.get('x-forwarded-for');
    if (!xff) return null;
    const parts = xff.split(',').map((x) => x.trim()).filter(Boolean);
    const idx = parts.length - (strategy === 'xff-rightmost' ? 1 : 2);
    v = idx >= 0 ? normalizeIp(parts[idx]) : null;
  }
  return v && isPublicIp(v) ? v : null;
}
