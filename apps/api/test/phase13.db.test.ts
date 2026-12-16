import { addDays, toDateKey } from '@eats/shared';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { buildApp } from '../src/app.ts';
import { createDb } from '../src/db/client.ts';
import { foods, logEntries, savedMeals, savedMealItems, users, weights } from '../src/db/schema.ts';
import { buildHealthExport } from '../src/lib/apple-health.ts';
import { createOffClient } from '../src/lib/off.ts';
import { daySummariesWithDefaults, resolveDay, saveDefaultMeal } from '../src/lib/planning.ts';
import { recordScaleReading, upsertWeight } from '../src/lib/weights.ts';
import { callTool } from '../src/routes/mcp.ts';

try {
  process.loadEnvFile('../../.env');
} catch {
  // No .env in CI; DATABASE_URL comes from the environment if set.
}

const skip = !process.env.DATABASE_URL ? 'DATABASE_URL not set' : false;

describe('Phase 13 — recents, idempotency, history honesty, scale window, MCP planning (DB)', { skip }, () => {
  let conn: ReturnType<typeof createDb>;
  let app: FastifyInstance;
  let userId: string;
  let cookie: string;
  const today = toDateKey();

  const call = (
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    url: string,
    payload?: Record<string, unknown>,
    extraHeaders?: Record<string, string>,
  ) =>
    app.inject({
      method,
      url,
      headers: { cookie, ...(extraHeaders ?? {}) },
      ...(payload !== undefined ? { payload } : {}),
    });

  before(async () => {
    conn = createDb(process.env.DATABASE_URL!);
    app = await buildApp({
      db: conn.db,
      off: createOffClient({ userAgent: 'eats-test/1.0' }),
      env: {
        DATABASE_URL: process.env.DATABASE_URL!,
        SESSION_SECRET: '0123456789abcdef0123456789abcdef',
        OFF_USER_AGENT: 'eats-test/1.0',
        PORT: 0,
        HOST: '127.0.0.1',
        NODE_ENV: 'test',
        PUBLIC_URL: 'http://localhost:3000',
        GEMINI_MODEL: 'gemini-3.5-flash',
        ANTHROPIC_MODEL: 'claude-sonnet-4-5',
      },
    });
    const code = `p13-${Date.now()}`;
    await conn.db.execute(`insert into invites (code) values ('${code}')`);
    const reg = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: `p13-${Date.now()}@test.local`,
        password: 'password1234',
        displayName: 'Phase13',
        inviteCode: code,
      },
    });
    assert.equal(reg.statusCode, 200, reg.body);
    userId = reg.json().id;
    cookie = reg.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
  });

  after(async () => {
    if (userId) {
      await conn.db.delete(users).where(eq(users.id, userId));
    }
    await app?.close();
    await conn?.close();
  });

  it('health endpoint verifies DB connectivity', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), { ok: true, db: 'ok' });
  });

  it('banana regression: recents are strictly last-logged-first and return lastLoggedGrams', async () => {
    const a = (
      await call('POST', '/api/foods', {
        name: 'Alpha Apple',
        kcal100g: 52,
        fat100g: 0.2,
        carbs100g: 14,
        protein100g: 0.3,
      })
    ).json();
    const b = (
      await call('POST', '/api/foods', {
        name: 'Beta Banana',
        kcal100g: 89,
        fat100g: 0.3,
        carbs100g: 23,
        protein100g: 1.1,
      })
    ).json();

    await call('POST', '/api/log', { foodId: a.id, grams: 120, meal: 'breakfast', loggedOn: today });
    await new Promise((r) => setTimeout(r, 15));
    await call('POST', '/api/log', { foodId: b.id, grams: 135, meal: 'dinner', loggedOn: today });

    const r1 = (await call('GET', '/api/foods/recent')).json();
    assert.equal(r1[0].id, b.id, 'B logged last is on top');
    assert.equal(r1[0].lastLoggedGrams, 135);
    assert.equal(r1[1].id, a.id);
    assert.equal(r1[1].lastLoggedGrams, 120);

    await new Promise((r) => setTimeout(r, 15));
    await call('POST', '/api/log', { foodId: a.id, grams: 180, meal: 'snack', loggedOn: today });

    const r2 = (await call('GET', '/api/foods/recent')).json();
    assert.equal(r2[0].id, a.id, 'A logged again returns to top');
    assert.equal(r2[0].lastLoggedGrams, 180);
    assert.equal(r2[1].id, b.id);
  });

  it('deduplicates mutating POST /api/log calls with the same Idempotency-Key', async () => {
    const f = (
      await call('POST', '/api/foods', {
        name: 'Idem Oats',
        kcal100g: 380,
        fat100g: 7,
        carbs100g: 66,
        protein100g: 13,
      })
    ).json();

    const key = `idem-${Date.now()}`;
    const first = await call(
      'POST',
      '/api/log',
      { foodId: f.id, grams: 50, meal: 'breakfast', loggedOn: today },
      { 'Idempotency-Key': key },
    );
    const second = await call(
      'POST',
      '/api/log',
      { foodId: f.id, grams: 50, meal: 'breakfast', loggedOn: today },
      { 'Idempotency-Key': key },
    );
    assert.equal(first.statusCode, 200);
    assert.equal(second.statusCode, 200);
    assert.equal(first.json().id, second.json().id, 'same entry returned on replay');
    assert.equal(second.headers['x-idempotent-replay'], '1');

    const rows = await conn.db
      .select()
      .from(logEntries)
      .where(eq(logEntries.foodId, f.id));
    assert.equal(rows.length, 1, 'only one row written to DB');
  });

  it('returns 409 on stale expectedUpdatedAt and stamps editedAfterDay on past edits', async () => {
    const yesterday = addDays(today, -1);
    const f = (
      await call('POST', '/api/foods', {
        name: 'Conflict Chicken',
        kcal100g: 165,
        fat100g: 3.6,
        carbs100g: 0,
        protein100g: 31,
      })
    ).json();
    const entry = (
      await call('POST', '/api/log', { foodId: f.id, grams: 200, meal: 'lunch', loggedOn: yesterday })
    ).json();

    const stale = await call('PATCH', `/api/log/${entry.id}`, {
      grams: 220,
      expectedUpdatedAt: '2020-01-01T00:00:00.000Z',
    });
    assert.equal(stale.statusCode, 409);

    const fresh = await call('PATCH', `/api/log/${entry.id}`, {
      grams: 220,
      expectedUpdatedAt: entry.updatedAt,
    });
    assert.equal(fresh.statusCode, 200);
    assert.equal(fresh.json().editedAfterDay, true);
  });

  it('does not fabricate auto-eaten defaults on untouched past days older than yesterday', async () => {
    const f = (
      await call('POST', '/api/foods', {
        name: 'Default Eggs',
        kcal100g: 143,
        fat100g: 9.5,
        carbs100g: 0.7,
        protein100g: 12.6,
      })
    ).json();
    const slots = (await call('GET', '/api/meal-slots')).json();
    const breakfast = slots[0];
    const twoWeeksAgo = addDays(today, -14);
    const tenDaysAgo = addDays(today, -10);

    await saveDefaultMeal(
      conn.db,
      userId,
      breakfast.id,
      twoWeeksAgo,
      [{ foodId: f.id, grams: 100 }],
    );

    const untouchedDay = await resolveDay(conn.db, userId, tenDaysAgo, today);
    assert.equal(untouchedDay.totals.kcal, 0, 'untouched older day has no phantom default');

    const summaries = await daySummariesWithDefaults(conn.db, userId, tenDaysAgo, today, today);
    const tenAgoSummary = summaries.find((s) => s.date === tenDaysAgo);
    const todaySummary = summaries.find((s) => s.date === today);
    assert.equal(tenAgoSummary?.kcal, null, 'untouched past day stays unlogged in summaries');
    assert.ok((todaySummary?.kcal ?? 0) > 0, 'today still receives default meal');
  });

  it('derives scale window from recent weights (accepting >210 lb) and excludes vesync from Apple Health export', async () => {
    await upsertWeight(conn.db, userId, { measuredOn: addDays(today, -2), weightLb: 205 }, 'scale');
    const aboveOldCap = await recordScaleReading(conn.db, userId, {
      weightLb: 214,
      stable: true,
      measuredOn: today,
    });
    assert.equal(aboveOldCap.ignored, false, '214 lb accepted when recent weight is 205 lb');

    const vesyncDay = addDays(today, -3);
    await upsertWeight(conn.db, userId, { measuredOn: vesyncDay, weightLb: 204 }, 'vesync');
    const exported = await buildHealthExport(conn.db, userId, vesyncDay, today);
    const vesyncExportDay = exported.days.find((d) => d.date === vesyncDay);
    assert.equal(vesyncExportDay?.weight, null, 'vesync-origin weight excluded from Apple Health export');
  });

  it('allows MCP agents to plan tomorrow, read it back, and refuses ambiguous saved meal names', async () => {
    const owner = {
      id: userId,
      email: 'p13@test.local',
      displayName: 'Phase13',
      tokenId: 't',
      origin: 'claude' as const,
    };
    const f = (
      await call('POST', '/api/foods', {
        name: 'Future Rice',
        kcal100g: 130,
        fat100g: 0.3,
        carbs100g: 28,
        protein100g: 2.7,
      })
    ).json();
    const tomorrow = addDays(today, 1);

    const planned = await callTool(conn.db, owner, 'log_food', {
      foodId: f.id,
      grams: 200,
      meal: 'lunch',
      date: tomorrow,
      status: 'planned',
    });
    assert.equal(planned.isError, false, planned.content[0]?.text ?? '');

    const readBack = await callTool(conn.db, owner, 'get_day', { date: tomorrow });
    assert.equal(readBack.isError, false, readBack.content[0]?.text ?? '');
    assert.match(readBack.content[0]!.text, /Future Rice/);

    // Ambiguous saved meal refusal
    const [m1] = await conn.db.insert(savedMeals).values({ userId, name: 'Chicken Bowl Spicy' }).returning();
    const [m2] = await conn.db.insert(savedMeals).values({ userId, name: 'Chicken Bowl Mild' }).returning();
    await conn.db.insert(savedMealItems).values([
      { savedMealId: m1!.id, foodId: f.id, grams: 100, sortOrder: 0 },
      { savedMealId: m2!.id, foodId: f.id, grams: 100, sortOrder: 0 },
    ]);
    const ambig = await callTool(conn.db, owner, 'log_saved_meal', {
      name: 'Chicken Bowl',
      meal: 'dinner',
    });
    assert.equal(ambig.isError, true);
    assert.match(ambig.content[0]!.text, /Ambiguous/);
    assert.match(ambig.content[0]!.text, /Chicken Bowl Spicy/);
    assert.match(ambig.content[0]!.text, /Chicken Bowl Mild/);
  });

  it('uploads, serves, and deletes a custom food photo', async () => {
    const f = (
      await call('POST', '/api/foods', {
        name: 'Photo Berry',
        kcal100g: 57,
        fat100g: 0.3,
        carbs100g: 14,
        protein100g: 0.7,
      })
    ).json();
    // 1x1 transparent PNG
    const tinyPng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

    const put = await call('PUT', `/api/foods/${f.id}/photo`, { dataUrl: tinyPng });
    assert.equal(put.statusCode, 200);

    const get = await call('GET', `/api/foods/${f.id}/photo`);
    assert.equal(get.statusCode, 200);
    assert.equal(get.headers['content-type'], 'image/png');

    const del = await call('DELETE', `/api/foods/${f.id}/photo`);
    assert.equal(del.statusCode, 200);

    const afterDel = await call('GET', `/api/foods/${f.id}/photo`);
    assert.equal(afterDel.statusCode, 404);
  });
});
