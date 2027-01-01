/** search_food_log against a real database, with invented data. */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { addDays, toDateKey } from '@eats/shared';
import { eq } from 'drizzle-orm';
import { createDb } from '../src/db/client.ts';
import { dayNotes, foods, logEntries, mealSlots, users } from '../src/db/schema.ts';
import { searchFoodLog } from '../src/lib/foodLogSearch.ts';
import { callTool } from '../src/routes/mcp.ts';
import { getTestDatabaseUrl } from './test-db.ts';

const TEST_DATABASE_URL = getTestDatabaseUrl();
const skip = TEST_DATABASE_URL ? false : 'no TEST_DATABASE_URL';

describe('searchFoodLog', { skip }, () => {
  let conn: ReturnType<typeof createDb>;
  let userId = '';
  let otherId = '';
  const today = toDateKey();
  const longAgo = addDays(today, -900);

  before(async () => {
    conn = createDb(TEST_DATABASE_URL!, { max: 1 });
    const person = async (name: string) => {
      const [user] = await conn.db
        .insert(users)
        .values({ email: `${name}-${Date.now()}@example.invalid`, passwordHash: 'x', displayName: name })
        .returning();
      const [slot] = await conn.db
        .insert(mealSlots)
        .values({ userId: user!.id, name: 'Lunch', sortOrder: 1 })
        .returning();
      const [food] = await conn.db
        .insert(foods)
        .values({
          source: 'custom',
          name: '100% Test Soup',
          brand: 'Acme',
          kcal100g: 50,
          fat100g: 1,
          carbs100g: 5,
          protein100g: 2,
          createdBy: user!.id,
        })
        .returning();
      await conn.db.insert(logEntries).values(
        [longAgo, today].map((loggedOn) => ({
          userId: user!.id,
          foodId: food!.id,
          slotId: slot!.id,
          loggedOn,
          grams: 200,
          kcal: 100,
          fatG: 2,
          carbsG: 10,
          proteinG: 4,
          note: loggedOn === longAgo ? 'with crackers' : null,
        })),
      );
      return user!.id;
    };
    userId = await person('food-log-search');
    otherId = await person('food-log-search-other');
    await conn.db.insert(dayNotes).values({ userId, date: longAgo, note: 'Big soup day' });
  });

  after(async () => {
    if (!conn) return;
    for (const id of [userId, otherId].filter(Boolean)) {
      await conn.db.delete(users).where(eq(users.id, id));
      await conn.db.delete(foods).where(eq(foods.createdBy, id));
    }
    await conn.close();
  });

  it('finds entries of any age and day notes, and only the user\'s own', async () => {
    const found = await searchFoodLog(conn.db, userId, { query: 'SOUP', limit: 20 });
    assert.equal(found.count, 3);
    assert.deepEqual(found.results[0], {
      id: found.results[0]!.id,
      type: 'entry',
      title: '100% Test Soup (Acme)',
      date: today,
      status: null,
      text: 'Lunch · 200 g · 100 kcal',
    });
    assert.deepEqual(new Set(found.results.map((r) => r.type)), new Set(['entry', 'note']));
  });

  it('never goes before `from`, which is what the history setting relies on', async () => {
    const found = await searchFoodLog(conn.db, userId, { query: 'soup crackers', limit: 20, from: addDays(today, -1) });
    assert.deepEqual(found.results.map((r) => r.date), [today]);
    const old = await searchFoodLog(conn.db, userId, { query: 'acme', limit: 20, before: today });
    assert.deepEqual(old.results.map((r) => r.date), [longAgo]);
  });

  it('shows assistants earlier days only when the owner allows it', async () => {
    const ask = async (args: object) => {
      const owner = { id: userId } as Parameters<typeof callTool>[1];
      const answer = await callTool(conn.db, owner, 'search_food_log', args);
      return JSON.parse(answer.content[0]!.text);
    };
    await conn.db.update(users).set({ agentHistory: false }).where(eq(users.id, userId));
    for (const args of [{ query: 'soup' }, { query: 'soup', after: longAgo }]) {
      const closed = await ask(args);
      assert.deepEqual(closed.results.map((r: { date: string }) => r.date), [today]);
      assert.match(closed.note, /earlier days are off/);
    }
    await conn.db.update(users).set({ agentHistory: true }).where(eq(users.id, userId));
    const open = await ask({ query: 'soup' });
    assert.equal(open.count, 3);
    assert.equal(open.note, undefined);
  });

  it('treats % and _ as ordinary characters', async () => {
    const count = async (query: string) => (await searchFoodLog(conn.db, userId, { query, limit: 20 })).count;
    assert.equal(await count('100%'), 2);
    assert.equal(await count('T_st'), 0);
  });
});
