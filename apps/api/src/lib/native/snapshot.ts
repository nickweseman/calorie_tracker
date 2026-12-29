import { createHash } from 'node:crypto';
import {
  addDays,
  DAY_ZONE,
  glanceOn,
  glanceTargets,
  glanceWeekStart,
  kgToLb,
  round,
  toDateKey,
  type DayResponse,
  type FoodResponse,
  type Glance,
  type GlanceDay,
  type GlanceNutrients,
  type GlanceTargets,
  type NutrientKey,
} from '@eats/shared';
import { and, count, desc, eq, gte, sql } from 'drizzle-orm';
import type { Database } from '../../db/client.ts';
import { voicePendingApprovals, weights } from '../../db/schema.ts';
import { getUsualsAndPinned } from '../curation.ts';
import { goalOf, goalOn } from '../log.ts';
import { daySummariesWithDefaults, listSavedMeals, resolveDay } from '../planning.ts';
import { pickCanonicalWeights } from '../weights.ts';
import { nativeAccount } from './auth.ts';
import { healthStatus } from './health.ts';
import { listQuarantine } from './scale.ts';

/**
 * Everything the widget, watch and complication show, in one answer.
 *
 * It carries two weeks of days so the phone can roll over midnight and the
 * Sunday reset by itself, and a cursor from a database sequence so that of
 * two snapshots the later one can be told without trusting any clock.
 */

const USUALS = 24;

export interface SnapshotFood {
  id: string;
  name: string;
  brand: string | null;
  source: string;
  /** What a tap logs: last logged, else usual, else one serving. */
  grams: number;
  /** For those grams. */
  kcal: number;
  proteinG: number;
  /** Logged by servings: grams / 100 is how many. */
  byServing: boolean;
}

export interface SnapshotMeal {
  date: string;
  slotId: string;
  slotName: string;
  items: string[];
  kcal: number;
  proteinG: number;
}

export interface NativeSnapshot {
  version: 1;
  cursor: number;
  generatedAt: string;
  timeZone: string;
  date: string;
  targets: GlanceTargets;
  days: GlanceDay[];
  /** The numbers for `date` as the server works them out. */
  glance: Glance;
  slots: { id: string; name: string; defaultTime: string | null; sortOrder: number }[];
  planned: SnapshotMeal[];
  /** The last slot eaten from today, else that slot yesterday. */
  lastMeal: SnapshotMeal | null;
  yesterday: SnapshotMeal[];
  usuals: { version: string; foods: SnapshotFood[] };
  savedMeals: {
    id: string;
    name: string;
    slotId: string | null;
    kcal: number;
    proteinG: number;
  }[];
  lastWeighIn: {
    weightLb: number;
    measuredAt: string;
    measuredOn: string;
    source: string;
    readingsThatDay: number;
  } | null;
  /** When the scale was last heard, by whom. */
  lastCapture: { measuredAt: string; source: string } | null;
  quarantine: { count: number; prompt: string | null };
  pendingApprovals: number;
  health: { writesOn: boolean; pending: number; oldestPendingAt: string | null };
}

const bag = (n: Partial<Record<NutrientKey, number | null>> | null | undefined): GlanceNutrients => ({
  kcal: round(n?.kcal ?? 0, 1),
  proteinG: round(n?.proteinG ?? 0, 1),
  fatG: round(n?.fatG ?? 0, 1),
  netCarbsG: round(n?.netCarbsG ?? 0, 1),
});

const minus = (a: GlanceNutrients, b: GlanceNutrients): GlanceNutrients => ({
  kcal: round(Math.max(0, a.kcal - b.kcal), 1),
  proteinG: round(Math.max(0, a.proteinG - b.proteinG), 1),
  fatG: round(Math.max(0, a.fatG - b.fatG), 1),
  netCarbsG: round(Math.max(0, a.netCarbsG - b.netCarbsG), 1),
});

function mealOf(day: DayResponse, slotId: string, status: 'eaten' | 'planned'): SnapshotMeal | null {
  const slot = day.slots.find((s) => s.id === slotId);
  const entries = (slot?.entries ?? []).filter((e) => e.status === status);
  if (!slot || entries.length === 0) return null;
  return {
    date: day.date,
    slotId,
    slotName: slot.name,
    items: entries.map((e) => e.food.name),
    kcal: Math.round(entries.reduce((a, e) => a + e.kcal, 0)),
    proteinG: Math.round(entries.reduce((a, e) => a + e.proteinG, 0)),
  };
}

const mealsOf = (day: DayResponse, status: 'eaten' | 'planned'): SnapshotMeal[] =>
  day.slots.flatMap((s) => mealOf(day, s.id, status) ?? []);

function snapshotFood(f: FoodResponse): SnapshotFood {
  const grams = f.lastLoggedGrams ?? f.usualGrams ?? f.servings[0]?.grams ?? 100;
  return {
    id: f.id,
    name: f.name,
    brand: f.brand,
    source: f.source,
    grams: round(grams, 1),
    kcal: Math.round((f.kcal100g * grams) / 100),
    proteinG: round((f.protein100g * grams) / 100, 1),
    byServing: f.gramsUnknown,
  };
}

/** Which device a weigh-in came from, for the badge. */
export function weightSource(row: { origin: string; captureSource: string | null }): string {
  if (row.captureSource) return row.captureSource;
  if (row.origin === 'scale') return 'pc';
  if (row.origin === 'vesync') return 'vesync';
  if (row.origin === 'apple_health') return 'health';
  return 'manual';
}

export async function nativeSnapshot(
  db: Database,
  userId: string,
  date: string,
  now = new Date(),
): Promise<NativeSnapshot> {
  // Taken before anything is read, so a snapshot can only claim to be older
  // than it is, never newer.
  const [seq] = await db.execute<{ n: string }>(sql`select nextval('native_cursor_seq') as n`);
  const start = glanceWeekStart(date);

  // The connection pool is small and this runs on every widget refresh, so
  // the heavier reads go in two rounds.
  const [today, yesterday, rows, goalRow, usuals] = await Promise.all([
    resolveDay(db, userId, date),
    resolveDay(db, userId, addDays(date, -1)),
    daySummariesWithDefaults(db, userId, start, addDays(start, 13)),
    goalOn(db, userId, date),
    getUsualsAndPinned(db, userId),
  ]);
  const [saved, weightRows, quarantine, health, [approvals]] = await Promise.all([
    listSavedMeals(db, userId),
    db
      .select()
      .from(weights)
      .where(and(eq(weights.userId, userId), gte(weights.measuredOn, addDays(date, -60))))
      .orderBy(desc(weights.measuredAt))
      .limit(200),
    nativeAccount(db, userId).then((a) => (a ? listQuarantine(db, userId, now) : null)),
    healthStatus(db, userId),
    db
      .select({ n: count() })
      .from(voicePendingApprovals)
      .where(eq(voicePendingApprovals.userId, userId)),
  ]);

  const targets = glanceTargets(goalRow ? goalOf(goalRow).targets : null);
  const days: GlanceDay[] = rows.map((r) => {
    const eaten = bag(r);
    return { date: r.date, eaten, planned: minus(bag(r.planned), eaten) };
  });

  const eatenToday = today.slots
    .flatMap((s) => s.entries)
    .filter((e) => e.status === 'eaten' && Date.parse(e.eatenAt) <= now.getTime())
    .sort((a, b) => a.eatenAt.localeCompare(b.eatenAt));
  const lastSlotToday = eatenToday.at(-1)?.slotId;
  const lastSlotYesterday = yesterday.slots
    .flatMap((s) => s.entries)
    .filter((e) => e.status === 'eaten')
    .sort((a, b) => a.eatenAt.localeCompare(b.eatenAt))
    .at(-1)?.slotId;
  const lastMeal = lastSlotToday
    ? mealOf(today, lastSlotToday, 'eaten')
    : lastSlotYesterday
      ? mealOf(yesterday, lastSlotYesterday, 'eaten')
      : null;

  const seen = new Set<string>();
  const foodsOut = [...usuals.pinned, ...usuals.usuals, ...usuals.recents]
    .filter((f) => !f.oneOff && !seen.has(f.id) && seen.add(f.id))
    .slice(0, USUALS)
    .map(snapshotFood);

  const daily = pickCanonicalWeights(weightRows);
  const last = daily.at(-1);
  const heard = weightRows.find((w) => w.origin === 'scale');

  return {
    version: 1,
    cursor: Number(seq!.n),
    generatedAt: now.toISOString(),
    timeZone: DAY_ZONE,
    date,
    targets,
    days,
    glance: glanceOn(date, days, targets),
    slots: today.slots
      .filter((s) => !s.archived)
      .map((s) => ({ id: s.id, name: s.name, defaultTime: s.defaultTime, sortOrder: s.sortOrder })),
    planned: mealsOf(today, 'planned'),
    lastMeal,
    yesterday: mealsOf(yesterday, 'eaten'),
    usuals: {
      version: createHash('sha256').update(JSON.stringify(foodsOut)).digest('hex').slice(0, 12),
      foods: foodsOut,
    },
    savedMeals: saved.slice(0, 30).map((m) => ({
      id: m.id,
      name: m.name,
      slotId: m.defaultSlotId,
      kcal: Math.round(m.totals.kcal),
      proteinG: Math.round(m.totals.proteinG),
    })),
    lastWeighIn: last
      ? {
          weightLb: round(kgToLb(last.weightKg), 1),
          measuredAt: last.measuredAt.toISOString(),
          measuredOn: last.measuredOn,
          source: weightSource(last),
          readingsThatDay: weightRows.filter((w) => w.measuredOn === last.measuredOn).length,
        }
      : null,
    lastCapture: heard
      ? { measuredAt: heard.measuredAt.toISOString(), source: weightSource(heard) }
      : null,
    quarantine: {
      count: quarantine?.items.length ?? 0,
      prompt: quarantine?.cluster
        ? `${quarantine.cluster.count} readings near ${quarantine.cluster.weightLb} lb. Weight moved? Widen the band.`
        : null,
    },
    pendingApprovals: approvals?.n ?? 0,
    health: {
      writesOn: health.writesOn,
      pending: health.pending,
      oldestPendingAt: health.oldestPendingAt,
    },
  };
}

/** A phone can be a zone or two away, never a week. */
export function snapshotDate(asked: string | undefined, now = new Date()): string {
  const today = toDateKey(now);
  if (!asked || asked < addDays(today, -1) || asked > addDays(today, 1)) return today;
  return asked;
}
