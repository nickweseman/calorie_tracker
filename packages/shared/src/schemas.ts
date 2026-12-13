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
import { GOAL_KINDS } from './goals.ts';
import { ACTIVITY_LEVEL_KEYS, MEALS, SEXES } from './nutrition.ts';
import { ORIGINS } from './origin.ts';

/** YYYY-MM-DD, the form every date crosses the wire in. */
export const dateKey = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');

export const mealSchema = z.enum(MEALS);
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
});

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
  /**
   * How much of this you usually log: the median of your last few entries.
   * Only on lists meant for picking (recents, search, companions), and null
   * for a food you have never logged.
   */
  usualGrams: z.number().nullable().optional(),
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
});
export type ExternalCandidate = z.infer<typeof externalCandidate>;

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
  warnings: z.array(z.string()),
});
export type LabelScanResponse = z.infer<typeof labelScanResponse>;

/**
 * Looking up a barcode has three outcomes, and the client routes on them:
 * a usable food, a product whose nutrition data is unusable (whose name still
 * prefills manual entry), or nothing at all.
 */
export const barcodeLookupResponse = z.discriminatedUnion('status', [
  z.object({ status: z.literal('ok'), food: foodResponse }),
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
export const suggestQuery = z.object({
  meal: mealSchema,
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
});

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

/* ----------------------------------------------------------------- log --- */

export const createLogBody = z.object({
  foodId: z.uuid(),
  grams: z.number().min(0.1).max(5000),
  meal: mealSchema,
  loggedOn: dateKey,
  /** The weight is a guess, not weighed. */
  gramsEstimated: z.boolean().optional(),
  /** When it was eaten; now if left out. */
  eatenAt: z.iso.datetime({ offset: true }).optional(),
});

/** Several entries at once, all or nothing -- one weighed sandwich. */
export const createLogBatchBody = z.object({
  entries: z.array(createLogBody).min(1).max(20),
});

export const updateLogBody = z.object({
  grams: z.number().min(0.1).max(5000).optional(),
  meal: mealSchema.optional(),
  /** Changing this moves the entry to another day. */
  loggedOn: dateKey.optional(),
  /** Left out, a changed amount counts as weighed. */
  gramsEstimated: z.boolean().optional(),
  eatenAt: z.iso.datetime({ offset: true }).optional(),
});

/**
 * The nutrients of an amount eaten -- an entry's snapshot, or a day's total.
 * Unknown details are null; net carbs is always known.
 */
export const nutrientsResponse = z.object({
  ...nutrientFields(MACRO_NUTRIENTS, (d) => d.key, () => z.number()),
  ...nutrientFields(DETAIL_NUTRIENTS, (d) => d.key, () => z.number().nullable()),
  netCarbsG: z.number(),
});

/**
 * The goal in force on a day: its targets in canonical order, and how much is
 * left of each (amount - eaten; negative is over a limit or past a target).
 */
const goalResponse = goalsResponse.extend({
  remaining: z.partialRecord(nutrientKeySchema, z.number()),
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
  meal: mealSchema,
  grams: z.number(),
  gramsEstimated: z.boolean(),
  loggedOn: dateKey,
  /** When it was eaten, near enough: when it was logged, unless corrected. */
  eatenAt: z.iso.datetime(),
  /** Who wrote it: the app, Claude, Gemini, Muse, the API, the scale. */
  origin: originSchema,
  food: z.object({
    id: z.string(),
    name: z.string(),
    brand: z.string().nullable(),
    estimated: z.boolean(),
    /** A dish logged once, not a food that is kept. */
    oneOff: z.boolean(),
    /** Logged by servings: grams / 100 is the number of servings. */
    gramsUnknown: z.boolean().optional(),
  }),
});

export const dayResponse = z.object({
  date: dateKey,
  totals: nutrientsResponse,
  /**
   * How many of the day's entries did not know each nutrient; only the
   * nutrients with gaps. A total beside a count here is a lower bound.
   */
  missing: z.partialRecord(
    z.enum(DETAIL_KEYS as unknown as [DetailKey, ...DetailKey[]]),
    z.number(),
  ),
  goal: goalResponse.nullable(),
  meals: z.record(mealSchema, z.array(logEntryResponse)),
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
  ...nutrientFields(NUTRIENTS, (d) => d.key, () => z.number().nullable()),
  goal: daySummaryGoalResponse.nullable(),
});

/* ------------------------------------------------------------- weights --- */

export const createWeightBody = z.object({
  measuredOn: dateKey,
  weightKg: z.number().min(20).max(400),
});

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
export type CreateLogBody = z.infer<typeof createLogBody>;
export type CreateLogBatchBody = z.infer<typeof createLogBatchBody>;
export type UpdateLogBody = z.infer<typeof updateLogBody>;
export type LogEntryResponse = z.infer<typeof logEntryResponse>;
export type DayResponse = z.infer<typeof dayResponse>;
export type DaySummaryResponse = z.infer<typeof daySummaryResponse>;
export type DuplicateGroupResponse = z.infer<typeof duplicateGroupResponse>;
export type CreateWeightBody = z.infer<typeof createWeightBody>;
export type ErrorResponse = z.infer<typeof errorResponse>;
export type OffCandidate = z.infer<typeof offCandidate>;
export type FoodSearchResponse = z.infer<typeof foodSearchResponse>;
export type BarcodeLookupResponse = z.infer<typeof barcodeLookupResponse>;
export type SuggestResponse = z.infer<typeof suggestResponse>;
export type BulkFoodsBody = z.infer<typeof bulkFoodsBody>;
export type BulkFoodsResponse = z.infer<typeof bulkFoodsResponse>;
export type SuggestedFood = SuggestResponse['foods'][number];
