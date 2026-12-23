// The real form-submit code (handler.ts) on the real SQL (scripts 01-212 in PGlite). Only storage, the captcha provider and the
// clock are stand-ins. Used by form-submit.test.mjs, form-cases.test.mjs and the local app (supabase/tests/app).
import { webcrypto } from 'node:crypto';
import { setup, reporter, A, B, UA, UV, UB } from '../sql/_loyalty_harness.mjs';
import { createFormHandler, unsign } from '../../functions/form-submit/handler.ts';
import { encryptFieldsWithKey, decryptFieldsWithKey, generateDataKey } from '../../functions/_shared/field-crypto.ts';
export { A, B, UA, UV, UB, reporter };
globalThis.crypto ??= webcrypto;

/** Calls a database function by name, the way supabase-js does. */
export function rpcOn(db) {
  const known = new Map();
  return async (name, args = {}) => {
    try {
      if (!known.has(name)) known.set(name, (await db.query("SELECT p.proretset AS many, (SELECT jsonb_object_agg(n, format_type(t, NULL)) FROM unnest(p.proargnames, coalesce(p.proallargtypes, p.proargtypes::oid[])) u(n, t)) AS args FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = $1", [name])).rows[0]);
      const f = known.get(name); if (!f) throw new Error(`no function ${name}`);
      const k = Object.keys(args), v = k.map((x) => (args[x] !== null && typeof args[x] === 'object' && !Array.isArray(args[x]) ? JSON.stringify(args[x]) : f.args[x] === 'jsonb' && args[x] !== null ? JSON.stringify(args[x]) : args[x]));
      const rows = (await db.query(`SELECT * FROM public.${name}(${k.map((x, i) => `${x} := $${i + 1}::${f.args[x]}`).join(', ')})`, v)).rows;
      const val = rows.map((r) => Object.values(r)[0]);
      return { data: f.many ? val : val[0] ?? null, error: null };
    } catch (e) { return { data: null, error: { message: e.message } }; }
  };
}

export async function formLab({ secret = 'test-secret', db: given } = {}) {
  const T = given ?? await setup({ twice: false });
  const { db, q, one } = T;
  if (!given) await db.exec("INSERT INTO role_permissions (role_id, permission_id) SELECT r, id FROM permissions, (VALUES ('aaaaaaaa-0000-0000-0000-0000000000a1'::uuid), ('bbbbbbbb-0000-0000-0000-0000000000b1')) x(r) ON CONFLICT DO NOTHING");
  const lab = { ...T, files: new Map(), vars: new Map(), clock: 0, calls: [], pending: [], provider: async () => ({ success: true }), member: null, storeDown: false, failRpc: null, ip: '203.0.113.7' };
  const rpc = rpcOn(db);
  lab.deps = {
    rpc: async (n, a) => (lab.failRpc === n ? { data: null, error: { message: 'connection lost at 10.0.0.5 secret-host' } } : rpc(n, a)),
    variable: async (t, e, n) => lab.vars.get(`${t}/${e}/${n}`) ?? null,
    encrypt: encryptFieldsWithKey,
    store: { put: async (p, bytes, mime) => { if (lab.storeDown) return 'down'; lab.files.set(p, { bytes, mime }); return null; }, remove: async (ps) => { ps.forEach((p) => lab.files.delete(p)); return null; } },
    isMember: async (req, t) => Boolean(lab.member && lab.member === t && req.headers.get('authorization')),
    secret, now: () => Date.now() + lab.clock,
    fetch: async (url, init) => { lab.calls.push({ url, body: String(init.body) }); const r = await lab.provider(url, init); return r instanceof Response ? r : new Response(JSON.stringify(r)); },
    later: (p) => lab.pending.push(p.catch((e) => console.log('later', e.message))),
  };
  lab.handler = createFormHandler(lab.deps);
  let k = 0;
  lab.field = (name, field_type = 'text', more = {}) => ({ id: `f-${k += 1}`, name, label: more.label ?? name, field_type, sort_order: k, ...more });
  lab.form = async (fields, settings = {}, over = {}) => {
    const slug = over.slug ?? `form-${k += 1}`;
    const id = await one('INSERT INTO forms (tenant_id, environment, name, slug, fields, settings, schema_mapping, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id',
      [over.tenant ?? A, over.env ?? 'production', over.name ?? 'Test form', slug, JSON.stringify(fields), JSON.stringify(settings), JSON.stringify(over.mapping ?? {}), over.status ?? 'published']);
    return { id, slug };
  };
  lab.post = async (body, headers = {}) => {
    const req = new Request('http://local/form-submit', { method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': lab.ip, ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
    const res = await lab.handler(req); return { status: res.status, ...(await res.json()) };
  };
  lab.open = (form, more = {}, headers) => lab.post({ action: 'open', slug: form.slug, tenant_id: A, environment: 'production', ...more }, headers);
  /** Opens, waits two seconds (by the clock), sends. more: extra body parts; a new visitor address each time unless ip is given. */
  let visitor = 0;
  lab.send = async (form, data, more = {}, headers = {}) => {
    const ip = headers['cf-connecting-ip'] ?? `198.51.${Math.floor((visitor += 1) / 250)}.${visitor % 250 + 1}`;
    const o = more.token ? { token: more.token } : await lab.open(form, {}, { ...headers, 'cf-connecting-ip': ip });
    if (!more.keepClock) lab.clock += 2000;
    const { keepClock: _k, ...rest } = more;
    return lab.post({ form_id: form.id, token: o.token, data, ...rest }, { ...headers, 'cf-connecting-ip': ip });
  };
  lab.upload = async (form, token, field, name, bytes, headers = {}) => {
    const body = new FormData(); body.set('form_id', form.id); body.set('token', token); body.set('field', field); body.set('file', new File([bytes], name));
    const res = await lab.handler(new Request('http://local/form-submit', { method: 'POST', headers: { 'cf-connecting-ip': lab.ip, ...headers }, body })); return { status: res.status, ...(await res.json()) };
  };
  lab.row = async (id) => (await q('SELECT * FROM form_submissions WHERE id = $1', [id]))[0];
  lab.count = (form) => one('SELECT count(*)::int FROM form_submissions WHERE form_id = $1', [form.id]);
  lab.settle = async () => { await Promise.all(lab.pending.splice(0)); };
  lab.solve = async (c) => {
    if (c.provider === 'smart_math') { const [, a, op, b] = /What is (\d+) (plus|minus) (\d+)\?/.exec(c.question); return String(op === 'plus' ? +a + +b : a - b); }
    const { createHash } = await import('node:crypto');
    for (let i = 0; ; i += 1) { const h = createHash('sha256').update(`${c.challenge}${i}`).digest(); let n = 0; for (const x of h) { if (x === 0) { n += 8; continue; } n += Math.clz32(x) - 24; break; } if (n >= c.bits) return String(i); }
  };
  lab.unsign = unsign; lab.newKey = generateDataKey; lab.decrypt = decryptFieldsWithKey;
  return lab;
}
