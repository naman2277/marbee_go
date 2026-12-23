import { test } from 'node:test';
import assert from 'node:assert/strict';
import { codesOverLimit, openCodes, usesLeft } from '../src/lib/voucher-limits.ts';
const v = (max: number | null, redeemed = 0, issued = 0, expired_unused = 0) => ({ max_total_redemptions: max, redeemed, issued, expired_unused });
const o = (maxRedemptions: number | null, redemptionCount = 0, reservedCount = 0) => ({ maxRedemptions, redemptionCount, reservedCount });

test('no limit: nothing to show', () => { assert.equal(usesLeft(v(null, 5, 9)), null); assert.equal(usesLeft(v(null), o(null)), null); assert.equal(codesOverLimit(v(null, 5, 900), o(null), 1000), 0); });
test('voucher limit reached: other codes are refused', () => { const x = v(1, 1, 4); assert.deepEqual(usesLeft(x), { where: 'voucher', max: 1, used: 1, promised: 0, left: 0 }); assert.equal(codesOverLimit(x), 3); });
test('exactly enough is no warning', () => { assert.equal(codesOverLimit(v(10, 2, 10)), 0); assert.equal(codesOverLimit(v(10, 2, 10), null, 1), 1); });
test('expired codes do not count', () => { assert.equal(openCodes(v(5, 1, 6, 2)), 3); assert.equal(codesOverLimit(v(4, 1, 6, 2)), 0); });
test('offer limit: promised uses are taken, but their codes work', () => { const x = v(null, 2, 10); assert.equal(usesLeft(x, o(10, 2, 8))!.left, 0); assert.equal(codesOverLimit(x, o(10, 2, 8)), 0); assert.equal(codesOverLimit(x, o(10, 2, 8), 3), 3); });
test('the limit that is reached first is shown', () => { assert.equal(usesLeft(v(10, 1), o(5, 1))!.where, 'offer'); assert.equal(usesLeft(v(3, 1), o(50, 1))!.where, 'voucher'); });
test('a limit lowered below the uses never gives a negative number', () => { assert.equal(usesLeft(v(1, 4, 4))!.left, 0); assert.equal(codesOverLimit(v(1, 4, 4)), 0); });
