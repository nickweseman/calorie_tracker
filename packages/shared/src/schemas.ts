import { z } from 'zod';
import {
  DETAIL_KEYS,
  DETAIL_NUTRIENTS,
  MACRO_NUTRIENTS,
  NUTRIENT_KEYS,
  NUTRIENTS,
  type DetailKey,
  type NutrientDef,
  type NutrientKey,
} from './nutrients.ts';
import { CALIPER_METHODS } from './biometrics.ts';
import { GOAL_KINDS } from './goals.ts';
import {
  ACTIVITY_LEVEL_KEYS,
  DEFAULT_OVERRIDE_MODES,
  ENTRY_STATUSES,
  MEALS,
  SEXES,
} from './nutrition.ts';
import { ORIGINS } from './origin.ts';
import {
  ALLERGEN_KEYS,
  DIETARY_PREFERENCE_KEYS,
  FOOD_FORMS,
  FOOD_STATES,
  TRI_STATES,
} from './attributes.ts';

/** YYYY-MM-DD, the form every date crosses the wire in. */
export const dateKey = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');

/** HH:MM (24-hour local time), e.g. "16:00". */
export const timeOfDay = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'expected HH:MM');

export const mealSchema = z.enum(MEALS);
export const entryStatusSchema = z.enum(ENTRY_STATUSES);
export const defaultOverrideModeSchema = z.enum(DEFAULT_OVERRIDE_MODES);
export const sexSchema = z.enum(SEXES);
export const activityLevelSchema = z.enum(ACTIVITY_LEVEL_KEYS);

/**
 * One zod field per nutrient, named by `name`, in the canonical order
 * (calories, fat, carbs, protein, then the rest -- nutrients.ts).
 */
export function nutrientFields<D extends NutrientDef, F extends string, S extends z.ZodType>(
  defs: readonly D[],
  name: (d: D) => F,
  schema: (d: D) => S,
): Record<F, S> {
  return Object.fromEntries(defs.map((d) => [name(d), schema(d)])) as Record<F, S>;
}

const amountPer100g = (d: NutrientDef) => z.number().min(0).max(d.max100g);

/** Every non-2xx response in the API has this shape. */
export const errorResponse = z.object({ error: z.string() });

/* ---------------------------------------------------------------- auth --- */

export const registerBody = z.object({
  email: z.email().max(254),
  password: z.string().min(10, 'use at least 10 characters').max(200),
  displayName: z.string().min(1).max(80),
  inviteCode: z.string().min(1).max(100),
});

export const loginBody = z.object({
  email: z.email().max(254),
  password: z.string().min(1).max(200),
});

export const userResponse = z.object({
  id: z.string(),
  email: z.string(),
  displayName: z.string(),
});

/* ------------------------------------------------------------- profile --- */

export const profileBody = z.object({
  sex: sexSchema.nullable(),
  birthDate: dateKey.nullable(),
  heightCm: z.number().min(50).max(260).nullable(),
  activityLevel: activityLevelSchema.nullable(),
  targetWeightKg: z.number().min(20).max(400).nullable(),
  /** Include Open Food Facts in search. */
  useOff: z.boolean(),
  /** Look a scanned barcode up in Open Food Facts. */
  useOffBarcode: z.boolean(),
  /** USDA FoodData Central in search and barcode lookups. Optional: unsent keeps it. */
  useUsda: z.boolean().optional(),
  /** FatSecret in search. Optional: unsent keeps it. */
  useFatsecret: z.boolean().optional(),
  /**
   * Let agents read days before yesterday. Optional, so saving the rest of
   * the profile leaves it as it is.
   */
  agentHistory: z.boolean().optional(),
  /**
   * Default meals count as eaten automatically on today and past days (on by
   * default), or stay planned until confirmed. Future days always show as
   * planned until the day arrives.
   */
  defaultsAutoEaten: z.boolean().optional(),
  /** Optional list of allergen keys to highlight/warn against on food rows & details. */
  avoidAllergens: z.array(z.enum(ALLERGEN_KEYS)).max(20).optional(),
  /** Optional explicit min/max body-scale acceptance bounds in lb (null = derived from recent weights). */
  scaleMinLb: z.number().min(50).max(500).nullable().optional(),
  scaleMaxLb: z.number().min(50).max(500).nullable().optional(),
}).refine(
  (b) =>
    b.scaleMinLb === undefined ||
    b.scaleMaxLb === undefined ||
    b.scaleMinLb === null ||
    b.scaleMaxLb === null ||
    b.scaleMinLb < b.scaleMaxLb,
  { message: 'Scale min weight must be less than max weight.', path: ['scaleMaxLb'] },
);

/* --------------------------------------------------------------- goals --- */

export const nutrientKeySchema = z.enum(
  NUTRIENT_KEYS as unknown as [NutrientKey, ...NutrientKey[]],
);
export const goalKindSchema = z.enum(GOAL_KINDS);
export const originSchema = z.enum(ORIGINS);

/** One goal as stored and returned. */
export const goalTarget = z.object({
  amount: z.number(),
  min: z.number().optional(),
  kind: goalKindSchema,
});

/** One goal as set: the kind defaults per nutrient (defaultGoalKind), or 'range' with min < amount. */
export const goalTargetInput = z
  .object({
    amount: z.number().positive().max(100000),
    min: z.number().positive().max(100000).optional(),
    kind: goalKindSchema.optional(),
  })
  .refine(
    (t) =>
      t.kind !== 'range' || (t.min !== undefined && t.min < t.amount),
    'range goals need min less than max',
  )
  .refine(
    (t) => t.min === undefined || t.min < t.amount,
    'min must be less than max',
  );

/** Any nutrient can have a goal; calories are whole and at least 500. */
const goalTargetsInput = z
  .partialRecord(nutrientKeySchema, goalTargetInput)
  .refine((t) => Object.keys(t).length > 0, 'set at least one goal')
  .refine(
    (t) =>
      t.kcal === undefined ||
      (t.kcal.amount >= 500 &&
        t.kcal.amount <= 10000 &&
        (t.kcal.min === undefined || t.kcal.min >= 500)),
    'calories must be between 500 and 10,000',
  );

/**
 * The whole goal, replacing the one in force: what Settings saves. A new row
 * effective today (or effectiveFrom); saving twice in a day edits that row.
 */
export const goalBody = z.object({
  targets: goalTargetsInput,
  effectiveFrom: dateKey.optional(),
});

export const goalTargetsResponse = z.partialRecord(nutrientKeySchema, goalTarget);

/** The goal in force, as GET /goals returns it. */
export const goalsResponse = z.object({
  effectiveFrom: dateKey,
  targets: goalTargetsResponse,
});

/* --------------------------------------------------------------- foods --- */

/**
 * Nutrition is always stored and exchanged per 100g. Serving sizes are a
 * display convenience layered on top, never the unit of storage -- that way
 * two foods are always directly comparable.
 *
 * The four macros are required; every other nutrient may be left out or null,
 * which means unknown (never 0). sugarAlcoholFactor is how much of the sugar
 * alcohols net carbs subtracts: 0 none (the default), 1 all (erythritol).
 */
export const nutrientsPer100gBody = z.object({
  ...nutrientFields(MACRO_NUTRIENTS, (d) => d.per100g, amountPer100g),
  ...nutrientFields(
    DETAIL_NUTRIENTS,
    (d) => d.per100g,
    (d) => amountPer100g(d).nullable().optional(),
  ),
  sugarAlcoholFactor: z.number().min(0).max(1).optional(),
});

/** A food's values per 100 g as the API returns them: null is unknown. */
export const nutrientsPer100gResponse = z.object({
  ...nutrientFields(MACRO_NUTRIENTS, (d) => d.per100g, () => z.number()),
  ...nutrientFields(DETAIL_NUTRIENTS, (d) => d.per100g, () => z.number().nullable()),
  sugarAlcoholFactor: z.number(),
});

export const servingInput = z.object({
  label: z.string().min(1).max(60),
  grams: z.number().min(0.1).max(5000),
});

export const createFoodBody = nutrientsPer100gBody.extend({
  name: z.string().min(1).max(200),
  brand: z.string().max(120).nullable().optional(),
  barcode: z
    .string()
    .regex(/^\d{6,14}$/)
    .nullable()
    .optional(),
  /** Additional barcodes bound to this food (pack sizes, regional codes). */
  barcodes: z
    .array(z.string().regex(/^\d{6,14}$/))
    .max(20)
    .optional(),
  servings: z.array(servingInput).max(10).optional(),
  /** The values are a guess, not read off a label. */
  estimated: z.boolean().optional(),
});

export const updateFoodBody = createFoodBody.partial();

/** In search rank order: your own, FatSecret, USDA, Open Food Facts. */
export const FOOD_SOURCES = ['custom', 'fatsecret', 'usda', 'off'] as const;
export const foodSource = z.enum(FOOD_SOURCES);
export type FoodSource = (typeof FOOD_SOURCES)[number];
/** The sources searched live over the network, besides Open Food Facts. */
export const externalSource = z.enum(['usda', 'fatsecret']);
export type ExternalSource = z.infer<typeof externalSource>;

export const allergenKeySchema = z.enum(ALLERGEN_KEYS);
export const dietaryPreferenceKeySchema = z.enum(DIETARY_PREFERENCE_KEYS);
export const triStateSchema = z.enum(TRI_STATES);
export const foodFormSchema = z.enum(FOOD_FORMS);
export const foodStateSchema = z.enum(FOOD_STATES);

export const foodImagesSchema = z.object({
  thumb: z.string().nullable().optional(),
  medium: z.string().nullable().optional(),
  large: z.string().nullable().optional(),
});

export const foodAttributesSchema = z.object({
  images: foodImagesSchema.nullable().optional(),
  allergens: z.partialRecord(allergenKeySchema, triStateSchema).nullable().optional(),
  preferences: z
    .partialRecord(dietaryPreferenceKeySchema, triStateSchema)
    .nullable()
    .optional(),
  categories: z.array(z.string()).nullable().optional(),
  foodForm: foodFormSchema.nullable().optional(),
  foodState: foodStateSchema.nullable().optional(),
  nutrientTags: z.array(z.string()).nullable().optional(),
});

export const foodResponse = nutrientsPer100gResponse.extend({
  id: z.string(),
  source: foodSource,
  /** The food's id at its source (USDA fdcId, FatSecret food_id, OFF barcode). */
  sourceId: z.string().nullable(),
  name: z.string(),
  brand: z.string().nullable(),
  barcode: z.string().nullable(),
  /** Every barcode bound to this food for the current user (includes primary). */
  barcodes: z.array(z.string()).optional(),
  /**
   * No weight is known for a serving: the per-100 g values are one serving's
   * and its one serving is a nominal "1 serving" = 100 g. Logged by servings.
   */
  gramsUnknown: z.boolean(),
  /** The values are a guess, not read off a label; shown as a mark. */
  estimated: z.boolean(),
  /** A dish logged once; only offered when nothing kept matches. */
  oneOff: z.boolean().optional(),
  /** Who created it: the app, Claude, Gemini, Muse, the API. */
  origin: originSchema,
  servings: z.array(servingInput.extend({ id: z.string() })),
  /** Enriched metadata (images, tri-state allergens/preferences, categories, form, tags). */
  attributes: foodAttributesSchema.nullable().optional(),
  /**
   * How much of this you usually log: the median of your last few entries.
   * Only on lists meant for picking (recents, search, companions), and null
   * for a food you have never logged.
   */
  usualGrams: z.number().nullable().optional(),
  /** Most recent logged amount in grams (Phase 13 Add-screen inline + amount). */
  lastLoggedGrams: z.number().nullable().optional(),
  /** True when the food has a cached or uploaded photo in food_photos. */
  hasPhoto: z.boolean().optional(),
  /** True when the photo in food_photos was manually uploaded or explicitly picked by the user. */
  hasManualPhoto: z.boolean().optional(),
  /** Epoch ms timestamp of food_photos.updated_at for cache-busting `/api/foods/:id/photo?v=...`. */
  photoVersion: z.number().int().optional(),
  /** Original source name when the user has set a custom display name override. */
  originalName: z.string().nullable().optional(),
  /** Non-null when pinned to the staples grid at top of Add (0-indexed order). */
  pinnedOrder: z.number().int().nullable().optional(),
  /** Explicit icon override ('photo' | 'generic:<slug>' | 'url:<url>'). */
  iconOverride: z.string().nullable().optional(),
  /** ISO timestamp when polished in the curation workflow. */
  curatedAt: z.string().nullable().optional(),
  /** Number of times logged in the lookback window (returned on usuals & curation queue). */
  logCount: z.number().int().optional(),
});

/** A food you can tidy -- yours, or a shared one -- with how much it is used, for managing them. */
export const myFoodResponse = foodResponse.extend({
  /** How many entries on your log point at it; deletable only at zero. */
  entries: z.number(),
  lastLoggedOn: dateKey.nullable(),
  /** Put away: kept for the days that point at it, out of every picker. */
  hidden: z.boolean(),
});

/**
 * A search hit from Open Food Facts. The search index carries names and
 * barcodes but no nutriments, so a candidate is not yet a food -- picking one
 * resolves its macros through the barcode endpoint.
 */
export const offCandidate = z.object({
  barcode: z.string(),
  name: z.string(),
  brand: z.string().nullable(),
  thumb: z.string().nullable().optional(),
});

/**
 * A search hit from USDA FoodData Central or FatSecret, not yet held here.
 * Opening it (POST /foods/external) stores it as a food and returns that.
 */
export const externalCandidate = z.object({
  source: externalSource,
  sourceId: z.string(),
  name: z.string(),
  brand: z.string().nullable(),
  /** A short line about it: "62 kcal per 100 g", "Per 1 serving - Calories: 580kcal | …". */
  summary: z.string().nullable(),
  /** A UPC/GTIN, when the source has one (USDA branded foods). */
  barcode: z.string().nullable(),
  /** Optional enriched metadata (thumbnail, categories, allergens, tags) when the source returns it in search. */
  attributes: foodAttributesSchema.nullable().optional(),
});
export type ExternalCandidate = z.infer<typeof externalCandidate>;

export const foodAutocompleteQuery = z.object({
  q: z.string().trim().min(2).max(100),
  limit: z.coerce.number().int().min(1).max(15).default(8),
});

export const foodAutocompleteResponse = z.object({
  suggestions: z.array(z.string()),
});

export const fatsecretStatusResponse = z.object({
  configured: z.boolean(),
  premierFlag: z.boolean(),
  edition: z.enum(['premier', 'basic', 'disabled']),
  scopes: z.array(z.string()),
  barcodeEnabled: z.boolean(),
  autocompleteEnabled: z.boolean(),
  lastError: z.string().nullable(),
});
export type FatSecretStatus = z.infer<typeof fatsecretStatusResponse>;

export const foodSearchResponse = z.object({
  /** Your own foods and anything already cached locally. */
  local: z.array(foodResponse),
  /** USDA FoodData Central, then FatSecret, then Open Food Facts: search rank order. */
  usda: z.array(externalCandidate).default([]),
  fatsecret: z.array(externalCandidate).default([]),
  off: z.array(offCandidate),
  usdaUnavailable: z.boolean().default(false),
  fatsecretUnavailable: z.boolean().default(false),
  /** True when Open Food Facts could not be reached; local results still stand. */
  offUnavailable: z.boolean(),
});

/** Open a USDA or FatSecret search hit: it is stored as a food. */
export const openExternalBody = z.object({
  source: externalSource,
  sourceId: z.string().regex(/^\d{1,20}$/),
});

/** Reassign (or bind) a barcode to a specific food for this user. */
export const assignBarcodeBody = z.object({
  foodId: z.uuid(),
});

/** One recent barcode scan in scan history. */
export const barcodeScanItem = z.object({
  barcode: z.string(),
  status: z.enum(['ok', 'incomplete', 'not_found']),
  scannedAt: z.string(),
  food: foodResponse.nullable(),
});
export type BarcodeScanItem = z.infer<typeof barcodeScanItem>;

/** Photo of a Nutrition Facts panel sent to the vision label reader. */
export const labelScanBody = z.object({
  imageBase64: z.string().min(100).max(8_000_000),
  mimeType: z
    .enum(['image/jpeg', 'image/png', 'image/webp', 'image/heic'])
    .default('image/jpeg'),
});

const nullablePer100gShape = z.object({
  kcal100g: z.number().nullable(),
  fat100g: z.number().nullable(),
  carbs100g: z.number().nullable(),
  protein100g: z.number().nullable(),
  satFat100g: z.number().nullable(),
  transFat100g: z.number().nullable(),
  cholesterolMg100g: z.number().nullable(),
  sodiumMg100g: z.number().nullable(),
  fiber100g: z.number().nullable(),
  sugars100g: z.number().nullable(),
  addedSugars100g: z.number().nullable(),
  sugarAlcohols100g: z.number().nullable(),
  allulose100g: z.number().nullable(),
  vitaminDMcg100g: z.number().nullable(),
  calciumMg100g: z.number().nullable(),
  ironMg100g: z.number().nullable(),
  potassiumMg100g: z.number().nullable(),
  alcohol100g: z.number().nullable().optional(),
});

const nullablePerServingShape = z.object({
  kcal: z.number().nullable(),
  fatG: z.number().nullable(),
  carbsG: z.number().nullable(),
  proteinG: z.number().nullable(),
  satFatG: z.number().nullable(),
  transFatG: z.number().nullable(),
  cholesterolMg: z.number().nullable(),
  sodiumMg: z.number().nullable(),
  fiberG: z.number().nullable(),
  sugarsG: z.number().nullable(),
  addedSugarsG: z.number().nullable(),
  sugarAlcoholsG: z.number().nullable(),
  alluloseG: z.number().nullable(),
  vitaminDMcg: z.number().nullable(),
  calciumMg: z.number().nullable(),
  ironMg: z.number().nullable(),
  potassiumMg: z.number().nullable(),
  alcoholG: z.number().nullable().optional(),
});

export const labelScanResponse = z.object({
  provider: z.enum(['gemini', 'anthropic']),
  name: z.string().nullable(),
  brand: z.string().nullable(),
  basis: z.enum(['per_serving', 'per_100g']),
  servingLabel: z.string().nullable(),
  servingGrams: z.number().nullable(),
  perServing: nullablePerServingShape,
  per100g: nullablePer100gShape.nullable(),
  suggestedSugarAlcoholFactor: z.number().min(0).max(1).nullable().optional(),
  warnings: z.array(z.string()),
});
export type LabelScanResponse = z.infer<typeof labelScanResponse>;

/**
 * Looking up a barcode has three outcomes, and the client routes on them:
 * a usable food, a product whose nutrition data is unusable (whose name still
 * prefills manual entry), or nothing at all.
 */
export const barcodeConflictItem = z.object({
  food: foodResponse,
  maxDiffPct: z.number(),
  fields: z.array(z.enum(['kcal', 'fatG', 'carbsG', 'proteinG'])),
});
export type BarcodeConflictItem = z.infer<typeof barcodeConflictItem>;

export const barcodeLookupResponse = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('ok'),
    food: foodResponse,
    /** Alternate-source matches for the same barcode whose macros differ by >15%. */
    conflicts: z.array(barcodeConflictItem).optional(),
  }),
  z.object({
    status: z.literal('incomplete'),
    prefill: z.object({
      barcode: z.string(),
      name: z.string(),
      brand: z.string().nullable(),
      servingG: z.number().nullable(),
      missing: z.array(z.string()),
    }),
  }),
]);

/** Foods you have eaten in the same meal as these, most often first. */
export const companionsQuery = z.object({
  ids: z
    .string()
    .transform((v) => v.split(',').filter(Boolean))
    .pipe(z.array(z.uuid()).min(1).max(20)),
});

/** What to suggest for one meal on one day. */
export const suggestQuery = z
  .object({
    slotId: z.uuid().optional(),
    meal: mealSchema.optional(),
    date: dateKey,
    /**
     * Foods picked for this meal but not logged yet, which count as already
     * in it: what you have put on the plate so far.
     */
    with: z
      .string()
      .optional()
      .transform((v) => (v ?? '').split(',').filter(Boolean))
      .pipe(z.array(z.uuid()).max(20)),
  })
  .refine((q) => Boolean(q.slotId || q.meal), 'provide slotId or meal');

/**
 * Foods worth offering before you type anything, with the history behind
 * each one. The counts come back raw rather than as a score, because the
 * ranking also weighs the weights you have typed and still have to match,
 * and those change with every keystroke -- the client ranks (rankSuggestions).
 */
export const suggestResponse = z.object({
  /** Days in the window that had this meal at all. */
  mealDays: z.number(),
  /** Already in this meal on this day: what the rest should go with. */
  context: z.array(z.object({ id: z.string(), name: z.string() })),
  /** Past meals that had any of the context foods in them. */
  contextMeals: z.number(),
  /**
   * The same three counts with recent days counting more -- halving every
   * couple of weeks -- for ranking. The plain counts decide what is a habit.
   */
  recentMealDays: z.number().optional(),
  recentContextMeals: z.number().optional(),
  foods: z.array(
    foodResponse.extend({
      /** Days it was in this meal. */
      meals: z.number(),
      /** Days it was the first thing logged to this meal. */
      first: z.number(),
      /** Past meals it shared with any of the context foods. */
      together: z.number(),
      recentMeals: z.number().optional(),
      recentFirst: z.number().optional(),
      recentTogether: z.number().optional(),
    }),
  ),
});

export const foodSearchQuery = z.object({
  // Trimmed before the length check, so a lone space is not a search.
  q: z.string().trim().min(1).max(100),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  /**
   * Only what is held here, or only the network sources (USDA, FatSecret,
   * Open Food Facts), which can be slow. 'off' is the older name for 'remote'.
   */
  part: z.enum(['all', 'local', 'remote', 'off']).default('all'),
});

/* --------------------------------------------------- meal slots & defaults --- */

export const mealSlotResponse = z.object({
  id: z.string(),
  slug: z.string().nullable(),
  name: z.string(),
  sortOrder: z.number(),
  defaultTime: timeOfDay.nullable(),
  archivedAt: z.string().nullable(),
});

export const createMealSlotBody = z.object({
  name: z.string().trim().min(1).max(60),
  defaultTime: timeOfDay.nullable().optional(),
  sortOrder: z.number().int().min(0).max(100).optional(),
});

export const updateMealSlotBody = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  defaultTime: timeOfDay.nullable().optional(),
  sortOrder: z.number().int().min(0).max(100).optional(),
  archived: z.boolean().optional(),
});

export const reorderMealSlotsBody = z.object({
  ids: z.array(z.uuid()).min(1).max(30),
});

export const defaultMealItemInput = z.object({
  foodId: z.uuid(),
  grams: z.number().min(0.1).max(5000),
  gramsEstimated: z.boolean().optional(),
});

export const saveDefaultMealBody = z.object({
  effectiveFrom: dateKey.optional(),
  /** Empty list clears the default from effectiveFrom onward while keeping past days intact. */
  items: z.array(defaultMealItemInput).max(40),
});

export const defaultOverrideBody = z.object({
  slotId: z.uuid(),
  date: dateKey,
  /** 'skip' hides the default for this day; 'restore' deletes any skip/override row. */
  mode: z.enum(['skip', 'restore']),
});

export const materializeDefaultItemBody = z.object({
  slotId: z.uuid(),
  date: dateKey,
  defaultItemId: z.uuid(),
  action: z.enum(['update', 'delete', 'confirm']),
  grams: z.number().min(0.1).max(5000).optional(),
  gramsEstimated: z.boolean().optional(),
  status: entryStatusSchema.optional(),
  targetSlotId: z.uuid().optional(),
  loggedOn: dateKey.optional(),
  eatenAt: z.iso.datetime({ offset: true }).optional(),
  note: z.string().trim().max(1000).nullable().optional(),
  /** Optional optimistic concurrency guard (ISO timestamp); returns 409 if entry changed elsewhere. */
  expectedUpdatedAt: z.string().optional(),
});

/* ----------------------------------------------------------------- log --- */

export const createLogBody = z
  .object({
    foodId: z.uuid(),
    grams: z.number().min(0.1).max(5000),
    /** Preferred: customizable meal slot id. */
    slotId: z.uuid().optional(),
    /** Meal slot slug ('breakfast' | 'lunch' | 'dinner' | 'snack') or custom slot name. */
    meal: z.string().trim().min(1).max(60).optional(),
    loggedOn: dateKey,
    /** Planned ahead vs already eaten. Defaults to 'planned' on future dates, 'eaten' on today/past. */
    status: entryStatusSchema.optional(),
    /** The weight is a guess, not weighed. */
    gramsEstimated: z.boolean().optional(),
    /** When it was eaten; now if left out. */
    eatenAt: z.iso.datetime({ offset: true }).optional(),
    /** Optional note on this entry. */
    note: z.string().trim().max(1000).nullable().optional(),
  })
  .refine((b) => Boolean(b.slotId || b.meal), 'provide slotId or meal');

/** Several entries at once, all or nothing -- one weighed sandwich. */
export const createLogBatchBody = z.object({
  entries: z.array(createLogBody).min(1).max(20),
});

/**
 * One item in a conversational/multi-item `log_meal` call: either a database
 * food (`foodId` + `grams`) or explicit agreed macros (logged verbatim as a
 * one-off item with no recalculation or substitution).
 */
export const logMealDbItem = z.object({
  foodId: z.string().min(1),
  grams: z.number().positive().max(5000),
  gramsEstimated: z.boolean().optional(),
  note: z.string().trim().max(1000).nullable().optional(),
});

export const logMealExplicitItem = z.object({
  name: z.string().trim().min(1).max(200),
  grams: z.number().positive().max(5000),
  kcal: z.number().min(0).max(20000),
  fatG: z.number().min(0).max(2000),
  carbsG: z.number().min(0).max(2000),
  proteinG: z.number().min(0).max(2000),
  ...nutrientFields(
    DETAIL_NUTRIENTS,
    (d) => d.key,
    (d) => z.number().min(0).max(d.max100g * 50).optional(),
  ),
  sugarAlcoholFactor: z.number().min(0).max(1).optional(),
  estimated: z.boolean().optional(),
  gramsEstimated: z.boolean().optional(),
  note: z.string().trim().max(1000).nullable().optional(),
});

export const logMealItem = z.union([logMealDbItem, logMealExplicitItem]);

export const logMealBody = z
  .object({
    slotId: z.uuid().optional(),
    meal: z.string().trim().min(1).max(60).optional(),
    date: dateKey.optional(),
    status: entryStatusSchema.optional(),
    eatenAt: z.iso.datetime({ offset: true }).optional(),
    items: z.array(logMealItem).min(1).max(30),
  })
  .refine((b) => Boolean(b.slotId || b.meal), 'provide slotId or meal');

export const updateLogBody = z.object({
  grams: z.number().min(0.1).max(5000).optional(),
  slotId: z.uuid().optional(),
  meal: z.string().trim().min(1).max(60).optional(),
  status: entryStatusSchema.optional(),
  /** Changing this moves the entry to another day. */
  loggedOn: dateKey.optional(),
  /** Left out, a changed amount counts as weighed. */
  gramsEstimated: z.boolean().optional(),
  eatenAt: z.iso.datetime({ offset: true }).optional(),
  note: z.string().trim().max(1000).nullable().optional(),
  /** Optional optimistic concurrency guard (ISO timestamp); returns 409 if entry changed elsewhere. */
  expectedUpdatedAt: z.string().optional(),
  /** Optionally switch the entry to a different food (e.g. a newly created personal copy) and re-snapshot. */
  foodId: z.uuid().optional(),
  /** Re-snapshot nutrients from the entry's food definition at the entry's grams. */
  refreshNutrition: z.boolean().optional(),
});

export const setDayNoteBody = z.object({
  date: dateKey,
  note: z.string().max(2000).nullable(),
});

export const dayNoteResponse = z.object({
  date: dateKey,
  note: z.string().nullable(),
  updatedAt: z.string().nullable(),
});

export const confirmSlotBody = z.object({
  slotId: z.uuid(),
  date: dateKey,
});

export const copyLogBody = z
  .object({
    fromDate: dateKey,
    /** If set, copy only this slot; if omitted, copy the whole day. */
    fromSlotId: z.uuid().optional(),
    /** Override destination slot (only meaningful when copying a single slot). */
    toSlotId: z.uuid().optional(),
    /** Optional cherry-picked entry IDs (real UUIDs or virtual default IDs) to copy. */
    entryIds: z.array(z.string().min(1)).min(1).max(200).optional(),
    toDates: z.array(dateKey).min(1).max(366).optional(),
    toRange: z.object({ from: dateKey, to: dateKey }).optional(),
    /** 'auto' sets future days to planned and today/past to eaten. */
    status: z.enum(['planned', 'eaten', 'auto']).default('auto'),
    /** Include virtual default-meal items from the source day when copying. */
    includeDefaults: z.boolean().default(false),
  })
  .refine((b) => Boolean(b.toDates || b.toRange), 'provide toDates or toRange');

export const savedMealItemInput = z.object({
  foodId: z.uuid(),
  grams: z.number().min(0.1).max(5000),
  gramsEstimated: z.boolean().optional(),
});

export const createSavedMealBody = z.object({
  name: z.string().trim().min(1).max(120),
  defaultSlotId: z.uuid().nullable().optional(),
  items: z.array(savedMealItemInput).min(1).max(40),
});

export const updateSavedMealBody = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  defaultSlotId: z.uuid().nullable().optional(),
  items: z.array(savedMealItemInput).min(1).max(40).optional(),
});

export const applySavedMealBody = z
  .object({
    slotId: z.uuid(),
    dates: z.array(dateKey).min(1).max(366).optional(),
    dateRange: z.object({ from: dateKey, to: dateKey }).optional(),
    status: z.enum(['planned', 'eaten', 'auto']).default('auto'),
    items: z.array(savedMealItemInput).min(1).max(40).optional(),
  })
  .refine((b) => Boolean(b.dates || b.dateRange), 'provide dates or dateRange');

/**
 * The nutrients of an amount eaten -- an entry's snapshot, or a day's total.
 * Unknown details are null; net carbs is always known.
 */
export const nutrientsResponse = z.object({
  ...nutrientFields(MACRO_NUTRIENTS, (d) => d.key, () => z.number()),
  ...nutrientFields(DETAIL_NUTRIENTS, (d) => d.key, () => z.number().nullable()),
  netCarbsG: z.number(),
});

export const defaultMealItemResponse = nutrientsResponse.extend({
  id: z.string(),
  sortOrder: z.number(),
  grams: z.number(),
  gramsEstimated: z.boolean(),
  food: z.object({
    id: z.string(),
    name: z.string(),
    brand: z.string().nullable(),
    estimated: z.boolean(),
    oneOff: z.boolean(),
    gramsUnknown: z.boolean().optional(),
    barcode: z.string().nullable().optional(),
    hasPhoto: z.boolean().optional(),
    hasManualPhoto: z.boolean().optional(),
    photoVersion: z.number().int().optional(),
    iconOverride: z.string().nullable().optional(),
    attributes: foodAttributesSchema.nullable().optional(),
  }),
});

export const defaultMealResponse = z.object({
  slotId: z.string(),
  effectiveFrom: dateKey.nullable(),
  items: z.array(defaultMealItemResponse),
  totals: nutrientsResponse,
});

export const savedMealResponse = z.object({
  id: z.string(),
  name: z.string(),
  defaultSlotId: z.string().nullable(),
  items: z.array(defaultMealItemResponse),
  totals: nutrientsResponse,
  createdAt: z.string(),
  updatedAt: z.string(),
});

/**
 * The goal in force on a day: its targets in canonical order, and how much is
 * left of each (amount - planned; negative is over a limit or past a target).
 * `eatenRemaining` is amount - eaten.
 */
const goalResponse = goalsResponse.extend({
  remaining: z.partialRecord(nutrientKeySchema, z.number()),
  eatenRemaining: z.partialRecord(nutrientKeySchema, z.number()),
});

/**
 * The goal in force on a day of a range, and whether each was met: a target
 * when eaten >= amount, a limit when eaten <= amount. Null where nothing is
 * known (a day never logged, a nutrient no entry knew).
 */
const daySummaryGoalResponse = goalsResponse.extend({
  remaining: z.partialRecord(nutrientKeySchema, z.number().nullable()),
  hit: z.partialRecord(nutrientKeySchema, z.boolean().nullable()),
});

export const logEntryResponse = nutrientsResponse.extend({
  id: z.string(),
  slotId: z.string(),
  slotName: z.string(),
  /** Slot slug if seeded ('breakfast'|'lunch'|'dinner'|'snack'), else slot name. */
  meal: z.string(),
  status: entryStatusSchema,
  /** True when this entry is virtually resolved from an active default meal. */
  fromDefault: z.boolean(),
  /** Set when fromDefault is true, identifying the default_meal_items row. */
  defaultItemId: z.string().nullable(),
  grams: z.number(),
  gramsEstimated: z.boolean(),
  loggedOn: dateKey,
  /** When it was eaten, near enough: when it was logged, unless corrected. */
  eatenAt: z.iso.datetime(),
  /** Optional user note on this entry. */
  note: z.string().nullable().default(null),
  /** Who wrote it: the app, Claude, Gemini, Muse, the API, the scale. */
  origin: originSchema,
  /** ISO timestamp of last modification (for EntrySheet optimistic concurrency). */
  updatedAt: z.string().optional(),
  /** Stamped true if edited after its loggedOn date. */
  editedAfterDay: z.boolean().optional(),
  savedMealId: z.string().nullable().optional(),
  defaultMealId: z.string().nullable().optional(),
  /** True when a stale cached external food triggered a background nutrition refresh. */
  staleRefresh: z.boolean().optional(),
  food: z.object({
    id: z.string(),
    name: z.string(),
    brand: z.string().nullable(),
    source: foodSource.optional(),
    estimated: z.boolean(),
    /** A dish logged once, not a food that is kept. */
    oneOff: z.boolean(),
    /** Logged by servings: grams / 100 is the number of servings. */
    gramsUnknown: z.boolean().optional(),
    barcode: z.string().nullable().optional(),
    hasPhoto: z.boolean().optional(),
    hasManualPhoto: z.boolean().optional(),
    photoVersion: z.number().int().optional(),
    originalName: z.string().nullable().optional(),
    iconOverride: z.string().nullable().optional(),
    attributes: foodAttributesSchema.nullable().optional(),
  }),
});

export const updateFoodPrefsBody = z.object({
  /** Set a custom short display name, or null/empty to revert to original source name. */
  displayName: z.string().trim().max(120).nullable().optional(),
  /** Set true to pin to staples grid, false to unpin. */
  pinned: z.boolean().optional(),
  /** Explicit icon override ('photo' | 'generic:<slug>' | 'url:<url>' | null to auto). */
  iconOverride: z.string().trim().max(500).nullable().optional(),
  /** Stamp curatedAt = now (true) or clear (false). */
  curated: z.boolean().optional(),
  /** Optional cropped photo data URL to upload atomically with prefs in one transaction. */
  photoDataUrl: z.string().min(20).max(3_000_000).optional(),
  /** Optional uncropped original upload data URL retained non-destructively for re-cropping. */
  originalPhotoDataUrl: z.string().min(20).max(5_000_000).optional(),
  /** When true, preserve the existing stored original_data_base64 (re-cropping saved photo). */
  keepExistingOriginal: z.boolean().optional(),
  /** When cropping a remote candidate, pass its allowlisted URL so server retains the true uncropped original. */
  originalSourceUrl: z.string().min(10).max(1500).optional(),
  /** True when photoDataUrl was explicitly framed/cropped in GuidedCropEditor (server skips auto-trim/reframe). */
  croppedByUser: z.boolean().optional(),
  /** Whether to apply near-uniform corner background cleanup on server normalization (default true). */
  cleanupBackground: z.boolean().optional(),
});
export type UpdateFoodPrefsBody = z.infer<typeof updateFoodPrefsBody>;

export const reorderPinnedFoodsBody = z.object({
  foodIds: z.array(z.uuid()).max(60),
});
export type ReorderPinnedFoodsBody = z.infer<typeof reorderPinnedFoodsBody>;

export const usualsResponse = z.object({
  pinned: z.array(foodResponse),
  usuals: z.array(foodResponse),
  recents: z.array(foodResponse),
});
export type UsualsResponse = z.infer<typeof usualsResponse>;

export const repeatYesterdayBody = z.object({
  date: dateKey,
  slotId: z.uuid(),
  /** When true and today has an active virtual default in this slot, skip today's default first. */
  replaceDefault: z.boolean().optional(),
});
export type RepeatYesterdayBody = z.infer<typeof repeatYesterdayBody>;

export const repeatYesterdayResponse = z.object({
  copied: z.number().int(),
  entryIds: z.array(z.string()),
  fromDate: dateKey,
  replacedDefault: z.boolean().optional(),
});
export type RepeatYesterdayResponse = z.infer<typeof repeatYesterdayResponse>;

export const curationQueueResponse = z.object({
  total: z.number().int(),
  polished: z.number().int(),
  items: z.array(foodResponse),
});
export type CurationQueueResponse = z.infer<typeof curationQueueResponse>;

export const iconCandidateSchema = z.object({
  id: z.string(),
  source: z.enum([
    'uploaded',
    'fatsecret',
    'fatsecret_sibling',
    'walmart',
    'retailer',
    'off_upc',
    'off_search',
    'generic',
  ]),
  label: z.string(),
  url: z.string(),
  iconOverride: z.string(),
  matchedName: z.string().optional(),
  warning: z.string().optional(),
  isCurrent: z.boolean().optional(),
  croppable: z.boolean().optional(),
});
export type IconCandidate = z.infer<typeof iconCandidateSchema>;

export const iconCandidatesResponse = z.object({
  currentOverride: z.string().nullable(),
  hasPhoto: z.boolean(),
  hasOriginalPhoto: z.boolean().optional(),
  candidates: z.array(iconCandidateSchema),
});
export type IconCandidatesResponse = z.infer<typeof iconCandidatesResponse>;

export const daySlotResponse = z.object({
  id: z.string(),
  slug: z.string().nullable(),
  name: z.string(),
  sortOrder: z.number(),
  defaultTime: timeOfDay.nullable(),
  archived: z.boolean(),
  /** State of this slot's default meal on this date. */
  defaultState: z.enum(['none', 'active', 'overridden', 'skipped']),
  entries: z.array(logEntryResponse),
});

export const dayResponse = z.object({
  date: dateKey,
  /** Combined day total (eaten + planned) -- same as `planned`. */
  totals: nutrientsResponse,
  /** Entries already eaten on this day. */
  eaten: nutrientsResponse,
  /** Combined day total (eaten + planned): what the day totals as planned. */
  planned: nutrientsResponse,
  /**
   * How many of the day's entries did not know each nutrient; only the
   * nutrients with gaps. A total beside a count here is a lower bound.
   */
  missing: z.partialRecord(
    z.enum(DETAIL_KEYS as unknown as [DetailKey, ...DetailKey[]]),
    z.number(),
  ),
  goal: goalResponse.nullable(),
  /** Ordered customizable meal slots for this day, with resolved entries. */
  slots: z.array(daySlotResponse),
  /** Optional free-text note attached to this day. */
  note: z.string().nullable().default(null),
});

export const duplicateGroupResponse = z.object({
  name: z.string(),
  foods: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      brand: z.string().nullable(),
      source: foodSource,
      kcal100g: z.number(),
      estimated: z.boolean(),
      entries: z.number(),
      removable: z.boolean(),
    }),
  ),
});

export const mergeFoodsBody = z.object({
  /** The food that disappears. Must be one of yours. */
  sourceId: z.uuid(),
  /** The food it folds into. */
  targetId: z.uuid(),
});

/**
 * Tidying several of your foods at once, from Foods. Every action applies
 * only to your own foods; anything else in `ids` is skipped, not refused.
 */
const bulkIds = z.array(z.uuid()).min(1).max(200);
export const bulkFoodsBody = z.discriminatedUnion('action', [
  /** Out of search and suggestions, or back in. */
  z.object({ action: z.literal('hide'), ids: bulkIds }),
  z.object({ action: z.literal('unhide'), ids: bulkIds }),
  /**
   * Gone for good if never logged; hidden if on past days, which keep
   * pointing at it.
   */
  z.object({ action: z.literal('delete'), ids: bulkIds }),
  /** Folded into one food, which their entries move to. */
  z.object({ action: z.literal('merge'), ids: bulkIds, targetId: z.uuid() }),
]);

export const bulkFoodsResponse = z.object({
  /** Foods the action was applied to. */
  done: z.number(),
  /** Foods it could not apply to: not yours, or gone. */
  skipped: z.number(),
  /** Log entries that moved to the target, when merging. */
  moved: z.number(),
  /** Of those done, how many were hidden -- for delete, the logged ones. */
  hidden: z.number(),
});

export const rangeQuery = z.object({ from: dateKey, to: dateKey });

/**
 * One row per day across a range, including days with nothing on them.
 *
 * Nutrients are null rather than zero for a day that was never logged: a blank
 * day is an absence of data, and averaging it as a zero would quietly drag
 * every number down. The goal is the one that was in force on that day --
 * goals are append-only precisely so history keeps the target it was
 * actually judged against.
 */
export const daySummaryResponse = z.object({
  date: dateKey,
  /** Eaten totals for this day; null when nothing was eaten on this day. */
  ...nutrientFields(NUTRIENTS, (d) => d.key, () => z.number().nullable()),
  /** Combined planned + eaten totals for this day; null when nothing is eaten or planned. */
  planned: nutrientsResponse.nullable(),
  /** True when at least one unconfirmed planned entry exists on this day. */
  hasPlanned: z.boolean(),
  /** True only when an explicit (non-virtual-default) planned entry exists on this day. */
  hasExplicitPlanned: z.boolean().optional(),
  /** True when at least one active default meal filled this day. */
  hasDefaults: z.boolean(),
  /** Goal judged against eaten totals (used by Trends). */
  goal: daySummaryGoalResponse.nullable(),
  /** Goal judged against combined planned + eaten totals (used by Week view). */
  plannedGoal: daySummaryGoalResponse.nullable(),
});

/* ------------------------------------------------------------- weights --- */

export const createWeightBody = z
  .object({
    measuredOn: dateKey.optional(),
    weightKg: z.number().min(20).max(400).optional(),
    weightLb: z.number().min(44).max(880).optional(),
  })
  .refine(
    (b) => b.weightKg !== undefined || b.weightLb !== undefined,
    'provide weightLb or weightKg',
  );

export const weightEntryResponse = z.object({
  id: z.string().optional(),
  measuredOn: dateKey,
  weightKg: z.number(),
  weightLb: z.number(),
  origin: originSchema,
  measuredAt: z.string(),
  stable: z.boolean(),
  impedanceOhm: z.number().nullable(),
  bodyFatPct: z.number().nullable(),
  bodyComposition: z.record(z.string(), z.number()).nullable(),
  /** True when this reading is the canonical (first-of-day authoritative) reading for its date. */
  isCanonical: z.boolean().optional(),
});

export const scaleReadingBody = z
  .object({
    weightKg: z.number().min(20).max(400).optional(),
    weightLb: z.number().min(44).max(880).optional(),
    measuredOn: dateKey.optional(),
    measuredAt: z.iso.datetime({ offset: true }).optional(),
    stable: z.boolean().default(true),
    impedanceOhm: z.number().min(50).max(2500).nullable().optional(),
    bodyFatPct: z.number().min(1).max(80).nullable().optional(),
    bodyComposition: z.record(z.string(), z.number()).nullable().optional(),
    scaleModel: z.string().max(80).optional(),
    hwVersion: z.string().max(60).optional(),
    swVersion: z.string().max(60).optional(),
    /** Which device heard it; the listener on the PC when left out. */
    source: z.enum(['pc', 'phone', 'watch', 'manual']).optional(),
  })
  .refine(
    (b) => b.weightKg !== undefined || b.weightLb !== undefined,
    'provide weightKg or weightLb',
  );

export const scaleReadingResponse = z.object({
  ok: z.boolean(),
  deduplicated: z.boolean(),
  ignored: z.boolean().optional(),
  reason: z.string().optional(),
  entry: weightEntryResponse.nullable(),
});

export const weightTrendResponse = z.object({
  days: z.number(),
  latest: weightEntryResponse.nullable(),
  targetWeightKg: z.number().nullable(),
  targetWeightLb: z.number().nullable(),
  avg7dLb: z.number().nullable(),
  avg14dLb: z.number().nullable(),
  avg30dLb: z.number().nullable(),
  avg7dKg: z.number().nullable(),
  avg14dKg: z.number().nullable(),
  avg30dKg: z.number().nullable(),
  count7d: z.number(),
  count14d: z.number(),
  count30d: z.number(),
  lbPerWeek: z.number().nullable(),
  kgPerWeek: z.number().nullable(),
  projection: z
    .object({
      status: z.enum(['reached', 'on-track', 'wrong-way', 'flat', 'insufficient']),
      currentLb: z.number(),
      currentKg: z.number(),
      lbPerWeek: z.number(),
      kgPerWeek: z.number(),
      daysToTarget: z.number().nullable(),
      reachedOn: dateKey.nullable(),
    })
    .nullable(),
  entries: z.array(weightEntryResponse),
});

export const latestScaleReadingResponse = z.object({
  scaleReading: weightEntryResponse.extend({ recordedAt: z.string() }).nullable(),
  latestAny: weightEntryResponse.extend({ recordedAt: z.string() }).nullable(),
});

export const logMealResponse = z.object({
  loggedOn: dateKey,
  slotId: z.string(),
  slotName: z.string(),
  meal: z.string(),
  entries: z.array(logEntryResponse),
  mealTotals: nutrientsResponse,
  day: dayResponse,
});

/* ----------------------------------------------------- meal photo scan --- */

export const mealPhotoScanBody = z.object({
  imageBase64: z.string().min(64).max(7_000_000),
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']),
  /** Optional user hint ("2 tbsp olive oil, grilled chicken breast") to guide recognition. */
  hint: z.string().trim().max(400).optional(),
});

export const mealPhotoCandidate = z.object({
  /** UUID for a local food, or "source:sourceId" (e.g. "fatsecret:123") for an external hit. */
  foodRef: z.string(),
  name: z.string(),
  brand: z.string().nullable(),
  source: foodSource,
  /** Per-100 g macros when known locally (null for external search hits not yet fetched). */
  kcal100g: z.number().nullable(),
  fat100g: z.number().nullable(),
  carbs100g: z.number().nullable(),
  protein100g: z.number().nullable(),
  fiber100g: z.number().nullable(),
  allulose100g: z.number().nullable(),
  sugarAlcohols100g: z.number().nullable(),
  sugarAlcoholFactor: z.number().optional(),
  gramsUnknown: z.boolean().optional(),
});

export const mealPhotoEstimate = z.object({
  kcal: z.number().min(0),
  fatG: z.number().min(0),
  carbsG: z.number().min(0),
  proteinG: z.number().min(0),
  fiberG: z.number().min(0).nullable(),
  sugarsG: z.number().min(0).nullable(),
  sodiumMg: z.number().min(0).nullable(),
});

export const mealPhotoDetectedItem = z.object({
  name: z.string(),
  searchQuery: z.string(),
  grams: z.number().min(1).max(5000),
  portionDescription: z.string().nullable(),
  confidence: z.enum(['high', 'medium', 'low']),
  estimated: mealPhotoEstimate,
  candidates: z.array(mealPhotoCandidate),
  /** Index into `candidates` when a strong local match was found, else null (defaults to AI estimate or user pick). */
  recommendedIndex: z.number().int().min(0).nullable(),
});

export const mealPhotoScanResponse = z.object({
  provider: z.enum(['gemini', 'anthropic']),
  summary: z.string().nullable(),
  items: z.array(mealPhotoDetectedItem),
  warnings: z.array(z.string()),
});

/* -------------------------------------------------------- apple health --- */

export const HEALTH_METRIC_TYPES = [
  'steps',
  'active_kcal',
  'sleep_min',
  'resting_hr',
  'workout',
] as const;
export type HealthMetricType = (typeof HEALTH_METRIC_TYPES)[number];
export const healthMetricTypeSchema = z.enum(HEALTH_METRIC_TYPES);

export const healthExportDayResponse = z.object({
  date: dateKey,
  externalId: z.string(),
  hasNutrition: z.boolean(),
  nutrition: z
    .object({
      kcal: z.number(),
      fatG: z.number(),
      carbsG: z.number(),
      netCarbsG: z.number(),
      proteinG: z.number(),
      fiberG: z.number().nullable(),
      sugarsG: z.number().nullable(),
      sodiumMg: z.number().nullable(),
      cholesterolMg: z.number().nullable(),
      potassiumMg: z.number().nullable(),
      calciumMg: z.number().nullable(),
      ironMg: z.number().nullable(),
      vitaminDMcg: z.number().nullable(),
    })
    .nullable(),
  weight: z
    .object({
      measuredOn: dateKey,
      measuredAt: z.string(),
      weightLb: z.number(),
      weightKg: z.number(),
      bodyFatPct: z.number().nullable(),
      origin: originSchema,
      externalId: z.string(),
    })
    .nullable(),
});

export const healthExportResponse = z.object({
  from: dateKey,
  to: dateKey,
  sourceName: z.literal('Body Tracker'),
  days: z.array(healthExportDayResponse),
});

export const healthImportWeightItem = z
  .object({
    weightKg: z.number().min(20).max(400).optional(),
    weightLb: z.number().min(44).max(880).optional(),
    measuredOn: dateKey.optional(),
    measuredAt: z.string().min(4).max(64).optional(),
    bodyFatPct: z.number().min(1).max(80).nullable().optional(),
    bmi: z.number().min(5).max(100).nullable().optional(),
    bodyComposition: z.record(z.string(), z.number()).nullable().optional(),
    externalId: z.string().trim().max(200).optional(),
    sourceName: z.string().trim().max(120).optional(),
  })
  .refine(
    (b) => b.weightKg !== undefined || b.weightLb !== undefined,
    'provide weightKg or weightLb',
  );

export const healthImportMetricItem = z.object({
  type: healthMetricTypeSchema,
  date: dateKey.optional(),
  measuredAt: z.string().min(4).max(64).optional(),
  value: z.number().min(0).max(500_000),
  unit: z.string().trim().max(40).optional(),
  externalId: z.string().trim().max(200).optional(),
  sourceName: z.string().trim().max(120).optional(),
  metadata: z.record(z.string(), z.unknown()).nullable().optional(),
});

export const healthImportBody = z.object({
  weights: z.array(healthImportWeightItem).max(2000).optional(),
  metrics: z.array(healthImportMetricItem).max(2000).optional(),
});

export const healthImportResponse = z.object({
  ok: z.literal(true),
  weights: z.object({
    imported: z.number(),
    skippedDuplicates: z.number(),
    skippedConflicts: z.number(),
    skippedOwnOrigin: z.number(),
  }),
  metrics: z.object({
    imported: z.number(),
    updated: z.number(),
    skippedOwnOrigin: z.number(),
  }),
});

export const healthMetricEntryResponse = z.object({
  id: z.string(),
  type: healthMetricTypeSchema,
  measuredOn: dateKey,
  measuredAt: z.string(),
  value: z.number(),
  unit: z.string(),
  sourceName: z.string().nullable(),
  origin: originSchema,
  metadata: z.record(z.string(), z.unknown()).nullable(),
});

export const historyImportBody = z.object({
  format: z.enum(['vesync_csv', 'apple_health_xml', 'auto']).default('auto'),
  content: z.string().min(10).max(12_000_000),
  dryRun: z.boolean().default(false),
});

export const historyImportResponse = z.object({
  dryRun: z.boolean(),
  format: z.enum(['vesync_csv', 'apple_health_xml']),
  totalParsed: z.number(),
  imported: z.number(),
  skippedDuplicates: z.number(),
  skippedConflicts: z.number(),
  skippedOwnOrigin: z.number(),
  earliestDate: dateKey.nullable(),
  latestDate: dateKey.nullable(),
  warnings: z.array(z.string()),
});

export const healthSyncStatusResponse = z.object({
  lastExportAt: z.string().nullable(),
  lastMetricSyncAt: z.string().nullable(),
  lastWeightImportAt: z.string().nullable(),
  lastShortcutAuthAt: z.string().nullable(),
  hasApiToken: z.boolean(),
  metricCount30d: z.number(),
});

/* ----------------------------------------------------------- biometrics --- */

export const caliperMethodSchema = z.enum(CALIPER_METHODS);

export const upsertBiometricBody = z
  .object({
    measuredOn: dateKey,
    /** Waist circumference in cm (nullable to clear or omit). */
    waistCm: z.number().min(30).max(250).nullable().optional(),
    caliperMethod: caliperMethodSchema.nullable().optional(),
    caliperSuprailiacMm: z.number().min(1).max(100).nullable().optional(),
    caliperChestMm: z.number().min(1).max(100).nullable().optional(),
    caliperAbdomenMm: z.number().min(1).max(100).nullable().optional(),
    caliperThighMm: z.number().min(1).max(100).nullable().optional(),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .refine(
    (b) =>
      b.waistCm !== undefined && b.waistCm !== null
        ? true
        : Boolean(
            b.caliperMethod &&
              (b.caliperSuprailiacMm ||
                (b.caliperChestMm && b.caliperAbdomenMm && b.caliperThighMm)),
          ),
    'Provide a waist measurement or caliper skinfolds.',
  );

export const biometricEntryResponse = z.object({
  id: z.string(),
  measuredOn: dateKey,
  measuredAt: z.string(),
  waistCm: z.number().nullable(),
  caliperMethod: caliperMethodSchema.nullable(),
  caliperSuprailiacMm: z.number().nullable(),
  caliperChestMm: z.number().nullable(),
  caliperAbdomenMm: z.number().nullable(),
  caliperThighMm: z.number().nullable(),
  caliperBodyFatPct: z.number().nullable(),
  note: z.string().nullable(),
  origin: originSchema,
});

/* ------------------------------------------------------------ quick-add --- */

export const quickAddBody = z
  .object({
    label: z.string().trim().max(120).optional(),
    kcal: z.number().min(0).max(10000),
    fatG: z.number().min(0).max(1000).default(0),
    carbsG: z.number().min(0).max(1500).default(0),
    proteinG: z.number().min(0).max(1000).default(0),
    fiberG: z.number().min(0).max(500).nullable().optional(),
    alluloseG: z.number().min(0).max(500).nullable().optional(),
    slotId: z.uuid().optional(),
    meal: z.string().trim().min(1).max(60).optional(),
    loggedOn: dateKey,
    status: entryStatusSchema.optional(),
    eatenAt: z.iso.datetime({ offset: true }).optional(),
    note: z.string().trim().max(1000).nullable().optional(),
  })
  .refine((b) => Boolean(b.slotId || b.meal), 'provide slotId or meal');

/* --------------------------------------------------------------- types --- */

export type RegisterBody = z.infer<typeof registerBody>;
export type LoginBody = z.infer<typeof loginBody>;
export type UserResponse = z.infer<typeof userResponse>;
export type ProfileBody = z.infer<typeof profileBody>;
export type GoalBody = z.infer<typeof goalBody>;
export type GoalsResponse = z.infer<typeof goalsResponse>;
export type DayGoal = z.infer<typeof goalResponse>;
export type DaySummaryGoal = z.infer<typeof daySummaryGoalResponse>;
export type CreateFoodBody = z.infer<typeof createFoodBody>;
export type UpdateFoodBody = z.infer<typeof updateFoodBody>;
export type FoodResponse = z.infer<typeof foodResponse>;
export type MyFoodResponse = z.infer<typeof myFoodResponse>;
export type MealSlotResponse = z.infer<typeof mealSlotResponse>;
export type CreateMealSlotBody = z.infer<typeof createMealSlotBody>;
export type UpdateMealSlotBody = z.infer<typeof updateMealSlotBody>;
export type ReorderMealSlotsBody = z.infer<typeof reorderMealSlotsBody>;
export type DefaultMealItemInput = z.infer<typeof defaultMealItemInput>;
export type SaveDefaultMealBody = z.infer<typeof saveDefaultMealBody>;
export type DefaultOverrideBody = z.infer<typeof defaultOverrideBody>;
export type MaterializeDefaultItemBody = z.infer<typeof materializeDefaultItemBody>;
export type DefaultMealItemResponse = z.infer<typeof defaultMealItemResponse>;
export type DefaultMealResponse = z.infer<typeof defaultMealResponse>;
export type SavedMealItemInput = z.infer<typeof savedMealItemInput>;
export type CreateSavedMealBody = z.infer<typeof createSavedMealBody>;
export type UpdateSavedMealBody = z.infer<typeof updateSavedMealBody>;
export type ApplySavedMealBody = z.infer<typeof applySavedMealBody>;
export type SavedMealResponse = z.infer<typeof savedMealResponse>;
export type ConfirmSlotBody = z.infer<typeof confirmSlotBody>;
export type CopyLogBody = z.infer<typeof copyLogBody>;
export type CreateLogBody = z.infer<typeof createLogBody>;
export type CreateLogBatchBody = z.infer<typeof createLogBatchBody>;
export type LogMealItem = z.infer<typeof logMealItem>;
export type LogMealBody = z.infer<typeof logMealBody>;
export type LogMealResponse = z.infer<typeof logMealResponse>;
export type UpdateLogBody = z.infer<typeof updateLogBody>;
export type SetDayNoteBody = z.infer<typeof setDayNoteBody>;
export type DayNoteResponse = z.infer<typeof dayNoteResponse>;
export type LogEntryResponse = z.infer<typeof logEntryResponse>;
export type DaySlotResponse = z.infer<typeof daySlotResponse>;
export type DayResponse = z.infer<typeof dayResponse>;
export type DaySummaryResponse = z.infer<typeof daySummaryResponse>;
export type DuplicateGroupResponse = z.infer<typeof duplicateGroupResponse>;
export type CreateWeightBody = z.infer<typeof createWeightBody>;
export type WeightEntryResponse = z.infer<typeof weightEntryResponse>;
export type ScaleReadingBody = z.infer<typeof scaleReadingBody>;
export type ScaleReadingResponse = z.infer<typeof scaleReadingResponse>;
export type WeightTrendResponse = z.infer<typeof weightTrendResponse>;
export type LatestScaleReadingResponse = z.infer<typeof latestScaleReadingResponse>;
export type ErrorResponse = z.infer<typeof errorResponse>;
export type OffCandidate = z.infer<typeof offCandidate>;
export type FoodSearchResponse = z.infer<typeof foodSearchResponse>;
export type BarcodeLookupResponse = z.infer<typeof barcodeLookupResponse>;
export type SuggestResponse = z.infer<typeof suggestResponse>;
export type BulkFoodsBody = z.infer<typeof bulkFoodsBody>;
export type BulkFoodsResponse = z.infer<typeof bulkFoodsResponse>;
export type SuggestedFood = SuggestResponse['foods'][number];
export type MealPhotoScanBody = z.infer<typeof mealPhotoScanBody>;
export type MealPhotoCandidate = z.infer<typeof mealPhotoCandidate>;
export type MealPhotoEstimate = z.infer<typeof mealPhotoEstimate>;
export type MealPhotoDetectedItem = z.infer<typeof mealPhotoDetectedItem>;
export type MealPhotoScanResponse = z.infer<typeof mealPhotoScanResponse>;
export type HealthExportDayResponse = z.infer<typeof healthExportDayResponse>;
export type HealthExportResponse = z.infer<typeof healthExportResponse>;
export type HealthImportWeightItem = z.infer<typeof healthImportWeightItem>;
export type HealthImportMetricItem = z.infer<typeof healthImportMetricItem>;
export type HealthImportBody = z.infer<typeof healthImportBody>;
export type HealthImportResponse = z.infer<typeof healthImportResponse>;
export type HealthMetricEntryResponse = z.infer<typeof healthMetricEntryResponse>;
export type HistoryImportBody = z.infer<typeof historyImportBody>;
export type HistoryImportResponse = z.infer<typeof historyImportResponse>;
export type HealthSyncStatusResponse = z.infer<typeof healthSyncStatusResponse>;
export type UpsertBiometricBody = z.infer<typeof upsertBiometricBody>;
export type BiometricEntryResponse = z.infer<typeof biometricEntryResponse>;
export type QuickAddBody = z.infer<typeof quickAddBody>;

/* ----------------------------------------------------------- voice log --- */

export const voiceUnitSchema = z.enum([
  'g',
  'oz',
  'lb',
  'cup',
  'tbsp',
  'tsp',
  'ml',
  'serving',
  'count',
]);

export const voiceTranscribeBody = z.object({
  /** Raw base64 or data URL of recorded audio. */
  audioBase64: z.string().min(16).max(10_000_000),
  /** Audio MIME type, e.g. audio/mp4, audio/webm, audio/m4a, audio/wav. */
  mimeType: z
    .string()
    .trim()
    .min(3)
    .max(80)
    .default('audio/mp4'),
});

export const voiceTranscribeResponse = z.object({
  transcript: z.string(),
  provider: z.string(),
  model: z.string(),
});

export const voiceParseBody = z.object({
  transcript: z.string().trim().min(1).max(2000),
  /** Default date (YYYY-MM-DD) when the user doesn't mention another date. */
  date: dateKey.optional(),
  /** Default meal slot ID when the user doesn't mention a meal slot. */
  slotId: z.uuid().optional(),
});

export const voiceExternalCandidateSchema = z.object({
  source: z.enum(['fatsecret', 'usda', 'off']),
  sourceId: z.string(),
  name: z.string(),
  brand: z.string().nullable(),
  summary: z.string().nullable().optional(),
  kcal100g: z.number().nullable().optional(),
  gramsUnknown: z.boolean().optional(),
  servings: z.array(z.object({ label: z.string(), grams: z.number() })).default([]),
});

export const voiceMatchedItemSchema = z.object({
  /** Spoken food phrase from transcript, e.g. "small banana". */
  spokenQuery: z.string(),
  quantity: z.number().positive(),
  unit: voiceUnitSchema,
  qualifier: z.string().nullable(),
  /** Computed grams ready to log. */
  grams: z.number().positive(),
  /** True when resolved to a food already in the user's library (existing foodId). */
  matched: z.boolean(),
  /** True when matched ONLY via FatSecret/USDA/OFF (not yet in DB — requires user approval). */
  isNewFoodCandidate: z.boolean(),
  /** Deterministic confidence rating (not LLM self-reported). */
  confidence: z.enum(['high', 'ambiguous', 'low']),
  /** Optional reason when confidence is not 'high'. */
  confidenceReason: z.string().nullable(),
  /** Existing DB food when matched locally. */
  food: foodResponse.nullable(),
  /** Transient external candidate when isNewFoodCandidate is true. */
  externalCandidate: voiceExternalCandidateSchema.nullable(),
  /** Optional explanation or warning (e.g. why unmatched or qualifier note). */
  note: z.string().nullable(),
});

export const voiceParseResponse = z.object({
  transcript: z.string(),
  date: dateKey,
  slotId: z.uuid(),
  slotName: z.string(),
  provider: z.string(),
  model: z.string(),
  /** True iff every item is high-confidence (matched existing food, unambiguous, deterministic qty/serving). */
  canAutoCommit: z.boolean(),
  items: z.array(voiceMatchedItemSchema),
});

export const voiceShortcutLogBody = z
  .object({
    audioBase64: z.string().min(16).max(10_000_000).optional(),
    mimeType: z.string().trim().min(3).max(80).optional(),
    transcript: z.string().trim().min(1).max(2000).optional(),
    date: dateKey.optional(),
    slot: z.string().trim().min(1).max(60).optional(),
    meal: z.string().trim().min(1).max(60).optional(),
  })
  .refine(
    (b) => Boolean(b.audioBase64 || b.transcript),
    'Provide either audioBase64 or transcript',
  );

export const voiceShortcutLogResponse = z.object({
  ok: z.boolean(),
  transcript: z.string(),
  date: dateKey,
  slotId: z.uuid(),
  slotName: z.string(),
  totalKcal: z.number(),
  entryIds: z.array(z.uuid()),
  logged: z.array(
    z.object({
      entryId: z.uuid(),
      foodId: z.uuid(),
      name: z.string(),
      grams: z.number(),
      kcal: z.number(),
      isNewFood: z.boolean(),
    }),
  ),
  unmatched: z.array(z.string()),
  skippedNewFoods: z.array(z.string()).default([]),
  summary: z.string(),
  appUrl: z.string(),
});

export const voiceUndoBody = z.object({
  entryIds: z.array(z.uuid()).min(1).max(30),
});

export type VoiceUnit = z.infer<typeof voiceUnitSchema>;
export type VoiceTranscribeBody = z.infer<typeof voiceTranscribeBody>;
export type VoiceTranscribeResponse = z.infer<typeof voiceTranscribeResponse>;
export type VoiceParseBody = z.infer<typeof voiceParseBody>;
export type VoiceExternalCandidate = z.infer<typeof voiceExternalCandidateSchema>;
export type VoiceMatchedItem = z.infer<typeof voiceMatchedItemSchema>;
export type VoiceParseResponse = z.infer<typeof voiceParseResponse>;
export type VoiceShortcutLogBody = z.infer<typeof voiceShortcutLogBody>;
export type VoiceShortcutLogResponse = z.infer<typeof voiceShortcutLogResponse>;
export type VoiceUndoBody = z.infer<typeof voiceUndoBody>;

/* ------------------------------------------------ voice pending queue --- */

export const voicePendingItemSchema = z.object({
  id: z.uuid(),
  groupId: z.uuid(),
  transcript: z.string(),
  loggedOn: dateKey,
  slotId: z.uuid(),
  slotName: z.string(),
  spokenQuery: z.string(),
  grams: z.number(),
  quantity: z.number(),
  unit: z.string(),
  qualifier: z.string().nullable(),
  externalSource: z.enum(['fatsecret', 'usda', 'off']),
  externalSourceId: z.string(),
  candidateName: z.string(),
  candidateBrand: z.string().nullable(),
  candidateKcal100g: z.number().nullable(),
  candidateSummary: z.string().nullable(),
  estimatedKcal: z.number().nullable(),
  gramsUnknown: z.boolean(),
  origin: originSchema,
  createdAt: z.string(),
});

export const voicePendingGroupSchema = z.object({
  groupId: z.uuid(),
  transcript: z.string(),
  loggedOn: dateKey,
  slotId: z.uuid(),
  slotName: z.string(),
  origin: originSchema,
  createdAt: z.string(),
  items: z.array(voicePendingItemSchema),
});

export const voicePendingQueueResponse = z.object({
  totalCount: z.number().int().nonnegative(),
  groups: z.array(voicePendingGroupSchema),
});

export const enqueueVoicePendingBody = z.object({
  transcript: z.string().trim().min(1).max(2000),
  loggedOn: dateKey,
  slotId: z.uuid(),
  items: z
    .array(
      z.object({
        spokenQuery: z.string().trim().min(1).max(200),
        grams: z.number().min(0.1).max(5000),
        quantity: z.number().positive(),
        unit: z.string().trim().min(1).max(20),
        qualifier: z.string().nullable().optional(),
        externalSource: z.enum(['fatsecret', 'usda', 'off']),
        externalSourceId: z.string().trim().min(1).max(120),
        candidateName: z.string().trim().min(1).max(200),
        candidateBrand: z.string().nullable().optional(),
        candidateKcal100g: z.number().nullable().optional(),
        candidateSummary: z.string().nullable().optional(),
        gramsUnknown: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(30),
});

export type VoicePendingItem = z.infer<typeof voicePendingItemSchema>;
export type VoicePendingGroup = z.infer<typeof voicePendingGroupSchema>;
export type VoicePendingQueueResponse = z.infer<typeof voicePendingQueueResponse>;
export type EnqueueVoicePendingBody = z.infer<typeof enqueueVoicePendingBody>;
