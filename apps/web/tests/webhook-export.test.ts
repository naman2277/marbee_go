// Run: node --test apps/web/tests/webhook-export.test.ts
// D-045 (plan D-044 S1): Webhook / HTTP Request action / Export run on the server; every workspace-supplied URL
// passes the SSRF guard; values are escaped for where they land; exports are safe to open in a spreadsheet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assertSafeUrl, csvSafeCell, exportFileName, exportText, fillWebhookTemplate, getExecutor, type Dataset, type ExecContext,
} from '../../../supabase/functions/pipeline-run-worker/executors.ts';
import { HIDDEN_STEPS, NOT_ON_SERVER_YET, stepAllowedIn } from '../../../supabase/functions/pipeline-run-worker/step-catalog.ts';
import type { GNode } from '../../../supabase/functions/pipeline-run-worker/graph.ts';

const ds = (rows: Record<string, unknown>[]): Dataset => ({ rows, truncated: false });
const node = (type: string, config: Record<string, unknown> = {}): GNode => ({ id: `n_${type}`, type, label: type, config, disabled: false } as GNode);
const logs: string[] = [];

function ctx(extra: Partial<ExecContext> = {}): ExecContext {
  return {
    supabase: {} as ExecContext['supabase'],
    tenantId: 't1', environment: 'production', runId: 'run-12345678', runStartedAt: '2026-12-10T00:00:00Z', rowCap: 1000,
    graph: { nodes: [], edges: [] } as unknown as ExecContext['graph'],
    log: async (_l, m) => { logs.push(m); },
    ...extra,
  };
}

type Call = { url: string; method: string; headers: Record<string, string>; body?: string; redirect?: string };

/** Replace fetch for one test; `reply` decides the status per call. */
async function withFetch(reply: (c: Call, n: number) => number | Error, fn: (calls: Call[]) => Promise<void>) {
  const real = globalThis.fetch;
  const calls: Call[] = [];
  globalThis.fetch = (async (input: string | URL, init: RequestInit) => {
    const c: Call = { url: String(input), method: String(init.method), headers: init.headers as Record<string, string>, body: init.body as string | undefined, redirect: init.redirect };
    calls.push(c);
    const r = reply(c, calls.length);
    if (r instanceof Error) throw r;
    return new Response('{}', { status: r });
  }) as typeof fetch;
  try { await fn(calls); } finally { globalThis.fetch = real; }
}

/* ---------------- SSRF guard ---------------- */

test('assertSafeUrl refuses internal addresses and caches per host', async () => {
  for (const bad of ['http://169.254.169.254/latest', 'http://localhost:5432', 'http://10.0.0.5/x', 'ftp://example.com', 'http://user:pw@example.com', 'http://[::1]/']) {
    await assert.rejects(assertSafeUrl(bad), /URL/, bad);
  }
  const cache = new Map<string, string>();
  await assertSafeUrl('https://hooks.example.com/a', cache);
  assert.equal(cache.get('hooks.example.com'), 'ok');
});

/* ---------------- templates ---------------- */

test('webhook templates escape values for JSON, URL paths and headers', () => {
  const row = { name: 'Ann "the" O\'Neil\nline2', id: 'a/b c', n: 7, tags: ['x'] };
  const run = { runId: 'r1', startedAt: 's' };
  assert.equal(fillWebhookTemplate('{"name":"{{name}}","n":{{n}}}', row, run, 'json'), '{"name":"Ann \\"the\\" O\'Neil\\nline2","n":7}');
  assert.doesNotThrow(() => JSON.parse(fillWebhookTemplate('{"name":"{{name}}","tags":"{{tags}}"}', row, run, 'json')));
  assert.equal(fillWebhookTemplate('https://x.com/u/{{id}}', row, run, 'path'), 'https://x.com/u/a%2Fb%20c');
  assert.equal(fillWebhookTemplate('Bearer {{name}}', row, run, 'text'), 'Bearer Ann "the" O\'Neil line2');
  assert.equal(fillWebhookTemplate('{{row.n}}-{{missing}}-{{run.id}}', row, run, 'text'), '7--r1');
});

/* ---------------- Webhook executor ---------------- */

test('Webhook sends each row, splits Sent / Failed, retries only what can recover', async () => {
  await withFetch((c) => (c.url.includes('id=2') ? 400 : c.url.includes('id=3') ? 503 : 200), async (calls) => {
    const res = await getExecutor('action_webhook')!(ctx(), node('action_webhook', {
      url: 'https://hooks.example.com/in', method: 'POST', retry: 2, query_params: '{"id":"{{id}}"}',
      headers: '{"X-Key":"k-{{id}}"}', payload_template: '{"who":"{{name}}"}',
    }), ds([{ id: 1, name: 'A' }, { id: 2, name: 'B' }, { id: 3, name: 'C' }]));
    assert.deepEqual(res.out.rows.map((r) => r.id), [1]);
    assert.deepEqual(res.branches!.sent.rows.map((r) => r.id), [1]);
    assert.deepEqual(res.branches!.failed.rows.map((r) => [r.id, r._webhook_error]), [[2, 'HTTP 400'], [3, 'HTTP 503']]);
    assert.equal(res.recordsFailed, 2);
    assert.equal(calls.filter((c) => c.url.includes('id=2')).length, 1, '4xx is not retried');
    assert.equal(calls.filter((c) => c.url.includes('id=3')).length, 3, '5xx retried twice');
    const first = calls.find((c) => c.url.includes('id=1'))!;
    assert.equal(first.body, '{"who":"A"}');
    assert.equal(first.headers['X-Key'], 'k-1');
    assert.equal(first.headers['Content-Type'], 'application/json');
    assert.equal(first.headers['Idempotency-Key'], 'run-12345678:n_action_webhook:0');
    assert.equal(first.redirect, 'manual');
  });
});

test('Webhook: {{row}} body, GET has no body, redirects fail the row, network errors retry', async () => {
  await withFetch((c, n) => (c.method === 'GET' ? 302 : n === 1 ? new Error('reset') : 200), async (calls) => {
    const post = await getExecutor('action_webhook')!(ctx(), node('action_webhook', { url: 'https://h.example.com', retry: 1 }), ds([{ a: 1 }]));
    assert.equal(post.recordsOut, 1);
    assert.equal(calls[1].body, '{"a":1}');
    const get = await getExecutor('action_webhook')!(ctx(), node('action_webhook', { url: 'https://h.example.com', method: 'GET', retry: 0 }), ds([{ a: 1 }]));
    assert.equal(calls[2].body, undefined);
    assert.match(String(get.branches!.failed.rows[0]._webhook_error), /redirect/);
  });
});

test('Webhook never calls an internal address, even from a row value', async () => {
  await withFetch(() => 200, async (calls) => {
    const res = await getExecutor('action_webhook')!(ctx(), node('action_webhook', { url: 'http://{{host}}/x' }),
      ds([{ host: '169.254.169.254' }, { host: 'localhost' }, { host: 'ok.example.com' }]));
    assert.deepEqual(calls.map((c) => c.url), ['http://ok.example.com/x']);
    assert.equal(res.recordsFailed, 2);
    assert.match(String(res.branches!.failed.rows[0]._webhook_error), /public address|not allowed/);
  });
  await assert.rejects(getExecutor('action_webhook')!(ctx(), node('action_webhook', { url: 'https://h.example.com', method: 'TRACE' }), ds([])), /not supported/);
  await assert.rejects(getExecutor('action_webhook')!(ctx(), node('action_webhook', { url: 'https://h.example.com', headers: 'nope' }), ds([])), /Headers must be JSON/);
  await assert.rejects(getExecutor('action_webhook')!(ctx(), node('action_webhook', {}), ds([])), /set the endpoint URL/);
});

test('HTTP Request action and the old Webhook step run the same guarded code', async () => {
  await withFetch(() => 200, async (calls) => {
    const http = await getExecutor('action_http')!(ctx(), node('action_http', { url: 'https://api.example.com/v1', method: 'PATCH', body: '{"x":"{{x}}"}' }), ds([{ x: 'y' }]));
    assert.equal(http.recordsOut, 1);
    assert.equal(calls[0].method, 'PATCH');
    assert.equal(calls[0].body, '{"x":"y"}', 'older steps keep their body setting');
    const old = await getExecutor('target_webhook')!(ctx(), node('target_webhook', { url: 'http://127.0.0.1:8080/admin' }), ds([{ x: 1 }]));
    assert.equal(old.recordsFailed, 1);
    assert.equal(calls.length, 1, 'no call to the internal address');
  });
});

/* ---------------- Export ---------------- */

test('Export file contents: CSV injection guard, JSON, JSONL, names', () => {
  assert.equal(csvSafeCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
  assert.equal(csvSafeCell('+1 555'), "'+1 555");
  assert.equal(csvSafeCell('-5'), "'-5");
  assert.equal(csvSafeCell('a,b'), '"a,b"');
  assert.equal(csvSafeCell(null), '');
  assert.equal(csvSafeCell({ a: 1 }), '"{""a"":1}"');
  const rows = [{ a: 1, b: 'x' }, { a: 2, c: true }];
  assert.equal(exportText(rows, 'csv').text, 'a,b,c\n1,x,\n2,,true');
  assert.equal(exportText(rows, 'jsonl').text, '{"a":1,"b":"x"}\n{"a":2,"c":true}');
  assert.deepEqual(JSON.parse(exportText(rows, 'json').text), rows);
  assert.equal(exportText([], 'csv').text, '');
  const at = new Date('2026-12-10T09:05:07Z');
  assert.equal(exportFileName('export_{date}_{time}_{run_id}.csv', 'abcdef123456', at), 'export_2026-12-10_09-05-07_abcdef12');
  assert.equal(exportFileName('../../etc/passwd', 'r', at), 'etc_passwd');
  assert.equal(exportFileName('', 'r', at, 'n1'), 'n1');
});

test('Export executor uploads to the tenant folder and lists the file on the run', async () => {
  const uploads: Array<{ bucket: string; path: string; type: string; size: number }> = [];
  const inserts: Record<string, unknown>[] = [];
  const supabase = {
    storage: { from: (bucket: string) => ({ upload: async (path: string, blob: Blob, o: { contentType: string }) => { uploads.push({ bucket, path, type: o.contentType, size: blob.size }); return { error: null }; } }) },
    from: () => ({ insert: async (row: Record<string, unknown>) => { inserts.push(row); return { error: inserts.length > 1 ? { code: '23505', message: 'dup' } : null }; } }),
  } as unknown as ExecContext['supabase'];
  const rows = [{ email: 'a@x.com' }];
  const res = await getExecutor('action_export')!(ctx({ supabase }), node('action_export', { format: 'jsonl', filename: 'list_{date}', compress: true }), ds(rows));
  assert.equal(res.recordsOut, 1);
  assert.equal(uploads[0].bucket, 'data-artifacts');
  assert.match(uploads[0].path, /^t1\/run-12345678\/list_\d{4}-\d{2}-\d{2}\.jsonl\.gz$/);
  assert.equal(uploads[0].type, 'application/gzip');
  assert.equal(inserts[0].row_count, 1);
  assert.equal(inserts[0].idempotency_key, 'run-12345678:n_action_export:export');
  // A retry of the same step: duplicate artifact row is fine.
  await getExecutor('action_export')!(ctx({ supabase }), node('action_export', { format: 'csv' }), ds(rows));
  await assert.rejects(getExecutor('action_export')!(ctx({ supabase }), node('action_export', { format: 'parquet' }), ds(rows)), /not supported/);
  await assert.rejects(getExecutor('action_export')!(ctx({ supabase }), node('action_export', { destination: 'sftp' }), ds(rows)), /not supported/);
});

/* ---------------- catalog ---------------- */

test('Webhook and Export run on the server; HTTP Request action is hidden but still runs', () => {
  for (const t of ['action_webhook', 'action_http', 'action_export']) {
    assert.equal(NOT_ON_SERVER_YET.includes(t), false, t);
    assert.ok(getExecutor(t), t);
  }
  assert.deepEqual([...HIDDEN_STEPS], ['action_http', 'merge_streams']);
  assert.equal(stepAllowedIn('action_http', 'campaign'), false);
  assert.equal(stepAllowedIn('action_webhook', 'campaign'), true);
});
