import {
  addDays,
  judgeReading,
  kgToLb,
  lbToKg,
  plausibleBand,
  quarantineCluster,
  round,
  toDateKey,
  type BandReading,
  type PlausibleBand,
  type QuarantineCluster,
  type ScaleReadingBody,
  type WeightEntryResponse,
} from '@eats/shared';
import { and, asc, eq, gt, gte, isNull, lt, or, sql } from 'drizzle-orm';
import type { Database } from '../../db/client.ts';
import {
  nativeAccounts,
  nativeAppliedOps,
  scaleQuarantine,
  weights,
} from '../../db/schema.ts';
import {
  pickCanonicalWeights,
  recordScaleReading,
  scaleAcceptanceWindowLb,
  toWeightEntry,
  upsertWeight,
} from '../weights.ts';
import { nativeAccount } from './auth.ts';

/** Unclaimed readings are somebody else's body data: they do not stay. */
export const QUARANTINE_DAYS = 7;

const DEDUPE_MS = 5 * 60 * 1000;
const DEDUPE_KG = 0.05;

export interface ScaleIngestResult {
  deduplicated: boolean;
  ignored: boolean;
  reason?: string;
  entry: WeightEntryResponse | null;
  quarantineId?: string | null;
}

/** One lowest reading per day, for the last month: what the band is built on. */
async function dailyWeights(db: Database, userId: string, today: string): Promise<BandReading[]> {
  const rows = await db
    .select()
    .from(weights)
    .where(and(eq(weights.userId, userId), gte(weights.measuredOn, addDays(today, -60))));
  return pickCanonicalWeights(rows).map((r) => ({
    measuredOn: r.measuredOn,
    weightLb: kgToLb(r.weightKg),
  }));
}

/** Weights Nick claimed out of quarantine in the last two weeks. */
async function claimedWeights(db: Database, userId: string, now: Date): Promise<number[]> {
  const rows = await db
    .select({ result: nativeAppliedOps.result })
    .from(nativeAppliedOps)
    .where(
      and(
        eq(nativeAppliedOps.userId, userId),
        eq(nativeAppliedOps.kind, 'quarantine.claim'),
        eq(nativeAppliedOps.status, 'applied'),
        gte(nativeAppliedOps.appliedAt, new Date(now.getTime() - 14 * 86_400_000)),
      ),
    );
  return rows.flatMap((r) => (typeof r.result.weightLb === 'number' ? [r.result.weightLb] : []));
}

export async function currentBand(
  db: Database,
  userId: string,
  bandLb: number,
  now = new Date(),
): Promise<{ band: PlausibleBand | null; daily: BandReading[] }> {
  const today = toDateKey(now);
  const [daily, claimed] = await Promise.all([
    dailyWeights(db, userId, today),
    claimedWeights(db, userId, now),
  ]);
  return { band: plausibleBand(daily, claimed, bandLb, today), daily };
}

/**
 * Take in a settled scale reading from any device.
 *
 * Without a paired phone this is exactly recordScaleReading, so the PC
 * listener behaves as it always has. With one, a reading that is unlikely to
 * be Nick's is held in quarantine instead of being logged, and the same
 * weigh-in heard by two devices at once stays one row.
 */
export async function ingestScaleReading(
  db: Database,
  userId: string,
  input: ScaleReadingBody,
  now = new Date(),
): Promise<ScaleIngestResult> {
  const account = await nativeAccount(db, userId);
  if (!account) return recordScaleReading(db, userId, input);

  const measuredAt = input.measuredAt ? new Date(input.measuredAt) : now;
  const measuredOn = input.measuredOn ?? toDateKey(measuredAt);
  const weightKg = round(input.weightKg ?? lbToKg(input.weightLb!), 3);
  const weightLb = kgToLb(weightKg);
  const source = input.source ?? 'pc';

  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as Database;
    // Phone and PC hear the same step within a second of each other. Taking
    // turns is what lets the second one see the first one's row.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`scale:${userId}`}))`);

    const outer = await scaleAcceptanceWindowLb(tx, userId);
    if (weightLb < outer.minLb || weightLb > outer.maxLb) {
      await tx
        .update(nativeAccounts)
        .set({
          outOfBandCount: sql`${nativeAccounts.outOfBandCount} + 1`,
          outOfBandAt: measuredAt,
        })
        .where(eq(nativeAccounts.userId, userId));
      return {
        deduplicated: false,
        ignored: true,
        reason: `Outside ${outer.minLb}–${outer.maxLb} lb range (${round(weightLb, 1)} lb).`,
        entry: null,
      };
    }

    const near = (r: { weightKg: number; measuredAt: Date }) =>
      Math.abs(r.weightKg - weightKg) <= DEDUPE_KG &&
      Math.abs(r.measuredAt.getTime() - measuredAt.getTime()) <= DEDUPE_MS;

    const since = new Date(measuredAt.getTime() - DEDUPE_MS);
    const [logged, held] = await Promise.all([
      tx
        .select()
        .from(weights)
        .where(
          and(eq(weights.userId, userId), eq(weights.origin, 'scale'), gte(weights.measuredAt, since)),
        ),
      tx
        .select()
        .from(scaleQuarantine)
        .where(and(eq(scaleQuarantine.userId, userId), gte(scaleQuarantine.measuredAt, since))),
    ]);
    const same = logged.find(near);
    if (same) return { deduplicated: true, ignored: false, entry: toWeightEntry(same) };
    const sameHeld = held.find(near);
    if (sameHeld) {
      return {
        deduplicated: true,
        ignored: true,
        reason: 'Held for confirmation.',
        entry: null,
        quarantineId: sameHeld.id,
      };
    }

    const { band, daily } = await currentBand(tx, userId, account.bandLb, now);
    const verdict = judgeReading(weightLb, band, daily, toDateKey(now));
    if (verdict !== 'accept') {
      const [row] = await tx
        .insert(scaleQuarantine)
        .values({
          userId,
          reason: verdict,
          weightKg,
          impedanceOhm: input.impedanceOhm ?? null,
          measuredOn,
          measuredAt,
          captureSource: source,
          expiresAt:
            verdict === 'out_of_band'
              ? new Date(now.getTime() + QUARANTINE_DAYS * 86_400_000)
              : null,
        })
        .returning({ id: scaleQuarantine.id });
      return {
        deduplicated: false,
        ignored: true,
        reason: 'Held for confirmation.',
        entry: null,
        quarantineId: row?.id ?? null,
      };
    }

    const entry = await upsertWeight(
      tx,
      userId,
      {
        measuredOn,
        measuredAt,
        weightKg,
        stable: true,
        impedanceOhm: input.impedanceOhm ?? null,
        // Composition the listener on the PC computes is stored as before;
        // the phone never sends any.
        bodyFatPct: input.bodyFatPct ?? null,
        bodyComposition: input.bodyComposition ?? null,
        captureSource: source,
      },
      'scale',
    );
    return { deduplicated: false, ignored: false, entry };
  });
}

export async function purgeExpiredQuarantine(db: Database, now = new Date()): Promise<number> {
  const gone = await db
    .delete(scaleQuarantine)
    .where(lt(scaleQuarantine.expiresAt, now))
    .returning({ id: scaleQuarantine.id });
  return gone.length;
}

const live = (userId: string, now: Date) =>
  and(
    eq(scaleQuarantine.userId, userId),
    or(isNull(scaleQuarantine.expiresAt), gt(scaleQuarantine.expiresAt, now)),
  );

export interface QuarantineList {
  items: {
    id: string;
    reason: string;
    weightLb: number;
    measuredOn: string;
    measuredAt: string;
    source: string | null;
    expiresAt: string | null;
  }[];
  cluster: QuarantineCluster | null;
  bandLb: number;
  band: PlausibleBand | null;
}

export async function listQuarantine(
  db: Database,
  userId: string,
  now = new Date(),
): Promise<QuarantineList> {
  await purgeExpiredQuarantine(db, now);
  const [account, rows] = await Promise.all([
    nativeAccount(db, userId),
    db.select().from(scaleQuarantine).where(live(userId, now)).orderBy(asc(scaleQuarantine.measuredAt)),
  ]);
  const bandLb = account?.bandLb ?? 7;
  const { band } = await currentBand(db, userId, bandLb, now);
  const lb = (kg: number) => round(kgToLb(kg), 1);
  return {
    items: rows.map((r) => ({
      id: r.id,
      reason: r.reason,
      weightLb: lb(r.weightKg),
      measuredOn: r.measuredOn,
      measuredAt: r.measuredAt.toISOString(),
      source: r.captureSource,
      expiresAt: r.expiresAt?.toISOString() ?? null,
    })),
    cluster: quarantineCluster(
      rows.filter((r) => r.reason === 'out_of_band').map((r) => lb(r.weightKg)),
      band,
    ),
    bandLb,
    band,
  };
}

/** It was me: log it as the weigh-in it was. Null when it is no longer held. */
export async function claimQuarantined(
  db: Database,
  userId: string,
  id: string,
  now = new Date(),
): Promise<WeightEntryResponse | null> {
  return db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as Database;
    const [held] = await tx
      .delete(scaleQuarantine)
      .where(and(eq(scaleQuarantine.id, id), live(userId, now)))
      .returning();
    if (!held) return null;
    return upsertWeight(
      tx,
      userId,
      {
        measuredOn: held.measuredOn,
        measuredAt: held.measuredAt,
        weightKg: held.weightKg,
        stable: true,
        impedanceOhm: held.impedanceOhm,
        captureSource: held.captureSource,
      },
      'scale',
    );
  });
}

export async function discardQuarantined(
  db: Database,
  userId: string,
  id: string,
): Promise<boolean> {
  const gone = await db
    .delete(scaleQuarantine)
    .where(and(eq(scaleQuarantine.id, id), eq(scaleQuarantine.userId, userId)))
    .returning({ id: scaleQuarantine.id });
  return gone.length > 0;
}
