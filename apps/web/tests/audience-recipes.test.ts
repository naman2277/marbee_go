// Run: node --test apps/web/tests/audience-recipes.test.ts
// D-054 increment 6: Recommended audiences. Recipes use the workspace's own event names, lock when data is
// missing, are plain builder rows, and cards are filtered (empty / nearly everyone) and ranked by money at stake.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AUDIENCE_RECIPES, formatInr, rankRecipes, resolveRecipes, writtenRows } from '../src/lib/audience-recipes.ts';

test('recipe keys are unique and valid for the state table', () => {
  const keys = AUDIENCE_RECIPES.map((r) => r.key);
  assert.equal(new Set(keys).size, keys.length);
  for (const k of keys) assert.match(k, /^[a-z0-9_]{1,64}$/);
  assert.ok(AUDIENCE_RECIPES.length >= 20);
});

test('with no events only reach recipes are ready; the rest say what they need', () => {
  const { ready, locked } = resolveRecipes({ history: false });
  assert.deepEqual(ready.map((r) => r.recipe.goal).filter((g) => g !== 'Reach'), []);
  const cart = locked.find((l) => l.recipe.key === 'cart_abandoners_7d')!;
  assert.deepEqual(cart.missing, ['add-to-cart events', 'purchase events']);
});

test("recipes are filled in with the workspace's own event names", () => {
  const { ready, locked } = resolveRecipes({ purchase: 'order_completed', add_to_cart: 'cart_add', history: true });
  const cart = ready.find((r) => r.recipe.key === 'cart_abandoners_7d')!;
  assert.deepEqual(writtenRows(cart.filter), ['Did "cart_add" in the last 7 days', 'And did not do "order_completed" in the last 7 days']);
  const vip = ready.find((r) => r.recipe.key === 'high_value_at_risk')!;
  assert.deepEqual(writtenRows(vip.filter), ["Customer segment is Can't lose them", 'Or customer segment is At risk']);
  const wa = ready.find((r) => r.recipe.key === 'whatsapp_only')!;
  assert.deepEqual(writtenRows(wa.filter), ['Reachable on WhatsApp', 'Except reachable on Email']);
  assert.ok(locked.some((l) => l.recipe.key === 'browse_abandoners'), 'browse abandoners need product views');
  assert.ok(!ready.some((r) => r.recipe.key === 'refund_prone'));
  // Every row is a builder row the engine accepts (fields or rule rows with literal "true").
  for (const r of ready) for (const n of r.filter.children) {
    assert.equal(n.type, 'condition');
    if (n.type === 'condition' && n.left.kind === 'rule') assert.deepEqual(n.right, { kind: 'literal', value: 'true' });
  }
});

test('history-based recipes wait for purchase history even with a purchase event', () => {
  const { ready } = resolveRecipes({ purchase: 'order_completed', history: false });
  assert.ok(!ready.some((r) => r.recipe.key === 'champions'));
  assert.ok(ready.some((r) => r.recipe.key === 'repeat_buyers_90d'));
});

test('cards: drop empty, errors and nearly-everyone; money at stake first', () => {
  const { ready } = resolveRecipes({ purchase: 'p', add_to_cart: 'c', history: true });
  const pick = (k: string) => ready.find((r) => r.recipe.key === k)!;
  const set = [pick('champions'), pick('loyal'), pick('cart_abandoners_7d'), pick('never_bought'), pick('push_subscribers')];
  const ranked = rankRecipes(set, [
    { key: 'champions', ok: true, count: 40, revenue: 90000 },
    { key: 'loyal', ok: true, count: 0, revenue: null },
    { key: 'cart_abandoners_7d', ok: true, count: 120, revenue: 0 },
    { key: 'never_bought', ok: true, count: 950, revenue: null },
    { key: 'push_subscribers', ok: false },
  ], 1000);
  assert.deepEqual(ranked.map((r) => r.recipe.key), ['champions', 'cart_abandoners_7d']);
  const small = rankRecipes(set, [{ key: 'never_bought', ok: true, count: 9 }], 9);
  assert.deepEqual(small.map((r) => r.recipe.key), ['never_bought'], 'a tiny base keeps "everyone" cards');
});

test('rupees', () => {
  assert.equal(formatInr(900), '₹900');
  assert.equal(formatInr(45300), '₹45.3K');
  assert.equal(formatInr(120000), '₹1.2L');
  assert.equal(formatInr(25000000), '₹2.5Cr');
});
