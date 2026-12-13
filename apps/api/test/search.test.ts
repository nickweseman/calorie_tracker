import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { dedupeCandidates, formatAmount, matchFoods, searchWords } from '@eats/shared';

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
    source: 'custom' as 'custom' | 'usda' | 'fatsecret' | 'off',
    kcal100g: 100,
    protein100g: 1,
    carbs100g: 1,
    fat100g: 1,
    entries: 1,
    hidden: false,
    lastLoggedOn: null as string | null,
    ...over,
  });
  const on = { useOff: true };
  const names = (list: ReturnType<typeof food>[], q: string, s = on) =>
    matchFoods(list, q, s).map((f) => f.name);

  it('finds every word, in any order, in name or brand', () => {
    const list = [food('Vaniljglass utan socker', { brand: 'Sia' }), food('Glass')];
    assert.deepEqual(names(list, 'SIA vani'), ['Vaniljglass utan socker']);
  });
  it('orders as the server does', () => {
    const list = [
      food('Ägg off', { source: 'off' }),
      food('Majonnäsägg'),
      food('Kokt ägg'),
      food('Ägg kokt'),
    ];
    assert.deepEqual(names(list, 'ägg'), [
      'Ägg kokt',
      'Kokt ägg',
      'Majonnäsägg',
      'Ägg off',
    ]);
  });
  it('leaves out what is hidden, switched off or empty', () => {
    const zero = { kcal100g: 0, protein100g: 0, carbs100g: 0, fat100g: 0 };
    const list = [
      food('A hidden', { hidden: true }),
      food('A off unused', { source: 'off', entries: 0 }),
      food('A off used', { source: 'off' }),
      food('A off empty', { source: 'off', ...zero }),
      food('A own empty', zero),
    ];
    assert.deepEqual(names(list, 'a', { useOff: false }), [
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

describe('ranking across sources', () => {
  const food = (name: string, source: 'custom' | 'usda' | 'fatsecret' | 'off') => ({
    name,
    brand: null as string | null,
    source,
    kcal100g: 100,
    protein100g: 1,
    carbs100g: 1,
    fat100g: 1,
    entries: 0,
    hidden: false,
    lastLoggedOn: null as string | null,
  });

  it('puts your own foods first, then FatSecret, then USDA, then Open Food Facts', () => {
    const list = [
      food('Cottage cheese off', 'off'),
      food('Cottage cheese fs', 'fatsecret'),
      food('Cottage cheese usda', 'usda'),
      food('Cottage cheese mine', 'custom'),
    ];
    assert.deepEqual(
      matchFoods(list, 'cottage', { useOff: true }).map((f) => f.source),
      ['custom', 'fatsecret', 'usda', 'off'],
    );
  });

  it('leaves out a switched-off source unless the food was used', () => {
    const list = [
      food('Big Mac', 'fatsecret'),
      { ...food('Big Mac used', 'fatsecret'), entries: 2 },
      food('Big Mac usda', 'usda'),
    ];
    assert.deepEqual(
      matchFoods(list, 'big mac', { useOff: true, useFatsecret: false, useUsda: true }).map(
        (f) => f.name,
      ),
      ['Big Mac used', 'Big Mac usda'],
    );
  });
});

describe('dedupeCandidates', () => {
  const ext = (source: 'usda' | 'fatsecret', sourceId: string, name: string, brand: string | null = null, barcode: string | null = null) => ({
    source,
    sourceId,
    name,
    brand,
    summary: null,
    barcode,
  });
  const off = (barcode: string, name: string, brand: string | null = null) => ({ barcode, name, brand });

  it('drops hits already held here, by source id', () => {
    const r = dedupeCandidates({
      local: [{ name: 'Cottage Cheese', brand: 'Daisy', source: 'usda', sourceId: '1', barcode: null }],
      usda: [ext('usda', '1', 'Cottage Cheese', 'Daisy'), ext('usda', '2', 'Cottage Cheese', 'Good Culture')],
      fatsecret: [],
      off: [],
    });
    assert.deepEqual(r.usda.map((c) => c.sourceId), ['2']);
  });

  it('keeps the higher-ranked copy of the same name and brand', () => {
    const r = dedupeCandidates({
      local: [],
      usda: [
        ext('usda', '1', 'COTTAGE CHEESE', 'Daisy'),
        ext('usda', '2', 'Cottage cheese', 'DAISY'),
        ext('usda', '3', 'Greek Yogurt', 'Fage'),
      ],
      fatsecret: [ext('fatsecret', '9', 'Cottage Cheese', 'Daisy'), ext('fatsecret', '8', 'Big Mac', "McDonald's")],
      off: [off('123', 'Cottage-cheese', 'Daisy'), off('456', 'Skyr')],
    });
    assert.deepEqual(r.fatsecret.map((c) => c.sourceId), ['9', '8'], 'FatSecret outranks USDA');
    assert.deepEqual(r.usda.map((c) => c.sourceId), ['3'], 'USDA drops duplicates claimed by FatSecret');
    assert.deepEqual(r.off.map((c) => c.barcode), ['456'], 'and both outrank Open Food Facts');
  });

  it('drops an Open Food Facts hit whose barcode USDA or a held food has, leading zeros aside', () => {
    const r = dedupeCandidates({
      local: [{ name: 'Mine', brand: null, source: 'custom', sourceId: null, barcode: '0070852524016' }],
      usda: [ext('usda', '1', 'Cottage Cheese', 'Supervalu', '041303024942')],
      fatsecret: [],
      off: [off('0041303024942', 'Hüttenkäse'), off('70852524016', 'Other'), off('111', 'Kept')],
    });
    assert.deepEqual(r.off.map((c) => c.name), ['Kept']);
  });

  it('drops what this user has put away', () => {
    const r = dedupeCandidates({
      local: [],
      hidden: { refs: new Set(['fatsecret:8']), barcodes: new Set(['111']) },
      usda: [],
      fatsecret: [ext('fatsecret', '8', 'Big Mac', "McDonald's")],
      off: [off('111', 'Gone'), off('222', 'Kept')],
    });
    assert.equal(r.fatsecret.length, 0);
    assert.deepEqual(r.off.map((c) => c.name), ['Kept']);
  });
});

describe('formatAmount', () => {
  it('says grams, or servings when the weight is unknown', () => {
    assert.equal(formatAmount(150), '150 g');
    assert.equal(formatAmount(100, true), '1 serving');
    assert.equal(formatAmount(150, true), '1.5 servings');
  });
});
