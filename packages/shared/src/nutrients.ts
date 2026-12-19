/**
 * The one list of nutrients the app tracks, and the math on them.
 *
 * Everything else -- the database columns, the zod schemas, the UI, the MCP
 * output -- follows this list and its order. The order is fixed: calories,
 * fat, carbs, protein first, then the rest of the US Nutrition Facts set,
 * then the derived net carbs (docs/data-model.md -> Nutrients).
 *
 * The four macros are always known. Every other nutrient is `number | null`,
 * where null means unknown -- never 0, because "this label did not say" and
 * "this food has none" are different facts.
 *
 * Unknowns in sums (sumNutrients): a total is the sum of the values that are
 * known, and stays null only when no entry knew it. How many entries lacked a
 * nutrient is a separate count (missingNutrients), so a day can say "sodium
 * 1,840 mg, 2 entries unknown" rather than pretending the 1,840 is complete.
 */

export type NutrientGroup = 'macro' | 'detail' | 'derived';

export const NUTRIENTS = [
  // `per100g` is the food's field (foods table, per 100 g); `key` is the
  // amount on a log entry. `max100g` is the most 100 g of anything can hold,
  // used to validate input: 100 g for the gram nutrients, and for the
  // milligram ones roughly the pure substance (table salt is ~39 g sodium per
  // 100 g, potassium chloride ~52 g potassium, calcium carbonate ~40 g
  // calcium).
  { key: 'kcal', per100g: 'kcal100g', label: 'Calories', unit: 'kcal', group: 'macro', max100g: 900 },
  { key: 'fatG', per100g: 'fat100g', label: 'Fat', unit: 'g', group: 'macro', max100g: 100 },
  { key: 'carbsG', per100g: 'carbs100g', label: 'Carbs', unit: 'g', group: 'macro', max100g: 100 },
  { key: 'proteinG', per100g: 'protein100g', label: 'Protein', unit: 'g', group: 'macro', max100g: 100 },
  { key: 'satFatG', per100g: 'satFat100g', label: 'Saturated fat', unit: 'g', group: 'detail', max100g: 100 },
  { key: 'transFatG', per100g: 'transFat100g', label: 'Trans fat', unit: 'g', group: 'detail', max100g: 100 },
  { key: 'cholesterolMg', per100g: 'cholesterolMg100g', label: 'Cholesterol', unit: 'mg', group: 'detail', max100g: 5000 },
  { key: 'sodiumMg', per100g: 'sodiumMg100g', label: 'Sodium', unit: 'mg', group: 'detail', max100g: 40000 },
  { key: 'fiberG', per100g: 'fiber100g', label: 'Fiber', unit: 'g', group: 'detail', max100g: 100 },
  { key: 'sugarsG', per100g: 'sugars100g', label: 'Total sugars', unit: 'g', group: 'detail', max100g: 100 },
  { key: 'addedSugarsG', per100g: 'addedSugars100g', label: 'Added sugars', unit: 'g', group: 'detail', max100g: 100 },
  { key: 'sugarAlcoholsG', per100g: 'sugarAlcohols100g', label: 'Sugar alcohols', unit: 'g', group: 'detail', max100g: 100 },
  { key: 'alluloseG', per100g: 'allulose100g', label: 'Allulose', unit: 'g', group: 'detail', max100g: 100 },
  { key: 'vitaminDMcg', per100g: 'vitaminDMcg100g', label: 'Vitamin D', unit: 'mcg', group: 'detail', max100g: 5000 },
  { key: 'calciumMg', per100g: 'calciumMg100g', label: 'Calcium', unit: 'mg', group: 'detail', max100g: 40000 },
  { key: 'ironMg', per100g: 'ironMg100g', label: 'Iron', unit: 'mg', group: 'detail', max100g: 10000 },
  { key: 'potassiumMg', per100g: 'potassiumMg100g', label: 'Potassium', unit: 'mg', group: 'detail', max100g: 60000 },
  { key: 'alcoholG', per100g: 'alcohol100g', label: 'Alcohol', unit: 'g', group: 'detail', max100g: 100 },
  { key: 'netCarbsG', per100g: null, label: 'Net carbs', unit: 'g', group: 'derived', max100g: 100 },
] as const satisfies readonly {
  key: string;
  per100g: string | null;
  label: string;
  unit: 'kcal' | 'g' | 'mg' | 'mcg';
  group: NutrientGroup;
  max100g: number;
}[];

export type NutrientDef = (typeof NUTRIENTS)[number];
export type NutrientKey = NutrientDef['key'];
export type MacroKey = Extract<NutrientDef, { group: 'macro' }>['key'];
export type DetailKey = Extract<NutrientDef, { group: 'detail' }>['key'];
/** What a food stores and an entry snapshots: everything but the derived. */
export type StoredKey = MacroKey | DetailKey;
export type MacroPer100gKey = Extract<NutrientDef, { group: 'macro' }>['per100g'];
export type DetailPer100gKey = Extract<NutrientDef, { group: 'detail' }>['per100g'];

const defsIn = <G extends NutrientGroup>(group: G) =>
  NUTRIENTS.filter((n): n is Extract<NutrientDef, { group: G }> => n.group === group);

export const MACRO_NUTRIENTS = defsIn('macro');
export const DETAIL_NUTRIENTS = defsIn('detail');
/** Macros then details, in order: the nutrients a food and an entry hold. */
export const STORED_NUTRIENTS = [...MACRO_NUTRIENTS, ...DETAIL_NUTRIENTS];

export const MACRO_KEYS: readonly MacroKey[] = MACRO_NUTRIENTS.map((n) => n.key);
export const DETAIL_KEYS: readonly DetailKey[] = DETAIL_NUTRIENTS.map((n) => n.key);
export const NUTRIENT_KEYS: readonly NutrientKey[] = NUTRIENTS.map((n) => n.key);

export const nutrientDef = (key: NutrientKey): NutrientDef =>
  NUTRIENTS.find((n) => n.key === key) as NutrientDef;

/** The four macros; always known. */
export type Macros = { [K in MacroKey]: number };

/** A full stored set: macros known, every other nutrient possibly unknown. */
export type Nutrients = Macros & { [K in DetailKey]: number | null };

/** A stored set plus net carbs, which is always computable. */
export type NutrientsWithNet = Nutrients & { netCarbsG: number };

/** A food's values per 100 g, as fields named like the foods table. */
export type Per100g = { [K in MacroPer100gKey]: number } & {
  [K in DetailPer100gKey]: number | null;
};

/** Per-100 g input where the details may be left out (= unknown). */
export type Per100gInput = { [K in MacroPer100gKey]: number } & {
  [K in DetailPer100gKey]?: number | null | undefined;
};

/** Round to `dp` decimal places without float dust (0.1 + 0.2 problems). */
export function round(value: number, dp = 1): number {
  const f = 10 ** dp;
  return Math.round((value + Number.EPSILON) * f) / f;
}

/** Keep 0.1 precision internally (even kcal) so entry rows sum cleanly; UI rounds kcal on display. */
const roundFor = (_key: NutrientKey, v: number): number => round(v, 1);

/**
 * A food's per-100 g fields as a nutrient set, in canonical order. A detail
 * the food does not have (left out, or null) is unknown.
 */
export function per100gNutrients(food: Per100gInput): Nutrients {
  const out: Record<string, number | null> = {};
  for (const n of STORED_NUTRIENTS) out[n.key] = food[n.per100g] ?? null;
  return out as Nutrients;
}

/**
 * Only the per-100 g fields, in canonical order, details defaulting to null:
 * what goes into a foods row.
 */
export function per100gFields(food: Per100gInput): Per100g {
  const out: Record<string, number | null> = {};
  for (const n of STORED_NUTRIENTS) out[n.per100g] = food[n.per100g] ?? null;
  return out as Per100g;
}

/**
 * Scale per-100 g values to an amount in grams. Works on any subset of the
 * nutrients (just the macros, or a full set); unknown stays unknown. The
 * result is in canonical order. Every logged entry goes through here, and the
 * result is snapshotted onto the entry row.
 */
export function scaleNutrients<T extends Partial<Record<NutrientKey, number | null>>>(
  per100g: T,
  grams: number,
): T {
  const f = grams / 100;
  const out: Record<string, number | null> = {};
  for (const n of NUTRIENTS) {
    if (!(n.key in per100g)) continue;
    const v = per100g[n.key];
    out[n.key] = v === null || v === undefined ? null : roundFor(n.key, v * f);
  }
  return out as T;
}

/**
 * Net carbs: total carbs minus fiber, allulose and the counted share of sugar
 * alcohols, floored at 0. Unknown fiber, allulose or sugar alcohols count as 0
 * (nothing is subtracted for them). `sugarAlcoholFactor` is the food's: 0
 * subtracts none of the sugar alcohols, 1 all of them (erythritol).
 */
export function netCarbs(
  n: {
    carbsG: number;
    fiberG?: number | null | undefined;
    alluloseG?: number | null | undefined;
    sugarAlcoholsG?: number | null | undefined;
  },
  sugarAlcoholFactor = 0,
): number {
  const net =
    n.carbsG -
    (n.fiberG ?? 0) -
    (n.alluloseG ?? 0) -
    (n.sugarAlcoholsG ?? 0) * sugarAlcoholFactor;
  return Math.max(0, round(net));
}

/** A food's net carbs per 100 g, at its sugar-alcohol factor. */
export const netCarbsPer100g = (
  food: Per100gInput & { sugarAlcoholFactor?: number | undefined },
): number => netCarbs(per100gNutrients(food), food.sugarAlcoholFactor ?? 0);

/**
 * Label calories — single currency (Phase 13 WS3, decided 2026-12-15).
 * Fiber adjustment was removed so food entries, log_dish, defaults, favorites,
 * and VeSync history all count label calories identically.
 */
export function adjustedKcal(
  n: {
    kcal: number;
    fatG?: number;
    carbsG?: number;
    proteinG?: number;
    fiberG?: number | null | undefined;
    alluloseG?: number | null | undefined;
    sugarAlcoholsG?: number | null | undefined;
  },
  _sugarAlcoholFactor = 0,
): number {
  return Math.max(0, round(n.kcal, 1));
}

/** A food's label calories per 100 g (fiber adjustment removed in Phase 13). */
export const adjustedKcalPer100g = (
  food: Per100gInput & { sugarAlcoholFactor?: number | undefined },
): number => Math.max(0, round(food.kcal100g, 1));

/**
 * Suggest a default sugar-alcohol subtraction factor from food name, brand,
 * and/or ingredients list when sugar alcohols are present and no explicit
 * factor was set.
 * Erythritol / monk fruit blends: 1.0; maltitol / sorbitol / xylitol / etc.: 0.5.
 * When both classes appear (e.g. in an ingredients list), whichever appears
 * first wins because ingredients are ordered by weight.
 */
export function inferSugarAlcoholFactor(
  name: string,
  brand?: string | null,
  ingredients?: string | null,
): number | null {
  const hay = `${name} ${brand ?? ''} ${ingredients ?? ''}`.toLowerCase();
  const fullMatch = /\b(erythritol|swerve|lakanto|truvia|monk\s*fruit)\b/.exec(hay);
  const halfMatch =
    /\b(maltitol|sorbitol|xylitol|isomalt|lactitol|mannitol|polyglycitol|hydrogenated\s+starch)\b/.exec(
      hay,
    );
  if (fullMatch && halfMatch) {
    return fullMatch.index <= halfMatch.index ? 1 : 0.5;
  }
  if (fullMatch) return 1;
  if (halfMatch) return 0.5;
  return null;
}

/**
 * What an entry is frozen with: every nutrient for this many grams of the
 * food, using label calories as the single currency, plus net carbs at the
 * food's sugar-alcohol factor. Computed per 100 g and scaled like the rest.
 */
export function snapshotNutrients(
  food: Per100gInput & { sugarAlcoholFactor?: number | undefined },
  grams: number,
): NutrientsWithNet {
  return scaleNutrients(
    {
      ...per100gNutrients(food),
      netCarbsG: netCarbsPer100g(food),
    },
    grams,
  );
}

/**
 * Sum a set of entries. Macros and net carbs always add up (an empty list is
 * all zeros). A detail nutrient is the sum of the entries that know it, and
 * null when none does -- see missingNutrients for how many lacked it.
 */
export function sumNutrients(entries: readonly NutrientsWithNet[]): NutrientsWithNet {
  const out: Record<string, number | null> = {};
  for (const n of NUTRIENTS) {
    const known = entries
      .map((e) => e[n.key])
      .filter((v): v is number => v !== null && v !== undefined);
    out[n.key] =
      n.group === 'detail' && known.length === 0
        ? null
        : roundFor(
            n.key,
            known.reduce((a, b) => a + b, 0),
          );
  }
  return out as NutrientsWithNet;
}

/**
 * For each detail nutrient, how many entries did not know it. Only nutrients
 * with at least one gap are listed, in canonical order.
 */
export function missingNutrients(
  entries: readonly Pick<Nutrients, DetailKey>[],
): Partial<Record<DetailKey, number>> {
  const out: Partial<Record<DetailKey, number>> = {};
  for (const key of DETAIL_KEYS) {
    const missing = entries.filter((e) => e[key] === null || e[key] === undefined).length;
    if (missing > 0) out[key] = missing;
  }
  return out;
}

/** Only the nutrient fields of a larger object, in canonical order. */
export function pickNutrients(row: NutrientsWithNet): NutrientsWithNet {
  const out: Record<string, number | null> = {};
  for (const n of NUTRIENTS) out[n.key] = row[n.key];
  return out as NutrientsWithNet;
}

/** "42 g", "1,840 mg", "2.5 mcg", "310 kcal". */
export function formatNutrient(key: NutrientKey, value: number | null): string {
  if (value === null) return '?';
  const def = nutrientDef(key);
  const v = key === 'kcal' || def.unit === 'mg' ? Math.round(value) : round(value);
  return `${v.toLocaleString('en-US')} ${def.unit}`;
}
