import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ExternalUnavailableError } from '../src/lib/external.ts';
import { createUsdaClient, gtinVariants, mapUsdaFood } from '../src/lib/usda.ts';

/** A Foundation food as /food/{id} returns it: Atwater energy only, vitamin D in IU only. */
const FOUNDATION = {
  fdcId: 2346384,
  dataType: 'Foundation',
  description: 'Cheese, cottage, lowfat, 2% milkfat',
  foodNutrients: [
    { nutrient: { number: '203', unitName: 'g' }, amount: 11.8 },
    { nutrient: { number: '204', unitName: 'g' }, amount: 2.3 },
    { nutrient: { number: '205', unitName: 'g' }, amount: 4.31 },
    { nutrient: { number: '957', unitName: 'kcal' }, amount: 86 },
    { nutrient: { number: '958', unitName: 'kcal' }, amount: 84 },
    { nutrient: { number: '268', unitName: 'kJ' }, amount: 350 },
    { nutrient: { number: '307', unitName: 'mg' }, amount: 330 },
    { nutrient: { number: '324', unitName: 'IU' }, amount: 4 },
    { nutrient: { number: '301', unitName: 'mg' }, amount: 103 },
    { nutrient: { number: '2000', unitName: 'g' }, amount: 3.1 },
  ],
  foodPortions: [
    {
      amount: 1,
      measureUnit: { name: 'cup', abbreviation: 'cup' },
      modifier: '',
      gramWeight: 226,
    },
    {
      measureUnit: { name: 'undetermined' },
      portionDescription: 'Quantity not specified',
      gramWeight: 113,
    },
  ],
};

/** A Branded hit as /foods/search returns it (nutrients per 100 g, captured 2026-12-13). */
const BRANDED_HIT = {
  fdcId: 2102157,
  dataType: 'Branded',
  description: 'COTTAGE CHEESE',
  brandOwner: 'Supervalu, Inc.',
  brandName: 'ESSENTIAL EVERYDAY',
  gtinUpc: '041303024942',
  servingSize: 113,
  servingSizeUnit: 'g',
  householdServingFullText: '0.5 cup',
  foodNutrients: [
    { nutrientNumber: '203', unitName: 'G', value: 10.6 },
    { nutrientNumber: '204', unitName: 'G', value: 0 },
    { nutrientNumber: '205', unitName: 'G', value: 3.54 },
    { nutrientNumber: '208', unitName: 'KCAL', value: 62 },
    { nutrientNumber: '269', unitName: 'G', value: 2.65 },
    { nutrientNumber: '307', unitName: 'MG', value: 354 },
    { nutrientNumber: '601', unitName: 'MG', value: 4 },
    { nutrientNumber: '328', unitName: 'UG', value: 0.1 },
    { nutrientNumber: '303', unitName: 'MG', value: 0 },
    { nutrientNumber: '539', unitName: 'G', value: 0 },
  ],
};

describe('mapUsdaFood', () => {
  it('maps a Foundation food by nutrient number, Atwater energy when 208 is missing', () => {
    const f = mapUsdaFood(FOUNDATION);
    assert.ok(f);
    assert.equal(f.source, 'usda');
    assert.equal(f.sourceId, '2346384');
    assert.equal(f.brand, null);
    assert.equal(f.barcode, null);
    assert.equal(f.gramsUnknown, false);
    assert.equal(f.per100g.kcal100g, 84, 'Atwater specific (958) before general (957)');
    assert.equal(f.per100g.fat100g, 2.3);
    assert.equal(f.per100g.carbs100g, 4.31);
    assert.equal(f.per100g.protein100g, 11.8);
    assert.equal(f.per100g.sodiumMg100g, 330);
    assert.equal(f.per100g.vitaminDMcg100g, 0.1, '4 IU is 0.1 mcg');
    assert.equal(f.per100g.calciumMg100g, 103);
    assert.equal(f.per100g.sugars100g, 3.1, 'total sugars from 2000 when 269 is absent');
    assert.equal(f.per100g.fiber100g, null, 'absent is unknown, not 0');
    assert.deepEqual(f.servings, [{ label: '1 cup', grams: 226 }], 'no "Quantity not specified"');
  });

  it('maps a Branded search hit: per 100 g values, label serving, GTIN, tidy case', () => {
    const f = mapUsdaFood(BRANDED_HIT);
    assert.ok(f);
    assert.equal(f.name, 'Cottage Cheese');
    assert.equal(f.brand, 'Essential Everyday');
    assert.equal(f.barcode, '041303024942');
    assert.deepEqual(
      [f.per100g.kcal100g, f.per100g.fat100g, f.per100g.carbs100g, f.per100g.protein100g],
      [62, 0, 3.54, 10.6],
    );
    assert.equal(f.per100g.sodiumMg100g, 354);
    assert.equal(f.per100g.cholesterolMg100g, 4);
    assert.equal(f.per100g.vitaminDMcg100g, 0.1);
    assert.equal(f.per100g.addedSugars100g, 0);
    assert.equal(f.per100g.potassiumMg100g, null);
    assert.deepEqual(f.servings, [{ label: '0.5 cup', grams: 113 }]);
  });

  it('takes ml servings as grams and names an unnamed one "1 serving"', () => {
    const f = mapUsdaFood({
      ...BRANDED_HIT,
      servingSize: 240,
      servingSizeUnit: 'MLT',
      householdServingFullText: '',
    });
    assert.deepEqual(f?.servings, [{ label: '1 serving', grams: 240 }]);
  });

  it('refuses a food missing a macro, or with an impossible one', () => {
    const noProtein = {
      ...BRANDED_HIT,
      foodNutrients: BRANDED_HIT.foodNutrients.filter((n) => n.nutrientNumber !== '203'),
    };
    assert.equal(mapUsdaFood(noProtein), null);
    const absurd = {
      ...BRANDED_HIT,
      foodNutrients: [
        ...BRANDED_HIT.foodNutrients.filter((n) => n.nutrientNumber !== '208'),
        { nutrientNumber: '208', unitName: 'KCAL', value: 2500 },
      ],
    };
    assert.equal(mapUsdaFood(absurd), null);
  });
});

describe('gtinVariants', () => {
  it('tries the code as given and its 12-, 13- and 14-digit forms', () => {
    assert.deepEqual(gtinVariants('41303024942'), [
      '41303024942',
      '041303024942',
      '0041303024942',
      '00041303024942',
    ]);
    assert.deepEqual(gtinVariants('0041303024942'), [
      '0041303024942',
      '041303024942',
      '00041303024942',
    ]);
  });
});

/** A fetch that records requests and answers from a function. */
function fakeFetch(answer: (url: string, body: unknown) => unknown, status = 200) {
  const calls: { url: string; headers: Record<string, string>; body: unknown }[] = [];
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url: String(url), headers: init?.headers as Record<string, string>, body });
    return new Response(JSON.stringify(answer(String(url), body)), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

describe('usda client', () => {
  it('sends the key in the X-Api-Key header, never in the URL', async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({ foods: [BRANDED_HIT] }));
    const c = createUsdaClient({ apiKey: 'secret-key', fetchImpl });
    const hits = await c.search('cottage cheese', 10);
    assert.equal(hits.length, 1);
    assert.equal(calls[0]!.headers['X-Api-Key'], 'secret-key');
    assert.ok(!calls[0]!.url.includes('secret-key'));
    assert.deepEqual((calls[0]!.body as { dataType: string[] }).dataType, [
      'Foundation',
      'SR Legacy',
      'Survey (FNDDS)',
      'Branded',
    ]);
  });

  it('caches a search for a while, so a repeat costs no call', async () => {
    let now = 0;
    const { fetchImpl, calls } = fakeFetch(() => ({ foods: [BRANDED_HIT] }));
    const c = createUsdaClient({ apiKey: 'k', fetchImpl, now: () => now });
    await c.search('Cottage cheese');
    await c.search('cottage cheese ');
    assert.equal(calls.length, 1);
    now += 11 * 60_000;
    await c.search('cottage cheese');
    assert.equal(calls.length, 2, 'asked again once the cache has aged out');
  });

  it('finds a barcode by exact GTIN only, whatever its leading zeros', async () => {
    const near = { ...BRANDED_HIT, fdcId: 1, gtinUpc: '041303024943' };
    const { fetchImpl, calls } = fakeFetch((_, body) =>
      (body as { query: string }).query === '0041303024942'
        ? { foods: [near, BRANDED_HIT] }
        : { foods: [near] },
    );
    const c = createUsdaClient({ apiKey: 'k', fetchImpl });
    const f = await c.byBarcode('41303024942');
    assert.equal(f?.sourceId, '2102157');
    assert.deepEqual(
      calls.map((x) => (x.body as { query: string }).query),
      ['41303024942', '041303024942', '0041303024942', '00041303024942'],
      'queries GTIN variants concurrently and returns exact match',
    );
    assert.deepEqual((calls[0]!.body as { dataType: string[] }).dataType, ['Branded']);
  });

  it('rejects a near miss and remembers the miss briefly', async () => {
    const near = { ...BRANDED_HIT, gtinUpc: '041303024943' };
    const { fetchImpl, calls } = fakeFetch(() => ({ foods: [near] }));
    const c = createUsdaClient({ apiKey: 'k', fetchImpl });
    assert.equal(await c.byBarcode('041303024942'), null);
    const asked = calls.length;
    assert.equal(await c.byBarcode('041303024942'), null);
    assert.equal(calls.length, asked, 'the miss was cached');
  });

  it('returns null for an unknown fdcId and throws unavailable on an outage', async () => {
    const missing = createUsdaClient({ apiKey: 'k', fetchImpl: fakeFetch(() => ({}), 404).fetchImpl });
    assert.equal(await missing.food('123'), null);
    const down = createUsdaClient({ apiKey: 'k', fetchImpl: fakeFetch(() => ({}), 503).fetchImpl });
    await assert.rejects(down.search('x'), ExternalUnavailableError);
  });
});
