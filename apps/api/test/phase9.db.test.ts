import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { eq } from 'drizzle-orm';
import { buildApp } from '../src/app.ts';
import { createDb, type Database } from '../src/db/client.ts';
import { foods, users } from '../src/db/schema.ts';
import type { Env } from '../src/env.ts';
import { createSession, SESSION_COOKIE } from '../src/lib/auth.ts';
import { createToken } from '../src/lib/tokens.ts';
import { callTool } from '../src/routes/mcp.ts';
import { toDateKey } from '@eats/shared';

const ENV_FILE = new URL('../../../.env', import.meta.url);
if (!process.env.DATABASE_URL && existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
const DATABASE_URL = process.env.DATABASE_URL;

describe('Phase 9 notes and CSV/JSON export', { skip: !DATABASE_URL }, () => {
  let db: Database;
  let close: () => Promise<void>;
  let userId: string;
  let foodId: string;
  let cookieHeader: string;
  const tag = `${Date.now()}`;

  const testEnv: Env = {
    DATABASE_URL: DATABASE_URL ?? 'postgres://localhost/test',
    SESSION_SECRET: 'test-session-secret-0123456789abcdef',
    OFF_USER_AGENT: 'BodyTrackerTest/1.0',
    INVITE_BOOTSTRAP_CODE: 'test-invite',
    GEMINI_MODEL: 'gemini-3.5-flash',
    ANTHROPIC_MODEL: 'claude-haiku-4-5',
    PUBLIC_URL: 'http://127.0.0.1:3000',
    PORT: 3000,
    HOST: '127.0.0.1',
    NODE_ENV: 'test',
  };

  before(async () => {
    ({ db, close } = createDb(DATABASE_URL!));
    const [u] = await db
      .insert(users)
      .values({
        email: `phase9-test-${tag}@example.invalid`,
        passwordHash: 'x',
        displayName: 'Phase 9 test',
      })
      .returning({ id: users.id });
    userId = u!.id;

    const session = await createSession(db, userId);
    cookieHeader = `${SESSION_COOKIE}=${session.token}`;
    await createToken(db, userId, 'Phase 9 MCP', `phase9-token-${tag}`);

    const [f] = await db
      .insert(foods)
      .values({
        source: 'custom',
        name: `Test Chicken ${tag}`,
        kcal100g: 165,
        fat100g: 3.6,
        carbs100g: 0,
        protein100g: 31,
        createdBy: userId,
      })
      .returning({ id: foods.id });
    foodId = f!.id;
  });

  after(async () => {
    try {
      await db.delete(users).where(eq(users.id, userId));
      await db.delete(foods).where(eq(foods.id, foodId));
    } finally {
      await close();
    }
  });

  it('saves, updates, and clears entry notes and day notes via REST and MCP, and exports them in JSON & CSV', async () => {
    const app = await buildApp({
      db,
      env: testEnv,
      off: { search: async () => [], product: async (barcode) => ({ status: 'not_found' as const, barcode }) },
    });
    const today = toDateKey();

    try {
      // 1. Log an entry with a note via REST
      const createRes = await app.inject({
        method: 'POST',
        url: '/api/log',
        headers: { cookie: cookieHeader },
        payload: {
          foodId,
          grams: 200,
          meal: 'lunch',
          loggedOn: today,
          note: 'Grilled, extra lime',
        },
      });
      assert.equal(createRes.statusCode, 200);
      const entry = createRes.json() as { id: string; note: string | null };
      assert.equal(entry.note, 'Grilled, extra lime');

      // 2. Save a day note via REST
      const dayNoteRes = await app.inject({
        method: 'PUT',
        url: '/api/log/day-note',
        headers: { cookie: cookieHeader },
        payload: { date: today, note: 'Heavy leg day, felt great' },
      });
      assert.equal(dayNoteRes.statusCode, 200);
      assert.equal(dayNoteRes.json().note, 'Heavy leg day, felt great');

      // 3. Verify GET /api/log returns both notes
      const dayRes = await app.inject({
        method: 'GET',
        url: `/api/log?date=${today}`,
        headers: { cookie: cookieHeader },
      });
      assert.equal(dayRes.statusCode, 200);
      const dayJson = dayRes.json() as {
        note: string | null;
        slots: { entries: { id: string; note: string | null }[] }[];
      };
      assert.equal(dayJson.note, 'Heavy leg day, felt great');
      const foundEntry = dayJson.slots.flatMap((s) => s.entries).find((e) => e.id === entry.id);
      assert.equal(foundEntry?.note, 'Grilled, extra lime');

      // 4. Verify MCP get_day includes both notes and set_day_note updates it
      const owner = {
        id: userId,
        email: `phase9-test-${tag}@example.invalid`,
        displayName: 'Phase 9 test',
        tokenId: 'test',
        origin: 'claude' as const,
      };
      const getDayMcp = await callTool(db, owner, 'get_day', { date: today });
      assert.match(getDayMcp.content[0]!.text, /Day note: Heavy leg day, felt great/);
      assert.match(getDayMcp.content[0]!.text, /note: Grilled, extra lime/);

      const setNoteMcp = await callTool(db, owner, 'set_day_note', {
        date: today,
        note: 'Updated via Claude',
      });
      assert.equal(setNoteMcp.isError, false);
      assert.match(setNoteMcp.content[0]!.text, /Updated via Claude/);

      // 5. Verify JSON export v5 includes entry notes and dayNotes
      const jsonExportRes = await app.inject({
        method: 'GET',
        url: '/api/export',
        headers: { cookie: cookieHeader },
      });
      assert.equal(jsonExportRes.statusCode, 200);
      const exported = jsonExportRes.json() as {
        formatVersion: number;
        dayNotes: { date: string; note: string }[];
        logEntries: { note: string | null }[];
      };
      assert.equal(exported.formatVersion, 5);
      assert.equal(exported.dayNotes.length, 1);
      assert.equal(exported.dayNotes[0]!.note, 'Updated via Claude');
      assert.equal(exported.logEntries[0]!.note, 'Grilled, extra lime');

      // 6. Verify CSV exports (entries + daily + foods)
      const entriesCsv = await app.inject({
        method: 'GET',
        url: `/api/export/csv?dataset=entries&from=${today}&to=${today}`,
        headers: { cookie: cookieHeader },
      });
      assert.equal(entriesCsv.statusCode, 200);
      assert.match(entriesCsv.headers['content-type'] as string, /text\/csv/);
      assert.match(entriesCsv.body, /^date,meal_slot,status,food_name,brand,grams,grams_estimated,kcal,fatG,carbsG,proteinG/);
      assert.match(entriesCsv.body, /"Grilled, extra lime"/);

      const dailyCsv = await app.inject({
        method: 'GET',
        url: `/api/export/csv?dataset=daily&from=${today}&to=${today}`,
        headers: { cookie: cookieHeader },
      });
      assert.equal(dailyCsv.statusCode, 200);
      assert.match(dailyCsv.body, /Updated via Claude/);

      // 7. Clear day note
      const clearRes = await app.inject({
        method: 'PUT',
        url: '/api/log/day-note',
        headers: { cookie: cookieHeader },
        payload: { date: today, note: '   ' },
      });
      assert.equal(clearRes.statusCode, 200);
      assert.equal(clearRes.json().note, null);
    } finally {
      await app.close();
    }
  });
});
