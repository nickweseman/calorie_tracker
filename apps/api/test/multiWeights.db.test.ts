import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { and, eq } from 'drizzle-orm';
import { createDb, type Database } from '../src/db/client.ts';
import { users, weights } from '../src/db/schema.ts';
import { importWeightHistory } from '../src/lib/apple-health.ts';
import {
  getWeightTrend,
  pickCanonicalWeights,
  recordScaleReading,
} from '../src/lib/weights.ts';

import { getTestDatabaseUrl } from './test-db.ts';
const DATABASE_URL = getTestDatabaseUrl();

describe('Multi-row weights, lowest-of-day canonical & importer dedupe (DB)', () => {
  if (!DATABASE_URL) {
    it.skip('requires DATABASE_URL', () => {});
    return;
  }

  const tag = `mw-${Date.now()}`;
  let db: Database;
  let close: () => Promise<void>;
  let userId: string;

  before(async () => {
    const conn = createDb(DATABASE_URL);
    db = conn.db;
    close = conn.close;
    const [u] = await db
      .insert(users)
      .values({
        email: `${tag}@example.test`,
        passwordHash: 'not-used',
        displayName: 'MultiWeight Test',
      })
      .returning({ id: users.id });
    userId = u!.id;
  });

  after(async () => {
    if (userId) await db.delete(users).where(eq(users.id, userId));
    await close();
  });

  it('keeps both morning and evening weigh-ins; evening does not overwrite morning canonical', async () => {
    const morning = await recordScaleReading(db, userId, {
      weightLb: 174.2,
      measuredOn: '2026-12-10',
      measuredAt: '2026-12-10T13:15:00Z', // 7:15 AM CT
      stable: true,
      impedanceOhm: 520,
    });
    const evening = await recordScaleReading(db, userId, {
      weightLb: 179.6,
      measuredOn: '2026-12-10',
      measuredAt: '2026-12-11T01:55:00Z', // 7:55 PM CT same day
      stable: true,
      impedanceOhm: 537,
    });

    assert.equal(morning.deduplicated, false);
    assert.equal(evening.deduplicated, false);
    assert.notEqual(morning.entry?.id, evening.entry?.id);

    const allRows = await db
      .select()
      .from(weights)
      .where(and(eq(weights.userId, userId), eq(weights.measuredOn, '2026-12-10')));
    assert.equal(allRows.length, 2);

    // Canonical reading for 2026-12-10 must be the morning 174.2 lb reading.
    const canonical = pickCanonicalWeights(allRows);
    assert.equal(canonical.length, 1);
    assert.equal(canonical[0]!.id, morning.entry!.id);

    // Weight trend and averages must read the canonical morning reading.
    const trend = await getWeightTrend(db, userId, { days: 7, today: '2026-12-10' });
    assert.equal(trend.entries.length, 1);
    assert.equal(trend.entries[0]!.weightLb, 174.2);
    assert.equal(trend.latest?.weightLb, 174.2);
    assert.equal(trend.avg7dLb, 174.2);
  });

  it('promotes an evening lower reading as canonical, and deleting it promotes the next-lowest reading', async () => {
    const rMorning = await recordScaleReading(db, userId, {
      weightLb: 175.4,
      measuredOn: '2026-12-11',
      measuredAt: '2026-12-11T13:00:00Z', // 7:00 AM CT
      stable: true,
    });
    const rNoon = await recordScaleReading(db, userId, {
      weightLb: 174.1,
      measuredOn: '2026-12-11',
      measuredAt: '2026-12-11T18:00:00Z', // 12:00 PM CT
      stable: true,
    });
    const rEvening = await recordScaleReading(db, userId, {
      weightLb: 172.8,
      measuredOn: '2026-12-11',
      measuredAt: '2026-12-12T01:00:00Z', // 7:00 PM CT same day (lowest!)
      stable: true,
    });
    assert.ok(rMorning.entry?.id && rNoon.entry?.id && rEvening.entry?.id);

    const allDay = await db
      .select()
      .from(weights)
      .where(and(eq(weights.userId, userId), eq(weights.measuredOn, '2026-12-11')));
    assert.equal(allDay.length, 3);
    assert.equal(pickCanonicalWeights(allDay)[0]!.id, rEvening.entry.id);

    // Delete canonical (rEvening, 172.8) -> next-lowest (rNoon, 174.1) becomes canonical.
    await db.delete(weights).where(eq(weights.id, rEvening.entry.id));

    const remaining = await db
      .select()
      .from(weights)
      .where(and(eq(weights.userId, userId), eq(weights.measuredOn, '2026-12-11')));
    assert.equal(remaining.length, 2);
    const canonical = pickCanonicalWeights(remaining);
    assert.equal(canonical[0]!.id, rNoon.entry.id);

    const trend = await getWeightTrend(db, userId, { days: 7, today: '2026-12-11' });
    assert.equal(trend.latest?.weightLb, 174.1);
  });

  it('tie-breaks equal lowest readings by earliest measuredAt', () => {
    const a = {
      id: 'b',
      measuredOn: '2026-12-12',
      measuredAt: new Date('2026-12-12T14:00:00Z'),
      createdAt: new Date('2026-12-12T14:00:00Z'),
      origin: 'scale' as const,
      weightKg: 79.0,
    };
    const b = {
      id: 'a',
      measuredOn: '2026-12-12',
      measuredAt: new Date('2026-12-12T19:00:00Z'),
      createdAt: new Date('2026-12-12T19:00:00Z'),
      origin: 'scale' as const,
      weightKg: 79.0,
    };
    const picked = pickCanonicalWeights([b, a]);
    assert.equal(picked[0]!.id, 'b');
  });

  it('picks literal lowest reading across ALL origins (lower imported reading beats higher scale reading)', () => {
    const scaleHigher = {
      id: 's1',
      measuredOn: '2026-12-13',
      measuredAt: new Date('2026-12-13T13:00:00Z'),
      createdAt: new Date('2026-12-13T13:00:00Z'),
      origin: 'scale' as const,
      weightKg: 81.2,
    };
    const importedLower = {
      id: 'i1',
      measuredOn: '2026-12-13',
      measuredAt: new Date('2026-12-13T14:00:00Z'),
      createdAt: new Date('2026-12-13T14:00:00Z'),
      origin: 'apple_health' as const,
      weightKg: 80.1,
    };
    const picked = pickCanonicalWeights([scaleHigher, importedLower]);
    assert.equal(picked.length, 1);
    assert.equal(picked[0]!.id, 'i1');
  });

  it('deduplicates VeSync/Apple Health imports cleanly without a unique (user_id, measured_on) constraint', async () => {
    const csv = [
      'Time,Weight(lb),BMI,Body Fat(%)',
      '2026-11-01 07:10:00,180.4,24.2,17.5',
      '2026-11-01 20:05:00,183.1,24.6,17.8', // second same-day sample -> earliest (07:10) wins
    ].join('\n');

    const first = await importWeightHistory(db, userId, {
      format: 'vesync_csv',
      content: csv,
      dryRun: false,
    });
    assert.equal(first.imported, 1);

    const rowsAfterFirst = await db
      .select()
      .from(weights)
      .where(and(eq(weights.userId, userId), eq(weights.measuredOn, '2026-11-01')));
    assert.equal(rowsAfterFirst.length, 1);
    assert.equal(Math.round(rowsAfterFirst[0]!.weightKg * 2.2046226218 * 10) / 10, 180.4);

    // Re-importing the exact same CSV must skip as duplicate, never creating a second row.
    const second = await importWeightHistory(db, userId, {
      format: 'vesync_csv',
      content: csv,
      dryRun: false,
    });
    assert.equal(second.imported, 0);
    assert.equal(second.skippedDuplicates, 1);

    const rowsAfterSecond = await db
      .select()
      .from(weights)
      .where(and(eq(weights.userId, userId), eq(weights.measuredOn, '2026-11-01')));
    assert.equal(rowsAfterSecond.length, 1);
  });
});
