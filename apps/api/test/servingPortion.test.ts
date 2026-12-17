import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  dedupeCandidates,
  matchServingPortion,
  stepPortionCount,
} from '@eats/shared';

describe('matchServingPortion', () => {
  const servings = [
    { id: 'cup', grams: 140 },
    { id: 'bag', grams: 454 },
  ];

  it('matches neat whole and half-step multiples', () => {
    assert.deepEqual(matchServingPortion(140, servings), { id: 'cup', count: '1' });
    assert.deepEqual(matchServingPortion(280, servings), { id: 'cup', count: '2' });
    assert.deepEqual(matchServingPortion(210, servings), { id: 'cup', count: '1.5' });
    assert.deepEqual(matchServingPortion(70, servings), { id: 'cup', count: '0.5' });
    assert.deepEqual(matchServingPortion(454, servings), { id: 'bag', count: '1' });
  });

  it('returns null for non-neat amounts', () => {
    assert.equal(matchServingPortion(150, servings), null);
    assert.equal(matchServingPortion(100, servings), null);
    assert.equal(matchServingPortion(0, servings), null);
    assert.equal(matchServingPortion(140, []), null);
  });
});

describe('stepPortionCount', () => {
  it('steps up and down cleanly with half-step floor', () => {
    assert.equal(stepPortionCount(1, 1), 2);
    assert.equal(stepPortionCount(2, 1), 3);
    assert.equal(stepPortionCount(0.5, 1), 1);
    assert.equal(stepPortionCount(1.5, 1), 2);
    assert.equal(stepPortionCount(2, -1), 1);
    assert.equal(stepPortionCount(1.5, -1), 1);
    assert.equal(stepPortionCount(1, -1), 0.5);
    assert.equal(stepPortionCount(0.5, -1), 0.5);
  });
});

describe('dedupeCandidates with originalName', () => {
  it('drops external hits matching a renamed local food originalName', () => {
    const kept = dedupeCandidates({
      local: [
        {
          name: 'Canned Chicken',
          originalName: 'Kirkland Signature Chunk Chicken Breast',
          brand: 'Kirkland Signature',
          source: 'fatsecret',
          sourceId: 'fs-1',
          barcode: null,
        },
      ],
      usda: [
        {
          name: 'Kirkland Signature Chunk Chicken Breast',
          brand: 'Kirkland Signature',
          sourceId: 'usda-99',
        },
      ],
      fatsecret: [],
      off: [],
    });
    assert.equal(kept.usda.length, 0);
  });
});
