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
} from '@eats/shared';
import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { type AppDeps, requireUser } from '../app.ts';
import { foods, logEntries, mealSlots } from '../db/schema.ts';
import { isStale } from '../lib/foods.ts';
import { withIdempotency } from '../lib/idempotency.ts';
import { openExternal } from '../lib/sources.ts';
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
} from '../lib/planning.ts';

const idParam = z.object({ id: z.uuid() });

export const logRoutes: FastifyPluginAsync<AppDeps> = async (app, deps) => {
  const { db, off, usda, fatsecret } = deps;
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
        // cached external food is >30 days old, refresh in the background and
        // log/surface a notice if label macros shifted >10%.
        if (
          process.env.NODE_ENV !== 'test' &&
          (food.source === 'fatsecret' || food.source === 'usda') &&
          food.sourceId &&
          isStale(food.offFetchedAt)
        ) {
          const oldKcal = food.kcal100g;
          const oldPro = food.protein100g;
          void openExternal(
            db,
            { off: deps.off, usda: deps.usda, fatsecret: deps.fatsecret },
            food.source,
            food.sourceId,
            'web',
          )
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

        return { body: toEntryResponse(row, food, slot) };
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
          return { body: { copied: 0, entryIds: [], fromDate } };
        }

        if (replaceDefault && curSlot?.defaultState === 'active') {
          await setDefaultOverride(db, user.id, slotId, date, 'skip');
        }

        const foodIds = [...new Set(sourceEntries.map((e) => e.food.id))];
        const foodRows = await db.select().from(foods).where(inArray(foods.id, foodIds));
        const foodById = new Map(foodRows.map((f) => [f.id, f]));
        const today = toDateKey();
        const status = date > today ? ('planned' as const) : ('eaten' as const);
        const eatenAt = new Date();

        const insertedIds: string[] = [];
        await db.transaction(async (tx) => {
          for (const src of sourceEntries) {
            const food = foodById.get(src.food.id);
            if (!food) continue;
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

        return { body: { copied: insertedIds.length, entryIds: insertedIds, fromDate } };
      });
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

      const grams = req.body.grams ?? existing.entry.grams;
      // A new amount is taken as weighed unless it says otherwise; moving an
      // entry leaves the mark alone.
      const gramsEstimated =
        req.body.gramsEstimated ??
        (grams === existing.entry.grams && existing.entry.gramsEstimated);
      const loggedOn = req.body.loggedOn ?? existing.entry.loggedOn;
      const status = req.body.status ?? existing.entry.status;
      const editedAfterDay = existing.entry.editedAfterDay || loggedOn < toDateKey();

      const [row] = await db
        .update(logEntries)
        .set({
          grams,
          gramsEstimated,
          slotId: nextSlot.id,
          status,
          loggedOn,
          editedAfterDay,
          updatedAt: new Date(),
          ...(req.body.eatenAt ? { eatenAt: new Date(req.body.eatenAt) } : {}),
          ...(req.body.note !== undefined ? { note: normalizeNote(req.body.note) } : {}),
          ...(grams !== existing.entry.grams ? snapshotFor(existing.food, grams) : {}),
        })
        .where(
          and(eq(logEntries.id, existing.entry.id), eq(logEntries.userId, user.id)),
        )
        .returning();
      if (!row) throw new Error('log update returned no row');

      return toEntryResponse(row, existing.food, nextSlot);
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
