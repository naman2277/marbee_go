// Shared set-up for the loyalty and decision engine tests (sql/200+): the whole chain on PGlite, two workspaces, an admin
// and a viewer. The database after the older scripts is cached in the temp folder (keyed by their content), so each test
// file starts in seconds. Set MARBEE_PG_NO_CACHE=1 to build it from zero.
import { PGlite } from '@electric-sql/pglite';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DIR = 'supabase/sql';
const num = (f) => Number(f.split('_')[0]);
const strip = (s) => s.replace(/CREATE\s+EXTENSION[^;]*;/gi, ';').replace(/^\s*ALTER\s+DEFAULT\s+PRIVILEGES[^;]*;/gim, ';');
const files = readdirSync(DIR).filter((f) => /^\d+_.*\.sql$/.test(f) && !/^0[03]_/.test(f) && !/rollback/.test(f))
  .sort((a, b) => num(a) - num(b) || a.localeCompare(b));

export const A = 'aaaaaaaa-0000-0000-0000-00000000000a', B = 'bbbbbbbb-0000-0000-0000-00000000000b';
export const UA = 'a1a1a1a1-0000-0000-0000-0000000000a1', UV = 'a2a2a2a2-0000-0000-0000-0000000000a2', UB = 'b1b1b1b1-0000-0000-0000-0000000000b1';
export const sqlFile = (n) => readFileSync(join(DIR, files.find((f) => num(f) === n)), 'utf8');

async function base() {
  const src = readFileSync('supabase/tests/sql/dryrun_chain.mjs', 'utf8');
  const stub = src.slice(src.indexOf('await db.exec(`') + 15, src.indexOf('`);', src.indexOf('await db.exec(`')));
  const older = files.filter((f) => num(f) < 200).map((f) => [f, strip(readFileSync(join(DIR, f), 'utf8'))]);
  const key = createHash('sha256').update(stub + older.map((o) => o.join('\n')).join('\n')).digest('hex').slice(0, 20);
  const cache = join(tmpdir(), `marbee-chain-${key}.tar.gz`);
  if (!process.env.MARBEE_PG_NO_CACHE && existsSync(cache)) return new PGlite({ loadDataDir: new Blob([readFileSync(cache)]) });
  const db = new PGlite();
  await db.exec(stub);
  for (const [f, sql] of older) {
    try { await db.exec(sql); } catch (e) { console.log(`(skipped ${f} on PGlite: ${e.message.split('\n')[0]})`); await db.exec('ROLLBACK').catch(() => {}); }
  }
  writeFileSync(cache, Buffer.from(await (await db.dumpDataDir('gzip')).arrayBuffer()));
  return db;
}

/** @param upTo highest loyalty script to run (each one twice, to prove it can be re-run) */
export async function setup({ upTo = 299, twice = true } = {}) {
  const db = await base();
  for (const f of files.filter((f) => num(f) >= 200 && num(f) <= upTo)) {
    const sql = strip(readFileSync(join(DIR, f), 'utf8'));
    await db.exec(sql);
    if (twice) await db.exec(sql);
  }
  await db.exec(`
    INSERT INTO tenants (id, name, slug, status) VALUES ('${A}','A','tenant-a','active'), ('${B}','B','tenant-b','active');
    INSERT INTO auth.users (id, email) VALUES ('${UA}','a@test'), ('${UV}','v@test'), ('${UB}','b@test');
    INSERT INTO roles (id, tenant_id, name, slug) VALUES ('aaaaaaaa-0000-0000-0000-0000000000a1','${A}','Admin','tenant_admin'),
      ('aaaaaaaa-0000-0000-0000-0000000000a2','${A}','Viewer','viewer-a'), ('bbbbbbbb-0000-0000-0000-0000000000b1','${B}','Admin','tenant_admin');
    INSERT INTO tenant_users (tenant_id, user_id, role_id, status) VALUES ('${A}','${UA}','aaaaaaaa-0000-0000-0000-0000000000a1','active'),
      ('${A}','${UV}','aaaaaaaa-0000-0000-0000-0000000000a2','active'), ('${B}','${UB}','bbbbbbbb-0000-0000-0000-0000000000b1','active');`);
  const as = async (uid, sql, params) => {
    await db.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${uid ?? ''}', false);`);
    try { return (await db.query(sql, params)).rows; } finally { await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', false);`); }
  };
  const q = async (sql, params) => (await db.query(sql, params)).rows;
  const one = async (sql, params) => Object.values((await db.query(sql, params)).rows[0] ?? {})[0];
  return { db, as, q, one };
}

export function reporter() {
  let failures = 0;
  const r0 = {
    ok(c, label, got) { console.log(`${c ? 'PASS' : 'FAIL'}  ${label}${c || got === undefined ? '' : `  got ${JSON.stringify(got)}`}`); if (!c) failures += 1; },
    async refused(p, label, pattern) {
      try { const r = await p; r0.ok(false, label, r); } catch (e) { r0.ok(!pattern || pattern.test(e.message), label, e.message); }
    },
    done(name) { console.log(failures ? `\n${failures} FAILED in ${name}` : `\nAll passed: ${name}`); process.exit(failures ? 1 : 0); },
  };
  return r0;
}
