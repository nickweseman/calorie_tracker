import {
  dedupeCandidates,
  detectSourceConflict,
  hasNutrition,
  type BarcodeConflictItem,
  type ExternalCandidate,
  type ExternalSource,
  type FoodResponse,
  type Origin,
} from '@eats/shared';
import { eq } from 'drizzle-orm';
import type { Database } from '../db/client.ts';
import { foodHides, foods, foodServings } from '../db/schema.ts';
import {
  ExternalUnavailableError,
  MISS_TTL_MS,
  SEARCH_TTL_MS,
  TtlCache,
} from './external.ts';
import type { FatSecretClient } from './fatsecret.ts';
import {
  findByBarcode,
  findExternal,
  findOwnByBarcode,
  isStale,
  toFoodResponse,
  upsertExternalFood,
  upsertOffFood,
  type FoodSources,
} from './foods.ts';
import { OffUnavailableError, type OffCandidate, type OffClient } from './off.ts';
import { toCandidate, type UsdaClient } from './usda.ts';

/**
 * The network food sources together: one search across USDA, FatSecret and
 * Open Food Facts, opening a hit (which stores it as a food), and the barcode
 * lookup order. Used by the REST routes and the MCP tools alike, so both
 * answer the same way.
 */

export interface SourceClients {
  off: OffClient;
  /** Null when USDA_API_KEY is not set. */
  usda?: UsdaClient | null | undefined;
  /** Null when the FatSecret keys are not set. */
  fatsecret?: FatSecretClient | null | undefined;
}

type Log = { warn: (obj: unknown, msg?: string) => void };

/** Open Food Facts searches, reused for ~10 minutes like USDA's and FatSecret's. */
const offSearches = new TtlCache<OffCandidate[]>(SEARCH_TTL_MS, 300);

export interface ExternalResults {
  usda: ExternalCandidate[];
  fatsecret: ExternalCandidate[];
  off: OffCandidate[];
  usdaUnavailable: boolean;
  fatsecretUnavailable: boolean;
  offUnavailable: boolean;
}

/** What this user has put away, so it does not come back by another door. */
async function hiddenShared(db: Database, userId: string) {
  const rows = await db
    .select({ source: foods.source, sourceId: foods.sourceId, barcode: foods.barcode })
    .from(foodHides)
    .innerJoin(foods, eq(foods.id, foodHides.foodId))
    .where(eq(foodHides.userId, userId));
  return {
    refs: new Set(rows.flatMap((r) => (r.sourceId ? [`${r.source}:${r.sourceId}`] : []))),
    barcodes: new Set(rows.flatMap((r) => (r.barcode ? [r.barcode] : []))),
  };
}

/**
 * The network half of a search: USDA, FatSecret and Open Food Facts asked
 * in parallel, each only if switched on for this user and configured here.
 * A source that fails is reported unavailable and the rest still answer.
 * Results are de-duplicated against each other and against `local`, what
 * the user's own search already shows (dedupeCandidates).
 */
export async function searchExternal(
  db: Database,
  userId: string,
  query: string,
  limit: number,
  clients: SourceClients,
  sources: FoodSources,
  local: Pick<FoodResponse, 'name' | 'brand' | 'source' | 'sourceId' | 'barcode'>[],
  log: Log,
): Promise<ExternalResults> {
  const per = Math.min(limit, 10);
  const ask = async <T>(name: string, run: () => Promise<T[]>): Promise<[T[], boolean]> => {
    try {
      return [await run(), false];
    } catch (err) {
      // Losing a source must not take search down with it.
      if (!(err instanceof ExternalUnavailableError) && !(err instanceof OffUnavailableError))
        throw err;
      log.warn({ err: err.message }, `${name} search unavailable`);
      return [[], true];
    }
  };
  const { usda, fatsecret, off } = clients;
  // Switched off means not asked, not asked-and-ignored: no request leaves
  // the server at all.
  const [[u, uDown], [f, fDown], [o, oDown], hidden] = await Promise.all([
    usda && sources.useUsda
      ? ask('usda', async () => (await usda.search(query, per)).map(toCandidate))
      : Promise.resolve([[], false] as [ExternalCandidate[], boolean]),
    fatsecret && sources.useFatsecret
      ? ask('fatsecret', () => fatsecret.search(query, per))
      : Promise.resolve([[], false] as [ExternalCandidate[], boolean]),
    sources.useOff
      ? ask('open food facts', () =>
          offSearches.wrap(`${limit}:${query.trim().toLowerCase()}`, async () =>
            // A hit whose code is not a barcode cannot be looked up.
            (await off.search(query, limit)).filter((c) => /^\d{6,14}$/.test(c.barcode)),
          ),
        )
      : Promise.resolve([[], false] as [OffCandidate[], boolean]),
    hiddenShared(db, userId),
  ]);
  const kept = dedupeCandidates({ local, hidden, usda: u, fatsecret: f, off: o });
  return {
    ...kept,
    usdaUnavailable: uDown,
    fatsecretUnavailable: fDown,
    offUnavailable: oDown,
  };
}

async function withItsServings(db: Database, row: NonNullable<Awaited<ReturnType<typeof findExternal>>>) {
  const servings = await db.select().from(foodServings).where(eq(foodServings.foodId, row.id));
  return toFoodResponse(row, servings);
}

/**
 * Open a USDA or FatSecret hit: from our own table if it is held and fresh,
 * otherwise fetched and stored (upserted by source and id), so the next
 * time it is local. A stale copy beats no answer when the source is down.
 * Null when the source has no such food.
 */
export async function openExternal(
  db: Database,
  clients: SourceClients,
  source: ExternalSource,
  sourceId: string,
  origin: Origin = 'web',
): Promise<FoodResponse | null> {
  const cached = await findExternal(db, source, sourceId);
  if (cached && !isStale(cached.offFetchedAt)) return withItsServings(db, cached);
  const client = source === 'usda' ? clients.usda : clients.fatsecret;
  if (!client) {
    if (cached) return withItsServings(db, cached);
    throw new ExternalUnavailableError(
      `${source === 'usda' ? 'USDA' : 'FatSecret'} is not set up on this server.`,
    );
  }
  try {
    const food = await client.food(sourceId);
    if (!food) return cached ? withItsServings(db, cached) : null;
    return await upsertExternalFood(db, food, origin);
  } catch (err) {
    if (err instanceof ExternalUnavailableError && cached) return withItsServings(db, cached);
    throw err;
  }
}

export type BarcodeResult =
  | { status: 'ok'; food: FoodResponse; conflicts?: BarcodeConflictItem[] }
  | {
      status: 'incomplete';
      prefill: {
        barcode: string;
        name: string;
        brand: string | null;
        servingG: number | null;
        missing: string[];
      };
    }
  | { status: 'not_found' }
  | { status: 'unavailable'; message: string };

/**
 * Find alternate-source foods cached locally for the same barcode whose macros
 * differ from `primary` by >15% (Phase 12 workstream 5b).
 */
async function findBarcodeConflicts(
  db: Database,
  code: string,
  primary: FoodResponse,
): Promise<BarcodeConflictItem[] | undefined> {
  const otherSources = (['fatsecret', 'usda', 'off'] as const).filter(
    (s) => s !== primary.source,
  );
  const altRows = await Promise.all(otherSources.map((s) => findByBarcode(db, code, s)));
  const conflicts: BarcodeConflictItem[] = [];
  for (const row of altRows) {
    if (!row || row.id === primary.id || !hasNutrition(row)) continue;
    const diff = detectSourceConflict(primary, row, 0.15);
    if (!diff.hasConflict) continue;
    conflicts.push({
      food: await withItsServings(db, row),
      maxDiffPct: diff.maxDiffPct,
      fields: diff.fields,
    });
  }
  return conflicts.length > 0 ? conflicts : undefined;
}

/** Open Food Facts barcodes that had no product, believed for a few minutes. */
const offMisses = new TtlCache<true>(MISS_TTL_MS, 500);

/**
 * A scanned or typed barcode, looked up in the SPEC's locked Phase 11 order:
 * your own foods/assignments, then FatSecret (Premier barcode), then USDA
 * Branded (by GTIN/UPC), then Open Food Facts. Whatever is found at a source
 * is stored, so the next scan is answered from here.
 */
export async function lookupBarcode(
  db: Database,
  userId: string,
  code: string,
  clients: SourceClients,
  sources: FoodSources,
  origin: Origin = 'web',
): Promise<BarcodeResult> {
  const own = await findOwnByBarcode(db, userId, code);
  if (own) return { status: 'ok', food: await withItsServings(db, own) };

  // FatSecret (slot 2): a fresh held copy, else asked live (when Premier barcode is active).
  const fsHeld = await findByBarcode(db, code, 'fatsecret');
  if (fsHeld && !isStale(fsHeld.offFetchedAt)) {
    const food = await withItsServings(db, fsHeld);
    const conflicts = await findBarcodeConflicts(db, code, food);
    return conflicts ? { status: 'ok', food, conflicts } : { status: 'ok', food };
  }
  if (clients.fatsecret && sources.useFatsecret) {
    try {
      const found = await clients.fatsecret.byBarcode(code);
      if (found) {
        const food = await upsertExternalFood(db, found, origin);
        const conflicts = await findBarcodeConflicts(db, code, food);
        return conflicts ? { status: 'ok', food, conflicts } : { status: 'ok', food };
      }
    } catch (err) {
      if (!(err instanceof ExternalUnavailableError)) throw err;
      // Not fatal: a stale copy, USDA, or Open Food Facts can still answer.
    }
  }
  if (fsHeld) {
    const food = await withItsServings(db, fsHeld);
    const conflicts = await findBarcodeConflicts(db, code, food);
    return conflicts ? { status: 'ok', food, conflicts } : { status: 'ok', food };
  }

  // USDA (slot 3): a fresh held copy, else asked live. A held copy is used even with
  // USDA switched off, as with Open Food Facts below: it is already here.
  const usdaHeld = await findByBarcode(db, code, 'usda');
  if (usdaHeld && !isStale(usdaHeld.offFetchedAt)) {
    const food = await withItsServings(db, usdaHeld);
    const conflicts = await findBarcodeConflicts(db, code, food);
    return conflicts ? { status: 'ok', food, conflicts } : { status: 'ok', food };
  }
  if (clients.usda && sources.useUsda) {
    try {
      const found = await clients.usda.byBarcode(code);
      if (found) {
        const food = await upsertExternalFood(db, found, origin);
        const conflicts = await findBarcodeConflicts(db, code, food);
        return conflicts ? { status: 'ok', food, conflicts } : { status: 'ok', food };
      }
    } catch (err) {
      if (!(err instanceof ExternalUnavailableError)) throw err;
      // Not fatal: a stale copy, or Open Food Facts, can still answer.
    }
  }
  if (usdaHeld) {
    const food = await withItsServings(db, usdaHeld);
    const conflicts = await findBarcodeConflicts(db, code, food);
    return conflicts ? { status: 'ok', food, conflicts } : { status: 'ok', food };
  }

  // Open Food Facts. Serve from our own table unless the cached copy has
  // aged out -- or has nothing in it. A row of zeros is what we stored the
  // last time OFF had no nutrition for this barcode; somebody may have
  // filled it in since, and if not we are no worse off asking.
  const cached = await findByBarcode(db, code, 'off');
  const usable = cached && hasNutrition(cached) ? cached : null;
  if (usable && !isStale(usable.offFetchedAt))
    return { status: 'ok', food: await withItsServings(db, usable) };

  // Switched off, a barcode can still match something already held --
  // including a copy that has aged out, since a stale local answer beats
  // refusing one. Beyond that there is nowhere to look, so offer manual
  // entry with the barcode attached.
  if (!sources.useOffBarcode) {
    if (usable) return { status: 'ok', food: await withItsServings(db, usable) };
    return {
      status: 'incomplete',
      prefill: {
        barcode: code,
        name: '',
        brand: null,
        servingG: null,
        // A marker the form recognises, not a field that is missing:
        // nothing was asked, so nothing is known to be missing.
        missing: ['lookup switched off'],
      },
    };
  }
  if (offMisses.get(code)) {
    return usable ? { status: 'ok', food: await withItsServings(db, usable) } : { status: 'not_found' };
  }

  let product;
  try {
    product = await clients.off.product(code);
  } catch (err) {
    if (!(err instanceof OffUnavailableError)) throw err;
    // A stale local copy beats no answer at all -- an empty one does not.
    if (usable) return { status: 'ok', food: await withItsServings(db, usable) };
    return { status: 'unavailable', message: err.message };
  }
  if (product.status === 'not_found') {
    offMisses.set(code, true);
    return { status: 'not_found' };
  }
  if (product.status === 'incomplete') {
    return {
      status: 'incomplete',
      prefill: {
        barcode: product.barcode,
        name: product.name,
        brand: product.brand,
        servingG: product.servingG,
        missing: product.missing,
      },
    };
  }
  return { status: 'ok', food: await upsertOffFood(db, product, origin) };
}

/** "usda:2102157", "fatsecret:3145844", "off:7622210449283": a search hit not yet held here. */
export const SOURCE_REF = /^(usda|fatsecret|off):(\d{1,20})$/;

/**
 * A search hit by its reference, opened as a food (and so stored). Lets an
 * assistant log or inspect a USDA, FatSecret or Open Food Facts hit by the
 * id search_foods gave it. Null when the source has no such food or it has
 * no usable nutrition data.
 */
export async function resolveRef(
  db: Database,
  clients: SourceClients,
  ref: string,
  origin: Origin,
): Promise<FoodResponse | null> {
  const m = SOURCE_REF.exec(ref);
  if (!m) return null;
  const [, source, id] = m as unknown as [string, 'usda' | 'fatsecret' | 'off', string];
  if (source !== 'off') return openExternal(db, clients, source, id, origin);
  const held = await findByBarcode(db, id, 'off');
  if (held && hasNutrition(held) && !isStale(held.offFetchedAt)) return withItsServings(db, held);
  const product = await clients.off.product(id).catch((err: unknown) => {
    if (err instanceof OffUnavailableError) return null;
    throw err;
  });
  if (product?.status === 'ok') return upsertOffFood(db, product, origin);
  return held && hasNutrition(held) ? withItsServings(db, held) : null;
}
