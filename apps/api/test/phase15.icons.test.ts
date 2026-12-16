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
import { resetWalmartCache } from '../src/lib/walmart.ts';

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

    // Check top-left corner pixel is close to #FAF8F5 tile color
    const corner = await sharp(norm.buffer)
      .extract({ left: 2, top: 2, width: 1, height: 1 })
      .removeAlpha()
      .raw()
      .toBuffer();
    assert.ok(Math.abs(corner[0]! - TILE_BG.r) <= 12);
    assert.ok(Math.abs(corner[1]! - TILE_BG.g) <= 12);
    assert.ok(Math.abs(corner[2]! - TILE_BG.b) <= 12);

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
      if (url.includes('api.upcitemdb.com')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                title: 'Great Value Lowfat Cottage Cheese 24 oz',
                images: ['https://i5.walmartimages.com/asr/gv-cottage.jpeg'],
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
    assert.equal(photoTiles[0]!.isCurrent, true);
    assert.equal(photoTiles[0]!.label, 'Current photo · OFF');
  });
});
