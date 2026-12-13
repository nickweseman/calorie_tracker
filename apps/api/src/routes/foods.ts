import {
  barcodeLookupResponse,
  companionsQuery,
  myFoodResponse,
  createFoodBody,
  errorResponse,
  foodResponse,
  foodSearchQuery,
  duplicateGroupResponse,
  foodSearchResponse,
  mealSchema,
  mergeFoodsBody,
  openExternalBody,
  bulkFoodsBody,
  bulkFoodsResponse,
  suggestQuery,
  suggestResponse,
  updateFoodBody,
} from '@eats/shared';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { type AppDeps, requireUser } from '../app.ts';
import {
  bulkFoods,
  findDuplicates,
  mergeFoods,
  type MergeFailure,
} from '../lib/dedupe.ts';

/** One sentence per way a merge can be refused, said the same way everywhere. */
const MERGE_ERRORS: Record<MergeFailure, [400 | 404, string]> = {
  'same-food': [400, 'A food cannot be merged into itself.'],
  'source-missing': [404, 'No such food to merge away.'],
  'target-missing': [404, 'No such food to merge into.'],
  'source-not-yours': [
    400,
    'Only a food you added can be merged away. Shared entries from ' +
      'Open Food Facts, USDA or FatSecret can be kept, not removed.',
  ],
};
import { foods, foodServings, logEntries } from '../db/schema.ts';
import {
  companionFoods,
  foodSources,
  forPicking,
  myFoods,
  insertCustomFood,
  knownBrands,
  recentFoods,
  recordFoodView,
  searchLocal,
  suggestionStats,
  toFoodResponse,
  withServings,
  visibleTo,
} from '../lib/foods.ts';
import { ExternalUnavailableError } from '../lib/external.ts';
import { lookupBarcode, openExternal, searchExternal } from '../lib/sources.ts';

const barcodeParam = z.object({ code: z.string().regex(/^\d{6,14}$/) });
const idParam = z.object({ id: z.uuid() });

export const foodRoutes: FastifyPluginAsync<AppDeps> = async (app, deps) => {
  const { db, off, usda, fatsecret } = deps;
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    '/search',
    { schema: { querystring: foodSearchQuery, response: { 200: foodSearchResponse } } },
    async (req) => {
      const user = await requireUser(req);
      const { q, limit } = req.query;
      // 'off' is the older name for the network half.
      const part = req.query.part === 'off' ? 'remote' : req.query.part;

      const sources = await foodSources(db, user.id);
      const localRows = await searchLocal(db, user.id, q, limit, sources);
      // Nothing kept matches: the dishes you logged once might. The same dish
      // logged three times is offered once, the latest.
      const dishes =
        part !== 'remote' && localRows.length === 0
          ? (await searchLocal(db, user.id, q, 50, sources, true, true))
              .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
              .filter(
                (f, i, all) =>
                  all.findIndex(
                    (g) => g.name.toLowerCase() === f.name.toLowerCase(),
                  ) === i,
              )
              .slice(0, limit)
          : [];
      const local =
        part === 'remote' ? [] : await forPicking(db, user.id, [...localRows, ...dishes]);
      const none = {
        usda: [],
        fatsecret: [],
        off: [],
        usdaUnavailable: false,
        fatsecretUnavailable: false,
        offUnavailable: false,
      };
      if (part === 'local') return { local, ...none };

      // USDA, FatSecret, Open Food Facts: ranked in that order, without what
      // is already held here (localRows) or put away.
      const external = await searchExternal(
        db,
        user.id,
        q,
        limit,
        { off, usda, fatsecret },
        sources,
        localRows,
        req.log,
      );
      return { local, ...external };
    },
  );

  /**
   * Open a USDA or FatSecret search hit: it is stored as a food (or found
   * already stored) and returned like any other, ready to log.
   */
  r.post(
    '/external',
    {
      schema: {
        body: openExternalBody,
        response: { 200: foodResponse, 404: errorResponse, 503: errorResponse },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      const { source, sourceId } = req.body;
      let food;
      try {
        food = await openExternal(db, { off, usda, fatsecret }, source, sourceId);
      } catch (err) {
        if (!(err instanceof ExternalUnavailableError)) throw err;
        return reply.status(503).send({ error: err.message });
      }
      if (!food) return reply.status(404).send({ error: 'No such food at that source.' });
      await recordFoodView(db, user.id, food.id);
      return food;
    },
  );

  r.get(
    '/recent',
    {
      schema: {
        querystring: z.object({ meal: mealSchema.optional() }),
        response: { 200: z.array(foodResponse) },
      },
    },
    async (req) => {
      const user = await requireUser(req);
      return forPicking(
        db,
        user.id,
        await recentFoods(db, user.id, 30, req.query.meal),
      );
    },
  );

  r.get(
    '/mine',
    { schema: { response: { 200: z.array(myFoodResponse) } } },
    async (req) => {
      const user = await requireUser(req);
      return myFoods(db, user.id);
    },
  );

  /**
   * Only your own foods, and only ones nothing on your log points at. A
   * food that has been eaten is part of the record; to be rid of one, it is
   * merged into the food it duplicates, which moves its entries across.
   */
  r.delete(
    '/:id',
    {
      schema: {
        params: idParam,
        response: {
          200: z.object({ ok: z.literal(true) }),
          403: errorResponse,
          404: errorResponse,
          409: errorResponse,
        },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      const [food] = await db
        .select()
        .from(foods)
        .where(eq(foods.id, req.params.id))
        .limit(1);
      if (!food) return reply.status(404).send({ error: 'No such food.' });
      if (food.source !== 'custom' || food.createdBy !== user.id) {
        return reply
          .status(403)
          .send({ error: 'Only a food you added can be deleted.' });
      }
      const [{ n } = { n: 0 }] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(logEntries)
        .where(eq(logEntries.foodId, food.id));
      if (n > 0) {
        return reply.status(409).send({
          error:
            `It is on your log ${n === 1 ? 'once' : `${n} times`}, so it stays. ` +
            'If it duplicates another food, merge it into that one under Duplicate foods.',
        });
      }
      await db.delete(foods).where(eq(foods.id, food.id));
      return { ok: true as const };
    },
  );

  r.get(
    '/companions',
    {
      schema: {
        querystring: companionsQuery,
        response: { 200: z.array(foodResponse) },
      },
    },
    async (req) => {
      const user = await requireUser(req);
      return forPicking(db, user.id, await companionFoods(db, user.id, req.query.ids));
    },
  );

  r.get(
    '/suggest',
    {
      schema: {
        querystring: suggestQuery,
        response: { 200: suggestResponse },
      },
    },
    async (req) => {
      const user = await requireUser(req);
      const { meal, date, with: picked } = req.query;
      const stats = await suggestionStats(db, user.id, meal, date, picked);
      const ids = stats.foods.map((f) => f.id);
      const rows = ids.length
        ? await db
            .select()
            .from(foods)
            .where(and(inArray(foods.id, ids), visibleTo(user.id)))
        : [];
      const picking = new Map(
        (await forPicking(db, user.id, rows)).map((f) => [f.id, f]),
      );
      return {
        ...stats,
        foods: stats.foods.flatMap((s) => {
          const food = picking.get(s.id);
          return food ? [{ ...food, ...s }] : [];
        }),
      };
    },
  );

  r.post(
    '/bulk',
    {
      schema: {
        body: bulkFoodsBody,
        response: { 200: bulkFoodsResponse },
      },
    },
    async (req) => {
      const user = await requireUser(req);
      return bulkFoods(db, user.id, req.body);
    },
  );

  r.get(
    '/duplicates',
    { schema: { response: { 200: z.array(duplicateGroupResponse) } } },
    async (req) => {
      const user = await requireUser(req);
      return findDuplicates(db, user.id);
    },
  );

  r.post(
    '/merge',
    {
      schema: {
        body: mergeFoodsBody,
        response: {
          200: z.object({ moved: z.number() }),
          400: errorResponse,
          404: errorResponse,
        },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      const result = await mergeFoods(
        db,
        user.id,
        req.body.sourceId,
        req.body.targetId,
      );
      if (typeof result === 'string') {
        const [status, message] = MERGE_ERRORS[result];
        return reply.status(status).send({ error: message });
      }
      return result;
    },
  );

  r.get(
    '/brands',
    { schema: { response: { 200: z.array(z.string()) } } },
    async (req) => {
      await requireUser(req);
      return knownBrands(db);
    },
  );

  r.get(
    '/barcode/:code',
    {
      schema: {
        params: barcodeParam,
        response: {
          200: barcodeLookupResponse,
          404: errorResponse,
          503: errorResponse,
        },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      // Your own foods, then USDA Branded by GTIN, then Open Food Facts.
      const result = await lookupBarcode(
        db,
        user.id,
        req.params.code,
        { off, usda, fatsecret },
        await foodSources(db, user.id),
      );
      if (result.status === 'not_found')
        return reply.status(404).send({ error: 'No product with that barcode.' });
      if (result.status === 'unavailable')
        return reply.status(503).send({ error: result.message });
      if (result.status === 'ok') {
        await recordFoodView(db, user.id, result.food.id);
        return { status: 'ok' as const, food: result.food };
      }
      return { status: 'incomplete' as const, prefill: result.prefill };
    },
  );

  r.get(
    '/:id',
    {
      schema: {
        params: idParam,
        response: { 200: foodResponse, 404: errorResponse },
      },
    },
    async (req, reply) => {
      await requireUser(req);
      const [row] = await db
        .select()
        .from(foods)
        .where(eq(foods.id, req.params.id))
        .limit(1);
      if (!row) return reply.status(404).send({ error: 'No such food.' });

      const servings = await db
        .select()
        .from(foodServings)
        .where(eq(foodServings.foodId, row.id));
      return toFoodResponse(row, servings);
    },
  );

  r.post(
    '/',
    { schema: { body: createFoodBody, response: { 200: foodResponse } } },
    async (req) => {
      const user = await requireUser(req);
      const body = req.body;
      return db.transaction(async (tx) => {
        const row = await insertCustomFood(tx, user.id, body);
        await recordFoodView(tx, user.id, row.id);
        return toFoodResponse(
          row,
          body.servings
            ? await tx
                .select()
                .from(foodServings)
                .where(eq(foodServings.foodId, row.id))
            : [],
        );
      });
    },
  );

  r.patch(
    '/:id',
    {
      schema: {
        params: idParam,
        body: updateFoodBody,
        response: { 200: foodResponse, 403: errorResponse, 404: errorResponse },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      const [existing] = await db
        .select()
        .from(foods)
        .where(eq(foods.id, req.params.id))
        .limit(1);

      if (!existing) return reply.status(404).send({ error: 'No such food.' });
      // Cached OFF products are shared between users; only custom foods are
      // editable, and only by whoever created them.
      if (existing.source !== 'custom' || existing.createdBy !== user.id) {
        return reply.status(403).send({ error: 'That food cannot be edited.' });
      }

      const { servings, ...fields } = req.body;
      const updates = Object.fromEntries(
        Object.entries(fields).filter(([, v]) => v !== undefined),
      );

      return db.transaction(async (tx) => {
        const [row] = Object.keys(updates).length
          ? await tx
              .update(foods)
              .set(updates)
              .where(and(eq(foods.id, existing.id), eq(foods.createdBy, user.id)))
              .returning()
          : [existing];
        if (!row) throw new Error('food update returned no row');

        if (servings) {
          await tx.delete(foodServings).where(eq(foodServings.foodId, row.id));
          if (servings.length > 0) {
            await tx
              .insert(foodServings)
              .values(servings.map((s) => ({ foodId: row.id, ...s })));
          }
        }
        const current = await tx
          .select()
          .from(foodServings)
          .where(eq(foodServings.foodId, row.id));
        return toFoodResponse(row, current);
      });
    },
  );
};
