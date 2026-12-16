import { barcodeKey } from '@eats/shared';
import { TtlCache } from './external.ts';

/**
 * Walmart pack-shot candidate lookup (Phase 15 WS1).
 *
 * Looks up clean white-background Walmart catalog pack shots by UPC first,
 * then by brand + name, respecting rate limits and failing silently on any
 * block/challenge/timeout so the Polish picker is never slowed down.
 */

const FETCH_TIMEOUT_MS = 6_000;
const CACHE_TTL_MS = 30 * 60_000; // 30 minutes
const MIN_REQUEST_GAP_MS = 350; // polite rate limit

export interface WalmartImageCandidate {
  url: string;
  matchedName: string;
  byUpc: boolean;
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
    return trimmed;
  } catch {
    return null;
  }
}

/** Extract product items from Walmart's `__NEXT_DATA__` JSON or search payload. */
export function parseWalmartSearchHtml(html: string): { name: string; image: string }[] {
  const m = /<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i.exec(html);
  if (!m?.[1]) return [];
  try {
    const parsed = JSON.parse(m[1]) as Record<string, unknown>;
    return extractWalmartItemsFromJson(parsed);
  } catch {
    return [];
  }
}

/** Recursively extract Walmart product `{ name, image }` entries from a JSON structure. */
export function extractWalmartItemsFromJson(root: unknown): { name: string; image: string }[] {
  const results: { name: string; image: string }[] = [];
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
    const imageInfo = obj.imageInfo as { thumbnailUrl?: string; allImages?: { url?: string }[] } | undefined;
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
        results.push({ name, image: normalized });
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
 * Parse UPCitemdb trial response, prioritizing Walmart CDN (`walmartimages.com`)
 * pack shots when present.
 */
export function parseUpcItemDbResponse(body: unknown): WalmartImageCandidate[] {
  if (!body || typeof body !== 'object') return [];
  const items = (body as { items?: unknown[] }).items;
  if (!Array.isArray(items)) return [];

  const out: WalmartImageCandidate[] = [];
  const seen = new Set<string>();
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as { title?: unknown; images?: unknown[] };
    const title = typeof item.title === 'string' ? item.title.trim() : '';
    const images = Array.isArray(item.images) ? item.images : [];
    for (const img of images) {
      if (typeof img !== 'string') continue;
      if (!/walmartimages\.com/i.test(img)) continue;
      const url = normalizeWalmartImageUrl(img);
      if (!url || seen.has(url)) continue;
      seen.add(url);
      out.push({ url, matchedName: title || 'Walmart product', byUpc: true });
    }
  }
  return out;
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

/**
 * Look up Walmart catalog pack-shot images by UPC first, then by brand+name.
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
  const out: WalmartImageCandidate[] = [];
  const seen = new Set<string>();

  const push = (c: WalmartImageCandidate) => {
    if (seen.has(c.url)) return;
    seen.add(c.url);
    out.push(c);
  };

  // 1. UPC lookup via public UPCitemdb (returns Walmart CDN pack shots for Great Value & US retail UPCs)
  if (opts.barcode) {
    const digits = opts.barcode.replace(/\D/g, '');
    const upc12 = digits.length >= 12 ? digits.slice(-12) : barcodeKey(digits).padStart(12, '0');
    if (upc12.length === 12) {
      try {
        await rateLimitPause(isCustomFetch);
        const res = await fetchImpl(
          `https://api.upcitemdb.com/prod/trial/lookup?upc=${encodeURIComponent(upc12)}`,
          {
            headers: { Accept: 'application/json', 'User-Agent': 'BodyTracker/1.0' },
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          },
        );
        if (res.ok) {
          const body = await res.json();
          for (const hit of parseUpcItemDbResponse(body)) {
            push(hit);
          }
        }
      } catch {
        // ignore transient errors
      }
    }
  }

  // 2. Walmart search fallback by UPC or brand+name (fails silently if blocked/challenged)
  if (out.length === 0) {
    const cleanName = opts.name.replace(/\(.*?\)/g, ' ').replace(/,/g, ' ').trim();
    const cleanBrand = (opts.brand ?? '').replace(/\(.*?\)/g, ' ').trim();
    const query = opts.barcode
      ? opts.barcode.replace(/\D/g, '')
      : `${cleanBrand} ${cleanName}`.trim();

    if (query.length >= 3) {
      try {
        await rateLimitPause(isCustomFetch);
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
        if (res.ok) {
          const ct = (res.headers.get('content-type') ?? '').toLowerCase();
          const items = ct.includes('json')
            ? extractWalmartItemsFromJson(await res.json())
            : parseWalmartSearchHtml(await res.text());
          for (const item of items) {
            if (opts.barcode || matchesQuery(item.name, cleanName, cleanBrand || null)) {
              push({
                url: item.image,
                matchedName: item.name,
                byUpc: Boolean(opts.barcode),
              });
              if (out.length >= 4) break;
            }
          }
        }
      } catch {
        // ignore bot-block / timeout / network errors gracefully
      }
    }
  }

  walmartCache.set(cacheKey, out, CACHE_TTL_MS);
  return out;
}
