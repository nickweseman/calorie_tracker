import { barcodeKey } from '@eats/shared';
import { TtlCache } from './external.ts';

/**
 * Walmart pack-shot candidate lookup (Phase 15 WS1, audited).
 *
 * Looks up Walmart catalog pack-shot images directly from Walmart search:
 *   1. By UPC (verifying returned item UPC/GTIN or name/brand match — never blindly accepting unverified results)
 *   2. Falling back to brand + name when UPC yields no verified hits
 *
 * No third-party trial APIs (e.g. upcitemdb) are used. Respects rate limits and
 * fails silently on bot-challenges/timeouts so the Polish picker is never slowed down.
 */

const FETCH_TIMEOUT_MS = 6_000;
const CACHE_TTL_MS = 30 * 60_000; // 30 minutes
const MIN_REQUEST_GAP_MS = 350; // polite rate limit

export interface WalmartImageCandidate {
  url: string;
  matchedName: string;
  byUpc: boolean;
}

interface ExtractedWalmartItem {
  name: string;
  image: string;
  upcs: string[];
}

let walmartCache = new TtlCache<WalmartImageCandidate[]>(CACHE_TTL_MS);
let lastRequestAt = 0;

/** Reset module cache/throttle (used by unit tests). */
export function resetWalmartCache(): void {
  walmartCache = new TtlCache<WalmartImageCandidate[]>(CACHE_TTL_MS);
  lastRequestAt = 0;
}

async function rateLimitPause(skipWait: boolean): Promise<void> {
  if (skipWait) return;
  const now = Date.now();
  const wait = MIN_REQUEST_GAP_MS - (now - lastRequestAt);
  if (wait > 0) {
    await new Promise((r) => setTimeout(r, wait));
  }
  lastRequestAt = Date.now();
}

/** Normalize Walmart CDN image URL to a crisp 400px square pack shot. */
export function normalizeWalmartImageUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;
  try {
    const u = new URL(trimmed);
    if (u.hostname.endsWith('walmartimages.com')) {
      u.searchParams.set('odnHeight', '400');
      u.searchParams.set('odnWidth', '400');
      u.searchParams.set('odnBg', 'FFFFFF');
      return u.toString();
    }
    return null;
  } catch {
    return null;
  }
}

/** Extract product items from Walmart's `__NEXT_DATA__` JSON or search payload. */
export function parseWalmartSearchHtml(html: string): ExtractedWalmartItem[] {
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
export function extractWalmartItemsFromJson(root: unknown): ExtractedWalmartItem[] {
  const results: ExtractedWalmartItem[] = [];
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
        results.push({ name, image: normalized, upcs });
      }
    }

    for (const val of Object.values(obj)) {
      if (val && typeof val === 'object') walk(val, depth + 1);
    }
  };

  walk(root, 0);
  return results;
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

function itemMatchesBarcode(item: ExtractedWalmartItem, barcode: string): boolean {
  const targetKey = barcodeKey(barcode);
  if (!targetKey) return false;
  return item.upcs.some((u) => barcodeKey(u) === targetKey);
}

async function queryWalmartSearch(
  query: string,
  fetchImpl: typeof fetch,
  skipWait: boolean,
): Promise<ExtractedWalmartItem[]> {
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

/**
 * Look up Walmart catalog pack-shot images by UPC first (verifying UPC or name/brand),
 * then falling back to brand + name when UPC yields no verified hits.
 * Gracefully returns [] if rate-limited, challenged, or unreachable.
 */
export async function fetchWalmartImages(
  opts: {
    barcode: string | null;
    name: string;
    brand: string | null;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<WalmartImageCandidate[]> {
  const cacheKey = `${opts.barcode ?? ''}|${opts.brand ?? ''}|${opts.name}`.toLowerCase();
  const cached = walmartCache.get(cacheKey);
  if (cached) return cached;

  const isCustomFetch = fetchImpl !== fetch;
  const cleanName = opts.name.replace(/\(.*?\)/g, ' ').replace(/,/g, ' ').trim();
  const cleanBrand = (opts.brand ?? '').replace(/\(.*?\)/g, ' ').trim();
  const out: WalmartImageCandidate[] = [];
  const seen = new Set<string>();

  const push = (c: WalmartImageCandidate) => {
    if (seen.has(c.url)) return;
    seen.add(c.url);
    out.push(c);
  };

  // 1. Try UPC query first when barcode is present — verify UPC match or name/brand match
  const digits = (opts.barcode ?? '').replace(/\D/g, '');
  if (digits.length >= 6) {
    const items = await queryWalmartSearch(digits, fetchImpl, isCustomFetch);
    for (const item of items) {
      const exactUpc = itemMatchesBarcode(item, digits);
      if (exactUpc || matchesQuery(item.name, cleanName, cleanBrand || null)) {
        push({
          url: item.image,
          matchedName: item.name,
          byUpc: exactUpc,
        });
        if (out.length >= 4) break;
      }
    }
  }

  // 2. Fall back to brand + name when no verified UPC hit was found
  if (out.length === 0) {
    const nameQuery = `${cleanBrand} ${cleanName}`.trim();
    const items = await queryWalmartSearch(nameQuery, fetchImpl, isCustomFetch);
    for (const item of items) {
      if (matchesQuery(item.name, cleanName, cleanBrand || null)) {
        push({
          url: item.image,
          matchedName: item.name,
          byUpc: false,
        });
        if (out.length >= 4) break;
      }
    }
  }

  walmartCache.set(cacheKey, out, CACHE_TTL_MS);
  return out;
}
