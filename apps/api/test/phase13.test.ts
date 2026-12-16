import {
  densityForFood,
  inferFoodIconCategory,
  inferFoodState,
  inferSugarAlcoholFactor,
  inputUnitToGrams,
  parseStrictNumber,
  snapshotNutrients,
} from '@eats/shared';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { assertTestDatabaseUrl } from './test-db.ts';

describe('Phase 13 — separate _test database guard (WS9)', () => {
  it('accepts database names ending in _test and refuses production DB names', () => {
    assert.equal(
      assertTestDatabaseUrl('postgres://user:pass@localhost:5432/calories_test'),
      'postgres://user:pass@localhost:5432/calories_test',
    );
    assert.throws(
      () => assertTestDatabaseUrl('postgres://user:pass@localhost:5432/calories'),
      /must end in "_test"/i,
    );
  });
});

describe('Phase 13 — strict numeric parsing (WS8)', () => {
  it('parses integers, decimals, thousands separators, fractions, and mixed numbers', () => {
    assert.equal(parseStrictNumber('120'), 120);
    assert.equal(parseStrictNumber('12.5'), 12.5);
    assert.equal(parseStrictNumber('.5'), 0.5);
    assert.equal(parseStrictNumber('1,000'), 1000);
    assert.equal(parseStrictNumber('2,415.5'), 2415.5);
    assert.equal(parseStrictNumber('1/2'), 0.5);
    assert.equal(parseStrictNumber('3/4'), 0.75);
    assert.equal(parseStrictNumber('1 1/2'), 1.5);
  });

  it('rejects malformed strings instead of silently truncating', () => {
    assert.ok(Number.isNaN(parseStrictNumber('')));
    assert.ok(Number.isNaN(parseStrictNumber('1/2abc')));
    assert.ok(Number.isNaN(parseStrictNumber('1,2')));
    assert.ok(Number.isNaN(parseStrictNumber('1/0')));
    assert.ok(Number.isNaN(parseStrictNumber('12..3')));
  });
});

describe('Phase 13 — food icon categories, states, density, and label calories (WS1 & WS3)', () => {
  it('infers clean icon categories so no food row is ever blank', () => {
    assert.equal(inferFoodIconCategory('Banana'), 'fruit');
    assert.equal(inferFoodIconCategory('Chicken Breast, Grilled'), 'poultry');
    assert.equal(inferFoodIconCategory('Cottage Cheese 2%'), 'dairy');
    assert.equal(inferFoodIconCategory('Atlantic Salmon'), 'seafood');
    assert.equal(inferFoodIconCategory('Large Egg'), 'egg');
    assert.equal(inferFoodIconCategory('Olive Oil'), 'condiment');
    assert.equal(inferFoodIconCategory('Mystery Item XYZ'), 'other');
  });

  it('infers raw/cooked/drained preparation states', () => {
    assert.equal(inferFoodState('Chicken Breast, Raw'), 'raw');
    assert.equal(inferFoodState('Ground Beef, Cooked'), 'cooked');
    assert.equal(inferFoodState('Canned Tuna, Drained'), 'drained');
    assert.equal(inferFoodState('Banana'), null);
  });

  it('applies density for honey and olive oil in mL input conversion', () => {
    assert.equal(densityForFood('Raw Honey'), 1.42);
    assert.equal(densityForFood('Extra Virgin Olive Oil'), 0.91);
    assert.equal(inputUnitToGrams('ml', 100, 0, densityForFood('Raw Honey')), 142);
    assert.equal(inputUnitToGrams('ml', 100, 0, densityForFood('Olive Oil')), 91);
  });

  it('infers sugar alcohol factor for erythritol vs maltitol', () => {
    assert.equal(inferSugarAlcoholFactor('Swerve Granular Erythritol'), 1);
    assert.equal(inferSugarAlcoholFactor('Sugar Free Chocolate (Maltitol)'), 0.5);
    assert.equal(inferSugarAlcoholFactor('Banana'), null);
  });

  it('uses label calories directly with zero fiber subtraction while keeping net carbs net', () => {
    const snap = snapshotNutrients(
      {
        kcal100g: 389,
        fat100g: 6.9,
        carbs100g: 66.3,
        protein100g: 16.9,
        fiber100g: 10.6,
      },
      100,
    );
    assert.equal(snap.kcal, 389);
    assert.equal(snap.netCarbsG, 55.7);
  });
});
