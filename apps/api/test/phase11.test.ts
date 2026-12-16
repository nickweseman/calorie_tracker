import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  allergenState,
  checkAvoidAllergens,
  evaluateGoalStatus,
  preferenceState,
  type GoalTarget,
} from '@eats/shared';
import {
  createFatSecretClient,
  parseFatSecretAttributes,
  parseTriState,
  toGtin13,
} from '../src/lib/fatsecret.ts';

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('Phase 11: FatSecret Premier Free client & fallback', () => {
  it('requests basic premier barcode scopes and uses v6/v3/v2 endpoints when granted', async () => {
    const urls: string[] = [];
    const bodies: string[] = [];
    const client = createFatSecretClient({
      clientId: 'id',
      clientSecret: 'sec',
      premier: true,
      fetchImpl: (async (input, init) => {
        const u = String(input);
        urls.push(u);
        if (u.includes('/connect/token')) {
          bodies.push(String(init?.body ?? ''));
          return jsonRes({
            access_token: 'tok-premier',
            expires_in: 3600,
            scope: 'barcode basic premier',
          });
        }
        if (u.includes('/foods/search/v6')) {
          return jsonRes({
            foods_search: {
              results: {
                food: [
                  {
                    food_id: '1641',
                    food_name: 'Chicken Breast',
                    food_type: 'Generic',
                    food_sub_categories: { food_sub_category: ['Chicken', 'Poultry'] },
                    servings: {
                      serving: [
                        {
                          serving_description: '100 g',
                          metric_serving_amount: '100',
                          metric_serving_unit: 'g',
                          is_default: '1',
                          calories: '195',
                          fat: '7.72',
                          carbohydrate: '0',
                          protein: '29.55',
                        },
                      ],
                    },
                  },
                ],
              },
            },
          });
        }
        if (u.includes('/food/barcode/find-by-id/v3')) {
          return jsonRes({
            food: {
              food_id: '615974',
              food_name: 'Breadcrumbs',
              brand_name: 'Progresso',
              servings: {
                serving: {
                  serving_description: '1/4 cup',
                  metric_serving_amount: '28',
                  metric_serving_unit: 'g',
                  is_default: '1',
                  calories: '100',
                  fat: '1.5',
                  carbohydrate: '19',
                  protein: '4',
                },
              },
            },
          });
        }
        if (u.includes('/food/autocomplete/v2')) {
          return jsonRes({
            suggestions: { suggestion: ['chicken', 'chicken breast', 'chick-fil-a'] },
          });
        }
        throw new Error(`Unexpected URL: ${u}`);
      }) as typeof fetch,
    });

    const st = await client.probe();
    assert.equal(st.edition, 'premier');
    assert.equal(st.barcodeEnabled, true);
    assert.equal(st.autocompleteEnabled, true);
    assert.ok(bodies[0]?.includes('basic%20premier%20barcode'));

    const hits = await client.search('chicken', 5);
    assert.equal(hits.length, 1);
    assert.ok(hits[0]!.summary?.includes('195 kcal'));
    assert.deepEqual(hits[0]!.attributes?.categories, ['Chicken', 'Poultry']);

    const bc = await client.byBarcode('041196891072');
    assert.ok(bc);
    assert.equal(bc.source, 'fatsecret');
    assert.equal(bc.sourceId, '615974');
    assert.equal(bc.barcode, '041196891072');
    assert.ok(urls.some((u) => u.includes('barcode=0041196891072')));

    const sugg = await client.autocomplete('chick', 5);
    assert.deepEqual(sugg, ['chicken', 'chicken breast', 'chick-fil-a']);
  });

  it('automatically falls back to Basic when wider scopes are refused (400 invalid_scope)', async () => {
    const warnings: string[] = [];
    const client = createFatSecretClient({
      clientId: 'id',
      clientSecret: 'sec',
      premier: true,
      warn: (m) => warnings.push(m),
      fetchImpl: (async (input, init) => {
        const u = String(input);
        if (u.includes('/connect/token')) {
          const body = String(init?.body ?? '');
          if (body.includes('premier')) {
            return jsonRes({ error: 'invalid_scope' }, 400);
          }
          return jsonRes({ access_token: 'tok-basic', expires_in: 3600, scope: 'basic' });
        }
        if (u.includes('server.api') && u.includes('method=foods.search')) {
          return jsonRes({
            foods: {
              food: {
                food_id: '3145844',
                food_name: 'Big Mac',
                brand_name: "McDonald's",
                food_description: 'Per 1 serving - Calories: 580kcal',
              },
            },
          });
        }
        throw new Error(`Unexpected URL in Basic fallback: ${u}`);
      }) as typeof fetch,
    });

    const hits = await client.search('big mac', 5);
    assert.equal(hits.length, 1);
    assert.equal(hits[0]!.name, 'Big Mac');
    assert.equal(client.status().edition, 'basic');
    assert.equal(client.status().barcodeEnabled, false);
    assert.equal(client.status().autocompleteEnabled, false);
    assert.equal(await client.byBarcode('041196891072'), null);
    assert.deepEqual(await client.autocomplete('chick'), []);
    assert.equal(warnings.length, 1);
  });

  it('degrades seamlessly to Basic on runtime missing-scope (error 14) without failing search', async () => {
    const warnings: string[] = [];
    const client = createFatSecretClient({
      clientId: 'id',
      clientSecret: 'sec',
      premier: true,
      warn: (m) => warnings.push(m),
      fetchImpl: (async (input) => {
        const u = String(input);
        if (u.includes('/connect/token')) {
          return jsonRes({
            access_token: 'tok',
            expires_in: 3600,
            scope: 'basic premier barcode',
          });
        }
        if (u.includes('/foods/search/v6')) {
          return jsonRes({ error: { code: 14, message: 'Missing scope: premier' } });
        }
        if (u.includes('server.api') && u.includes('method=foods.search')) {
          return jsonRes({
            foods: {
              food: {
                food_id: '100',
                food_name: 'Oats',
                food_description: 'Per 100g - Calories: 389kcal',
              },
            },
          });
        }
        throw new Error(`Unexpected URL: ${u}`);
      }) as typeof fetch,
    });

    const hits = await client.search('oats', 5);
    assert.equal(hits.length, 1);
    assert.equal(hits[0]!.name, 'Oats');
    assert.equal(client.status().edition, 'basic');
    assert.equal(warnings.length, 1);
  });

  it('respects premier: false feature flag immediately', async () => {
    let requestedScope = '';
    const client = createFatSecretClient({
      clientId: 'id',
      clientSecret: 'sec',
      premier: false,
      fetchImpl: (async (input, init) => {
        const u = String(input);
        if (u.includes('/connect/token')) {
          requestedScope = String(init?.body ?? '');
          return jsonRes({ access_token: 'tok-basic', expires_in: 3600, scope: 'basic' });
        }
        throw new Error(`Should not call ${u}`);
      }) as typeof fetch,
    });

    const st = await client.probe();
    assert.equal(st.edition, 'basic');
    assert.equal(st.premierFlag, false);
    assert.equal(requestedScope, 'grant_type=client_credentials&scope=basic');
    assert.equal(await client.byBarcode('041196891072'), null);
    assert.deepEqual(await client.autocomplete('chick'), []);
  });

  it('normalizes UPC/EAN barcodes to GTIN-13', () => {
    assert.equal(toGtin13('041196891072'), '0041196891072');
    assert.equal(toGtin13('0041196891072'), '0041196891072');
    assert.equal(toGtin13('41196891'), '0000041196891');
  });
});

describe('Phase 11: Enriched food attributes & tri-state allergen safety', () => {
  it('parses images, strictly tri-state allergens/preferences, categories, form, and tags', () => {
    assert.equal(parseTriState('1'), 'yes');
    assert.equal(parseTriState('0'), 'no');
    assert.equal(parseTriState('-1'), 'unknown');
    assert.equal(parseTriState(undefined), 'unknown');

    const attrs = parseFatSecretAttributes({
      food_images: {
        food_image: [
          { image_url: 'https://m.ftscrt.com/food/72x72/test.png', image_type: '0' },
          { image_url: 'https://m.ftscrt.com/food/400x400/test.png', image_type: '1' },
        ],
      },
      food_attributes: {
        allergens: {
          allergen: [
            { name: 'Peanuts', value: '1' },
            { name: 'Milk', value: '0' },
            { name: 'Nuts', value: '-1' },
          ],
        },
        preferences: {
          preference: [
            { name: 'Vegetarian', value: '1' },
            { name: 'Vegan', value: '-1' },
          ],
        },
      },
      food_classification: {
        level_1: 'Nuts and Seeds',
        level_2: 'Nut Butters',
        food_form: 'Solid',
      },
      food_sub_categories: { food_sub_category: ['Spreads'] },
      nutrient_content_tags: {
        nutrient_content_tag: [{ name: 'High Protein' }, { name: 'Low Sodium' }],
      },
    });

    assert.ok(attrs);
    assert.equal(attrs.images?.thumb, 'https://m.ftscrt.com/food/72x72/test.png');
    assert.equal(attrs.images?.medium, 'https://m.ftscrt.com/food/400x400/test.png');
    assert.equal(allergenState(attrs, 'peanuts'), 'yes');
    assert.equal(allergenState(attrs, 'milk'), 'no');
    assert.equal(allergenState(attrs, 'nuts'), 'unknown', '-1 is unknown, never safe');
    assert.equal(allergenState(attrs, 'egg'), 'unknown', 'missing is unknown, never safe');
    assert.equal(preferenceState(attrs, 'vegetarian'), 'yes');
    assert.equal(preferenceState(attrs, 'vegan'), 'unknown');
    assert.deepEqual(attrs.categories, ['Nuts and Seeds', 'Nut Butters', 'Spreads']);
    assert.equal(attrs.foodForm, 'solid');
    assert.deepEqual(attrs.nutrientTags, ['High Protein', 'Low Sodium']);

    const check = checkAvoidAllergens(attrs, ['peanuts', 'nuts', 'milk']);
    assert.deepEqual(check.contains, ['peanuts']);
    assert.deepEqual(check.unknown, ['nuts']);
    assert.deepEqual(check.clear, ['milk']);
  });
});

describe('Phase 11: Satisfied goals turn green across all five tiles', () => {
  it('regression: 2,416 kcal inside 2,400–2,800 range is green (ok), never red', () => {
    const kcalGoal: GoalTarget = { kind: 'range', min: 2400, amount: 2800 };
    assert.equal(evaluateGoalStatus(2416, kcalGoal, 'kcal', true)?.tone, 'ok');
    assert.equal(evaluateGoalStatus(2400, kcalGoal, 'kcal', true)?.tone, 'ok');
    assert.equal(evaluateGoalStatus(2800, kcalGoal, 'kcal', true)?.tone, 'ok');
    assert.equal(evaluateGoalStatus(2399, kcalGoal, 'kcal', true)?.tone, 'under');
    assert.equal(evaluateGoalStatus(2801, kcalGoal, 'kcal', true)?.tone, 'over');
  });

  it('evaluates range, target, and limit accurately for calories, fat, net carbs, protein, and fiber', () => {
    const tiles: { name: string; unit: string; goal: GoalTarget; under?: number; ok: number[]; over?: number }[] = [
      {
        name: 'calories (limit)',
        unit: 'kcal',
        goal: { kind: 'limit', amount: 2415 },
        ok: [0, 1800, 2415],
        over: 2416,
      },
      {
        name: 'fat (range)',
        unit: 'g',
        goal: { kind: 'range', min: 50, amount: 75 },
        under: 49,
        ok: [50, 62, 75],
        over: 76,
      },
      {
        name: 'net carbs (limit)',
        unit: 'g',
        goal: { kind: 'limit', amount: 150 },
        ok: [0, 120, 150],
        over: 151,
      },
      {
        name: 'protein (target)',
        unit: 'g',
        goal: { kind: 'target', amount: 180 },
        under: 179,
        ok: [180, 210],
      },
      {
        name: 'fiber (target)',
        unit: 'g',
        goal: { kind: 'target', amount: 30 },
        under: 29,
        ok: [30, 42],
      },
    ];

    for (const t of tiles) {
      if (t.under !== undefined) {
        assert.equal(
          evaluateGoalStatus(t.under, t.goal, t.unit)?.tone,
          'under',
          `${t.name} under`,
        );
      }
      for (const v of t.ok) {
        assert.equal(
          evaluateGoalStatus(v, t.goal, t.unit)?.tone,
          'ok',
          `${t.name} ok at ${v}`,
        );
      }
      if (t.over !== undefined) {
        assert.equal(
          evaluateGoalStatus(t.over, t.goal, t.unit)?.tone,
          'over',
          `${t.name} over`,
        );
      }
    }
  });
});
