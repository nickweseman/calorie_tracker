import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { per100gFields } from '@eats/shared';
import { eq } from 'drizzle-orm';
import { createDb, type Database } from '../src/db/client.ts';
import { foods, logEntries, mealSlots, users } from '../src/db/schema.ts';
import {
  getCurationQueue,
  getUsualsAndPinned,
  reorderPinnedFoods,
  updateFoodPrefs,
} from '../src/lib/curation.ts';
import { forPicking, searchLocal, upsertExternalFood } from '../src/lib/foods.ts';
import { resolveDay } from '../src/lib/planning.ts';
import { getTestDatabaseUrl } from './test-db.ts';

const DATABASE_URL = getTestDatabaseUrl();

describe('Phase 14 WS2 & WS3: pinned staples, usuals, display-name & icon curation (DB)', () => {
  if (!DATABASE_URL) {
    it.skip('requires TEST_DATABASE_URL', () => {});
    return;
  }

  const tag = `p14-${Date.now()}`;
  let db: Database;
  let close: () => Promise<void>;
  let userId: string;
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

    const [slot] = await db
      .insert(mealSlots)
      .values({ userId, name: 'Lunch', slug: 'lunch', sortOrder: 0 })
      .returning({ id: mealSlots.id });
    slotId = slot!.id;
  });

  after(async () => {
    if (userId) await db.delete(users).where(eq(users.id, userId));
    for (const id of createdFoodIds) {
      await db.delete(foods).where(eq(foods.id, id));
    }
    await close();
  });

  it('overrides display name & icon on a FatSecret food, stays searchable by original name, and survives source refresh', async () => {
    const fsFood = await upsertExternalFood(db, {
      source: 'fatsecret',
      sourceId: `${tag}-fs-1`,
      name: 'Kirkland Signature Chunk Light Tuna in Water',
      brand: 'Kirkland Signature',
      barcode: null,
      gramsUnknown: false,
      per100g: per100gFields({ kcal100g: 100, fat100g: 1, carbs100g: 0, protein100g: 22 }),
      servings: [{ label: '1 can', grams: 142 }],
    });
    fsFoodId = fsFood.id;
    createdFoodIds.push(fsFoodId);

    // Rename & set icon override.
    await updateFoodPrefs(db, userId, fsFoodId, {
      displayName: 'Canned Tuna',
      iconOverride: 'generic:tuna',
      curated: true,
    });

    // Log it on Today and verify resolveDay shows the custom display name + iconOverride.
    await db.insert(logEntries).values({
      userId,
      foodId: fsFoodId,
      slotId,
      status: 'eaten',
      loggedOn: '2026-12-16',
      grams: 142,
      kcal: 142,
      fatG: 1.4,
      carbsG: 0,
      proteinG: 31.2,
    });

    const day = await resolveDay(db, userId, '2026-12-16');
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
      barcode: null,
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

    // Log Staple Food 0 three times, Staple Food 1 two times, and the rest once.
    const today = '2026-12-16';
    for (let i = 0; i < ids.length; i++) {
      const count = i === 0 ? 3 : i === 1 ? 2 : 1;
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

    // Pin Staple Food 2 and Staple Food 3, then reorder so 3 comes before 2.
    await updateFoodPrefs(db, userId, ids[2]!, { pinned: true });
    await updateFoodPrefs(db, userId, ids[3]!, { pinned: true });
    await reorderPinnedFoods(db, userId, [ids[3]!, ids[2]!]);

    const usuals = await getUsualsAndPinned(db, userId);
    assert.deepEqual(
      usuals.pinned.map((f) => f.id),
      [ids[3]!, ids[2]!],
    );
    // Staple Food 0 (logged 3x) must lead unpinned usuals ahead of Staple Food 1 (logged 2x).
    assert.equal(usuals.usuals[0]!.id, ids[0]!);
    assert.equal(usuals.usuals[1]!.id, ids[1]!);
    // Pinned foods are excluded from unpinned usuals.
    assert.ok(!usuals.usuals.some((f) => f.id === ids[2]! || f.id === ids[3]!));

    // Curation queue must NOT be capped at 20 (we have 23 logged foods).
    const queue = await getCurationQueue(db, userId);
    assert.ok(queue.total >= 23, `expected uncapped queue >= 23, got ${queue.total}`);
    assert.equal(queue.polished, 1); // fsFoodId was marked curated above
  });
});
