import {
  addDays,
  kgToLb,
  lbToKg,
  projectWeight,
  round,
  toDateKey,
  type LatestScaleReadingResponse,
  type Origin,
  type WeightEntryResponse,
  type WeightTrendResponse,
} from '@eats/shared';
import { and, asc, desc, eq, gte, lte } from 'drizzle-orm';
import type { Database } from '../db/client.ts';
import { users, weights } from '../db/schema.ts';

type WeightRow = typeof weights.$inferSelect;

export function toWeightEntry(row: WeightRow): WeightEntryResponse {
  return {
    measuredOn: row.measuredOn,
    weightKg: round(row.weightKg, 3),
    weightLb: round(kgToLb(row.weightKg), 1),
    origin: row.origin,
  };
}

/**
 * Record or replace a day's body weight (stored in kg, returned in both lb and kg).
 * Accepts either `weightLb` or `weightKg`.
 */
export async function upsertWeight(
  db: Database,
  userId: string,
  input: {
    measuredOn?: string | undefined;
    weightKg?: number | undefined;
    weightLb?: number | undefined;
  },
  origin: Origin = 'web',
): Promise<WeightEntryResponse> {
  const measuredOn = input.measuredOn ?? toDateKey();
  const weightKg =
    input.weightKg !== undefined
      ? round(input.weightKg, 3)
      : round(lbToKg(input.weightLb!), 3);

  const [row] = await db
    .insert(weights)
    .values({ userId, measuredOn, weightKg, origin })
    .onConflictDoUpdate({
      target: [weights.userId, weights.measuredOn],
      set: { weightKg, origin },
    })
    .returning();
  if (!row) throw new Error('weight upsert returned no row');
  return toWeightEntry(row);
}

function windowAverage(
  rows: readonly WeightRow[],
  fromDate: string,
  toDate: string,
): { avgKg: number | null; avgLb: number | null; count: number } {
  const slice = rows.filter((r) => r.measuredOn >= fromDate && r.measuredOn <= toDate);
  if (slice.length === 0) return { avgKg: null, avgLb: null, count: 0 };
  const meanKg = slice.reduce((acc, r) => acc + r.weightKg, 0) / slice.length;
  return {
    avgKg: round(meanKg, 2),
    avgLb: round(kgToLb(meanKg), 1),
    count: slice.length,
  };
}

/**
 * Weight trend summary: latest reading, 7/14/30-day averages, weekly rate of
 * change, goal weight progress/projection, and recent entries in lb & kg.
 */
export async function getWeightTrend(
  db: Database,
  userId: string,
  opts: { days?: number; today?: string } = {},
): Promise<WeightTrendResponse> {
  const today = opts.today ?? toDateKey();
  const days = Math.min(365, Math.max(7, opts.days ?? 30));
  const queryDays = Math.max(days, 30);
  const from = addDays(today, -(queryDays - 1));

  const [windowRows, latestRows, userRows] = await Promise.all([
    db
      .select()
      .from(weights)
      .where(
        and(
          eq(weights.userId, userId),
          gte(weights.measuredOn, from),
          lte(weights.measuredOn, today),
        ),
      )
      .orderBy(asc(weights.measuredOn)),
    db
      .select()
      .from(weights)
      .where(eq(weights.userId, userId))
      .orderBy(desc(weights.measuredOn))
      .limit(1),
    db
      .select({ targetWeightKg: users.targetWeightKg })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1),
  ]);

  const latest = latestRows[0] ? toWeightEntry(latestRows[0]) : null;
  const targetWeightKg = userRows[0]?.targetWeightKg ?? null;
  const targetWeightLb =
    targetWeightKg !== null ? round(kgToLb(targetWeightKg), 1) : null;

  const w7 = windowAverage(windowRows, addDays(today, -6), today);
  const w14 = windowAverage(windowRows, addDays(today, -13), today);
  const w30 = windowAverage(windowRows, addDays(today, -29), today);

  const requestedFrom = addDays(today, -(days - 1));
  const requestedRows = windowRows.filter((r) => r.measuredOn >= requestedFrom);

  // Fit a trend line over the requested window. Even without a target weight,
  // we still compute the observed weekly rate using a sentinel target.
  const trendBase = projectWeight(
    requestedRows.map((r) => ({ measuredOn: r.measuredOn, weightKg: r.weightKg })),
    targetWeightKg ?? (latest?.weightKg ?? 0),
    today,
  );
  const hasRate = trendBase.status !== 'insufficient';
  const kgPerWeek = hasRate ? round(trendBase.kgPerWeek, 2) : null;
  const lbPerWeek = hasRate ? round(kgToLb(trendBase.kgPerWeek), 2) : null;

  const projection =
    targetWeightKg !== null
      ? {
          status: trendBase.status,
          currentKg: round(trendBase.currentKg, 2),
          currentLb: round(kgToLb(trendBase.currentKg), 1),
          kgPerWeek: round(trendBase.kgPerWeek, 2),
          lbPerWeek: round(kgToLb(trendBase.kgPerWeek), 2),
          daysToTarget: trendBase.daysToTarget,
          reachedOn: trendBase.reachedOn,
        }
      : null;

  return {
    days,
    latest,
    targetWeightKg: targetWeightKg !== null ? round(targetWeightKg, 2) : null,
    targetWeightLb,
    avg7dLb: w7.avgLb,
    avg14dLb: w14.avgLb,
    avg30dLb: w30.avgLb,
    avg7dKg: w7.avgKg,
    avg14dKg: w14.avgKg,
    avg30dKg: w30.avgKg,
    count7d: w7.count,
    count14d: w14.count,
    count30d: w30.count,
    lbPerWeek,
    kgPerWeek,
    projection,
    entries: requestedRows.map(toWeightEntry),
  };
}

/** Most recent reading logged by the Bluetooth scale (origin = 'scale'), plus latest overall. */
export async function getLatestScaleReading(
  db: Database,
  userId: string,
): Promise<LatestScaleReadingResponse> {
  const [scaleRows, anyRows] = await Promise.all([
    db
      .select()
      .from(weights)
      .where(and(eq(weights.userId, userId), eq(weights.origin, 'scale')))
      .orderBy(desc(weights.measuredOn), desc(weights.createdAt))
      .limit(1),
    db
      .select()
      .from(weights)
      .where(eq(weights.userId, userId))
      .orderBy(desc(weights.measuredOn), desc(weights.createdAt))
      .limit(1),
  ]);

  const scale = scaleRows[0];
  const any = anyRows[0];

  return {
    scaleReading: scale
      ? { ...toWeightEntry(scale), recordedAt: scale.createdAt.toISOString() }
      : null,
    latestAny: any
      ? { ...toWeightEntry(any), recordedAt: any.createdAt.toISOString() }
      : null,
  };
}
