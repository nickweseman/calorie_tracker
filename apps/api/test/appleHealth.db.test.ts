import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { eq } from 'drizzle-orm';
import { buildApp } from '../src/app.ts';
import { createDb, type Database } from '../src/db/client.ts';
import { foods, logEntries, mealSlots, users, weights } from '../src/db/schema.ts';
import type { Env } from '../src/env.ts';
import {
  buildHealthExport,
  getHealthMetrics,
  importHealthData,
  importWeightHistory,
  isOwnHealthSource,
  parseAppleHealthXml,
  parseHealthTimestamp,
  parseVesyncCsv,
} from '../src/lib/apple-health.ts';
import { createToken } from '../src/lib/tokens.ts';
import { recordScaleReading } from '../src/lib/weights.ts';

const ENV_FILE = new URL('../../../.env', import.meta.url);
if (!process.env.DATABASE_URL && existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
const DATABASE_URL = process.env.DATABASE_URL;

describe('Apple Health & VeSync parsers (pure)', () => {
  it('recognizes own source names to prevent sync loops', () => {
    assert.equal(isOwnHealthSource('Body Tracker'), true);
    assert.equal(isOwnHealthSource('bodytracker'), true);
    assert.equal(isOwnHealthSource('VeSync'), false);
    assert.equal(isOwnHealthSource(null), false);
  });

  it('parses Apple Health and VeSync timestamps', () => {
    const ah = parseHealthTimestamp('2025-11-04 07:30:12 -0600');
    assert.ok(ah);
    assert.equal(ah.toISOString(), '2025-11-04T13:30:12.000Z');
    const local = parseHealthTimestamp('2025-11-04 07:30:12');
    assert.ok(local);
  });

  it('parses VeSync CSV export with weight (lb), body fat, BMI, and body composition', () => {
    const csv = [
      'Time,Weight(lb),BMI,Body Fat(%),Muscle Mass(lb),Body Water(%),BMR(kcal)',
      '2025-10-01 07:15:00,185.4,24.8,18.2,144.2,58.5,1820',
      '2025-10-02 07:20:00,184.8,24.7,18.0,144.5,58.7,1818',
    ].join('\n');

    const { items, warnings } = parseVesyncCsv(csv);
    assert.equal(warnings.length, 0);
    assert.equal(items.length, 2);
    assert.equal(items[0]!.measuredOn, '2025-10-01');
    assert.equal(items[0]!.bodyFatPct, 18.2);
    assert.equal(items[0]!.bmi, 24.8);
    assert.equal(items[0]!.bodyComposition?.bmr, 1820);
    assert.ok(Math.abs(items[0]!.weightKg! - 84.096) < 0.05);
  });

  it('parses Apple Health XML export, converts body fat fraction, and skips Body Tracker records', () => {
    const xml = `<HealthData>
      <Record type="HKQuantityTypeIdentifierBodyMass" sourceName="VeSync" unit="lb" startDate="2025-09-10 07:00:00 -0500" value="186.2"/>
      <Record type="HKQuantityTypeIdentifierBodyFatPercentage" sourceName="VeSync" unit="%" startDate="2025-09-10 07:00:00 -0500" value="0.186"/>
      <Record type="HKQuantityTypeIdentifierBodyMassIndex" sourceName="VeSync" unit="count" startDate="2025-09-10 07:00:00 -0500" value="24.9"/>
      <Record type="HKQuantityTypeIdentifierBodyMass" sourceName="Body Tracker" unit="lb" startDate="2025-09-11 07:00:00 -0500" value="185.0"/>
    </HealthData>`;

    const { items } = parseAppleHealthXml(xml);
    assert.equal(items.length, 1);
    assert.equal(items[0]!.measuredOn, '2025-09-10');
    assert.equal(items[0]!.bodyFatPct, 18.6);
    assert.equal(items[0]!.bmi, 24.9);
  });
});

describe('Apple Health two-way sync & history import (DB)', { skip: !DATABASE_URL }, () => {
  let db: Database;
  let close: () => Promise<void>;
  let userId: string;
  const tag = `${Date.now()}`;
  const secretPhrase = `health-test-${tag}-phrase`;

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
        email: `health-test-${tag}@example.invalid`,
        passwordHash: 'x',
        displayName: 'Health test',
      })
      .returning({ id: users.id });
    userId = u!.id;
    await createToken(db, userId, 'Apple Health Shortcut', secretPhrase);
  });

  after(async () => {
    await db.delete(users).where(eq(users.id, userId));
    await close();
  });

  it('imports VeSync history with dry-run, deduplicates repeats, and never overwrites scale weigh-ins', async () => {
    // Record an authoritative Bluetooth scale reading on 2025-10-02.
    await recordScaleReading(db, userId, {
      weightLb: 184.0,
      measuredOn: '2025-10-02',
      measuredAt: '2025-10-02T13:00:00Z',
      stable: true,
    });

    const csv = [
      'Time,Weight(lb),Body Fat(%),BMI',
      '2025-10-01 07:15:00,185.4,18.2,24.8',
      '2025-10-02 07:20:00,189.9,19.0,25.5',
    ].join('\n');

    // Dry run previews without writing.
    const dry = await importWeightHistory(db, userId, {
      format: 'auto',
      content: csv,
      dryRun: true,
    });
    assert.equal(dry.dryRun, true);
    assert.equal(dry.format, 'vesync_csv');
    assert.equal(dry.imported, 1);
    assert.equal(dry.skippedConflicts, 1);

    // Commit writes 2025-10-01 and preserves the scale reading on 2025-10-02.
    const committed = await importWeightHistory(db, userId, {
      format: 'auto',
      content: csv,
      dryRun: false,
    });
    assert.equal(committed.imported, 1);
    assert.equal(committed.skippedConflicts, 1);

    const rows = await db.select().from(weights).where(eq(weights.userId, userId));
    const oct1 = rows.find((r) => r.measuredOn === '2025-10-01');
    const oct2 = rows.find((r) => r.measuredOn === '2025-10-02');
    assert.ok(oct1);
    assert.equal(oct1.origin, 'vesync');
    assert.ok(oct2);
    assert.equal(oct2.origin, 'scale');

    // Re-importing the same CSV skips both (1 duplicate, 1 conflict).
    const second = await importWeightHistory(db, userId, {
      format: 'auto',
      content: csv,
      dryRun: false,
    });
    assert.equal(second.imported, 0);
    assert.equal(second.skippedDuplicates, 1);
    assert.equal(second.skippedConflicts, 1);
  });

  it('supports two-way /v1/health/export and /v1/health/import via API key with loop prevention', async () => {
    // Seed a meal slot + food + eaten entry on 2025-11-10.
    const [slot] = await db
      .insert(mealSlots)
      .values({ userId, slug: 'lunch', name: 'Lunch', sortOrder: 0 })
      .returning();
    const [food] = await db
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
      .returning();
    await db.insert(logEntries).values({
      userId,
      foodId: food!.id,
      slotId: slot!.id,
      loggedOn: '2025-11-10',
      status: 'eaten',
      grams: 200,
      kcal: 330,
      fatG: 7.2,
      carbsG: 0,
      proteinG: 62,
      netCarbsG: 0,
      origin: 'web',
    });

    const app = await buildApp({
      db,
      env: testEnv,
      off: {
        search: async () => [],
        product: async (barcode) => ({ status: 'not_found', barcode }),
      },
    });
    try {
      // Unauthenticated -> 401
      const unauth = await app.inject({ method: 'GET', url: '/v1/health/export?date=2025-11-10' });
      assert.equal(unauth.statusCode, 401);

      // Before shortcut export, lastHealthExportAt is null.
      const [beforeExport] = await db
        .select({ lastHealthExportAt: users.lastHealthExportAt })
        .from(users)
        .where(eq(users.id, userId));
      assert.equal(beforeExport?.lastHealthExportAt, null);

      // Authenticated export returns eaten nutrition and stamps lastHealthExportAt.
      const exp = await app.inject({
        method: 'GET',
        url: '/v1/health/export?date=2025-11-10',
        headers: { 'x-api-key': secretPhrase },
      });
      assert.equal(exp.statusCode, 200);
      const [afterExport] = await db
        .select({ lastHealthExportAt: users.lastHealthExportAt })
        .from(users)
        .where(eq(users.id, userId));
      assert.ok(afterExport?.lastHealthExportAt instanceof Date);
      const expJson = exp.json() as Awaited<ReturnType<typeof buildHealthExport>>;
      assert.equal(expJson.days.length, 1);
      assert.equal(expJson.days[0]!.hasNutrition, true);
      assert.equal(expJson.days[0]!.nutrition?.kcal, 330);
      assert.equal(expJson.days[0]!.nutrition?.proteinG, 62);

      // Import Apple Health steps, sleep, external weight, and a Body Tracker echo (which must be skipped).
      const imp = await app.inject({
        method: 'POST',
        url: '/v1/health/import',
        headers: { 'x-api-key': secretPhrase, 'content-type': 'application/json' },
        payload: {
          weights: [
            {
              weightLb: 183.5,
              measuredOn: '2025-11-10',
              measuredAt: '2025-11-10T13:00:00Z',
              sourceName: 'Apple Health',
            },
            {
              weightLb: 183.5,
              measuredOn: '2025-11-11',
              measuredAt: '2025-11-11T13:00:00Z',
              sourceName: 'Body Tracker',
            },
          ],
          metrics: [
            { type: 'steps', date: '2025-11-10', value: 9420, sourceName: 'iPhone' },
            { type: 'sleep_min', date: '2025-11-10', value: 455, sourceName: 'Apple Watch' },
            { type: 'steps', date: '2025-11-10', value: 9999, sourceName: 'Body Tracker' },
          ],
        },
      });
      assert.equal(imp.statusCode, 200);
      const impJson = imp.json() as Awaited<ReturnType<typeof importHealthData>>;
      assert.equal(impJson.weights.imported, 1);
      assert.equal(impJson.weights.skippedOwnOrigin, 1);
      assert.equal(impJson.metrics.imported, 2);
      assert.equal(impJson.metrics.skippedOwnOrigin, 1);

      // Re-exporting 2025-11-10 must NOT echo the apple_health-originated weight back out!
      const expAgain = await buildHealthExport(db, userId, '2025-11-10', '2025-11-10');
      assert.equal(expAgain.days[0]!.weight, null);

      // Synced metrics are queryable for Trends.
      const metrics = await getHealthMetrics(db, userId, '2025-11-10', '2025-11-10');
      assert.equal(metrics.length, 2);
      assert.equal(metrics.find((m) => m.type === 'steps')?.value, 9420);
      assert.equal(metrics.find((m) => m.type === 'sleep_min')?.value, 455);
    } finally {
      await app.close();
    }
  });
});
