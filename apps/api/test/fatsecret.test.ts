import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ExternalUnavailableError } from '../src/lib/external.ts';
import { createFatSecretClient, mapFatSecretFood } from '../src/lib/fatsecret.ts';

/** food.get.v4 shapes captured from the live API on 2026-12-13. */
const CHICK_FIL_A = {
  food_id: '68721802',
  food_name: 'Chick-fil-A Chicken Sandwich',
  brand_name: 'Chick-fil-A',
  food_type: 'Brand',
  servings: {
    serving: [
      {
        serving_id: '56235595',
        serving_description: '1 serving',
        metric_serving_amount: '183.000',
        metric_serving_unit: 'g',
        number_of_units: '1.000',
        measurement_description: 'serving',
        calories: '420',
        carbohydrate: '41.00',
        protein: '29.00',
        fat: '18.00',
        saturated_fat: '3.500',
        trans_fat: '0',
        cholesterol: '70',
        sodium: '1460',
        fiber: '1.0',
        sugar: '6.00',
      },
    ],
  },
};

/** One serving, no metric weight: the Big Mac. */
const BIG_MAC = {
  food_id: '3145844',
  food_name: 'Big Mac',
  brand_name: "McDonald's",
  food_type: 'Brand',
  servings: {
    serving: {
      serving_id: '3061678',
      serving_description: '1 serving',
      number_of_units: '1.000',
      measurement_description: 'serving',
      calories: '580',
      carbohydrate: '45.00',
      protein: '25.00',
      fat: '34.00',
      saturated_fat: '11.000',
      trans_fat: '1.000',
      cholesterol: '85',
      sodium: '1060',
      potassium: '370',
      fiber: '3.0',
      sugar: '7.00',
      added_sugars: '5.00',
      vitamin_d: '0',
      calcium: '120',
      iron: '4.00',
    },
  },
};

/** A generic food with several metric servings, the first "100 g". */
const COTTAGE = {
  food_id: '33692',
  food_name: 'Cottage Cheese',
  food_type: 'Generic',
  servings: {
    serving: [
      {
        serving_description: '100 g',
        metric_serving_amount: '100.000',
        metric_serving_unit: 'g',
        calories: '103',
        carbohydrate: '2.68',
        protein: '12.49',
        fat: '4.51',
        sodium: '405',
        calcium: '60',
        iron: '0.14',
      },
      {
        serving_description: '1 cup, small curd (not packed)',
        metric_serving_amount: '225.000',
        metric_serving_unit: 'g',
        calories: '232',
        carbohydrate: '6.03',
        protein: '28.10',
        fat: '10.15',
      },
      {
        serving_description: '1 tbsp',
        calories: '13',
        carbohydrate: '0.34',
        protein: '1.56',
        fat: '0.56',
      },
    ],
  },
};

describe('mapFatSecretFood', () => {
  it('turns a serving with a metric weight into per 100 g, and keeps it as a portion', () => {
    const f = mapFatSecretFood(CHICK_FIL_A);
    assert.ok(f);
    assert.equal(f.source, 'fatsecret');
    assert.equal(f.sourceId, '68721802');
    assert.equal(f.brand, 'Chick-fil-A');
    assert.equal(f.gramsUnknown, false);
    assert.equal(f.per100g.kcal100g, Math.round((420 * 100) / 183));
    assert.equal(f.per100g.fat100g, 9.84);
    assert.equal(f.per100g.carbs100g, 22.4);
    assert.equal(f.per100g.protein100g, 15.85);
    assert.equal(f.per100g.sodiumMg100g, 797.81, 'mg stays mg');
    assert.equal(f.per100g.cholesterolMg100g, 38.25);
    assert.equal(f.per100g.potassiumMg100g, null, 'left out is unknown');
    assert.deepEqual(f.servings, [{ label: '1 serving', grams: 183 }]);
  });

  it('stores a food with no metric weight as grams-unknown on a nominal 100 g', () => {
    const f = mapFatSecretFood(BIG_MAC);
    assert.ok(f);
    assert.equal(f.gramsUnknown, true);
    assert.deepEqual(
      [f.per100g.kcal100g, f.per100g.fat100g, f.per100g.carbs100g, f.per100g.protein100g],
      [580, 34, 45, 25],
      "one serving's values, unscaled",
    );
    assert.equal(f.per100g.calciumMg100g, 120, 'v4 calcium is mg, not %DV');
    assert.equal(f.per100g.ironMg100g, 4);
    assert.equal(f.per100g.vitaminDMcg100g, 0);
    assert.equal(f.per100g.addedSugars100g, 5);
    assert.deepEqual(f.servings, [{ label: '1 serving', grams: 100 }]);
  });

  it('allows a grams-unknown meal over per-100 g limits', () => {
    const meal = {
      ...BIG_MAC,
      servings: { serving: { ...BIG_MAC.servings.serving, calories: '1170', carbohydrate: '158' } },
    };
    const f = mapFatSecretFood(meal);
    assert.equal(f?.per100g.kcal100g, 1170);
    assert.equal(f?.per100g.carbs100g, 158);
  });

  it('prefers the default serving, lists every weighed portion but plain weights', () => {
    const f = mapFatSecretFood(COTTAGE);
    assert.ok(f);
    assert.equal(f.brand, null);
    assert.equal(f.per100g.kcal100g, 103);
    assert.equal(f.per100g.protein100g, 12.49);
    assert.deepEqual(f.servings, [{ label: '1 cup, small curd (not packed)', grams: 225 }]);

    const withDefault = {
      ...COTTAGE,
      servings: {
        serving: [COTTAGE.servings.serving[0], { ...COTTAGE.servings.serving[1], is_default: '1' }],
      },
    };
    assert.equal(mapFatSecretFood(withDefault)?.per100g.kcal100g, Math.round(23200 / 225));
  });

  it('converts an oz serving to grams', () => {
    const milk = {
      food_id: '140430504',
      food_name: '2% Reduced Fat Milk',
      brand_name: 'Fairlife',
      servings: {
        serving: {
          serving_description: '1 cup',
          metric_serving_amount: '8.000',
          metric_serving_unit: 'oz',
          calories: '120',
          carbohydrate: '6.00',
          protein: '13.00',
          fat: '4.50',
          vitamin_d: '5',
          calcium: '380',
        },
      },
    };
    const f = mapFatSecretFood(milk);
    assert.ok(f);
    assert.equal(f.gramsUnknown, false);
    assert.deepEqual(f.servings, [{ label: '1 cup', grams: 226.8 }]);
    assert.equal(f.per100g.kcal100g, 53);
    assert.equal(f.per100g.vitaminDMcg100g, 2.2, 'v4 vitamin D is mcg');
  });
});

/** A fake FatSecret: token endpoint plus server.api answering by method. */
function fakeFatSecret(api: (params: URLSearchParams) => unknown, expiresIn = 86400) {
  const calls = { token: 0, api: 0 };
  const fetchImpl = (async (url: string | URL) => {
    const u = new URL(String(url));
    if (u.hostname === 'oauth.fatsecret.com') {
      calls.token++;
      return Response.json({ access_token: `t${calls.token}`, expires_in: expiresIn });
    }
    calls.api++;
    return Response.json(api(u.searchParams));
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

describe('fatsecret client', () => {
  it('caches the token until shortly before it expires', async () => {
    let now = 0;
    const { fetchImpl, calls } = fakeFatSecret(() => ({ food: BIG_MAC }), 3600);
    const c = createFatSecretClient({ clientId: 'i', clientSecret: 's', fetchImpl, now: () => now });
    await c.food('1');
    await c.food('2');
    assert.equal(calls.token, 1, 'one token for both calls');
    now += 3600_000 - 30_000; // within the last minute
    await c.food('3');
    assert.equal(calls.token, 2, 'refreshed before it expires');
  });

  it('searches with foods.search, one result or many', async () => {
    const { fetchImpl } = fakeFatSecret((p) => {
      assert.equal(p.get('method'), 'foods.search');
      assert.equal(p.get('format'), 'json');
      assert.equal(p.get('max_results'), '10');
      return {
        foods: {
          food: {
            food_id: '3145844',
            food_name: 'Big Mac',
            brand_name: "McDonald's",
            food_type: 'Brand',
            food_description: 'Per 1 serving - Calories: 580kcal | Fat: 34.00g',
          },
        },
      };
    });
    const c = createFatSecretClient({ clientId: 'i', clientSecret: 's', premier: false, fetchImpl });
    const hits = await c.search('big mac');
    assert.deepEqual(hits, [
      {
        source: 'fatsecret',
        sourceId: '3145844',
        name: 'Big Mac',
        brand: "McDonald's",
        summary: 'Per 1 serving - Calories: 580kcal | Fat: 34.00g',
        barcode: null,
      },
    ]);
  });

  it('treats error 21 (IP not allowlisted) as unavailable, warning once', async () => {
    const warnings: string[] = [];
    const { fetchImpl } = fakeFatSecret(() => ({
      error: { code: 21, message: 'Invalid IP address detected: 1.2.3.4' },
    }));
    const c = createFatSecretClient({
      clientId: 'i',
      clientSecret: 's',
      fetchImpl,
      warn: (m) => warnings.push(m),
    });
    await assert.rejects(c.search('a'), ExternalUnavailableError);
    await assert.rejects(c.search('b'), ExternalUnavailableError);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0]!, /allowlist/);
  });

  it('reads "invalid ID" as no such food', async () => {
    const { fetchImpl } = fakeFatSecret(() => ({ error: { code: 106, message: 'Invalid ID' } }));
    const c = createFatSecretClient({ clientId: 'i', clientSecret: 's', premier: false, fetchImpl });
    assert.equal(await c.food('999'), null);
  });
});
