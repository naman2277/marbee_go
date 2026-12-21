#!/usr/bin/env node
// Run every connector certification suite and print exact counts per connector (D-060).
//   node scripts/connectors/certify.mjs [--report out.json] [--sql]
// --sql prints the record_suite_run(...) calls to paste into the SQL editor (service role). Certification itself
// (certify_connector_type) is a separate step after the CTO signs docs/cpo/connectors/certification-<type>.md.
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';

const SUITES = [
  { key: 'webhook_in', file: 'webhook-in.test.ts', prefix: 'WI-', live: 'n/a (no vendor)', fixtureOnly: false },
  { key: 'webhook_out', file: 'webhook-out.test.ts', prefix: 'WO-', live: 'n/a (local receiver)', fixtureOnly: false },
  { key: 'rest_pull', file: 'rest.test.ts', prefix: 'RP-', live: 'n/a (local API server)', fixtureOnly: false },
  { key: 'rest_push', file: 'rest.test.ts', prefix: 'PU-', live: 'n/a (local API server)', fixtureOnly: false },
  { key: 'csv_upload', file: 'csv.test.ts', prefix: 'CS-', live: 'n/a (no vendor)', fixtureOnly: false },
  { key: 'sftp', file: 'sftp.test.ts', prefix: 'SF-', live: 'PENDING: Docker SFTP in CI + Deno edge transport spike', fixtureOnly: true },
  { key: 'google_sheets', file: 'google-sheets.test.ts', prefix: 'GS-', live: 'PENDING: Google service account + test sheet', fixtureOnly: true },
  { key: 'shopify', file: 'shopify.test.ts', prefix: 'SH-', live: 'PENDING: Shopify Partner dev store', fixtureOnly: true },
  { key: 'woocommerce', file: 'woocommerce.test.ts', prefix: 'WC-', live: 'PENDING: test WordPress + WooCommerce store', fixtureOnly: true },
  { key: 'razorpay', file: 'razorpay.test.ts', prefix: 'RZ-', live: 'PENDING: Razorpay test-mode account', fixtureOnly: true },
  { key: 'zoho_crm', file: 'zoho-crm.test.ts', prefix: 'ZO-', live: 'PENDING: Zoho CRM free org (India DC) + self-client', fixtureOnly: true },
  { key: 'meta_leads', file: 'meta-leads.test.ts', prefix: 'ML-', live: 'PENDING: Meta developer app + Lead Ads Testing tool', fixtureOnly: true },
  { key: 'gmail', file: 'gmail.test.ts', prefix: 'GM-', live: 'PENDING: Google OAuth client + test Gmail account', fixtureOnly: true },
  { key: 'google_ads', file: 'google-ads.test.ts', prefix: 'GA-', live: 'PENDING: Google Ads test account + developer token', fixtureOnly: true },
  { key: 'slack', file: 'slack.test.ts', prefix: 'SL-', live: 'PENDING: Slack workspace + bot token', fixtureOnly: true },
  { key: 's3', file: 's3.test.ts', prefix: 'S3-', live: 'PENDING: real bucket (AWS free tier) or MinIO service in CI', fixtureOnly: true },
  { key: 'google_drive', file: 'google-drive.test.ts', prefix: 'GD-', live: 'PENDING: Google service account + shared test folder', fixtureOnly: true },
  { key: 'database', file: 'database.test.ts', prefix: 'DB-', live: 'PENDING: edge network driver (spike) — Postgres half runs on a real engine (PGlite), MySQL is SQL-shape only', fixtureOnly: true },
];
const SUITE_VERSION = '1.0.0';
const args = process.argv.slice(2);
const reportPath = args.includes('--report') ? args[args.indexOf('--report') + 1] : null;

const cache = new Map();
function run(file) {
  if (!cache.has(file)) {
    const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', `apps/web/tests/connectors/${file}`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    cache.set(file, r.stdout + r.stderr);
  }
  return cache.get(file);
}
let commit = 'unknown';
try { commit = execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim(); } catch { /* */ }
const out = [];
let anyFail = false;
for (const s of SUITES) {
  const tap = run(s.file);
  const lines = tap.split(/\r?\n/).filter((l) => /^\s*(not )?ok \d+ - /.test(l) && l.includes(s.prefix));
  const passed = lines.filter((l) => /^\s*ok /.test(l)).length;
  const failed = lines.filter((l) => /^\s*not ok /.test(l)).length;
  const automated = passed + failed;
  const pending = 10 - automated;
  if (failed || automated < 10) anyFail = true;
  out.push({ key: s.key, suite_version: SUITE_VERSION, automated, passed, failed, pending_cases: pending, fixture_only: s.fixtureOnly, live: s.live, commit, date: new Date().toISOString().slice(0, 10) });
}
console.log('connector        automated passed failed pending  live');
for (const r of out) console.log(`${r.key.padEnd(16)} ${String(r.automated).padStart(9)} ${String(r.passed).padStart(6)} ${String(r.failed).padStart(6)} ${String(r.pending_cases).padStart(7)}  ${r.fixture_only ? 'fixture-only; ' : ''}${r.live}`);
console.log(`commit ${commit}`);
if (reportPath) writeFileSync(reportPath, JSON.stringify(out, null, 2));
if (args.includes('--sql')) {
  for (const r of out) {
    const pass = r.failed === 0 && r.automated === 10 && !r.fixture_only;
    console.log(`SELECT public.record_suite_run('${r.key}', '${r.suite_version}', ${pass}, '${JSON.stringify({ automated: r.automated, passed: r.passed, failed: r.failed, pending: r.pending_cases })}'::jsonb);`);
  }
}
process.exit(anyFail ? 1 : 0);
