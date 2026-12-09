// Shared PGlite harness for the RTM engine tests (D-045): builds the numbered chain through sql/134 on
// Supabase stand-ins, creates two workspaces with members, customers and Web Push devices.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';

export const A = 'aaaaaaaa-0000-0000-0000-00000000000a';
export const B = 'bbbbbbbb-0000-0000-0000-00000000000b';
export const UA = 'a1a1a1a1-0000-0000-0000-0000000000a1'; // admin A
export const UA2 = 'a3a3a3a3-0000-0000-0000-0000000000a3'; // second admin A (checker)
export const UE = 'a4a4a4a4-0000-0000-0000-0000000000a4'; // editor A (journeys.read + journeys.write)
export const UV = 'a2a2a2a2-0000-0000-0000-0000000000a2'; // viewer A (journeys.read only)
export const UB = 'b1b1b1b1-0000-0000-0000-0000000000b1'; // admin B
export const C1 = 'c1c1c1c1-0000-0000-0000-0000000000c1'; // A, 2 devices, external id CUST_98765
export const C2 = 'c2c2c2c2-0000-0000-0000-0000000000c2'; // A, no device
export const CX = 'cdcdcdcd-0000-0000-0000-0000000000cd'; // A, unsubscribed (exclusion)
export const CB = 'cbcbcbcb-0000-0000-0000-0000000000cb'; // B, 1 device

export const sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex');

export async function buildDb({ through = 134, twice = true } = {}) {
  const src = readFileSync('supabase/tests/sql/dryrun_chain.mjs', 'utf8');
  const stub = src.slice(src.indexOf('await db.exec(`') + 15, src.indexOf('`);', src.indexOf('await db.exec(`')));
  const db = new PGlite();
  await db.exec(stub);
  const strip = (s) => s.replace(/CREATE\s+EXTENSION[^;]*;/gi, ';').replace(/^\s*ALTER\s+DEFAULT\s+PRIVILEGES[^;]*;/gim, ';');
  const files = readdirSync('supabase/sql').filter((f) => /^\d+_.*\.sql$/.test(f) && !/^0[03]_/.test(f))
    .sort((a, b) => parseInt(a, 10) - parseInt(b, 10) || a.localeCompare(b));
  for (const f of files.filter((f) => parseInt(f, 10) < 130)) await db.exec(strip(readFileSync(`supabase/sql/${f}`, 'utf8')));
  const rtm = files.filter((f) => parseInt(f, 10) >= 130 && parseInt(f, 10) <= through);
  for (const f of rtm) await db.exec(strip(readFileSync(`supabase/sql/${f}`, 'utf8')));
  if (twice) for (const f of rtm) await db.exec(strip(readFileSync(`supabase/sql/${f}`, 'utf8')));

  await db.exec(`
    INSERT INTO tenants (id, name, slug, status) VALUES ('${A}','A','tenant-a','active'), ('${B}','B','tenant-b','active')
      ON CONFLICT (id) DO NOTHING;
    INSERT INTO auth.users (id, email) VALUES ('${UA}','a@test'), ('${UA2}','a2@test'), ('${UE}','e@test'), ('${UV}','v@test'), ('${UB}','b@test');
    INSERT INTO roles (id, tenant_id, name, slug) VALUES
      ('aaaaaaaa-0000-0000-0000-0000000000a1','${A}','Admin','tenant_admin'),
      ('aaaaaaaa-0000-0000-0000-0000000000a2','${A}','Viewer','viewer-a'),
      ('aaaaaaaa-0000-0000-0000-0000000000a3','${A}','Editor','editor-a'),
      ('bbbbbbbb-0000-0000-0000-0000000000b1','${B}','Admin','tenant_admin');
    INSERT INTO role_permissions (role_id, permission_id)
      SELECT 'aaaaaaaa-0000-0000-0000-0000000000a2', id FROM permissions WHERE slug = 'journeys.read';
    INSERT INTO role_permissions (role_id, permission_id)
      SELECT 'aaaaaaaa-0000-0000-0000-0000000000a3', id FROM permissions WHERE slug IN ('journeys.read', 'journeys.write');
    INSERT INTO tenant_users (tenant_id, user_id, role_id, status) VALUES
      ('${A}','${UA}','aaaaaaaa-0000-0000-0000-0000000000a1','active'),
      ('${A}','${UA2}','aaaaaaaa-0000-0000-0000-0000000000a1','active'),
      ('${A}','${UE}','aaaaaaaa-0000-0000-0000-0000000000a3','active'),
      ('${A}','${UV}','aaaaaaaa-0000-0000-0000-0000000000a2','active'),
      ('${B}','${UB}','bbbbbbbb-0000-0000-0000-0000000000b1','active');
    INSERT INTO customers (id, tenant_id, environment, email, mobile, first_name, last_name) VALUES
      ('${C1}','${A}','production','rahul@example.com','9876543210','Rahul','Verma'),
      ('${C2}','${A}','production','nodevice@example.com',NULL,'Nia',NULL),
      ('${CX}','${A}','production','gone@example.com',NULL,'Gone',NULL),
      ('${CB}','${B}','production','rahul@example.com',NULL,'Bee',NULL);
    INSERT INTO customer_identities (tenant_id, environment, customer_id, external_id, identity_type) VALUES
      ('${A}','production','${C1}','CUST_98765','known'), ('${B}','production','${CB}','CUST_98765','known');
    INSERT INTO exclusions (tenant_id, environment, customer_id, channel, reason, source) VALUES
      ('${A}','production','${CX}',NULL,'unsubscribed','unsubscribe');
    INSERT INTO web_push_subscribers (id, tenant_id, environment, customer_id, fcm_token, subscription_status) VALUES
      ('d0000000-0000-0000-0000-000000000001','${A}','production','${C1}','tok-c1-laptop','active'),
      ('d0000000-0000-0000-0000-000000000002','${A}','production','${C1}','tok-c1-phone','active'),
      ('d0000000-0000-0000-0000-000000000006','${A}','production','${CX}','tok-cx','active'),
      ('d0000000-0000-0000-0000-000000000007','${B}','production','${CB}','tok-b','active');
  `);

  const as = async (uid, sql, params) => {
    await db.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${uid}', false);`);
    try { return await db.query(sql, params); } catch (e) { if (process.env.RTM_DEBUG) console.error("SQL ERR", e.message, "::", sql.slice(0, 200)); throw e; } finally { await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', false);`); }
  };
  const svc = async (sql, params) => {
    await db.exec('SET ROLE service_role');
    try { return await db.query(sql, params); } catch (e) { if (process.env.RTM_DEBUG) console.error("SQL ERR", e.message, "::", sql.slice(0, 200)); throw e; } finally { await db.exec("RESET ROLE"); }
  };
  const anon = async (sql, params) => {
    await db.exec('SET ROLE anon');
    try { return await db.query(sql, params); } catch (e) { if (process.env.RTM_DEBUG) console.error("SQL ERR", e.message, "::", sql.slice(0, 200)); throw e; } finally { await db.exec("RESET ROLE"); }
  };
  /** A supabase-js-like client: rpc(name, args) → { data, error } as service_role (what the edge functions use). */
  const rpcClient = {
    async rpc(name, args = {}) {
      const keys = Object.keys(args);
      const sql = `SELECT public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) AS r`;
      const vals = keys.map((k) => (args[k] !== null && typeof args[k] === 'object' && !Array.isArray(args[k]) ? JSON.stringify(args[k]) : args[k]));
      try {
        const res = await svc(sql, vals);
        // SETOF functions come back as one row per element.
        const rows = res.rows.map((x) => x.r);
        return { data: rows.length === 1 && !/^rtm_claim_events$/.test(name) ? rows[0] : rows, error: null };
      } catch (e) {
        return { data: null, error: { message: e.message } };
      }
    },
  };
  return { db, as, svc, anon, rpcClient };
}

export function makeChecks() {
  let failures = 0; let count = 0;
  const ok = (c, l) => { count += 1; console.log(`${c ? 'PASS' : 'FAIL'}  ${l}`); if (!c) failures += 1; };
  const throwsWith = async (p, re) => { try { await p; return false; } catch (e) { return re.test(e.message); } };
  const done = () => { console.log(`\n${count - failures}/${count} passed`); if (failures) { console.log(`${failures} FAILED`); process.exit(1); } };
  return { ok, throwsWith, done };
}
