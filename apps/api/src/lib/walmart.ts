import { barcodeKey } from '@eats/shared';
import { eq, gt, and } from 'drizzle-orm';
import net from 'node:net';
import type { Database } from '../db/client.ts';
import { packshotCache, type StoredPackshotCandidate } from '../db/schema.ts';
import { TtlCache } from './external.ts';
import { registerTrustedImageUrl } from './safeImageFetch.ts';

/**
 * Pack-shot candidate lookup (Phase 15 WS1, audited & updated 2026-12-16).
 *
 * Lookup order (Nick-approved 2026-12-16, no affiliate API):
 *   1. Primary (when barcode present): UPCitemdb trial lookup
 *      (`https://api.upcitemdb.com/prod/trial/lookup?upc=<variant>`) trying
 *      UPC-12, leading-zero EAN-13, and GTIN-14 forms until a verified hit.
 *      Walmart CDN (`walmartimages.com`) pack shots are normalized to 400px
 *      white-bg and ranked first; clean non-Walmart retailer/manufacturer
 *      images are accepted as lower-ranked candidates with honest source labels.
 *      Every hit is verified by UPC/EAN/GTIN field or name/brand match before
 *      accepting or labeling `byUpc: true`.
 *      NOTE: Nick explicitly approved UPCitemdb (2026-12-16) despite the trial
 *      tier because direct walmart.com search is bot-challenged from his home
 *      IP. Do NOT remove UPCitemdb again without Nick's explicit say-so.
 *   2. Fallback 1 (whenever UPC routes yield no verified hits, or no barcode):
 *      brand + name keyword search via UPCitemdb trial search endpoint
 *      (`https://api.upcitemdb.com/prod/trial/search?s=<brand name>&type=product`).
 *      Never barcode-only search.
 *   3. Fallback 2 (last resort): direct `walmart.com/search?q=<brand name>`,
 *      verified by name/brand and failing silently on bot challenges/timeouts.
 *
 * Caching: successful candidate sets are cached long-term server-side per
 * food/barcode (30 days in PostgreSQL `packshot_cache` + in-memory mirror) so
 * each pack shot is fetched once and trial volume stays tiny. Empty/failed
 * lookups use a short TTL (5 minutes) so retries happen automatically.
 */

const FETCH_TIMEOUT_MS = 6_000;
export const SUCCESS_CACHE_TTL_MS = 30 * 24 * 60 * 60_000; // 30 days (long-term pack-shot cache)
export const FAILURE_CACHE_TTL_MS = 5 * 60_000; // 5 minutes (short TTL so retries happen)
const CACHE_MAX_ENTRIES = 2_000;
const MIN_REQUEST_GAP_MS = 350; // polite rate limit

export interface WalmartImageCandidate {
  url: string;
  matchedName: string;
  byUpc: boolean;
  /** True when hosted on walmartimages.com (400px white-bg normalized). */
  isWalmart: boolean;
  /** Honest source label, e.g. 'Walmart', 'Target', 'Amazon', 'Kroger', 'UPCitemdb'. */
  sourceLabel: string;
}

export interface PackshotLookupResult {
  candidates: WalmartImageCandidate[];
  fromCache: boolean;
  rateLimited: boolean;
}

export interface PackshotCacheStore {
  get(key: string): Promise<{ candidates: WalmartImageCandidate[]; isHit: boolean } | null>;
  set(key: string, candidates: WalmartImageCandidate[], ttlMs: number): Promise<void>;
}

interface ExtractedCatalogItem {
  name: string;
  brand?: string;
  image: string;
  upcs: string[];
  isWalmart: boolean;
  sourceLabel: string;
}

let walmartCache = new TtlCache<WalmartImageCandidate[]>(SUCCESS_CACHE_TTL_MS, CACHE_MAX_ENTRIES);
let lastRequestAt = 0;

/** Reset module cache/throttle (used by unit tests). */
export function resetWalmartCache(now?: () => number): void {
  walmartCache = new TtlCache<WalmartImageCandidate[]>(
    SUCCESS_CACHE_TTL_MS,
    CACHE_MAX_ENTRIES,
    now,
  );
  lastRequestAt = 0;
}

/** Persistent PostgreSQL-backed cache store for pack-shot candidates. */
export function createDbPackshotCacheStore(db: Database): PackshotCacheStore {
  return {
    async get(key: string) {
      const now = new Date();
      const [row] = await db
        .select({
          candidates: packshotCache.candidates,
          isHit: packshotCache.isHit,
        })
        .from(packshotCache)
        .where(and(eq(packshotCache.cacheKey, key), gt(packshotCache.expiresAt, now)))
        .limit(1);
      if (!row) return null;
      const candidates = (row.candidates ?? []).map((c) => ({
        url: c.url,
        matchedName: c.matchedName,
        byUpc: Boolean(c.byUpc),
        isWalmart: Boolean(c.isWalmart),
        sourceLabel: c.sourceLabel || (c.isWalmart ? 'Walmart' : 'UPCitemdb'),
      }));
      return { candidates, isHit: row.isHit && candidates.length > 0 };
    },
    async set(key: string, candidates: WalmartImageCandidate[], ttlMs: number) {
      const now = new Date();
      const expiresAt = new Date(now.getTime() + ttlMs);
      const isHit = candidates.length > 0;
      const payload: StoredPackshotCandidate[] = candidates.map((c) => ({
        url: c.url,
        matchedName: c.matchedName,
        byUpc: c.byUpc,
        isWalmart: c.isWalmart,
        sourceLabel: c.sourceLabel,
      }));

      // Never overwrite an existing non-expired success with an empty failure
      if (!isHit) {
        const [existing] = await db
          .select({ isHit: packshotCache.isHit, expiresAt: packshotCache.expiresAt })
          .from(packshotCache)
          .where(eq(packshotCache.cacheKey, key))
          .limit(1);
        if (existing && existing.isHit && existing.expiresAt > now) {
          return;
        }
      }

      await db
        .insert(packshotCache)
        .values({
          cacheKey: key,
          candidates: payload,
          isHit,
          fetchedAt: now,
          expiresAt,
        })
        .onConflictDoUpdate({
          target: packshotCache.cacheKey,
          set: {
            candidates: payload,
            isHit,
            fetchedAt: now,
            expiresAt,
          },
        });
    },
  };
}

/** Deterministic normalized cache key per food/barcode. */
export function packshotCacheKey(opts: {
  barcode: string | null;
  name: string;
  brand: string | null;
}): string {
  const digits = (opts.barcode ?? '').replace(/\D/g, '');
  const normBarcode = digits.length >= 6 ? barcodeKey(digits) : '';
  const cleanName = opts.name.replace(/\(.*?\)/g, ' ').replace(/,/g, ' ').trim();
  const cleanBrand = (opts.brand ?? '').replace(/\(.*?\)/g, ' ').trim();
  return `${normBarcode}|${cleanBrand}|${cleanName}`.toLowerCase();
}

/**
 * Build UPC lookup variants to handle UPCitemdb's inconsistent barcode indexing:
 *   - UPC-12 (standard US 12-digit form)
 *   - Leading-zero EAN-13 (13-digit form)
 *   - GTIN-14 (14-digit form)
 *   - Original digits if 6–14 digits and not already covered (e.g. UPC-E)
 */
export function buildUpcVariants(barcode: string): string[] {
  const digits = barcode.replace(/\D/g, '');
  if (digits.length < 6) return [];
  const key = barcodeKey(digits);
  if (!key) return [];

  const variants: string[] = [];
  const add = (v: string) => {
    if (v.length >= 6 && v.length <= 14 && !variants.includes(v)) {
      variants.push(v);
    }
  };

  if (key.length <= 12) add(key.padStart(12, '0'));
  if (key.length <= 13) add(key.padStart(13, '0'));
  if (key.length <= 14) add(key.padStart(14, '0'));
  if (digits.length >= 6 && digits.length <= 14) add(digits);
  return variants;
}

async function rateLimitPause(skipWait: boolean, gapMs = MIN_REQUEST_GAP_MS): Promise<void> {
  if (skipWait) return;
  const now = Date.now();
  const wait = gapMs - (now - lastRequestAt);
  if (wait > 0) {
    await new Promise((r) => setTimeout(r, wait));
  }
  lastRequestAt = Date.now();
}

/** Normalize Walmart CDN image URL to a crisp 400px white-bg square pack shot. */
export function normalizeWalmartImageUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;
  try {
    const u = new URL(trimmed);
    const host = u.hostname.toLowerCase();
    if (host.endsWith('walmartimages.com') || host.endsWith('walmartimages.ca')) {
      u.protocol = 'https:';
      if (host.endsWith('walmartimages.com')) {
        u.searchParams.set('odnHeight', '400');
        u.searchParams.set('odnWidth', '400');
        u.searchParams.set('odnBg', 'FFFFFF');
      }
      return u.toString();
    }
    return null;
  } catch {
    return null;
  }
}

const RETAILER_HOST_LABELS: [RegExp, string][] = [
  [/walmartimages\.(?:com|ca)$/i, 'Walmart'],
  [/(?:target\.scene7\.com|target\.com)$/i, 'Target'],
  [/(?:media-amazon\.com|ssl-images-amazon\.com|images-amazon\.com)$/i, 'Amazon'],
  [/kroger\.com$/i, 'Kroger'],
  [/heb\.com$/i, 'H-E-B'],
  [/albertsons-media\.com$/i, 'Albertsons'],
  [/(?:drugstore\.com|walgreens\.com)$/i, 'Walgreens'],
  [/cvs\.com$/i, 'CVS'],
  [/(?:costco\.com|costcobusinessdelivery\.com)$/i, 'Costco'],
  [/samsclub\.com$/i, "Sam's Club"],
  [/meijer\.com$/i, 'Meijer'],
  [/publix\.com$/i, 'Publix'],
  [/ebayimg\.com$/i, 'eBay'],
];

/** Derive an honest, human-readable retailer/source label from an image hostname. */
export function inferRetailerLabel(rawUrl: string): string {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    for (const [re, label] of RETAILER_HOST_LABELS) {
      if (re.test(host)) return label;
    }
    return 'UPCitemdb';
  } catch {
    return 'UPCitemdb';
  }
}

const JUNK_IMAGE_RE = /(?:\.svg(?:$|\?)|no[-_]?image|placeholder|spacer\.gif|1x1\.)/i;

/**
 * Normalize any product image URL returned by UPCitemdb:
 *   - `walmartimages.com` -> 400px white-bg HTTPS pack shot (`isWalmart: true`)
 *   - Clean non-Walmart retailer/manufacturer HTTPS URL -> accepted as lower-ranked candidate
 *   - Rejects non-HTTP(S), credentials, direct IPs, SVGs, and obvious placeholders.
 */
export function normalizeCatalogImageUrl(
  raw: string,
): { url: string; isWalmart: boolean; sourceLabel: string } | null {
  const trimmed = raw.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;
  if (JUNK_IMAGE_RE.test(trimmed)) return null;

  const wm = normalizeWalmartImageUrl(trimmed);
  if (wm) {
    return { url: wm, isWalmart: true, sourceLabel: 'Walmart' };
  }

  try {
    const u = new URL(trimmed);
    if (u.username || u.password) return null;
    const host = u.hostname.toLowerCase();
    if (!host || !host.includes('.') || net.isIP(host)) return null;
    u.protocol = 'https:';
    const normalized = u.toString();
    return {
      url: normalized,
      isWalmart: false,
      sourceLabel: inferRetailerLabel(normalized),
    };
  } catch {
    return null;
  }
}

/** Extract product items from Walmart's `__NEXT_DATA__` JSON or search payload. */
export function parseWalmartSearchHtml(html: string): ExtractedCatalogItem[] {
  const m = /<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i.exec(html);
  if (!m?.[1]) return [];
  try {
    const parsed = JSON.parse(m[1]) as Record<string, unknown>;
    return extractWalmartItemsFromJson(parsed);
  } catch {
    return [];
  }
}

/** Recursively extract Walmart product `{ name, image, upcs }` entries from a JSON structure. */
export function extractWalmartItemsFromJson(root: unknown): ExtractedCatalogItem[] {
  const results: ExtractedCatalogItem[] = [];
  const seen = new Set<string>();

  const walk = (node: unknown, depth: number) => {
    if (!node || typeof node !== 'object' || depth > 10 || results.length >= 12) return;
    if (Array.isArray(node)) {
      for (const el of node) walk(el, depth + 1);
      return;
    }
    const obj = node as Record<string, unknown>;
    const name =
      typeof obj.name === 'string'
        ? obj.name.trim()
        : typeof obj.title === 'string'
          ? obj.title.trim()
          : '';
    const imageInfo = obj.imageInfo as
      | { thumbnailUrl?: string; allImages?: { url?: string }[] }
      | undefined;
    const rawUrl =
      (typeof obj.image === 'string' && obj.image) ||
      (typeof imageInfo?.thumbnailUrl === 'string' && imageInfo.thumbnailUrl) ||
      (typeof imageInfo?.allImages?.[0]?.url === 'string' && imageInfo.allImages[0].url) ||
      (typeof obj.thumbnailUrl === 'string' && obj.thumbnailUrl) ||
      '';

    if (name && rawUrl && /walmartimages\.com/i.test(rawUrl)) {
      const normalized = normalizeWalmartImageUrl(rawUrl);
      if (normalized && !seen.has(normalized)) {
        seen.add(normalized);
        const upcs: string[] = [];
        for (const k of ['upc', 'gtin', 'gtin13', 'barcode']) {
          const val = obj[k];
          if (typeof val === 'string' && /\d{6,14}/.test(val)) {
            upcs.push(val.replace(/\D/g, ''));
          }
        }
        results.push({
          name,
          image: normalized,
          upcs,
          isWalmart: true,
          sourceLabel: 'Walmart',
        });
      }
    }

    for (const val of Object.values(obj)) {
      if (val && typeof val === 'object') walk(val, depth + 1);
    }
  };

  walk(root, 0);
  return results;
}

/**
 * Parse UPCitemdb lookup/search response into extracted catalog items, keeping
 * both Walmart CDN pack shots (ranked first, 400px white-bg normalized) and
 * clean non-Walmart retailer/manufacturer images with honest source labels.
 */
export function parseUpcItemDbResponse(body: unknown): ExtractedCatalogItem[] {
  if (!body || typeof body !== 'object') return [];
  const items = (body as { items?: unknown[] }).items;
  if (!Array.isArray(items)) return [];

  const walmartItems: ExtractedCatalogItem[] = [];
  const otherItems: ExtractedCatalogItem[] = [];
  const seen = new Set<string>();

  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue;
    const obj = raw as Record<string, unknown>;
    const title = typeof obj.title === 'string' ? obj.title.trim() : '';
    const brand = typeof obj.brand === 'string' ? obj.brand.trim() : '';
    const images = Array.isArray(obj.images) ? obj.images : [];
    const upcs: string[] = [];
    for (const k of ['upc', 'ean', 'gtin', 'gtin13', 'barcode']) {
      const val = obj[k];
      if (typeof val === 'string' && /\d{6,14}/.test(val)) {
        upcs.push(val.replace(/\D/g, ''));
      }
    }

    for (const img of images) {
      if (typeof img !== 'string') continue;
      const norm = normalizeCatalogImageUrl(img);
      if (!norm || seen.has(norm.url)) continue;
      seen.add(norm.url);
      const entry: ExtractedCatalogItem = {
        name: title || brand || (norm.isWalmart ? 'Walmart product' : 'Product'),
        ...(brand ? { brand } : {}),
        image: norm.url,
        upcs,
        isWalmart: norm.isWalmart,
        sourceLabel: norm.sourceLabel,
      };
      if (norm.isWalmart) {
        walmartItems.push(entry);
      } else {
        otherItems.push(entry);
      }
    }
  }

  return [...walmartItems, ...otherItems];
}

const STOP_WORDS = new Set([
  'the',
  'and',
  'with',
  'for',
  'from',
  'oz',
  'lb',
  'ct',
  'pk',
  'pack',
  'fl',
  'ml',
  'g',
  'mg',
]);

function significantWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
}

function matchesQuery(candidateName: string, queryName: string, brand: string | null): boolean {
  const hay = candidateName.toLowerCase();
  const nameWords = significantWords(queryName);
  const brandWords = significantWords(brand ?? '');
  if (nameWords.length === 0) return false;
  const matched = nameWords.filter((w) => hay.includes(w));
  const minReq = Math.max(1, Math.ceil(nameWords.length * 0.6));
  if (matched.length < minReq) return false;
  if (brandWords.length > 0 && !brandWords.some((w) => hay.includes(w))) return false;
  return true;
}

function itemMatchesBarcode(item: ExtractedCatalogItem, barcode: string): boolean {
  const targetKey = barcodeKey(barcode);
  if (!targetKey) return false;
  return item.upcs.some((u) => barcodeKey(u) === targetKey);
}

function itemMatchText(item: ExtractedCatalogItem): string {
  return [item.brand, item.name].filter(Boolean).join(' ');
}

async function queryUpcItemDbLookup(
  upcVariant: string,
  fetchImpl: typeof fetch,
  skipWait: boolean,
  requestGapMs?: number,
): Promise<{ items: ExtractedCatalogItem[]; rateLimited: boolean }> {
  try {
    await rateLimitPause(skipWait, requestGapMs);
    const res = await fetchImpl(
      `https://api.upcitemdb.com/prod/trial/lookup?upc=${encodeURIComponent(upcVariant)}`,
      {
        headers: { Accept: 'application/json', 'User-Agent': 'BodyTracker/1.0' },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      },
    );
    if (res.status === 429) return { items: [], rateLimited: true };
    if (!res.ok) return { items: [], rateLimited: false };
    return { items: parseUpcItemDbResponse(await res.json()), rateLimited: false };
  } catch {
    return { items: [], rateLimited: false };
  }
}

async function queryUpcItemDbSearch(
  query: string,
  fetchImpl: typeof fetch,
  skipWait: boolean,
  requestGapMs?: number,
): Promise<{ items: ExtractedCatalogItem[]; rateLimited: boolean }> {
  if (query.length < 3) return { items: [], rateLimited: false };
  try {
    await rateLimitPause(skipWait, requestGapMs);
    const res = await fetchImpl(
      `https://api.upcitemdb.com/prod/trial/search?s=${encodeURIComponent(query)}&type=product`,
      {
        headers: { Accept: 'application/json', 'User-Agent': 'BodyTracker/1.0' },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      },
    );
    if (res.status === 429) return { items: [], rateLimited: true };
    if (!res.ok) return { items: [], rateLimited: false };
    return { items: parseUpcItemDbResponse(await res.json()), rateLimited: false };
  } catch {
    return { items: [], rateLimited: false };
  }
}

async function queryWalmartSearch(
  query: string,
  fetchImpl: typeof fetch,
  skipWait: boolean,
): Promise<ExtractedCatalogItem[]> {
  if (query.length < 3) return [];
  try {
    await rateLimitPause(skipWait);
    const res = await fetchImpl(
      `https://www.walmart.com/search?q=${encodeURIComponent(query)}`,
      {
        headers: {
          'User-Agent': 'BodyTracker/1.0',
          Accept: 'text/html,application/json',
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      },
    );
    if (!res.ok) return [];
    const ct = (res.headers.get('content-type') ?? '').toLowerCase();
    return ct.includes('json')
      ? extractWalmartItemsFromJson(await res.json())
      : parseWalmartSearchHtml(await res.text());
  } catch {
    return [];
  }
}

function registerCandidatesTrusted(candidates: WalmartImageCandidate[]): void {
  for (const c of candidates) {
    if (!c.isWalmart) registerTrustedImageUrl(c.url);
  }
}

/**
 * Detailed pack-shot lookup returning candidates plus cache/rate-limit metadata
 * (used by both `fetchWalmartImages` and the top-50 background prefetch runner).
 */
export async function fetchWalmartImagesDetailed(
  opts: {
    barcode: string | null;
    name: string;
    brand: string | null;
  },
  extra?: {
    fetchImpl?: typeof fetch;
    cacheStore?: PackshotCacheStore | null;
    /** Skip in-memory cache (used when inspecting persistent store directly). */
    skipMemoryCache?: boolean;
    /** Override inter-request spacing for UPCitemdb (e.g. prefetch spacing). */
    requestGapMs?: number;
  },
): Promise<PackshotLookupResult> {
  const fetchImpl = extra?.fetchImpl ?? fetch;
  const cacheStore = extra?.cacheStore ?? null;
  const cacheKey = packshotCacheKey(opts);

  if (!extra?.skipMemoryCache) {
    const memHit = walmartCache.get(cacheKey);
    if (memHit) {
      registerCandidatesTrusted(memHit);
      return { candidates: memHit, fromCache: true, rateLimited: false };
    }
  }

  if (cacheStore) {
    const dbHit = await cacheStore.get(cacheKey).catch(() => null);
    if (dbHit) {
      const ttl = dbHit.isHit ? SUCCESS_CACHE_TTL_MS : FAILURE_CACHE_TTL_MS;
      walmartCache.set(cacheKey, dbHit.candidates, ttl);
      registerCandidatesTrusted(dbHit.candidates);
      return { candidates: dbHit.candidates, fromCache: true, rateLimited: false };
    }
  }

  const isCustomFetch = fetchImpl !== fetch;
  const cleanName = opts.name.replace(/\(.*?\)/g, ' ').replace(/,/g, ' ').trim();
  const cleanBrand = (opts.brand ?? '').replace(/\(.*?\)/g, ' ').trim();
  const nameQuery = `${cleanBrand} ${cleanName}`.trim();
  const digits = (opts.barcode ?? '').replace(/\D/g, '');

  const out: WalmartImageCandidate[] = [];
  const seen = new Set<string>();
  let rateLimited = false;

  const push = (c: WalmartImageCandidate) => {
    if (seen.has(c.url)) return;
    seen.add(c.url);
    out.push(c);
  };

  // 1. Primary: UPCitemdb UPC lookup across UPC-12, EAN-13 leading-zero, and GTIN-14 variants
  //    (Nick-approved 2026-12-16 despite trial tier; do not remove without his say-so.)
  const variants = digits.length >= 6 ? buildUpcVariants(digits) : [];
  for (const variant of variants) {
    const res = await queryUpcItemDbLookup(
      variant,
      fetchImpl,
      isCustomFetch,
      extra?.requestGapMs,
    );
    if (res.rateLimited) {
      rateLimited = true;
      break;
    }
    for (const item of res.items) {
      const exactUpc = itemMatchesBarcode(item, digits);
      if (exactUpc || matchesQuery(itemMatchText(item), cleanName, cleanBrand || null)) {
        push({
          url: item.image,
          matchedName: item.name,
          byUpc: exactUpc,
          isWalmart: item.isWalmart,
          sourceLabel: item.sourceLabel,
        });
      }
    }
    if (out.length > 0) break;
  }

  // 2. Fallback 1: UPCitemdb brand+name keyword search whenever UPC routes yield no verified hits
  //    (never barcode-only search; skipped if UPCitemdb just returned HTTP 429).
  if (out.length === 0 && !rateLimited && nameQuery.length >= 3) {
    const res = await queryUpcItemDbSearch(
      nameQuery,
      fetchImpl,
      isCustomFetch,
      extra?.requestGapMs,
    );
    if (res.rateLimited) {
      rateLimited = true;
    } else {
      for (const item of res.items) {
        const exactUpc = digits.length >= 6 && itemMatchesBarcode(item, digits);
        if (exactUpc || matchesQuery(itemMatchText(item), cleanName, cleanBrand || null)) {
          push({
            url: item.image,
            matchedName: item.name,
            byUpc: exactUpc,
            isWalmart: item.isWalmart,
            sourceLabel: item.sourceLabel,
          });
        }
      }
    }
  }

  // 3. Fallback 2 (last resort): direct walmart.com brand+name search (never barcode-only;
  //    fails silently on bot challenge / timeout).
  if (out.length === 0 && nameQuery.length >= 3) {
    const items = await queryWalmartSearch(nameQuery, fetchImpl, isCustomFetch);
    for (const item of items) {
      const exactUpc = digits.length >= 6 && itemMatchesBarcode(item, digits);
      if (exactUpc || matchesQuery(itemMatchText(item), cleanName, cleanBrand || null)) {
        push({
          url: item.image,
          matchedName: item.name,
          byUpc: exactUpc,
          isWalmart: true,
          sourceLabel: 'Walmart',
        });
      }
    }
  }

  // Rank Walmart CDN 400px white-bg pack shots first, then exact-UPC hits, then other retailers
  out.sort((a, b) => {
    if (a.isWalmart !== b.isWalmart) return a.isWalmart ? -1 : 1;
    if (a.byUpc !== b.byUpc) return a.byUpc ? -1 : 1;
    return 0;
  });

  const finalCandidates = out.slice(0, 4);
  registerCandidatesTrusted(finalCandidates);

  const ttlMs = finalCandidates.length > 0 ? SUCCESS_CACHE_TTL_MS : FAILURE_CACHE_TTL_MS;
  walmartCache.set(cacheKey, finalCandidates, ttlMs);
  if (cacheStore) {
    await cacheStore.set(cacheKey, finalCandidates, ttlMs).catch(() => {});
  }

  return { candidates: finalCandidates, fromCache: false, rateLimited };
}

/**
 * Look up catalog pack-shot images via UPCitemdb (UPC variants -> brand+name)
 * with direct walmart.com search as last-resort fallback.
 * Gracefully returns [] if rate-limited, challenged, or unreachable.
 */
export async function fetchWalmartImages(
  opts: {
    barcode: string | null;
    name: string;
    brand: string | null;
  },
  fetchImpl: typeof fetch = fetch,
  cacheStore?: PackshotCacheStore | null,
): Promise<WalmartImageCandidate[]> {
  const res = await fetchWalmartImagesDetailed(opts, { fetchImpl, cacheStore });
  return res.candidates;
}
