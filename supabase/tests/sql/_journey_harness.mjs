// Shared set-up for the journey tests: a PGlite database with every script through 181 and 183, two workspaces and helpers.
// Time never has to pass: tests move a person's times back with later() and run the engine again.
import { PGlite } from '@electric-sql/pglite';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export async function setup() {
  let failures = 0;
  const ok = (c, l, got) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${l}${c || got === undefined ? '' : `  got ${JSON.stringify(got)?.slice(0, 900)}`}`); if (!c) failures += 1; };
  const fails = async (p, like) => { try { await p; return false; } catch (e) { return like ? e.message.includes(like) : true; } };

  const src = readFileSync('supabase/tests/sql/dryrun_chain.mjs', 'utf8');
  const stub = src.slice(src.indexOf('await db.exec(`') + 15, src.indexOf('`);', src.indexOf('await db.exec(`')));
  const strip = (s) => s.replace(/CREATE\s+EXTENSION[^;]*;/gi, ';').replace(/^\s*ALTER\s+DEFAULT\s+PRIVILEGES[^;]*;/gim, ';');
  const num = (f) => Number(f.split('_')[0]);
  const files = readdirSync('supabase/sql').filter((f) => /^\d+_.*\.sql$/.test(f) && !/^0[03]_/.test(f) && !/rollback/.test(f))
    .sort((a, b) => num(a) - num(b) || a.localeCompare(b));
  // The database after the older scripts is cached in the temp folder by their content, as in _loyalty_harness. MARBEE_PG_NO_CACHE=1 builds it from zero.
  const older = files.filter((f) => num(f) < 181).map((f) => [f, strip(readFileSync(`supabase/sql/${f}`, 'utf8'))]);
  const cache = join(tmpdir(), `marbee-journey-${createHash('sha256').update(stub + older.map((o) => o.join('\n')).join('\n')).digest('hex').slice(0, 20)}.tar.gz`);
  const cached = !process.env.MARBEE_PG_NO_CACHE && existsSync(cache);
  const db = cached ? new PGlite({ loadDataDir: new Blob([readFileSync(cache)]) }) : new PGlite();
  if (!cached) {
    await db.exec(stub);
    for (const [f, text] of older) {
      try { await db.exec(text); }
      catch (e) { console.log(`(skipped ${f} on PGlite: ${e.message.split('\n')[0]})`); await db.exec('ROLLBACK').catch(() => {}); }
    }
    writeFileSync(cache, Buffer.from(await (await db.dumpDataDir('gzip')).arrayBuffer()));
  }
  const sql = readFileSync('supabase/sql/181_journey_engine.sql', 'utf8');
  await db.exec(sql);
  await db.exec(sql);
  ok(true, '181 runs (twice)');
  await db.exec(readFileSync('supabase/sql/183_journey_starts.sql', 'utf8'));  // replaces two functions of 181, as on a live project

  const A = 'aaaaaaaa-0000-0000-0000-00000000000a', B = 'bbbbbbbb-0000-0000-0000-00000000000b';
  const UA = 'a1a1a1a1-0000-0000-0000-0000000000a1', UV = 'a2a2a2a2-0000-0000-0000-0000000000a2', UB = 'b1b1b1b1-0000-0000-0000-0000000000b1';
  const cust = (n) => `c0000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
  await db.exec(`
    INSERT INTO tenants (id, name, slug, status) VALUES ('${A}','A','tenant-a','active'), ('${B}','B','tenant-b','active');
    INSERT INTO auth.users (id, email) VALUES ('${UA}','a@test'), ('${UV}','v@test'), ('${UB}','b@test');
    INSERT INTO roles (id, tenant_id, name, slug) VALUES ('aaaaaaaa-0000-0000-0000-0000000000a1','${A}','Admin','tenant_admin'),
      ('aaaaaaaa-0000-0000-0000-0000000000a2','${A}','Viewer','viewer-a'), ('bbbbbbbb-0000-0000-0000-0000000000b1','${B}','Admin','tenant_admin');
    INSERT INTO tenant_users (tenant_id, user_id, role_id, status) VALUES ('${A}','${UA}','aaaaaaaa-0000-0000-0000-0000000000a1','active'),
      ('${A}','${UV}','aaaaaaaa-0000-0000-0000-0000000000a2','active'), ('${B}','${UB}','bbbbbbbb-0000-0000-0000-0000000000b1','active');
    INSERT INTO channel_providers (tenant_id, environment, channel, provider_type, name, status, is_default) VALUES
      ('${A}','production','web_push','firebase','Push','active',true), ('${B}','production','web_push','firebase','Push B','active',true);
  `);

  const q = async (s, p) => (await db.query(s, p)).rows;
  const one = async (s, p) => Object.values((await q(s, p))[0] ?? {})[0];
  /** Run as a signed-in user (null = not signed in). */
  const as = async (uid, s, p) => {
    await db.exec(`SET ROLE ${uid ? 'authenticated' : 'anon'}; SELECT set_config('request.jwt.claim.sub', '${uid ?? ''}', false);`);
    try { return (await db.query(s, p)).rows; } finally { await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', false);`); }
  };
  const asOne = async (uid, s, p) => Object.values((await as(uid, s, p))[0] ?? {})[0];

  let seq = 0;
  /** A customer; device: true gives them a push device. */
  const person = async (n, o = {}) => {
    const { device = true, tenant = A, ...f } = o;
    const row = { id: cust(n), tenant_id: tenant, environment: 'production', first_name: `P${n}`, email: `p${n}@x.test`, city: 'Pune', ...f };
    const k = Object.keys(row);
    await db.query(`INSERT INTO customers (${k.join(',')}) VALUES (${k.map((_, i) => `$${i + 1}`).join(',')})`, Object.values(row));
    if (device) await db.query("INSERT INTO web_push_subscribers (tenant_id, environment, customer_id, fcm_token, subscription_status) VALUES ($1,'production',$2,$3,'active')", [tenant, row.id, `tok-${n}`]);
    return row.id;
  };
  /** A fixed-list audience of these people. */
  const audience = async (ids, tenant = A) => {
    const id = await one("INSERT INTO audiences (tenant_id, environment, name, slug, schema_slug, member_count) VALUES ($1,'production',$2,$2,'customer',$3) RETURNING id", [tenant, `aud-${++seq}`, ids.length]);
    await db.query("UPDATE audiences SET cohort_type='static' WHERE id=$1", [id]);
    await db.query("INSERT INTO cohort_snapshots (cohort_id, tenant_id, environment, member_ids, member_count) VALUES ($1,$2,'production',$3,$4)", [id, tenant, ids, ids.length]);
    await db.query("INSERT INTO cohort_members (cohort_id, cohort_slug, tenant_id, environment, customer_id) SELECT $1, 'x', $2, 'production', u FROM unnest($3::uuid[]) u", [id, tenant, ids]);
    return id;
  };
  /** Rule-based audience; root = audience rule group. */
  const ruleAudience = (root, tenant = A) => one("INSERT INTO audiences (tenant_id, environment, name, slug, schema_slug, ir_json) VALUES ($1,'production',$2,$2,'customer',$3) RETURNING id",
    [tenant, `rule-${++seq}`, JSON.stringify({ schemaSlug: 'customer', root })]);
  const event = async (type, customer, props = {}, o = {}) => one("INSERT INTO events (tenant_id, environment, event_type, customer_id, properties, source, timestamp) VALUES ($1,'production',$2,$3,$4,'api', now() - $5::interval) RETURNING id",
    [o.tenant ?? A, type, customer, JSON.stringify(props), o.ago ?? '0 seconds']);

  /** steps: {id: [type, config]}; links: ['a>b', 'c.yes>d'] ("a.exit>b"). */
  const canvas = (steps, links, settings = {}) => ({
    v: 2, settings,
    nodes: Object.entries(steps).map(([id, [type, config = {}, label]], i) => ({ id, type: 'journeyStep', position: { x: i * 280, y: 0 }, data: { label: label ?? id, stepType: type, config } })),
    edges: links.map((l, i) => { const [s, t] = l.split('>'); const [src2, h] = s.split('.'); return { id: `e${i}`, source: src2, target: t, sourceHandle: h ?? null }; }),
  });
  const save = async (journey, c) => db.query('UPDATE journey_versions SET canvas_json = $2 WHERE id = (SELECT current_version_id FROM journeys WHERE id = $1)', [journey, JSON.stringify(c)]);
  const journey = async (c, tenant = A) => {
    const id = await one("INSERT INTO journeys (tenant_id, environment, name, settings) VALUES ($1,'production',$2,'{\"journey_type\":\"flow\"}') RETURNING id", [tenant, `J${++seq}`]);
    const v = await one('INSERT INTO journey_versions (journey_id, version_number, canvas_json) VALUES ($1,1,$2) RETURNING id', [id, JSON.stringify(c)]);
    await db.query('UPDATE journeys SET current_version_id = $2 WHERE id = $1', [id, v]);
    return id;
  };
  const publish = (id, uid = UA) => asOne(uid, 'SELECT journey_publish($1) AS r', [id]);
  const setState = (id, action, uid = UA) => asOne(uid, 'SELECT journey_set_state($1,$2) AS r', [id, action]);
  /** Draw, publish (must succeed) and return the id. */
  const live = async (steps, links, settings, tenant = A) => {
    const id = await journey(canvas(steps, links, settings), tenant);
    const r = await publish(id, tenant === A ? UA : UB);
    if (!r.ok) throw new Error(`publish failed: ${JSON.stringify(r.errors)}`);
    return id;
  };
  const run = (batch = 200) => db.exec(`CALL journey_engine_run(30, ${batch})`);
  /** Pretend this much time passed for everybody in the journey (and their messages). */
  const later = async (journeyId, interval) => {
    await db.query(`UPDATE journey_instances SET entered_at = entered_at - $2::interval, step_entered_at = step_entered_at - $2::interval, next_run_at = next_run_at - $2::interval, timeout_at = timeout_at - $2::interval, completed_at = completed_at - $2::interval,
      context = CASE WHEN context ? '_since' THEN jsonb_set(context, '{_since}', (SELECT jsonb_object_agg(k, (v::timestamptz - $2::interval)) FROM jsonb_each_text(context->'_since') x(k,v))) ELSE context END WHERE journey_id = $1`, [journeyId, interval]);
    await db.query('UPDATE journey_runtime SET next_entry_at = next_entry_at - $2::interval, last_entry_at = last_entry_at - $2::interval WHERE journey_id = $1', [journeyId, interval]);
  };
  /** {customer number: 'status@step'} */
  const where = async (journeyId) => Object.fromEntries((await q(`SELECT right(customer_id::text, 6)::int AS n, CASE WHEN status IN ('entered','active','waiting') THEN 'in' ELSE status END || '@' || current_node_id AS w
    FROM journey_instances WHERE journey_id = $1 ORDER BY entered_at, id`, [journeyId])).map((r) => [r.n, r.w]));
  const path = async (journeyId, n) => (await q(`SELECT h.node_id || ':' || h.event AS s FROM journey_step_history h JOIN journey_instances i ON i.id = h.instance_id WHERE i.journey_id = $1 AND i.customer_id = $2 ORDER BY h.id`, [journeyId, cust(n)])).map((r) => r.s);
  const pushes = (journeyId) => q('SELECT right(customer_id::text, 6)::int AS n, content, status, idempotency_key FROM web_push_outbox WHERE journey_id = $1 ORDER BY created_at, 1', [journeyId]);
  const stats = async (journeyId) => asOne(UA, 'SELECT journey_stats($1) AS r', [journeyId]);
  /** The push worker reports a result for everything queued. */
  const deliver = async (journeyId, outcome = 'delivered') => {
    const rows = await q("UPDATE web_push_outbox SET status='sending', attempts = 1 WHERE journey_id = $1 AND status = 'queued' RETURNING id, message_id", [journeyId]);
    for (const r of rows) await db.query('SELECT complete_web_push($1, $2)', [r.id, outcome]);
    return rows.map((r) => r.message_id);
  };
  const react = (messageId, ev = 'clicked') => db.query(`INSERT INTO engagement_log (tenant_id, environment, customer_id, channel, message_id, event, journey_id, metadata)
    SELECT tenant_id, environment, customer_id, channel, message_id, $2, journey_id, metadata FROM engagement_log WHERE message_id = $1 AND event = 'delivered'`, [messageId, ev]);
  const claim = () => one('SELECT journey_tasks_claim(50)');
  const complete = (t, out, vars = {}, error = null, retry = false) => one('SELECT journey_task_complete($1,$2,$3,$4,$5,$6)', [t.id, t.token, out, JSON.stringify(vars), error, retry]);
  /** Every step: entered = waiting + passed + failed + exited. */
  const balanced = async (journeyId) => {
    const s = await stats(journeyId);
    return Object.entries(s.nodes).filter(([, n]) => n.entered !== n.waiting + n.passed + n.failed + n.exited).map(([k, n]) => ({ [k]: n }));
  };
  const finish = () => { console.log(failures ? `\n${failures} FAILED` : '\nall passed'); process.exit(failures ? 1 : 0); };
  return { db, q, one, as, asOne, ok, fails, person, audience, ruleAudience, event, canvas, save, journey, publish, setState, live, run, later, where, path, pushes, stats, deliver, react, claim, complete, balanced, cust, finish,
    A, B, UA, UV, UB, failures: () => failures };
}
export const push = (title = 'Hi {{first_name|there}}', more = {}) => ['send_web_push', { title, body: 'Text', url: 'https://shop.test', ...more }];
