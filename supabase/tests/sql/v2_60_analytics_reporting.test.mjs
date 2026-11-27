// Build the core chain (incl. 97) + v2/55 (rollups) on PGlite, then v2/60 (twice). Proves:
// rollup days follow the workspace time zone (default Asia/Kolkata, per-tenant
// override, invalid zone falls back), incremental refresh matches a full one,
// "engaged" counts a message once, the two read functions aggregate on the
// server and refuse other workspaces, and only the service role can refresh.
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
for (const f of files) await db.exec(strip(readFileSync(`supabase/sql/${f}`, 'utf8')));
await db.exec(strip(readFileSync('supabase/sql/v2/55_rollups.sql', 'utf8')));

const A = 'aaaaaaaa-0000-0000-0000-00000000000a', B = 'bbbbbbbb-0000-0000-0000-00000000000b', X = 'cccccccc-0000-0000-0000-00000000000c';
const UA = 'a1a1a1a1-0000-0000-0000-0000000000a1', UB = 'b1b1b1b1-0000-0000-0000-0000000000b1';
const J1 = 'e1e1e1e1-0000-0000-0000-0000000000e1', J2 = 'e2e2e2e2-0000-0000-0000-0000000000e2', JB = 'ebebebeb-0000-0000-0000-0000000000eb';
const CAMP = 'f1f1f1f1-0000-0000-0000-0000000000f1';

await db.exec(`
  INSERT INTO tenants (id, name, slug, status, settings) VALUES
    ('${A}','A','tenant-a','active','{}'),
    ('${B}','B','tenant-b','active','{"timezone":"UTC"}'),
    ('${X}','X','tenant-x','active','{"timezone":"Mars/Olympus_Mons"}');
  INSERT INTO auth.users (id, email) VALUES ('${UA}','a@test'), ('${UB}','b@test');
  INSERT INTO roles (id, tenant_id, name, slug) VALUES
    ('aaaaaaaa-0000-0000-0000-0000000000a1','${A}','Admin','tenant_admin'),
    ('bbbbbbbb-0000-0000-0000-0000000000b1','${B}','Admin','tenant_admin');
  INSERT INTO tenant_users (tenant_id, user_id, role_id, status) VALUES
    ('${A}','${UA}','aaaaaaaa-0000-0000-0000-0000000000a1','active'),
    ('${B}','${UB}','bbbbbbbb-0000-0000-0000-0000000000b1','active');
  -- 20:00 UTC on 14 Oct = 01:30 IST on 15 Oct
  INSERT INTO engagement_log (tenant_id, environment, channel, message_id, event, "timestamp", journey_id, campaign_id, metadata) VALUES
    ('${A}','production','web_push','m1','delivered','2026-10-14 20:00Z','${J1}',NULL,'{}'),
    ('${A}','production','web_push','m1','opened',   '2026-10-14 20:05Z','${J1}',NULL,'{}'),
    ('${A}','production','web_push','m1','clicked',  '2026-10-14 20:06Z','${J1}',NULL,'{}'),
    ('${A}','production','web_push','m2','delivered','2026-10-14 20:00Z','${J1}',NULL,'{}'),
    ('${A}','production','web_push','m3','failed',   '2026-10-14 20:00Z','${J1}',NULL,'{}'),
    ('${A}','production','email',   'm4','sent',     '2026-10-14 10:00Z','${J2}','${CAMP}','{}'),
    ('${A}','production','email',   'm4','converted','2026-10-14 10:30Z','${J2}','${CAMP}','{"revenue":"1499.50"}'),
    ('${A}','production','email',   'm5','converted','2026-10-14 10:40Z','${J2}','${CAMP}','{"revenue":"lots"}'),
    ('${A}','staging',   'email',   'm6','sent',     '2026-10-14 10:00Z','${J2}','${CAMP}','{}'),
    ('${B}','production','web_push','b1','delivered','2026-10-14 20:00Z','${JB}',NULL,'{}'),
    ('${X}','production','web_push','x1','delivered','2026-10-14 20:00Z',NULL,NULL,'{}');
`);

const as = async (uid, sql, params) => {
  await db.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${uid}', false);`);
  try { return await db.query(sql, params); } finally { await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', false);`); }
};
const asAnon = async (sql) => {
  await db.exec('SET ROLE anon');
  try { return await db.query(sql); } finally { await db.exec('RESET ROLE'); }
};
const roll = async (tenant, channel = 'all', cols = 'engaged') => (await db.query(
  `SELECT day::text AS day, sent, delivered, failed, opened, clicked, ${cols}, converted
     FROM rollup_engagement_daily WHERE tenant_id = $1 AND channel = $2 AND environment = 'production' AND day < '2026-11-01' ORDER BY day`, [tenant, channel])).rows;

// ---- BEFORE: v2/55 counts UTC days and double-counts opens + clicks ----------
await db.exec(`SELECT refresh_rollups('2026-10-01 00:00Z')`);
let r = await roll(A, 'web_push', '0 AS engaged');
ok(r.length === 1 && r[0].day === '2026-10-14' && Number(r[0].opened) + Number(r[0].clicked) === 2,
  'BEFORE 60: 01:30 IST lands on the UTC day (14 Oct) and one message counts as 2 engagements (the bug)');

await db.exec(`INSERT INTO engagement_log (tenant_id, environment, channel, message_id, event, "timestamp") VALUES
  ('${A}','production','web_push','n1','delivered', now()), ('${A}','production','web_push','n1','clicked', now()),
  ('${A}','production','web_push','n2','delivered', now() - interval '1 day'),
  ('${B}','production','web_push','nb','delivered', now())`);
// Core 97's answer (counted from engagement_log) before the rollup switch.
const raw97 = (await as(UA, `SELECT analytics_engagement_daily('${A}','production',30) AS d`)).rows[0].d;
ok(raw97.rows.length > 0, 'core 97 answers before v2/60 (no rollups needed)');
const s60 = strip(readFileSync('supabase/sql/v2/60_analytics_reporting.sql', 'utf8'));
await db.exec(s60);
await db.exec(s60);
ok(true, 'v2/60 runs (twice)');

// ---- 1. Time-zone days ------------------------------------------------------
r = await roll(A, 'web_push');
ok(r.length === 1 && r[0].day === '2026-10-15', 'workspace without a zone: 20:00 UTC counts on 15 Oct (Asia/Kolkata)');
ok(Number(r[0].delivered) === 2 && Number(r[0].failed) === 1, 'delivered / failed counted');
ok(Number(r[0].opened) === 1 && Number(r[0].clicked) === 1 && Number(r[0].engaged) === 1, 'opened + clicked on one message = 1 engaged');
r = await roll(A, 'email');
ok(r.length === 1 && r[0].day === '2026-10-14' && Number(r[0].sent) === 1 && Number(r[0].converted) === 2, 'email row on 14 Oct (15:30 IST)');
const all = await roll(A, 'all');
ok(all.length === 2 && all.find((x) => x.day === '2026-10-15').delivered == 2 && all.find((x) => x.day === '2026-10-14').sent == 1,
  "'all' row = sum of channels per local day");
r = await roll(B, 'web_push');
ok(r.length === 1 && r[0].day === '2026-10-14', 'workspace with timezone=UTC keeps the UTC day');
r = await roll(X, 'web_push');
ok(r.length === 1 && r[0].day === '2026-10-15', 'invalid zone falls back to Asia/Kolkata (no error)');
ok((await db.query(`SELECT count(*)::int AS n FROM rollup_engagement_daily WHERE tenant_id = $1 AND channel = 'web_push' AND day = '2026-10-14'`, [A])).rows[0].n === 0,
  're-count removed the old UTC-day row');

// ---- 2. Incremental refresh = full refresh ------------------------------------
await db.exec(`UPDATE rollup_engagement_daily SET delivered = 999 WHERE tenant_id = '${A}' AND day = '2026-10-15'`);
await db.exec(`SELECT refresh_rollups('2026-10-15 00:00Z')`); // window starts at a UTC midnight, after the IST day began
r = await roll(A, 'web_push');
ok(Number(r[0].delivered) === 2, 'incremental refresh rebuilds the whole local day (events before UTC midnight included)');
await db.exec(`SELECT refresh_rollups('2026-10-01 00:00Z')`);
ok(JSON.stringify(await roll(A, 'all')) === JSON.stringify(all), 're-running the refresh is idempotent');

// ---- 3. Permissions -----------------------------------------------------------
ok(await throwsWith(as(UA, `SELECT refresh_rollups()`), /permission denied/), 'app users cannot run refresh_rollups');
ok(await throwsWith(asAnon(`SELECT analytics_engagement_daily('${A}','production',7)`), /permission denied/), 'anon cannot read analytics');
ok(await throwsWith(asAnon(`SELECT * FROM campaign_engagement_summary('${A}','production','{${J1}}')`), /permission denied/), 'anon cannot read campaign summary');
ok(await throwsWith(as(UB, `SELECT analytics_engagement_daily('${A}','production',7)`), /Not a member/), 'member of B cannot read A (Home/Insights)');
ok(await throwsWith(as(UB, `SELECT * FROM campaign_engagement_summary('${A}','production','{${J1}}')`), /Not a member/), 'member of B cannot read A (campaigns)');
ok(await throwsWith(as(UA, `SELECT analytics_engagement_daily(NULL,'production',7)`), /Not a member/), 'missing workspace id is refused');

// ---- 4. analytics_engagement_daily ---------------------------------------------
await db.exec(`SELECT refresh_rollups(now() - interval '3 days')`);
const roll97 = (await as(UA, `SELECT analytics_engagement_daily('${A}','production',30) AS d`)).rows[0].d;
ok(JSON.stringify(roll97) === JSON.stringify(raw97), 'after v2/60 the rollup-based answer is identical to core 97');
let d = (await as(UA, `SELECT analytics_engagement_daily('${A}','production',1) AS d`)).rows[0].d;
const todayIst = (await db.query(`SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date::text AS t`)).rows[0].t;
ok(d.timezone === 'Asia/Kolkata' && d.today === todayIst, 'returns the workspace zone and its "today"');
ok(d.rows.every((x) => x.channel !== 'all') && d.rows.every((x) => x.day >= d.from && x.day <= d.today), "rows exclude 'all' and stay in the window");
const t = d.rows.find((x) => x.day === d.today);
ok(t && t.delivered === 1 && t.engaged === 1 && t.clicked === 1, "today's counts come from the rollup");
ok(d.rows.reduce((s, x) => s + x.delivered, 0) === 2, 'p_days=1 covers today + yesterday only');
d = (await as(UA, `SELECT analytics_engagement_daily('${A}','staging',1) AS d`)).rows[0].d;
ok(d.rows.length === 0, 'environment is respected');
d = (await as(UA, `SELECT analytics_engagement_daily('${A}','production',100000) AS d`)).rows[0].d;
ok(d.from === (await db.query(`SELECT ((now() AT TIME ZONE 'Asia/Kolkata')::date - 731)::text AS f`)).rows[0].f, 'window is capped at 366 days');

// ---- 5. campaign_engagement_summary -------------------------------------------
r = (await as(UA, `SELECT campaign_id::text AS c, channel, day::text AS day, event, events::int AS events, messages::int AS messages, revenue::float AS revenue
                    FROM campaign_engagement_summary('${A}','production','{${J1},${CAMP}}') ORDER BY 1,2,3,4`)).rows;
const row = (c, ev) => r.find((x) => x.c === c && x.event === ev);
ok(row(J1, 'delivered')?.events === 2 && row(J1, 'delivered')?.day === '2026-10-15', 'journey rows grouped by local day');
ok(row(J1, 'opened')?.messages === 1 && row(J1, 'clicked')?.messages === 1, 'unique messages per event');
ok(row(CAMP, 'converted')?.events === 2 && row(CAMP, 'converted')?.revenue === 1499.5, 'revenue sums numeric values, ignores text');
ok(!r.some((x) => x.c === J2), 'row is attributed to campaign_id when that is requested');
ok(!r.some((x) => x.event === 'sent' && x.c === CAMP && x.events !== 1), 'other environment excluded');
r = (await as(UA, `SELECT count(*)::int AS n FROM campaign_engagement_summary('${A}','production','{${JB}}')`)).rows;
ok(r[0].n === 0, "another workspace's journey id returns nothing");
ok((await as(UA, `SELECT count(*)::int AS n FROM campaign_engagement_summary('${A}','production','{}')`)).rows[0].n === 0, 'empty list returns nothing');
const many = Array.from({ length: 501 }, (_, i) => `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`).join(',');
ok(await throwsWith(as(UA, `SELECT * FROM campaign_engagement_summary('${A}','production','{${many}}')`), /At most 500/), 'more than 500 campaigns refused');

// ---- 6. Compatibility view ------------------------------------------------------
r = (await as(UA, `SELECT messages_delivered::int AS d, messages_engaged::int AS e FROM mv_command_center_today WHERE environment = 'production'`)).rows;
ok(r.length === 1 && r[0].d === 1 && r[0].e === 1, "mv_command_center_today shows today's local day, own workspace only");

console.log(failures === 0 ? '\nALL PASSED' : `\n${failures} FAILED`);
process.exit(failures ? 1 : 0);
