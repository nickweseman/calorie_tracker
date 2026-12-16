/**
 * The US food sources against a real database, with the network faked:
 * storing a USDA or FatSecret food by (source, source_id), the search order
 * across sources, opening a hit, the barcode lookup order, and the MCP tools.
 * Never calls the real APIs. Uses DATABASE_URL from the repo's .env and skips
 * without one; removes its user and every food it made afterwards.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import type { ExternalCandidate } from '@eats/shared';
import { eq, inArray, like, or } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';
import { createDb } from '../src/db/client.ts';
import { foods, foodServings, users } from '../src/db/schema.ts';
import { loadEnv } from '../src/env.ts';
import { createSession, SESSION_COOKIE } from '../src/lib/auth.ts';
import type { ExternalFood } from '../src/lib/external.ts';
import type { FatSecretClient } from '../src/lib/fatsecret.ts';
import { upsertExternalFood } from '../src/lib/foods.ts';
import { createOffClient } from '../src/lib/off.ts';
import type { UsdaClient } from '../src/lib/usda.ts';
import { toCandidate } from '../src/lib/usda.ts';
import { callTool } from '../src/routes/mcp.ts';

const ENV_FILE = new URL('../../../.env', import.meta.url);
if (!process.env.DATABASE_URL && existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
const skip = process.env.DATABASE_URL ? false : 'no DATABASE_URL';

/** A word no real food has, so searches see only this test's foods. */
const TAG = `zqx${Date.now().toString(36)}`;
/** Source ids no real food has. */
const ID = (n: number) => `9${Date.now().toString().slice(-8)}${n}`;
const per100g = (kcal: number, fat: number, carbs: number, protein: number) => ({
  kcal100g: kcal,
  fat100g: fat,
  carbs100g: carbs,
  protein100g: protein,
  satFat100g: null,
  transFat100g: null,
  cholesterolMg100g: null,
  sodiumMg100g: 400,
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
});

const usdaFood: ExternalFood = {
  source: 'usda',
  sourceId: ID(1),
  name: `Cottage Cheese ${TAG}`,
  brand: 'Daisy',
  barcode: `0${ID(1).slice(0, 11)}`,
  per100g: per100g(98, 4.3, 3.4, 11.1),
  gramsUnknown: false,
  servings: [{ label: '0.5 cup', grams: 113 }],
};
const usdaOther: ExternalFood = {
  ...usdaFood,
  sourceId: ID(2),
  brand: 'Good Culture',
  barcode: null,
};
const bigMac: ExternalFood = {
  source: 'fatsecret',
  sourceId: ID(3),
  name: `Big Mac ${TAG}`,
  brand: "McDonald's",
  barcode: null,
  per100g: per100g(580, 34, 45, 25),
  gramsUnknown: true,
  servings: [{ label: '1 serving', grams: 100 }],
};

describe('US food sources against the database', { skip }, () => {
  let conn: ReturnType<typeof createDb>;
  let app: FastifyInstance;
  let userId: string;
  let cookie: string;
  const asked = { usdaSearch: 0, usdaFood: 0, usdaBarcode: 0, fsSearch: 0, fsFood: 0 };

  const usda = {
    async search() {
      asked.usdaSearch++;
      return [usdaFood, usdaOther];
    },
    async food(id: string) {
      asked.usdaFood++;
      return [usdaFood, usdaOther].find((f) => f.sourceId === id) ?? null;
    },
    async byBarcode(code: string) {
      asked.usdaBarcode++;
      return code.replace(/^0+/, '') === usdaFood.barcode!.replace(/^0+/, '') ? usdaFood : null;
    },
  } as unknown as UsdaClient;
  const fatsecret = {
    async search(): Promise<ExternalCandidate[]> {
      asked.fsSearch++;
      return [
        { ...toCandidate(bigMac), summary: 'Per 1 serving - Calories: 580kcal' },
        // Same name and brand as a USDA hit: FatSecret's copy wins (FatSecret > USDA).
        { ...toCandidate(usdaOther), source: 'fatsecret', sourceId: ID(4) },
      ];
    },
    async food(id: string) {
      asked.fsFood++;
      return id === bigMac.sourceId ? bigMac : null;
    },
    async byBarcode() {
      return null;
    },
    async autocomplete() {
      return [];
    },
    status() {
      return {
        configured: true,
        premierFlag: true,
        edition: 'premier' as const,
        scopes: ['barcode', 'basic', 'premier'],
        barcodeEnabled: true,
        autocompleteEnabled: true,
        lastError: null,
      };
    },
  } as unknown as FatSecretClient;
  // Open Food Facts must not be reached: every test here stays off the network.
  const off = createOffClient({
    userAgent: 'test',
    fetchImpl: (async () => {
      throw new Error('network');
    }) as unknown as typeof fetch,
  });

  before(async () => {
    const env = loadEnv({ ...process.env, NODE_ENV: 'test' });
    conn = createDb(env.DATABASE_URL, { max: 2 });
    app = await buildApp({ db: conn.db, env, off, usda, fatsecret });
    const [user] = await conn.db
      .insert(users)
      .values({
        email: `sources-test-${Date.now()}@example.invalid`,
        passwordHash: 'x',
        displayName: 'Sources test',
        // Open Food Facts off, so nothing is asked of it.
        useOff: false,
        useOffBarcode: false,
      })
      .returning();
    userId = user!.id;
    const { token } = await createSession(conn.db, userId);
    cookie = `${SESSION_COOKIE}=${token}`;
  });

  after(async () => {
    if (!conn) return;
    if (userId) await conn.db.delete(users).where(eq(users.id, userId));
    // Log entries went with the user; now every food this test made.
    await conn.db
      .delete(foods)
      .where(or(like(foods.name, `%${TAG}%`), inArray(foods.sourceId, [ID(1), ID(2), ID(3), ID(4)])));
    await app?.close();
    await conn.close();
  });

  const call = (method: 'GET' | 'POST', url: string, payload?: unknown) =>
    app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });

  it('stores an external food once per (source, source id), refreshing it in place', async () => {
    const first = await upsertExternalFood(conn.db, usdaFood);
    const again = await upsertExternalFood(conn.db, {
      ...usdaFood,
      per100g: { ...usdaFood.per100g, kcal100g: 99 },
    });
    assert.equal(again.id, first.id);
    assert.equal(again.kcal100g, 99);
    assert.equal(again.sourceId, usdaFood.sourceId);
    const rows = await conn.db
      .select()
      .from(foods)
      .where(eq(foods.sourceId, usdaFood.sourceId));
    assert.equal(rows.length, 1);
    const servings = await conn.db
      .select()
      .from(foodServings)
      .where(eq(foodServings.foodId, first.id));
    assert.equal(servings.length, 1, 'portions are not duplicated by a refresh');
  });

  it('keeps a GTIN on one USDA row only', async () => {
    const twin = await upsertExternalFood(conn.db, { ...usdaOther, barcode: usdaFood.barcode });
    assert.equal(twin.barcode, null);
  });

  it('searches yours, then USDA, then FatSecret, without what is held or repeated', async () => {
    await call('POST', '/api/foods', {
      name: `Cottage Cheese ${TAG} homemade`,
      kcal100g: 90,
      fat100g: 4,
      carbs100g: 3,
      protein100g: 11,
    });
    const res = await call('GET', `/api/foods/search?q=${TAG}`);
    assert.equal(res.statusCode, 200, res.body);
    const body = res.json();
    assert.deepEqual(
      body.local.map((f: { source: string }) => f.source),
      ['custom', 'usda', 'usda'],
      'your own first, then held USDA foods',
    );
    assert.deepEqual(body.usda, [], 'both USDA hits are held already');
    assert.deepEqual(
      body.fatsecret.map((c: { sourceId: string }) => c.sourceId),
      [bigMac.sourceId],
      'a FatSecret copy of a held USDA food is dropped',
    );
    assert.deepEqual(body.off, []);
  });

  it('opens a FatSecret hit, storing it grams-unknown; a second open is local', async () => {
    const before = asked.fsFood;
    const res = await call('POST', '/api/foods/external', {
      source: 'fatsecret',
      sourceId: bigMac.sourceId,
    });
    assert.equal(res.statusCode, 200, res.body);
    const food = res.json();
    assert.equal(food.source, 'fatsecret');
    assert.equal(food.gramsUnknown, true);
    assert.deepEqual(
      food.servings.map((s: { label: string; grams: number }) => [s.label, s.grams]),
      [['1 serving', 100]],
    );
    const again = await call('POST', '/api/foods/external', {
      source: 'fatsecret',
      sourceId: bigMac.sourceId,
    });
    assert.equal(again.json().id, food.id);
    assert.equal(asked.fsFood, before + 1, 'the second open came from the database');
    const missing = await call('POST', '/api/foods/external', {
      source: 'fatsecret',
      sourceId: '1',
    });
    assert.equal(missing.statusCode, 404);
  });

  it('looks a barcode up in your own foods first, then USDA', async () => {
    const ownCode = `0${ID(7).slice(0, 11)}`;
    await call('POST', '/api/foods', {
      name: `Own ${TAG}`,
      barcode: ownCode,
      kcal100g: 50,
      fat100g: 1,
      carbs100g: 1,
      protein100g: 1,
    });
    const own = await call('GET', `/api/foods/barcode/${ownCode.slice(1)}`);
    assert.equal(own.json().food.name, `Own ${TAG}`, 'leading zeros aside');

    const viaUsda = await call('GET', `/api/foods/barcode/${usdaFood.barcode}`);
    assert.equal(viaUsda.statusCode, 200, viaUsda.body);
    assert.equal(viaUsda.json().food.source, 'usda');

    const none = await call('GET', '/api/foods/barcode/12345670');
    assert.equal(none.statusCode, 200, 'OFF off: offered manual entry');
    assert.equal(none.json().status, 'incomplete');
  });

  it('lets an assistant search the databases and log a hit by its reference', async () => {
    const owner = { id: userId, email: 'x', displayName: 'x', tokenId: 'x', origin: 'claude' as const };
    const clients = { off, usda, fatsecret };
    const search = await callTool(conn.db, owner, 'search_foods', { query: TAG }, clients);
    const out = search.content[0]!.text;
    // Everything the fakes offer is held by now: yours, then FatSecret, then USDA.
    const at = (s: string) => out.indexOf(s);
    assert.ok(at("the user's own") < at('FatSecret —'), out);
    assert.ok(at('FatSecret —') < at('USDA FoodData Central'), out);
    assert.match(out, /Powered by fatsecret/);

    const ref = `fatsecret:${bigMac.sourceId}`;
    const got = await callTool(conn.db, owner, 'get_food', { id: ref }, clients);
    assert.match(got.content[0]!.text, /weight unknown, values are per 1 serving/);

    const logged = await callTool(
      conn.db,
      owner,
      'log_food',
      { foodId: ref, grams: 150, meal: 'dinner' },
      clients,
    );
    assert.equal(logged.isError, false, logged.content[0]!.text);
    assert.match(logged.content[0]!.text, /1\.5 servings \(weight unknown\)/);
    assert.match(logged.content[0]!.text, /870 kcal/, 'snapshotted on the nominal 100 g');

    const byCode = await callTool(
      conn.db,
      owner,
      'lookup_barcode',
      { barcode: usdaFood.barcode },
      clients,
    );
    assert.match(byCode.content[0]!.text, /USDA FoodData Central/);
  });
});
