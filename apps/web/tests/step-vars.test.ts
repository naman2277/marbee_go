// Run: node --test apps/web/tests/step-vars.test.ts
// D-046 (plan D-044 S2): workflow steps use workspace variables ({{vars.NAME}}) instead of keys typed into the
// workflow. Secrets only in Headers, only when scoped to Workflows, never logged; optional HMAC signing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { fillVars, loadStepVars, signatureHeaders, varRefs, type VarLoader } from '../../../supabase/functions/pipeline-run-worker/step-vars.ts';
import { getExecutor, type Dataset, type ExecContext } from '../../../supabase/functions/pipeline-run-worker/executors.ts';
import { sealSecret } from '../../../supabase/functions/_shared/secret-box.ts';
import type { GNode } from '../../../supabase/functions/pipeline-run-worker/graph.ts';

// The worker reads MARBEE_SECRETS_KEY from Deno.env; give the test a throwaway key.
const masterKey = randomBytes(32).toString('base64');
(globalThis as unknown as { Deno: unknown }).Deno = { env: { get: (k: string) => (k === 'MARBEE_SECRETS_KEY' ? masterKey : undefined) } };

const ds = (rows: Record<string, unknown>[]): Dataset => ({ rows, truncated: false });
const node = (type: string, config: Record<string, unknown>): GNode => ({ id: `n_${type}`, type, label: type, config, disabled: false } as GNode);

/** global_variables stand-in for loadVariablePlaintext: select/eq/maybeSingle and update/eq. */
function varsDb(rows: Array<{ name: string; kind: string; value: string; scopes: string[] }>) {
  return {
    from: () => {
      const filters: Record<string, unknown> = {};
      const q = {
        select: () => q,
        update: () => q,
        eq: (col: string, v: unknown) => { filters[col] = v; return q; },
        maybeSingle: async () => ({ data: rows.map((r, i) => ({ id: `v${i}`, ...r })).find((r) => r.name === filters.name) ?? null, error: null }),
        then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(ok),
      };
      return q;
    },
  } as unknown as ExecContext['supabase'];
}

function ctx(supabase: ExecContext['supabase'], logs: string[] = []): ExecContext {
  return {
    supabase, tenantId: 't1', environment: 'production', runId: 'r1', runStartedAt: 's', rowCap: 1000,
    graph: { nodes: [], edges: [] } as unknown as ExecContext['graph'],
    log: async (_l, m) => { logs.push(m); },
  };
}

test('varRefs and fillVars', () => {
  assert.deepEqual(varRefs('Bearer {{vars.A}}', '{{ vars.B }} {{vars.A}}', '{{name}}'), ['A', 'B']);
  const vars = new Map([['A', { kind: 'plain', value: 'x' }]]);
  assert.equal(fillVars('k={{vars.A}}&m={{vars.MISSING}}', vars), 'k=x&m={{vars.MISSING}}');
});

test('loadStepVars: scope, kinds and where a secret may go', async () => {
  const store: Record<string, { kind: string; plaintext: string }> = {
    TOKEN: { kind: 'secret', plaintext: 's3cret' }, HOST: { kind: 'plain', plaintext: 'api.example.com' }, PII: { kind: 'encryption_key', plaintext: 'k' },
  };
  const loader: VarLoader = async (_s, _t, _e, name) => store[name] ?? null;
  const svc = {} as ExecContext['supabase'];
  const ok = await loadStepVars(svc, 't', 'p', { headerTexts: ['Bearer {{vars.TOKEN}}'], otherTexts: ['https://{{vars.HOST}}/x'] }, loader);
  assert.equal(ok.get('TOKEN')?.value, 's3cret');
  await assert.rejects(loadStepVars(svc, 't', 'p', { headerTexts: [], otherTexts: ['?k={{vars.TOKEN}}'] }, loader), /secret: use it only in Headers/);
  await assert.rejects(loadStepVars(svc, 't', 'p', { headerTexts: ['{{vars.PII}}'], otherTexts: [] }, loader), /encryption key/);
  await assert.rejects(loadStepVars(svc, 't', 'p', { headerTexts: ['{{vars.NOPE}}'], otherTexts: [] }, loader), /not found.*Workflows/);
  await assert.rejects(loadStepVars(svc, 't', 'p', { headerTexts: [], otherTexts: [], signingKey: 'HOST' }, loader), /must be a Secret/);
});

test('signature header is HMAC-SHA256 of "timestamp.body"', async () => {
  const h = await signatureHeaders('key', '{"a":1}', 1700000000);
  assert.equal(h['X-Marbee-Timestamp'], '1700000000');
  assert.equal(h['X-Marbee-Signature'], `sha256=${createHmac('sha256', 'key').update('1700000000.{"a":1}').digest('hex')}`);
});

test('Webhook uses a sealed secret in a header and signs, without leaking it', async () => {
  const supabase = varsDb([
    { name: 'CRM_KEY', kind: 'secret', value: await sealSecret('crm-123'), scopes: ['workflows'] },
    { name: 'SIGN', kind: 'secret', value: await sealSecret('sign-456'), scopes: ['all'] },
    { name: 'FORMS_ONLY', kind: 'secret', value: await sealSecret('nope'), scopes: ['forms'] },
    { name: 'REGION', kind: 'plain', value: 'eu', scopes: ['workflows'] },
  ]);
  const real = globalThis.fetch;
  const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
  globalThis.fetch = (async (u: string | URL, init: RequestInit) => {
    calls.push({ url: String(u), headers: init.headers as Record<string, string>, body: String(init.body) });
    return new Response('', { status: calls.length === 1 ? 200 : 400 });
  }) as typeof fetch;
  const logs: string[] = [];
  try {
    const res = await getExecutor('action_webhook')!(ctx(supabase, logs), node('action_webhook', {
      url: 'https://{{vars.REGION}}.example.com/hook', headers: '{"Authorization":"Bearer {{vars.CRM_KEY}}"}',
      payload_template: '{"id":"{{id}}"}', signing_secret: '{{vars.SIGN}}', retry: 0,
    }), ds([{ id: 1 }, { id: 2 }]));
    assert.equal(calls[0].url, 'https://eu.example.com/hook');
    assert.equal(calls[0].headers.Authorization, 'Bearer crm-123');
    const ts = calls[0].headers['X-Marbee-Timestamp'];
    assert.equal(calls[0].headers['X-Marbee-Signature'], `sha256=${createHmac('sha256', 'sign-456').update(`${ts}.{"id":"1"}`).digest('hex')}`);
    const everything = JSON.stringify({ logs, rows: res.branches });
    assert.equal(everything.includes('crm-123') || everything.includes('sign-456'), false, 'secret leaked into logs or rows');

    await assert.rejects(getExecutor('action_webhook')!(ctx(supabase), node('action_webhook', { url: 'https://x.example.com/?k={{vars.CRM_KEY}}' }), ds([{ id: 1 }])), /only in Headers/);
    await assert.rejects(getExecutor('action_webhook')!(ctx(supabase), node('action_webhook', { url: 'https://x.example.com', headers: '{"K":"{{vars.FORMS_ONLY}}"}' }), ds([{ id: 1 }])), /not allowed in workflows/);
    await assert.rejects(getExecutor('source_api')!(ctx(supabase), node('source_api', { url: 'https://x.example.com/{{vars.CRM_KEY}}' }), ds([])), /HTTP Request: .*only in Headers/);
  } finally {
    globalThis.fetch = real;
  }
});

test('HTTP Request sends a secret header', async () => {
  const supabase = varsDb([{ name: 'TOKEN', kind: 'secret', value: await sealSecret('tok-9'), scopes: ['workflows'] }]);
  const real = globalThis.fetch;
  let auth = '';
  globalThis.fetch = (async (_u: string | URL, init: RequestInit) => {
    auth = (init.headers as Record<string, string>).Authorization;
    return new Response('[{"a":1}]', { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  try {
    const res = await getExecutor('source_api')!(ctx(supabase), node('source_api', { url: 'https://api.example.com/items', headers: '{"Authorization":"Bearer {{vars.TOKEN}}"}' }), ds([]));
    assert.equal(auth, 'Bearer tok-9');
    assert.equal(res.out.rows.length, 1);
  } finally {
    globalThis.fetch = real;
  }
});
