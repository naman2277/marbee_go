// Run: node --test apps/web/tests/file-step.test.ts
// D-049 (plan D-044 S5): File source reads CSV / JSON / JSONL from Files, only inside the run's workspace;
// File Arrival's name matching (mirrored by public.file_name_matches in sql/119).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeFile, fileFormat, fileNameMatches, fileTriggerRow, FILE_MAX_BYTES, normFolder, parseCsv, parseJsonFile,
  parseJsonl, splitFilePath,
} from '../../../supabase/functions/pipeline-run-worker/file-step.ts';
import { getExecutor, type ExecContext } from '../../../supabase/functions/pipeline-run-worker/executors.ts';
import { NOT_ON_SERVER_YET } from '../../../supabase/functions/pipeline-run-worker/step-catalog.ts';
import type { GNode } from '../../../supabase/functions/pipeline-run-worker/graph.ts';

type Row = Record<string, unknown>;

test('CSV: quotes, escaped quotes, CRLF, BOM, blank lines, delimiter, header names, skip rows', () => {
  const text = decodeFile(new TextEncoder().encode('﻿name,"note",name,\r\n"Ann","said ""hi"", ok",x,1\r\n\r\nBob,"two\nlines",y,2\r\n'), 'utf-8');
  const { rows, columns } = parseCsv(text);
  assert.deepEqual(columns, ['name', 'note', 'name_2', 'column_4']);
  assert.deepEqual(rows, [
    { name: 'Ann', note: 'said "hi", ok', name_2: 'x', column_4: '1' },
    { name: 'Bob', note: 'two\nlines', name_2: 'y', column_4: '2' },
  ]);
  assert.deepEqual(parseCsv('a;b\n1;2', { delimiter: ';' }).rows, [{ a: '1', b: '2' }]);
  assert.deepEqual(parseCsv('a\tb\n1\t2', { delimiter: 'tab' }).rows, [{ a: '1', b: '2' }]);
  assert.deepEqual(parseCsv('1,2\n3,4', { hasHeader: false }).rows, [{ column_1: '1', column_2: '2' }, { column_1: '3', column_2: '4' }]);
  assert.deepEqual(parseCsv('report v2\nexported today\nid\n7', { skipRows: 2 }).rows, [{ id: '7' }]);
  assert.throws(() => parseCsv('h\n1\n2\n3', { maxRows: 2 }), /more than 2 rows/);
});

test('JSON / JSONL / formats / encodings', () => {
  assert.deepEqual(parseJsonFile('[{"a":1},2]'), [{ a: 1 }, { value: 2 }]);
  assert.deepEqual(parseJsonFile('{"data":[{"a":1}]}'), [{ a: 1 }]);
  assert.deepEqual(parseJsonFile('{"a":1}'), [{ a: 1 }]);
  assert.throws(() => parseJsonFile('{oops'), /not valid JSON/);
  assert.deepEqual(parseJsonl('{"a":1}\n\n{"a":2}\n'), [{ a: 1 }, { a: 2 }]);
  assert.throws(() => parseJsonl('{"a":1}\nnope'), /Line 2/);
  assert.equal(fileFormat('', 'x.JSONL'), 'jsonl');
  assert.equal(fileFormat('', 'x.ndjson'), 'jsonl');
  assert.equal(fileFormat('csv', 'x.txt'), 'csv');
  assert.throws(() => fileFormat('', 'book.xlsx'), /XLSX files cannot be read yet/);
  assert.equal(decodeFile(new Uint8Array([0x63, 0x61, 0x66, 0xe9]), 'latin1'), 'café');
});

test('paths and File Arrival name matching', () => {
  assert.deepEqual(splitFilePath('/imports/customers.csv'), { folder: '/imports', name: 'customers.csv' });
  assert.deepEqual(splitFilePath('customers.csv'), { folder: '/', name: 'customers.csv' });
  assert.equal(normFolder('imports/daily/'), '/imports/daily');
  assert.equal(normFolder(''), '/');
  const at = new Date('2026-12-10T05:07:00Z');
  assert.equal(fileNameMatches('Daily_Import.CSV', 'static', 'daily_import'), true);
  assert.equal(fileNameMatches('Daily_Import.csv', 'static', 'Daily_Import.csv'), true);
  assert.equal(fileNameMatches('Daily_Import_old.csv', 'static', 'Daily_Import'), false);
  assert.equal(fileNameMatches('orders_10122026.csv', 'dynamic', 'Orders_{DDMMYYYY}', at), true);
  assert.equal(fileNameMatches('orders_09122026.csv', 'dynamic', 'Orders_{DDMMYYYY}', at), false);
  assert.equal(fileNameMatches('orders_2026.csv', 'wildcard', 'orders_*'), true);
  assert.equal(fileNameMatches('orders.2026.csv', 'wildcard', 'orders.*.csv'), true);
  assert.equal(fileNameMatches('ordersX2026.csv', 'wildcard', 'orders.*.csv'), false, 'dot is literal');
  assert.equal(fileNameMatches('anything.json', 'wildcard', ''), true);
});

/** file_entries + files bucket stand-in; filters applied, so the tenant scoping is really tested. */
function filesDb(entries: Row[], objects: Record<string, string>) {
  const downloads: string[] = [];
  const client = {
    from(_t: string) {
      const filters: Array<(r: Row) => boolean> = [];
      let lim = Infinity;
      const rows = () => entries.filter((r) => filters.every((f) => f(r)))
        .sort((a, b) => String(b.uploaded_at).localeCompare(String(a.uploaded_at))).slice(0, lim);
      const q = {
        select: () => q,
        eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return q; },
        order: () => q,
        limit: (n: number) => { lim = n; return q; },
        maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
        then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: rows(), error: null }).then(ok),
      };
      return q;
    },
    storage: {
      from: (bucket: string) => ({
        download: async (path: string) => {
          downloads.push(`${bucket}:${path}`);
          const body = objects[path];
          return body === undefined ? { data: null, error: { message: 'Object not found' } } : { data: new Blob([body]), error: null };
        },
      }),
    },
  };
  return { client, downloads };
}

const E = (o: Row): Row => ({ tenant_id: 't1', environment: 'production', folder: '/imports', size: 20, mime_type: 'text/csv', uploaded_at: '2026-12-10T01:00:00Z', ...o });
const entries = [
  E({ id: 'f-old', name: 'customers.csv', storage_path: 't1/f-old/customers.csv', uploaded_at: '2026-12-01T00:00:00Z' }),
  E({ id: 'f-new', name: 'customers.csv', storage_path: 't1/f-new/customers.csv' }),
  E({ id: 'f-json', name: 'orders_1.json', storage_path: 't1/f-json/orders_1.json' }),
  E({ id: 'f-other', tenant_id: 't2', name: 'secret.csv', storage_path: 't2/f-other/secret.csv' }),
  E({ id: 'f-planted', name: 'planted.csv', storage_path: 't2/f-other/secret.csv' }),
  E({ id: 'f-big', name: 'big.csv', storage_path: 't1/f-big/big.csv', size: FILE_MAX_BYTES + 1 }),
];
const objects = {
  't1/f-old/customers.csv': 'email\nold@x.com',
  't1/f-new/customers.csv': 'email,city\nann@x.com,Pune\nbob@x.com,Goa',
  't1/f-json/orders_1.json': '[{"order":1},{"order":2}]',
  't2/f-other/secret.csv': 'email\nvictim@t2.com',
};

const runSource = (config: Row, opts: { payload?: Row; graphNodes?: Row[]; rowCap?: number } = {}) => {
  const db = filesDb(entries, objects);
  const logs: string[] = [];
  const ctx = {
    supabase: db.client, tenantId: 't1', environment: 'production', runId: 'r', runStartedAt: 's', rowCap: opts.rowCap ?? 1000,
    triggerPayload: opts.payload, graph: { nodes: opts.graphNodes ?? [], edges: [] }, log: async (_l: string, m: string) => { logs.push(m); },
  } as unknown as ExecContext;
  const node = { id: 'n_file', type: 'source_file', label: 'File', config, disabled: false } as GNode;
  return { db, logs, result: getExecutor('source_file')!(ctx, node, { rows: [], truncated: false }) };
};

test('File by path reads the newest file with that name, in this workspace', async () => {
  const { result, db, logs } = runSource({ file_source: 'path', path: '/imports/customers.csv' });
  const r = await result;
  assert.deepEqual(r.out.rows, [{ email: 'ann@x.com', city: 'Pune' }, { email: 'bob@x.com', city: 'Goa' }]);
  assert.deepEqual(db.downloads, ['files:t1/f-new/customers.csv']);
  assert.match(logs[0], /Read 2 row\(s\) from "customers.csv" \(CSV/);
  await assert.rejects(runSource({ file_source: 'path', path: '/imports/secret.csv' }).result, /was not found/, 'other workspace invisible');
});

test('File from the trigger uses only the file id, looked up in this workspace', async () => {
  const ok = await runSource({ file_source: 'trigger' }, { payload: { _file: { file_id: 'f-json', storage_path: 't2/f-other/secret.csv' } } }).result;
  assert.deepEqual(ok.out.rows, [{ order: 1 }, { order: 2 }], 'payload storage_path ignored');
  await assert.rejects(runSource({ file_source: 'trigger' }, { payload: { _file: { file_id: 'f-other' } } }).result, /no longer in Files/);
});

test('Refusals: path outside the workspace, too big, and cut to the run cap', async () => {
  await assert.rejects(runSource({ file_source: 'trigger' }, { payload: { _file: { file_id: 'f-planted' } } }).result, /not stored under this workspace/);
  await assert.rejects(runSource({ file_source: 'trigger' }, { payload: { _file: { file_id: 'f-big' } } }).result, /limit is 20 MB/);
  const capped = await runSource({ file_source: 'path', path: '/imports/customers.csv' }, { rowCap: 1 }).result;
  assert.equal(capped.out.rows.length, 1);
  assert.equal(capped.out.truncated, true);
});

test('Testing without a file uses the newest matching file in the File Arrival folder', async () => {
  const watch = { id: 'trig', type: 'trigger_file', config: { watch_folder: 'imports', file_name_type: 'wildcard', file_name_pattern: 'orders_*' } };
  const { result, logs } = runSource({ file_source: 'trigger' }, { graphNodes: [watch] });
  assert.deepEqual((await result).out.rows, [{ order: 1 }, { order: 2 }]);
  assert.match(logs[0], /newest matching file in \/imports/);
  await assert.rejects(runSource({ file_source: 'trigger' }).result, /Add a File Arrival trigger/);
});

test('File Arrival outputs the rows of the file that arrived; file_info keeps the old single row', async () => {
  const db = filesDb(entries, objects);
  const logs: string[] = [];
  const mk = (payload?: Row, graphNodes: Row[] = []) => ({
    supabase: db.client, tenantId: 't1', environment: 'production', runId: 'r', runStartedAt: 's', rowCap: 1000,
    triggerPayload: payload, graph: { nodes: graphNodes, edges: [] }, log: async (_l: string, m: string) => { logs.push(m); },
  } as unknown as ExecContext);
  const step = (config: Row) => ({ id: 't', type: 'trigger_file', label: 'File Arrival', config } as GNode);
  const rows = await getExecutor('trigger_file')!(mk({ _file: { file_id: 'f-new', name: 'customers.csv' } }), step({}), { rows: [], truncated: false });
  assert.deepEqual(rows.out.rows, [{ email: 'ann@x.com', city: 'Pune' }, { email: 'bob@x.com', city: 'Goa' }]);
  await assert.rejects(getExecutor('trigger_file')!(mk({ _file: { file_id: 'f-planted' } }), step({}), { rows: [], truncated: false }), /not stored under this workspace/);
  const passed = await getExecutor('trigger_file')!(mk(), step({ watch_folder: 'nowhere' }), { rows: [{ a: 1 }], truncated: false });
  assert.deepEqual(passed.out.rows, [{ a: 1 }], 'started by hand with no file: input passes on');

  const payload = { _file: { file_id: 'f1', name: 'a.csv', folder: '/in', size: 3, storage_path: 't1/f1/a.csv' } };
  assert.equal('storage_path' in (fileTriggerRow(payload) ?? {}), false);
  const ctx = { triggerPayload: payload } as unknown as ExecContext;
  const r = await getExecutor('trigger_file')!(ctx, { id: 't', type: 'trigger_file', label: 't', config: { output: 'file_info' } } as GNode, { rows: [], truncated: false });
  assert.equal(r.out.rows[0].file_name, 'a.csv');
  assert.equal(NOT_ON_SERVER_YET.includes('trigger_file'), false);
  assert.equal(NOT_ON_SERVER_YET.includes('source_file'), false);
});
