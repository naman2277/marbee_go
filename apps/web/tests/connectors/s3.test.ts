// Certification suite: Amazon S3 / S3-compatible (connector #7, D-060). 10 cases.
// Run: node --test apps/web/tests/connectors/s3.test.ts
// Tier U: SigV4 against AWS's published example. Tier L (mock): a local S3 that RE-VERIFIES every signature with an
// independent node:crypto implementation and serves ListObjectsV2 XML / objects / conditional PUT.
// MOCK-ONLY — live run against a real bucket (AWS free tier or MinIO in CI) is PENDING. Not certifiable yet.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { startMock, env, ctx, Sink, type Seen, type Reply } from './harness.ts';
import { s3Type, signV4, bucketBase } from '../../../../supabase/functions/_shared/connectors/s3.ts';
import { recordKey, type Batch, type Ctx } from '../../../../supabase/functions/_shared/connectors/core.ts';

const AK = 'AKIAIOSFODNN7EXAMPLE';
const SK = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';
const NOW = Date.UTC(2026, 11, 21, 6, 0, 0);
type Obj = { body: Buffer; etag: string; at: number };
const bucket = new Map<string, Obj>();
const put = (k: string, s: string | Buffer, ageMs = 3_600_000) => bucket.set(k, { body: Buffer.isBuffer(s) ? s : Buffer.from(s), etag: createHash('md5').update(s).digest('hex'), at: NOW - ageMs });
const csv = (from: number, n: number) => 'email,name\n' + Array.from({ length: n }, (_, i) => `u${from + i}@co.in,User ${from + i}`).join('\n');
put('exports/day1.csv', csv(0, 2500), 7_200_000);
put('exports/day2.csv', 'email,name\nhindi@co.in,राहुल ✓\n"q,uote@co.in","A ""B"""\n');
put('exports/readme.txt', 'ignore me');
put('exports/sub/', '');
const enc3986 = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
function verify(s: Seen): boolean { // independent SigV4 check (node:crypto)
  const auth = String(s.headers.authorization ?? '');
  const m = auth.match(/Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, SignedHeaders=([^,]+), Signature=([0-9a-f]{64})/);
  if (!m || m[1] !== AK) return false;
  const u = new URL(s.url, 'http://h');
  const q = [...u.searchParams.entries()].map(([k, v]) => `${enc3986(k)}=${enc3986(v)}`).sort().join('&');
  const names = m[4].split(';');
  const canon = [s.method, u.pathname, q, names.map((n) => `${n}:${String(s.headers[n]).trim()}\n`).join(''), m[4], String(s.headers['x-amz-content-sha256'])].join('\n');
  const sts = ['AWS4-HMAC-SHA256', String(s.headers['x-amz-date']), `${m[2]}/${m[3]}/s3/aws4_request`, createHash('sha256').update(canon).digest('hex')].join('\n');
  let k: Buffer = createHmac('sha256', `AWS4${SK}`).update(m[2]).digest();
  for (const p of [m[3], 's3', 'aws4_request']) k = createHmac('sha256', k).update(p).digest();
  return createHmac('sha256', k).update(sts).digest('hex') === m[5] && createHash('sha256').update(s.body).digest('hex') === s.headers['x-amz-content-sha256'];
}
let faults: number[] = [];
const xmlEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
function s3(s: Seen): Reply {
  if (!verify(s)) return { status: 403, body: '<Error><Code>SignatureDoesNotMatch</Code></Error>' };
  if (faults.length) return { status: faults.shift()!, headers: { 'retry-after': '1' }, body: '<Error><Code>SlowDown</Code></Error>' };
  const u = new URL(s.url, 'http://h');
  const path = decodeURIComponent(u.pathname.replace(/^\/mybucket\/?/, ''));
  if (s.method === 'GET' && !path) {
    const prefix = u.searchParams.get('prefix') ?? '';
    const keys = [...bucket.keys()].filter((k) => k.startsWith(prefix)).sort();
    const max = Number(u.searchParams.get('max-keys') ?? 1000);
    const start = Number(u.searchParams.get('continuation-token') ?? 0);
    const page = keys.slice(start, start + Math.min(max, 2));                          // tiny pages to force continuation
    const more = start + page.length < keys.length;
    return { headers: { 'content-type': 'application/xml' }, body: `<?xml version="1.0"?><ListBucketResult><Name>mybucket</Name><KeyCount>${page.length}</KeyCount>` +
      page.map((k) => `<Contents><Key>${xmlEsc(k)}</Key><Size>${bucket.get(k)!.body.length}</Size><ETag>"${bucket.get(k)!.etag}"</ETag><LastModified>${new Date(bucket.get(k)!.at).toISOString()}</LastModified></Contents>`).join('') +
      `<IsTruncated>${more}</IsTruncated>${more ? `<NextContinuationToken>${start + page.length}</NextContinuationToken>` : ''}</ListBucketResult>` };
  }
  if (s.method === 'GET') { const o = bucket.get(path); return o ? { headers: { 'content-type': 'application/octet-stream' }, body: o.body.toString('utf8') } : { status: 404 }; }
  if (s.method === 'PUT') {
    if (s.headers['if-none-match'] === '*' && bucket.has(path)) return { status: 412 };
    put(path, s.body, 0); return { status: 200 };
  }
  return { status: 405 };
}
const mock = await startMock(s3);
after(() => mock.close());
const T = s3Type({ allowHttp: true });
const c = (cfg: Record<string, unknown> = {}, s: Record<string, string> = { access_key_id: AK, secret_access_key: SK }): Ctx => {
  const e = env(mock.url, { now: NOW });
  return ctx(e, { bucket: 'mybucket', region: 'ap-south-1', endpoint: mock.url, prefix: 'exports/', file_pattern: '*.csv', key_fields: ['email'], ...cfg }, s);
};
async function drain(x: Ctx, cur: unknown = {}) { const out: Batch[] = []; for await (const b of T.pull!(x, cur)) out.push(b); return out; }

test('S3-01 SigV4 matches AWS\'s published GetObject example signature exactly [U]', async () => {
  const auth = await signV4({ method: 'GET', url: 'https://examplebucket.s3.amazonaws.com/test.txt', region: 'us-east-1', accessKey: AK, secretKey: SK, amzDate: '20130524T000000Z',
    payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    headers: { range: 'bytes=0-9', 'x-amz-content-sha256': 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', 'x-amz-date': '20130524T000000Z' } });
  assert.match(auth, /SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41$/);
});

test('S3-02 happy path: paginated listing, only *.csv, oldest first, rows tagged with key; test passes [L mock]', async () => {
  const b = await drain(c());
  const rows = b.flatMap((x) => x.rows);
  assert.equal(rows.length, 2502);
  assert.equal(rows[0]._file, 'exports/day1.csv'); assert.equal(rows.at(-1)!._file, 'exports/day2.csv');
  assert.equal(rows.at(-2)!.name, 'राहुल ✓'); assert.equal(rows.at(-1)!.email, 'q,uote@co.in'); assert.equal(rows.at(-1)!.name, 'A "B"');
  assert.ok(mock.seen.some((s) => s.url.includes('continuation-token=')));
  assert.equal((await T.test(c())).ok, true);
});

test('S3-03 wrong secret → 403 → red auth; secret never in the message; missing keys → config [L mock]', async () => {
  const t = await T.test(c({}, { access_key_id: AK, secret_access_key: 'WRONGwrongWRONGwrongWRONG' }));
  assert.equal(t.ok, false); assert.equal(t.code, 'auth'); assert.doesNotMatch(t.message, /WRONG|wJalr/);
  assert.equal((await T.test(c({}, {}))).code, 'config');
});

test('S3-04 endpoints: AWS host built from bucket+region; custom endpoint https-only, no path/creds; private / metadata blocked; bad names refused [U]', async () => {
  const x = (cfg: Record<string, unknown>) => ({ ...ctx(env(''), cfg), config: cfg }) as Ctx;
  assert.equal(bucketBase(x({ bucket: 'my-data', region: 'ap-south-1' })).base, 'https://my-data.s3.ap-south-1.amazonaws.com');
  assert.equal(bucketBase(x({ bucket: 'bk1', region: 'auto', endpoint: 'https://acct.r2.cloudflarestorage.com' })).base, 'https://acct.r2.cloudflarestorage.com/bk1');
  for (const bad of [{ bucket: 'B!' }, { bucket: 'ok-b', region: 'mars' }, { bucket: 'ok-b', endpoint: 'http://minio.example.com' }, { bucket: 'ok-b', endpoint: 'https://u:p@x.example.com' }, { bucket: 'ok-b', endpoint: 'https://x.example.com/path' }]) {
    assert.throws(() => bucketBase(x(bad)), /not valid|must be/, JSON.stringify(bad));
  }
  const prod = s3Type();
  for (const ep of ['https://169.254.169.254', 'https://10.1.2.3', 'https://localhost']) {
    const r = await prod.test(ctx(env(''), { bucket: 'ok-b', region: 'ap-south-1', endpoint: ep }, { access_key_id: AK, secret_access_key: SK }));
    assert.equal(r.code, 'blocked', ep);
  }
});

test('S3-05 empty prefix / no matching files → success, 0 rows [L mock]', async () => {
  mock.set(s3);
  const b = await drain(c({ prefix: 'nothing-here/' }));
  assert.equal(b.length, 1); assert.equal(b[0].rows.length, 0); assert.equal(b[0].done, true);
});

test('S3-06 large: 2,500-row file in ≤1,000-row slices; resume mid-file after a kill; >20 MB file skipped from listing size, never downloaded [L mock]', async () => {
  mock.set(s3);
  const first: Batch[] = [];
  for await (const b of T.pull!(c(), {})) { first.push(b); if (first.length === 2) break; }
  assert.ok(first.every((b) => b.rows.length <= 1000));
  assert.deepEqual({ ...(first[1].cursor as object), processed: undefined }, { processed: undefined, file: 'exports/day1.csv', offset: 2000 });
  const rest = await drain(c(), first[1].cursor);
  const emails = [...first, ...rest].flatMap((b) => b.rows.map((r) => r.email));
  assert.equal(emails.length, 2502); assert.equal(new Set(emails).size, 2502);
  bucket.set('exports/huge.csv', { body: Buffer.alloc(21 * 1024 * 1024, 97), etag: 'big', at: NOW - 3_600_000 });
  mock.set(s3);
  const b = await drain(c());
  assert.ok(b.some((x) => x.rejected.some((r) => /huge\.csv: larger than 20 MB/.test(r.reason))));
  assert.ok(!mock.seen.some((s) => s.method === 'GET' && s.url.includes('huge.csv')));
  bucket.delete('exports/huge.csv');
});

test('S3-07 ledger + partial uploads: unchanged ETag not re-read, changed file re-read, files younger than min age wait [L mock]', async () => {
  mock.set(s3);
  const end = (await drain(c())).at(-1)!.cursor;
  assert.equal((await drain(c(), end)).flatMap((b) => b.rows).length, 0);
  put('exports/day2.csv', 'email,name\nnew@co.in,N\n');
  put('exports/day3.csv', 'email,name\nfresh@co.in,F\n', 5_000); // 5 s old: still uploading
  const again = (await drain(c(), end)).flatMap((b) => b.rows);
  assert.deepEqual(again.map((r) => r.email), ['new@co.in']);
  bucket.delete('exports/day3.csv');
});

test('S3-08 keys with spaces, Unicode, & and + are listed, signed and fetched correctly [L mock]', async () => {
  put('exports/रिपोर्ट & sales+q1 (final).csv', 'email,name\nu@co.in,U\n');
  mock.set(s3);
  const rows = (await drain(c({ file_pattern: '*final*.csv' }))).flatMap((b) => b.rows);
  assert.equal(rows.length, 1); assert.equal(rows[0]._file, 'exports/रिपोर्ट & sales+q1 (final).csv');
  bucket.delete('exports/रिपोर्ट & sales+q1 (final).csv');
});

test('S3-09 503 SlowDown / 500 → retried with backoff, then completes [L mock]', async () => {
  mock.set(s3); faults = [503, 500];
  const x = c(); const e = x.env as ReturnType<typeof env>;
  assert.ok((await drain(x)).flatMap((b) => b.rows).length > 0); assert.ok(e.sleeps.length >= 2);
});

test('S3-10 push: signed PUT with payload hash, formula-safe CSV, If-None-Match makes re-runs idempotent; re-pull → 0 duplicates [L mock]', async () => {
  mock.set(s3);
  const r1 = await T.push!(c({ prefix: 'out' }), [{ email: 'a@co.in', note: '=HYPERLINK("x")' }], 'run-1');
  assert.equal(r1.sent, 1);
  const stored = bucket.get('out/marbee_export_20261221.csv')!.body.toString();
  assert.match(stored, /'=HYPERLINK/);
  const r2 = await T.push!(c({ prefix: 'out' }), [{ email: 'a@co.in' }], 'run-1');
  assert.equal(r2.sent, 0); assert.match(r2.failed[0].reason, /already exists/);
  const sink = new Sink();
  for (let k = 0; k < 2; k += 1) for (const b of await drain(c())) sink.write(b.rows.map((r) => ({ key: recordKey(r, ['email']), row: r })));
  assert.equal(sink.rows.size, sink.inserted);
  assert.equal(sink.updated, sink.inserted);
});
