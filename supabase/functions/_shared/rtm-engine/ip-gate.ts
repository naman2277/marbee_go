// RTM engine — the ingestion API's IP allowlist gate (sql/135). Runs AFTER the API key is known to be well-formed
// and BEFORE the body is read, parsed or queued:
//   key → (cached ≤ 45 s) source + ranges → caller IP in a range? → continue / 403 IP_NOT_ALLOWED.
// The database checks again, uncached, inside rtm_ingest_event_ip — this gate only stops bad calls early and cheaply.
// Rejections are aggregated in memory and written at most once per FLUSH_MS per source, so a flood cannot become a
// flood of database writes or log lines. (Counts still pending when an isolate shuts down are lost — acceptable for
// a statistic; every accepted event is recorded with its IP in the database.)
import { isIpAllowed } from './ip.ts';

type Rpc = { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }> };
export type Gate = { source_id: string; tenant_id: string; environment: string; cidrs: string[] };
export type GateDecision =
  | { ok: true; gate: Gate }
  | { ok: false; status: 401; code: 'UNAUTHORIZED' }
  | { ok: false; status: 403; code: 'IP_NOT_ALLOWED'; gate: Gate };

export const CACHE_MS = 45_000;
const FLUSH_MS = 5_000;
const MAX_CACHE = 1000;
const MAX_PENDING_IPS = 50;

export function createIpGate(opts: { now?: () => number; background?: (p: Promise<unknown>) => void; log?: (msg: string) => void } = {}) {
  const now = opts.now ?? Date.now;
  const background = opts.background ?? ((p: Promise<unknown>) => { void p; });
  const log = opts.log ?? ((m: string) => console.warn(m));
  const cache = new Map<string, { at: number; gate: Gate }>();
  const pending = new Map<string, { items: Map<string, number>; scheduled: boolean; lastLog: number }>();

  async function lookup(db: Rpc, keyHash: string): Promise<Gate | null> {
    const hit = cache.get(keyHash);
    if (hit && now() - hit.at < CACHE_MS) return hit.gate;
    const { data, error } = await db.rpc('rtm_source_gate', { p_key_hash: keyHash });
    if (error) throw new Error(`rtm_source_gate: ${error.message}`);
    if (!data || typeof data !== 'object') { cache.delete(keyHash); return null; } // unknown keys are never cached
    const d = data as Record<string, unknown>;
    const gate: Gate = { source_id: String(d.source_id), tenant_id: String(d.tenant_id), environment: String(d.environment),
      cidrs: Array.isArray(d.cidrs) ? d.cidrs.filter((x): x is string => typeof x === 'string') : [] };
    if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value as string);
    cache.set(keyHash, { at: now(), gate });
    return gate;
  }

  async function flush(db: Rpc, sourceId: string) {
    const p = pending.get(sourceId);
    if (!p) return;
    const items = [...p.items.entries()].map(([k, count]) => { const [reason, ip] = k.split('|'); return { ip, reason, count }; });
    p.items.clear(); p.scheduled = false;
    if (items.length === 0) return;
    const { error } = await db.rpc('rtm_ip_rejections_record', { p_source_id: sourceId, p_items: items });
    if (error) log(`rtm ip rejections not recorded: ${error.message}`);
  }

  function noteRejection(db: Rpc, gate: Gate, ip: string | null) {
    let p = pending.get(gate.source_id);
    if (!p) { p = { items: new Map(), scheduled: false, lastLog: 0 }; pending.set(gate.source_id, p); }
    const reason = ip ? 'not_allowed' : 'no_trusted_ip';
    let key = `${reason}|${ip ?? ''}`;
    if (!p.items.has(key) && p.items.size >= MAX_PENDING_IPS) key = `${reason}|*`;
    p.items.set(key, (p.items.get(key) ?? 0) + 1);
    if (now() - p.lastLog > 60_000) { p.lastLog = now(); log(`rtm: IP not allowed for source ${gate.source_id} (${reason}); further rejections this minute are only counted`); }
    if (!p.scheduled) {
      p.scheduled = true;
      background(new Promise((r) => setTimeout(r, FLUSH_MS)).then(() => flush(db, gate.source_id)));
    }
  }

  return {
    /** Decide for one request. `ip` must come from trustedClientIp() — never from a caller-controlled header. */
    async check(db: Rpc, keyHash: string, ip: string | null): Promise<GateDecision> {
      const gate = await lookup(db, keyHash);
      if (!gate) return { ok: false, status: 401, code: 'UNAUTHORIZED' };
      if (isIpAllowed(ip, gate.cidrs)) return { ok: true, gate };
      noteRejection(db, gate, ip);
      return { ok: false, status: 403, code: 'IP_NOT_ALLOWED', gate };
    },
    /** Tests: write pending rejection counts now. */
    flushAll: (db: Rpc) => Promise.all([...pending.keys()].map((s) => flush(db, s))),
    clear: () => { cache.clear(); pending.clear(); },
  };
}
