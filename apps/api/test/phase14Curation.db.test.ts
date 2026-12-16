import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { addDays, per100gFields, toDateKey } from '@eats/shared';
import { eq } from 'drizzle-orm';
import { buildApp } from '../src/app.ts';
import { createDb, type Database } from '../src/db/client.ts';
import { foods, logEntries, mealSlots, sessions, users } from '../src/db/schema.ts';
import { newSessionToken, sessionExpiry, SESSION_COOKIE } from '../src/lib/auth.ts';
import {
  getCurationQueue,
  getUsualsAndPinned,
  reorderPinnedFoods,
  updateFoodPrefs,
} from '../src/lib/curation.ts';
import { forPicking, searchLocal, upsertExternalFood } from '../src/lib/foods.ts';
import { createOffClient } from '../src/lib/off.ts';
import { resolveDay, saveDefaultMeal } from '../src/lib/planning.ts';
import { getTestDatabaseUrl } from './test-db.ts';

const DATABASE_URL = getTestDatabaseUrl();

describe('Phase 14: curation, usuals, repeat-yesterday, scale window & version (DB)', () => {
  if (!DATABASE_URL) {
    it.skip('requires TEST_DATABASE_URL', () => {});
    return;
  }

  const tag = `p14-${Date.now()}`;
  const today = toDateKey();
  const yesterday = addDays(today, -1);
  let db: Database;
  let close: () => Promise<void>;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let userId: string;
  let cookieHeader: string;
  let slotId: string;
  let fsFoodId: string;
  const createdFoodIds: string[] = [];

  before(async () => {
    const conn = createDb(DATABASE_URL);
    db = conn.db;
    close = conn.close;
    const [u] = await db
      .insert(users)
      .values({
        email: `${tag}@example.test`,
        passwordHash: 'not-used',
        displayName: 'Phase14 Test',
      })
      .returning({ id: users.id });
    userId = u!.id;

    const token = newSessionToken();
    await db.insert(sessions).values({
      id: token,
      userId,
      expiresAt: sessionExpiry(),
    });
    cookieHeader = `${SESSION_COOKIE}=${token}`;

    const [slot] = await db
      .insert(mealSlots)
      .values({ userId, name: 'Lunch', slug: 'lunch', sortOrder: 0 })
      .returning({ id: mealSlots.id });
    slotId = slot!.id;

    app = await buildApp({
      db,
      env: {
        DATABASE_URL,
        SESSION_SECRET: 'test-session-secret-0123456789abcdef',
        PUBLIC_URL: 'http://127.0.0.1:3000',
        PORT: 0,
        HOST: '127.0.0.1',
        NODE_ENV: 'test',
        OFF_USER_AGENT: 'BodyTrackerTest/1.0',
        FATSECRET_PREMIER: false,
        GEMINI_MODEL: 'gemini-3.5-flash',
        ANTHROPIC_MODEL: 'claude-3-5-sonnet-latest',
      },
      off: createOffClient({
        userAgent: 'BodyTrackerTest/1.0',
        fetchImpl: async () => new Response(JSON.stringify({ status: 0 }), { status: 404 }),
      }),
    });
  });

  after(async () => {
    if (app) await app.close();
    if (userId) await db.delete(users).where(eq(users.id, userId));
    for (const id of createdFoodIds) {
      await db.delete(foods).where(eq(foods.id, id));
    }
    await close();
  });

  it('overrides display name & icon on a FatSecret food, preserves prefs across barcode lookup & partial save, and survives refresh', async () => {
    const barcode = '041196891099';
    const fsFood = await upsertExternalFood(db, {
      source: 'fatsecret',
      sourceId: `${tag}-fs-1`,
      name: 'Kirkland Signature Chunk Light Tuna in Water',
      brand: 'Kirkland Signature',
      barcode,
      gramsUnknown: false,
      per100g: per100gFields({ kcal100g: 100, fat100g: 1, carbs100g: 0, protein100g: 22 }),
      servings: [{ label: '1 can', grams: 142 }],
    });
    fsFoodId = fsFood.id;
    createdFoodIds.push(fsFoodId);

    // Rename, pin, and set icon override.
    await updateFoodPrefs(db, userId, fsFoodId, {
      displayName: 'Canned Tuna',
      pinned: true,
      iconOverride: 'generic:tuna',
      curated: true,
    });

    // Partial update (only curated: true) must NEVER wipe displayName, pinnedOrder, or iconOverride.
    await updateFoodPrefs(db, userId, fsFoodId, { curated: true });

    // GET /api/foods/:id and GET /api/foods/barcode/:code must return hydrated prefs.
    const detailRes = await app.inject({
      method: 'GET',
      url: `/api/foods/${fsFoodId}`,
      headers: { cookie: cookieHeader },
    });
    assert.equal(detailRes.statusCode, 200);
    const detailBody = detailRes.json() as {
      name: string;
      originalName: string;
      pinnedOrder: number | null;
      iconOverride: string | null;
    };
    assert.equal(detailBody.name, 'Canned Tuna');
    assert.equal(detailBody.originalName, 'Kirkland Signature Chunk Light Tuna in Water');
    assert.notEqual(detailBody.pinnedOrder, null);
    assert.equal(detailBody.iconOverride, 'generic:tuna');

    // Bind barcode to user and scan via GET /api/foods/barcode/:code -> prefs intact!
    await app.inject({
      method: 'PUT',
      url: `/api/foods/barcode/${barcode}`,
      headers: { cookie: cookieHeader },
      payload: { foodId: fsFoodId },
    });
    const scanRes = await app.inject({
      method: 'GET',
      url: `/api/foods/barcode/${barcode}`,
      headers: { cookie: cookieHeader },
    });
    assert.equal(scanRes.statusCode, 200);
    const scanBody = scanRes.json() as {
      status: string;
      food: { name: string; originalName: string; pinnedOrder: number | null; iconOverride: string | null };
    };
    assert.equal(scanBody.status, 'ok');
    assert.equal(scanBody.food.name, 'Canned Tuna');
    assert.equal(scanBody.food.originalName, 'Kirkland Signature Chunk Light Tuna in Water');
    assert.notEqual(scanBody.food.pinnedOrder, null);
    assert.equal(scanBody.food.iconOverride, 'generic:tuna');

    // Log it on today and verify resolveDay shows custom display name + iconOverride.
    await db.insert(logEntries).values({
      userId,
      foodId: fsFoodId,
      slotId,
      status: 'eaten',
      loggedOn: today,
      grams: 142,
      kcal: 142,
      fatG: 1.4,
      carbsG: 0,
      proteinG: 31.2,
    });
    const day = await resolveDay(db, userId, today);
    const entry = day.slots[0]!.entries[0]!;
    assert.equal(entry.food.name, 'Canned Tuna');
    assert.equal(entry.food.originalName, 'Kirkland Signature Chunk Light Tuna in Water');
    assert.equal(entry.food.iconOverride, 'generic:tuna');

    // Searchable by BOTH custom display name AND original source name.
    const byDisplay = await searchLocal(db, userId, 'Canned Tuna', 10);
    assert.ok(byDisplay.some((f) => f.id === fsFoodId));
    const byOriginal = await searchLocal(db, userId, 'Kirkland', 10);
    assert.ok(byOriginal.some((f) => f.id === fsFoodId));

    // Refreshing macros from FatSecret updates macros but NEVER overwrites displayName.
    await upsertExternalFood(db, {
      source: 'fatsecret',
      sourceId: `${tag}-fs-1`,
      name: 'Kirkland Signature Chunk Light Tuna in Water',
      brand: 'Kirkland Signature',
      barcode,
      gramsUnknown: false,
      per100g: per100gFields({ kcal100g: 105, fat100g: 1.2, carbs100g: 0, protein100g: 23 }),
      servings: [{ label: '1 can', grams: 142 }],
    });
    const [refreshedRow] = await db.select().from(foods).where(eq(foods.id, fsFoodId));
    const [hydrated] = await forPicking(db, userId, [refreshedRow!]);
    assert.equal(hydrated!.name, 'Canned Tuna');
    assert.equal(hydrated!.originalName, 'Kirkland Signature Chunk Light Tuna in Water');
    assert.equal(hydrated!.kcal100g, 105);
    assert.equal(hydrated!.iconOverride, 'generic:tuna');
  });

  it('repeat-yesterday copies slot entries and replaceDefault avoids double-counting active virtual defaults', async () => {
    const [slot2] = await db
      .insert(mealSlots)
      .values({ userId, name: 'Dinner', slug: 'dinner', sortOrder: 1 })
      .returning({ id: mealSlots.id });
    const [chicken] = await db
      .insert(foods)
      .values({
        source: 'custom',
        createdBy: userId,
        name: 'Grilled Chicken',
        kcal100g: 165,
        fat100g: 3.6,
        carbs100g: 0,
        protein100g: 31,
      })
      .returning({ id: foods.id });

    // Put a default meal on Dinner effective from 2 days ago, AND log a real entry yesterday.
    await saveDefaultMeal(db, userId, slot2!.id, addDays(today, -2), [
      { foodId: chicken!.id, grams: 200, gramsEstimated: false },
    ]);
    await db.insert(logEntries).values({
      userId,
      foodId: chicken!.id,
      slotId: slot2!.id,
      status: 'eaten',
      loggedOn: yesterday,
      grams: 150,
      kcal: 247.5,
      fatG: 5.4,
      carbsG: 0,
      proteinG: 46.5,
    });

    // Verify GET /api/log/occupied detects the active virtual default on today for slot2.
    const occRes = await app.inject({
      method: 'GET',
      url: `/api/log/occupied?from=${today}&to=${today}&slotId=${slot2!.id}`,
      headers: { cookie: cookieHeader },
    });
    assert.equal(occRes.statusCode, 200);
    assert.deepEqual((occRes.json() as { occupiedDates: string[] }).occupiedDates, [today]);

    // Calling repeat-yesterday with replaceDefault: true skips today's virtual default and copies yesterday's items.
    const repRes = await app.inject({
      method: 'POST',
      url: '/api/log/repeat-yesterday',
      headers: { cookie: cookieHeader },
      payload: { date: today, slotId: slot2!.id, replaceDefault: true },
    });
    assert.equal(repRes.statusCode, 200);
    const repBody = repRes.json() as {
      copied: number;
      entryIds: string[];
      fromDate: string;
      replacedDefault?: boolean;
    };
    assert.equal(repBody.fromDate, yesterday);
    assert.equal(repBody.copied, 2);
    assert.equal(repBody.entryIds.length, 2);
    assert.equal(repBody.replacedDefault, true);

    const todayResolved = await resolveDay(db, userId, today);
    const dinnerSlot = todayResolved.slots.find((s) => s.id === slot2!.id)!;
    // Today's virtual default was skipped, so no virtual default entries remain alongside copied ones.
    assert.equal(dinnerSlot.defaultState, 'skipped');
    assert.equal(dinnerSlot.entries.length, 2);
    assert.ok(dinnerSlot.entries.every((e) => !e.fromDefault));
  });

  it('GET/PUT /api/profile round-trips scaleMinLb/scaleMaxLb and rejects invalid full or partial windows', async () => {
    const baseProfile = {
      sex: null,
      birthDate: null,
      heightCm: null,
      activityLevel: null,
      targetWeightKg: null,
      useOff: true,
      useOffBarcode: true,
    };
    const badRes = await app.inject({
      method: 'PUT',
      url: '/api/profile',
      headers: { cookie: cookieHeader },
      payload: { ...baseProfile, scaleMinLb: 220, scaleMaxLb: 180 },
    });
    assert.equal(badRes.statusCode, 400);

    const putRes = await app.inject({
      method: 'PUT',
      url: '/api/profile',
      headers: { cookie: cookieHeader },
      payload: { ...baseProfile, scaleMinLb: 155, scaleMaxLb: 225 },
    });
    assert.equal(putRes.statusCode, 200);
    const putBody = putRes.json() as { scaleMinLb: number | null; scaleMaxLb: number | null };
    assert.equal(putBody.scaleMinLb, 155);
    assert.equal(putBody.scaleMaxLb, 225);

    // Partial PUT with scaleMinLb >= stored scaleMaxLb (225) must be rejected with 400.
    const partialBad = await app.inject({
      method: 'PUT',
      url: '/api/profile',
      headers: { cookie: cookieHeader },
      payload: { ...baseProfile, scaleMinLb: 240 },
    });
    assert.equal(partialBad.statusCode, 400);

    const getRes = await app.inject({
      method: 'GET',
      url: '/api/profile',
      headers: { cookie: cookieHeader },
    });
    assert.equal(getRes.statusCode, 200);
    const getBody = getRes.json() as { scaleMinLb: number | null; scaleMaxLb: number | null };
    assert.equal(getBody.scaleMinLb, 155);
    assert.equal(getBody.scaleMaxLb, 225);
  });

  it('GET /api/version matches apps/api/package.json and git HEAD', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/version' });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { version: string; commit: string };
    const apiPkg = JSON.parse(
      readFileSync(
        join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'package.json'),
        'utf8',
      ),
    ) as { version: string };
    const expectedCommit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      encoding: 'utf8',
    }).trim();
    assert.equal(body.version, apiPkg.version);
    assert.equal(body.commit, expectedCommit);
  });

  it('ranks usuals by frequency, keeps pinned staples in fixed drag order, and leaves curation queue uncapped', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 22; i++) {
      const [f] = await db
        .insert(foods)
        .values({
          source: 'custom',
          createdBy: userId,
          name: `Staple Food ${i}`,
          kcal100g: 100 + i,
          fat100g: 2,
          carbs100g: 10,
          protein100g: 10,
        })
        .returning({ id: foods.id });
      ids.push(f!.id);
    }

    for (let i = 0; i < ids.length; i++) {
      const count = i === 0 ? 5 : i === 1 ? 4 : 1;
      for (let c = 0; c < count; c++) {
        await db.insert(logEntries).values({
          userId,
          foodId: ids[i]!,
          slotId,
          status: 'eaten',
          loggedOn: today,
          grams: 100,
          kcal: 100,
          fatG: 2,
          carbsG: 10,
          proteinG: 10,
        });
      }
    }

    // Unpin any earlier test food so exact pinned order can be asserted with deepEqual.
    const beforePins = await getUsualsAndPinned(db, userId);
    for (const p of beforePins.pinned) {
      await updateFoodPrefs(db, userId, p.id, { pinned: false });
    }

    await updateFoodPrefs(db, userId, ids[2]!, { pinned: true });
    await updateFoodPrefs(db, userId, ids[3]!, { pinned: true });
    await reorderPinnedFoods(db, userId, [ids[3]!, ids[2]!]);

    const usuals = await getUsualsAndPinned(db, userId);
    assert.deepEqual(
      usuals.pinned.map((f) => f.id),
      [ids[3]!, ids[2]!],
    );
    assert.equal(usuals.usuals[0]!.id, ids[0]!);
    assert.equal(usuals.usuals[1]!.id, ids[1]!);
    assert.ok(!usuals.usuals.some((f) => f.id === ids[2]! || f.id === ids[3]!));

    const queue = await getCurationQueue(db, userId);
    assert.ok(queue.total >= 23, `expected uncapped queue >= 23, got ${queue.total}`);
    assert.equal(queue.polished, 1);
  });

  it('includes cached never-logged FatSecret foods in curation queue, keeps them after deleting log entries, and persists polished state', async () => {
    // 1. Cache two FatSecret foods (simulating opening detail from search without logging).
    const olderFs = await upsertExternalFood(db, {
      source: 'fatsecret',
      sourceId: `${tag}-fs-never-1`,
      name: 'StarKist Wild Pink Salmon Older',
      brand: 'StarKist',
      barcode: '0080000999001',
      gramsUnknown: false,
      per100g: per100gFields({ kcal100g: 110, fat100g: 2, carbs100g: 0, protein100g: 23 }),
      servings: [{ label: '1 can', grams: 142 }],
    });
    // Ensure distinct offFetchedAt / createdAt timestamps for deterministic ordering.
    await db
      .update(foods)
      .set({
        offFetchedAt: new Date(Date.now() - 60_000),
        createdAt: new Date(Date.now() - 60_000),
      })
      .where(eq(foods.id, olderFs.id));

    const newerFs = await upsertExternalFood(db, {
      source: 'fatsecret',
      sourceId: `${tag}-fs-never-2`,
      name: 'Chicken of the Sea Pink Salmon Newer',
      brand: 'Chicken of the Sea',
      barcode: '0048000999002',
      gramsUnknown: false,
      per100g: per100gFields({ kcal100g: 100, fat100g: 1.5, carbs100g: 0, protein100g: 21 }),
      servings: [{ label: '1 can', grams: 142 }],
    });

    const q1Res = await app.inject({
      method: 'GET',
      url: '/api/foods/curation-queue',
      headers: { cookie: cookieHeader },
    });
    assert.equal(q1Res.statusCode, 200);
    const q1 = q1Res.json() as {
      total: number;
      polished: number;
      items: { id: string; name: string; logCount?: number; curatedAt?: string | null }[];
    };
    const idxNewer = q1.items.findIndex((f) => f.id === newerFs.id);
    const idxOlder = q1.items.findIndex((f) => f.id === olderFs.id);
    assert.ok(idxNewer >= 0, 'cached FatSecret food (newer) should appear in curation queue');
    assert.ok(idxOlder >= 0, 'cached FatSecret food (older) should appear in curation queue');
    assert.equal(q1.items[idxNewer]!.logCount, 0);
    assert.equal(q1.items[idxOlder]!.logCount, 0);
    // Logged foods come before never-logged cached foods; newer cached comes before older cached.
    const lastLoggedIdx = q1.items.reduce(
      (acc, f, idx) => ((f.logCount ?? 0) > 0 ? idx : acc),
      -1,
    );
    assert.ok(idxNewer > lastLoggedIdx, 'never-logged foods must come after logged foods');
    assert.ok(idxNewer < idxOlder, 'most recently cached food must come before older cached food');

    // 2. Log newerFs, polish it, then delete the log entry -> must remain in queue with polished state intact.
    const logRes = await app.inject({
      method: 'POST',
      url: '/api/log',
      headers: { cookie: cookieHeader },
      payload: {
        foodId: newerFs.id,
        grams: 142,
        slotId,
        loggedOn: today,
        status: 'eaten',
      },
    });
    assert.equal(logRes.statusCode, 200);
    const entryId = (logRes.json() as { id: string }).id;

    const polishRes = await app.inject({
      method: 'PATCH',
      url: `/api/foods/${newerFs.id}/prefs`,
      headers: { cookie: cookieHeader },
      payload: { displayName: 'Pink Salmon', curated: true },
    });
    assert.equal(polishRes.statusCode, 200);

    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/log/${entryId}`,
      headers: { cookie: cookieHeader },
    });
    assert.equal(delRes.statusCode, 200);

    const q2Res = await app.inject({
      method: 'GET',
      url: '/api/foods/curation-queue',
      headers: { cookie: cookieHeader },
    });
    assert.equal(q2Res.statusCode, 200);
    const q2 = q2Res.json() as {
      total: number;
      polished: number;
      items: { id: string; name: string; logCount?: number; curatedAt?: string | null }[];
    };
    const afterNewerIdx = q2.items.findIndex((f) => f.id === newerFs.id);
    const afterOlderIdx = q2.items.findIndex((f) => f.id === olderFs.id);
    assert.ok(afterNewerIdx >= 0, 'food must stay in curation queue after deleting its only log entry');
    assert.equal(q2.items[afterNewerIdx]!.logCount, 0);
    assert.equal(q2.items[afterNewerIdx]!.name, 'Pink Salmon');
    assert.ok(q2.items[afterNewerIdx]!.curatedAt, 'polished state must persist after deleting log entry');
    assert.equal(q2.polished, q1.polished + 1, 'polished count must cover full queue including never-logged');
    // Polished sinks to bottom within the never-logged group (after unpolished olderFs).
    assert.ok(
      afterNewerIdx > afterOlderIdx,
      'polished never-logged food must sink below unpolished never-logged food',
    );
  });
});
