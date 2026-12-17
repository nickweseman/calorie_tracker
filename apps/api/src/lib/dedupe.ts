import type { BulkFoodsBody, BulkFoodsResponse, FoodSource } from '@eats/shared';
import { and, eq, inArray, or, sql } from 'drizzle-orm';
import type { Database, Executor } from '../db/client.ts';
import {
  defaultMealItems,
  defaultMeals,
  foodHides,
  foods,
  foodServings,
  foodViews,
  logEntries,
  savedMealItems,
  savedMeals,
  userFoodPrefs,
} from '../db/schema.ts';
import { SHARED_SOURCES, visibleTo } from './foods.ts';

/**
 * Two foods are the same for this purpose when their names match apart from
 * case and spacing. Nothing else is folded -- accents stay distinct, because
 * merging cannot be undone and two spellings being one word is a guess.
 */
export const normaliseName = (name: string): string =>
  name.trim().toLowerCase().replace(/\s+/g, ' ');

export interface DuplicateFood {
  id: string;
  name: string;
  brand: string | null;
  source: FoodSource;
  kcal100g: number;
  estimated: boolean;
  /** How many logged entries point at this food. */
  entries: number;
  /** Only your own foods can be folded away; shared ones can only be kept. */
  removable: boolean;
}

export interface DuplicateGroup {
  name: string;
  foods: DuplicateFood[];
}

/**
 * Foods in this user's library that share an effective name, grouped.
 *
 * Includes both custom foods and shared foods (FatSecret / USDA / OFF) that
 * this user has logged, viewed, or customized, using any display-name override
 * so duplicates cached under multiple sources are surfaced for one-tap merge.
 */
export async function findDuplicates(
  db: Database,
  userId: string,
): Promise<DuplicateGroup[]> {
  const usedByUser = sql`(
    exists (select 1 from log_entries le where le.food_id = foods.id and le.user_id = ${userId})
    or exists (select 1 from food_views fv where fv.food_id = foods.id and fv.user_id = ${userId})
    or exists (select 1 from user_food_prefs ufp where ufp.food_id = foods.id and ufp.user_id = ${userId})
  )`;

  const rows = await db
    .select({
      id: foods.id,
      name: foods.name,
      displayName: userFoodPrefs.displayName,
      brand: foods.brand,
      source: foods.source,
      kcal100g: foods.kcal100g,
      estimated: foods.estimated,
      createdBy: foods.createdBy,
      // Table names spelled out: inside a hand-written subquery Drizzle leaves
      // column references unqualified, and "id" resolved to the log entry's
      // own id, so every food showed 0 entries.
      entries: sql<number>`(
        select count(*)::int from log_entries le
        where le.food_id = foods.id and le.user_id = ${userId}
      )`,
    })
    .from(foods)
    .leftJoin(
      userFoodPrefs,
      and(eq(userFoodPrefs.foodId, foods.id), eq(userFoodPrefs.userId, userId)),
    )
    .where(
      and(
        eq(foods.oneOff, false),
        or(
          and(eq(foods.source, 'custom'), eq(foods.createdBy, userId)),
          and(inArray(foods.source, SHARED_SOURCES), usedByUser),
        ),
        // Put away on purpose; not a duplicate to nag about.
        visibleTo(userId),
      ),
    );

  const byName = new Map<string, DuplicateFood[]>();
  for (const r of rows) {
    const effectiveName = r.displayName?.trim() || r.name;
    const key = normaliseName(effectiveName);
    const list = byName.get(key) ?? [];
    list.push({
      id: r.id,
      name: effectiveName,
      brand: r.brand,
      source: r.source,
      kcal100g: r.kcal100g,
      estimated: r.estimated,
      entries: r.entries,
      // Custom foods are deleted on merge; shared foods are hidden for this user
      // after moving entries, so both can be merged away safely.
      removable:
        (r.source === 'custom' && r.createdBy === userId) ||
        SHARED_SOURCES.includes(r.source as (typeof SHARED_SOURCES)[number]),
    });
    byName.set(key, list);
  }

  return (
    [...byName.values()]
      .filter((g) => g.length > 1 && g.some((f) => f.removable))
      // The one you have used most is the likeliest keeper, so it leads.
      .map((g) => ({
        name: (g[0] as DuplicateFood).name,
        foods: [...g].sort((a, b) => b.entries - a.entries),
      }))
      .sort((a, b) => a.name.localeCompare(b.name))
  );
}

export type MergeFailure =
  'same-food' | 'source-missing' | 'target-missing' | 'source-not-yours';

/**
 * Fold one food into another and report how many entries moved.
 *
 * Past days do not change: every log entry carries its own macro snapshot
 * taken when it was logged, so repointing it at another food moves the name
 * it shows and nothing else. That is the whole reason this is safe to offer.
 *
 * Only your own foods can be the one that disappears.
 * Open Food Facts rows are shared reference data, and deleting one to tidy
 * your own list would take it from everything else that points at it. With
 * `allowShared`, one is put away for this user instead of deleted.
 */
export async function mergeFoods(
  db: Executor,
  userId: string,
  sourceId: string,
  targetId: string,
  /** A shared food may be the one merged away: put away, not deleted. */
  allowShared = false,
): Promise<{ moved: number } | MergeFailure> {
  if (sourceId === targetId) return 'same-food';

  const rows = await db
    .select()
    .from(foods)
    .where(inArray(foods.id, [sourceId, targetId]));
  const source = rows.find((f) => f.id === sourceId);
  const target = rows.find((f) => f.id === targetId);

  if (!source) return 'source-missing';
  if (!target) return 'target-missing';
  // Someone else's own food is not a thing to log against.
  // Nor is a one-off, which is not kept.
  if (target.oneOff) return 'target-missing';
  if (target.source === 'custom' && target.createdBy !== userId)
    return 'target-missing';
  if (source.source !== 'custom' && allowShared) {
    return db.transaction(async (tx) => {
      const moved = await tx
        .update(logEntries)
        .set({ foodId: targetId })
        .where(and(eq(logEntries.foodId, sourceId), eq(logEntries.userId, userId)))
        .returning({ id: logEntries.id });
      const userDefaultIds = tx
        .select({ id: defaultMeals.id })
        .from(defaultMeals)
        .where(eq(defaultMeals.userId, userId));
      await tx
        .update(defaultMealItems)
        .set({ foodId: targetId })
        .where(
          and(
            eq(defaultMealItems.foodId, sourceId),
            inArray(defaultMealItems.defaultMealId, userDefaultIds),
          ),
        );
      const userSavedIds = tx
        .select({ id: savedMeals.id })
        .from(savedMeals)
        .where(eq(savedMeals.userId, userId));
      await tx
        .update(savedMealItems)
        .set({ foodId: targetId })
        .where(
          and(
            eq(savedMealItems.foodId, sourceId),
            inArray(savedMealItems.savedMealId, userSavedIds),
          ),
        );
      await tx
        .insert(foodViews)
        .values({ userId, foodId: targetId })
        .onConflictDoNothing();
      await hideShared(tx, userId, [sourceId]);
      return { moved: moved.length };
    });
  }
  if (source.source !== 'custom' || source.createdBy !== userId) {
    return 'source-not-yours';
  }

  return db.transaction(async (tx) => {
    const moved = await tx
      .update(logEntries)
      .set({ foodId: targetId })
      .where(and(eq(logEntries.foodId, sourceId), eq(logEntries.userId, userId)))
      .returning({ id: logEntries.id });
    const userDefaultIds = tx
      .select({ id: defaultMeals.id })
      .from(defaultMeals)
      .where(eq(defaultMeals.userId, userId));
    await tx
      .update(defaultMealItems)
      .set({ foodId: targetId })
      .where(
        and(
          eq(defaultMealItems.foodId, sourceId),
          inArray(defaultMealItems.defaultMealId, userDefaultIds),
        ),
      );
    const userSavedIds = tx
      .select({ id: savedMeals.id })
      .from(savedMeals)
      .where(eq(savedMeals.userId, userId));
    await tx
      .update(savedMealItems)
      .set({ foodId: targetId })
      .where(
        and(
          eq(savedMealItems.foodId, sourceId),
          inArray(savedMealItems.savedMealId, userSavedIds),
        ),
      );

    // Only the owner can have seen their own custom food, so carrying the
    // view across is one row. Views are keyed on (user, food), and the user
    // may already have seen the target, so a conflict is the ordinary case.
    await tx
      .insert(foodViews)
      .values({ userId, foodId: targetId })
      .onConflictDoNothing();

    await tx.delete(foodServings).where(eq(foodServings.foodId, sourceId));
    // food_views rows for the source cascade with the food itself.
    await tx.delete(foods).where(eq(foods.id, sourceId));

    return { moved: moved.length };
  });
}

/** Put away the shared foods among these, for this user. Returns how many. */
async function hideShared(
  db: Executor,
  userId: string,
  ids: string[],
): Promise<number> {
  const shared = await db
    .select({ id: foods.id })
    .from(foods)
    .where(and(inArray(foods.id, ids), inArray(foods.source, SHARED_SOURCES)));
  if (shared.length > 0)
    await db
      .insert(foodHides)
      .values(shared.map((f) => ({ userId, foodId: f.id })))
      .onConflictDoNothing();
  return shared.length;
}

/**
 * Tidying several foods at once: hiding, deleting or merging them.
 *
 * Shared foods are never changed, as everyone here uses them. Hiding or
 * deleting one puts it away for this user alone, and merging one moves this
 * user's entries off it and then puts it away. Anyone else's own food among
 * the ids is counted as skipped rather than failing the lot. Deleting removes the foods
 * never logged and hides the rest: a logged food is part of past days, so
 * it cannot go, but out of sight is what deleting it was for.
 * Merging is all or nothing: one transaction, so a failure partway leaves
 * every food as it was.
 */
export async function bulkFoods(
  db: Database,
  userId: string,
  body: BulkFoodsBody,
): Promise<BulkFoodsResponse> {
  const ids = [...new Set(body.ids)];
  const mine = and(
    inArray(foods.id, ids),
    eq(foods.source, 'custom'),
    eq(foods.createdBy, userId),
  );

  if (body.action === 'hide' || body.action === 'unhide') {
    const hide = body.action === 'hide';
    return db.transaction(async (tx) => {
      const own = await tx
        .update(foods)
        .set({ hiddenAt: hide ? new Date() : null })
        .where(mine)
        .returning({ id: foods.id });
      const shared = hide
        ? await hideShared(tx, userId, ids)
        : (
            await tx
              .delete(foodHides)
              .where(and(eq(foodHides.userId, userId), inArray(foodHides.foodId, ids)))
              .returning({ id: foodHides.foodId })
          ).length;
      const done = own.length + shared;
      return { done, skipped: ids.length - done, moved: 0, hidden: hide ? done : 0 };
    });
  }

  if (body.action === 'delete') {
    // Table names spelled out, as Drizzle leaves hand-written column
    // references unqualified.
    const logged = sql`(exists (select 1 from log_entries le where le.food_id = foods.id) or exists (select 1 from default_meal_items dmi where dmi.food_id = foods.id) or exists (select 1 from saved_meal_items smi where smi.food_id = foods.id))`;
    return db.transaction(async (tx) => {
      const deleted = await tx
        .delete(foods)
        .where(and(mine, sql`not ${logged}`))
        .returning({ id: foods.id });
      const hidden = await tx
        .update(foods)
        .set({ hiddenAt: new Date() })
        .where(and(mine, logged))
        .returning({ id: foods.id });
      const shared = await hideShared(tx, userId, ids);
      const done = deleted.length + hidden.length + shared;
      return {
        done,
        skipped: ids.length - done,
        moved: 0,
        hidden: hidden.length + shared,
      };
    });
  }

  const sources = ids.filter((id) => id !== body.targetId);
  return db.transaction(async (tx) => {
    let done = 0;
    let moved = 0;
    for (const id of sources) {
      const result = await mergeFoods(tx, userId, id, body.targetId, true);
      if (result === 'target-missing')
        return { done: 0, skipped: ids.length, moved: 0, hidden: 0 };
      if (typeof result === 'string') continue;
      done += 1;
      moved += result.moved;
    }
    return { done, skipped: ids.length - done, moved, hidden: 0 };
  });
}
