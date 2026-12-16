import {
  assignBarcodeBody,
  barcodeLookupResponse,
  barcodeScanItem,
  companionsQuery,
  curationQueueResponse,
  myFoodResponse,
  createFoodBody,
  errorResponse,
  fatsecretStatusResponse,
  foodAutocompleteQuery,
  foodAutocompleteResponse,
  foodResponse,
  foodSearchQuery,
  duplicateGroupResponse,
  foodSearchResponse,
  iconCandidatesResponse,
  labelScanBody,
  labelScanResponse,
  mealPhotoScanBody,
  mealPhotoScanResponse,
  mealSchema,
  mergeFoodsBody,
  openExternalBody,
  bulkFoodsBody,
  bulkFoodsResponse,
  reorderPinnedFoodsBody,
  suggestQuery,
  suggestResponse,
  updateFoodBody,
  updateFoodPrefsBody,
  usualsResponse,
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
import { defaultMealItems, foodPhotos, foods, foodServings, logEntries, savedMealItems } from '../db/schema.ts';
import { resolveSlot } from '../lib/planning.ts';
import {
  assignBarcodeToFood,
  barcodesOf,
  companionFoods,
  foodSources,
  forPicking,
  myFoods,
  myFoodsCount,
  insertCustomFood,
  knownBrands,
  recentBarcodeScans,
  recentFoods,
  recordBarcodeScan,
  recordFoodView,
  searchLocal,
  setFoodBarcodes,
  suggestionStats,
  toFoodResponse,
  uniqueBarcodes,
  withServings,
  visibleTo,
} from '../lib/foods.ts';
import { ExternalUnavailableError } from '../lib/external.ts';
import { LabelReadError, LabelUnavailableError } from '../lib/label.ts';
import {
  matchMealPhotoItems,
  MealPhotoReadError,
  MealPhotoUnavailableError,
} from '../lib/meal-photo.ts';
import {
  applyFoodPref,
  foodPrefsMap,
  getCurationQueue,
  getIconCandidates,
  getUsualsAndPinned,
  reorderPinnedFoods,
  updateFoodPrefs,
} from '../lib/curation.ts';
import { cacheFoodPhotoFromUrl } from '../lib/icons.ts';
import { lookupBarcode, openExternal, searchExternal } from '../lib/sources.ts';

const barcodeParam = z.object({ code: z.string().regex(/^\d{6,14}$/) });
const idParam = z.object({ id: z.uuid() });

export const foodRoutes: FastifyPluginAsync<AppDeps> = async (app, deps) => {
  const { db, off, usda, fatsecret, labelReader, mealPhotoReader } = deps;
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

  /** FatSecret autocomplete suggestions (Premier Free); returns [] in Basic mode or on error. */
  r.get(
    '/autocomplete',
    {
      config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        querystring: foodAutocompleteQuery,
        response: { 200: foodAutocompleteResponse },
      },
    },
    async (req) => {
      const user = await requireUser(req);
      if (!fatsecret) return { suggestions: [] };
      const sources = await foodSources(db, user.id);
      if (!sources.useFatsecret) return { suggestions: [] };
      const suggestions = await fatsecret.autocomplete(req.query.q, req.query.limit);
      return { suggestions };
    },
  );

  /** FatSecret edition & scope status (for Settings visibility). */
  r.get(
    '/fatsecret/status',
    { schema: { response: { 200: fatsecretStatusResponse } } },
    async (req) => {
      await requireUser(req);
      if (!fatsecret) {
        return {
          configured: false,
          premierFlag: false,
          edition: 'disabled' as const,
          scopes: [],
          barcodeEnabled: false,
          autocompleteEnabled: false,
          lastError: null,
        };
      }
      return fatsecret.status();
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
      const [prefs, photoRow] = await Promise.all([
        foodPrefsMap(db, user.id, [food.id]),
        db
          .select({ foodId: foodPhotos.foodId })
          .from(foodPhotos)
          .where(eq(foodPhotos.foodId, food.id))
          .limit(1),
        recordFoodView(db, user.id, food.id),
      ]);
      return applyFoodPref(
        { ...food, hasPhoto: photoRow.length > 0 },
        prefs.get(food.id),
      );
    },
  );

  r.get(
    '/recent',
    {
      schema: {
        querystring: z.object({
          slotId: z.uuid().optional(),
          meal: mealSchema.optional(),
        }),
        response: { 200: z.array(foodResponse) },
      },
    },
    async (req) => {
      const user = await requireUser(req);
      const slot =
        req.query.slotId || req.query.meal
          ? await resolveSlot(db, user.id, {
              slotId: req.query.slotId,
              meal: req.query.meal,
            })
          : null;
      return forPicking(
        db,
        user.id,
        await recentFoods(db, user.id, 50, slot?.id),
      );
    },
  );

  r.get(
    '/mine',
    {
      schema: {
        querystring: z.object({
          limit: z.coerce.number().int().min(1).max(2000).optional(),
          offset: z.coerce.number().int().min(0).optional(),
        }),
        response: { 200: z.array(myFoodResponse), 304: z.null() },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      const offset = req.query.offset ?? 0;
      const limit = req.query.limit;
      const [page, total] = await Promise.all([
        myFoods(db, user.id, { limit, offset }),
        limit !== undefined || offset > 0 ? myFoodsCount(db, user.id) : Promise.resolve(-1),
      ]);
      const totalCount = total >= 0 ? total : page.length;
      // Lightweight ETag revalidation on full unpaginated fetches only (paginated
      // slices omit ETag so off-page edits cannot cause a stale 304).
      if (limit === undefined && offset === 0) {
        const sig = `${totalCount}:${page.reduce((a, f) => a + f.entries, 0)}:${page.filter((f) => f.hasPhoto).length}`;
        const etag = `W/"mine-${sig}"`;
        if (req.headers['if-none-match'] === etag) {
          return reply.status(304).send(null);
        }
        reply.header('ETag', etag);
      }
      reply.header('X-Total-Count', String(totalCount));
      return page;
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
      const [{ dm } = { dm: 0 }] = await db
        .select({ dm: sql<number>`count(*)::int` })
        .from(defaultMealItems)
        .where(eq(defaultMealItems.foodId, food.id));
      const [{ sm } = { sm: 0 }] = await db
        .select({ sm: sql<number>`count(*)::int` })
        .from(savedMealItems)
        .where(eq(savedMealItems.foodId, food.id));
      if (n > 0 || dm > 0 || sm > 0) {
        return reply.status(409).send({
          error:
            n > 0
              ? `It is on your log ${n === 1 ? 'once' : `${n} times`}, so it stays. ` +
                'If it duplicates another food, merge it into that one under Duplicate foods.'
              : dm > 0
                ? 'It is part of a default meal, so it stays. Remove it from your default meals or merge it first.'
                : 'It is part of a favorite meal, so it stays. Remove it from your favorite meals or merge it first.',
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
      const { slotId, meal, date, with: picked } = req.query;
      const slot = await resolveSlot(db, user.id, { slotId, meal });
      if (!slot) {
        return {
          mealDays: 0,
          context: [],
          contextMeals: 0,
          recentMealDays: 0,
          recentContextMeals: 0,
          foods: [],
        };
      }
      const stats = await suggestionStats(db, user.id, slot.id, date, picked);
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

  /** Whether a vision API key is configured for nutrition-label photo scanning. */
  r.get(
    '/label/status',
    {
      schema: {
        response: {
          200: z.object({
            enabled: z.boolean(),
            provider: z.enum(['gemini', 'anthropic']).nullable(),
          }),
        },
      },
    },
    async (req) => {
      await requireUser(req);
      return {
        enabled: Boolean(labelReader),
        provider: labelReader?.provider ?? null,
      };
    },
  );

  /** Read a US Nutrition Facts panel from a photo and scale it to per 100 g. */
  r.post(
    '/label',
    {
      bodyLimit: 6 * 1024 * 1024,
      config: { rateLimit: { max: 20, timeWindow: '15 minutes' } },
      schema: {
        body: labelScanBody,
        response: {
          200: labelScanResponse,
          422: errorResponse,
          503: errorResponse,
        },
      },
    },
    async (req, reply) => {
      await requireUser(req);
      if (!labelReader) {
        return reply.status(503).send({
          error:
            'Nutrition label scanning is not configured on this server (add GEMINI_API_KEY or ANTHROPIC_API_KEY to .env).',
        });
      }
      try {
        return await labelReader.readLabel(req.body.imageBase64, req.body.mimeType);
      } catch (err) {
        if (err instanceof LabelReadError) {
          return reply.status(422).send({ error: err.message });
        }
        if (err instanceof LabelUnavailableError) {
          return reply.status(503).send({ error: err.message });
        }
        throw err;
      }
    },
  );

  /** Analyze a whole-meal photo, match foods against the database, and return an editable review. */
  r.post(
    '/meal-photo',
    {
      bodyLimit: 6 * 1024 * 1024,
      config: { rateLimit: { max: 20, timeWindow: '15 minutes' } },
      schema: {
        body: mealPhotoScanBody,
        response: {
          200: mealPhotoScanResponse,
          422: errorResponse,
          503: errorResponse,
        },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      if (!mealPhotoReader) {
        return reply.status(503).send({
          error:
            'Meal photo scanning is not configured on this server (add GEMINI_API_KEY or ANTHROPIC_API_KEY to .env).',
        });
      }
      try {
        const parsed = await mealPhotoReader.analyzeMeal(
          req.body.imageBase64,
          req.body.mimeType,
          req.body.hint,
        );
        const matched = await matchMealPhotoItems(
          db,
          user.id,
          parsed,
          { off, usda, fatsecret },
          req.log,
        );
        return { provider: mealPhotoReader.provider, ...matched };
      } catch (err) {
        if (err instanceof MealPhotoReadError) {
          return reply.status(422).send({ error: err.message });
        }
        if (err instanceof MealPhotoUnavailableError) {
          return reply.status(503).send({ error: err.message });
        }
        throw err;
      }
    },
  );

  /** Recent barcode scans for one-tap re-logging. */
  r.get(
    '/scans',
    { schema: { response: { 200: z.array(barcodeScanItem) } } },
    async (req) => {
      const user = await requireUser(req);
      return recentBarcodeScans(db, user.id, 25);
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
      // Your own foods (and reassignments), then USDA Branded by GTIN, then Open Food Facts.
      const result = await lookupBarcode(
        db,
        user.id,
        req.params.code,
        { off, usda, fatsecret },
        await foodSources(db, user.id),
      );
      if (result.status === 'not_found') {
        await recordBarcodeScan(db, user.id, req.params.code, 'not_found', null);
        return reply.status(404).send({ error: 'No product with that barcode.' });
      }
      if (result.status === 'unavailable')
        return reply.status(503).send({ error: result.message });
      if (result.status === 'ok') {
        const allIds = [
          result.food.id,
          ...(result.conflicts?.map((c) => c.food.id) ?? []),
        ];
        const [codes, prefs, photoRows] = await Promise.all([
          barcodesOf(db, user.id, result.food.id, result.food.barcode),
          foodPrefsMap(db, user.id, allIds),
          db
            .select({ foodId: foodPhotos.foodId })
            .from(foodPhotos)
            .where(inArray(foodPhotos.foodId, allIds)),
          recordFoodView(db, user.id, result.food.id),
          recordBarcodeScan(db, user.id, req.params.code, 'ok', result.food.id),
        ]);
        const photoSet = new Set(photoRows.map((p) => p.foodId));
        return {
          status: 'ok' as const,
          food: applyFoodPref(
            { ...result.food, barcodes: codes, hasPhoto: photoSet.has(result.food.id) },
            prefs.get(result.food.id),
          ),
          ...(result.conflicts
            ? {
                conflicts: result.conflicts.map((c) => ({
                  ...c,
                  food: applyFoodPref(
                    { ...c.food, hasPhoto: photoSet.has(c.food.id) },
                    prefs.get(c.food.id),
                  ),
                })),
              }
            : {}),
        };
      }
      await recordBarcodeScan(db, user.id, req.params.code, 'incomplete', null);
      return { status: 'incomplete' as const, prefill: result.prefill };
    },
  );

  /** Reassign or bind a barcode to a specific food for this user. */
  r.put(
    '/barcode/:code',
    {
      schema: {
        params: barcodeParam,
        body: assignBarcodeBody,
        response: { 200: foodResponse, 404: errorResponse },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      const food = await assignBarcodeToFood(
        db,
        user.id,
        req.params.code,
        req.body.foodId,
      );
      if (!food) return reply.status(404).send({ error: 'No such food.' });
      const [prefs, photoRow] = await Promise.all([
        foodPrefsMap(db, user.id, [food.id]),
        db
          .select({ foodId: foodPhotos.foodId })
          .from(foodPhotos)
          .where(eq(foodPhotos.foodId, food.id))
          .limit(1),
        recordFoodView(db, user.id, food.id),
      ]);
      return applyFoodPref(
        { ...food, hasPhoto: photoRow.length > 0 },
        prefs.get(food.id),
      );
    },
  );

  /** Pinned staples + frequency-ranked usuals + strictly-last-logged recents (Phase 14 WS2). */
  r.get(
    '/usuals',
    { schema: { response: { 200: usualsResponse } } },
    async (req) => {
      const user = await requireUser(req);
      return getUsualsAndPinned(db, user.id);
    },
  );

  /** Save drag-and-drop order of pinned staples (Phase 14 WS2). */
  r.put(
    '/pinned/reorder',
    {
      schema: {
        body: reorderPinnedFoodsBody,
        response: { 200: z.object({ ok: z.literal(true) }) },
      },
    },
    async (req) => {
      const user = await requireUser(req);
      await reorderPinnedFoods(db, user.id, req.body.foodIds);
      return { ok: true as const };
    },
  );

  /** Uncapped frequency-ranked curation queue with resumable progress (Phase 14 WS3). */
  r.get(
    '/curation-queue',
    { schema: { response: { 200: curationQueueResponse } } },
    async (req) => {
      const user = await requireUser(req);
      return getCurationQueue(db, user.id);
    },
  );

  /** Gather all icon candidates for a food (Phase 14 WS3). */
  r.get(
    '/:id/icon-candidates',
    {
      schema: {
        params: idParam,
        response: { 200: iconCandidatesResponse, 404: errorResponse },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      const result = await getIconCandidates(db, user.id, req.params.id);
      if (!result) return reply.status(404).send({ error: 'No such food.' });
      return result;
    },
  );

  /** Update per-user display name, pin state, icon override, and/or curation flag (Phase 14 WS2 & WS3). */
  r.patch(
    '/:id/prefs',
    {
      schema: {
        params: idParam,
        body: updateFoodPrefsBody,
        response: { 200: foodResponse, 400: errorResponse, 404: errorResponse },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      let parsedPhoto: { mime: string; dataBase64: string } | null = null;
      if (req.body.photoDataUrl !== undefined) {
        const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(
          req.body.photoDataUrl.trim(),
        );
        if (!m) {
          return reply
            .status(400)
            .send({ error: 'Photo must be a JPEG, PNG, or WebP data URL.' });
        }
        const mime = m[1]!;
        const dataBase64 = m[2]!;
        if (Buffer.byteLength(dataBase64, 'base64') > 200_000) {
          return reply.status(400).send({ error: 'Photo is too large (max 200 KB).' });
        }
        parsedPhoto = { mime, dataBase64 };
      }

      let effectiveOverride = req.body.iconOverride;
      // When the user picks a remote candidate URL, cache it locally into food_photos
      // with isManual=true so it loads fast, works offline, and survives refresh.
      if (!parsedPhoto && effectiveOverride && effectiveOverride.startsWith('url:')) {
        const remoteUrl = effectiveOverride.slice(4);
        const cached = await cacheFoodPhotoFromUrl(
          db,
          req.params.id,
          remoteUrl,
          'BodyTracker/1.0',
          fetch,
          { manual: true },
        );
        if (cached) effectiveOverride = 'photo';
      }

      const updated = await db.transaction(async (tx) => {
        if (parsedPhoto) {
          const [foodRow] = await tx
            .select({ id: foods.id })
            .from(foods)
            .where(eq(foods.id, req.params.id))
            .limit(1);
          if (!foodRow) return null;
          await tx
            .insert(foodPhotos)
            .values({
              foodId: req.params.id,
              mime: parsedPhoto.mime,
              dataBase64: parsedPhoto.dataBase64,
              isManual: true,
              updatedAt: new Date(),
            })
            .onConflictDoUpdate({
              target: foodPhotos.foodId,
              set: {
                mime: parsedPhoto.mime,
                dataBase64: parsedPhoto.dataBase64,
                isManual: true,
                updatedAt: new Date(),
              },
            });
          effectiveOverride = 'photo';
        }
        return updateFoodPrefs(tx, user.id, req.params.id, {
          ...req.body,
          ...(effectiveOverride !== undefined ? { iconOverride: effectiveOverride } : {}),
        });
      });
      if (!updated) return reply.status(404).send({ error: 'No such food.' });

      const [row] = await db
        .select()
        .from(foods)
        .where(eq(foods.id, req.params.id))
        .limit(1);
      if (!row) return reply.status(404).send({ error: 'No such food.' });
      const [hydrated] = await forPicking(db, user.id, [row]);
      const codes = await barcodesOf(db, user.id, row.id, row.barcode);
      return { ...hydrated!, barcodes: codes };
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
      const user = await requireUser(req);
      const [row] = await db
        .select()
        .from(foods)
        .where(eq(foods.id, req.params.id))
        .limit(1);
      if (!row) return reply.status(404).send({ error: 'No such food.' });

      const [servings, codes, prefs, photoRow] = await Promise.all([
        db.select().from(foodServings).where(eq(foodServings.foodId, row.id)),
        barcodesOf(db, user.id, row.id, row.barcode),
        foodPrefsMap(db, user.id, [row.id]),
        db
          .select({ foodId: foodPhotos.foodId })
          .from(foodPhotos)
          .where(eq(foodPhotos.foodId, row.id))
          .limit(1),
      ]);
      return applyFoodPref(
        { ...toFoodResponse(row, servings, codes), hasPhoto: photoRow.length > 0 },
        prefs.get(row.id),
      );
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
        const [servings, codes] = await Promise.all([
          body.servings
            ? tx.select().from(foodServings).where(eq(foodServings.foodId, row.id))
            : Promise.resolve([]),
          barcodesOf(tx, user.id, row.id, row.barcode),
        ]);
        return toFoodResponse(row, servings, codes);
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

      const { servings, barcodes, ...fields } = req.body;
      const updates = Object.fromEntries(
        Object.entries(fields).filter(([k, v]) => v !== undefined && k !== 'barcode'),
      );
      const updatingBarcodes = barcodes !== undefined || fields.barcode !== undefined;

      return db.transaction(async (tx) => {
        let row = Object.keys(updates).length
          ? (
              await tx
                .update(foods)
                .set(updates)
                .where(and(eq(foods.id, existing.id), eq(foods.createdBy, user.id)))
                .returning()
            )[0]
          : existing;
        if (!row) throw new Error('food update returned no row');

        let codes: string[];
        if (updatingBarcodes) {
          const nextCodes =
            barcodes !== undefined
              ? uniqueBarcodes(barcodes)
              : fields.barcode
                ? [fields.barcode]
                : [];
          codes = await setFoodBarcodes(tx, user.id, row.id, nextCodes);
          const [refreshed] = await tx
            .select()
            .from(foods)
            .where(eq(foods.id, row.id))
            .limit(1);
          if (refreshed) row = refreshed;
        } else {
          codes = await barcodesOf(tx, user.id, row.id, row.barcode);
        }

        if (servings) {
          await tx.delete(foodServings).where(eq(foodServings.foodId, row.id));
          if (servings.length > 0) {
            await tx
              .insert(foodServings)
              .values(servings.map((s) => ({ foodId: row.id, ...s })));
          }
        }
        const [current, prefs, photoRow] = await Promise.all([
          tx.select().from(foodServings).where(eq(foodServings.foodId, row.id)),
          foodPrefsMap(db, user.id, [row.id]),
          tx
            .select({ foodId: foodPhotos.foodId })
            .from(foodPhotos)
            .where(eq(foodPhotos.foodId, row.id))
            .limit(1),
        ]);
        return applyFoodPref(
          { ...toFoodResponse(row, current, codes), hasPhoto: photoRow.length > 0 },
          prefs.get(row.id),
        );
      });
    },
  );

  /** Serve a user-uploaded food icon thumbnail (cached aggressively). */
  r.get(
    '/:id/photo',
    { schema: { params: idParam } },
    async (req, reply) => {
      await requireUser(req);
      const [photo] = await db
        .select()
        .from(foodPhotos)
        .where(eq(foodPhotos.foodId, req.params.id))
        .limit(1);
      if (!photo) return reply.status(404).send({ error: 'No photo for this food.' });
      const buf = Buffer.from(photo.dataBase64, 'base64');
      const etag = `"fp-${photo.updatedAt.getTime()}"`;
      if (req.headers['if-none-match'] === etag) {
        return reply.status(304).send();
      }
      return reply
        .header('Content-Type', photo.mime)
        .header('ETag', etag)
        .header('Cache-Control', 'private, max-age=86400')
        .send(buf);
    },
  );

  /** Upload or replace a small resized food icon photo (base64 data URL, <= 200 KB). */
  r.put(
    '/:id/photo',
    {
      schema: {
        params: idParam,
        body: z.object({
          dataUrl: z.string().min(20).max(300_000),
        }),
        response: {
          200: z.object({ ok: z.literal(true) }),
          400: errorResponse,
          404: errorResponse,
        },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      const [food] = await db
        .select({ id: foods.id })
        .from(foods)
        .where(eq(foods.id, req.params.id))
        .limit(1);
      if (!food) return reply.status(404).send({ error: 'Food not found.' });

      const match = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(
        req.body.dataUrl.trim(),
      );
      if (!match) {
        return reply.status(400).send({ error: 'Expected a JPEG, PNG, or WebP data URL.' });
      }
      const mime = match[1] === 'image/jpg' ? 'image/jpeg' : match[1]!;
      const dataBase64 = match[2]!;
      if (Buffer.from(dataBase64, 'base64').byteLength > 200_000) {
        return reply.status(400).send({ error: 'Image is too large (max 200 KB).' });
      }
      await db
        .insert(foodPhotos)
        .values({ foodId: food.id, mime, dataBase64, isManual: true, updatedAt: new Date() })
        .onConflictDoUpdate({
          target: foodPhotos.foodId,
          set: { mime, dataBase64, isManual: true, updatedAt: new Date() },
        });
      await updateFoodPrefs(db, user.id, food.id, { iconOverride: 'photo' });
      return { ok: true as const };
    },
  );

  /** Remove a user-uploaded food icon photo. */
  r.delete(
    '/:id/photo',
    {
      schema: {
        params: idParam,
        response: { 200: z.object({ ok: z.literal(true) }) },
      },
    },
    async (req) => {
      await requireUser(req);
      await db.delete(foodPhotos).where(eq(foodPhotos.foodId, req.params.id));
      return { ok: true as const };
    },
  );
};
