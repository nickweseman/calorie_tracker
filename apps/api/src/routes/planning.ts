import {
  applySavedMealBody,
  createMealSlotBody,
  createSavedMealBody,
  dateKey,
  defaultMealResponse,
  errorResponse,
  mealSlotResponse,
  reorderMealSlotsBody,
  saveDefaultMealBody,
  savedMealResponse,
  toDateKey,
  updateMealSlotBody,
  updateSavedMealBody,
} from '@eats/shared';
import { and, eq, sql } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { type AppDeps, requireUser } from '../app.ts';
import { withIdempotency } from '../lib/idempotency.ts';
import { defaultMeals, logEntries, mealSlots } from '../db/schema.ts';
import {
  applySavedMeal,
  createSavedMeal,
  deleteSavedMeal,
  ensureDefaultMealSlots,
  getDefaultMealsForUser,
  listMealSlots,
  listSavedMeals,
  previewFreezePastDefaults,
  saveDefaultMeal,
  toSlotResponse,
  updateSavedMeal,
} from '../lib/planning.ts';

const idParam = z.object({ id: z.uuid() });
const slotIdParam = z.object({ slotId: z.uuid() });

export const planningRoutes: FastifyPluginAsync<AppDeps> = async (app, deps) => {
  const { db } = deps;
  const r = app.withTypeProvider<ZodTypeProvider>();

  /* ----------------------------------------------------------- meal slots --- */

  r.get(
    '/meal-slots',
    {
      schema: {
        querystring: z.object({
          includeArchived: z.coerce.boolean().optional(),
        }),
        response: { 200: z.array(mealSlotResponse) },
      },
    },
    async (req) => {
      const user = await requireUser(req);
      const rows = await listMealSlots(
        db,
        user.id,
        req.query.includeArchived ?? false,
      );
      return rows.map(toSlotResponse);
    },
  );

  r.post(
    '/meal-slots',
    {
      schema: {
        body: createMealSlotBody,
        response: { 200: mealSlotResponse, 400: errorResponse, 409: errorResponse },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      const existing = await ensureDefaultMealSlots(db, user.id);
      const cleanName = req.body.name.trim();
      if (
        existing.some(
          (s) => s.archivedAt === null && s.name.trim().toLowerCase() === cleanName.toLowerCase(),
        )
      ) {
        return reply
          .status(409)
          .send({ error: `You already have a meal slot named "${cleanName}".` });
      }
      const nextOrder =
        req.body.sortOrder ??
        existing.reduce((max, s) => Math.max(max, s.sortOrder), -1) + 1;

      const [row] = await db
        .insert(mealSlots)
        .values({
          userId: user.id,
          name: cleanName,
          defaultTime: req.body.defaultTime ?? null,
          sortOrder: nextOrder,
        })
        .returning();
      if (!row) throw new Error('meal slot insert returned no row');
      return toSlotResponse(row);
    },
  );

  r.put(
    '/meal-slots/reorder',
    {
      schema: {
        body: reorderMealSlotsBody,
        response: { 200: z.array(mealSlotResponse) },
      },
    },
    async (req) => {
      const user = await requireUser(req);
      await db.transaction(async (tx) => {
        for (let i = 0; i < req.body.ids.length; i++) {
          await tx
            .update(mealSlots)
            .set({ sortOrder: i })
            .where(and(eq(mealSlots.id, req.body.ids[i]!), eq(mealSlots.userId, user.id)));
        }
      });
      const rows = await listMealSlots(db, user.id, false);
      return rows.map(toSlotResponse);
    },
  );

  r.patch(
    '/meal-slots/:id',
    {
      schema: {
        params: idParam,
        body: updateMealSlotBody,
        response: { 200: mealSlotResponse, 400: errorResponse, 404: errorResponse },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      const [existing] = await db
        .select()
        .from(mealSlots)
        .where(and(eq(mealSlots.id, req.params.id), eq(mealSlots.userId, user.id)))
        .limit(1);
      if (!existing) return reply.status(404).send({ error: 'No such meal slot.' });

      if (req.body.archived === true && existing.archivedAt === null) {
        const active = await listMealSlots(db, user.id, false);
        if (active.length <= 1) {
          return reply
            .status(400)
            .send({ error: 'Keep at least one active meal slot.' });
        }
      }

      const [row] = await db
        .update(mealSlots)
        .set({
          ...(req.body.name !== undefined ? { name: req.body.name.trim() } : {}),
          ...(req.body.defaultTime !== undefined
            ? { defaultTime: req.body.defaultTime }
            : {}),
          ...(req.body.sortOrder !== undefined ? { sortOrder: req.body.sortOrder } : {}),
          ...(req.body.archived !== undefined
            ? { archivedAt: req.body.archived ? new Date() : null }
            : {}),
        })
        .where(and(eq(mealSlots.id, existing.id), eq(mealSlots.userId, user.id)))
        .returning();
      if (!row) throw new Error('meal slot update returned no row');
      return toSlotResponse(row);
    },
  );

  r.delete(
    '/meal-slots/:id',
    {
      schema: {
        params: idParam,
        response: {
          200: z.object({ ok: z.boolean(), archived: z.boolean() }),
          400: errorResponse,
          404: errorResponse,
        },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      const [existing] = await db
        .select()
        .from(mealSlots)
        .where(and(eq(mealSlots.id, req.params.id), eq(mealSlots.userId, user.id)))
        .limit(1);
      if (!existing) return reply.status(404).send({ error: 'No such meal slot.' });

      const active = await listMealSlots(db, user.id, false);
      if (existing.archivedAt === null && active.length <= 1) {
        return reply
          .status(400)
          .send({ error: 'Keep at least one active meal slot.' });
      }

      // If any historical entries or default meals point at this slot, archive it
      // so past days stay intact; otherwise hard-delete cleanly.
      const [{ entryCount } = { entryCount: 0 }] = await db
        .select({ entryCount: sql<number>`count(*)::int` })
        .from(logEntries)
        .where(eq(logEntries.slotId, existing.id));
      const [{ defaultCount } = { defaultCount: 0 }] = await db
        .select({ defaultCount: sql<number>`count(*)::int` })
        .from(defaultMeals)
        .where(eq(defaultMeals.slotId, existing.id));

      if (entryCount > 0 || defaultCount > 0) {
        await db
          .update(mealSlots)
          .set({ archivedAt: new Date() })
          .where(and(eq(mealSlots.id, existing.id), eq(mealSlots.userId, user.id)));
        return { ok: true, archived: true };
      }

      await db
        .delete(mealSlots)
        .where(and(eq(mealSlots.id, existing.id), eq(mealSlots.userId, user.id)));
      return { ok: true, archived: false };
    },
  );

  /* -------------------------------------------------------- default meals --- */

  r.get(
    '/default-meals',
    {
      schema: {
        querystring: z.object({ date: dateKey.optional() }),
        response: { 200: z.array(defaultMealResponse) },
      },
    },
    async (req) => {
      const user = await requireUser(req);
      return getDefaultMealsForUser(db, user.id, req.query.date ?? toDateKey());
    },
  );

  r.get(
    '/default-meals/freeze-preview',
    {
      schema: {
        response: { 200: z.object({ days: z.number(), entries: z.number() }) },
      },
    },
    async (req) => {
      const user = await requireUser(req);
      return previewFreezePastDefaults(db, user.id);
    },
  );

  r.put(
    '/default-meals/:slotId',
    {
      schema: {
        params: slotIdParam,
        body: saveDefaultMealBody,
        response: { 200: defaultMealResponse, 404: errorResponse },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      const effectiveFrom = req.body.effectiveFrom ?? toDateKey();
      const saved = await saveDefaultMeal(
        db,
        user.id,
        req.params.slotId,
        effectiveFrom,
        req.body.items,
        'web',
      );
      if (!saved) return reply.status(404).send({ error: 'No such meal slot.' });
      return saved;
    },
  );

  /* -------------------------------------------------------- favorite meals --- */

  r.get(
    '/saved-meals',
    { schema: { response: { 200: z.array(savedMealResponse) } } },
    async (req) => {
      const user = await requireUser(req);
      return listSavedMeals(db, user.id);
    },
  );

  r.post(
    '/saved-meals',
    {
      schema: {
        body: createSavedMealBody,
        response: { 200: savedMealResponse, 404: errorResponse },
      },
    },
    async (req) => {
      const user = await requireUser(req);
      return createSavedMeal(db, user.id, req.body, 'web');
    },
  );

  r.patch(
    '/saved-meals/:id',
    {
      schema: {
        params: idParam,
        body: updateSavedMealBody,
        response: { 200: savedMealResponse, 404: errorResponse },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      const updated = await updateSavedMeal(db, user.id, req.params.id, req.body);
      if (!updated) return reply.status(404).send({ error: 'No such favorite meal.' });
      return updated;
    },
  );

  r.delete(
    '/saved-meals/:id',
    {
      schema: {
        params: idParam,
        response: { 200: z.object({ ok: z.boolean() }), 404: errorResponse },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      const ok = await deleteSavedMeal(db, user.id, req.params.id);
      if (!ok) return reply.status(404).send({ error: 'No such favorite meal.' });
      return { ok: true };
    },
  );

  r.post(
    '/saved-meals/:id/apply',
    {
      schema: {
        params: idParam,
        body: applySavedMealBody,
        response: {
          200: z.object({ logged: z.number(), days: z.number() }),
          400: errorResponse,
          404: errorResponse,
        },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      return withIdempotency(db, user.id, req, reply, async () => {
        const res = await applySavedMeal(db, user.id, req.params.id, req.body);
        if (!res) return { status: 404, body: { error: 'No such favorite meal.' } as never };
        return { body: res };
      });
    },
  );
};
