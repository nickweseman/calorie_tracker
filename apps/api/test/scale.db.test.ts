import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { eq } from 'drizzle-orm';
import { buildApp } from '../src/app.ts';
import { createDb, type Database } from '../src/db/client.ts';
import { users, weights } from '../src/db/schema.ts';
import type { Env } from '../src/env.ts';
import { createToken } from '../src/lib/tokens.ts';
import { getLatestScaleReading, recordScaleReading } from '../src/lib/weights.ts';

const ENV_FILE = new URL('../../../.env', import.meta.url);
if (!process.env.DATABASE_URL && existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
const DATABASE_URL = process.env.DATABASE_URL;

describe('Bluetooth scale weight ingest', { skip: !DATABASE_URL }, () => {
  let db: Database;
  let close: () => Promise<void>;
  let userId: string;
  const tag = `${Date.now()}`;
  const secretPhrase = `scale-test-${tag}-phrase`;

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
        email: `scale-test-${tag}@example.invalid`,
        passwordHash: 'x',
        displayName: 'Scale test',
      })
      .returning({ id: users.id });
    userId = u!.id;
    await createToken(db, userId, 'Body scale listener', secretPhrase);
  });

  after(async () => {
    await db.delete(users).where(eq(users.id, userId));
    await close();
  });

  it('stores stable readings with origin=scale, Chicago day, impedance, and deduplicates repeats', async () => {
    // 2026-12-15T01:30:00Z is 2026-12-14 19:30 CST in America/Chicago.
    const first = await recordScaleReading(db, userId, {
      weightKg: 78.2,
      measuredAt: '2026-12-15T01:30:00Z',
      stable: true,
      impedanceOhm: 528,
      bodyFatPct: 17.4,
      bodyComposition: { muscleMassKg: 61.2 },
      scaleModel: 'ESF-551',
    });

    assert.equal(first.deduplicated, false);
    assert.equal(first.ignored, false);
    assert.ok(first.entry);
    assert.equal(first.entry.measuredOn, '2026-12-14');
    assert.equal(first.entry.origin, 'scale');
    assert.equal(first.entry.stable, true);
    assert.equal(first.entry.weightKg, 78.2);
    assert.equal(first.entry.impedanceOhm, 528);
    assert.equal(first.entry.bodyFatPct, 17.4);
    assert.deepEqual(first.entry.bodyComposition, { muscleMassKg: 61.2 });

    // Same reading 90 seconds later (within 0.05 kg and 2 ohm) deduplicates cleanly.
    const dup = await recordScaleReading(db, userId, {
      weightKg: 78.22,
      measuredAt: '2026-12-15T01:31:30Z',
      stable: true,
      impedanceOhm: 529,
    });
    assert.equal(dup.deduplicated, true);
    assert.equal(dup.ignored, false);
    assert.ok(dup.entry);
    assert.equal(dup.entry.measuredAt, first.entry.measuredAt);

    // A genuinely different weight updates the day's row.
    const updated = await recordScaleReading(db, userId, {
      weightKg: 78.6,
      measuredAt: '2026-12-15T01:32:00Z',
      stable: true,
      impedanceOhm: 530,
    });
    assert.equal(updated.deduplicated, false);
    assert.equal(updated.ignored, false);
    assert.ok(updated.entry);
    assert.equal(updated.entry.weightKg, 78.6);
    assert.equal(updated.entry.impedanceOhm, 530);

    // Readings outside 140–210 lb (someone else stepping on the scale) are ignored without overwriting.
    const tooLight = await recordScaleReading(db, userId, {
      weightLb: 125.4,
      measuredAt: '2026-12-15T01:35:00Z',
      stable: true,
    });
    assert.equal(tooLight.ignored, true);
    assert.equal(tooLight.entry, null);

    const tooHeavy = await recordScaleReading(db, userId, {
      weightLb: 225.0,
      measuredAt: '2026-12-15T01:36:00Z',
      stable: true,
    });
    assert.equal(tooHeavy.ignored, true);
    assert.equal(tooHeavy.entry, null);

    // Unstable readings are refused.
    await assert.rejects(
      () =>
        recordScaleReading(db, userId, {
          weightKg: 78.6,
          stable: false,
        }),
      /stable/i,
    );

    const latest = await getLatestScaleReading(db, userId);
    assert.ok(latest.scaleReading);
    assert.equal(latest.scaleReading.origin, 'scale');
    assert.equal(latest.scaleReading.impedanceOhm, 530);
  });

  it('ingests via POST /v1/scale/reading with X-API-Key and enforces auth + stability', async () => {
    await db.delete(weights).where(eq(weights.userId, userId));

    const app = await buildApp({
      db,
      env: testEnv,
      off: {
        search: async () => [],
        product: async (barcode) => ({ status: 'not_found', barcode }),
      },
    });

    try {
      const unauth = await app.inject({
        method: 'POST',
        url: '/v1/scale/reading',
        payload: { weightKg: 79.1 },
      });
      assert.equal(unauth.statusCode, 401);

      const unstable = await app.inject({
        method: 'POST',
        url: '/v1/scale/reading',
        headers: { 'x-api-key': secretPhrase },
        payload: { weightKg: 79.1, stable: false },
      });
      assert.equal(unstable.statusCode, 400);

      const ok1 = await app.inject({
        method: 'POST',
        url: '/v1/scale/reading',
        headers: { 'x-api-key': secretPhrase },
        payload: {
          weightKg: 79.1,
          measuredAt: '2026-12-14T13:15:00-06:00',
          stable: true,
          impedanceOhm: 520,
          scaleModel: 'ESF-551',
        },
      });
      assert.equal(ok1.statusCode, 200);
      const body1 = ok1.json() as {
        ok: boolean;
        deduplicated: boolean;
        entry: { origin: string; measuredOn: string; weightKg: number; impedanceOhm: number };
      };
      assert.equal(body1.ok, true);
      assert.equal(body1.deduplicated, false);
      assert.equal(body1.entry.origin, 'scale');
      assert.equal(body1.entry.measuredOn, '2026-12-14');
      assert.equal(body1.entry.weightKg, 79.1);
      assert.equal(body1.entry.impedanceOhm, 520);

      const ok2 = await app.inject({
        method: 'POST',
        url: '/v1/scale/reading',
        headers: { 'x-api-key': secretPhrase },
        payload: {
          weightKg: 79.1,
          measuredAt: '2026-12-14T13:16:00-06:00',
          stable: true,
          impedanceOhm: 520,
        },
      });
      assert.equal(ok2.statusCode, 200);
      const body2 = ok2.json() as { ok: boolean; deduplicated: boolean };
      assert.equal(body2.ok, true);
      assert.equal(body2.deduplicated, true);

      const openapi = await app.inject({ method: 'GET', url: '/v1/openapi.json' });
      assert.equal(openapi.statusCode, 200);
      const doc = openapi.json() as { paths: Record<string, unknown> };
      assert.ok('/v1/scale/reading' in doc.paths);
    } finally {
      await app.close();
    }
  });
});
