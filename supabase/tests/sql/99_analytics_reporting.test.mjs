// Build 01..98 on PGlite, then 99 (twice). Proves: Home/Insights counts come from
// the server in the workspace's time zone (default Asia/Kolkata, per-workspace
// override, invalid zone falls back), "engaged" counts a message once, the window
// and environment are respected, campaign reports aggregate on the server, and
// both read functions refuse other workspaces and signed-out callers.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';

let failures = 0;
const ok = (c, l) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${l}`); if (!c) failures += 1; };
const throwsWith = async (p, re) => { try { await p; return false; } catch (e) { return re.test(e.message); } };

const src = readFileSync('supabase/tests/sql/dryrun_chain.mjs', 'utf8');
const stub = src.slice(src.indexOf('await db.exec(`') + 15, src.indexOf('`);', src.indexOf('await db.exec(`')));
const db = new PGlite();
await db.exec(stub);
const strip = (s) => s.replace(/CREATE\s+EXTENSION[^;]*;/gi, ';').replace(/^\s*ALTER\s+DEFAULT\s+PRIVILEGES[^;]*;/gim, ';');
const files = readdirSync('supabase/sql').filter((f) => /^\d+_.*\.sql$/.test(f) && !/^0[03]_/.test(f)).sort();
for (const f of files.filter((f) => f < '99_')) await db.exec(strip(readFileSync(`supabase/sql/${f}`, 'utf8')));

const A = 'aaaaaaaa-0000-0000-0000-00000000000a', B = 'bbbbbbbb-0000-0000-0000-00000000000b', X = 'cccccccc-0000-0000-0000-00000000000c';
const UA = 'a1a1a1a1-0000-0000-0000-0000000000a1', UB = 'b1b1b1b1-0000-0000-0000-0000000000b1', UX = 'c1c1c1c1-0000-0000-0000-0000000000c1';
const J1 = 'e1e1e1e1-0000-0000-0000-0000000000e1', J2 = 'e2e2e2e2-0000-0000-0000-0000000000e2', JB = 'ebebebeb-0000-0000-0000-0000000000eb';
const CAMP = 'f1f1f1f1-0000-0000-0000-0000000000f1';

await db.exec(`
  INSERT INTO tenants (id, name, slug, status, settings) VALUES
    ('${A}','A','tenant-a','active','{}'),
    ('${B}','B','tenant-b','active','{"timezone":"UTC"}'),
    ('${X}','X','tenant-x','active','{"timezone":"Mars/Olympus_Mons"}');
  INSERT INTO auth.users (id, email) VALUES ('${UA}','a@test'), ('${UB}','b@test'), ('${UX}','x@test');
  INSERT INTO roles (id, tenant_id, name, slug) VALUES
    ('aaaaaaaa-0000-0000-0000-0000000000a1','${A}','Admin','tenant_admin'),
    ('bbbbbbbb-0000-0000-0000-0000000000b1','${B}','Admin','tenant_admin'),
    ('cccccccc-0000-0000-0000-0000000000c1','${X}','Admin','tenant_admin');
  INSERT INTO tenant_users (tenant_id, user_id, role_id, status) VALUES
    ('${A}','${UA}','aaaaaaaa-0000-0000-0000-0000000000a1','active'),
    ('${B}','${UB}','bbbbbbbb-0000-0000-0000-0000000000b1','active'),
    ('${X}','${UX}','cccccccc-0000-0000-0000-0000000000c1','active');
`);

const as = async (uid, sql, params) => {
  await db.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${uid}', false);`);
  try { return await db.query(sql, params); } finally { await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', false);`); }
};
const asAnon = async (sql) => {
  await db.exec('SET ROLE anon');
  try { return await db.query(sql); } finally { await db.exec('RESET ROLE'); }
};
const daily = async (uid, tenant, env = 'production', days = 1) =>
  (await as(uid, `SELECT analytics_engagement_daily($1, $2, $3) AS d`, [tenant, env, days])).rows[0].d;

const s99 = strip(readFileSync('supabase/sql/99_analytics_reporting.sql', 'utf8'));
await db.exec(s99);
await db.exec(s99);
ok(true, '99 runs (twice)');

// "Today" in IST starts at 18:30 UTC the day before. Put events either side of that edge.
const { rows: [t] } = await db.query(`SELECT
  ((now() AT TIME ZONE 'Asia/Kolkata')::date)::text AS ist_today,
  ((now() AT TIME ZONE 'Asia/Kolkata')::date::timestamp AT TIME ZONE 'Asia/Kolkata') AS ist_midnight`);
await db.query(`INSERT INTO engagement_log (tenant_id, environment, channel, message_id, event, "timestamp", journey_id, campaign_id, metadata) VALUES
  ($1,'production','web_push','m1','delivered', $2::timestamptz + interval '1 minute', $3, NULL, '{}'),
  ($1,'production','web_push','m1','opened',    $2::timestamptz + interval '2 minutes', $3, NULL, '{}'),
  ($1,'production','web_push','m1','clicked',   $2::timestamptz + interval '3 minutes', $3, NULL, '{}'),
  ($1,'production','web_push','m2','failed',    $2::timestamptz + interval '1 minute', $3, NULL, '{}'),
  ($1,'production','web_push','m0','delivered', $2::timestamptz - interval '1 minute', $3, NULL, '{}'),
  ($1,'production','email',   'm4','sent',      $2::timestamptz - interval '2 days', $4, $5, '{}'),
  ($1,'production','email',   'm4','converted', $2::timestamptz - interval '2 days', $4, $5, '{"revenue":"1499.50"}'),
  ($1,'production','email',   'm5','converted', $2::timestamptz - interval '2 days', $4, $5, '{"revenue":"lots"}'),
  ($1,'staging',   'email',   'm6','sent',      $2::timestamptz + interval '1 minute', $4, $5, '{}'),
  ($6,'production','web_push','b1','delivered', $2::timestamptz - interval '1 minute', $7, NULL, '{}'),
  ($8,'production','web_push','x1','delivered', $2::timestamptz + interval '1 minute', NULL, NULL, '{}')`,
  [A, t.ist_midnight, J1, J2, CAMP, B, JB, X]);

// ---- 1. Time-zone days + definitions ---------------------------------------------
let d = await daily(UA, A);
ok(d.timezone === 'Asia/Kolkata' && d.today === t.ist_today, 'default workspace zone is Asia/Kolkata and "today" is its calendar day');
const today = d.rows.filter((r) => r.day === d.today);
const push = today.find((r) => r.channel === 'web_push');
ok(push?.delivered === 1 && push?.failed === 1, 'events after IST midnight count today (one before midnight does not)');
ok(push?.opened === 1 && push?.clicked === 1 && push?.engaged === 1, 'opened + clicked on one message = 1 engaged');
ok(d.rows.some((r) => r.day < d.today && r.delivered === 1), 'the event one minute before IST midnight counts on yesterday');
ok(!d.rows.some((r) => r.channel === 'email'), 'p_days=1 window = today + yesterday only (2-day-old email excluded)');
d = await daily(UA, A, 'production', 3);
ok(d.rows.some((r) => r.channel === 'email' && r.sent === 1 && r.converted === 2), 'wider window includes it');
ok((await daily(UA, A, 'staging')).rows.every((r) => r.channel === 'email') && (await daily(UA, A, 'staging')).rows.length === 1, 'environment is respected');
d = await daily(UB, B);
ok(d.timezone === 'UTC', 'workspace setting timezone=UTC is used');
d = await daily(UX, X);
ok(d.timezone === 'Asia/Kolkata' && d.rows.length === 1, 'an invalid zone falls back to Asia/Kolkata without an error');
d = await daily(UA, A, 'production', 100000);
ok(d.from === (await db.query(`SELECT ((now() AT TIME ZONE 'Asia/Kolkata')::date - 731)::text AS f`)).rows[0].f, 'window is capped at 366 days');

// A message opened yesterday and clicked today is ONE engaged message for the 2-day period.
await db.query(`INSERT INTO engagement_log (tenant_id, environment, channel, message_id, event, "timestamp") VALUES
  ($1,'production','email','x9','opened',  $2::timestamptz - interval '2 hours'),
  ($1,'production','email','x9','clicked', $2::timestamptz + interval '2 hours')`, [A, t.ist_midnight]);
d = await daily(UA, A, 'production', 2);
const dailySum = d.rows.filter((r) => r.channel === 'email' && r.day >= d.today.slice(0, 8) + '00').reduce((s, r) => s + r.engaged, 0);
ok(d.engaged_unique.current.email === 1, 'period-wide unique engaged: opened one day + clicked the next = 1');
ok(dailySum >= 2, '(daily uniques alone would have counted it twice)');
d = await daily(UA, A, 'production', 1);
ok(d.engaged_unique.current.web_push === 1 && d.engaged_unique.current.email === 1 && d.engaged_unique.previous.email === 1, 'p_days=1: today vs yesterday uniques are separate periods');
await db.query(`DELETE FROM engagement_log WHERE message_id = 'x9'`);

// ---- 2. Permissions ---------------------------------------------------------------
ok(await throwsWith(asAnon(`SELECT analytics_engagement_daily('${A}','production',7)`), /permission denied/), 'anon cannot read analytics');
ok(await throwsWith(asAnon(`SELECT * FROM campaign_engagement_summary('${A}','production','{${J1}}')`), /permission denied/), 'anon cannot read campaign summary');
ok(await throwsWith(asAnon(`SELECT _analytics_engaged_unique('${A}','production', now() - interval '1 day', now())`), /permission denied/), 'anon cannot call the engaged helper');
ok((await as(UB, `SELECT _analytics_engaged_unique('${A}','production', now() - interval '30 days', now() + interval '1 day') AS j`)).rows[0].j && Object.keys((await as(UB, `SELECT _analytics_engaged_unique('${A}','production', now() - interval '30 days', now() + interval '1 day') AS j`)).rows[0].j).length === 0, 'the helper returns nothing for another workspace (RLS)');
ok(await throwsWith(as(UB, `SELECT analytics_engagement_daily('${A}','production',7)`), /Not a member/), 'member of B cannot read A (Home/Insights)');
ok(await throwsWith(as(UB, `SELECT * FROM campaign_engagement_summary('${A}','production','{${J1}}')`), /Not a member/), 'member of B cannot read A (campaigns)');
ok(await throwsWith(as(UA, `SELECT analytics_engagement_daily(NULL,'production',7)`), /Not a member/), 'missing workspace id is refused');

// ---- 3. campaign_engagement_summary -------------------------------------------------
const r = (await as(UA, `SELECT campaign_id::text AS c, channel, day::text AS day, event, events::int AS events, messages::int AS messages, revenue::float AS revenue
                         FROM campaign_engagement_summary('${A}','production','{${J1},${CAMP}}') ORDER BY 1,2,3,4`)).rows;
const row = (c, ev) => r.filter((x) => x.c === c && x.event === ev);
ok(row(J1, 'delivered').reduce((s, x) => s + x.events, 0) === 2 && row(J1, 'delivered').length === 2, 'journey deliveries split by local day');
ok(row(J1, 'opened')[0]?.messages === 1 && row(J1, 'clicked')[0]?.messages === 1, 'unique messages per event');
ok(row(CAMP, 'converted')[0]?.events === 2 && row(CAMP, 'converted')[0]?.revenue === 1499.5, 'revenue sums numeric values, ignores text');
ok(!r.some((x) => x.c === J2), 'a row is attributed to campaign_id when that is requested');
ok(row(CAMP, 'sent').length === 1 && row(CAMP, 'sent')[0].events === 1, 'other environment excluded');
ok((await as(UA, `SELECT count(*)::int AS n FROM campaign_engagement_summary('${A}','production','{${JB}}')`)).rows[0].n === 0, "another workspace's journey id returns nothing");
ok((await as(UA, `SELECT count(*)::int AS n FROM campaign_engagement_summary('${A}','production','{}')`)).rows[0].n === 0, 'empty list returns nothing');
const many = Array.from({ length: 501 }, (_, i) => `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`).join(',');
ok(await throwsWith(as(UA, `SELECT * FROM campaign_engagement_summary('${A}','production','{${many}}')`), /At most 500/), 'more than 500 campaigns refused');

// later scripts still run on top
for (const f of files.filter((f) => f > '99_')) await db.exec(strip(readFileSync(`supabase/sql/${f}`, 'utf8')));
console.log(failures === 0 ? '\nALL PASSED' : `\n${failures} FAILED`);
process.exit(failures ? 1 : 0);
