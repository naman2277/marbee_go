// The files pasted into the Supabase dashboard (supabase/web-deploy) must equal a fresh build of their function.
// Builds in a temporary folder, so the saved files are never touched. The "// ----" divider lines are ignored: their
// length depends on the folder path. On a failure: node scripts/bundle-edge-function.mjs <name>, then commit the file.
// Run: node supabase/tests/functions/web-deploy-fresh.test.mjs [name ...]
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(import.meta.url), '../../../..');
const names = process.argv.length > 2 ? process.argv.slice(2) : ['journey-worker', 'pipeline-run-worker', 'form-submit', 'preference-centre', 'link-check'];
const read = (root, name) => readFileSync(join(root, 'supabase/web-deploy', `${name}.ts`), 'utf8')
  .replace(/\r\n/g, '\n').split('\n').filter((l) => !l.startsWith('// ----')).join('\n');

const tmp = mkdtempSync(join(tmpdir(), 'marbee-bundle-'));
let failures = 0;
try {
  mkdirSync(join(tmp, 'supabase/web-deploy'), { recursive: true });
  cpSync(join(ROOT, 'supabase/functions'), join(tmp, 'supabase/functions'), { recursive: true });
  cpSync(join(ROOT, 'apps/web/src/lib'), join(tmp, 'apps/web/src/lib'), { recursive: true });   // some functions share code with the app
  cpSync(join(ROOT, 'scripts/bundle-edge-function.mjs'), join(tmp, 'scripts/bundle-edge-function.mjs'));
  for (const name of names) {
    execFileSync(process.execPath, [join(tmp, 'scripts/bundle-edge-function.mjs'), name], { stdio: 'pipe' });
    const ok = read(ROOT, name) === read(tmp, name);
    console.log(`${ok ? 'PASS' : 'FAIL'}  web-deploy/${name}.ts ${ok ? 'equals a fresh build' : `is stale: run node scripts/bundle-edge-function.mjs ${name}`}`);
    if (!ok) failures += 1;
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
process.exit(failures ? 1 : 0);
