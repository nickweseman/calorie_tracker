import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import sharp from 'sharp';
import {
  CURATED_GENERIC_ICONS,
  getCuratedGenericIcon,
  matchCuratedGenericIcon,
  searchCuratedGenericIcons,
} from '@eats/shared';
import { buildIconCandidates } from '../src/lib/curation.ts';
import {
  analyzePhotoHeuristics,
  computeDHash,
  downscalePhoto,
  hammingDistance,
  MASTER_SIZE,
  normalizeFoodPhoto,
  TILE_BG,
} from '../src/lib/photoNormalize.ts';
import {
  fetchSafeRemoteImage,
  isAllowedImageHost,
  isPrivateIp,
  UnsafeImageUrlError,
} from '../src/lib/safeImageFetch.ts';
import { fetchWalmartImages, resetWalmartCache } from '../src/lib/walmart.ts';

/** Build a synthetic PNG buffer: clean white-background pack shot with distinct texture pattern. */
async function makePackShotPng(
  size = 400,
  boxColor = { r: 210, g: 50, b: 40 },
  pattern: 'vertical' | 'horizontal' | 'diagonal' = 'vertical',
): Promise<Buffer> {
  const raw = Buffer.alloc(size * size * 3);
  const pad = Math.floor(size * 0.2);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 3;
      const inBox = x >= pad && x < size - pad && y >= pad && y < size - pad;
      if (!inBox) {
        raw[i] = 255;
        raw[i + 1] = 255;
        raw[i + 2] = 255;
      } else {
        const mod =
          pattern === 'vertical'
            ? ((x * 255) / size) | 0
            : pattern === 'horizontal'
              ? ((y * 255) / size) | 0
              : (((x + y) * 180) / size) | 0;
        const stripe = (mod % 40) < 20 ? 1 : 0.45;
        raw[i] = Math.min(255, Math.round(boxColor.r * stripe + (mod % 17)));
        raw[i + 1] = Math.min(255, Math.round(boxColor.g * stripe + (mod % 13)));
        raw[i + 2] = Math.min(255, Math.round(boxColor.b * stripe + (mod % 11)));
      }
    }
  }
  return sharp(raw, { raw: { width: size, height: size, channels: 3 } }).png().toBuffer();
}

/** Build a synthetic PNG buffer: dark cluttered hand-held photo (high border noise, dark). */
async function makeClutteredPhotoPng(size = 120): Promise<Buffer> {
  const raw = Buffer.alloc(size * size * 3);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 3;
      // Checkerboard clutter all the way to the border, dim lighting
      const bright = (x + y) % 2 === 0;
      raw[i] = bright ? 95 : 25;
      raw[i + 1] = bright ? 70 : 20;
      raw[i + 2] = bright ? 50 : 15;
    }
  }
  return sharp(raw, { raw: { width: size, height: size, channels: 3 } }).png().toBuffer();
}

describe('Phase 15 generic icon set, fruit coverage & false-friend matcher', () => {
  it('ships >= 215 curated generic icons and every SVG file exists on disk', () => {
    assert.ok(
      CURATED_GENERIC_ICONS.length >= 215,
      `expected >= 215 generic icons, got ${CURATED_GENERIC_ICONS.length}`,
    );
    const webPublic = path.resolve(import.meta.dirname, '../../web/public');
    for (const icon of CURATED_GENERIC_ICONS) {
      const filePath = path.join(webPublic, icon.dataUrl.replace(/^\//, ''));
      assert.ok(fs.existsSync(filePath), `missing SVG asset for ${icon.slug}: ${filePath}`);
    }
  });

  it('resolves every required fruit to its own distinct icon (watermelon never apple)', () => {
    const fruitCases: [string, string][] = [
      ['Watermelon', 'watermelon'],
      ['Seedless Watermelon', 'watermelon'],
      ['Cantaloupe', 'cantaloupe'],
      ['Honeydew Melon', 'honeydew'],
      ['Pineapple', 'pineapple'],
      ['Mango', 'mango'],
      ['Peach', 'peach'],
      ['Nectarine', 'nectarine'],
      ['Plum', 'plum'],
      ['Bartlett Pear', 'pear'],
      ['Kiwi', 'kiwi'],
      ['Red Grapes', 'grapes'],
      ['Green Grapes', 'green_grapes'],
      ['Strawberries', 'strawberry'],
      ['Blueberries', 'blueberry'],
      ['Raspberries', 'raspberry'],
      ['Blackberries', 'blackberry'],
      ['Sweet Cherries', 'cherry'],
      ['Navel Orange', 'orange'],
      ['Clementine', 'clementine'],
      ['Mandarin Orange', 'clementine'],
      ['Ruby Red Grapefruit', 'grapefruit'],
      ['Lemon', 'lemon'],
      ['Lime', 'lime'],
      ['Honeycrisp Apple', 'apple'],
      ['Granny Smith Apple', 'green_apple'],
      ['Banana', 'banana'],
      ['Hass Avocado', 'avocado'],
      ['Coconut', 'coconut'],
      ['Pomegranate', 'pomegranate'],
      ['Fresh Figs', 'fig'],
      ['Medjool Dates', 'date'],
      ['Raisins', 'raisin'],
      ['Dried Cranberries', 'dried_cranberry'],
      ['Dragon Fruit', 'dragon_fruit'],
      ['Papaya', 'papaya'],
      ['Passion Fruit', 'passion_fruit'],
    ];

    const seenSlugs = new Set<string>();
    for (const [name, expected] of fruitCases) {
      const hit = matchCuratedGenericIcon(name);
      assert.equal(hit?.slug, expected, `"${name}" should resolve to ${expected}, got ${hit?.slug}`);
      seenSlugs.add(expected);
    }
    assert.ok(seenSlugs.size >= 34);
  });

  it('enforces false-friend exclusions cleanly', () => {
    assert.equal(matchCuratedGenericIcon('Strawberry Greek Yogurt')?.slug, 'yogurt');
    assert.equal(matchCuratedGenericIcon('Breaded Chicken Breast')?.slug, 'chicken_breast');
    assert.equal(matchCuratedGenericIcon('Roasted Red Pepper Hummus')?.slug, 'hummus');
    assert.equal(matchCuratedGenericIcon('Chicken Burrito')?.slug, 'burrito');
    assert.equal(matchCuratedGenericIcon('Turkey Club Sandwich')?.slug, 'sandwich');
    assert.equal(matchCuratedGenericIcon('Cheeseburger')?.slug, 'burger');
    assert.equal(matchCuratedGenericIcon('Apple Cider Vinegar')?.slug, 'vinegar');
    assert.equal(matchCuratedGenericIcon('Creamy Peanut Butter')?.slug, 'peanut_butter');
    assert.equal(matchCuratedGenericIcon('Unsweetened Almond Milk')?.slug, 'milk');
    assert.equal(matchCuratedGenericIcon('Kosher Dill Pickle')?.slug, 'pickle');
    assert.equal(matchCuratedGenericIcon('Half & Half')?.slug, 'half_and_half');
    assert.equal(matchCuratedGenericIcon('Ranch Dressing')?.slug, 'dressing');
    assert.equal(matchCuratedGenericIcon('Maple Syrup')?.slug, 'syrup');
    assert.equal(matchCuratedGenericIcon('Lowfat Cottage Cheese')?.slug, 'cottage_cheese');
    assert.equal(matchCuratedGenericIcon('Chunk Light Tuna')?.slug, 'tuna');
  });

  it('keeps every pre-Phase-15 generic:<slug> override resolving', () => {
    const legacySlugs = [
      'banana', 'apple', 'berries', 'orange', 'grapes', 'avocado', 'egg',
      'chicken_breast', 'turkey', 'steak', 'ground_beef', 'pork', 'tuna',
      'salmon', 'cottage_cheese', 'yogurt', 'milk', 'cheese', 'butter',
      'rice', 'oats', 'bread', 'tortilla', 'pasta', 'potato', 'sweet_potato',
      'broccoli', 'salad', 'tomato', 'beans', 'protein_shake', 'protein_bar',
      'peanut_butter', 'almonds', 'olive_oil', 'honey', 'coffee',
      'dark_chocolate', 'burger',
    ];
    for (const slug of legacySlugs) {
      assert.ok(getCuratedGenericIcon(slug), `legacy slug "${slug}" must resolve`);
    }
  });

  it('supports variety aliases in browse/search generic picker', () => {
    assert.ok(searchCuratedGenericIcons('Honeycrisp').some((i) => i.slug === 'apple'));
    assert.ok(searchCuratedGenericIcons('Hass').some((i) => i.slug === 'avocado'));
    assert.ok(searchCuratedGenericIcons('seedless').some((i) => i.slug === 'watermelon'));
  });
});

describe('Phase 15 photo normalization pipeline (sharp)', () => {
  it('trims uniform borders, cleans uniform background to tile color, centers and pads to 360x360', async () => {
    // 500x300 non-square image with uniform light-gray background and off-center red subject
    const w = 500;
    const h = 300;
    const raw = Buffer.alloc(w * h * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 3;
        const inSubject = x >= 40 && x < 200 && y >= 60 && y < 220;
        raw[i] = inSubject ? 200 : 215;
        raw[i + 1] = inSubject ? 40 : 215;
        raw[i + 2] = inSubject ? 35 : 220;
      }
    }
    const input = await sharp(raw, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();

    const norm = await normalizeFoodPhoto(input, { cleanupBackground: true });
    assert.equal(norm.mime, 'image/webp');
    assert.equal(norm.width, MASTER_SIZE);
    assert.equal(norm.height, MASTER_SIZE);

    const meta = await sharp(norm.buffer).metadata();
    assert.equal(meta.width, MASTER_SIZE);
    assert.equal(meta.height, MASTER_SIZE);

    // Check top-left corner pixel is exact #FAF8F5 tile color (never color-shifted to #FFFFFF)
    const corner = await sharp(norm.buffer)
      .extract({ left: 2, top: 2, width: 1, height: 1 })
      .removeAlpha()
      .raw()
      .toBuffer();
    assert.ok(Math.abs(corner[0]! - TILE_BG.r) <= 4, `r=${corner[0]} expected ~${TILE_BG.r}`);
    assert.ok(Math.abs(corner[1]! - TILE_BG.g) <= 4, `g=${corner[1]} expected ~${TILE_BG.g}`);
    assert.ok(Math.abs(corner[2]! - TILE_BG.b) <= 4, `b=${corner[2]} expected ~${TILE_BG.b}`);

    // Verify skipReframe preserves user's off-center crop framing 1:1 (does NOT trim/re-center)
    const offCenter = Buffer.alloc(360 * 360 * 3);
    for (let y = 0; y < 360; y++) {
      for (let x = 0; x < 360; x++) {
        const i = (y * 360 + x) * 3;
        const inTopLeft = x >= 20 && x < 100 && y >= 20 && y < 100;
        offCenter[i] = inTopLeft ? 200 : TILE_BG.r;
        offCenter[i + 1] = inTopLeft ? 30 : TILE_BG.g;
        offCenter[i + 2] = inTopLeft ? 30 : TILE_BG.b;
      }
    }
    const offCenterPng = await sharp(offCenter, {
      raw: { width: 360, height: 360, channels: 3 },
    })
      .png()
      .toBuffer();
    const cropped = await normalizeFoodPhoto(offCenterPng, {
      cleanupBackground: false,
      skipReframe: true,
    });
    const topLeftPx = await sharp(cropped.buffer)
      .extract({ left: 50, top: 50, width: 1, height: 1 })
      .removeAlpha()
      .raw()
      .toBuffer();
    // Subject must STILL be at (50,50) — red, not trimmed and moved to center!
    assert.ok(topLeftPx[0]! > 160 && topLeftPx[1]! < 70, 'skipReframe must preserve off-center crop');

    // Verify downscaling produces requested dimension
    const scaled = await downscalePhoto(norm.buffer, 112, norm.mime);
    const scaledMeta = await sharp(scaled.buffer).metadata();
    assert.equal(scaledMeta.width, 112);
    assert.equal(scaledMeta.height, 112);
  });

  it('computes identical/near-identical dHash for resized copies and ranks clean pack shots above cluttered photos', async () => {
    const packLarge = await makePackShotPng(400, { r: 210, g: 50, b: 40 });
    const packThumb = await sharp(packLarge).resize(120, 120).jpeg({ quality: 80 }).toBuffer();
    const cluttered = await makeClutteredPhotoPng(120);

    const h1 = await computeDHash(packLarge);
    const h2 = await computeDHash(packThumb);
    assert.ok(hammingDistance(h1, h2) <= 6, 'resized JPEG copy should match dHash');

    const packStats = await analyzePhotoHeuristics(packLarge);
    const clutterStats = await analyzePhotoHeuristics(cluttered);
    assert.ok(
      packStats.rankScore > clutterStats.rankScore + 20,
      `expected pack shot (${packStats.rankScore}) to outrank cluttered photo (${clutterStats.rankScore})`,
    );
  });
});

describe('Phase 15 candidate aggregation, perceptual dedupe & heuristic ranking', () => {
  it('aggregates FatSecret siblings (large size), OFF multi-image, Walmart pack shots, collapses duplicates, and ranks clean-first', async () => {
    resetWalmartCache();
    const packImgA = await makePackShotPng(400, { r: 30, g: 120, b: 210 }, 'vertical');
    const packImgAThumb = await sharp(packImgA).resize(100, 100).jpeg({ quality: 82 }).toBuffer();
    const packImgB = await makePackShotPng(400, { r: 40, g: 165, b: 70 }, 'diagonal');
    const clutteredImg = await makeClutteredPhotoPng(120);

    const imageMap = new Map<string, Buffer>([
      ['https://fs.example/large-self.png', packImgA],
      ['https://fs.example/large-sibling.png', packImgB],
      ['https://i5.walmartimages.com/asr/gv-cottage.jpeg?odnHeight=400&odnWidth=400&odnBg=FFFFFF', packImgB],
      ['https://off.example/upc-front-1.png', clutteredImg],
      ['https://off.example/upc-front-2.png', packImgA], // visual duplicate of current photo
      ['https://off.example/search-1.png', clutteredImg],
    ]);

    const mockFetch: typeof fetch = async (urlInput) => {
      const url = String(urlInput);
      assert.ok(!url.includes('upcitemdb.com'), 'must never call un-specced upcitemdb trial API');
      if (url.includes('walmart.com/search')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                name: 'Great Value Lowfat Cottage Cheese 24 oz',
                upc: '078742370033',
                imageInfo: {
                  thumbnailUrl: 'https://i5.walmartimages.com/asr/gv-cottage.jpeg',
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('world.openfoodfacts.org/api/v2/product/')) {
        return new Response(
          JSON.stringify({
            product: {
              code: '0078742370033',
              product_name: 'Great Value Cottage Cheese',
              image_front_url: 'https://off.example/upc-front-1.png',
              selected_images: {
                front: {
                  display: { en: 'https://off.example/upc-front-2.png' },
                },
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('search.openfoodfacts.org/search')) {
        return new Response(
          JSON.stringify({
            hits: [
              {
                product_name: 'Great Value Lowfat Cottage Cheese',
                brands: 'Great Value',
                image_front_url: 'https://off.example/search-1.png',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      const buf = imageMap.get(url);
      if (buf) {
        return new Response(new Uint8Array(buf), {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        });
      }
      return new Response('', { status: 404 });
    };

    const mockFatSecret = {
      async search() {
        return [
          {
            source: 'fatsecret' as const,
            sourceId: '999',
            name: 'Lowfat Cottage Cheese',
            brand: 'Great Value',
            summary: null,
            barcode: null,
            attributes: {
              images: {
                thumb: 'https://fs.example/thumb-sibling.png',
                large: 'https://fs.example/large-sibling.png',
              },
            },
          },
        ];
      },
    };

    const res = await buildIconCandidates({
      food: {
        id: '00000000-0000-0000-0000-000000000001',
        name: 'Cottage Cheese',
        brand: 'Great Value',
        barcode: '078742370033',
        source: 'fatsecret',
        attributes: {
          images: {
            thumb: 'https://fs.example/thumb-self.png',
            large: 'https://fs.example/large-self.png',
          },
        },
      },
      currentOverride: null,
      // Stored auto-cached copy of FatSecret image (different resolution -> same dHash!)
      storedPhoto: { buffer: packImgAThumb, isManual: false, hasOriginal: false },
      fatsecret: mockFatSecret,
      fetchImpl: mockFetch,
    });

    // 1. Current photo + FatSecret self + OFF dup (all same dHash as packImgA) collapsed into ONE tile!
    const currentTiles = res.candidates.filter((c) => c.isCurrent);
    assert.equal(currentTiles.length, 1);
    assert.equal(currentTiles[0]!.iconOverride, 'photo');
    assert.match(currentTiles[0]!.label, /FatSecret/i);

    // 2. Walmart pack shot surfaced and labeled Walmart, and never used FatSecret thumb URL
    const walmartTile = res.candidates.find((c) => c.source === 'walmart');
    assert.ok(walmartTile, 'expected Walmart candidate');
    assert.match(walmartTile.label, /^Walmart · /);
    assert.ok(!res.candidates.some((c) => c.url.includes('thumb-')));

    // 3. Clean pack shot ranks ahead of dark cluttered OFF photo (nothing auto-rejected)
    const offClutteredIdx = res.candidates.findIndex((c) => c.url === 'https://off.example/upc-front-1.png');
    const walmartIdx = res.candidates.findIndex((c) => c.source === 'walmart');
    assert.ok(offClutteredIdx >= 0, 'cluttered photo is ranked lower, not auto-rejected');
    assert.ok(walmartIdx < offClutteredIdx, 'clean Walmart pack shot should rank ahead of cluttered photo');

    // 4. Generic fallback also included
    assert.ok(res.candidates.some((c) => c.iconOverride === 'generic:cottage_cheese'));
  });

  it('collapses OFF size-variant URLs (.200.jpg vs .400.jpg) with auto-cached Current photo even without image download', async () => {
    resetWalmartCache();
    const packImg = await makePackShotPng(200, { r: 230, g: 195, b: 40 }, 'vertical');

    const mockFetch: typeof fetch = async (urlInput) => {
      const url = String(urlInput);
      if (url.includes('search.openfoodfacts.org/search')) {
        return new Response(
          JSON.stringify({
            hits: [
              {
                product_name: 'Organic bananas',
                brands: '',
                image_front_url:
                  'https://images.openfoodfacts.org/images/products/000/000/033/41148/front_en.50.400.jpg',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('', { status: 404 });
    };

    const res = await buildIconCandidates({
      food: {
        id: '00000000-0000-0000-0000-000000000002',
        name: 'Bananas',
        brand: null,
        barcode: null,
        source: 'fatsecret',
        attributes: {
          images: {
            thumb:
              'https://images.openfoodfacts.org/images/products/000/000/033/41148/front_en.50.200.jpg',
          },
        },
      },
      currentOverride: null,
      storedPhoto: { buffer: packImg, isManual: false, hasOriginal: false },
      fatsecret: null,
      fetchImpl: mockFetch,
    });

    const photoTiles = res.candidates.filter((c) => c.source !== 'generic');
    assert.equal(photoTiles.length, 1, 'OFF .200.jpg, .400.jpg, and auto-cached Current photo must collapse to 1 tile');
    assert.equal(photoTiles[0]!.label, 'Current photo · OFF');
    // For generic unbranded Bananas without a manual photo or barcode, curated generic ranks first & is Current
    assert.equal(res.candidates[0]!.iconOverride, 'generic:banana');
    assert.equal(res.candidates[0]!.isCurrent, true);
  });

  it('rejects unverified Walmart UPC results and falls back to brand+name (never calls upcitemdb)', async () => {
    resetWalmartCache();
    const seenUrls: string[] = [];
    const mockFetch: typeof fetch = async (urlInput) => {
      const url = String(urlInput);
      seenUrls.push(url);
      if (url.includes('q=078742370033')) {
        // Unrelated item returned for UPC search — must be rejected!
        return new Response(
          JSON.stringify({
            items: [
              {
                name: 'Unrelated Garden Hose 50ft',
                upc: '999999999999',
                image: 'https://i5.walmartimages.com/asr/hose.jpeg',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('Great%20Value%20Cottage%20Cheese')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                name: 'Great Value Small Curd Cottage Cheese',
                image: 'https://i5.walmartimages.com/asr/gv-fallback.jpeg',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('', { status: 404 });
    };

    const hits = await fetchWalmartImages(
      { barcode: '078742370033', name: 'Cottage Cheese', brand: 'Great Value' },
      mockFetch,
    );
    assert.ok(!seenUrls.some((u) => u.includes('upcitemdb')), 'must never call upcitemdb');
    assert.equal(hits.length, 1);
    assert.equal(hits[0]!.byUpc, false, 'fallback brand+name hit must not be labeled exact UPC');
    assert.match(hits[0]!.matchedName, /Cottage Cheese/);
  });

  it('caps total candidates at 12, omits arbitrary generics on unmatched foods, and keeps Current', async () => {
    resetWalmartCache();
    const imgs = await Promise.all(
      Array.from({ length: 14 }, (_, idx) =>
        makePackShotPng(
          200,
          { r: (idx * 37) % 255, g: (idx * 67) % 255, b: (idx * 97) % 255 },
          idx % 3 === 0 ? 'vertical' : idx % 3 === 1 ? 'diagonal' : 'horizontal',
        ),
      ),
    );
    const mockFetch: typeof fetch = async (urlInput) => {
      const url = String(urlInput);
      const m = /img-(\d+)\.png/.exec(url);
      if (m) {
        return new Response(new Uint8Array(imgs[Number(m[1])]!), {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        });
      }
      return new Response('', { status: 404 });
    };

    const res = await buildIconCandidates({
      food: {
        id: '00000000-0000-0000-0000-000000000099',
        name: 'Xyzzy Qwerty Blend',
        brand: 'Acme',
        barcode: null,
        source: 'custom',
        attributes: null,
      },
      currentOverride: null,
      storedPhoto: { buffer: imgs[0]!, isManual: false, hasOriginal: false },
      fatsecret: {
        async search() {
          return Array.from({ length: 14 }, (_, idx) => ({
            source: 'fatsecret' as const,
            sourceId: String(idx + 1),
            name: `Xyzzy Qwerty Blend #${idx + 1}`,
            brand: 'Acme',
            summary: null,
            barcode: null,
            attributes: { images: { large: `https://m.ftscrt.com/img-${idx}.png` } },
          }));
        },
      },
      fetchImpl: mockFetch,
    });

    assert.ok(res.candidates.length <= 12, `expected <= 12 total tiles, got ${res.candidates.length}`);
    assert.equal(
      res.candidates.filter((c) => c.source === 'generic').length,
      0,
      'unmatched food must not inject arbitrary generic tiles',
    );
    assert.equal(
      res.candidates.filter((c) => c.isCurrent).length,
      1,
      'Current candidate must survive dedupe and cap',
    );
  });
});

describe('Phase 15 safe remote image fetcher hardening', () => {
  it('enforces host allowlist, private IP checks, redirect validation, SVG block, and streaming byte cap', async () => {
    assert.equal(isAllowedImageHost('images.openfoodfacts.org'), true);
    assert.equal(isAllowedImageHost('i5.walmartimages.com'), true);
    assert.equal(isAllowedImageHost('m.ftscrt.com'), true);
    assert.equal(isAllowedImageHost('evil.example.com'), false);

    assert.equal(isPrivateIp('127.0.0.1'), true);
    assert.equal(isPrivateIp('10.0.0.5'), true);
    assert.equal(isPrivateIp('192.168.1.1'), true);
    assert.equal(isPrivateIp('169.254.169.254'), true);
    assert.equal(isPrivateIp('::1'), true);
    assert.equal(isPrivateIp('::ffff:127.0.0.1'), true);
    assert.equal(isPrivateIp('93.184.216.34'), false);

    // Non-allowlisted host rejected
    await assert.rejects(
      () => fetchSafeRemoteImage('https://evil.example.com/a.jpg', { skipDnsForTest: true }),
      UnsafeImageUrlError,
    );

    // Redirect to non-allowlisted host rejected
    await assert.rejects(
      () =>
        fetchSafeRemoteImage('https://images.openfoodfacts.org/a.jpg', {
          skipDnsForTest: true,
          fetchImpl: async () =>
            new Response('', {
              status: 302,
              headers: { Location: 'https://169.254.169.254/latest/meta-data/' },
            }),
        }),
      UnsafeImageUrlError,
    );

    // SVG MIME rejected (raster only)
    await assert.rejects(
      () =>
        fetchSafeRemoteImage('https://images.openfoodfacts.org/a.svg', {
          skipDnsForTest: true,
          fetchImpl: async () =>
            new Response('<svg></svg>', {
              status: 200,
              headers: { 'Content-Type': 'image/svg+xml' },
            }),
        }),
      UnsafeImageUrlError,
    );

    // Streaming size cap aborts oversized body
    await assert.rejects(
      () =>
        fetchSafeRemoteImage('https://images.openfoodfacts.org/big.jpg', {
          skipDnsForTest: true,
          maxBytes: 256,
          fetchImpl: async () =>
            new Response(new Uint8Array(1024), {
              status: 200,
              headers: { 'Content-Type': 'image/jpeg' },
            }),
        }),
      UnsafeImageUrlError,
    );
  });
});
