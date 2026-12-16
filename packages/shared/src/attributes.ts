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

export const FOOD_STATES = ['raw', 'cooked', 'drained', 'as_packaged'] as const;
export type FoodState = (typeof FOOD_STATES)[number];

export const FOOD_STATE_LABELS: Record<FoodState, string> = {
  raw: 'Raw',
  cooked: 'Cooked',
  drained: 'Drained',
  as_packaged: 'As packaged',
};

export const FOOD_ICON_CATEGORIES = [
  'poultry',
  'meat',
  'seafood',
  'egg',
  'dairy',
  'fruit',
  'vegetable',
  'grain',
  'bread',
  'nut',
  'sweet',
  'drink',
  'condiment',
  'meal',
  'other',
] as const;
export type FoodIconCategory = (typeof FOOD_ICON_CATEGORIES)[number];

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
  /** Preparation state: raw, cooked, drained, or as_packaged. */
  foodState?: FoodState | null | undefined;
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

/** Highest-resolution image URL available (Phase 15: large -> medium -> thumb). */
export function foodBestImageUrl(attrs: FoodAttributes | null | undefined): string | null {
  return attrs?.images?.large ?? attrs?.images?.medium ?? attrs?.images?.thumb ?? null;
}

/** Best detail image URL, preferring large then medium then thumb. */
export function foodImageUrl(attrs: FoodAttributes | null | undefined): string | null {
  return attrs?.images?.large ?? attrs?.images?.medium ?? attrs?.images?.thumb ?? null;
}

/**
 * Infer a clean food icon category from FatSecret categories + food name/brand
 * so no row is ever blank when an image is unavailable.
 */
export function inferFoodIconCategory(
  name: string,
  brand?: string | null,
  attrs?: FoodAttributes | null,
): FoodIconCategory {
  const hay = `${(attrs?.categories ?? []).join(' ')} ${name} ${brand ?? ''}`.toLowerCase();
  if (/\b(egg|eggs|omelet|omelette|frittata)\b/.test(hay)) return 'egg';
  if (/\b(chicken|turkey|duck|poultry|wings|drumstick|nugget)\b/.test(hay)) return 'poultry';
  if (/\b(salmon|tuna|cod|tilapia|shrimp|prawn|fish|sardine|mackerel|trout|crab|lobster|seafood|sushi|scallop|oyster|clam)\b/.test(hay))
    return 'seafood';
  if (/\b(beef|steak|pork|bacon|ham|sausage|brisket|lamb|veal|venison|burger|meatball|salami|pepperoni|jerky|ribs|ground\s+meat|meat)\b/.test(hay))
    return 'meat';
  if (/\b(milk|cheese|yogurt|yoghurt|cottage|butter|cream|whey|casein|kefir|dairy|ice\s*cream|ricotta|mozzarella|cheddar|parmesan)\b/.test(hay))
    return 'dairy';
  if (/\b(banana|apple|orange|berry|berries|strawberry|blueberry|raspberry|grape|mango|pineapple|peach|pear|melon|watermelon|avocado|kiwi|cherry|plum|lemon|lime|fruit)\b/.test(hay))
    return 'fruit';
  if (/\b(broccoli|spinach|lettuce|salad|carrot|tomato|potato|sweet\s*potato|onion|pepper|cucumber|zucchini|celery|kale|cauliflower|asparagus|mushroom|corn|pea|peas|bean|beans|lentil|chickpea|edamame|tofu|vegetable|veggie|cabbage|squash)\b/.test(hay))
    return 'vegetable';
  if (/\b(bread|toast|bagel|bun|roll|tortilla|wrap|pita|croissant|muffin|english\s*muffin|waffle|pancake|biscuit|cracker|pretzel)\b/.test(hay))
    return 'bread';
  if (/\b(rice|oat|oats|oatmeal|pasta|noodle|spaghetti|quinoa|cereal|granola|barley|couscous|flour|grits|grain|popcorn|chip|chips)\b/.test(hay))
    return 'grain';
  if (/\b(almond|peanut|walnut|cashew|pecan|pistachio|hazelnut|macadamia|seed|chia|flax|sunflower|pumpkin\s*seed|nut\s*butter|nuts)\b/.test(hay))
    return 'nut';
  if (/\b(coffee|tea|water|soda|cola|juice|smoothie|shake|beer|wine|whiskey|vodka|cocktail|liquor|alcohol|energy\s*drink|latte|espresso|kombucha|beverage|drink)\b/.test(hay) || attrs?.foodForm === 'beverage')
    return 'drink';
  if (/\b(chocolate|candy|cookie|cake|brownie|pie|donut|doughnut|pastry|sweet|sugar|honey|syrup|jam|jelly|dessert|pudding|bar|protein\s*bar)\b/.test(hay))
    return 'sweet';
  if (/\b(oil|olive\s*oil|sauce|ketchup|mustard|mayo|mayonnaise|dressing|vinegar|salsa|relish|gravy|dip|hummus|guacamole|pesto|soy\s*sauce|teriyaki|bbq|hot\s*sauce|spice|seasoning|condiment)\b/.test(hay))
    return 'condiment';
  if (/\b(pizza|sandwich|taco|burrito|bowl|soup|stew|chili|curry|lasagna|casserole|pasta\s*dish|stir\s*fry|fried\s*rice|mac\s*and\s*cheese|meal|entree|combo)\b/.test(hay))
    return 'meal';
  return 'other';
}

/** Infer preparation state tag from food name when not explicitly set. */
export function inferFoodState(
  name: string,
  attrs?: FoodAttributes | null,
): FoodState | null {
  if (attrs?.foodState) return attrs.foodState;
  const lower = name.toLowerCase();
  if (/\b(raw|uncooked)\b/.test(lower)) return 'raw';
  if (/\b(drained)\b/.test(lower)) return 'drained';
  if (/\b(cooked|baked|roasted|grilled|boiled|steamed|fried|sauteed|sautéed|broiled|braised|poached)\b/.test(lower))
    return 'cooked';
  return null;
}
