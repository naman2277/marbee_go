// Supabase loads "safeupdate" for every call from the app: an UPDATE or DELETE without WHERE is refused, also on a temporary table in a function.
// PGlite does not have it, so this reads the text of every function instead (D-082), and tries the repair script 207 on the old text.
// Run: node supabase/tests/sql/210_updates_have_where.test.mjs
import { setup, reporter, sqlFile } from './_loyalty_harness.mjs';
const t = reporter(); const { ok } = t; const { db, q, one } = await setup({ twice: false });

/** Statements without a WHERE of their own; one inside brackets (a subquery) does not count. */
function without(src) {
  const s = src.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, ''); const bad = [];
  for (const m of s.matchAll(/\b(?:UPDATE\s+(?:ONLY\s+)?(?!SET\b)[\w."%$]+(?:\s+(?:AS\s+)?(?!SET\b)\w+)?\s+SET\b|DELETE\s+FROM\b)/gi)) {
    let depth = 0, text = false, own = '', i = m.index;
    const dynamic = (s.slice(0, i).split('\n').pop().match(/'/g) ?? []).length % 2 === 1;      // EXECUTE '...': the quotes belong to the command
    for (; i < s.length; i++) { const c = s[i]; if (c === "'" && !dynamic) { text = !text; continue; } if (text) continue; if (c === '(') depth += 1; else if (c === ')') { depth -= 1; if (depth < 0) break; } else if (c === ';' && depth === 0) break; else if (depth === 0) own += c; }
    if (!/\bWHERE\b/i.test(own)) bad.push(s.slice(m.index, i).replace(/\s+/g, ' ').slice(0, 120));
  }
  return bad;
}
ok(without(`UPDATE t SET a = 1;`).length === 1 && without(`UPDATE pg_temp.t x SET a = (SELECT 1 FROM y WHERE b);`).length === 1 && without(`DELETE FROM t;`).length === 1 && without(`WITH u AS (UPDATE t SET a = 'WHERE' RETURNING 1) SELECT 1 FROM u WHERE b;`).length === 1, 'the check finds statements without WHERE');
ok(without(`UPDATE t SET a = 1 WHERE b; DELETE FROM t WHERE c; EXECUTE 'UPDATE t SET ' || x || ' WHERE id = $1'; SELECT 1 FOR UPDATE; INSERT INTO t VALUES (1) ON CONFLICT DO UPDATE SET a = 1;`).length === 0, 'and leaves good ones alone');

const all = () => q(`SELECT p.proname n, p.prosrc s FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang WHERE p.pronamespace = 'public'::regnamespace AND l.lanname IN ('plpgsql', 'sql')`);
const found = async () => (await all()).flatMap((f) => without(f.s).map((b) => `${f.n}: ${b}`));
let bad = await found(); ok(bad.length === 0, `no function updates or deletes without WHERE (${(await all()).length} functions)`, bad);

// the repair, on a database that has the first version of 201 and 202
const names = ['voucher__issue', 'decision__run']; const def = (n) => one('SELECT pg_get_functiondef(oid) FROM pg_proc WHERE proname=$1', [n]); const acl = () => q('SELECT proname, proacl::text, prosecdef, proconfig::text FROM pg_proc WHERE proname = ANY($1) ORDER BY 1', [names]).then(JSON.stringify);
const good = await Promise.all(names.map(def)); const rights = await acl();
for (const d of good) await db.exec(d.replace(/ WHERE TRUE;/, ';').replace(/\n/g, '\r\n'));      // pasted from Windows
ok((await found()).length === 2, 'the first version has the two faults');
await db.exec(sqlFile(207)); bad = await found(); ok(bad.length === 0, 'the repair removes both', bad); ok((await acl()) === rights, 'rights stay as they were');
const now = await Promise.all(names.map(def)); await db.exec(sqlFile(207)); ok(JSON.stringify(await Promise.all(names.map(def))) === JSON.stringify(now), 'running it again changes nothing');
const flat = (d) => d.replace(/\r/g, '').replace(/WHERE TRUE;.*/g, 'WHERE TRUE;'); ok(now.every((d, i) => flat(d) === flat(good[i])), 'the repaired functions equal the corrected scripts');
t.done('updates have WHERE');
