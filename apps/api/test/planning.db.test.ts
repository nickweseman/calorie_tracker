/**
 * Phase 4 (Planning and default meals) against a real database:
 * customizable meal slots, planned vs eaten entries on today and future days,
 * versioned default meals filling a month+ automatically, single-day skip and
 * materialize overrides, auto-eaten setting toggle preserving history, week
 * summaries against goals, and unlimited-range meal/day copy.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { addDays, toDateKey } from '@eats/shared';
import { eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';
import { createDb } from '../src/db/client.ts';
import { foods, logEntries, users } from '../src/db/schema.ts';
import { loadEnv } from '../src/env.ts';
import { createSession, SESSION_COOKIE } from '../src/lib/auth.ts';
import { ensureStartingGoal } from '../src/lib/log.ts';
import { createOffClient } from '../src/lib/off.ts';

const ENV_FILE = new URL('../../../.env', import.meta.url);
if (!process.env.DATABASE_URL && existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
const skip = process.env.DATABASE_URL ? false : 'no DATABASE_URL';

describe('Phase 4: planning, custom slots, and default meals', { skip }, () => {
  let conn: ReturnType<typeof createDb>;
  let app: FastifyInstance;
  let userId: string;
  let cookie: string;
  const today = toDateKey();
  const yesterday = addDays(today, -1);
  const tomorrow = addDays(today, 1);

  let mainSlotId = '';
  let snackSlotId = '';
  let fishId = '';
  let cheeseId = '';
  let eggsId = '';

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
        email: `planning-test-${Date.now()}@example.invalid`,
        passwordHash: 'x',
        displayName: 'Planning test',
      })
      .returning();
    userId = user!.id;
    await ensureStartingGoal(conn.db, userId, addDays(today, -30));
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
      if (mine.length) {
        await conn.db.delete(foods).where(
          inArray(
            foods.id,
            mine.map((f) => f.id),
          ),
        );
      }
    }
    await app?.close();
    await conn.close();
  });

  const call = (
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    url: string,
    payload?: unknown,
  ) =>
    app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });

  it('supports customizable meal slots (create, rename, reorder, delete/archive)', async () => {
    // Seeds 4 starter slots on first access.
    const initial = (await call('GET', '/api/meal-slots')).json();
    assert.equal(initial.length, 4);

    // Create a custom "4 PM Meal" slot.
    const createdRes = await call('POST', '/api/meal-slots', {
      name: '4 PM Meal',
      defaultTime: '16:00',
    });
    assert.equal(createdRes.statusCode, 200, createdRes.body);
    const created = createdRes.json();
    mainSlotId = created.id;
    assert.equal(created.name, '4 PM Meal');
    assert.equal(created.defaultTime, '16:00');

    // Remove unused breakfast, lunch, dinner slots, keeping 4 PM Meal and Snacks.
    for (const s of initial) {
      if (s.slug === 'snack') {
        snackSlotId = s.id;
        continue;
      }
      const del = await call('DELETE', `/api/meal-slots/${s.id}`);
      assert.equal(del.statusCode, 200, del.body);
      assert.equal(del.json().archived, false);
    }

    // Reorder so 4 PM Meal comes first.
    const reordered = (
      await call('PUT', '/api/meal-slots/reorder', { ids: [mainSlotId, snackSlotId] })
    ).json();
    assert.deepEqual(
      reordered.map((s: { name: string }) => s.name),
      ['4 PM Meal', 'Snacks'],
    );

    // Rename Snacks -> Evening Snack.
    const renamed = (
      await call('PATCH', `/api/meal-slots/${snackSlotId}`, {
        name: 'Evening Snack',
        defaultTime: '20:30',
      })
    ).json();
    assert.equal(renamed.name, 'Evening Snack');
    assert.equal(renamed.defaultTime, '20:30');
  });

  it('tracks planned vs eaten entries and shows planned totals immediately on future days', async () => {
    fishId = (
      await call('POST', '/api/foods', {
        name: 'Canned Tuna',
        kcal100g: 120,
        fat100g: 1,
        carbs100g: 0,
        protein100g: 26,
      })
    ).json().id;
    cheeseId = (
      await call('POST', '/api/foods', {
        name: 'Cottage Cheese',
        kcal100g: 98,
        fat100g: 4.3,
        carbs100g: 3.4,
        protein100g: 11.1,
      })
    ).json().id;
    eggsId = (
      await call('POST', '/api/foods', {
        name: 'Boiled Eggs',
        kcal100g: 155,
        fat100g: 11,
        carbs100g: 1.1,
        protein100g: 13,
      })
    ).json().id;

    // On today: log 1 eaten + 1 planned entry.
    const eatenRes = await call('POST', '/api/log', {
      foodId: fishId,
      grams: 100,
      slotId: mainSlotId,
      loggedOn: today,
    });
    assert.equal(eatenRes.statusCode, 200, eatenRes.body);
    assert.equal(eatenRes.json().status, 'eaten');

    const plannedRes = await call('POST', '/api/log', {
      foodId: eggsId,
      grams: 100,
      slotId: snackSlotId,
      loggedOn: today,
      status: 'planned',
    });
    assert.equal(plannedRes.statusCode, 200, plannedRes.body);
    const plannedEntry = plannedRes.json();
    assert.equal(plannedEntry.status, 'planned');

    // Day view shows eaten, planned (combined), and remaining side by side in canonical macro order.
    const dayToday = (await call('GET', `/api/log?date=${today}`)).json();
    assert.deepEqual(Object.keys(dayToday.eaten).slice(0, 4), [
      'kcal',
      'fatG',
      'carbsG',
      'proteinG',
    ]);
    assert.deepEqual(Object.keys(dayToday.planned).slice(0, 4), [
      'kcal',
      'fatG',
      'carbsG',
      'proteinG',
    ]);
    assert.equal(dayToday.eaten.kcal, 120);
    assert.equal(dayToday.planned.kcal, 275); // 120 + 155
    assert.equal(dayToday.goal.remaining.kcal, 2415 - 275);
    assert.equal(dayToday.goal.eatenRemaining.kcal, 2415 - 120);

    // One-tap mark planned -> eaten (with optional gram edit first).
    const marked = (
      await call('PATCH', `/api/log/${plannedEntry.id}`, {
        grams: 200,
        status: 'eaten',
      })
    ).json();
    assert.equal(marked.status, 'eaten');
    assert.equal(marked.kcal, 310);

    const afterMark = (await call('GET', `/api/log?date=${today}`)).json();
    assert.equal(afterMark.eaten.kcal, 430);
    assert.equal(afterMark.planned.kcal, 430);

    // Logging on a future date defaults to 'planned' and shows planned totals immediately.
    const futureDate = addDays(today, 5);
    const futureLog = await call('POST', '/api/log', {
      foodId: eggsId,
      grams: 100,
      slotId: snackSlotId,
      loggedOn: futureDate,
    });
    assert.equal(futureLog.statusCode, 200);
    assert.equal(futureLog.json().status, 'planned');

    const dayFuture = (await call('GET', `/api/log?date=${futureDate}`)).json();
    assert.equal(dayFuture.eaten.kcal, 0);
    assert.equal(dayFuture.planned.kcal, 155);
    assert.equal(dayFuture.goal.remaining.kcal, 2415 - 155);
  });

  it('fills a full month of days automatically from default meals with versioned history', async () => {
    // Set default meal for 4 PM Meal effective yesterday: 200 g tuna (240 kcal) + 100 g cottage cheese (98 kcal) = 338 kcal.
    const saved = await call('PUT', `/api/default-meals/${mainSlotId}`, {
      effectiveFrom: yesterday,
      items: [
        { foodId: fishId, grams: 200 },
        { foodId: cheeseId, grams: 100 },
      ],
    });
    assert.equal(saved.statusCode, 200, saved.body);
    assert.equal(saved.json().totals.kcal, 338);

    // Day BEFORE effectiveFrom has NO default.
    const twoDaysAgo = addDays(today, -2);
    const beforeDay = (await call('GET', `/api/log?date=${twoDaysAgo}`)).json();
    assert.equal(beforeDay.planned.kcal, 0);

    // Yesterday (auto-eaten ON): virtual default counts as eaten automatically.
    const yestDay = (await call('GET', `/api/log?date=${yesterday}`)).json();
    assert.equal(yestDay.eaten.kcal, 338);
    assert.equal(yestDay.planned.kcal, 338);
    const yestMain = yestDay.slots.find((s: { id: string }) => s.id === mainSlotId);
    assert.equal(yestMain.defaultState, 'active');
    assert.equal(yestMain.entries.length, 2);
    assert.equal(yestMain.entries[0].fromDefault, true);
    assert.equal(yestMain.entries[0].status, 'eaten');

    // A full 35-day future window fills automatically without copying rows!
    const monthEnd = addDays(today, 35);
    const summary = (
      await call('GET', `/api/log/summary?from=${today}&to=${monthEnd}`)
    ).json();
    assert.equal(summary.length, 36);
    // Future days (tomorrow .. +35) show planned totals immediately (status planned until day arrives).
    const day30 = summary.find((r: { date: string }) => r.date === addDays(today, 30));
    assert.equal(day30.kcal, null, 'future day not yet eaten');
    assert.equal(day30.planned.kcal, 338, 'future day filled automatically by default');
    assert.equal(day30.hasPlanned, true);
    assert.equal(day30.hasDefaults, true);
    assert.equal(day30.plannedGoal.hit.kcal, true);

    // Change default effective +10 days from now: earlier days keep 338 kcal, +10 onward gets 155 kcal.
    const changeDate = addDays(today, 10);
    const updatedDefault = await call('PUT', `/api/default-meals/${mainSlotId}`, {
      effectiveFrom: changeDate,
      items: [{ foodId: eggsId, grams: 100 }],
    });
    assert.equal(updatedDefault.statusCode, 200);

    const day9 = (await call('GET', `/api/log?date=${addDays(today, 9)}`)).json();
    const day10 = (await call('GET', `/api/log?date=${changeDate}`)).json();
    assert.equal(day9.planned.kcal, 338, 'day before change keeps previous default');
    assert.equal(day10.planned.kcal, 155, 'day on/after change uses new default');

    // Editing the underlying tuna food does NOT alter yesterday's frozen default snapshot.
    const editRes = await call('PATCH', `/api/foods/${fishId}`, { kcal100g: 500 });
    assert.equal(editRes.statusCode, 200, editRes.body);
    const yestAfterEdit = (await call('GET', `/api/log?date=${yesterday}`)).json();
    assert.equal(yestAfterEdit.eaten.kcal, 338, 'default meal snapshot is frozen');
  });

  it('supports single-day skip, restore, and single-day item override without changing the default', async () => {
    const skipDate = addDays(today, 2);
    const nextDate = addDays(today, 3);

    // Skip default on skipDate only.
    const skipRes = await call('POST', '/api/log/defaults/override', {
      slotId: mainSlotId,
      date: skipDate,
      mode: 'skip',
    });
    assert.equal(skipRes.statusCode, 200);

    const skippedDay = (await call('GET', `/api/log?date=${skipDate}`)).json();
    const untouchedDay = (await call('GET', `/api/log?date=${nextDate}`)).json();
    assert.equal(skippedDay.planned.kcal, 0);
    assert.equal(
      skippedDay.slots.find((s: { id: string }) => s.id === mainSlotId).defaultState,
      'skipped',
    );
    assert.equal(untouchedDay.planned.kcal, 338, 'other days unaffected by single-day skip');

    // Restore default on skipDate.
    await call('POST', '/api/log/defaults/override', {
      slotId: mainSlotId,
      date: skipDate,
      mode: 'restore',
    });
    const restoredDay = (await call('GET', `/api/log?date=${skipDate}`)).json();
    assert.equal(restoredDay.planned.kcal, 338);

    // Override a single item on nextDate (delete cottage cheese, keeping tuna).
    const nextMain = untouchedDay.slots.find((s: { id: string }) => s.id === mainSlotId);
    const cheeseDefaultItem = nextMain.entries.find(
      (e: { food: { id: string } }) => e.food.id === cheeseId,
    );
    const mat = await call('POST', '/api/log/defaults/materialize', {
      slotId: mainSlotId,
      date: nextDate,
      defaultItemId: cheeseDefaultItem.defaultItemId,
      action: 'delete',
    });
    assert.equal(mat.statusCode, 200, mat.body);

    const afterOverride = (await call('GET', `/api/log?date=${nextDate}`)).json();
    assert.equal(afterOverride.planned.kcal, 240, 'only tuna remains on overridden day');
    // Confirm whole slot on nextDate marks it eaten in one tap.
    await call('POST', '/api/log/confirm-slot', { slotId: mainSlotId, date: nextDate });
    const afterConfirm = (await call('GET', `/api/log?date=${nextDate}`)).json();
    assert.equal(afterConfirm.eaten.kcal, 240);
    assert.equal(afterConfirm.planned.kcal, 240);

    // Day after nextDate still has the untouched default (338 kcal).
    const dayAfter = (await call('GET', `/api/log?date=${addDays(today, 4)}`)).json();
    assert.equal(dayAfter.planned.kcal, 338);
  });

  it('freezes past auto-eaten defaults when defaultsAutoEaten is switched OFF', async () => {
    const profileBefore = (await call('GET', '/api/profile')).json();
    assert.equal(profileBefore.defaultsAutoEaten, true);

    // Toggle defaultsAutoEaten OFF.
    const put = await call('PUT', '/api/profile', {
      ...profileBefore,
      defaultsAutoEaten: false,
    });
    assert.equal(put.statusCode, 200, put.body);
    assert.equal(put.json().defaultsAutoEaten, false);

    // Yesterday was materialized as eaten so history wasn't wiped out!
    const yestDay = (await call('GET', `/api/log?date=${yesterday}`)).json();
    assert.equal(yestDay.eaten.kcal, 338, 'past auto-eaten day preserved');

    // Today's virtual default now shows as 'planned' until confirmed!
    const todayDay = (await call('GET', `/api/log?date=${today}`)).json();
    const todayMain = todayDay.slots.find((s: { id: string }) => s.id === mainSlotId);
    const defaultEntries = todayMain.entries.filter(
      (e: { fromDefault: boolean }) => e.fromDefault,
    );
    assert.equal(defaultEntries.length, 2);
    assert.ok(defaultEntries.every((e: { status: string }) => e.status === 'planned'));
  });

  it('copies a meal or day across an unlimited date range (no 5-day cap)', async () => {
    const copyFrom = addDays(today, 15);
    const copyTo = addDays(today, 24); // 10-day span (> VeSync's 5-day cap)

    const copyRes = await call('POST', '/api/log/copy', {
      fromDate: today,
      fromSlotId: snackSlotId,
      toRange: { from: copyFrom, to: copyTo },
      status: 'auto',
      includeDefaults: false,
    });
    assert.equal(copyRes.statusCode, 200, copyRes.body);
    assert.equal(copyRes.json().days, 10);
    assert.equal(copyRes.json().copied, 10); // 1 egg entry x 10 days

    const copiedEntries = await conn.db
      .select()
      .from(logEntries)
      .where(eq(logEntries.loggedOn, copyTo));
    assert.ok(
      copiedEntries.some((e) => e.foodId === eggsId && e.status === 'planned'),
      'future copied day received planned egg entry',
    );
  });

  it('copies only selected entryIds when cherry-picking meals and items', async () => {
    const srcDate = addDays(today, 26);
    const dstDate = addDays(today, 27);

    const a = (
      await call('POST', '/api/log', {
        foodId: cheeseId,
        grams: 100,
        slotId: snackSlotId,
        loggedOn: srcDate,
      })
    ).json();
    const b = (
      await call('POST', '/api/log', {
        foodId: eggsId,
        grams: 100,
        slotId: snackSlotId,
        loggedOn: srcDate,
      })
    ).json();

    // Copy ONLY item `b` (skipping item `a` and any defaults on srcDate).
    const res = await call('POST', '/api/log/copy', {
      fromDate: srcDate,
      entryIds: [b.id],
      toDates: [dstDate],
      status: 'planned',
    });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().copied, 1);

    const dstEntries = await conn.db
      .select()
      .from(logEntries)
      .where(eq(logEntries.loggedOn, dstDate));
    assert.ok(dstEntries.some((e) => e.foodId === eggsId));
    assert.ok(!dstEntries.some((e) => e.foodId === cheeseId && e.slotId === snackSlotId));
    assert.ok(a.id !== b.id);
  });

  it('saves a 3-component favorite meal and plans it for the next 3 days', async () => {
    const createdRes = await call('POST', '/api/saved-meals', {
      name: '3-Part Dinner',
      defaultSlotId: mainSlotId,
      items: [
        { foodId: fishId, grams: 100 },
        { foodId: cheeseId, grams: 100 },
        { foodId: eggsId, grams: 100 },
      ],
    });
    assert.equal(createdRes.statusCode, 200, createdRes.body);
    const fav = createdRes.json();
    assert.equal(fav.name, '3-Part Dinner');
    assert.equal(fav.items.length, 3);
    // fishId was updated to 500 kcal/100g above; 500 + 98 + 155 = 753.
    assert.equal(fav.totals.kcal, 753);

    const list = (await call('GET', '/api/saved-meals')).json();
    assert.equal(list.length, 1);

    // Plan it for 3 consecutive future days in snackSlotId.
    const d1 = addDays(today, 28);
    const d3 = addDays(today, 30);
    const applied = await call('POST', `/api/saved-meals/${fav.id}/apply`, {
      slotId: snackSlotId,
      dateRange: { from: d1, to: d3 },
      status: 'auto',
    });
    assert.equal(applied.statusCode, 200, applied.body);
    assert.deepEqual(applied.json(), { logged: 9, days: 3 });

    const day1 = (await call('GET', `/api/log?date=${d1}`)).json();
    const snackOnD1 = day1.slots.find((s: { id: string }) => s.id === snackSlotId);
    assert.equal(snackOnD1.entries.length, 3);
    assert.ok(snackOnD1.entries.every((e: { status: string }) => e.status === 'planned'));

    const del = await call('DELETE', `/api/saved-meals/${fav.id}`);
    assert.equal(del.statusCode, 200);
    assert.equal((await call('GET', '/api/saved-meals')).json().length, 0);
  });
});
