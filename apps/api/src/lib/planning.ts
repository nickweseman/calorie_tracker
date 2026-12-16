import {
  addDays,
  daysBetween,
  goalRemaining,
  missingNutrients,
  NUTRIENTS,
  pickNutrients,
  SEED_MEAL_SLOTS,
  sumNutrients,
  toDateKey,
  type ApplySavedMealBody,
  type CopyLogBody,
  type CreateSavedMealBody,
  type DayResponse,
  type DaySlotResponse,
  type DaySummaryResponse,
  type DefaultMealItemInput,
  type DefaultMealResponse,
  type EntryStatus,
  type LogEntryResponse,
  type MaterializeDefaultItemBody,
  type MealSlotResponse,
  type NutrientKey,
  type NutrientsWithNet,
  type Origin,
  type SavedMealResponse,
  type UpdateSavedMealBody,
} from '@eats/shared';
import { and, asc, between, desc, eq, inArray, lte, sql } from 'drizzle-orm';
import type { Database, Executor } from '../db/client.ts';
import {
  dayNotes,
  defaultMealItems,
  defaultMealOverrides,
  defaultMeals,
  foods,
  goals,
  logEntries,
  mealSlots,
  savedMealItems,
  savedMeals,
  users,
  weights,
} from '../db/schema.ts';
import {
  goalOf,
  goalOn,
  normalizeNote,
  snapshotFor,
  summaryGoalOf,
  toEntryResponse,
} from './log.ts';
import { foodPhotoMap } from './foods.ts';
import { foodPrefsMap } from './curation.ts';

export type SlotRow = typeof mealSlots.$inferSelect;
type DefaultMealRow = typeof defaultMeals.$inferSelect;
type DefaultItemRow = typeof defaultMealItems.$inferSelect;
type FoodRow = typeof foods.$inferSelect;

export function toSlotResponse(row: SlotRow): MealSlotResponse {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    sortOrder: row.sortOrder,
    defaultTime: row.defaultTime,
    archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
  };
}

/**
 * Give a user the four starter meal slots (Breakfast, Lunch, Dinner, Snacks)
 * if they have none yet. Safe to call more than once.
 */
export async function ensureDefaultMealSlots(
  db: Executor,
  userId: string,
): Promise<SlotRow[]> {
  const existing = await db
    .select()
    .from(mealSlots)
    .where(eq(mealSlots.userId, userId))
    .orderBy(asc(mealSlots.sortOrder), asc(mealSlots.createdAt));
  if (existing.length > 0) return existing;

  await db
    .insert(mealSlots)
    .values(
      SEED_MEAL_SLOTS.map((s) => ({
        userId,
        slug: s.slug,
        name: s.name,
        sortOrder: s.sortOrder,
        defaultTime: s.defaultTime,
      })),
    )
    .onConflictDoNothing();

  return db
    .select()
    .from(mealSlots)
    .where(eq(mealSlots.userId, userId))
    .orderBy(asc(mealSlots.sortOrder), asc(mealSlots.createdAt));
}

export async function listMealSlots(
  db: Database,
  userId: string,
  includeArchived = false,
): Promise<SlotRow[]> {
  const all = await ensureDefaultMealSlots(db, userId);
  return includeArchived ? all : all.filter((s) => s.archivedAt === null);
}

/**
 * Resolve a slot reference: explicit slotId UUID, or a slug/name string
 * (such as legacy 'breakfast' | 'lunch' | 'dinner' | 'snack' or a custom name).
 */
export async function resolveSlot(
  db: Database,
  userId: string,
  ref: { slotId?: string | undefined; meal?: string | undefined },
): Promise<SlotRow | null> {
  const all = await ensureDefaultMealSlots(db, userId);
  if (ref.slotId) {
    return all.find((s) => s.id === ref.slotId) ?? null;
  }
  if (ref.meal) {
    const needle = ref.meal.trim().toLowerCase();
    // Exact slug match (prefer active, fall back to archived so legacy lookups work)
    const active = all.filter((s) => s.archivedAt === null);
    return (
      active.find((s) => s.slug?.toLowerCase() === needle) ??
      active.find((s) => s.name.toLowerCase() === needle) ??
      active.find((s) => s.id === ref.meal) ??
      all.find((s) => s.slug?.toLowerCase() === needle) ??
      all.find((s) => s.name.toLowerCase() === needle) ??
      null
    );
  }
  return null;
}

/**
 * Build a local timestamp for a virtual default item on `date` using the slot's
 * configured defaultTime (or noon when unscheduled).
 */
export function defaultTimeOnDate(date: string, defaultTime: string | null): Date {
  const hhmm = defaultTime && /^\d{2}:\d{2}$/.test(defaultTime) ? defaultTime : '12:00';
  return new Date(`${date}T${hhmm}:00`);
}

function defaultItemToEntry(
  item: DefaultItemRow,
  food: FoodRow,
  slot: SlotRow,
  date: string,
  status: EntryStatus,
  origin: Origin,
  hasPhoto?: boolean,
  hasManualPhoto?: boolean,
  photoVersion?: number,
): LogEntryResponse {
  return {
    ...pickNutrients(item),
    id: `default:${item.id}:${date}`,
    slotId: slot.id,
    slotName: slot.name,
    meal: slot.slug ?? slot.name,
    status,
    fromDefault: true,
    defaultItemId: item.id,
    grams: item.grams,
    gramsEstimated: item.gramsEstimated,
    loggedOn: date,
    eatenAt: defaultTimeOnDate(date, slot.defaultTime).toISOString(),
    note: null,
    origin,
    food: {
      id: food.id,
      name: food.name,
      brand: food.brand,
      source: food.source,
      estimated: food.estimated,
      oneOff: food.oneOff,
      gramsUnknown: food.gramsUnknown ?? false,
      barcode: food.barcode ?? null,
      ...(hasPhoto !== undefined ? { hasPhoto } : {}),
      ...(hasManualPhoto !== undefined ? { hasManualPhoto } : {}),
      ...(photoVersion !== undefined ? { photoVersion } : {}),
      ...(food.attributes ? { attributes: food.attributes } : {}),
    },
  };
}

/**
 * Latest default_meals version per slot whose effective_from <= date, along
 * with its items and foods.
 */
async function activeDefaultMealsOn(
  db: Executor,
  userId: string,
  date: string,
): Promise<Map<string, { meal: DefaultMealRow; items: { item: DefaultItemRow; food: FoodRow }[] }>> {
  const versions = await db
    .select()
    .from(defaultMeals)
    .where(and(eq(defaultMeals.userId, userId), lte(defaultMeals.effectiveFrom, date)))
    .orderBy(desc(defaultMeals.effectiveFrom));

  const latestBySlot = new Map<string, DefaultMealRow>();
  for (const v of versions) {
    if (!latestBySlot.has(v.slotId)) latestBySlot.set(v.slotId, v);
  }
  if (latestBySlot.size === 0) return new Map();

  const mealIds = [...latestBySlot.values()].map((m) => m.id);
  const itemRows = await db
    .select({ item: defaultMealItems, food: foods })
    .from(defaultMealItems)
    .innerJoin(foods, eq(foods.id, defaultMealItems.foodId))
    .where(inArray(defaultMealItems.defaultMealId, mealIds))
    .orderBy(asc(defaultMealItems.sortOrder));

  const itemsByMeal = new Map<string, { item: DefaultItemRow; food: FoodRow }[]>();
  for (const r of itemRows) {
    const list = itemsByMeal.get(r.item.defaultMealId);
    if (list) list.push(r);
    else itemsByMeal.set(r.item.defaultMealId, [r]);
  }

  const out = new Map<
    string,
    { meal: DefaultMealRow; items: { item: DefaultItemRow; food: FoodRow }[] }
  >();
  for (const [slotId, meal] of latestBySlot) {
    out.set(slotId, { meal, items: itemsByMeal.get(meal.id) ?? [] });
  }
  return out;
}

/** All active slots' default meals as of `onDate` (defaults to today). */
export async function getDefaultMealsForUser(
  db: Database,
  userId: string,
  onDate = toDateKey(),
): Promise<DefaultMealResponse[]> {
  const slots = await listMealSlots(db, userId, false);
  const active = await activeDefaultMealsOn(db, userId, onDate);
  const allFoodIds = [
    ...new Set(
      [...active.values()].flatMap((d) => d.items.map((i) => i.food.id)),
    ),
  ];
  const [prefs, photoMap] = await Promise.all([
    foodPrefsMap(db, userId, allFoodIds),
    foodPhotoMap(db, allFoodIds),
  ]);

  return slots.map((slot) => {
    const found = active.get(slot.id);
    const items = (found?.items ?? []).map(({ item, food }) => {
      const pref = prefs.get(food.id);
      const photo = photoMap.get(food.id);
      return {
        ...pickNutrients(item),
        id: item.id,
        sortOrder: item.sortOrder,
        grams: item.grams,
        gramsEstimated: item.gramsEstimated,
        food: {
          id: food.id,
          name: pref?.displayName?.trim() || food.name,
          brand: food.brand,
          estimated: food.estimated,
          oneOff: food.oneOff,
          gramsUnknown: food.gramsUnknown ?? false,
          barcode: food.barcode ?? null,
          hasPhoto: Boolean(photo),
          hasManualPhoto: photo?.isManual === true,
          ...(photo ? { photoVersion: photo.version } : {}),
          iconOverride: pref?.iconOverride ?? null,
          attributes: food.attributes ?? null,
        },
      };
    });
    return {
      slotId: slot.id,
      effectiveFrom: found && items.length > 0 ? found.meal.effectiveFrom : null,
      items,
      totals: sumNutrients(items),
    };
  });
}

/**
 * Upsert a slot's default meal from `effectiveFrom` forward. Passing an empty
 * items array clears the default from `effectiveFrom` onward while past days
 * continue resolving any earlier version.
 */
export async function saveDefaultMeal(
  db: Database,
  userId: string,
  slotId: string,
  effectiveFrom: string,
  items: DefaultMealItemInput[],
  origin: Origin = 'web',
): Promise<DefaultMealResponse | null> {
  const [slot] = await db
    .select()
    .from(mealSlots)
    .where(and(eq(mealSlots.id, slotId), eq(mealSlots.userId, userId)))
    .limit(1);
  if (!slot) return null;

  const foodIds = [...new Set(items.map((i) => i.foodId))];
  const foodRows = foodIds.length
    ? await db.select().from(foods).where(inArray(foods.id, foodIds))
    : [];
  const byId = new Map(foodRows.map((f) => [f.id, f]));
  if (byId.size !== foodIds.length) {
    throw Object.assign(new Error('One of those foods no longer exists.'), {
      statusCode: 404,
    });
  }

  const savedItems = await db.transaction(async (tx) => {
    const [dm] = await tx
      .insert(defaultMeals)
      .values({ userId, slotId, effectiveFrom, origin })
      .onConflictDoUpdate({
        target: [defaultMeals.userId, defaultMeals.slotId, defaultMeals.effectiveFrom],
        set: { origin },
      })
      .returning();
    if (!dm) throw new Error('default meal upsert returned no row');

    await tx
      .delete(defaultMealItems)
      .where(eq(defaultMealItems.defaultMealId, dm.id));

    if (items.length === 0) return [];

    return tx
      .insert(defaultMealItems)
      .values(
        items.map((item, idx) => {
          const food = byId.get(item.foodId)!;
          return {
            defaultMealId: dm.id,
            foodId: food.id,
            sortOrder: idx,
            grams: item.grams,
            gramsEstimated: item.gramsEstimated ?? false,
            ...snapshotFor(food, item.grams),
          };
        }),
      )
      .returning();
  });

  const responseItems = savedItems.map((row) => {
    const food = byId.get(row.foodId)!;
    return {
      ...pickNutrients(row),
      id: row.id,
      sortOrder: row.sortOrder,
      grams: row.grams,
      gramsEstimated: row.gramsEstimated,
      food: {
        id: food.id,
        name: food.name,
        brand: food.brand,
        estimated: food.estimated,
        oneOff: food.oneOff,
        gramsUnknown: food.gramsUnknown ?? false,
      },
    };
  });

  return {
    slotId,
    effectiveFrom: responseItems.length > 0 ? effectiveFrom : null,
    items: responseItems,
    totals: sumNutrients(responseItems),
  };
}

/** Whether a slot's virtual default applies on a given date (taking archive date into account). */
export function slotActiveOnDate(slot: SlotRow, date: string): boolean {
  if (!slot.archivedAt) return true;
  return toDateKey(slot.archivedAt) > date;
}

/**
 * Full resolved view of a single day: real entries + active non-overridden
 * default meals, ordered by the user's custom meal slots, with eaten vs
 * planned totals and remaining goals.
 */
export async function resolveDay(
  db: Database,
  userId: string,
  date: string,
  today = toDateKey(),
): Promise<DayResponse> {
  const [userRow, allSlots, realRows, defaultsBySlot, overrides, goalRow, dayNoteRow, weightRow] =
    await Promise.all([
      db
        .select({ defaultsAutoEaten: users.defaultsAutoEaten })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1)
        .then((r) => r[0]),
      ensureDefaultMealSlots(db, userId),
      db
        .select({ entry: logEntries, food: foods })
        .from(logEntries)
        .innerJoin(foods, eq(foods.id, logEntries.foodId))
        .where(and(eq(logEntries.userId, userId), eq(logEntries.loggedOn, date)))
        .orderBy(asc(logEntries.eatenAt), asc(logEntries.createdAt)),
      activeDefaultMealsOn(db, userId, date),
      db
        .select()
        .from(defaultMealOverrides)
        .where(
          and(
            eq(defaultMealOverrides.userId, userId),
            eq(defaultMealOverrides.date, date),
          ),
        ),
      goalOn(db, userId, date),
      db
        .select({ note: dayNotes.note })
        .from(dayNotes)
        .where(and(eq(dayNotes.userId, userId), eq(dayNotes.date, date)))
        .limit(1)
        .then((r) => r[0]),
      db
        .select({ id: weights.id })
        .from(weights)
        .where(and(eq(weights.userId, userId), eq(weights.measuredOn, date)))
        .limit(1)
        .then((r) => r[0]),
    ]);

  const defaultsAutoEaten = userRow?.defaultsAutoEaten ?? true;
  const yesterday = addDays(today, -1);
  // Phase 13 WS4: auto-eaten defaults never fabricate untouched older past days.
  const hasEvidenceOfUse =
    realRows.length > 0 || overrides.length > 0 || Boolean(weightRow);
  const allowVirtualDefaults = date >= yesterday || !defaultsAutoEaten || hasEvidenceOfUse;
  if (!allowVirtualDefaults) {
    defaultsBySlot.clear();
  }
  const virtualStatus: EntryStatus =
    date <= today && defaultsAutoEaten ? 'eaten' : 'planned';

  const overrideBySlot = new Map(overrides.map((o) => [o.slotId, o.mode]));
  const realBySlot = new Map<string, { entry: typeof logEntries.$inferSelect; food: FoodRow }[]>();
  for (const r of realRows) {
    const list = realBySlot.get(r.entry.slotId);
    if (list) list.push(r);
    else realBySlot.set(r.entry.slotId, [r]);
  }

  const dayFoodIds = [
    ...new Set([
      ...realRows.map((r) => r.food.id),
      ...[...defaultsBySlot.values()].flatMap((d) => d.items.map((i) => i.food.id)),
    ]),
  ];
  const [photoMap, prefsMap] = await Promise.all([
    foodPhotoMap(db, dayFoodIds),
    foodPrefsMap(db, userId, dayFoodIds),
  ]);
  const applyEntryPref = (entry: LogEntryResponse): LogEntryResponse => {
    const pref = prefsMap.get(entry.food.id);
    if (!pref) return entry;
    const customName = pref.displayName?.trim() || null;
    return {
      ...entry,
      food: {
        ...entry.food,
        name: customName ?? entry.food.name,
        originalName: customName && customName !== entry.food.name ? entry.food.name : null,
        iconOverride: pref.iconOverride ?? null,
      },
    };
  };

  const slots: DaySlotResponse[] = [];
  const allEntries: LogEntryResponse[] = [];

  for (const slot of allSlots) {
    const real = realBySlot.get(slot.id) ?? [];
    const activeDefault = slotActiveOnDate(slot, date)
      ? defaultsBySlot.get(slot.id)
      : undefined;
    const hasTemplate = (activeDefault?.items.length ?? 0) > 0;
    const override = overrideBySlot.get(slot.id);

    // Hide archived slots unless they actually have entries or an explicit override on this date.
    if (slot.archivedAt !== null && real.length === 0 && !hasTemplate) {
      continue;
    }

    let defaultState: DaySlotResponse['defaultState'] = 'none';
    const entries: LogEntryResponse[] = [];

    if (hasTemplate && activeDefault) {
      if (override === 'skip') {
        defaultState = 'skipped';
      } else if (override === 'override') {
        defaultState = 'overridden';
      } else {
        defaultState = 'active';
        for (const { item, food } of activeDefault.items) {
          const photo = photoMap.get(food.id);
          entries.push(
            applyEntryPref(
              defaultItemToEntry(
                item,
                food,
                slot,
                date,
                virtualStatus,
                activeDefault.meal.origin,
                Boolean(photo),
                photo?.isManual === true,
                photo?.version,
              ),
            ),
          );
        }
      }
    }

    for (const { entry, food } of real) {
      const photo = photoMap.get(food.id);
      entries.push(
        applyEntryPref(
          toEntryResponse(
            entry,
            food,
            slot,
            Boolean(photo),
            photo?.isManual === true,
            photo?.version,
          ),
        ),
      );
    }

    slots.push({
      id: slot.id,
      slug: slot.slug,
      name: slot.name,
      sortOrder: slot.sortOrder,
      defaultTime: slot.defaultTime,
      archived: slot.archivedAt !== null,
      defaultState,
      entries,
    });
    allEntries.push(...entries);
  }

  const eatenEntries = allEntries.filter((e) => e.status === 'eaten');
  const eaten = sumNutrients(eatenEntries);
  const planned = sumNutrients(allEntries);
  const missing = missingNutrients(allEntries);

  const goal = goalRow
    ? (() => {
        const g = goalOf(goalRow);
        return {
          ...g,
          remaining: goalRemaining(g.targets, planned),
          eatenRemaining: goalRemaining(g.targets, eaten),
        };
      })()
    : null;

  return {
    date,
    totals: planned,
    eaten,
    planned,
    missing,
    goal,
    slots,
    note: dayNoteRow?.note ?? null,
  };
}

/**
 * Skip or restore a slot's default meal on a single day without altering the
 * default template for any other day.
 */
export async function setDefaultOverride(
  db: Database,
  userId: string,
  slotId: string,
  date: string,
  mode: 'skip' | 'restore',
): Promise<boolean> {
  const [slot] = await db
    .select({ id: mealSlots.id })
    .from(mealSlots)
    .where(and(eq(mealSlots.id, slotId), eq(mealSlots.userId, userId)))
    .limit(1);
  if (!slot) return false;

  if (mode === 'restore') {
    // Phase 13 WS2: only delete 'skip' overrides; never resurrect virtual
    // defaults on top of materialized ('override') entries.
    await db
      .delete(defaultMealOverrides)
      .where(
        and(
          eq(defaultMealOverrides.userId, userId),
          eq(defaultMealOverrides.slotId, slotId),
          eq(defaultMealOverrides.date, date),
          eq(defaultMealOverrides.mode, 'skip'),
        ),
      );
    return true;
  }

  await db
    .insert(defaultMealOverrides)
    .values({ userId, slotId, date, mode: 'skip' })
    .onConflictDoUpdate({
      target: [
        defaultMealOverrides.userId,
        defaultMealOverrides.slotId,
        defaultMealOverrides.date,
      ],
      set: { mode: 'skip' },
    });
  return true;
}

/**
 * Materialize a slot's virtual default meal on a single date into real
 * log_entries and apply an edit, confirm, or delete to one item — leaving all
 * other days on the untouched default.
 */
export async function materializeDefaultItem(
  db: Database,
  userId: string,
  body: MaterializeDefaultItemBody,
  today = toDateKey(),
): Promise<{ ok: true; entryId: string | null } | { ok: false; error: string; status: 404 | 400 }> {
  const [slot, userRow] = await Promise.all([
    db
      .select()
      .from(mealSlots)
      .where(and(eq(mealSlots.id, body.slotId), eq(mealSlots.userId, userId)))
      .limit(1)
      .then((r) => r[0]),
    db
      .select({ defaultsAutoEaten: users.defaultsAutoEaten })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1)
      .then((r) => r[0]),
  ]);
  if (!slot) return { ok: false, error: 'No such meal slot.', status: 404 };

  if (body.targetSlotId && body.targetSlotId !== body.slotId) {
    const [target] = await db
      .select({ id: mealSlots.id })
      .from(mealSlots)
      .where(and(eq(mealSlots.id, body.targetSlotId), eq(mealSlots.userId, userId)))
      .limit(1);
    if (!target) return { ok: false, error: 'No such target meal slot.', status: 404 };
  }

  const defaultsAutoEaten = userRow?.defaultsAutoEaten ?? true;
  const baseStatus: EntryStatus =
    body.date <= today && defaultsAutoEaten ? 'eaten' : 'planned';

  return db.transaction(async (tx) => {
    // Phase 13 WS2: idempotent materialization — if already overridden, don't duplicate.
    const [existingOverride] = await tx
      .select({ mode: defaultMealOverrides.mode })
      .from(defaultMealOverrides)
      .where(
        and(
          eq(defaultMealOverrides.userId, userId),
          eq(defaultMealOverrides.slotId, body.slotId),
          eq(defaultMealOverrides.date, body.date),
        ),
      )
      .limit(1);
    if (existingOverride?.mode === 'override') {
      return { ok: true as const, entryId: null };
    }

    const active = (await activeDefaultMealsOn(tx, userId, body.date)).get(body.slotId);
    if (!active || active.items.length === 0) {
      return { ok: false as const, error: 'No active default meal for this slot.', status: 404 as const };
    }
    if (!active.items.some(({ item }) => item.id === body.defaultItemId)) {
      return { ok: false as const, error: 'Default meal item not found.', status: 404 as const };
    }

    // Mark this day/slot overridden so the virtual default is replaced by real rows.
    await tx
      .insert(defaultMealOverrides)
      .values({ userId, slotId: body.slotId, date: body.date, mode: 'override' })
      .onConflictDoUpdate({
        target: [
          defaultMealOverrides.userId,
          defaultMealOverrides.slotId,
          defaultMealOverrides.date,
        ],
        set: { mode: 'override' },
      });

    const baseTime = defaultTimeOnDate(body.date, slot.defaultTime);
    let touchedId: string | null = null;

    for (const { item, food } of active.items) {
      const isTarget = item.id === body.defaultItemId;
      if (isTarget && body.action === 'delete') continue;

      const grams = isTarget && body.grams !== undefined ? body.grams : item.grams;
      const gramsEstimated =
        isTarget && body.gramsEstimated !== undefined
          ? body.gramsEstimated
          : isTarget && body.grams !== undefined && body.grams !== item.grams
            ? false
            : item.gramsEstimated;
      const status: EntryStatus = isTarget
        ? body.action === 'confirm'
          ? 'eaten'
          : (body.status ?? baseStatus)
        : baseStatus;
      const targetSlotId = isTarget ? (body.targetSlotId ?? body.slotId) : body.slotId;
      const loggedOn = isTarget ? (body.loggedOn ?? body.date) : body.date;
      const eatenAt =
        isTarget && body.eatenAt ? new Date(body.eatenAt) : baseTime;

      // Keep the default's exact frozen snapshot unless grams were explicitly changed.
      const nutrients =
        isTarget && body.grams !== undefined && body.grams !== item.grams
          ? snapshotFor(food, grams)
          : pickNutrients(item);

      const [inserted] = await tx
        .insert(logEntries)
        .values({
          userId,
          foodId: item.foodId,
          loggedOn,
          slotId: targetSlotId,
          status,
          grams,
          gramsEstimated,
          eatenAt,
          ...nutrients,
          note: isTarget ? normalizeNote(body.note) : null,
          origin: 'web',
        })
        .returning({ id: logEntries.id });

      if (isTarget && inserted) touchedId = inserted.id;
    }

    return { ok: true as const, entryId: touchedId };
  });
}

/**
 * Mark every planned item in a slot on a date as eaten in one tap — both real
 * planned log_entries and any active planned virtual default items.
 */
export async function confirmSlotEntries(
  db: Database,
  userId: string,
  slotId: string,
  date: string,
  today = toDateKey(),
): Promise<boolean> {
  const [slot, userRow] = await Promise.all([
    db
      .select()
      .from(mealSlots)
      .where(and(eq(mealSlots.id, slotId), eq(mealSlots.userId, userId)))
      .limit(1)
      .then((r) => r[0]),
    db
      .select({ defaultsAutoEaten: users.defaultsAutoEaten })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1)
      .then((r) => r[0]),
  ]);
  if (!slot) return false;

  const defaultsAutoEaten = userRow?.defaultsAutoEaten ?? true;
  const virtualIsPlanned = !(date <= today && defaultsAutoEaten);

  await db.transaction(async (tx) => {
    await tx
      .update(logEntries)
      .set({ status: 'eaten' })
      .where(
        and(
          eq(logEntries.userId, userId),
          eq(logEntries.slotId, slotId),
          eq(logEntries.loggedOn, date),
          eq(logEntries.status, 'planned'),
        ),
      );

    if (!virtualIsPlanned) return;

    const [existingOverride] = await tx
      .select({ id: defaultMealOverrides.id })
      .from(defaultMealOverrides)
      .where(
        and(
          eq(defaultMealOverrides.userId, userId),
          eq(defaultMealOverrides.slotId, slotId),
          eq(defaultMealOverrides.date, date),
        ),
      )
      .limit(1);
    if (existingOverride) return;

    const active = (await activeDefaultMealsOn(tx, userId, date)).get(slotId);
    if (!active || active.items.length === 0) return;

    await tx
      .insert(defaultMealOverrides)
      .values({ userId, slotId, date, mode: 'override' })
      .onConflictDoNothing();

    const baseTime = defaultTimeOnDate(date, slot.defaultTime);
    await tx.insert(logEntries).values(
      active.items.map(({ item }) => ({
        userId,
        foodId: item.foodId,
        loggedOn: date,
        slotId,
        status: 'eaten' as const,
        grams: item.grams,
        gramsEstimated: item.gramsEstimated,
        eatenAt: baseTime,
        ...pickNutrients(item),
        origin: 'web' as const,
      })),
    );
  });

  return true;
}

/**
 * Collect past auto-eaten default entries that would be frozen if the user
 * turns `defaultsAutoEaten` OFF. Strictly respects the WS4 untouched-day rule:
 * only yesterday and older past days with evidence of app use (real entries,
 * overrides, or weigh-ins) are included — never untouched phantom days.
 */
async function collectFreezablePastDefaults(
  db: Database,
  userId: string,
  beforeDate = toDateKey(),
): Promise<{
  entriesToInsert: (typeof logEntries.$inferInsert)[];
  overridesToInsert: (typeof defaultMealOverrides.$inferInsert)[];
  dayCount: number;
}> {
  const yesterday = addDays(beforeDate, -1);
  const allVersions = await db
    .select()
    .from(defaultMeals)
    .where(and(eq(defaultMeals.userId, userId), lte(defaultMeals.effectiveFrom, yesterday)))
    .orderBy(asc(defaultMeals.effectiveFrom));
  if (allVersions.length === 0) {
    return { entriesToInsert: [], overridesToInsert: [], dayCount: 0 };
  }

  const earliest = allVersions[0]!.effectiveFrom;
  if (earliest > yesterday) {
    return { entriesToInsert: [], overridesToInsert: [], dayCount: 0 };
  }

  const mealIds = allVersions.map((m) => m.id);
  const [slots, items, overrides, entryDates, weightDates] = await Promise.all([
    db.select().from(mealSlots).where(eq(mealSlots.userId, userId)),
    db
      .select()
      .from(defaultMealItems)
      .where(inArray(defaultMealItems.defaultMealId, mealIds))
      .orderBy(asc(defaultMealItems.sortOrder)),
    db
      .select()
      .from(defaultMealOverrides)
      .where(
        and(
          eq(defaultMealOverrides.userId, userId),
          between(defaultMealOverrides.date, earliest, yesterday),
        ),
      ),
    db
      .selectDistinct({ date: logEntries.loggedOn })
      .from(logEntries)
      .where(
        and(
          eq(logEntries.userId, userId),
          between(logEntries.loggedOn, earliest, yesterday),
        ),
      ),
    db
      .selectDistinct({ date: weights.measuredOn })
      .from(weights)
      .where(
        and(
          eq(weights.userId, userId),
          between(weights.measuredOn, earliest, yesterday),
        ),
      ),
  ]);

  const activeDates = new Set<string>([
    yesterday,
    ...entryDates.map((r) => r.date),
    ...overrides.map((o) => o.date),
    ...weightDates.map((w) => w.date),
  ]);

  const slotById = new Map(slots.map((s) => [s.id, s]));
  const itemsByMeal = new Map<string, DefaultItemRow[]>();
  for (const i of items) {
    const list = itemsByMeal.get(i.defaultMealId);
    if (list) list.push(i);
    else itemsByMeal.set(i.defaultMealId, [i]);
  }
  const versionsBySlot = new Map<string, DefaultMealRow[]>();
  for (const v of allVersions) {
    const list = versionsBySlot.get(v.slotId);
    if (list) list.push(v);
    else versionsBySlot.set(v.slotId, [v]);
  }
  const overrideKeys = new Set(overrides.map((o) => `${o.slotId}:${o.date}`));

  const entriesToInsert: (typeof logEntries.$inferInsert)[] = [];
  const overridesToInsert: (typeof defaultMealOverrides.$inferInsert)[] = [];
  const affectedDays = new Set<string>();

  for (const [slotId, versions] of versionsBySlot) {
    const slot = slotById.get(slotId);
    if (!slot) continue;
    let vIdx = -1;
    for (let d = versions[0]!.effectiveFrom; d <= yesterday; d = addDays(d, 1)) {
      while (vIdx + 1 < versions.length && versions[vIdx + 1]!.effectiveFrom <= d) {
        vIdx++;
      }
      if (vIdx < 0) continue;
      if (!activeDates.has(d)) continue;
      if (!slotActiveOnDate(slot, d)) continue;
      if (overrideKeys.has(`${slotId}:${d}`)) continue;
      const version = versions[vIdx]!;
      const mealItems = itemsByMeal.get(version.id) ?? [];
      if (mealItems.length === 0) continue;

      affectedDays.add(d);
      overridesToInsert.push({ userId, slotId, date: d, mode: 'override' });
      const baseTime = defaultTimeOnDate(d, slot.defaultTime);
      for (const item of mealItems) {
        entriesToInsert.push({
          userId,
          foodId: item.foodId,
          loggedOn: d,
          slotId,
          status: 'eaten',
          grams: item.grams,
          gramsEstimated: item.gramsEstimated,
          eatenAt: baseTime,
          ...pickNutrients(item),
          defaultMealId: version.id,
          origin: 'default_freeze',
        });
      }
    }
  }

  return { entriesToInsert, overridesToInsert, dayCount: affectedDays.size };
}

export async function previewFreezePastDefaults(
  db: Database,
  userId: string,
  beforeDate = toDateKey(),
): Promise<{ days: number; entries: number }> {
  const { entriesToInsert, dayCount } = await collectFreezablePastDefaults(
    db,
    userId,
    beforeDate,
  );
  return { days: dayCount, entries: entriesToInsert.length };
}

/**
 * When the user turns `defaultsAutoEaten` OFF, materialize past active
 * un-overridden auto-eaten default days (strictly before `beforeDate`) as real
 * `eaten` entries (`origin: 'default_freeze'`), never fabricating untouched days.
 */
export async function freezePastAutoEatenDefaults(
  db: Database,
  userId: string,
  beforeDate = toDateKey(),
): Promise<number> {
  const { entriesToInsert, overridesToInsert } = await collectFreezablePastDefaults(
    db,
    userId,
    beforeDate,
  );
  if (entriesToInsert.length === 0) return 0;

  await db.transaction(async (tx) => {
    for (let i = 0; i < overridesToInsert.length; i += 500) {
      await tx
        .insert(defaultMealOverrides)
        .values(overridesToInsert.slice(i, i + 500))
        .onConflictDoNothing();
    }
    for (let i = 0; i < entriesToInsert.length; i += 500) {
      await tx.insert(logEntries).values(entriesToInsert.slice(i, i + 500));
    }
  });

  return entriesToInsert.length;
}

/**
 * Copy one meal slot or an entire day to any list of dates or date range (no
 * 5-day limit; capped at 366 days per request).
 */
export async function copyLogEntries(
  db: Database,
  userId: string,
  body: CopyLogBody,
  today = toDateKey(),
): Promise<{ copied: number; days: number }> {
  let targetDates: string[] = [];
  if (body.toDates) {
    targetDates = [...new Set(body.toDates)];
  } else if (body.toRange) {
    const { from, to } = body.toRange;
    if (from > to) {
      throw Object.assign(new Error('`from` must not be after `to`.'), { statusCode: 400 });
    }
    if (daysBetween(from, to) > 366) {
      throw Object.assign(new Error('Range is longer than 366 days.'), { statusCode: 400 });
    }
    for (let d = from; d <= to; d = addDays(d, 1)) targetDates.push(d);
  }
  if (targetDates.length === 0) return { copied: 0, days: 0 };

  if (body.toSlotId) {
    const [dest] = await db
      .select({ id: mealSlots.id })
      .from(mealSlots)
      .where(and(eq(mealSlots.id, body.toSlotId), eq(mealSlots.userId, userId)))
      .limit(1);
    if (!dest) {
      throw Object.assign(new Error('No such destination meal slot.'), { statusCode: 404 });
    }
  }

  const day = await resolveDay(db, userId, body.fromDate, today);
  const sourceSlots = body.fromSlotId
    ? day.slots.filter((s) => s.id === body.fromSlotId)
    : day.slots;
  const selectedSet = body.entryIds ? new Set(body.entryIds) : null;
  const sourceEntries = sourceSlots.flatMap((s) =>
    s.entries.filter((e) =>
      selectedSet ? selectedSet.has(e.id) : body.includeDefaults || !e.fromDefault,
    ),
  );
  if (sourceEntries.length === 0) return { copied: 0, days: targetDates.length };

  const allSlots = await ensureDefaultMealSlots(db, userId);
  const slotById = new Map(allSlots.map((s) => [s.id, s]));

  const rowsToInsert: (typeof logEntries.$inferInsert)[] = [];
  for (const targetDate of targetDates) {
    const status: EntryStatus =
      body.status === 'auto'
        ? targetDate > today
          ? 'planned'
          : 'eaten'
        : body.status;
    for (const src of sourceEntries) {
      const destSlotId = body.toSlotId ?? src.slotId;
      const destSlot = slotById.get(destSlotId);
      rowsToInsert.push({
        userId,
        foodId: src.food.id,
        loggedOn: targetDate,
        slotId: destSlotId,
        status,
        grams: src.grams,
        gramsEstimated: src.gramsEstimated,
        eatenAt: defaultTimeOnDate(targetDate, destSlot?.defaultTime ?? null),
        ...pickNutrients(src),
        note: src.note ?? null,
        origin: 'web',
      });
    }
  }

  await db.transaction(async (tx) => {
    for (let i = 0; i < rowsToInsert.length; i += 500) {
      await tx.insert(logEntries).values(rowsToInsert.slice(i, i + 500));
    }
  });
  return { copied: rowsToInsert.length, days: targetDates.length };
}

/** Add two NutrientsWithNet bags (null + null stays null; number + null = number). */
function addNutrientMaps(
  a: Record<NutrientKey, number | null> | null,
  b: NutrientsWithNet,
): Record<NutrientKey, number | null> {
  if (!a) {
    return Object.fromEntries(NUTRIENTS.map((n) => [n.key, b[n.key]])) as Record<
      NutrientKey,
      number | null
    >;
  }
  const out = {} as Record<NutrientKey, number | null>;
  for (const n of NUTRIENTS) {
    const av = a[n.key];
    const bv = b[n.key];
    if (av === null && bv === null) out[n.key] = null;
    else out[n.key] = (av ?? 0) + (bv ?? 0);
  }
  return out;
}

function toNutrientsResponse(m: Record<NutrientKey, number | null>): NutrientsWithNet {
  return {
    kcal: m.kcal ?? 0,
    fatG: m.fatG ?? 0,
    carbsG: m.carbsG ?? 0,
    proteinG: m.proteinG ?? 0,
    satFatG: m.satFatG,
    transFatG: m.transFatG,
    cholesterolMg: m.cholesterolMg,
    sodiumMg: m.sodiumMg,
    fiberG: m.fiberG,
    sugarsG: m.sugarsG,
    addedSugarsG: m.addedSugarsG,
    sugarAlcoholsG: m.sugarAlcoholsG,
    alluloseG: m.alluloseG,
    vitaminDMcg: m.vitaminDMcg,
    calciumMg: m.calciumMg,
    ironMg: m.ironMg,
    potassiumMg: m.potassiumMg,
    alcoholG: m.alcoholG,
    netCarbsG: m.netCarbsG ?? 0,
  };
}

/**
 * Per-day eaten and planned totals across a range, including virtual default
 * meals and the goal that applied on each day.
 *
 * Powers both Trends (which reads the eaten totals) and the Week view (which
 * reads both planned and eaten totals against goals, including future weeks).
 */
export async function daySummariesWithDefaults(
  db: Database,
  userId: string,
  from: string,
  to: string,
  today = toDateKey(),
): Promise<DaySummaryResponse[]> {
  const sums = Object.fromEntries(
    NUTRIENTS.map((n) => [n.key, sql<number | null>`sum(${logEntries[n.key]})::real`]),
  ) as Record<NutrientKey, ReturnType<typeof sql<number | null>>>;

  const [userRow, entryGroups, slots, allDefaultVersions, overrides, goalHistory, weightDates] =
    await Promise.all([
      db
        .select({ defaultsAutoEaten: users.defaultsAutoEaten })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1)
        .then((r) => r[0]),
      db
        .select({
          date: logEntries.loggedOn,
          status: logEntries.status,
          ...sums,
        })
        .from(logEntries)
        .where(and(eq(logEntries.userId, userId), between(logEntries.loggedOn, from, to)))
        .groupBy(logEntries.loggedOn, logEntries.status)
        .orderBy(asc(logEntries.loggedOn)),
      db.select().from(mealSlots).where(eq(mealSlots.userId, userId)),
      db
        .select()
        .from(defaultMeals)
        .where(and(eq(defaultMeals.userId, userId), lte(defaultMeals.effectiveFrom, to)))
        .orderBy(asc(defaultMeals.effectiveFrom)),
      db
        .select()
        .from(defaultMealOverrides)
        .where(
          and(
            eq(defaultMealOverrides.userId, userId),
            between(defaultMealOverrides.date, from, to),
          ),
        ),
      db
        .select()
        .from(goals)
        .where(and(eq(goals.userId, userId), lte(goals.effectiveFrom, to)))
        .orderBy(asc(goals.effectiveFrom)),
      db
        .selectDistinct({ date: weights.measuredOn })
        .from(weights)
        .where(and(eq(weights.userId, userId), between(weights.measuredOn, from, to))),
    ]);

  const defaultsAutoEaten = userRow?.defaultsAutoEaten ?? true;
  const yesterday = addDays(today, -1);
  const activeDates = new Set<string>([
    ...entryGroups.map((r) => r.date),
    ...overrides.map((o) => o.date),
    ...weightDates.map((w) => w.date),
  ]);

  // Pre-sum each default_meals version's items once.
  const versionTotals = new Map<string, NutrientsWithNet | null>();
  if (allDefaultVersions.length > 0) {
    const mealIds = allDefaultVersions.map((v) => v.id);
    const items = await db
      .select()
      .from(defaultMealItems)
      .where(inArray(defaultMealItems.defaultMealId, mealIds));
    const grouped = new Map<string, DefaultItemRow[]>();
    for (const item of items) {
      const list = grouped.get(item.defaultMealId);
      if (list) list.push(item);
      else grouped.set(item.defaultMealId, [item]);
    }
    for (const v of allDefaultVersions) {
      const list = grouped.get(v.id) ?? [];
      versionTotals.set(v.id, list.length > 0 ? sumNutrients(list) : null);
    }
  }

  const slotById = new Map(slots.map((s) => [s.id, s]));
  const versionsBySlot = new Map<string, DefaultMealRow[]>();
  for (const v of allDefaultVersions) {
    const list = versionsBySlot.get(v.slotId);
    if (list) list.push(v);
    else versionsBySlot.set(v.slotId, [v]);
  }
  const slotPointers = new Map<string, number>();
  for (const slotId of versionsBySlot.keys()) slotPointers.set(slotId, -1);

  const overrideKeys = new Set(overrides.map((o) => `${o.slotId}:${o.date}`));

  const realEatenByDate = new Map<string, Record<NutrientKey, number | null>>();
  const realPlannedByDate = new Map<string, Record<NutrientKey, number | null>>();
  for (const row of entryGroups) {
    const bag = Object.fromEntries(
      NUTRIENTS.map((n) => [n.key, row[n.key] ?? null]),
    ) as Record<NutrientKey, number | null>;
    if (row.status === 'eaten') realEatenByDate.set(row.date, bag);
    else realPlannedByDate.set(row.date, bag);
  }

  const out: DaySummaryResponse[] = [];
  let g = -1;
  for (let date = from; date <= to; date = addDays(date, 1)) {
    while (g + 1 < goalHistory.length && goalHistory[g + 1]!.effectiveFrom <= date) {
      g++;
    }
    const applicableGoal = g >= 0 ? goalHistory[g]! : null;

    let eatenMap: Record<NutrientKey, number | null> | null =
      realEatenByDate.get(date) ?? null;
    const realPlanned = realPlannedByDate.get(date) ?? null;
    let plannedMap: Record<NutrientKey, number | null> | null = eatenMap
      ? { ...eatenMap }
      : null;
    let hasPlanned = realPlanned !== null;
    if (realPlanned) {
      plannedMap = addNutrientMaps(plannedMap, toNutrientsResponse(realPlanned));
    }

    const virtualIsEaten = date <= today && defaultsAutoEaten;
    const allowVirtualOnDate =
      date >= yesterday || !defaultsAutoEaten || activeDates.has(date);
    let hasDefaults = false;

    for (const [slotId, versions] of versionsBySlot) {
      let idx = slotPointers.get(slotId) ?? -1;
      while (idx + 1 < versions.length && versions[idx + 1]!.effectiveFrom <= date) {
        idx++;
      }
      slotPointers.set(slotId, idx);
      if (idx < 0 || !allowVirtualOnDate) continue;

      const slot = slotById.get(slotId);
      if (!slot || !slotActiveOnDate(slot, date)) continue;
      if (overrideKeys.has(`${slotId}:${date}`)) continue;

      const totals = versionTotals.get(versions[idx]!.id);
      if (!totals) continue;

      hasDefaults = true;
      plannedMap = addNutrientMaps(plannedMap, totals);
      if (virtualIsEaten) {
        eatenMap = addNutrientMaps(eatenMap, totals);
      } else {
        hasPlanned = true;
      }
    }

    const eatenOut = Object.fromEntries(
      NUTRIENTS.map((n) => [n.key, eatenMap?.[n.key] ?? null]),
    ) as Record<NutrientKey, number | null>;
    const plannedOut = plannedMap ? toNutrientsResponse(plannedMap) : null;

    out.push({
      date,
      ...eatenOut,
      planned: plannedOut,
      hasPlanned,
      hasExplicitPlanned: realPlanned !== null,
      hasDefaults,
      goal: applicableGoal
        ? summaryGoalOf(applicableGoal, eatenOut, eatenMap !== null)
        : null,
      plannedGoal: applicableGoal
        ? summaryGoalOf(
            applicableGoal,
            plannedOut ?? Object.fromEntries(NUTRIENTS.map((n) => [n.key, null])),
            plannedOut !== null,
          )
        : null,
    });
  }

  return out;
}

/* ----------------------------------------------------------- favorite meals --- */

function hydrateSavedMeals(
  mealRows: (typeof savedMeals.$inferSelect)[],
  itemRows: {
    item: typeof savedMealItems.$inferSelect;
    food: FoodRow;
    hasPhoto?: boolean;
    hasManualPhoto?: boolean;
    photoVersion?: number;
    iconOverride?: string | null;
  }[],
): SavedMealResponse[] {
  const byMeal = new Map<
    string,
    {
      item: typeof savedMealItems.$inferSelect;
      food: FoodRow;
      hasPhoto?: boolean;
      hasManualPhoto?: boolean;
      photoVersion?: number;
      iconOverride?: string | null;
    }[]
  >();
  for (const r of itemRows) {
    const list = byMeal.get(r.item.savedMealId);
    if (list) list.push(r);
    else byMeal.set(r.item.savedMealId, [r]);
  }
  return mealRows.map((m) => {
    const items = (byMeal.get(m.id) ?? []).map(
      ({ item, food, hasPhoto, hasManualPhoto, photoVersion, iconOverride }) => ({
        ...(item.snapshot ?? snapshotFor(food, item.grams)),
        id: item.id,
        sortOrder: item.sortOrder,
        grams: item.grams,
        gramsEstimated: item.gramsEstimated,
        food: {
          id: food.id,
          name: food.name,
          brand: food.brand,
          estimated: food.estimated,
          oneOff: food.oneOff,
          gramsUnknown: food.gramsUnknown ?? false,
          barcode: food.barcode ?? null,
          hasPhoto: Boolean(hasPhoto),
          hasManualPhoto: Boolean(hasManualPhoto),
          ...(photoVersion !== undefined ? { photoVersion } : {}),
          iconOverride: iconOverride ?? null,
          attributes: food.attributes ?? null,
        },
      }),
    );
    return {
      id: m.id,
      name: m.name,
      defaultSlotId: m.defaultSlotId,
      items,
      totals: sumNutrients(items),
      createdAt: m.createdAt.toISOString(),
      updatedAt: m.updatedAt.toISOString(),
    };
  });
}

export async function listSavedMeals(
  db: Database,
  userId: string,
): Promise<SavedMealResponse[]> {
  const mealRows = await db
    .select()
    .from(savedMeals)
    .where(eq(savedMeals.userId, userId))
    .orderBy(desc(savedMeals.updatedAt), asc(savedMeals.name));
  if (mealRows.length === 0) return [];

  const itemRows = await db
    .select({ item: savedMealItems, food: foods })
    .from(savedMealItems)
    .innerJoin(foods, eq(foods.id, savedMealItems.foodId))
    .where(inArray(savedMealItems.savedMealId, mealRows.map((m) => m.id)))
    .orderBy(asc(savedMealItems.sortOrder));

  const foodIds = [...new Set(itemRows.map((r) => r.food.id))];
  const [prefs, photoMap] = await Promise.all([
    foodPrefsMap(db, userId, foodIds),
    foodPhotoMap(db, foodIds),
  ]);
  const adjustedItems = itemRows.map((r) => {
    const pref = prefs.get(r.food.id);
    const photo = photoMap.get(r.food.id);
    const customName = pref?.displayName?.trim();
    return {
      ...r,
      food: customName ? { ...r.food, name: customName } : r.food,
      hasPhoto: Boolean(photo),
      hasManualPhoto: photo?.isManual === true,
      ...(photo ? { photoVersion: photo.version } : {}),
      iconOverride: pref?.iconOverride ?? null,
    };
  });

  return hydrateSavedMeals(mealRows, adjustedItems);
}

export async function createSavedMeal(
  db: Database,
  userId: string,
  body: CreateSavedMealBody,
  origin: Origin = 'web',
): Promise<SavedMealResponse> {
  if (body.defaultSlotId) {
    const [slot] = await db
      .select({ id: mealSlots.id })
      .from(mealSlots)
      .where(and(eq(mealSlots.id, body.defaultSlotId), eq(mealSlots.userId, userId)))
      .limit(1);
    if (!slot) throw Object.assign(new Error('No such meal slot.'), { statusCode: 404 });
  }
  const foodIds = [...new Set(body.items.map((i) => i.foodId))];
  const foodRows = await db.select().from(foods).where(inArray(foods.id, foodIds));
  const byId = new Map(foodRows.map((f) => [f.id, f]));
  if (byId.size !== foodIds.length) {
    throw Object.assign(new Error('One of those foods no longer exists.'), {
      statusCode: 404,
    });
  }

  const { meal, items } = await db.transaction(async (tx) => {
    const [meal] = await tx
      .insert(savedMeals)
      .values({
        userId,
        name: body.name.trim(),
        defaultSlotId: body.defaultSlotId ?? null,
        origin,
      })
      .returning();
    if (!meal) throw new Error('saved meal insert returned no row');

    const items = await tx
      .insert(savedMealItems)
      .values(
        body.items.map((item, idx) => ({
          savedMealId: meal.id,
          foodId: item.foodId,
          sortOrder: idx,
          grams: item.grams,
          gramsEstimated: item.gramsEstimated ?? false,
          snapshot: snapshotFor(byId.get(item.foodId)!, item.grams),
        })),
      )
      .returning();
    return { meal, items };
  });

  return hydrateSavedMeals(
    [meal],
    items.map((item) => ({ item, food: byId.get(item.foodId)! })),
  )[0]!;
}

export async function updateSavedMeal(
  db: Database,
  userId: string,
  id: string,
  body: UpdateSavedMealBody,
): Promise<SavedMealResponse | null> {
  const [existing] = await db
    .select()
    .from(savedMeals)
    .where(and(eq(savedMeals.id, id), eq(savedMeals.userId, userId)))
    .limit(1);
  if (!existing) return null;

  if (body.defaultSlotId) {
    const [slot] = await db
      .select({ id: mealSlots.id })
      .from(mealSlots)
      .where(and(eq(mealSlots.id, body.defaultSlotId), eq(mealSlots.userId, userId)))
      .limit(1);
    if (!slot) throw Object.assign(new Error('No such meal slot.'), { statusCode: 404 });
  }

  let byId = new Map<string, FoodRow>();
  if (body.items) {
    const foodIds = [...new Set(body.items.map((i) => i.foodId))];
    const foodRows = await db.select().from(foods).where(inArray(foods.id, foodIds));
    byId = new Map(foodRows.map((f) => [f.id, f]));
    if (foodRows.length !== foodIds.length) {
      throw Object.assign(new Error('One of those foods no longer exists.'), {
        statusCode: 404,
      });
    }
  }

  const updated = await db.transaction(async (tx) => {
    const [meal] = await tx
      .update(savedMeals)
      .set({
        ...(body.name !== undefined ? { name: body.name.trim() } : {}),
        ...(body.defaultSlotId !== undefined ? { defaultSlotId: body.defaultSlotId } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(savedMeals.id, id), eq(savedMeals.userId, userId)))
      .returning();
    if (!meal) throw new Error('saved meal update returned no row');

    if (body.items) {
      await tx.delete(savedMealItems).where(eq(savedMealItems.savedMealId, id));
      await tx.insert(savedMealItems).values(
        body.items.map((item, idx) => ({
          savedMealId: id,
          foodId: item.foodId,
          sortOrder: idx,
          grams: item.grams,
          gramsEstimated: item.gramsEstimated ?? false,
          snapshot: snapshotFor(byId.get(item.foodId)!, item.grams),
        })),
      );
    }
    return meal;
  });

  const itemRows = await db
    .select({ item: savedMealItems, food: foods })
    .from(savedMealItems)
    .innerJoin(foods, eq(foods.id, savedMealItems.foodId))
    .where(eq(savedMealItems.savedMealId, updated.id))
    .orderBy(asc(savedMealItems.sortOrder));

  return hydrateSavedMeals([updated], itemRows)[0]!;
}

export async function deleteSavedMeal(
  db: Database,
  userId: string,
  id: string,
): Promise<boolean> {
  const gone = await db
    .delete(savedMeals)
    .where(and(eq(savedMeals.id, id), eq(savedMeals.userId, userId)))
    .returning({ id: savedMeals.id });
  return gone.length > 0;
}

/**
 * Log or plan a favorite meal onto one or many dates (e.g. "Dinner for the
 * next 3 days") with snapshotted nutrients for every component.
 */
export async function applySavedMeal(
  db: Database,
  userId: string,
  id: string,
  body: ApplySavedMealBody,
  today = toDateKey(),
  origin: Origin = 'web',
): Promise<{ logged: number; days: number } | null> {
  const [meal, slot] = await Promise.all([
    db
      .select()
      .from(savedMeals)
      .where(and(eq(savedMeals.id, id), eq(savedMeals.userId, userId)))
      .limit(1)
      .then((r) => r[0]),
    db
      .select()
      .from(mealSlots)
      .where(and(eq(mealSlots.id, body.slotId), eq(mealSlots.userId, userId)))
      .limit(1)
      .then((r) => r[0]),
  ]);
  if (!meal) return null;
  if (!slot) throw Object.assign(new Error('No such meal slot.'), { statusCode: 404 });

  let targetDates: string[] = [];
  if (body.dates) {
    targetDates = [...new Set(body.dates)];
  } else if (body.dateRange) {
    const { from, to } = body.dateRange;
    if (from > to) {
      throw Object.assign(new Error('`from` must not be after `to`.'), { statusCode: 400 });
    }
    if (daysBetween(from, to) > 366) {
      throw Object.assign(new Error('Range is longer than 366 days.'), { statusCode: 400 });
    }
    for (let d = from; d <= to; d = addDays(d, 1)) targetDates.push(d);
  }
  if (targetDates.length === 0) return { logged: 0, days: 0 };

  let itemsToLog: { food: FoodRow; grams: number; gramsEstimated: boolean }[];
  if (body.items) {
    const foodIds = [...new Set(body.items.map((i) => i.foodId))];
    const foodRows = await db.select().from(foods).where(inArray(foods.id, foodIds));
    const byId = new Map(foodRows.map((f) => [f.id, f]));
    if (byId.size !== foodIds.length) {
      throw Object.assign(new Error('One of those foods no longer exists.'), {
        statusCode: 404,
      });
    }
    itemsToLog = body.items.map((i) => ({
      food: byId.get(i.foodId)!,
      grams: i.grams,
      gramsEstimated: i.gramsEstimated ?? false,
    }));
  } else {
    const rows = await db
      .select({ item: savedMealItems, food: foods })
      .from(savedMealItems)
      .innerJoin(foods, eq(foods.id, savedMealItems.foodId))
      .where(eq(savedMealItems.savedMealId, meal.id))
      .orderBy(asc(savedMealItems.sortOrder));
    itemsToLog = rows.map(({ item, food }) => ({
      food,
      grams: item.grams,
      gramsEstimated: item.gramsEstimated,
    }));
  }

  if (itemsToLog.length === 0) return { logged: 0, days: targetDates.length };

  const rowsToInsert: (typeof logEntries.$inferInsert)[] = [];
  for (const date of targetDates) {
    const status: EntryStatus =
      body.status === 'auto' ? (date > today ? 'planned' : 'eaten') : body.status;
    const at = date === today ? new Date() : defaultTimeOnDate(date, slot.defaultTime);
    for (const item of itemsToLog) {
      rowsToInsert.push({
        userId,
        foodId: item.food.id,
        loggedOn: date,
        slotId: slot.id,
        status,
        grams: item.grams,
        gramsEstimated: item.gramsEstimated,
        eatenAt: at,
        ...snapshotFor(item.food, item.grams),
        origin,
      });
    }
  }

  await db.insert(logEntries).values(rowsToInsert);
  return { logged: rowsToInsert.length, days: targetDates.length };
}


