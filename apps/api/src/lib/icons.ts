import {
  barcodeKey,
  foodThumbUrl,
  isGenericFood,
  matchCuratedGenericIcon,
  type FoodAttributes,
} from '@eats/shared';
import { eq } from 'drizzle-orm';
import type { Database } from '../db/client.ts';
import { foodPhotos, foods } from '../db/schema.ts';

const MIN_PHOTO_BYTES = 1_500;
const MAX_PHOTO_BYTES = 200_000;
const FETCH_TIMEOUT_MS = 8_000;
const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);

/**
 * Look up an Open Food Facts front product thumbnail by UPC/EAN barcode.
 * Tries the raw digits, leading-zero-stripped, and 13-digit EAN-13 forms.
 */
export async function fetchOffImageByBarcode(
  barcode: string,
  userAgent = 'BodyTracker/1.0',
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  const digits = barcode.replace(/\D/g, '');
  if (digits.length < 6 || digits.length > 14) return null;
  const variants = [
    ...new Set([digits, barcodeKey(digits), digits.padStart(12, '0'), digits.padStart(13, '0')]),
  ];
  const settled = await Promise.allSettled(
    variants.map(async (code) => {
      const res = await fetchImpl(
        `https://world.openfoodfacts.org/api/v2/product/${code}.json?fields=code,image_front_small_url,image_front_thumb_url,image_front_url`,
        {
          headers: { 'User-Agent': userAgent, Accept: 'application/json' },
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        },
      );
      if (!res.ok) return null;
      const body = (await res.json()) as {
        product?: {
          image_front_small_url?: string;
          image_front_thumb_url?: string;
          image_front_url?: string;
        };
      };
      const p = body?.product;
      const url = p?.image_front_small_url || p?.image_front_thumb_url || p?.image_front_url;
      return url && /^https?:\/\//i.test(url) ? url : null;
    }),
  );
  for (const r of settled) {
    if (r.status === 'fulfilled' && r.value) return r.value;
  }
  return null;
}

const STOP_WORDS = new Set([
  'in',
  'with',
  'and',
  'the',
  'of',
  'for',
  'a',
  'an',
  'can',
  'jar',
  'pack',
  'oz',
  'mg',
  'g',
  'ml',
  'lb',
  'reduced',
  'low',
  'nonfat',
  'fat',
  'free',
  'light',
  'original',
  'classic',
  'style',
]);

function significantWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
}

/**
 * Look up an Open Food Facts front product thumbnail by food name + optional brand.
 * Requires strong word overlap between the query and the OFF product name so
 * unrelated products are never attached.
 */
export async function fetchOffImageBySearch(
  name: string,
  brand: string | null,
  userAgent = 'BodyTracker/1.0',
  fetchImpl: typeof fetch = fetch,
): Promise<{ url: string; matchedName: string } | null> {
  const cleanName = name.replace(/\(.*?\)/g, ' ').replace(/,/g, ' ').trim();
  const cleanBrand = (brand ?? '').replace(/\(.*?\)/g, ' ').trim();
  const queries = [
    ...(cleanBrand ? [`${cleanBrand} ${cleanName}`.trim()] : []),
    cleanName,
  ];
  const nameWords = significantWords(cleanName);
  const brandWords = significantWords(cleanBrand);

  for (const q of queries) {
    if (q.length < 3) continue;
    try {
      const res = await fetchImpl(
        `https://search.openfoodfacts.org/search?q=${encodeURIComponent(q)}&page_size=6&fields=code,product_name,brands,image_front_small_url,image_front_thumb_url`,
        {
          headers: { 'User-Agent': userAgent, Accept: 'application/json' },
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        },
      );
      if (!res.ok) continue;
      const body = (await res.json()) as {
        hits?: {
          product_name?: string;
          brands?: string | string[];
          image_front_small_url?: string;
          image_front_thumb_url?: string;
        }[];
      };
      for (const h of body?.hits ?? []) {
        const url = h.image_front_small_url || h.image_front_thumb_url;
        if (!url || !/^https?:\/\//i.test(url)) continue;
        const pName = (h.product_name ?? '').trim();
        const pBrand = Array.isArray(h.brands) ? h.brands.join(' ') : (h.brands ?? '');
        const hay = `${pName} ${pBrand}`.toLowerCase();
        // Require >=75% of significant name words (min 1) to appear in hit
        const matchedNameWords = nameWords.filter((w) => hay.includes(w));
        const minRequired = Math.max(1, Math.ceil(nameWords.length * 0.75));
        if (matchedNameWords.length < minRequired) continue;
        // When brand is known, require at least one brand word to match so we
        // never attach a different brand's product shot.
        if (brandWords.length > 0 && !brandWords.some((w) => hay.includes(w))) {
          continue;
        }
        return { url, matchedName: pName || q };
      }
    } catch {
      // ignore transient network errors
    }
  }
  return null;
}

/**
 * Download a remote thumbnail URL and store it locally in `food_photos`
 * (Phase 13 WS1: local cached thumbnails, zero hotlinking).
 */
export async function cacheFoodPhotoFromUrl(
  db: Database,
  foodId: string,
  imageUrl: string,
  userAgent = 'BodyTracker/1.0',
  fetchImpl: typeof fetch = fetch,
  opts?: { manual?: boolean },
): Promise<boolean> {
  try {
    if (!opts?.manual) {
      const [existing] = await db
        .select({ isManual: foodPhotos.isManual })
        .from(foodPhotos)
        .where(eq(foodPhotos.foodId, foodId))
        .limit(1);
      if (existing?.isManual) return false;
    }
    const res = await fetchImpl(imageUrl, {
      headers: { 'User-Agent': userAgent },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return false;
    const rawMime = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
    const mime = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
    if (!ALLOWED_MIME.has(mime)) return false;
    const buf = Buffer.from(await res.arrayBuffer());
    // Quality gate (Phase 14 WS4): reject tiny/placeholder thumbnails (<1.5 KB) or oversized blobs.
    if (buf.byteLength < MIN_PHOTO_BYTES || buf.byteLength > MAX_PHOTO_BYTES) return false;

    await db
      .insert(foodPhotos)
      .values({
        foodId,
        mime,
        dataBase64: buf.toString('base64'),
        isManual: Boolean(opts?.manual),
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: foodPhotos.foodId,
        set: {
          mime,
          dataBase64: buf.toString('base64'),
          ...(opts?.manual ? { isManual: true } : {}),
          updatedAt: new Date(),
        },
      });
    return true;
  } catch {
    return false;
  }
}

/**
 * Best-effort background photo caching for a food:
 *  1. Skip if `food_photos` already has a photo for this food.
 *  2. Use `attributes.images` if present (FatSecret / OFF).
 *  3. Otherwise try OFF front photo by `barcode` (exact UPC match).
 *  4. Stores thumbnail locally in `food_photos` and records source URL in `attributes.images`.
 */
export async function ensureFoodIconCached(
  db: Database,
  food: {
    id: string;
    name: string;
    brand: string | null;
    barcode: string | null;
    attributes?: FoodAttributes | null;
  },
  opts?: { allowSearchFallback?: boolean; userAgent?: string; fetchImpl?: typeof fetch },
): Promise<{ cached: boolean; layer: 'existing' | 'attr_img' | 'off_upc' | 'off_search' | 'none' }> {
  const [existing] = await db
    .select({ foodId: foodPhotos.foodId })
    .from(foodPhotos)
    .where(eq(foodPhotos.foodId, food.id))
    .limit(1);
  if (existing) return { cached: true, layer: 'existing' };

  const ua = opts?.userAgent ?? 'BodyTracker/1.0';
  const fetchImpl = opts?.fetchImpl ?? fetch;

  const attrUrl = foodThumbUrl(food.attributes);
  if (attrUrl) {
    const ok = await cacheFoodPhotoFromUrl(db, food.id, attrUrl, ua, fetchImpl);
    if (ok) return { cached: true, layer: 'attr_img' };
  }

  if (food.barcode) {
    const upcUrl = await fetchOffImageByBarcode(food.barcode, ua, fetchImpl);
    if (upcUrl) {
      const ok = await cacheFoodPhotoFromUrl(db, food.id, upcUrl, ua, fetchImpl);
      if (ok) {
        const nextAttrs: FoodAttributes = {
          ...(food.attributes ?? {}),
          images: { ...(food.attributes?.images ?? {}), thumb: upcUrl },
        };
        await db.update(foods).set({ attributes: nextAttrs }).where(eq(foods.id, food.id));
        return { cached: true, layer: 'off_upc' };
      }
    }
  }

  // Phase 14 WS4 source preference: for generic staples (banana, egg, chicken breast, etc.)
  // prefer FatSecret generic images (attrUrl above) or our clean curated generic illustration
  // over hand-held OFF name-search photos.
  if (
    opts?.allowSearchFallback &&
    !(isGenericFood(food.name, food.brand) && matchCuratedGenericIcon(food.name, food.brand, food.attributes))
  ) {
    const hit = await fetchOffImageBySearch(food.name, food.brand, ua, fetchImpl);
    if (hit) {
      const ok = await cacheFoodPhotoFromUrl(db, food.id, hit.url, ua, fetchImpl);
      if (ok) {
        const nextAttrs: FoodAttributes = {
          ...(food.attributes ?? {}),
          images: { ...(food.attributes?.images ?? {}), thumb: hit.url },
        };
        await db.update(foods).set({ attributes: nextAttrs }).where(eq(foods.id, food.id));
        return { cached: true, layer: 'off_search' };
      }
    }
  }

  return { cached: false, layer: 'none' };
}
