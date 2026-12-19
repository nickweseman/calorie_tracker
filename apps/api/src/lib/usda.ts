import {
  barcodeKey,
  DETAIL_NUTRIENTS,
  MACRO_NUTRIENTS,
  round,
  type DetailPer100gKey,
  type ExternalCandidate,
  type MacroPer100gKey,
  type Per100g,
} from '@eats/shared';
import {
  convertUnit,
  ExternalUnavailableError,
  MISS_TTL_MS,
  normUnit,
  num,
  SEARCH_TTL_MS,
  servingLabel,
  tidyCase,
  TtlCache,
  type ExternalFood,
} from './external.ts';

/**
 * USDA FoodData Central client (https://fdc.nal.usda.gov/api-guide).
 *
 * The key goes in the X-Api-Key header, never the URL, so it stays out of
 * any log that records URLs. Two calls:
 *   - POST /foods/search: names, and for every hit its nutrients per 100 g
 *     (Branded foods' nutrients are per 100 g too, already scaled from the
 *     label). Used for search and for barcode lookups (exact gtinUpc match).
 *   - GET /food/{fdcId}: the same plus portions with gram weights, for
 *     opening a hit.
 */

const BASE = 'https://api.nal.usda.gov/fdc/v1';
export const USDA_DATA_TYPES = ['Foundation', 'SR Legacy', 'Survey (FNDDS)', 'Branded'];

type Target = 'g' | 'mg' | 'mcg' | 'kcal';

/**
 * Where each of our nutrients comes from, by USDA nutrient number, first
 * found wins. Energy is 208 (kcal); Foundation foods sometimes carry only the
 * Atwater figures, specific (958) before general (957). Carbs by summation
 * (205.2) and NLEA total fat (298) stand in when the usual rows are missing.
 * Vitamin D is 328 in mcg; 324 is the same in IU.
 */
export const USDA_NUTRIENTS: {
  key: MacroPer100gKey | DetailPer100gKey;
  numbers: string[];
  unit: Target;
}[] = [
  { key: 'kcal100g', numbers: ['208', '958', '957'], unit: 'kcal' },
  { key: 'fat100g', numbers: ['204', '298'], unit: 'g' },
  { key: 'carbs100g', numbers: ['205', '205.2'], unit: 'g' },
  { key: 'protein100g', numbers: ['203'], unit: 'g' },
  { key: 'satFat100g', numbers: ['606'], unit: 'g' },
  { key: 'transFat100g', numbers: ['605'], unit: 'g' },
  { key: 'cholesterolMg100g', numbers: ['601'], unit: 'mg' },
  { key: 'sodiumMg100g', numbers: ['307'], unit: 'mg' },
  { key: 'fiber100g', numbers: ['291'], unit: 'g' },
  { key: 'sugars100g', numbers: ['269', '2000'], unit: 'g' },
  { key: 'addedSugars100g', numbers: ['539'], unit: 'g' },
  { key: 'sugarAlcohols100g', numbers: ['299'], unit: 'g' },
  { key: 'vitaminDMcg100g', numbers: ['328', '324'], unit: 'mcg' },
  { key: 'calciumMg100g', numbers: ['301'], unit: 'mg' },
  { key: 'ironMg100g', numbers: ['303'], unit: 'mg' },
  { key: 'potassiumMg100g', numbers: ['306'], unit: 'mg' },
  { key: 'alcohol100g', numbers: ['221'], unit: 'g' },
];

interface NutrientRow {
  number: string;
  unit: string;
  value: number;
}

/**
 * The nutrient rows of a food in either shape FDC uses: search hits have
 * { nutrientNumber, unitName, value }, /food/{id} has { nutrient: { number,
 * unitName }, amount }, and the abridged format { number, unitName, amount }.
 */
export function nutrientRows(raw: unknown): NutrientRow[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((r: unknown) => {
    if (!r || typeof r !== 'object') return [];
    const o = r as Record<string, unknown>;
    const inner = (o.nutrient ?? {}) as Record<string, unknown>;
    const number = String(o.nutrientNumber ?? inner.number ?? o.number ?? '');
    const unit = String(o.unitName ?? inner.unitName ?? '');
    const value = num(o.value ?? o.amount);
    return number && value !== undefined ? [{ number, unit, value }] : [];
  });
}

/** Our per-100 g values from FDC nutrient rows; null where FDC has nothing usable. */
export function usdaPer100g(rows: NutrientRow[]): Record<MacroPer100gKey | DetailPer100gKey, number | null> {
  const out = {} as Record<MacroPer100gKey | DetailPer100gKey, number | null>;
  for (const m of USDA_NUTRIENTS) {
    let v: number | null = null;
    for (const n of m.numbers) {
      const row = rows.find((r) => r.number === n);
      const from = row ? normUnit(row.unit) : null;
      if (!row || !from) continue;
      const c = convertUnit(row.value, from, m.unit, { vitaminD: m.key === 'vitaminDMcg100g' });
      if (c !== null) {
        v = c;
        break;
      }
    }
    out[m.key] = v;
  }
  return out;
}

/** "g", "GRM", "ml", "MLT" -> grams per unit (ml taken as g); null for anything else. */
const gramsPerUnit = (unit: unknown): number | null => {
  const u = String(unit ?? '').trim().toLowerCase();
  if (u === 'g' || u === 'grm' || u === 'gram' || u === 'grams') return 1;
  if (u === 'ml' || u === 'mlt') return 1;
  return null;
};

/** Portions with a gram weight, from either shape; "Quantity not specified" is no portion. */
function usdaServings(o: Record<string, unknown>): { label: string; grams: number }[] {
  const out: { label: string; grams: number }[] = [];
  const add = (label: string, grams: number | undefined) => {
    const l = servingLabel(label);
    if (!l || grams === undefined || !(grams > 0) || grams > 5000) return;
    if (/^quantity not specified$/i.test(l)) return;
    if (out.some((s) => s.label.toLowerCase() === l.toLowerCase())) return;
    out.push({ label: l, grams: round(grams, 1) });
  };

  // Branded: the label's serving.
  const size = num(o.servingSize);
  const per = gramsPerUnit(o.servingSizeUnit);
  if (size !== undefined && per !== null) {
    const hh = typeof o.householdServingFullText === 'string' ? o.householdServingFullText : '';
    add(hh.trim() || '1 serving', size * per);
  }
  // Generic foods: portions (/food/{id}) or measures (search).
  if (Array.isArray(o.foodPortions)) {
    for (const p of o.foodPortions as Record<string, unknown>[]) {
      const unit = (p.measureUnit ?? {}) as Record<string, unknown>;
      const unitName = String(unit.name ?? '');
      const amount = num(p.amount);
      const desc = typeof p.portionDescription === 'string' ? p.portionDescription : '';
      const modifier = typeof p.modifier === 'string' && !/^\d+$/.test(p.modifier) ? p.modifier : '';
      const label =
        desc ||
        [amount ?? 1, unitName && unitName !== 'undetermined' ? unitName : '', modifier]
          .filter((x) => x !== '')
          .join(' ');
      add(label, num(p.gramWeight));
    }
  }
  if (Array.isArray(o.foodMeasures)) {
    for (const m of o.foodMeasures as Record<string, unknown>[]) {
      add(String(m.disseminationText ?? ''), num(m.gramWeight));
    }
  }
  return out.slice(0, 8);
}

/**
 * One FDC food (search hit or /food/{id}) as ours, or null when it lacks a
 * macro or has an impossible one -- a food we cannot log correctly is not
 * offered.
 */
export function mapUsdaFood(raw: unknown): ExternalFood | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const fdcId = num(o.fdcId);
  const description = typeof o.description === 'string' ? o.description.trim() : '';
  if (fdcId === undefined || !description) return null;

  const values = usdaPer100g(nutrientRows(o.foodNutrients));
  const per100g = {} as Per100g;
  for (const m of MACRO_NUTRIENTS) {
    const v = values[m.per100g];
    if (v === null || v < 0 || v > m.max100g) return null;
    per100g[m.per100g] = m.key === 'kcal' ? round(v, 0) : round(v, 2);
  }
  for (const d of DETAIL_NUTRIENTS) {
    const v = values[d.per100g];
    per100g[d.per100g] = v !== null && v >= 0 && v <= d.max100g ? round(v, 2) : null;
  }

  const branded = o.dataType === 'Branded';
  const brandRaw = branded
    ? String(o.brandName || o.brandOwner || '').trim()
    : '';
  const gtin = typeof o.gtinUpc === 'string' ? o.gtinUpc.trim() : '';
  const ingredients =
    typeof o.ingredients === 'string' && o.ingredients.trim() ? o.ingredients.trim() : null;
  return {
    source: 'usda',
    sourceId: String(fdcId),
    name: tidyCase(description),
    brand: brandRaw ? tidyCase(brandRaw) : null,
    barcode: branded && /^\d{6,14}$/.test(gtin) ? gtin : null,
    per100g,
    gramsUnknown: false,
    servings: usdaServings(o),
    ingredients,
  };
}

/** "62 kcal · 0 g fat · 3.5 g carbs · 10.6 g protein per 100 g": calories, fat, carbs, protein. */
export const per100gSummary = (p: Per100g): string =>
  `${Math.round(p.kcal100g)} kcal · ${round(p.fat100g)} g fat · ` +
  `${round(p.carbs100g)} g carbs · ${round(p.protein100g)} g protein per 100 g`;

export const toCandidate = (f: ExternalFood): ExternalCandidate => ({
  source: f.source,
  sourceId: f.sourceId,
  name: f.name,
  brand: f.brand,
  summary: per100gSummary(f.per100g),
  barcode: f.barcode,
});

/**
 * The forms a scanned code may be filed under in FDC: as scanned, and as
 * 12-, 13- and 14-digit GTINs (UPC-A, EAN-13, GTIN-14 differ only in leading
 * zeros).
 */
export function gtinVariants(code: string): string[] {
  const bare = barcodeKey(code);
  const out = [code];
  for (const n of [12, 13, 14]) if (bare.length <= n) out.push(bare.padStart(n, '0'));
  return [...new Set(out)];
}

export interface UsdaClientOptions {
  apiKey: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

export function createUsdaClient(opts: UsdaClientOptions) {
  const { apiKey, timeoutMs = 8000, fetchImpl = fetch, now = Date.now } = opts;
  const searches = new TtlCache<ExternalFood[]>(SEARCH_TTL_MS, 300, now);
  const foods = new TtlCache<ExternalFood | null>(SEARCH_TTL_MS, 300, now);
  const barcodes = new TtlCache<ExternalFood | null>(SEARCH_TTL_MS, 300, now);

  async function call(path: string, body?: unknown): Promise<unknown> {
    let res: Response;
    try {
      res = await fetchImpl(`${BASE}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          'X-Api-Key': apiKey,
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch (cause) {
      throw new ExternalUnavailableError('USDA FoodData Central is not responding.', { cause });
    }
    // An unknown fdcId is 404; a malformed one is 400. Neither is an outage.
    if (res.status === 404 || res.status === 400) return null;
    if (!res.ok) {
      throw new ExternalUnavailableError(`USDA FoodData Central returned ${res.status}.`);
    }
    try {
      return (await res.json()) as unknown;
    } catch {
      throw new ExternalUnavailableError('USDA FoodData Central returned an unexpected response.');
    }
  }

  async function searchRaw(query: string, dataType: string[], pageSize: number): Promise<unknown[]> {
    const body = await call('/foods/search', { query, dataType, pageSize });
    const list = (body as { foods?: unknown } | null)?.foods;
    return Array.isArray(list) ? list : [];
  }

  return {
    /** Foods matching a query, mapped; cached ~10 minutes per query. */
    async search(query: string, limit = 10): Promise<ExternalFood[]> {
      const key = `${limit}:${query.trim().toLowerCase()}`;
      return searches.wrap(key, async () =>
        (await searchRaw(query, USDA_DATA_TYPES, limit)).flatMap((h) => mapUsdaFood(h) ?? []),
      );
    },

    /** One food by fdcId, with its portions; null when FDC has no such food. */
    async food(fdcId: string): Promise<ExternalFood | null> {
      if (!/^\d+$/.test(fdcId)) return null;
      return foods.wrap(fdcId, async () => mapUsdaFood(await call(`/food/${fdcId}`)));
    },

    /**
     * A Branded food by UPC/GTIN: searched under each form of the code, and
     * only an exact gtinUpc match (leading zeros aside) is accepted -- full
     * text search will happily return a near miss. Misses are cached briefly.
     */
    async byBarcode(code: string): Promise<ExternalFood | null> {
      const want = barcodeKey(code);
      const hit = barcodes.get(want);
      if (hit !== undefined) return hit;
      const variants = gtinVariants(code);
      const settled = await Promise.allSettled(
        variants.map((variant) => searchRaw(variant, ['Branded'], 5)),
      );
      let found: ExternalFood | null = null;
      let anySucceeded = false;
      let anyFailed = false;
      for (const res of settled) {
        if (res.status !== 'fulfilled') {
          anyFailed = true;
          continue;
        }
        anySucceeded = true;
        const exact = res.value.find(
          (h) =>
            typeof (h as { gtinUpc?: unknown }).gtinUpc === 'string' &&
            barcodeKey(((h as { gtinUpc: string }).gtinUpc).trim()) === want,
        );
        if (exact) {
          found = mapUsdaFood(exact);
          if (found) break;
        }
      }
      if (!anySucceeded && settled.length > 0 && settled[0]!.status === 'rejected') {
        throw settled[0]!.reason;
      }
      // Never negative-cache a miss when any GTIN variant failed transiently.
      if (found || !anyFailed) {
        barcodes.set(want, found, found ? SEARCH_TTL_MS : MISS_TTL_MS);
      }
      return found;
    },
  };
}

export type UsdaClient = ReturnType<typeof createUsdaClient>;
