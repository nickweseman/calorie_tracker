import { sql } from 'drizzle-orm';
import type { Database } from '../db/client.ts';
import {
  createDbPackshotCacheStore,
  fetchWalmartImagesDetailed,
  packshotCacheKey,
  type PackshotCacheStore,
} from './walmart.ts';

export interface PrefetchFoodTarget {
  id: string;
  name: string;
  brand: string | null;
  barcode: string;
  logCount: number;
}

export interface PrefetchSummary {
  total: number;
  skippedCached: number;
  fetched: number;
  hits: number;
  misses: number;
  walmartHits: number;
  otherRetailerHits: number;
  rateLimited: boolean;
}

/**
 * List the top N barcoded foods ordered by log frequency (most-logged first).
 * Falls back to `food_barcodes` when `foods.barcode` is null.
 */
export async function listTopBarcodedFoods(
  db: Database,
  limit = 50,
): Promise<PrefetchFoodTarget[]> {
  const rows = await db.execute<{
    id: string;
    name: string;
    brand: string | null;
    barcode: string;
    log_count: number;
  }>(sql`
    SELECT
      f.id,
      f.name,
      f.brand,
      COALESCE(
        NULLIF(TRIM(f.barcode), ''),
        (SELECT fb.barcode FROM food_barcodes fb WHERE fb.food_id = f.id ORDER BY fb.created_at ASC LIMIT 1)
      ) AS barcode,
      COUNT(le.id)::int AS log_count
    FROM foods f
    LEFT JOIN log_entries le ON le.food_id = f.id
    WHERE COALESCE(
      NULLIF(TRIM(f.barcode), ''),
      (SELECT fb.barcode FROM food_barcodes fb WHERE fb.food_id = f.id LIMIT 1)
    ) IS NOT NULL
    GROUP BY f.id, f.name, f.brand, f.barcode
    ORDER BY COUNT(le.id) DESC, f.name ASC
    LIMIT ${limit}
  `);

  return [...rows]
    .filter((r) => Boolean(r.barcode && r.barcode.trim()))
    .map((r) => ({
      id: r.id,
      name: r.name,
      brand: r.brand,
      barcode: r.barcode.trim(),
      logCount: Number(r.log_count ?? 0),
    }));
}

/**
 * Idempotent, resumable background prefetch over top barcoded foods.
 *
 * - Never re-fetches foods that already have a non-expired cached success.
 * - Spaces UPCitemdb requests politely to respect trial tier limits (6 req/min, 100 req/day).
 * - Stops cleanly on HTTP 429 so a subsequent run resumes from remaining foods.
 */
export async function prefetchPackshots(opts: {
  targets: PrefetchFoodTarget[];
  cacheStore: PackshotCacheStore;
  fetchImpl?: typeof fetch;
  /** Spacing between live network requests (ms). Default 10,500ms (~5.7 req/min). */
  requestGapMs?: number;
  /** Optional logger callback for progress lines. */
  log?: (line: string) => void;
}): Promise<PrefetchSummary> {
  const { targets, cacheStore, fetchImpl = fetch } = opts;
  const requestGapMs = opts.requestGapMs ?? 10_500;
  const log = opts.log ?? (() => {});

  const summary: PrefetchSummary = {
    total: targets.length,
    skippedCached: 0,
    fetched: 0,
    hits: 0,
    misses: 0,
    walmartHits: 0,
    otherRetailerHits: 0,
    rateLimited: false,
  };

  for (let i = 0; i < targets.length; i++) {
    const food = targets[i]!;
    const key = packshotCacheKey({
      barcode: food.barcode,
      name: food.name,
      brand: food.brand,
    });

    // Idempotence: never re-fetch cached successes
    const existing = await cacheStore.get(key).catch(() => null);
    if (existing && existing.isHit && existing.candidates.length > 0) {
      summary.skippedCached += 1;
      log(
        `[${i + 1}/${targets.length}] CACHED (${existing.candidates.length}) ${food.brand ? `${food.brand} ` : ''}${food.name} [${food.barcode}]`,
      );
      continue;
    }

    const res = await fetchWalmartImagesDetailed(
      { barcode: food.barcode, name: food.name, brand: food.brand },
      {
        fetchImpl,
        cacheStore,
        skipMemoryCache: true,
        requestGapMs,
      },
    );

    if (res.rateLimited) {
      summary.rateLimited = true;
      log(
        `[${i + 1}/${targets.length}] RATE-LIMITED (HTTP 429) on ${food.brand ? `${food.brand} ` : ''}${food.name} [${food.barcode}] — stopping cleanly; re-run later to resume.`,
      );
      break;
    }

    summary.fetched += 1;
    if (res.candidates.length > 0) {
      summary.hits += 1;
      const hasWalmart = res.candidates.some((c) => c.isWalmart);
      const hasOther = res.candidates.some((c) => !c.isWalmart);
      if (hasWalmart) summary.walmartHits += 1;
      else if (hasOther) summary.otherRetailerHits += 1;
      const sources = [...new Set(res.candidates.map((c) => c.sourceLabel))].join(', ');
      log(
        `[${i + 1}/${targets.length}] HIT (${res.candidates.length}: ${sources}) ${food.brand ? `${food.brand} ` : ''}${food.name} [${food.barcode}]`,
      );
    } else {
      summary.misses += 1;
      log(
        `[${i + 1}/${targets.length}] MISS ${food.brand ? `${food.brand} ` : ''}${food.name} [${food.barcode}]`,
      );
    }
  }

  return summary;
}

/** Convenience entry point that loads top barcoded foods from PostgreSQL and runs prefetch. */
export async function prefetchTopBarcodedFoodsFromDb(
  db: Database,
  opts?: {
    limit?: number;
    requestGapMs?: number;
    fetchImpl?: typeof fetch;
    log?: (line: string) => void;
  },
): Promise<PrefetchSummary> {
  const targets = await listTopBarcodedFoods(db, opts?.limit ?? 50);
  const cacheStore = createDbPackshotCacheStore(db);
  return prefetchPackshots({
    targets,
    cacheStore,
    fetchImpl: opts?.fetchImpl,
    requestGapMs: opts?.requestGapMs,
    log: opts?.log,
  });
}
