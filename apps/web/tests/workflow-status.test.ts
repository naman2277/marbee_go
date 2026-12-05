// Run: node --test apps/web/tests/workflow-status.test.ts
// Workflow status (D-033): never Draft once it has run; Finished only after its deliveries are sent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workflowDisplayStatus } from '../src/lib/workflow-status.ts';

const done = (status: string) => ({ status, completed_at: '2026-12-05T10:00:00Z' });

test('never run → draft', () => {
  assert.equal(workflowDisplayStatus(null), 'draft');
});

test('in progress', () => {
  assert.equal(workflowDisplayStatus({ status: 'queued' }), 'running');
  assert.equal(workflowDisplayStatus({ status: 'running' }), 'running');
  assert.equal(workflowDisplayStatus({ status: 'paused' }), 'paused');
  assert.equal(workflowDisplayStatus({ status: 'waiting' }), 'waiting');
  assert.equal(workflowDisplayStatus({ status: 'scheduled' }), 'scheduled'); // Schedule run: not started yet
});

test('run done but a delivery waits for Send now → not finished', () => {
  for (const d of ['preparing', 'suppressing', 'ready', 'sending']) {
    assert.equal(workflowDisplayStatus(done('succeeded'), [d]), 'awaiting_send', d);
  }
  assert.equal(workflowDisplayStatus(done('succeeded'), ['sent', 'ready']), 'awaiting_send');
});

test('sent, stopped or nothing to send → finished (never draft again)', () => {
  assert.equal(workflowDisplayStatus(done('succeeded'), ['sent']), 'finished');
  assert.equal(workflowDisplayStatus(done('succeeded'), ['cancelled']), 'finished');
  assert.equal(workflowDisplayStatus(done('succeeded')), 'finished');
  assert.equal(workflowDisplayStatus(done('partial')), 'finished');
  assert.equal(workflowDisplayStatus(done('canceled')), 'finished');
  assert.equal(workflowDisplayStatus({ status: 'canceled' }), 'finished'); // older Cancel: no completed_at
});

test('failed run → failed, unless a delivery still waits', () => {
  assert.equal(workflowDisplayStatus(done('failed'), ['failed']), 'failed');
  assert.equal(workflowDisplayStatus(done('failed'), ['ready']), 'awaiting_send');
});
