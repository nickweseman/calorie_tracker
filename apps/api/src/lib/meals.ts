import {
  DETAIL_NUTRIENTS,
  netCarbs,
  STORED_NUTRIENTS,
  stripEstimateMarker,
  sumNutrients,
  toDateKey,
  type LogEntryResponse,
  type LogMealBody,
  type LogMealItem,
  type LogMealResponse,
  type NutrientsWithNet,
  type Origin,
  type Per100gInput,
} from '@eats/shared';
import { eq, inArray } from 'drizzle-orm';
import type { Database } from '../db/client.ts';
import { foods, logEntries } from '../db/schema.ts';
import { insertCustomFood } from './foods.ts';
import { normalizeNote, snapshotFor, toEntryResponse } from './log.ts';
import { listMealSlots, resolveDay, resolveSlot } from './planning.ts';
import { ExternalUnavailableError } from './external.ts';
import { resolveRef, SOURCE_REF, type SourceClients } from './sources.ts';

type ExplicitItem = Extract<LogMealItem, { name: string }>;
type DbItem = Extract<LogMealItem, { foodId: string }>;

const isDbItem = (item: LogMealItem): item is DbItem => 'foodId' in item;

/**
 * Sanity check for explicit-macro items: macros cannot physically outweigh the
 * stated grams of food, and energy cannot exceed pure fat (~9 kcal/g).
 */
export function refuseExplicitItem(item: ExplicitItem): string | null {
  if (
    item.fatG + item.carbsG + item.proteinG > item.grams * 1.05 ||
    item.kcal > item.grams * 9.05
  ) {
    return (
      `"${item.name}": ${item.grams} g of food cannot hold ${item.kcal} kcal / ` +
      `${item.fatG}g fat, ${item.carbsG}g carbs, ${item.proteinG}g protein. ` +
      'grams is the weight of the whole item, and macros are for that whole item (not per 100 g). Nothing was logged.'
    );
  }
  return null;
}

/**
 * Exact nutrient snapshot for an explicit-macro item: stores the agreed
 * calories, fat, carbs, protein and optional details verbatim with zero
 * recalculation or floating-point round-trip drift, and computes net carbs
 * deterministically.
 */
export function exactSnapshotForExplicit(item: ExplicitItem): NutrientsWithNet {
  const details = Object.fromEntries(
    DETAIL_NUTRIENTS.map((d) => [d.key, item[d.key] ?? null]),
  );
  return {
    kcal: item.kcal,
    fatG: item.fatG,
    carbsG: item.carbsG,
    proteinG: item.proteinG,
    ...details,
    netCarbsG: netCarbs(
      {
        carbsG: item.carbsG,
        fiberG: item.fiberG,
        alluloseG: item.alluloseG,
        sugarAlcoholsG: item.sugarAlcoholsG,
      },
      item.sugarAlcoholFactor ?? 0,
    ),
  } as NutrientsWithNet;
}

export class MealLogError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

/**
 * Log a whole multi-item meal in one atomic transaction.
 *
 * Supports mixing database foods (`foodId` + `grams`, including external refs
 * such as `fatsecret:123` or `usda:456`) and explicit agreed macros (`name` +
 * `grams` + macros, logged verbatim without recalculation or substitution).
 * Returns every saved entry, the meal's totals, and the day's updated totals.
 */
export async function logMeal(
  db: Database,
  userId: string,
  body: LogMealBody,
  origin: Origin,
  clients?: SourceClients,
): Promise<LogMealResponse> {
  const loggedOn = body.date ?? toDateKey();
  const today = toDateKey();
  const resolvedStatus = body.status ?? (loggedOn > today ? 'planned' : 'eaten');

  const slot = await resolveSlot(db, userId, {
    slotId: body.slotId,
    meal: body.meal,
  });
  if (!slot) {
    const slots = await listMealSlots(db, userId);
    throw new MealLogError(
      `No meal slot matching "${body.meal ?? body.slotId}". Active slots: ${slots.map((s) => s.name).join(', ')}.`,
      404,
    );
  }

  // Validate explicit items up front before any DB writes or external fetches.
  for (const item of body.items) {
    if (!isDbItem(item)) {
      const problem = refuseExplicitItem(item);
      if (problem) throw new MealLogError(problem, 400);
    }
  }

  // Resolve any external database refs (e.g. "fatsecret:123", "usda:456")
  // before opening the transaction so network I/O stays outside the tx.
  const resolvedIds = new Map<number, string>();
  for (let i = 0; i < body.items.length; i++) {
    const item = body.items[i]!;
    if (!isDbItem(item)) continue;
    if (SOURCE_REF.test(item.foodId)) {
      if (!clients) {
        throw new MealLogError('External food databases are not available here.', 503);
      }
      try {
        const opened = await resolveRef(db, clients, item.foodId, origin);
        if (!opened) {
          throw new MealLogError(
            `No usable food with id ${item.foodId}. Try search_foods.`,
            404,
          );
        }
        resolvedIds.set(i, opened.id);
      } catch (err) {
        if (err instanceof ExternalUnavailableError) {
          throw new MealLogError(err.message, 503);
        }
        throw err;
      }
    } else {
      if (
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          item.foodId,
        )
      ) {
        throw new MealLogError(
          `Invalid foodId "${item.foodId}". Pass a uuid or source ref like "usda:123".`,
          400,
        );
      }
      resolvedIds.set(i, item.foodId);
    }
  }

  const uniqueFoodIds = [...new Set(resolvedIds.values())];
  const existingFoods = uniqueFoodIds.length
    ? await db.select().from(foods).where(inArray(foods.id, uniqueFoodIds))
    : [];
  const foodById = new Map(existingFoods.map((f) => [f.id, f]));
  for (const id of uniqueFoodIds) {
    if (!foodById.has(id)) {
      throw new MealLogError(`No food with id ${id}. Try search_foods.`, 404);
    }
  }

  const eatenAt = body.eatenAt ? new Date(body.eatenAt) : undefined;

  const savedEntries = await db.transaction(async (tx) => {
    const out: LogEntryResponse[] = [];
    for (let i = 0; i < body.items.length; i++) {
      const item = body.items[i]!;
      if (isDbItem(item)) {
        const food = foodById.get(resolvedIds.get(i)!)!;
        const snapshot = snapshotFor(food, item.grams);
        const [row] = await tx
          .insert(logEntries)
          .values({
            userId,
            foodId: food.id,
            loggedOn,
            slotId: slot.id,
            status: resolvedStatus,
            grams: item.grams,
            gramsEstimated: item.gramsEstimated ?? false,
            ...(eatenAt ? { eatenAt } : {}),
            ...snapshot,
            note: normalizeNote(item.note),
            origin,
          })
          .returning();
        if (!row) throw new Error('meal log entry insert returned no row');
        out.push(toEntryResponse(row, food, slot));
      } else {
        const stripped = stripEstimateMarker(item.name);
        const plain = stripped.name || item.name;
        const per100 = 100 / item.grams;
        const per100Values = Object.fromEntries(
          STORED_NUTRIENTS.map((n) => {
            const whole = item[n.key];
            return [n.per100g, whole === undefined ? null : whole * per100];
          }),
        ) as Per100gInput;

        const dish = await insertCustomFood(
          tx,
          userId,
          {
            name: plain,
            ...per100Values,
            sugarAlcoholFactor: item.sugarAlcoholFactor,
            estimated: item.estimated ?? stripped.estimated,
            oneOff: true,
          },
          origin,
        );
        // Exact agreed macros stored verbatim (no recalculation/rounding drift).
        const snapshot = exactSnapshotForExplicit(item);
        const [row] = await tx
          .insert(logEntries)
          .values({
            userId,
            foodId: dish.id,
            loggedOn,
            slotId: slot.id,
            status: resolvedStatus,
            grams: item.grams,
            gramsEstimated: item.gramsEstimated ?? false,
            ...(eatenAt ? { eatenAt } : {}),
            ...snapshot,
            note: normalizeNote(item.note),
            origin,
          })
          .returning();
        if (!row) throw new Error('meal explicit entry insert returned no row');
        out.push(toEntryResponse(row, dish, slot));
      }
    }
    return out;
  });

  const day = await resolveDay(db, userId, loggedOn);
  const mealTotals = sumNutrients(savedEntries);

  return {
    loggedOn,
    slotId: slot.id,
    slotName: slot.name,
    meal: slot.slug ?? slot.name,
    entries: savedEntries,
    mealTotals,
    day,
  };
}
