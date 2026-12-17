import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createMealPhotoReader,
  MealPhotoReadError,
  MealPhotoUnavailableError,
  parseMealPhotoResult,
} from '../src/lib/meal-photo.ts';

describe('parseMealPhotoResult', () => {
  it('parses detected items with grams, queries, confidence, and estimates', () => {
    const out = parseMealPhotoResult({
      summary: 'Grilled chicken with broccoli and white rice',
      items: [
        {
          name: 'Grilled chicken breast',
          searchQuery: 'chicken breast grilled',
          grams: 170,
          portionDescription: '1 medium breast (~6 oz)',
          confidence: 'high',
          estimated: {
            kcal: 280,
            fatG: 6,
            carbsG: 0,
            proteinG: 53,
            fiberG: 0,
            sugarsG: 0,
            sodiumMg: 125,
          },
        },
        {
          name: 'Steamed broccoli',
          searchQuery: 'broccoli steamed',
          grams: 95,
          portionDescription: '1 cup',
          confidence: 'medium',
          estimated: {
            kcal: 33,
            fatG: 0.4,
            carbsG: 6.8,
            proteinG: 2.3,
            fiberG: 3.1,
            sugarsG: null,
            sodiumMg: null,
          },
        },
      ],
      warnings: ['Cooking oil is hard to estimate from a photo.'],
    });

    assert.equal(out.summary, 'Grilled chicken with broccoli and white rice');
    assert.equal(out.items.length, 2);
    assert.equal(out.items[0]!.grams, 170);
    assert.equal(out.items[0]!.estimated.proteinG, 53);
    assert.equal(out.items[1]!.estimated.fiberG, 3.1);
    assert.equal(out.items[1]!.estimated.sodiumMg, null);
    assert.deepEqual(out.warnings, ['Cooking oil is hard to estimate from a photo.']);
  });

  it('clamps implausible macro totals that exceed stated grams', () => {
    const out = parseMealPhotoResult({
      summary: 'Small snack',
      items: [
        {
          name: 'Almonds',
          searchQuery: 'almonds',
          grams: 20,
          confidence: 'medium',
          estimated: {
            kcal: 400,
            fatG: 20,
            carbsG: 10,
            proteinG: 10,
          },
        },
      ],
    });
    const item = out.items[0]!;
    assert.ok(item.estimated.fatG + item.estimated.carbsG + item.estimated.proteinG <= 20.1);
    assert.ok(item.estimated.kcal <= 180);
    assert.ok(out.warnings.some((w) => w.includes('Adjusted')));
  });

  it('throws MealPhotoReadError when no foods are detected', () => {
    assert.throws(
      () => parseMealPhotoResult({ summary: null, items: [] }),
      MealPhotoReadError,
    );
  });
});

describe('createMealPhotoReader', () => {
  it('returns null when neither API key is configured', () => {
    assert.equal(createMealPhotoReader({}), null);
  });

  it('calls Gemini and passes the optional hint', async () => {
    let seenBody = '';
    const reader = createMealPhotoReader({
      geminiApiKey: 'fake-key',
      fetchImpl: (async (_url, init) => {
        seenBody = String(init?.body ?? '');
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        summary: 'Ribeye steak',
                        items: [
                          {
                            name: 'Ribeye steak',
                            searchQuery: 'ribeye steak',
                            grams: 225,
                            portionDescription: '8 oz steak',
                            confidence: 'high',
                            estimated: { kcal: 610, fatG: 44, carbsG: 0, proteinG: 52 },
                          },
                        ],
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof fetch,
    });

    assert.ok(reader);
    assert.equal(reader.provider, 'gemini');
    const res = await reader.analyzeMeal('data:image/jpeg;base64,AAAA', 'image/jpeg', '8 oz ribeye');
    assert.ok(seenBody.includes('8 oz ribeye'));
    assert.equal(res.items.length, 1);
    assert.equal(res.items[0]!.name, 'Ribeye steak');
  });

  it('falls back to the 2nd Gemini model when the 1st returns 503', async () => {
    const calledUrls: string[] = [];
    const reader = createMealPhotoReader({
      geminiApiKey: 'fake-key',
      geminiModels: ['meal-primary', 'meal-backup'],
      fetchImpl: (async (url) => {
        calledUrls.push(String(url));
        if (calledUrls.length === 1) {
          return new Response('overloaded', { status: 503 });
        }
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        summary: 'Eggs',
                        items: [
                          {
                            name: 'Scrambled eggs',
                            searchQuery: 'scrambled eggs',
                            grams: 120,
                            portionDescription: '2 eggs',
                            confidence: 'high',
                            estimated: { kcal: 180, fatG: 12, carbsG: 2, proteinG: 12 },
                          },
                        ],
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof fetch,
    });
    assert.ok(reader);
    const res = await reader.analyzeMeal('AAAA', 'image/jpeg');
    assert.equal(res.items[0]!.name, 'Scrambled eggs');
    assert.equal(calledUrls.length, 2);
    assert.ok(calledUrls[0]!.includes('/meal-primary:generateContent'));
    assert.ok(calledUrls[1]!.includes('/meal-backup:generateContent'));
  });

  it('throws MealPhotoUnavailableError on non-200 vision responses', async () => {
    const reader = createMealPhotoReader({
      anthropicApiKey: 'fake-key',
      fetchImpl: (async () => new Response('overloaded', { status: 529 })) as typeof fetch,
    });
    assert.ok(reader);
    assert.equal(reader.provider, 'anthropic');
    await assert.rejects(
      () => reader.analyzeMeal('AAAA', 'image/jpeg'),
      MealPhotoUnavailableError,
    );
  });
});
