import '../tz.ts';
import { createDb } from '../db/client.ts';
import { runMigrations } from '../db/migrate.ts';
import { loadEnv } from '../env.ts';
import { prefetchTopBarcodedFoodsFromDb } from '../lib/packshot-prefetch.ts';

/**
 * One-time / resumable CLI pass to pre-populate `packshot_cache` for Nick's
 * most-logged barcoded foods (default top 50), spaced for UPCitemdb trial limits.
 *
 * Usage:
 *   node --experimental-strip-types apps/api/src/scripts/prefetch-packshots.ts [--limit 50] [--gap-ms 10500]
 */
function parseArgInt(flag: string, fallback: number): number {
  const idx = process.argv.indexOf(flag);
  if (idx === -1 || idx + 1 >= process.argv.length) return fallback;
  const n = Number.parseInt(process.argv[idx + 1]!, 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

const limit = parseArgInt('--limit', 50);
const requestGapMs = parseArgInt('--gap-ms', 10_500);

const env = loadEnv();
await runMigrations(env.DATABASE_URL);
const { db, close } = createDb(env.DATABASE_URL, { max: 2 });

try {
  console.log(
    `Starting pack-shot prefetch (limit=${limit}, requestGapMs=${requestGapMs}ms)...`,
  );
  const summary = await prefetchTopBarcodedFoodsFromDb(db, {
    limit,
    requestGapMs,
    log: (line) => console.log(line),
  });
  console.log(
    `Prefetch complete: total=${summary.total} skippedCached=${summary.skippedCached} fetched=${summary.fetched} hits=${summary.hits} (walmart=${summary.walmartHits}, otherRetailer=${summary.otherRetailerHits}) misses=${summary.misses} rateLimited=${summary.rateLimited}`,
  );
} finally {
  await close();
}
