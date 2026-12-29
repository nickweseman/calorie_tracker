import {
  HEALTH_METRIC_TYPES,
  ORIGINS,
  type AllergenKey,
  type FoodAttributes,
  type GoalTargets,
  type NutrientsWithNet,
} from '@eats/shared';
import { sql } from 'drizzle-orm';
import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgSequence,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

/** Whether a log entry is planned ahead or already eaten. */
export const entryStatusEnum = pgEnum('entry_status', ['planned', 'eaten']);
/** Single-day override of a default meal: skipped entirely, or materialized into custom entries. */
export const defaultOverrideModeEnum = pgEnum('default_override_mode', ['skip', 'override']);
/** Where a food's numbers came from (docs/data-model.md -> Food sources). */
export const foodSourceEnum = pgEnum('food_source', ['off', 'custom', 'usda', 'fatsecret']);
export const sexEnum = pgEnum('sex', ['male', 'female']);
/** Who wrote a row: the app, an assistant, the API, the scale listener, Apple Health, VeSync. */
export const originEnum = pgEnum('origin', ORIGINS);
/** Inbound Apple Health activity/recovery metric types. */
export const healthMetricTypeEnum = pgEnum('health_metric_type', HEALTH_METRIC_TYPES);
export const activityLevelEnum = pgEnum('activity_level', [
  'sedentary',
  'light',
  'moderate',
  'active',
  'very_active',
]);

/**
 * Emails are stored already lowercased by the auth layer, so a plain unique
 * index is enough and we avoid depending on the citext extension.
 */
export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  displayName: text('display_name').notNull(),
  sex: sexEnum('sex'),
  birthDate: date('birth_date'),
  heightCm: real('height_cm'),
  activityLevel: activityLevelEnum('activity_level'),
  /** What the weight chart projects towards. Null means no goal set. */
  targetWeightKg: real('target_weight_kg'),
  /** Open Food Facts in search: its live search, and products cached from it. */
  useOff: boolean('use_off').notNull().default(true),
  /**
   * Open Food Facts for barcode scans, separately: someone can want the
   * scanner without a shelf of foreign branded products in every search.
   */
  useOffBarcode: boolean('use_off_barcode').notNull().default(true),
  /** USDA FoodData Central in search and barcode lookups. */
  useUsda: boolean('use_usda').notNull().default(true),
  /** FatSecret (restaurant chains, branded foods) in search. */
  useFatsecret: boolean('use_fatsecret').notNull().default(true),
  /** Agents may read days before yesterday. Off until you say so. */
  agentHistory: boolean('agent_history').notNull().default(false),
  /** Default meals count as eaten automatically on today and past days (on by default). */
  defaultsAutoEaten: boolean('defaults_auto_eaten').notNull().default(true),
  /** Optional list of allergen keys to highlight/warn against on food rows & details. */
  avoidAllergens: text('avoid_allergens')
    .array()
    .$type<AllergenKey[]>()
    .notNull()
    .default(sql`'{}'::text[]`),
  /** Last time an external shortcut/client fetched GET /v1/health/export (distinct from in-app preview). */
  lastHealthExportAt: timestamp('last_health_export_at', { withTimezone: true }),
  /** Optional explicit min/max body-scale acceptance bounds in lb (null = derived from recent weights). */
  scaleMinLb: real('scale_min_lb'),
  scaleMaxLb: real('scale_max_lb'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Registration is gated on one of these. Single-use, optionally expiring. */
export const invites = pgTable('invites', {
  code: text('code').primaryKey(),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  usedBy: uuid('used_by').references(() => users.id, { onDelete: 'set null' }),
  usedAt: timestamp('used_at', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Opaque session tokens rather than JWTs: for a handful of users this is less
 * machinery than refresh-token rotation, and logging out actually logs you out.
 */
export const sessions = pgTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

/**
 * Append-only: changing your target in March must not retroactively rewrite
 * how January looked. The row in force on a given day is the latest one whose
 * effective_from is on or before it.
 */
export const goals = pgTable(
  'goals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    effectiveFrom: date('effective_from').notNull(),
    /**
     * Any nutrient: { kcal: { amount: 2415, kind: 'limit' }, proteinG: {
     * amount: 180, kind: 'target' }, ... }. Read through orderTargets, since
     * jsonb does not keep key order.
     */
    targets: jsonb('targets').$type<GoalTargets>().notNull(),
    origin: originEnum('origin').notNull().default('web'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique('goals_user_date_uq').on(t.userId, t.effectiveFrom)],
);

/**
 * Nutrition is stored per 100g for every food regardless of source, so two
 * foods are always directly comparable and scaling is one multiplication.
 */
export const foods = pgTable(
  'foods',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    source: foodSourceEnum('source').notNull(),
    /**
     * The food's id at its source, so the numbers can be traced: USDA fdcId,
     * FatSecret food_id, OFF barcode. Null for custom foods.
     */
    sourceId: text('source_id'),
    barcode: text('barcode'),
    name: text('name').notNull(),
    brand: text('brand'),
    // Per 100 g, in the canonical order (packages/shared/src/nutrients.ts).
    // The four macros are required; null in the rest means unknown, not 0.
    kcal100g: real('kcal_100g').notNull(),
    fat100g: real('fat_100g').notNull(),
    carbs100g: real('carbs_100g').notNull(),
    protein100g: real('protein_100g').notNull(),
    satFat100g: real('sat_fat_100g'),
    transFat100g: real('trans_fat_100g'),
    cholesterolMg100g: real('cholesterol_mg_100g'),
    sodiumMg100g: real('sodium_mg_100g'),
    fiber100g: real('fiber_100g'),
    sugars100g: real('sugars_100g'),
    addedSugars100g: real('added_sugars_100g'),
    sugarAlcohols100g: real('sugar_alcohols_100g'),
    allulose100g: real('allulose_100g'),
    vitaminDMcg100g: real('vitamin_d_mcg_100g'),
    calciumMg100g: real('calcium_mg_100g'),
    ironMg100g: real('iron_mg_100g'),
    potassiumMg100g: real('potassium_mg_100g'),
    alcohol100g: real('alcohol_100g'),
    /**
     * How much of the sugar alcohols net carbs subtracts: 0 none, 1 all
     * (erythritol). Net carbs = carbs - fiber - allulose - sugar alcohols x this.
     */
    sugarAlcoholFactor: real('sugar_alcohol_factor').notNull().default(0),
    /**
     * The source gave no weight for a serving (some restaurant items): the
     * per-100 g columns hold one serving's values and the food's one serving
     * is a nominal "1 serving" = 100 g. Logged by servings, never shown in grams.
     */
    gramsUnknown: boolean('grams_unknown').notNull().default(false),
    /**
     * The numbers are a guess -- a home-cooked dish, a slice of cake at
     * someone's house -- not read off a label. Shown as a mark beside the
     * name, so a guess is never mistaken for a measurement.
     */
    estimated: boolean('estimated').notNull().default(false),
    /**
     * Not a food to keep: one dish, on one log entry, that has to hang its
     * name and values on something. Never listed, searched or suggested, and
     * it goes when the last entry pointing at it does.
     */
    oneOff: boolean('one_off').notNull().default(false),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    origin: originEnum('origin').notNull().default('web'),
    /**
     * Enriched metadata (images, tri-state allergens & dietary preferences,
     * classification/categories, food form, nutrient content tags). Nullable.
     */
    attributes: jsonb('attributes').$type<FoodAttributes | null>(),
    /**
     * When this was last pulled from its source (Open Food Facts, USDA,
     * FatSecret); null for custom foods. Named for OFF, which came first.
     */
    offFetchedAt: timestamp('off_fetched_at', { withTimezone: true }),
    /**
     * Put away by its owner: out of search, recents and suggestions, but kept,
     * because past days point at it. For one-offs nobody will log again --
     * "Blandat godis: gelégodis och två chokladbitar" -- that have nothing to
     * be merged into. Only ever set on custom foods.
     */
    hiddenAt: timestamp('hidden_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('foods_source_barcode_uq').on(t.source, t.barcode),
    // Nulls are distinct, so custom foods (no source id) never collide.
    unique('foods_source_source_id_uq').on(t.source, t.sourceId),
    index('foods_name_idx').on(t.name),
  ],
);

/**
 * Shared foods (Open Food Facts) one user has put away.
 * Their own foods carry hiddenAt instead; these belong to everyone, so hiding
 * one is a fact about the user and not about the food.
 */
export const foodHides = pgTable(
  'food_hides',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    foodId: uuid('food_id')
      .notNull()
      .references(() => foods.id, { onDelete: 'cascade' }),
    hiddenAt: timestamp('hidden_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.foodId] })],
);

/** Display shortcuts ("1 slice = 28 g"); never the unit of storage. */
export const foodServings = pgTable(
  'food_servings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    foodId: uuid('food_id')
      .notNull()
      .references(() => foods.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    grams: real('grams').notNull(),
  },
  (t) => [index('food_servings_food_idx').on(t.foodId)],
);

/**
 * Barcodes linked to a food: pack sizes, regional codes, and user
 * reassignments of wrong external matches.
 *
 * Rows with `userId` set belong to that user and win before shared source rows
 * (`userId` null) or live external lookups, so reassigning a wrong USDA/OFF
 * match overrides it cleanly without mutating shared data.
 */
export const foodBarcodes = pgTable(
  'food_barcodes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    foodId: uuid('food_id')
      .notNull()
      .references(() => foods.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    /** Digits as scanned or typed. */
    barcode: text('barcode').notNull(),
    /** Leading zeros stripped (barcodeKey), so UPC-A and EAN-13 match. */
    barcodeKey: text('barcode_key').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('food_barcodes_user_key_uq').on(t.userId, t.barcodeKey),
    unique('food_barcodes_food_key_uq').on(t.foodId, t.barcodeKey),
    index('food_barcodes_key_idx').on(t.barcodeKey),
    index('food_barcodes_food_idx').on(t.foodId),
  ],
);

/**
 * Recent barcode scans per user, for one-tap re-logging from scan history.
 * One row per (user, normalized barcode), updated on each scan.
 */
export const barcodeScans = pgTable(
  'barcode_scans',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    barcode: text('barcode').notNull(),
    barcodeKey: text('barcode_key').notNull(),
    foodId: uuid('food_id').references(() => foods.id, { onDelete: 'set null' }),
    status: text('status').notNull().default('ok'),
    scannedAt: timestamp('scanned_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('barcode_scans_user_key_uq').on(t.userId, t.barcodeKey),
    index('barcode_scans_user_time_idx').on(t.userId, t.scannedAt),
  ],
);

/**
 * Customizable meal slots per user (e.g. "4 PM Meal", "Snacks", or classic
 * breakfast/lunch/dinner). Soft-deleted via archived_at so past days keep
 * their slot label and entries intact.
 */
export const mealSlots = pgTable(
  'meal_slots',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Optional stable alias ('breakfast', 'lunch', 'dinner', 'snack') for seeded slots & MCP. */
    slug: text('slug'),
    name: text('name').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    /** Optional local time anchor "HH:MM" (e.g. "16:00") for guessing the active slot & timeline. */
    defaultTime: text('default_time'),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('meal_slots_user_order_idx').on(t.userId, t.sortOrder),
    unique('meal_slots_user_slug_uq').on(t.userId, t.slug),
  ],
);

/**
 * Append-only versioned default meal per (user, slot, effective_from), just
 * like goals. A version with zero default_meal_items clears the default from
 * effective_from onward while past days keep the earlier version.
 */
export const defaultMeals = pgTable(
  'default_meals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    slotId: uuid('slot_id')
      .notNull()
      .references(() => mealSlots.id, { onDelete: 'cascade' }),
    effectiveFrom: date('effective_from').notNull(),
    origin: originEnum('origin').notNull().default('web'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('default_meals_user_slot_date_uq').on(t.userId, t.slotId, t.effectiveFrom),
    index('default_meals_user_date_idx').on(t.userId, t.effectiveFrom),
  ],
);

/**
 * Items in a default meal template, with nutrients snapshotted when saved so
 * later food edits never alter past days resolved from this default.
 */
export const defaultMealItems = pgTable(
  'default_meal_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    defaultMealId: uuid('default_meal_id')
      .notNull()
      .references(() => defaultMeals.id, { onDelete: 'cascade' }),
    foodId: uuid('food_id')
      .notNull()
      .references(() => foods.id, { onDelete: 'restrict' }),
    sortOrder: integer('sort_order').notNull().default(0),
    grams: real('grams').notNull(),
    gramsEstimated: boolean('grams_estimated').notNull().default(false),
    kcal: real('kcal').notNull(),
    fatG: real('fat_g').notNull(),
    carbsG: real('carbs_g').notNull(),
    proteinG: real('protein_g').notNull(),
    satFatG: real('sat_fat_g'),
    transFatG: real('trans_fat_g'),
    cholesterolMg: real('cholesterol_mg'),
    sodiumMg: real('sodium_mg'),
    fiberG: real('fiber_g'),
    sugarsG: real('sugars_g'),
    addedSugarsG: real('added_sugars_g'),
    sugarAlcoholsG: real('sugar_alcohols_g'),
    alluloseG: real('allulose_g'),
    vitaminDMcg: real('vitamin_d_mcg'),
    calciumMg: real('calcium_mg'),
    ironMg: real('iron_mg'),
    potassiumMg: real('potassium_mg'),
    alcoholG: real('alcohol_g'),
    netCarbsG: real('net_carbs_g').notNull().default(0),
  },
  (t) => [
    index('default_meal_items_meal_idx').on(t.defaultMealId, t.sortOrder),
    index('default_meal_items_food_idx').on(t.foodId),
  ],
);

/**
 * Reusable multi-item favorite meals (e.g. a 3-component dinner) that can be
 * logged or planned onto any slot and date(s) in one tap.
 */
export const savedMeals = pgTable(
  'saved_meals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** Optional preferred slot when applying this favorite meal. */
    defaultSlotId: uuid('default_slot_id').references(() => mealSlots.id, {
      onDelete: 'set null',
    }),
    origin: originEnum('origin').notNull().default('web'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('saved_meals_user_idx').on(t.userId)],
);

/** Items (foods + grams) belonging to a favorite meal. */
export const savedMealItems = pgTable(
  'saved_meal_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    savedMealId: uuid('saved_meal_id')
      .notNull()
      .references(() => savedMeals.id, { onDelete: 'cascade' }),
    foodId: uuid('food_id')
      .notNull()
      .references(() => foods.id, { onDelete: 'restrict' }),
    sortOrder: integer('sort_order').notNull().default(0),
    grams: real('grams').notNull(),
    gramsEstimated: boolean('grams_estimated').notNull().default(false),
    /** Optional frozen nutrient snapshot when saved (Phase 13 WS6). */
    snapshot: jsonb('snapshot').$type<NutrientsWithNet | null>(),
  },
  (t) => [
    index('saved_meal_items_meal_idx').on(t.savedMealId, t.sortOrder),
    index('saved_meal_items_food_idx').on(t.foodId),
  ],
);

/**
 * Single-day skip or override of a slot's default meal without changing the
 * default for any other day.
 */
export const defaultMealOverrides = pgTable(
  'default_meal_overrides',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    slotId: uuid('slot_id')
      .notNull()
      .references(() => mealSlots.id, { onDelete: 'cascade' }),
    date: date('date').notNull(),
    mode: defaultOverrideModeEnum('mode').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('default_meal_overrides_user_slot_date_uq').on(t.userId, t.slotId, t.date),
    index('default_meal_overrides_user_date_idx').on(t.userId, t.date),
  ],
);

/**
 * Nutrients are snapshotted at log time. If an Open Food Facts product is later
 * corrected, or you fix a typo in a custom food, history stays what it was --
 * this is the single most important decision in the schema.
 */
export const logEntries = pgTable(
  'log_entries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    foodId: uuid('food_id')
      .notNull()
      .references(() => foods.id, { onDelete: 'restrict' }),
    loggedOn: date('logged_on').notNull(),
    slotId: uuid('slot_id')
      .notNull()
      .references(() => mealSlots.id, { onDelete: 'restrict' }),
    status: entryStatusEnum('status').notNull().default('eaten'),
    grams: real('grams').notNull(),
    /**
     * The weight is a guess -- judged from a photo, say -- not read off a
     * scale. Separate from foods.estimated, which is about the food's values.
     */
    gramsEstimated: boolean('grams_estimated').notNull().default(false),
    /**
     * When it was eaten, as best anyone knows: when it was logged unless
     * corrected. Places a snack between the meals, and groups what was eaten
     * together.
     */
    eatenAt: timestamp('eaten_at', { withTimezone: true }).notNull().defaultNow(),
    // The snapshot, in the canonical order; null is unknown, as on the food.
    kcal: real('kcal').notNull(),
    fatG: real('fat_g').notNull(),
    carbsG: real('carbs_g').notNull(),
    proteinG: real('protein_g').notNull(),
    satFatG: real('sat_fat_g'),
    transFatG: real('trans_fat_g'),
    cholesterolMg: real('cholesterol_mg'),
    sodiumMg: real('sodium_mg'),
    fiberG: real('fiber_g'),
    sugarsG: real('sugars_g'),
    addedSugarsG: real('added_sugars_g'),
    sugarAlcoholsG: real('sugar_alcohols_g'),
    alluloseG: real('allulose_g'),
    vitaminDMcg: real('vitamin_d_mcg'),
    calciumMg: real('calcium_mg'),
    ironMg: real('iron_mg'),
    potassiumMg: real('potassium_mg'),
    alcoholG: real('alcohol_g'),
    /** Computed at log time with the food's sugar-alcohol factor, then frozen. */
    netCarbsG: real('net_carbs_g').notNull().default(0),
    /** Optional user note on this entry (e.g. restaurant, preparation, extra sauce). */
    note: text('note'),
    origin: originEnum('origin').notNull().default('web'),
    /** Provenance: saved meal or default meal that generated this entry, if any. */
    savedMealId: uuid('saved_meal_id').references(() => savedMeals.id, { onDelete: 'set null' }),
    defaultMealId: uuid('default_meal_id').references(() => defaultMeals.id, { onDelete: 'set null' }),
    /** Stamped true if edited after its loggedOn date (Phase 13 WS4). */
    editedAfterDay: boolean('edited_after_day').notNull().default(false),
    /**
     * Counts edits (native companion, migration 0037). Bumped by a database
     * trigger, never by application code, so no mutation path can forget it.
     * It is the HealthKit sync version.
     */
    revision: integer('revision').notNull().default(1),
    /**
     * eatenAt was not recorded: the entry went planned -> eaten without a time,
     * so its slot's default time stands in. Maintained by the same trigger.
     */
    eatenAtInferred: boolean('eaten_at_inferred').notNull().default(false),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('log_entries_user_date_idx').on(t.userId, t.loggedOn),
    index('log_entries_user_food_idx').on(t.userId, t.foodId),
  ],
);

/** Optional free-text note attached to a calendar day (one per user per date). */
export const dayNotes = pgTable(
  'day_notes',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    date: date('date').notNull(),
    note: text('note').notNull(),
    origin: originEnum('origin').notNull().default('web'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.date] })],
);

/**
 * Long-lived tokens for agents acting on your behalf -- a chat assistant
 * logging a meal, a shortcut, a script.
 *
 * Only the SHA-256 of the token is stored. Unlike a password these are
 * high-entropy random strings, so a fast hash is the right choice: there is
 * nothing to brute-force, and the lookup happens on every request.
 */
export const apiTokens = pgTable(
  'api_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Shown in settings so you can tell which agent a token belongs to. */
    name: text('name').notNull(),
    /** First word of the secret, so a list of them is recognisable. */
    hint: text('hint').notNull().default(''),
    /** argon2id: the secret is a memorable phrase, not a random token. */
    tokenHash: text('token_hash').notNull(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('api_tokens_user_idx').on(t.userId)],
);

/**
 * Foods you have touched without necessarily eating them: scanned a barcode
 * for, or created by hand. Logging is a strong signal but a narrow one -- a
 * food you looked up two minutes ago is exactly what you are about to reach
 * for, and before this it was nowhere to be found.
 *
 * One row per user and food, rewritten on each interaction rather than
 * appended, since only the most recent contact matters.
 */
export const foodViews = pgTable(
  'food_views',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    foodId: uuid('food_id')
      .notNull()
      .references(() => foods.id, { onDelete: 'cascade' }),
    viewedAt: timestamp('viewed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.foodId] }),
    index('food_views_user_time_idx').on(t.userId, t.viewedAt),
  ],
);

export const weights = pgTable(
  'weights',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    measuredOn: date('measured_on').notNull(),
    weightKg: real('weight_kg').notNull(),
    origin: originEnum('origin').notNull().default('web'),
    /** Exact timestamp of the weigh-in (used for scale readings and deduplication). */
    measuredAt: timestamp('measured_at', { withTimezone: true }).notNull().defaultNow(),
    /** Final settled reading (always true for manual entries and stored scale readings). */
    stable: boolean('stable').notNull().default(true),
    /** Bioelectrical impedance in ohms when reported by the scale (e.g. ESF-551). */
    impedanceOhm: real('impedance_ohm'),
    /** Body fat percentage when reported by the scale. */
    bodyFatPct: real('body_fat_pct'),
    /** Optional additional body-composition metrics reported by the scale. */
    bodyComposition: jsonb('body_composition').$type<Record<string, number>>(),
    /** Optional external identifier (Apple Health UUID or VeSync timestamp key) for deduplication. */
    externalId: text('external_id'),
    /** Which device heard it: phone, watch, pc or manual. Null before 0037. */
    captureSource: text('capture_source'),
    /** Counts edits; bumped by a trigger (see log_entries.revision). */
    revision: integer('revision').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('weights_user_date_time_idx').on(t.userId, t.measuredOn, t.measuredAt),
    index('weights_user_external_idx').on(t.userId, t.externalId),
  ],
);

/**
 * Inbound Apple Health activity and recovery samples (steps, active calories,
 * sleep, resting heart rate, workouts). Deduplicated per user + type + dedupeKey
 * so re-running an iOS Shortcut never creates duplicates.
 */
export const healthMetrics = pgTable(
  'health_metrics',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    metricType: healthMetricTypeEnum('metric_type').notNull(),
    measuredOn: date('measured_on').notNull(),
    measuredAt: timestamp('measured_at', { withTimezone: true }).notNull().defaultNow(),
    value: real('value').notNull(),
    unit: text('unit').notNull(),
    /** External sample ID when provided, else `${metricType}:${measuredOn}` for daily rollups. */
    dedupeKey: text('dedupe_key').notNull(),
    externalId: text('external_id'),
    sourceName: text('source_name'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>(),
    origin: originEnum('origin').notNull().default('api'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('health_metrics_user_type_key_uq').on(t.userId, t.metricType, t.dedupeKey),
    index('health_metrics_user_date_idx').on(t.userId, t.measuredOn),
  ],
);

/**
 * App-only waist circumference and caliper skinfold measurements (Phase 12).
 * Never exported to or imported from Apple Health. Waist is stored in cm
 * (entered/displayed in inches); raw skinfold mm per site is stored alongside
 * the computed body-fat % so estimates can always be recomputed.
 */
export const biometrics = pgTable(
  'biometrics',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    measuredOn: date('measured_on').notNull(),
    measuredAt: timestamp('measured_at', { withTimezone: true }).notNull().defaultNow(),
    /** Waist circumference in cm (entered/displayed in inches). */
    waistCm: real('waist_cm'),
    /** 'suprailiac_1' (1-site suprailiac) or 'jp3_men' (Jackson-Pollock 3-site men). */
    caliperMethod: text('caliper_method'),
    caliperSuprailiacMm: real('caliper_suprailiac_mm'),
    caliperChestMm: real('caliper_chest_mm'),
    caliperAbdomenMm: real('caliper_abdomen_mm'),
    caliperThighMm: real('caliper_thigh_mm'),
    /** Body fat % derived from raw skinfolds (never averaged with scale BIA). */
    caliperBodyFatPct: real('caliper_body_fat_pct'),
    note: text('note'),
    origin: originEnum('origin').notNull().default('web'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('biometrics_user_date_uq').on(t.userId, t.measuredOn),
    index('biometrics_user_date_idx').on(t.userId, t.measuredOn),
  ],
);

/*
 * OAuth 2.1, so Claude and other MCP clients can connect by URL alone.
 * Eats is both the resource server and its own authorization server; the
 * consent screen reuses the ordinary session cookie, which is what makes
 * "paste the URL" work -- you are already signed in when you land on it.
 */

export const oauthClients = pgTable('oauth_clients', {
  /** Issued by dynamic client registration; the public `client_id`. */
  id: uuid('id').primaryKey().defaultRandom(),
  clientName: text('client_name').notNull(),
  /** Matched exactly at /authorize, per OAuth 2.1. */
  redirectUris: text('redirect_uris').array().notNull(),
  /**
   * SHA-256 of the client secret, for a client that registered with
   * client_secret_post / client_secret_basic. Null for a public (PKCE-only)
   * client, which is what Claude and Gemini register as.
   */
  clientSecretHash: text('client_secret_hash'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const oauthCodes = pgTable(
  'oauth_codes',
  {
    /** The authorization code itself, hashed. */
    codeHash: text('code_hash').primaryKey(),
    clientId: uuid('client_id')
      .notNull()
      .references(() => oauthClients.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    redirectUri: text('redirect_uri').notNull(),
    /** PKCE S256 challenge; plain is not accepted. */
    codeChallenge: text('code_challenge').notNull(),
    scope: text('scope').notNull(),
    /** RFC 8707 audience, bound here and copied onto the token. */
    resource: text('resource').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    /** Set on first redemption: a replayed code must be refused. */
    usedAt: timestamp('used_at', { withTimezone: true }),
  },
  (t) => [index('oauth_codes_expiry_idx').on(t.expiresAt)],
);

export const oauthTokens = pgTable(
  'oauth_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clientId: uuid('client_id')
      .notNull()
      .references(() => oauthClients.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    accessTokenHash: text('access_token_hash').notNull().unique(),
    /** Rotated on every refresh, so a stolen one is usable at most once. */
    refreshTokenHash: text('refresh_token_hash').unique(),
    /**
     * Every token descended from one consent shares a family. Presenting a
     * refresh token that was already rotated revokes the whole family.
     */
    familyId: uuid('family_id').notNull().defaultRandom(),
    scope: text('scope').notNull(),
    resource: text('resource').notNull(),
    accessExpiresAt: timestamp('access_expires_at', { withTimezone: true }).notNull(),
    refreshExpiresAt: timestamp('refresh_expires_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('oauth_tokens_user_idx').on(t.userId),
    index('oauth_tokens_family_idx').on(t.familyId),
  ],
);

/**
 * User-uploaded food icon thumbnails (Phase 13 WS1). Stored as small resized
 * base64 data in Postgres so nightly pg_dump backups include them automatically.
 */
export const foodPhotos = pgTable('food_photos', {
  foodId: uuid('food_id')
    .primaryKey()
    .references(() => foods.id, { onDelete: 'cascade' }),
  mime: text('mime').notNull(),
  dataBase64: text('data_base64').notNull(),
  /** Non-destructive original upload retained for re-cropping (Phase 15 WS2). */
  originalMime: text('original_mime'),
  originalDataBase64: text('original_data_base64'),
  /** True when uploaded or explicitly picked by the user; auto-cache never overwrites. */
  isManual: boolean('is_manual').notNull().default(false),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Per-user food preferences (Phase 14 WS2 & WS3):
 *  - displayName: overrides the displayed name everywhere (source name retained & searchable).
 *  - pinnedOrder: non-null pins the food to the fixed staples grid at top of Add.
 *  - iconOverride: explicit icon selection ('photo' | 'generic:<slug>' | 'url:<url>').
 *  - curatedAt: stamped when polished in the curation queue for resumable progress.
 */
export const userFoodPrefs = pgTable(
  'user_food_prefs',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    foodId: uuid('food_id')
      .notNull()
      .references(() => foods.id, { onDelete: 'cascade' }),
    displayName: text('display_name'),
    pinnedOrder: integer('pinned_order'),
    iconOverride: text('icon_override'),
    curatedAt: timestamp('curated_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.foodId] }),
    index('user_food_prefs_pinned_idx').on(t.userId, t.pinnedOrder),
  ],
);

/**
 * Client-supplied idempotency keys for mutating endpoints (Phase 13 WS2) so
 * retries after timeouts never duplicate log entries, copies, or applies.
 */
export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    statusCode: integer('status_code').notNull(),
    response: jsonb('response').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.key] }),
    index('idempotency_keys_created_idx').on(t.createdAt),
  ],
);

/**
 * Queue of new-food candidates from voice notes (iOS Shortcut or skipped in-app)
 * awaiting user approval before creating the food and logging the entry.
 */
export const voicePendingApprovals = pgTable(
  'voice_pending_approvals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    groupId: uuid('group_id').notNull(),
    transcript: text('transcript').notNull(),
    loggedOn: text('logged_on').notNull(),
    slotId: uuid('slot_id')
      .notNull()
      .references(() => mealSlots.id, { onDelete: 'cascade' }),
    spokenQuery: text('spoken_query').notNull(),
    grams: real('grams').notNull(),
    quantity: real('quantity').notNull(),
    unit: text('unit').notNull(),
    qualifier: text('qualifier'),
    externalSource: text('external_source').notNull(),
    externalSourceId: text('external_source_id').notNull(),
    candidateName: text('candidate_name').notNull(),
    candidateBrand: text('candidate_brand'),
    candidateKcal100g: real('candidate_kcal_100g'),
    candidateSummary: text('candidate_summary'),
    gramsUnknown: boolean('grams_unknown').notNull().default(false),
    origin: originEnum('origin').notNull().default('api'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('voice_pending_user_created_idx').on(t.userId, t.createdAt)],
);

export interface StoredPackshotCandidate {
  url: string;
  matchedName: string;
  byUpc: boolean;
  isWalmart: boolean;
  sourceLabel: string;
}

/**
 * Long-term server-side cache for UPCitemdb / Walmart pack-shot candidates
 * (Phase 15 follow-up, Nick approved 2026-12-16).
 *
 * Successful hits are cached long-term (30 days) per food/barcode so Polish
 * opens instantly and trial API volume stays tiny; empty/failed lookups expire
 * quickly (5 minutes) so retries happen automatically.
 */
export const packshotCache = pgTable(
  'packshot_cache',
  {
    cacheKey: text('cache_key').primaryKey(),
    candidates: jsonb('candidates').$type<StoredPackshotCandidate[]>().notNull().default([]),
    isHit: boolean('is_hit').notNull().default(false),
    fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [index('packshot_cache_expires_idx').on(t.expiresAt)],
);

/* --------------------------------------------------- native companion app --- */
/*
 * Migration 0037. Everything below is inert until NATIVE_ENABLED is set and a
 * phone is paired: the triggers on log_entries and weights look for a
 * native_accounts row before queueing anything. Rollback:
 * src/db/rollback/0037_native_companion.down.sql.
 */

/** Per-user state of the native companion. A row appears at first pairing. */
export const nativeAccounts = pgTable('native_accounts', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  /** Entries and weigh-ins from this day on go to HealthKit. Null: writes off. */
  healthFrom: date('health_from'),
  /** One-writer diagnostic: unknown | writers_found | none_found | cannot_see. */
  writerState: text('writer_state').notNull().default('unknown'),
  /** The other sources the phone saw, as it named them. */
  writers: jsonb('writers').$type<NativeWriter[]>().notNull().default([]),
  /** Nick accepted what the diagnostic said (including not being able to see). */
  writerAcceptedAt: timestamp('writer_accepted_at', { withTimezone: true }),
  /** VeSync switches ticked off at cutover. */
  checklist: jsonb('checklist').$type<Record<string, string>>().notNull().default({}),
  /** Opt-in HealthKit types, all off by default: waist, sugar, sodium. */
  optionalWrites: jsonb('optional_writes').$type<string[]>().notNull().default([]),
  /** Health types Nick vetoed for upload; an empty list uploads them all. */
  uploadVeto: jsonb('upload_veto').$type<string[]>().notNull().default([]),
  /** Half-width of the plausibility band around the recent median, in lb. */
  bandLb: real('band_lb').notNull().default(7),
  /** Readings outside the outer household band, which are never stored. */
  outOfBandCount: integer('out_of_band_count').notNull().default(0),
  outOfBandAt: timestamp('out_of_band_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export interface NativeWriter {
  name: string;
  bundleId: string;
  types: string[];
}

/** One-time pairing codes. Only the hash is kept. */
export const nativePairings = pgTable(
  'native_pairings',
  {
    codeHash: text('code_hash').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('native_pairings_user_idx').on(t.userId)],
);

/**
 * A paired phone and its two credentials, hashed. The device token is the
 * least-privilege one the widget and share extensions share; the UI token
 * stays in the app and carries the bundled web screens.
 */
export const nativeDevices = pgTable(
  'native_devices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    deviceTokenHash: text('device_token_hash').notNull().unique(),
    uiTokenHash: text('ui_token_hash').notNull().unique(),
    appVersion: text('app_version'),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('native_devices_user_idx').on(t.userId)],
);

/** Every outbox event ever answered, so a retry gets the same answer. */
export const nativeAppliedOps = pgTable(
  'native_applied_ops',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    eventId: uuid('event_id').notNull(),
    deviceId: uuid('device_id').references(() => nativeDevices.id, { onDelete: 'set null' }),
    kind: text('kind').notNull(),
    /** applied | conflict | rejected | cancelled */
    status: text('status').notNull(),
    result: jsonb('result').$type<Record<string, unknown>>().notNull().default({}),
    /** Kept for scale readings only: the raw event behind a deduplicated row. */
    payload: jsonb('payload').$type<Record<string, unknown>>(),
    capturedAt: timestamp('captured_at', { withTimezone: true }).notNull(),
    appliedAt: timestamp('applied_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.eventId] }),
    index('native_applied_ops_applied_idx').on(t.userId, t.appliedAt),
  ],
);

/**
 * Readings held back from the log: outside the plausibility band (deleted
 * after 7 days unclaimed) or implausibly low (kept until confirmed).
 */
export const scaleQuarantine = pgTable(
  'scale_quarantine',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** out_of_band | low_guard */
    reason: text('reason').notNull(),
    weightKg: real('weight_kg').notNull(),
    impedanceOhm: real('impedance_ohm'),
    measuredOn: date('measured_on').notNull(),
    measuredAt: timestamp('measured_at', { withTimezone: true }).notNull(),
    captureSource: text('capture_source'),
    /** Null never expires. */
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('scale_quarantine_user_idx').on(t.userId, t.measuredAt),
    index('scale_quarantine_expires_idx').on(t.expiresAt),
  ],
);

/** Imported weights that were deleted, so a re-scan of Health skips them. */
export const weightTombstones = pgTable(
  'weight_tombstones',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    externalId: text('external_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.externalId] })],
);

/**
 * What HealthKit still has to be told. One row per entry: a later change
 * replaces an earlier one, since only the newest revision matters.
 */
export const healthkitOps = pgTable(
  'healthkit_ops',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** entry | weight | default (a default meal eaten without rows of its own) | waist */
    entityKind: text('entity_kind').notNull(),
    entityId: uuid('entity_id').notNull(),
    revision: integer('revision').notNull(),
    /** write | delete */
    op: text('op').notNull(),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    queuedAt: timestamp('queued_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.entityKind, t.entityId] }),
    index('healthkit_ops_queue_idx').on(t.userId, t.queuedAt),
  ],
);

/** What HealthKit was last known to hold for each entry. */
export const healthkitLedger = pgTable(
  'healthkit_ledger',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    entityKind: text('entity_kind').notNull(),
    entityId: uuid('entity_id').notNull(),
    revision: integer('revision').notNull(),
    /** written | deleted | deleted_externally */
    state: text('state').notNull(),
    types: jsonb('types').$type<string[]>().notNull().default([]),
    /** Nutrients the entry does not know, so Health is short of them. */
    partial: jsonb('partial').$type<string[]>().notNull().default([]),
    measuredOn: date('measured_on'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.entityKind, t.entityId] }),
    index('healthkit_ledger_day_idx').on(t.userId, t.measuredOn),
  ],
);

/**
 * Things HealthKit should hold that no trigger watches, versioned here by
 * comparing what they say now with what they said last time: default meals
 * counted as eaten (which have no log_entries row) and, when opted in, waist.
 */
export const healthkitDerived = pgTable(
  'healthkit_derived',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** default | waist */
    entityKind: text('entity_kind').notNull(),
    entityId: uuid('entity_id').notNull(),
    date: date('date').notNull(),
    revision: integer('revision').notNull().default(1),
    /** Null once it no longer counts. */
    snapshot: jsonb('snapshot').$type<Record<string, number | string | null> | null>(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.entityKind, t.entityId] }),
    index('healthkit_derived_day_idx').on(t.userId, t.date),
  ],
);

/** Orders snapshots by the server's own count, never by a clock. */
export const nativeCursor = pgSequence('native_cursor_seq');
