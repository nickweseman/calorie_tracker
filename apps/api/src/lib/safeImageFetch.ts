import dns from 'node:dns/promises';
import net from 'node:net';

/**
 * Restricted remote image fetcher for icon-proxy and candidate caching (Phase 15 audit Fix 4).
 *
 * Security controls:
 *  - HTTPS only
 *  - Strict hostname allowlist (Open Food Facts, FatSecret, Walmart image CDNs only)
 *  - DNS lookup checking every resolved IPv4/IPv6 address is public (no loopback/private/link-local)
 *  - Manual redirect handling (max 3 hops), re-validating every Location URL
 *  - Streaming byte-cap (aborts immediately when body exceeds maxBytes)
 *  - Strict raster MIME allowlist (JPEG, PNG, WebP only — never SVG)
 */

const ALLOWED_HOST_SUFFIXES = [
  'openfoodfacts.org',
  'fatsecret.com',
  'ftscrt.com',
  'walmartimages.com',
  // Common US retail & manufacturer product-image CDNs surfaced by UPCitemdb
  'scene7.com',
  'media-amazon.com',
  'ssl-images-amazon.com',
  'images-amazon.com',
  'kroger.com',
  'albertsons-media.com',
  'drugstore.com',
  'walgreens.com',
  'heb.com',
  'meijer.com',
  'costco.com',
  'costcobusinessdelivery.com',
  'samsclub.com',
  'publix.com',
  'target.com',
  'cvs.com',
  'syndigo.com',
  '1worldsync.com',
  'salsify.com',
  'ebayimg.com',
  'gstatic.com',
] as const;

const ALLOWED_EXACT_HOSTS = new Set<string>([
  'd2eawub7utcl6.cloudfront.net', // FatSecret CloudFront CDN
]);

const ALLOWED_RASTER_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_REDIRECTS = 3;
const MAX_TRUSTED_CANDIDATE_URLS = 4_000;

/**
 * Exact HTTPS image URLs discovered by server-side UPCitemdb lookups.
 * Allows icon-proxy / candidate caching to fetch verified retailer/manufacturer
 * pack shots even when hosted on a brand's own CDN, while still enforcing
 * HTTPS-only, public-DNS check, redirect validation, byte cap, and raster-only MIME.
 */
const trustedCandidateUrls = new Set<string>();

export function registerTrustedImageUrl(rawUrl: string): void {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return;
    if (net.isIP(parsed.hostname.toLowerCase())) return;
    const normalized = parsed.toString();
    trustedCandidateUrls.delete(normalized);
    trustedCandidateUrls.add(normalized);
    while (trustedCandidateUrls.size > MAX_TRUSTED_CANDIDATE_URLS) {
      const oldest = trustedCandidateUrls.values().next().value;
      if (oldest === undefined) break;
      trustedCandidateUrls.delete(oldest);
    }
  } catch {
    // ignore malformed URLs
  }
}

export function isTrustedImageUrl(rawUrl: string): boolean {
  try {
    return trustedCandidateUrls.has(new URL(rawUrl.trim()).toString());
  } catch {
    return false;
  }
}

export function resetTrustedImageUrls(): void {
  trustedCandidateUrls.clear();
}

export class UnsafeImageUrlError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'UnsafeImageUrlError';
    this.statusCode = statusCode;
  }
}

export function isAllowedImageHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, '');
  if (!h) return false;
  if (ALLOWED_EXACT_HOSTS.has(h)) return true;
  return ALLOWED_HOST_SUFFIXES.some((suffix) => h === suffix || h.endsWith(`.${suffix}`));
}

/** True when an IPv4 or IPv6 address is loopback, private, link-local, or reserved. */
export function isPrivateIp(ip: string): boolean {
  const cleaned = ip.trim().toLowerCase();
  // IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1)
  if (cleaned.startsWith('::ffff:')) {
    const v4 = cleaned.slice(7);
    if (net.isIPv4(v4)) return isPrivateIp(v4);
  }
  if (net.isIPv4(cleaned)) {
    const parts = cleaned.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b !== undefined && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b !== undefined && b >= 64 && b <= 127) return true; // CGNAT
    if (a !== undefined && a >= 224) return true; // multicast / reserved
    return false;
  }
  if (net.isIPv6(cleaned)) {
    if (cleaned === '::' || cleaned === '::1') return true;
    if (cleaned.startsWith('fc') || cleaned.startsWith('fd')) return true; // ULA fc00::/7
    if (/^fe[89ab]/.test(cleaned)) return true; // link-local fe80::/10
    if (cleaned.startsWith('ff')) return true; // multicast
    return false;
  }
  return true;
}

async function validateUrlAndDns(
  rawUrl: string,
  lookupImpl: typeof dns.lookup,
  skipDns: boolean,
  trustedHost?: string | null,
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new UnsafeImageUrlError('Invalid image URL.', 400);
  }
  if (parsed.protocol !== 'https:') {
    throw new UnsafeImageUrlError('Only HTTPS image URLs are allowed.', 400);
  }
  if (parsed.username || parsed.password) {
    throw new UnsafeImageUrlError('Credentials in image URL are not allowed.', 400);
  }
  const host = parsed.hostname.toLowerCase();
  if (net.isIP(host)) {
    throw new UnsafeImageUrlError('Direct IP image URLs are not allowed.', 400);
  }
  const allowedByTrust =
    isTrustedImageUrl(parsed.toString()) || (Boolean(trustedHost) && host === trustedHost);
  if (!isAllowedImageHost(host) && !allowedByTrust) {
    throw new UnsafeImageUrlError(`Host "${host}" is not an allowed food-image source.`, 400);
  }
  if (!skipDns) {
    let records: { address: string }[];
    try {
      records = await lookupImpl(host, { all: true });
    } catch {
      throw new UnsafeImageUrlError('Could not resolve image host.', 502);
    }
    if (!records.length || records.some((r) => isPrivateIp(r.address))) {
      throw new UnsafeImageUrlError('Resolved image host address is not public.', 400);
    }
  }
  return parsed;
}

async function readStreamWithLimit(res: Response, maxBytes: number): Promise<Buffer> {
  const contentLength = Number(res.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new UnsafeImageUrlError('Remote image exceeds size limit.', 400);
  }
  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      throw new UnsafeImageUrlError('Remote image exceeds size limit.', 400);
    }
    return buf;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new UnsafeImageUrlError('Remote image exceeds size limit.', 400);
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

export interface SafeFetchedImage {
  buffer: Buffer;
  mime: 'image/jpeg' | 'image/png' | 'image/webp';
  finalUrl: string;
}

/**
 * Fetch a remote food image safely with strict host allowlist, DNS private-IP
 * verification, manual redirect revalidation, streaming byte cap, and raster-only MIME check.
 */
export async function fetchSafeRemoteImage(
  rawUrl: string,
  opts?: {
    maxBytes?: number;
    minBytes?: number;
    timeoutMs?: number;
    userAgent?: string;
    fetchImpl?: typeof fetch;
    lookupImpl?: typeof dns.lookup;
    /** Only for unit tests using mocked fetchImpl against synthetic allowlisted URLs. */
    skipDnsForTest?: boolean;
  },
): Promise<SafeFetchedImage> {
  const maxBytes = opts?.maxBytes ?? 2_500_000;
  const minBytes = opts?.minBytes ?? 100;
  const timeoutMs = opts?.timeoutMs ?? 8_000;
  const ua = opts?.userAgent ?? 'BodyTracker/1.0';
  const fetchImpl = opts?.fetchImpl ?? fetch;
  const lookupImpl = opts?.lookupImpl ?? dns.lookup;
  const skipDns = Boolean(opts?.skipDnsForTest);

  let currentUrl = rawUrl.trim();
  let trustedOriginHost: string | null = null;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const parsed = await validateUrlAndDns(currentUrl, lookupImpl, skipDns, trustedOriginHost);
    if (hop === 0 && isTrustedImageUrl(parsed.toString())) {
      trustedOriginHost = parsed.hostname.toLowerCase();
    }
    const res = await fetchImpl(parsed.toString(), {
      headers: { 'User-Agent': ua, Accept: 'image/webp,image/png,image/jpeg,*/*;q=0.1' },
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) throw new UnsafeImageUrlError('Redirect missing Location header.', 502);
      if (hop === MAX_REDIRECTS) {
        throw new UnsafeImageUrlError('Too many redirects fetching remote image.', 502);
      }
      currentUrl = new URL(loc, parsed).toString();
      continue;
    }

    if (!res.ok) {
      throw new UnsafeImageUrlError(`Remote image returned HTTP ${res.status}.`, 502);
    }

    const rawMime = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
    const mime = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
    if (!ALLOWED_RASTER_MIMES.has(mime)) {
      throw new UnsafeImageUrlError('Remote URL did not return a JPEG, PNG, or WebP image.', 400);
    }

    const buffer = await readStreamWithLimit(res, maxBytes);
    if (buffer.byteLength < minBytes) {
      throw new UnsafeImageUrlError('Remote image is empty or too small.', 400);
    }

    return {
      buffer,
      mime: mime as 'image/jpeg' | 'image/png' | 'image/webp',
      finalUrl: parsed.toString(),
    };
  }

  throw new UnsafeImageUrlError('Could not fetch remote image.', 502);
}
