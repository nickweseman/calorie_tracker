import {
  barcodeKey,
  foodBestImageUrl,
  isGenericFood,
  matchCuratedGenericIcon,
  type FoodAttributes,
} from '@eats/shared';
import { eq } from 'drizzle-orm';
import type { Database } from '../db/client.ts';
import { foodPhotos, foods } from '../db/schema.ts';
import { normalizeFoodPhoto } from './photoNormalize.ts';
import { fetchSafeRemoteImage } from './safeImageFetch.ts';

const MIN_PHOTO_BYTES = 1_500;
const MAX_PHOTO_BYTES = 2_000_000;
const FETCH_TIMEOUT_MS = 8_000;
const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);

export interface OffImageHit {
  url: string;
  matchedName: string;
  label?: string;
}

/** Build a high-res OFF contributor image URL from product code and raw image key. */
function offProductImageBase(code: string): string {
  const padded = code.padStart(13, '0');
  const folder =
    padded.length > 8
      ? `${padded.slice(0, 3)}/${padded.slice(3, 6)}/${padded.slice(6, 9)}/${padded.slice(9)}`
      : padded;
  return `https://images.openfoodfacts.org/images/products/${folder}`;
}

/**
 * Look up ALL Open Food Facts front product images by UPC/EAN barcode (Phase 15 WS1):
 * main front shot, language variants in `selected_images.front.display`, and
 * contributor front shots from `images`.
 */
export async function fetchOffImagesByBarcode(
  barcode: string,
  userAgent = 'BodyTracker/1.0',
  fetchImpl: typeof fetch = fetch,
): Promise<OffImageHit[]> {
  const digits = barcode.replace(/\D/g, '');
  if (digits.length < 6 || digits.length > 14) return [];
  const variants = [
    ...new Set([digits, barcodeKey(digits), digits.padStart(12, '0'), digits.padStart(13, '0')]),
  ];

  const settled = await Promise.allSettled(
    variants.map(async (code) => {
      const res = await fetchImpl(
        `https://world.openfoodfacts.org/api/v2/product/${code}.json?fields=code,product_name,image_front_url,image_front_small_url,image_front_thumb_url,selected_images,images`,
        {
          headers: { 'User-Agent': userAgent, Accept: 'application/json' },
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        },
      );
      if (!res.ok) return [] as OffImageHit[];
      const body = (await res.json()) as {
        product?: {
          code?: string;
          product_name?: string;
          image_front_url?: string;
          image_front_small_url?: string;
          image_front_thumb_url?: string;
          selected_images?: {
            front?: {
              display?: Record<string, string>;
              small?: Record<string, string>;
            };
          };
          images?: Record<string, { imgid?: string; rev?: string } | Record<string, unknown>>;
        };
      };
      const p = body?.product;
      if (!p) return [] as OffImageHit[];

      const pName = (p.product_name ?? '').trim() || 'UPC match';
      const productCode = String(p.code ?? code).replace(/\D/g, '') || code;
      const out: OffImageHit[] = [];
      const seen = new Set<string>();
      const push = (url: string | undefined, label?: string) => {
        if (!url || !/^https?:\/\//i.test(url)) return;
        if (seen.has(url)) return;
        seen.add(url);
        out.push({ url, matchedName: pName, ...(label ? { label } : {}) });
      };

      // 1. Primary front image (prefer full/display over small/thumb)
      push(p.image_front_url || p.image_front_small_url || p.image_front_thumb_url, 'Front');

      // 2. Selected front images across locales (prefer display 400px)
      const frontDisplay = p.selected_images?.front?.display;
      if (frontDisplay && typeof frontDisplay === 'object') {
        for (const [lang, url] of Object.entries(frontDisplay)) {
          push(url, `Front (${lang})`);
        }
      }

      // 3. Contributor front shots in `images` (front_* keys with rev)
      if (p.images && typeof p.images === 'object') {
        const base = offProductImageBase(productCode);
        const usedImgIds = new Set<string>();
        for (const [key, meta] of Object.entries(p.images)) {
          if (!/^front($|_)/i.test(key)) continue;
          if (!meta || typeof meta !== 'object') continue;
          const m = meta as { rev?: string | number; imgid?: string | number };
          if (m.imgid) usedImgIds.add(String(m.imgid));
          if (m.rev) {
            push(`${base}/${key}.${m.rev}.400.jpg`, `Front (${key})`);
          }
        }
        // Also check other numeric contributor images if they aren't nutrition/ingredients/packaging
        const nonFrontImgIds = new Set<string>();
        for (const [key, meta] of Object.entries(p.images)) {
          if (/^(nutrition|ingredients|packaging)($|_)/i.test(key) && meta && typeof meta === 'object') {
            const imgid = (meta as { imgid?: string | number }).imgid;
            if (imgid) nonFrontImgIds.add(String(imgid));
          }
        }
        let extraCount = 0;
        for (const key of Object.keys(p.images)) {
          if (!/^\d+$/.test(key)) continue;
          if (usedImgIds.has(key) || nonFrontImgIds.has(key)) continue;
          push(`${base}/${key}.400.jpg`, `Photo #${key}`);
          extraCount++;
          if (extraCount >= 3) break;
        }
      }

      return out;
    }),
  );

  const combined: OffImageHit[] = [];
  const seenUrls = new Set<string>();
  for (const r of settled) {
    if (r.status !== 'fulfilled') continue;
    for (const hit of r.value) {
      if (seenUrls.has(hit.url)) continue;
      seenUrls.add(hit.url);
      combined.push(hit);
    }
  }
  return combined.slice(0, 6);
}

/**
 * Look up an Open Food Facts front product thumbnail by UPC/EAN barcode.
 * Tries the raw digits, leading-zero-stripped, and 13-digit EAN-13 forms.
 */
export async function fetchOffImageByBarcode(
  barcode: string,
  userAgent = 'BodyTracker/1.0',
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  const hits = await fetchOffImagesByBarcode(barcode, userAgent, fetchImpl);
  return hits[0]?.url ?? null;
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
 * Look up Open Food Facts front product images by food name + optional brand (Phase 15 WS1).
 * Returns up to `limit` (~8) strong-overlap matches, preferring full/small over tiny thumbs.
 */
export async function fetchOffImagesBySearch(
  name: string,
  brand: string | null,
  limit = 8,
  userAgent = 'BodyTracker/1.0',
  fetchImpl: typeof fetch = fetch,
): Promise<OffImageHit[]> {
  const cleanName = name.replace(/\(.*?\)/g, ' ').replace(/,/g, ' ').trim();
  const cleanBrand = (brand ?? '').replace(/\(.*?\)/g, ' ').trim();
  const queries = [
    ...(cleanBrand ? [`${cleanBrand} ${cleanName}`.trim()] : []),
    cleanName,
  ];
  const nameWords = significantWords(cleanName);
  const brandWords = significantWords(cleanBrand);

  const out: OffImageHit[] = [];
  const seen = new Set<string>();

  for (const q of queries) {
    if (q.length < 3) continue;
    try {
      const res = await fetchImpl(
        `https://search.openfoodfacts.org/search?q=${encodeURIComponent(q)}&page_size=12&fields=code,product_name,brands,image_front_url,image_front_small_url,image_front_thumb_url`,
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
          image_front_url?: string;
          image_front_small_url?: string;
          image_front_thumb_url?: string;
        }[];
      };
      for (const h of body?.hits ?? []) {
        const url = h.image_front_url || h.image_front_small_url || h.image_front_thumb_url;
        if (!url || !/^https?:\/\//i.test(url) || seen.has(url)) continue;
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
        seen.add(url);
        out.push({ url, matchedName: pName || q });
        if (out.length >= limit) return out;
      }
    } catch {
      // ignore transient network errors
    }
  }
  return out;
}

/**
 * Look up a single Open Food Facts front product thumbnail by food name + optional brand.
 */
export async function fetchOffImageBySearch(
  name: string,
  brand: string | null,
  userAgent = 'BodyTracker/1.0',
  fetchImpl: typeof fetch = fetch,
): Promise<{ url: string; matchedName: string } | null> {
  const hits = await fetchOffImagesBySearch(name, brand, 1, userAgent, fetchImpl);
  return hits[0] ? { url: hits[0].url, matchedName: hits[0].matchedName } : null;
}

/**
 * Download a remote food image safely (allowlisted hosts, DNS private-IP check,
 * manual redirects, streaming byte cap, raster-only MIME) and store it locally
 * in `food_photos`. When `manual: true` (uncropped remote candidate pick),
 * normalizes to 360x360 WebP master and stores raw fetched bytes in
 * `original_data_base64` / `original_mime` (replacing any stale previous original).
 */
export async function cacheFoodPhotoFromUrl(
  db: Database,
  foodId: string,
  imageUrl: string,
  userAgent = 'BodyTracker/1.0',
  fetchImpl: typeof fetch = fetch,
  opts?: { manual?: boolean; skipDnsForTest?: boolean },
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

    const fetched = await fetchSafeRemoteImage(imageUrl, {
      minBytes: MIN_PHOTO_BYTES,
      maxBytes: MAX_PHOTO_BYTES,
      timeoutMs: FETCH_TIMEOUT_MS,
      userAgent,
      fetchImpl,
      skipDnsForTest: opts?.skipDnsForTest ?? fetchImpl !== fetch,
    });

    let storeMime: string = fetched.mime;
    let storeBase64 = fetched.buffer.toString('base64');
    const originalMime = fetched.mime;
    const originalDataBase64 = storeBase64;

    if (opts?.manual) {
      try {
        const norm = await normalizeFoodPhoto(fetched.buffer, {
          cleanupBackground: true,
          skipReframe: false,
        });
        storeMime = norm.mime;
        storeBase64 = norm.buffer.toString('base64');
      } catch {
        // Fall back to raw fetched raster bytes if sharp cannot decode
      }
    }

    await db
      .insert(foodPhotos)
      .values({
        foodId,
        mime: storeMime,
        dataBase64: storeBase64,
        originalMime,
        originalDataBase64,
        isManual: Boolean(opts?.manual),
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: foodPhotos.foodId,
        set: {
          mime: storeMime,
          dataBase64: storeBase64,
          originalMime,
          originalDataBase64,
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
 *  2. Use `attributes.images` (large -> medium -> thumb) if present (FatSecret / OFF).
 *  3. Otherwise try OFF front photo by `barcode` (exact UPC match).
 *  4. Stores image locally in `food_photos` and records source URL in `attributes.images`.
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

  const attrUrl = foodBestImageUrl(food.attributes);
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
          images: { ...(food.attributes?.images ?? {}), large: upcUrl },
        };
        await db.update(foods).set({ attributes: nextAttrs }).where(eq(foods.id, food.id));
        return { cached: true, layer: 'off_upc' };
      }
    }
  }

  // Phase 14/15 source preference: for generic staples (watermelon, banana, egg, etc.)
  // prefer curated generic flat illustrations over hand-held OFF name-search photos.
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
          images: { ...(food.attributes?.images ?? {}), large: hit.url },
        };
        await db.update(foods).set({ attributes: nextAttrs }).where(eq(foods.id, food.id));
        return { cached: true, layer: 'off_search' };
      }
    }
  }

  return { cached: false, layer: 'none' };
}
