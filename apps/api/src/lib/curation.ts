import {
  CURATED_GENERIC_ICONS,
  foodThumbUrl,
  matchCuratedGenericIcon,
  type CurationQueueResponse,
  type FoodResponse,
  type IconCandidate,
  type IconCandidatesResponse,
  type UpdateFoodPrefsBody,
  type UsualsResponse,
} from '@eats/shared';
import { and, asc, desc, eq, inArray, isNotNull, or, sql } from 'drizzle-orm';
import type { Database } from '../db/client.ts';
type Executor = Database | Parameters<Parameters<Database['transaction']>[0]>[0];
import { foodPhotos, foods, logEntries, userFoodPrefs } from '../db/schema.ts';
import { forPicking, recentFoods, visibleTo } from './foods.ts';
import { fetchOffImageByBarcode, fetchOffImageBySearch } from './icons.ts';

export type FoodPrefRow = typeof userFoodPrefs.$inferSelect;

/** Load per-user food preferences (displayName, pinnedOrder, iconOverride, curatedAt) for a batch of foods. */
export async function foodPrefsMap(
  db: Database,
  userId: string,
  foodIds: string[],
): Promise<Map<string, FoodPrefRow>> {
  if (foodIds.length === 0) return new Map();
  const rows = await db
    .select()
    .from(userFoodPrefs)
    .where(and(eq(userFoodPrefs.userId, userId), inArray(userFoodPrefs.foodId, foodIds)));
  return new Map(rows.map((r) => [r.foodId, r]));
}

/** Apply per-user display name, pin order, icon override, and curation timestamp onto a FoodResponse. */
export function applyFoodPref(food: FoodResponse, pref: FoodPrefRow | undefined): FoodResponse {
  if (!pref) return food;
  const customName = pref.displayName?.trim() || null;
  return {
    ...food,
    name: customName ?? food.name,
    originalName: customName && customName !== food.name ? food.name : null,
    pinnedOrder: pref.pinnedOrder ?? null,
    iconOverride: pref.iconOverride ?? null,
    curatedAt: pref.curatedAt ? pref.curatedAt.toISOString() : null,
  };
}

/** Update per-user display name, pin state, icon override, and/or curation flag for any food. */
export async function updateFoodPrefs(
  db: Executor,
  userId: string,
  foodId: string,
  body: UpdateFoodPrefsBody,
): Promise<FoodPrefRow | null> {
  const [exists] = await db
    .select({ id: foods.id })
    .from(foods)
    .where(eq(foods.id, foodId))
    .limit(1);
  if (!exists) return null;

  const [existing] = await db
    .select()
    .from(userFoodPrefs)
    .where(and(eq(userFoodPrefs.userId, userId), eq(userFoodPrefs.foodId, foodId)))
    .limit(1);

  let nextPinnedOrder = existing?.pinnedOrder ?? null;
  if (body.pinned === true && nextPinnedOrder === null) {
    const [maxRow] = await db
      .select({ maxOrder: sql<number | null>`max(${userFoodPrefs.pinnedOrder})` })
      .from(userFoodPrefs)
      .where(and(eq(userFoodPrefs.userId, userId), isNotNull(userFoodPrefs.pinnedOrder)));
    nextPinnedOrder = (maxRow?.maxOrder ?? -1) + 1;
  } else if (body.pinned === false) {
    nextPinnedOrder = null;
  }

  const nextDisplayName =
    body.displayName === undefined
      ? (existing?.displayName ?? null)
      : body.displayName?.trim() || null;

  const nextIconOverride =
    body.iconOverride === undefined
      ? (existing?.iconOverride ?? null)
      : body.iconOverride?.trim() || null;

  const nextCuratedAt =
    body.curated === undefined
      ? (existing?.curatedAt ?? null)
      : body.curated
        ? new Date()
        : null;

  const [row] = await db
    .insert(userFoodPrefs)
    .values({
      userId,
      foodId,
      displayName: nextDisplayName,
      pinnedOrder: nextPinnedOrder,
      iconOverride: nextIconOverride,
      curatedAt: nextCuratedAt,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [userFoodPrefs.userId, userFoodPrefs.foodId],
      set: {
        displayName: nextDisplayName,
        pinnedOrder: nextPinnedOrder,
        iconOverride: nextIconOverride,
        curatedAt: nextCuratedAt,
        updatedAt: new Date(),
      },
    })
    .returning();

  return row ?? null;
}

/** Persist a new drag-and-drop order for pinned staples. */
export async function reorderPinnedFoods(
  db: Database,
  userId: string,
  foodIds: string[],
): Promise<void> {
  await db.transaction(async (tx) => {
    for (let i = 0; i < foodIds.length; i++) {
      const foodId = foodIds[i]!;
      await tx
        .insert(userFoodPrefs)
        .values({
          userId,
          foodId,
          pinnedOrder: i,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [userFoodPrefs.userId, userFoodPrefs.foodId],
          set: { pinnedOrder: i, updatedAt: new Date() },
        });
    }
  });
}

const USUALS_LOOKBACK_DAYS = 180;

/**
 * Add-screen usuals payload (Phase 14 WS2):
 *  - pinned: user-pinned staples in fixed drag-reordered positions
 *  - usuals: unpinned foods ranked by log frequency (recency tiebreak)
 *  - recents: strictly last-logged-first (preserves banana regression)
 */
export async function getUsualsAndPinned(
  db: Database,
  userId: string,
): Promise<UsualsResponse> {
  const [pinnedRows, freqRows, recentRows] = await Promise.all([
    db
      .select({ food: foods, pinnedOrder: userFoodPrefs.pinnedOrder })
      .from(userFoodPrefs)
      .innerJoin(foods, eq(foods.id, userFoodPrefs.foodId))
      .where(
        and(
          eq(userFoodPrefs.userId, userId),
          isNotNull(userFoodPrefs.pinnedOrder),
          visibleTo(userId),
        ),
      )
      .orderBy(asc(userFoodPrefs.pinnedOrder), asc(userFoodPrefs.updatedAt)),
    db
      .select({
        food: foods,
        logCount: sql<number>`freq.cnt::int`,
      })
      .from(foods)
      .innerJoin(
        sql`(
          select
            food_id,
            count(*)::int as cnt,
            max(created_at) as last_at
          from log_entries
          where user_id = ${userId}
            and logged_on >= current_date - ${USUALS_LOOKBACK_DAYS}::int
          group by food_id
        ) freq`,
        sql`freq.food_id = ${foods.id}`,
      )
      .where(visibleTo(userId))
      .orderBy(sql`freq.cnt desc, freq.last_at desc`)
      .limit(80),
    recentFoods(db, userId, 50),
  ]);

  const pinnedIds = new Set(pinnedRows.map((r) => r.food.id));
  const unpinnedFreq = freqRows.filter((r) => !pinnedIds.has(r.food.id)).slice(0, 50);

  const [pinned, usualsHydrated, recents] = await Promise.all([
    forPicking(
      db,
      userId,
      pinnedRows.map((r) => r.food),
    ),
    forPicking(
      db,
      userId,
      unpinnedFreq.map((r) => r.food),
    ),
    forPicking(db, userId, recentRows),
  ]);

  const countById = new Map(unpinnedFreq.map((r) => [r.food.id, Number(r.logCount)]));
  const usuals = usualsHydrated.map((f) => ({
    ...f,
    logCount: countById.get(f.id) ?? 0,
  }));

  return { pinned, usuals, recents };
}

/**
 * Uncapped frequency-ranked curation queue (Phase 14 WS3) over all visible
 * foods the user has logged or created, with resumable "X polished" progress.
 */
export async function getCurationQueue(
  db: Database,
  userId: string,
): Promise<CurationQueueResponse> {
  const rows = await db
    .select({
      food: foods,
      logCount: sql<number>`coalesce(freq.cnt, 0)::int`,
      lastAt: sql<string | null>`freq.last_at::text`,
    })
    .from(foods)
    .leftJoin(
      sql`(
        select
          food_id,
          count(*)::int as cnt,
          max(created_at) as last_at
        from log_entries
        where user_id = ${userId}
        group by food_id
      ) freq`,
      sql`freq.food_id = ${foods.id}`,
    )
    .where(
      and(
        visibleTo(userId),
        or(
          sql`coalesce(freq.cnt, 0) > 0`,
          and(eq(foods.source, 'custom'), eq(foods.createdBy, userId)),
        ),
      ),
    )
    .orderBy(sql`coalesce(freq.cnt, 0) desc, freq.last_at desc nulls last`, asc(foods.name));

  const hydrated = await forPicking(
    db,
    userId,
    rows.map((r) => r.food),
  );
  const countById = new Map(rows.map((r) => [r.food.id, Number(r.logCount)]));
  const items = hydrated.map((f) => ({
    ...f,
    logCount: countById.get(f.id) ?? 0,
  }));
  const polished = items.filter((f) => Boolean(f.curatedAt)).length;

  return {
    total: items.length,
    polished,
    items,
  };
}

/**
 * Gather all icon candidates for a food (Phase 14 WS3):
 * uploaded/cached photo, FatSecret/attributes photo, exact-UPC OFF photo,
 * name-matched OFF photo (flagged), and curated generic illustration(s).
 */
export async function getIconCandidates(
  db: Database,
  userId: string,
  foodId: string,
): Promise<IconCandidatesResponse | null> {
  const [food] = await db.select().from(foods).where(eq(foods.id, foodId)).limit(1);
  if (!food) return null;

  const [prefRows, photoRows] = await Promise.all([
    db
      .select()
      .from(userFoodPrefs)
      .where(and(eq(userFoodPrefs.userId, userId), eq(userFoodPrefs.foodId, foodId)))
      .limit(1),
    db
      .select({ foodId: foodPhotos.foodId, isManual: foodPhotos.isManual })
      .from(foodPhotos)
      .where(eq(foodPhotos.foodId, foodId))
      .limit(1),
  ]);

  const pref = prefRows[0];
  const hasPhoto = photoRows.length > 0;
  const isManualPhoto = photoRows[0]?.isManual === true;
  const candidates: IconCandidate[] = [];
  const seenUrls = new Set<string>();
  const attrUrl = foodThumbUrl(food.attributes);

  if (hasPhoto) {
    const url = `/api/foods/${food.id}/photo`;
    candidates.push({
      id: 'uploaded',
      source: 'uploaded',
      label: isManualPhoto ? 'Your uploaded photo' : 'Current photo',
      url,
      iconOverride: 'photo',
    });
    seenUrls.add(url);
    // If food_photos is an auto-cached copy of attributes.images, don't show the identical image twice.
    if (!isManualPhoto && attrUrl) {
      seenUrls.add(attrUrl);
    }
  }

  if (attrUrl && !seenUrls.has(attrUrl)) {
    seenUrls.add(attrUrl);
    candidates.push({
      id: 'attr',
      source: food.source === 'fatsecret' ? 'fatsecret' : 'off_upc',
      label:
        food.source === 'fatsecret'
          ? 'FatSecret photo'
          : food.source === 'off'
            ? 'Open Food Facts'
            : 'Source photo',
      url: attrUrl,
      iconOverride: `url:${attrUrl}`,
    });
  }

  const [upcUrl, searchHit] = await Promise.all([
    food.barcode ? fetchOffImageByBarcode(food.barcode).catch(() => null) : Promise.resolve(null),
    fetchOffImageBySearch(food.name, food.brand).catch(() => null),
  ]);

  if (upcUrl && !seenUrls.has(upcUrl)) {
    seenUrls.add(upcUrl);
    candidates.push({
      id: 'off_upc',
      source: 'off_upc',
      label: 'Open Food Facts (UPC match)',
      url: upcUrl,
      iconOverride: `url:${upcUrl}`,
    });
  }

  if (searchHit && !seenUrls.has(searchHit.url)) {
    seenUrls.add(searchHit.url);
    candidates.push({
      id: 'off_search',
      source: 'off_search',
      label: `OFF search: ${searchHit.matchedName}`,
      url: searchHit.url,
      iconOverride: `url:${searchHit.url}`,
      warning: 'Name match — verify product',
    });
  }

  const matchedGeneric = matchCuratedGenericIcon(food.name, food.brand, food.attributes);
  if (matchedGeneric) {
    candidates.push({
      id: `generic:${matchedGeneric.slug}`,
      source: 'generic',
      label: `Generic: ${matchedGeneric.label}`,
      url: matchedGeneric.dataUrl,
      iconOverride: `generic:${matchedGeneric.slug}`,
    });
  } else {
    // Offer a few top generics as quick picks even if name didn't match directly.
    for (const g of CURATED_GENERIC_ICONS.slice(0, 4)) {
      candidates.push({
        id: `generic:${g.slug}`,
        source: 'generic',
        label: `Generic: ${g.label}`,
        url: g.dataUrl,
        iconOverride: `generic:${g.slug}`,
      });
    }
  }

  return {
    currentOverride: pref?.iconOverride ?? null,
    hasPhoto,
    candidates,
  };
}
