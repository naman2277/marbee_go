// A stand-in for Supabase on this computer, to try the Journeys screens against the REAL SQL (scripts 01-183 in PGlite, with
// row level security on) without touching any project. Speaks the small part of the REST API these screens use.
//   node supabase/tests/app/local-backend.mjs            (from the repo root; port 54399, only this computer)
//   apps/web/.env.local:  VITE_SUPABASE_URL=http://localhost:54399   VITE_SUPABASE_ANON_KEY=local
// Sign in with admin@local.test or viewer@local.test and any password. Everything is lost when it stops.
// POST /__sql {"sql": "..."} runs SQL as the owner (tests only); the engine runs every 10 seconds.
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { setup, push } from '../sql/_journey_harness.mjs';

const PORT = 54399;
const T = await setup();
const { db, q, one, A, UA, UV, cust } = T;
await db.exec(readFileSync('supabase/sql/182_campaign_edit_permission.sql', 'utf8'));
await db.exec(readFileSync('supabase/sql/184_journey_report.sql', 'utf8'));
await db.query("UPDATE auth.users SET email = CASE id WHEN $1 THEN 'admin@local.test' WHEN $2 THEN 'viewer@local.test' ELSE email END", [UA, UV]);
await db.query("INSERT INTO role_permissions (role_id, permission_id) SELECT 'aaaaaaaa-0000-0000-0000-0000000000a2', id FROM permissions WHERE slug IN ('journeys.read','customers.read') ON CONFLICT DO NOTHING").catch((e) => console.log('viewer role:', e.message));
await db.query("UPDATE tenants SET name = 'Local test shop' WHERE id = $1", [A]);

await db.exec('GRANT ALL ON journey_folders, journey_versions, journeys TO authenticated');

// ---- sample data
const names = ['Asha Rao', 'Vikram Shah', 'Meera Iyer', 'Rahul Jain', 'Sana Khan', 'Dev Patel', 'Priya Nair', 'Karan Mehta', 'Isha Gupta', 'Arjun Das', 'Neha Joshi', 'Rohan Sen'];
for (let i = 1; i <= 60; i += 1) { const [f, l] = names[i % names.length].split(' '); await T.person(i, { first_name: f, last_name: l, email: `${f.toLowerCase()}${i}@example.test`, city: ['Pune', 'Delhi', 'Mumbai'][i % 3], device: i % 5 !== 0 }); }
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => cust(a + i));
const all = await T.audience(range(1, 60)); const pune = await T.ruleAudience({ kind: 'group', operator: 'and', children: [{ kind: 'property', id: 'x', property: 'city', operator: 'equals', value: 'Pune' }] }); const vip = await T.audience(range(1, 5));
await db.query("UPDATE audiences SET name = CASE id WHEN $1 THEN 'All customers' WHEN $2 THEN 'People in Pune' ELSE 'VIP list' END WHERE id IN ($1,$2,$3)", [all, pune, vip]);
await db.query("INSERT INTO offer_decision_policies (tenant_id, environment, name, slug, status) VALUES ($1,'production','Homepage offers','homepage-offers','active')", [A]);
const c = T.canvas({
  in: ['entry', { kind: 'audience', audience_id: all, schedule: { repeat: 'once' }, reentry: 'never' }, 'All customers enter'], p: [...push('Welcome {{first_name|there}}'), 'Welcome message'],
  w: ['wait_event', { source: 'message', message_node_id: 'p', reaction: 'clicked', timeout_value: '2', timeout_unit: 'days' }, 'Clicked the message?'], ab: ['split_ab', { paths: [{ id: 'a', label: 'Short text', weight: 50 }, { id: 'b', label: 'Long text', weight: 50 }] }, 'Reminder test'],
  ra: [...push('We miss you'), 'Reminder A'], rb: [...push('Still thinking it over? Have another look'), 'Reminder B'], v: ['audience_add', { audience_id: vip }, 'Add to VIP list'], x: ['exit', {}, 'Exit'],
}, ['in>p', 'p>w', 'w.happened>v', 'w.timeout>ab', 'ab.a>ra', 'ab.b>rb', 'ra>x', 'rb>x', 'v>x'], { timezone: 'Asia/Kolkata' });
const pos = { in: [0, 200], p: [300, 200], w: [600, 200], v: [900, 60], ab: [900, 300], ra: [1200, 220], rb: [1200, 400], x: [1500, 200] };
c.nodes.forEach((n) => { n.position = { x: pos[n.id][0], y: pos[n.id][1] }; });
const j = await T.journey(c); await db.query("UPDATE journeys SET name = 'Welcome series', description = 'First week of a new customer' WHERE id = $1", [j]);
const pub = await T.publish(j); if (!pub.ok) throw new Error(JSON.stringify(pub));
await T.run(); const sent = await T.deliver(j); for (const m of sent.slice(0, 14)) await T.react(m, 'clicked'); for (const m of sent.slice(14, 22)) await T.react(m, 'opened'); await T.run();
await db.query("UPDATE journey_instances SET next_run_at = next_run_at - interval '3 days', step_entered_at = step_entered_at - interval '3 days' WHERE journey_id = $1 AND status = 'waiting' AND customer_id < $2", [j, cust(31)]); await T.run();
const d = await T.journey(T.canvas({ in: ['entry', { kind: 'event', event_type: 'signup' }], p: push('Hello') }, ['in>p'])); await db.query("UPDATE journeys SET name = 'Signup hello' WHERE id = $1", [d]);

// Live forms and chatbots to start a journey from, and one of each that is not live.
for (const [name, st] of [['Diwali offer sign-up', 'published'], ['Old contest', 'draft']]) await db.query("INSERT INTO forms (tenant_id, environment, name, slug, status, fields) VALUES ($1,'production',$2,$2,$3,$4)", [A, name, st, JSON.stringify([['email', 'Email', 'email'], ['first_name', 'First name', 'text'], ['favourite_colour', 'Favourite colour', 'select']].map(([n, label, field_type]) => ({ name: n, label, field_type })))]);
for (const [name, st] of [['Shop helper', 'published'], ['Test bot', 'draft']]) { const b = await one("INSERT INTO mb_chatbots (tenant_id, environment, name, slug, status) VALUES ($1,'production',$2,$2,$3) RETURNING id", [A, name, st]); for (const k of ['email', 'budget']) await db.query("INSERT INTO mb_chatbot_fields (chatbot_id, tenant_id, environment, field_key, display_label) VALUES ($1,$2,'production',$3,$3)", [b, A, k]); }
await db.exec('GRANT SELECT ON forms, mb_chatbots, mb_chatbot_fields TO authenticated');

// A campaign with a workflow (editors only, sql/182) and a pipeline without a campaign (every member).
await db.exec('GRANT ALL ON data_jobs, data_job_versions, data_job_runs TO authenticated');
const camp = await one("INSERT INTO journeys (tenant_id, environment, name, status, settings) VALUES ($1,'production','Diwali sale','draft','{\"journey_type\":\"campaign\"}') RETURNING id", [A]);
const flow = JSON.stringify({ nodes: [['a', 'source', 'Read customers'], ['b', 'filter', 'People in Pune']].map(([nid, stepType, label], i) => ({ id: nid, type: 'dataJobStep', position: { x: 100 + i * 300, y: 200 }, data: { label, stepType, config: {} } })), edges: [{ id: 'e1', source: 'a', target: 'b' }] });
for (const [name, cid] of [['Diwali sale workflow', camp], ['Nightly import', null]]) await db.query("INSERT INTO data_jobs (tenant_id, environment, name, job_type, workflow_json, schedule_cron, campaign_id) VALUES ($1,'production',$2,'journey_workflow',$3,'0 9 * * *',$4)", [A, name, flow, cid]);

// ---- REST
let chain = Promise.resolve(); const lock = (f) => { const r = chain.then(f, f); chain = r.catch(() => undefined); return r; };
const id = (s) => { if (!/^[a-z_][a-z0-9_]*$/i.test(s)) throw new Error(`bad name ${s}`); return `"${s}"`; };
const split = (s) => { const out = []; let depth = 0, cur = ''; for (const ch of s) { if (ch === '(') depth += 1; if (ch === ')') depth -= 1; if (ch === ',' && !depth) { out.push(cur); cur = ''; } else cur += ch; } if (cur) out.push(cur); return out; };
const OPS = { eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=', like: 'LIKE', ilike: 'ILIKE' };
const cond = (col, expr, args) => {
  if (expr.startsWith('not.')) return `NOT (${cond(col, expr.slice(4), args)})`;
  const k = expr.indexOf('.'), op = expr.slice(0, k), v = expr.slice(k + 1);
  if (op === 'is') return `${id(col)} IS ${{ null: 'NULL', true: 'TRUE', false: 'FALSE' }[v]}`;
  if (op === 'in') { args.push(v.slice(1, -1).split(',').map((x) => x.replace(/^"|"$/g, ''))); return `${id(col)}::text = ANY($${args.length}::text[])`; }
  if (!OPS[op]) throw new Error(`operator ${op}`);
  if (op.endsWith('like')) { args.push(v.replace(/\*/g, '%').replace(/^"|"$/g, '')); return `${id(col)} ${OPS[op]} $${args.length}`; }
  args.push(v === 'true' ? true : v === 'false' ? false : v); return `${id(col)} ${OPS[op]} $${args.length}`;
};
const where = (p, args) => { const w = []; for (const [k, v] of p) { if (['select', 'order', 'limit', 'offset', 'columns', 'on_conflict'].includes(k)) continue; if (k === 'or') w.push(`(${split(v.slice(1, -1)).map((x) => { const i = x.indexOf('.'); return cond(x.slice(0, i), x.slice(i + 1), args); }).join(' OR ')})`); else if (!k.includes('.')) w.push(cond(k, v, args)); } return w.length ? ` WHERE ${w.join(' AND ')}` : ''; };
const jwt = (u) => ['{"alg":"none"}', JSON.stringify({ sub: u.id, email: u.email, role: 'authenticated', aud: 'authenticated', exp: Math.floor(Date.now() / 1000) + 864000 })].map((x) => Buffer.from(x).toString('base64url')).join('.') + '.local';
const user = (u) => ({ id: u.id, aud: 'authenticated', role: 'authenticated', email: u.email, app_metadata: {}, user_metadata: { name: u.email.split('@')[0] }, created_at: '2026-01-01T00:00:00Z' });

async function rest(req, url, body, uid) {
  const parts = url.pathname.split('/').slice(3); const head = {}; let rows, single = (req.headers.accept ?? '').includes('pgrst.object');
  const run = (sql, args) => T.as(uid, sql, args);
  if (parts[0] === 'rpc') {
    const f = (await q("SELECT p.proretset AS many, t.typtype AS kind, (SELECT jsonb_object_agg(n, format_type(ty, NULL)) FROM unnest(p.proargnames, coalesce(p.proallargtypes, p.proargtypes::oid[])) u(n, ty)) AS args FROM pg_proc p JOIN pg_type t ON t.oid = p.prorettype WHERE p.pronamespace = 'public'::regnamespace AND p.proname = $1", [parts[1]]))[0];
    if (!f) return [404, { code: 'PGRST202', message: `Could not find the function public.${parts[1]}` }];
    const keys = Object.keys(body ?? {}); const vals = keys.map((k) => (body[k] !== null && typeof body[k] === 'object' && !/\[\]$/.test(f.args[k] ?? '') ? JSON.stringify(body[k]) : body[k]));
    for (const k of keys) if (!f.args?.[k]) return [404, { code: 'PGRST202', message: `${parts[1]} has no parameter ${k}` }];
    rows = await run(`SELECT * FROM ${id(parts[1])}(${keys.map((k, i) => `${id(k)} := $${i + 1}::${f.args[k]}`).join(', ')})`, vals);
    return [200, f.many || f.kind === 'c' ? (f.many ? rows : rows[0]) : Object.values(rows[0] ?? {})[0] ?? null];
  }
  const t = id(parts[0]), args = [], cols = split(url.searchParams.get('select') ?? '*'), plain = cols.filter((x) => !x.includes('(')).map((x) => { const y = x.split(':').pop().trim(); return y === '*' ? '*' : id(y); });
  const embeds = cols.filter((x) => x.includes('(')).map((x) => x.split('(')[0].split('!')[0].split(':').pop());
  if (req.method === 'GET' || req.method === 'HEAD') {
    const w = where(url.searchParams, args);
    const order = (url.searchParams.get('order') ?? '').split(',').filter(Boolean).map((o) => { const [k, ...m] = o.split('.'); return `${id(k)}${m.includes('desc') ? ' DESC' : ''}${m.includes('nullslast') ? ' NULLS LAST' : ''}`; });
    if ((req.headers.prefer ?? '').includes('count=')) { const n = (await run(`SELECT count(*)::int AS n FROM ${t}${w}`, args))[0].n; head['Content-Range'] = `0-${Math.max(n - 1, 0)}/${n}`; }
    rows = req.method === 'HEAD' ? [] : await run(`SELECT ${embeds.length ? '*' : plain.join(',') || '*'} FROM ${t}${w}${order.length ? ` ORDER BY ${order.join(',')}` : ''}${url.searchParams.get('limit') ? ` LIMIT ${Number(url.searchParams.get('limit'))}` : ''}${url.searchParams.get('offset') ? ` OFFSET ${Number(url.searchParams.get('offset'))}` : ''}`, args);
    for (const e of embeds) { const fk = `${e.replace(/s$/, '')}_id`; for (const r of rows) if (r[fk]) r[e] = (await run(`SELECT * FROM ${id(e)} WHERE id = $1`, [r[fk]]))[0] ?? null; }
  } else {
    const val = (v) => (v !== null && typeof v === 'object' ? JSON.stringify(v) : v);
    if (req.method === 'POST') { const list = Array.isArray(body) ? body : [body]; rows = []; for (const b of list) { const k = Object.keys(b); rows.push(...await run(`INSERT INTO ${t} (${k.map(id).join(',')}) VALUES (${k.map((_, i) => `$${i + 1}`).join(',')})${(req.headers.prefer ?? '').includes('resolution=') ? ' ON CONFLICT DO NOTHING' : ''} RETURNING *`, k.map((x) => val(b[x])))); } }
    if (req.method === 'PATCH') { const k = Object.keys(body); args.push(...k.map((x) => val(body[x]))); rows = await run(`UPDATE ${t} SET ${k.map((x, i) => `${id(x)} = $${i + 1}`).join(',')}${where(url.searchParams, args)} RETURNING *`, args); }
    if (req.method === 'DELETE') rows = await run(`DELETE FROM ${t}${where(url.searchParams, args)} RETURNING *`, args);
    if (!(req.headers.prefer ?? '').includes('return=representation')) return [204, null, head];
  }
  if (single) return rows.length === 1 ? [200, rows[0], head] : [406, { code: 'PGRST116', details: `The result contains ${rows.length} rows`, message: 'JSON object requested, multiple (or no) rows returned' }, head];
  return [200, rows, head];
}

http.createServer((req, res) => {
  let raw = ''; req.on('data', (x) => { raw += x; }); req.on('end', async () => {
    const url = new URL(req.url, 'http://localhost'); const send = (s, b, h = {}) => { res.writeHead(s, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': req.headers.origin ?? '*', 'Access-Control-Allow-Headers': req.headers['access-control-request-headers'] ?? '*', 'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,HEAD,OPTIONS', 'Access-Control-Expose-Headers': 'Content-Range', ...h }); res.end(b === null || s === 204 || req.method === 'HEAD' ? undefined : JSON.stringify(b)); };
    if (req.method === 'OPTIONS') return send(204, null);
    let uid = null; try { uid = JSON.parse(Buffer.from((req.headers.authorization ?? '').split('.')[1], 'base64url')).sub; } catch { /* not signed in */ }
    try {
      const body = raw ? JSON.parse(raw) : null;
      await lock(async () => {
        if (url.pathname === '/__sql') return req.headers.origin ? send(403, { message: 'not from a page' }) : send(200, await q(body.sql));
        if (url.pathname === '/auth/v1/token') { const u = (await q('SELECT id, email FROM auth.users WHERE email = $1 OR id::text = $2', [body.email ?? '', String(body.refresh_token ?? '')]))[0]; return u ? send(200, { access_token: jwt(u), token_type: 'bearer', expires_in: 864000, expires_at: Math.floor(Date.now() / 1000) + 864000, refresh_token: u.id, user: user(u) }) : send(400, { error: 'invalid_grant', error_description: 'Unknown test user' }); }
        if (url.pathname === '/auth/v1/user') return send(200, user((await q('SELECT id, email FROM auth.users WHERE id = $1', [uid]))[0]));
        if (url.pathname.startsWith('/auth/')) return send(204, null);
        if (url.pathname.startsWith('/rest/v1/')) return send(...await rest(req, url, body, uid));
        return send(404, { message: 'not in the local stand-in' });
      });
    } catch (e) { console.log(req.method, req.url.slice(0, 160), '->', e.message); send(e.code === '42501' ? 403 : 400, { code: e.code ?? 'XX000', message: e.message, details: null, hint: null }); }
  });
}).listen(PORT, '127.0.0.1', () => console.log(`ready on http://localhost:${PORT}  journey ${j}`));
setInterval(() => void lock(() => T.run()).catch((e) => console.log('engine:', e.message)), 10_000);
