// Certification suite: SFTP (connector #6, D-060). 10 cases.
// Run: node --test apps/web/tests/connectors/sftp.test.ts
// Tier U (fixture): an in-memory SFTP server stands in for the SSH transport. FIXTURE-ONLY — the live tests against a
// real SFTP server (Docker atmoz/sftp in CI) and the Deno edge transport spike are PENDING. Not certifiable yet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sftpType, patternToRegex, type SftpSession, type SftpTransport, type SftpEntry } from '../../../../supabase/functions/_shared/connectors/sftp.ts';
import { ConnectorError, DEFAULT_LIMITS, type Ctx, type Batch } from '../../../../supabase/functions/_shared/connectors/core.ts';
import { env, Sink } from './harness.ts';
import { recordKey } from '../../../../supabase/functions/_shared/connectors/core.ts';

const NOW = Date.UTC(2026, 11, 21, 6, 0, 0); // 21 Dec 2026 11:30 IST
const FP = 'SHA256:abc123fingerprintxyz';
type FakeFile = { data: Uint8Array; mtimeMs: number };

function fakeServer(files: Record<string, FakeFile>, opts: { users?: Record<string, string>; keys?: string[]; down?: boolean; hang?: boolean; fp?: string } = {}) {
  const calls: string[] = [];
  const transport: SftpTransport = {
    resolve: async () => ['203.0.113.10'.replace('203.0.113.10', '93.184.216.34')],
    connect: async (o) => {
      calls.push(`connect ${o.address}:${o.port}`);
      if (opts.down) throw new Error('connect ECONNREFUSED');
      if (opts.hang) throw new Error('Timed out while waiting for handshake');
      const okPw = o.password && opts.users?.[o.username] === o.password;
      const okKey = o.privateKey && opts.keys?.includes(o.privateKey) && (!o.privateKey.includes('ENCRYPTED') || o.passphrase === 'pp');
      if (!okPw && !okKey) throw new Error('All configured authentication methods failed');
      const s: SftpSession = {
        hostKeyFingerprint: opts.fp ?? FP,
        list: async (dir) => Object.entries(files).filter(([p]) => p.startsWith(dir) && !p.slice(dir.length).includes('/'))
          .map(([p, f]): SftpEntry => ({ name: p.slice(dir.length), size: f.data.byteLength, mtimeMs: f.mtimeMs, isFile: true })),
        read: async (p, max) => { calls.push(`read ${p}`); const f = files[p]; if (!f) throw new Error('No such file'); if (f.data.byteLength > max) throw new ConnectorError('too_large', 'too big'); return f.data; },
        write: async (p, d) => { calls.push(`write ${p}`); files[p] = { data: d, mtimeMs: NOW }; },
        rename: async (a, b) => { calls.push(`rename ${a} ${b}`); files[b] = files[a]; delete files[a]; },
        exists: async (p) => p in files,
        close: async () => { calls.push('close'); },
      };
      return s;
    },
  };
  return { transport, calls, files };
}
const enc = (s: string) => new TextEncoder().encode(s);
const old = NOW - 10 * 60_000;
function c(config: Record<string, unknown>, secrets: Record<string, string> = { password: 'pw-123456' }): Ctx {
  return { env: { ...env(''), now: () => NOW }, config: { host: 'sftp.example.com', port: 22, username: 'marbee', remote_path: '/in', ...config }, secrets, limits: DEFAULT_LIMITS };
}
async function drain(type: ReturnType<typeof sftpType>, ctx: Ctx, cursor: unknown = {}) {
  const out: Batch[] = [];
  for await (const b of type.pull!(ctx, cursor)) out.push(b);
  return out;
}

test('SF-01 happy path (password): matching CSVs pulled oldest first, rows tagged with file name [U fixture]', async () => {
  const srv = fakeServer({ '/in/a.csv': { data: enc('email\na@x.in\n'), mtimeMs: old - 1000 }, '/in/b.csv': { data: enc('email\nb@x.in\nc@x.in\n'), mtimeMs: old }, '/in/notes.txt': { data: enc('x'), mtimeMs: old } }, { users: { marbee: 'pw-123456' } });
  const t = sftpType(srv.transport);
  const b = await drain(t, c({ file_pattern: '*.csv' }));
  assert.deepEqual(b.flatMap((x) => x.rows).map((r) => [r.email, r._file]), [['a@x.in', 'a.csv'], ['b@x.in', 'b.csv'], ['c@x.in', 'b.csv']]);
  assert.equal(b[b.length - 1].done, true);
  assert.ok(srv.calls.includes('close'), 'session closed');
  assert.equal((await t.test(c({}))).ok, true);
});

test('SF-02 SSH key auth, incl. encrypted key with passphrase; host key pinned [U fixture]', async () => {
  const srv = fakeServer({ '/in/a.csv': { data: enc('id\n1\n'), mtimeMs: old } }, { keys: ['-----BEGIN OPENSSH PRIVATE KEY----- plain', '-----BEGIN ENCRYPTED KEY-----'] });
  const t = sftpType(srv.transport);
  assert.equal((await t.test(c({ host_key_fingerprint: FP }, { private_key: '-----BEGIN OPENSSH PRIVATE KEY----- plain' }))).ok, true);
  assert.equal((await t.test(c({}, { private_key: '-----BEGIN ENCRYPTED KEY-----', passphrase: 'pp' }))).ok, true);
  const bad = await t.test(c({}, { private_key: '-----BEGIN ENCRYPTED KEY-----', passphrase: 'wrong' }));
  assert.equal(bad.code, 'auth');
});

test('SF-03 bad password / changed host key → red auth error, secret never in the message [U fixture]', async () => {
  const srv = fakeServer({}, { users: { marbee: 'right-password' } });
  const r = await sftpType(srv.transport).test(c({}, { password: 'wrong-password-9' }));
  assert.equal(r.ok, false); assert.equal(r.code, 'auth');
  assert.ok(!JSON.stringify(r).includes('wrong-password-9'));
  const mitm = fakeServer({}, { users: { marbee: 'pw-123456' }, fp: 'SHA256:attacker' });
  const r2 = await sftpType(mitm.transport).test(c({ host_key_fingerprint: FP }));
  assert.equal(r2.code, 'auth'); assert.match(r2.message, /Host key changed/);
  const none = await sftpType(srv.transport).test(c({}, {}));
  assert.equal(none.code, 'config');
});

test('SF-04 host down / handshake timeout → amber (network / timeout) [U fixture]', async () => {
  assert.equal((await sftpType(fakeServer({}, { down: true }).transport).test(c({}))).code, 'network');
  assert.equal((await sftpType(fakeServer({}, { hang: true }).transport).test(c({}))).code, 'timeout');
});

test('SF-05 empty folder / no matching files → success with 0 rows [U fixture]', async () => {
  const srv = fakeServer({ '/in/other.xml': { data: enc('<x/>'), mtimeMs: old } }, { users: { marbee: 'pw-123456' } });
  const b = await drain(sftpType(srv.transport), c({ file_pattern: '*.csv' }));
  assert.equal(b.length, 1); assert.equal(b[0].rows.length, 0); assert.equal(b[0].done, true);
});

test('SF-06 large files: 100k-row file parsed; >20 MB file skipped with a reason, not crashed; resume after a kill [U fixture]', async () => {
  const big = 'id,email\n' + Array.from({ length: 100_000 }, (_, i) => `${i},u${i}@x.in`).join('\n');
  const files: Record<string, FakeFile> = { '/in/1.csv': { data: enc(big), mtimeMs: old - 2 }, '/in/2.csv': { data: new Uint8Array(21 * 1024 * 1024), mtimeMs: old - 1 }, '/in/3.csv': { data: enc('id\n9\n'), mtimeMs: old } };
  const srv = fakeServer(files, { users: { marbee: 'pw-123456' } });
  const t = sftpType(srv.transport);
  const it = t.pull!(c({}), {});
  const first = (await it.next()).value as Batch; await it.return?.(undefined); // killed after file 1
  assert.equal(first.rows.length, 100_000);
  const rest = await drain(t, c({}), first.cursor);
  assert.deepEqual(rest.map((x) => [x.rows.length, x.rejected[0]?.reason ?? '']), [[0, '2.csv: larger than 20 MB, skipped'], [1, '']]);
  assert.ok(!srv.calls.includes('read /in/2.csv'), 'oversize file never downloaded');
  assert.equal(srv.calls.filter((x) => x === 'read /in/1.csv').length, 1, 'file 1 not re-read after resume');
});

test('SF-07 partial upload: temp names ignored, files younger than min age wait, .done marker honoured [U fixture]', async () => {
  const srv = fakeServer({
    '/in/a.csv.part': { data: enc('id\n1\n'), mtimeMs: old }, '/in/b.csv': { data: enc('id\n2\n'), mtimeMs: NOW - 5_000 },
    '/in/c.csv': { data: enc('id\n3\n'), mtimeMs: old }, '/in/.d.csv': { data: enc('id\n4\n'), mtimeMs: old },
  }, { users: { marbee: 'pw-123456' } });
  const rows = (await drain(sftpType(srv.transport), c({}))).flatMap((b) => b.rows);
  assert.deepEqual(rows.map((r) => r.id), ['3'], 'only the complete, settled file');
  const m = fakeServer({ '/in/x.csv': { data: enc('id\n1\n'), mtimeMs: NOW }, '/in/y.csv': { data: enc('id\n2\n'), mtimeMs: NOW }, '/in/y.csv.done': { data: enc(''), mtimeMs: NOW } }, { users: { marbee: 'pw-123456' } });
  const r2 = (await drain(sftpType(m.transport), c({ done_marker_suffix: '.done' }))).flatMap((b) => b.rows);
  assert.deepEqual(r2.map((r) => r.id), ['2'], 'with a marker, only marked files are read (age ignored)');
});

test('SF-08 name patterns: dates in IST, yesterday, wildcards, no path traversal [U]', async () => {
  const now = new Date(Date.UTC(2026, 11, 20, 19, 0)); // already 21 Dec in India
  assert.ok(patternToRegex('Customer_Daily_Load_{today:DDMMYYYY}.csv', now).test('Customer_Daily_Load_21122026.csv'));
  assert.ok(!patternToRegex('Customer_Daily_Load_{today:DDMMYYYY}.csv', now).test('Customer_Daily_Load_20122026.csv'));
  assert.ok(patternToRegex('orders_{yesterday:YYYY-MM-DD}_*.csv', now).test('orders_2026-12-20_part1.csv'));
  assert.ok(patternToRegex('a.b(1).csv', now).test('a.b(1).csv') && !patternToRegex('a.b(1).csv', now).test('aXb(1).csv'), 'regex chars escaped');
  await assert.rejects(drain(sftpType(fakeServer({}, { users: { marbee: 'pw-123456' } }).transport), c({ remote_path: '/in/../etc' })), /must not contain/);
});

test('SF-09 idempotent: unchanged files not re-ingested; a changed file is; sink has no duplicates [U fixture]', async () => {
  const files: Record<string, FakeFile> = { '/in/a.csv': { data: enc('email\na@x.in\nb@x.in\n'), mtimeMs: old } };
  const srv = fakeServer(files, { users: { marbee: 'pw-123456' } });
  const t = sftpType(srv.transport);
  const sink = new Sink();
  const run1 = await drain(t, c({}));
  sink.write(run1.flatMap((b) => b.rows).map((r) => ({ key: recordKey(r, ['email']), row: r })));
  const run2 = await drain(t, c({}), run1[run1.length - 1].cursor);
  assert.equal(run2.flatMap((b) => b.rows).length, 0, 'unchanged → skipped');
  files['/in/a.csv'] = { data: enc('email\na@x.in\nb@x.in\nc@x.in\n'), mtimeMs: old + 1 };
  const run3 = await drain(t, c({}), run2[run2.length - 1].cursor);
  sink.write(run3.flatMap((b) => b.rows).map((r) => ({ key: recordKey(r, ['email']), row: r })));
  assert.equal(sink.rows.size, 3); assert.equal(sink.inserted, 3);
});

test('SF-10 push: CSV written to a temp name then renamed atomically; re-run does not write twice; formula-safe; SSRF on host [U fixture]', async () => {
  const srv = fakeServer({}, { users: { marbee: 'pw-123456' } });
  const t = sftpType(srv.transport);
  const r = await t.push!(c({ remote_path: '/out', push_file_name: 'export_{today:YYYYMMDD}.csv' }), [{ email: 'a@x.in', note: '=cmd' }], 'job-1');
  assert.equal(r.sent, 1);
  assert.deepEqual(srv.calls.filter((x) => /write|rename/.test(x)), ['write /out/export_20261221.csv.part', 'rename /out/export_20261221.csv.part /out/export_20261221.csv']);
  assert.equal(new TextDecoder().decode(srv.files['/out/export_20261221.csv'].data), "email,note\r\na@x.in,'=cmd\r\n");
  const again = await t.push!(c({ remote_path: '/out', push_file_name: 'export_{today:YYYYMMDD}.csv' }), [{ email: 'a@x.in' }], 'job-1');
  assert.equal(again.sent, 0);
  for (const host of ['127.0.0.1', '169.254.169.254', '10.1.1.1', 'files.internal']) {
    const res = await t.test(c({ host }));
    assert.equal(res.code, 'blocked', host);
  }
});
