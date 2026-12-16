# Data model

The rules every change must keep. SPEC.md → "Data model and rules" is the source; this file records how
the code implements them. Read it before touching the schema, nutrition math, food sources or goals.

Base: eats (Drizzle + Postgres, `apps/api/src/db/schema.ts`; migrations in `apps/api/src/db/migrations`,
generated with `npm run db:generate` after editing the schema, applied with `npm run db:migrate` and on
every server start).

## Nutrients (Phase 2)

One canonical list lives in `packages/shared/src/nutrients.ts` and drives the schema columns, the zod
schemas, the UI and the MCP output. **Order is fixed: calories, fat, carbs, protein first**, then the rest
of the US Nutrition Facts set:

| key | unit | column (foods, per 100 g) | snapshot (log_entries) | notes |
| --- | --- | --- | --- | --- |
| `kcal` | kcal | `kcal_100g` (not null) | `kcal` | |
| `fatG` | g | `fat_100g` (not null) | `fat_g` | |
| `carbsG` | g | `carbs_100g` (not null) | `carbs_g` | total carbohydrate |
| `proteinG` | g | `protein_100g` (not null) | `protein_g` | |
| `satFatG` | g | `sat_fat_100g` | `sat_fat_g` | |
| `transFatG` | g | `trans_fat_100g` | `trans_fat_g` | |
| `cholesterolMg` | mg | `cholesterol_mg_100g` | `cholesterol_mg` | |
| `sodiumMg` | mg | `sodium_mg_100g` | `sodium_mg` | |
| `fiberG` | g | `fiber_100g` | `fiber_g` | |
| `sugarsG` | g | `sugars_100g` | `sugars_g` | total sugars |
| `addedSugarsG` | g | `added_sugars_100g` | `added_sugars_g` | |
| `sugarAlcoholsG` | g | `sugar_alcohols_100g` | `sugar_alcohols_g` | |
| `alluloseG` | g | `allulose_100g` | `allulose_g` | Nick uses allulose |
| `vitaminDMcg` | mcg | `vitamin_d_mcg_100g` | `vitamin_d_mcg` | |
| `calciumMg` | mg | `calcium_mg_100g` | `calcium_mg` | |
| `ironMg` | mg | `iron_mg_100g` | `iron_mg` | |
| `potassiumMg` | mg | `potassium_mg_100g` | `potassium_mg` | |
| `alcoholG` | g | `alcohol_100g` | `alcohol_g` | 7 kcal/g (USDA 221, OFF `alcohol_100g`) |
| `netCarbsG` | g | derived | `net_carbs_g` | see below |

- The four macros are required. Every other nutrient is **nullable: null means unknown**, never 0, so a
  day's total of a nutrient says how many entries lacked it.
- Final list still an open question (SPEC: "checked against VeSync's 19"); adding one = a row here, a
  column pair, a migration.

### Net carbs & label calories (single currency)
`net = carbs − fiber − allulose − sugarAlcohols × sugarAlcoholFactor`, floored at 0; unknown fiber,
allulose or sugar alcohols count as 0. `foods.sugar_alcohol_factor` (real, default 0 = not subtracted;
1 = fully subtracted, e.g. erythritol) is the spec's optional per-food factor. Net carbs is computed at
log time and **snapshotted** (`log_entries.net_carbs_g`) like every other nutrient, so changing a
food's factor never rewrites history.

**Label calories (Phase 13 WS3, decided 2026-12-15):** fiber adjustment was removed. Counted calories
are label calories everywhere (`snapshotNutrients`, `log_dish`, defaults, favorites, MCP) so all logging
paths agree with Nutrition Facts labels and VeSync history. Entry kcal is kept at 0.1 precision
internally and rounded only on display.

## Food sources

`food_source` enum: `custom` (Nick's own), `fatsecret`, `usda`, `off`. The Swedish `slv` source is
removed. Search ranks in that order (own → FatSecret → USDA → OFF; SPEC → Approved decisions).
Barcode lookup follows the locked Phase 11 order: **own → FatSecret → USDA Branded GTIN → Open Food Facts**
(with `FATSECRET_PREMIER=false` or missing `barcode` scope degrading cleanly to own → USDA → OFF). Each food
records `source` and `source_id` (USDA fdcId, FatSecret food_id, OFF barcode; null for custom) so
numbers can be traced; unique on (source, source_id). External results are cached as foods when
logged or opened, so repeats never hit the network.

### Enriched food attributes (Phase 11, `0026_fatsecret_premier`)
- `foods.attributes` (nullable `jsonb`): optional metadata populated from FatSecret Premier responses
  when present: `images` (`thumb`/`medium`/`large` URLs), `allergens` (10 FatSecret allergens,
  strictly tri-state: `'yes' | 'no' | 'unknown'`; missing is always `'unknown'`, never safe),
  `preferences` (`vegetarian`/`vegan`, tri-state), `categories` (classification hierarchy /
  sub-categories), `foodForm` (`solid | liquid | beverage`), and `nutrientTags` (FatSecret's own
  threshold tags).
- `users.avoid_allergens` (`text[]`, default `{}`): optional per-user allergen watch list that
  highlights confirmed matches and unverified/unknown foods.

### Per-user food preferences & manual curation (Phase 14, `0031_phase14_curation_and_pins`)
- `user_food_prefs` (PK `(user_id, food_id)`): stores per-user `display_name` (overrides displayed name
  everywhere while keeping `foods.name` intact, searchable, and safe across external macro refreshes),
  `pinned_order` (nullable integer for fixed-position Pinned staples grid), `icon_override` (`photo` |
  `generic:<slug>` | `url:<url>` | null for auto), and `curated_at` (resumable `/curation` progress).
- `food_photos.is_manual` (boolean): marks user-uploaded or explicitly selected icons so automatic icon
  caching never overwrites manual choices. `PATCH /api/foods/:id/prefs` supports optional `photoDataUrl`
  to commit photo upload and preference updates atomically in one transaction.

### Barcodes and scan history (Phase 3)
`food_barcodes` holds one or more barcodes per food (pack sizes, regional codes), normalized by
`barcode_key` (leading zeros stripped so UPC-A and EAN-13 match). Rows with `user_id` set belong to
that user and win before shared source rows (`user_id` null) or live USDA/OFF lookups, so reassigning
a wrong match (`PUT /api/foods/barcode/:code`) overrides it cleanly without mutating shared data.
`foods.barcode` stays synced to the primary barcode. `barcode_scans` keeps one row per
`(user_id, barcode_key)` for recent scan history.

How the code does it (2026-12-13): clients in `apps/api/src/lib/usda.ts` and `fatsecret.ts`, joined
up in `lib/sources.ts` (search, opening a hit, barcode order) for both REST and MCP.
- `foods.source_id` with a unique (source, source_id) constraint (nulls are distinct, so custom foods
  never collide); OFF rows carry their barcode there, backfilled by migration 0018.
- USDA: nutrients by nutrient number, per 100 g (Branded included); energy 208, else Atwater 958/957;
  vitamin D 328 (mcg), else 324 (IU / 40). The Branded label serving (g or ml) and FNDDS/SR portions
  become servings. Barcodes: exact gtinUpc match, tried as scanned and as 12/13/14 digits. A GTIN that
  USDA files under two fdcIds is kept on the first row only (barcodes stay unique per source).
- FatSecret Premier Free (scopes `basic premier barcode`; `FATSECRET_PREMIER=true` by default,
  auto-degrading to `basic` on 400 `invalid_scope` or runtime error 14): uses REST `foods/search/v6`,
  `food/v6`, `food/barcode/find-by-id/v3` (GTIN-13), and `food/autocomplete/v2`, with Basic fallback to
  `foods.search` + `food.get.v4`. Calcium, iron, sodium, cholesterol, potassium in mg and vitamin D in
  mcg. A metric serving of g, ml (as g) or oz (28.35 g) gives per 100 g; error 21 (IP not on the key's
  allowlist) warns once and leaves FatSecret out of search. Attribution ("Powered by fatsecret") is shown
  on every FatSecret surface.
- Caching (Phase 11 note): searches and autocomplete are cached in memory ~10 minutes per query; barcode
  misses ~5 minutes; foods opened are cached as rows and refreshed after 30 days. These intervals are kept
  unchanged until written confirmation from FatSecret of custom Premier Free storage permissions.
- Per-user toggles `use_usda`, `use_fatsecret` (Settings → Food sources), like `use_off`.

### Foods with no gram weight (restaurant items)
FatSecret Basic covers the chains (checked 2026-12-13: Chick-fil-A, McDonald's, Chipotle, Taco Bell all
found with full labels: sodium, fiber, sugars, added sugars, cholesterol), but some items give only
"1 serving" with no metric weight (the Big Mac did; the Chick-fil-A sandwich said 183 g). Such a food is
stored with `grams_unknown = true` and a **nominal 100 g serving**: its per-100 g columns hold the
per-serving values and its one serving is "1 serving = 100 g". The UI logs it by servings and shows
"1 serving", never grams; MCP output says the weight is unknown. When a metric weight exists, the food
is stored normally (per-serving values scaled to per 100 g) with that serving added.

## Log entries

- Snapshot every nutrient at logging time (the most important rule; eats' own comment says so).
- `slot_id`: references `meal_slots` (user-customizable meal slots; seeded on registration with
  Breakfast, Lunch, Dinner, Snacks, and freely renamed, reordered, added, or archived — archiving
  preserves past days).
- `status`: `planned` or `eaten` (`entry_status` enum, default `eaten`; future-date logs default to
  `planned`). Planned entries count toward the day's planned totals immediately on any date.
- `origin`: `web`, `claude`, `gemini`, `muse`, `api`, `scale`, `apple_health`, `vesync` (enum `origin`). Also on `foods`,
  `goals`, `default_meals`, `day_notes`, `weights`, and `health_metrics`. MCP writes take it from the OAuth client name or API token name.
- `note`: optional nullable free-text note on `log_entries` (trimmed, blank normalized to null).
- `day_notes`: optional free-text note per `(user_id, date)` (one per user per calendar day, with `origin`
  and `updated_at`; saving blank/null removes the row; migration `0024_notes`).

## Default meals (Phase 4)

- `default_meals` is append-only per `(user_id, slot_id, effective_from)`, matching `goals`. Its items
  live in `default_meal_items` with full nutrient snapshots frozen when saved, so later food edits
  never rewrite history. An empty version (`0` items) turns a default off from `effective_from` forward.
- Defaults are resolved virtually on read (`resolveDay`, `daySummariesWithDefaults`) across any date
  range with no date limit — nothing needs bulk copying.
- `default_meal_overrides` stores single-day `skip` or `override` records per `(user_id, slot_id, date)`.
  Editing, confirming, or deleting a virtual default item on one day materializes that day's slot into
  real `log_entries` (`mode = 'override'`) without altering any other day.
- `users.defaults_auto_eaten` (default `true`): virtual defaults resolve as `eaten` automatically on
  today and past days, and as `planned` on future days until the day arrives. Switching it from `true`
  to `false` materializes past un-overridden days as `eaten` so history is preserved.

## Favorite / saved meals (Phase 4)

- `saved_meals` (per user, optional `default_slot_id` + `origin`) and `saved_meal_items` (`food_id`,
  `grams`, `sort_order`) store reusable multi-item meal templates (e.g., a 3-component dinner).
- Applying a saved meal (`POST /api/saved-meals/:id/apply`) writes snapshotted `log_entries` into any
  chosen meal slot across any date range (`from..to`) as `planned` or `eaten`. Deleting or merging a
  food keeps `saved_meal_items` consistent (repoints on merge, clears cleanly on delete).

## Goals

Append-only by `effective_from` (unchanged from eats: the row in force on a day is the latest one on or
before it). Phase 2 replaces the four fixed columns with `targets jsonb`:
`{ [nutrientKey]: { amount, min?, kind } }` where `kind` is:
- `target` — reach it (`eaten >= amount`, e.g. protein, fiber)
- `limit` — stay under (`eaten <= amount`, e.g. calories, fat, carbs, sodium, added sugars)
- `range` — stay inside `[min, amount]` (`min < amount`, e.g. 45–85 g fat, 250–350 g net carbs)

Any nutrient, including `netCarbsG`, can have a goal. The UI leads with **Net Carbs** as the primary
Carbs metric/goal (with Total Carbs shown alongside it). Seed: **2,415 kcal, 55 g fat, 300 g carbs,
180 g protein** (calories/fat/carbs as limits, protein a target).

## Body weight, AI access & Apple Health sync (Phases 6–7, 10)

- `weights` (migration `0029_multi_weights`) stores **every** weigh-in per user in `weight_kg` (multiple
  readings per day preserved; displayed/entered in **lb** via `kgToLb`/`lbToKg`), tagged with `origin`
  (`web`, `claude`, `gemini`, `muse`, `api`, `scale`, `apple_health`, `vesync`), `measured_at` (exact
  timestamp), `stable` (boolean, default `true`), optional body-composition fields (`impedance_ohm`,
  `body_fat_pct`, `body_composition` jsonb; migration `0023_scale_weights`), and optional `external_id`
  (migration `0025_apple_health`) for import deduplication. Charts, averages, projections, static TDEE,
  adaptive expenditure, daily CSV export, and Apple Health export derive one **canonical** reading per
  day via `pickCanonicalWeights` (**literal lowest reading of the day across ALL origins**, tie-break
  earliest `measured_at` — Phase 14 WS1, 2026-12-16); deleting the canonical row via
  `DELETE /api/weights/id/:id` promotes the next-lowest reading on that day.
- `health_metrics` (migration `0025_apple_health`) stores inbound Apple Health activity/recovery samples
  (`steps`, `active_kcal`, `sleep_min`, `resting_hr`, `workout`), deduplicated on `(user_id, metric_type,
  dedupe_key)` where `dedupe_key` is `external_id` when supplied or `${metric_type}:${measured_on}` for
  daily rollups.
- Two-way Apple Health Shortcuts sync (`GET /v1/health/export`, `POST /v1/health/import`) enforces loop
  prevention (`origin = 'apple_health'` weights are never echoed back out; inbound samples with source
  `Body Tracker` are skipped) and conflict resolution (existing `scale`/`web` weigh-ins always win over
  imported `apple_health`/`vesync` entries). One-time history import (`POST /api/health-sync/import-history`)
  supports VeSync CSV and Apple Health XML with `dryRun` preview.
- Whole-meal photo scanning (`POST /api/foods/meal-photo` → `POST /api/log/meal`) matches detected items
  against local and external food databases in canonical order (own → FatSecret → USDA → OFF) and hydrates
  the top external match so database macros are used whenever available; unmatched items are saved via
  `log_meal` explicit macros with `estimated = true`.
- `POST /v1/scale/reading` (authenticated with `X-API-Key` / Bearer secret phrase) is the dedicated
  scale-ingest endpoint used by `listener/body_scale_service.py`: it rejects `stable: false`, filters
  out other household members using the user's configurable `scale_min_lb`/`scale_max_lb` window
  (Settings → About you; automatic ±25 lb around recent canonical median when blank), explicitly records
  `origin = 'scale'`, derives `measured_on` in `America/Chicago` from `measured_at`, and deduplicates
  repeat deliveries within 5 minutes (`±0.05 kg`, `±2 Ω`).
- `apps/api/src/lib/weights.ts` computes 7/14/30-day averages, weekly rate (`projectWeight`), goal progress,
  and latest scale reading (`origin = 'scale'`), shared across `/api/weights`, MCP (`log_weight`,
  `get_weight_trend`, `get_latest_scale_reading`), and `/v1/tools/*`.
- `biometrics` (migration `0027_biometrics`, Phase 12): app-only waist circumference (`waist_cm`, entered/shown
  in inches) and caliper skinfolds (`caliper_method`: `suprailiac_1` | `jp3_men`, raw mm per site:
  `caliper_suprailiac_mm`, `caliper_chest_mm`, `caliper_abdomen_mm`, `caliper_thigh_mm`, plus computed
  `caliper_body_fat_pct` via Jackson-Pollock + Siri). Unique on `(user_id, measured_on)`. Never exported to
  or imported from Apple Health; caliper BF% and scale BIA BF% are always kept as separate series.
- `apps/api/src/lib/meals.ts` powers atomic multi-item `log_meal`: database items snapshot via `snapshotFor`,
  while explicit-macro items store agreed calories, fat, carbs, protein, and optional details **verbatim**
  with zero recalculation drift (and `net_carbs_g` computed via `netCarbs`), creating a `one_off` food row
  only so later grams edits can rescale.

## Days and units

- Days are America/Chicago: the API forces `process.env.TZ = 'America/Chicago'` at startup (before any
  date work), so `toDateKey()` and Postgres `current_date` comparisons agree. Week view is Sunday–Saturday.
- Times are displayed in 12-hour AM/PM format app-wide (stored internally as `HH:MM` or timestamps).
- Food stored in grams (input unit switcher supports `g`, `oz`, `lb:oz`, `mL` water, and `mL milk` via
  `packages/shared/src/units.ts`, converting live to grams); body weight stored in kg (what the scale
  reports), shown in lb; height stored in cm (for Mifflin-St Jeor), shown in feet & inches.
