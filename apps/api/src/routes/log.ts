import {
  createLogBatchBody,
  createLogBody,
  dateKey,
  daysBetween,
  daySummaryResponse,
  dayResponse,
  errorResponse,
  logEntryResponse,
  rangeQuery,
  updateLogBody,
} from '@eats/shared';
import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { type AppDeps, requireUser } from '../app.ts';
import { foods, logEntries } from '../db/schema.ts';
import {
  deleteEntry,
  daySummaries,
  dayGoalOf,
  entriesForRange,
  goalOn,
  groupByMeal,
  MAX_SUMMARY_DAYS,
  snapshotFor,
  toEntryResponse,
  totalsOf,
} from '../lib/log.ts';

const idParam = z.object({ id: z.uuid() });

export const logRoutes: FastifyPluginAsync<AppDeps> = async (app, deps) => {
  const { db } = deps;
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
      const { date } = req.query;

      const entries = await entriesForRange(db, user.id, date, date);
      const goal = await goalOn(db, user.id, date);

      const { totals, missing } = totalsOf(entries);
      return {
        date,
        totals,
        missing,
        goal: goal ? dayGoalOf(goal, totals) : null,
        meals: groupByMeal(entries),
      };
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
      return daySummaries(db, user.id, from, to);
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
      const {
        foodId,
        grams,
        meal,
        loggedOn,
        gramsEstimated = false,
        eatenAt,
      } = req.body;

      const [food] = await db.select().from(foods).where(eq(foods.id, foodId)).limit(1);
      if (!food) return reply.status(404).send({ error: 'No such food.' });

      const [row] = await db
        .insert(logEntries)
        .values({
          userId: user.id,
          foodId: food.id,
          loggedOn,
          meal,
          grams,
          gramsEstimated,
          ...(eatenAt ? { eatenAt: new Date(eatenAt) } : {}),
          ...snapshotFor(food, grams),
          origin: 'web',
        })
        .returning();
      if (!row) throw new Error('log insert returned no row');

      return toEntryResponse(row, food);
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
      const { entries } = req.body;

      const ids = [...new Set(entries.map((e) => e.foodId))];
      const found = await db.select().from(foods).where(inArray(foods.id, ids));
      const byId = new Map(found.map((f) => [f.id, f]));
      if (byId.size !== ids.length) {
        return reply
          .status(404)
          .send({ error: 'One of those foods no longer exists.' });
      }

      const rows = await db
        .insert(logEntries)
        .values(
          entries.map((e) => {
            const food = byId.get(e.foodId)!;
            return {
              userId: user.id,
              foodId: food.id,
              loggedOn: e.loggedOn,
              meal: e.meal,
              grams: e.grams,
              gramsEstimated: e.gramsEstimated ?? false,
              ...(e.eatenAt ? { eatenAt: new Date(e.eatenAt) } : {}),
              ...snapshotFor(food, e.grams),
              origin: 'web' as const,
            };
          }),
        )
        .returning();

      return rows.map((row) => toEntryResponse(row, byId.get(row.foodId)!));
    },
  );

  r.patch(
    '/:id',
    {
      schema: {
        params: idParam,
        body: updateLogBody,
        response: { 200: logEntryResponse, 404: errorResponse },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      const [existing] = await db
        .select({ entry: logEntries, food: foods })
        .from(logEntries)
        .innerJoin(foods, eq(foods.id, logEntries.foodId))
        .where(and(eq(logEntries.id, req.params.id), eq(logEntries.userId, user.id)))
        .limit(1);

      if (!existing) return reply.status(404).send({ error: 'No such entry.' });

      const grams = req.body.grams ?? existing.entry.grams;
      // A new amount is taken as weighed unless it says otherwise; moving an
      // entry leaves the mark alone.
      const gramsEstimated =
        req.body.gramsEstimated ??
        (grams === existing.entry.grams && existing.entry.gramsEstimated);
      const meal = req.body.meal ?? existing.entry.meal;
      const loggedOn = req.body.loggedOn ?? existing.entry.loggedOn;
      // Changing the amount re-snapshots against the food as it is now. That is
      // the one case where a correction upstream can reach an existing entry,
      // and it only happens because the user deliberately edited it. Moving
      // it to another meal or day keeps the numbers it was logged with.
      const [row] = await db
        .update(logEntries)
        .set({
          grams,
          gramsEstimated,
          meal,
          loggedOn,
          ...(req.body.eatenAt ? { eatenAt: new Date(req.body.eatenAt) } : {}),
          ...(grams !== existing.entry.grams ? snapshotFor(existing.food, grams) : {}),
        })
        .where(
          and(eq(logEntries.id, existing.entry.id), eq(logEntries.userId, user.id)),
        )
        .returning();
      if (!row) throw new Error('log update returned no row');

      return toEntryResponse(row, existing.food);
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
