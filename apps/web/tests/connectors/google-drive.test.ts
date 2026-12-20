// Certification suite: Google Drive (connector #10, D-060). 10 cases.
// Run: node --test apps/web/tests/connectors/google-drive.test.ts
// Tier L (mock): a local Google token endpoint that verifies the RS256 JWT with the public key, and a Drive v3 API
// (files.list paging, alt=media, Sheets export, multipart upload). MOCK-ONLY — live run with a service account and a
// shared test folder is PENDING. Not certifiable yet.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createVerify, createHash } from 'node:crypto';
import { startMock, env, ctx, Sink, type Seen, type Reply } from './harness.ts';
import { googleDriveType } from '../../../../supabase/functions/_shared/connectors/google-drive.ts';
import { recordKey, type Batch, type Ctx } from '../../../../supabase/functions/_shared/connectors/core.ts';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const SA = JSON.stringify({ type: 'service_account', client_email: 'marbee-drive@proj.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), token_uri: 'https://evil.example.com/x' });
const FOLDER = '1FolderAbCdEfGhIjKlMnOp';
const NOW = Date.UTC(2026, 11, 21, 6);
type F = { id: string; name: string; mimeType: string; body: string; modifiedTime: string };
const files: F[] = [];
const add = (name: string, body: string, ageMs = 3_600_000, mimeType = 'text/csv') => { const f = { id: `id${files.length}x${'a'.repeat(12)}`, name, mimeType, body, modifiedTime: new Date(NOW - ageMs).toISOString() }; files.push(f); return f; };
add('leads_1.csv', 'email,name\n' + Array.from({ length: 1500 }, (_, i) => `d${i}@co.in,D${i}`).join('\n'), 7_200_000);
add('Native sheet', '', 3_600_000, 'application/vnd.google-apps.spreadsheet');
add('notes.pdf', '%PDF', 3_600_000, 'application/pdf');
let shared = true; let faults: number[] = []; const scopes: string[] = [];
function drive(s: Seen): Reply {
  const u = new URL(s.url, 'http://x');
  if (u.pathname === '/token') {
    const [h, c, sig] = (new URLSearchParams(s.body).get('assertion') ?? '').split('.');
    const ok = createVerify('RSA-SHA256').update(`${h}.${c}`).verify(publicKey, Buffer.from(sig, 'base64url'));
    if (!ok) return { status: 400, body: { error: 'invalid_grant' } };
    scopes.push(JSON.parse(Buffer.from(c, 'base64url').toString()).scope);
    return { body: { access_token: 'ya29.drive', expires_in: 3600 } };
  }
  if (s.headers.authorization !== 'Bearer ya29.drive') return { status: 401 };
  if (!shared) return { status: 404, body: { error: { message: 'File not found' } } };
  if (faults.length) return { status: faults.shift()!, headers: { 'retry-after': '1' } };
  if (u.pathname === `/drive/v3/files/${FOLDER}`) return { body: { id: FOLDER, name: 'Marbee drop', mimeType: 'application/vnd.google-apps.folder' } };
  if (u.pathname === '/drive/v3/files') {
    const q = u.searchParams.get('q') ?? '';
    if (!q.startsWith(`'${FOLDER}' in parents and trashed = false`)) return { status: 400 };
    const nameEq = q.match(/name = '([^']+)'/)?.[1];
    const list = files.filter((f) => !nameEq || f.name === nameEq);
    const off = Number(u.searchParams.get('pageToken') ?? 0);
    const page = list.slice(off, off + 2);
    return { body: { files: page.map((f) => ({ id: f.id, name: f.name, mimeType: f.mimeType, modifiedTime: f.modifiedTime, ...(f.mimeType.startsWith('application/vnd.google-apps') ? {} : { size: String(Buffer.byteLength(f.body)), md5Checksum: createHash('md5').update(f.body).digest('hex') }) })),
      ...(off + 2 < list.length ? { nextPageToken: String(off + 2) } : {}) } };
  }
  const exp = u.pathname.match(/^\/drive\/v3\/files\/([^/]+)\/export$/);
  if (exp) return { headers: { 'content-type': 'text/csv' }, body: 'email,name\nsheet@co.in,श्रुति\n' };
  const m = u.pathname.match(/^\/drive\/v3\/files\/([^/]+)$/);
  if (m && u.searchParams.get('alt') === 'media') { const f = files.find((x) => x.id === m[1]); return f ? { headers: { 'content-type': 'text/csv' }, body: f.body } : { status: 404 }; }
  if (u.pathname === '/upload/drive/v3/files' && s.method === 'POST') {
    const boundary = String(s.headers['content-type']).split('boundary=')[1];
    const parts = s.body.split(`--${boundary}`);
    const meta = JSON.parse(parts[1].split('\r\n\r\n')[1]);
    if (meta.parents[0] !== FOLDER) return { status: 400 };
    add(meta.name, parts[2].split('\r\n\r\n')[1].replace(/\r\n$/, ''), 0);
    return { body: { id: files.at(-1)!.id } };
  }
  return { status: 404 };
}
const mock = await startMock(drive);
after(() => mock.close());
const T = googleDriveType({ tokenUrl: `${mock.url}/token`, api: `${mock.url}/drive/v3`, upload: `${mock.url}/upload/drive/v3` });
const c = (cfg: Record<string, unknown> = {}, sa = SA): Ctx => ctx(env(mock.url, { now: NOW }), { folder_url: `https://drive.google.com/drive/folders/${FOLDER}?usp=sharing`, ...cfg }, { service_account_json: sa });
async function drain(x: Ctx, cur: unknown = {}) { const out: Batch[] = []; for await (const b of T.pull!(x, cur)) out.push(b); return out; }

test('GD-01 folder: CSV + native Google Sheet (exported as CSV) ingested, PDF ignored, rows tagged; test names the folder [L mock]', async () => {
  const rows = (await drain(c())).flatMap((b) => b.rows);
  assert.equal(rows.length, 1501);
  assert.ok(rows.some((r) => r._file === 'Native sheet' && r.name === 'श्रुति'));
  assert.ok(!rows.some((r) => r._file === 'notes.pdf'));
  const t = await T.test(c()); assert.equal(t.ok, true); assert.equal(t.checks[0].detail, 'Marbee drop');
});

test('GD-02 service-account JWT verified by Google mock; Drive scope requested; token_uri in the key ignored [L mock]', async () => {
  assert.ok(scopes.length >= 1 && scopes.every((s) => s === 'https://www.googleapis.com/auth/drive'));
  assert.ok(!mock.seen.some((s) => s.url.includes('evil')));
});

test('GD-03 folder not shared → clear "share the folder with <service account>"; bad key → config; file ID given → config [L mock]', async () => {
  shared = false;
  const t = await T.test(c()); shared = true;
  assert.equal(t.ok, false); assert.match(t.message, /share the folder with marbee-drive@proj/);
  assert.equal((await T.test(c({}, '{"type":"user"}'))).code, 'config');
  assert.equal((await T.test(c({ folder_url: 'x' }))).code, 'config');
});

test('GD-04 empty folder / only unsupported files → 0 rows, no error [L mock]', async () => {
  mock.set(drive);
  const b = await drain(c({ file_pattern: '*.xlsx' }));
  assert.equal(b.length, 1); assert.equal(b[0].rows.length, 0);
});

test('GD-05 1,500-row file in ≤1,000-row slices; resume mid-file after a kill; list pages followed [L mock]', async () => {
  mock.set(drive);
  const first: Batch[] = [];
  for await (const b of T.pull!(c(), {})) { first.push(b); break; }
  assert.equal(first[0].rows.length, 1000);
  const rest = await drain(c(), first[0].cursor);
  const emails = [...first, ...rest].flatMap((b) => b.rows.map((r) => r.email));
  assert.equal(emails.length, 1501); assert.equal(new Set(emails).size, 1501);
  assert.ok(mock.seen.some((s) => s.url.includes('pageToken=')));
});

test('GD-06 ledger: unchanged files skipped on re-run; edited file (new md5) re-read; brand-new upload waits for min age [L mock]', async () => {
  mock.set(drive);
  const end = (await drain(c())).at(-1)!.cursor;
  assert.equal((await drain(c(), end)).flatMap((b) => b.rows).length, 0);
  files[0].body += '\nlate@co.in,Late';
  add('fresh.csv', 'email\nf@co.in', 5_000);
  const again = (await drain(c(), end)).flatMap((b) => b.rows);
  assert.equal(again.length, 1501); assert.ok(!again.some((r) => r._file === 'fresh.csv'));
  files.pop();
});

test('GD-07 >20 MB file skipped from listing size with a reason; never downloaded [L mock]', async () => {
  const big = add('huge.csv', 'x'.repeat(21 * 1024 * 1024));
  mock.set(drive);
  const b = await drain(c({ file_pattern: 'huge.csv' }));
  assert.match(b[0].rejected[0].reason, /larger than 20 MB/);
  assert.ok(!mock.seen.some((s) => s.url.includes(`${big.id}?alt=media`)));
  files.splice(files.indexOf(big), 1);
});

test('GD-08 429 / 503 → backoff with Retry-After, then completes [L mock]', async () => {
  mock.set(drive); faults = [429, 503];
  const x = c(); const e = x.env as ReturnType<typeof env>;
  assert.equal((await drain(x)).flatMap((b) => b.rows).length > 0, true); assert.ok(e.sleeps.length >= 2);
});

test('GD-09 push: multipart upload into the folder, formula-safe, re-run with the same name not duplicated; quotes in names refused [L mock]', async () => {
  mock.set(drive);
  const r1 = await T.push!(c(), [{ email: 'p@co.in', note: '+SUM(1)' }], 'run-7');
  assert.equal(r1.sent, 1);
  const up = files.find((f) => f.name === 'marbee_export_20261221.csv')!;
  assert.match(up.body, /'\+SUM/);
  const r2 = await T.push!(c(), [{ email: 'p@co.in' }], 'run-7');
  assert.equal(r2.sent, 0); assert.match(r2.failed[0].reason, /already exists/);
  await assert.rejects(T.push!(c({ push_file_name: "x' or name != '" }), [], 'r'), /must not contain/);
  files.splice(files.indexOf(up), 1);
});

test('GD-10 re-run full pull → 0 duplicates in the sink (upsert by email) [L mock]', async () => {
  mock.set(drive);
  const sink = new Sink();
  for (let k = 0; k < 2; k += 1) for (const b of await drain(c())) sink.write(b.rows.map((r) => ({ key: recordKey(r, ['email']), row: r })));
  assert.equal(sink.updated, sink.inserted);
});
