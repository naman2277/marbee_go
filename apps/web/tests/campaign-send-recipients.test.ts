// Run: node --test apps/web/tests/campaign-send-recipients.test.ts
// Which customer ids a campaign Send step targets. Regression: a "Target devices" step reads
// web_push_subscribers, whose anonymous rows have customer_id = null; their own id (a device id) was
// used as a customer id and preparing the delivery failed on the customer foreign key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recipientIds } from '../../../supabase/functions/pipeline-run-worker/campaign-send.ts';

const C1 = '11111111-1111-1111-1111-111111111111';
const C2 = '22222222-2222-2222-2222-222222222222';
const D1 = 'dddddddd-dddd-dddd-dddd-dddddddddddd';
const D2 = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee';

test('device rows: only customer_id counts, never the device id', () => {
  const r = recipientIds([
    { id: D1, customer_id: null, fcm_token: 'x' },
    { id: D2, customer_id: C1, fcm_token: 'y' },
    { id: 'ffffffff-ffff-ffff-ffff-ffffffffffff', customer_id: C1.toUpperCase(), fcm_token: 'z' },
    { id: '99999999-9999-9999-9999-999999999999', customer_id: '', fcm_token: 'w' },
  ]);
  assert.deepEqual(r.ids, [C1]);
  assert.equal(r.noId, 2);
  assert.equal(r.duplicates, 1);
});

test('customers rows (no customer_id column): the row id is the customer id', () => {
  const r = recipientIds([{ id: C1, email: 'a@x.io' }, { id: C2 }, { id: C1 }, { id: 'not-a-uuid' }]);
  assert.deepEqual(r.ids, [C1, C2]);
  assert.equal(r.noId, 1);
  assert.equal(r.duplicates, 1);
});
