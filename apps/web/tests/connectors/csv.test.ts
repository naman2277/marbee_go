// Certification suite: CSV / Excel upload (connector #5, D-060). 10 cases.
// Run: node --test apps/web/tests/connectors/csv.test.ts
// Tier U = real parser on generated fixture bytes (synthetic data only; the repo is public). Case 10 runs the
// connector's pull() against an injected Storage reader, the same call the server worker makes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import { csvUploadType, parseCsv, parseXlsx, safeCell, toCsv, MAX_FILE_ROWS } from '../../../../supabase/functions/_shared/connectors/files.ts';
import { ConnectorError, DEFAULT_LIMITS, detectDrift, recordKey, type Ctx, type XlsxReader } from '../../../../supabase/functions/_shared/connectors/core.ts';
import { env, Sink } from './harness.ts';

const X = XLSX as unknown as XlsxReader;
const enc = (s: string) => new TextEncoder().encode(s);
function xlsxBytes(sheets: Record<string, unknown[][]>): Uint8Array {
  const wb = XLSX.utils.book_new();
  for (const [name, aoa] of Object.entries(sheets)) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), name);
  return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
}
const TENANT = 'aaaaaaaa-0000-0000-0000-00000000000a';
function fileCtx(store: Record<string, Uint8Array>, config: Record<string, unknown>): Ctx {
  return { env: env(''), config, secrets: {}, limits: DEFAULT_LIMITS, tenantId: TENANT, xlsx: X, files: { read: async (p) => { if (!store[p]) throw new ConnectorError('not_found', 'missing'); return store[p]; } } };
}

test('CS-01 happy path: CSV and XLSX produce the same records [U]', () => {
  const csv = parseCsv(enc('email,first_name,orders\nasha@x.in,Asha,3\nravi@x.in,Ravi,0\n'));
  assert.deepEqual(csv.columns, ['email', 'first_name', 'orders']);
  assert.deepEqual(csv.rows[1], { email: 'ravi@x.in', first_name: 'Ravi', orders: '0' });
  const xl = parseXlsx(xlsxBytes({ Customers: [['email', 'first_name', 'orders'], ['asha@x.in', 'Asha', 3], ['ravi@x.in', 'Ravi', 0]] }), X);
  assert.equal(xl.rows.length, 2);
  assert.equal(xl.rows[0].email, 'asha@x.in');
  assert.equal(xl.rows[0].orders, 3);
});

test('CS-02 headers only / empty file → 0 rows, no error [U]', async () => {
  assert.deepEqual(parseCsv(enc('email,name\n')).rows, []);
  assert.deepEqual(parseCsv(enc('')).rows, []);
  const store = { [`${TENANT}/u/empty.csv`]: enc('email,name\r\n') };
  const batches = [];
  for await (const b of csvUploadType.pull!(fileCtx(store, { file_path: `${TENANT}/u/empty.csv` }), null)) batches.push(b);
  assert.equal(batches.length, 1);
  assert.equal(batches[0].rows.length, 0);
  assert.equal(batches[0].done, true);
});

test('CS-03 limits: >20 MB and >100,000 rows refused with a clear error; 100,000 rows accepted [U]', () => {
  assert.throws(() => parseCsv(new Uint8Array(20 * 1024 * 1024 + 1)), (e) => e instanceof ConnectorError && e.code === 'too_large' && /20 MB/.test(e.message));
  const okCsv = 'id,email\n' + Array.from({ length: MAX_FILE_ROWS }, (_, i) => `${i},u${i}@x.in`).join('\n');
  assert.equal(parseCsv(enc(okCsv)).rows.length, 100_000);
  assert.throws(() => parseCsv(enc(okCsv + '\n100000,over@x.in')), /more than 1,00,000 rows/);
});

test('CS-04 encodings: UTF-8 BOM, UTF-16 LE/BE, Windows-1252, Hindi + emoji [U]', () => {
  const text = 'name,city\nनमन शर्मा 🎉,मुंबई\nJosé,Zürich\n';
  const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...enc(text)]);
  assert.equal(parseCsv(bom).columns[0], 'name', 'BOM stripped from first header');
  assert.equal(parseCsv(bom).rows[0].name, 'नमन शर्मा 🎉');
  const le = new Uint8Array(2 + text.length * 4); le.set([0xff, 0xfe]);
  const u16 = Buffer.from(text, 'utf16le'); const leBytes = new Uint8Array([0xff, 0xfe, ...u16]);
  assert.equal(parseCsv(leBytes).rows[1].city, 'Zürich');
  const be = Buffer.from(u16); be.swap16();
  assert.equal(parseCsv(new Uint8Array([0xfe, 0xff, ...be])).rows[0].city, 'मुंबई');
  const cp1252 = new Uint8Array([...enc('name,price\nCaf'), 0xe9, ...enc(',\u0080'.replace('\u0080', '')), 0x80, 0x0a]);
  const r = parseCsv(cp1252);
  assert.equal(r.rows[0].name, 'Café');
  assert.equal(r.rows[0].price, '€');
  assert.ok(le.length > 0);
});

test('CS-05 quoting: commas, quotes and newlines inside quotes; ragged and broken rows rejected with line numbers [U]', () => {
  const csv = 'id,address,note\n1,"12, MG Road\nBengaluru","He said ""hi"""\n2,short\n3,"ok",fine\n4,a"b,c\n';
  const r = parseCsv(enc(csv));
  assert.equal(r.rows.length, 2);
  assert.equal(r.rows[0].address, '12, MG Road\nBengaluru');
  assert.equal(r.rows[0].note, 'He said "hi"');
  assert.equal(r.rows[1].id, '3');
  assert.deepEqual(r.rejected.map((x) => x.reason), ['Line 4: 2 values, expected 3', 'Line 6: Stray quote inside an unquoted field']);
  // Delimiter auto-detected (semicolon, tab).
  assert.equal(parseCsv(enc('a;b\n1;2\n')).rows[0].b, '2');
  assert.equal(parseCsv(enc('a\tb\n1\t2\n')).rows[0].b, '2');
  assert.match(parseCsv(enc('a,b\n1,"open\n')).rejected[0].reason, /Line 2: Unclosed quote/);
});

test('CS-06 formula injection neutralised on export; duplicate/blank headers made unique [U]', () => {
  assert.equal(safeCell('=HYPERLINK("http://evil","x")'), `'=HYPERLINK("http://evil","x")`);
  for (const s of ['+1', '-2+3', '@SUM(A1)', '\tcmd']) assert.ok(safeCell(s).startsWith("'"), s);
  assert.equal(safeCell('9876543210'), '9876543210');
  const out = toCsv([{ name: '=cmd|"/c calc"!A1', note: 'a,b' }]);
  assert.equal(out, `name,note\r\n"'=cmd|""/c calc""!A1","a,b"\r\n`);
  assert.deepEqual(parseCsv(enc('email,Email,,email\n1,2,3,4\n')).columns, ['email', 'Email_2', 'column_3', 'email_3']);
});

test('CS-07 multi-sheet workbook: chosen sheet read; unknown sheet → clear error listing sheets [U]', () => {
  const b = xlsxBytes({ Summary: [['x'], [1]], Leads: [['email', 'date'], ['l@x.in', new Date('2026-12-01T00:00:00Z')]] });
  const r = parseXlsx(b, X, { sheet: 'Leads' });
  assert.deepEqual(r.sheets, ['Summary', 'Leads']);
  assert.equal(r.rows[0].email, 'l@x.in');
  assert.match(String(r.rows[0].date), /^2026-1[12]-\d\dT/);
  assert.throws(() => parseXlsx(b, X, { sheet: 'Nope' }), /Sheet "Nope" not found \(sheets: Summary, Leads\)/);
  assert.throws(() => parseXlsx(enc('not a workbook at all'), X), (e) => e instanceof ConnectorError);
});

test('CS-08 schema drift vs saved mapping: added / missing / renamed columns [U]', () => {
  const r = parseCsv(enc('Email,Mobile No,first_name,utm\n1,2,3,4\n'));
  const d = detectDrift(['email', 'mobile_no', 'first_name', 'city'], r.columns);
  assert.deepEqual(d.renamed, [{ from: 'email', to: 'Email' }, { from: 'mobile_no', to: 'Mobile No' }]);
  assert.deepEqual(d.added, ['utm']);
  assert.deepEqual(d.missing, ['city']);
});

test('CS-09 same file imported twice → 0 duplicates (upsert by key) [U]', async () => {
  const store = { [`${TENANT}/u/c.csv`]: enc('email,name\na@x.in,A\nb@x.in,B\na@x.in,A2\n') };
  const sink = new Sink();
  for (let run = 0; run < 2; run += 1) {
    for await (const b of csvUploadType.pull!(fileCtx(store, { file_path: `${TENANT}/u/c.csv` }), null)) {
      sink.write(b.rows.map((row) => ({ key: recordKey(row, ['email']), row })));
    }
  }
  assert.equal(sink.rows.size, 2);
  assert.equal(sink.inserted, 2);
  assert.equal(sink.rows.get('a@x.in')!.name, 'A2', 'last value wins within a file');
});

test('CS-10 parsing runs server-side from a Storage path; paths outside the workspace refused; 2,500 rows batched [U]', async () => {
  const big = 'id\n' + Array.from({ length: 2500 }, (_, i) => String(i)).join('\n');
  const store = { [`${TENANT}/u/big.csv`]: enc(big), ['bbbbbbbb-0000-0000-0000-00000000000b/secret.csv']: enc('x\n1') };
  const sizes: number[] = [];
  for await (const b of csvUploadType.pull!(fileCtx(store, { file_path: `${TENANT}/u/big.csv` }), null)) sizes.push(b.rows.length);
  assert.deepEqual(sizes, [1000, 1000, 500]);
  for (const p of ['bbbbbbbb-0000-0000-0000-00000000000b/secret.csv', `${TENANT}/../bbbbbbbb-0000-0000-0000-00000000000b/secret.csv`, 'secret.csv', `${TENANT}/%2e%2e/%2e%2e/auth/v1/admin/users`, `${TENANT}/.%2e/x.csv`, `${TENANT}/a\\..\\x.csv`, `${TENANT}/x.csv?select=*`, `${TENANT}/./x.csv`]) {
    await assert.rejects(async () => { for await (const _ of csvUploadType.pull!(fileCtx(store, { file_path: p }), null)) { /* */ } }, /outside this workspace/, p);
  }
  const t = await csvUploadType.test(fileCtx(store, { file_path: `${TENANT}/u/big.csv` }));
  assert.equal(t.ok, true);
});
