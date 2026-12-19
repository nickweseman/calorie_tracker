import {
  barcodeKey,
  inferSugarAlcoholFactor,
  per100gFields,
  searchWords,
  type BarcodeScanItem,
  type FoodResponse,
  type Meal,
  type Origin,
  type Per100gInput,
} from '@eats/shared';
import {
  and,
  asc,
  desc,
  eq,
  gt,
  ilike,
  inArray,
  isNull,
  ne,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Database, Executor } from '../db/client.ts';
import {
  barcodeScans,
  foodBarcodes,
  foodPhotos,
  foods,
  foodServings,
  foodViews,
  logEntries,
  users,
} from '../db/schema.ts';
import type { ExternalFood } from './external.ts';
import { applyFoodPref, foodPrefsMap } from './curation.ts';
import { ensureFoodIconCached } from './icons.ts';
import type { OffProduct } from './off.ts';

/** Re-pull a cached Open Food Facts, USDA or FatSecret food after this long. */
const OFF_CACHE_DAYS = 30;

/** Sources whose foods belong to everyone: cached from the network. */
export const SHARED_SOURCES = ['usda', 'fatsecret', 'off'] as const;
type SharedSource = (typeof SHARED_SOURCES)[number];

type FoodRow = typeof foods.$inferSelect;
type ServingRow = typeof foodServings.$inferSelect;

export function toFoodResponse(
  food: FoodRow,
  servings: ServingRow[] = [],
  barcodes?: string[],
): FoodResponse {
  const list =
    barcodes ?? (food.barcode ? [food.barcode] : []);
  return {
    id: food.id,
    source: food.source,
    sourceId: food.sourceId,
    name: food.name,
    brand: food.brand,
    barcode: food.barcode,
    barcodes: list,
    estimated: food.estimated,
    oneOff: food.oneOff,
    gramsUnknown: food.gramsUnknown,
    origin: food.origin,
    ...per100gFields(food),
    sugarAlcoholFactor: food.sugarAlcoholFactor,
    attributes: food.attributes ?? null,
    servings: servings.map((s) => ({ id: s.id, label: s.label, grams: s.grams })),
  };
}

/** Deduplicate barcodes by their leading-zero-stripped key, preserving first spelling. */
export function uniqueBarcodes(codes: (string | null | undefined)[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of codes) {
    const code = raw?.trim();
    if (!code) continue;
    const key = barcodeKey(code);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(code);
  }
  return out;
}

/** Every barcode attached to this food for `userId` (user's own + shared). */
export async function barcodesOf(
  tx: Executor,
  userId: string,
  foodId: string,
  fallbackBarcode?: string | null,
): Promise<string[]> {
  const rows = await tx
    .select({ barcode: foodBarcodes.barcode, userId: foodBarcodes.userId })
    .from(foodBarcodes)
    .where(
      and(
        eq(foodBarcodes.foodId, foodId),
        or(eq(foodBarcodes.userId, userId), isNull(foodBarcodes.userId)),
      ),
    )
    .orderBy(asc(foodBarcodes.createdAt));
  // User-owned bindings first, then shared source barcodes, then legacy column.
  const ordered = [
    ...rows.filter((r) => r.userId === userId).map((r) => r.barcode),
    ...rows.filter((r) => r.userId === null).map((r) => r.barcode),
    fallbackBarcode,
  ];
  return uniqueBarcodes(ordered);
}

/**
 * Replace a custom food's barcodes for its owner. Any barcode previously bound
 * to another of this user's foods is smoothly moved over, and `foods.barcode`
 * stays synced to the first barcode (or null).
 */
export async function setFoodBarcodes(
  tx: Executor,
  userId: string,
  foodId: string,
  codes: string[],
): Promise<string[]> {
  const unique = uniqueBarcodes(codes);
  const keys = unique.map((c) => barcodeKey(c));

  // Clear this food's old user-owned bindings that are no longer listed.
  await tx
    .delete(foodBarcodes)
    .where(
      and(
        eq(foodBarcodes.foodId, foodId),
        eq(foodBarcodes.userId, userId),
        ...(keys.length > 0 ? [notInArray(foodBarcodes.barcodeKey, keys)] : []),
      ),
    );

  // Upsert each barcode for this user, moving it if it belonged to another food.
  for (const code of unique) {
    const key = barcodeKey(code);
    await tx
      .insert(foodBarcodes)
      .values({ foodId, userId, barcode: code, barcodeKey: key })
      .onConflictDoUpdate({
        target: [foodBarcodes.userId, foodBarcodes.barcodeKey],
        set: { foodId, barcode: code },
      });
    // Keep scan history pointing at the newly bound food.
    await tx
      .update(barcodeScans)
      .set({ foodId, status: 'ok' })
      .where(and(eq(barcodeScans.userId, userId), eq(barcodeScans.barcodeKey, key)));
  }

  // Keep `foods.barcode` synced to the first barcode (avoiding a unique clash
  // if another custom food held the same exact barcode string).
  const primary = unique[0] ?? null;
  if (primary) {
    await tx
      .update(foods)
      .set({ barcode: null })
      .where(
        and(
          eq(foods.source, 'custom'),
          eq(foods.createdBy, userId),
          eq(foods.barcode, primary),
          ne(foods.id, foodId),
        ),
      );
  }
  await tx.update(foods).set({ barcode: primary }).where(eq(foods.id, foodId));

  return unique;
}

/**
 * Bind or reassign a barcode to any food (custom or shared) for this user.
 * Because user-scoped rows in `food_barcodes` win before shared rows or live
 * lookups, this overrides a wrong USDA or Open Food Facts match cleanly.
 */
export async function assignBarcodeToFood(
  db: Database,
  userId: string,
  code: string,
  foodId: string,
): Promise<FoodResponse | null> {
  const [food] = await db.select().from(foods).where(eq(foods.id, foodId)).limit(1);
  if (!food) return null;

  const key = barcodeKey(code);
  await db.transaction(async (tx) => {
    // Drop any stale duplicate row for (foodId, key) that might collide on update.
    await tx
      .delete(foodBarcodes)
      .where(
        and(
          eq(foodBarcodes.foodId, foodId),
          eq(foodBarcodes.userId, userId),
          eq(foodBarcodes.barcodeKey, key),
        ),
      );
    // Remove an existing shared row on this same food only if needed; otherwise
    // (foodId, key) unique constraint already has it, so check first.
    const [existingOnFood] = await tx
      .select({ id: foodBarcodes.id, userId: foodBarcodes.userId })
      .from(foodBarcodes)
      .where(and(eq(foodBarcodes.foodId, foodId), eq(foodBarcodes.barcodeKey, key)))
      .limit(1);

    if (existingOnFood && existingOnFood.userId === null) {
      // Remove any previous user override pointing elsewhere so this food wins.
      await tx
        .delete(foodBarcodes)
        .where(and(eq(foodBarcodes.userId, userId), eq(foodBarcodes.barcodeKey, key)));
    } else {
      await tx
        .insert(foodBarcodes)
        .values({ foodId, userId, barcode: code, barcodeKey: key })
        .onConflictDoUpdate({
          target: [foodBarcodes.userId, foodBarcodes.barcodeKey],
          set: { foodId, barcode: code },
        });
    }

    // If the user assigned it to their own custom food that had no primary barcode, set it.
    if (food.source === 'custom' && food.createdBy === userId && !food.barcode) {
      await tx
        .update(foods)
        .set({ barcode: null })
        .where(
          and(
            eq(foods.source, 'custom'),
            eq(foods.createdBy, userId),
            eq(foods.barcode, code),
            ne(foods.id, foodId),
          ),
        );
      await tx.update(foods).set({ barcode: code }).where(eq(foods.id, foodId));
    }

    await tx
      .insert(barcodeScans)
      .values({ userId, barcode: code, barcodeKey: key, foodId, status: 'ok' })
      .onConflictDoUpdate({
        target: [barcodeScans.userId, barcodeScans.barcodeKey],
        set: { barcode: code, foodId, status: 'ok', scannedAt: new Date() },
      });
  });

  const [updated] = await db.select().from(foods).where(eq(foods.id, foodId)).limit(1);
  const [servings, codes] = await Promise.all([
    db.select().from(foodServings).where(eq(foodServings.foodId, foodId)),
    barcodesOf(db, userId, foodId, updated?.barcode),
  ]);
  return toFoodResponse(updated ?? food, servings, codes);
}

/** Record a barcode scan in this user's scan history (latest scan wins per code). */
export async function recordBarcodeScan(
  db: Database,
  userId: string,
  code: string,
  status: 'ok' | 'incomplete' | 'not_found',
  foodId: string | null,
): Promise<void> {
  const key = barcodeKey(code);
  await db
    .insert(barcodeScans)
    .values({ userId, barcode: code, barcodeKey: key, foodId, status })
    .onConflictDoUpdate({
      target: [barcodeScans.userId, barcodeScans.barcodeKey],
      set: { barcode: code, foodId, status, scannedAt: new Date() },
    });
}

/** Recent barcode scans for one-tap re-logging. */
export async function recentBarcodeScans(
  db: Database,
  userId: string,
  limit = 25,
): Promise<BarcodeScanItem[]> {
  const rows = await db
    .select()
    .from(barcodeScans)
    .where(eq(barcodeScans.userId, userId))
    .orderBy(desc(barcodeScans.scannedAt))
    .limit(limit);
  if (rows.length === 0) return [];

  const foodIds = [...new Set(rows.flatMap((r) => (r.foodId ? [r.foodId] : [])))];
  const foodRows = foodIds.length
    ? await db.select().from(foods).where(inArray(foods.id, foodIds))
    : [];
  const hydrated = await forPicking(db, userId, foodRows);
  const byId = new Map(hydrated.map((f) => [f.id, f]));

  return rows.map((r) => ({
    barcode: r.barcode,
    status:
      r.status === 'incomplete' || r.status === 'not_found' ? r.status : 'ok',
    scannedAt: r.scannedAt.toISOString(),
    food: r.foodId ? (byId.get(r.foodId) ?? null) : null,
  }));
}

/** Attach servings to a set of foods in one query rather than N. */
export async function withServings(
  db: Database,
  rows: FoodRow[],
): Promise<FoodResponse[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const servings = await db
    .select()
    .from(foodServings)
    .where(inArray(foodServings.foodId, ids));

  const byFood = new Map<string, ServingRow[]>();
  for (const s of servings) {
    const list = byFood.get(s.foodId);
    if (list) list.push(s);
    else byFood.set(s.foodId, [s]);
  }
  return rows.map((r) => toFoodResponse(r, byFood.get(r.id) ?? []));
}

/** Entries per food that count towards its usual amount. */
const USUAL_FROM_LAST = 10;
/** Lookback cap in days for recents/usual-grams queries (Phase 13 WS10). */
const PICKING_LOOKBACK_DAYS = 180;

/**
 * How much of each food this user usually logs: the median of their last few
 * entries (bounded to the last 180 days).
 */
export async function usualGrams(
  db: Database,
  userId: string,
  foodIds: string[],
): Promise<Map<string, number>> {
  if (foodIds.length === 0) return new Map();
  const latest = db
    .select({
      foodId: logEntries.foodId,
      grams: logEntries.grams,
      n: sql<number>`row_number() over (
        partition by ${logEntries.foodId} order by ${logEntries.createdAt} desc
      )`.as('n'),
    })
    .from(logEntries)
    .where(
      and(
        eq(logEntries.userId, userId),
        inArray(logEntries.foodId, foodIds),
        sql`${logEntries.loggedOn} >= current_date - ${PICKING_LOOKBACK_DAYS}::int`,
      ),
    )
    .as('latest');

  const rows = await db
    .select({
      foodId: latest.foodId,
      usual: sql<number>`percentile_cont(0.5) within group (order by ${latest.grams})`,
    })
    .from(latest)
    .where(sql`${latest.n} <= ${USUAL_FROM_LAST}`)
    .groupBy(latest.foodId);
  return new Map(rows.map((r) => [r.foodId, Math.round(Number(r.usual))]));
}

/** Most recent logged gram amount per food (Phase 13 WS1 inline + quantity). */
export async function lastLoggedGramsMap(
  db: Database,
  userId: string,
  foodIds: string[],
): Promise<Map<string, number>> {
  if (foodIds.length === 0) return new Map();
  const ranked = db
    .select({
      foodId: logEntries.foodId,
      grams: logEntries.grams,
      n: sql<number>`row_number() over (
        partition by ${logEntries.foodId} order by ${logEntries.createdAt} desc
      )`.as('n'),
    })
    .from(logEntries)
    .where(
      and(
        eq(logEntries.userId, userId),
        inArray(logEntries.foodId, foodIds),
        sql`${logEntries.loggedOn} >= current_date - ${PICKING_LOOKBACK_DAYS}::int`,
      ),
    )
    .as('ranked');
  const rows = await db
    .select({ foodId: ranked.foodId, grams: ranked.grams })
    .from(ranked)
    .where(sql`${ranked.n} = 1`);
  return new Map(rows.map((r) => [r.foodId, Number(r.grams)]));
}

/** Map of foodId -> photo metadata for foods that have a row in `food_photos`. */
export async function foodPhotoMap(
  db: Database,
  foodIds: string[],
): Promise<Map<string, { isManual: boolean; version: number }>> {
  if (foodIds.length === 0) return new Map();
  const rows = await db
    .select({
      foodId: foodPhotos.foodId,
      isManual: foodPhotos.isManual,
      updatedAt: foodPhotos.updatedAt,
    })
    .from(foodPhotos)
    .where(inArray(foodPhotos.foodId, foodIds));
  return new Map(
    rows.map((r) => [
      r.foodId,
      { isManual: Boolean(r.isManual), version: r.updatedAt.getTime() },
    ]),
  );
}

/** Which food IDs have an uploaded custom photo in `food_photos`. */
export async function foodPhotoSet(
  db: Database,
  foodIds: string[],
): Promise<Set<string>> {
  const m = await foodPhotoMap(db, foodIds);
  return new Set(m.keys());
}

/** This user put away this shared food. Table names spelled out, as below. */
export const hiddenBy = (userId: string) =>
  sql<boolean>`exists (
    select 1 from food_hides fh
    where fh.food_id = foods.id and fh.user_id = ${userId}
  )`;

/** Kept, and not put away, whether it is the user's own or shared. */
export const visibleTo = (userId: string) =>
  and(eq(foods.oneOff, false), isNull(foods.hiddenAt), sql`not ${hiddenBy(userId)}`);

/**
 * Every food this user can tidy, with how often it is on their log and when
 * it last was -- the Foods tab. That is their own and every Open Food Facts
 * product held here, since all of those come up in search.
 */
export async function myFoodsCount(db: Database, userId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(foods)
    .where(
      or(
        and(
          eq(foods.source, 'custom'),
          eq(foods.createdBy, userId),
          eq(foods.oneOff, false),
        ),
        inArray(foods.source, SHARED_SOURCES),
      ),
    );
  return row?.n ?? 0;
}

export async function myFoods(
  db: Database,
  userId: string,
  opts?: { limit?: number; offset?: number },
) {
  const baseQuery = db
    .select({
      food: foods,
      // Spelled out with table names: inside a hand-written subquery Drizzle
      // renders column references unqualified, and "id" then resolves to the
      // log entry's own id -- every count came back 0.
      entries: sql<number>`(
        select count(*)::int from log_entries le
        where le.food_id = foods.id and le.user_id = ${userId}
      )`,
      lastLoggedOn: sql<string | null>`(
        select max(le.logged_on)::text from log_entries le
        where le.food_id = foods.id and le.user_id = ${userId}
      )`,
      put: hiddenBy(userId),
    })
    .from(foods)
    .where(
      or(
        and(
          eq(foods.source, 'custom'),
          eq(foods.createdBy, userId),
          eq(foods.oneOff, false),
        ),
        inArray(foods.source, SHARED_SOURCES),
      ),
    )
    .orderBy(sql`lower(${foods.name})`)
    .$dynamic();
  const rows = await (opts?.limit !== undefined
    ? baseQuery.limit(opts.limit).offset(opts.offset ?? 0)
    : opts?.offset
      ? baseQuery.offset(opts.offset)
      : baseQuery);
  // Usual amounts too: these are what the Add screen searches as you type.
  const picking = await forPicking(
    db,
    userId,
    rows.map((r) => r.food),
  );
  return picking.map((f, i) => ({
    ...f,
    entries: rows[i]!.entries,
    lastLoggedOn: rows[i]!.lastLoggedOn,
    hidden: rows[i]!.food.hiddenAt !== null || rows[i]!.put,
  }));
}

/** Servings, usual amounts, last-logged amounts, custom photo flags, and user prefs together. */
export async function forPicking(
  db: Database,
  userId: string,
  rows: FoodRow[],
): Promise<FoodResponse[]> {
  const ids = rows.map((r) => r.id);
  const [withS, usual, lastLogged, photoMap, prefs] = await Promise.all([
    withServings(db, rows),
    usualGrams(db, userId, ids),
    lastLoggedGramsMap(db, userId, ids),
    foodPhotoMap(db, ids),
    foodPrefsMap(db, userId, ids),
  ]);
  return withS.map((f) => {
    const photo = photoMap.get(f.id);
    return applyFoodPref(
      {
        ...f,
        usualGrams: usual.get(f.id) ?? null,
        lastLoggedGrams: lastLogged.get(f.id) ?? null,
        hasPhoto: Boolean(photo),
        hasManualPhoto: photo?.isManual === true,
        ...(photo ? { photoVersion: photo.version } : {}),
      },
      prefs.get(f.id),
    );
  });
}

/**
 * Foods you have eaten in the same meal as any of these, most often first.
 *
 * A meal is a (day, meal) pair, and each one counts once however many of the
 * given foods were in it -- bread and butter on the same plate is one
 * sandwich, not two votes for the cheese that was also on it.
 */
export async function companionFoods(
  db: Database,
  userId: string,
  foodIds: string[],
  limit = 8,
): Promise<FoodRow[]> {
  const mine = alias(logEntries, 'mine');
  const other = alias(logEntries, 'other');
  const meals = sql<number>`count(distinct (${other.loggedOn}, ${other.slotId}))`;

  const ranked = await db
    .select({ foodId: other.foodId })
    .from(mine)
    .innerJoin(
      other,
      and(
        eq(other.userId, mine.userId),
        eq(other.loggedOn, mine.loggedOn),
        eq(other.slotId, mine.slotId),
      ),
    )
    .where(
      and(
        eq(mine.userId, userId),
        inArray(mine.foodId, foodIds),
        notInArray(other.foodId, foodIds),
      ),
    )
    .groupBy(other.foodId)
    .orderBy(desc(meals), desc(sql`max(${other.createdAt})`))
    .limit(limit);
  if (ranked.length === 0) return [];

  const rows = await db
    .select()
    .from(foods)
    .where(
      and(
        inArray(
          foods.id,
          ranked.map((r) => r.foodId),
        ),
        visibleTo(userId),
      ),
    );
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ranked.flatMap((r) => byId.get(r.foodId) ?? []);
}

/** Logged within this many days, a food leads search. */
export const RECENT_DAYS = 21;

/**
 * How fast the past fades in ranking suggestions: a day this many days ago
 * counts half as much as yesterday. Short on purpose -- when the loaf runs
 * out and the next one is another brand, the new one should be on top within
 * a few breakfasts, however long the old one was bought. Whether a food is a
 * habit at all still goes by the plain counts, so a food eaten now and then
 * is not forgotten, only ranked lower.
 */
const HALF_LIFE_DAYS = 3;

/** How far back suggestions look: long enough for a habit, short enough to change. */
const SUGGEST_DAYS = 90;

/**
 * The history behind suggesting foods for one meal on one day: for every
 * food you have had at this meal, or alongside what is already in it, how
 * often each. What is in it already is what is logged there plus `picked`,
 * the foods on a plate still being put together.
 *
 * The ranking itself is shared code (rankSuggestions), since it also weighs
 * the weights you have typed and those never reach the server.
 *
 * The day itself is left out of the history, so half a breakfast does not
 * count as one that was finished, and anything already in this meal is
 * left out of the foods, since it is on the plate already.
 */
export async function suggestionStats(
  db: Database,
  userId: string,
  slotId: string,
  date: string,
  picked: string[] = [],
  limit = 40,
): Promise<{
  mealDays: number;
  context: { id: string; name: string }[];
  contextMeals: number;
  recentMealDays: number;
  recentContextMeals: number;
  foods: {
    id: string;
    meals: number;
    first: number;
    together: number;
    recentMeals: number;
    recentFirst: number;
    recentTogether: number;
  }[];
}> {
  // w is how much a day counts: 1 for yesterday, halving every half-life.
  const history = sql`
    select food_id, logged_on, slot_id, created_at,
      power(0.5, (${date}::date - logged_on)::real / ${HALF_LIFE_DAYS})::real as w
    from log_entries
    where user_id = ${userId}
      and logged_on >= ${date}::date - ${SUGGEST_DAYS}::int
      and logged_on < ${date}::date`;
  const logged = await db
    .selectDistinct({ id: foods.id, name: foods.name })
    .from(logEntries)
    .innerJoin(foods, eq(foods.id, logEntries.foodId))
    .where(
      and(
        eq(logEntries.userId, userId),
        eq(logEntries.loggedOn, date),
        eq(logEntries.slotId, slotId),
        // A one-off has no history for anything to go with.
        eq(foods.oneOff, false),
      ),
    );
  const extra = picked.filter((id) => !logged.some((c) => c.id === id));
  const context = extra.length
    ? [
        ...logged,
        ...(await db
          .select({ id: foods.id, name: foods.name })
          .from(foods)
          .where(inArray(foods.id, extra))),
      ]
    : logged;
  const contextIds = context.map((c) => c.id);
  // An empty IN list is a syntax error; a uuid no food has keeps it valid.
  const ctxList = contextIds.length
    ? sql.join(
        contextIds.map((id) => sql`${id}::uuid`),
        sql`, `,
      )
    : sql`null::uuid`;

  const [totals] = await db.execute<{
    meal_days: number;
    context_meals: number;
    recent_meal_days: number;
    recent_context_meals: number;
  }>(sql`
    with h as (${history}),
    days as (select distinct logged_on, w from h where slot_id = ${slotId}::uuid),
    ctx as (select distinct logged_on, slot_id, w from h where food_id in (${ctxList}))
    select
      (select count(*)::int from days) as meal_days,
      (select count(*)::int from ctx) as context_meals,
      (select coalesce(sum(w), 0)::real from days) as recent_meal_days,
      (select coalesce(sum(w), 0)::real from ctx) as recent_context_meals`);

  const rows = await db.execute<{
    food_id: string;
    meals: number;
    first: number;
    together: number;
    recent_meals: number;
    recent_first: number;
    recent_together: number;
  }>(sql`
    with h as (${history}),
    this_meal as (
      select food_id, logged_on, w,
        row_number() over (partition by logged_on order by created_at) = 1 as is_first
      from h where slot_id = ${slotId}::uuid
    ),
    per_day as (
      select food_id, logged_on, max(w) as w, bool_or(is_first) as is_first
      from this_meal group by food_id, logged_on
    ),
    habit as (
      select food_id,
        count(*)::int as meals,
        count(*) filter (where is_first)::int as first,
        sum(w)::real as recent_meals,
        coalesce(sum(w) filter (where is_first), 0)::real as recent_first
      from per_day group by food_id
    ),
    -- Each meal counts once however many context foods were in it, as in
    -- companionFoods: bread and butter together are one sandwich.
    ctx_meals as (
      select distinct logged_on, slot_id from h where food_id in (${ctxList})
    ),
    together as (
      select food_id, count(*)::int as together, sum(w)::real as recent_together
      from (
        select distinct h.food_id, h.logged_on, h.slot_id, h.w
        from h join ctx_meals c on c.logged_on = h.logged_on and c.slot_id = h.slot_id
      ) shared
      group by food_id
    )
    select food_id,
      coalesce(habit.meals, 0) as meals,
      coalesce(habit.first, 0) as first,
      coalesce(together.together, 0) as together,
      coalesce(habit.recent_meals, 0) as recent_meals,
      coalesce(habit.recent_first, 0) as recent_first,
      coalesce(together.recent_together, 0) as recent_together
    from habit full join together using (food_id)
    ${contextIds.length ? sql`where food_id not in (${ctxList})` : sql``}
    order by recent_together desc, recent_meals desc
    limit ${limit}`);

  return {
    mealDays: totals?.meal_days ?? 0,
    context,
    contextMeals: totals?.context_meals ?? 0,
    recentMealDays: Number(totals?.recent_meal_days ?? 0),
    recentContextMeals: Number(totals?.recent_context_meals ?? 0),
    foods: rows.map((r) => ({
      id: r.food_id,
      meals: r.meals,
      first: r.first,
      together: r.together,
      recentMeals: Number(r.recent_meals),
      recentFirst: Number(r.recent_first),
      recentTogether: Number(r.recent_together),
    })),
  };
}

export const isStale = (fetchedAt: Date | null): boolean =>
  fetchedAt === null ||
  Date.now() - fetchedAt.getTime() > OFF_CACHE_DAYS * 24 * 60 * 60 * 1000;

/** Barcodes match whatever their leading zeros: UPC-A and EAN-13 of one product. */
const sameBarcode = (code: string) =>
  sql`ltrim(${foods.barcode}, '0') = ltrim(${code}, '0')`;

/** A food cached from this source with this barcode (leading zeros aside). */
export async function findByBarcode(
  db: Database,
  barcode: string,
  source: SharedSource = 'off',
): Promise<FoodRow | null> {
  const [row] = await db
    .select()
    .from(foods)
    .where(and(eq(foods.source, source), sameBarcode(barcode)))
    .orderBy(desc(foods.offFetchedAt))
    .limit(1);
  return row ?? null;
}

/**
 * A food this user bound this barcode to (custom foods with one or more
 * barcodes, or a user reassignment of an external barcode), checked before
 * USDA or Open Food Facts.
 */
export async function findOwnByBarcode(
  db: Database,
  userId: string,
  barcode: string,
): Promise<FoodRow | null> {
  const key = barcodeKey(barcode);
  const [bound] = await db
    .select({ food: foods })
    .from(foodBarcodes)
    .innerJoin(foods, eq(foods.id, foodBarcodes.foodId))
    .where(
      and(
        eq(foodBarcodes.userId, userId),
        eq(foodBarcodes.barcodeKey, key),
        eq(foods.oneOff, false),
        isNull(foods.hiddenAt),
      ),
    )
    .limit(1);
  if (bound) return bound.food;

  const [row] = await db
    .select()
    .from(foods)
    .where(
      and(
        eq(foods.source, 'custom'),
        eq(foods.createdBy, userId),
        eq(foods.oneOff, false),
        isNull(foods.hiddenAt),
        sameBarcode(barcode),
      ),
    )
    .orderBy(desc(foods.createdAt))
    .limit(1);
  return row ?? null;
}

/** A USDA or FatSecret food already held here, by its id at the source. */
export async function findExternal(
  db: Database,
  source: ExternalFood['source'],
  sourceId: string,
): Promise<FoodRow | null> {
  const [row] = await db
    .select()
    .from(foods)
    .where(and(eq(foods.source, source), eq(foods.sourceId, sourceId)))
    .limit(1);
  return row ?? null;
}

/**
 * Store a USDA or FatSecret food so that repeats come from here. Keyed on
 * (source, source_id), which makes it safe to call again -- a refresh
 * updates the row in place. Portions are added or corrected by label, never
 * removed (setPortions), so a portion someone logged by stays.
 *
 * USDA sometimes files the same GTIN under two fdcIds (a product and its
 * newer version); barcodes are unique per source, so the second keeps no
 * barcode rather than failing.
 */
export async function upsertExternalFood(
  db: Database,
  food: ExternalFood,
  origin: Origin = 'web',
): Promise<FoodResponse> {
  let barcode = food.barcode;
  if (barcode) {
    const [taken] = await db
      .select({ sourceId: foods.sourceId })
      .from(foods)
      .where(and(eq(foods.source, food.source), eq(foods.barcode, barcode)))
      .limit(1);
    if (taken && taken.sourceId !== food.sourceId) barcode = null;
  }
  const inferredSa =
    (food.per100g.sugarAlcohols100g ?? 0) > 0
      ? inferSugarAlcoholFactor(food.name, food.brand, food.ingredients)
      : null;
  const fields = {
    name: food.name,
    brand: food.brand,
    barcode,
    ...food.per100g,
    ...(inferredSa !== null ? { sugarAlcoholFactor: inferredSa } : {}),
    gramsUnknown: food.gramsUnknown,
    ...(food.attributes !== undefined ? { attributes: food.attributes } : {}),
    offFetchedAt: new Date(),
  };
  const [row] = await db
    .insert(foods)
    .values({ source: food.source, sourceId: food.sourceId, origin, ...fields })
    .onConflictDoUpdate({ target: [foods.source, foods.sourceId], set: fields })
    .returning();
  if (!row) throw new Error('food upsert returned no row');

  if (barcode) {
    await db
      .insert(foodBarcodes)
      .values({ foodId: row.id, userId: null, barcode, barcodeKey: barcodeKey(barcode) })
      .onConflictDoNothing();
  }

  const servings = food.servings.length
    ? await setPortions(db, row.id, food.servings)
    : await db.select().from(foodServings).where(eq(foodServings.foodId, row.id));

  if (process.env.NODE_ENV !== 'test') {
    void ensureFoodIconCached(db, row, { allowSearchFallback: true }).catch(() => {});
  }
  return toFoodResponse(row, servings);
}

/**
 * Write an Open Food Facts product into our own table so subsequent lookups
 * are local. Conflicts on (source, barcode), which is what makes this safe to
 * call concurrently for the same product.
 */
export async function upsertOffFood(
  db: Database,
  product: Extract<OffProduct, { status: 'ok' }>,
  origin: Origin = 'web',
): Promise<FoodResponse> {
  const inferredSa =
    (product.per100g.sugarAlcohols100g ?? 0) > 0
      ? inferSugarAlcoholFactor(product.name, product.brand, product.ingredients)
      : null;
  const [row] = await db
    .insert(foods)
    .values({
      source: 'off',
      // An OFF product's id at its source is its barcode.
      sourceId: product.barcode,
      // Who first cached it; a refresh later does not change it.
      origin,
      barcode: product.barcode,
      name: product.name,
      brand: product.brand,
      ...product.per100g,
      ...(inferredSa !== null ? { sugarAlcoholFactor: inferredSa } : {}),
      ...(product.images ? { attributes: { images: product.images } } : {}),
      offFetchedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [foods.source, foods.barcode],
      set: {
        sourceId: product.barcode,
        name: product.name,
        brand: product.brand,
        ...product.per100g,
        ...(inferredSa !== null ? { sugarAlcoholFactor: inferredSa } : {}),
        ...(product.images ? { attributes: { images: product.images } } : {}),
        offFetchedAt: new Date(),
      },
    })
    .returning();

  if (!row) throw new Error('food upsert returned no row');

  await db
    .insert(foodBarcodes)
    .values({
      foodId: row.id,
      userId: null,
      barcode: product.barcode,
      barcodeKey: barcodeKey(product.barcode),
    })
    .onConflictDoNothing();

  // OFF declares at most one serving size, and it is only a suggestion.
  if (product.servingG !== null) {
    await db
      .insert(foodServings)
      .values({ foodId: row.id, label: '1 portion', grams: product.servingG })
      .onConflictDoNothing();
  }

  const servings = await db
    .select()
    .from(foodServings)
    .where(eq(foodServings.foodId, row.id));

  if (process.env.NODE_ENV !== 'test') {
    void ensureFoodIconCached(db, row, { allowSearchFallback: false }).catch(() => {});
  }
  return toFoodResponse(row, servings);
}

/**
 * Which shared sources this user wants consulted. Your own foods are always
 * searched -- they are yours, and there is nothing external about them.
 */
export interface FoodSources {
  /** Open Food Facts in search. */
  useOff: boolean;
  /** Open Food Facts for barcode scans. */
  useOffBarcode: boolean;
  /** USDA FoodData Central, in search and for barcode scans. */
  useUsda: boolean;
  /** FatSecret in search (it has no barcode lookup on the Basic tier). */
  useFatsecret: boolean;
}

export async function foodSources(db: Database, userId: string): Promise<FoodSources> {
  const [row] = await db
    .select({
      useOff: users.useOff,
      useOffBarcode: users.useOffBarcode,
      useUsda: users.useUsda,
      useFatsecret: users.useFatsecret,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  // A missing row cannot happen behind requireUser, but defaulting to on
  // matches what a new account gets.
  return {
    useOff: row?.useOff ?? true,
    useOffBarcode: row?.useOffBarcode ?? true,
    useUsda: row?.useUsda ?? true,
    useFatsecret: row?.useFatsecret ?? true,
  };
}

/** Whether this user has a shared source switched on for search. */
const sharedOn = (
  source: SharedSource,
  s: Partial<Pick<FoodSources, 'useOff' | 'useUsda' | 'useFatsecret'>>,
): boolean =>
  source === 'off' ? (s.useOff ?? true) : source === 'usda' ? (s.useUsda ?? true) : (s.useFatsecret ?? true);

/**
 * Local search: the user's own foods and anything already pulled from Open
 * Food Facts.
 *
 * Every word of the query has to appear somewhere in the name or brand, in
 * any order and anywhere in a word: "sia vani", "glass utan" and "socker
 * sia" all find Sia's Vaniljglass utan tillsatt socker. That is the usual
 * token-AND search; real fuzzy matching (typos) would want the pg_trgm
 * extension, which this deliberately does without.
 *
 * Ordered by recency first: anything you have logged in the last three
 * weeks, the latest at the top -- shared code (matchFoods) does the same on
 * the device. Then by source: your own foods, USDA, FatSecret, then OFF.
 *
 * Within a source, the better hit comes first: more of the words matching
 * the start of a word ("utan" in "glass utan" over "glass" inside
 * "Vaniljglass"), then a name that begins with the query, then the shorter
 * name, since the query covers more of it.
 *
 * Foods you have hidden are left out, unless `includeHidden` asks for them.
 *
 * `sources` drops the shared shelf if the user has switched it off in settings.
 * It defaults to on so callers that have no user context -- and tests --
 * keep seeing everything.
 */
export async function searchLocal(
  db: Database,
  userId: string,
  query: string,
  limit: number,
  sources: Partial<Pick<FoodSources, 'useOff' | 'useUsda' | 'useFatsecret'>> = {},
  /** Hidden foods too: for checking whether a food already exists. */
  includeHidden = false,
  /**
   * Only the dishes this user logged once, instead of kept foods. Pass
   * includeHidden with it: being a one-off is one of the ways to be hidden.
   */
  oneOffs = false,
): Promise<FoodRow[]> {
  const words = searchWords(query);
  if (words.length === 0) return [];
  const like = (w: string) => w.replace(/[%_\\]/g, (c) => `\\${c}`);
  // Name, original source name, display-name override, and brand as one string,
  // with a space in front of every word so "% utan%" means "a word starting with utan".
  const haystack = sql`(' ' || ${foods.name} || ' ' || coalesce(${foods.brand}, '') || ' ' || coalesce((select ufp.display_name from user_food_prefs ufp where ufp.food_id = foods.id and ufp.user_id = ${userId}), ''))`;
  // Table names spelled out, as Drizzle leaves hand-written ones unqualified.
  const lastLogged = sql`(select max(le.logged_on) from log_entries le
    where le.food_id = foods.id and le.user_id = ${userId})`;
  const wordStarts = sql.join(
    words.map(
      (w) => sql`(case when ${haystack} ilike ${`% ${like(w)}%`} then 1 else 0 end)`,
    ),
    sql` + `,
  );
  return db
    .select()
    .from(foods)
    .where(
      and(
        // Even with hidden foods included: a dish logged once is not a food that
        // already exists.
        oneOffs
          ? and(eq(foods.oneOff, true), eq(foods.createdBy, userId))
          : eq(foods.oneOff, false),
        ...words.map((w) => ilike(haystack, `%${like(w)}%`)),
        ...(includeHidden ? [] : [visibleTo(userId)]),
        // Your own foods always, plus whichever shared sources are switched
        // on. `or` needs at least one arm, and your own foods are it.
        or(
          eq(foods.createdBy, userId),
          // With a shared source out of search, foods from it you have
          // scanned, opened or logged still come up by name: the scanner may
          // be on, and a yoghurt scanned yesterday should not need scanning
          // again to be found. Table names spelled out, as Drizzle leaves
          // hand-written column references unqualified.
          ...SHARED_SOURCES.map((s) =>
            sharedOn(s, sources)
              ? eq(foods.source, s)
              : and(
                  eq(foods.source, s),
                  sql`(
                    exists (select 1 from food_views fv
                            where fv.food_id = foods.id and fv.user_id = ${userId})
                    or exists (select 1 from log_entries le
                               where le.food_id = foods.id and le.user_id = ${userId})
                  )`,
                ),
          ),
        ),
        // Shared rows with nothing in them are not worth offering: they are
        // what Open Food Facts gives us for a product nobody has filled in,
        // and picking one logs four zeros. Your own foods are exempt -- if you
        // entered zeros you meant them.
        or(
          eq(foods.createdBy, userId),
          gt(foods.kcal100g, 0),
          gt(foods.fat100g, 0),
          gt(foods.carbs100g, 0),
          gt(foods.protein100g, 0),
        ),
      ),
    )
    .orderBy(
      // What you have eaten in the last few weeks first, latest first: the
      // bread you bought last time, not the brand you finished a month ago.
      sql`case when ${lastLogged} >= current_date - ${RECENT_DAYS}::int then 0 else 1 end`,
      sql`case when ${lastLogged} >= current_date - ${RECENT_DAYS}::int then ${lastLogged} end desc nulls last`,
      // Source rank (SPEC -> Approved decisions): yours, FatSecret, USDA, Open Food Facts.
      sql`case ${foods.source}
            when 'custom' then 0
            when 'fatsecret' then 1
            when 'usda' then 2
            else 3
          end`,
      desc(wordStarts),
      // A name that begins with the query beats one that merely contains it:
      // searching "ägg" should reach "Ägg kokt" before "Majonnäs äggfri".
      sql`case when ${foods.name} ilike ${`${like(words.join(' '))}%`} then 0 else 1 end`,
      sql`length(${foods.name})`,
      foods.name,
    )
    .limit(limit);
}

/** Note that a user touched a food, whether or not they end up eating it. */
export async function recordFoodView(
  tx: Executor,
  userId: string,
  foodId: string,
): Promise<void> {
  await tx
    .insert(foodViews)
    .values({ userId, foodId })
    .onConflictDoUpdate({
      target: [foodViews.userId, foodViews.foodId],
      set: { viewedAt: new Date() },
    });
}

/**
 * The list you actually tap on the Add screen (Phase 13 WS1).
 *
 * Strictly last-logged-first, deduplicated by food, bounded to 180 days:
 * log A, then B -> B is above A; log A again -> A returns to top.
 * No slot partitioning and no food_views mixing so the order is 100% predictable.
 */
export async function recentFoods(
  db: Database,
  userId: string,
  limit: number,
  _slotId?: string,
): Promise<FoodRow[]> {
  const rows = await db
    .select({ food: foods })
    .from(foods)
    .innerJoin(
      sql`(
        select
          food_id,
          max(created_at) as last_at
        from log_entries
        where user_id = ${userId}
          and logged_on >= current_date - ${PICKING_LOOKBACK_DAYS}::int
        group by food_id
      ) recent`,
      sql`recent.food_id = ${foods.id}`,
    )
    .where(visibleTo(userId))
    .orderBy(sql`recent.last_at desc`)
    .limit(limit);
  return rows.map((r) => r.food);
}

/**
 * Brands already known to this database, most-used first.
 *
 * Returned whole rather than filtered server-side: the list is small, a
 * datalist filters locally as you type, and one cached request beats a
 * round trip per keystroke on a phone.
 */
export async function knownBrands(db: Database, limit = 200): Promise<string[]> {
  const rows = await db
    .select({ brand: foods.brand, uses: sql<number>`count(*)::int`.as('uses') })
    .from(foods)
    .where(sql`${foods.brand} is not null and length(trim(${foods.brand})) > 0`)
    .groupBy(foods.brand)
    .orderBy(desc(sql`count(*)`), foods.brand)
    .limit(limit);
  return rows.flatMap((r) => (r.brand ? [r.brand] : []));
}

/**
 * Add portions to a food, or correct ones it has. A portion whose label
 * matches an existing one (ignoring case and surrounding space) changes that
 * portion's weight instead of adding a second "1 slice" beside it; any other
 * label is added. Nothing is removed. Returns the food's portions afterwards,
 * read the same way the app reads them.
 */
export async function setPortions(
  db: Database,
  foodId: string,
  portions: { label: string; grams: number }[],
): Promise<ServingRow[]> {
  const key = (label: string) => label.trim().toLowerCase();
  return db.transaction(async (tx) => {
    const existing = await tx
      .select()
      .from(foodServings)
      .where(eq(foodServings.foodId, foodId));
    const byLabel = new Map(existing.map((s) => [key(s.label), s]));

    for (const p of portions) {
      const label = p.label.trim();
      const match = byLabel.get(key(label));
      if (match) {
        if (match.grams !== p.grams) {
          await tx
            .update(foodServings)
            .set({ grams: p.grams })
            .where(eq(foodServings.id, match.id));
        }
      } else {
        const [row] = await tx
          .insert(foodServings)
          .values({ foodId, label, grams: p.grams })
          .returning();
        // A second portion of the same label in one call updates the first.
        if (row) byLabel.set(key(label), row);
      }
    }

    return tx.select().from(foodServings).where(eq(foodServings.foodId, foodId));
  });
}

export async function insertCustomFood(
  tx: Executor,
  userId: string,
  input: Per100gInput & {
    name: string;
    brand?: string | null | undefined;
    barcode?: string | null | undefined;
    barcodes?: string[] | undefined;
    sugarAlcoholFactor?: number | undefined;
    servings?: { label: string; grams: number }[] | undefined;
    estimated?: boolean | undefined;
    oneOff?: boolean | undefined;
  },
  origin: Origin = 'web',
): Promise<FoodRow> {
  const codes = uniqueBarcodes([input.barcode, ...(input.barcodes ?? [])]);
  const primary = codes[0] ?? null;
  if (primary) {
    await tx
      .update(foods)
      .set({ barcode: null })
      .where(
        and(
          eq(foods.source, 'custom'),
          eq(foods.createdBy, userId),
          eq(foods.barcode, primary),
        ),
      );
  }
  const inferredSaFactor =
    input.sugarAlcoholFactor !== undefined
      ? input.sugarAlcoholFactor
      : (input.sugarAlcohols100g ?? 0) > 0
        ? (inferSugarAlcoholFactor(input.name, input.brand) ?? 0)
        : 0;
  const [row] = await tx
    .insert(foods)
    .values({
      source: 'custom',
      name: input.name,
      brand: input.brand ?? null,
      barcode: primary,
      ...per100gFields(input),
      sugarAlcoholFactor: inferredSaFactor,
      estimated: input.estimated ?? false,
      oneOff: input.oneOff ?? false,
      createdBy: userId,
      origin,
    })
    .returning();
  if (!row) throw new Error('food insert returned no row');

  if (codes.length > 0) {
    await setFoodBarcodes(tx, userId, row.id, codes);
  }

  if (input.servings && input.servings.length > 0) {
    await tx
      .insert(foodServings)
      .values(input.servings.map((s) => ({ foodId: row.id, ...s })));
  }
  return row;
}
