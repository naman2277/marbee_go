// Amazon S3 (and S3-compatible: Cloudflare R2, MinIO, Wasabi) connector (D-060 #7).
// Pull: list a prefix (ListObjectsV2), pick ready files (pattern, min age, ETag ledger), parse CSV/XLSX/JSONL
// server-side in ≤1,000-row slices with a resumable cursor. Push: one CSV per run, written with If-None-Match: *
// so a re-run never overwrites. Requests are signed with AWS Signature V4 via WebCrypto (no SDK).
// AWS endpoints are built from a validated bucket + region; a custom endpoint must be public HTTPS (SSRF guard).

import { ConnectorError, httpCall, str } from './core.ts';
import type { Batch, ConnectorType, Ctx, Row, TestResult } from './core.ts';
import { MAX_FILE_BYTES, parseAny, toCsv } from './files.ts';
import { patternToRegex } from './sftp.ts';

const s3Enc = new TextEncoder();
const s3Hex = (b: ArrayBuffer | Uint8Array) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');
export const sha256Hex = async (data: Uint8Array | string) => s3Hex(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? s3Enc.encode(data) : (data as Uint8Array<ArrayBuffer>)));
async function s3Hmac(key: Uint8Array | string, data: string): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey('raw', typeof key === 'string' ? s3Enc.encode(key) : (key as Uint8Array<ArrayBuffer>), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, s3Enc.encode(data)));
}
/** RFC 3986 encoding as SigV4 wants it (keeps A-Z a-z 0-9 - _ . ~). */
export const uriEncode = (s: string, keepSlash = false) =>
  Array.from(s3Enc.encode(s), (b) => {
    const ch = String.fromCharCode(b);
    if (/[A-Za-z0-9\-_.~]/.test(ch) || (keepSlash && ch === '/')) return ch;
    return `%${b.toString(16).toUpperCase().padStart(2, '0')}`;
  }).join('');

export type SigV4Input = { method: string; url: string; headers: Record<string, string>; payloadHash: string; region: string; accessKey: string; secretKey: string; amzDate: string; service?: string };

/** AWS Signature Version 4: returns the Authorization header value. */
export async function signV4(i: SigV4Input): Promise<string> {
  const u = new URL(i.url);
  const service = i.service ?? 's3';
  const date = i.amzDate.slice(0, 8);
  const hdrs = Object.fromEntries(Object.entries({ ...i.headers, host: u.host }).map(([k, v]) => [k.toLowerCase(), String(v).trim().replace(/\s+/g, ' ')]));
  const names = Object.keys(hdrs).sort();
  const query = [...u.searchParams.entries()].map(([k, v]) => [uriEncode(k), uriEncode(v)]).sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('&');
  const canonical = [i.method, u.pathname || '/', query, names.map((n) => `${n}:${hdrs[n]}\n`).join(''), names.join(';'), i.payloadHash].join('\n');
  const scope = `${date}/${i.region}/${service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', i.amzDate, scope, await sha256Hex(canonical)].join('\n');
  let k = await s3Hmac(`AWS4${i.secretKey}`, date);
  for (const part of [i.region, service, 'aws4_request']) k = await s3Hmac(k, part);
  return `AWS4-HMAC-SHA256 Credential=${i.accessKey}/${scope}, SignedHeaders=${names.join(';')}, Signature=${s3Hex(await s3Hmac(k, toSign))}`;
}

type S3Obj = { key: string; size: number; etag: string; lastModified: number };
const s3XmlText = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_m, d) => String.fromCodePoint(Number(d))).replace(/&amp;/g, '&');
const s3Tag = (xml: string, t: string) => { const m = xml.match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`)); return m ? s3XmlText(m[1]) : ''; };

export function bucketBase(ctx: Ctx, allowHttp = false): { base: string; region: string } {
  const bucket = str(ctx.config.bucket);
  const region = str(ctx.config.region) || 'ap-south-1';
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) || bucket.includes('..')) throw new ConnectorError('config', 'Bucket name is not valid');
  if (!/^[a-z]{2}(-[a-z]+)+-\d$|^auto$/.test(region)) throw new ConnectorError('config', 'Region is not valid (e.g. ap-south-1)');
  const endpoint = str(ctx.config.endpoint).trim();
  if (!endpoint) return { base: `https://${bucket}.s3.${region}.amazonaws.com`, region };
  let u: URL;
  try { u = new URL(endpoint); } catch { throw new ConnectorError('config', 'Endpoint URL is not valid'); }
  if ((u.protocol !== 'https:' && !(allowHttp && u.protocol === 'http:')) || u.username || u.password || (u.pathname !== '/' && u.pathname !== '')) {
    throw new ConnectorError('config', 'Endpoint must be https://host with no path or credentials');
  }
  return { base: `${u.origin}/${bucket}`, region }; // path-style for S3-compatible stores
}

/** `allowHttp` exists only so tests can talk to the local mock server. */
export function s3Type(opts: { allowHttp?: boolean } = {}): ConnectorType {
  const request = async (ctx: Ctx, method: string, path: string, query: Record<string, string> = {}, body?: Uint8Array, extra: Record<string, string> = {}, accept?: (s: number) => boolean) => {
    const accessKey = ctx.secrets.access_key_id ?? '';
    const secretKey = ctx.secrets.secret_access_key ?? '';
    if (!/^[A-Z0-9]{16,128}$/.test(accessKey) || !secretKey) throw new ConnectorError('config', 'Access key ID and secret access key are required');
    const { base, region } = bucketBase(ctx, opts.allowHttp);
    const u = new URL(`${base}${path.split('/').map((p) => uriEncode(p)).join('/')}`);
    for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v);
    const payloadHash = await sha256Hex(body ?? new Uint8Array(0));
    const amzDate = new Date(ctx.env.now()).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const headers: Record<string, string> = { 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate, ...extra };
    headers.authorization = await signV4({ method, url: u.toString(), headers, payloadHash, region: region === 'auto' ? 'auto' : region, accessKey, secretKey, amzDate });
    try {
      return await httpCall(ctx, { url: u.toString(), method, headers, body }, { acceptStatus: accept });
    } catch (e) {
      if (e instanceof ConnectorError && e.status === 403) throw new ConnectorError('auth', 'S3 refused the request (wrong keys, signature, or no permission on this bucket)', { status: 403 });
      if (e instanceof ConnectorError && e.status === 404) throw new ConnectorError('not_found', 'Bucket or object not found', { status: 404 });
      throw e;
    }
  };
  const prefix = (ctx: Ctx) => { const p = str(ctx.config.prefix).replace(/^\/+/, ''); if (p.includes('..')) throw new ConnectorError('config', 'Prefix must not contain ".."'); return p; };
  async function listAll(ctx: Ctx, max = 10_000): Promise<S3Obj[]> {
    const out: S3Obj[] = [];
    let token = '';
    do {
      const q: Record<string, string> = { 'list-type': '2', prefix: prefix(ctx), 'max-keys': '1000' };
      if (token) q['continuation-token'] = token;
      const xml = (await request(ctx, 'GET', '/', q)).text;
      for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
        out.push({ key: s3Tag(m[1], 'Key'), size: Number(s3Tag(m[1], 'Size')), etag: s3Tag(m[1], 'ETag').replace(/"/g, ''), lastModified: Date.parse(s3Tag(m[1], 'LastModified')) });
      }
      token = s3Tag(xml, 'IsTruncated') === 'true' ? s3Tag(xml, 'NextContinuationToken') : '';
    } while (token && out.length < max);
    return out;
  }
  type Cursor = { processed?: Record<string, string>; file?: string; offset?: number };
  return {
    key: 's3',
    version: '1.0.0',
    directions: ['pull', 'push'],
    secretKeys: ['access_key_id', 'secret_access_key'],
    async test(ctx: Ctx): Promise<TestResult> {
      try {
        const xml = (await request(ctx, 'GET', '/', { 'list-type': '2', prefix: prefix(ctx), 'max-keys': '1' })).text;
        return { ok: true, checks: [{ label: 'Bucket readable', ok: true, detail: `${s3Tag(xml, 'Name') || str(ctx.config.bucket)}${s3Tag(xml, 'KeyCount') ? ` · ${s3Tag(xml, 'KeyCount')}+ objects under prefix` : ''}` }], message: 'Connection test passed' };
      } catch (e) {
        const err = e instanceof ConnectorError ? e : new ConnectorError('network', 'Could not reach S3');
        return { ok: false, checks: [{ label: 'Bucket readable', ok: false, detail: err.message }], message: err.message, code: err.code };
      }
    },
    async *pull(ctx: Ctx, cursorIn: unknown): AsyncGenerator<Batch> {
      const cur = (cursorIn ?? {}) as Cursor;
      const processed = { ...(cur.processed ?? {}) };
      const now = ctx.env.now();
      const re = patternToRegex(str(ctx.config.file_pattern) || '*.csv', new Date(now));
      const minAge = (Number(ctx.config.min_age_seconds ?? 60) || 0) * 1000;
      const base = prefix(ctx);
      const files = (await listAll(ctx))
        .filter((o) => !o.key.endsWith('/') && re.test(o.key.slice(base.length).replace(/^.*\//, '')) && now - o.lastModified >= minAge && processed[o.key] !== o.etag)
        .sort((a, b) => a.lastModified - b.lastModified || a.key.localeCompare(b.key));
      if (cur.file) files.sort((a, b) => (a.key === cur.file ? -1 : b.key === cur.file ? 1 : 0)); // finish the interrupted file first
      if (!files.length) { yield { rows: [], rejected: [], cursor: { processed }, done: true }; return; }
      for (let fi = 0; fi < files.length; fi += 1) {
        const f = files[fi];
        const lastFile = fi === files.length - 1;
        if (f.size > MAX_FILE_BYTES) {
          processed[f.key] = f.etag;
          yield { rows: [], rejected: [{ index: 0, reason: `${f.key}: larger than 20 MB, skipped` }], cursor: { processed }, done: lastFile };
          continue;
        }
        const bytes = (await request(ctx, 'GET', `/${f.key}`)).bytes;
        const parsed = /\.jsonl?$/i.test(f.key)
          ? (() => { const rows: Row[] = []; const rejected: Batch['rejected'] = []; new TextDecoder().decode(bytes).split(/\r?\n/).forEach((l, i) => { if (!l.trim()) return; try { const v = JSON.parse(l); if (v && typeof v === 'object') rows.push(v); else rejected.push({ index: i, reason: `line ${i + 1}: not an object` }); } catch { rejected.push({ index: i, reason: `line ${i + 1}: invalid JSON` }); } }); return { rows, rejected }; })()
          : parseAny(bytes, f.key, ctx, { sheet: str(ctx.config.sheet) || undefined });
        const start = cur.file === f.key ? cur.offset ?? 0 : 0;
        const rows = parsed.rows.map((r) => ({ ...r, _file: f.key }));
        if (start === 0 && !rows.length) { processed[f.key] = f.etag; yield { rows: [], rejected: parsed.rejected, cursor: { processed }, done: lastFile }; continue; }
        for (let i = start; i < rows.length; i += 1000) {
          const fileDone = i + 1000 >= rows.length;
          if (fileDone) processed[f.key] = f.etag;
          yield { rows: rows.slice(i, i + 1000), rejected: i === start ? parsed.rejected.map((r) => ({ ...r, reason: `${f.key}: ${r.reason}` })) : [],
            cursor: fileDone ? { processed: { ...processed } } : { processed: { ...processed }, file: f.key, offset: i + 1000 }, done: fileDone && lastFile };
        }
      }
    },
    async push(ctx: Ctx, rows: Row[], idempotencyKey: string) {
      const d = new Date(ctx.env.now());
      const name = (str(ctx.config.push_file_name) || 'marbee_export_{today:YYYYMMDD}.csv').replace(/\{today:([^}]+)\}/g, (_m, spec: string) =>
        spec.replace('YYYY', String(d.getUTCFullYear())).replace('MM', String(d.getUTCMonth() + 1).padStart(2, '0')).replace('DD', String(d.getUTCDate()).padStart(2, '0')));
      if (name.includes('/') || name.includes('..') || !name) throw new ConnectorError('config', 'File name must not contain a path');
      const key = `${prefix(ctx)}${prefix(ctx) && !prefix(ctx).endsWith('/') ? '/' : ''}${name}`;
      const res = await request(ctx, 'PUT', `/${key}`, {}, s3Enc.encode(toCsv(rows)), { 'content-type': 'text/csv; charset=utf-8', 'if-none-match': '*' }, (s) => s === 412);
      if (res.status === 412) return { sent: 0, failed: [{ index: 0, reason: `${key} already exists (${idempotencyKey}); not overwritten` }] };
      return { sent: rows.length, failed: [] };
    },
  };
}
