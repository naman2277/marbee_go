// SSRF guard for connector targets (D-060). URL targets (REST, webhooks) and host targets (SFTP, databases) are
// checked by name, then DNS-resolved and refused if ANY address is private / loopback / link-local (cloud
// metadata) / CGNAT / reserved. The resolver is injected so tests can prove the rebinding case.
//
// Residual risk (documented): fetch() resolves again at connect time, so a DNS answer that flips between the check
// and the connect is not fully closed for HTTP targets; redirects are never followed and the window is ~ms. TCP
// targets (SFTP, DB) connect to the address that was checked (resolveHost returns it).

import { isPrivateAddress } from '../net-guard.ts';
import { ConnectorError } from './core.ts';

export type Resolver = (host: string) => Promise<string[] | null>; // null = lookup not available here

const GUARD_BLOCKED_HOSTS = new Set(['localhost', 'metadata', 'metadata.google.internal', 'instance-data']);
const GUARD_BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home.arpa', '.intranet', '.corp'];
const BLOCKED_PORTS = new Set([25, 465, 587, 6379, 11211, 2375, 2376, 9200]); // SMTP, Redis, memcached, Docker, ES

const isV4 = (h: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(h);

/** Check a host (name or IP literal). Returns the addresses to connect to (the checked ones). */
export async function resolveHost(rawHost: string, resolve: Resolver, port?: number): Promise<string[]> {
  const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) throw new ConnectorError('blocked', 'No host given');
  if (port !== undefined && (BLOCKED_PORTS.has(port) || port < 1 || port > 65535)) throw new ConnectorError('blocked', `Port ${port} is not allowed`);
  if (GUARD_BLOCKED_HOSTS.has(host) || GUARD_BLOCKED_SUFFIXES.some((s) => host.endsWith(s))) throw new ConnectorError('blocked', 'Internal hostnames are not allowed');
  if (isV4(host) || host.includes(':')) {
    if (isPrivateAddress(host)) throw new ConnectorError('blocked', 'Private or internal IP addresses are not allowed');
    return [host];
  }
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) throw new ConnectorError('blocked', 'Numeric host forms are not allowed');
  if (!host.includes('.')) throw new ConnectorError('blocked', 'Single-label hostnames are not allowed');
  const addrs = await resolve(host);
  if (addrs === null) return [host]; // runtime without DNS: name checks above still applied
  if (!addrs.length) throw new ConnectorError('network', 'Hostname does not resolve');
  if (addrs.some(isPrivateAddress)) throw new ConnectorError('blocked', 'Hostname resolves to a private or internal address');
  return addrs;
}

export async function guardUrlWith(raw: string, resolve: Resolver): Promise<void> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConnectorError('config', 'Invalid URL');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new ConnectorError('blocked', 'Only http(s) URLs are allowed');
  if (url.username || url.password) throw new ConnectorError('blocked', 'URLs with embedded credentials are not allowed');
  await resolveHost(url.hostname, resolve, url.port ? Number(url.port) : undefined);
}

/** Deno resolver (edge runtime). */
export const denoResolver: Resolver = async (host) => {
  // deno-lint-ignore no-explicit-any
  const r = (globalThis as any).Deno?.resolveDns as undefined | ((h: string, t: string) => Promise<string[]>);
  if (!r) return null;
  const out: string[] = [];
  let unavailable = 0;
  for (const t of ['A', 'AAAA']) {
    try {
      out.push(...await r(host, t));
    } catch (e) {
      if (!(e instanceof Error && /NotFound|NXDOMAIN|no data|not found/i.test(`${e.name} ${e.message}`))) unavailable += 1;
    }
  }
  return out.length ? out : unavailable ? null : [];
};
