// Run: node --test apps/web/tests/audience-list.test.ts
// Build from a list (sql/146): the browser reads the file, guesses the identifier column, and sends only the
// distinct values of that column. The not-found download is safe to open in Excel.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chunk, columnValues, defaultListName, detectColumns, toCsv, toParsedList } from '../src/lib/audience-list.ts';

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
