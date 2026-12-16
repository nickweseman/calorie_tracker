import {
  addDays,
  kgToLb,
  lbToKg,
  projectWeight,
  round,
  toDateKey,
  type LatestScaleReadingResponse,
  type Origin,
  type ScaleReadingBody,
  type WeightEntryResponse,
  type WeightTrendResponse,
} from '@eats/shared';
import { and, asc, desc, eq, gte, lte } from 'drizzle-orm';
import type { Database } from '../db/client.ts';
import { users, weights } from '../db/schema.ts';

type WeightRow = typeof weights.$inferSelect;

/** Two scale readings within this window & tolerance are treated as duplicates. */
const SCALE_DEDUPE_WINDOW_MS = 5 * 60 * 1000;
const SCALE_DEDUPE_KG_TOLERANCE = 0.05;
const SCALE_DEDUPE_IMPEDANCE_TOLERANCE = 2;

/** Fallback scale acceptance bounds when user has no recent weights and no explicit setting. */
export const SCALE_MIN_LB = 140;
export const SCALE_MAX_LB = 210;
const DERIVED_WINDOW_MARGIN_LB = 25;

/**
 * Resolve the body-scale acceptance window (in lb) for a user (Phase 13 WS5):
 *  1. Explicit user setting (`scaleMinLb`/`scaleMaxLb`) if configured.
 *  2. Otherwise derived from median of recent canonical weights (±25 lb) so
 *     bulking past 210 lb never drops legitimate weigh-ins.
 *  3. Fallback to 140–210 lb when no weight history exists yet.
 */
export async function scaleAcceptanceWindowLb(
  db: Database,
  userId: string,
): Promise<{ minLb: number; maxLb: number; source: 'configured' | 'derived' | 'default' }> {
  const [userRow] = await db
    .select({ scaleMinLb: users.scaleMinLb, scaleMaxLb: users.scaleMaxLb })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (
    userRow?.scaleMinLb !== null &&
    userRow?.scaleMinLb !== undefined &&
    userRow?.scaleMaxLb !== null &&
    userRow?.scaleMaxLb !== undefined &&
    userRow.scaleMinLb < userRow.scaleMaxLb
  ) {
    return { minLb: userRow.scaleMinLb, maxLb: userRow.scaleMaxLb, source: 'configured' };
  }

  const since = addDays(toDateKey(), -90);
  const recentRows = await db
    .select()
    .from(weights)
    .where(and(eq(weights.userId, userId), gte(weights.measuredOn, since)))
    .orderBy(desc(weights.measuredOn))
    .limit(60);
  const canonical = pickCanonicalWeights(recentRows);
  if (canonical.length > 0) {
    const lbs = canonical.map((w) => kgToLb(w.weightKg)).sort((a, b) => a - b);
    const mid = lbs[Math.floor(lbs.length / 2)]!;
    return {
      minLb: round(Math.max(50, mid - DERIVED_WINDOW_MARGIN_LB), 1),
      maxLb: round(mid + DERIVED_WINDOW_MARGIN_LB, 1),
      source: 'derived',
    };
  }
  return { minLb: SCALE_MIN_LB, maxLb: SCALE_MAX_LB, source: 'default' };
}

/** Imported origins that yield to authoritative scale/app/assistant readings on the same day. */
const IMPORTED_WEIGHT_ORIGINS = new Set<Origin>(['apple_health', 'vesync']);

export function toWeightEntry(row: WeightRow, isCanonical?: boolean): WeightEntryResponse {
  return {
    id: row.id,
    measuredOn: row.measuredOn,
    weightKg: round(row.weightKg, 3),
    weightLb: round(kgToLb(row.weightKg), 1),
    origin: row.origin,
    measuredAt: row.measuredAt.toISOString(),
    stable: row.stable,
    impedanceOhm: row.impedanceOhm !== null ? round(row.impedanceOhm, 1) : null,
    bodyFatPct: row.bodyFatPct !== null ? round(row.bodyFatPct, 1) : null,
    bodyComposition: row.bodyComposition ?? null,
    ...(isCanonical !== undefined ? { isCanonical } : {}),
  };
}

/**
 * Pick the canonical weigh-in for each calendar day:
 *  1. Prefer authoritative origins (scale / web / assistant / api) over imported (apple_health / vesync).
 *  2. Within the winning tier, pick the LOWEST weightKg of the day.
 *  3. Tie-break among equal lowest readings: earliest measuredAt, then createdAt, then id.
 * Returned sorted ascending by measuredOn.
 */
export function pickCanonicalWeights<
  T extends Pick<WeightRow, 'id' | 'measuredOn' | 'measuredAt' | 'origin' | 'createdAt' | 'weightKg'>,
>(rows: readonly T[]): T[] {
  const byDate = new Map<string, T>();
  for (const row of rows) {
    const cur = byDate.get(row.measuredOn);
    if (!cur) {
      byDate.set(row.measuredOn, row);
      continue;
    }
    const rowAuth = !IMPORTED_WEIGHT_ORIGINS.has(row.origin);
    const curAuth = !IMPORTED_WEIGHT_ORIGINS.has(cur.origin);
    if (rowAuth !== curAuth) {
      if (rowAuth) byDate.set(row.measuredOn, row);
      continue;
    }
    const wDiff = row.weightKg - cur.weightKg;
    if (wDiff < 0) {
      byDate.set(row.measuredOn, row);
    } else if (wDiff === 0) {
      const tDiff = row.measuredAt.getTime() - cur.measuredAt.getTime();
      if (tDiff < 0) {
        byDate.set(row.measuredOn, row);
      } else if (tDiff === 0) {
        const cDiff = row.createdAt.getTime() - cur.createdAt.getTime();
        if (cDiff < 0 || (cDiff === 0 && row.id < cur.id)) {
          byDate.set(row.measuredOn, row);
        }
      }
    }
  }
  return [...byDate.values()].sort((a, b) => a.measuredOn.localeCompare(b.measuredOn));
}

export function canonicalWeightIds<
  T extends Pick<WeightRow, 'id' | 'measuredOn' | 'measuredAt' | 'origin' | 'createdAt' | 'weightKg'>,
>(rows: readonly T[]): Set<string> {
  return new Set(pickCanonicalWeights(rows).map((r) => r.id));
}

/**
 * Append a body weight reading (stored in kg, returned in both lb and kg).
 * Multiple readings per day are preserved; charts and trends read the canonical
 * (lowest authoritative) reading per day.
 */
export async function upsertWeight(
  db: Database,
  userId: string,
  input: {
    measuredOn?: string | undefined;
    measuredAt?: Date | undefined;
    weightKg?: number | undefined;
    weightLb?: number | undefined;
    stable?: boolean | undefined;
    impedanceOhm?: number | null | undefined;
    bodyFatPct?: number | null | undefined;
    bodyComposition?: Record<string, number> | null | undefined;
  },
  origin: Origin = 'web',
): Promise<WeightEntryResponse> {
  const measuredAt = input.measuredAt ?? new Date();
  const measuredOn = input.measuredOn ?? toDateKey(measuredAt);
  const weightKg =
    input.weightKg !== undefined
      ? round(input.weightKg, 3)
      : round(lbToKg(input.weightLb!), 3);
  const stable = input.stable ?? true;
  const impedanceOhm =
    input.impedanceOhm !== undefined && input.impedanceOhm !== null
      ? round(input.impedanceOhm, 1)
      : null;
  const bodyFatPct =
    input.bodyFatPct !== undefined && input.bodyFatPct !== null
      ? round(input.bodyFatPct, 1)
      : null;
  const bodyComposition = input.bodyComposition ?? null;

  const [row] = await db
    .insert(weights)
    .values({
      userId,
      measuredOn,
      weightKg,
      origin,
      measuredAt,
      stable,
      impedanceOhm,
      bodyFatPct,
      bodyComposition,
    })
    .returning();
  if (!row) throw new Error('weight insert returned no row');
  return toWeightEntry(row);
}

/**
 * Ingest a final, stable reading from the Bluetooth body scale listener.
 * Always writes `origin = 'scale'`, ignores readings outside SCALE_MIN_LB..SCALE_MAX_LB
 * (another household member stepping on the scale), and deduplicates rapid repeat deliveries.
 */
export async function recordScaleReading(
  db: Database,
  userId: string,
  input: ScaleReadingBody,
): Promise<{
  deduplicated: boolean;
  ignored: boolean;
  reason?: string;
  entry: WeightEntryResponse | null;
}> {
  if (input.stable === false) {
    throw new Error('Only final, stable scale readings can be recorded.');
  }
  const measuredAt = input.measuredAt ? new Date(input.measuredAt) : new Date();
  const measuredOn = input.measuredOn ?? toDateKey(measuredAt);
  const weightKg =
    input.weightKg !== undefined
      ? round(input.weightKg, 3)
      : round(lbToKg(input.weightLb!), 3);
  const weightLb = kgToLb(weightKg);

  const { minLb, maxLb } = await scaleAcceptanceWindowLb(db, userId);
  if (weightLb < minLb || weightLb > maxLb) {
    return {
      deduplicated: false,
      ignored: true,
      reason: `Outside ${minLb}–${maxLb} lb range (${round(weightLb, 1)} lb).`,
      entry: null,
    };
  }

  const impedanceOhm =
    input.impedanceOhm !== undefined && input.impedanceOhm !== null
      ? round(input.impedanceOhm, 1)
      : null;

  const sameDayScaleRows = await db
    .select()
    .from(weights)
    .where(
      and(
        eq(weights.userId, userId),
        eq(weights.measuredOn, measuredOn),
        eq(weights.origin, 'scale'),
      ),
    );

  for (const existing of sameDayScaleRows) {
    const sameWeight = Math.abs(existing.weightKg - weightKg) <= SCALE_DEDUPE_KG_TOLERANCE;
    const sameImpedance =
      (existing.impedanceOhm === null && impedanceOhm === null) ||
      (existing.impedanceOhm !== null &&
        impedanceOhm !== null &&
        Math.abs(existing.impedanceOhm - impedanceOhm) <= SCALE_DEDUPE_IMPEDANCE_TOLERANCE);
    const withinWindow =
      Math.abs(measuredAt.getTime() - existing.measuredAt.getTime()) <= SCALE_DEDUPE_WINDOW_MS;
    if (sameWeight && sameImpedance && withinWindow) {
      return { deduplicated: true, ignored: false, entry: toWeightEntry(existing) };
    }
  }

  const entry = await upsertWeight(
    db,
    userId,
    {
      measuredOn,
      measuredAt,
      weightKg,
      stable: true,
      impedanceOhm,
      bodyFatPct: input.bodyFatPct ?? null,
      bodyComposition: input.bodyComposition ?? null,
    },
    'scale',
  );
  return { deduplicated: false, ignored: false, entry };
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

  const [rawWindowRows, latestDateRows, userRows] = await Promise.all([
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
      .orderBy(asc(weights.measuredOn), asc(weights.measuredAt)),
    db
      .select({ measuredOn: weights.measuredOn })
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

  const windowRows = pickCanonicalWeights(rawWindowRows);
  let latest: WeightEntryResponse | null = null;
  const latestDate = latestDateRows[0]?.measuredOn;
  if (latestDate) {
    const latestDayRows = await db
      .select()
      .from(weights)
      .where(and(eq(weights.userId, userId), eq(weights.measuredOn, latestDate)));
    const canonicalLatest = pickCanonicalWeights(latestDayRows)[0];
    if (canonicalLatest) latest = toWeightEntry(canonicalLatest, true);
  }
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
    entries: requestedRows.map((r) => toWeightEntry(r, true)),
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
      .orderBy(desc(weights.measuredOn), desc(weights.measuredAt))
      .limit(1),
    db
      .select()
      .from(weights)
      .where(eq(weights.userId, userId))
      .orderBy(desc(weights.measuredOn), desc(weights.measuredAt))
      .limit(1),
  ]);

  const scale = scaleRows[0];
  const any = anyRows[0];

  return {
    scaleReading: scale
      ? { ...toWeightEntry(scale), recordedAt: scale.measuredAt.toISOString() }
      : null,
    latestAny: any
      ? { ...toWeightEntry(any), recordedAt: any.measuredAt.toISOString() }
      : null,
  };
}
