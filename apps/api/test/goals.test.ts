import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  defaultGoalKind,
  goalBody,
  goalHit,
  goalHits,
  goalRemaining,
  NUTRIENT_KEYS,
  orderTargets,
  SEED_GOAL_TARGETS,
  withDefaultKinds,
} from '@eats/shared';
import { applyGoalChanges, describeGoals } from '../src/routes/mcp.ts';

describe('goal kinds', () => {
  it('makes calories, fat, carbs, sodium and the sugars limits by default', () => {
    for (const key of [
      'kcal',
      'fatG',
      'carbsG',
      'sodiumMg',
      'addedSugarsG',
      'satFatG',
      'transFatG',
      'cholesterolMg',
      'sugarsG',
      'netCarbsG',
    ] as const) {
      assert.equal(defaultGoalKind(key), 'limit', key);
    }
  });

  it('makes everything else a target', () => {
    for (const key of ['proteinG', 'fiberG', 'potassiumMg', 'vitaminDMcg'] as const) {
      assert.equal(defaultGoalKind(key), 'target', key);
    }
  });

  it('fills in missing kinds, in canonical order', () => {
    const t = withDefaultKinds({
      proteinG: { amount: 180 },
      fiberG: { amount: 30, kind: 'target' },
      kcal: { amount: 2415 },
      sodiumMg: { amount: 2300, kind: 'target' },
    });
    assert.deepEqual(Object.keys(t), ['kcal', 'proteinG', 'sodiumMg', 'fiberG']);
    assert.equal(t.kcal?.kind, 'limit');
    assert.equal(t.proteinG?.kind, 'target');
    assert.equal(t.sodiumMg?.kind, 'target', 'a chosen kind is kept');
  });
});

describe('the starting goal', () => {
  it('is 2,415 kcal, 55 g fat, 300 g carbs as limits and 180 g protein as a target', () => {
    assert.deepEqual(SEED_GOAL_TARGETS, {
      kcal: { amount: 2415, kind: 'limit' },
      fatG: { amount: 55, kind: 'limit' },
      carbsG: { amount: 300, kind: 'limit' },
      proteinG: { amount: 180, kind: 'target' },
    });
  });
});

describe('orderTargets', () => {
  it('puts calories, fat, carbs, protein first and drops unknown keys', () => {
    const t = orderTargets({
      fiberG: { amount: 30, kind: 'target' },
      proteinG: { amount: 180, kind: 'target' },
      bogus: { amount: 1, kind: 'limit' },
      netCarbsG: { amount: 50, kind: 'limit' },
      kcal: { amount: 2415, kind: 'limit' },
    });
    assert.deepEqual(Object.keys(t), ['kcal', 'proteinG', 'fiberG', 'netCarbsG']);
  });
});

describe('remaining and hit/miss', () => {
  const targets = withDefaultKinds({
    kcal: { amount: 2415 },
    proteinG: { amount: 180 },
    sodiumMg: { amount: 2300 },
  });

  it('is amount minus eaten for both kinds, unknown counting as none', () => {
    assert.deepEqual(
      goalRemaining(targets, { kcal: 2000.4, proteinG: 200, sodiumMg: null }),
      {
        kcal: 415,
        proteinG: -20,
        sodiumMg: 2300,
      },
    );
  });

  it('hits a target at or above it, a limit at or below it, and a range inside [min, max]', () => {
    assert.equal(goalHit({ amount: 180, kind: 'target' }, 180), true);
    assert.equal(goalHit({ amount: 180, kind: 'target' }, 179.9), false);
    assert.equal(goalHit({ amount: 2415, kind: 'limit' }, 2415), true);
    assert.equal(goalHit({ amount: 2415, kind: 'limit' }, 2416), false);
    assert.equal(goalHit({ min: 45, amount: 85, kind: 'range' }, 44.9), false);
    assert.equal(goalHit({ min: 45, amount: 85, kind: 'range' }, 45), true);
    assert.equal(goalHit({ min: 45, amount: 85, kind: 'range' }, 70), true);
    assert.equal(goalHit({ min: 45, amount: 85, kind: 'range' }, 85), true);
    assert.equal(goalHit({ min: 45, amount: 85, kind: 'range' }, 85.1), false);
    assert.equal(goalHit({ amount: 2300, kind: 'limit' }, null), null, 'unknown');
  });

  it('validates and describes range goals', () => {
    assert.ok(
      goalBody.safeParse({
        targets: {
          fatG: { min: 45, amount: 85, kind: 'range' },
          netCarbsG: { min: 250, amount: 350, kind: 'range' },
          proteinG: { amount: 180, kind: 'target' },
        },
      }).success,
    );
    assert.equal(
      goalBody.safeParse({
        targets: { fatG: { min: 90, amount: 85, kind: 'range' } },
      }).success,
      false,
    );
    const updated = applyGoalChanges(SEED_GOAL_TARGETS, [
      { nutrient: 'fatG', min: 45, amount: 85, kind: 'range' },
    ]);
    assert.ok(typeof updated !== 'string');
    assert.deepEqual(updated.fatG, { min: 45, amount: 85, kind: 'range' });
    const desc = describeGoals(
      { fatG: { min: 45, amount: 85, kind: 'range' } },
      { fatG: 60 },
    );
    assert.match(desc, /Fat 45–85 g \(in range, 25 g left\)/);
  });

  it('judges every goal, in canonical order', () => {
    const hits = goalHits(targets, { kcal: 2500, proteinG: 190, sodiumMg: null });
    assert.deepEqual(hits, { kcal: false, proteinG: true, sodiumMg: null });
    assert.deepEqual(Object.keys(hits), ['kcal', 'proteinG', 'sodiumMg']);
  });
});

describe('goalBody', () => {
  it('takes any nutrient, kind optional', () => {
    const ok = goalBody.safeParse({
      targets: { kcal: { amount: 2415 }, netCarbsG: { amount: 50, kind: 'limit' } },
    });
    assert.ok(ok.success);
    for (const key of NUTRIENT_KEYS) {
      assert.ok(
        goalBody.safeParse({ targets: { [key]: { amount: 600 } } }).success,
        key,
      );
    }
  });

  it('refuses no goals, unknown nutrients, nonsense amounts and kinds', () => {
    assert.equal(goalBody.safeParse({ targets: {} }).success, false);
    assert.equal(
      goalBody.safeParse({ targets: { bogus: { amount: 1 } } }).success,
      false,
    );
    assert.equal(
      goalBody.safeParse({ targets: { fatG: { amount: -1 } } }).success,
      false,
    );
    assert.equal(
      goalBody.safeParse({ targets: { fatG: { amount: 0 } } }).success,
      false,
    );
    assert.equal(
      goalBody.safeParse({ targets: { fatG: { amount: 50, kind: 'max' } } }).success,
      false,
    );
    assert.equal(
      goalBody.safeParse({ targets: { kcal: { amount: 100 } } }).success,
      false,
    );
  });
});

describe('set_goals changes', () => {
  const current = withDefaultKinds({
    kcal: { amount: 2415 },
    fatG: { amount: 55 },
    carbsG: { amount: 300 },
    proteinG: { amount: 180 },
  });

  it('changes, adds and removes goals, leaving the rest alone', () => {
    const next = applyGoalChanges(current, [
      { nutrient: 'proteinG', amount: 190 },
      { nutrient: 'fiberG', amount: 30 },
      { nutrient: 'carbsG', remove: true },
      { nutrient: 'fatG', kind: 'target' },
    ]);
    assert.notEqual(typeof next, 'string');
    assert.deepEqual(next, {
      kcal: { amount: 2415, kind: 'limit' },
      fatG: { amount: 55, kind: 'target' },
      proteinG: { amount: 190, kind: 'target' },
      fiberG: { amount: 30, kind: 'target' },
    });
  });

  it('refuses a goal with no amount, or none left at all', () => {
    assert.equal(typeof applyGoalChanges(current, [{ nutrient: 'ironMg' }]), 'string');
    assert.equal(
      typeof applyGoalChanges({ kcal: { amount: 2000, kind: 'limit' } }, [
        { nutrient: 'kcal', remove: true },
      ]),
      'string',
    );
    assert.equal(
      typeof applyGoalChanges(current, [{ nutrient: 'kcal', amount: 50 }]),
      'string',
    );
  });

  it('describes goals calories, fat, carbs, protein first, with what is left', () => {
    const text = describeGoals(current, {
      kcal: 2000,
      fatG: 60,
      carbsG: 100,
      proteinG: 150,
    });
    assert.equal(
      text,
      'Calories ≤ 2,415 kcal (415 kcal left), Fat ≤ 55 g (5 g over), ' +
        'Carbs ≤ 300 g (200 g left), Protein ≥ 180 g (30 g to go)',
    );
  });
});
