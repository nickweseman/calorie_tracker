import {
  CURATED_GENERIC_ICONS,
  foodBestImageUrl,
  isGenericFood,
  matchCuratedGenericIcon,
  type CurationQueueResponse,
  type FoodAttributes,
  type FoodResponse,
  type IconCandidate,
  type IconCandidatesResponse,
  type UpdateFoodPrefsBody,
  type UsualsResponse,
} from '@eats/shared';
import { and, asc, eq, inArray, isNotNull, or, sql } from 'drizzle-orm';
import type { Database } from '../db/client.ts';
type Executor = Database | Parameters<Parameters<Database['transaction']>[0]>[0];
import { foodBarcodes, foodPhotos, foods, userFoodPrefs } from '../db/schema.ts';
import { TtlCache } from './external.ts';
import type { FatSecretClient } from './fatsecret.ts';
import { forPicking, recentFoods, SHARED_SOURCES, visibleTo } from './foods.ts';
import { fetchOffImagesByBarcode, fetchOffImagesBySearch } from './icons.ts';
import {
  analyzePhotoHeuristics,
  hammingDistance,
  type PhotoHeuristics,
} from './photoNormalize.ts';
import {
  createDbPackshotCacheStore,
  fetchWalmartImages,
  type PackshotCacheStore,
} from './walmart.ts';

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
 * Uncapped curation queue over ALL foods visible to the user (logged, opened-from-search,
 * barcode-scanned, custom, barcode-reassigned).
 * Ordering:
 *   1. Logged foods first (frequency desc, recency tiebreak) — unpolished then polished
 *   2. Never-logged cached/own foods (most recently cached/created first) — unpolished then polished
 * Progress counts ("X polished") cover the full queue.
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
          and(eq(foods.source, 'custom'), eq(foods.createdBy, userId)),
          inArray(foods.source, SHARED_SOURCES),
        ),
      ),
    )
    .orderBy(
      sql`case when coalesce(freq.cnt, 0) > 0 then 0 else 1 end asc`,
      sql`coalesce(freq.cnt, 0) desc`,
      sql`freq.last_at desc nulls last`,
      sql`coalesce(${foods.offFetchedAt}, ${foods.createdAt}) desc`,
      sql`${foods.createdAt} desc`,
      asc(foods.name),
    );

  const hydrated = await forPicking(
    db,
    userId,
    rows.map((r) => r.food),
  );
  const countById = new Map(rows.map((r) => [r.food.id, Number(r.logCount)]));
  const withCounts = hydrated.map((f) => ({
    ...f,
    logCount: countById.get(f.id) ?? 0,
  }));

  // Logged group first, then never-logged group; polished sink to bottom within each group.
  const logged = withCounts.filter((f) => f.logCount > 0);
  const neverLogged = withCounts.filter((f) => f.logCount === 0);
  const sortPolishedLast = <T extends { curatedAt?: string | null }>(list: T[]): T[] => [
    ...list.filter((f) => !f.curatedAt),
    ...list.filter((f) => Boolean(f.curatedAt)),
  ];
  const items = [...sortPolishedLast(logged), ...sortPolishedLast(neverLogged)];
  const polishedCount = items.filter((f) => Boolean(f.curatedAt)).length;

  return {
    total: items.length,
    polished: polishedCount,
    items,
  };
}

/* ------------------------------------------- Phase 15 WS1 candidate pool --- */

const MAX_TOTAL_CANDIDATES = 12;
const DHASH_DUPLICATE_THRESHOLD = 6;
const ANALYSIS_FETCH_TIMEOUT_MS = 4_500;
const ANALYSIS_MAX_BYTES = 2_000_000;
const CANDIDATES_CACHE_TTL_MS = 5 * 60_000; // 5 minutes

const iconCandidatesCache = new TtlCache<IconCandidatesResponse>(CANDIDATES_CACHE_TTL_MS);

/** Invalidate cached icon candidates for a food after prefs/photo changes. */
export function invalidateIconCandidatesCache(foodId: string): void {
  // Clear matching foodId keys by recreating only if needed — TtlCache is small per-user.
  // Since TtlCache only has get/set, store a generation counter per foodId.
  const nextGen = (candidateCacheGen.get(foodId) ?? 0) + 1;
  candidateCacheGen.set(foodId, nextGen);
}
const candidateCacheGen = new Map<string, number>();

interface InternalCandidate extends IconCandidate {
  /** Base priority bias for tie-breaking when heuristic scores are close. */
  sourceBias: number;
  /** Optional preloaded buffer (for local food_photos). */
  buffer?: Buffer;
  heuristics?: PhotoHeuristics | null;
}

function normalizeUrlKey(url: string): string {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    let pathname = u.pathname;
    // Open Food Facts serves the same image at .100.jpg / .200.jpg / .400.jpg / .full.jpg
    if (host.endsWith('openfoodfacts.org')) {
      pathname = pathname.replace(/\.(100|200|400|full)\.(jpg|jpeg|png|webp)$/i, '');
    }
    return `${host}${pathname}`;
  } catch {
    return url.trim().toLowerCase();
  }
}

function sourceShortTag(source: IconCandidate['source']): string | null {
  if (source === 'fatsecret' || source === 'fatsecret_sibling') return 'FatSecret';
  if (source === 'walmart') return 'Walmart';
  if (source === 'retailer') return 'Retailer';
  if (source === 'off_upc' || source === 'off_search') return 'OFF';
  return null;
}

function candidateScore(c: InternalCandidate): number {
  return (c.heuristics?.rankScore ?? 35) + c.sourceBias;
}

async function fetchImageBufferForAnalysis(
  url: string,
  fetchImpl: typeof fetch,
): Promise<Buffer | null> {
  if (!/^https?:\/\//i.test(url)) return null;
  try {
    const res = await fetchImpl(url, {
      headers: { 'User-Agent': 'BodyTracker/1.0' },
      signal: AbortSignal.timeout(ANALYSIS_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const ct = (res.headers.get('content-type') ?? '').toLowerCase();
    if (!ct.startsWith('image/')) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength < 500 || buf.byteLength > ANALYSIS_MAX_BYTES) return null;
    return buf;
  } catch {
    return null;
  }
}

export interface BuildIconCandidatesInput {
  food: {
    id: string;
    name: string;
    brand: string | null;
    barcode: string | null;
    source: string;
    attributes?: FoodAttributes | null;
  };
  currentOverride: string | null;
  storedPhoto?: {
    buffer: Buffer;
    isManual: boolean;
    hasOriginal: boolean;
    version?: number;
  } | null;
  fatsecret?: Pick<FatSecretClient, 'search'> | null;
  fetchImpl?: typeof fetch;
  packshotCacheStore?: PackshotCacheStore | null;
  analyzePhoto?: (buf: Buffer) => Promise<PhotoHeuristics>;
}

/**
 * Aggregate, perceptually deduplicate, and heuristically rank icon candidates
 * across all Phase 15 sources:
 *   - Current / uploaded photo
 *   - Food's own FatSecret / OFF attribute image (large size preferred)
 *   - FatSecret sibling search (large size preferred)
 *   - Walmart pack shots (UPC then brand+name)
 *   - Open Food Facts exact-UPC multi-image + top ~8 name-search images
 *   - Curated generic flat illustrations
 *
 * Pure / injectable so unit tests can verify dedupe, ranking, and source labels
 * with fixture responses.
 */
export async function buildIconCandidates(
  input: BuildIconCandidatesInput,
): Promise<IconCandidatesResponse> {
  const { food, currentOverride, storedPhoto } = input;
  const fetchImpl = input.fetchImpl ?? fetch;
  const analyze = input.analyzePhoto ?? analyzePhotoHeuristics;
  const genericFood = isGenericFood(food.name, food.brand);

  const rawPhotos: InternalCandidate[] = [];
  const seenUrlKeys = new Set<string>();

  const pushPhoto = (c: InternalCandidate) => {
    const key = normalizeUrlKey(c.url);
    if (seenUrlKeys.has(key)) {
      // If we already have the uploaded photo and the same source URL arrives, enrich its label.
      const existing = rawPhotos.find((x) => normalizeUrlKey(x.url) === key);
      if (existing && existing.source === 'uploaded' && !existing.label.includes(c.label)) {
        existing.label = `${existing.label} · ${c.label}`;
      }
      return;
    }
    seenUrlKeys.add(key);
    rawPhotos.push(c);
  };

  const attrUrl = foodBestImageUrl(food.attributes);
  const attrIsOff = Boolean(attrUrl && /openfoodfacts\.org/i.test(attrUrl));
  const attrIsFs = Boolean(attrUrl && !attrIsOff && food.source === 'fatsecret');

  // 1. Current / uploaded local photo
  if (storedPhoto) {
    const localUrl = `/api/foods/${food.id}/photo${storedPhoto.version ? `?v=${storedPhoto.version}` : ''}`;
    const cachedSourceTag =
      !storedPhoto.isManual && attrUrl
        ? attrIsFs
          ? ' · FatSecret'
          : attrIsOff
            ? ' · OFF'
            : ''
        : '';
    rawPhotos.push({
      id: 'uploaded',
      source: 'uploaded',
      label: storedPhoto.isManual ? 'Your photo' : `Current photo${cachedSourceTag}`,
      url: localUrl,
      iconOverride: 'photo',
      croppable: true,
      sourceBias: storedPhoto.isManual ? 20 : 8,
      buffer: storedPhoto.buffer,
    });
    seenUrlKeys.add(normalizeUrlKey(localUrl));
    // Auto-cached food_photos is a local copy of attrUrl (and any OFF size variant of it):
    // mark its normalized URL key seen immediately so identical tiles never appear twice.
    if (!storedPhoto.isManual && attrUrl) {
      seenUrlKeys.add(normalizeUrlKey(attrUrl));
    }
  }

  // 2. Food's own attribute image (large -> medium -> thumb), labeled by actual host
  if (attrUrl) {
    pushPhoto({
      id: 'attr',
      source: attrIsFs ? 'fatsecret' : 'off_upc',
      label: attrIsFs
        ? `FatSecret · ${food.name}`
        : attrIsOff || food.source === 'off'
          ? `OFF · ${food.name}`
          : `Source · ${food.name}`,
      matchedName: food.name,
      url: attrUrl,
      iconOverride: `url:${attrUrl}`,
      croppable: true,
      sourceBias: attrIsFs ? 12 : 10,
    });
  }

  // 3. Concurrently query FatSecret siblings, Walmart pack shots, OFF exact UPC multi-image, OFF search
  const siblingQuery = [food.brand, food.name].filter(Boolean).join(' ').trim();
  const [fsSiblings, walmartHits, offUpcHits, offSearchHits] = await Promise.all([
    input.fatsecret && siblingQuery.length >= 2
      ? input.fatsecret.search(siblingQuery, 10).catch(() => [])
      : Promise.resolve([]),
    fetchWalmartImages(
      { barcode: food.barcode, name: food.name, brand: food.brand },
      fetchImpl,
      input.packshotCacheStore ?? null,
    ).catch(() => []),
    food.barcode
      ? fetchOffImagesByBarcode(food.barcode, 'BodyTracker/1.0', fetchImpl).catch(() => [])
      : Promise.resolve([]),
    fetchOffImagesBySearch(food.name, food.brand, 8, 'BodyTracker/1.0', fetchImpl).catch(
      () => [],
    ),
  ]);

  // 3a. Walmart & UPCitemdb retailer pack shots (Walmart CDN 400px white-bg ranked first)
  walmartHits.forEach((hit, i) => {
    const isWalmart = hit.isWalmart;
    const sourceLabel = isWalmart ? 'Walmart' : hit.sourceLabel || 'UPCitemdb';
    pushPhoto({
      id: isWalmart ? `walmart_${i}` : `retailer_${i}`,
      source: isWalmart ? 'walmart' : 'retailer',
      label: `${sourceLabel} · ${hit.matchedName}`,
      matchedName: hit.matchedName,
      url: hit.url,
      iconOverride: `url:${hit.url}`,
      croppable: true,
      sourceBias: isWalmart ? (hit.byUpc ? 18 : 14) : hit.byUpc ? 11 : 7,
      ...(hit.byUpc ? {} : { warning: 'Name match — verify product' }),
    });
  });

  // 3b. FatSecret siblings (always prefer large image)
  let fsIdx = 0;
  for (const hit of fsSiblings) {
    const imgUrl = foodBestImageUrl(hit.attributes);
    if (!imgUrl) continue;
    pushPhoto({
      id: `fs_sib_${fsIdx++}`,
      source: 'fatsecret_sibling',
      label: `FatSecret · ${hit.name}`,
      matchedName: hit.name,
      url: imgUrl,
      iconOverride: `url:${imgUrl}`,
      croppable: true,
      sourceBias: genericFood ? 2 : 10,
    });
    if (fsIdx >= 6) break;
  }

  // 3c. OFF exact-UPC multi-image
  offUpcHits.forEach((hit, i) => {
    pushPhoto({
      id: `off_upc_${i}`,
      source: 'off_upc',
      label: `OFF · ${hit.matchedName}${hit.label ? ` (${hit.label})` : ''}`,
      matchedName: hit.matchedName,
      url: hit.url,
      iconOverride: `url:${hit.url}`,
      croppable: true,
      sourceBias: 15 - i,
    });
  });

  // 3d. OFF name search (top ~8 strong-overlap results, flagged as name-matched)
  offSearchHits.forEach((hit, i) => {
    pushPhoto({
      id: `off_search_${i}`,
      source: 'off_search',
      label: `OFF · ${hit.matchedName}`,
      matchedName: hit.matchedName,
      url: hit.url,
      iconOverride: `url:${hit.url}`,
      warning: 'Name match — verify product',
      croppable: true,
      sourceBias: genericFood ? 0 : 4,
    });
  });

  // 4. Analyze heuristics + dHash in bounded concurrency (6) so we can dedupe visually identical
  //    images (e.g. Current cached photo vs FatSecret photo) and rank clean pack shots first.
  const dropBroken = new Set<string>();
  const CONCURRENCY = 6;
  let cursor = 0;
  async function analyzeWorker() {
    while (cursor < rawPhotos.length) {
      const item = rawPhotos[cursor++]!;
      try {
        if (item.buffer) {
          item.heuristics = await analyze(item.buffer);
        } else {
          const buf = await fetchImageBufferForAnalysis(item.url, fetchImpl);
          if (buf) {
            item.heuristics = await analyze(buf);
          } else {
            item.heuristics = null;
            // Drop dead/403/404/non-image remote candidates so Polish never shows broken "?" tiles
            if (/^https?:\/\//i.test(item.url)) {
              dropBroken.add(item.id);
            }
          }
        }
      } catch {
        item.heuristics = null;
        if (!item.buffer && /^https?:\/\//i.test(item.url)) {
          dropBroken.add(item.id);
        }
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, rawPhotos.length) }, analyzeWorker),
  );

  const livePhotos = rawPhotos.filter((c) => !dropBroken.has(c.id));

  // 5. Perceptual-hash deduplication: collapse near-identical images (Hamming distance <= 6).
  //    Keep the BEST candidate (higher score), while preserving 'uploaded' (Current) identity.
  const dedupedPhotos: InternalCandidate[] = [];
  for (const cand of livePhotos) {
    const h = cand.heuristics?.dHash;
    let dupIdx = -1;
    if (h !== undefined) {
      dupIdx = dedupedPhotos.findIndex(
        (existing) =>
          existing.heuristics?.dHash !== undefined &&
          hammingDistance(existing.heuristics.dHash, h) <= DHASH_DUPLICATE_THRESHOLD,
      );
    }
    if (dupIdx >= 0) {
      const existing = dedupedPhotos[dupIdx]!;
      const existingIsUploaded = existing.source === 'uploaded';
      const candIsUploaded = cand.source === 'uploaded';

      // Keep uploaded candidate if either is uploaded; otherwise keep whichever scores higher.
      const keepExisting =
        existingIsUploaded || (!candIsUploaded && candidateScore(existing) >= candidateScore(cand));
      const winner = keepExisting ? existing : cand;
      const loser = keepExisting ? cand : existing;

      const loserTag = sourceShortTag(loser.source);
      if (loserTag && !winner.label.toLowerCase().includes(loserTag.toLowerCase())) {
        winner.label = `${winner.label} · ${loserTag}`;
      }
      if (
        loser.heuristics &&
        (!winner.heuristics || loser.heuristics.rankScore > winner.heuristics.rankScore)
      ) {
        winner.heuristics = loser.heuristics;
      }
      dedupedPhotos[dupIdx] = winner;
      continue;
    }
    dedupedPhotos.push(cand);
  }

  // 6. Rank photo candidates: clean white-background pack shots first, hand/clutter last.
  //    Ranking only — nothing is auto-rejected.
  dedupedPhotos.sort((a, b) => {
    if (a.source === 'uploaded' && storedPhoto?.isManual) return -1;
    if (b.source === 'uploaded' && storedPhoto?.isManual) return 1;
    return candidateScore(b) - candidateScore(a);
  });

  // 7. Curated generic candidate (ONLY when a real match exists — never inject arbitrary unrelated generics).
  const matchedGeneric = matchCuratedGenericIcon(food.name, food.brand, food.attributes);
  const genericCandidate: IconCandidate | null = matchedGeneric
    ? {
        id: `generic:${matchedGeneric.slug}`,
        source: 'generic',
        label: `Generic · ${matchedGeneric.label}`,
        matchedName: matchedGeneric.label,
        url: matchedGeneric.dataUrl,
        iconOverride: `generic:${matchedGeneric.slug}`,
        croppable: false,
      }
    : null;

  // 8. Generic-vs-photo ordering:
  //    For generic unbranded foods without an exact barcode, curated generic ranks ahead of
  //    auto-cached/search-matched photos; manual photo, exact-UPC, and Walmart still win first.
  const photoPublic: IconCandidate[] = dedupedPhotos.map(
    ({ sourceBias: _b, buffer: _buf, heuristics: _h, ...rest }) => rest,
  );

  const genericWinsDefault = Boolean(
    genericFood && matchedGeneric && !food.barcode && !storedPhoto?.isManual,
  );

  let ordered: IconCandidate[];
  if (genericFood && genericCandidate) {
    const manualOrExact = photoPublic.filter(
      (c) =>
        (c.source === 'uploaded' && storedPhoto?.isManual) ||
        c.source === 'walmart' ||
        c.source === 'off_upc',
    );
    const otherPhotos = photoPublic.filter((c) => !manualOrExact.includes(c));
    ordered = [...manualOrExact, genericCandidate, ...otherPhotos];
  } else {
    ordered = genericCandidate ? [...photoPublic, genericCandidate] : [...photoPublic];
  }

  // 9. Explicitly mark the currently active candidate (`isCurrent: true`) BEFORE applying the total cap.
  const hasPhoto = Boolean(storedPhoto);
  let markedCurrent = false;
  for (const c of ordered) {
    if (currentOverride) {
      if (c.iconOverride === currentOverride) {
        c.isCurrent = true;
        markedCurrent = true;
        break;
      }
    } else if (storedPhoto?.isManual && c.iconOverride === 'photo') {
      c.isCurrent = true;
      markedCurrent = true;
      break;
    } else if (genericWinsDefault && c.source === 'generic') {
      c.isCurrent = true;
      markedCurrent = true;
      break;
    } else if (!genericWinsDefault && hasPhoto && c.iconOverride === 'photo') {
      c.isCurrent = true;
      markedCurrent = true;
      break;
    } else if (!hasPhoto && attrUrl && c.iconOverride === `url:${attrUrl}`) {
      c.isCurrent = true;
      markedCurrent = true;
      break;
    }
  }
  if (!markedCurrent && !currentOverride && !hasPhoto && genericCandidate) {
    const gen = ordered.find((c) => c.iconOverride === genericCandidate.iconOverride);
    if (gen) gen.isCurrent = true;
  }

  // 10. Apply total cap (<= 12 tiles total) while guaranteeing the `isCurrent` candidate survives!
  let finalCandidates = ordered.slice(0, MAX_TOTAL_CANDIDATES);
  const currentIdx = ordered.findIndex((c) => c.isCurrent);
  if (currentIdx >= MAX_TOTAL_CANDIDATES) {
    finalCandidates = [
      ...ordered.slice(0, MAX_TOTAL_CANDIDATES - 1),
      ordered[currentIdx]!,
    ];
  }

  return {
    currentOverride,
    hasPhoto,
    hasOriginalPhoto: Boolean(storedPhoto?.hasOriginal),
    candidates: finalCandidates,
  };
}

/**
 * Gather all icon candidates for a food (Phase 15 WS1, with 5-minute server cache).
 */
export async function getIconCandidates(
  db: Database,
  userId: string,
  foodId: string,
  opts?: { fatsecret?: Pick<FatSecretClient, 'search'> | null; fetchImpl?: typeof fetch },
): Promise<IconCandidatesResponse | null> {
  const gen = candidateCacheGen.get(foodId) ?? 0;
  const cacheKey = `${userId}:${foodId}:${gen}`;
  if (!opts?.fetchImpl) {
    const cached = iconCandidatesCache.get(cacheKey);
    if (cached) return cached;
  }

  const [food] = await db.select().from(foods).where(eq(foods.id, foodId)).limit(1);
  if (!food) return null;

  const [prefRows, photoRows, barcodeRows] = await Promise.all([
    db
      .select()
      .from(userFoodPrefs)
      .where(and(eq(userFoodPrefs.userId, userId), eq(userFoodPrefs.foodId, foodId)))
      .limit(1),
    db
      .select({
        foodId: foodPhotos.foodId,
        isManual: foodPhotos.isManual,
        updatedAt: foodPhotos.updatedAt,
        dataBase64: foodPhotos.dataBase64,
        originalDataBase64: foodPhotos.originalDataBase64,
      })
      .from(foodPhotos)
      .where(eq(foodPhotos.foodId, foodId))
      .limit(1),
    food.barcode?.trim()
      ? Promise.resolve([])
      : db
          .select({ barcode: foodBarcodes.barcode })
          .from(foodBarcodes)
          .where(eq(foodBarcodes.foodId, foodId))
          .orderBy(asc(foodBarcodes.createdAt))
          .limit(1),
  ]);

  const pref = prefRows[0];
  const photoRow = photoRows[0];
  const effectiveBarcode = food.barcode?.trim() || barcodeRows[0]?.barcode?.trim() || null;

  const result = await buildIconCandidates({
    food: { ...food, barcode: effectiveBarcode },
    currentOverride: pref?.iconOverride ?? null,
    storedPhoto: photoRow
      ? {
          buffer: Buffer.from(photoRow.dataBase64, 'base64'),
          isManual: photoRow.isManual === true,
          hasOriginal: Boolean(photoRow.originalDataBase64),
          version: photoRow.updatedAt.getTime(),
        }
      : null,
    fatsecret: opts?.fatsecret ?? null,
    fetchImpl: opts?.fetchImpl,
    packshotCacheStore: opts?.fetchImpl ? null : createDbPackshotCacheStore(db),
  });

  if (!opts?.fetchImpl) {
    iconCandidatesCache.set(cacheKey, result, CANDIDATES_CACHE_TTL_MS);
  }
  return result;
}
