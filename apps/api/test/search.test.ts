import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { matchFoods, searchWords } from '@eats/shared';

describe('searchWords', () => {
  it('trims, so a trailing space changes nothing', () => {
    assert.deepEqual(searchWords('Lin '), ['Lin']);
    assert.deepEqual(searchWords('  sia vani  '), ['sia', 'vani']);
  });

  it('splits on any run of space', () => {
    assert.deepEqual(searchWords('socker \t  sia'), ['socker', 'sia']);
  });

  it('has nothing to find in nothing', () => {
    assert.deepEqual(searchWords('   '), []);
  });

  it('asks for a word once, whatever its case', () => {
    assert.deepEqual(searchWords('glass Glass utan'), ['glass', 'utan']);
  });

  it('stops at a handful of words', () => {
    assert.equal(searchWords('a b c d e f g h').length, 6);
  });
});

describe('matchFoods', () => {
  const food = (name: string, over = {}) => ({
    name,
    brand: null as string | null,
    source: 'custom' as 'custom' | 'off' | 'slv',
    kcal100g: 100,
    protein100g: 1,
    carbs100g: 1,
    fat100g: 1,
    entries: 1,
    hidden: false,
    lastLoggedOn: null as string | null,
    ...over,
  });
  const on = { useOff: true, useSlv: true };
  const names = (list: ReturnType<typeof food>[], q: string, s = on) =>
    matchFoods(list, q, s).map((f) => f.name);

  it('finds every word, in any order, in name or brand', () => {
    const list = [food('Vaniljglass utan socker', { brand: 'Sia' }), food('Glass')];
    assert.deepEqual(names(list, 'SIA vani'), ['Vaniljglass utan socker']);
  });
  it('orders as the server does', () => {
    const list = [
      food('Ägg off', { source: 'off' }),
      food('Ägg slv', { source: 'slv' }),
      food('Majonnäsägg'),
      food('Kokt ägg'),
      food('Ägg kokt'),
    ];
    assert.deepEqual(names(list, 'ägg'), [
      'Ägg kokt',
      'Kokt ägg',
      'Majonnäsägg',
      'Ägg slv',
      'Ägg off',
    ]);
  });
  it('leaves out what is hidden, switched off or empty', () => {
    const zero = { kcal100g: 0, protein100g: 0, carbs100g: 0, fat100g: 0 };
    const list = [
      food('A hidden', { hidden: true }),
      food('A slv', { source: 'slv' }),
      food('A off unused', { source: 'off', entries: 0 }),
      food('A off used', { source: 'off' }),
      food('A off empty', { source: 'off', ...zero }),
      food('A own empty', zero),
    ];
    assert.deepEqual(names(list, 'a', { useOff: false, useSlv: false }), [
      'A own empty',
      'A off used',
    ]);
  });
  it('puts what was eaten lately first, latest first', () => {
    const list = [
      food('Bröd Pågen', { lastLoggedOn: '2026-11-01' }),
      food('Bröd Skogaholm', { lastLoggedOn: '2026-12-10' }),
      food('Bröd Fazer', { lastLoggedOn: '2026-12-01' }),
      food('Bröd'),
    ];
    assert.deepEqual(
      matchFoods(list, 'bröd', on, 20, '2026-12-12').map((f) => f.name),
      ['Bröd Skogaholm', 'Bröd Fazer', 'Bröd', 'Bröd Pågen'],
    );
  });
});
