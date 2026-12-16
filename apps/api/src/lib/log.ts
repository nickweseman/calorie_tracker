import {
  goalHits,
  goalRemaining,
  missingNutrients,
  orderTargets,
  SEED_GOAL_TARGETS,
  pickNutrients,
  snapshotNutrients,
  sumNutrients,
  type DetailKey,
  type EntryStatus,
  type LogEntryResponse,
  type NutrientKey,
  type NutrientsWithNet,
  type Origin,
} from '@eats/shared';
import { and, asc, between, desc, eq, lte, sql } from 'drizzle-orm';
import type { Database, Executor } from '../db/client.ts';
import { dayNotes, foods, goals, logEntries, mealSlots } from '../db/schema.ts';

/** Normalize an optional note: trim whitespace, turning blank strings into null. */
export function normalizeNote(note: string | null | undefined): string | null {
  if (note === null || note === undefined) return null;
  const trimmed = note.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Save or clear (when blank/null) a user's free-text note for a calendar date. */
export async function setDayNote(
  db: Database,
  userId: string,
  date: string,
  note: string | null,
  origin: Origin = 'web',
): Promise<{ date: string; note: string | null; updatedAt: string | null }> {
  const clean = normalizeNote(note);
  if (clean === null) {
    await db
      .delete(dayNotes)
      .where(and(eq(dayNotes.userId, userId), eq(dayNotes.date, date)));
    return { date, note: null, updatedAt: null };
  }
  const now = new Date();
  const [row] = await db
    .insert(dayNotes)
    .values({ userId, date, note: clean, origin, updatedAt: now })
    .onConflictDoUpdate({
      target: [dayNotes.userId, dayNotes.date],
      set: { note: clean, origin, updatedAt: now },
    })
    .returning();
  return {
    date,
    note: row?.note ?? clean,
    updatedAt: (row?.updatedAt ?? now).toISOString(),
  };
}

/**
 * Take an entry off the log, and with it a one-off dish that nothing else
 * points at any more. False when there is no such entry of this user's.
 */
export async function deleteEntry(
  db: Database,
  userId: string,
  entryId: string,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [gone] = await tx
      .delete(logEntries)
      .where(and(eq(logEntries.id, entryId), eq(logEntries.userId, userId)))
      .returning({ foodId: logEntries.foodId });
    if (!gone) return false;
    await tx.delete(foods).where(
      and(
        eq(foods.id, gone.foodId),
        eq(foods.oneOff, true),
        // Table names spelled out: Drizzle leaves hand-written ones unqualified.
        sql`not exists (select 1 from log_entries le where le.food_id = foods.id)`,
      ),
    );
    return true;
  });
}

type FoodRow = typeof foods.$inferSelect;

/**
 * The nutrients an entry gets frozen with: every one the food has, plus net
 * carbs at its sugar-alcohol factor. Computed once, at log time, from the
 * food as it exists right then -- later corrections upstream never reach
 * back into a day you have already logged. Its keys are log_entries columns,
 * so the result spreads straight into an insert or update.
 */
export const snapshotFor = (food: FoodRow, grams: number): NutrientsWithNet =>
  snapshotNutrients(food, grams);

type EntryRow = typeof logEntries.$inferSelect;
type SlotInfo = Pick<typeof mealSlots.$inferSelect, 'id' | 'slug' | 'name'>;

/** An entry as the API returns it, nutrients in canonical order. */
export function toEntryResponse(
  entry: EntryRow,
  food: Pick<FoodRow, 'id' | 'name' | 'brand' | 'source' | 'estimated' | 'oneOff'> &
    Partial<Pick<FoodRow, 'gramsUnknown' | 'attributes' | 'barcode'>>,
  slot: SlotInfo,
  hasPhoto?: boolean,
  hasManualPhoto?: boolean,
  photoVersion?: number,
): LogEntryResponse {
  return {
    ...pickNutrients(entry),
    id: entry.id,
    slotId: slot.id,
    slotName: slot.name,
    meal: slot.slug ?? slot.name,
    status: entry.status as EntryStatus,
    fromDefault: false,
    defaultItemId: null,
    grams: entry.grams,
    gramsEstimated: entry.gramsEstimated,
    loggedOn: entry.loggedOn,
    eatenAt: entry.eatenAt.toISOString(),
    note: entry.note ?? null,
    origin: entry.origin,
    updatedAt: entry.updatedAt.toISOString(),
    editedAfterDay: entry.editedAfterDay,
    savedMealId: entry.savedMealId ?? null,
    defaultMealId: entry.defaultMealId ?? null,
    food: {
      id: food.id,
      name: food.name,
      brand: food.brand,
      source: food.source,
      estimated: food.estimated,
      oneOff: food.oneOff,
      gramsUnknown: food.gramsUnknown ?? false,
      ...(food.barcode !== undefined ? { barcode: food.barcode } : {}),
      ...(hasPhoto !== undefined ? { hasPhoto } : {}),
      ...(hasManualPhoto !== undefined ? { hasManualPhoto } : {}),
      ...(photoVersion !== undefined ? { photoVersion } : {}),
      ...(food.attributes ? { attributes: food.attributes } : {}),
    },
  };
}

type GoalRow = typeof goals.$inferSelect;

/** A goal row as the API shows it: its targets, in canonical order. */
export const goalOf = (g: GoalRow) => ({
  effectiveFrom: g.effectiveFrom,
  targets: orderTargets(g.targets),
});

/** A day's goal, with how much is left of each: amount - eaten. */
export const dayGoalOf = (
  g: GoalRow,
  eaten: Partial<Record<NutrientKey, number | null>>,
) => {
  const goal = goalOf(g);
  return { ...goal, remaining: goalRemaining(goal.targets, eaten) };
};

/**
 * A goal on one day of a range: what is left and whether each was met. Both
 * are null on a day never logged, where there is nothing to judge.
 */
export const summaryGoalOf = (
  g: GoalRow,
  eaten: Partial<Record<NutrientKey, number | null>>,
  logged: boolean,
) => {
  const goal = goalOf(g);
  const remaining: Partial<Record<NutrientKey, number | null>> = goalRemaining(
    goal.targets,
    eaten,
  );
  const hit = goalHits(goal.targets, eaten);
  for (const key of Object.keys(goal.targets) as NutrientKey[]) {
    if (!logged || eaten[key] === null || eaten[key] === undefined) {
      remaining[key] = null;
      hit[key] = null;
    }
  }
  return { ...goal, remaining, hit };
};

/**
 * Give a new account its starting goal (SEED_GOAL_TARGETS), effective on the
 * day given, unless it already has a goal. Safe to call more than once.
 */
export async function ensureStartingGoal(
  db: Executor,
  userId: string,
  effectiveFrom: string,
  origin: Origin = 'web',
): Promise<void> {
  const [any] = await db
    .select({ id: goals.id })
    .from(goals)
    .where(eq(goals.userId, userId))
    .limit(1);
  if (any) return;
  await db
    .insert(goals)
    .values({ userId, effectiveFrom, targets: { ...SEED_GOAL_TARGETS }, origin })
    .onConflictDoNothing();
}

/**
 * The goal in force on a given day: the most recent row whose effective_from
 * is on or before it. Returns null before the first goal was ever set.
 */
export async function goalOn(db: Database, userId: string, date: string) {
  const [row] = await db
    .select()
    .from(goals)
    .where(and(eq(goals.userId, userId), lte(goals.effectiveFrom, date)))
    .orderBy(desc(goals.effectiveFrom))
    .limit(1);
  return row ?? null;
}

export type DayEntry = LogEntryResponse;

export async function entriesForRange(
  db: Database,
  userId: string,
  from: string,
  to: string,
): Promise<DayEntry[]> {
  const rows = await db
    .select({ entry: logEntries, food: foods, slot: mealSlots })
    .from(logEntries)
    .innerJoin(foods, eq(foods.id, logEntries.foodId))
    .innerJoin(mealSlots, eq(mealSlots.id, logEntries.slotId))
    .where(and(eq(logEntries.userId, userId), between(logEntries.loggedOn, from, to)))
    .orderBy(asc(logEntries.loggedOn), asc(logEntries.eatenAt));

  return rows.map(({ entry, food, slot }) => toEntryResponse(entry, food, slot));
}

/**
 * Totals are summed from the stored snapshots rather than recomputed from
 * grams, so the figure at the top of the day always equals the sum of the
 * numbers listed beneath it. A nutrient no entry knew is null; `missing`
 * says how many entries lacked each one.
 */
export const totalsOf = (
  entries: DayEntry[],
): { totals: NutrientsWithNet; missing: Partial<Record<DetailKey, number>> } => ({
  totals: sumNutrients(entries),
  missing: missingNutrients(entries),
});

/** A year is plenty to chart, and keeps one request from scanning a lifetime. */
export const MAX_SUMMARY_DAYS = 366;
