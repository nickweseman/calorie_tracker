/**
 * Enriched food attributes (Phase 11 — FatSecret Premier Free).
 *
 * Allergens and dietary preferences are strictly tri-state:
 *   - 'yes'     — confirmed contains allergen / matches preference
 *   - 'no'      — confirmed does NOT contain allergen / does not match preference
 *   - 'unknown' — unverified or not reported (NEVER treated as safe / 'no')
 */

export const ALLERGEN_KEYS = [
  'egg',
  'fish',
  'gluten',
  'lactose',
  'milk',
  'nuts',
  'peanuts',
  'sesame',
  'shellfish',
  'soy',
] as const;
export type AllergenKey = (typeof ALLERGEN_KEYS)[number];

export const ALLERGEN_LABELS: Record<AllergenKey, string> = {
  egg: 'Egg',
  fish: 'Fish',
  gluten: 'Gluten',
  lactose: 'Lactose',
  milk: 'Milk',
  nuts: 'Tree nuts',
  peanuts: 'Peanuts',
  sesame: 'Sesame',
  shellfish: 'Shellfish',
  soy: 'Soy',
};

export const DIETARY_PREFERENCE_KEYS = ['vegetarian', 'vegan'] as const;
export type DietaryPreferenceKey = (typeof DIETARY_PREFERENCE_KEYS)[number];

export const DIETARY_PREFERENCE_LABELS: Record<DietaryPreferenceKey, string> = {
  vegetarian: 'Vegetarian',
  vegan: 'Vegan',
};

export const TRI_STATES = ['yes', 'no', 'unknown'] as const;
export type TriState = (typeof TRI_STATES)[number];

export const FOOD_FORMS = ['solid', 'liquid', 'beverage'] as const;
export type FoodForm = (typeof FOOD_FORMS)[number];

export interface FoodImages {
  thumb?: string | null | undefined;
  medium?: string | null | undefined;
  large?: string | null | undefined;
}

export interface FoodAttributes {
  images?: FoodImages | null | undefined;
  /** Tri-state per allergen: 'yes' (contains), 'no' (free from), 'unknown' (unverified). */
  allergens?: Partial<Record<AllergenKey, TriState>> | null | undefined;
  /** Tri-state dietary preferences: 'yes', 'no', 'unknown'. */
  preferences?: Partial<Record<DietaryPreferenceKey, TriState>> | null | undefined;
  /** Classification hierarchy (3-level when present, or sub-categories). */
  categories?: string[] | null | undefined;
  /** Solid / liquid / beverage form when provided. */
  foodForm?: FoodForm | null | undefined;
  /** FatSecret nutrient content tags (e.g. "High Protein", "Low Sodium"). */
  nutrientTags?: string[] | null | undefined;
}

/**
 * Tri-state lookup for an allergen. Missing data ALWAYS returns 'unknown',
 * never 'no' (safe).
 */
export function allergenState(
  attrs: FoodAttributes | null | undefined,
  key: AllergenKey,
): TriState {
  return attrs?.allergens?.[key] ?? 'unknown';
}

/**
 * Tri-state lookup for a dietary preference. Missing data ALWAYS returns 'unknown'.
 */
export function preferenceState(
  attrs: FoodAttributes | null | undefined,
  key: DietaryPreferenceKey,
): TriState {
  return attrs?.preferences?.[key] ?? 'unknown';
}

/**
 * Evaluate a food against a user's avoid-allergen list.
 * Returns both confirmed-present allergens (`contains`) and unverified ones
 * (`unknown`), so unknown is never mistaken for safe.
 */
export function checkAvoidAllergens(
  attrs: FoodAttributes | null | undefined,
  avoid: readonly AllergenKey[],
): { contains: AllergenKey[]; unknown: AllergenKey[]; clear: AllergenKey[] } {
  const contains: AllergenKey[] = [];
  const unknown: AllergenKey[] = [];
  const clear: AllergenKey[] = [];
  for (const key of avoid) {
    const state = allergenState(attrs, key);
    if (state === 'yes') contains.push(key);
    else if (state === 'no') clear.push(key);
    else unknown.push(key);
  }
  return { contains, unknown, clear };
}

/** True when the food carries any populated attribute worth displaying. */
export function hasFoodAttributes(attrs: FoodAttributes | null | undefined): boolean {
  if (!attrs) return false;
  if (attrs.images?.thumb || attrs.images?.medium || attrs.images?.large) return true;
  if (attrs.allergens && Object.keys(attrs.allergens).length > 0) return true;
  if (attrs.preferences && Object.keys(attrs.preferences).length > 0) return true;
  if (attrs.categories && attrs.categories.length > 0) return true;
  if (attrs.foodForm) return true;
  if (attrs.nutrientTags && attrs.nutrientTags.length > 0) return true;
  return false;
}

/** Best thumbnail URL for list rows, falling back to medium/large if needed. */
export function foodThumbUrl(attrs: FoodAttributes | null | undefined): string | null {
  return attrs?.images?.thumb ?? attrs?.images?.medium ?? attrs?.images?.large ?? null;
}

/** Best detail image URL, preferring medium then large then thumb. */
export function foodImageUrl(attrs: FoodAttributes | null | undefined): string | null {
  return attrs?.images?.medium ?? attrs?.images?.large ?? attrs?.images?.thumb ?? null;
}
