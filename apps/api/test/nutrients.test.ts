import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  adjustedKcal,
  DETAIL_KEYS,
  MACRO_KEYS,
  missingNutrients,
  netCarbs,
  NUTRIENT_KEYS,
  per100gNutrients,
  scaleNutrients,
  snapshotNutrients,
  sumNutrients,
  type NutrientsWithNet,
} from '@eats/shared';

/** A protein bar: label with fiber and erythritol, no vitamin data. */
const BAR = {
  kcal100g: 350,
  fat100g: 15,
  carbs100g: 40,
  protein100g: 33,
  fiber100g: 20,
  sugarAlcohols100g: 10,
  sodiumMg100g: 400,
};

const entry = (over: Partial<NutrientsWithNet>): NutrientsWithNet => ({
  ...per100gNutrients({ kcal100g: 0, fat100g: 0, carbs100g: 0, protein100g: 0 }),
  netCarbsG: 0,
  ...over,
});

describe('the nutrient list', () => {
  it('leads with calories, fat, carbs, protein', () => {
    assert.deepEqual(MACRO_KEYS, ['kcal', 'fatG', 'carbsG', 'proteinG']);
    assert.deepEqual(NUTRIENT_KEYS.slice(0, 4), MACRO_KEYS);
    assert.equal(NUTRIENT_KEYS.at(-1), 'netCarbsG');
    assert.ok(DETAIL_KEYS.includes('alluloseG'));
  });
});

describe('scaleNutrients', () => {
  it('scales known values and keeps unknown ones unknown', () => {
    const per100 = per100gNutrients(BAR);
    assert.equal(per100.vitaminDMcg, null);
    const r = scaleNutrients(per100, 60);
    assert.equal(r.kcal, 210);
    assert.equal(r.fiberG, 12);
    assert.equal(r.sodiumMg, 240);
    assert.equal(r.vitaminDMcg, null, 'unknown must not become 0');
    assert.equal(r.alluloseG, null);
  });

  it('returns keys in the canonical order', () => {
    const r = scaleNutrients({ proteinG: 10, kcal: 100, carbsG: 5, fatG: 2 }, 50);
    assert.deepEqual(Object.keys(r), ['kcal', 'fatG', 'carbsG', 'proteinG']);
  });
});

describe('netCarbs', () => {
  it('subtracts fiber and allulose', () => {
    assert.equal(netCarbs({ carbsG: 42, fiberG: 6, alluloseG: 5 }), 31);
  });

  it('counts unknown fiber, allulose and sugar alcohols as 0', () => {
    assert.equal(netCarbs({ carbsG: 42, fiberG: null, alluloseG: null }), 42);
    assert.equal(netCarbs({ carbsG: 42 }), 42);
  });

  it('subtracts sugar alcohols only by the factor', () => {
    const n = { carbsG: 40, fiberG: 20, sugarAlcoholsG: 10 };
    assert.equal(netCarbs(n), 20, 'factor 0 (the default) subtracts none');
    assert.equal(netCarbs(n, 1), 10, 'factor 1 subtracts all (erythritol)');
    assert.equal(netCarbs(n, 0.5), 15);
  });

  it('never goes below zero', () => {
    assert.equal(netCarbs({ carbsG: 5, fiberG: 4, alluloseG: 3 }), 0);
  });
});

describe('adjustedKcal (smart fiber/allulose calorie cap)', () => {
  it('leaves foods with no fiber/allulose unchanged', () => {
    assert.equal(
      adjustedKcal({ kcal: 143, fatG: 9.5, carbsG: 0.7, proteinG: 12.6 }),
      143,
    );
  });

  it('returns label calories unchanged (fiber adjustment removed in Phase 13 WS3)', () => {
    assert.equal(
      adjustedKcal({
        kcal: 389,
        fatG: 6.9,
        carbsG: 66.3,
        fiberG: 10.6,
        proteinG: 16.9,
      }),
      389,
    );
    assert.equal(
      adjustedKcal({
        kcal: 70,
        fatG: 2.5,
        carbsG: 19,
        fiberG: 15,
        proteinG: 5,
      }),
      70,
    );
    assert.equal(
      adjustedKcal({ kcal: 20, fatG: 0, carbsG: 5, fiberG: 5, proteinG: 0 }),
      20,
    );
  });
});

describe('snapshotNutrients', () => {
  it('scales everything with label calories and net carbs at the food factor', () => {
    const s = snapshotNutrients({ ...BAR, sugarAlcoholFactor: 1 }, 50);
    assert.equal(s.carbsG, 20);
    assert.equal(s.netCarbsG, 5); // (40 - 20 - 10) / 2
    assert.equal(s.kcal, 175); // label calories: 350 / 2
    assert.equal(s.ironMg, null);
    assert.deepEqual(Object.keys(s), [...NUTRIENT_KEYS]);
  });
});

describe('sumNutrients', () => {
  it('sums known values and stays null when nobody knew', () => {
    const total = sumNutrients([
      entry({ kcal: 100, sodiumMg: 200, netCarbsG: 3 }),
      entry({ kcal: 50, sodiumMg: null, netCarbsG: 2 }),
    ]);
    assert.equal(total.kcal, 150);
    assert.equal(total.sodiumMg, 200, 'the known part');
    assert.equal(total.ironMg, null, 'no entry knew iron');
    assert.equal(total.netCarbsG, 5);
  });

  it('counts how many entries lacked each nutrient', () => {
    const missing = missingNutrients([
      entry({ sodiumMg: 200, fiberG: 1 }),
      entry({ sodiumMg: null, fiberG: 2 }),
    ]);
    assert.equal(missing.sodiumMg, 1);
    assert.equal(missing.fiberG, undefined, 'no gap, not listed');
    assert.equal(missing.ironMg, 2);
  });

  it('is zero macros and unknown details for an empty day', () => {
    const total = sumNutrients([]);
    assert.equal(total.kcal, 0);
    assert.equal(total.netCarbsG, 0);
    assert.equal(total.sodiumMg, null);
  });

  it('sums the rounded snapshots, so totals match what is displayed', () => {
    const oats = per100gNutrients({
      kcal100g: 371,
      fat100g: 6.2,
      carbs100g: 66,
      protein100g: 11,
    });
    const entries = Array.from({ length: 10 }, () => ({
      ...scaleNutrients(oats, 33.3),
      netCarbsG: 0,
    }));
    const total = sumNutrients(entries);
    assert.equal(total.kcal, 1235);
    assert.equal(total.proteinG, 37);
  });
});
