import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { exactSnapshotForExplicit, refuseExplicitItem } from '../src/lib/meals.ts';
import { logMealArgs, logWeightArgs } from '../src/routes/mcp.ts';

const item = {
  name: 'Chicken and rice',
  grams: 350,
  kcal: 520,
  fatG: 12,
  carbsG: 60,
  proteinG: 42,
  fiberG: 4,
};

describe('log_meal', () => {
  it('stores agreed macros verbatim with net carbs', () => {
    const s = exactSnapshotForExplicit(item as never);
    assert.equal(s.kcal, 520);
    assert.equal(s.fatG, 12);
    assert.equal(s.carbsG, 60);
    assert.equal(s.proteinG, 42);
    assert.equal(s.netCarbsG, 56);
    assert.equal(s.sodiumMg, null);
  });

  it('refuses macros that outweigh the food', () => {
    assert.ok(refuseExplicitItem({ ...item, grams: 50 } as never));
    assert.equal(refuseExplicitItem(item as never), null);
  });

  it('accepts a mixed database and explicit plate', () => {
    const ok = logMealArgs.safeParse({
      meal: '4 PM Meal',
      items: [
        { foodId: 'fatsecret:3145844', grams: 120 },
        item,
      ],
    });
    assert.ok(ok.success);
    assert.ok(!logMealArgs.safeParse({ meal: 'lunch', items: [] }).success);
  });
});

describe('log_weight', () => {
  it('needs lb or kg', () => {
    assert.ok(logWeightArgs.safeParse({ weightLb: 190.2 }).success);
    assert.ok(logWeightArgs.safeParse({ weightKg: 86 }).success);
    assert.ok(!logWeightArgs.safeParse({}).success);
  });
});
