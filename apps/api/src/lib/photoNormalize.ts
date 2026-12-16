import sharp from 'sharp';

export const TILE_BG = { r: 250, g: 248, b: 245, alpha: 1 } as const; // #FAF8F5
export const MASTER_SIZE = 360;
const SUBJECT_BOX = 324; // ~5% margin on each side of 360x360 tile

export interface PhotoHeuristics {
  width: number;
  height: number;
  dHash: bigint;
  /** 0..1 fraction of outer border pixels that are near-white / light neutral. */
  whiteBgRatio: number;
  /** 0..1 normalized border edge clutter (lower = cleaner background). */
  borderClutter: number;
  /** 0..255 mean luminance. */
  brightness: number;
  /** Composite ranking score (higher = cleaner pack shot first). Ranking only, never rejects. */
  rankScore: number;
}

/**
 * Compute a 64-bit difference hash (dHash) on a 9x8 grayscale reduction.
 * Fast (~2 ms) and resilient to resizing and JPEG/WebP re-encoding.
 */
export async function computeDHash(input: Buffer): Promise<bigint> {
  const { data } = await sharp(input)
    .rotate()
    .grayscale()
    .blur(0.5)
    .resize(9, 8, { fit: 'fill' })
    .raw()
    .toBuffer({ resolveWithObject: true });

  let hash = 0n;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const left = data[y * 9 + x] ?? 0;
      const right = data[y * 9 + x + 1] ?? 0;
      // +2 deadzone prevents +/-1 JPEG ringing on flat white backgrounds from flipping bits
      hash = (hash << 1n) | (left > right + 2 ? 1n : 0n);
    }
  }
  return hash;
}

/** Hamming distance between two 64-bit perceptual hashes (0 = identical, <=6 = near-identical). */
export function hammingDistance(a: bigint, b: bigint): number {
  let x = a ^ b;
  let dist = 0;
  while (x > 0n) {
    dist += Number(x & 1n);
    x >>= 1n;
  }
  return dist;
}

/**
 * Cheap heuristic image analyzer for ranking icon candidates clean-pack-shot-first.
 * Pure pixel stats (dimensions, brightness, near-white border ratio, border edge density).
 * Ranking only — never auto-rejects any candidate.
 */
export async function analyzePhotoHeuristics(input: Buffer): Promise<PhotoHeuristics> {
  const meta = await sharp(input).rotate().metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;

  const [dHash, small] = await Promise.all([
    computeDHash(input),
    sharp(input)
      .rotate()
      .flatten({ background: TILE_BG })
      .resize(64, 64, { fit: 'fill' })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true }),
  ]);

  const buf = small.data;
  const size = 64;
  let lumSum = 0;
  let borderPixels = 0;
  let nearWhiteBorder = 0;
  let borderDiffSum = 0;
  let borderDiffCount = 0;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 3;
      const r = buf[idx]!;
      const g = buf[idx + 1]!;
      const b = buf[idx + 2]!;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      lumSum += lum;

      const isBorder = x < 4 || x >= size - 4 || y < 4 || y >= size - 4;
      if (isBorder) {
        borderPixels++;
        const maxC = Math.max(r, g, b);
        const minC = Math.min(r, g, b);
        if (r >= 220 && g >= 220 && b >= 220 && maxC - minC <= 24) {
          nearWhiteBorder++;
        }
        if (x + 1 < size) {
          const nIdx = idx + 3;
          const diff =
            Math.abs(r - buf[nIdx]!) +
            Math.abs(g - buf[nIdx + 1]!) +
            Math.abs(b - buf[nIdx + 2]!);
          borderDiffSum += diff / 3;
          borderDiffCount++;
        }
      }
    }
  }

  const brightness = lumSum / (size * size);
  const whiteBgRatio = borderPixels > 0 ? nearWhiteBorder / borderPixels : 0;
  const borderClutter =
    borderDiffCount > 0 ? Math.min(1, borderDiffSum / borderDiffCount / 60) : 0;

  // Dimension score: 0..25 (rewards >= 300px on shortest side)
  const minDim = Math.min(width, height);
  const dimScore = Math.min(25, (minDim / 300) * 25);
  // Brightness score: 0..15 (ideal 85..245; dark images penalized)
  const brightScore =
    brightness < 55
      ? (brightness / 55) * 8
      : brightness > 250
        ? 10
        : 15;
  // Clean white/light background: 0..40 (biggest signal separating pack shots from hand-held photos)
  const whiteScore = whiteBgRatio * 40;
  // Low border clutter: 0..20
  const clutterScore = (1 - borderClutter) * 20;

  const rankScore = Math.round((dimScore + brightScore + whiteScore + clutterScore) * 10) / 10;

  return {
    width,
    height,
    dHash,
    whiteBgRatio: Math.round(whiteBgRatio * 1000) / 1000,
    borderClutter: Math.round(borderClutter * 1000) / 1000,
    brightness: Math.round(brightness * 10) / 10,
    rankScore,
  };
}

/**
 * Flood-fill replace near-uniform background from the image edges with `#FAF8F5`.
 * Only runs when all 4 corners share a near-uniform color (never destructive on
 * busy/cropped close-ups).
 */
async function cleanupUniformBackground(input: Buffer): Promise<Buffer> {
  const { data, info } = await sharp(input)
    .rotate()
    .resize(720, 720, { fit: 'inside', withoutEnlargement: true })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const { width: w, height: h } = info;
  if (w < 24 || h < 24) return input;

  // Sample 6x6 patches at each of the 4 corners.
  const patchSize = Math.min(6, Math.floor(Math.min(w, h) / 6));
  const corners = [
    [0, 0],
    [w - patchSize, 0],
    [0, h - patchSize],
    [w - patchSize, h - patchSize],
  ] as const;

  const cornerMeans: [number, number, number][] = [];
  let maxStd = 0;

  for (const [cx, cy] of corners) {
    let rs = 0;
    let gs = 0;
    let bs = 0;
    let count = 0;
    for (let y = cy; y < cy + patchSize; y++) {
      for (let x = cx; x < cx + patchSize; x++) {
        const i = (y * w + x) * 4;
        rs += data[i]!;
        gs += data[i + 1]!;
        bs += data[i + 2]!;
        count++;
      }
    }
    const mr = rs / count;
    const mg = gs / count;
    const mb = bs / count;
    cornerMeans.push([mr, mg, mb]);

    let varSum = 0;
    for (let y = cy; y < cy + patchSize; y++) {
      for (let x = cx; x < cx + patchSize; x++) {
        const i = (y * w + x) * 4;
        const dr = data[i]! - mr;
        const dg = data[i + 1]! - mg;
        const db = data[i + 2]! - mb;
        varSum += (dr * dr + dg * dg + db * db) / 3;
      }
    }
    maxStd = Math.max(maxStd, Math.sqrt(varSum / count));
  }

  // Check if all 4 corners agree closely.
  let maxCornerDist = 0;
  for (let i = 0; i < cornerMeans.length; i++) {
    for (let j = i + 1; j < cornerMeans.length; j++) {
      const a = cornerMeans[i]!;
      const b = cornerMeans[j]!;
      const dist = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      if (dist > maxCornerDist) maxCornerDist = dist;
    }
  }

  // Not a uniform background — leave untouched.
  if (maxStd > 22 || maxCornerDist > 38) return input;

  const bgR = cornerMeans.reduce((s, c) => s + c[0], 0) / 4;
  const bgG = cornerMeans.reduce((s, c) => s + c[1], 0) / 4;
  const bgB = cornerMeans.reduce((s, c) => s + c[2], 0) / 4;

  // Already very close to tile color — no flood-fill needed.
  if (Math.hypot(bgR - TILE_BG.r, bgG - TILE_BG.g, bgB - TILE_BG.b) < 6) {
    return input;
  }

  const visited = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let head = 0;
  let tail = 0;
  const tolSq = 32 * 32;

  const matchesBg = (idx: number): boolean => {
    const p = idx * 4;
    const dr = data[p]! - bgR;
    const dg = data[p + 1]! - bgG;
    const db = data[p + 2]! - bgB;
    return dr * dr + dg * dg + db * db <= tolSq;
  };

  const enqueue = (x: number, y: number) => {
    const idx = y * w + x;
    if (visited[idx]) return;
    if (!matchesBg(idx)) return;
    visited[idx] = 1;
    queue[tail++] = idx;
  };

  for (let x = 0; x < w; x++) {
    enqueue(x, 0);
    enqueue(x, h - 1);
  }
  for (let y = 1; y < h - 1; y++) {
    enqueue(0, y);
    enqueue(w - 1, y);
  }

  while (head < tail) {
    const idx = queue[head++]!;
    const x = idx % w;
    const y = (idx - x) / w;
    if (x > 0) enqueue(x - 1, y);
    if (x + 1 < w) enqueue(x + 1, y);
    if (y > 0) enqueue(x, y - 1);
    if (y + 1 < h) enqueue(x, y + 1);
  }

  // Safety guard: never wipe > 92% of pixels (prevents erasing a light product on light bg).
  if (tail === 0 || tail > w * h * 0.92) return input;

  const out = Buffer.from(data);
  for (let i = 0; i < tail; i++) {
    const p = queue[i]! * 4;
    out[p] = TILE_BG.r;
    out[p + 1] = TILE_BG.g;
    out[p + 2] = TILE_BG.b;
    out[p + 3] = 255;
  }

  return sharp(out, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer();
}

export interface NormalizedPhoto {
  buffer: Buffer;
  mime: 'image/webp';
  width: number;
  height: number;
}

/**
 * Server-side photo normalization pipeline (Phase 15 WS2, audited):
 *  - When `skipReframe: true` (user explicitly cropped in GuidedCropEditor):
 *    preserves the user's exact framing 1:1 (NO auto-trim/re-center/rescale),
 *    optionally runs uniform-corner background cleanup to `#FAF8F5`, resizes
 *    to 360x360, and applies mild sharpen without shifting `#FAF8F5` tile color.
 *  - When `skipReframe: false` (uncropped remote pick or raw upload):
 *    1. Optional uniform-corner flood-fill background cleanup to `#FAF8F5`
 *    2. Auto-trim uniform borders (with safe fallback if image is uniform)
 *    3. Resize subject to 324x324 and apply mild contrast/saturation/sharpen
 *       BEFORE padding so `#FAF8F5` tile border is never color-shifted
 *    4. Center & extend onto exact 360x360 `#FAF8F5` tile
 */
export async function normalizeFoodPhoto(
  input: Buffer,
  opts?: { cleanupBackground?: boolean; skipReframe?: boolean },
): Promise<NormalizedPhoto> {
  const shouldClean = opts?.cleanupBackground !== false;
  let working = input;

  if (shouldClean) {
    try {
      working = await cleanupUniformBackground(working);
    } catch {
      working = input;
    }
  }

  if (opts?.skipReframe) {
    // Preserve user's exact crop framing 1:1 without trimming or shifting #FAF8F5 tile color.
    const master = await sharp(working)
      .rotate()
      .flatten({ background: TILE_BG })
      .resize(MASTER_SIZE, MASTER_SIZE, { fit: 'cover' })
      .sharpen({ sigma: 0.5 })
      .webp({ quality: 88 })
      .toBuffer();

    return {
      buffer: master,
      mime: 'image/webp',
      width: MASTER_SIZE,
      height: MASTER_SIZE,
    };
  }

  // Uncropped source: flatten alpha onto #FAF8F5 and auto-trim uniform borders.
  let trimmed: Buffer;
  try {
    trimmed = await sharp(working)
      .rotate()
      .flatten({ background: TILE_BG })
      .trim({ threshold: 18 })
      .png()
      .toBuffer();
  } catch {
    // sharp.trim() throws if the entire image is uniform — fall back to untrimmed.
    trimmed = await sharp(working)
      .rotate()
      .flatten({ background: TILE_BG })
      .png()
      .toBuffer();
  }

  // Resize subject to fit inside SUBJECT_BOX (324x324) and polish SUBJECT BEFORE extending
  // so the #FAF8F5 tile padding is never color-shifted by linear()/modulate().
  const polishedSubject = await sharp(trimmed)
    .resize(SUBJECT_BOX, SUBJECT_BOX, { fit: 'inside' })
    .modulate({ saturation: 1.05 })
    .linear(1.03, -3)
    .sharpen({ sigma: 0.6 })
    .png()
    .toBuffer({ resolveWithObject: true });

  const padX = Math.max(0, MASTER_SIZE - polishedSubject.info.width);
  const padY = Math.max(0, MASTER_SIZE - polishedSubject.info.height);
  const left = Math.floor(padX / 2);
  const right = padX - left;
  const top = Math.floor(padY / 2);
  const bottom = padY - top;

  const master = await sharp(polishedSubject.data)
    .extend({ top, bottom, left, right, background: TILE_BG })
    .webp({ quality: 86 })
    .toBuffer();

  return {
    buffer: master,
    mime: 'image/webp',
    width: MASTER_SIZE,
    height: MASTER_SIZE,
  };
}

/** Downscale a stored master photo on demand (e.g. `?w=112` for crisp 56px @2x rows). */
export async function downscalePhoto(
  input: Buffer,
  targetWidth: number,
  mime: string,
): Promise<{ buffer: Buffer; mime: string }> {
  const clamped = Math.max(48, Math.min(MASTER_SIZE, Math.round(targetWidth)));
  const pipeline = sharp(input).resize(clamped, clamped, {
    fit: 'inside',
    withoutEnlargement: true,
  });
  if (mime === 'image/png') {
    return { buffer: await pipeline.png().toBuffer(), mime: 'image/png' };
  }
  if (mime === 'image/jpeg') {
    return { buffer: await pipeline.jpeg({ quality: 85 }).toBuffer(), mime: 'image/jpeg' };
  }
  return { buffer: await pipeline.webp({ quality: 84 }).toBuffer(), mime: 'image/webp' };
}
