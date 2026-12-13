import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createLabelReader,
  extractJsonObject,
  LabelReadError,
  LabelUnavailableError,
  parseLabelResult,
} from '../src/lib/label.ts';

describe('extractJsonObject', () => {
  it('reads plain JSON and strips markdown fences', () => {
    assert.deepEqual(extractJsonObject('{"kcal": 120}'), { kcal: 120 });
    assert.deepEqual(extractJsonObject('```json\n{"kcal": 120}\n```'), { kcal: 120 });
  });

  it('rejects text without a JSON object', () => {
    assert.throws(() => extractJsonObject('No label found'), LabelReadError);
  });
});

describe('parseLabelResult', () => {
  it('scales a US per-serving label to per 100 g and keeps unknowns null', () => {
    const out = parseLabelResult({
      name: 'Cottage Cheese 2%',
      brand: 'Good Culture',
      basis: 'per_serving',
      servingLabel: '1/2 cup',
      servingGrams: 112,
      perServing: {
        kcal: 80,
        fatG: 2.5,
        carbsG: 3,
        proteinG: 14,
        satFatG: 1.5,
        sodiumMg: 340,
        fiberG: 0,
        sugarsG: 3,
        addedSugarsG: 0,
        alluloseG: null,
        calciumMg: 100,
        potassiumMg: 150,
      },
    });

    assert.equal(out.name, 'Cottage Cheese 2%');
    assert.equal(out.brand, 'Good Culture');
    assert.equal(out.servingLabel, '1/2 cup');
    assert.equal(out.servingGrams, 112);
    assert.ok(out.per100g);
    // 80 * 100 / 112 = 71.43 -> 71 kcal
    assert.equal(out.per100g.kcal100g, 71);
    assert.equal(out.per100g.fat100g, 2.23);
    assert.equal(out.per100g.carbs100g, 2.68);
    assert.equal(out.per100g.protein100g, 12.5);
    assert.equal(out.per100g.sodiumMg100g, 303.57);
    assert.equal(out.per100g.allulose100g, null);
    assert.equal(out.per100g.vitaminDMcg100g, null);
    assert.deepEqual(out.warnings, []);
  });

  it('passes through a per-100 g label without rescaling', () => {
    const out = parseLabelResult({
      basis: 'per_100g',
      servingLabel: '1 bar',
      servingGrams: 40,
      perServing: {
        kcal: 380,
        fatG: 10,
        carbsG: 55,
        proteinG: 18,
        alluloseG: 12,
      },
    });
    assert.ok(out.per100g);
    assert.equal(out.per100g.kcal100g, 380);
    assert.equal(out.per100g.allulose100g, 12);
    assert.equal(out.servingGrams, 40);
  });

  it('returns perServing and a warning when servingGrams is missing', () => {
    const out = parseLabelResult({
      basis: 'per_serving',
      servingLabel: '1 packet',
      servingGrams: null,
      perServing: { kcal: 150, fatG: 5, carbsG: 20, proteinG: 6 },
    });
    assert.equal(out.per100g, null);
    assert.equal(out.perServing.kcal, 150);
    assert.equal(out.warnings.length, 1);
    assert.match(out.warnings[0]!, /serving weight/i);
  });

  it('warns when macros do not reconcile with calories', () => {
    const out = parseLabelResult({
      basis: 'per_100g',
      perServing: { kcal: 500, fatG: 1, carbsG: 1, proteinG: 1 },
    });
    assert.ok(out.warnings.some((w) => /add up/i.test(w)));
  });

  it('throws when no nutrients were readable', () => {
    assert.throws(
      () => parseLabelResult({ basis: 'per_serving', perServing: { kcal: null } }),
      LabelReadError,
    );
  });
});

describe('createLabelReader', () => {
  it('returns null when neither API key is set', () => {
    assert.equal(createLabelReader({}), null);
  });

  it('calls Gemini with x-goog-api-key header (never in URL) and parses JSON', async () => {
    let calledUrl = '';
    let calledKey = '';
    const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
      calledUrl = String(url);
      calledKey = new Headers(init?.headers).get('x-goog-api-key') ?? '';
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      basis: 'per_serving',
                      servingLabel: '1 cup',
                      servingGrams: 240,
                      perServing: { kcal: 120, fatG: 5, carbsG: 12, proteinG: 8 },
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;

    const reader = createLabelReader({
      geminiApiKey: 'test-gemini-key',
      fetchImpl: fakeFetch,
    });
    assert.ok(reader);
    assert.equal(reader.provider, 'gemini');
    const result = await reader.readLabel('data:image/jpeg;base64,AAAA', 'image/jpeg');
    assert.equal(result.provider, 'gemini');
    assert.equal(calledKey, 'test-gemini-key');
    assert.ok(!calledUrl.includes('test-gemini-key'));
    assert.equal(result.per100g?.kcal100g, 50);
  });

  it('falls back to Anthropic when only ANTHROPIC_API_KEY is set', async () => {
    let calledKey = '';
    const fakeFetch = (async (_url: string | URL, init?: RequestInit) => {
      calledKey = new Headers(init?.headers).get('x-api-key') ?? '';
      return new Response(
        JSON.stringify({
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                basis: 'per_serving',
                servingLabel: '1 scoop',
                servingGrams: 30,
                perServing: { kcal: 120, fatG: 1, carbsG: 3, proteinG: 24 },
              }),
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;

    const reader = createLabelReader({
      anthropicApiKey: 'test-claude-key',
      fetchImpl: fakeFetch,
    });
    assert.ok(reader);
    assert.equal(reader.provider, 'anthropic');
    const result = await reader.readLabel('AAAA', 'image/jpeg');
    assert.equal(result.provider, 'anthropic');
    assert.equal(calledKey, 'test-claude-key');
    assert.equal(result.per100g?.protein100g, 80);
  });

  it('throws LabelUnavailableError on non-2xx responses', async () => {
    const fakeFetch = (async () => new Response('rate limited', { status: 429 })) as typeof fetch;
    const reader = createLabelReader({ geminiApiKey: 'k', fetchImpl: fakeFetch });
    assert.ok(reader);
    await assert.rejects(() => reader.readLabel('AAAA', 'image/jpeg'), LabelUnavailableError);
  });
});
