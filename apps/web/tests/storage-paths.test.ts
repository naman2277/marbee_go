// Run: node --test apps/web/tests/storage-paths.test.ts
// TD-40 / sql/120: every path the browser writes to assets, form-uploads, cdn-public or landing-pages
// must start with the workspace id, or the storage policy refuses it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { avatarPath, pathInTenants, safeSegment, workflowSamplePath } from '../src/lib/storage-paths.ts';

const A = 'aaaaaaaa-0000-0000-0000-00000000000a';
const B = 'bbbbbbbb-0000-0000-0000-00000000000b';

test('workflow sample upload lands in the workspace folder', () => {
  const p = workflowSamplePath(A, 'job-1', 'orders.csv');
  assert.equal(p, `${A}/workflow-samples/job-1/orders.csv`);
  assert.ok(pathInTenants(p, [A]));
  assert.ok(!pathInTenants(p, [B]));
});

test('a file name cannot climb out of its folder', () => {
  const p = workflowSamplePath(A, 'job-1', `../../${B}/evil.csv`);
  assert.ok(p.startsWith(`${A}/workflow-samples/job-1/`));
  assert.equal(p.split('/').length, 4);
  assert.equal(safeSegment('///'), '_');
  assert.equal(safeSegment(''), 'file');
  assert.equal(safeSegment('..'), 'file');
});

test('avatar upload lands in the workspace folder', () => {
  const p = avatarPath(A, 'user-1', 'png', 123);
  assert.equal(p, `${A}/avatars/user-1/123.png`);
  assert.ok(pathInTenants(p, [A]));
});

test('old path shapes are outside every workspace (what sql/120 now refuses)', () => {
  assert.ok(!pathInTenants('workflow-samples/job-1/orders.csv', [A, B]));
  assert.ok(!pathInTenants('avatars/user-1/123.png', [A, B]));
  assert.ok(!pathInTenants(A, [A])); // a bare tenant id is a file name, not a folder
});
