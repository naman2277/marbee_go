// File Arrival built names (sql/152): the same cases as supabase/tests/sql/152_file_arrival_options.test.mjs,
// so the editor preview, the worker and the SQL trigger agree.
// Run: node --test apps/web/tests/file-name-template.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveFileNameTemplate, fileNameMatchesTemplate } from '../../../supabase/functions/_shared/file-name-template.ts';
import { fileNameMatches } from '../../../supabase/functions/pipeline-run-worker/file-step.ts';

const AT = new Date('2026-12-18T20:00:00Z'); // 19 Dec 01:30 in India
const res = (p: string, tz?: string) => resolveFileNameTemplate(p, AT, tz);

test('dates in any format, India time by default', () => {
  assert.equal(res('Customer_Daily_Load_{today:DDMMYYYY}'), 'Customer_Daily_Load_19122026');
  assert.equal(res('X_{today:DDMMYYYY}', 'UTC'), 'X_18122026');
  assert.equal(res('{DDMMYYYY}'), '19122026');
  assert.equal(res('r_{yesterday:YYYY-MM-DD}'), 'r_2026-12-18');
  assert.equal(res('{today-30:DD.MM.YY}'), '19.11.26');
  assert.equal(res('{today+13:DD-MMM-YYYY}'), '01-Jan-2027');
  assert.equal(res('{month_end:DD MMMM YYYY}'), '31 December 2026');
  assert.equal(res('{last_month_start:YYYYMMDD}_{last_month_end:DD}'), '20261101_30');
  assert.equal(res('{someday:DD}_{today:abc}'), '{someday:DD}_{today:abc}');
  assert.equal(res('{today:DDMMYYYY}', 'Not/AZone'), '19122026');
});

test('matching ignores case and extension; * is anything; other characters are plain', () => {
  assert.ok(fileNameMatchesTemplate('customer_daily_load_19122026.CSV', 'Customer_Daily_Load_{today:DDMMYYYY}', AT));
  assert.ok(fileNameMatchesTemplate('Customer_Daily_Load_19122026.csv', 'Customer_Daily_Load_{today:DDMMYYYY}.csv', AT));
  assert.ok(!fileNameMatchesTemplate('Customer_Daily_Load_01011999.csv', 'Customer_Daily_Load_{today:DDMMYYYY}', AT));
  assert.ok(fileNameMatchesTemplate('orders_19122026_eu.csv', 'orders_{DDMMYYYY}_*', AT));
  assert.ok(!fileNameMatchesTemplate('orders(1).csv', 'orders.c*', AT));
  assert.ok(fileNameMatchesTemplate('anything.csv', '', AT));
});

test('the worker uses built names for type "template" and keeps the old types', () => {
  assert.ok(fileNameMatches('Load_19122026.csv', 'template', 'Load_{today:DDMMYYYY}', AT, 'Asia/Kolkata'));
  assert.ok(!fileNameMatches('Load_19122026.csv', 'template', 'Load_{today:DDMMYYYY}', AT, 'UTC'));
  assert.ok(fileNameMatches('a.csv', 'wildcard', '*.csv', AT));
});
