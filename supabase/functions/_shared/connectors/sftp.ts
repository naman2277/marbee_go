// SFTP connector (D-060 #6): pull files matching a pattern (CSV / Excel / JSONL) and push export files.
//
// The SSH transport is injected (SftpTransport). The connector logic — host-key pinning, file readiness (partial
// uploads), name patterns with dates, processed-file ledger, size limits, chunked reads, atomic push — is
// transport-independent and tested with a fixture server. Which transport runs on the Supabase edge runtime
// (raw TCP + SSH under Deno) is the Phase-2 spike; until it passes, SFTP runs are "live test pending".

import { ConnectorError, str } from './core.ts';
import type { Batch, ConnectorType, Ctx, TestResult } from './core.ts';
import { MAX_FILE_BYTES, parseAny, toCsv } from './files.ts';
import { resolveHost, type Resolver } from './guard.ts';

export type SftpEntry = { name: string; size: number; mtimeMs: number; isFile: boolean };
export type SftpSession = {
  /** SHA-256 fingerprint of the server host key, "SHA256:base64". */
  hostKeyFingerprint: string;
  list(dir: string): Promise<SftpEntry[]>;
  read(path: string, maxBytes: number): Promise<Uint8Array>;
  write(path: string, data: Uint8Array): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  close(): Promise<void>;
};
export type SftpConnect = (opts: { address: string; port: number; username: string; password?: string; privateKey?: string; passphrase?: string; timeoutMs: number }) => Promise<SftpSession>;
export type SftpTransport = { connect: SftpConnect; resolve: Resolver };

export type SftpCursor = { processed?: Record<string, string> }; // name → "size:mtime" already ingested

/** Turn a pattern with {today:DDMMYYYY}-style dates and * wildcards into a RegExp. */
export function patternToRegex(pattern: string, now: Date, tz = 'Asia/Kolkata'): RegExp {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  const fmt = (spec: string, d: { Y: string; M: string; D: string }) => spec.replace('YYYY', d.Y).replace('YY', d.Y.slice(2)).replace('MM', d.M).replace('DD', d.D);
  const today = { Y: get('year'), M: get('month'), D: get('day') };
  const yd = new Date(Date.UTC(+today.Y, +today.M - 1, +today.D) - 86_400_000);
  const yesterday = { Y: String(yd.getUTCFullYear()), M: String(yd.getUTCMonth() + 1).padStart(2, '0'), D: String(yd.getUTCDate()).padStart(2, '0') };
  let out = '';
  for (const tok of pattern.split(/(\{[^}]+\}|\*)/)) {
    if (!tok) continue;
    if (tok === '*') out += '.*';
    else if (tok.startsWith('{')) {
      const [which, spec = 'YYYYMMDD'] = tok.slice(1, -1).split(':');
      const d = which === 'yesterday' ? yesterday : today;
      out += fmt(spec, d).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    } else out += tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`, 'i');
}

const isTemp = (n: string) => /\.(part|tmp|filepart|crdownload|uploading)$/i.test(n) || n.startsWith('.');

function remoteDir(ctx: Ctx): string {
  const d = str(ctx.config.remote_path) || '/';
  if (d.includes('..')) throw new ConnectorError('config', 'Remote path must not contain ".."');
  return d.endsWith('/') ? d : `${d}/`;
}

async function open(ctx: Ctx, t: SftpTransport): Promise<SftpSession> {
  const host = str(ctx.config.host);
  const port = Number(ctx.config.port ?? 22) || 22;
  const username = str(ctx.config.username);
  if (!host || !username) throw new ConnectorError('config', 'Host and username are required');
  if (!ctx.secrets.password && !ctx.secrets.private_key) throw new ConnectorError('config', 'Set a password or an SSH private key');
  const [address] = await resolveHost(host, t.resolve, port); // SSRF guard: connect to the checked address
  let s: SftpSession;
  try {
    s = await t.connect({ address, port, username, password: ctx.secrets.password, privateKey: ctx.secrets.private_key, passphrase: ctx.secrets.passphrase, timeoutMs: ctx.limits.timeoutMs });
  } catch (e) {
    if (e instanceof ConnectorError) throw e;
    const m = e instanceof Error ? e.message : '';
    if (/auth|permission denied|password/i.test(m)) throw new ConnectorError('auth', 'Login refused (check username, password or key)');
    if (/timed? ?out/i.test(m)) throw new ConnectorError('timeout', 'Timed out connecting to the SFTP server');
    throw new ConnectorError('network', 'Could not connect to the SFTP server');
  }
  const pinned = str(ctx.config.host_key_fingerprint);
  if (pinned && pinned !== s.hostKeyFingerprint) {
    await s.close();
    throw new ConnectorError('auth', `Host key changed (expected ${pinned.slice(0, 20)}…). Refusing to connect.`);
  }
  return s;
}

/** Files ready to ingest: matching name, not a temp/partial upload, done-marker present if required, size stable. */
export async function readyFiles(ctx: Ctx, s: SftpSession, cursor: SftpCursor, now: number): Promise<SftpEntry[]> {
  const dir = remoteDir(ctx);
  const re = patternToRegex(str(ctx.config.file_pattern) || '*.csv', new Date(now));
  const all = await s.list(dir);
  const minAgeMs = (Number(ctx.config.min_age_seconds ?? 60) || 0) * 1000;
  const doneSuffix = str(ctx.config.done_marker_suffix); // e.g. ".done"
  const names = new Set(all.map((e) => e.name));
  const out: SftpEntry[] = [];
  for (const e of all) {
    if (!e.isFile || isTemp(e.name) || !re.test(e.name)) continue;
    if (doneSuffix && e.name.endsWith(doneSuffix)) continue;
    if (doneSuffix && !names.has(e.name + doneSuffix)) continue;          // writer hasn't marked it complete
    if (!doneSuffix && now - e.mtimeMs < minAgeMs) continue;              // still being written (size may grow)
    if (cursor.processed?.[e.name] === `${e.size}:${e.mtimeMs}`) continue; // already ingested, unchanged
    out.push(e);
  }
  return out.sort((a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name));
}

export function sftpType(t: SftpTransport): ConnectorType {
  return {
    key: 'sftp',
    version: '1.0.0',
    directions: ['pull', 'push'],
    secretKeys: ['password', 'private_key', 'passphrase'],
    async test(ctx: Ctx): Promise<TestResult> {
      const checks = [];
      let s: SftpSession | null = null;
      try {
        s = await open(ctx, t);
        checks.push({ label: 'Login', ok: true, detail: `Host key ${s.hostKeyFingerprint.slice(0, 24)}…` });
        const files = await s.list(remoteDir(ctx));
        checks.push({ label: 'Folder readable', ok: true, detail: `${files.filter((f) => f.isFile).length} files in ${remoteDir(ctx)}` });
        return { ok: true, checks, message: 'Connection test passed' };
      } catch (e) {
        const err = e instanceof ConnectorError ? e : new ConnectorError('network', 'Could not connect');
        checks.push({ label: 'Connection', ok: false, detail: err.message });
        return { ok: false, checks, message: err.message, code: err.code };
      } finally {
        await s?.close().catch(() => {});
      }
    },
    async *pull(ctx: Ctx, cursorIn: unknown): AsyncGenerator<Batch> {
      const cursor: SftpCursor = { processed: { ...((cursorIn as SftpCursor | null)?.processed ?? {}) } };
      const s = await open(ctx, t);
      try {
        const files = await readyFiles(ctx, s, cursor, ctx.env.now());
        if (!files.length) { yield { rows: [], rejected: [], cursor, done: true }; return; }
        for (let i = 0; i < files.length; i += 1) {
          const f = files[i];
          if (f.size > MAX_FILE_BYTES) {
            cursor.processed![f.name] = `${f.size}:${f.mtimeMs}`;
            yield { rows: [], rejected: [{ index: 0, reason: `${f.name}: larger than 20 MB, skipped` }], cursor: { ...cursor }, done: i === files.length - 1 };
            continue;
          }
          const bytes = await s.read(remoteDir(ctx) + f.name, MAX_FILE_BYTES);
          const parsed = /\.jsonl?$/i.test(f.name)
            ? { rows: new TextDecoder().decode(bytes).split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)), rejected: [] }
            : parseAny(bytes, f.name, ctx, { sheet: str(ctx.config.sheet) || undefined });
          cursor.processed![f.name] = `${f.size}:${f.mtimeMs}`;
          const rows = parsed.rows.map((r: Record<string, unknown>) => ({ ...r, _file: f.name }));
          yield { rows, rejected: parsed.rejected.map((r) => ({ ...r, reason: `${f.name}: ${r.reason}` })), cursor: { ...cursor }, done: i === files.length - 1 };
        }
      } finally {
        await s.close().catch(() => {});
      }
    },
    async push(ctx: Ctx, rows, idempotencyKey) {
      const s = await open(ctx, t);
      try {
        const name = (str(ctx.config.push_file_name) || 'marbee_export_{today:YYYYMMDD}.csv').replace(/\{today:([^}]+)\}/g, (_m, spec: string) => {
          const d = new Date(ctx.env.now());
          return spec.replace('YYYY', String(d.getUTCFullYear())).replace('MM', String(d.getUTCMonth() + 1).padStart(2, '0')).replace('DD', String(d.getUTCDate()).padStart(2, '0'));
        });
        if (name.includes('/') || name.includes('..')) throw new ConnectorError('config', 'File name must not contain a path');
        const final = remoteDir(ctx) + name;
        if (await s.exists(final) && str(ctx.config.on_exists) !== 'overwrite') {
          // Idempotent: a re-run of the same export doesn't write a second file.
          return { sent: 0, failed: [{ index: 0, reason: `${name} already exists (${idempotencyKey}); not overwritten` }] };
        }
        const tmp = `${final}.part`;
        await s.write(tmp, new TextEncoder().encode(toCsv(rows)));
        await s.rename(tmp, final); // readers never see a half-written file
        return { sent: rows.length, failed: [] };
      } finally {
        await s.close().catch(() => {});
      }
    },
  };
}
