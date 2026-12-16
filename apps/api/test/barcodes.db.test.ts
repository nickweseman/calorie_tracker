import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { eq, inArray } from 'drizzle-orm';
import { createDb, type Database } from '../src/db/client.ts';
import { foods, users } from '../src/db/schema.ts';
import {
  assignBarcodeToFood,
  barcodesOf,
  insertCustomFood,
  recentBarcodeScans,
  recordBarcodeScan,
  setFoodBarcodes,
  upsertExternalFood,
} from '../src/lib/foods.ts';
import { lookupBarcode, type SourceClients } from '../src/lib/sources.ts';

const ENV_FILE = new URL('../../../.env', import.meta.url);
if (!process.env.DATABASE_URL && existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
const DATABASE_URL = process.env.DATABASE_URL;

describe('multi-barcode, reassignment and scan history', { skip: !DATABASE_URL }, () => {
  let db: Database;
  let close: () => Promise<void>;
  let userId: string;
  const sharedFoodIds: string[] = [];
  const tag = `${Date.now()}`;

  const emptyClients: SourceClients = {
    off: {
      search: async () => [],
      product: async (barcode) => ({ status: 'not_found', barcode }),
    },
    usda: {
      search: async () => [],
      food: async () => null,
      byBarcode: async () => null,
    },
    fatsecret: null,
  };

  const sources = {
    useOff: false,
    useOffBarcode: false,
    useUsda: false,
    useFatsecret: false,
  };

  before(async () => {
    ({ db, close } = createDb(DATABASE_URL!));
    const [u] = await db
      .insert(users)
      .values({
        email: `barcodes-test-${tag}@example.invalid`,
        passwordHash: 'x',
        displayName: 'Barcodes test',
      })
      .returning({ id: users.id });
    userId = u!.id;
  });

  after(async () => {
    if (sharedFoodIds.length > 0) {
      await db.delete(foods).where(inArray(foods.id, sharedFoodIds));
    }
    if (userId) await db.delete(users).where(eq(users.id, userId));
    await close();
  });

  it('binds multiple barcodes to one food and matches across leading zeros', async () => {
    const codeA = `041196${tag.slice(-6)}`;
    const codeB = `081196${tag.slice(-6)}`;
    const row = await insertCustomFood(db, userId, {
      name: `Greek Yogurt ${tag}`,
      kcal100g: 59,
      fat100g: 0.4,
      carbs100g: 3.6,
      protein100g: 10.3,
      barcodes: [codeA, codeB],
    });

    const codes = await barcodesOf(db, userId, row.id, row.barcode);
    assert.deepEqual(codes, [codeA, codeB]);

    // Both codes — and an EAN-13 leading-zero variant — resolve to this food.
    const r1 = await lookupBarcode(db, userId, `0${codeA}`, emptyClients, sources);
    assert.equal(r1.status, 'ok');
    assert.equal(r1.food.id, row.id);

    const r2 = await lookupBarcode(db, userId, codeB, emptyClients, sources);
    assert.equal(r2.status, 'ok');
    assert.equal(r2.food.id, row.id);

    // Updating the barcode list removes old ones cleanly.
    const remaining = await setFoodBarcodes(db, userId, row.id, [codeB]);
    assert.deepEqual(remaining, [codeB]);
    const gone = await lookupBarcode(db, userId, codeA, emptyClients, {
      ...sources,
      useOffBarcode: true,
    });
    assert.equal(gone.status, 'not_found');
  });

  it('lets a user reassign a wrong USDA barcode match to another food', async () => {
    const code = `091196${tag.slice(-6)}`;
    const wrongUsda = await upsertExternalFood(db, {
      source: 'usda',
      sourceId: `999${tag.slice(-6)}`,
      name: 'Wrong USDA Match',
      brand: 'Oops',
      barcode: code,
      per100g: {
        kcal100g: 200,
        fat100g: 10,
        carbs100g: 20,
        protein100g: 5,
        satFat100g: null,
        transFat100g: null,
        cholesterolMg100g: null,
        sodiumMg100g: null,
        fiber100g: null,
        sugars100g: null,
        addedSugars100g: null,
        sugarAlcohols100g: null,
        allulose100g: null,
        vitaminDMcg100g: null,
        calciumMg100g: null,
        ironMg100g: null,
        potassiumMg100g: null,
        alcohol100g: null,
      },
      gramsUnknown: false,
      servings: [],
    });
    sharedFoodIds.push(wrongUsda.id);

    // Initially returns the cached USDA food.
    const beforeAssign = await lookupBarcode(db, userId, code, emptyClients, sources);
    assert.equal(beforeAssign.status, 'ok');
    assert.equal(beforeAssign.food.id, wrongUsda.id);

    // Reassign to the user's real custom food.
    const rightFood = await insertCustomFood(db, userId, {
      name: `Real Product ${tag}`,
      kcal100g: 120,
      fat100g: 2,
      carbs100g: 10,
      protein100g: 15,
    });
    const assigned = await assignBarcodeToFood(db, userId, code, rightFood.id);
    assert.ok(assigned);
    assert.equal(assigned.id, rightFood.id);

    // Next lookup returns the user's reassigned food instead of the wrong USDA one.
    const afterAssign = await lookupBarcode(db, userId, code, emptyClients, sources);
    assert.equal(afterAssign.status, 'ok');
    assert.equal(afterAssign.food.id, rightFood.id);
  });

  it('records scan history deduplicated by barcode, most recent first', async () => {
    const code1 = `051196${tag.slice(-6)}`;
    const code2 = `061196${tag.slice(-6)}`;
    const food = await insertCustomFood(db, userId, {
      name: `Cottage Cheese ${tag}`,
      kcal100g: 80,
      fat100g: 2.5,
      carbs100g: 3,
      protein100g: 12,
    });

    await recordBarcodeScan(db, userId, code1, 'ok', food.id);
    await new Promise((r) => setTimeout(r, 15));
    await recordBarcodeScan(db, userId, code2, 'not_found', null);
    await new Promise((r) => setTimeout(r, 15));
    // Re-scanning code1 with a leading zero updates the same row and moves it to the top.
    await recordBarcodeScan(db, userId, `0${code1}`, 'ok', food.id);

    const history = await recentBarcodeScans(db, userId, 10);
    assert.equal(history[0]?.barcode, `0${code1}`);
    assert.equal(history[0]?.food?.id, food.id);
    assert.equal(history[1]?.barcode, code2);
    assert.equal(history[1]?.status, 'not_found');
  });
});
