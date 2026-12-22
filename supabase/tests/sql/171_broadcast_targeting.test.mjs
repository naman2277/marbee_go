// Build the numbered chain on PGlite through 170, then 171 (twice). Proves the Broadcast waterfall: the steps
// add up, opted-out / do-not-contact / uncontactable customers are always removed, exclusions by channel and
// time window (repeat clicks included), customer-linked audiences only, hostile input refused, tenant isolation.
// Run: node supabase/tests/sql/171_broadcast_targeting.test.mjs
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';

let failures = 0;
const ok = (c, l, got) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${l}${c || got === undefined ? '' : `  got ${JSON.stringify(got)}`}`); if (!c) failures += 1; };
const fails = async (p) => { try { await p; return false; } catch { return true; } };

const src = readFileSync('supabase/tests/sql/dryrun_chain.mjs', 'utf8');
const stub = src.slice(src.indexOf('await db.exec(`') + 15, src.indexOf('`);', src.indexOf('await db.exec(`')));
const db = new PGlite();
await db.exec(stub);
const strip = (s) => s.replace(/CREATE\s+EXTENSION[^;]*;/gi, ';').replace(/^\s*ALTER\s+DEFAULT\s+PRIVILEGES[^;]*;/gim, ';');
const num = (f) => Number(f.split('_')[0]);
const files = readdirSync('supabase/sql').filter((f) => /^\d+_.*\.sql$/.test(f) && !/^0[03]_/.test(f) && !/rollback/.test(f))
  .sort((a, b) => num(a) - num(b) || a.localeCompare(b));
for (const f of files.filter((f) => num(f) < 171)) {
  try { await db.exec(strip(readFileSync(`supabase/sql/${f}`, 'utf8'))); }
  catch (e) { console.log(`(skipped ${f} on PGlite: ${e.message.split('\n')[0]})`); await db.exec('ROLLBACK').catch(() => {}); }
}
const sql = readFileSync('supabase/sql/171_broadcast_targeting.sql', 'utf8');
await db.exec(sql);
await db.exec(sql);
ok(true, '171 runs (twice)');

const A = 'aaaaaaaa-0000-0000-0000-00000000000a', B = 'bbbbbbbb-0000-0000-0000-00000000000b';
const UA = 'a1a1a1a1-0000-0000-0000-0000000000a1', UB = 'b1b1b1b1-0000-0000-0000-0000000000b1', UX = 'c1c1c1c1-0000-0000-0000-0000000000c1';
const C = (n) => `cccccccc-0000-0000-0000-${String(n).padStart(12, '0')}`;
const AU = (n) => `eeeeeeee-0000-0000-0000-${String(n).padStart(12, '0')}`;
await db.exec(`
  INSERT INTO tenants (id, name, slug, status) VALUES ('${A}','A','tenant-a','active'), ('${B}','B','tenant-b','active');
  INSERT INTO auth.users (id, email) VALUES ('${UA}','a@test'), ('${UB}','b@test'), ('${UX}','x@test');
  INSERT INTO roles (id, tenant_id, name, slug) VALUES ('${A.slice(0, 35)}1','${A}','Admin','tenant_admin'),
    ('${B.slice(0, 35)}1','${B}','Admin','tenant_admin'), ('${A.slice(0, 35)}2','${A}','Nobody','nobody');
  INSERT INTO tenant_users (tenant_id, user_id, role_id, status) VALUES ('${A}','${UA}','${A.slice(0, 35)}1','active'),
    ('${B}','${UB}','${B.slice(0, 35)}1','active'), ('${A}','${UX}','${A.slice(0, 35)}2','active');
  INSERT INTO customers (id, tenant_id, email, mobile, first_name, city, consent_email, consent_sms, consent_whatsapp, status, deleted_at) VALUES
    ('${C(1)}','${A}','c1@t.in','9800000001','One','Mumbai', true, true, true,'active', NULL),
    ('${C(2)}','${A}','c2@t.in','9800000002','Two','Mumbai', true, true, true,'active', NULL),
    ('${C(3)}','${A}','c3@t.in','9800000003','Three','Pune', true, true, true,'active', NULL),
    ('${C(4)}','${A}','c4@t.in', NULL,'NoMobile','Pune', true, true, true,'active', NULL),
    ('${C(5)}','${A}','c5@t.in','9800000005','NotOpted','Pune', true, false, false,'active', NULL),
    ('${C(6)}','${A}','c6@t.in','9800000006','WaExcluded','Pune', true, true, true,'active', NULL),
    ('${C(7)}','${A}','c7@t.in','9800000007','Blocked','Pune', true, true, true,'active', NULL),
    ('${C(8)}','${A}','c8@t.in','9800000008','Deleted','Pune', true, true, true,'active', now()),
    ('${C(9)}','${A}','c9@t.in','9800000009','Merged','Pune', true, true, true,'merged', NULL),
    ('${C(20)}','${B}','b1@t.in','9800000020','Other','Mumbai', true, true, true,'active', NULL);
  INSERT INTO exclusions (tenant_id, customer_id, channel, reason, end_date) VALUES
    ('${A}','${C(6)}','whatsapp','stop', NULL), ('${A}','${C(7)}', NULL,'do not contact', NULL),
    ('${A}','${C(1)}','whatsapp','old', current_date - 1);
  INSERT INTO engagement_log (tenant_id, customer_id, channel, message_id, event, timestamp) VALUES
    ('${A}','${C(1)}','web_push','m1','delivered', now() - interval '3 hours'),
    ('${A}','${C(1)}','web_push','m1','clicked',   now() - interval '40 days'),
    ('${A}','${C(2)}','email','m2','sent',         now() - interval '10 days'),
    ('${A}','${C(2)}','email','m2','clicked',      now() - interval '9 days'),
    ('${A}','${C(3)}','sms','m3','failed',         now() - interval '1 hour'),
    ('${A}','${C(3)}','sms','m4','unsubscribed',   now() - interval '1 day');
  INSERT INTO engagement_hits (tenant_id, environment, customer_id, channel, message_id, event, occurred_at) VALUES
    ('${A}','production','${C(1)}','web_push','m1','clicked', now() - interval '1 day');
  INSERT INTO audiences (id, tenant_id, environment, name, slug, schema_slug, filter_json, ir_json, creation_mode, member_count) VALUES
    ('${AU(1)}','${A}','production','Mumbai','mumbai','customer','{"type":"group","logic":"and","children":[]}','{"schemaSlug":"customer","root":{"kind":"group","operator":"and","children":[{"kind":"property","property":"city","operator":"equals","value":"mumbai"}]}}','diy',2),
    ('${AU(2)}','${A}','production','Orders','orders','orders','{"type":"group","logic":"and","children":[]}',NULL,'diy',9),
    ('${AU(3)}','${A}','production','Matched list','l-m','customer','{"type":"group","logic":"and","children":[]}',NULL,'list',1),
    ('${AU(4)}','${A}','production','Raw list','l-r','customer','{"type":"group","logic":"and","children":[]}',NULL,'list',5),
    ('${AU(5)}','${B}','production','B audience','b-a','customer','{"type":"group","logic":"and","children":[]}',NULL,'diy',1);
  INSERT INTO audience_lists (audience_id, tenant_id, environment, id_kind, match) VALUES
    ('${AU(3)}','${A}','production','email', true), ('${AU(4)}','${A}','production','email', false);
  INSERT INTO audience_list_members (audience_id, tenant_id, environment, identifier, customer_id) VALUES
    ('${AU(3)}','${A}','production','c3@t.in','${C(3)}'), ('${AU(3)}','${A}','production','ghost@t.in',NULL),
    ('${AU(4)}','${A}','production','c1@t.in','${C(1)}');
`);
const as = async (uid, q, params) => {
  await db.exec(`SET ROLE ${uid ? 'authenticated' : 'anon'}; SELECT set_config('request.jwt.claim.sub', '${uid ?? ''}', false);`);
  try { return await db.query(q, params); } finally { await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', false);`); }
};
const count = async (t, { ch = 'whatsapp', uid = UA, tenant = A } = {}) =>
  (await as(uid, 'SELECT broadcast_targeting_count($1,$2,$3,$4) AS r', [tenant, 'production', ch, t])).rows[0].r;
const adds = (r) => r.blocked + r.no_contact + r.opted_out + r.excluded.reduce((a, b) => a + b, 0) + r.targetable === r.total;
const last = (value, unit) => ({ kind: 'last', value, unit });
const ex = (kind, channels, window) => ({ kind: 'all', exclusions: [{ kind, channels, window }] });

let r = await count({ kind: 'all' });
ok(r.ok && r.exact && r.total === 7 && r.blocked === 1 && r.no_contact === 1 && r.opted_out === 2 && r.targetable === 3 && adds(r), 'WhatsApp waterfall: 7 → 1 blocked, 1 no mobile, 2 opted out → 3', r);
r = await count({ kind: 'all' }, { ch: 'email' });
ok(r.no_contact === 0 && r.opted_out === 0 && r.targetable === 6 && adds(r), 'Email waterfall uses email address and email consent', r);
r = await count({ kind: 'all' }, { ch: 'rcs' });
const s = await count({ kind: 'all' }, { ch: 'sms' });
ok(r.targetable === 4 && s.targetable === 4, 'RCS follows SMS consent', [r, s]);
await db.exec(`INSERT INTO exclusions (tenant_id, customer_id, channel, reason) VALUES ('${A}','${C(2)}','rcs','stop')`);
ok((await count({ kind: 'all' }, { ch: 'rcs' })).targetable === 3 && (await count({ kind: 'all' }, { ch: 'sms' })).targetable === 4, 'an RCS exclusion stops RCS only');
for (const ch of ['email', 'sms', 'whatsapp']) {
  const reach = (await as(UA, `SELECT audience_preview($1,'production',$2,0,true) AS r`, [A, { schemaSlug: 'customer', root: { kind: 'group', operator: 'and', children: [] } }])).rows[0].r.reachable[ch];
  ok((await count({ kind: 'all' }, { ch })).targetable === reach, `${ch}: same reachable number as the Audience page`, reach);
}

r = await count({ kind: 'audience', audienceId: AU(1) });
ok(r.total === 2 && r.targetable === 2, 'a saved audience', r);
r = await count({ kind: 'audience', audienceId: AU(3) });
ok(r.total === 1 && r.targetable === 1, 'a matched list counts its customers only', r);
ok(!(await count({ kind: 'audience', audienceId: AU(4) })).ok, 'a list not matched to customers is refused');
ok(!(await count({ kind: 'audience', audienceId: AU(2) })).ok, 'an audience on another schema is refused');
ok(!(await count({ kind: 'audience', audienceId: AU(5) })).ok, "another workspace's audience is refused");
const rule = (o) => ({ kind: 'custom', conditions: { kind: 'group', operator: 'and', children: [{ kind: 'property', ...o }] } });
r = await count(rule({ property: 'city', operator: 'equals', value: 'Pune' }));
ok(r.total === 5 && r.targetable === 1 && adds(r), 'a custom condition', r);
// Every operator the condition form offers, with values as the form sends them (text), on every field of the catalog.
const lib = readFileSync('apps/web/src/lib/broadcast-targeting.ts', 'utf8').replace(/\r\n/g, '\n');
const block = lib.slice(lib.indexOf('const SET: Operator[]'), lib.indexOf('export const operatorInput')).replace(/: Operator\[\]|: Record<FieldType, Operator\[\]>/g, '').replace('export const', 'const');
const OPERATORS = new Function(`${block}; return OPERATORS;`)();
const catalog = (await as(UA, `SELECT * FROM audience_field_catalog($1,'production')`, [A])).rows;
const refused = []; let tried = 0;
for (const f of catalog) for (const o of OPERATORS[f.dtype] ?? []) {
  const v = f.dtype === 'number' ? ['5', '10'] : f.dtype === 'text' ? ['a', 'b'] : ['2026-01-01', '2026-02-01'];
  const res = await count(rule({ property: f.key, operator: o.key, value: o.input === 'period' ? '30' : o.input === 'none' ? '' : v[0], ...(o.input === 'two' ? { value2: v[1] } : {}), ...(o.input === 'period' ? { unit: 'day' } : {}) })).catch((e) => ({ ok: false, error: e.message }));
  tried += 1;
  if (!res.ok) refused.push([f.key, f.dtype, o.key, res.error]);
}
ok(tried > 100 && refused.length === 0, `every field and operator in the condition form is accepted (${tried} combinations)`, refused.slice(0, 8));
const inDays = await count(rule({ property: 'created_at', operator: 'in_last', value: '1', unit: 'year' }));
ok(inDays.ok && inDays.total === 7, 'the form\'s "in the last 1 years" works', inDays);
ok(!(await count({ kind: 'custom', conditions: { kind: 'group', operator: 'and', children: [] } })).ok, 'custom without conditions is refused');

// Nested AND / OR groups, as the condition builder sends them.
const P = (property, operator, value) => ({ kind: 'property', id: 'x', property, operator, value });
const G = (operator, ...children) => ({ kind: 'group', id: 'g', operator, children });
const total = async (root) => (await count({ kind: 'custom', conditions: root })).total;
const mumbai = P('city', 'equals', 'Mumbai'), one = P('first_name', 'equals', 'One'), three = P('first_name', 'equals', 'Three'), pune = P('city', 'equals', 'Pune');
ok(await total(G('and', pune, G('or', one, three))) === 1 && await total(G('or', G('and', pune, one), three)) === 1 && await total(G('or', mumbai, G('and', pune, three))) === 3, 'nested groups: brackets are respected');
ok(await total(G('and', G('or', mumbai, pune), G('or', one, G('and', pune, G('or', three, G('and', one, pune)))))) === 2, 'groups nested five levels deep');
ok(!(await count({ kind: 'custom', conditions: G('and', G('or', G('and', G('or', G('and', G('or', one)))))) })).ok, 'deeper than the engine allows is refused');

ok((r = await count(ex('received', [], last(24, 'hour')))).excluded[0] === 1 && r.targetable === 2 && adds(r), 'received on any channel in the last 24 hours (failed sends do not count)', r);
ok((r = await count(ex('received', [], last(2, 'week')))).excluded[0] === 2, 'in the last 2 weeks', r);
ok((r = await count(ex('received', ['email'], last(1, 'month')))).excluded[0] === 1, 'received on one channel', r);
ok((r = await count(ex('received', ['sms'], last(1, 'year')))).excluded[0] === 0, 'nothing on another channel', r);
const day = (n) => new Date(Date.now() - n * 864e5).toISOString();
ok((r = await count(ex('received', [], { kind: 'between', start: day(12), end: day(8) }))).excluded[0] === 1, 'between two dates', r);
ok((r = await count(ex('clicked', [], last(3, 'day')))).excluded[0] === 1, 'a repeat click counts as clicked', r);
ok((r = await count(ex('clicked', ['email', 'web_push'], { kind: 'all_time' }))).excluded[0] === 2, 'clicked on chosen channels, ever', r);
ok((r = await count(ex('opted_out', []))).excluded[0] === 2, 'opted out of any other channel (SMS unsubscribe, RCS exclusion)', r);
ok((r = await count(ex('opted_out', ['sms']))).excluded[0] === 1, 'opted out of one other channel', r);
r = await count({ kind: 'all', exclusions: [{ kind: 'received', channels: [], window: last(1, 'month') }, { kind: 'clicked', channels: [], window: last(1, 'year') }] });
ok(r.excluded[0] === 2 && r.excluded[1] === 0 && r.targetable === 1 && adds(r), 'a customer is counted once, at the first step that removes them', r);

const evil = "x' OR TRUE; DROP TABLE customers; --";
ok(!(await count(ex('received', [evil], last(1, 'day')))).ok && !(await count(ex('received', [], { kind: 'last', value: 1, unit: evil }))).ok
  && !(await count(ex(evil, []))).ok && !(await count({ kind: evil })).ok && !(await count({ kind: 'all' }, { ch: evil })).ok
  && !(await count(rule({ property: evil, operator: 'equals', value: 1 }))).ok && !(await count(ex('received', 'email'))).ok, 'hostile input is refused');
r = await count(rule({ property: 'city', operator: 'equals', value: evil }));
ok(r.ok && r.total === 0, 'a hostile value is only a value', r);
ok(!(await count({ kind: 'all', exclusions: Array(11).fill({ kind: 'clicked' }) })).ok, 'at most 10 exclusions');

ok(await fails(count({ kind: 'all' }, { uid: UB })) && await fails(count({ kind: 'all' }, { uid: UX })) && await fails(count({ kind: 'all' }, { uid: null })), 'another workspace, a member without customers.read and signed-out visitors are refused');
ok((await count({ kind: 'all' }, { uid: UB, tenant: B })).total === 1, 'the other workspace sees its own customers only');
const opts = (await as(UA, `SELECT broadcast_audience_options($1,'production') AS r`, [A])).rows[0].r;
ok(opts.audiences.map((a) => a.name).join() === 'Matched list,Mumbai' && opts.hidden === 2, 'only customer-linked audiences are offered', opts);
ok(await fails(as(UB, `SELECT broadcast_audience_options($1,'production')`, [A])), 'options are refused across workspaces');
ok(await fails(as(UA, `SELECT broadcast__exclusion('{"kind":"clicked"}'::jsonb,'x')`)), 'helpers are internal');

console.log(failures ? `\n${failures} FAILED` : '\nAll passed');
process.exit(failures ? 1 : 0);
