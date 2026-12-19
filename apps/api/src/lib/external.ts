import type { ExternalCandidate, ExternalSource, FoodAttributes, Per100g } from '@eats/shared';

/**
 * What the USDA and FatSecret clients have in common: the food they hand back
 * once one is opened, the error that means "this source is not answering", and
 * the in-memory cache that keeps repeat searches off their quotas.
 */

/** A food from USDA or FatSecret, mapped to our model and ready to store. */
export interface ExternalFood {
  source: ExternalSource;
  sourceId: string;
  name: string;
  brand: string | null;
  barcode: string | null;
  /** All four macros, and whichever details the source has (null otherwise). */
  per100g: Per100g;
  /**
   * No serving had a weight: per100g holds one serving's values and the only
   * serving is a nominal "1 serving" = 100 g (docs/data-model.md).
   */
  gramsUnknown: boolean;
  servings: { label: string; grams: number }[];
  /** Optional enriched metadata (images, tri-state allergens/preferences, categories, form, tags). */
  attributes?: FoodAttributes | null | undefined;
  /** Optional raw ingredients string (used for sugar-alcohol factor inference). */
  ingredients?: string | null | undefined;
}

export type { ExternalCandidate };

/** The source could not be asked or did not answer usefully. Search goes on without it. */
export class ExternalUnavailableError extends Error {}

/**
 * A small time-limited cache. Entries live `ttlMs`; past `max` entries the
 * oldest goes first. Misses can be cached too (store null) so a barcode that
 * is not there is not asked about again on every scan.
 */
export class TtlCache<V> {
  private readonly map = new Map<string, { value: V; expires: number }>();
  private readonly ttlMs: number;
  private readonly max: number;
  private readonly now: () => number;

  constructor(ttlMs: number, max = 500, now: () => number = Date.now) {
    this.ttlMs = ttlMs;
    this.max = max;
    this.now = now;
  }

  get(key: string): V | undefined {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (hit.expires <= this.now()) {
      this.map.delete(key);
      return undefined;
    }
    return hit.value;
  }

  set(key: string, value: V, ttlMs = this.ttlMs): void {
    this.map.delete(key);
    this.map.set(key, { value, expires: this.now() + ttlMs });
    while (this.map.size > this.max) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }

  /** Cached, or computed once and cached; failures are not cached. */
  async wrap(key: string, compute: () => Promise<V>, ttlMs?: number): Promise<V> {
    const hit = this.get(key);
    if (hit !== undefined) return hit;
    const value = await compute();
    this.set(key, value, ttlMs);
    return value;
  }
}

/** How long a search's results are reused: ~10 minutes, to protect quotas. */
export const SEARCH_TTL_MS = 10 * 60_000;
/** How long "no food with that barcode" is believed. */
export const MISS_TTL_MS = 5 * 60_000;

/** Units the sources write amounts in, as we name them. */
type Unit = 'g' | 'mg' | 'mcg' | 'kcal' | 'iu';

/** "MG", "µg", "UG", "kcal", "IU" -> our unit names; null when unrecognised. */
export function normUnit(raw: string | null | undefined): Unit | null {
  const u = (raw ?? '').trim().toLowerCase();
  if (u === 'g') return 'g';
  if (u === 'mg') return 'mg';
  if (u === 'ug' || u === 'µg' || u === 'μg' || u === 'mcg') return 'mcg';
  if (u === 'kcal') return 'kcal';
  if (u === 'iu') return 'iu';
  return null;
}

const MASS: Record<'g' | 'mg' | 'mcg', number> = { g: 1, mg: 1e-3, mcg: 1e-6 };

/**
 * An amount in one unit as another, or null when the two do not convert.
 * IU converts only for vitamin D (1 mcg = 40 IU), which the caller says.
 */
export function convertUnit(
  value: number,
  from: Unit,
  to: 'g' | 'mg' | 'mcg' | 'kcal',
  opts: { vitaminD?: boolean } = {},
): number | null {
  if (from === to) return value;
  if (from === 'iu') return opts.vitaminD && to === 'mcg' ? value / 40 : null;
  if (from === 'kcal' || to === 'kcal') return null;
  return (value * MASS[from]) / MASS[to];
}

/** A number from a string or number field, or undefined when it is not one. */
export function num(v: unknown): number | undefined {
  if (v === null || v === undefined || v === '') return undefined;
  const n = typeof v === 'string' ? Number.parseFloat(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
}

/** USDA writes branded names and brands in capitals; "COTTAGE CHEESE" -> "Cottage Cheese". */
export function tidyCase(s: string): string {
  const t = s.trim().replace(/\s+/g, ' ');
  if (t !== t.toUpperCase() || !/[A-Z]/.test(t)) return t;
  return t.toLowerCase().replace(/(^|[\s\-/(&"])(\p{L})/gu, (_, a: string, b: string) => a + b.toUpperCase());
}

/** A serving label short enough for food_servings (max 60). */
export const servingLabel = (s: string): string => {
  const t = s.trim().replace(/\s+/g, ' ');
  return t.length <= 60 ? t : `${t.slice(0, 59)}…`;
};
