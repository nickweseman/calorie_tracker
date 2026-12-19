import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { eq } from 'drizzle-orm';
import { buildApp } from '../src/app.ts';
import { createDb, type Database } from '../src/db/client.ts';
import { foods, logEntries, mealSlots, sessions, users, weights } from '../src/db/schema.ts';
import type { Env } from '../src/env.ts';
import { createSession, SESSION_COOKIE } from '../src/lib/auth.ts';
import { insertCustomFood } from '../src/lib/foods.ts';
import { ensureDefaultMealSlots } from '../src/lib/planning.ts';
import { createToken } from '../src/lib/tokens.ts';
import {
  VoiceEmptyError,
  VoiceParseError,
  type VoiceClient,
} from '../src/lib/voice.ts';
import { recordScaleReading } from '../src/lib/weights.ts';
import { getTestDatabaseUrl } from './test-db.ts';

const DATABASE_URL = getTestDatabaseUrl();

describe('Voice logging, manual weight date & Today nutrition edit (DB)', { skip: !DATABASE_URL }, () => {
  let db: Database;
  let close: () => Promise<void>;
  let userId: string;
  let sessionCookie: string;
  let tunaFoodId: string;
  let cottageFoodId: string;
  let lunchSlotId: string;
  const tag = `${Date.now()}`;
  const secretPhrase = `voice-test-${tag}-phrase`;

  const testEnv: Env = {
    DATABASE_URL: DATABASE_URL ?? 'postgres://localhost/test',
    SESSION_SECRET: 'test-session-secret-0123456789abcdef',
    OFF_USER_AGENT: 'BodyTrackerTest/1.0',
    INVITE_BOOTSTRAP_CODE: 'test-invite',
    GEMINI_MODEL: 'gemini-3.7-flash',
    ANTHROPIC_MODEL: 'claude-sonnet-4-5',
    PUBLIC_URL: 'https://body.nickweseman.com',
    PORT: 3000,
    HOST: '127.0.0.1',
    NODE_ENV: 'test',
  };

  const stubOff = {
    search: async () => [],
    product: async () => {
      throw new Error('not implemented');
    },
  };

  before(async () => {
    ({ db, close } = createDb(DATABASE_URL!));
    const [u] = await db
      .insert(users)
      .values({
        email: `voice-test-${tag}@example.invalid`,
        passwordHash: 'x',
        displayName: 'Voice test',
      })
      .returning({ id: users.id });
    userId = u!.id;
    await ensureDefaultMealSlots(db, userId);
    const slots = await db.select().from(mealSlots).where(eq(mealSlots.userId, userId));
    lunchSlotId = slots.find((s) => s.slug === 'lunch')!.id;

    const { token: sessToken } = await createSession(db, userId);
    sessionCookie = `${SESSION_COOKIE}=${sessToken}`;
    await createToken(db, userId, 'Voice Shortcut', secretPhrase);

    const tuna = await insertCustomFood(db, userId, {
      name: 'Albacore Tuna',
      brand: 'Kirkland',
      kcal100g: 116,
      fat100g: 0.9,
      carbs100g: 0,
      protein100g: 26,
      fiber100g: null,
      servings: [{ label: '1 can', grams: 142 }],
    });
    tunaFoodId = tuna.id;

    const cottage = await insertCustomFood(db, userId, {
      name: 'Cottage Cheese 2%',
      brand: 'Good Culture',
      kcal100g: 80,
      fat100g: 2.2,
      carbs100g: 3,
      protein100g: 12,
      fiber100g: 0,
      servings: [{ label: '1/2 cup', grams: 110 }],
    });
    cottageFoodId = cottage.id;
  });

  after(async () => {
    if (userId) {
      await db.delete(sessions).where(eq(sessions.userId, userId));
      await db.delete(users).where(eq(users.id, userId));
    }
    await close();
  });

  it('resolves own foods via MCP tool without creating duplicates and flags unmatched foods', async () => {
    let toolCalled = false;
    const mockVoice: VoiceClient = {
      transcribeTargets: [{ provider: 'gemini', model: 'mock' }],
      parseTargets: [{ provider: 'gemini', model: 'mock' }],
      async transcribe() {
        return {
          transcript: '1 can of albacore tuna and 1 mystery space bar for lunch',
          provider: 'gemini',
          model: 'mock',
        };
      },
      async parseWithTools({ tools }) {
        // LLM queries the user's own foods first
        const hits = (await tools.searchMyFoods('albacore tuna')) as { foodId: string }[];
        toolCalled = true;
        assert.ok(hits.some((h) => h.foodId === tunaFoodId));
        return {
          provider: 'gemini',
          model: 'mock',
          parsed: {
            date: null,
            dateOffset: 0,
            slotHint: 'lunch',
            items: [
              {
                spokenQuery: 'albacore tuna',
                quantity: 1,
                unit: 'serving',
                qualifier: null,
                estimatedGrams: 142,
                foodId: tunaFoodId,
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
                note: null,
              },
            ],
          },
        };
      },
    };

    const app = await buildApp({
      db,
      env: testEnv,
      off: stubOff,
      voiceClient: mockVoice,
    });

    const foodsBefore = await db.select().from(foods).where(eq(foods.createdBy, userId));
    const res = await app.inject({
      method: 'POST',
      url: '/api/log/voice/parse',
      headers: { cookie: sessionCookie },
      payload: {
        transcript: '1 can of albacore tuna and 1 mystery space bar for lunch',
        date: '2026-12-19',
      },
    });
    assert.equal(res.statusCode, 200);
    assert.equal(toolCalled, true);
    const body = res.json();
    assert.equal(body.slotId, lunchSlotId);
    assert.equal(body.items.length, 2);
    assert.equal(body.items[0].matched, true);
    assert.equal(body.items[0].food.id, tunaFoodId);
    assert.equal(body.items[0].grams, 142);
    assert.equal(body.items[1].matched, false);
    assert.equal(body.items[1].isNewFoodCandidate, false);

    // Verify ZERO duplicate foods were created during parse
    const foodsAfter = await db.select().from(foods).where(eq(foods.createdBy, userId));
    assert.equal(foodsAfter.length, foodsBefore.length);
    await app.close();
  });

  it('iOS Shortcut /v1/voice/log enforces auth, logs atomically with summary, supports undo, and logs nothing on failure', async () => {
    let mode: 'ok' | 'empty' | 'parse_fail' = 'ok';
    const mockVoice: VoiceClient = {
      transcribeTargets: [{ provider: 'gemini', model: 'mock' }],
      parseTargets: [{ provider: 'gemini', model: 'mock' }],
      async transcribe() {
        if (mode === 'empty') throw new VoiceEmptyError("Couldn't hear any speech.");
        return {
          transcript: '23 oz of cottage cheese for lunch',
          provider: 'gemini',
          model: 'mock',
        };
      },
      async parseWithTools() {
        if (mode === 'parse_fail') throw new VoiceParseError('No foods found.');
        return {
          provider: 'gemini',
          model: 'mock',
          parsed: {
            date: '2026-12-18',
            dateOffset: null,
            slotHint: 'lunch',
            items: [
              {
                spokenQuery: 'cottage cheese',
                quantity: 23,
                unit: 'oz',
                qualifier: null,
                estimatedGrams: 652,
                foodId: cottageFoodId,
                externalSource: null,
                externalSourceId: null,
                note: null,
              },
            ],
          },
        };
      },
    };

    const app = await buildApp({
      db,
      env: testEnv,
      off: stubOff,
      voiceClient: mockVoice,
    });

    // 1. Missing auth -> 401
    const unauth = await app.inject({
      method: 'POST',
      url: '/v1/voice/log',
      payload: { transcript: '23 oz of cottage cheese' },
    });
    assert.equal(unauth.statusCode, 401);

    // 2. Empty audio -> 422, logs nothing
    mode = 'empty';
    const emptyRes = await app.inject({
      method: 'POST',
      url: '/v1/voice/log',
      headers: { 'x-api-key': secretPhrase },
      payload: { audioBase64: Buffer.from('0000000000000000').toString('base64') },
    });
    assert.equal(emptyRes.statusCode, 422);
    const rowsAfterEmpty = await db
      .select()
      .from(logEntries)
      .where(eq(logEntries.userId, userId));
    assert.equal(rowsAfterEmpty.length, 0);

    // 3. Parse failure -> 422, logs nothing
    mode = 'parse_fail';
    const failRes = await app.inject({
      method: 'POST',
      url: '/v1/voice/log',
      headers: { 'x-api-key': secretPhrase },
      payload: { transcript: 'hello world' },
    });
    assert.equal(failRes.statusCode, 422);
    const rowsAfterFail = await db
      .select()
      .from(logEntries)
      .where(eq(logEntries.userId, userId));
    assert.equal(rowsAfterFail.length, 0);

    // 4. Success -> commits atomically and returns summary + entryIds + appUrl
    mode = 'ok';
    const okRes = await app.inject({
      method: 'POST',
      url: '/v1/voice/log',
      headers: { 'x-api-key': secretPhrase },
      payload: { audioBase64: Buffer.from('fake-audio-payload').toString('base64') },
    });
    assert.equal(okRes.statusCode, 200);
    const okBody = okRes.json();
    assert.equal(okBody.ok, true);
    assert.equal(okBody.date, '2026-12-18');
    assert.equal(okBody.logged.length, 1);
    assert.equal(okBody.logged[0].foodId, cottageFoodId);
    assert.equal(okBody.logged[0].grams, 652);
    assert.ok(okBody.summary.includes('Cottage Cheese 2%'));
    assert.equal(okBody.appUrl, 'https://body.nickweseman.com/day/2026-12-18');

    // 5. Undo removes the entries cleanly
    const undoRes = await app.inject({
      method: 'POST',
      url: '/v1/voice/undo',
      headers: { 'x-api-key': secretPhrase },
      payload: { entryIds: okBody.entryIds },
    });
    assert.equal(undoRes.statusCode, 200);
    assert.equal(undoRes.json().deleted, 1);
    const rowsAfterUndo = await db
      .select()
      .from(logEntries)
      .where(eq(logEntries.userId, userId));
    assert.equal(rowsAfterUndo.length, 0);

    await app.close();
  });

  it('manual weight allows past dates without overwriting scale readings, and blocks future dates', async () => {
    const app = await buildApp({ db, env: testEnv, off: stubOff });

    // Record a scale reading on a past date
    await recordScaleReading(db, userId, {
      measuredAt: '2026-12-10T13:00:00Z',
      weightLb: 175.0,
      stable: true,
    });

    // Add a manual reading on the SAME past date -> appends, does NOT overwrite scale reading
    const pastRes = await app.inject({
      method: 'POST',
      url: '/api/weights',
      headers: { cookie: sessionCookie },
      payload: { measuredOn: '2026-12-10', weightKg: 79.0 },
    });
    assert.equal(pastRes.statusCode, 200);
    assert.equal(pastRes.json().origin, 'web');

    const rows = await db.select().from(weights).where(eq(weights.userId, userId));
    assert.equal(rows.length, 2);
    assert.ok(rows.some((r) => r.origin === 'scale'));
    assert.ok(rows.some((r) => r.origin === 'web'));

    // Future date rejected with 400
    const futureRes = await app.inject({
      method: 'POST',
      url: '/api/weights',
      headers: { cookie: sessionCookie },
      payload: { measuredOn: '2099-01-01', weightKg: 80 },
    });
    assert.equal(futureRes.statusCode, 400);

    await app.close();
  });

  it('PATCH /api/log/:id with refreshNutrition re-snapshots updated food fiber onto Today entry', async () => {
    const app = await buildApp({ db, env: testEnv, off: stubOff });

    // Log albacore tuna (currently fiber100g = null)
    const logRes = await app.inject({
      method: 'POST',
      url: '/api/log',
      headers: { cookie: sessionCookie },
      payload: {
        foodId: tunaFoodId,
        grams: 142,
        slotId: lunchSlotId,
        loggedOn: '2026-12-19',
      },
    });
    assert.equal(logRes.statusCode, 200);
    const entry = logRes.json();
    assert.equal(entry.fiberG, null);

    // Update food's fiber to 0g
    const foodPatch = await app.inject({
      method: 'PATCH',
      url: `/api/foods/${tunaFoodId}`,
      headers: { cookie: sessionCookie },
      payload: {
        name: 'Albacore Tuna',
        brand: 'Kirkland',
        kcal100g: 116,
        fat100g: 0.9,
        carbs100g: 0,
        protein100g: 26,
        fiber100g: 0,
        servings: [{ label: '1 can', grams: 142 }],
      },
    });
    assert.equal(foodPatch.statusCode, 200);

    // Re-snapshot entry via refreshNutrition: true
    const entryPatch = await app.inject({
      method: 'PATCH',
      url: `/api/log/${entry.id}`,
      headers: { cookie: sessionCookie },
      payload: { refreshNutrition: true },
    });
    assert.equal(entryPatch.statusCode, 200);
    assert.equal(entryPatch.json().fiberG, 0);

    await app.close();
  });

  it('voice fallthrough includes Open Food Facts and Shortcut skips new-food candidates without creating them', async () => {
    const offStub = {
      search: async () => [
        { barcode: '0012345678905', name: 'OFF-Only Keto Granola', brand: 'NutsCo' },
      ],
      product: async () => {
        throw new Error('should not be called by Shortcut');
      },
    };
    const mockVoice: VoiceClient = {
      transcribeTargets: [{ provider: 'gemini', model: 'mock' }],
      parseTargets: [{ provider: 'gemini', model: 'mock' }],
      async transcribe() {
        return {
          transcript: '100g cottage cheese and 50g keto granola',
          provider: 'gemini',
          model: 'mock',
        };
      },
      async parseWithTools({ tools }) {
        const extHits = (await tools.searchExternalFoods('keto granola')) as {
          externalSource: string;
          externalSourceId: string;
        }[];
        assert.ok(
          extHits.some((h) => h.externalSource === 'off' && h.externalSourceId === '0012345678905'),
          'OFF hit should be returned by searchExternalFoods',
        );
        return {
          provider: 'gemini',
          model: 'mock',
          parsed: {
            date: '2026-12-19',
            dateOffset: null,
            slotHint: 'lunch',
            items: [
              {
                spokenQuery: 'cottage cheese',
                quantity: 100,
                unit: 'g',
                qualifier: null,
                estimatedGrams: 100,
                foodId: cottageFoodId,
                externalSource: null,
                externalSourceId: null,
                note: null,
              },
              {
                spokenQuery: 'keto granola',
                quantity: 50,
                unit: 'g',
                qualifier: null,
                estimatedGrams: 50,
                foodId: null,
                externalSource: 'off',
                externalSourceId: '0012345678905',
                note: null,
              },
            ],
          },
        };
      },
    };

    const app = await buildApp({
      db,
      env: testEnv,
      off: offStub,
      voiceClient: mockVoice,
    });

    // 1. In-app parse flags OFF hit as isNewFoodCandidate without inserting into DB
    const parseRes = await app.inject({
      method: 'POST',
      url: '/api/log/voice/parse',
      headers: { cookie: sessionCookie },
      payload: { transcript: '100g cottage cheese and 50g keto granola', date: '2026-12-19' },
    });
    assert.equal(parseRes.statusCode, 200);
    const parseBody = parseRes.json();
    assert.equal(parseBody.canAutoCommit, false);
    assert.equal(parseBody.items[1].isNewFoodCandidate, true);
    assert.equal(parseBody.items[1].externalCandidate.source, 'off');

    // 2. Shortcut commits matched cottage cheese, SKIPS OFF new-food candidate, creates 0 foods
    const shortcutRes = await app.inject({
      method: 'POST',
      url: '/v1/voice/log',
      headers: { 'x-api-key': secretPhrase },
      payload: { transcript: '100g cottage cheese and 50g keto granola' },
    });
    assert.equal(shortcutRes.statusCode, 200);
    const sBody = shortcutRes.json();
    assert.equal(sBody.logged.length, 1);
    assert.equal(sBody.logged[0].foodId, cottageFoodId);
    assert.deepEqual(sBody.skippedNewFoods, ['OFF-Only Keto Granola']);
    assert.ok(sBody.summary.includes('Skipped new foods (add in-app): OFF-Only Keto Granola'));

    const createdOffFood = await db
      .select()
      .from(foods)
      .where(eq(foods.barcode, '0012345678905'));
    assert.equal(createdOffFood.length, 0);

    // Clean up logged entry
    await app.inject({
      method: 'POST',
      url: '/v1/voice/undo',
      headers: { 'x-api-key': secretPhrase },
      payload: { entryIds: sBody.entryIds },
    });

    // 3. Pending queue holds the skipped OFF candidate grouped by voice note; Dismiss removes it cleanly
    const pendingRes = await app.inject({
      method: 'GET',
      url: '/api/log/voice/pending',
      headers: { cookie: sessionCookie },
    });
    assert.equal(pendingRes.statusCode, 200);
    const pendingBody = pendingRes.json();
    assert.equal(pendingBody.totalCount, 1);
    assert.equal(pendingBody.groups.length, 1);
    assert.equal(pendingBody.groups[0].items[0].candidateName, 'OFF-Only Keto Granola');

    const dismissRes = await app.inject({
      method: 'DELETE',
      url: `/api/log/voice/pending/${pendingBody.groups[0].items[0].id}`,
      headers: { cookie: sessionCookie },
    });
    assert.equal(dismissRes.statusCode, 200);

    const afterDismiss = await app.inject({
      method: 'GET',
      url: '/api/log/voice/pending',
      headers: { cookie: sessionCookie },
    });
    assert.equal(afterDismiss.json().totalCount, 0);

    await app.close();
  });

  it('in-app pending queue groups multiple skipped new foods and supports Approve all', async () => {
    const offStub = {
      search: async () => [],
      product: async (barcode: string) => ({
        status: 'ok' as const,
        barcode,
        name: `Product ${barcode.slice(-4)}`,
        brand: 'TestBrand',
        servingG: 50,
        per100g: {
          kcal100g: 200,
          fat100g: 5,
          carbs100g: 30,
          protein100g: 10,
          satFat100g: null,
          transFat100g: null,
          cholesterolMg100g: null,
          sodiumMg100g: null,
          fiber100g: 2,
          sugars100g: null,
          addedSugars100g: null,
          sugarAlcohols100g: null,
          allulose100g: null,
          alcohol100g: null,
          vitaminDMcg100g: null,
          calciumMg100g: null,
          ironMg100g: null,
          potassiumMg100g: null,
        },
        images: null,
        ingredients: null,
      }),
    };
    const app = await buildApp({ db, env: testEnv, off: offStub });

    const enqRes = await app.inject({
      method: 'POST',
      url: '/api/log/voice/pending',
      headers: { cookie: sessionCookie },
      payload: {
        transcript: '50g bar A and 60g bar B',
        loggedOn: '2026-12-19',
        slotId: lunchSlotId,
        items: [
          {
            spokenQuery: 'bar A',
            grams: 50,
            quantity: 50,
            unit: 'g',
            externalSource: 'off',
            externalSourceId: '0099990000011',
            candidateName: 'Bar A',
            candidateKcal100g: 200,
          },
          {
            spokenQuery: 'bar B',
            grams: 60,
            quantity: 60,
            unit: 'g',
            externalSource: 'off',
            externalSourceId: '0099990000022',
            candidateName: 'Bar B',
            candidateKcal100g: 200,
          },
        ],
      },
    });
    assert.equal(enqRes.statusCode, 200);
    assert.equal(enqRes.json().count, 2);

    const listRes = await app.inject({
      method: 'GET',
      url: '/api/log/voice/pending',
      headers: { cookie: sessionCookie },
    });
    assert.equal(listRes.json().totalCount, 2);
    assert.equal(listRes.json().groups.length, 1);
    assert.equal(listRes.json().groups[0].items.length, 2);

    const approveAllRes = await app.inject({
      method: 'POST',
      url: '/api/log/voice/pending/approve-all',
      headers: { cookie: sessionCookie },
    });
    assert.equal(approveAllRes.statusCode, 200);
    assert.equal(approveAllRes.json().approved, 2);
    assert.equal(approveAllRes.json().failed, 0);

    const afterAll = await app.inject({
      method: 'GET',
      url: '/api/log/voice/pending',
      headers: { cookie: sessionCookie },
    });
    assert.equal(afterAll.json().totalCount, 0);

    // Clean up test log entries then OFF foods
    await db.delete(logEntries).where(eq(logEntries.userId, userId));
    await db.delete(foods).where(eq(foods.barcode, '0099990000011'));
    await db.delete(foods).where(eq(foods.barcode, '0099990000022'));
    await app.close();
  });

  it('infers sugarAlcoholFactor on custom food creation (erythritol bar -> ~8g net carbs)', async () => {
    const app = await buildApp({ db, env: testEnv, off: stubOff });
    const res = await app.inject({
      method: 'POST',
      url: '/api/foods',
      headers: { cookie: sessionCookie },
      payload: {
        name: 'Erythritol Chocolate Protein Bar',
        brand: 'KetoCo',
        kcal100g: 200,
        fat100g: 8,
        carbs100g: 21,
        protein100g: 20,
        fiber100g: 1,
        sugarAlcohols100g: 12,
        servings: [{ label: '1 bar', grams: 100 }],
      },
    });
    assert.equal(res.statusCode, 200);
    const created = res.json();
    assert.equal(created.sugarAlcoholFactor, 1);

    // Log 100g -> net carbs should be 21 - 1 - 12*1 = 8g (not 20g)
    const logRes = await app.inject({
      method: 'POST',
      url: '/api/log',
      headers: { cookie: sessionCookie },
      payload: {
        foodId: created.id,
        grams: 100,
        slotId: lunchSlotId,
        loggedOn: '2026-12-19',
      },
    });
    assert.equal(logRes.statusCode, 200);
    assert.equal(logRes.json().netCarbsG, 8);

    await app.close();
  });

  it('auto-commits all-matched high-confidence notes with in-app undo, and flags ambiguous own-food matches', async () => {
    const banana = await insertCustomFood(db, userId, {
      name: 'Banana',
      brand: null,
      kcal100g: 89,
      fat100g: 0.3,
      carbs100g: 23,
      protein100g: 1.1,
      fiber100g: 2.6,
      servings: [{ label: '1 medium', grams: 118 }],
    });
    const pear = await insertCustomFood(db, userId, {
      name: 'Bartlett Pear',
      brand: null,
      kcal100g: 57,
      fat100g: 0.1,
      carbs100g: 15,
      protein100g: 0.4,
      fiber100g: 3.1,
      servings: [{ label: '1 medium', grams: 178 }],
    });
    const sweetPotato = await insertCustomFood(db, userId, {
      name: 'Sweet Potato',
      brand: null,
      kcal100g: 86,
      fat100g: 0.1,
      carbs100g: 20,
      protein100g: 1.6,
      fiber100g: 3,
      servings: [],
    });
    // Competing tuna to test ambiguity when user says generic "tuna"
    await insertCustomFood(db, userId, {
      name: 'Albacore Tuna in Oil',
      brand: 'Other',
      kcal100g: 186,
      fat100g: 8,
      carbs100g: 0,
      protein100g: 26,
      fiber100g: 0,
      servings: [{ label: '1 can', grams: 142 }],
    });

    let scenario: 'all_high' | 'ambiguous' = 'all_high';
    const mockVoice: VoiceClient = {
      transcribeTargets: [{ provider: 'gemini', model: 'mock' }],
      parseTargets: [{ provider: 'gemini', model: 'mock' }],
      async transcribe() {
        return { transcript: 'mock', provider: 'gemini', model: 'mock' };
      },
      async parseWithTools() {
        if (scenario === 'all_high') {
          return {
            provider: 'gemini',
            model: 'mock',
            parsed: {
              date: '2026-12-19',
              dateOffset: null,
              slotHint: 'lunch',
              items: [
                {
                  spokenQuery: 'bananas',
                  quantity: 2,
                  unit: 'count',
                  qualifier: null,
                  estimatedGrams: 236,
                  foodId: banana.id,
                  externalSource: null,
                  externalSourceId: null,
                  note: null,
                },
                {
                  spokenQuery: 'Bartlett pear',
                  quantity: 1,
                  unit: 'count',
                  qualifier: null,
                  estimatedGrams: 178,
                  foodId: pear.id,
                  externalSource: null,
                  externalSourceId: null,
                  note: null,
                },
                {
                  spokenQuery: 'sweet potato',
                  quantity: 230,
                  unit: 'g',
                  qualifier: null,
                  estimatedGrams: 230,
                  foodId: sweetPotato.id,
                  externalSource: null,
                  externalSourceId: null,
                  note: null,
                },
              ],
            },
          };
        }
        return {
          provider: 'gemini',
          model: 'mock',
          parsed: {
            date: '2026-12-19',
            dateOffset: null,
            slotHint: 'lunch',
            items: [
              {
                spokenQuery: 'tuna',
                quantity: 1,
                unit: 'serving',
                qualifier: null,
                estimatedGrams: 142,
                foodId: tunaFoodId,
                externalSource: null,
                externalSourceId: null,
                note: null,
              },
            ],
          },
        };
      },
    };

    const app = await buildApp({ db, env: testEnv, off: stubOff, voiceClient: mockVoice });

    // 1. All 3 matched with deterministic quantities/servings -> canAutoCommit: true
    const highRes = await app.inject({
      method: 'POST',
      url: '/api/log/voice/parse',
      headers: { cookie: sessionCookie },
      payload: {
        transcript: 'Log two bananas and one Bartlett pear and a 230g sweet potato for lunch',
        date: '2026-12-19',
      },
    });
    assert.equal(highRes.statusCode, 200);
    const highBody = highRes.json();
    assert.equal(highBody.canAutoCommit, true);
    assert.equal(highBody.items.length, 3);
    assert.ok(highBody.items.every((i: { confidence: string }) => i.confidence === 'high'));

    // Batch commit + in-app voice undo deletes all 3 entries cleanly
    const batchRes = await app.inject({
      method: 'POST',
      url: '/api/log/batch',
      headers: { cookie: sessionCookie },
      payload: {
        entries: highBody.items.map((i: { food: { id: string }; grams: number }) => ({
          foodId: i.food.id,
          grams: i.grams,
          slotId: highBody.slotId,
          loggedOn: highBody.date,
          gramsEstimated: true,
        })),
      },
    });
    assert.equal(batchRes.statusCode, 200);
    const createdIds = batchRes.json().map((e: { id: string }) => e.id);
    assert.equal(createdIds.length, 3);

    const undoRes = await app.inject({
      method: 'POST',
      url: '/api/log/voice/undo',
      headers: { cookie: sessionCookie },
      payload: { entryIds: createdIds },
    });
    assert.equal(undoRes.statusCode, 200);
    assert.equal(undoRes.json().deleted, 3);

    // 2. Ambiguous own-food match ("tuna" matches both Albacore Tuna and Albacore Tuna in Oil) -> canAutoCommit: false
    scenario = 'ambiguous';
    const ambRes = await app.inject({
      method: 'POST',
      url: '/api/log/voice/parse',
      headers: { cookie: sessionCookie },
      payload: { transcript: '1 serving of tuna for lunch', date: '2026-12-19' },
    });
    assert.equal(ambRes.statusCode, 200);
    const ambBody = ambRes.json();
    assert.equal(ambBody.canAutoCommit, false);
    assert.equal(ambBody.items[0].confidence, 'ambiguous');

    await app.close();
  });
});
