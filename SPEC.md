# Calorie tracker app spec

Dec 13, 2026 · @Nick Weseman

## Overview

Build a self-hosted calorie and macro tracker that replaces the VeSync app for food logging. It must match every VeSync nutrition feature except sending nutrition to the food scale's screen (the phone shows it instead), then add three things VeSync can't do: logging by talking to an AI assistant (Claude, Gemini, Meta Muse), live body weight from a Bluetooth bathroom scale with no phone involved, and real fast-food coverage.

**User:** Nick, single user, on an iPhone 16 Plus. Timezone America/Chicago.

**Non-negotiables**

- Food database must cover US fast-food and restaurant chains.
- Barcode scanning from the phone camera.
- Food is weighed in grams on a kitchen scale, so logging by weight is the primary path.
- Macros are always listed in this order, in the UI and in every API and MCP response: **calories, fat, carbs, protein**.
- Nutrition numbers come from databases or the user. AI may parse what was eaten, but never invents macros when a database match exists, and any AI estimate is labeled as one.
- Body weight in lb; food in g.

**Key features**

- Pre-plan meals for any day and see that day's planned totals right away.
- Default meals: a default breakfast, lunch and dinner fill every day automatically until changed, so nothing ever needs copying forward.
- Conversational logging: photograph a meal, talk it through with Claude for a few turns, then say "push it" and Claude logs exactly the macros agreed in the conversation.
- Every advantage over VeSync listed in the parity checklist.

**How Claude Code should use this spec**

1. Read the whole spec, then clone and inspect both candidate repos (next section).
2. Pick the starting point, or a hybrid, and explain why against the decision criteria. Present the plan and wait for approval before writing code.
3. Build in the phases listed at the end, confirming each works before starting the next.
4. Ask when an open question blocks a decision; otherwise choose a sensible default and note it.

## Starting point

Fork one of two MIT-licensed projects: [eats](https://github.com/johnste/eats) or [nutrition-mcp](https://github.com/akutishevsky/nutrition-mcp). Claude Code chooses the one that fits these requirements best, or combines them (for example, one as the base with ideas or code ported from the other). Verify everything below against the current repos before deciding.

|  | eats | nutrition-mcp |
| --- | --- | --- |
| What it is | Self-hosted tracker with a web app plus an MCP server | Remote MCP server; you use it through an AI chat |
| Stack | TypeScript; Fastify + Drizzle + Postgres API; React/Vite/Tailwind SPA, installable as a PWA | TypeScript on Bun; Hono; Supabase (Postgres + auth) |
| Web UI | Full app: Today, Add (search, barcode, new food), Trends | Landing and login pages; in-chat widgets only |
| Food model | Foods stored per 100 g with serving sizes; log entries snapshot macros; goals append-only by date | Meals stored as a description plus totals; no per-food database |
| Food data | Your foods, a Swedish government database (replace), Open Food Facts by barcode | USDA FoodData Central lookup, Open Food Facts by barcode |
| Scanning | Barcode and nutrition-label scanning in the app | Barcode read from a photo or typed, in chat |
| MCP tools | 6: search, log food, log dish, get day, move, delete | About 35: meals, saved meals, goals, water, weight, trends, patterns, CSV import, export |
| Auth | Own OAuth server with dynamic client registration, plus a bearer passphrase for scripts | OAuth 2.0 for connectors; Supabase email/Google sign-in |
| Agent guardrails | Refuses duplicate foods; edits limited to today and yesterday; agent can't see weight | Validated imports, duplicate-safe bulk writes |
| Weight | Weight vs goal with 7-day average and projected goal date | Weight log, 7/14/30-day averages, trends |
| Maturity | Small personal project (135 commits, 1 star) | Larger (521 commits, 57 stars, 27 forks) |
| Hosting | Single Docker container (Coolify) | Docker; depends on a hosted Supabase project |

**Decision criteria, in priority order**

1. A real food database model (per-100 g foods, servings, recipes), since logging by grams, barcodes and recipe scaling all depend on it.
2. A usable phone web app for the logging screen, dashboard and barcode camera.
3. A standards-compliant remote MCP server that Claude, Gemini and Muse can all connect to.
4. Effort to swap in the US data sources and add the scale integration.
5. Fewest hosted dependencies, so it can run free on hardware Nick controls.

**Guidance:** eats likely fits criteria 1, 2 and 5 better, since nutrition-mcp has no food entity or app UI. nutrition-mcp's broader tool set (trends, saved meals, water, import, export) is worth porting either way. This is a lean, not a decision.

## Food logging

Logging is search or scan, then weight in grams, then save. Every food source feeds one search box.

**Food data sources** (searched together, ranked in this order)

| Rank | Source | Covers | Cost and terms |
| --- | --- | --- | --- |
| 1 | Nick's own foods | Custom foods, scanned items, saved meals, recipes | Local |
| 2 | [FatSecret Platform API](https://platform.fatsecret.com/platform-api), Basic tier | Fast food and restaurant chains, branded and generic foods | Free, 5,000 calls/day; attribution required |
| 3 | [USDA FoodData Central](https://fdc.nal.usda.gov/) | Generic foods; branded grocery items with UPCs | Free API key |
| 4 | [Open Food Facts](https://world.openfoodfacts.org/) | Barcode fallback for packaged products | Free; crowdsourced; ODbL |

- Cache every external result locally; anything logged becomes one of Nick's foods so repeats never hit the network.
- Don't depend on FatSecret Premier features (its barcode search and autocomplete). Nutritionix is out: paid plans start at $499/month.
- Each food records its source and source ID so numbers can be traced.

**Barcode scanning**

- Full barcode capability is required, not a basic lookup.
- Scan in the browser with a JavaScript library such as ZXing or html5-qrcode. Don't rely on the native BarcodeDetector API; iPhone Safari lacks it.
- Formats: at least UPC-A, UPC-E, EAN-13 and EAN-8.
- Three ways in: the camera, typing the digits, or sending a photo of the barcode to an AI assistant in chat (`lookup_barcode`).
- Lookup order: Nick's foods, then USDA branded (by GTIN/UPC), then Open Food Facts. Results are cached so repeat scans work instantly and offline.
- Unknown barcode: open a new-food form bound to that barcode, prefilled from a nutrition-label photo when available.
- Scan-to-log in one flow: scan, confirm the food, take grams from the food scale or type them, save.
- Continuous mode for scanning several items in a row, such as unpacking groceries or building a recipe.
- Flashlight toggle for low light.
- A food can have several barcodes (pack sizes, regional codes), and a wrong match can be reassigned.
- Scan history lists recent scans for one-tap re-logging.

**Logging**

- Primary input is grams. Servings ("1 can = 142 g") are a display convenience on top.
- One-tap re-log of saved meals. Nick eats the same lunch daily (canned fish, canned chicken, cottage cheese, sometimes eggs), so this must be fast.
- Recipes: ingredients by weight plus the total cooked weight; log a portion by weight and get correct per-gram nutrition. Recipe scaling (double, halve) adjusts every ingredient.
- Log for any date, including future days, with the day's totals visible immediately. VeSync hides future-day macros until food is marked eaten; don't copy that.
- Customizable meal slots. Nick usually eats one meal around 4 PM, so don't force breakfast/lunch/dinner.
- Notes on any entry and on any day.
- When the food-scale integration is live, a "Use scale" button fills grams from the latest reading.

**Meal planning**

- Any entry is either planned or eaten. Planned entries count toward the day's planned totals the moment they're added, on any day, including future ones.
- The day view shows planned, eaten and remaining side by side, in the order calories, fat, carbs, protein.
- One tap marks planned food as eaten; the grams can be edited first.
- A week view shows each day's planned totals against goals.

**Default meals**

- Set a default for each meal slot (for example breakfast, lunch, dinner). Defaults fill every day automatically: no copying, no date limit. This replaces the 5-day copy limit Nick ran into in VeSync.
- Changing a default applies from that date forward; past days keep what they had.
- Override or skip a default on a single day without changing the default.
- Setting: defaults count as eaten automatically (on by default), or stay planned until confirmed.
- Copying a meal or a day to other dates remains for one-offs, with no limit on the range.

**Net carbs**

- Net carbs = total carbs − fiber − allulose. Store allulose grams per food (Nick uses allulose).
- Optionally subtract sugar alcohols with a per-food factor. Show net carbs alongside total carbs.

**AI photo logging** (later phase)

- Optional, using Nick's own vision API key (Claude or Gemini). The AI identifies foods and portions, matches them to database foods, and shows an editable review before saving. Anything without a database match is saved as a labeled estimate.

## Tracking, goals and body weight

The Today screen answers one question at a glance: how much is left of each goal, listed calories, fat, carbs, protein.

**Nutrients**

- Track at least 19 nutrients, matching VeSync: the US Nutrition Facts set (calories, fat, saturated fat, trans fat, cholesterol, sodium, carbs, fiber, total sugars, added sugars, protein, vitamin D, calcium, iron, potassium and similar), plus allulose and net carbs.
- A goal can be set on any nutrient, as a target to reach or a limit to stay under.

**Goals**

- Goals are append-only with an effective-from date, so changing a target never rewrites past days.
- Seed with Nick's current goal: 2,415 kcal, 55 g fat, 300 g carbs, 180 g protein.

**Reports**

- Daily, weekly and monthly reports: totals and averages vs goals, best and worst days, logging streaks.
- Charts for calories and each macro over 7, 14, 30 and 90 days.
- Export everything as CSV and JSON.

**Body weight**

- Weigh-ins arrive live from the Bluetooth bathroom scale (see Hardware), or by manual entry.
- Show a trend line with a 7-day average, weekly rate of change, and progress toward a goal weight.
- Store body-composition values when the scale provides them (impedance, body fat %, and so on).
- Water tracking is optional (nutrition-mcp has it).

## AI assistant access

One remote MCP server plus a REST API lets Claude, Gemini and Meta Muse log food and read totals. All three connect from their own clouds, so the endpoint must be public HTTPS.

| Client | How it connects | Notes |
| --- | --- | --- |
| Claude (claude.ai, mobile, Claude Code) | Custom connector to the MCP URL | OAuth for claude.ai; bearer token for Claude Code |
| Gemini app | Custom app by MCP server URL, added in the Gemini web app | Needs standard MCP; dynamic client registration or a client ID and secret; Gemini confirms every write |
| Meta Muse | Custom connector built by asking Muse in chat | Meta documents these against an API or CLI, so also provide REST with an OpenAPI spec and an API-key header |

**Conversational logging** (key workflow)

1. Nick sends Claude a photo of a meal, or describes it.
2. Claude identifies the foods, looks them up with `search_foods` and `lookup_barcode`, and proposes items, grams and macros.
3. They go back and forth for a few turns: correcting portions, swapping foods, adding the cooking oil.
4. Nick says "push it". Only then does Claude call the logging tool.
5. The server logs exactly the items, grams and macros agreed in the chat, with no recalculation or substitution, and returns the saved meal and the day's new totals for Claude to confirm.

- Provide a `log_meal` tool that saves a whole meal in one call: a list of items, each either a database food ID with grams or explicit macros, so a mixed plate lands as one meal with its parts.
- Nothing is written before the explicit go-ahead. The entry is marked as logged from a conversation.
- The same flow must work from Gemini and Muse.

**MCP server**

- Streamable HTTP transport.
- OAuth 2.1 with dynamic client registration and PKCE, plus a long-lived bearer token option for scripts and clients that can't do a browser sign-in.

**Tools** (minimum set; port more from nutrition-mcp as useful)

- `search_foods`, `get_food`, `create_food`, `lookup_barcode`
- `log_food` (food ID + grams), `log_saved_meal`, `log_recipe_portion`, `log_dish` (one-off with explicit macros)
- `get_day`, `get_summary` (date range), `update_entry`, `move_entry`, `delete_entry`
- `get_goals`, `set_goals`
- `log_weight`, `get_weight_trend`, `get_latest_scale_reading`

**Guardrails**

- `create_food` refuses a duplicate name and returns the matching IDs, so the assistant must search first (eats does this).
- Assistants edit only today and yesterday by default; older days are read-only unless Nick enables it in settings.
- Every write returns the saved entry and the day's new totals, in the order calories, fat, carbs, protein, so the assistant can confirm back.
- Each entry records which client created it (web, Claude, Gemini, Muse, API).

**REST API**

- Same operations as the MCP tools, documented with an OpenAPI spec, authenticated by API key. The scale listener uses it too.

## Hardware integration

A small Bluetooth listener reads both Etekcity scales directly and posts readings to the app within seconds. No phone and no VeSync app are involved. This must be live; a daily batch sync is not acceptable.

**Body weight scale** (Etekcity smart fitness scale; exact model to confirm from the label)

- Use the [etekcity-esf551-ble](https://pypi.org/project/etekcity-esf551-ble/) Python library. It fully supports the ESF-551 and has experimental support for the ESF-24, ESF-17/18, FIT-8S, EFS-A591S and EFS-C651. The [Home Assistant integration](https://github.com/ronnnnnnnnnnnnn/etekcity_fitness_scale_ble) built on it is a working reference.
- Post only final, stable readings, not the live values while someone is stepping on. Deduplicate repeats.
- Some newer units use a different Bluetooth layout the library doesn't handle yet ([issue #54](https://github.com/ronnnnnnnnnnnnn/etekcity_fitness_scale_ble/issues/54)). If Nick's model fails, decode it the way that issue shows.

**Food scale** (Etekcity smart nutrition scale, likely the ESN00; confirm)

- Its Bluetooth protocol has been [reverse-engineered for reading weights](https://dev.to/hertzg/hacking-ble-kitchen-scale-55io). Read-only is enough.
- Stream live grams to the open logging screen (WebSocket or server-sent events) so "Use scale" fills the weight.
- Bluetooth generally allows one connection at a time; VeSync may need to be closed or unpaired once this works.

**Where the listener runs** (Claude Code recommends)

- Nick's always-on Windows 11 PC, which has Bluetooth. This is the first choice, at zero cost; phase 1 tests whether it reaches both scales.
- Otherwise an ESP32 (about $5–10) or Raspberry Pi Zero 2 W (about $15) near the scales, posting over Wi-Fi.
- Either way it authenticates to the REST API with a device token and reconnects on its own after drops or reboots.

**Apple Health** (later, optional)

- A web app can't write to Apple Health directly. If needed, use an iPhone Shortcut on a schedule (nutrition-mcp has a pattern for this) or a small native iOS app.

## Data model and rules

These rules keep history trustworthy; eats already follows the first three.

- **Foods are stored per 100 g.** Servings are a separate table layered on top. Each food has a source, source ID, optional barcode and allulose grams.
- **Log entries snapshot nutrients** at the moment of logging. Correcting a food later never changes past days.
- **Goals are append-only** with an effective-from date.
- **Recipes** hold ingredients with weights and a total cooked weight; nutrition per gram is derived. Saved meals are fixed sets of foods and grams.
- **Weight entries** record source (scale, manual, assistant), timestamp, stable flag and any body-composition values.
- **Every write records its origin** (web, Claude, Gemini, Muse, API, scale listener).
- **Days are local to America/Chicago.**
- **Macro order is fixed:** calories, fat, carbs, protein, everywhere.

## Hosting, security and constraints

Run it for $0 if possible, on a public HTTPS address: the AI clients need it, and phone browsers only allow camera barcode scanning over HTTPS.

**Hosting options** (Claude Code recommends one)

1. **Always-on Windows 11 PC** running the app (Docker or native) with a Cloudflare Tunnel on a subdomain of nickweseman.com. Keeps the scale listener and app on one machine. Nick is moving the domain's DNS to Cloudflare.
2. **Small cloud host** (for example Fly.io, where an idle single machine costs little more than its disk), with the listener on the PC posting to it over HTTPS.

**Security**

- Single owner account (single-user only; second profile dropped 2026-12-15).
- OAuth tokens and API keys stored hashed; rate-limit failed auth attempts.
- Secrets in environment variables, never in the repo.
- Automated daily database backup with at least 14 days kept.

**Development environment**

- Windows 11; Claude Code runs from PyCharm's terminal. uv isn't installed; Python work uses PyCharm's default project venv.
- Install Node, Bun or Docker as the chosen fork needs, and say so up front.

**Client**

- Installable PWA on iPhone. Nick adds web apps to his home screen through Edge. Design mobile-first with large tap targets.

## VeSync parity checklist

The app is done when every item is ticked.

- [x] Large food database (VeSync uses about 1 million Nutritionix foods — FatSecret + USDA FDC + Open Food Facts)
- [x] Custom foods
- [x] Barcode scanning
- [x] AI photo scan of a meal
- ~~Saved recipes, with scaling~~ *(dropped 2026-12-14 — not used)*
- [x] Log food for future days
- [x] Weigh food in grams and get calories and nutrients
- [x] Units: g, oz, lb:oz, mL for water and milk
- [ ] 19 nutrients with a goal on any of them
- [x] Daily, weekly and monthly reports
- [x] Body weight tracking with goals
- ~~Multiple user profiles~~ *(dropped 2026-12-15 — single-user only)*
- [x] Share progress (export or a read-only link)
- [x] Apple Health sync (via Shortcut or native app)

**Beats VeSync on**

- [x] Pre-planned meals with the day's totals visible immediately
- [x] Default meals per slot, so nothing needs copying forward (no 5-day copy limit)
- [x] Photo-and-discuss logging: talk a meal through with Claude, then log exactly what was agreed
- [x] Logging through Claude, Gemini and Muse
- [x] Net carbs (fiber and allulose subtracted)
- [x] Notes on entries and days
- [x] Weigh-ins that arrive without opening any app
- [x] Fast-food coverage

## Out of scope

- Showing nutrition on the food scale's own screen; the protocol for sending it was never decoded.
- A native iOS app in the first version.
- Paid nutrition APIs (Nutritionix, FatSecret Premier).

## Phases

Each phase ends with its exit criteria met and Nick's sign-off before the next starts.

0. **Plan.** Inspect both repos, choose the fork (or hybrid), propose the architecture and hosting. Exit: Nick approves the plan. **Done 2026-12-13:** see Approved decisions below and `docs/phase-0-plan.md`.
1. **Bluetooth feasibility on the always-on PC.** A standalone Python script (bleak) that scans for both Etekcity scales, identifies their models, and reads weights. Try the etekcity-esf551-ble library on the body scale and the published protocol on the food scale. If either fails, capture its traffic (nRF Connect, or an Android Bluetooth HCI log while VeSync is in use) and decode it. Exit: stable weights from both scales print on the PC, and the range from the PC to each scale is confirmed. If the PC can't reach a scale, decide on an ESP32 or Pi Zero 2 W near it. **Outcome 2026-12-13:** body scale (ESF-551) reads stable weigh-ins on the PC; the food scale can't be read from Windows (see Approved decisions), and its integration is on hold.
2. **Core app.** Fork set up with US data sources, foods per 100 g, logging by grams, custom foods, goals, Today screen, net carbs. Exit: Nick logs a full day by hand on his phone. **Done 2026-12-13:** approved; body weight shown in lb, app branded **Body Tracker**.
3. **Barcode.** Everything in the barcode section, plus nutrition-label reading by a vision API (moved here from phase 10; approved 2026-12-13). Exit: a week of groceries scans and logs without problems. **Done 2026-12-13:** approved; live ZXing-WASM scanner, multi-barcode + reassignment + scan history, Gemini vision label reader, copy-to-edit shared foods, iOS PWA safe-area polish, FatSecret-first search, range goals, Net Carbs primary, full-width Search bar.
4. **Planning and default meals.** Planned vs eaten, week view, default meals per slot. Exit: defaults fill a month of days automatically and planned totals show on future days. **Done 2026-12-13:** approved; planned vs. eaten entries + future-day totals, customizable meal slots, versioned default meals with single-day skip/override and auto-eaten setting, Sun–Sat week view, selective multi-day copy, favorite multi-item meals, 12-hour AM/PM times, height in ft/in, MCP earlier-day editing when enabled.
5. **Hosting.** Public HTTPS (Cloudflare Tunnel or cloud host), backups, PWA install on the iPhone. Exit: the app works away from home. **Done 2026-12-13:** approved; `https://body.nickweseman.com` via Cloudflare Tunnel (`home-pc` Windows service) + Cloudflare Access (bypass on `/mcp`, `/.well-known/*`, `/oauth/*`, `/v1/*`), permanent `BodyTracker-Server` (boot + S4U) and nightly `BodyTracker-Backup` (`pg_dump`, 14+ days) Windows Scheduled Tasks (`Author: _Nick`), iPhone PWA moved to `body.nickweseman.com` (Tailscale bookmark retired).
6. **AI access.** MCP server, REST API, OAuth and tokens; the photo-and-discuss logging flow. Exit: a meal discussed with Claude logs exactly as agreed; Gemini and Muse can each log and read a day. **Done 2026-12-13:** approved; `log_meal` ("push it" atomic multi-item logging with zero recalculation), `create_food`, `list_meal_slots`, `list_saved_meals`, `log_saved_meal`, `log_weight`, `get_weight_trend`, `get_latest_scale_reading`, custom meal slots & `planned`/`eaten` support, REST API twin (`/v1/tools/:tool` with `X-API-Key` / Bearer + open `/v1/openapi.json`), `CF-Connecting-IP` rate limiting, MCP `2025-11-25` support for Gemini. Verified across Claude (push + pull), Gemini, ChatGPT, and Meta Muse.
7. **Live body weight.** The phase 1 script becomes a service that posts stable weigh-ins to the app; weight trends. Exit: stepping on the scale shows the weight in the app within seconds, with no phone involved. **Done 2026-12-14:** approved; `0023_scale_weights` schema, `POST /v1/scale/reading` (`origin = 'scale'`, 140–210 lb household filter, 5-min deduplication, impedance/body-comp storage), live auto-refreshing `WeightCard` with `Scale` badge + 7-day avg / weekly rate / goal delta strip, persistent `listener/body_scale_service.py` with offline queue + `BodyTracker-ScaleListener` Windows Scheduled Task (`Author: _Nick`). Verified live from the scale's usual spot (auto-updated on iPhone Trends within seconds).
8. **Live food scale.** Web Bluetooth directly from the PWA via **Bluefy** on iPhone (no Pi Zero 2 W or ESP32 needed). Grams stream live onto the logging screen and auto-fill the Amount field while food is on the scale. **Done 2026-12-14:** approved; ESN00 BLE decoder in `packages/shared/src/foodScale.ts` (+ 6 unit tests), Web Bluetooth singleton manager in `apps/web/src/lib/foodScale.ts`, live auto-syncing `FoodScalePanel` & header status pill (`FoodScale.tsx`) on Add / QuantitySheet / EntrySheet / Settings with zero clutter in Safari/Edge iOS PWA. Verified live in Bluefy on iPhone (`bluefy://open?url=https://body.nickweseman.com/add` Home Screen shortcut).
9. **Depth.** Reports, notes on entries and days, export polish, food input units. *(Recipes dropped; saved/favorite meals kept as-is from Phase 4 — no extra screens.)* **Done 2026-12-15:** approved; `0024_notes` (`log_entries.note`, `day_notes` table, REST + MCP `set_day_note` + Today/EntrySheet/QuantitySheet UI), 7/14/30/90-day + Custom charts with per-macro/fiber switcher, logging streaks, best/worst days, Daily/Weekly/Monthly reports, Share progress summary, CSV export (`GET /api/export/csv` for entries, daily summary, weights, custom foods) + JSON export v5, and `g | oz | lb:oz | mL | mL milk` food input unit switcher.
10. **Extras.** Whole-meal photo scanning in the app (label reading moved to phase 3) and Apple Health sync (see Phase 12 for the two-way + history-import detail Nick asked for 2026-12-15). Second profile removed 2026-12-15 — Nick doesn't care about it; single-user stays. **Implemented 2026-12-15 (awaiting phone sign-off):** `POST /api/foods/meal-photo` + `POST /api/log/meal` + `MealPhotoSheet` on Add (reusing Gemini/Anthropic vision, DB matching with editable review and labeled AI estimates for unmatched items), `0025_apple_health` (`weights.external_id`, `health_metrics`, `apple_health`/`vesync` origins), two-way Shortcuts REST API (`GET /v1/health/export`, `POST /v1/health/import` with loop prevention and scale-wins conflict resolution), VeSync CSV & Apple Health XML history importer with dry-run preview in Settings, and Apple Health activity summary on Trends.
11. **FatSecret Premier Free + UI fixes.** Use the free Premier grant provisioned 2026-12-14 (barcode lookup, autocomplete, richer search and food data, unlimited calls) without disturbing phases 9–10 or the Basic fallback, plus three UI fixes Nick requested 2026-12-15 (scanner must not stop music, satisfied goals turn green, long-press to remove a logged item). Full detail: "Phase 11 detail" at the end of this spec. Exit: the exit criteria there are met and Nick signs off.
12. **Weekly budget, biometrics, Apple Health sync, logging polish.** Added 2026-12-15 from a best-in-class gap review (MacroFactor/Cronometer/MyFitnessPal): a weekly calorie/macro budget so one blown day can be made up inside the week, quick-add not tied to a food, recents that actually sort by last logged, a small micronutrient subset (omega-3, magnesium, caffeine; vitamin D already tracked), waist + caliper biometrics, and two-way Apple Health sync including importing VeSync-era weight/body-fat history. Full detail: "Phase 12 detail" at the end of this spec. Adaptive expenditure is recorded there as an optional read-only estimate only — Nick is not sold on auto-adjusting targets. Exit: the exit criteria there are met and Nick signs off.

## Approved decisions (phase 0, 2026-12-13)

Full reasoning in `docs/phase-0-plan.md`.

- **Fork eats**; port selected modules from nutrition-mcp (USDA client extended to Branded foods, provenance, timezone helpers, planned and saved meal logic, weight trend, insights, CSV import, export, Apple Health Shortcut) with its MIT notice. eats' history is merged into `master` at the start of phase 2; upstream is not tracked after that.
- **Stack:** Node 26 + Fastify + Drizzle API serving the React PWA, one process. **PostgreSQL 17** installed natively on Windows (no Docker, no Bun).
- **Removed from eats:** the Swedish Livsmedelsverket source and Tesseract OCR.
- **Hosting:** the always-on Windows PC with a Cloudflare Tunnel on a nickweseman.com subdomain; nightly `pg_dump`, 14+ days kept.
- **Scale listener:** Python + bleak in `listener/`, a Windows scheduled task on the same PC, posting to the REST API on localhost.
- **FatSecret Basic:** US dataset only; token requests must come from allowlisted IPs (the home IP). Restaurant-chain coverage in Basic is verified at the start of phase 2.
- **Body weight** stored in kg, displayed in lb. **Days** computed in America/Chicago explicitly.
- **Second profile:** eats is multi-user, so it stays possible; nothing is built until asked.
- **Food scale on hold (2026-12-13):** Windows' Bluetooth stack never completes GATT discovery with the food scale (a TI CC254x chip), though the iPhone reads it fine; no USB adapter would help, since the Windows stack is the problem. Reading it needs a Pi Zero 2 W or ESP32 near it, which Nick isn't buying now. Phase 8 and the "Use scale" button wait until then; grams are typed in. `listener/read_food.py` already decodes the protocol for that day. The body scale is unaffected.
- **Search ranking, goals, UI & vision updates (2026-12-13):**
  - Search ranks **Your foods → FatSecret → USDA → Open Food Facts** (FatSecret moved ahead of USDA per Nick's feedback; barcode lookup stays Own → USDA Branded GTIN → Open Food Facts).
  - Goals support **ranges** (`min–max`) in addition to targets (`≥`) and limits (`≤`), and **Net Carbs** is the primary Carbs metric/goal in the UI (with Total Carbs shown alongside it).
  - App is branded **Body Tracker** in the UI, PWA manifest, OAuth, MCP, and exports.
  - Removed eats' `"45 13 12"` weigh-first box beside Search on the Add screen so Search is full-width (continuous barcode scan still queues multi-item scans into the plate bar).
  - Vision nutrition-label reader uses `GEMINI_API_KEY` (`gemini-3.5-flash`) or `ANTHROPIC_API_KEY` (whichever is set in `.env`; Nick configured free-tier `GEMINI_API_KEY`).
- **Phase 4 planning & UX decisions (2026-12-13):**
  - When `defaultsAutoEaten` is ON (default), virtual default meals count as `eaten` on today and past days, and stay `planned` on future days (`date > today`) until that day arrives.
  - Week view runs **Sunday–Saturday** (`America/Chicago`).
  - Favorite (saved) multi-item meals built early in Phase 4 (`saved_meals`, `saved_meal_items`) so multi-component meals can be saved from a day and applied/planned across multiple days in one step.
  - All clocks and times app-wide use **12-hour AM/PM**; height is entered in **feet & inches** (stored as `height_cm`); Foods defaults to **Most used** descending and calls external database foods **Public** (instead of Shared).
  - When `agentHistory` (**Read & edit earlier days**) is turned on in Settings, MCP tools can both read and edit older days (future days stay blocked).
- **Phase 5 & 6 hosting & AI access decisions (2026-12-13):**
  - Public HTTPS at `https://body.nickweseman.com` via Cloudflare Tunnel (`home-pc` Windows service → `http://localhost:3000`) protected by Cloudflare Access (`nickweseman@yahoo.com`) with bypass rules on `/mcp`, `/.well-known/*`, `/oauth/*`, and `/v1/*`.
  - AI assistants have full access to body weight tools (`log_weight`, `get_weight_trend`, `get_latest_scale_reading`) with no Settings gate.
  - REST API at `POST /v1/tools/:tool` requires `X-API-Key` or `Authorization: Bearer` (secret phrase or OAuth token); `GET /v1/openapi.json` stays publicly readable (no user data, only schema) so custom connectors like Meta Muse can import it before auth.
  - Failed-auth rate limiting reads `CF-Connecting-IP` when the peer is loopback (Cloudflare Tunnel).
  - MCP supports protocol version `2025-11-25` (required by Gemini) alongside `2025-06-18`, `2025-03-26`, and `2024-11-05`.
- **Today UI, fiber & input polish (2026-12-14):**
  - Fiber is a first-class nutrient on the Today screen (Hero Calories + 2×2 macro grid: Fat, Net Carbs, Protein, Fiber) and in Settings → Daily goal, with range sweet-spot zone meters and clear under / in-range / over status pills.
  - Smart-cap fiber-adjusted calories (`adjustedKcal`): subtracts up to `4 kcal/g` of non-net carbs down to `fat × 9 + netCarbs × 4 + protein × 4` so keto labels that already exclude fiber are never double-subtracted.
  - Entry dot simplified to a green high-protein indicator only when `protein * 10 > kcal` (blank otherwise).
  - All inputs auto-select on focus/tap (iOS-safe), with `−` / `+` stepper controls on numeric fields (amounts, servings, goals, weight, height).
- **Phase 7 & 8 scale decisions (2026-12-14):**
  - Automatic Bluetooth body-scale readings outside **140–210 lb** are ignored (both in `listener/body_scale_service.py` and in `recordScaleReading` / `POST /v1/scale/reading`) so weigh-ins from other household members are never recorded.
  - For Phase 8 (live food scale), implemented **Web Bluetooth** directly in the web app for **Bluefy** on iPhone (no Pi/ESP32 purchased); positive scale readings live-sync into the Amount field automatically when logging a new food (holding the last weighed weight when food is lifted off the scale, pausing on manual edits with a "Use scale" re-sync button).
- **Phase 9 scope note (2026-12-14):**
  - **Drop Recipes** — Nick never uses recipes, so skip recipe building/scaling.
  - **Keep Saved / Favorite meals as-is** — already built in Phase 4; no extra screens needed.

## Open questions

- [ ] Exact model numbers of both Etekcity scales (on the label underneath).
- [x] Add a second profile for Erica, or single user only? Decided 2026-12-15: single user only, second profile removed from Phase 10.
- [x] Hosting: home PC with Cloudflare Tunnel (decided in phase 0; Fly.io is the fallback).
- [ ] Import history from VeSync, and does VeSync offer an export? Yes — VeSync app History → Download Data; Apple Health also holds the VeSync-synced weight/body-fat/BMI history. Import designed in Phase 12 workstream 7.
- [x] Is writing to Apple Health needed? Yes — two-way sync wanted (2026-12-15), designed in Phase 12 workstream 7. Nick's bodyweight dashboard currently reads from Apple Health.
- [ ] Final nutrient list, checked against VeSync's 19.

## Sources

- [eats](https://github.com/johnste/eats) · [nutrition-mcp](https://github.com/akutishevsky/nutrition-mcp)
- [FatSecret Platform API](https://platform.fatsecret.com/platform-api) · [FatSecret editions and pricing](https://platform.fatsecret.com/api-editions)
- [Calorie API: nutrition API pricing, Oct 2026](https://calorieapi.com/blog/best-food-nutrition-apis-2025)
- [etekcity-esf551-ble on PyPI](https://pypi.org/project/etekcity-esf551-ble/) · [Etekcity Fitness Scale BLE for Home Assistant](https://github.com/ronnnnnnnnnnnnn/etekcity_fitness_scale_ble)
- [Hacking the Etekcity BLE kitchen scale](https://dev.to/hertzg/hacking-ble-kitchen-scale-55io)
- [Gemini Apps Help: custom apps](https://support.google.com/gemini/answer/17209137?hl=en-12) · [Muse custom connectors](https://tokenrip.com/blog/meta-muse-custom-connector)
- [Etekcity ESN00 product page](https://etekcity.com/products/smart-nutrition-scale-esn00) · [VeSync on the App Store](https://apps.apple.com/us/app/vesync/id1289575311) · [VeSync on Google Play](https://play.google.com/store/apps/details?id=com.etekcity.vesyncplatform)

## Phase 11 detail — FatSecret Premier Free (added 2026-12-15)

**Why this phase exists.** On 2026-12-14 FatSecret provisioned Nick's existing API key with free **Premier Free** access (email from James Albert Recto, fatsecret Platform API team), after Nick explained Body Tracker is a small non-commercial personal project he plans to demo in his wife's classroom. The grant names barcode scanning, auto-complete search and food categories on the US dataset, with attribution required once live. This phase is purely additive: it starts only after phases 9–10 (or when Nick explicitly reorders), changes nothing in earlier phases, and every Premier behavior degrades cleanly to today's Basic behavior if the grant is ever revoked. For this phase only, it supersedes the earlier "don't depend on FatSecret Premier" and "paid nutrition APIs out of scope" lines — Premier Free costs $0, and nothing in this phase may introduce a paid tier or paid add-on without Nick's explicit approval.

**What Premier Free actually includes** (fatsecret editions page, checked 2026-12-15; re-verify at implementation time, since editions and method versions change):

- Included: unlimited API calls (Basic: 5,000/day), US dataset, UPC barcode lookup, auto-complete search, advanced food/brand categorization, allergens and dietary preferences, food images, custom caching and data-storage permissions, and access to fatsecret's own MCP server. Attribution is still required (white-label/no-attribution is paid Premier only).
- Paid add-ons, **not** in the grant: AI image recognition and natural-language processing (text/voice). These are billed by monthly usage in tiers of 25,000 inputs, with a 50% Premier Free discount; no price is published. They are a gated option at the end of this phase, never an assumption.
- Paid Premier only, not available: the 62 non-US datasets, 26 languages, white labelling, database edit/addition requests, SLA and priority support. Body Tracker is US/English/single-user, so none of these are missed.

### Guardrails (apply to every workstream below)

- **Feature-flagged and reversible.** Premier behavior sits behind one server-side toggle (env or settings). With it off — or if token requests start failing with missing-scope errors — search, barcode and food display behave exactly as they do today on Basic (scope `basic`, `foods.search` + `food.get.v4`, barcode own → USDA Branded GTIN → Open Food Facts). A scope failure must never take FatSecret out of search entirely or break logging.
- **Attribution stays.** Premier Free requires it. Audit every surface that shows FatSecret content (search results, food detail, barcode result, MCP/REST responses where applicable) and use the official "Powered by fatsecret" badge/snippet from the attribution policy, unmodified.
- **Terms before storage changes.** The editions page lists custom caching/storage permissions for Premier Free, while the developer terms otherwise limit caching of non-storable content to 24 hours (IDs such as `food_id`/`serving_id` are storable indefinitely). Before lengthening any cache or refresh interval, confirm in writing from FatSecret what the grant permits, and record the answer in `docs/data-model.md`. Until then, keep today's caching behavior.
- **Existing rules unchanged.** Macro order calories, fat, carbs, protein everywhere; foods stored per 100 g; unknown nutrients/attributes are null/unknown, never 0 or "safe"; log entries snapshot at logging time; AI never invents macros when a database match exists; secrets stay in `.env` (the client ID/secret are never committed — this repo is public). FatSecret token requests still come from the allowlisted home IP; error 21 still means the home IP changed.
- **No new data leaves the house** beyond the API calls themselves: no diary, weight, or profile sync to FatSecret, ever (see "Evaluated and not adopting").

### Workstreams, in order

1. **Entitlement probe and client upgrade.** Request OAuth scopes `basic premier barcode` (plus `feedback` only if step 6 is taken) instead of `basic` alone, with automatic fallback to `basic` if the wider request is refused. Move the client (`apps/api/src/lib/fatsecret.ts`) to the then-latest `foods.search`, `food.get` and `food.find_id_for_barcode` versions (v6/v6/v3 as of 2026-12-15 — verify, don't hard-code from this spec), keeping the current mapping rules (metric serving → per 100 g, grams-unknown restaurant items, nutrient units). Log which scopes/methods the key actually has at startup, and surface FatSecret edition/scope status somewhere visible (Settings or a health/status line) so a silent downgrade is noticed. Mocked tests for scope-refused and missing-scope (error 14) responses.
2. **Barcode lookup.** Add FatSecret to the barcode chain. Nick's own assignments (`food_barcodes`, including reassigned wrong matches) always win first and are never overridden. The external order is locked (Nick, 2026-12-15): **own → FatSecret → USDA Branded GTIN → Open Food Facts**. FatSecret claims >90% UPC/EAN coverage and returns full servings, so it takes slot 2 ahead of USDA; no test-corpus decision step. Reuse the existing GTIN normalization (`barcode_key`), scan history, continuous-scan queue and unknown-barcode → new-food flow unchanged; a FatSecret hit is cached as a food with its barcode recorded like any other source, and the result screen names the source.
3. **Autocomplete and richer search.** Wire `foods.autocomplete` (latest version) into the Add/Search box: suggestions as Nick types (debounced, minimum 2–3 characters), merged under his own foods (own foods still rank first), tap-to-search, and silent fallback to today's search if autocomplete errors or returns nothing. Unlimited calls make per-keystroke suggestions affordable, but keep the existing ~10-minute query cache and a sane client-side rate limit anyway. In the same pass, use the richer Premier search response (servings/default serving and, where returned, images and attributes) so search rows can show a per-100 g or default-serving macro line instead of name/brand only — closing a known Phase 2 gap — without an extra fetch per row. Search ranking stays own → FatSecret → USDA → OFF, and MCP `search_foods` returns the same enriched rows in the fixed macro order.
4. **Enriched food data.** Store and show the Premier fields that earn their place, all additive and nullable (new columns or a jsonb attributes blob; migration follows the usual rules):
   - **Food images** (generic foods; three PNG sizes): thumbnail in search results, Foods list and food detail, with a clean no-image state for branded/restaurant items that lack one. Hotlink or cache per whatever the storage confirmation in the guardrails allows.
   - **Allergens and dietary preferences:** the 10 allergens (egg, fish, gluten, lactose, milk, nuts, peanuts, sesame, shellfish, soy) plus vegetarian/vegan flags, shown on food detail and available as search/Foods filters, with an optional per-user "avoid" list that badges matching foods. Values are tri-state — contains / does not contain / **unknown** — and unknown must render as unknown, never as safe; coverage is complete for generic foods and partial for branded, and a household nut allergy is exactly why this distinction matters. MCP `get_food`/`search_foods` include the flags so assistants can answer allergen questions from data, with unknowns stated.
   - **Classification and food form:** the three-level hierarchy (e.g. Meat and Poultry → Poultry (Prepared) → Chicken (Prepared)) plus solid/liquid/beverage form, via the `include_food_classification_data` flag and the classification-levels utility method (cacheable). Use it for category browsing/filtering in Foods and to sanity-check gram vs. milliliter handling for liquids. Do not build on the older categories/sub-categories methods — FatSecret is deprecating them in favor of classification (announced for 2027); the "food categories" in the grant email maps to this.
   - **Nutrient content tags** (free/low/high/contains across 9 nutrients, per 100 g or 100 ml, via `include_nutrient_content_tags`): optional badges/filters (e.g. high protein, low sodium) in search and Foods. These are FatSecret's thresholds, not regulatory claims — label them as such if shown, and they never replace the existing 10:1 high-protein dot or any goal math.
   - **Brands list** (`food_brands.get`): only if it visibly improves search disambiguation or a brand filter; otherwise skip it. It is a utility list, not a feature by itself.
5. **Caching, refresh and call budget.** With unlimited calls and (once confirmed) custom storage permissions, revisit the 30-day refresh of cached external foods and the 10-minute search cache: refresh FatSecret foods on a schedule or on open when stale, so reformulations and corrected labels flow in — while log-entry snapshots keep history frozen, as always. Record the confirmed storage terms and the chosen intervals in `docs/data-model.md`. Keep self-imposed rate limits and the error-21 IP-allowlist warning; "unlimited" is not a reason to hammer the API.
6. **Report wrong data (feedback), if the scope is granted.** A "Report" action on FatSecret-sourced foods and on wrong/unrecognized barcode results, submitting the feedback method's issue types (wrong name/brand, wrong nutrition, missing serving size, barcode not found) with the food/serving/barcode IDs, and optionally the barcode/packaging/nutrition-label photos via the signed upload URLs it returns. Nick already reassigns wrong barcode matches locally; this closes the loop upstream so the fix can reach everyone. Nothing is sent without Nick tapping Report and confirming what will be uploaded. If the `feedback` scope is not part of the grant, ask FatSecret or drop this step — do not work around it.
7. **FatSecret's MCP server (optional, no-code).** Premier Free includes fatsecret's own read-only MCP server (food search, barcode, nutrition, images; no diary/logging writes, no image recognition/NLP). Evaluate connecting it alongside Body Tracker's MCP in Claude/Gemini/Muse for pure lookup questions. Adopt only if it demonstrably beats Body Tracker's own `search_foods`/`lookup_barcode`; logging still happens exclusively through Body Tracker ("push it" flow unchanged), and API credentials are entered per-client through each client's secure connector flow, never pasted into chat or committed. Document the decision either way; building nothing is a fine outcome.
8. **Gated add-ons: image recognition and NLP (only with explicit approval).** These are **not** in the free grant. Before any build: confirm with FatSecret whether the key has the `image-recognition`/`nlp` scopes, get the actual price at Nick's volume (tiers of 25,000 inputs, 50% Premier Free discount), and get Nick's explicit go-ahead for any recurring cost. If approved, they slot into the Phase 10 whole-meal photo work as an alternative engine, judged head-to-head against the current Gemini vision path on Nick's real meal photos and text descriptions: detected foods must link to verified FatSecret entries with estimated grams, land in the same editable review screen, be labeled as estimates, and never auto-log. NLP text/voice parsing ("two eggs and a slice of toast") is only worth it if it beats describing the meal to Claude/Gemini/Muse, which already works. Include a monthly cost cap and an off switch; if the bake-off or the price disappoints, Phase 10 proceeds with the existing vision key and this step closes as evaluated-and-declined.

### Also in Phase 11 — UI fixes requested by Nick (2026-12-15)

Unrelated to FatSecret, but Nick asked for these in Phase 11, so they ride along:

9. **Barcode scanner must not stop music.** Opening the scanner, scanning (including the confirmation beep) and closing it must not pause or interrupt music/podcasts playing from another app. The camera request already asks for `audio: false` and the preview is `muted`/`playsInline`, so the likely culprit is the beep's `AudioContext` claiming an exclusive iOS audio session. Fix by declaring an ambient/mixable session before creating any audio context or starting the camera — feature-detected `navigator.audioSession.type = 'ambient'` where available (Safari 16.4+) — and audit for any other audio-session claims. Acceptable trade-off: with an ambient session the beep obeys the ring/silent switch. Verify on Nick's iPhone in the browsers he actually uses (Bluefy shortcut and the PWA): music keeps playing through open → scan → beep → close, in single and continuous scan modes. If Bluefy's native shell still interrupts audio despite this, document that limit in AGENTS.md and make the PWA path correct.
10. **Satisfied goals turn green — all five.** On the Today summary, when a goal is satisfied its tile reads green (number, meter and status pill together), for **calories, fat, net carbs, protein and fiber** alike. Nick's instinct is the spec: the day's game is turning all five green. Semantics by goal kind: range → green when inside the range, boundaries inclusive (calories at 2,416 with a 2,400–2,800 range is green, not red — Nick's reported case, keep it as a regression test); target → green when met or exceeded; limit → green when at or under. Under a range minimum or under a target stays amber/muted (not green, not red); over a range maximum or over a limit is red. The maintenance-calorie comparison must never override goal status: being over estimated maintenance while inside the calorie goal range shows as neutral information, not a red alarm. Planned-vs-eaten basis stays as it is today; this changes color logic only, with unit tests covering each goal kind at, inside and outside its bounds for all five tiles.
11. **Long-press to remove a logged item.** On the Today screen, press-and-hold (~500 ms) on a logged entry tile pops up a confirmation — "Remove <food name>?" with Cancel and a destructive Remove — and confirming deletes the entry and updates the day's totals immediately. A normal tap still opens the entry sheet exactly as today; the hold must not fight drag-to-reorder (cancel the hold timer on movement/scroll, and suppress the tap that follows a completed hold so the sheet doesn't open behind the dialog). Applies to real log entries, planned or eaten; virtual default-meal items keep their existing skip/override flow instead of a delete. Keep an accessible non-gesture path to the same delete (the entry sheet) for anyone who can't long-press.

### Evaluated and not adopting

- **Recipe database / recipe builder:** already in Basic, and recipes were dropped in Phase 9 because Nick never uses them. Premier changes nothing here.
- **FatSecret diary, exercise and weight sync / user profiles:** Body Tracker is the system of record; syncing food, exercise or weight data to FatSecret adds privacy surface and a second source of truth for zero benefit.
- **Non-US datasets, languages, white labelling, SLA, database-edit requests:** paid Premier only; not needed for a US, English, single-user app, and attribution is fine to keep.
- **`food.create` and other deprecated/OAuth1-only methods:** custom foods stay local, as today.
- **Data exports / LLM training access:** not applicable to a personal tracker.

### Exit criteria

- Barcode: the locked chain (own → FatSecret → USDA → Open Food Facts) is in place, Nick's own assignments still win, and a week of real grocery scans logs without falling back to manual entry more often than today.
- Autocomplete suggestions appear while typing on the iPhone PWA, own foods still rank first, and search rows show macro lines; killing the Premier toggle (or simulating missing scopes) restores today's Basic behavior with no errors surfaced to Nick.
- Enriched data: images, allergen/preference flags (with unknown shown as unknown), classification and tags render where FatSecret provides them and are absent gracefully where it doesn't; MCP responses include them in the fixed macro order.
- Attribution badge present and unmodified on every FatSecret-content surface; storage/caching behavior matches the written confirmation from FatSecret, recorded in `docs/data-model.md`.
- UI fixes: music keeps playing through open → scan → beep → close on Nick's iPhone; all five Today tiles (calories, fat, net carbs, protein, fiber) turn green when their goal is satisfied — including calories at 2,416 inside a 2,400–2,800 range — and long-press on a Today entry offers confirmed removal without breaking tap-to-open or drag-to-reorder.
- `npm test`, `npm run typecheck` and `npm run build` pass, with new tests for scope fallback, barcode ordering, autocomplete merging and tri-state allergen mapping; server restarted after build per AGENTS.md. Nick signs off on his phone before the phase is called done.

Sources for this phase (checked 2026-12-15): [fatsecret editions and pricing](https://platform.fatsecret.com/api-editions) · [fatsecret Platform API](https://platform.fatsecret.com/platform-api) · [attribution policy](https://platform.fatsecret.com/attribution) · [MCP server guide](https://platform.fatsecret.com/docs/guides/mcp-server) · [food classification guide](https://platform.fatsecret.com/docs/guides/food-classification) · [nutrient content tags guide](https://platform.fatsecret.com/docs/guides/nutrient-content-tags) · [storable data](https://platform.fatsecret.com/docs/guides/storable-data) · [image recognition and NLP](https://platform.fatsecret.com/features/image-recognition-and-nlp)

## Phase 12 detail — Weekly budget, biometrics, Apple Health sync, logging polish (added 2026-12-15)

**Why this phase exists.** On 2026-12-15 Nick asked what best-in-class trackers (MacroFactor, Cronometer, MyFitnessPal, Lose It) have that Body Tracker doesn't, then picked what he actually wants. Recorded decisions: weekly budget is definitely in; quick-add in; waist measurement in, caliper maybe; omega-3/magnesium/vitamin D/caffeine interesting if the data supports them; Apple Health two-way sync plus VeSync-era history import wanted; second profile removed from Phase 10. Declined: eating-window/fasting help (he fasts on his own), grocery-list generator, recipe URL import, in-app voice logging (a separate LLM session + MCP is his preferred route). Adaptive expenditure: not sold — see workstream 8. This phase is additive and starts after Phase 11 unless Nick reorders; the weekly budget and recents fix are small enough to pull forward if he asks.

### Workstreams, in order

1. **Weekly budget (the headline).** Nick's words: if he goes way over one day he wants to see he can still make it up and isn't "blown up for the week" — historically a blown day makes him give up rather than get back on track. Design: a Sun–Sat week view (matching the existing week planner) showing, per goal nutrient (at minimum calories, fat, net carbs, protein, fiber), the weekly target (daily goal × 7, or range × 7), consumed so far, remaining, and the per-day average needed over the remaining days to land on target — the "make it up" number. A blown day shows as a smaller remaining budget, never as a failed week; color semantics match Phase 11 workstream 10 (green when the week is on pace/inside range). Planned entries count toward the week the same way they count toward a day, so future planned days show whether the week still works. No rollover of unused calories between weeks, and daily goals stay exactly as they are — this is a view and a pace calculation, not a second goal system. MCP `get_summary` gains the same weekly pace numbers so assistants can answer "am I still ok this week?" from data.
2. **Quick-add.** Log calories and macros (calories, fat, carbs, protein, fiber, net carbs as applicable) with an optional label, not tied to any food — for restaurant estimates, a bite of something, a number from a menu board. Stored as a log entry with snapshotted nutrients and origin, editable/deletable like any entry, excluded from food search/recents. This is the in-app twin of the MCP `log_dish` explicit-macros path; keep the labeled-estimate honesty (quick-add entries are visibly estimates, never presented as database foods).
3. **Recents that are actually recent.** Nick reports logging a banana and wanting another immediately, but it isn't reliably at the top. Requirement: the Add screen's recent list sorts strictly by last-logged timestamp descending, deduplicated by food, with the just-logged food first; frequent/most-used is a separate list or a secondary sort, never blended into recents. Regression test: log food A, then food B, recents show B above A; log A again, A returns to top.
4. **Undo.** A short-lived undo (toast, ~10 seconds) after deleting an entry (including the Phase 11 long-press delete) and after quick-add/log actions that are easy to fat-finger, restoring the exact entry including slot, status, grams and snapshot. Undo is a safety net for destructive taps, not a history/versioning system.
5. **Micronutrient subset: omega-3, magnesium, caffeine (vitamin D already tracked).** Data reality, checked 2026-12-15: FatSecret's API nutrient set is the label panel (calories through iron/potassium/vitamin D) — it has **no magnesium, no omega-3, no caffeine, no B-vitamins, no amino acids**, Premier included. USDA FoodData Central (already a source) does carry magnesium, caffeine, vitamin D and omega-3 EPA/DHA/ALA for generic/SR Legacy/Foundation foods, and Open Food Facts carries some. So: add the three nutrients to the nutrient set (nullable, unknown ≠ 0, per-100 g, snapshotted like the rest), populate from USDA/OFF where present and from custom foods/labels where Nick enters them, and show daily totals with a coverage indicator ("based on 6 of 9 foods with data") so a partial sum never reads as a complete one. Goals optional per nutrient like the rest. Do not backfill invented values into FatSecret-sourced foods. Leucine/amino acids: not adopted — Nick doesn't know or need them, and only USDA generic foods carry them.
6. **Biometrics: waist, caliper, progress photos (optional), and what else.** A generic biometric entry (type, value, unit, timestamp, origin, note) so new types don't need schema changes: waist circumference (in, stored cm like height), neck/hips/chest/arm/thigh circumferences if wanted, blood pressure, resting heart rate. Caliper: store raw skinfold mm per site (1-site suprailiac and Jackson-Pollock 3-site men: chest, abdomen, thigh) plus the computed body-fat % (Jackson-Pollock density + Siri), keeping raw sites so the estimate can be recomputed; chart caliper BF% alongside scale BIA BF% as separate series — they measure differently and must never be averaged into one number. Progress photos: optional and off by default; if built, store downscaled copies (long edge ~1600 px, JPEG) outside the database with thumbnails, lazy-loaded, so they can't bloat queries or slow the app — a photo a week at that size is roughly 15–25 MB/year, and originals stay in Nick's photo library. Other biometrics worth offering: sleep duration (from Apple Health, workstream 7), supplement/medication checklist (magnesium glycinate nightly etc.), and lab values (manual entry, rare). Glucose/CGM: only if Nick ever wears one — not now.
7. **Apple Health two-way sync + VeSync history import.** Phase 10 said "Apple Health" without detail; this is the detail. Constraints: HealthKit has no web/cloud API — data lives on the iPhone, so something on the phone must bridge it; the PWA cannot. Routes, in preference order: (a) iOS Shortcuts automations using Find Health Samples / Log Health Sample + Get Contents of URL against Body Tracker's REST API (free, no new app, but Shortcuts health actions are clunky, automations can be flaky, and deletes/edits don't propagate); (b) a small native companion app or Health Auto Export-style bridge app posting to the REST API (more reliable, possibly a few dollars/year, another moving part); (c) full native Body Tracker app (out of scope, as before). Decide at implementation time with a spike of route (a) first. Directions: **out** — daily nutrition totals (dietary energy, protein, carbs, fat, fiber, caffeine if tracked), weight/body-fat/waist from Body Tracker as the source of truth going forward; **in** — steps, workouts/active energy, sleep, resting heart rate, and any weight/body-fat samples not originating from Body Tracker. Every synced sample records origin and an external ID so re-syncs dedupe and Body Tracker never re-imports its own exports as new data; conflicts resolve to the scale/Body Tracker value, stated in the UI. **History import (one-time):** Nick's pre-Body-Tracker weigh-ins live in VeSync and, via VeSync's Apple Health sync, in Apple Health (weight, body-fat %, BMI — the other VeSync metrics like muscle/water/bone have no HealthKit type and stay in VeSync). Import path: read the full Apple Health weight/body-fat history through the bridge (or a one-time Health export file) and/or VeSync's own data download (History → Download Data in the VeSync app) for the full metric set, dedupe against existing scale readings by timestamp/value, mark origin `vesync-import`/`apple-health-import`, and keep impedance/body-composition fields where the source has them. The scale itself also stores readings taken while the app was closed and uploads them on reconnect — that already happens through VeSync today; once Body Tracker's listener is the only reader, readings taken while the PC/listener is down are the gap to check (does the ESF-551 buffer for a non-VeSync reader, and can the listener drain it?). Until this phase, Body Tracker history starts 2026-12-13/14 and Apple Health remains Nick's long-range weight record.
8. **Adaptive expenditure — optional, read-only, not adopted as coaching.** MacroFactor's model: expenditure = intake − change in stored energy, estimated from trend-weight slope over ~2–3 weeks, then targets auto-adjust weekly. Honest fit for Nick: he already logs completely and weighs daily, so the math would work; but he sets targets deliberately (range goals, +200 kcal bulk steps judged by slope) and is not sold on an algorithm rewriting them. If built at all: a read-only "estimated maintenance" number with its confidence window, computed from the same intake + trend-weight data, shown next to the static maintenance estimate and in the weekly budget view, never changing goals by itself. Revisit only if Nick asks after seeing the weekly budget in use.
9. **Data-quality signals (small).** Two cheap versions of what Cronometer/MFP do with verified badges: (a) a source/confidence marker on foods (own/custom, FatSecret, USDA, OFF, estimate/quick-add) visible in search and on the entry, so a crowdsourced OFF number never looks as authoritative as a USDA one; (b) cross-source conflict flag — when the same barcode/food exists in two sources and calories or macros differ by more than a threshold (e.g. >15%), show both values and let Nick pick/assign instead of silently trusting the chain order. No scoring system, no badges beyond source honesty.

### Evaluated and not adopting (2026-12-15)

- **Eating-window/fasting timer:** Nick fasts on his own and doesn't need help. Entry timestamps may still arrive via other work, but no fasting feature.
- **Grocery-list generator, recipe URL import:** declined; recipes stay dropped.
- **In-app voice logging:** declined — voice happens in a separate LLM session and lands via MCP, which already works.
- **Second profile:** removed from Phase 10 at Nick's request; single-user stays. (The eats multi-user plumbing can stay dormant.)
- **Social, generated meal plans, coaching content:** consumer-app table stakes, noise here.
- **Leucine/amino-acid tracking:** no need, and the data isn't in FatSecret anyway.

### Exit criteria

- Weekly budget: after a deliberately blown day, the week view shows remaining budget and the per-remaining-day pace to land on target, in green/amber/red semantics matching Phase 11; planned future days are included; MCP summary reports the same numbers.
- Quick-add logs labeled estimate entries with no food attached; recents sort strictly by last logged (banana regression test passes); undo restores a deleted entry exactly.
- Omega-3/magnesium/caffeine totals show with coverage counts and never present partial sums as complete; FatSecret-sourced foods show unknown for these, not 0.
- Waist and caliper entries chart over time; caliper BF% and scale BF% are separate series; progress photos, if enabled, are downscaled, lazy-loaded and measurably don't slow Today/Trends.
- Apple Health: nutrition totals and weight flow out, steps/workouts/sleep flow in, re-syncs dedupe, and the VeSync/Apple Health history import lands pre-2026-12-13 weigh-ins with origin marked and no duplicates against existing scale readings.
- `npm test`, `npm run typecheck` and `npm run build` pass; server restarted after build per AGENTS.md. Nick signs off on his phone before the phase is called done.
