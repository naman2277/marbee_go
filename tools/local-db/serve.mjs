// The real app against the real SQL scripts, on this computer only: PGlite behind a very small copy of the Supabase web API.
// For looking at screens and testing them by hand before a script goes to dev. Made-up customers; nothing leaves the computer.
// Starts the API on <port + 1> and the web app on <port>. Any email and password signs in as the admin of "Test shop"; viewer@… is a member who can only look, other@… is the admin of another workspace.
// Run: node tools/local-db/serve.mjs 5191
import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { setup, A, UA, UV, UB } from '../../supabase/tests/sql/_loyalty_harness.mjs';
import { seed, history, templates } from './seed.mjs';
import { answer, startForms } from './forms.mjs';
import { startPreferences } from './preferences.mjs';

const PORT = Number(process.argv[2] ?? 5191), API = PORT + 1;
const ctx = await setup({ twice: false }); const { db, q } = ctx;
// a stand-in for Supabase Vault, so store links can be shown again (made-up data: not encrypted here)
await db.exec(`CREATE SCHEMA IF NOT EXISTS vault; CREATE TABLE vault.secrets (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text UNIQUE, description text, secret text); CREATE VIEW vault.decrypted_secrets AS SELECT *, secret AS decrypted_secret FROM vault.secrets;
  CREATE FUNCTION vault.create_secret(new_secret text, new_name text, new_description text) RETURNS uuid LANGUAGE sql AS 'INSERT INTO vault.secrets (secret, name, description) VALUES ($1,$2,$3) RETURNING id';`);
try { await seed(ctx, A); if (!process.argv.includes('--empty')) await history(ctx, A); await templates(ctx, A);
  // Templates somebody made by hand and wants to keep across restarts (not in git).
  if (!process.argv.includes('--clean') && existsSync(new URL('./local-templates.json', import.meta.url))) for (const t of JSON.parse(readFileSync(new URL('./local-templates.json', import.meta.url), 'utf8'))) await db.query('INSERT INTO content_templates SELECT * FROM jsonb_populate_record(NULL::content_templates, $1::jsonb) ON CONFLICT DO NOTHING', [JSON.stringify(t)]); } catch (e) { console.log('seed failed:', e.message, e.where ?? ''); process.exit(1); }
const forms = await startForms(ctx).catch((e) => { console.log('forms failed:', e.message, e.where ?? ''); process.exit(1); });
const fns = {}; for (const f of await q(`SELECT p.proname, p.proretset, p.proargnames AS names, p.proargmodes AS modes, (SELECT array_agg(format_type(t, NULL) ORDER BY o) FROM unnest(p.proargtypes) WITH ORDINALITY u(t, o)) AS types, t.typtype, format_type(p.prorettype, NULL) AS ret
  FROM pg_proc p JOIN pg_namespace s ON s.oid = p.pronamespace JOIN pg_type t ON t.oid = p.prorettype WHERE s.nspname = 'public'`)) (fns[f.proname] ??= []).push(f);
const cols = {}; for (const c of await q(`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'`)) (cols[c.table_name] ??= new Set()).add(c.column_name);
let chain = Promise.resolve();
const as = (fn, uid = UA) => (chain = chain.catch(() => {}).then(async () => { await db.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${uid}', false);`); try { return await fn(); } finally { await db.exec('RESET ROLE'); } }));   // also after a refused request, the next one runs with its own role
const id = (s) => `"${s.replace(/"/g, '')}"`; const arr = (v) => `{${v.map((x) => (x === null ? 'NULL' : JSON.stringify(typeof x === 'string' ? x : String(x)))).join(',')}}`;

async function rpc(name, body) {
  const keys = Object.keys(body); const f = (fns[name] ?? []).find((x) => { const inn = (x.names ?? []).filter((_, i) => !x.modes || 'ib'.includes(x.modes[i])); return keys.every((k) => inn.includes(k)); });
  if (!f) throw Object.assign(new Error(`Could not find the function public.${name} in the schema cache`), { code: 'PGRST202' });
  const args = keys.map((k, i) => `${k} => $${i + 1}::${f.types[f.names.indexOf(k)]}`);
  const vals = keys.map((k) => { const t = f.types[f.names.indexOf(k)]; const v = body[k]; return v === null ? null : t.endsWith('[]') ? arr(v) : /^jsonb?$/.test(t) ? JSON.stringify(v) : typeof v === 'object' ? JSON.stringify(v) : typeof v === 'boolean' ? v : String(v); });
  const sql = `SELECT ${f.proretset || f.typtype === 'c' ? 'to_jsonb(x)' : 'to_jsonb(x.x)'} AS r FROM (SELECT * FROM public.${name}(${args.join(', ')}) ${f.proretset || f.typtype === 'c' ? '' : 'AS x'}) x`;
  const rows = (await db.query(sql, vals)).rows.map((r) => r.r); return f.proretset ? rows : rows[0] ?? null;
}
function where(table, p) {
  const out = []; const vals = [];
  const one = (c, expr) => {
    const m = /^(not\.)?(eq|neq|gt|gte|lt|lte|is|in|ilike|like)\.([\s\S]*)$/.exec(expr); if (!m || !cols[table].has(c)) return null; const [, not, op, v] = m; const col = `t.${id(c)}`; let s;
    if (op === 'is') s = `${col} IS ${/^(null|true|false)$/.test(v) ? v : 'NULL'}`; else if (op === 'in') { vals.push(`{${v.slice(1, -1)}}`); s = `${col}::text = ANY ($${vals.length}::text[])`; }
    else { vals.push(v === 'true' ? true : v === 'false' ? false : op.endsWith('like') ? v.replace(/^"|"$/g, '').replace(/\*/g, '%') : v); s = `${col}${op.endsWith('like') ? '::text' : ''} ${{ eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=', ilike: 'ILIKE', like: 'LIKE' }[op]} $${vals.length}`; } return not ? `NOT (${s})` : s; };
  for (const [k, v] of p) { if (['select', 'order', 'limit', 'offset', 'on_conflict', 'columns'].includes(k)) continue; if (k === 'or') { const parts = v.slice(1, -1).split(/,(?=\w+\.)/).map((x) => one(x.slice(0, x.indexOf('.')), x.slice(x.indexOf('.') + 1))).filter(Boolean); if (parts.length) out.push(`(${parts.join(' OR ')})`); } else { const s = one(k, v); if (s) out.push(s); } }
  return { sql: out.length ? `WHERE ${out.join(' AND ')}` : '', vals };
}
async function table(name, req, url, body) {
  if (!cols[name]) throw Object.assign(new Error(`relation "${name}" does not exist`), { code: '42P01' }); const p = [...url.searchParams]; const w = where(name, p); const g = (k) => url.searchParams.get(k);
  if (req.method === 'GET' || req.method === 'HEAD') {
    const order = (g('order') ?? '').split(',').map((o) => o.split('.')).filter(([c]) => cols[name].has(c)).map(([c, d]) => `t.${id(c)} ${d === 'desc' ? 'DESC NULLS LAST' : 'ASC'}`).join(', '); const range = /^(\d+)-(\d+)/.exec(req.headers.range ?? '');
    const limit = Number(g('limit') ?? (range ? range[2] - range[1] + 1 : 1000)), offset = Number(g('offset') ?? range?.[1] ?? 0);
    const embeds = [...(g('select') ?? '').matchAll(/(\w+)(?:!\w+)?\(/g)].map((m) => m[1]).filter((e) => cols[e]); const sub = embeds.map((e) => { const s = e.replace(/s$/, ''); return cols[name].has(`${s}_id`) ? `, ${e === e ? `'${e}'` : ''}, (SELECT to_jsonb(e) FROM ${id(e)} e WHERE e.id = t.${id(`${s}_id`)})` : cols[e].has(`${name.replace(/s$/, '')}_id`) ? `, '${e}', (SELECT coalesce(jsonb_agg(to_jsonb(e)), '[]') FROM ${id(e)} e WHERE e.${id(`${name.replace(/s$/, '')}_id`)} = t.id)` : ''; }).join('').slice(2);
    const rows = req.method === 'HEAD' ? [] : (await db.query(`SELECT to_jsonb(t)${sub ? ` || jsonb_build_object(${sub})` : ''} AS r FROM public.${id(name)} t ${w.sql} ${order ? `ORDER BY ${order}` : ''} LIMIT ${limit} OFFSET ${offset}`, w.vals)).rows.map((r) => r.r);
    const total = /count=/.test(req.headers.prefer ?? '') ? Number((await db.query(`SELECT count(*) c FROM public.${id(name)} t ${w.sql}`, w.vals)).rows[0].c) : null; return { rows, total };
  }
  const cell = (v) => (Array.isArray(v) ? JSON.stringify(v) : v);
  if (req.method === 'POST') { const out = []; for (const b of Array.isArray(body) ? body : [body]) { const k = Object.keys(b); out.push((await db.query(`INSERT INTO public.${id(name)} AS t (${k.map(id).join(', ')}) VALUES (${k.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING to_jsonb(t) AS r`, k.map((c) => cell(b[c])))).rows[0].r); } return { rows: out }; }
  if (req.method === 'PATCH') { const k = Object.keys(body); const r = await db.query(`UPDATE public.${id(name)} t SET ${k.map((c, i) => `${id(c)} = $${w.vals.length + i + 1}`).join(', ')} ${w.sql} RETURNING to_jsonb(t) AS r`, [...w.vals, ...k.map((c) => cell(body[c]))]); return { rows: r.rows.map((x) => x.r) }; }
  if (req.method === 'DELETE') { if (!w.sql) throw new Error('DELETE requires a WHERE clause'); const r = await db.query(`DELETE FROM public.${id(name)} t ${w.sql} RETURNING to_jsonb(t) AS r`, w.vals); return { rows: r.rows.map((x) => x.r) }; }
  if (req.method === 'POST') {
    const list = Array.isArray(body) ? body : [body]; const k = [...new Set(list.flatMap(Object.keys))]; const vals = [];
    const tuples = list.map((o) => `(${k.map((c) => (c in o ? `$${vals.push(o[c])}` : 'DEFAULT')).join(', ')})`).join(', '); const conflict = g('on_conflict');
    const up = conflict ? ` ON CONFLICT (${conflict.split(',').map(id).join(', ')}) ${/merge/.test(req.headers.prefer ?? '') ? `DO UPDATE SET ${k.map((c) => `${id(c)} = EXCLUDED.${id(c)}`).join(', ')}` : 'DO NOTHING'}` : '';
    const back = /return=representation/.test(req.headers.prefer ?? ''); const r = await db.query(`INSERT INTO public.${id(name)} AS t (${k.map(id).join(', ')}) VALUES ${tuples}${up}${back ? ' RETURNING to_jsonb(t) AS r' : ''}`, vals); return { rows: r.rows.map((x) => x.r) };
  }
  throw new Error('not supported by the local copy');
}
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url'); const exp = () => Math.floor(Date.now() / 1000) + 86400;
const person = (uid, email, name) => ({ id: uid, aud: 'authenticated', role: 'authenticated', email, user_metadata: { name }, app_metadata: {}, created_at: new Date().toISOString() });
const people = { [UA]: person(UA, 'admin@test.example', 'Test Admin'), [UV]: person(UV, 'viewer@test.example', 'Test Viewer'), [UB]: person(UB, 'other@test.example', 'Other Admin') };
const uidOf = (req) => { try { const { sub } = JSON.parse(Buffer.from((req.headers.authorization ?? '').split('.')[1], 'base64url')); return people[sub] ? sub : UA; } catch { return UA; } };
const preferences = startPreferences(ctx, uidOf), stored = new Map();
createServer((req, res) => {
  const h = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*', 'content-type': 'application/json' };
  if (req.method === 'OPTIONS') { res.writeHead(200, h); return res.end(); }
  const parts = []; req.on('data', (c) => parts.push(c)); req.on('end', async () => {
    const bytes = Buffer.concat(parts), raw = bytes.toString();
    const url = new URL(req.url, 'http://x'); const send = (s, o, extra = {}) => { res.writeHead(s, { ...h, ...extra }); res.end(o === undefined ? '' : JSON.stringify(o)); };
    try {
      const uid = uidOf(req);
      if (url.pathname.startsWith('/auth/v1/token')) { const b = raw ? JSON.parse(raw) : {}; const who = b.refresh_token?.startsWith('local-') ? b.refresh_token.slice(6) : /^viewer@/.test(b.email) ? UV : /^other@/.test(b.email) ? UB : UA; return send(200, { access_token: `${b64({ alg: 'none' })}.${b64({ sub: who, role: 'authenticated', exp: exp() })}.x`, token_type: 'bearer', expires_in: 86400, expires_at: exp(), refresh_token: `local-${who}`, user: people[who] ?? people[UA] }); }
      if (url.pathname.startsWith('/auth/v1')) return send(200, url.pathname.endsWith('/user') ? people[uid] : {});
      if (url.pathname === '/functions/v1/store-redeem') {      // the same two calls as the edge function
        const b = JSON.parse(raw || '{}'); const run = (sql, v) => (chain = chain.then(() => q(sql, v), () => q(sql, v)));
        const [x] = b.action === 'open' ? await run('SELECT store_open($1) r', [b.key]) : await run('SELECT store_redeem($1,$2,$3,$4) r', [b.key, b.code, b.order, b.amount ?? null]);
        return x.r ? send(200, x.r) : send(401, { error: 'This link does not work' });
      }
      if (url.pathname === '/functions/v1/form-submit' || url.pathname.includes('/object/sign/form-files/')) {
        const run = () => answer(forms, req, url, bytes); const a = await (chain = chain.then(run, run));
        res.writeHead(a.status, { ...h, 'content-type': a.type, ...(a.name ? { 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(a.name)}` } : {}) }); return res.end(a.body);
      }
      const file = /^\/storage\/v1\/object\/(?:public\/|authenticated\/)?((?:assets|cdn-public)\/.+)$/.exec(url.pathname);   // files in memory, lost on restart
      if (file) {
        if (req.method === 'GET') { const x = stored.get(file[1]); if (!x) return send(404, { message: 'no such file' }); res.writeHead(200, { ...h, 'content-type': x.type }); return res.end(x.bytes); }
        const form = /^multipart/.test(req.headers['content-type'] ?? '') ? await new Response(bytes, { headers: { 'content-type': req.headers['content-type'] } }).formData() : null;
        const part = form && [...form.values()].find((v) => typeof v !== 'string');
        stored.set(file[1], { type: part?.type ?? req.headers['content-type'] ?? 'application/octet-stream', bytes: part ? Buffer.from(await part.arrayBuffer()) : bytes }); return send(200, { Key: file[1], path: file[1] });
      }
      const own = /^\/functions\/v1\/(preference-centre|link-check)$/.exec(url.pathname);
      if (own) { const run = () => preferences(own[1], req, url, bytes); const a = await (chain = chain.then(run, run)); res.writeHead(a.status, h); return res.end(a.body); }
      if (url.pathname === '/functions/v1/channel-send') { console.log('WOULD SEND', raw); return send(200, { ok: true, success: true, local_copy: true, sent: 1, status: 'delivered', message_id: 'local' }); }   // nothing is sent: the message is printed
      const m = /^\/rest\/v1\/(rpc\/)?(\w+)/.exec(url.pathname); if (!m) return send(404, { message: 'not part of the local copy' });
      const body = raw ? JSON.parse(raw) : {};
      if (m[1]) { const r = await as(() => rpc(m[2], body), uid); return send(200, r); }
      const { rows, total } = await as(() => table(m[2], req, url, body), uid); const single = /vnd\.pgrst\.object/.test(req.headers.accept ?? '');
      if (single && rows.length !== 1) return send(406, { code: 'PGRST116', message: 'no single row', details: `The result contains ${rows.length} rows` });
      send(200, single ? rows[0] : rows, { 'content-range': `0-${Math.max(rows.length - 1, 0)}/${total ?? '*'}` });
    } catch (e) { if (!/audit|touch_last|notification/.test(url.pathname)) console.log(`${req.method} ${url.pathname}: ${e.message}`); send(400, { message: e.message, code: e.code ?? 'P0001', details: null, hint: null }); }
  });
}).listen(API, '127.0.0.1', () => console.log(`local database API on http://127.0.0.1:${API}`));
const web = spawn(process.execPath, [join(dirname(createRequire(join(process.cwd(), 'apps/web/x.js')).resolve('vite/package.json')), 'bin/vite.js'), '--port', String(PORT), '--strictPort'], { cwd: 'apps/web', stdio: 'inherit', env: { ...process.env, VITE_SUPABASE_URL: `http://127.0.0.1:${API}`, VITE_SUPABASE_ANON_KEY: 'local' } });
web.on('exit', () => process.exit()); process.on('exit', () => web.kill());
