// 178 renames raw browser platforms and touches nothing else. Run: node supabase/tests/sql/178_push_os_names.test.mjs
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
const db = new PGlite();
const cases = { Win32: 'Windows', Win64: 'Windows', Windows: 'Windows', MacIntel: 'macOS', macOS: 'macOS', iPhone: 'iOS', iOS: 'iOS', 'Linux armv8l': 'Android', 'Linux aarch64': 'Android', 'Linux x86_64': 'Linux', Linux: 'Linux', Android: 'Android', Other: 'Other' };
await db.exec('CREATE TABLE web_push_subscribers (was TEXT, os TEXT)');
for (const k of Object.keys(cases)) await db.query('INSERT INTO web_push_subscribers VALUES ($1, $1)', [k]);
await db.exec('INSERT INTO web_push_subscribers VALUES (NULL, NULL)');
const sql = readFileSync('supabase/sql/178_push_os_names.sql', 'utf8');
await db.exec(sql); await db.exec(sql);
const bad = (await db.query('SELECT was, os FROM web_push_subscribers')).rows.filter((x) => x.os !== (x.was === null ? null : cases[x.was]));
console.log(bad.length ? `FAIL  ${JSON.stringify(bad)}` : 'PASS  every platform name, twice, empty stays empty');
process.exit(bad.length ? 1 : 0);
