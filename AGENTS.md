# AGENTS.md

Calorie Tracker: a self-hosted, phone-first calorie and macro tracker (PWA) that replaces the VeSync app
for food logging, plus logging through AI assistants (Claude, Gemini, Meta Muse) over MCP/REST and live
body weight from the user's Etekcity Bluetooth scale with no phone involved.

The spec is `SPEC.md`: read all of it before starting work, and record approved deviations there
(SPEC.md → "Approved decisions"). The work goes in phases (SPEC.md → Phases); do one phase at a time and
stop for the user's check. The app is a fork of eats (johnste/eats, MIT), merged with its history.

**Pending (2026-12-23):** Today/Add speed changes wait on the branch `today-add-speed`, not fully tested or
deployed. Read `docs/today-add-speed.md` before touching it.

## iPhone app backend (branch `native-backend`, 2026-12-29, NOT deployed)

Server side of the native iPhone/Watch companion (repo `body_tracker_native`, spec there, section 9).
Off unless `NATIVE_ENABLED=true`: with it off there are no native routes and nothing behaves differently.
Merge and deploy only at Nick's end check (steps in `body_tracker_native/docs/end-check.md`).

- **Schema:** migration `0037_native_companion`. Additive: revision and capture-source columns, native tables,
  and triggers that queue HealthKit work for *every* write path (web, MCP, tools, SQL). They do nothing for an
  account without a paired phone that has Health writes on. Undo with `npm run db:rollback:native` in
  `apps/api` (drops only what 0037 added; tested out and back in with data in `nativeMigration.db.test.ts`).
- **Code:** `apps/api/src/lib/native/*`, `apps/api/src/routes/native.ts`, rules and wire schemas in
  `packages/shared/src/native.ts`, web hooks in `apps/web/src/lib/native.ts` and `components/NativeCards.tsx`.
- **Two tokens per phone, hashed:** `btd_` (events, snapshot, Health queue) and `btu_` (the bundled screens, via
  `/v1/native/api/*`, with a route allowlist: no goals, tokens, connections, account). Neither works on MCP,
  `/v1/tools` or with the session cookie routes. Revoke in Settings, "iPhone app".
- **Quarantine:** with the flag on and a paired phone, scale readings outside the recent median ±7 lb (or more than
  3 lb under the week) are held, also from the PC listener. Out-of-band ones are deleted after 7 days.
- **Decided:** native entries keep origin `web` (a new enum value could not be rolled back); where they came from
  is in `native_applied_ops`.

## Where work picks up next
- **Global barcode scanner + voice mic FABs across all tabs (2026-12-21) is done and deployed.** Nothing is open; the next task comes from Nick.

## Status (as of 2026-12-21)
- **Phase 0 (Plan): DONE, approved.** Fork eats, port pieces of nutrition-mcp, native PostgreSQL 17,
  home PC + Cloudflare Tunnel. Reasoning: `docs/phase-0-plan.md`. Label reading moved to Phase 3.
- **Phase 1 (Bluetooth): body scale DONE (range confirmed 2026-12-14); food scale moved to Bluefy Web Bluetooth for Phase 8.**
  Details in "Bluetooth findings" below. No Pi Zero 2 W or ESP32 is being purchased — do NOT propose buying
  hardware. For Phase 8, use **Bluefy** (free iPhone browser with Web Bluetooth) directly from the web app,
  falling back gracefully to typed grams in browsers without Web Bluetooth.
- **Phase 2 (Core app): DONE, approved 2026-12-13.**
  - Completed and pushed:
    1. eats merged into `master` (`8b3b3c1`); two Windows fixes (`c5d5494`: `migrate.ts` never ran on
       Windows; the test glob was single-quoted).
    2. PostgreSQL 17.12 installed natively (service `postgresql-17`, automatic, port 5432); database and
       role `calories`; secrets in `.env`.
    3. Swedish Livsmedelsverket source and Tesseract OCR removed (`d0d1142`, migration 0015).
    4. Full US nutrient set, macro order, net carbs (`fc18b81`, migration 0016): see
       `docs/data-model.md` → Nutrients.
    5. Goals on any nutrient (`goals.targets` jsonb, target ≥ / limit ≤, seeded at registration with
       2,415 kcal / 55 g fat / 300 g carbs limits and 180 g protein target), MCP `get_goals`/`set_goals`;
       `origin` on foods, entries, goals, weights (from the OAuth client or token name:
       `packages/shared/src/origin.ts`); days forced to America/Chicago (`apps/api/src/tz.ts`,
       `packages/shared/src/days.ts`, Postgres session TimeZone) (migration 0017).
       Known gaps: within-day times on the web (timeline minutes, meal guess) still use the device
       clock; `origin` records the creator and isn't changed by later edits.
    6. USDA FoodData Central + FatSecret Basic as sources (migration 0018): `apps/api/src/lib/usda.ts`,
       `fatsecret.ts`, `sources.ts` (unified search: own → USDA → FatSecret → OFF, dedupe, 10-min
       in-memory cache, opened hits upserted by (source, source_id)); barcode order own → USDA Branded
       GTIN → OFF; grams-unknown restaurant items logged by servings; "Powered by fatsecret" / USDA
       credits; per-user source toggles; MCP `get_food` and `lookup_barcode` added. Smoke-tested with
       the real keys (cottage cheese, Chick-fil-A sandwich, Big Mac, UPC 041196891072 all found).
       Known gaps: FatSecret "oz" servings treated as weight oz (liquids ~4% off); search hits in the
       web list show name/brand only (no per-100 g line); some OFF products can get duplicate portions on
       refresh; grams-unknown foods skip the weigh-first plate flow.
    7. Body weight shown and entered in lb (still stored in kg; `kgToLb`/`lbToKg` in
       `packages/shared/src/nutrition.ts`; `WeightCard`, `Settings` goal weight and TDEE rate);
       user-facing branding renamed from "Eats" to **Body Tracker** (`4fc2cb5`).
- **Phase 3 (Barcode + vision nutrition-label reader): DONE, approved 2026-12-13.**
  - Completed and pushed:
    1. Multi-barcode (`food_barcodes`, per-user overrides + shared source barcodes) and scan history
       (`barcode_scans`) tables (migration `0019_barcodes_and_scans`), `PUT /api/foods/barcode/:code`
       reassignment, `GET /api/foods/scans`, MCP `lookup_barcode` records scan history (`a47dd7e`).
    2. Vision nutrition-label reader (`apps/api/src/lib/label.ts`, `POST /api/foods/label`,
       `GET /api/foods/label/status`): auto-selects `GEMINI_API_KEY` (`gemini-3.5-flash` on
       `generativelanguage.googleapis.com`) or `ANTHROPIC_API_KEY`, converts US per-serving labels to
       per-100 g deterministically, preserves unknown nutrients as null, checks Atwater balance,
       offers an inline serving-weight converter if a label lacks gram weight (`a47dd7e`).
    3. Upgraded scanner UX (`apps/web/src/lib/scanner.ts`, `BarcodeScanner.tsx`, `FoodPicker.tsx`,
       `NewFood.tsx`): self-hosted `zxing_reader.wasm` (bundled via `?url` and precached by Workbox,
       no jsDelivr CDN dependency), 720p rear camera stream, flashlight toggle, continuous multi-item
       scan mode (queues items into the plate bar), still-photo barcode fallback, manual barcode digit
       entry (in scanner AND from main Search box), recent scan history, unknown-barcode (404) route
       to New Food + one-flow return into logging (`?picked=<id>`), "Wrong food?" barcode reassignment
       sheet, and multi-barcode editor on New/Edit Food (`a47dd7e`).
    4. Phone-test polish: copy-to-edit shared foods with per-serving / per-100 g toggle (`1a7b193`),
       SPA static-asset 404 guard in `apps/api/src/app.ts` preventing SW cache poisoning (`6c0260e`),
       iOS PWA top safe-area inset + status-bar shield (`1183715`), FatSecret ranked ahead of USDA in
       search, range goals (`min–max`) + Net Carbs as primary Carbs metric/goal, and full-width Search
       bar on Add screen (weigh-first input removed; continuous scan still uses the plate queue)
       (`114da6e`).
- **Phase 4 (Planning and default meals): DONE, approved 2026-12-13.**
  - Completed and pushed:
    1. **Schema & migrations (`0020_planning_and_defaults.sql`, `0021_drop_legacy_meal.sql`, `0022_favorite_meals.sql`):**
       added `meal_slots` (user-customizable slots, backfilled with Breakfast/Lunch/Dinner/Snacks for
       existing users and replacing `log_entries.meal` enum with `slot_id` FK), `log_entries.status`
       (`planned | eaten`), `users.defaults_auto_eaten` (default `true`), append-only `default_meals` +
       `default_meal_items` (full 18 snapshotted nutrients), `default_meal_overrides` (`skip | override`),
       and `saved_meals` + `saved_meal_items` for reusable multi-component favorite meals.
    2. **Backend planning engine (`apps/api/src/lib/planning.ts`, `routes/planning.ts`):** CRUD + reorder
       for `/api/meal-slots`, effective-dated `/api/default-meals`, virtual day & date-range resolution
       (`resolveDay`, `daySummariesWithDefaults`) filling unlimited future days automatically, single-day
       skip/restore, materialize-on-edit/confirm/delete, one-tap slot confirm, past-day freeze when
       toggling `defaultsAutoEaten` off, selective unlimited-range copy (`POST /api/log/copy` with
       `entryIds`), and CRUD + multi-day apply for `/api/saved-meals` (`POST /api/saved-meals/:id/apply`).
       Updated `export.ts` (formatVersion 4), `dedupe.ts`/`foods.ts` (FK-safe merge/delete across default
       and saved meal items), and `mcp.ts` (slot resolution + `status` + `agentHistory` enabling reading
       AND editing older days).
    3. **Frontend planning UI:** dual-layer eaten+planned meters & **Plan / Eaten / Left** day summary
       (`Macros.tsx`), unlocked future-date navigation + `Day | Week` switch + `Meals` hub + one-tap
       `✓ Eat` (`Today.tsx`), **Sun–Sat** `Week.tsx` planner, `Defaults.tsx` & `Favorites.tsx` +
       `FavoriteMealSheets.tsx` (save a multi-item meal from Today and immediately plan it across
       multiple days; also accessible from `Add.tsx`), selective `CopySheet.tsx` (pick specific meals or
       items + presets up to 30 days or custom range), and `MealSlotsCard` in `Settings.tsx`.
    4. **Phone-test polish:** 12-hour AM/PM clocks app-wide (`formatTime12h` / `formatMinutes12h` in
       `labels.ts`), fast-food `gramsUnknown` → gram-weight conversion (`Add gram weight` in
       `FoodPicker.tsx`, `Per serving` lock until serving weight is entered in `NewFood.tsx`), height in
       ft & inches (`cmToFtIn`/`ftInToCm` in `nutrition.ts`, `ProfileCard` in `Settings.tsx`), clearer
       **Secret phrases** UI + removed redundant `Data sources` card (`Settings.tsx`), Foods default sort
       changed to **Most used** descending and external foods relabeled **Public** (`Foods.tsx`, `ui.tsx`).
- **Phase 5 (Hosting): DONE, approved 2026-12-13.**
  - Permanent `https://body.nickweseman.com` via Nick's Cloudflare Tunnel (`home-pc` Windows service →
    `http://localhost:3000`), protected by Cloudflare Access (`nickweseman@yahoo.com`) with bypasses on
    `/mcp`, `/.well-known/*`, `/oauth/*`, and `/v1/*`. `PUBLIC_URL=https://body.nickweseman.com` in `.env`.
  - Windows Scheduled Tasks (`Author: _Nick`, `scripts/install-tasks.ps1`):
    - `BodyTracker-Server`: starts at boot (30 s delay, `LogonType S4U`,
      `MultipleInstancesPolicy=StopExisting` so clicking Run in Task Scheduler cleanly restarts it), runs
      `scripts/start-server.ps1` (`NODE_ENV=production`, `WEB_DIST=apps/web/dist`, supervisor restart loop
      with backoff, daily logs + `supervisor.log` in `logs/`). Use `scripts/restart-server.ps1` after every
      `npm run build`.
    - `BodyTracker-Backup`: nightly at 3:15 AM (`LogonType S4U`), runs `scripts/backup-db.ps1`
      (`pg_dump --format=custom --compress=9` into git-ignored `backups/`, retaining 14+ days & 14+ files).
  - iPhone Home Screen PWA moved to `https://body.nickweseman.com` (Tailscale bookmark no longer needed).
- **Phase 6 (AI access): DONE, approved 2026-12-13.**
  - MCP (`apps/api/src/routes/mcp.ts`, Streamable HTTP at `/mcp`, OAuth 2.1 + PKCE + DCR + secret phrases):
    - Added `log_meal` (conversational "push it" atomic multi-item logging mixing `foodId` + `grams` and
      explicit agreed macros stored verbatim with zero recalculation via `apps/api/src/lib/meals.ts`),
      `create_food`, `list_meal_slots`, `list_saved_meals`, `log_saved_meal`, `log_weight`,
      `get_weight_trend`, and `get_latest_scale_reading` (`apps/api/src/lib/weights.ts`).
    - Weight tools are always enabled for AI assistants (approved by Nick; OAuth consent + Settings text updated).
    - Removed legacy 4-meal enum restriction on `log_food`, `log_dish`, `move_entry` and added `status`
      (`planned | eaten`) and range-goal `min` support.
    - Supported MCP protocol versions `2025-11-25` (required by Gemini), `2025-06-18`, `2025-03-26`,
      `2024-11-05`; `GET /mcp` returns `405` with `Allow: POST`; `DELETE /mcp` returns `204`.
  - REST API (`apps/api/src/routes/rest.ts`): `POST /v1/tools/:tool` authenticated by `X-API-Key` or
    `Authorization: Bearer` (secret phrase or OAuth token), plus public `GET /v1/openapi.json` (OpenAPI 3.1,
    intentionally open for connector discovery — no user data). Both `/mcp` and `/v1/tools/:tool` use
    `CF-Connecting-IP` (when peer is loopback) for per-client failed-auth rate limiting (`apps/api/src/lib/client-ip.ts`).
  - Verified live over `https://body.nickweseman.com`: Claude (push + pull), Gemini (pull), ChatGPT (pull),
    and Meta Muse (pull).
- **Post-Phase 6 UI, Fiber & Input Polish (2026-12-14): DONE, approved (`69aa368`, `ee7690a`).**
  - **Smart-cap fiber-adjusted calories:** `adjustedKcal` / `adjustedKcalPer100g` in
    `packages/shared/src/nutrients.ts` (applied inside `snapshotNutrients` and UI previews) subtracts up
    to `4 kcal/g` of non-net carbs down to `fat × 9 + netCarbs × 4 + protein × 4` so keto/high-fiber
    labels that already exclude fiber are never double-subtracted. Explicit-macro `log_meal` items still
    store agreed calories verbatim.
  - **Redesigned Today summary panel + first-class Fiber:** Hero Calories card + 2×2 macro grid
    (**Fat**, **Net Carbs** with `tot`, **Protein**, **Fiber**) in `apps/web/src/components/Macros.tsx`
    with range sweet-spot zone meters, clear under / in-range / over status pills, Fiber focus mode on
    Today, Fiber in `PRIMARY_GOAL_KEYS` (`Settings.tsx`), and Fiber in `QuantitySheet` / `EntrySheet`
    macro previews.
  - **10:1 high-protein entry dot:** `isHighProtein` in `packages/shared/src/balance.ts` — green dot
    shown on Today entry tiles only when `protein * 10 > kcal`, blank otherwise.
  - **Immediately-editable inputs & `−` / `+` steppers:** iOS-safe auto-select (`selectInputContents`,
    default `autoSelect = true` on `Field`) + reusable `StepperField` (`ui.tsx`) on food amounts/servings
    (`FoodPicker`, `EntrySheet`, `Defaults`, `Favorites`), daily goals & height/goal weight (`Settings`),
    and today's weight (`WeightCard`). Removed `autoFocus` on `QuantitySheet` and added scroll-to-top on
    mount in `Sheet.tsx` so opening a food on iPhone stays at the top of the sheet.
- **Phase 7 (Live body weight): DONE, approved 2026-12-14.**
  - **Current baseline (2026-12-14):** latest migration is `0023_scale_weights.sql` (next is `0024_...`),
    **303 tests passing**, `npm run typecheck` and `npm run build` clean.
  - **Implemented:**
    1. **Schema (`0023_scale_weights.sql`):** added `measured_at`, `stable`, `impedance_ohm`,
       `body_fat_pct`, and `body_composition` (jsonb) to `weights`, included in `/api/weights` and
       `/api/export`.
    2. **Scale ingest (`POST /v1/scale/reading` in `apps/api/src/routes/rest.ts`, `recordScaleReading` in
       `apps/api/src/lib/weights.ts`):** authenticated with `X-API-Key` / Bearer secret phrase, rejects
       `stable: false`, ignores readings outside **140–210 lb** (other household members), explicitly writes
       `origin = 'scale'`, derives `measured_on` in `America/Chicago`, deduplicates repeats within 5 minutes
       (`±0.05 kg`, `±2 Ω`), and documented in `/v1/openapi.json`.
    3. **Weight trend UI (`apps/web/src/components/WeightCard.tsx`):** `Scale` badge + 12-hour sync
       timestamp, impedance / body-fat display when present, 3-column summary strip (**7-day avg**,
       **per week**, **goal delta**), and 15 s visible-tab auto-refresh so weigh-ins appear live.
    4. **Persistent BLE service (`listener/body_scale_service.py`, `scripts/start-scale-listener.ps1`,
       `scripts/install-tasks.ps1`):** auto-discovers & caches ESF-551 locally (`captures/scale-device.json`),
       ignores readings outside 140–210 lb, deduplicates repeats, queues unsent readings in
       `captures/pending-readings.jsonl` for automatic retry, periodically cycles the WinRT BLE scanner for
       sleep/wake resilience, and registers `BodyTracker-ScaleListener` (`Author: _Nick`, boot, S4U,
       `StopExisting` so clicking Run in Task Scheduler cleanly restarts it).
  - **Live test verified (2026-12-14):** ESF-551 discovered from its usual spot in 1 s, live weigh-ins
    (including consecutive weigh-ins) posted to `POST /v1/scale/reading` (`origin = 'scale'`, impedance
    stored) and auto-updated on iPhone Trends within seconds. All 3 Windows Scheduled Tasks
    (`BodyTracker-Server`, `BodyTracker-ScaleListener`, `BodyTracker-Backup`) use `Author: _Nick` and
    `MultipleInstancesPolicy=StopExisting` so clicking **Run** in Task Scheduler cleanly restarts them.
- **Phase 8 (Live food scale via Bluefy Web Bluetooth): DONE, approved 2026-12-14.**
  - **Current baseline (2026-12-14):** latest migration is `0023_scale_weights.sql` (next is `0024_...`),
    **309 tests passing**, `npm run typecheck` and `npm run build` clean.
  - **Implemented:**
    1. **ESN00 BLE protocol decoder (`packages/shared/src/foodScale.ts`, `apps/api/test/foodScale.test.ts`):**
       ported framing (`FE EF C0 A2`), checksum verification, big-endian measurement parsing, settling state,
       and unit-to-gram conversion (`g`, `mL`, `mL milk`, `oz`; compound units prompt to switch to `g`)
       with 6 unit tests.
    2. **Web Bluetooth singleton manager (`apps/web/src/lib/foodScale.ts`):** `useSyncExternalStore`-backed
       connection persisting across screens, 128-bit + 16-bit UUID fallbacks, `acceptAllDevices` fallback on
       filter `TypeError`, sliced `DataView` decoding, silent cancel handling, and 1-tap reconnect.
    3. **Live auto-sync UI (`apps/web/src/components/FoodScale.tsx`, `Add.tsx`, `FoodPicker.tsx`,
       `EntrySheet.tsx`, `Settings.tsx`):** header connect button / live grams pill on Add, live auto-syncing
       Amount field in `QuantitySheet` (keeps last positive weight when food is lifted off; pauses on manual
       edits with a **Use scale** button to re-sync), explicit **Use scale** in `EntrySheet`, and a
       **Food scale** disclosure in Settings. Completely hidden on logging screens in Safari/Edge iOS PWA.
  - **Live test verified (2026-12-14):** connected to Etekcity Nutrition Scale in Bluefy on iPhone via
    1-tap Apple Shortcut (`bluefy://open?url=https://body.nickweseman.com/add`) and streamed live grams.
- **Post-Phase 8 Resilience & Cloudflare Access PWA Fix (2026-12-14): DONE (`3b4b57f`).**
  - **Current baseline (2026-12-14):** latest migration is `0023_scale_weights.sql` (next is `0024_...`),
    **312 tests passing**, `npm run typecheck` and `npm run build` clean.
  - **PWA Cloudflare Access re-auth:** added `GET /api/auth/reauth` (`apps/api/src/routes/auth.ts`,
    safe relative `?next=` redirect + 3 tests in `apps/api/test/reauth.test.ts`), `redirect: 'manual'`
    detection (`opaqueredirect` / HTML interstitial) with throttled top-level redirect in
    `apps/web/src/lib/api.ts`, a **"Session expired / Sign in"** fallback in `apps/web/src/App.tsx`, and
    `/^\/cdn-cgi\//` in `navigateFallbackDenylist` (`apps/web/vite.config.ts`). Prevents an expired
    Cloudflare Access cookie from trapping the iOS Home Screen PWA in a false "Can't reach Body Tracker"
    error.
  - **Server resilience:** `scripts/start-server.ps1` now caches `$proc.Handle` (fixing PS 5.1 exit code
    logging) and probes `http://127.0.0.1:3000/api/health` every 30 s, killing and restarting wedged
    `node.exe` processes after 3 consecutive failures. Added `scripts/watchdog.ps1` and the 5-minute
    `BodyTracker-Watchdog` task (`Author: _Nick`, `S4U`, `IgnoreNew`) in `scripts/install-tasks.ps1` to
    auto-restart `BodyTracker-Server` or `BodyTracker-ScaleListener` if either stops (run
    `scripts/install-tasks.ps1` once in an Administrator PowerShell to register `BodyTracker-Watchdog`).
- **Phase 9 (Depth): DONE, approved 2026-12-15.**
  - **Current baseline (2026-12-15):** latest migration is `0024_notes.sql` (next is `0025_...`),
    **319 tests passing**, `npm run typecheck` and `npm run build` clean.
  - **Implemented:**
    1. **Notes on entries & days (`0024_notes.sql`):** added nullable `log_entries.note` and `day_notes`
       table (`(user_id, date)` PK, `note`, `origin`, `updated_at`), wired through `POST /api/log`,
       `POST /api/log/batch`, `PATCH /api/log/:id`, `PUT /api/log/day-note`, `materializeDefaultItem`,
       `copyLogEntries`, `log_meal`, MCP (`log_food`, `log_dish`, `log_meal`, `move_entry`, `get_day`,
       and new `set_day_note` tool + REST `/v1/tools/set_day_note`), and web UI (`DayNoteCard` + entry
       note indicator on `Today.tsx`, optional note fields in `EntrySheet.tsx` and `FoodPicker.tsx`).
    2. **Reports & analytics (`packages/shared/src/reports.ts`, `apps/web/src/routes/Trends.tsx`):**
       added **14 days** preset (7 / 14 / 30 / 90 days + Custom), per-macro/fiber chart switcher
       (`All | Fat | Net c. | Pro | Fiber`), **Streaks & highlights** card (current streak with today
       grace period, best streak, logged days, clickable Best & Toughest days), **Daily | Weekly |
       Monthly** reports (Sun–Sat weeks & calendar months with averages/totals vs goals), and
       **Share summary** (native `navigator.share` with clipboard fallback).
    3. **Export polish (`apps/api/src/routes/export.ts`, `Settings.tsx`):** bumped JSON backup to
       `formatVersion: 5` (adds entry `note` and `dayNotes`), added `GET /api/export/csv`
       (`dataset=entries|daily|weights|foods`, optional `from`/`to`, RFC 4180 escaping, canonical macro
       order), and upgraded Settings → Your data with JSON + CSV download controls and range presets.
    4. **Food input units (`packages/shared/src/units.ts`, `apps/web/src/components/AmountUnitInput.tsx`):**
       compact `g | oz | lb:oz | mL | mL milk` unit switcher on `QuantitySheet` and `EntrySheet`
       (defaults to `g`, converts live to grams).
- **Phase 10 (Extras): DONE, approved 2026-12-15 (`05de320`).**
  - **Current baseline (2026-12-15):** latest migration is `0025_apple_health.sql` (next is `0026_...`),
    **331 tests passing**, `npm run typecheck` and `npm run build` clean.
  - **Implemented:**
    1. **Whole-meal photo scanning in the app:** `apps/api/src/lib/meal-photo.ts` (reusing `GEMINI_API_KEY`
       / `ANTHROPIC_API_KEY`), `POST /api/foods/meal-photo`, `POST /api/log/meal`, and
       `apps/web/src/components/MealPhotoSheet.tsx` (camera button in `Add.tsx` header). Identifies foods
       & portions with optional user hint, matches against the database in canonical order (own →
       FatSecret → USDA → OFF, hydrating top external hit so exact DB macros show immediately), offers
       an editable review sheet (grams, match switcher + manual search, AI-estimate macro editing,
       eaten/planned toggle, live totals in canonical order), and saves unmatched items as labeled AI
       estimates (`estimated: true`).
    2. **Apple Health two-way sync + VeSync / Apple Health history import (`0025_apple_health.sql`):**
       added `'apple_health'` & `'vesync'` to `origin` enum, `weights.external_id`, and `health_metrics`
       table (`steps`, `active_kcal`, `sleep_min`, `resting_hr`, `workout`). Added REST Shortcuts
       endpoints (`GET /v1/health/export`, `POST /v1/health/import`, documented in `/v1/openapi.json`)
       with loop prevention (never echoes `apple_health` weights back; ignores `Body Tracker` inbound
       sources) and conflict resolution (existing `scale`/`web` weigh-ins always win). Added web
       endpoints (`/api/health-sync/metrics`, `/api/health-sync/export`,
       `/api/health-sync/import-history`), `AppleHealthCard.tsx` in Settings (iOS Shortcuts URLs +
       today's export preview + VeSync CSV / Apple Health XML history importer with client-side XML
       pre-filtering and dry-run preview), `VeSync` / `Apple Health` badges in `WeightCard.tsx`, and
       synced Apple Health activity summary on `Trends.tsx`.
  - **Second profile dropped 2026-12-15 — single-user only.**
- **Phase 11 (FatSecret Premier Free + UI fixes): DONE, approved 2026-12-15 (`396e21d`).**
  - **Current baseline (2026-12-15):** latest migration is `0026_fatsecret_premier.sql` (next is `0027_...`),
    **339 tests passing**, `npm run typecheck` and `npm run build` clean.
  - **Live entitlement probe (2026-12-15):** `basic premier barcode` granted (`foods/search/v6`, `food/v6`,
    `food/barcode/find-by-id/v3`, `food/autocomplete/v2` all HTTP 200 OK; `food_sub_categories` returned on
    v6; `food_images`/`food_attributes`/`food_classification`/`nutrient_content_tags` parsed whenever
    present and absent gracefully when omitted). `feedback` scope returned `invalid_scope` → Workstream 6
    dropped per spec. FatSecret's own read-only MCP server evaluated as unnecessary (Body Tracker's MCP
    already serves FatSecret Premier v6 search, barcode, and attributes directly with logging in one place).
    Caching intervals kept unchanged (10-min search / 30-day food refresh) pending written storage confirmation.
  - **Implemented:**
    1. **FatSecret Premier client + fallback (`apps/api/src/lib/fatsecret.ts`, `env.ts`):** `FATSECRET_PREMIER`
       toggle (default `true`), `basic premier barcode` scope negotiation with automatic silent fallback to
       `basic` on 400 `invalid_scope` or runtime error 14, startup probe log, and `GET /api/foods/fatsecret/status`
       surfaced in Settings → Food sources.
    2. **Locked barcode chain (`apps/api/src/lib/sources.ts`):** **own → FatSecret → USDA Branded GTIN → OFF**
       with GTIN-13 normalization and source label on scanned barcode results.
    3. **Autocomplete + richer search (`routes/foods.ts`, `FoodPicker.tsx`):** `GET /api/foods/autocomplete`
       merged under Your foods as tap-to-search chips; FatSecret/USDA/local search rows now display canonical
       macro summary lines (`kcal · F · C · P`), thumbnails, and avoid-allergen badges.
    4. **Enriched food data (`0026_fatsecret_premier.sql`, `packages/shared/src/attributes.ts`,
       `FoodAttributes.tsx`, `Foods.tsx`, `Settings.tsx`, `mcp.ts`):** nullable `foods.attributes` jsonb +
       `users.avoid_allergens` (`text[]`), strictly tri-state allergen/preference handling (unknown is never
       treated as safe), category & allergen filters in Foods, avoid-allergens picker in Settings, and
       enriched MCP `search_foods`/`get_food` output with FatSecret attribution.
    5. **Three UI fixes:** (a) `ensureAmbientAudioSession()` (`navigator.audioSession.type = 'ambient'`)
       before camera start and scan beep in `scanner.ts` / `BarcodeScanner.tsx` so music/podcasts keep
       playing; (b) `evaluateGoalStatus` in `packages/shared/src/goals.ts` + `Macros.tsx` turning all five
       Today tiles (calories, fat, net carbs, protein, fiber) green (number + meter + pill) when satisfied
       with maintenance never overriding goal status (regression-tested at 2,416 in 2,400–2,800); (c)
       stationary long-press (~550 ms) on real Today entries in `useMealDrag.ts` / `Today.tsx` opening a
       "Remove <food>?" confirm dialog without fighting drag-to-reorder or tap-to-open.
- **Phase 12 (Weekly budget, biometrics, Apple Health remainder, logging polish): DONE, approved 2026-12-15 (`047d0f5`).**
  - **Current baseline (2026-12-15):** latest migration is `0029_multi_weights.sql` (next is `0030_...`),
    **351 tests passing**, `npm run typecheck` and `npm run build` clean.
  - **Implemented:**
    1. **Weekly budget (`packages/shared/src/weeklyBudget.ts`, `apps/web/src/routes/Week.tsx`, `apps/api/src/routes/mcp.ts`):**
       Sun–Sat weekly calorie/macro/fiber budget (daily goal × 7 or range × 7), spent so far, remaining
       budget, and per-remaining-day "make it up" pace with Phase 11 green/amber/red semantics; planned
       future days count toward the weekly projection; MCP `get_days` appends the same Sun–Sat weekly pace.
    2. **Quick-add (`POST /api/log/quick-add` in `apps/api/src/routes/log.ts`, `QuickAddSheet.tsx`, `Add.tsx`):**
       header lightning button on Add opens Quick-add (optional label, calories, fat, carbs, protein,
       optional fiber + live net carbs, eaten/planned, note); stored as a one-off labeled estimate entry
       excluded from search/recents.
    3. **App-only biometrics (`0027_biometrics.sql`, `packages/shared/src/biometrics.ts`, `routes/biometrics.ts`, `BiometricsCard.tsx`):**
       waist circumference (entered/displayed in inches, stored cm) and caliper skinfolds (raw mm per site:
       1-site suprailiac & Jackson-Pollock 3-site men, plus recomputable Siri BF%), charted on Trends with
       Caliper BF% and Scale BIA BF% strictly as separate series (never averaged); included in JSON backup,
       never synced to/from Apple Health.
    4. **Adaptive expenditure (`packages/shared/src/expenditure.ts`, `AdaptiveExpenditureCard.tsx`, `Trends.tsx`, `Week.tsx`):**
       strictly read-only 28-day rolling maintenance estimate (weighted complete eaten days minus weighted
       trend-weight slope × 3,500 kcal/lb, blended with static Mifflin-St Jeor seed, confidence window).
       Never alters goals/targets/budgets; activity never adjusts targets. Known limits documented in UI:
       consistent under-logging biases the estimate low, and carb increases refill glycogen+water for ~1 wk.
    5. **Data-quality signals (`SourceBadge.tsx`, `packages/shared/src/conflicts.ts`, `sources.ts`, `FoodPicker.tsx`, `Today.tsx`, `EntrySheet.tsx`):**
       source markers (`My food`, `FatSecret`, `USDA`, `OFF`, `Quick add`, `Estimate`) on search rows and
       logged entries; >15% cross-source macro conflicts on the same barcode surface both sources in
       `QuantitySheet` so Nick can pick and assign his preferred source.
    6. **Apple Health remainder (`0028_health_export_status.sql`, `GET /api/health-sync/status`, `AppleHealthCard.tsx`):**
       live sync status strip showing `Last export (Shortcut)` (stamped only on `GET /v1/health/export`,
       distinct from the in-app preview test), last activity import, last weight import, 30d count, and a
       test-connection button; inline API key generator + copyable phrase (explicitly noting hashed phrases
       can't be shown again after creation, plus exact `Settings → Agent access → Secret phrases` steps);
       prominent write-each-day-once rule; full Apple Health sample type/unit mapping table + weight
       timestamp rule for `Body Tracker → Apple Health` (6:30 AM daily for yesterday); and exact per-metric
       Shortcuts JSON assembly recipe (Steps/Active Energy grouped by day, Sleep Asleep-only summed by
       wake-up End Date, Resting HR oldest-first so latest wins, Workouts with ISO `externalId`, optional
       Weight, `Combine Text` + POST File body) for `Apple Health → Body Tracker` (6:35 AM & 9:00 PM).
       *ESF-551 scale-buffering check (COMPLETED 2026-12-15):* Controlled test with `BodyTracker-ScaleListener`
       confirmed stopped (0 processes via Job Object) → 4 weigh-ins taken while stopped → confirmed 0 DB posts
       → restarted listener → waited 2.5 min (0 buffered arrivals) → stepped on scale once while listener active
       → **only the 1 live weigh-in arrived; none of the 4 buffered readings were delivered** to
       `etekcity-esf551-ble`. **Documented gap:** weigh-ins taken while the PC/listener is down are not
       replayed to Body Tracker's BLE listener (they remain buffered for VeSync only, or can be caught up via
       the Apple Health inbound Shortcut if VeSync is opened).
    7. **FatSecret attribution compaction & full surface audit (`SourceCredit.tsx`, `FoodPicker.tsx`, `Today.tsx`, `EntrySheet.tsx`, `Foods.tsx`, `Login.tsx`, `Settings.tsx`, `mcp.ts`):**
       - **Verified verbatim terms (2026-12-15):**
         - `https://platform.fatsecret.com/terms` **Clause 1.3:** *"You must clearly attribute in every place that Content is provided or displayed through your Application (such as a web page or application screen), that fatsecret is the source of such Content and comply with the fatsecret Platform API Attribution Policy."*
         - `https://platform.fatsecret.com/attribution` **Guideline A(a)–(b):** *"A) Inside your Application where Content is provided or displayed... a) The fatsecret Web Badge image or Attribution Snippet must be added. b) In addition if you require users to log in to your Application there must be fatsecret attribution in at least one place that is accessible without a user logging in."*
         - `https://platform.fatsecret.com/attribution` **Attribution Snippet (unmodified HTML):** `<a href="https://platform.fatsecret.com">Powered by fatsecret Platform API</a>` (*"You must not modify the HTML of the Attribution snippet in any way."*).
       - **Implementation:** `SourceCredit.tsx` emits the exact unmodified official HTML Attribution Snippet (text-only is explicitly permitted by A(a) as "Web Badge image or Attribution Snippet"). Per FatSecret's Premier Free grant email (2026-12-14: *"attribution (only relevant once you have finished development and are live)"*), full-surface attribution sits behind a 1-tap **Live FatSecret attribution** toggle in Settings → Food sources (`bt.fatsecret.liveAttribution` in `localStorage`, default **Off / dev mode** while in development, hiding inline attribution on Search, QuantitySheet, Today, EntrySheet, Foods, and Login; Settings always shows the credit + toggle). Flipping it ON immediately activates full-surface attribution across every audited surface: Add search/autocomplete (`FoodPicker.tsx`), food detail & barcode/conflict sheet (`QuantitySheet`), Today screen (`Today.tsx`), Entry detail (`EntrySheet.tsx`), Foods list (`Foods.tsx`), Login pre-login screen (`Login.tsx`), Settings → Food sources (`Settings.tsx`), and MCP `search_foods`/`get_food`/`lookup_barcode` (`mcp.ts`).
    8. **Scanner music interruption (CLOSED 2026-12-15 — verified on iPhone):**
       - Defaulted scan beep to Off (zero `AudioContext` created unless opted in via `Beep: Off/On`), reused a single ambient `AudioContext` when enabled, re-asserted `navigator.audioSession.type = 'ambient'` before `getUserMedia` and `video.play()`, and set `defaultMuted`, `muted`, `volume = 0`, `playsInline`, and `disableRemotePlayback` on `<video>`.
       - **Verified iPhone test matrix (2026-12-15):**
         - **Apple Podcasts** + installed PWA: **keeps playing** through open → scan → close.
         - **Apple Podcasts** + Bluefy: **keeps playing** through open → scan → close.
         - **YouTube** + installed PWA / Bluefy / **native iOS Camera app**: **pauses on camera open** in all three.
       - **Conclusion:** YouTube's iOS background-audio policy pauses on any `AVCaptureSession` camera activation (even Apple's native Camera app); standard audio/podcast apps continue playing cleanly in both PWA and Bluefy. Nothing further to change.
    9. **Multi-row weights & first-of-day canonical (pulled ahead from Phase 13 WS5, `0029_multi_weights.sql`, `weights.ts`, `apple-health.ts`, `me.ts`, `WeightCard.tsx`):**
       dropped `unique(user_id, measured_on)` preserving all existing rows; scale listener, importer, and
       manual entry now append rather than overwrite; `pickCanonicalWeights` selects the earliest
       authoritative reading per day for charts, averages, projections, adaptive expenditure, and Apple
       Health export; added `GET /api/weights?all=true`, `DELETE /api/weights/id/:id`, and a collapsible
       **Weigh-in history** list in `WeightCard` with time, origin, body fat %, `Canonical` badge, and
       two-tap delete + confirm (promoting the next reading automatically).
    10. **Supervisor Job Object fix (`scripts/JobObject.ps1`, `start-scale-listener.ps1`, `start-server.ps1`):**
        child/grandchild processes are assigned to a Windows Job Object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`
        so `Stop-ScheduledTask` terminates the entire process tree with zero orphaned `python.exe` or `node.exe`
        processes.
- **Phase 13 (Add-screen redesign, normal-usage reliability, calorie semantics, interpretation, ops visibility): DONE, approved 2026-12-16 (`9be76c9`).**
  - **Current baseline (2026-12-16):** latest migration is `0030_phase13.sql` (next is `0031_...`), **369 tests passing** against separate `calories_test` database (`TEST_DATABASE_URL`, enforced `_test` suffix guard in `apps/api/test/test-db.ts`), `npm run typecheck` and `npm run build` clean.
  - **Cancelled / permanently removed from scope (2026-12-16):**
    - Demo/read-only mode (Nick confirmed the Settings attribution toggle is all he needs).
    - Default-slot "replace vs. add alongside" confirmation prompt on quick-add (`9be76c9` — Nick always wants `+` to add directly alongside an active default; if he wants to replace a default he deletes/skips it first).
  - **Completed in Phase 13:**
    - **WS1 (Add-screen redesign & icons):** single-line `Breakfast ▾ · Today` header + `★` favorite-meals picker; 16 px search bar at top (no iOS auto-zoom, autocorrect/autocapitalize off); strictly last-logged-first recents (capped at 50, bounded to 180 days, `lastLoggedGrams`); no suggestion sections; layered `FoodIcon` (`food_photos` local cache → `attributes.images` → OFF UPC front photo → high-overlap OFF search → SVG category glyph, never blank) on Add (recents + local + external search), Today, and Foods; inline `+` one-tap logging on local AND external (FatSecret/USDA/OFF) search rows; consistent color-coded `SourceBadge` pills (`My Food` accent blue, `FatSecret` violet, `USDA` emerald, `OFF` amber); 2-line food name wrapping; known-only allergen badges; removed allergen filter & source badges on Foods tab. *(Live probe confirmed FatSecret Premier Free grant does not return `food_images`; OFF front photos cached locally in `food_photos` cover 22/23 of Nick's logged foods.)*
    - **WS2 (Reliability & idempotency):** race-free single-flight + DB `idempotency_keys` on `POST /api/log`, `/batch`, `/meal`, `/quick-add`, `/confirm-slot`, `/copy`, `/defaults/materialize`, `POST /api/saved-meals/:id/apply`, and MCP `log_meal`/`log_dish`; stable client retry keys + timeout-refetch-the-day; idempotent default materialize & skip-only restore; `PATCH /api/log/:id` 409 conflict guard (`expectedUpdatedAt` sent from `EntrySheet`); Today 60 s visible-tab polling; route `ErrorBoundary`; offline vs. unreachable screen.
    - **WS3 (Label calories single currency):** fiber calorie adjustment removed everywhere (net carbs stay net, 0.1 kcal internal precision); `alcohol_100g`/`alcohol_g` (USDA 221, OFF `alcohol_100g`); `inferSugarAlcoholFactor` wired into custom food creation + polyols >2 g/100 g prompt in `NewFood`; density-aware mL conversion (honey 1.42, olive oil 0.91); Today goal tiles judged on eaten with `On plan …` projections and unknown counts.
    - **WS4 (Stop fabricating history):** auto-eaten defaults never fabricate untouched older past days (`resolveDay`, `daySummariesWithDefaults`, and `freezePastAutoEatenDefaults`); `GET /api/default-meals/freeze-preview` + explicit affected-day confirmation when turning auto-eaten off; frozen entries stamped `origin: 'default_freeze'`; post-day edits stamped `editedAfterDay`; 500-row chunked bulk inserts.
    - **WS5 (Weigh-in integrity):** multi-row weights + first-of-day canonical (`0029_multi_weights`); dynamic derived scale acceptance window (±25 lb from recent canonical median, configurable via `scale_min_lb`/`scale_max_lb`); `vesync`-origin weights excluded from Apple Health export.
    - **WS6 (Interpretation):** Trends averages & best/worst highlights exclude partial today (`through yesterday`); range goals rendered as shaded `<ReferenceArea>` bands; Week past days headline eaten; `saved_meal_items.snapshot` populated on create/update and read on hydrate.
    - **WS7 (Agent honesty):** MCP can plan future days (`status: 'planned'`) and read them back (`get_day`); `set_goals` documents preserving `kind` and `netCarbsG`; ambiguous partial `log_saved_meal` matches refused with candidates; duplicate active meal slot names rejected (409).
    - **WS8 (Ergonomics):** `parseStrictNumber` (`1/2` → 0.5, `1,000` → 1000); 0.5 portion stepping; remembered unit per food; dirty-state close guard on `QuantitySheet`.
    - **WS9–WS11 (Core ops, performance & drift):** `/api/health` checks Postgres (`select 1`, 503 on failure); `HOST=127.0.0.1` loopback default (confirmed `.env` does not override); `X-API-Key`/`cf-access-jwt-assertion` log redaction; separate `calories_test` DB with strict `_test` suffix guard; PWA precache trimmed to 948 KiB (WASM & Trends excluded, hashed-only `/assets/` runtime cache, production sourcemaps off); `useWarmCache` stops prefetching `myFoods`/90d weights; `GET /api/foods/mine` ETag revalidation; daily CSV export defaults to last 366 days when `from` omitted; travel timezone & past-date Add banners.
- **Phase 14 (Usuals & curation first, then remaining reliability, ops hardening, UI polish & long-term drift): DONE, signed off 2026-12-16 (`e7b0fee`).**
  - **Current baseline (2026-12-16):** latest migration is `0031_phase14_curation_and_pins.sql` (next is `0032_...`), **376 tests passing** against `calories_test`, `npm run typecheck` and `npm run build` clean, deployed live on `http://127.0.0.1:3000` (`commit=e7b0fee`).
  - **Completed in Phase 14 (matching `9a48b04` priority order & overreach cuts):**
    1. **WS1 (Must-fix tab-bar bug + literal lowest-of-day canonical weight):** fixed `TabBar.tsx` hiding permanently after meal `+` → iOS swipe-back (unmounting an autofocused input never fires `focusout` in WebKit; re-syncs on route change, `popstate`/`pageshow`/`visibilitychange`/`blur`, and detached-element check while hidden). Changed `pickCanonicalWeights` (`apps/api/src/lib/weights.ts`) to pick the **literal lowest reading of the day across ALL origins** (no authority tiering; tie-break: earliest `measuredAt`); fixed TDEE, CSV export, and Apple Health export bypasses; deleting canonical promotes next-lowest (`multiWeights.db.test.ts`).
    2. **WS2 (Usuals: pinned staples, frequency ranking, repeat-yesterday):** `user_food_prefs` table (`0031_phase14_curation_and_pins`), `GET /api/foods/usuals`, `PUT /api/foods/pinned/reorder`, `POST /api/log/repeat-yesterday` (transactional default skip + missing-food guard + sequential awaited Undo that restores replaced defaults), 2-column Pinned staples grid with Reorder mode (dedicated `⠿` pointer-capture drag handle + fresh `pointerup` coordinates + `↑`/`↓` buttons, tile body remains scrollable, never hijacks long-press) + `Usuals | Recent` toggle (frequency-ranked usuals + strictly-last-logged recents preserving banana regression) + long-press pin/unpin on `FoodPicker.tsx`, and `Repeat yesterday` in `Today.tsx` slot menu (with occupied/default confirmation prompts).
    3. **WS3 (Manual curation + dedicated `/curation` screen):** `PATCH /api/foods/:id/prefs` (atomic DB transaction supporting optional `photoDataUrl` upload alongside prefs so failed saves never leave orphan photos), `GET /api/foods/curation-queue` (uncapped frequency queue + resumable `X of Y polished` progress), `GET /api/foods/:id/icon-candidates` (deduped uploaded/cached, FatSecret, OFF UPC, OFF search flagged, curated generics), `FoodCurationEditor.tsx` (strict `isSuccess` hydration + value-diff dirty flags + staged photo crop/zoom `0.5×–2.5×` with live 56×56 preview; display-name override on any food including FatSecret/USDA/OFF with original name retained/searchable & refresh-safe), prefs/icons applied on every food response path (`GET /:id`, `PATCH /:id`, `POST /external`, `GET`/`PUT /barcode/:code` including `conflicts[]`, `Foods`, `FoodAttributesDetail`, `Favorites`, `Defaults`), per-food `Customize` in `QuantitySheet` (distinct `<Sheet>` keys + `beforeClose` dirty guard), and `/curation` (`Polish` button on Foods).
    4. **WS4 (Automatic icon polish — quality scoring de-scoped 2026-12-16):** `FoodIcon.tsx` upgraded to 56×56 px (12 px radius) on Add/search/Foods/pinned/detail/curation and 48×48 px on Today, contain-on-light-tile (`#FAF8F5`) with mild contrast/saturation polish; curated generic vector icon set (`packages/shared/src/genericIcons.ts`); `icons.ts` respects `isManual` and prefers curated generic over search-matched OFF for generic staples (exact-UPC OFF still wins; automated image quality scoring de-scoped — manual Polish queue handles bad photos).
    5. **WS5 (Trust & UI polish, trimmed):** global `MutationCache` error toast (`toastStore.ts`, `ErrorToast.tsx`), pending-removal failure retry + undo survives backgrounding, user-scoped read-only offline snapshot (`offlineSnapshot.ts`, cold-start `me` cache, timeout fallback, universal non-GET mutation gate in `request()`, cleared post-auth on login/register/logout — no write outbox), `Sheet.tsx` `beforeClose` gate before leave animation + `EntrySheet` refetch-on-open & `loadedUpdatedAt` 409 guard + `QuantitySheet` `status` dirty tracking, exact per-slot `GET /api/log/occupied` (respecting `slotActiveOnDate`) wired into `CopySheet` / `ApplyFavoriteSheet` (submit disabled while loading), Today `hasExplicitPlanned` stale-planned banner & `GET /api/weights/latest` (`measuredOn <= today`, `['weights', 'latest']` key) silent-failure weigh-in/scale banners + empty-state actions, Add midnight–4 AM date prompt, grocery-scan queue persistence + 5 s duplicate cooldown + seeded `hitSeq`, 4-hour weigh-in plate expiry keyed by date+slot, settled ~500 ms food-scale stability filter + reading age + 12 s GATT timeout, two-tap arm on favorite Delete / slot Remove / agent Disconnect & Revoke, and CLI password reset (`node --env-file=.env apps/api/src/cli/reset-password.ts <email> <new-password>`).
    6. **WS6 (Scale, Trends, Goals & Agents, trimmed):** Settings `scaleMinLb`/`scaleMaxLb` round-trip in `GET`/`PUT /api/profile` (with full + partial `min < max` server validation, refetch-safe mid-edit guard, and legacy-invalid non-blocking save), `WeightCard` manual-overwrite confirm & >5 lb sanity warning + date-windowed 7-day trend + direction-toward-goal coloring, `Trends` same-window weight-rate combined line & `<ReferenceArea>` maintenance ±10% band + provenance label, `GoalsCard` live implied-kcal overlap warning & clearing-goal diff, archived-slot restore UI in Settings, and scrubbed stale MCP future-date wording.
    7. **WS7 (Ops & recovery hardening, trimmed):** `scripts/watchdog.ps1` starts Postgres before server, restarts wedged `cloudflared` on 2 public-probe failures, respects `stopped_restart_cap`, warns on 0 or >36 h backups; `GET /api/version` (`BOOT_VERSION` captured eagerly at process startup from `apps/api/package.json` + `.git/HEAD`/`packed-refs`) + `GET /api/ops/status` + `OpsStatusCard` in Settings; `scripts/deploy.ps1` one-command deploy (build → backup → migrate → restart → assert live `/api/version` commit == `git HEAD`); `scripts/backup-db.ps1` mandatory `pg_restore --list` verification + SHA256 + `BACKUP_SECONDARY_DIR` off-machine copy (nonzero exit on failure, documented in `.env.example`) + tested `scripts/restore-db.ps1`; `listener/body_scale_service.py` per-reading error isolation, dead-letter file for permanent 4xx, atomic queue writes, cached-address rediscovery, heartbeat file preserving active errors (with 15-min healthy-idle age-out), and 10/hr restart cap in `start-scale-listener.ps1`.
    8. **WS8 (Performance & drift, trimmed):** `GET /api/foods/mine` SQL `LIMIT`/`OFFSET` pagination (omitting ETag on paginated slices; `Foods.tsx` client-side filter/sort + "Show more" 100-row DOM slicing), concurrent USDA/OFF GTIN variants (no negative-caching on partial failure), bounded-concurrency (3) meal-photo matching with per-item degradation, chunked (200-row writes, 500-key dedupe lookups) health imports + streaming Apple Health XML reader in `AppleHealthCard.tsx`, React Query / `AbortController` `AbortSignal` threading across search surfaces (`FoodPicker`, `Favorites`, `Defaults`, `MealPhotoSheet`), and non-blocking async stale-food refresh (FatSecret/USDA/OFF) with user-visible `staleRefresh` notice & >10% macro-shift logging.
- **Phase 15 (Icon choices that don't suck): DONE, signed off 2026-12-16 (`b77577f`) + UPCitemdb pack-shot restore & prefetch follow-up (2026-12-16).**
  - **Current baseline (2026-12-16):** latest migration is `0033_packshot_cache.sql` (next is `0034_...`), **394 tests passing** against `calories_test`, `npm run typecheck` and `npm run build` clean, deployed live on `http://127.0.0.1:3000`.
  - **Implemented:**
    1. **WS1 (Candidate pool expansion, dedupe & heuristic ranking):** `apps/api/src/lib/curation.ts` (`buildIconCandidates` / `getIconCandidates` with 5-min server cache, `food_barcodes` fallback when `foods.barcode` is null, and server-side filtering of dead/403/404 remote candidates so Polish never renders broken `?` tiles), `apps/api/src/lib/icons.ts` (`fetchOffImagesByBarcode`, `fetchOffImagesBySearch`), `apps/api/src/lib/walmart.ts` (`fetchWalmartImages` — **Nick-approved 2026-12-16 despite UPCitemdb trial tier; do NOT remove UPCitemdb without Nick's say-so** because direct `walmart.com` search is bot-challenged from his home IP; no affiliate API: primary UPCitemdb `lookup?upc=<variant>` across UPC-12, leading-zero EAN-13, and GTIN-14 forms until a verified hit → UPCitemdb brand+name `search?s=...` fallback → direct `walmart.com` brand+name fallback last, never barcode-only search, failing silently on bot challenge; verifies UPC/EAN/GTIN or brand+name before accepting or labeling `byUpc`; ranks `walmartimages.com`/`.ca` 400px white-bg pack shots first and accepts clean non-Walmart retailer/manufacturer images as lower-ranked `retailer` candidates with honest source labels; persistent 30-day success / 5-min failure cache in PostgreSQL `0033_packshot_cache.sql` + in-memory mirror), `apps/api/src/lib/packshot-prefetch.ts` + `apps/api/src/scripts/prefetch-packshots.ts` (idempotent, resumable top-50 barcoded food prefetch spaced for UPCitemdb trial limits, never re-fetching cached successes; first run cached 17/20 hits before clean HTTP 429 stop at 21/50 — re-run `node --env-file=.env --experimental-strip-types apps/api/src/scripts/prefetch-packshots.ts` later to finish items 21–50), `apps/api/src/lib/photoNormalize.ts` (`computeDHash`, `hammingDistance`, `analyzePhotoHeuristics`), and `foodBestImageUrl` (`large -> medium -> thumb`) in `packages/shared/src/attributes.ts`. Aggregates FatSecret siblings (large size), OFF exact-UPC multi-image + top ~8 name-search hits, Walmart + UPCitemdb retailer pack shots, and matched curated generic (no arbitrary unmatched generics); perceptually deduplicates via 64-bit dHash (`<= 6`, keeping highest-scored candidate and collapsing OFF `.100/.200/.400/.full` size variants + auto-cached Current); ranks clean pack shots ahead of cluttered/dark photos without auto-rejecting; caps **total** candidates at `<= 12` while guaranteeing `isCurrent` survives; preserves exact server-ranked order in `FoodCurationEditor.tsx` (with honest source pills and client-side `onError` broken-tile hiding) and applies generic-ahead-of-auto-cached-photo consistently in `FoodIcon.tsx` (`hasManualPhoto` + `!barcode`) across Add, Today, Foods, Defaults, Favorites, and Polish.
    2. **WS2 (Snap-a-photo, crop-any-photo & server normalization):** `0032_phase15_photo_originals.sql` adds `original_mime` / `original_data_base64` on `food_photos` for non-destructive re-cropping (`GET /api/foods/:id/photo?original=1` and `?w=<width>` downscaling); `keepExistingOriginal` preserves the true original when re-cropping a saved photo and `originalSourceUrl` retains the uncropped remote candidate when cropping a candidate; `apps/api/src/lib/safeImageFetch.ts` restricts `GET /api/foods/icon-proxy` and remote `url:` caching to allowlisted food/retailer image hosts (OFF, FatSecret, Walmart, major US retail CDNs) plus exact HTTPS URLs registered by server-side UPCitemdb lookups, with DNS private-IP checks, manual redirect validation, streaming byte cap, raster-only MIME allowlist (never SVG), and `X-Content-Type-Options: nosniff`; uncropped remote picks normalize + replace original + fail 400 on error (never leaving `url:` hotlinks); picking auto-cached Current flips `is_manual = true`; `normalizeFoodPhoto` (`sharp`) preserves user-cropped framing 1:1 (`skipReframe: true`) and polishes uncropped subjects before `#FAF8F5` padding so tile color never shifts; `PhotoCaptureModal.tsx` (rear camera with ambient audio session, square framing guide, best-effort tap-to-refocus hint where supported, torch, fallback input) and `GuidedCropEditor.tsx` (pinch/drag/zoom sample box, rotate 90°, auto-scroll into view, live 56px light-bg & 48px dark-bg previews).
    3. **WS3 (217-icon MIT generic set + strict fruit-first matcher):** shipped 217 static SVGs in `apps/web/public/icons/food/` (123 Microsoft Fluent Emoji Flat + 58 Iconito Free Food + 36 custom/recolored flat fruit/staple gaps, zero CDN, MIT notices in `LICENSES.md`). Exhaustive fruit coverage (34+ distinct fruit slugs). All 36 pre-Phase-15 `generic:<slug>` overrides keep resolving. Tightened `matchCuratedGenericIcon` with word boundaries, name-first specificity, and false-friend exclusions. Searchable category-grouped generic picker with variety aliases (`Honeycrisp`, `Hass`, `seedless`). Light-tile `#FAF8F5` consistent glyph fallback in `FoodIcon.tsx`.
    4. **WS4 (Polish queue QoL):** `getCurationQueue` re-sorts polished items to bottom; `Curation.tsx` smoothly anchors the editor card header on `Save & Next` without jumping to page top; Polish **Save** stamps `curated: true` without forcing advance; `"Current"` badge + server-ranked tiles in `FoodCurationEditor.tsx`; client-side max-1200px JPEG normalization handles >4 MB / decodable HEIC uploads gracefully.
- **Post-Phase 15 UX, Photo Cache-Bust & Polish Queue Fixes (2026-12-16): DONE, signed off.**
  - **Current baseline (2026-12-16):** latest migration is `0033_packshot_cache.sql` (next is `0034_...`), **395 tests passing** against `calories_test`, `npm run typecheck` and `npm run build` clean, deployed live on `http://127.0.0.1:3000`.
  - **Implemented:**
    1. **Today long-press menu (`apps/web/src/routes/Today.tsx`):** stationary long-press on non-default Today entries now opens an action dialog with **Add another** (logs an identical entry in the same meal slot/date/status), **Remove**, and **Cancel**.
    2. **Food photo cache-busting (`packages/shared/src/schemas.ts`, `apps/api/src/lib/foods.ts`, `log.ts`, `planning.ts`, `curation.ts`, `apps/api/src/routes/foods.ts`, `apps/web/src/components/FoodIcon.tsx` + all screen call sites):** added `photoVersion` (`food_photos.updated_at` epoch ms) to food/entry/meal responses and appended `?v=<photoVersion>` in `FoodIcon` so replacing a cached OFF photo with a Walmart pack shot updates immediately across all screens; `GET /api/foods/:id/photo` sends `private, max-age=31536000, immutable` when `?v=` is present and `private, no-cache` (ETag revalidation) when omitted.
    3. **Fiber color (`apps/web/src/styles.css`):** changed `--color-fiber` from green to pink/magenta (`oklch(0.73 0.15 332)`) so it is distinct from both Calories (cyan/blue) and goal-met green (`--color-lean`).
    4. **Polish queue scope & direct Polish entry points (`apps/api/src/lib/curation.ts`, `apps/web/src/routes/Curation.tsx`, `Foods.tsx`, `NewFood.tsx`, `EntrySheet.tsx`, `apps/api/test/phase14Curation.db.test.ts`):** `getCurationQueue` now includes ALL visible DB foods (logged, opened-from-search, barcode-scanned, custom, barcode-reassigned; unopened transient search hits stay out), ordered logged-first (freq desc, recency tiebreak) then never-logged (newest cached/created first), with polished items sinking to the bottom within each group and progress counts covering the full queue. Added direct `FoodCurationEditor` access from **Today `EntrySheet`** (`Polish / Customize`), **Foods tab** (tapping any public/shared food opens `Customize name & icon` with a `Manage…` link for hide/merge/delete, plus `Polish` in `SelectionBar` for single-item selection), and **Edit custom food** (`NewFood.tsx`). Regression-tested and live-verified on `http://127.0.0.1:3000`.
- **Post-Phase 15 5-Tab UI Fixes & Foods Delete Cleanup (2026-12-16): DONE, approved (`61957dd`).**
  - **Current baseline (2026-12-16):** latest migration is `0033_packshot_cache.sql` (next is `0034_...`), **399 tests passing** against `calories_test`, `npm run typecheck` and `npm run build` clean, deployed live on `http://127.0.0.1:3000`.
  - **Implemented:**
    1. **Shared entry/add servings stepper (`packages/shared/src/units.ts`, `apps/web/src/components/ServingChips.tsx`, `EntrySheet.tsx`, `FoodPicker.tsx`, `apps/api/test/servingPortion.test.ts`):** `EntrySheet` now shares `ServingChips`, `matchServingPortion`, and `stepPortionCount` with `QuantitySheet` — neat half-step multiples pre-select on open, `− [count] +` steps or accepts typed counts with two-way gram sync, manual gram/scale edits clear selection, and `gramsUnknown` foods keep the `Servings` stepper.
    2. **Sheet stability & visible `✕` (`Sheet.tsx`, `EntrySheet.tsx`):** stabilized `beforeClose`/`onClose` via refs (fixing `body.style.overflow` getting stuck `'hidden'` on re-render), added a 220 ms `leaving` fallback timer, auto-scrolled to top on blocked close, added an accessible `✕` close button to all sheet headers, and upgraded `Keep editing`/`Discard` buttons and `grid-cols-2` Date/Time row in `EntrySheet`.
    3. **Planned card layout (`Today.tsx`, `FoodIcon.tsx`):** planned cards drop grams (showing `kcal` + green high-protein dot + check button only), use compact `xxs` (36×36) icons and tighter padding so kcal never clips at 375 px, and wrap long food names to 2 lines (`line-clamp-2`). Eaten cards keep `grams · kcal`.
    4. **Add back navigation (`FoodPicker.tsx`):** pushes a synthetic same-URL history entry while `QuantitySheet` is open so browser/iOS Back closes the sheet and keeps `/add` search/recents state intact instead of jumping to the previous tab.
    5. **Duplicates, Merge targets & Foods Delete/Hidden cleanup (`apps/api/src/lib/dedupe.ts`, `packages/shared/src/search.ts`, `DuplicatesCard.tsx`, `Foods.tsx`):** `findDuplicates` groups by effective display name across both custom and used shared foods and merges via `bulkFoods` (`allowShared = true`); `dedupeCandidates` also checks `originalName`; `MergeSheet` rows show `SourceBadge`, `kcal/100g`, log count, and last-logged date; singleton (<2-food) category options are hidden; removed the `Hidden` top filter tab and redundant `Hide` button in favor of plain **Delete** + a quiet **"Restore removed foods"** link at the bottom of Foods.
    6. **Trends, Week, Defaults, Settings & Polish polish (`Trends.tsx`, `WeightCard.tsx`, `Week.tsx`, `Defaults.tsx`, `Settings.tsx`, `GuidedCropEditor.tsx`, `Today.tsx`):** Recharts tooltips dismiss on scroll/touchmove; Weight card labels its slope `30-day trend` and Calories card uses the same regression only for spans ≥ 14 d; Share summary adds a `<textarea>` clipboard fallback; Trends range persists in `sessionStorage` across Best-day navigation; Week macro cards headline `spentSoFar / weeklyTarget` matching `Pace` (+ separate `+planned` line); Yesterday/non-today slot menus say `"Repeat previous day's <Slot>"`; Defaults `Back` returns via `navigate(-1)` (fallback `/favorites`); Settings `OpsStatusCard` flags `Needs attention` when scale listener heartbeat or backup is missing; `GuidedCropEditor` scrolls cleanly above the tab bar.
- **Post-Phase 15 Vision 3-Model Fallback Chain (2026-12-17): DONE.**
  - **Implemented:**
    1. **Shared vision fallback client (`apps/api/src/lib/vision.ts`):** unified Gemini + Anthropic image-completion helper shared by `label.ts` and `meal-photo.ts`, trying 1st → 2nd → 3rd choice Gemini models (`gemini-3.7-flash` → `gemini-3.5-flash-lite` → `gemini-3-flash-preview`) with a **10 s per-attempt timeout** (`DEFAULT_VISION_TIMEOUT_MS = 10_000`), automatically failing over on timeouts, network errors, `404`, `429`, and `5xx` responses (skipping remaining models for a provider on `401`/`403`, and falling back to Anthropic as a final cross-provider backup when both keys are configured).
    2. **Env config & logging (`apps/api/src/env.ts`, `.env.example`, `apps/api/src/index.ts`, `apps/api/src/routes/foods.ts`):** updated `GEMINI_MODEL` default to `gemini-3.7-flash`, added optional comma-separated `GEMINI_MODELS` override, logged the active fallback chain at boot, and logged per-attempt model failures and fallback successes via Fastify `req.log`.
    3. **Tests (`apps/api/test/label.test.ts`, `apps/api/test/mealPhoto.test.ts`):** added 4 unit tests covering 1st → 2nd → 3rd failover on `503`/timeout, cross-provider Gemini → Anthropic fallback, `GEMINI_MODELS` parsing/resolution, and meal-photo fallback.
- **Post-Phase 15 Bug Fixes, Load Speed, Sugar-Alcohol Inference, Icon Contrast/Sizing & Voice Logging (2026-12-19): DONE.**
  - **Current baseline (2026-12-19):** latest migration is `0035_voice_pending.sql` (next is `0036_...`), **418 tests passing** against `calories_test`, `npm run typecheck` and `npm run build` clean, deployed live on `http://127.0.0.1:3000`.
  - **Implemented:**
    1. **Manual weight date & BIA body fat display removal (`WeightCard.tsx`, `BiometricsCard.tsx`, `Trends.tsx`, `me.ts`, `export.ts`, `mcp.ts`):** added a changeable date picker (`max={today}`, past allowed, future blocked both client- and server-side) to the manual weight form; appends a separate `origin: 'web'` reading and warns before adding alongside an existing scale reading on that date (lowest-of-day canonical handles multiples). Removed scale BIA BF% (and impedance) display from `WeightCard`, `WeightHistoryList`, `BiometricsCard` (now Waist + Caliper BF% only), CSV weights export, and MCP `get_latest_scale_reading` text (display removal only — no DB data destroyed).
    2. **Initial app load speed (`packages/shared/package.json`, `app.ts`, `offlineSnapshot.ts`, `queries.ts`, `Today.tsx`, `EntrySheet.tsx`):** added `"sideEffects": false` to `@eats/shared` (tree-shaking `zod` + 127 schemas out of the browser bundle; initial JS reduced ~29% from 619.6 KB to 437.9 KB raw), lazy-loaded Today's modal sheets (`EntrySheet`, `CopySheet`, `FavoriteMealSheets`, `FoodCurationEditor`, `EditNutritionSheet`, `VoiceConfirmSheet`, `VoicePendingSheet`), added frame-1 `localStorage` snapshot hydration (`peekMeSnapshot` / `peekDaySnapshot`) eliminating the serialized `/me` → `/day` waterfall, deferred non-critical Today banner/adjacent queries, skipped Postgres `resolveSession` on static asset paths, and added `Cache-Control: public, max-age=31536000, immutable` on `/assets/*`.
    3. **Edit food nutrition from Today (`EditNutritionSheet.tsx`, `EntrySheet.tsx`, `schemas.ts`, `log.ts`):** added **Edit nutrition** in Today's entry detail sheet exposing Calories, Fat, Carbs, Protein, **Fiber**, Per serving / Per 100 g toggle, live Net carbs, and collapsible label details, with explicit scope choice (**Update food & this entry** vs **future logs only**, or personal copy for public foods); extended `PATCH /api/log/:id` with `foodId` and `refreshNutrition`.
    4. **Sugar-alcohol factor inference & DB backfill (`nutrients.ts`, `external.ts`, `usda.ts`, `off.ts`, `foods.ts`, `label.ts`, `NewFood.tsx`, `0034_backfill_sugar_alcohol_factor.sql`):** extended `inferSugarAlcoholFactor(name, brand?, ingredients?)` with ingredient-order tiebreaking; wired into external search/barcode (`upsertExternalFood`, `upsertOffFood`), label capture (`suggestedSugarAlcoholFactor` from visible ingredients), and custom food creation (`NewFood.tsx`); backfilled existing DB rows (including USDA *Atkins Peanut Butter Flavored Treat Cups* → `0.5` via USDA ingredients).
    5. **Icon contrast & size/fill bump (`FoodIcon.tsx`, `FoodCurationEditor.tsx`, `GuidedCropEditor.tsx`, `photoNormalize.ts`, `Today.tsx`, `Foods.tsx`, `FoodPicker.tsx`):** upgraded icon tile background to slate-300 (`#CBD5E1`, synced in `TILE_BG`), `border-black/20`, inner shadow, and tight dual SVG drop-shadow; bumped Today entries (`xxs`/`xs` → `xs`/`sm`, 48px planned / 56px eaten, trimmed `py-1.5`), Foods & Add/FoodPicker full-width rows (`sm` → `md`, 64px), and category glyph fill ratio to ~67–70% across all sizes.
    6. **Voice-note logging — in-app hold-to-talk + iOS Shortcut (`voice.ts`, `voicePending.ts`, `log.ts`, `rest.ts`, `env.ts`, `0035_voice_pending.sql`, `VoiceLogButton.tsx`, `VoiceConfirmSheet.tsx`, `VoicePendingSheet.tsx`, `Today.tsx`, `Settings.tsx`):**
       - MCP/DB tool-calling LLM parser (`search_my_foods`, `get_usuals_and_recents`, `search_external_foods` across FatSecret → USDA → Open Food Facts) resolving to existing `foodId`s first (plus DB cross-check on `(source, sourceId)`/barcode to prevent spurious `New` flags or duplicates), deterministic gram/serving conversion, configurable provider order (`VOICE_PROVIDER_ORDER`, `VOICE_TRANSCRIBE_ORDER`, optional `OPENAI_API_KEY`), and fast-first Gemini voice chain (`gemini-3.5-flash-lite` → `gemini-3-flash-preview` → `gemini-3.7-flash`).
       - Deterministic high-confidence auto-commit (`assessVoiceItemConfidence` + `canAutoCommit`): all-matched unambiguous notes commit immediately on Today with an 8-second **`Logged N items (XXX kcal)` + `Undo`** toast (`POST /api/log/voice/undo`); new, unmatched, ambiguous, or low-confidence items open `VoiceConfirmSheet` with per-row **Approve / Skip** for new foods (skipped items enqueue into `voice_pending_approvals`).
       - iOS Shortcut / Action Button (`POST /v1/voice/log`, `POST /v1/voice/undo`, authenticated via revocable hashed Secret phrases, setup card in Settings): commits matched existing foods atomically, never creates unapproved external foods (enqueues them into `voice_pending_approvals` grouped by voice note for Today's pending approvals banner + `VoicePendingSheet` with per-row Approve/Dismiss and Approve all), and logs nothing on failure.
       - Tests: 15 new unit & DB tests in `apps/api/test/voice.test.ts` and `apps/api/test/voice.db.test.ts`.
- **Today long-press fixes (2026-12-19): DONE (`94821fd`, `7b65507`).**
  - **Long-press menu on default-meal items (`Today.tsx`):** the Add another / Remove menu was disabled for
    `fromDefault` entries, so holding one (e.g. Half & Half) only started drag-to-move and showed the
    floating name label. Now enabled for every entry: **Add another** logs a regular extra entry;
    **Remove** on a default item calls `materializeDefault` `action: 'delete'` (skips that item for that
    day only, default meal unchanged) with a "Default meal item" note in the dialog. Drag label still
    appears briefly at 350 ms before the menu at 550 ms (drag before then to move the item).
  - **iOS callout guard (`FoodIcon.tsx`, `styles.css`, `FoodPicker.tsx`):** all `FoodIcon` `<img>`s are
    `draggable={false}` + `pointer-events-none`, and a `.no-callout` class (`-webkit-touch-callout: none`,
    `-webkit-user-drag: none`, `user-select: none`) is on long-press rows (Today entries, Add-screen
    pin/unpin rows) so iOS image/text previews never steal the hold.
  - No new migration; still **418 tests passing**, typecheck and build clean, deployed live.
  - **Move to… (2026-12-19, approved by Nick, `cd23cac`):** the long-press menu also has **Move to…** listing the day's other meal
    slots (shares `moveEntryToSlot` with drag-to-move; default items move for that day only).
  - **Mic after scanning (2026-12-19, approved by Nick, `cd23cac`, `VoiceLogButton.tsx`):** the scanner/photo capture set
    `navigator.audioSession.type = 'ambient'`, which sticks for the page and blocks recording, so the mic
    failed with "Couldn't access the microphone" until the PWA was relaunched. Voice now sets
    `'play-and-record'` before `getUserMedia` (one retry on stale-capture errors) and `'auto'` after;
    the error now shows the DOMException name.
  - **Mic tap-or-hold (2026-12-19, approved by Nick, `4197594`, `VoiceLogButton.tsx`):** a press shorter than 400 ms (`TAP_MAX_MS`)
    is a tap: recording keeps going ("Listening… tap to send") until the next press stops it; a longer
    press is hold-to-talk as before. `startingRef` blocks a double start while `getUserMedia` is pending.
  - **Voice meal = Settings meal times (2026-12-19, approved by Nick, `4197594`, `pickVoiceFallbackSlot` in `apps/api/src/lib/voice.ts`):**
    with no meal spoken, voice (in-app and the iOS Shortcut) picks the slot whose Settings time is
    closest to now (`guessSlot`, same as Add), not the fixed AI windows (`guessMeal`, now only used when no
    slot has a time). A 6:07 PM note had gone to Dinner (fixed 5:30–6:30 window) instead of Snacks (7 PM).
    Now **420 tests passing**.
  - Note: `npx prettier` from Git Bash ignored `.prettierrc.json` (`printWidth: 88`) and reflowed whole
    files; don't run it blind on large files.
- **Dual auth for Gemini: secret phrase OR OAuth 2.1 (2026-12-21): DONE (`0f6aff0`), Gemini verified live by Nick 2026-12-21.**
  - **Current baseline (2026-12-21):** latest migration is `0036_oauth_dual_auth.sql` (next is `0037_...`),
    **447 tests passing** against `calories_test`, `npm run typecheck` and `npm run build` clean, deployed
    live (backup + migrate + restart via `scripts/deploy.ps1`).
  - **Audit finding:** most of OAuth 2.1 already existed (Phase 6: DCR, PKCE S256, RFC 8707 resource
    binding, RFC 9728/8414 metadata, hashed opaque tokens, rotation). Gemini already connected via DCR as
    client "Google". Gaps fixed: single coarse `log` scope; refresh reuse only refused the token (no family
    revocation) and rotation wasn't atomic; no DCR client cap; no static-client fallback or confidential
    clients; `GET /oauth/authorize?client_id=x` returned **500** (non-uuid reached Postgres) — now 400.
  - **Secret phrase path unchanged:** `api_tokens` / `resolveToken` untouched; an owner from a secret
    phrase has no `scopes` and `hasScope` always passes. Verified live 2026-12-21: the scale listener's
    phrase gets all 23 tools on `https://<domain>/mcp` and `200` on `/v1/tools/get_goals` (x-api-key).
  - **Scopes (`apps/api/src/lib/oauth.ts`):** `health:read`, `health:write` (+ `offline_access`). `log` is a
    permanent **alias = read + write**: existing `log` tokens keep working and refresh keeps the stored
    scope byte-for-byte; a client asking for `log` now gets `health:read health:write`. No scope requested
    = read + write. Consent page lists Read and a ticked **Change (health:write)** checkbox; unticking it
    grants read-only. `READ_TOOLS` lists the 11 read tools; **any tool not listed needs `health:write`**
    (fails closed). Enforced server-side on `/mcp` (tools/list filtered; tools/call → `403` +
    `WWW-Authenticate: Bearer error="insufficient_scope"`) and on `/v1/*` (tools by tool; scale reading,
    health import, voice log/undo = write; health export = read).
  - **Audience:** tokens are opaque; `oauth_tokens.resource` (bound at /authorize, must equal
    `<PUBLIC_URL>/mcp`) is compared on every request with expiry and revocation (no cache). `/v1/*`
    accepts the same tokens as part of the same protected resource.
  - **Refresh rotation:** `oauth_tokens.family_id` (migration 0036). Rotation claims the row atomically;
    presenting an already-rotated/revoked refresh token, or another client's, revokes the whole family.
    Authorization codes are claimed atomically too (replay revokes that user+client's tokens).
  - **DCR:** 20/hour/IP rate limit (existing), ≤10 redirect URIs (https or loopback, no fragment, ≤2000
    chars), cap `DCR_MAX_CLIENTS = 50` dynamic clients (unused registrations >24 h old are pruned first,
    else `429`). Registration grants nothing. `token_endpoint_auth_method` `none` (default) or
    `client_secret_post`/`_basic` (secret returned once, stored SHA-256 only in `oauth_clients.client_secret_hash`).
  - **Static client fallback (optional, off):** `OAUTH_STATIC_CLIENT_ID` / `_SECRET` / `_NAME` (default
    "Gemini") / `_REDIRECT_URIS` in `.env` (names in `.env.example`); upserted into `oauth_clients` at boot
    under a derived uuid. Empty redirect list accepts only `https://oauth-redirect.googleusercontent.com/{r,a}/<id>`.
  - **Authorize gating (threat model, comment in `routes/oauth.ts`):** Cloudflare does **not** PIN-gate
    `/oauth/authorize` on this host (live: it answers `400` from the app; `/login`, `/api/*`, `/` → `302` to
    Access). Completing it still requires the app's `eats_session` cookie, which only `/api/auth/login`
    issues — and that is behind the PIN — so a session proves PIN + app password. GET without a session →
    `302 /login`; POST without one → `401`; POST also needs the HMAC CSRF token and explicit Allow
    (cookie is SameSite=Lax). The consent page now shows the redirect host. Leaving `/oauth/authorize` on the
    Cloudflare bypass is accepted (see "Decided: do not raise again").
  - **Instant revocation (OAuth only, secret phrases untouched):** Settings → Agent access → Disconnect
    (per app), or `node --env-file=.env apps/api/src/cli/revoke-oauth.ts` (all apps; `--list` to see them;
    or pass client ids). Effective on the next request, no restart.
  - **Tests:** `apps/api/test/oauth.test.ts` (scope parsing/alias, tool classification, static client,
    redirect rules, client secrets) and `apps/api/test/oauthDualAuth.db.test.ts` (14 end-to-end cases:
    static path, 401 + metadata, full DCR→authorize→token→/mcp with hash-only storage, PKCE mismatch,
    expired/revoked/wrong-audience, scope enforcement on /mcp and /v1, legacy `log`, authorize gating,
    refresh rotation + family reuse revocation, code replay, DCR cap, confidential client, static client,
    bulk revoke).
  - **Live checks done (2026-12-21):** both RFC 9728 paths and RFC 8414 metadata `200` with issuer
    `https://<domain>`; unauthenticated `POST /mcp` → `401` with `resource_metadata` and
    `scope="health:read health:write"`; `/oauth/token` unknown client → `401`; `/oauth/register {}` → `400`.
    **Gemini verified live by Nick (2026-12-21, PASS):** Gemini web custom MCP → `https://<domain>/mcp`
    → PIN/login → consent → read and log worked; the DB shows a new "Google" grant with
    `health:read health:write offline_access` issued 12:22 PM and used 12:23 PM. Legacy grant also seen
    live: Claude's existing `log offline_access` grant refreshed at 12:17 PM and was used at 12:19 PM
    with no reconnect (ChatGPT not separately observed).
  - **Watchdog tunnel-restart loop (fixed 2026-12-21, approved by Nick, `fd7ee34`):** `scripts/watchdog.ps1` probed
    `<PUBLIC_URL>/api/health`, which Cloudflare Access answers with a `302` to the PIN page, so from
    2026-12-16 12:29 it "failed" and restarted `cloudflared` every 5 minutes (1,437 restarts), briefly
    dropping the tunnel (seen live as Cloudflare `530`/`1033`). It now probes the PIN-bypassed
    `/.well-known/oauth-protected-resource` (served by the app) with redirects off: `200` with
    `resource == <PUBLIC_URL>/mcp` = healthy; a `302` to `cloudflareaccess.com` = path gated, logs a
    warning and does **not** restart; anything else twice = restart `cloudflared`. Uses
    `HttpWebRequest` because PS 5.1 `Invoke-WebRequest -MaximumRedirection 0` throws without the
    response. Verified 2026-12-21: 200 / 302-gated / 404 classified correctly; a full watchdog run logged
    nothing and did not restart the tunnel, and the 12:19 PM scheduled run logged no restart. The scheduled
    task runs the script file, so no reinstall needed. The server was not restarted for this script-only
    change, so `/api/version` reports `0f6aff0` until the next deploy/restart.
  - **Drizzle snapshot drift fixed:** 0033/0035 were hand-written, so `db:generate` re-emitted those
    tables; `0036_oauth_dual_auth.sql` was trimmed to the OAuth changes and its snapshot now matches the
    schema (a second `db:generate` reports no changes).
- **Runtime state moved out of OneDrive (2026-12-21): DONE, verified live.**
  - **Current baseline (2026-12-21):** latest migration is `0036_oauth_dual_auth.sql` (next is `0037_...`),
    **450 Node tests + 2 Python tests passing**, `npm run typecheck` and `npm run build` clean.
  - **Code changes:** added `scripts/RuntimePaths.ps1` (`LOGS_DIR`, `CAPTURES_DIR`, `BACKUPS_DIR`,
    `BACKUP_SECONDARY_DIR` with backward-compatible repo-relative defaults) wired into `start-server.ps1`,
    `start-scale-listener.ps1`, `watchdog.ps1`, `backup-db.ps1`, and `restore-db.ps1`; hardened
    `backup-db.ps1` secondary copy to unlink + `[System.IO.File]::Copy` with 5-attempt retry (never
    `Move-Item`, preserving NTFS destination ACL inheritance into OneDrive); updated
    `listener/body_scale_service.py` (`configure_captures_dir()`), `apps/api/src/env.ts`, and
    `apps/api/src/routes/me.ts` (`/api/ops/status` reads `BACKUPS_DIR` and `CAPTURES_DIR`); documented in
    `.env.example`; added `apps/api/test/runtimePaths.test.ts` and `listener/test_body_scale_paths.py`.
  - **Local PC migration & verification (2026-12-21):** created `C:\ProgramData\BodyTracker\{logs,captures,backups}`
    (granted task user `(OI)(CI)(F)`), migrated `captures\` and 16 `backups\calories-*.dump` files, set
    `LOGS_DIR`/`CAPTURES_DIR`/`BACKUPS_DIR`/`BACKUP_SECONDARY_DIR` in local `.env`, restarted
    `BodyTracker-Server` and `BodyTracker-ScaleListener`, verified `/api/health`, fresh logs & 30 s
    `scale-heartbeat.json` in `C:\ProgramData\BodyTracker\`, clean `watchdog.ps1` run, verified
    `backup-db.ps1` dump copied to OneDrive `Backups\BodyTracker` with inherited `(I)(F)` ACL, and deleted
    the old repo `logs\` (including locked `server-2026-12-21.err.log`), `captures\`, and `backups\` folders.
- **Global barcode scanner + voice mic FABs across all tabs (2026-12-21): DONE.**
  - Moved both pinned bottom FABs (bottom-left barcode scanner `fixed bottom-24 left-4 z-20` and bottom-right `VoiceLogButton` `fixed right-4 bottom-24 z-20`, both `bg-accent text-surface size-14 rounded-full`) from `Today.tsx` into `Shell` in `apps/web/src/App.tsx` so they stay visible across all tabs.
  - Both FABs resolve the active date from `/day/:date`, `/week/:date`, or `/add?date=...` (falling back to `useToday()`). Tapping the scanner navigates to `/add?date=<date>&scan=1` (preserving existing `slot`/`at` params if already on `/add`); `apps/web/src/routes/Add.tsx` reads `scan=1` to open the barcode scanner immediately and strips `scan` from the URL (`replace: true`). Voice log confirmations use global `showToast(..., { tone: 'info' })`.
- **API keys:** USDA FDC, FatSecret (Premier Free active via `FATSECRET_PREMIER=true`, scopes
  `basic premier barcode`, with automatic fallback to `basic`), and `GEMINI_API_KEY` (free tier on
  `generativelanguage.googleapis.com`, defaulting to 3-model chain
  `gemini-3.7-flash -> gemini-3.5-flash-lite -> gemini-3-flash-preview`, overrideable via `GEMINI_MODELS`,
  10 s per-attempt timeout; note `gemini-2.5-flash` returns 404 for this key) are in `.env` and all work
  (a missing key just disables that feature, logged at startup). The
  FatSecret allowlist has the home IP (error 21 "Invalid IP address" means the home IP changed: update it
  in the FatSecret console). **FatSecret covers the chains** (Chick-fil-A, McDonald's, Chipotle, Taco Bell
  found with full labels); some items have no gram weight (see `docs/data-model.md`).
- Open questions are at the end of SPEC.md; ask only when one blocks a decision, otherwise pick a
  sensible default and note it here.

## Layout
- `SPEC.md`: the spec. `docs/phase-0-plan.md`: the fork/hosting plan. `docs/data-model.md`: the data
  rules as implemented (nutrients, net carbs, sources, goals, origin, days). **Read it before touching
  the schema, nutrition math, sources or goals.** `docs/eats-upstream-README.md`: eats' original README.
- npm workspaces (package names still `@eats/*`):
  - `packages/shared/src/`: `nutrients.ts` (THE nutrient list + math; order is the macro order),
    `goals.ts` (target/limit/range goal math & canonical ordering), `nutrition.ts` (TDEE, lb/kg, ft+in/cm,
    slot guessing), `days.ts` (America/Chicago date keys & Sun–Sat week helpers), `origin.ts`,
    `schemas.ts` (zod request/response schemas), `search.ts`, `suggest.ts`, `foodScale.ts` (ESN00 BLE
    decoder), `units.ts` (`g | oz | lb:oz | mL | mL milk` conversion, `matchServingPortion`, `stepPortionCount`), `reports.ts` (streaks, best/worst
    days, Sun–Sat weekly & monthly rollups, RFC 4180 CSV, shareable summary), `attributes.ts` (tri-state
    allergens/dietary preferences, images, categories, food form, nutrient tags), `weeklyBudget.ts`
    (Sun–Sat weekly budget & per-remaining-day pace), `biometrics.ts` (waist in/cm, JP3 + 1-site caliper
    BF%), `expenditure.ts` (read-only 28-day adaptive maintenance), `conflicts.ts` (>15% cross-source check),
    `genericIcons.ts` (217 curated MIT + custom flat generic food icons, strict false-friend matcher & searchable aliases).
  - `apps/api/src/`: `index.ts` (entry), `app.ts` (Fastify, routes, `BOOT_VERSION`, serves the built web app
    when `WEB_DIST` is set), `db/schema.ts` + `db/migrations/` (Drizzle; through `0036_oauth_dual_auth`),
    `lib/` (foods, curation, icons, photoNormalize, safeImageFetch, walmart, packshot-prefetch, log, meals, meal-photo,
    apple-health, planning, weights, sources, usda, fatsecret, off, label, vision, oauth, tokens, dedupe,
    client-ip), `cli/reset-password.ts`, `cli/revoke-oauth.ts`,
    `routes/` (REST under `/api`, `planning.ts`, `biometrics.ts`, `health-sync.ts`, `export.ts` JSON v5 +
    `/api/export/csv`, `mcp.ts` at `/mcp`, `oauth.ts`, `rest.ts` at `/v1/*`).
  - `apps/web/`: `public/icons/food/` (217 static MIT Fluent Flat + Iconito + custom SVGs + `LICENSES.md`,
    zero CDN); `src/` React 19 + Vite + Tailwind PWA (`routes/` Today, Week, Defaults, Favorites, Curation, Add,
    NewFood, Foods, Trends, Settings, Login; `components/` including `BarcodeScanner.tsx`,
    `MealPhotoSheet.tsx`, `QuickAddSheet.tsx`, `AdaptiveExpenditureCard.tsx`, `BiometricsCard.tsx`,
    `AppleHealthCard.tsx`, `SourceBadge.tsx`, `SourceCredit.tsx`, `FoodAttributes.tsx`, `FoodPicker.tsx`,
    `FoodCurationEditor.tsx`, `PhotoCaptureModal.tsx`, `GuidedCropEditor.tsx`, `FoodIcon.tsx`,
    `ErrorToast.tsx`, `AmountUnitInput.tsx`, `ServingChips.tsx`, `FoodScale.tsx`, `Macros.tsx`, `DayTimeline.tsx`,
    `CopySheet.tsx`, `FavoriteMealSheets.tsx`; `lib/scanner.ts` barcode
    camera via self-hosted ZXing-WASM ponyfill + ambient audio session, `lib/foodScale.ts` Web Bluetooth
    singleton, `lib/useMealDrag.ts` drag-to-move + long-press-to-remove, `lib/offlineSnapshot.ts`,
    `lib/toastStore.ts`, `lib/labels.ts` 12-hour AM/PM formatters).
  - `apps/api/test/`: node:test (`*.db.test.ts` suites require `TEST_DATABASE_URL` pointing to `calories_test`
    with strict `_test` suffix guard; current count in Status).
- `scripts/`: PowerShell hosting scripts (`RuntimePaths.ps1`, `JobObject.ps1`, `start-server.ps1`,
  `restart-server.ps1`, `deploy.ps1`, `start-scale-listener.ps1`, `watchdog.ps1`, `backup-db.ps1`,
  `restore-db.ps1`, `install-tasks.ps1`). Runtime directories default to git-ignored `logs/`, `captures/`,
  and `backups/`, and are overridden in production `.env` to `C:\ProgramData\BodyTracker\{logs,captures,backups}`.
- `listener/`: Python Bluetooth scripts (`scan.py`, `read_body.py`, `read_food.py` with decoded ESN00
  protocol, `body_scale_service.py` persistent ESF-551 service, and `test_body_scale_paths.py`). Own `requirements.txt`.

## Rules from the spec (do not regress)
- **Macro order is always calories, fat, carbs, protein** — UI, REST, MCP responses, export, everything.
- **Food is stored per 100 g;** servings are a layer on top. Grams are the primary input. Body weight in lb (stored kg); height in ft & in (stored cm); times in 12-hour AM/PM.
- **Log entries snapshot nutrients** at logging time; editing a food never changes past days.
- **Goals are append-only** with an effective-from date. Default meals likewise apply from a date forward.
- **Unknown nutrients are null, never 0.**
- **AI never invents macros** when a database match exists; any AI estimate is labeled as one. The
  "push it" flow logs exactly what was agreed in the chat, with no recalculation.
- **Every write records its origin** (web, Claude, Gemini, Muse, API, scale listener).
- **Days are local to America/Chicago.**
- No paid nutrition APIs (Nutritionix, paid FatSecret tiers/add-ons) without Nick's explicit approval.
  FatSecret **Premier Free** ($0 grant, 2026-12-14) is approved for Phase 11 only (see Status above);
  attribution is required on every surface showing FatSecret content, and Premier behavior must degrade
  cleanly to Basic if the grant is revoked.
- iPhone Safari has no `BarcodeDetector`; eats uses the ZXing-WASM ponyfill (keep it).
- **Agent auth is dual:** secret phrases (full access, unchanged) OR OAuth 2.1 tokens limited to their
  scopes. A new read-only MCP tool must be added to `READ_TOOLS` in `apps/api/src/lib/oauth.ts` or it
  needs `health:write`. Keep `log` as the read + write alias; never accept a token whose `resource` is
  not `<PUBLIC_URL>/mcp`.

## Working rules
- Ask before deviating from what the user asked for in the current phase.
- **Public repo safety.** Remote `origin` → https://github.com/nickweseman/calorie_tracker (treat as PUBLIC).
  NEVER commit `.env`, databases, logs, API keys/tokens (USDA, FatSecret, Anthropic, Gemini), OAuth
  secrets, Bluetooth MAC addresses of the user's scales, the Cloudflare tunnel ID/credentials, or the
  user's personal food/weight data. Secrets go in `.env`; `.env.example` lists the names.
- `captures/` (Bluetooth scans, readings) is git-ignored: device addresses and real weights.
- **Before calling work done:** `npm test`, `npm run typecheck`, `npm run build` all pass. Add node:test
  tests for new logic — unit/integration tests are the primary proof for logic, math, API, and state
  fixes. **Reserve live browser verification for rare cases** where tests can't prove it (visual/CSS
  layout & overflow bugs, touch/scroll/gesture interactions, PWA/camera/Web Bluetooth behavior, or when
  the user explicitly asks for it).
- **Schema changes:** edit `apps/api/src/db/schema.ts`, run `npm run db:generate`, rename the migration
  to a readable name (and its tag in `migrations/meta/_journal.json`, keeping the trailing newline),
  then `npm run db:migrate`. A second `db:generate` must report no changes. Never edit applied migrations.
- Write files with the editor tools, not Python (Python on Windows writes CRLF; the repo is LF via
  `.gitattributes`).
- **Git:** branch `master` (the user prefers `master` over `main`), remote `origin`. Commit and push
  finished, tested work.

## Environment
- Windows 11 always-on PC with Bluetooth. Claude Code runs from PyCharm's terminal; uv is not installed.
- **Node.js 26** at `C:\Program Files\nodejs` (npm 11; it warns about esbuild install scripts: harmless).
  If `node` is missing in a shell: Git Bash `export PATH="/c/Program Files/nodejs:$PATH"`; PowerShell
  `$env:Path = "C:\Program Files\nodejs;$env:Path"`.
- **PostgreSQL 17** native Windows service `postgresql-17` (automatic start), `psql` at
  `C:\Program Files\PostgreSQL\17\bin\psql.exe`. Superuser `postgres` (password `PG_SUPERUSER_PASSWORD`
  in `.env`); app role and database `calories` (`DATABASE_URL` in `.env`). No pgAdmin.
- Docker Desktop is installed by the user but NOT used: Postgres runs natively (a Windows service starts
  with the PC; Docker Desktop needs to be running).
- **Production & hosting (live):** `BodyTracker-Server` Windows Scheduled Task runs `scripts/start-server.ps1`
  (`NODE_ENV=production`, `WEB_DIST=apps/web/dist`, port 3000), exposed at `https://body.nickweseman.com`
  via Nick's Cloudflare Tunnel (`home-pc` Windows service) + Cloudflare Access. As of 2026-12-21 (Nick):
  Nick-only PIN on the whole host, AI bypass on `/mcp`, and an AI bypass app for `/.well-known/oauth-*`,
  `/oauth/token`, `/oauth/register`. Observed live the same day: `/oauth/authorize` and `/v1/*` are also
  still reachable without the PIN (likely the Phase 5 `/oauth/*`, `/v1/*` bypass). Agents do not change
  Cloudflare.
  **Important:** `@fastify/static` registers `apps/web/dist` files once at startup (`wildcard: false`),
  so **always run `powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\restart-server.ps1`
  after every `npm run build`** or new hashed JS/CSS chunks 404.
- **Runtime paths (production):** `LOGS_DIR=C:\ProgramData\BodyTracker\logs`,
  `CAPTURES_DIR=C:\ProgramData\BodyTracker\captures`, `BACKUPS_DIR=C:\ProgramData\BodyTracker\backups`,
  and `BACKUP_SECONDARY_DIR` pointing to the OneDrive `Backups\BodyTracker` folder (set in git-ignored `.env`).
- **Dev mode:** `npm run dev:api` (port 3000; stop `BodyTracker-Server` first if running dev API) and
  `npm run dev:web` (Vite on 5173, proxies `/api` to 3000). `.claude/launch.json` has both ("api", "web").
- **Tailscale note:** Nick now uses `https://body.nickweseman.com` as his iPhone Home Screen PWA (Tailscale
  bookmark retired). Tailscale port 443 proxies a separate app on `127.0.0.1:8000` — **do NOT modify or
  reset Tailscale port 443**.
- **Accounts:** registration needs an invite code; the first is `INVITE_BOOTSTRAP_CODE` in `.env`. Local live-browser verification credentials (when populated by Nick) live in `.env` as `BROWSER_TEST_EMAIL` and `BROWSER_TEST_PASSWORD` (never commit or echo them).
- Python: native 3.12 at `C:\programs\Python\Python312\python.exe`. The WindowsApps `python.exe` stub
  shadows `python` in PATH, so always call `.\.venv\Scripts\python.exe` (repo-root venv; bleak and
  etekcity-esf551-ble installed from `listener\requirements.txt`).
- Shells: Claude Code runs Git Bash (forward slashes; `&&` works). Windows PowerShell 5.1 has no `&&`; use `;`.

## Decided: do not raise again
- PIN-gating `/oauth/authorize` (removing it, and `/v1/*`, from the old Phase 5 Cloudflare Access bypass) —
  declined 2026-12-21 — the app session (only issued behind the PIN) + CSRF + explicit consent already
  gate it; Gemini OAuth verified working as is.

## Bluetooth findings (Phase 1, 2026-12-13)
- `listener/scan.py` finds both scales; `read_body.py` reads the body scale; `read_food.py` decodes the
  food scale's protocol; `winrt_probe.py` is the failed direct-Windows attempt.
- **Body scale: Etekcity ESF-551, works.** Identified from its advertisement (manufacturer ID 1744,
  registered model code). Connects over GATT in ~3 s (HW 1.0.00, SW R0010V1004), streams live frames
  while settling, then delivers one final reading (kg + impedance) ~15 s after connecting. Signal -38 dBm
  next to the PC; range from its usual spot unconfirmed.
- **Food scale: "Etekcity Nutrition Scale", can't be read from Windows.** Advertises manufacturer ID
  0xA2C0 (payload = reversed MAC + `02 01`) and service 0x1910; weight is not in the advertisement. The
  iPhone (nRF Connect) lists 1800, 1801, 180A, **1910** (2C10 read, 2C11 write, 2C12 notify = the ESN00
  layout from hertzg/metekcity) and a TI OAD service (TI CC254x chip). On Windows the link connects but
  GATT discovery never completes (GattServicesChanged at 0.3 s, then every lookup times out, also
  uncached, cached, limited to 1910, and via raw WinRT); pairing is refused. Not the phone, not a stale
  pairing; a USB adapter won't help (same Windows stack). On Linux `read_food.py` should work as-is.
  While any phone is connected the scale stops advertising.
