import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  inferSugarAlcoholFactor,
  netCarbsPer100g,
} from '@eats/shared';
import { parseLabelResult } from '../src/lib/label.ts';
import {
  assessVoiceItemConfidence,
  createVoiceClient,
  parseRawVoiceJson,
  pickVoiceFallbackSlot,
  resolveVoiceItemGrams,
  VoiceEmptyError,
  VoiceParseError,
  VoiceUnavailableError,
} from '../src/lib/voice.ts';

describe('voice parser & unit resolution', () => {
  it('parses multi-food JSON with mixed units, qualifiers, date/meal overrides, and unmatched items', () => {
    const raw = JSON.stringify({
      date: null,
      dateOffset: -1,
      slotHint: 'dinner',
      items: [
        {
          spokenQuery: 'small banana',
          quantity: 2,
          unit: 'count',
          qualifier: 'small',
          estimatedGrams: 202,
          foodId: '11111111-1111-4111-8111-111111111111',
          externalSource: null,
          externalSourceId: null,
          note: null,
        },
        {
          spokenQuery: 'cottage cheese',
          quantity: 23,
          unit: 'oz',
          qualifier: null,
          estimatedGrams: 652,
          foodId: '22222222-2222-4222-8222-222222222222',
          externalSource: null,
          externalSourceId: null,
          note: null,
        },
        {
          spokenQuery: 'mystery space bar',
          quantity: 1,
          unit: 'serving',
          qualifier: null,
          estimatedGrams: 60,
          foodId: null,
          externalSource: null,
          externalSourceId: null,
          note: 'not found',
        },
      ],
    });

    const parsed = parseRawVoiceJson(raw);
    assert.equal(parsed.dateOffset, -1);
    assert.equal(parsed.slotHint, 'dinner');
    assert.equal(parsed.items.length, 3);
    assert.equal(parsed.items[0]!.qualifier, 'small');
    assert.equal(parsed.items[1]!.unit, 'oz');
    assert.equal(parsed.items[1]!.quantity, 23);
    assert.equal(parsed.items[2]!.foodId, null);
    assert.equal(parsed.items[2]!.externalSource, null);
  });

  it('throws VoiceParseError on empty items or non-JSON text', () => {
    assert.throws(() => parseRawVoiceJson('{"items":[]}'), VoiceParseError);
    assert.throws(() => parseRawVoiceJson('not json at all'), VoiceParseError);
  });

  it('resolves exact weights deterministically and distinguishes small vs large qualifiers', () => {
    const bananaServings = [
      { label: '1 medium', grams: 118 },
      { label: '1 small', grams: 101 },
      { label: '1 large', grams: 136 },
    ];
    assert.equal(
      resolveVoiceItemGrams(
        { quantity: 2, unit: 'count', qualifier: 'small', estimatedGrams: 200 },
        bananaServings,
        'Banana',
      ),
      202,
    );
    assert.equal(
      resolveVoiceItemGrams(
        { quantity: 2, unit: 'count', qualifier: 'large', estimatedGrams: 200 },
        bananaServings,
        'Banana',
      ),
      272,
    );
    // 23 oz cottage cheese -> 23 * 28.3495 = 652.0g
    assert.equal(
      resolveVoiceItemGrams(
        { quantity: 23, unit: 'oz', qualifier: null, estimatedGrams: 100 },
        [{ label: '1/2 cup', grams: 113 }],
        'Cottage Cheese',
      ),
      652,
    );
    // 1 lb -> 453.6g
    assert.equal(
      resolveVoiceItemGrams(
        { quantity: 1, unit: 'lb', qualifier: null, estimatedGrams: null },
        [],
        'Chicken Breast',
      ),
      453.6,
    );
  });

  it('respects configurable provider order and silently fails over across models & providers', async () => {
    const calls: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      calls.push(url);
      // 1st Gemini model fails with 503
      if (url.includes('gemini-3.7-flash')) {
        return new Response('overloaded', { status: 503 });
      }
      // 2nd Gemini model fails with 429
      if (url.includes('gemini-3.5-flash-lite')) {
        return new Response('rate limit', { status: 429 });
      }
      // 3rd Gemini model returns 500
      if (url.includes('gemini-3-flash-preview')) {
        return new Response('server error', { status: 500 });
      }
      // Anthropic fallback succeeds!
      if (url.includes('anthropic.com')) {
        return new Response(
          JSON.stringify({
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  date: null,
                  dateOffset: 0,
                  slotHint: 'lunch',
                  items: [
                    {
                      spokenQuery: 'albacore tuna',
                      quantity: 1,
                      unit: 'serving',
                      qualifier: null,
                      estimatedGrams: 112,
                      foodId: null,
                      externalSource: null,
                      externalSourceId: null,
                      note: null,
                    },
                  ],
                }),
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('unexpected', { status: 500 });
    };

    const client = createVoiceClient({
      geminiApiKey: 'test-gemini',
      anthropicApiKey: 'test-anthropic',
      parseProviderOrder: 'gemini,anthropic',
      fetchImpl,
    });
    assert.ok(client);
    assert.equal(client.parseTargets[0]!.provider, 'gemini');
    assert.equal(client.parseTargets.at(-1)!.provider, 'anthropic');

    const res = await client.parseWithTools({
      transcript: '1 serving of albacore tuna for lunch',
      today: '2026-12-19',
      currentHour: 12,
      slots: [{ id: 's1', name: 'Lunch', slug: 'lunch' }],
      topUsuals: [],
      tools: {
        searchMyFoods: async () => [],
        getUsualsAndRecents: async () => [],
        searchExternalFoods: async () => [],
      },
    });
    assert.equal(res.provider, 'anthropic');
    assert.equal(res.parsed.items.length, 1);
    assert.equal(calls.length, 4);

    // Swapping provider order puts Anthropic first without a code change.
    const swapped = createVoiceClient({
      geminiApiKey: 'test-gemini',
      anthropicApiKey: 'test-anthropic',
      parseProviderOrder: 'anthropic,gemini',
      fetchImpl,
    });
    assert.equal(swapped!.parseTargets[0]!.provider, 'anthropic');
  });

  it('fails over transcription to OpenAI Whisper and rejects silent/empty audio', async () => {
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('generativelanguage.googleapis.com')) {
        return new Response('unavailable', { status: 503 });
      }
      if (url.includes('api.openai.com')) {
        return new Response(JSON.stringify({ text: 'add 2 small bananas' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('err', { status: 500 });
    };

    const client = createVoiceClient({
      geminiApiKey: 'test-gemini',
      openaiApiKey: 'test-openai',
      transcribeProviderOrder: 'gemini,openai',
      fetchImpl,
    });
    const tx = await client!.transcribe({
      audioBase64: Buffer.from('fake-audio').toString('base64'),
      mimeType: 'audio/m4a',
    });
    assert.equal(tx.provider, 'openai');
    assert.equal(tx.transcript, 'add 2 small bananas');

    // Empty transcript throws VoiceEmptyError
    const emptyClient = createVoiceClient({
      geminiApiKey: 'test-gemini',
      geminiModels: ['gemini-3.7-flash'],
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: '[silence]' }] } }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    });
    await assert.rejects(
      () =>
        emptyClient!.transcribe({
          audioBase64: Buffer.from('silence').toString('base64'),
          mimeType: 'audio/mp4',
        }),
      VoiceEmptyError,
    );

    // All providers failing throws VoiceUnavailableError
    const downClient = createVoiceClient({
      geminiApiKey: 'test-gemini',
      geminiModels: ['gemini-3.7-flash'],
      fetchImpl: async () => new Response('down', { status: 503 }),
    });
    await assert.rejects(
      () =>
        downClient!.transcribe({
          audioBase64: Buffer.from('audio').toString('base64'),
          mimeType: 'audio/mp4',
        }),
      VoiceUnavailableError,
    );
  });

  it('infers sugarAlcoholFactor from ingredients & label scan (erythritol=1, maltitol=0.5)', () => {
    assert.equal(
      inferSugarAlcoholFactor('Chocolate Bar', 'Quest', 'Protein blend, erythritol, cocoa'),
      1,
    );
    assert.equal(
      inferSugarAlcoholFactor('Treat Cups', 'Atkins', 'MALTITOL, COCOA BUTTER, PEANUTS'),
      0.5,
    );
    // Ingredient order wins when both appear
    assert.equal(
      inferSugarAlcoholFactor('Mixed Bar', null, 'erythritol, maltitol'),
      1,
    );
    assert.equal(
      inferSugarAlcoholFactor('Mixed Bar', null, 'maltitol, erythritol'),
      0.5,
    );
    // Erythritol bar: 21g carbs - 1g fiber - 12g erythritol * 1 = 8g net
    assert.equal(
      netCarbsPer100g({
        kcal100g: 200,
        fat100g: 8,
        carbs100g: 21,
        protein100g: 20,
        fiber100g: 1,
        sugarAlcohols100g: 12,
        sugarAlcoholFactor: 1,
      }),
      8,
    );
    const label = parseLabelResult({
      name: 'Keto Cookie',
      brand: 'SweetCo',
      ingredients: 'Almond flour, erythritol, monk fruit extract',
      basis: 'per_serving',
      servingLabel: '1 cookie',
      servingGrams: 50,
      perServing: {
        kcal: 150,
        fatG: 10,
        carbsG: 14,
        proteinG: 5,
        fiberG: 2,
        sugarAlcoholsG: 8,
      },
    });
    assert.equal(label.suggestedSugarAlcoholFactor, 1);
  });

  it('assesses deterministic high vs ambiguous vs low confidence', () => {
    // Sole exact match with serving -> high
    assert.equal(
      assessVoiceItemConfidence({
        raw: { spokenQuery: 'bananas', quantity: 2, unit: 'count', qualifier: null, estimatedGrams: 236 },
        food: { id: 'f1', name: 'Banana', servings: [{ label: '1 medium', grams: 118 }] },
        chosenLogCount: 10,
        competingLocal: [{ id: 'f1', name: 'Banana', logCount: 10 }],
      }).confidence,
      'high',
    );

    // Exact weight unit (230g) -> high even without servings
    assert.equal(
      assessVoiceItemConfidence({
        raw: { spokenQuery: 'sweet potato', quantity: 230, unit: 'g', qualifier: null, estimatedGrams: 230 },
        food: { id: 'f2', name: 'Sweet Potato', servings: [] },
        chosenLogCount: 3,
        competingLocal: [{ id: 'f2', name: 'Sweet Potato', logCount: 3 }],
      }).confidence,
      'high',
    );

    // Count unit with NO servings on file -> low
    assert.equal(
      assessVoiceItemConfidence({
        raw: { spokenQuery: 'pear', quantity: 1, unit: 'count', qualifier: null, estimatedGrams: 178 },
        food: { id: 'f3', name: 'Bartlett Pear', servings: [] },
        chosenLogCount: 2,
        competingLocal: [{ id: 'f3', name: 'Bartlett Pear', logCount: 2 }],
      }).confidence,
      'low',
    );

    // Multiple competing own foods with similar frequency and no exact match -> ambiguous
    assert.equal(
      assessVoiceItemConfidence({
        raw: { spokenQuery: 'tuna', quantity: 1, unit: 'serving', qualifier: null, estimatedGrams: 142 },
        food: { id: 'f4', name: 'Albacore Tuna', servings: [{ label: '1 can', grams: 142 }] },
        chosenLogCount: 3,
        competingLocal: [
          { id: 'f4', name: 'Albacore Tuna', logCount: 3 },
          { id: 'f5', name: 'Albacore Tuna in Oil', logCount: 3 },
        ],
      }).confidence,
      'ambiguous',
    );

    // Dominant usual (>= 2x runner-up) -> high
    assert.equal(
      assessVoiceItemConfidence({
        raw: { spokenQuery: 'tuna', quantity: 1, unit: 'serving', qualifier: null, estimatedGrams: 142 },
        food: { id: 'f4', name: 'Albacore Tuna', servings: [{ label: '1 can', grams: 142 }] },
        chosenLogCount: 10,
        competingLocal: [
          { id: 'f4', name: 'Albacore Tuna', logCount: 10 },
          { id: 'f5', name: 'Albacore Tuna in Oil', logCount: 2 },
        ],
      }).confidence,
      'high',
    );
  });
});

describe('voice fallback meal slot', () => {
  const at = (h: number, m: number) => new Date(2026, 11, 19, h, m);
  const slots = [
    { id: 'b', slug: 'breakfast', defaultTime: '11:00' },
    { id: 'l', slug: 'lunch', defaultTime: '15:00' },
    { id: 'd', slug: 'dinner', defaultTime: '17:00' },
    { id: 's', slug: 'snack', defaultTime: '19:00' },
  ];

  it('uses the Settings meal time closest to now, not fixed windows', () => {
    // 6:07 PM is inside the fixed 5:30-6:30 PM dinner window, but 19:00 Snacks is closer.
    assert.equal(pickVoiceFallbackSlot(slots, at(18, 7))?.id, 's');
    assert.equal(pickVoiceFallbackSlot(slots, at(17, 40))?.id, 'd');
    assert.equal(pickVoiceFallbackSlot(slots, at(9, 0))?.id, 'b');
    assert.equal(pickVoiceFallbackSlot(slots, at(14, 0))?.id, 'l');
  });

  it('falls back to fixed windows only when no slot has a time', () => {
    const untimed = slots.map((s) => ({ ...s, defaultTime: null }));
    assert.equal(pickVoiceFallbackSlot(untimed, at(18, 7))?.id, 'd');
    assert.equal(pickVoiceFallbackSlot(untimed, at(20, 0))?.id, 's');
  });
});
