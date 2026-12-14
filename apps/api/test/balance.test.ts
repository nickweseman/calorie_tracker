import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { balanceOf, isHighProtein } from '@eats/shared';

describe('balanceOf', () => {
  it('calls protein-led food lean', () => {
    // 150 g chicken breast
    assert.equal(balanceOf({ proteinG: 35, carbsG: 0, fatG: 3 }), 'lean');
    // Kvarg
    assert.equal(balanceOf({ proteinG: 20, carbsG: 7, fatG: 0.4 }), 'lean');
  });

  it('calls fat- or carb-led food with little protein heavy', () => {
    // Crisps
    assert.equal(balanceOf({ proteinG: 3, carbsG: 25, fatG: 17 }), 'heavy');
    // White rice
    assert.equal(balanceOf({ proteinG: 4, carbsG: 45, fatG: 0.5 }), 'heavy');
    // Butter
    assert.equal(balanceOf({ proteinG: 0.1, carbsG: 0.1, fatG: 8 }), 'heavy');
  });

  it('leaves the rest mixed', () => {
    // Oats
    assert.equal(balanceOf({ proteinG: 8, carbsG: 36, fatG: 4 }), 'mixed');
  });

  it('has no opinion on almost nothing', () => {
    assert.equal(balanceOf({ proteinG: 0.3, carbsG: 0.5, fatG: 0.1 }), 'mixed');
  });
});

describe('isHighProtein (10:1 rule)', () => {
  it('is true when protein * 10 > kcal', () => {
    assert.equal(isHighProtein({ proteinG: 31, kcal: 165 }), true); // chicken breast
    assert.equal(isHighProtein({ proteinG: 15, kcal: 149 }), true);
  });

  it('is false when protein * 10 <= kcal', () => {
    assert.equal(isHighProtein({ proteinG: 15, kcal: 150 }), false); // exact boundary
    assert.equal(isHighProtein({ proteinG: 6, kcal: 72 }), false); // large egg
    assert.equal(isHighProtein({ proteinG: 1, kcal: 40 }), false); // half & half
    assert.equal(isHighProtein({ proteinG: 0, kcal: 0 }), false);
  });
});
