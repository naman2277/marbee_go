import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// customers.ts needs the browser client, so the label function is read from the file itself.
const file = readFileSync(new URL('../src/lib/customers.ts', import.meta.url), 'utf8');
const body = /export function customerSourceLabel\([^)]*\): string \{\r?\n([\s\S]*?)\r?\n\}/.exec(file)![1];
const label = new Function('source', body) as (s: string | null) => string;

test('source names the form or chatbot, other sources stay as they are', () => {
  assert.equal(label('form:Webinar: day 2'), 'Form: Webinar: day 2');
  assert.equal(label('chatbot:Workflow Bot'), 'Chatbot: Workflow Bot');
  assert.equal(label('form'), 'Form');
  assert.equal(label('format import'), 'format import');
  assert.equal(label('api'), 'api');
  assert.equal(label(null), '');
});
