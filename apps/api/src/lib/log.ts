import {
  addDays,
  goalHits,
  goalRemaining,
  missingNutrients,
  orderTargets,
  SEED_GOAL_TARGETS,
  NUTRIENTS,
  pickNutrients,
  snapshotNutrients,
  sumNutrients,
  type DetailKey,
  type Meal,
  type NutrientKey,
  type NutrientsWithNet,
  type Origin,
} from '@eats/shared';
import { and, asc, between, desc, eq, lte, sql, type SQL } from 'drizzle-orm';
import type { Database, Executor } from '../db/client.ts';
import { foods, goals, logEntries } from '../db/schema.ts';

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

/** An entry as the API returns it, nutrients in canonical order. */
export function toEntryResponse(
  entry: EntryRow,
  food: Pick<FoodRow, 'id' | 'name' | 'brand' | 'estimated' | 'oneOff'> &
    Partial<Pick<FoodRow, 'gramsUnknown'>>,
): DayEntry {
  return {
    ...pickNutrients(entry),
    id: entry.id,
    meal: entry.meal,
    grams: entry.grams,
    gramsEstimated: entry.gramsEstimated,
    loggedOn: entry.loggedOn,
    eatenAt: entry.eatenAt.toISOString(),
    origin: entry.origin,
    food: {
      id: food.id,
      name: food.name,
      brand: food.brand,
      estimated: food.estimated,
      oneOff: food.oneOff,
      gramsUnknown: food.gramsUnknown ?? false,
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

export type DayEntry = NutrientsWithNet & {
  id: string;
  meal: Meal;
  grams: number;
  gramsEstimated: boolean;
  loggedOn: string;
  eatenAt: string;
  origin: Origin;
  food: {
    id: string;
    name: string;
    brand: string | null;
    estimated: boolean;
    oneOff: boolean;
    gramsUnknown?: boolean;
  };
};

export async function entriesForRange(
  db: Database,
  userId: string,
  from: string,
  to: string,
): Promise<DayEntry[]> {
  const rows = await db
    .select({ entry: logEntries, food: foods })
    .from(logEntries)
    .innerJoin(foods, eq(foods.id, logEntries.foodId))
    .where(and(eq(logEntries.userId, userId), between(logEntries.loggedOn, from, to)))
    .orderBy(asc(logEntries.loggedOn), asc(logEntries.eatenAt));

  return rows.map(({ entry, food }) => toEntryResponse(entry, food));
}

export const MEAL_ORDER = ['breakfast', 'lunch', 'dinner', 'snack'] as const;

/** Always emit every meal, so the day view has stable sections to render. */
export function groupByMeal(entries: DayEntry[]): Record<Meal, DayEntry[]> {
  const out = Object.fromEntries(
    MEAL_ORDER.map((m) => [m, [] as DayEntry[]]),
  ) as Record<Meal, DayEntry[]>;
  for (const e of entries) out[e.meal].push(e);
  return out;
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

/** Per-day totals across a range, for the history view. */
export async function dailyTotals(
  db: Database,
  userId: string,
  from: string,
  to: string,
) {
  // sum() skips nulls and is null when every value is: a nutrient no entry
  // knew stays unknown for the day, as in sumNutrients.
  const sums = Object.fromEntries(
    NUTRIENTS.map((n) => [n.key, sql<number | null>`sum(${logEntries[n.key]})::real`]),
  ) as Record<NutrientKey, SQL<number | null>>;
  return db
    .select({ date: logEntries.loggedOn, ...sums })
    .from(logEntries)
    .where(and(eq(logEntries.userId, userId), between(logEntries.loggedOn, from, to)))
    .groupBy(logEntries.loggedOn)
    .orderBy(asc(logEntries.loggedOn));
}

/** A year is plenty to chart, and keeps one request from scanning a lifetime. */
export const MAX_SUMMARY_DAYS = 366;

/**
 * Per-day totals across a range, with every day present and the goal that
 * applied on it.
 *
 * `dailyTotals` only returns days that have entries, which is right for a sum
 * and wrong for a chart: a missing day would close the gap and draw a line
 * straight over a day you never logged. Here the gaps are kept as nulls.
 */
export async function daySummaries(
  db: Database,
  userId: string,
  from: string,
  to: string,
) {
  const logged = await dailyTotals(db, userId, from, to);
  const byDate = new Map(logged.map((row) => [row.date, row]));

  // Every goal that could apply, oldest first, walked alongside the dates.
  const history = await db
    .select()
    .from(goals)
    .where(and(eq(goals.userId, userId), lte(goals.effectiveFrom, to)))
    .orderBy(asc(goals.effectiveFrom));

  const out = [];
  let g = -1;
  for (let date = from; date <= to; date = addDays(date, 1)) {
    while (
      g + 1 < history.length &&
      (history[g + 1] as (typeof history)[number]).effectiveFrom <= date
    ) {
      g++;
    }
    const applicable = g >= 0 ? (history[g] as (typeof history)[number]) : null;
    const row = byDate.get(date);
    const totals = Object.fromEntries(
      NUTRIENTS.map((n) => [n.key, row?.[n.key] ?? null]),
    ) as Record<NutrientKey, number | null>;
    out.push({
      date,
      ...totals,
      goal: applicable ? summaryGoalOf(applicable, totals, row !== undefined) : null,
    });
  }
  return out;
}
