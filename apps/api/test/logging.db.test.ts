/**
 * Logging against a real database: snapshots, and the order nutrients come
 * back in. Uses DATABASE_URL from the repo's .env and skips without one. It
 * makes its own throwaway user and removes it, and its foods, afterwards.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { toDateKey } from '@eats/shared';
import { eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';
import { createDb } from '../src/db/client.ts';
import { foods, goals, users } from '../src/db/schema.ts';
import { loadEnv } from '../src/env.ts';
import { createSession, SESSION_COOKIE } from '../src/lib/auth.ts';
import { ensureStartingGoal } from '../src/lib/log.ts';
import { createOffClient } from '../src/lib/off.ts';
import { callTool } from '../src/routes/mcp.ts';

const ENV_FILE = new URL('../../../.env', import.meta.url);
if (!process.env.DATABASE_URL && existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
const skip = process.env.DATABASE_URL ? false : 'no DATABASE_URL';

describe('logging against the database', { skip }, () => {
  let conn: ReturnType<typeof createDb>;
  let app: FastifyInstance;
  let userId: string;
  let cookie: string;
  const today = toDateKey();

  before(async () => {
    const env = loadEnv({ ...process.env, NODE_ENV: 'test' });
    conn = createDb(env.DATABASE_URL, { max: 2 });
    app = await buildApp({
      db: conn.db,
      env,
      off: createOffClient({ userAgent: 'test' }),
    });
    const [user] = await conn.db
      .insert(users)
      .values({
        email: `nutrients-test-${Date.now()}@example.invalid`,
        passwordHash: 'x',
        displayName: 'Nutrients test',
      })
      .returning();
    userId = user!.id;
    const { token } = await createSession(conn.db, userId);
    cookie = `${SESSION_COOKIE}=${token}`;
  });

  after(async () => {
    if (!conn) return;
    if (userId) {
      const mine = await conn.db
        .select({ id: foods.id })
        .from(foods)
        .where(eq(foods.createdBy, userId));
      await conn.db.delete(users).where(eq(users.id, userId));
      if (mine.length)
        await conn.db.delete(foods).where(
          inArray(
            foods.id,
            mine.map((f) => f.id),
          ),
        );
    }
    await app?.close();
    await conn.close();
  });

  const call = (
    method: 'GET' | 'POST' | 'PATCH' | 'PUT',
    url: string,
    payload?: unknown,
  ) =>
    app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });

  it('snapshots every nutrient on log, and a later food edit leaves it alone', async () => {
    const created = await call('POST', '/api/foods', {
      name: 'Keto bar',
      kcal100g: 350,
      fat100g: 15,
      carbs100g: 40,
      protein100g: 33,
      fiber100g: 20,
      sugarAlcohols100g: 10,
      sodiumMg100g: 400,
      sugarAlcoholFactor: 1,
    });
    assert.equal(created.statusCode, 200, created.body);
    const food = created.json();
    assert.equal(food.ironMg100g, null, 'unknown stays unknown');

    const logged = await call('POST', '/api/log', {
      foodId: food.id,
      grams: 50,
      meal: 'snack',
      loggedOn: today,
    });
    assert.equal(logged.statusCode, 200, logged.body);
    const entry = logged.json();
    assert.equal(entry.kcal, 175); // label calories (350 / 2) — fiber adjustment removed in Phase 13
    assert.equal(entry.fiberG, 10);
    assert.equal(entry.sodiumMg, 200);
    assert.equal(entry.netCarbsG, 5); // (40 - 20 - 10 x 1) / 2
    assert.equal(entry.ironMg, null);

    const edited = await call('PATCH', `/api/foods/${food.id}`, {
      kcal100g: 500,
      fiber100g: 0,
      sugarAlcoholFactor: 0,
    });
    assert.equal(edited.statusCode, 200, edited.body);

    const day = (await call('GET', `/api/log?date=${today}`)).json();
    const snackSlot = day.slots.find((s: { slug: string | null }) => s.slug === 'snack');
    const after = snackSlot.entries.find((e: { id: string }) => e.id === entry.id);
    assert.equal(after.kcal, 175, 'past entries keep their snapshot');
    assert.equal(after.fiberG, 10);
    assert.equal(after.netCarbsG, 5);

    // Moving it to another meal keeps the snapshot; changing grams re-takes it.
    const moved = (
      await call('PATCH', `/api/log/${entry.id}`, { meal: 'lunch' })
    ).json();
    assert.equal(moved.kcal, 175);
    const regrammed = (
      await call('PATCH', `/api/log/${entry.id}`, { grams: 100 })
    ).json();
    assert.equal(regrammed.kcal, 500);
    assert.equal(regrammed.netCarbsG, 40);
  });

  it('returns a day with calories, fat, carbs, protein first, and net carbs', async () => {
    const res = await call('GET', `/api/log?date=${today}`);
    assert.equal(res.statusCode, 200, res.body);
    const day = res.json();
    assert.deepEqual(Object.keys(day.totals).slice(0, 4), [
      'kcal',
      'fatG',
      'carbsG',
      'proteinG',
    ]);
    assert.ok('netCarbsG' in day.totals);
    const lunchSlot = day.slots.find((s: { slug: string | null }) => s.slug === 'lunch');
    const entry = lunchSlot.entries[0];
    assert.deepEqual(Object.keys(entry).slice(0, 4), ['kcal', 'fatG', 'carbsG', 'proteinG']);
    assert.equal(day.missing.ironMg, 1, 'one entry did not know iron');
    assert.equal(day.totals.ironMg, null);

    const summary = (
      await call('GET', `/api/log/summary?from=${today}&to=${today}`)
    ).json();
    assert.deepEqual(Object.keys(summary[0]).slice(0, 5), [
      'date',
      'kcal',
      'fatG',
      'carbsG',
      'proteinG',
    ]);
    assert.equal(summary[0].netCarbsG, 40);
  });

  it('says calories, fat, carbs, protein in that order in MCP get_day', async () => {
    const owner = {
      id: userId,
      email: 'x',
      displayName: 'x',
      tokenId: 'x',
      origin: 'claude' as const,
    };
    const dish = await callTool(conn.db, owner, 'log_dish', {
      name: 'Pad thai',
      meal: 'dinner',
      grams: 400,
      kcal: 600,
      fatG: 20,
      carbsG: 80,
      proteinG: 25,
      fiberG: 4,
      sodiumMg: 1500,
      ironMg: 2,
    });
    assert.equal(dish.isError, false, dish.content[0]?.text ?? '');

    const day = await callTool(conn.db, owner, 'get_day', {});
    assert.equal(day.isError, false);
    const summary = day.content[0]!.text.split('\n')[0]!;
    const at = (word: string) => summary.indexOf(word);
    assert.ok(at('kcal') >= 0 && at('kcal') < at('fat'), summary);
    assert.ok(at('fat') < at('carbs'), summary);
    assert.ok(at('carbs') < at('net'), summary);
    assert.ok(at('net') < at('protein'), summary);
    assert.match(day.content[0]!.text, /Sodium 1,900 mg, /);
    assert.match(day.content[0]!.text, /Iron 2 mg \(1 entry unknown\)/);
  });

  it('records where each write came from', async () => {
    const day = (await call('GET', `/api/log?date=${today}`)).json();
    const all = day.slots.flatMap(
      (s: { entries: { origin: string; food: { name: string } }[] }) => s.entries,
    ) as { origin: string; food: { name: string } }[];
    assert.equal(all.find((e) => e.food.name === 'Keto bar')?.origin, 'web');
    assert.equal(all.find((e) => e.food.name === 'Pad thai')?.origin, 'claude');
    const [dish] = await conn.db
      .select({ origin: foods.origin })
      .from(foods)
      .where(eq(foods.name, 'Pad thai'));
    assert.equal(dish?.origin, 'claude');
  });

  it('seeds the starting goal once, effective on the day given', async () => {
    await ensureStartingGoal(conn.db, userId, today);
    await ensureStartingGoal(conn.db, userId, today);
    const rows = await conn.db.select().from(goals).where(eq(goals.userId, userId));
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.effectiveFrom, today);
    const res = (await call('GET', '/api/goals')).json();
    assert.deepEqual(res.targets, {
      kcal: { amount: 2415, kind: 'limit' },
      fatG: { amount: 55, kind: 'limit' },
      carbsG: { amount: 300, kind: 'limit' },
      proteinG: { amount: 180, kind: 'target' },
    });
  });

  it('sets goals on any nutrient and reports what is left and what was met', async () => {
    const put = await call('PUT', '/api/goals', {
      targets: {
        fiberG: { amount: 30 },
        proteinG: { amount: 180 },
        kcal: { amount: 2415 },
        sodiumMg: { amount: 2300 },
      },
    });
    assert.equal(put.statusCode, 200, put.body);
    const saved = put.json();
    assert.deepEqual(Object.keys(saved.targets), ['kcal', 'proteinG', 'sodiumMg', 'fiberG']);
    assert.equal(saved.targets.sodiumMg.kind, 'limit');
    assert.equal(saved.targets.fiberG.kind, 'target');

    const day = (await call('GET', `/api/log?date=${today}`)).json();
    const t = day.totals;
    assert.deepEqual(Object.keys(day.goal.targets), ['kcal', 'proteinG', 'sodiumMg', 'fiberG']);
    assert.equal(day.goal.remaining.kcal, Math.round(2415 - t.kcal));
    assert.equal(day.goal.remaining.proteinG, Math.round((180 - t.proteinG) * 10) / 10);

    const [summary] = (
      await call('GET', `/api/log/summary?from=${today}&to=${today}`)
    ).json();
    assert.equal(summary.goal.hit.kcal, t.kcal <= 2415);
    assert.equal(summary.goal.hit.proteinG, t.proteinG >= 180);
    assert.equal(summary.goal.hit.sodiumMg, t.sodiumMg <= 2300);

    // A day before any goal has none.
    const [before] = (
      await call('GET', `/api/log/summary?from=2000-01-01&to=2000-01-01`)
    ).json();
    assert.equal(before.goal, null);
  });

  it('lets an assistant read and change goals, recording which one', async () => {
    const owner = {
      id: userId,
      email: 'x',
      displayName: 'x',
      tokenId: 'x',
      origin: 'gemini' as const,
    };
    const set = await callTool(conn.db, owner, 'set_goals', {
      goals: [
        { nutrient: 'netCarbsG', amount: 100 },
        { nutrient: 'sodiumMg', remove: true },
      ],
    });
    assert.equal(set.isError, false, set.content[0]?.text ?? '');
    const read = await callTool(conn.db, owner, 'get_goals', {});
    assert.match(
      read.content[0]!.text,
      /Calories ≤ 2,415 kcal, Protein ≥ 180 g, Fiber ≥ 30 g, Net carbs ≤ 100 g/,
    );
    const rows = await conn.db.select().from(goals).where(eq(goals.userId, userId));
    assert.equal(rows.length, 1, 'same day: the row is edited, not appended');
    assert.equal(rows[0]!.origin, 'gemini');

    const day = await callTool(conn.db, owner, 'get_day', {});
    assert.match(day.content[0]!.text, /\nGoals: Calories ≤ 2,415 kcal \(/);
  });
});
