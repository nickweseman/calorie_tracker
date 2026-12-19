import {
  addDays,
  confirmSlotBody,
  copyLogBody,
  createLogBatchBody,
  createLogBody,
  dateKey,
  dayNoteResponse,
  daysBetween,
  dayResponse,
  daySummaryResponse,
  defaultOverrideBody,
  enqueueVoicePendingBody,
  errorResponse,
  logEntryResponse,
  logMealBody,
  logMealResponse,
  materializeDefaultItemBody,
  quickAddBody,
  rangeQuery,
  repeatYesterdayBody,
  repeatYesterdayResponse,
  setDayNoteBody,
  toDateKey,
  updateLogBody,
  voiceParseBody,
  voiceParseResponse,
  voicePendingQueueResponse,
  voiceTranscribeBody,
  voiceTranscribeResponse,
  voiceUndoBody,
} from '@eats/shared';
import { and, asc, between, eq, inArray, lte } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { type AppDeps, requireUser } from '../app.ts';
import {
  defaultMealItems,
  defaultMealOverrides,
  defaultMeals,
  foods,
  logEntries,
  mealSlots,
} from '../db/schema.ts';
import { isStale, upsertOffFood } from '../lib/foods.ts';
import { withIdempotency } from '../lib/idempotency.ts';
import { openExternal } from '../lib/sources.ts';
import {
  parseAndMatchVoiceTranscript,
  VoiceEmptyError,
  VoiceParseError,
  VoiceUnavailableError,
} from '../lib/voice.ts';
import {
  approveAllPendingVoiceItems,
  approvePendingVoiceItem,
  dismissPendingVoiceItem,
  enqueuePendingVoiceItems,
  listPendingVoiceApprovals,
} from '../lib/voicePending.ts';
import {
  deleteEntry,
  MAX_SUMMARY_DAYS,
  normalizeNote,
  setDayNote,
  snapshotFor,
  toEntryResponse,
} from '../lib/log.ts';
import { logMeal, MealLogError } from '../lib/meals.ts';
import {
  confirmSlotEntries,
  copyLogEntries,
  daySummariesWithDefaults,
  materializeDefaultItem,
  resolveDay,
  resolveSlot,
  setDefaultOverride,
  slotActiveOnDate,
} from '../lib/planning.ts';

const idParam = z.object({ id: z.uuid() });

export const logRoutes: FastifyPluginAsync<AppDeps> = async (app, deps) => {
  const { db, off, usda, fatsecret, voiceClient } = deps;
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    '/',
    {
      schema: {
        querystring: z.object({ date: dateKey }),
        response: { 200: dayResponse },
      },
    },
    async (req) => {
      const user = await requireUser(req);
      return resolveDay(db, user.id, req.query.date);
    },
  );

  r.get(
    '/summary',
    {
      schema: {
        querystring: rangeQuery,
        response: {
          200: z.array(daySummaryResponse),
          400: errorResponse,
        },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      const { from, to } = req.query;
      if (from > to) {
        return reply.status(400).send({ error: '`from` must not be after `to`.' });
      }
      if (daysBetween(from, to) > MAX_SUMMARY_DAYS) {
        return reply
          .status(400)
          .send({ error: `Range is longer than ${MAX_SUMMARY_DAYS} days.` });
      }
      return daySummariesWithDefaults(db, user.id, from, to);
    },
  );

  r.post(
    '/',
    {
      schema: {
        body: createLogBody,
        response: { 200: logEntryResponse, 404: errorResponse },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      return withIdempotency(db, user.id, req, reply, async () => {
        const {
          foodId,
          grams,
          slotId,
          meal,
          loggedOn,
          status,
          gramsEstimated = false,
          eatenAt,
          note,
        } = req.body;

        const [food, slot] = await Promise.all([
          db
            .select()
            .from(foods)
            .where(eq(foods.id, foodId))
            .limit(1)
            .then((rows) => rows[0]),
          resolveSlot(db, user.id, { slotId, meal }),
        ]);
        if (!food) return { status: 404, body: { error: 'No such food.' } as never };
        if (!slot) return { status: 404, body: { error: 'No such meal slot.' } as never };

        const today = toDateKey();
        const resolvedStatus = status ?? (loggedOn > today ? 'planned' : 'eaten');

        const [row] = await db
          .insert(logEntries)
          .values({
            userId: user.id,
            foodId: food.id,
            loggedOn,
            slotId: slot.id,
            status: resolvedStatus,
            grams,
            gramsEstimated,
            ...(eatenAt ? { eatenAt: new Date(eatenAt) } : {}),
            ...snapshotFor(food, grams),
            note: normalizeNote(note),
            origin: 'web',
          })
          .returning();
        if (!row) throw new Error('log insert returned no row');

        // Async stale-food refresh (Phase 14 WS8): never blocks logging; if a
        // cached external food (FatSecret, USDA, or OFF) is >30 days old, refresh
        // in the background and surface staleRefresh=true on the response.
        let staleRefresh = false;
        if (
          process.env.NODE_ENV !== 'test' &&
          isStale(food.offFetchedAt) &&
          ((food.source === 'fatsecret' || food.source === 'usda') && food.sourceId ||
            (food.source === 'off' && food.barcode))
        ) {
          staleRefresh = true;
          const oldKcal = food.kcal100g;
          const oldPro = food.protein100g;
          const refreshPromise =
            food.source === 'off' && food.barcode
              ? deps.off.product(food.barcode).then((p) =>
                  p.status === 'ok' ? upsertOffFood(db, p, 'web') : null,
                )
              : food.sourceId && (food.source === 'fatsecret' || food.source === 'usda')
                ? openExternal(
                    db,
                    { off: deps.off, usda: deps.usda, fatsecret: deps.fatsecret },
                    food.source,
                    food.sourceId,
                    'web',
                  )
                : Promise.resolve(null);
          void refreshPromise
            .then((refreshed) => {
              if (!refreshed) return;
              const kcalShift =
                oldKcal > 0 ? Math.abs(refreshed.kcal100g - oldKcal) / oldKcal : 0;
              const proShift =
                oldPro > 0 ? Math.abs(refreshed.protein100g - oldPro) / oldPro : 0;
              if (kcalShift > 0.1 || proShift > 0.1) {
                req.log.info(
                  {
                    foodId: food.id,
                    name: food.name,
                    source: food.source,
                    oldKcal,
                    newKcal: refreshed.kcal100g,
                    oldPro,
                    newPro: refreshed.protein100g,
                  },
                  'stale external food macros shifted >10% on background refresh',
                );
              }
            })
            .catch(() => {});
        }

        return {
          body: {
            ...toEntryResponse(row, food, slot),
            ...(staleRefresh ? { staleRefresh: true } : {}),
          },
        };
      });
    },
  );

  /**
   * A weighed run -- bread, butter, cheese -- added in one go. All or nothing:
   * half a sandwich on the log is worse than none, because it looks finished.
   */
  r.post(
    '/batch',
    {
      schema: {
        body: createLogBatchBody,
        response: { 200: z.array(logEntryResponse), 404: errorResponse },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      return withIdempotency(db, user.id, req, reply, async () => {
        const { entries } = req.body;

        const ids = [...new Set(entries.map((e) => e.foodId))];
        const found = await db.select().from(foods).where(inArray(foods.id, ids));
        const byId = new Map(found.map((f) => [f.id, f]));
        if (byId.size !== ids.length) {
          return {
            status: 404,
            body: { error: 'One of those foods no longer exists.' } as never,
          };
        }

        const resolvedSlots = await Promise.all(
          entries.map((e) => resolveSlot(db, user.id, { slotId: e.slotId, meal: e.meal })),
        );
        if (resolvedSlots.some((s) => s === null)) {
          return {
            status: 404,
            body: { error: 'One of those meal slots no longer exists.' } as never,
          };
        }
        const slotById = new Map(resolvedSlots.map((s) => [s!.id, s!]));
        const today = toDateKey();

        const rows = await db
          .insert(logEntries)
          .values(
            entries.map((e, i) => {
              const food = byId.get(e.foodId)!;
              const slot = resolvedSlots[i]!;
              const resolvedStatus = e.status ?? (e.loggedOn > today ? 'planned' : 'eaten');
              return {
                userId: user.id,
                foodId: food.id,
                loggedOn: e.loggedOn,
                slotId: slot.id,
                status: resolvedStatus,
                grams: e.grams,
                gramsEstimated: e.gramsEstimated ?? false,
                ...(e.eatenAt ? { eatenAt: new Date(e.eatenAt) } : {}),
                ...snapshotFor(food, e.grams),
                note: normalizeNote(e.note),
                origin: 'web' as const,
              };
            }),
          )
          .returning();

        return {
          body: rows.map((row) =>
            toEntryResponse(row, byId.get(row.foodId)!, slotById.get(row.slotId)!),
          ),
        };
      });
    },
  );

  /**
   * Log a multi-item meal atomically (mixing database foods and explicit
   * labeled estimates), used by the whole-meal photo review screen.
   */
  r.post(
    '/meal',
    {
      schema: {
        body: logMealBody,
        response: {
          200: logMealResponse,
          400: errorResponse,
          404: errorResponse,
          503: errorResponse,
        },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      return withIdempotency(db, user.id, req, reply, async () => {
        try {
          const body = await logMeal(db, user.id, req.body, 'web', {
            off,
            usda,
            fatsecret,
          });
          return { body };
        } catch (err) {
          if (err instanceof MealLogError) {
            const status = err.statusCode === 404 ? 404 : err.statusCode === 503 ? 503 : 400;
            return { status, body: { error: err.message } as never };
          }
          throw err;
        }
      });
    },
  );

  /**
   * Quick-add: log calories and macros directly with an optional label, not
   * tied to any reusable food. Stored as a one-off labeled estimate entry,
   * excluded from food search and recents.
   */
  r.post(
    '/quick-add',
    {
      schema: {
        body: quickAddBody,
        response: {
          200: logEntryResponse,
          400: errorResponse,
          404: errorResponse,
        },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      return withIdempotency(db, user.id, req, reply, async () => {
        const b = req.body;
        const slot = await resolveSlot(db, user.id, {
          slotId: b.slotId,
          meal: b.meal,
        });
        if (!slot) return { status: 404, body: { error: 'No such meal slot.' } as never };
        try {
          const res = await logMeal(
            db,
            user.id,
            {
              slotId: slot.id,
              date: b.loggedOn,
              ...(b.status ? { status: b.status } : {}),
              ...(b.eatenAt ? { eatenAt: b.eatenAt } : {}),
              items: [
                {
                  name: b.label?.trim() || 'Quick add',
                  grams: 100,
                  gramsEstimated: true,
                  estimated: true,
                  kcal: b.kcal,
                  fatG: b.fatG,
                  carbsG: b.carbsG,
                  proteinG: b.proteinG,
                  ...(b.fiberG !== undefined && b.fiberG !== null ? { fiberG: b.fiberG } : {}),
                  ...(b.alluloseG !== undefined && b.alluloseG !== null
                    ? { alluloseG: b.alluloseG }
                    : {}),
                  ...(b.note !== undefined ? { note: b.note } : {}),
                },
              ],
            },
            'web',
            { off, usda, fatsecret },
          );
          const entry = res.entries[0];
          if (!entry) return { status: 400, body: { error: 'Quick add failed.' } as never };
          return { body: entry };
        } catch (err) {
          if (err instanceof MealLogError) {
            return {
              status: err.statusCode === 404 ? 404 : 400,
              body: { error: err.message } as never,
            };
          }
          throw err;
        }
      });
    },
  );

  /** Mark every planned entry in a meal slot on a date as eaten in one tap. */
  r.post(
    '/confirm-slot',
    {
      schema: {
        body: confirmSlotBody,
        response: { 200: z.object({ ok: z.boolean() }), 404: errorResponse },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      return withIdempotency(db, user.id, req, reply, async () => {
        const ok = await confirmSlotEntries(db, user.id, req.body.slotId, req.body.date);
        if (!ok) return { status: 404, body: { error: 'No such meal slot.' } as never };
        return { body: { ok: true } };
      });
    },
  );

  /** Copy one meal slot or an entire day to any dates or date range (no 5-day limit). */
  r.post(
    '/copy',
    {
      schema: {
        body: copyLogBody,
        response: {
          200: z.object({ copied: z.number(), days: z.number() }),
          400: errorResponse,
          404: errorResponse,
        },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      return withIdempotency(db, user.id, req, reply, async () => ({
        body: await copyLogEntries(db, user.id, req.body),
      }));
    },
  );

  /** Copy yesterday's same meal slot in one tap, returning created entryIds for undo (Phase 14 WS2). */
  r.post(
    '/repeat-yesterday',
    {
      schema: {
        body: repeatYesterdayBody,
        response: {
          200: repeatYesterdayResponse,
          404: errorResponse,
        },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      return withIdempotency(db, user.id, req, reply, async () => {
        const { date, slotId, replaceDefault } = req.body;
        const fromDate = addDays(date, -1);
        const [slot] = await db
          .select()
          .from(mealSlots)
          .where(and(eq(mealSlots.id, slotId), eq(mealSlots.userId, user.id)))
          .limit(1);
        if (!slot) return { status: 404, body: { error: 'No such meal slot.' } as never };

        const prevDay = await resolveDay(db, user.id, fromDate);
        const prevSlot = prevDay.slots.find((s) => s.id === slotId);
        // Copy real logged items; skip virtual defaults when target day already has the
        // same default active (unless replaceDefault is explicitly requested).
        const curDay = await resolveDay(db, user.id, date);
        const curSlot = curDay.slots.find((s) => s.id === slotId);
        const skipVirtualDefaults = curSlot?.defaultState === 'active' && !replaceDefault;
        const sourceEntries = (prevSlot?.entries ?? []).filter(
          (e) => !(skipVirtualDefaults && e.fromDefault),
        );
        if (sourceEntries.length === 0) {
          return { body: { copied: 0, entryIds: [], fromDate, replacedDefault: false } };
        }

        const foodIds = [...new Set(sourceEntries.map((e) => e.food.id))];
        const foodRows = await db.select().from(foods).where(inArray(foods.id, foodIds));
        const foodById = new Map(foodRows.map((f) => [f.id, f]));
        const validEntries = sourceEntries.filter((e) => foodById.has(e.food.id));
        if (validEntries.length === 0) {
          return { body: { copied: 0, entryIds: [], fromDate, replacedDefault: false } };
        }

        const shouldSkipDefault = Boolean(replaceDefault && curSlot?.defaultState === 'active');
        const today = toDateKey();
        const status = date > today ? ('planned' as const) : ('eaten' as const);
        const eatenAt = new Date();

        const insertedIds: string[] = [];
        await db.transaction(async (tx) => {
          if (shouldSkipDefault) {
            await tx
              .insert(defaultMealOverrides)
              .values({ userId: user.id, slotId, date, mode: 'skip' })
              .onConflictDoUpdate({
                target: [
                  defaultMealOverrides.userId,
                  defaultMealOverrides.slotId,
                  defaultMealOverrides.date,
                ],
                set: { mode: 'skip' },
              });
          }
          for (const src of validEntries) {
            const food = foodById.get(src.food.id)!;
            const [row] = await tx
              .insert(logEntries)
              .values({
                userId: user.id,
                foodId: food.id,
                slotId: slot.id,
                status,
                loggedOn: date,
                eatenAt,
                grams: src.grams,
                gramsEstimated: src.gramsEstimated,
                note: src.note ?? null,
                origin: 'web',
                ...snapshotFor(food, src.grams),
              })
              .returning({ id: logEntries.id });
            if (row) insertedIds.push(row.id);
          }
        });

        return {
          body: {
            copied: insertedIds.length,
            entryIds: insertedIds,
            fromDate,
            replacedDefault: shouldSkipDefault,
          },
        };
      });
    },
  );

  /**
   * Exact per-slot occupancy check for Copy / Apply Favorite confirmation prompts.
   * Checks real entries and active (non-skipped) virtual defaults in the target slot(s).
   */
  r.get(
    '/occupied',
    {
      schema: {
        querystring: rangeQuery.extend({
          slotId: z.uuid().optional(),
          slotIds: z.string().optional(),
        }),
        response: {
          200: z.object({ occupiedDates: z.array(dateKey) }),
          400: errorResponse,
        },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      const { from, to } = req.query;
      if (from > to || daysBetween(from, to) > 366) {
        return reply.status(400).send({ error: 'Invalid date range (max 366 days).' });
      }
      const filterSlotIds = req.query.slotId
        ? [req.query.slotId]
        : req.query.slotIds
          ? req.query.slotIds
              .split(',')
              .map((s) => s.trim())
              .filter((s) => /^[0-9a-f-]{36}$/i.test(s))
          : null;

      const entryConds = [
        eq(logEntries.userId, user.id),
        between(logEntries.loggedOn, from, to),
      ];
      if (filterSlotIds && filterSlotIds.length > 0) {
        entryConds.push(inArray(logEntries.slotId, filterSlotIds));
      }

      const [realDates, allDefaults, overrides, userSlots] = await Promise.all([
        db
          .selectDistinct({ date: logEntries.loggedOn })
          .from(logEntries)
          .where(and(...entryConds)),
        db
          .select({
            id: defaultMeals.id,
            slotId: defaultMeals.slotId,
            effectiveFrom: defaultMeals.effectiveFrom,
          })
          .from(defaultMeals)
          .where(and(eq(defaultMeals.userId, user.id), lte(defaultMeals.effectiveFrom, to)))
          .orderBy(asc(defaultMeals.effectiveFrom)),
        db
          .select({
            slotId: defaultMealOverrides.slotId,
            date: defaultMealOverrides.date,
            mode: defaultMealOverrides.mode,
          })
          .from(defaultMealOverrides)
          .where(
            and(
              eq(defaultMealOverrides.userId, user.id),
              between(defaultMealOverrides.date, from, to),
            ),
          ),
        db.select().from(mealSlots).where(eq(mealSlots.userId, user.id)),
      ]);

      const occupied = new Set<string>(realDates.map((r) => r.date));
      const slotById = new Map(userSlots.map((s) => [s.id, s]));

      const filteredDefaults = filterSlotIds
        ? allDefaults.filter((d) => filterSlotIds.includes(d.slotId))
        : allDefaults;
      if (filteredDefaults.length > 0) {
        const defaultIds = filteredDefaults.map((d) => d.id);
        const nonEmptyDefaultIds = new Set(
          (
            await db
              .selectDistinct({ defaultMealId: defaultMealItems.defaultMealId })
              .from(defaultMealItems)
              .where(inArray(defaultMealItems.defaultMealId, defaultIds))
          ).map((r) => r.defaultMealId),
        );
        const bySlot = new Map<string, { id: string; effectiveFrom: string }[]>();
        for (const d of filteredDefaults) {
          const list = bySlot.get(d.slotId) ?? [];
          list.push(d);
          bySlot.set(d.slotId, list);
        }
        const overrideMap = new Map<string, string>();
        for (const o of overrides) overrideMap.set(`${o.slotId}:${o.date}`, o.mode);

        const span = daysBetween(from, to);
        for (let i = 0; i < span; i++) {
          const d = addDays(from, i);
          if (occupied.has(d)) continue;
          for (const [sid, versions] of bySlot) {
            const slotRow = slotById.get(sid);
            if (!slotRow || !slotActiveOnDate(slotRow, d)) continue;
            let active: { id: string; effectiveFrom: string } | null = null;
            for (const v of versions) {
              if (v.effectiveFrom <= d) active = v;
              else break;
            }
            if (!active || !nonEmptyDefaultIds.has(active.id)) continue;
            if (overrideMap.get(`${sid}:${d}`) === 'skip') continue;
            occupied.add(d);
            break;
          }
        }
      }

      return { occupiedDates: [...occupied].sort() };
    },
  );

  /** Skip or restore a slot's default meal on a single day. */
  r.post(
    '/defaults/override',
    {
      schema: {
        body: defaultOverrideBody,
        response: { 200: z.object({ ok: z.boolean() }), 404: errorResponse },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      const ok = await setDefaultOverride(
        db,
        user.id,
        req.body.slotId,
        req.body.date,
        req.body.mode,
      );
      if (!ok) return reply.status(404).send({ error: 'No such meal slot.' });
      return { ok: true };
    },
  );

  /** Materialize a virtual default item on a single date to edit, confirm, or remove it. */
  r.post(
    '/defaults/materialize',
    {
      schema: {
        body: materializeDefaultItemBody,
        response: {
          200: z.object({ ok: z.boolean(), entryId: z.string().nullable() }),
          400: errorResponse,
          404: errorResponse,
        },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      return withIdempotency(db, user.id, req, reply, async () => {
        const res = await materializeDefaultItem(db, user.id, req.body);
        if (!res.ok) return { status: res.status, body: { error: res.error } as never };
        return { body: { ok: true, entryId: res.entryId } };
      });
    },
  );

  /** Save or clear a free-text note attached to a calendar day. */
  r.put(
    '/day-note',
    {
      schema: {
        body: setDayNoteBody,
        response: { 200: dayNoteResponse },
      },
    },
    async (req) => {
      const user = await requireUser(req);
      return setDayNote(db, user.id, req.body.date, req.body.note, 'web');
    },
  );

  r.patch(
    '/:id',
    {
      schema: {
        params: idParam,
        body: updateLogBody,
        response: { 200: logEntryResponse, 404: errorResponse, 409: errorResponse },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      const [existing] = await db
        .select({ entry: logEntries, food: foods, slot: mealSlots })
        .from(logEntries)
        .innerJoin(foods, eq(foods.id, logEntries.foodId))
        .innerJoin(mealSlots, eq(mealSlots.id, logEntries.slotId))
        .where(and(eq(logEntries.id, req.params.id), eq(logEntries.userId, user.id)))
        .limit(1);

      if (!existing) return reply.status(404).send({ error: 'No such entry.' });

      if (
        req.body.expectedUpdatedAt &&
        existing.entry.updatedAt.toISOString() !== req.body.expectedUpdatedAt
      ) {
        return reply.status(409).send({
          error: 'This entry was modified elsewhere. Reopen to see the latest version.',
        });
      }

      let nextSlot = existing.slot;
      if (req.body.slotId || req.body.meal) {
        const resolved = await resolveSlot(db, user.id, {
          slotId: req.body.slotId,
          meal: req.body.meal,
        });
        if (!resolved) return reply.status(404).send({ error: 'No such meal slot.' });
        nextSlot = resolved;
      }

      let targetFood = existing.food;
      if (req.body.foodId && req.body.foodId !== existing.food.id) {
        const [replacement] = await db
          .select()
          .from(foods)
          .where(eq(foods.id, req.body.foodId))
          .limit(1);
        if (!replacement) return reply.status(404).send({ error: 'No such food.' });
        targetFood = replacement;
      }

      const grams = req.body.grams ?? existing.entry.grams;
      // A new amount is taken as weighed unless it says otherwise; moving an
      // entry leaves the mark alone.
      const gramsEstimated =
        req.body.gramsEstimated ??
        (grams === existing.entry.grams && existing.entry.gramsEstimated);
      const loggedOn = req.body.loggedOn ?? existing.entry.loggedOn;
      const status = req.body.status ?? existing.entry.status;
      const editedAfterDay = existing.entry.editedAfterDay || loggedOn < toDateKey();
      const shouldResnapshot =
        grams !== existing.entry.grams ||
        req.body.refreshNutrition === true ||
        targetFood.id !== existing.food.id;

      const [row] = await db
        .update(logEntries)
        .set({
          foodId: targetFood.id,
          grams,
          gramsEstimated,
          slotId: nextSlot.id,
          status,
          loggedOn,
          editedAfterDay,
          updatedAt: new Date(),
          ...(req.body.eatenAt ? { eatenAt: new Date(req.body.eatenAt) } : {}),
          ...(req.body.note !== undefined ? { note: normalizeNote(req.body.note) } : {}),
          ...(shouldResnapshot ? snapshotFor(targetFood, grams) : {}),
        })
        .where(
          and(eq(logEntries.id, existing.entry.id), eq(logEntries.userId, user.id)),
        )
        .returning();
      if (!row) throw new Error('log update returned no row');

      return toEntryResponse(row, targetFood, nextSlot);
    },
  );

  r.post(
    '/voice/transcribe',
    {
      bodyLimit: 8 * 1024 * 1024,
      schema: {
        body: voiceTranscribeBody,
        response: {
          200: voiceTranscribeResponse,
          422: errorResponse,
          503: errorResponse,
        },
      },
    },
    async (req, reply) => {
      await requireUser(req);
      if (!voiceClient) {
        return reply
          .status(503)
          .send({ error: 'Voice logging is not configured on this server.' });
      }
      try {
        return await voiceClient.transcribe({
          audioBase64: req.body.audioBase64,
          mimeType: req.body.mimeType,
          log: req.log,
        });
      } catch (err) {
        if (err instanceof VoiceEmptyError) {
          return reply.status(422).send({ error: err.message });
        }
        if (err instanceof VoiceUnavailableError) {
          return reply.status(503).send({ error: err.message });
        }
        throw err;
      }
    },
  );

  r.post(
    '/voice/parse',
    {
      schema: {
        body: voiceParseBody,
        response: {
          200: voiceParseResponse,
          422: errorResponse,
          503: errorResponse,
        },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      if (!voiceClient) {
        return reply
          .status(503)
          .send({ error: 'Voice logging is not configured on this server.' });
      }
      try {
        const res = await parseAndMatchVoiceTranscript({
          db,
          userId: user.id,
          transcript: req.body.transcript,
          defaultDate: req.body.date,
          defaultSlotId: req.body.slotId,
          voiceClient,
          sourceClients: { off, usda, fatsecret },
          log: req.log,
        });
        req.log.info(
          {
            canAutoCommit: res.canAutoCommit,
            slot: res.slotName,
            date: res.date,
            items: res.items.map((i) => ({
              q: i.spokenQuery,
              food: i.food?.name ?? i.externalCandidate?.name ?? null,
              matched: i.matched,
              isNew: i.isNewFoodCandidate,
              confidence: i.confidence,
              reason: i.confidenceReason,
            })),
          },
          'voice parse result',
        );
        return res;
      } catch (err) {
        if (err instanceof VoiceParseError) {
          return reply.status(422).send({ error: err.message });
        }
        if (err instanceof VoiceUnavailableError) {
          return reply.status(503).send({ error: err.message });
        }
        throw err;
      }
    },
  );

  r.get(
    '/voice/pending',
    {
      schema: {
        response: { 200: voicePendingQueueResponse },
      },
    },
    async (req) => {
      const user = await requireUser(req);
      return listPendingVoiceApprovals(db, user.id);
    },
  );

  r.post(
    '/voice/pending',
    {
      schema: {
        body: enqueueVoicePendingBody,
        response: {
          200: z.object({ groupId: z.uuid(), count: z.number().int() }),
        },
      },
    },
    async (req) => {
      const user = await requireUser(req);
      return enqueuePendingVoiceItems(db, user.id, req.body, 'web');
    },
  );

  r.post(
    '/voice/pending/approve-all',
    {
      schema: {
        response: {
          200: z.object({
            approved: z.number().int(),
            failed: z.number().int(),
            dates: z.array(dateKey),
          }),
        },
      },
    },
    async (req) => {
      const user = await requireUser(req);
      return approveAllPendingVoiceItems(db, user.id, { off, usda, fatsecret });
    },
  );

  r.post(
    '/voice/pending/:id/approve',
    {
      schema: {
        params: idParam,
        response: {
          200: z.object({
            ok: z.boolean(),
            entryId: z.uuid(),
            foodId: z.uuid(),
            loggedOn: dateKey,
          }),
          404: errorResponse,
          422: errorResponse,
        },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      const res = await approvePendingVoiceItem(db, user.id, req.params.id, {
        off,
        usda,
        fatsecret,
      });
      if (!res.ok) return reply.status(res.status).send({ error: res.error });
      return res;
    },
  );

  r.delete(
    '/voice/pending/:id',
    {
      schema: {
        params: idParam,
        response: { 200: z.object({ ok: z.boolean() }), 404: errorResponse },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      const ok = await dismissPendingVoiceItem(db, user.id, req.params.id);
      if (!ok) return reply.status(404).send({ error: 'Pending item not found.' });
      return { ok: true };
    },
  );

  r.post(
    '/voice/undo',
    {
      schema: {
        body: voiceUndoBody,
        response: { 200: z.object({ ok: z.boolean(), deleted: z.number().int() }) },
      },
    },
    async (req) => {
      const user = await requireUser(req);
      const deleted = await db
        .delete(logEntries)
        .where(
          and(
            eq(logEntries.userId, user.id),
            inArray(logEntries.id, req.body.entryIds),
          ),
        )
        .returning({ id: logEntries.id });
      return { ok: true, deleted: deleted.length };
    },
  );

  r.delete(
    '/:id',
    {
      schema: {
        params: idParam,
        response: { 200: z.object({ ok: z.boolean() }), 404: errorResponse },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      if (!(await deleteEntry(db, user.id, req.params.id))) {
        return reply.status(404).send({ error: 'No such entry.' });
      }
      return { ok: true };
    },
  );
};
