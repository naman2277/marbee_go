// Run: node --test apps/web/tests/audience-list.test.ts
// Build from a list (sql/146): the browser reads the file, guesses the identifier column, and sends only the
// distinct values of that column. The not-found download is safe to open in Excel.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildImportRows, chunk, columnValues, defaultListName, detectColumns, detectProfileMapping, toCsv, toParsedList } from '../src/lib/audience-list.ts';
import { growthChange } from '../src/lib/audience-growth.ts';

test('headers become unique and blank rows are dropped', () => {
  const l = toParsedList([['Email', 'Email', ''], ['a@x.in', 'b@x.in', 'z'], ['', '', ''], [null, undefined, 3]]);
  assert.deepEqual(l.headers, ['Email', 'Email (2)', 'Column 3']);
  assert.equal(l.rows.length, 2);
  assert.deepEqual(l.rows[1], ['', '', '3']);
});

test('columns are detected by header name, then by values', () => {
  const byName = toParsedList([['Name', 'Phone No', 'E-mail', 'FCM token'], ['A', '98', 'x', 't']]);
  assert.deepEqual(detectColumns(byName), { mobile: 1, email: 2, push_token: 3 });
  const byValue = toParsedList([['a', 'b', 'c'], ['Asha', 'asha@x.in', '+91 98000 00001'], ['Bina', 'bina@x.in', '98000 00002']]);
  assert.deepEqual(detectColumns(byValue), { email: 1, mobile: 2 });
});

test('only the distinct, non-empty values of the chosen column are sent', () => {
  const l = toParsedList([['email', 'name'], [' a@x.in ', 'A'], ['a@x.in', 'A2'], ['', 'B'], ['c@x.in', 'C']]);
  assert.deepEqual(columnValues(l, 0), ['a@x.in', 'c@x.in']);
});

test('batches and names', () => {
  assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assert.equal(defaultListName('expo_visitors-2026.xlsx'), 'expo visitors 2026');
  assert.equal(defaultListName('.csv'), 'Imported list');
});

test('the not-found CSV quotes and defuses formula-like values', () => {
  assert.equal(toCsv('Email', ['a@x.in', '=cmd()', 'x,y', '+91 98']), "Email\r\na@x.in\r\n\"'=cmd()\"\r\n\"x,y\"\r\n\"'+91 98\"");
});

test('other columns map to profile fields by header; the identifier field is not offered twice', () => {
  const l = toParsedList([['Email', 'First Name', 'Surname', 'City', 'Phone', 'Notes'], ['a@x.in', 'A', 'K', 'Pune', '98', 'x']]);
  assert.deepEqual(detectProfileMapping(l, 0, 'email'), { 1: 'first_name', 2: 'last_name', 3: 'city', 4: 'mobile' });
  const m = toParsedList([['Mobile', 'E-mail'], ['98', 'a@x.in']]);
  assert.deepEqual(detectProfileMapping(m, 0, 'mobile'), { 1: 'email' });
});

test('import rows: values and profiles line up; first row wins; empty cells left out', () => {
  const l = toParsedList([['email', 'name', 'city'], ['a@x.in', 'A', ''], ['a@x.in', 'A2', 'Goa'], ['b@x.in', '', 'Pune'], ['', 'Nobody', 'X']]);
  const r = buildImportRows(l, 0, { 1: 'first_name', 2: 'city' });
  assert.deepEqual(r.values, ['a@x.in', 'b@x.in']);
  assert.deepEqual(r.profiles, [{ first_name: 'A' }, { city: 'Pune' }]);
  assert.equal(buildImportRows(l, 0).profiles, null);
});

test('growth change over 7 and 30 days', () => {
  const pts = [
    { day: '2026-11-11', count: 100 }, { day: '2026-12-01', count: 120 }, { day: '2026-12-04', count: 130 }, { day: '2026-12-11', count: 150 },
  ];
  assert.deepEqual(growthChange(pts, 7), { abs: 20, pct: 15 });
  assert.deepEqual(growthChange(pts, 30), { abs: 50, pct: 50 });
  assert.equal(growthChange(pts.slice(0, 1), 7), null);
  assert.deepEqual(growthChange([{ day: '2026-12-01', count: 0 }, { day: '2026-12-11', count: 5 }], 30), { abs: 5, pct: null });
});

test('kept sheet columns travel with each value, keyed by header, identifier column never kept', () => {
  const l = toParsedList([['email', 'Plan', 'Spend'], ['a@x.in', 'Gold', ''], ['a@x.in', 'Silver', '9'], ['b@x.in', 'Basic', '120']]);
  const r = buildImportRows(l, 0, undefined, [0, 1, 2]);
  assert.deepEqual(r.attrs, [{ Plan: 'Gold' }, { Plan: 'Basic', Spend: '120' }]);
  assert.equal(buildImportRows(l, 0).attrs, null);
});
