import { round } from './nutrients.ts';

/**
 * Supported food weight / volume input units.
 *
 * Foods are always stored per 100 g and logged in grams. Other units are
 * input conveniences converted to grams on the spot.
 */
export const FOOD_INPUT_UNITS = ['g', 'oz', 'lb_oz', 'ml', 'ml_milk'] as const;
export type FoodInputUnit = (typeof FOOD_INPUT_UNITS)[number];

export interface FoodInputUnitMeta {
  key: FoodInputUnit;
  label: string;
  suffix: string;
  step: number;
  min: number;
  dp: number;
}

export const FOOD_INPUT_UNIT_META: Record<FoodInputUnit, FoodInputUnitMeta> = {
  g: { key: 'g', label: 'g', suffix: 'g', step: 10, min: 1, dp: 1 },
  oz: { key: 'oz', label: 'oz', suffix: 'oz', step: 0.5, min: 0.1, dp: 2 },
  lb_oz: { key: 'lb_oz', label: 'lb:oz', suffix: 'lb', step: 1, min: 0, dp: 0 },
  ml: { key: 'ml', label: 'mL', suffix: 'mL', step: 10, min: 1, dp: 1 },
  ml_milk: { key: 'ml_milk', label: 'mL milk', suffix: 'mL', step: 10, min: 1, dp: 1 },
};

export const GRAMS_PER_OUNCE = 28.349523125;
export const MILK_DENSITY_G_PER_ML = 1.03;

/** Common liquid/food densities (g/mL) for volume-to-gram conversion (Phase 13 WS3). */
const DENSITY_PATTERNS: [RegExp, number][] = [
  [/\bhoney\b/i, 1.42],
  [/\bmaple\s*syrup|agave|corn\s*syrup|molasses\b/i, 1.33],
  [/\b(olive\s*oil|avocado\s*oil|coconut\s*oil|vegetable\s*oil|canola\s*oil|sesame\s*oil|cooking\s*oil|oil)\b/i, 0.91],
  [/\b(milk|buttermilk|kefir|half\s*and\s*half|cream)\b/i, 1.03],
  [/\b(soy\s*sauce|tamari|fish\s*sauce|worcestershire)\b/i, 1.15],
  [/\b(ketchup|bbq\s*sauce|barbecue\s*sauce|salsa|marinara|tomato\s*sauce)\b/i, 1.1],
  [/\b(mayo|mayonnaise)\b/i, 0.95],
  [/\b(vinegar|broth|stock|water|coffee|tea|soda|juice|wine|beer)\b/i, 1.0],
];

/** Estimate density (g/mL) from a food's name, or 1.0 if unknown. */
export function densityForFood(name?: string | null): number {
  if (!name) return 1;
  for (const [re, density] of DENSITY_PATTERNS) {
    if (re.test(name)) return density;
  }
  return 1;
}

/** Convert a food amount in the given input unit to grams. */
export function inputUnitToGrams(
  unit: FoodInputUnit,
  primary: number,
  secondaryOz = 0,
  densityGPerMl = 1,
): number {
  if (!Number.isFinite(primary)) return Number.NaN;
  switch (unit) {
    case 'g':
      return round(primary, 1);
    case 'ml':
      return round(primary * (densityGPerMl > 0 ? densityGPerMl : 1), 1);
    case 'ml_milk':
      return round(primary * MILK_DENSITY_G_PER_ML, 1);
    case 'oz':
      return round(primary * GRAMS_PER_OUNCE, 1);
    case 'lb_oz': {
      const ozPart = Number.isFinite(secondaryOz) ? secondaryOz : 0;
      const totalOz = primary * 16 + ozPart;
      return round(totalOz * GRAMS_PER_OUNCE, 1);
    }
  }
}

/** Convert a gram amount into the display value(s) for a chosen input unit. */
export function gramsToInputUnit(
  grams: number,
  unit: FoodInputUnit,
  densityGPerMl = 1,
): { primary: number; secondaryOz: number } {
  if (!Number.isFinite(grams) || grams <= 0) return { primary: 0, secondaryOz: 0 };
  switch (unit) {
    case 'g':
      return { primary: round(grams, 1), secondaryOz: 0 };
    case 'ml':
      return { primary: round(grams / (densityGPerMl > 0 ? densityGPerMl : 1), 1), secondaryOz: 0 };
    case 'ml_milk':
      return { primary: round(grams / MILK_DENSITY_G_PER_ML, 1), secondaryOz: 0 };
    case 'oz':
      return { primary: round(grams / GRAMS_PER_OUNCE, 2), secondaryOz: 0 };
    case 'lb_oz': {
      const totalOz = grams / GRAMS_PER_OUNCE;
      const lb = Math.floor(totalOz / 16);
      const oz = round(totalOz - lb * 16, 1);
      if (oz >= 16) return { primary: lb + 1, secondaryOz: 0 };
      return { primary: lb, secondaryOz: oz };
    }
  }
}
