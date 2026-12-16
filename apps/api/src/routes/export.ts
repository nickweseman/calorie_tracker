import {
  addDays,
  dateKey,
  daysBetween,
  kgToLb,
  NUTRIENTS,
  orderTargets,
  round,
  STORED_NUTRIENTS,
  toCsv,
  type NutrientKey,
  type StoredKey,
} from '@eats/shared';
import { and, asc, eq, gte, lte } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { type AppDeps, requireUser } from '../app.ts';
import {
  biometrics,
  dayNotes,
  defaultMealItems,
  defaultMealOverrides,
  defaultMeals,
  foods,
  foodServings,
  goals,
  logEntries,
  mealSlots,
  savedMealItems,
  savedMeals,
  users,
  weights,
} from '../db/schema.ts';
import { daySummariesWithDefaults } from '../lib/planning.ts';
import { pickCanonicalWeights } from '../lib/weights.ts';

/** Every nutrient column of an entry, in canonical order (net carbs last). */
const entryNutrients = Object.fromEntries(
  NUTRIENTS.map((n) => [n.key, logEntries[n.key]]),
) as { [K in NutrientKey]: (typeof logEntries)[K] };

type Per100gKeyOf<K extends StoredKey> = Extract<
  (typeof STORED_NUTRIENTS)[number],
  { key: K }
>['per100g'];

/** Every per-100 g column of a food, in canonical order. */
const foodPer100g = Object.fromEntries(
  STORED_NUTRIENTS.map((n) => [n.per100g, foods[n.per100g]]),
) as { [K in StoredKey as Per100gKeyOf<K>]: (typeof foods)[Per100gKeyOf<K>] };

const csvQuery = z.object({
  dataset: z.enum(['entries', 'daily', 'weights', 'foods']).default('entries'),
  from: dateKey.optional(),
  to: dateKey.optional(),
});

/**
 * Everything this user has put into the app, as JSON (full backup) or CSV
 * (spreadsheet-ready datasets: entries, daily summaries, weights, custom foods).
 *
 * Log entries carry the food's name and brand alongside the id: an export you
 * cannot read without re-importing it into this exact schema is not much of an
 * export. Nothing belonging to another user is included, and nothing that
 * cannot be shown to the owner -- no password hash, no session tokens.
 */
export const exportRoutes: FastifyPluginAsync<AppDeps> = async (app, deps) => {
  const { db } = deps;
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get('/export', async (req, reply) => {
    const user = await requireUser(req);

    const [profile] = await db
      .select({
        email: users.email,
        displayName: users.displayName,
        sex: users.sex,
        birthDate: users.birthDate,
        heightCm: users.heightCm,
        activityLevel: users.activityLevel,
        defaultsAutoEaten: users.defaultsAutoEaten,
        createdAt: users.createdAt,
      })
      .from(users)
      .where(eq(users.id, user.id))
      .limit(1);

    const [
      goalRows,
      weightRows,
      entryRows,
      dayNoteRows,
      customFoods,
      slotRows,
      defaultMealRows,
      overrideRows,
      savedMealRows,
      biometricRows,
    ] = await Promise.all([
      db
        .select({
          effectiveFrom: goals.effectiveFrom,
          targets: goals.targets,
          origin: goals.origin,
        })
        .from(goals)
        .where(eq(goals.userId, user.id))
        .orderBy(asc(goals.effectiveFrom)),

      db
        .select({
          measuredOn: weights.measuredOn,
          weightKg: weights.weightKg,
          origin: weights.origin,
          measuredAt: weights.measuredAt,
          stable: weights.stable,
          impedanceOhm: weights.impedanceOhm,
          bodyFatPct: weights.bodyFatPct,
          bodyComposition: weights.bodyComposition,
        })
        .from(weights)
        .where(eq(weights.userId, user.id))
        .orderBy(asc(weights.measuredOn)),

      db
        .select({
          loggedOn: logEntries.loggedOn,
          slotId: logEntries.slotId,
          slotName: mealSlots.name,
          status: logEntries.status,
          grams: logEntries.grams,
          gramsEstimated: logEntries.gramsEstimated,
          ...entryNutrients,
          note: logEntries.note,
          origin: logEntries.origin,
          loggedAt: logEntries.createdAt,
          eatenAt: logEntries.eatenAt,
          foodId: logEntries.foodId,
          foodName: foods.name,
          foodBrand: foods.brand,
        })
        .from(logEntries)
        .innerJoin(foods, eq(foods.id, logEntries.foodId))
        .innerJoin(mealSlots, eq(mealSlots.id, logEntries.slotId))
        .where(eq(logEntries.userId, user.id))
        .orderBy(asc(logEntries.loggedOn), asc(logEntries.createdAt)),

      db
        .select({
          date: dayNotes.date,
          note: dayNotes.note,
          origin: dayNotes.origin,
          updatedAt: dayNotes.updatedAt,
        })
        .from(dayNotes)
        .where(eq(dayNotes.userId, user.id))
        .orderBy(asc(dayNotes.date)),

      db
        .select({
          id: foods.id,
          name: foods.name,
          brand: foods.brand,
          barcode: foods.barcode,
          ...foodPer100g,
          sugarAlcoholFactor: foods.sugarAlcoholFactor,
          estimated: foods.estimated,
          createdAt: foods.createdAt,
        })
        .from(foods)
        .where(and(eq(foods.createdBy, user.id), eq(foods.oneOff, false)))
        .orderBy(asc(foods.name)),

      db
        .select({
          id: mealSlots.id,
          slug: mealSlots.slug,
          name: mealSlots.name,
          sortOrder: mealSlots.sortOrder,
          defaultTime: mealSlots.defaultTime,
          archivedAt: mealSlots.archivedAt,
        })
        .from(mealSlots)
        .where(eq(mealSlots.userId, user.id))
        .orderBy(asc(mealSlots.sortOrder), asc(mealSlots.createdAt)),

      db
        .select({
          id: defaultMeals.id,
          slotId: defaultMeals.slotId,
          effectiveFrom: defaultMeals.effectiveFrom,
          origin: defaultMeals.origin,
        })
        .from(defaultMeals)
        .where(eq(defaultMeals.userId, user.id))
        .orderBy(asc(defaultMeals.effectiveFrom)),

      db
        .select({
          slotId: defaultMealOverrides.slotId,
          date: defaultMealOverrides.date,
          mode: defaultMealOverrides.mode,
        })
        .from(defaultMealOverrides)
        .where(eq(defaultMealOverrides.userId, user.id))
        .orderBy(asc(defaultMealOverrides.date)),

      db
        .select({
          id: savedMeals.id,
          name: savedMeals.name,
          defaultSlotId: savedMeals.defaultSlotId,
          origin: savedMeals.origin,
        })
        .from(savedMeals)
        .where(eq(savedMeals.userId, user.id))
        .orderBy(asc(savedMeals.name)),

      db
        .select({
          measuredOn: biometrics.measuredOn,
          measuredAt: biometrics.measuredAt,
          waistCm: biometrics.waistCm,
          caliperMethod: biometrics.caliperMethod,
          caliperSuprailiacMm: biometrics.caliperSuprailiacMm,
          caliperChestMm: biometrics.caliperChestMm,
          caliperAbdomenMm: biometrics.caliperAbdomenMm,
          caliperThighMm: biometrics.caliperThighMm,
          caliperBodyFatPct: biometrics.caliperBodyFatPct,
          note: biometrics.note,
          origin: biometrics.origin,
        })
        .from(biometrics)
        .where(eq(biometrics.userId, user.id))
        .orderBy(asc(biometrics.measuredOn)),
    ]);

    const savedItemRows = savedMealRows.length
      ? await db
          .select({
            savedMealId: savedMealItems.savedMealId,
            foodId: savedMealItems.foodId,
            foodName: foods.name,
            grams: savedMealItems.grams,
            gramsEstimated: savedMealItems.gramsEstimated,
          })
          .from(savedMealItems)
          .innerJoin(foods, eq(foods.id, savedMealItems.foodId))
          .orderBy(asc(savedMealItems.sortOrder))
      : [];
    const savedItemsByMeal = new Map<string, typeof savedItemRows>();
    for (const item of savedItemRows) {
      const list = savedItemsByMeal.get(item.savedMealId);
      if (list) list.push(item);
      else savedItemsByMeal.set(item.savedMealId, [item]);
    }

    const defaultItemRows = defaultMealRows.length
      ? await db
          .select({
            defaultMealId: defaultMealItems.defaultMealId,
            foodId: defaultMealItems.foodId,
            foodName: foods.name,
            grams: defaultMealItems.grams,
            gramsEstimated: defaultMealItems.gramsEstimated,
            kcal: defaultMealItems.kcal,
            fatG: defaultMealItems.fatG,
            carbsG: defaultMealItems.carbsG,
            proteinG: defaultMealItems.proteinG,
            netCarbsG: defaultMealItems.netCarbsG,
          })
          .from(defaultMealItems)
          .innerJoin(foods, eq(foods.id, defaultMealItems.foodId))
          .orderBy(asc(defaultMealItems.sortOrder))
      : [];
    const defaultItemsByMeal = new Map<string, typeof defaultItemRows>();
    for (const item of defaultItemRows) {
      const list = defaultItemsByMeal.get(item.defaultMealId);
      if (list) list.push(item);
      else defaultItemsByMeal.set(item.defaultMealId, [item]);
    }

    const servings = customFoods.length
      ? await db
          .select({
            foodId: foodServings.foodId,
            label: foodServings.label,
            grams: foodServings.grams,
          })
          .from(foodServings)
      : [];

    const servingsByFood = new Map<string, { label: string; grams: number }[]>();
    for (const s of servings) {
      const list = servingsByFood.get(s.foodId);
      if (list) list.push({ label: s.label, grams: s.grams });
      else servingsByFood.set(s.foodId, [{ label: s.label, grams: s.grams }]);
    }

    const stamp = new Date().toISOString().slice(0, 10);
    reply.header(
      'content-disposition',
      `attachment; filename="body-tracker-export-${stamp}.json"`,
    );

    return {
      // Bumped if the shape ever changes, so an old file stays readable.
      formatVersion: 5,
      exportedAt: new Date().toISOString(),
      profile,
      goals: goalRows.map((g) => ({ ...g, targets: orderTargets(g.targets) })),
      mealSlots: slotRows,
      defaultMeals: defaultMealRows.map((dm) => ({
        ...dm,
        items: (defaultItemsByMeal.get(dm.id) ?? []).map(({ defaultMealId: _, ...rest }) => rest),
      })),
      defaultMealOverrides: overrideRows,
      savedMeals: savedMealRows.map((sm) => ({
        ...sm,
        items: (savedItemsByMeal.get(sm.id) ?? []).map(({ savedMealId: _, ...rest }) => rest),
      })),
      weights: weightRows,
      biometrics: biometricRows,
      customFoods: customFoods.map((f) => ({
        ...f,
        servings: servingsByFood.get(f.id) ?? [],
      })),
      dayNotes: dayNoteRows,
      logEntries: entryRows,
    };
  });

  /** Spreadsheet-friendly CSV export for entries, daily summaries, weights, or custom foods. */
  r.get(
    '/export/csv',
    { schema: { querystring: csvQuery } },
    async (req, reply) => {
      const user = await requireUser(req);
      const { dataset, from, to } = req.query;
      if (from && to && from > to) {
        return reply.status(400).send({ error: '`from` must not be after `to`.' });
      }

      const stamp = new Date().toISOString().slice(0, 10);
      let csv = '';

      if (dataset === 'entries') {
        const filters = [eq(logEntries.userId, user.id)];
        if (from) filters.push(gte(logEntries.loggedOn, from));
        if (to) filters.push(lte(logEntries.loggedOn, to));

        const rows = await db
          .select({
            loggedOn: logEntries.loggedOn,
            slotName: mealSlots.name,
            status: logEntries.status,
            foodName: foods.name,
            foodBrand: foods.brand,
            grams: logEntries.grams,
            gramsEstimated: logEntries.gramsEstimated,
            ...entryNutrients,
            note: logEntries.note,
            origin: logEntries.origin,
            eatenAt: logEntries.eatenAt,
          })
          .from(logEntries)
          .innerJoin(foods, eq(foods.id, logEntries.foodId))
          .innerJoin(mealSlots, eq(mealSlots.id, logEntries.slotId))
          .where(and(...filters))
          .orderBy(asc(logEntries.loggedOn), asc(logEntries.eatenAt));

        const headers = [
          'date',
          'meal_slot',
          'status',
          'food_name',
          'brand',
          'grams',
          'grams_estimated',
          ...NUTRIENTS.map((n) => n.key),
          'note',
          'origin',
          'eaten_at',
        ];
        csv = toCsv(
          headers,
          rows.map((row) => [
            row.loggedOn,
            row.slotName,
            row.status,
            row.foodName,
            row.foodBrand,
            row.grams,
            row.gramsEstimated,
            ...NUTRIENTS.map((n) => row[n.key]),
            row.note,
            row.origin,
            row.eatenAt.toISOString(),
          ]),
        );
      } else if (dataset === 'daily') {
        // Resolve date bounds: explicit from/to, or span of logged entries (capped at 366 days).
        let rangeFrom = from;
        let rangeTo = to;
        if (!rangeFrom || !rangeTo) {
          const bounds = await db
            .select({ loggedOn: logEntries.loggedOn })
            .from(logEntries)
            .where(eq(logEntries.userId, user.id))
            .orderBy(asc(logEntries.loggedOn));
          if (bounds.length > 0) {
            rangeFrom = rangeFrom ?? bounds[0]!.loggedOn;
            rangeTo = rangeTo ?? bounds[bounds.length - 1]!.loggedOn;
          } else {
            rangeFrom = rangeFrom ?? stamp;
            rangeTo = rangeTo ?? stamp;
          }
        }
        if (rangeFrom > rangeTo) rangeFrom = rangeTo;
        if (!from && daysBetween(rangeFrom, rangeTo) > 366) {
          rangeFrom = addDays(rangeTo, -365);
        }
        if (daysBetween(rangeFrom, rangeTo) > 366) {
          return reply
            .status(400)
            .send({ error: 'Daily CSV export is limited to 366 days at a time.' });
        }

        const [summaries, weightRows, noteRows] = await Promise.all([
          daySummariesWithDefaults(db, user.id, rangeFrom, rangeTo),
          db
            .select()
            .from(weights)
            .where(
              and(
                eq(weights.userId, user.id),
                gte(weights.measuredOn, rangeFrom),
                lte(weights.measuredOn, rangeTo),
              ),
            ),
          db
            .select({ date: dayNotes.date, note: dayNotes.note })
            .from(dayNotes)
            .where(
              and(
                eq(dayNotes.userId, user.id),
                gte(dayNotes.date, rangeFrom),
                lte(dayNotes.date, rangeTo),
              ),
            ),
        ]);

        const canonicalWeights = pickCanonicalWeights(weightRows);
        const weightByDate = new Map(canonicalWeights.map((w) => [w.measuredOn, w.weightKg]));
        const noteByDate = new Map(noteRows.map((n) => [n.date, n.note]));

        const headers = [
          'date',
          ...NUTRIENTS.map((n) => n.key),
          'weight_lb',
          'day_note',
        ];
        csv = toCsv(
          headers,
          summaries
            .filter(
              (s) =>
                s.kcal !== null ||
                weightByDate.has(s.date) ||
                noteByDate.has(s.date),
            )
            .map((s) => {
              const kg = weightByDate.get(s.date);
              return [
                s.date,
                ...NUTRIENTS.map((n) => s[n.key]),
                kg !== undefined ? round(kgToLb(kg), 1) : null,
                noteByDate.get(s.date) ?? null,
              ];
            }),
        );
      } else if (dataset === 'weights') {
        const filters = [eq(weights.userId, user.id)];
        if (from) filters.push(gte(weights.measuredOn, from));
        if (to) filters.push(lte(weights.measuredOn, to));

        const rows = await db
          .select({
            measuredOn: weights.measuredOn,
            weightKg: weights.weightKg,
            impedanceOhm: weights.impedanceOhm,
            bodyFatPct: weights.bodyFatPct,
            origin: weights.origin,
            measuredAt: weights.measuredAt,
          })
          .from(weights)
          .where(and(...filters))
          .orderBy(asc(weights.measuredOn));

        csv = toCsv(
          [
            'date',
            'weight_lb',
            'weight_kg',
            'impedance_ohm',
            'body_fat_pct',
            'origin',
            'measured_at',
          ],
          rows.map((w) => [
            w.measuredOn,
            round(kgToLb(w.weightKg), 1),
            round(w.weightKg, 2),
            w.impedanceOhm,
            w.bodyFatPct,
            w.origin,
            w.measuredAt.toISOString(),
          ]),
        );
      } else {
        const rows = await db
          .select({
            name: foods.name,
            brand: foods.brand,
            barcode: foods.barcode,
            ...foodPer100g,
            sugarAlcoholFactor: foods.sugarAlcoholFactor,
            estimated: foods.estimated,
          })
          .from(foods)
          .where(and(eq(foods.createdBy, user.id), eq(foods.oneOff, false)))
          .orderBy(asc(foods.name));

        csv = toCsv(
          [
            'name',
            'brand',
            'barcode',
            ...STORED_NUTRIENTS.map((n) => n.per100g),
            'sugar_alcohol_factor',
            'estimated',
          ],
          rows.map((f) => [
            f.name,
            f.brand,
            f.barcode,
            ...STORED_NUTRIENTS.map((n) => f[n.per100g]),
            f.sugarAlcoholFactor,
            f.estimated,
          ]),
        );
      }

      reply
        .header('content-type', 'text/csv; charset=utf-8')
        .header(
          'content-disposition',
          `attachment; filename="body-tracker-${dataset}-${stamp}.csv"`,
        );
      return csv;
    },
  );
};
