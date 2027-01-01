import {
  ALLERGEN_KEYS,
  ALLERGEN_LABELS,
  DIETARY_PREFERENCE_KEYS,
  DIETARY_PREFERENCE_LABELS,
  addDays,
  allergenState,
  computeWeeklyBudget,
  daysBetween,
  defaultGoalKind,
  weekDates,
  weekStart,
  DETAIL_NUTRIENTS,
  type FoodAttributes,
  formatAmount,
  formatNutrient,
  GOAL_KINDS,
  goalRemaining,
  kgToLb,
  NUTRIENT_KEYS,
  nutrientDef,
  NUTRIENTS,
  orderTargets,
  netCarbsPer100g,
  nutrientFields,
  originFromClientName,
  nutrientsPer100gBody,
  per100gNutrients,
  round,
  servingInput,
  STORED_NUTRIENTS,
  stripEstimateMarker,
  toDateKey,
  type DetailKey,
  type FoodResponse,
  type GoalTargets,
  type NutrientKey,
  type Per100gInput,
} from '@eats/shared';
import { and, eq } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../app.ts';
import type { Database } from '../db/client.ts';
import { foods, goals, logEntries, mealSlots, users } from '../db/schema.ts';
import {
  foodSources,
  insertCustomFood,
  recordBarcodeScan,
  recordFoodView,
  searchLocal,
  setPortions,
  withServings,
} from '../lib/foods.ts';
import {
  goalOf,
  goalOn,
  deleteEntry,
  normalizeNote,
  setDayNote,
  snapshotFor,
} from '../lib/log.ts';
import {
  exactSnapshotForExplicit,
  logMeal,
  MealLogError,
} from '../lib/meals.ts';
import {
  applySavedMeal,
  daySummariesWithDefaults,
  listMealSlots,
  listSavedMeals,
  resolveDay,
  resolveSlot,
} from '../lib/planning.ts';
import {
  getLatestScaleReading,
  getWeightTrend,
  upsertWeight,
} from '../lib/weights.ts';
import { AttemptLimiter } from '../lib/attempts.ts';
import { clientIp } from '../lib/client-ip.ts';
import { ExternalUnavailableError } from '../lib/external.ts';
import {
  lookupBarcode,
  resolveRef,
  searchExternal,
  SOURCE_REF,
  type SourceClients,
} from '../lib/sources.ts';
import { findDuplicates, mergeFoods, type MergeFailure } from '../lib/dedupe.ts';
import { searchFoodLog } from '../lib/foodLogSearch.ts';
import { runIdempotentKey } from '../lib/idempotency.ts';
import {
  hasScope,
  RESOURCE_SCOPES,
  resolveAccessToken,
  scopeForTool,
} from '../lib/oauth.ts';
import { resolveToken, type TokenOwner } from '../lib/tokens.ts';

/**
 * A Model Context Protocol server, so an AI assistant can log food for you.
 *
 * Streamable HTTP transport: one endpoint, JSON-RPC over POST. Responses are
 * plain JSON rather than SSE -- the spec allows either, and nothing here
 * streams or pushes, so a session layer would be machinery with no purpose.
 *
 * Covers food search/creation/barcodes, single-item and conversational
 * multi-item meal logging, custom meal slots, saved meals, daily goals, and
 * body weight tracking & trends. Older food-log days can be read and edited
 * when enabled in Settings.
 */

const PROTOCOL_VERSION = '2025-06-18';
const SUPPORTED_VERSIONS = new Set([
  '2025-11-25',
  PROTOCOL_VERSION,
  '2025-03-26',
  '2024-11-05',
]);

const JSONRPC_PARSE_ERROR = -32700;
const JSONRPC_INVALID_REQUEST = -32600;
const JSONRPC_METHOD_NOT_FOUND = -32601;
const JSONRPC_INVALID_PARAMS = -32602;
const JSONRPC_INTERNAL_ERROR = -32603;

type Id = string | number | null;

const rpcResult = (id: Id, result: unknown) => ({ jsonrpc: '2.0', id, result });
const rpcError = (id: Id, code: number, message: string, data?: unknown) => ({
  jsonrpc: '2.0',
  id,
  error: data === undefined ? { code, message } : { code, message, data },
});

/** A tool outcome. isError reports a failure the model should read and retry. */
interface ToolResult {
  content: { type: 'text'; text: string }[];
  isError: boolean;
}

const text = (body: string, isError = false): ToolResult => ({
  content: [{ type: 'text', text: body }],
  isError,
});

/* ------------------------------------------------------------------ tools --- */

/**
 * The window an agent may touch: today and yesterday by default, or any
 * earlier day when the owner has switched on `agentHistory` in Settings.
 */
export const isEditableDay = (
  date: string,
  history = false,
  today = toDateKey(),
  allowFuture = false,
): boolean =>
  date === today ||
  date === addDays(today, -1) ||
  (history && date < today) ||
  (allowFuture && date > today);

/**
 * The days an agent may read: today, yesterday, future planned days, and with
 * the owner's agentHistory switch on, any earlier day.
 */
export const isReadableDay = (
  date: string,
  history: boolean,
  today = toDateKey(),
): boolean => date >= today || isEditableDay(date, history, today);

/** The longest run of days get_days returns at once. */
export const MAX_RANGE_DAYS = 31;

const dayArg = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
  .optional();

export const searchArgs = z.object({
  query: z.string().min(1).max(100),
});

/** A food's id: a uuid held here, or a database hit's "usda:123" reference. */
const foodIdArg = z.union([z.uuid(), z.string().regex(SOURCE_REF)]);

export const getFoodArgs = z.object({ id: foodIdArg });

export const barcodeArgs = z.object({
  barcode: z
    .string()
    .transform((s) => s.replace(/[\s-]/g, ''))
    .pipe(z.string().regex(/^\d{6,14}$/, 'Barcode digits only, 6 to 14 of them')),
});

export const createFoodArgs = z.object({
  name: z.string().trim().min(1).max(200),
  brand: z.string().max(120).optional(),
  barcode: z
    .string()
    .transform((s) => s.replace(/[\s-]/g, ''))
    .pipe(z.string().regex(/^\d{6,14}$/, 'Barcode digits only, 6 to 14 of them'))
    .optional(),
  createNew: z.boolean().optional(),
  estimated: z.boolean().optional(),
  ...nutrientsPer100gBody.shape,
  portions: z.array(servingInput).max(10).optional(),
});

const mealItemDbArg = z.object({
  foodId: foodIdArg,
  grams: z.number().positive().max(5000),
  gramsEstimated: z.boolean().optional(),
  note: z.string().trim().max(1000).nullable().optional(),
});

const mealItemExplicitArg = z.object({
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

export const logMealArgs = z.object({
  meal: z.string().trim().min(1).max(60),
  date: dayArg,
  status: z.enum(['planned', 'eaten']).optional(),
  eatenAt: z.iso.datetime({ offset: true }).optional(),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
  items: z.array(z.union([mealItemDbArg, mealItemExplicitArg])).min(1).max(30),
});

export const logSavedMealArgs = z
  .object({
    savedMealId: z.uuid().optional(),
    name: z.string().trim().min(1).max(120).optional(),
    meal: z.string().trim().min(1).max(60).optional(),
    date: dayArg,
    status: z.enum(['planned', 'eaten']).optional(),
  })
  .refine((a) => Boolean(a.savedMealId || a.name), 'Provide savedMealId or name');

export const logWeightArgs = z
  .object({
    weightLb: z.number().min(44).max(880).optional(),
    weightKg: z.number().min(20).max(400).optional(),
    date: dayArg,
  })
  .refine(
    (a) => a.weightLb !== undefined || a.weightKg !== undefined,
    'Provide weightLb (preferred) or weightKg',
  );

export const weightTrendArgs = z.object({
  days: z.number().int().min(7).max(365).optional(),
});

export const logArgs = z.object({
  grams: z.number().positive().max(5000),
  /** Meal slot name, slug (breakfast/lunch/dinner/snack), or slot UUID. */
  meal: z.string().trim().min(1).max(60),
  /** Today if omitted; yesterday is the furthest back allowed. */
  date: dayArg,
  /** 'planned' or 'eaten' (defaults to 'eaten'). */
  status: z.enum(['planned', 'eaten']).optional(),
  foodId: foodIdArg.optional(),
  /** For food not in the database: supply a name and per-100g macros. */
  name: z.string().min(1).max(200).optional(),
  brand: z.string().max(120).optional(),
  /** Log a second food under a name that already exists. */
  createNew: z.boolean().optional(),
  /** The per-100g values are a guess, not read off a label. */
  estimated: z.boolean().optional(),
  /** The weight is a guess, not weighed. */
  gramsEstimated: z.boolean().optional(),
  /** When it was eaten, ISO 8601 with offset; now if left out. */
  eatenAt: z.iso.datetime({ offset: true }).optional(),
  /** Optional note on this entry. */
  note: z.string().trim().max(1000).nullable().optional(),
  /**
   * Per-100g values for a new food: kcal100g, fat100g, carbs100g and
   * protein100g needed, the other nutrients and sugarAlcoholFactor optional.
   */
  ...nutrientsPer100gBody.partial().shape,
  /** Portion sizes for a new food: "1 slice" = 35 g, and so on. */
  portions: z.array(servingInput).max(10).optional(),
});

export const dishArgs = z.object({
  name: z.string().trim().min(1).max(200),
  meal: z.string().trim().min(1).max(60),
  date: dayArg,
  status: z.enum(['planned', 'eaten']).optional(),
  /** The whole amount eaten, and the macros of all of it. */
  grams: z.number().positive().max(5000),
  kcal: z.number().min(0).max(20000),
  fatG: z.number().min(0).max(2000),
  carbsG: z.number().min(0).max(2000),
  proteinG: z.number().min(0).max(2000),
  /** Any other nutrients of the whole amount that are known; left out is unknown. */
  ...nutrientFields(
    DETAIL_NUTRIENTS,
    (d) => d.key,
    // At most what 5 kg of the richest food could hold.
    (d) => z.number().min(0).max(d.max100g * 50).optional(),
  ),
  sugarAlcoholFactor: z.number().min(0).max(1).optional(),
  /** Guesses unless said otherwise: that is what a dish nearly always is. */
  estimated: z.boolean().default(true),
  gramsEstimated: z.boolean().default(true),
  /** When it was eaten, ISO 8601 with offset; now if left out. */
  eatenAt: z.iso.datetime({ offset: true }).optional(),
  /** Optional note on this dish entry. */
  note: z.string().trim().max(1000).nullable().optional(),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
});

/** Why a dish can't be what was described, or null. */
export function refuseDish(a: z.infer<typeof dishArgs>): string | null {
  if (a.fatG + a.carbsG + a.proteinG > a.grams * 1.05 || a.kcal > a.grams * 9.05)
    return (
      `${a.grams} g of food cannot hold that much. grams is the weight of the ` +
      'whole dish, and kcal, fatG, carbsG and proteinG are for all of it, not ' +
      'per 100 g. Nothing was logged.'
    );
  return null;
}

export const portionArgs = z.object({
  foodId: z.uuid(),
  portions: z.array(servingInput).min(1).max(10),
});

export const dayArgs = z.object({ date: dayArg });

export const daysArgs = z.object({
  from: dayArg.unwrap(),
  to: dayArg,
});

export const foodLogArgs = z.object({
  query: z.string().trim().min(1).max(300),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  after: dayArg,
  before: dayArg,
});

export const moveArgs = z.object({
  entryId: z.uuid(),
  meal: z.string().trim().min(1).max(60).optional(),
  date: dayArg,
  status: z.enum(['planned', 'eaten']).optional(),
  grams: z.number().positive().max(5000).optional(),
  gramsEstimated: z.boolean().optional(),
  /** When it was eaten, ISO 8601 with offset; now if left out. */
  eatenAt: z.iso.datetime({ offset: true }).optional(),
  /** Optional note on this entry; pass empty string or null to clear. */
  note: z.string().trim().max(1000).nullable().optional(),
});

export const setDayNoteArgs = z.object({
  date: dayArg,
  note: z.string().max(2000).nullable(),
});

export const deleteArgs = z.object({ entryId: z.uuid() });

export const getGoalsArgs = z.object({ date: dayArg });

const nutrientKeyArg = z.enum(NUTRIENT_KEYS as unknown as [NutrientKey, ...NutrientKey[]]);

export const setGoalsArgs = z.object({
  goals: z
    .array(
      z.object({
        nutrient: nutrientKeyArg,
        amount: z.number().positive().max(100000).optional(),
        min: z.number().positive().max(100000).optional(),
        kind: z.enum(GOAL_KINDS).optional(),
        remove: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(NUTRIENT_KEYS.length),
});

/**
 * The goal set_goals leaves in force: the current one with these changes
 * applied. A string is a refusal to hand back to the agent.
 */
export function applyGoalChanges(
  current: GoalTargets,
  changes: z.infer<typeof setGoalsArgs>['goals'],
): GoalTargets | string {
  const next: GoalTargets = { ...current };
  for (const c of changes) {
    if (c.remove) {
      delete next[c.nutrient];
      continue;
    }
    const had = next[c.nutrient];
    const kind =
      c.kind ??
      (c.min !== undefined ? 'range' : had?.kind ?? defaultGoalKind(c.nutrient));
    if (c.amount === undefined) {
      if (!had || !c.kind)
        return `Give an amount for ${c.nutrient}, or remove: true to drop its goal.`;
      if (kind === 'range') {
        const min = c.min ?? had.min;
        if (min === undefined || !(min < had.amount))
          return `A range goal for ${c.nutrient} needs min less than amount.`;
        next[c.nutrient] = { min, amount: had.amount, kind: 'range' };
      } else {
        next[c.nutrient] = { amount: had.amount, kind };
      }
      continue;
    }
    if (kind === 'range') {
      const min = c.min ?? had?.min;
      if (min === undefined || !(min < c.amount))
        return `A range goal for ${c.nutrient} needs min less than amount (max).`;
      next[c.nutrient] = { min, amount: c.amount, kind: 'range' };
    } else {
      next[c.nutrient] = { amount: c.amount, kind };
    }
  }
  const kcal = next.kcal;
  if (
    kcal !== undefined &&
    (kcal.amount < 500 ||
      kcal.amount > 10000 ||
      (kcal.min !== undefined && kcal.min < 500))
  )
    return 'A calorie goal must be between 500 and 10,000 kcal.';
  if (Object.keys(next).length === 0)
    return 'That would leave no goals at all; keep at least one.';
  return orderTargets(next);
}

/**
 * "Calories ≤ 2,415 kcal (1,215 left), Fat 45–85 g (in range, 25 g left),
 * Protein ≥ 180 g (40 g to go)": every goal in canonical order.
 */
export function describeGoals(
  targets: GoalTargets,
  eaten?: Partial<Record<NutrientKey, number | null>>,
): string {
  const left = eaten ? goalRemaining(targets, eaten) : {};
  return NUTRIENTS.flatMap((n) => {
    const t = targets[n.key];
    if (!t) return [];
    const head =
      t.kind === 'range' && t.min !== undefined
        ? `${n.label} ${round(t.min, n.key === 'kcal' ? 0 : 1)}–${formatNutrient(n.key, t.amount)}`
        : `${n.label} ${t.kind === 'limit' ? '≤' : '≥'} ${formatNutrient(n.key, t.amount)}`;
    const r = left[n.key];
    if (r === undefined) return [head];
    const abs = formatNutrient(n.key, Math.abs(r));
    let tail: string;
    if (t.kind === 'range' && t.min !== undefined) {
      const val = eaten?.[n.key] ?? 0;
      if (val < t.min) tail = `${formatNutrient(n.key, t.min - val)} to min`;
      else if (val > t.amount) tail = `${abs} over max`;
      else tail = `in range, ${abs} left`;
    } else if (t.kind === 'limit') {
      tail = r >= 0 ? `${abs} left` : `${abs} over`;
    } else {
      tail = r > 0 ? `${abs} to go` : 'reached';
    }
    return [`${head} (${tail})`];
  }).join(', ');
}

export const mergeArgs = z.object({
  /** The food that disappears. Must be one you added. */
  sourceId: z.uuid(),
  /** The food it folds into. */
  targetId: z.uuid(),
});

/** The optional per-100g nutrients log_food takes for a new food. */
const DETAIL_PER100G_PROPS = Object.fromEntries(
  DETAIL_NUTRIENTS.map((d) => [
    d.per100g,
    {
      type: 'number',
      description: `${d.label}, ${d.unit} per 100g. Optional: leave it out when unknown, never guess 0.`,
    },
  ]),
);

/** The optional nutrients of a whole dish that log_dish takes. */
const DETAIL_DISH_PROPS = Object.fromEntries(
  DETAIL_NUTRIENTS.map((d) => [
    d.key,
    {
      type: 'number',
      description: `${d.label} in all of it, in ${d.unit}. Optional: leave it out when unknown.`,
    },
  ]),
);

const SUGAR_ALCOHOL_FACTOR_PROP = {
  type: 'number',
  description:
    'How much of the sugar alcohols net carbs subtracts: 0 none (the default), ' +
    '1 all (erythritol), between for a mix. Optional.',
} as const;

/** The shape of a portion list, written once for both tools that take one. */
const PORTIONS_SCHEMA = {
  type: 'array',
  maxItems: 10,
  items: {
    type: 'object',
    properties: {
      label: {
        type: 'string',
        description: 'What the portion is, e.g. "1 slice", "1 dl", "1 bar"',
      },
      grams: { type: 'number', description: 'What one of it weighs, in grams' },
    },
    required: ['label', 'grams'],
  },
} as const;

export const TOOLS = [
  {
    name: 'search_foods',
    title: 'Search foods',
    description:
      'Find a food already known to the app, by name or brand. Always try ' +
      'this first: logging by name creates a new food, and a second copy of ' +
      'something already there is worse than a search that finds nothing. ' +
      "Searches the user's own foods first, then FatSecret (restaurant chains and " +
      'brands), then USDA FoodData Central (generic and branded US foods), ' +
      'then Open Food Facts, in that order. Foods already held come ' +
      'with a uuid id and per-100g ' +
      'nutrients: calories, fat, carbs (and net carbs), protein, then any others known. ' +
      'Hits from the databases come with an id like "usda:2102157" or ' +
      '"fatsecret:3145844", which log_food and get_food accept just the same. ' +
      'Use this before log_food so you can log an existing food by id rather ' +
      'than inventing macros: never estimate macros when a database match exists.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Name or brand, e.g. "cottage cheese", "chick-fil-a sandwich"',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'get_food',
    title: 'Get a food',
    description:
      'Every known nutrient of one food, per 100g (calories, fat, carbs, ' +
      'protein first), and its portions. Takes a uuid or a database id from ' +
      'search_foods such as "fatsecret:3145844"; opening a database hit saves ' +
      'it as a food, so it is quick next time.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'id from search_foods' },
      },
      required: ['id'],
    },
  },
  {
    name: 'create_food',
    title: 'Create a reusable custom food',
    description:
      'Add a new custom food to the database without logging it yet (stored per 100g). ' +
      'Always call search_foods first: refuses an exact duplicate name and returns the ' +
      'matching ids unless createNew is true. Include any known label nutrients beyond ' +
      'calories, fat, carbs, and protein, and leave unknown ones out (never guess 0).',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Plain food name with no weight in it' },
        brand: { type: 'string', description: 'Brand name, optional' },
        barcode: {
          type: 'string',
          description: 'Optional UPC/EAN digits (6 to 14 digits) to bind to this food',
        },
        createNew: {
          type: 'boolean',
          description:
            'Only after a duplicate refusal: create a second food under an existing name.',
        },
        kcal100g: { type: 'number', description: 'Calories per 100g' },
        fat100g: { type: 'number', description: 'Fat grams per 100g' },
        carbs100g: {
          type: 'number',
          description: 'Total carbohydrate grams per 100g',
        },
        protein100g: { type: 'number', description: 'Protein grams per 100g' },
        ...DETAIL_PER100G_PROPS,
        sugarAlcoholFactor: SUGAR_ALCOHOL_FACTOR_PROP,
        estimated: {
          type: 'boolean',
          description:
            'True if per-100g values are estimated rather than read from a label or database.',
        },
        portions: {
          ...PORTIONS_SCHEMA,
          description: 'Optional natural portion shortcuts, e.g. "1 slice" 35 g.',
        },
      },
      required: ['name', 'kcal100g', 'fat100g', 'carbs100g', 'protein100g'],
    },
  },
  {
    name: 'lookup_barcode',
    title: 'Look up a barcode',
    description:
      'Find a packaged food by its barcode (UPC-A, UPC-E, EAN-13 or EAN-8 ' +
      "digits), e.g. read from a photo. Looks in the user's own foods, then " +
      'USDA branded foods, then Open Food Facts. Returns the food with its id ' +
      'and per-100g nutrients, ready for log_food.',
    inputSchema: {
      type: 'object',
      properties: {
        barcode: { type: 'string', description: 'The digits under the bars' },
      },
      required: ['barcode'],
    },
  },
  {
    name: 'log_food',
    title: 'Log food',
    description:
      "Add food to today's log. Either pass foodId from search_foods, or " +
      'describe a food not in the database by giving name plus all four per-100g ' +
      'values (kcal100g, fat100g, carbs100g, protein100g) — a new food is then ' +
      'created and logged; add any other per-100g nutrients the label gives ' +
      '(sodium, fiber, sugars...) and leave the rest out. Amount is always in grams; when you judged it ' +
      'yourself, from a photo or from words like "a big handful", ' +
      'set gramsEstimated: true. That is about the weight, and estimated is about the per-100g values: set either, both ' +
      'or neither. Only give macros you are ' +
      'confident about; ask the user rather than guessing at a packet you cannot see. ' +
      'A dish -- home cooking, a meal out, a photo of a plate -- goes to ' +
      'log_dish instead, which saves no food. For a product or ingredient ' +
      'with no label to read, a reasoned estimate is fine: set estimated: ' +
      'true, and keep the name plain (no "(estimated)" in it; the app marks ' +
      'estimates itself). ' +
      'Always log the real weight with true per-100g values: never a whole ' +
      'portion as 100 g, and never a weight in the name. ' +
      'A new food is something to log again, so name the food, never the ' +
      'occasion: no counts, refills, add-ons or mixes in the name. Three ' +
      'pieces of Tutti Frutti is "Tutti Frutti" at their weight; a refill of ' +
      'chocolate is the chocolate again; a mix of sweets is one entry per ' +
      'kind; "extra for a larger size" is just more grams of the same food.',
    inputSchema: {
      type: 'object',
      properties: {
        grams: {
          type: 'number',
          description:
            'The real weight eaten, in grams, estimated if need be. Never 100 ' +
            'as a stand-in for "one whole portion".',
        },
        meal: {
          type: 'string',
          description:
            'Which meal slot this belongs to: a default slug (breakfast, lunch, dinner, ' +
            'snack), a custom slot name (call list_meal_slots to see them), or a slot UUID.',
        },
        date: {
          type: 'string',
          description:
            'YYYY-MM-DD, today or yesterday (earlier if enabled in Settings, or future dates when status is "planned"). Defaults to today.',
        },
        status: {
          type: 'string',
          enum: ['planned', 'eaten'],
          description: 'Whether this entry is already eaten (default) or planned.',
        },
        foodId: {
          type: 'string',
          description:
            'id from search_foods: a uuid, or a database id such as ' +
            '"usda:2102157". For a food whose weight is unknown (search says ' +
            'so), grams is servings x 100. Omit when describing a new food.',
        },
        name: { type: 'string', description: 'Name, when creating a new food' },
        brand: { type: 'string', description: 'Brand, optional' },
        createNew: {
          type: 'boolean',
          description:
            'Only after a refusal: log a second food under a name that ' +
            'already exists, because it genuinely is a different food.',
        },
        kcal100g: { type: 'number', description: 'Calories per 100g' },
        fat100g: { type: 'number', description: 'Fat grams per 100g' },
        carbs100g: {
          type: 'number',
          description: 'Total carbohydrate grams per 100g',
        },
        protein100g: { type: 'number', description: 'Protein grams per 100g' },
        ...DETAIL_PER100G_PROPS,
        sugarAlcoholFactor: SUGAR_ALCOHOL_FACTOR_PROP,
        estimated: {
          type: 'boolean',
          description:
            'When creating a food: true if the per-100g values are your ' +
            'estimate rather than read from a label or a database.',
        },
        eatenAt: {
          type: 'string',
          description:
            "When it was eaten, ISO 8601 with the user's UTC offset, e.g. " +
            '"2026-12-12T15:30:00+01:00". Leave out to mean now. Give it when ' +
            'the user says when they ate, or it was clearly earlier.',
        },
        gramsEstimated: {
          type: 'boolean',
          description:
            'True if the weight is a guess -- judged from a photo, or from a ' +
            'description like "a bowl of" or "a handful". False or left out when the user ' +
            'gave grams, or a counted portion of known weight.',
        },
        portions: {
          ...PORTIONS_SCHEMA,
          description:
            'When creating a food: its natural portions, so the app can offer ' +
            'them as shortcuts -- "1 slice" 35 g, "1 bar" 40 g. The first is ' +
            'the amount the app suggests by default. Optional; skip it for ' +
            'food that is only ever weighed.',
        },
      },
      required: ['grams', 'meal'],
    },
  },
  {
    name: 'log_dish',
    title: 'Log a one-off dish',
    description:
      'Log a dish once without saving it as a food: a restaurant meal, home ' +
      'cooking, anything from a photo or a description that is not a product. ' +
      'It shows on the day with its name and macros, and never appears in ' +
      'search, suggestions or the list of foods. Give the weight and macros of ' +
      'the WHOLE amount eaten, not per 100g. No search is needed first. One ' +
      'call for the whole dish; do not split it into ingredients unless the ' +
      'user asks. Use log_food instead for a packaged product, a plain ' +
      'ingredient, or a food the user has saved and names.',
    inputSchema: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description:
            'What the dish is, short and plain, e.g. "Cheeseburger with fries". ' +
            'No weight, and no "(estimated)".',
        },
        meal: {
          type: 'string',
          description:
            'Which meal slot this belongs to: a default slug (breakfast, lunch, dinner, ' +
            'snack), a custom slot name (call list_meal_slots to see them), or a slot UUID.',
        },
        status: {
          type: 'string',
          enum: ['planned', 'eaten'],
          description: 'Whether this dish is already eaten (default) or planned.',
        },
        grams: {
          type: 'number',
          description: 'Weight of everything eaten, in grams; your best estimate.',
        },
        kcal: { type: 'number', description: 'Calories in all of it' },
        fatG: { type: 'number', description: 'Grams of fat in all of it' },
        carbsG: {
          type: 'number',
          description: 'Grams of total carbohydrate in all of it',
        },
        proteinG: { type: 'number', description: 'Grams of protein in all of it' },
        ...DETAIL_DISH_PROPS,
        sugarAlcoholFactor: SUGAR_ALCOHOL_FACTOR_PROP,
        date: {
          type: 'string',
          description:
            'YYYY-MM-DD, today or yesterday (earlier if enabled in Settings, or future dates when status is "planned"). Defaults to today.',
        },
        estimated: {
          type: 'boolean',
          description:
            'Whether the macros are a guess. Defaults to true; false when they ' +
            'were stated, as on a menu.',
        },
        eatenAt: {
          type: 'string',
          description:
            "When it was eaten, ISO 8601 with the user's UTC offset, e.g. " +
            '"2026-12-12T15:30:00+01:00". Leave out to mean now. Give it when ' +
            'the user says when they ate, or it was clearly earlier.',
        },
        gramsEstimated: {
          type: 'boolean',
          description:
            'Whether the weight is a guess. Defaults to true; false when the ' +
            'user weighed it.',
        },
      },
      required: ['name', 'meal', 'grams', 'kcal', 'fatG', 'carbsG', 'proteinG'],
    },
  },
  {
    name: 'log_meal',
    title: 'Log a whole multi-item meal in one call',
    description:
      'Log a complete meal (one or many items) atomically in a single call — built for the ' +
      'conversational "push it" workflow after discussing a plate or meal with the user. ' +
      'Each item is either a database food (foodId + grams, including "fatsecret:..." or ' +
      '"usda:..." refs) OR explicit agreed macros (name, grams, kcal, fatG, carbsG, proteinG, ' +
      'plus optional detail nutrients) which are saved verbatim with zero recalculation or ' +
      'substitution. Never call this before the user confirms the meal. Returns every saved ' +
      'item, the meal total, and the day\'s new totals in canonical order (calories, fat, ' +
      'carbs/net carbs, protein).',
    inputSchema: {
      type: 'object',
      properties: {
        meal: {
          type: 'string',
          description:
            'Meal slot name, slug (breakfast/lunch/dinner/snack), or slot UUID.',
        },
        date: {
          type: 'string',
          description:
            'YYYY-MM-DD, today or yesterday (earlier if enabled in Settings, or future dates when status is "planned"). Defaults to today.',
        },
        status: {
          type: 'string',
          enum: ['planned', 'eaten'],
          description: 'Whether this meal is already eaten (default) or planned.',
        },
        eatenAt: {
          type: 'string',
          description:
            'When it was eaten, ISO 8601 with UTC offset. Leave out to mean now.',
        },
        items: {
          type: 'array',
          minItems: 1,
          maxItems: 30,
          description:
            'Items in the meal. Each item has EITHER { foodId, grams, gramsEstimated? } ' +
            'OR { name, grams, kcal, fatG, carbsG, proteinG, fiberG?, ..., estimated?, gramsEstimated? }.',
          items: {
            type: 'object',
            properties: {
              foodId: {
                type: 'string',
                description:
                  'Database food uuid or source ref ("fatsecret:123", "usda:456"). Omit for explicit macros.',
              },
              name: {
                type: 'string',
                description: 'Item name when logging explicit agreed macros (omit when using foodId).',
              },
              grams: {
                type: 'number',
                description: 'Weight eaten in grams (for gramsUnknown foods, servings x 100).',
              },
              kcal: { type: 'number', description: 'Exact agreed calories for this item' },
              fatG: { type: 'number', description: 'Exact agreed fat grams for this item' },
              carbsG: {
                type: 'number',
                description: 'Exact agreed total carbohydrate grams for this item',
              },
              proteinG: {
                type: 'number',
                description: 'Exact agreed protein grams for this item',
              },
              ...DETAIL_DISH_PROPS,
              sugarAlcoholFactor: SUGAR_ALCOHOL_FACTOR_PROP,
              estimated: {
                type: 'boolean',
                description: 'True if explicit macros are an AI estimate rather than label/database values.',
              },
              gramsEstimated: {
                type: 'boolean',
                description: 'True if the gram weight was estimated rather than weighed.',
              },
            },
            required: ['grams'],
          },
        },
      },
      required: ['meal', 'items'],
    },
  },
  {
    name: 'list_meal_slots',
    title: 'List custom meal slots',
    description:
      "List the user's active meal slots (such as Breakfast, Lunch, Dinner, Snacks, or " +
      'custom slots like "4 PM Meal") with their ids, slugs, and default times. Call this ' +
      'when unsure which meal slot name to pass to log_food, log_meal, or log_saved_meal.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'list_saved_meals',
    title: 'List saved favorite meals',
    description:
      "List the user's saved multi-component favorite meals (their ids, names, preferred " +
      'meal slot, ingredients with gram weights, and total macros in canonical order: ' +
      'calories, fat, carbs/net carbs, protein) so any of them can be logged with log_saved_meal.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'log_saved_meal',
    title: 'Log a saved favorite meal',
    description:
      "Log one of the user's saved favorite multi-item meals in one call, by savedMealId " +
      'or exact/partial name (from list_saved_meals). Uses the meal\'s default slot unless ' +
      'meal is specified. Returns the logged items and the day\'s new totals in canonical ' +
      'order (calories, fat, carbs/net carbs, protein).',
    inputSchema: {
      type: 'object',
      properties: {
        savedMealId: {
          type: 'string',
          description: 'UUID of the saved meal from list_saved_meals (or pass name).',
        },
        name: {
          type: 'string',
          description: 'Name of the saved meal (used when savedMealId is omitted).',
        },
        meal: {
          type: 'string',
          description:
            'Optional meal slot name, slug, or UUID; defaults to the saved meal\'s preferred slot.',
        },
        date: {
          type: 'string',
          description:
            'YYYY-MM-DD, today or yesterday (earlier if enabled in Settings, or future dates when status is "planned"). Defaults to today.',
        },
        status: {
          type: 'string',
          enum: ['planned', 'eaten'],
          description: 'Whether to log as eaten (default) or planned.',
        },
      },
    },
  },
  {
    name: 'get_day',
    title: 'Read a day of the log',
    description:
      "Read back a day: totals (calories, fat, carbs and net carbs, protein, then " +
      'the other nutrients known), the day\'s goal if one is set, and every entry ' +
      'grouped by meal, each with the id that move_entry and delete_entry take. ' +
      'Defaults to today. Marks estimated weights and estimated values. Days ' +
      'before yesterday can be read and edited when the user asks about them, ' +
      'if they have allowed it in Settings.',
    inputSchema: {
      type: 'object',
      properties: {
        date: {
          type: 'string',
          description: 'YYYY-MM-DD. Today if omitted.',
        },
      },
    },
  },
  {
    name: 'get_days',
    title: 'Read totals for several days',
    description:
      'Totals and goal for each day in a range, for questions about a week or ' +
      `a month. At most ${MAX_RANGE_DAYS} days at a time; use get_day for what was ` +
      'eaten on one of them. Only when the user asks about earlier days, and ' +
      'only if they have allowed it in Settings.',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'First day, YYYY-MM-DD' },
        to: { type: 'string', description: 'Last day, YYYY-MM-DD. Today if omitted.' },
      },
      required: ['from'],
    },
  },
  {
    name: 'search_food_log',
    title: 'Search what was eaten',
    description:
      'Find when something was eaten: searches logged entries by food, brand, meal ' +
      'or note, and the day notes. Any word may match; best matches first, then ' +
      'newest. To find a food to log, use search_foods instead. Days before ' +
      'yesterday are included only if the user has allowed it in Settings.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Words from a food, brand, meal or note' },
        limit: { type: 'number', description: 'How many results, 1 to 50. 20 if omitted.' },
        after: { type: 'string', description: 'Only this day and later, YYYY-MM-DD' },
        before: { type: 'string', description: 'Only days before this one, YYYY-MM-DD' },
      },
      required: ['query'],
    },
  },
  {
    name: 'get_goals',
    title: 'Read the daily goals',
    description:
      "The user's daily goals in force on a day: for each nutrient an amount " +
      'and whether it is a target to reach (protein, fiber) or a limit to stay ' +
      'under (calories, fat, carbs, sodium), listed calories, fat, carbs, ' +
      'protein first, and the date they took effect. Defaults to today.',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'YYYY-MM-DD. Today if omitted.' },
      },
    },
  },
  {
    name: 'set_goals',
    title: 'Change the daily goals',
    description:
      'Change goals from today on; past days keep the goals they had. Each ' +
      'change names a nutrient and its new amount, or remove: true to drop that goal. ' +
      'Omit `kind` to preserve the current goal kind (e.g. keep a range goal intact; ' +
      'only new goals default to limit/target). Use `netCarbsG` for carb goals unless ' +
      'the user specifically asks for total carbs (`carbsG`). Goals not mentioned stay as ' +
      'they are. Only call this when the user asks to change a goal, and ' +
      'confirm the numbers first. Nutrients: ' +
      NUTRIENTS.map((n) => `${n.key} (${n.label}, ${n.unit})`).join(', ') +
      '.',
    inputSchema: {
      type: 'object',
      properties: {
        goals: {
          type: 'array',
          description: 'The goals to set or remove',
          items: {
            type: 'object',
            properties: {
              nutrient: {
                type: 'string',
                enum: [...NUTRIENT_KEYS],
                description: 'Which nutrient, e.g. "proteinG" or "kcal"',
              },
              amount: {
                type: 'number',
                description:
                  "The day's amount (or max for a range goal), in the nutrient's unit",
              },
              min: {
                type: 'number',
                description:
                  'Lower bound for a range goal (must be less than amount), in the nutrient\'s unit',
              },
              kind: {
                type: 'string',
                enum: [...GOAL_KINDS],
                description:
                  'target: reach at least this; limit: stay at or under it; range: stay between min and amount',
              },
              remove: { type: 'boolean', description: 'Drop this goal' },
            },
            required: ['nutrient'],
          },
        },
      },
      required: ['goals'],
    },
  },
  {
    name: 'move_entry',
    title: 'Move or correct an entry',
    description:
      'Change which meal an entry belongs to, which day it is on, or how many ' +
      'grams it was. Use it to put right something logged to the wrong meal or ' +
      'day. Get the id from get_day. Today and yesterday can always be changed; ' +
      'earlier days can also be changed if allowed in Settings.',
    inputSchema: {
      type: 'object',
      properties: {
        entryId: { type: 'string', description: 'The entry id from get_day' },
        meal: {
          type: 'string',
          description: 'Move it to this meal slot (name, slug, or UUID)',
        },
        date: { type: 'string', description: 'Move it to this day (YYYY-MM-DD)' },
        status: {
          type: 'string',
          enum: ['planned', 'eaten'],
          description: 'Mark the entry as planned or eaten',
        },
        grams: { type: 'number', description: 'Correct the amount' },
        eatenAt: {
          type: 'string',
          description:
            "When it was eaten, ISO 8601 with the user's UTC offset, e.g. " +
            '"2026-12-12T15:30:00+01:00". Leave out to mean now. Give it when ' +
            'the user says when they ate, or it was clearly earlier.',
        },
        gramsEstimated: {
          type: 'boolean',
          description:
            'Whether the weight is a guess. A corrected amount counts as ' +
            'weighed unless this is true.',
        },
        note: {
          type: 'string',
          description: 'Optional note on this entry; pass empty string to clear.',
        },
      },
      required: ['entryId'],
    },
  },
  {
    name: 'set_day_note',
    title: 'Set or clear a day note',
    description:
      'Attach a short free-text note to a calendar day (e.g. travel, workout, illness, ' +
      'social event), or clear it by passing an empty string or null. Defaults to today.',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'YYYY-MM-DD. Today if omitted.' },
        note: {
          type: ['string', 'null'],
          description: 'The note text, or null / empty string to clear.',
        },
      },
      required: ['note'],
    },
  },
  {
    name: 'set_portions',
    title: 'Set portion sizes for a food',
    description:
      'Give one of the user\'s own foods portion sizes -- "1 slice" 35 g, ' +
      '"1 glass" 200 g -- which the app offers as shortcuts when logging it, ' +
      'the first one as the default amount. A label the food already has is ' +
      're-weighed rather than added twice; nothing is removed. Only foods the ' +
      'user added can be changed; Open Food Facts foods ' +
      'are shared. Get the id from search_foods.',
    inputSchema: {
      type: 'object',
      properties: {
        foodId: { type: 'string', description: 'id from search_foods' },
        portions: { ...PORTIONS_SCHEMA, description: 'The portions to add or correct' },
      },
      required: ['foodId', 'portions'],
    },
  },
  {
    name: 'find_duplicates',
    title: 'Find foods logged twice',
    description:
      'List foods that share a name, with how many entries point at each. ' +
      'Use it to tidy up after the same thing was added more than once, then ' +
      'merge_foods to fold the extras into whichever one to keep.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'merge_foods',
    title: 'Fold one food into another',
    description:
      'Move every entry pointing at one food onto another, then delete the ' +
      'first. Past days keep their numbers: each entry carries the macros it ' +
      'was logged with, so only the name shown changes. Cannot be undone. ' +
      'Only a food the user added can be merged away; ' +
      'Open Food Facts entries are shared and can only be kept. Confirm ' +
      'which one is being kept before calling this.',
    inputSchema: {
      type: 'object',
      properties: {
        sourceId: { type: 'string', description: 'The food that disappears' },
        targetId: { type: 'string', description: 'The food it folds into' },
      },
      required: ['sourceId', 'targetId'],
    },
  },
  {
    name: 'delete_entry',
    title: 'Remove an entry',
    description:
      'Take an entry off the log entirely -- something logged twice, or that ' +
      'was not eaten. Get the id from get_day. Today and yesterday can always ' +
      'be changed; earlier days can also be changed if allowed in Settings. ' +
      'This cannot be undone, so confirm before using it.',
    inputSchema: {
      type: 'object',
      properties: {
        entryId: { type: 'string', description: 'The entry id from get_day' },
      },
      required: ['entryId'],
    },
  },
  {
    name: 'log_weight',
    title: 'Log body weight',
    description:
      "Record or update the user's body weight for a day (stored in kg, reported in lb). " +
      'Prefer passing weightLb (pounds), or weightKg if the user gave kilograms. Replaces ' +
      'any existing weigh-in on that date, and returns the saved weight plus the current ' +
      '7-day average and weekly trend.',
    inputSchema: {
      type: 'object',
      properties: {
        weightLb: {
          type: 'number',
          description: 'Body weight in pounds (preferred; e.g. 192.4)',
        },
        weightKg: {
          type: 'number',
          description: 'Body weight in kilograms (optional alternative to weightLb)',
        },
        date: {
          type: 'string',
          description: 'YYYY-MM-DD, today or an earlier date (not future). Defaults to today.',
        },
      },
    },
  },
  {
    name: 'get_weight_trend',
    title: 'Read body weight trend and averages',
    description:
      "Read the user's body weight history and trend in pounds (with kg in parentheses): " +
      'latest weigh-in, 7-day / 14-day / 30-day averages, weekly rate of change (lb/week), ' +
      'progress and projected date toward goal weight, and recent weigh-ins.',
    inputSchema: {
      type: 'object',
      properties: {
        days: {
          type: 'number',
          description: 'Window length in days (7 to 365). Defaults to 30.',
        },
      },
    },
  },
  {
    name: 'get_latest_scale_reading',
    title: 'Read latest Bluetooth scale weigh-in',
    description:
      'Return the most recent body weight reading sent directly by the Bluetooth bathroom ' +
      'scale (origin = scale) with its date and timestamp, or report if none has arrived ' +
      'yet along with the most recent manual or assistant weigh-in.',
    inputSchema: { type: 'object', properties: {} },
  },
] as const;

/* -------------------------------------------------------------- execution --- */

/**
 * Same food, loosely. Case and spacing differ between how a person types a
 * name and how it was stored; nothing else is folded, because "Agg" and "Ägg"
 * being the same word is a guess and merging two foods is not reversible.
 */
export const sameName = (a: string, b: string): boolean =>
  a.trim().toLowerCase().replace(/\s+/g, ' ') ===
  b.trim().toLowerCase().replace(/\s+/g, ' ');

const describe = (f: {
  name: string;
  brand: string | null;
  id: string;
  kcal100g: number;
  estimated: boolean;
}) =>
  `${f.name}${f.brand ? ` (${f.brand})` : ''} — id ${f.id}, ` +
  `${Math.round(f.kcal100g)} kcal/100g${f.estimated ? ' (values estimated)' : ''}`;

const MERGE_REFUSALS: Record<MergeFailure, string> = {
  'same-food': 'Those are the same food.',
  'source-missing': 'No such food to merge away. Try find_duplicates.',
  'target-missing': 'No such food to merge into. Try find_duplicates.',
  'source-not-yours':
    'Only a food the user added can be merged away. ' +
    'Open Food Facts entries are shared, so pass the other one as sourceId.',
};

/** Said the same way everywhere, so the limit reads as a rule not a glitch. */
const refuseDay = (date: string, history = false): string =>
  history
    ? `${date} is in the future.`
    : `${date} is outside what can be changed from here. Only ${toDateKey()} ` +
      `(today) and ${addDays(toDateKey(), -1)} (yesterday) are editable unless ` +
      'the user turns on "Read & edit earlier days" under Agent access in the ' +
      "app's Settings.";

const refuseRead = (date: string, history: boolean): string =>
  history
    ? `${date} is in the future.`
    : `${date} cannot be read from here. Only today and yesterday can, unless ` +
      'the user turns on "Read & edit earlier days" under Agent access in the ' +
      "app's Settings.";

async function readsHistory(db: Database, userId: string): Promise<boolean> {
  const [row] = await db
    .select({ agentHistory: users.agentHistory })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return row?.agentHistory ?? false;
}

const NAME_WEIGHT =
  /(?<![\d.,])(\d+(?:[.,]\d+)?)\s*(kg|g|gr|gram|grams)\b(?!\s*protein)/i;

const statedGrams = (label: string): number | null => {
  const m = NAME_WEIGHT.exec(label);
  if (!m) return null;
  const n = Number(m[1]!.replace(',', '.'));
  return m[2]!.toLowerCase() === 'kg' ? n * 1000 : n;
};

/**
 * Why a new food can't be right as described, or null. All three catch the
 * same mistake: a whole dish passed off as 100 g of itself, so a 443 g burger
 * is logged as 100 g and every later amount of it is wrong.
 */
export function refusePerPortion(a: {
  name: string;
  fat100g: number;
  carbs100g: number;
  protein100g: number;
  portions?: readonly { label: string; grams: number }[] | undefined;
}): string | null {
  const fix =
    'Pass the real weight eaten as grams, the values for 100 g of it ' +
    '(whole-dish value / weight x 100), and a plain name. For a one-off dish, ' +
    'use log_dish, which takes the values of the whole. Nothing was logged.';
  if (statedGrams(a.name) !== null)
    return `A food's name must not contain a weight ("${a.name}"). ${fix}`;
  // A little over 100 is rounding; more is a whole portion's values.
  const sum = a.fat100g + a.carbs100g + a.protein100g;
  if (sum > 105)
    return (
      `Those values add up to ${Math.round(sum)} g of fat, carbs and protein in ` +
      `100 g, which is impossible; they look like a whole portion's. ${fix}`
    );
  for (const p of a.portions ?? []) {
    const said = statedGrams(p.label);
    if (said !== null && Math.abs(said - p.grams) > 1)
      return `Portion "${p.label}" is given as ${p.grams} g. ${fix}`;
  }
  return null;
}

/**
 * "310 kcal, 12g fat, 42g carbs (net 31g), 20g protein": always calories,
 * fat, carbs, protein, in that order.
 */
export const describeMacros = (n: {
  kcal: number;
  fatG: number;
  carbsG: number;
  proteinG: number;
  netCarbsG?: number | undefined;
}): string =>
  `${Math.round(n.kcal)} kcal, ${n.fatG}g fat, ${n.carbsG}g carbs` +
  (n.netCarbsG === undefined ? '' : ` (net ${n.netCarbsG}g)`) +
  `, ${n.proteinG}g protein`;

/**
 * The other nutrients that are known, in order: "Sodium 400 mg, Fiber 3 g".
 * With `missing` (a day's), says how many entries lacked one. Empty when
 * nothing beyond the macros is known.
 */
export function describeDetails(
  n: Partial<Record<DetailKey, number | null>>,
  missing: Partial<Record<DetailKey, number>> = {},
): string {
  return DETAIL_NUTRIENTS.flatMap((d) => {
    const v = n[d.key];
    if (v === null || v === undefined) return [];
    const gaps = missing[d.key];
    return [
      `${d.label} ${formatNutrient(d.key, v)}` +
        (gaps ? ` (${gaps} ${gaps === 1 ? 'entry' : 'entries'} unknown)` : ''),
    ];
  }).join(', ');
}

/** "~150g (weight estimated)": a guess never reads as a measurement. */
export const describeGrams = (
  grams: number,
  estimated: boolean,
  gramsUnknown = false,
): string =>
  gramsUnknown
    ? `${formatAmount(grams, true)} (weight unknown)`
    : estimated
      ? `~${grams}g (weight estimated)`
      : `${grams}g`;

const SOURCE_NAMES: Record<FoodResponse['source'], string> = {
  custom: "the user's own",
  usda: 'USDA FoodData Central',
  fatsecret: 'FatSecret',
  off: 'Open Food Facts',
};

/**
 * Format enriched food attributes for assistants. Allergens and dietary
 * preferences are strictly tri-state: unknowns are stated explicitly and
 * never treated as safe.
 */
export function describeAttributes(attrs: FoodAttributes | null | undefined): string {
  if (!attrs) return '';
  const parts: string[] = [];
  if (attrs.categories && attrs.categories.length > 0) {
    parts.push(`categories: ${attrs.categories.join(' > ')}`);
  }
  if (attrs.foodForm) {
    parts.push(`form: ${attrs.foodForm}`);
  }
  if (attrs.allergens && Object.keys(attrs.allergens).length > 0) {
    const contains: string[] = [];
    const free: string[] = [];
    const unknown: string[] = [];
    for (const k of ALLERGEN_KEYS) {
      const s = allergenState(attrs, k);
      if (s === 'yes') contains.push(ALLERGEN_LABELS[k]);
      else if (s === 'no') free.push(ALLERGEN_LABELS[k]);
      else unknown.push(ALLERGEN_LABELS[k]);
    }
    const segs: string[] = [];
    if (contains.length) segs.push(`contains ${contains.join(', ')}`);
    if (free.length) segs.push(`free of ${free.join(', ')}`);
    if (unknown.length) segs.push(`unknown: ${unknown.join(', ')}`);
    if (segs.length) parts.push(`allergens (${segs.join('; ')})`);
  }
  if (attrs.preferences && Object.keys(attrs.preferences).length > 0) {
    const prefs = DIETARY_PREFERENCE_KEYS.map(
      (k) => `${DIETARY_PREFERENCE_LABELS[k]}: ${attrs.preferences?.[k] ?? 'unknown'}`,
    );
    parts.push(`dietary (${prefs.join(', ')})`);
  }
  if (attrs.nutrientTags && attrs.nutrientTags.length > 0) {
    parts.push(`FatSecret tags: ${attrs.nutrientTags.join(', ')}`);
  }
  return parts.join(' — ');
}

/**
 * One food for an assistant: name, brand, id, where it came from, and its
 * nutrients -- per 100 g, or per serving when its weight is unknown, which
 * is said in so many words so grams are not taken literally.
 */
export function describeFood(f: FoodResponse): string {
  const per100 = per100gNutrients(f);
  const details = describeDetails(per100);
  const portions = f.servings.filter((s) => !f.gramsUnknown);
  const attrText = describeAttributes(f.attributes);
  return (
    `${f.name}${f.brand ? ` (${f.brand})` : ''} — id ${f.id} — ${SOURCE_NAMES[f.source]} — ` +
    (f.estimated ? 'values estimated — ' : '') +
    (f.gramsUnknown
      ? 'weight unknown, values are per 1 serving (log grams = servings x 100, so 1 serving = 100): '
      : 'per 100g: ') +
    describeMacros({ ...per100, netCarbsG: netCarbsPer100g(f) }) +
    (details ? `; ${details}` : '') +
    (portions.length
      ? ` — portions: ${portions.map((s) => `${s.label} ${s.grams}g`).join(', ')}`
      : '') +
    (attrText ? ` — ${attrText}` : '')
  );
}

/** FatSecret Basic requires attribution wherever its data is shown. */
const attribution = (f: FoodResponse): string =>
  f.source === 'fatsecret'
    ? '\nPowered by fatsecret Platform API (https://platform.fatsecret.com).'
    : f.source === 'usda'
      ? '\nData: USDA FoodData Central.'
      : '';

export async function callTool(
  db: Database,
  owner: TokenOwner,
  name: string,
  args: unknown,
  /** The food databases; without them only foods held here are searched. */
  clients?: SourceClients,
): Promise<ToolResult> {
  if (name === 'search_foods') {
    const parsed = searchArgs.safeParse(args ?? {});
    if (!parsed.success)
      return text(`Invalid arguments: ${parsed.error.message}`, true);

    const query = parsed.data.query;
    const sources = await foodSources(db, owner.id);
    const rows = await searchLocal(db, owner.id, query, 10, sources);
    const found = await withServings(db, rows);
    // The databases too, when this server has them; without clients (tests,
    // or a caller with no network) only what is held here.
    const external = clients
      ? await searchExternal(db, owner.id, query, 10, clients, sources, found, {
          warn: () => {},
        })
      : null;
    const hits = [
      ...(external?.fatsecret ?? []).map((c) => {
        const attrText = describeAttributes(c.attributes);
        return (
          `${c.name}${c.brand ? ` (${c.brand})` : ''} — id fatsecret:${c.sourceId} — ` +
          `${c.summary ?? ''}` +
          (attrText ? ` — ${attrText}` : '') +
          ' (get_food gives full nutrients and portions)'
        );
      }),
      ...(external?.usda ?? []).map(
        (c) => `${c.name}${c.brand ? ` (${c.brand})` : ''} — id usda:${c.sourceId} — ${c.summary ?? ''}`,
      ),
      ...(external?.off ?? []).map(
        (c) =>
          `${c.name}${c.brand ? ` (${c.brand})` : ''} — id off:${c.barcode} — ` +
          'nutrients via get_food',
      ),
    ];
    const down = external
      ? [
          external.fatsecretUnavailable && 'FatSecret',
          external.usdaUnavailable && 'USDA',
          external.offUnavailable && 'Open Food Facts',
        ].filter(Boolean)
      : [];
    if (found.length === 0 && hits.length === 0) {
      return text(
        `No food matching "${query}". If it is a dish, log it with log_dish. ` +
          'Otherwise use log_food with a name and per-100g macros.' +
          (down.length ? ` (${down.join(', ')} did not answer.)` : ''),
      );
    }
    const sections = [
      found.length ? `Held here:\n${found.map(describeFood).join('\n')}` : '',
      hits.length
        ? 'From the food databases, best first (FatSecret, then USDA, then Open Food Facts):\n' +
          hits.join('\n')
        : '',
      external?.fatsecret.length || found.some((f) => f.source === 'fatsecret')
        ? 'Powered by fatsecret Platform API (https://platform.fatsecret.com).'
        : '',
      down.length ? `${down.join(', ')} did not answer; try again later for more.` : '',
    ];
    return text(sections.filter(Boolean).join('\n\n'));
  }

  if (name === 'get_food') {
    const parsed = getFoodArgs.safeParse(args ?? {});
    if (!parsed.success)
      return text(`Invalid arguments: ${parsed.error.message}`, true);
    const id = parsed.data.id;
    let food: FoodResponse | null = null;
    if (SOURCE_REF.test(id)) {
      if (!clients) return text('The food databases are not available here.', true);
      try {
        food = await resolveRef(db, clients, id, owner.origin);
      } catch (err) {
        if (err instanceof ExternalUnavailableError) return text(err.message, true);
        throw err;
      }
    } else {
      const [row] = await db.select().from(foods).where(eq(foods.id, id)).limit(1);
      food = row ? ((await withServings(db, [row]))[0] ?? null) : null;
    }
    if (!food) return text(`No food with id ${id}. Try search_foods.`, true);
    await recordFoodView(db, owner.id, food.id);
    return text(describeFood(food) + attribution(food));
  }

  if (name === 'lookup_barcode') {
    const parsed = barcodeArgs.safeParse(args ?? {});
    if (!parsed.success)
      return text(`Invalid arguments: ${parsed.error.message}`, true);
    if (!clients) return text('Barcode lookup is not available here.', true);
    const code = parsed.data.barcode;
    const result = await lookupBarcode(
      db,
      owner.id,
      code,
      clients,
      await foodSources(db, owner.id),
      owner.origin,
    );
    if (result.status === 'ok') {
      await Promise.all([
        recordFoodView(db, owner.id, result.food.id),
        recordBarcodeScan(db, owner.id, code, 'ok', result.food.id),
      ]);
      return text(describeFood(result.food) + attribution(result.food));
    }
    if (result.status === 'unavailable')
      return text(`Could not look ${code} up right now: ${result.message}`, true);
    if (result.status === 'incomplete') {
      await recordBarcodeScan(db, owner.id, code, 'incomplete', null);
      return text(
        `Barcode ${code} is ${result.prefill.name || 'a product'}` +
          `${result.prefill.brand ? ` (${result.prefill.brand})` : ''}, but its nutrition ` +
          `data is missing (${result.prefill.missing.join(', ')}). Read the label, or ask ` +
          'the user for it, and use log_food with per-100g values.',
      );
    }
    await recordBarcodeScan(db, owner.id, code, 'not_found', null);
    return text(
      `No food with barcode ${code} in the user's foods, FatSecret, USDA or Open Food Facts. ` +
        'Read the nutrition label, or ask the user for it, and use log_food.',
    );
  }

  if (name === 'log_dish') {
    const parsed = dishArgs.safeParse(args ?? {});
    if (!parsed.success)
      return text(`Invalid arguments: ${parsed.error.message}`, true);
    const a = parsed.data;
    const refusal = refuseDish(a);
    if (refusal) return text(refusal, true);
    const today = toDateKey();
    const loggedOn = a.date ?? today;
    const resolvedStatus = a.status ?? (loggedOn > today ? 'planned' : 'eaten');
    const history = await readsHistory(db, owner.id);
    if (!isEditableDay(loggedOn, history, today, resolvedStatus === 'planned')) {
      return text(refuseDay(loggedOn, history), true);
    }
    const slot = await resolveSlot(db, owner.id, { meal: a.meal });
    if (!slot) {
      const slots = await listMealSlots(db, owner.id);
      return text(
        `No meal slot matching "${a.meal}". Active slots: ${slots.map((s) => s.name).join(', ')}.`,
        true,
      );
    }

    const plain = stripEstimateMarker(a.name).name || a.name;
    const per100 = 100 / a.grams;
    const values = Object.fromEntries(
      STORED_NUTRIENTS.map((n) => {
        const whole = a[n.key];
        return [n.per100g, whole === undefined ? null : whole * per100];
      }),
    ) as Per100gInput;
    const { body: replyText } = await runIdempotentKey(db, owner.id, a.idempotencyKey, async () => {
      const macros = await db.transaction(async (tx) => {
        const dish = await insertCustomFood(tx, owner.id, {
          name: plain,
          ...values,
          sugarAlcoholFactor: a.sugarAlcoholFactor,
          estimated: a.estimated,
          oneOff: true,
        }, owner.origin);
        const snapshot = snapshotFor(dish, a.grams);
        await tx.insert(logEntries).values({
          userId: owner.id,
          foodId: dish.id,
          loggedOn,
          slotId: slot.id,
          status: resolvedStatus,
          grams: a.grams,
          gramsEstimated: a.gramsEstimated,
          ...(a.eatenAt ? { eatenAt: new Date(a.eatenAt) } : {}),
          ...snapshot,
          note: normalizeNote(a.note),
          origin: owner.origin,
        });
        return snapshot;
      });
      return {
        body:
          `Logged ${describeGrams(a.grams, a.gramsEstimated)} of ${plain} to ${slot.slug ?? slot.name} on ` +
          `${loggedOn}, as a one-off: ${describeMacros(macros)}. Not saved as a food.`,
      };
    });
    return text(replyText);
  }

  if (name === 'log_food') {
    const parsed = logArgs.safeParse(args ?? {});
    if (!parsed.success)
      return text(`Invalid arguments: ${parsed.error.message}`, true);
    const a = parsed.data;
    // The habit from before foods had an estimated field: a guess said so in
    // its name. Read the marker back out into the flag, so a plain name is
    // what gets matched against the database and what gets stored.
    if (a.name !== undefined) {
      const plain = stripEstimateMarker(a.name);
      a.name = plain.name;
      if (plain.estimated) a.estimated = true;
    }

    let food: typeof foods.$inferSelect | undefined;
    let created = false;
    // Not identical, but close enough to mention once the entry is in: a nudge
    // towards search_foods next time rather than a refusal of a fair call.
    let nearby: string[] = [];

    if (a.foodId) {
      let foodId = a.foodId;
      // A database hit from search_foods: open it (which stores it) first.
      if (SOURCE_REF.test(foodId)) {
        if (!clients) return text('The food databases are not available here.', true);
        let opened: FoodResponse | null;
        try {
          opened = await resolveRef(db, clients, foodId, owner.origin);
        } catch (err) {
          if (err instanceof ExternalUnavailableError) return text(err.message, true);
          throw err;
        }
        if (!opened)
          return text(`No usable food with id ${foodId}. Try search_foods.`, true);
        foodId = opened.id;
      }
      [food] = await db.select().from(foods).where(eq(foods.id, foodId)).limit(1);
      if (!food) return text(`No food with id ${a.foodId}. Try search_foods.`, true);
    } else {
      const complete =
        a.name !== undefined &&
        a.kcal100g !== undefined &&
        a.fat100g !== undefined &&
        a.carbs100g !== undefined &&
        a.protein100g !== undefined;
      if (!complete) {
        return text(
          'To log a food that is not in the database, give name plus all four ' +
            'of kcal100g, fat100g, carbs100g and protein100g. Otherwise pass a ' +
            'foodId from search_foods.',
          true,
        );
      }
      const refusal = refusePerPortion({
        name: a.name as string,
        fat100g: a.fat100g as number,
        carbs100g: a.carbs100g as number,
        protein100g: a.protein100g as number,
        portions: a.portions,
      });
      if (refusal) return text(refusal, true);
      // Logging by name is how duplicates get made: an agent that skips
      // search_foods invents macros for something already in the database,
      // and a week later there are four Havregryn with four different
      // numbers. Refuse the obvious case and hand back the ids instead.
      // Deliberately unfiltered: a source you have hidden is still a
      // place this food already exists, and creating a second copy of it
      // would be a duplicate the moment you switched the source back on.
      // Hidden foods count too: hiding one is not an invitation to make it
      // again under the same name.
      const existing = await searchLocal(
        db,
        owner.id,
        a.name as string,
        10,
        undefined,
        true,
      );
      const already = existing.filter((f) => sameName(f.name, a.name as string));
      let similar = existing.filter((f) => !sameName(f.name, a.name as string));
      if (similar.length === 0) {
        // searchLocal needs every word to match, so "Havregryn grov" finds
        // nothing when no Havregryn is grov, even with three Havregryn in the
        // table. Try the longest word alone, which carries the meaning.
        const word = (a.name as string)
          .split(/\s+/)
          .filter((w) => w.length >= 4)
          .sort((x, y) => y.length - x.length)[0];
        if (word && word !== a.name) {
          similar = await searchLocal(db, owner.id, word, 5);
        }
      }
      nearby = similar.slice(0, 3).map(describe);

      if (already.length > 0 && !a.createNew) {
        return text(
          `"${a.name}" is already in the database:\n` +
            already.map((f) => `  ${describe(f)}`).join('\n') +
            '\n\nLog it with foodId so the amounts stay consistent with what ' +
            'is already there. If this really is a different food, repeat the ' +
            'call with createNew: true.',
          true,
        );
      }

      food = await db.transaction(async (tx) => {
        const row = await insertCustomFood(tx, owner.id, {
          ...a,
          name: a.name as string,
          brand: a.brand ?? null,
          kcal100g: a.kcal100g as number,
          fat100g: a.fat100g as number,
          carbs100g: a.carbs100g as number,
          protein100g: a.protein100g as number,
          estimated: a.estimated ?? false,
          servings: a.portions?.map((p) => ({ label: p.label.trim(), grams: p.grams })),
        }, owner.origin);
        await recordFoodView(tx, owner.id, row.id);
        return row;
      });
      created = true;
    }

    const today = toDateKey();
    const loggedOn = a.date ?? today;
    const resolvedStatus = a.status ?? (loggedOn > today ? 'planned' : 'eaten');
    const history = await readsHistory(db, owner.id);
    if (!isEditableDay(loggedOn, history, today, resolvedStatus === 'planned')) {
      return text(refuseDay(loggedOn, history), true);
    }
    const slot = await resolveSlot(db, owner.id, { meal: a.meal });
    if (!slot) {
      const slots = await listMealSlots(db, owner.id);
      return text(
        `No meal slot matching "${a.meal}". Active slots: ${slots.map((s) => s.name).join(', ')}.`,
        true,
      );
    }
    const macros = snapshotFor(food, a.grams);
    await db.insert(logEntries).values({
      userId: owner.id,
      foodId: food.id,
      loggedOn,
      slotId: slot.id,
      status: resolvedStatus,
      grams: a.grams,
      gramsEstimated: a.gramsEstimated ?? false,
      ...(a.eatenAt ? { eatenAt: new Date(a.eatenAt) } : {}),
      ...macros,
      note: normalizeNote(a.note),
      origin: owner.origin,
    });

    return text(
      `Logged ${describeGrams(a.grams, a.gramsEstimated ?? false, food.gramsUnknown)} of ${food.name} to ${slot.slug ?? slot.name} on ${loggedOn}: ` +
        `${describeMacros(macros)}.` +
        (created && a.portions?.length
          ? `\nPortions saved: ${a.portions.map((p) => `${p.label.trim()} ${p.grams}g`).join(', ')}.`
          : '') +
        // Portions are only taken when a food is created; for one that
        // already exists, say where they go rather than dropping them --
        // and do not point at set_portions for a food it would refuse.
        (!created && a.portions?.length
          ? food.source === 'custom' && food.createdBy === owner.id
            ? '\nPortions were not saved: this food already existed. Use ' +
              'set_portions to add them to it.'
            : `\nPortions were not saved: ${food.name} is shared reference ` +
              'data, so its portions cannot be changed.'
          : '') +
        (nearby.length > 0
          ? '\n\nSimilar foods were already here:\n' +
            nearby.map((n) => `  ${n}`).join('\n') +
            '\nSearch first next time, and log by foodId when one of them is it.'
          : ''),
    );
  }

  if (name === 'create_food') {
    const parsed = createFoodArgs.safeParse(args ?? {});
    if (!parsed.success)
      return text(`Invalid arguments: ${parsed.error.message}`, true);
    const a = parsed.data;
    const plain = stripEstimateMarker(a.name);
    const refusal = refusePerPortion({
      name: plain.name,
      fat100g: a.fat100g,
      carbs100g: a.carbs100g,
      protein100g: a.protein100g,
      portions: a.portions,
    });
    if (refusal) return text(refusal, true);
    const existing = await searchLocal(db, owner.id, plain.name, 10, undefined, true);
    const already = existing.filter((f) => sameName(f.name, plain.name));
    if (already.length > 0 && !a.createNew) {
      return text(
        `"${plain.name}" is already in the database:\n` +
          already.map((f) => `  ${describe(f)}`).join('\n') +
          '\n\nUse that foodId. If this really is a different food, repeat the call with createNew: true.',
        true,
      );
    }
    const food = await db.transaction(async (tx) => {
      const row = await insertCustomFood(
        tx,
        owner.id,
        {
          ...a,
          name: plain.name,
          brand: a.brand ?? null,
          barcode: a.barcode ?? null,
          estimated: a.estimated ?? plain.estimated,
          servings: a.portions?.map((p) => ({ label: p.label.trim(), grams: p.grams })),
        },
        owner.origin,
      );
      await recordFoodView(tx, owner.id, row.id);
      return row;
    });
    const [full] = await withServings(db, [food]);
    return text(`Created. ${full ? describeFood(full) : `${food.name} — id ${food.id}`}`);
  }

  if (name === 'log_meal') {
    const parsed = logMealArgs.safeParse(args ?? {});
    if (!parsed.success)
      return text(`Invalid arguments: ${parsed.error.message}`, true);
    const a = parsed.data;
    const today = toDateKey();
    const loggedOn = a.date ?? today;
    const resolvedStatus = a.status ?? (loggedOn > today ? 'planned' : 'eaten');
    const history = await readsHistory(db, owner.id);
    if (!isEditableDay(loggedOn, history, today, resolvedStatus === 'planned')) {
      return text(refuseDay(loggedOn, history), true);
    }
    try {
      const { body: res } = await runIdempotentKey(db, owner.id, a.idempotencyKey, async () => {
        const out = await logMeal(
          db,
          owner.id,
          {
            meal: a.meal,
            date: loggedOn,
            ...(a.status ? { status: a.status } : {}),
            ...(a.eatenAt ? { eatenAt: a.eatenAt } : {}),
            items: a.items,
          },
          owner.origin,
          clients,
        );
        return { body: out };
      });
      const lines = res.entries.map(
        (e) =>
          `  ${e.food.name} — ${describeGrams(e.grams, e.gramsEstimated, e.food.gramsUnknown)}, ${describeMacros(e)}`,
      );
      return text(
        `Logged ${res.entries.length} item(s) to ${res.meal} on ${res.loggedOn}:\n${lines.join('\n')}\n` +
          `Meal total: ${describeMacros(res.mealTotals)}\n` +
          `Day ${res.day.date} total: ${describeMacros(res.day.totals)}` +
          (res.day.goal ? `\nGoals: ${describeGoals(orderTargets(res.day.goal.targets), res.day.totals)}` : ''),
      );
    } catch (err) {
      if (err instanceof MealLogError) return text(err.message, true);
      throw err;
    }
  }

  if (name === 'list_meal_slots') {
    const slots = await listMealSlots(db, owner.id);
    return text(
      slots
        .map(
          (s) =>
            `${s.name}${s.slug ? ` (slug ${s.slug})` : ''}${s.defaultTime ? ` around ${s.defaultTime}` : ''} — id ${s.id}`,
        )
        .join('\n'),
    );
  }

  if (name === 'list_saved_meals') {
    const meals = await listSavedMeals(db, owner.id);
    if (meals.length === 0) return text('No saved favorite meals yet.');
    return text(
      meals
        .map(
          (m) =>
            `${m.name} — id ${m.id}: ${describeMacros(m.totals)}\n` +
            m.items.map((i) => `  ${i.food.name} ${i.grams}g`).join('\n'),
        )
        .join('\n\n'),
    );
  }

  if (name === 'log_saved_meal') {
    const parsed = logSavedMealArgs.safeParse(args ?? {});
    if (!parsed.success)
      return text(`Invalid arguments: ${parsed.error.message}`, true);
    const a = parsed.data;
    const all = await listSavedMeals(db, owner.id);
    const needle = a.name?.toLowerCase();
    let meal = a.savedMealId
      ? all.find((m) => m.id === a.savedMealId)
      : all.find((m) => m.name.toLowerCase() === needle);
    if (!meal && needle) {
      const partial = all.filter((m) => m.name.toLowerCase().includes(needle));
      if (partial.length > 1) {
        return text(
          `Ambiguous saved meal "${a.name}". Multiple matches: ` +
            partial.map((m) => `"${m.name}" [id ${m.id}]`).join(', ') +
            '. Ask which one and pass its exact name or savedMealId.',
          true,
        );
      }
      meal = partial[0];
    }
    if (!meal) return text('No such saved meal. Try list_saved_meals.', true);
    const today = toDateKey();
    const loggedOn = a.date ?? today;
    const resolvedStatus = a.status ?? (loggedOn > today ? 'planned' : 'eaten');
    const history = await readsHistory(db, owner.id);
    const allowFuture = resolvedStatus === 'planned';
    if (!isEditableDay(loggedOn, history, today, allowFuture)) {
      return text(refuseDay(loggedOn, history), true);
    }
    const slot = a.meal
      ? await resolveSlot(db, owner.id, { meal: a.meal })
      : await resolveSlot(db, owner.id, { slotId: meal.defaultSlotId ?? undefined });
    if (!slot) {
      const slots = await listMealSlots(db, owner.id);
      return text(
        `Say which meal slot to use (${slots.map((s) => s.name).join(', ')}).`,
        true,
      );
    }
    await applySavedMeal(
      db,
      owner.id,
      meal.id,
      { slotId: slot.id, dates: [loggedOn], status: resolvedStatus },
      today,
      owner.origin,
    );
    const day = await resolveDay(db, owner.id, loggedOn);
    return text(
      `Logged ${meal.name} to ${slot.slug ?? slot.name} on ${loggedOn}: ${describeMacros(meal.totals)}.\n` +
        `Day total: ${describeMacros(day.totals)}`,
    );
  }

  if (name === 'log_weight') {
    const parsed = logWeightArgs.safeParse(args ?? {});
    if (!parsed.success)
      return text(`Invalid arguments: ${parsed.error.message}`, true);
    const a = parsed.data;
    const measuredOn = a.date ?? toDateKey();
    if (measuredOn > toDateKey()) return text(`${measuredOn} is in the future.`, true);
    const saved = await upsertWeight(
      db,
      owner.id,
      { measuredOn, weightLb: a.weightLb, weightKg: a.weightKg },
      owner.origin,
    );
    const t = await getWeightTrend(db, owner.id);
    return text(
      `Saved ${saved.weightLb} lb (${saved.weightKg} kg) for ${saved.measuredOn}.` +
        (t.avg7dLb !== null ? ` 7-day average ${t.avg7dLb} lb.` : '') +
        (t.lbPerWeek !== null ? ` Trend ${t.lbPerWeek} lb/week.` : ''),
    );
  }

  if (name === 'get_weight_trend') {
    const parsed = weightTrendArgs.safeParse(args ?? {});
    if (!parsed.success)
      return text(`Invalid arguments: ${parsed.error.message}`, true);
    const t = await getWeightTrend(db, owner.id, { days: parsed.data.days ?? 30 });
    if (!t.latest) return text('No weigh-ins recorded yet.');
    const avg = (label: string, lb: number | null, kg: number | null, n: number) =>
      lb === null ? `${label}: none` : `${label}: ${lb} lb (${kg} kg, ${n} weigh-ins)`;
    return text(
      [
        `Latest: ${t.latest.weightLb} lb (${t.latest.weightKg} kg) on ${t.latest.measuredOn} via ${t.latest.origin}`,
        avg('7-day avg', t.avg7dLb, t.avg7dKg, t.count7d),
        avg('14-day avg', t.avg14dLb, t.avg14dKg, t.count14d),
        avg('30-day avg', t.avg30dLb, t.avg30dKg, t.count30d),
        t.lbPerWeek !== null
          ? `Rate: ${t.lbPerWeek} lb/week (${t.kgPerWeek} kg/week)`
          : 'Rate: not enough data yet',
        t.targetWeightLb !== null
          ? `Goal: ${t.targetWeightLb} lb` +
            (t.projection
              ? ` — ${t.projection.status}` +
                (t.projection.reachedOn ? `, projected ${t.projection.reachedOn}` : '')
              : '')
          : 'No goal weight set.',
        'Recent: ' + t.entries.slice(-14).map((e) => `${e.measuredOn} ${e.weightLb}`).join(', '),
      ].join('\n'),
    );
  }

  if (name === 'get_latest_scale_reading') {
    const r = await getLatestScaleReading(db, owner.id);
    const fmt = (w: NonNullable<typeof r.latestAny>) => {
      return `${w.weightLb} lb (${w.weightKg} kg) on ${w.measuredOn}, recorded ${w.recordedAt}, via ${w.origin}`;
    };
    if (r.scaleReading) return text(`Latest scale reading: ${fmt(r.scaleReading)}`);
    return text(
      'No reading from the Bluetooth scale yet.' +
        (r.latestAny ? ` Most recent weigh-in: ${fmt(r.latestAny)}` : ''),
    );
  }

  if (name === 'get_day') {
    const parsed = dayArgs.safeParse(args ?? {});
    if (!parsed.success)
      return text(`Invalid arguments: ${parsed.error.message}`, true);
    const date = parsed.data.date ?? toDateKey();
    const history = await readsHistory(db, owner.id);
    if (!isReadableDay(date, history)) return text(refuseRead(date, history), true);
    const editable = isEditableDay(date, history);
    const day = await resolveDay(db, owner.id, date);
    const allEntries = day.slots.flatMap((s) => s.entries);

    if (allEntries.length === 0) {
      return text(
        `Nothing logged yet on ${date}.` + (day.note ? `\nDay note: ${day.note}` : ''),
      );
    }

    const byMeal = day.slots
      .filter((s) => s.entries.length > 0)
      .map(
        (s) =>
          `${s.slug ?? s.name}:\n${s.entries
            .map(
              (e) =>
                `  ${e.food.name}${e.food.oneOff ? ' (one-off)' : ''}${e.food.estimated ? ' (values estimated)' : ''}` +
                `${e.status === 'planned' ? ' [planned]' : ''}${e.fromDefault ? ' [default]' : ''} — ` +
                `${describeGrams(e.grams, e.gramsEstimated, e.food.gramsUnknown)}, ${describeMacros(e)}, eaten ${e.eatenAt}` +
                (e.note ? ` — note: ${e.note}` : '') +
                (editable && !e.fromDefault ? ` [id ${e.id}]` : ''),
            )
            .join('\n')}`,
      );

    const hasPlanned = allEntries.some((e) => e.status === 'planned');
    const details = describeDetails(day.totals, day.missing);
    const summary =
      `${date}: ${describeMacros(day.totals)}` +
      (hasPlanned ? `\nEaten so far: ${describeMacros(day.eaten)}` : '') +
      (day.goal
        ? `\nGoals: ${describeGoals(orderTargets(day.goal.targets), day.totals)}`
        : ' (no goal set)') +
      (details ? `\nAlso: ${details}` : '') +
      (day.note ? `\nDay note: ${day.note}` : '');

    return text(`${summary}\n\n${byMeal.join('\n')}`);
  }

  if (name === 'search_food_log') {
    const parsed = foodLogArgs.safeParse(args ?? {});
    if (!parsed.success)
      return text(`Invalid arguments: ${parsed.error.message}`, true);
    const { query, limit, after, before } = parsed.data;
    // The same days get_day may read: yesterday on, or all with the owner's switch on.
    const history = await readsHistory(db, owner.id);
    const oldest = history ? undefined : addDays(toDateKey(), -1);
    const from = oldest && (!after || after < oldest) ? oldest : after;
    const found = await searchFoodLog(db, owner.id, { query, limit, from, before });
    return text(
      JSON.stringify({
        query,
        ...found,
        ...(history
          ? {}
          : { note: `Only ${oldest} and later: earlier days are off for assistants in Settings.` }),
      }),
    );
  }

  if (name === 'get_days') {
    const parsed = daysArgs.safeParse(args ?? {});
    if (!parsed.success)
      return text(`Invalid arguments: ${parsed.error.message}`, true);
    const { from, to = toDateKey() } = parsed.data;
    if (from > to) return text('`from` must not be after `to`.', true);
    if (daysBetween(from, to) > MAX_RANGE_DAYS)
      return text(`At most ${MAX_RANGE_DAYS} days at a time.`, true);
    const history = await readsHistory(db, owner.id);
    for (const date of [from, to]) {
      if (!isReadableDay(date, history)) return text(refuseRead(date, history), true);
    }
    const days = await daySummariesWithDefaults(db, owner.id, from, to);
    const today = toDateKey();
    const lines = days.map((d) =>
      d.kcal === null
        ? `${d.date}: nothing logged`
        : `${d.date}: ` +
          describeMacros({
            kcal: d.kcal,
            fatG: Math.round(d.fatG ?? 0),
            carbsG: Math.round(d.carbsG ?? 0),
            netCarbsG: Math.round(d.netCarbsG ?? 0),
            proteinG: Math.round(d.proteinG ?? 0),
          }) +
          (d.goal
            ? ` (goals ` +
              Object.entries(d.goal.hit)
                .map(
                  ([k, hit]) =>
                    `${nutrientDef(k as NutrientKey).label.toLowerCase()} ${
                      hit === null ? 'unknown' : hit ? 'met' : 'missed'
                    }`,
                )
                .join(', ') +
              ')'
            : ''),
    );

    // Include Sun–Sat weekly budget pace for the week containing `to` so
    // assistants can answer "am I still ok this week?" with exact make-up numbers.
    const wStart = weekStart(to);
    const wEnd = weekDates(wStart)[6]!;
    const weekRows = await daySummariesWithDefaults(db, owner.id, wStart, wEnd);
    const budget = computeWeeklyBudget(weekRows, today);
    if (budget.nutrients.length > 0) {
      const budgetLines = budget.nutrients.slice(0, 5).map((n) => {
        const u = n.unit === 'kcal' ? ' kcal' : ` ${n.unit}`;
        const targetText =
          n.weeklyTarget.kind === 'range' && n.weeklyTarget.min !== undefined
            ? `${n.weeklyTarget.min}–${n.weeklyTarget.amount}${u}`
            : `${n.weeklyTarget.amount}${u}`;
        const pace =
          n.perRemainingDay !== null
            ? n.perRemainingDayMin !== null
              ? `, pace ${Math.max(0, n.perRemainingDayMin)}–${Math.max(0, n.perRemainingDay)}${u}/day over ${budget.remainingDays}d left`
              : `, pace ${Math.max(0, n.perRemainingDay)}${u}/day over ${budget.remainingDays}d left`
            : '';
        return `  ${n.label}: ${n.projectedTotal}${u} / ${targetText} (${n.statusLabel}${pace})`;
      });
      lines.push('', `Weekly budget (${wStart} to ${wEnd}, Sun–Sat):`, ...budgetLines);
    }

    return text(lines.join('\n'));
  }

  if (name === 'set_portions') {
    const parsed = portionArgs.safeParse(args ?? {});
    if (!parsed.success)
      return text(`Invalid arguments: ${parsed.error.message}`, true);
    const { foodId, portions } = parsed.data;

    const [food] = await db.select().from(foods).where(eq(foods.id, foodId)).limit(1);
    if (!food) return text(`No food with id ${foodId}. Try search_foods.`, true);
    if (food.source !== 'custom' || food.createdBy !== owner.id) {
      return text(
        `${food.name} is shared reference data from ` +
          'Open Food Facts, ' +
          'so its portions cannot be changed. Portions can be set on foods the ' +
          'user added.',
        true,
      );
    }

    const now = await setPortions(db, food.id, portions);
    return text(
      `${food.name} now has these portions: ` +
        now.map((s) => `${s.label} ${s.grams}g`).join(', ') +
        '. The first is the amount the app suggests by default.',
    );
  }

  if (name === 'find_duplicates') {
    const groups = await findDuplicates(db, owner.id);
    if (groups.length === 0) return text('No foods share a name. Nothing to tidy.');
    return text(
      groups
        .map(
          (g) =>
            `${g.name}:\n` +
            g.foods
              .map(
                (f) =>
                  `  ${describe(f)} — ${f.entries} ${
                    f.entries === 1 ? 'entry' : 'entries'
                  }${f.removable ? '' : ', shared (can only be kept)'}`,
              )
              .join('\n'),
        )
        .join('\n\n') +
        '\n\nMerge with merge_foods, keeping whichever the user wants. Ask ' +
        'before merging: it cannot be undone.',
    );
  }

  if (name === 'merge_foods') {
    const parsed = mergeArgs.safeParse(args ?? {});
    if (!parsed.success)
      return text(`Invalid arguments: ${parsed.error.message}`, true);
    const result = await mergeFoods(
      db,
      owner.id,
      parsed.data.sourceId,
      parsed.data.targetId,
    );
    if (typeof result === 'string') return text(MERGE_REFUSALS[result], true);
    return text(
      `Merged. ${result.moved} ${result.moved === 1 ? 'entry' : 'entries'} ` +
        'now point at the food you kept, carrying the same numbers they ' +
        'were logged with.',
    );
  }

  if (name === 'get_goals') {
    const parsed = getGoalsArgs.safeParse(args ?? {});
    if (!parsed.success)
      return text(`Invalid arguments: ${parsed.error.message}`, true);
    const date = parsed.data.date ?? toDateKey();
    const row = await goalOn(db, owner.id, date);
    if (!row) return text(`No goals were set on ${date}.`);
    const goal = goalOf(row);
    return text(
      `Goals on ${date} (in force since ${goal.effectiveFrom}): ${describeGoals(goal.targets)}.`,
    );
  }

  if (name === 'set_goals') {
    const parsed = setGoalsArgs.safeParse(args ?? {});
    if (!parsed.success)
      return text(`Invalid arguments: ${parsed.error.message}`, true);
    const today = toDateKey();
    const current = await goalOn(db, owner.id, today);
    const next = applyGoalChanges(
      current ? orderTargets(current.targets) : {},
      parsed.data.goals,
    );
    if (typeof next === 'string') return text(`${next} Nothing was changed.`, true);
    // Append-only: a new row from today, or today's row edited again.
    await db
      .insert(goals)
      .values({ userId: owner.id, effectiveFrom: today, targets: next, origin: owner.origin })
      .onConflictDoUpdate({
        target: [goals.userId, goals.effectiveFrom],
        set: { targets: next, origin: owner.origin },
      });
    return text(
      `Goals from ${today} on: ${describeGoals(next)}. Earlier days keep the goals they had.`,
    );
  }

  if (name === 'set_day_note') {
    const parsed = setDayNoteArgs.safeParse(args ?? {});
    if (!parsed.success)
      return text(`Invalid arguments: ${parsed.error.message}`, true);
    const date = parsed.data.date ?? toDateKey();
    const history = await readsHistory(db, owner.id);
    if (!isEditableDay(date, history)) return text(refuseDay(date, history), true);
    const res = await setDayNote(db, owner.id, date, parsed.data.note, owner.origin);
    return text(
      res.note ? `Saved note for ${date}: ${res.note}` : `Cleared note for ${date}.`,
    );
  }

  if (name === 'move_entry' || name === 'delete_entry') {
    const parsed =
      name === 'move_entry'
        ? moveArgs.safeParse(args ?? {})
        : deleteArgs.safeParse(args ?? {});
    if (!parsed.success)
      return text(`Invalid arguments: ${parsed.error.message}`, true);
    const a = parsed.data;

    // Scoped to the owner as well as the id: a token must not be able to
    // reach a row by guessing at a uuid from another account.
    const [row] = await db
      .select({ entry: logEntries, food: foods, slot: mealSlots })
      .from(logEntries)
      .innerJoin(foods, eq(foods.id, logEntries.foodId))
      .innerJoin(mealSlots, eq(mealSlots.id, logEntries.slotId))
      .where(and(eq(logEntries.id, a.entryId), eq(logEntries.userId, owner.id)))
      .limit(1);

    if (!row) return text(`No entry with id ${a.entryId}. Try get_day.`, true);
    const history = await readsHistory(db, owner.id);
    // Where it is now has to be in range too, or an old day could be emptied
    // one entry at a time without ever naming its date.
    if (!isEditableDay(row.entry.loggedOn, history)) {
      return text(refuseDay(row.entry.loggedOn, history), true);
    }

    if (name === 'delete_entry') {
      await deleteEntry(db, owner.id, a.entryId);
      return text(
        `Removed ${row.entry.grams}g of ${row.food.name} from ` +
          `${row.slot.slug ?? row.slot.name} on ${row.entry.loggedOn}.`,
      );
    }

    const move = a as z.infer<typeof moveArgs>;
    const loggedOn = move.date ?? row.entry.loggedOn;
    if (!isEditableDay(loggedOn, history)) return text(refuseDay(loggedOn, history), true);

    let nextSlot = row.slot;
    if (move.meal) {
      const resolved = await resolveSlot(db, owner.id, { meal: move.meal });
      if (!resolved) {
        const slots = await listMealSlots(db, owner.id);
        return text(
          `No meal slot matching "${move.meal}". Active slots: ${slots.map((s) => s.name).join(', ')}.`,
          true,
        );
      }
      nextSlot = resolved;
    }
    const grams = move.grams ?? row.entry.grams;
    const status = move.status ?? row.entry.status;
    const gramsEstimated =
      move.gramsEstimated ?? (grams === row.entry.grams && row.entry.gramsEstimated);
    // Re-snapshotted from the food when the amount changes, the same as the
    // app does, so a corrected amount carries corrected nutrients rather than
    // the old ones scaled. A move alone keeps what it was logged with.
    const snapshot = grams !== row.entry.grams ? snapshotFor(row.food, grams) : null;

    await db
      .update(logEntries)
      .set({
        loggedOn,
        slotId: nextSlot.id,
        status,
        grams,
        gramsEstimated,
        ...(move.eatenAt ? { eatenAt: new Date(move.eatenAt) } : {}),
        ...(move.note !== undefined ? { note: normalizeNote(move.note) } : {}),
        ...snapshot,
      })
      .where(eq(logEntries.id, a.entryId));

    return text(
      `${row.food.name} is now ${describeGrams(grams, gramsEstimated)} in ${nextSlot.slug ?? nextSlot.name} on ${loggedOn}: ` +
        `${describeMacros(snapshot ?? row.entry)}.`,
    );
  }

  return text(`Unknown tool: ${name}`, true);
}

/**
 * Access tokens are 43-character base64url; secret phrases are words a person
 * chose. The distinction only decides whether a failure counts as a guess.
 */
const looksLikeOAuthToken = (value: string): boolean =>
  /^[A-Za-z0-9_-]{43}$/.test(value);

/* --------------------------------------------------------------- handler --- */

export const mcpRoutes: FastifyPluginAsync<AppDeps> = async (app, deps) => {
  const { db } = deps;

  // The spec's GET is for server-initiated messages over SSE. Nothing here
  // pushes, so 405 with Allow: POST is the spec-compliant answer.
  app.get('/mcp', async (_req, reply) =>
    reply.status(405).header('allow', 'POST').send(),
  );

  // Session termination in Streamable HTTP: we are stateless, so acknowledge cleanly.
  app.delete('/mcp', async (_req, reply) => reply.status(204).send());

  // The secret is a memorable phrase, so wrong guesses -- not request volume
  // -- are the threat. Fastify's limiter keys on the address, which is the
  // right key for a flood but the wrong one for guessing: behind a reverse
  // proxy every client shares an address. The guessing budget is enforced
  // separately, below, and counts only failures.
  const attempts = new AttemptLimiter();
  const mcpUrl = `${deps.env.PUBLIC_URL}/mcp`;
  const resourceMetadataUrl = `${deps.env.PUBLIC_URL}/.well-known/oauth-protected-resource`;

  app.post(
    '/mcp',
    { config: { rateLimit: { max: 240, timeWindow: '1 minute' } } },
    async (req: FastifyRequest, reply: FastifyReply) => {
      const header = req.headers.authorization ?? '';
      const presented = header.startsWith('Bearer ') ? header.slice(7).trim() : '';

      // Two ways in. An OAuth access token is what Claude's connector flow
      // produces and is checked first because it is the common case and the
      // cheaper lookup; a secret phrase is the manual route, for Claude Code
      // and scripts. Both land on the same owner.
      let owner: TokenOwner | null = null;
      if (presented) {
        const bearer = await resolveAccessToken(db, presented, mcpUrl);
        owner = bearer
          ? {
              id: bearer.id,
              email: bearer.email,
              displayName: bearer.displayName,
              tokenId: bearer.tokenId,
              origin: originFromClientName(bearer.clientName),
              scopes: bearer.scopes,
            }
          : await resolveToken(db, presented);
      }

      if (!owner) {
        // Unauthenticated POST /mcp probes (RFC 9728 OAuth discovery, Index /
        // Watchdog health checks) present no credentials and must never burn
        // the passphrase-guessing budget or get locked out with 429.
        if (presented) {
          const ip = clientIp(req);
          if (attempts.blocked(ip)) {
            return reply
              .status(429)
              .header('retry-after', String(attempts.retryAfter(ip)))
              .send({ error: 'Too many failed attempts. Try again later.' });
          }
          // Only a wrong phrase counts against the guessing budget. An expired
          // access token is an ordinary event -- Claude refreshes reactively on
          // a 401 -- and must never push anyone towards a lockout.
          if (!looksLikeOAuthToken(presented)) attempts.fail(ip);
          req.log.warn({ ip }, 'mcp auth failed');
        }
        return (
          reply
            .status(401)
            // RFC 9728: this pointer is how a client discovers where to sign
            // in. Without it Claude has nothing to go on and falls back to
            // guessing well-known paths.
            .header(
              'www-authenticate',
              `Bearer realm="eats", ` +
                `resource_metadata="${resourceMetadataUrl}", ` +
                `scope="${RESOURCE_SCOPES.join(' ')}"`,
            )
            .send({ error: 'Authorization required.' })
        );
      }

      const body = req.body;
      if (typeof body !== 'object' || body === null) {
        return reply
          .status(400)
          .send(rpcError(null, JSONRPC_PARSE_ERROR, 'Parse error'));
      }

      const message = body as {
        jsonrpc?: string;
        id?: Id;
        method?: string;
        params?: unknown;
      };

      // Absent means the pre-header protocol version, which is still supported.
      // Never reject initialize on an unknown header version: initialize is where
      // version negotiation happens per the MCP spec.
      const version = req.headers['mcp-protocol-version'];
      if (
        message.method !== 'initialize' &&
        typeof version === 'string' &&
        !SUPPORTED_VERSIONS.has(version)
      ) {
        return reply.status(400).send({ error: `Unsupported MCP version ${version}.` });
      }

      // No id means a notification or a response: acknowledge, return nothing.
      if (message.id === undefined) return reply.status(202).send();

      const id = message.id ?? null;
      if (message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
        return rpcError(id, JSONRPC_INVALID_REQUEST, 'Invalid Request');
      }

      try {
        switch (message.method) {
          case 'initialize': {
            const asked = (message.params as { protocolVersion?: string } | undefined)
              ?.protocolVersion;
            return rpcResult(id, {
              // Echo the client's version when we speak it, else offer ours.
              protocolVersion:
                asked && SUPPORTED_VERSIONS.has(asked) ? asked : PROTOCOL_VERSION,
              capabilities: { tools: { listChanged: false } },
              serverInfo: { name: 'body-tracker', title: 'Body Tracker', version: '1.0.0' },
              instructions:
                `Food and macro tracking for ${owner.displayName}. Amounts ` +
                'are always grams.\n\n' +
                'First decide what it is. A dish -- a photo of a plate, a ' +
                'restaurant meal, home cooking -- is logged once with log_dish ' +
                'and not saved: give its name, weight and the macros of the ' +
                'whole. A packaged product, a plain ingredient, or a food the ' +
                'user has saved and names goes through log_food, with values ' +
                'per 100g. If in doubt whether they would log the very same ' +
                'thing again, use log_dish.\n\n' +
                'Call search_foods before log_food, every time. Logging by ' +
                'name creates a new food, so inventing macros for something ' +
                'already in the database leaves two copies of it carrying ' +
                'different numbers. Log by foodId whenever a search finds the ' +
                'thing you mean.\n\n' +
                'Only create foods worth reusing. A food is a thing, not ' +
                'something that happened: "Tutti Frutti", not "Tutti Frutti, 3 ' +
                'bitar"; the same chocolate again, not "Choklad, påfyllning"; ' +
                'each kind in a mix as its own entry, not "Blandat godis: ...". ' +
                'Counts and sizes are grams, and the occasion is the meal.\n\n' +
                "When the user doesn't name the meal, go by when they ate, in " +
                'their local time: breakfast until 10:00, lunch 12:00-13:30, ' +
                'dinner 17:30-18:30, and any other time is snack.\n\n' +
                'grams is always the real weight eaten, guessed or not: never ' +
                '100 g standing for one whole portion.\n\n' +
                'When a food has a natural portion -- a slice, a bar, a ' +
                'glass -- give it with portions when creating the food, or ' +
                'set_portions later; the app offers portions as shortcuts.\n\n' +
                'There are two kinds of guess, marked separately. ' +
                'gramsEstimated: you judged the weight, from a photo or a ' +
                'description. estimated: you judged the per-100g values of a ' +
                'new food. A photo of a known food is usually only the first; ' +
                'a dish is usually both, so log_dish assumes both.\n\n' +
                'Conversational logging: when the user has talked a meal through ' +
                'and says to push/log it, call log_meal ONCE with exactly the ' +
                'agreed items (foodId + grams, or explicit name/grams/macros), ' +
                'no recalculation or substitution, then confirm back using the ' +
                'returned day totals. Never log before that go-ahead. Meal ' +
                'slots can be custom: use list_meal_slots. Body weight is ' +
                'available through log_weight, get_weight_trend and ' +
                'get_latest_scale_reading (pounds).\n\n' +
                'Today and yesterday can always be changed. Earlier days can be ' +
                'read and edited when the user asks about them, if they have ' +
                'allowed it in Settings.',
            });
          }

          case 'ping':
            return rpcResult(id, {});

          case 'tools/list':
            // An OAuth token only sees the tools its scopes allow.
            return rpcResult(id, {
              tools: TOOLS.filter((t) => hasScope(owner, scopeForTool(t.name))),
            });

          case 'tools/call': {
            const params = message.params as
              { name?: unknown; arguments?: unknown } | undefined;
            if (typeof params?.name !== 'string') {
              return rpcError(id, JSONRPC_INVALID_PARAMS, 'Missing tool name');
            }
            if (!TOOLS.some((t) => t.name === params.name)) {
              return rpcError(
                id,
                JSONRPC_INVALID_PARAMS,
                `Unknown tool: ${params.name}`,
              );
            }
            // Enforced here, server-side, whatever tools/list showed. RFC 6750
            // section 3.1 / MCP authorization: 403 insufficient_scope, naming
            // the scope a client would need to ask for.
            const needed = scopeForTool(params.name);
            if (!hasScope(owner, needed)) {
              req.log.warn(
                { tool: params.name, tokenId: owner.tokenId, needed },
                'mcp insufficient scope',
              );
              return reply
                .status(403)
                .header(
                  'www-authenticate',
                  `Bearer error="insufficient_scope", ` +
                    `scope="${needed}", ` +
                    `resource_metadata="${resourceMetadataUrl}"`,
                )
                .send(
                  rpcError(
                    id,
                    JSONRPC_INVALID_REQUEST,
                    `${params.name} needs the ${needed} scope, which this connection was not granted.`,
                  ),
                );
            }
            const result = await callTool(db, owner, params.name, params.arguments, {
              off: deps.off,
              usda: deps.usda,
              fatsecret: deps.fatsecret,
            });
            req.log.info(
              {
                tool: params.name,
                tokenId: owner.tokenId,
                isError: result.isError,
              },
              'mcp tool call',
            );
            return rpcResult(id, result);
          }

          default:
            return rpcError(
              id,
              JSONRPC_METHOD_NOT_FOUND,
              `Method not found: ${message.method}`,
            );
        }
      } catch (err) {
        req.log.error({ err, method: message.method }, 'mcp request failed');
        return rpcError(id, JSONRPC_INTERNAL_ERROR, 'Internal error');
      }
    },
  );
};
