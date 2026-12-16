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
10. **Extras.** Whole-meal photo scanning in the app (label reading moved to phase 3) and Apple Health sync (see Phase 12 for the two-way + history-import detail Nick asked for 2026-12-15). Second profile removed 2026-12-15 — Nick doesn't care about it; single-user stays. **Done 2026-12-15:** approved (`05de320`); `POST /api/foods/meal-photo` + `POST /api/log/meal` + `MealPhotoSheet` on Add (reusing Gemini/Anthropic vision, DB matching with editable review and labeled AI estimates for unmatched items), `0025_apple_health` (`weights.external_id`, `health_metrics`, `apple_health`/`vesync` origins), two-way Shortcuts REST API (`GET /v1/health/export`, `POST /v1/health/import` with loop prevention and scale-wins conflict resolution), VeSync CSV & Apple Health XML history importer with dry-run preview in Settings, and Apple Health activity summary on Trends.
11. **FatSecret Premier Free + UI fixes.** Use the free Premier grant provisioned 2026-12-14 (barcode lookup, autocomplete, richer search and food data, unlimited calls) without disturbing phases 9–10 or the Basic fallback, plus three UI fixes Nick requested 2026-12-15 (scanner must not stop music, satisfied goals turn green, long-press to remove a logged item). Full detail: "Phase 11 detail" at the end of this spec. **Done 2026-12-15:** approved (`396e21d`); `0026_fatsecret_premier` (`foods.attributes`, `users.avoid_allergens`), `FATSECRET_PREMIER` toggle with automatic Basic fallback (`basic premier barcode` granted; `feedback` not granted → dropped), locked barcode chain (own → FatSecret → USDA → OFF), `GET /api/foods/autocomplete` + macro lines on search rows, tri-state allergen/preference/category/tag support across UI & MCP + FatSecret status in Settings, ambient scanner audio session, all-five green goal semantics (2,416 in 2,400–2,800 regression-tested), and long-press-to-remove on Today entries.
12. **Weekly budget, biometrics, Apple Health remainder, logging polish.** Added 2026-12-15 from a best-in-class gap review (MacroFactor/Cronometer/MyFitnessPal) and finalized the same day: a weekly calorie/macro budget so one blown day can be made up inside the week, quick-add not tied to a food, waist + caliper biometrics (app-only), adaptive expenditure as a read-only displayed maintenance estimate (never changes goals; activity never adjusts anything), data-quality signals, and the Apple Health remainder (Shortcuts build guide + setup, scale-buffering check — sync/import itself was built in Phase 10). Full detail: "Phase 12 detail" at the end of this spec. **Done 2026-12-15:** approved (`047d0f5`); `0027_biometrics`, `0028_health_export_status`, `0029_multi_weights` (multi-row weights + first-of-day canonical pulled ahead from Phase 13 WS5), Sun–Sat weekly budget + MCP pace, Quick-add, app-only waist & caliper charts (separate from scale BIA), read-only adaptive expenditure, source badges + >15% barcode conflict picker, Apple Health Shortcuts guide + copyable API key + `lastExportAt` + ESF-551 buffering verified live-only, Job Object supervisor fix, FatSecret official Attribution Snippet + dev-mode toggle, and scanner audio matrix verified (Podcasts plays in PWA & Bluefy; YouTube pauses even in native Camera).
13. **Add-screen redesign, normal-usage reliability, calorie semantics, interpretation, ops visibility.** Added 2026-12-15 from a three-pass whole-code review refocused on how the app breaks or misleads in ordinary daily use (not attacker scenarios), plus Nick's VeSync-referenced Add-screen redesign the same evening (icon rows with inline +, last-logged quantity, search at top, star for favorite meals, suggestion sections deleted; absorbs Phase 12's recents fix): idempotency and double-count fixes so totals can be trusted, label calories as the single currency (fiber adjustment removed, decided 2026-12-15), auto-eaten defaults stop fabricating history, weigh-in integrity, Trends/Week/goal interpretation fixes, agent planning honesty, one-handed ergonomics, visible/self-healing ops (health checks the DB, status screen, test database, verified off-machine backups), felt performance, and long-term drift. Full detail: "Phase 13 detail" at the end of this spec. **Do not implement until Nick gives the go-ahead.** Exit: the exit criteria there are met and Nick signs off.

14. **Usuals, curation, icon polish, lowest-of-day canonical, tab-bar fix.** Full detail: "Phase 14 detail" at the end of this spec. **Done 2026-12-16:** signed off (`e7b0fee`).
15. **Icon choices that don't suck.** Candidate pool expansion (FatSecret siblings, OFF multi-image, Walmart/UPCitemdb pack shots, dedupe/rank), snap/upload/crop-any-photo flow with pinch-zoom sample box, Fluent Flat + Iconito generic set (~215, both MIT, fruit first), Polish queue QoL. Full detail: "Phase 15 detail" at the end of this spec. **Done 2026-12-16:** signed off (`b77577f`) + UPCitemdb restore & prefetch follow-up (Nick approved 2026-12-16); `0032_phase15_photo_originals`, `0033_packshot_cache`, 217 static MIT+custom SVGs (`apps/web/public/icons/food/`), strict false-friend matcher + searchable category-grouped generic picker, light-tile glyph fallback, FatSecret sibling + OFF multi-image + UPCitemdb primary (UPC-12/EAN-13/GTIN-14 variants → UPCitemdb brand+name → direct `walmart.com` fallback, Walmart CDN 400px white-bg ranked first + non-Walmart retailer images honestly labeled, verified before `byUpc`, 30-day DB cache + top-50 resumable prefetch) candidate aggregation with dHash (`<= 6`, keep-best) dedupe, `<= 12` total cap, and clean-first/generic-ahead ordering preserved across picker/Add/Today/Foods, `PhotoCaptureModal` + pinch/drag/zoom/rotate `GuidedCropEditor` for any photo source with non-destructive original retention, allowlisted raster-only image proxy/fetch (`nosniff`, DNS private-IP & redirect checks, streaming cap), `sharp` 360×360 server normalization preserving user crops 1:1, and Polish queue re-sort + card-anchor QoL.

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

## Phase 12 detail — Weekly budget, biometrics, Apple Health remainder, logging polish (added 2026-12-15, finalized 2026-12-15)

**Why this phase exists.** On 2026-12-15 Nick asked what best-in-class trackers (MacroFactor, Cronometer, MyFitnessPal, Lose It) have that Body Tracker doesn't, then picked what he actually wants over several rounds of discussion. This section is the final decided scope. **Do not implement any of Phase 12 until Nick explicitly gives the go-ahead** (confirmed 2026-12-15 — writing this spec was approved separately from building it). Phase 12 starts after Phase 11 unless Nick reorders; the weekly budget and recents fix are small enough to pull forward if he asks.

### Workstreams, in order

1. **Weekly budget (the headline).** Nick's words: if he goes way over one day he wants to see he can still make it up and isn't "blown up for the week" — historically a blown day makes him give up rather than get back on track to meet the weekly goal. Design: a Sun–Sat week view (matching the existing week planner) showing, per goal nutrient (at minimum calories, fat, net carbs, protein, fiber), the weekly target (daily goal × 7, or range × 7), consumed so far, remaining, and the per-day average needed over the remaining days to land on target — the "make it up" number. A blown day shows as a smaller remaining budget, never as a failed week; color semantics match Phase 11 workstream 10 (green when the week is on pace/inside range). Planned entries count toward the week the same way they count toward a day, so future planned days show whether the week still works. No rollover of unused calories between weeks, and daily goals stay exactly as they are — this is a view and a pace calculation, not a second goal system. MCP `get_summary` gains the same weekly pace numbers so assistants can answer "am I still ok this week?" from data.
2. **Quick-add.** Log calories and macros (calories, fat, carbs, protein, fiber, net carbs as applicable) with an optional label, not tied to any food — for restaurant estimates, a bite of something, a number from a menu board. Stored as a log entry with snapshotted nutrients and origin, editable/deletable like any entry, excluded from food search/recents. This is the in-app twin of the MCP `log_dish` explicit-macros path; keep the labeled-estimate honesty (quick-add entries are visibly estimates, never presented as database foods).
3. **Biometrics: waist and caliper, app-only.** Waist circumference (entered in inches, stored cm like height) and caliper skinfolds, stored only in Body Tracker — no Apple Health export or import for either (Nick doesn't log waist in Apple Health). Caliper: store raw skinfold mm per site — 1-site suprailiac and Jackson-Pollock 3-site for men (chest, abdomen, thigh) — plus the computed body-fat % (Jackson-Pollock density + Siri equation), keeping raw sites so the estimate can be recomputed. Chart waist and caliper BF% over time; caliper BF% and scale BIA BF% are separate series and must never be averaged into one number — they measure differently. No other biometrics: neck/hips/arm circumferences, blood pressure, resting heart rate, supplement/medication checklist, lab values and progress photos were all evaluated 2026-12-15 and declined.
3. **Adaptive expenditure — a displayed number only.** Estimate maintenance calories from data already logged: expenditure ≈ average daily eaten intake over a rolling ~21–28 day window (recent days weighted more, complete days only — partial days excluded, planned entries never counted) minus trend-weight slope over the same window converted at ~3,500 kcal/lb (fat/lean partition refinement optional). Seed from the existing static maintenance estimate and blend toward the measured value as data accumulates (~2–3 weeks to trust). Display the estimate with a confidence window next to the static maintenance number and in the weekly budget view. Hard rules from Nick (2026-12-15): it **never changes goals, targets or the weekly budget**, and **activity never adjusts anything** — no eating more on training days, no eat-back calories from steps/workouts; synced activity/sleep are chart context only, never inputs to any target. Known limits to document in the UI/AGENTS.md: systematic under-logging biases the estimate low (targets derived from it still work, since the same bias applies), and carb increases refill glycogen+water, faking a surplus slope for about a week after each intake step-up.
3. **Data-quality signals (small).** (a) A source marker on foods and entries (own/custom, FatSecret, USDA, Open Food Facts, estimate/quick-add) visible in search and on the entry, so a crowdsourced OFF number never looks as authoritative as a USDA one. (b) Cross-source conflict flag: when the same barcode/food exists in two sources and calories or macros differ by more than a threshold (e.g. >15%), show both values and let Nick pick/assign instead of silently trusting the chain order. No scoring system, no badges beyond source honesty. (Allergen flags are Phase 11 workstream 4, kept for Jacob's sake even though Nick logs his own food.)
3. **Apple Health remainder: the Shortcuts themselves, scale-buffering check, documented limits.** Most of the original Apple Health scope was built in Phase 10 (done 2026-12-15, `05de320`): `0025_apple_health` (`weights.external_id`, `health_metrics`, `apple_health`/`vesync` origins), two-way Shortcuts REST API (`GET /v1/health/export` — daily eaten nutrition totals and Body Tracker/scale weights, never echoing `apple_health`-originated weights back out; `POST /v1/health/import` — inbound weights/metrics, skips Body Tracker sources to prevent loops, dedupes, Bluetooth scale/app weigh-ins always win conflicts), VeSync CSV and Apple Health export.xml history importer with browser-side XML filtering and dry-run preview, origin badges, and the Trends activity card. What remains:
   - **Deliver the Shortcuts as a build guide + in-app setup, not files.** A `.shortcut` file generated on the PC can't be installed on the iPhone (iOS only imports signed shortcuts; signing requires macOS). Instead: exact action-by-action recipes for two named shortcuts — "Body Tracker → Apple Health" (GET export → Log Health Sample per nutrient/weight) and "Apple Health → Body Tracker" (Find Health Samples for steps/active energy/sleep/resting HR/workouts/weight → POST import) — recorded in AGENTS.md and surfaced in the app's Apple Health settings card as a step-by-step checklist with pre-filled server URL, copyable API key, a test-connection button, and a last-sync status line. Automation triggers specified (time-of-day, run immediately, no confirmation prompts; e.g. early morning for yesterday's finalized totals + overnight sleep, evening for today's activity). Each run re-sends the last 3 days; server dedupe makes repeats harmless and missed days self-healing.
   - **Write-each-day-once rule.** Shortcuts can log health samples but cannot delete or edit them, so the export shortcut writes each day's nutrition exactly once, after the day is final (next morning) — never re-writes a day with updated totals, or Apple Health double-counts. Edits to old days after export leave stale totals in Apple Health: **accepted and documented** (Nick, 2026-12-15) in the settings card where he'll see it, not buried.
   - **Acceptance test:** one week of unattended automation runs on Nick's phone with no duplicates in either direction and last-sync status staying current. If Shortcuts proves too flaky in that week, reconsider a native companion / Health Auto Export-style bridge with that evidence.
   - **Scale-buffering check (one-time experiment, not a feature).** Determine whether the ESF-551 buffers weigh-ins taken while the PC/listener is down and delivers them to Body Tracker's listener on reconnect, or only buffers for VeSync (it does store readings while the VeSync app is closed and uploads on reconnect). Test: stop the listener, weigh in twice at known times, restart the listener, wait, check whether both readings arrive with original timestamps. Record the answer in AGENTS.md. If it doesn't buffer for us, document the gap (weigh-ins while the PC is off are lost unless VeSync is opened) and decide then whether a catch-up path is worth building.

7. **FatSecret attribution compaction (added 2026-12-15).** Nick: "“Powered by fatsecret” in the autosuggest sure takes up a lot of room — can’t we move that to the settings screen to save real estate?" The Phase 11 implementation puts the official attribution in the autocomplete/search surface, where it competes with results on a phone screen. First check what FatSecret’s attribution terms for Premier Free actually require — placement (every surface showing FatSecret content vs. a credits/settings location), exact wording/logo, and link — against the current platform attribution page and, if ambiguous, ask FatSecret in writing (same thread as the storage confirmation). If terms allow, move attribution to Settings (Food sources) plus any minimum in-context credit the terms demand; if terms require in-context attribution, shrink it to the smallest compliant form (single-line, muted, no extra padding) and place it where it displaces the fewest results (e.g. footer of the results list, not above it). Do not simply delete it: attribution is a condition of the free grant. Record the terms basis in AGENTS.md either way.

8. **Scanner must not kill music — Phase 11 fix verified failing, reopen (added 2026-12-15).** Nick retested after Phase 11: play music/podcast, open the barcode scanner, scan (single and continuous), close — "this still doesn't work, the music dies when you open barcode scanner" (test app: YouTube). The Phase 11 ambient-audio-session change did not fix it in practice, so treat the Phase 11 exit criterion as not met on this point and diagnose from the actual failure: determine which step kills playback (scanner open/camera start vs. beep vs. close), in which shell (installed PWA vs. Bluefy), and with which source apps (YouTube, plus a podcast/music app for comparison — YouTube background playback has its own rules, so a second source distinguishes app policy from our audio session). Suspects beyond the beep's AudioContext: `getUserMedia` camera capture claiming an audio session despite `audio: false`, the video element's playback session, and iOS treating camera activation as an interruption regardless of ambient declaration in a PWA/Bluefy shell. Fix whatever is ours to fix (defer/avoid AudioContext creation until first beep, reuse a single ambient context, `navigator.audioSession.type = 'ambient'` before any media call, silent/vibrate-only confirmation option if the beep is the culprit); if a shell or source app makes it impossible, document that limit precisely in AGENTS.md with the test matrix, and make the other shell correct. Acceptance is Nick's test verbatim: music/podcast keeps playing through open → scan single → scan continuous → close.

### Evaluated and not adopting (2026-12-15)

- **Micronutrient additions (omega-3, magnesium, caffeine, leucine/amino acids):** declined — the data is too unreliable. FatSecret's API nutrient set is the label panel with no magnesium, omega-3, caffeine, B-vitamins or amino acids (Premier included); only USDA generic foods carry them, so totals would be partial sums over mostly-FatSecret staples. Vitamin D is already tracked and stays. No nutrients beyond the current set.
- **Undo:** declined — the Phase 11 long-press delete confirm popup ("Remove <food>?") is enough; Nick doubts he'd use undo.
- **Other biometrics and progress photos:** declined (see workstream 3). Waist and caliper only, app-only.
- **Eating-window/fasting timer:** Nick fasts on his own and doesn't need help.
- **Grocery-list generator, recipe URL import:** declined; recipes stay dropped.
- **In-app voice logging:** declined — voice happens in a separate LLM session and lands via MCP, which already works.
- **Second profile:** removed from Phase 10 (done there); single-user stays.
- **Social, generated meal plans, coaching content:** consumer-app table stakes, noise here.
- **Activity-based calorie adjustments:** never — Nick does not eat more or less based on activity (see workstream 5).

### Exit criteria

- Weekly budget: after a deliberately blown day, the week view shows remaining budget and the per-remaining-day pace to land on target, in green/amber/red semantics matching Phase 11; planned future days are included; MCP summary reports the same numbers.
- Quick-add logs labeled estimate entries with no food attached. (Recents sorting moved to the Phase 13 Add-screen redesign, workstream 1 there.)
- Waist and caliper entries chart over time, app-only; caliper BF% and scale BF% are separate series; raw skinfold sites are stored and the BF% recomputes from them.
- Adaptive expenditure displays a maintenance estimate with confidence window, computed from complete days only, and demonstrably changes no goal, target or budget number; activity data affects no target anywhere.
- Source markers show on foods/entries; a >15% cross-source macro conflict on the same barcode surfaces both values for Nick to pick.
- Apple Health: both Shortcuts built from the in-app checklist run unattended for a week with no duplicates either direction, each day's nutrition written exactly once, last-sync status current; the scale-buffering question is answered and recorded in AGENTS.md; the stale-total-after-edit limit is documented in the settings card.
- FatSecret attribution is as compact as the Premier Free terms allow (moved to Settings if permitted, smallest compliant in-context form otherwise), with the terms basis recorded in AGENTS.md.
- Music/podcast playback survives scanner open → single scan → continuous scan → close on Nick's iPhone (YouTube test included), or the exact shell/source-app limit is documented in AGENTS.md with the test matrix and the other shell is correct.
- `npm test`, `npm run typecheck` and `npm run build` pass; server restarted after build per AGENTS.md. Nick signs off on his phone before the phase is called done.

## Phase 13 detail — Add-screen redesign, normal-usage reliability, calorie semantics, interpretation, ops visibility (added 2026-12-15)

**Why this phase exists.** On 2026-12-15 Nick asked for a whole-code review for performance and breakage, then refocused it: not hacking scenarios, but how the app breaks or quietly misleads in normal daily use. Three passes (daily journeys/time-and-growth/ops; nutrition math/planning-and-goals/ergonomics-and-agents) produced this scope. It is deliberately one big phase; workstreams 1–4 are the core and should land first. **Do not implement any of Phase 13 until Nick explicitly gives the go-ahead** (writing this spec was approved separately from building it). Phase 13 queues after Phases 11–12 unless Nick reorders; individual workstreams are independent enough to pull forward.

### Workstreams, in order

1. **Add-screen redesign: VeSync-style icon rows with inline + (decided 2026-12-15).** Nick's reference is the VeSync app's add screen (screenshot reviewed 2026-12-15): adding food must be one tap when the shown amount matches. This workstream absorbs Phase 12's former recents fix and Phase 13's former one-tap-usual-amount item; those are removed from their old homes so nothing is specified twice. Phase 11 is complete (implemented 2026-12-15, awaiting phone sign-off) and untouched — its FatSecret images, autocomplete, and richer search rows are inputs to this redesign.
   - **Layout:** meal title at top, **search at the top** under it (moved from the current bottom bar, matching VeSync), barcode/photo actions beside search, **star button at the top** opening a favorite-meals screen (pick a meal, apply it) — favorite meals no longer occupy a section on the Add screen. No All/My Food/Meals tabs; sorting and badges carry it (below).
   - **One recents list, strictly last-logged-first,** deduplicated by food, just-logged food first (banana regression: log A, then B, B is above A; log A again, A returns to top). The "Goes with Dinner" / "Dinner first" / suggestion subsections are deleted — they guess wrong and eat the top of the screen. No staging/"Items in List" for now: + commits immediately with the undo toast.
   - **Icon rows everywhere** (recents and search results alike): thumbnail, name, "My Food" badge on own foods, quantity + total kcal printed on the row, and a **+ button that logs exactly the shown quantity** into the current slot/date. Row tap (anywhere else) opens the existing detail/quantity sheet to weigh or change quantity/units. The row always shows what + will do before it is tapped.
   - **Shown quantity:** last-logged amount for foods Nick has logged before (predictable and self-correcting; an outlier like an 800 g sweet potato is visible on the row and reset by the next normal log). For never-logged foods, the default serving: FatSecret default serving, else OFF serving size, else the most natural USDA portion, else 100 g shown as 100 g. Once logged, last-logged takes over.
   - **Icons, layered sourcing, no blank rows:** Nick's uploaded photo → FatSecret food image (generic coverage strong, branded partial) → Open Food Facts product front photo (branded coverage, variable quality, CC-BY-SA attribution) → category glyph (clean line-icon set by food category) for restaurant/custom/USDA-only items. Foods created from a scan/search inherit that source's image; own foods can get an uploaded photo. Thumbnails are cached locally at small size and lazy-loaded so the list is instant and never hotlinks; FatSecret image caching follows the storage terms confirmed in Phase 11. USDA has no images and is never an icon source.
   - **Icon coverage audit (added 2026-12-15).** Nick's worry: assembled icons may not match VeSync's curated set. VeSync never shows a glyph, so glyph rate is the quality metric. After the redesign lands, audit before sign-off: render Nick's top 50 recents and a sample of common searches, count photo vs. category-glyph rows and flag poor-quality photos (blurry/wrong-product OFF shots). Target: near-zero glyphs among top-50 recents — fix offenders by uploading photos for staples or inheriting a better source image; deep-search glyphs are acceptable. Report the counts to Nick with screenshots; do not call the redesign done on icon-blank-freedom alone.
   - **Search:** local/own results render immediately, remote sections append as they arrive (own food never waits on the slowest external database); ranking own → FatSecret → USDA → OFF with source honesty per Phase 12 workstream 5; autocomplete from Phase 11 merged under own foods; autocorrect/autocapitalize off; search autofocuses when Add opens via slot + (keyboard up is the point), not when browsing recents. Quantity sheet defaults to last-logged grams when history exists.
2. **Trust the totals: no duplicates, no double-counts, no silent failures.**
   - **Idempotency:** every mutating request (log, plate confirm, copy-day, apply favorite, meal-photo log, agent `log_meal`/`log_dish`) carries a client-generated idempotency key per user intent; the server dedupes on it. A slow request that landed must never duplicate when Nick (or an agent) retries after a timeout. On client timeout specifically, refetch the day before showing an error — "check if it landed" beats "try again."
   - **Default vs. real:** logging real food into a slot with an active virtual default prompts "replace default for today?" (skip) vs. "add alongside" instead of silently counting both. Copy-day/apply-favorite warn when target slots already have entries ("3 of 7 days already have Dinner — skip those / add anyway") and exclude virtual defaults from a copy when the target day has the same default active. Materializing a default meal is idempotent (double-tap/retry/repeated agent call returns the existing override, never a second copy); restore deletes only `mode='skip'` overrides, never resurrects virtual defaults on top of materialized entries; confirm-slot/freeze races get a per-user/slot/date lock or conditional insert.
   - **Freshness vs. agents:** Today refetches gently while visible (WeightCard already polls); EntrySheet refetches the entry on open and version-checks on save (409 → "this changed elsewhere" with the new version) instead of overwriting an agent's edit with a stale snapshot.
   - **Failures surface:** global mutation `onError` toast as a floor; pending-removal commit failure keeps the entry hidden, surfaces the error, and offers retry (today it silently reappears); delete undo survives phone lock/backgrounding instead of committing on hide. One error boundary around routes (ideally per-route) with a reload fallback preserving the URL — a render throw must not white-screen the installed PWA.
   - **Offline degradation:** persist the last day/week snapshot for read-only offline viewing; queue writes in an outbox with idempotency keys so a dead PC/tunnel degrades to "log now, sync later." The unreachable screen distinguishes "you're offline" from "server unreachable."
3. **Calorie semantics: one currency, label calories (decided 2026-12-15).**
   - **Remove the fiber adjustment.** Counted calories are label calories everywhere — food entries, explicit-macro/`log_dish` snapshots, defaults, saved meals, MCP `describeFood`, every screen. Nick's VeSync history and goals are in label currency (fiber inside total carbs, label kcal as labeled); the adjustment subtracted the full 4 kcal/g on top of labels that already count insoluble fiber at 0 and soluble at ~2, understating intake ~80 kcal/day at his fiber level and making the same meal count differently by logging path (1,370 via `log_dish` vs. 1,284 via food entry). No backfill; only the few adjusted days at the switch are in the old currency.
   - **Net carbs stay net:** total carbs minus fiber, minus sugar alcohols × factor. Fix the factor defaults so erythritol-class foods aren't counted in full (erythritol 1, maltitol ~0.5, by source/ingredient where known, or prompt when polyols >2 g/100 g and factor unset). Unknown fiber must not silently subtract as zero — net carbs from missing-fiber foods are marked partial (below).
   - **Unknowns are shown, not zeroed:** render the already-computed missing counts ("Fiber 18 g · 3 entries unknown"); tiles show a partial/lower-bound state instead of "Fiber 0 g"; goal remaining never treats unknown as zero eaten; report averages label their denominators (fiber-known days vs. logged days).
   - **Goal status judged on eaten,** planned shown as projection ("on plan to hit 182 g") — green is earned by eating, not pre-awarded by the plan at 8 AM. (Phase 11's green semantics apply to the eaten judgment.)
   - **Alcohol nutrient:** add `alcoholG` (7 kcal/g in Atwater check and macro split; USDA nutrient 221, OFF `alcohol_100g`) so beer/cocktails stop masquerading as carbs.
   - **Density and state traps:** volume logging uses density where known (honey 1.42, olive oil 0.91 g/mL; mL is not grams except milk's existing 1.03); foods carry a raw/cooked/drained/as-packaged state tag shown in search rows. Rounding: entry kcal kept at 0.1 internally, rounded only for display, so rows sum to totals.
4. **Stop fabricating history.**
   - **Auto-eaten defaults** apply only to days with evidence of app use (any real entry, weigh-in, or explicit confirm) or a capped lookback (today/yesterday); older untouched days show as unlogged, not as a full default day eaten. Streaks/reports/averages must not count phantom days. Turning the setting off requires a confirm naming the actual number of past days it will freeze into real entries, and frozen entries carry a distinct origin so fabricated history stays identifiable and bulk-deletable. The freeze insert is chunked (see workstream 9) so it still works after a year of defaults.
   - **Stale planned entries surface:** past planned entries older than a few days are flagged on Today ("3 planned meals from last week — eaten?") instead of permanently under-reporting history. Logging between midnight and ~4 AM prompts for the date ("still yesterday?").
   - **Old days soft-lock** after ~30 days behind an explicit unlock; entries changed after their day are stamped, so history can't be silently rewritten by a stray drag or an agent "fix." Goals/defaults cannot be backdated before Chicago today through normal paths.
5. **Weigh-in integrity.**
   - First weigh-in of the day is canonical; later same-day readings are stored separately or ignored, never silently overwriting the morning reading and body composition. The scale acceptance window is derived from recent weights (a setting), not hardcoded 140–210 lb — bulking past 210 must not make readings vanish as "someone else." Apple Health/VeSync import keeps the earliest sample per day to match morning-weigh-in convention; `vesync`-origin weights are excluded from Apple Health export (VeSync already wrote them) so Health doesn't accumulate duplicates.
   - Manual weight overwrite of a scale reading confirms first and sanity-warns on a >5 lb jump; past days' weights can be edited/deleted in the app (tap a chart point). Weight averages label their reading count, the trend line is date-windowed (not last-7-entries), change-over-range is computed from averages, goal distance uses the 7-day average, and gain/loss coloring follows direction-toward-goal (bulk progress is not red).
6. **Interpretation fixes: numbers that answer the question asked.**
   - Trends averages, goal-hit counts, and best/worst highlights exclude partial today ("through yesterday"); weight rate uses the same selected window as intake (minimum-span guard), with one combined line: avg intake · weight change/wk over the same days · implied surplus. Maintenance is labeled with provenance (formula, activity level, weight date) and shown as a band, not an exact integer with a ±1 kcal alarm — until Phase 12's adaptive estimate replaces it.
   - Range goals are drawn as a band on Trends charts, not a line at the max (2,300 kcal under a 2,400–2,800 range must not look "good"). Week view headlines eaten for past days and planned for future days, averages labeled by basis, fiber column included.
   - Saved meals snapshot nutrients like default meals (or badge "changed since saved"); merge keeps defaults and favorites consistent. Editing a favorite/default offers to update future planned entries created from it (entries record provenance: `saved_meal_id`/default origin).
   - Goal form shows the implied-kcal range of the macro goals live and warns when it doesn't overlap the calorie goal (all five tiles must be simultaneously green-able); "Use these numbers" confirms first and preserves goal kinds instead of overwriting ranges with limits. Clearing a goal amount shows a diff before save ("Protein goal will be removed") instead of silently deleting it.
   - Goal/default changes can be scheduled for a future effective date, and a scheduled change is visible in Settings/Defaults (today a future-dated change via agent is invisible and editing today's values creates a second change the scheduled one overrides). Best/worst highlights label the goal regime they were judged against; partial report periods are marked partial with logged-days denominators inline; share summary carries full dates, excludes partial today, and stamps weight "as of" its date.
7. **Agent surface honesty.**
   - MCP can plan and read future days: `planned` entries for future dates are accepted and `get_day` reads them (today the tools invite planning tomorrow, refuse it, and the natural LLM recovery pollutes today). If any limit remains, every tool description states it.
   - `set_goals` description tells the truth: omit `kind` to keep the current kind (the current text teaches agents to pass `kind:'limit'` and destroy range goals); `carbsG` vs `netCarbsG` guidance states Nick's carb goal is net unless he says total. Ambiguous partial saved-meal matches are refused with candidates listed, never silently first-match. Duplicate slot names are rejected; archived slots are restorable in Settings and agents cannot log into invisible archived slots.
8. **Ergonomics for one-handed daily use.**
   - (One-tap logging, search position/autofocus, local-results-first, and row contents moved to workstream 1, the Add-screen redesign.)
   - Strict numeric parsing everywhere: full-string numeric or `a/b` fraction, invalid state shown — `1/2` must not log as 1 and `1,000` must not log as 1.0. Portion stepper goes below 1 in 0.5 steps and displays the real count (1.5, not "2"). Unit switcher remembers last unit per food; quantity defaults and exact grams are preserved on save (no rounding nudge).
   - Sheets: dirty-state guard ("Discard changes?") on EntrySheet/QuantitySheet/meal-photo review, visible close affordance and/or swipe-to-dismiss, focus management (initial focus, trap, restore, ref-counted scroll lock). Continuous grocery scan queue persists across sheet close/call/unknown-item detour, unknowns stay visible after "Use N items," same-barcode re-queue has a longer cooldown with an "already scanned" flash. Weigh-in plate is keyed by date+slot and expires after a few hours. Food scale auto-fill only accepts settled readings (~500 ms stable) and shows reading age; GATT connect has a timeout.
   - Destructive actions get the two-tap arm pattern already used in Foods: favorite Delete, slot Remove, agent Disconnect/Revoke. NewFood keeps incomplete portions flagged instead of silently discarding them and says what's missing under a disabled Save. Empty states offer one action button. Hint/unit text minimum 12 px; daily secondary controls (Eat pill, unit chips, status toggle) get a 40 px floor.
   - ~~Demo/read-only mode with seeded sample data~~ *(Cancelled 2026-12-16 by Nick — the existing Settings attribution toggle is sufficient.)* Password recovery path (reset token from the PC) documented where a future agent will find it. Two silent-failure banners on Today: "No weigh-in in 3 days" and "Last scale reading N days ago."
9. **Ops that fail visibly and recover boringly.**
   - `/api/health` checks the database (`select 1`, short timeout, 503 on failure). Watchdog starts Postgres before restarting the server, probes the public URL through the tunnel (not just loopback), and checks the actual tunnel service name. One external uptime check alerts Nick when the PC/tunnel is down — nothing internal can report a dead PC. A Settings status card answers "what's broken" without logs: source health (incl. FatSecret IP-allowlist refusal named as such), label reader, last backup age, last scale reading, server version/uptime, disk free. Client/server version mismatch surfaces in the update toast.
   - **Separate test database:** tests run against `calories_test` via `TEST_DATABASE_URL` and refuse to run if the database name doesn't end in `_test` — production data is not the test fixture. One-command deploy (build → restart → health check → print version), previous hashed chunks kept across one deploy, `index.html` served no-cache; a pre-migration dump is taken before first boot after migrations change, with restore-from-dump documented as rollback.
   - **Backups verified and off-machine:** each dump is `pg_restore --list`-verified with size/hash logged; newest dump copied to a second location with its own retention; watchdog surfaces newest-dump age >36 h; `restore-db.ps1` written and tested once against a scratch database; `.env` backup path documented. Server binds loopback in production (`HOST=127.0.0.1`; tunnel and listener are loopback) with `trustProxy` loopback-only and rate limits keyed on the real client IP. `X-API-Key` and `cf-access-jwt-assertion` are redacted from logs, and the scale secret phrase is rotated after the fix since existing logs contain it.
   - **Listener supervision:** per-reading error isolation and a supervised/restarted worker (one exception must not silently stop processing forever), dead-letter file for permanent 4xx instead of head-of-line queue wedge, backoff and queue cap, atomic queue writes (temp + replace), rediscovery fallback when the cached scale address goes silent, heartbeat the watchdog checks (task "Running" ≠ readings flowing). Restart machinery caps restarts per hour, then stops and surfaces a plain-English last-failure state instead of storming; watchdog doesn't restart an already-Running task. Supervisor/backup logs rotate like watchdog.log; disk-free is watched. Verify the repo folder is pinned always-local in OneDrive (or move the runtime checkout out of OneDrive); verify PC never-sleep and BIOS restore-on-AC-power. Pin Python listener requirements; document the expected Node version in the start script.
   - Large copy/apply/freeze inserts are chunked (~500 rows/statement) inside transactions so a year of planning never hits Postgres' 65,535-parameter limit.
10. **Performance where Nick feels it.**
   - Service worker precache excludes the Trends/Recharts and scanner/WASM chunks (runtime-cached on first use); route preload covers Add only (or tab intent), so deploys don't re-download megabytes to the phone. Production sourcemaps off or hidden.
   - `GET /foods/mine` is bounded (paginate or split custom vs. cached; ETag revalidation) and warm-cache stops prefetching the full food list/90 days of weights on every shell mount; recents/usual-grams/duplicate scans are bounded to ~180 days so Add-open cost caps forever. Foods list derivations memoized, rows capped or virtualized.
   - Barcode lookup tries GTIN variants concurrently (or short USDA grace before OFF) instead of up to ~32 s sequential timeouts; upstream parse failures degrade per-source and are not negative-cached; in-flight search coalescing. Meal-photo matching caps concurrency (3–4), skips external search on strong local match, and degrades per-item (`allSettled`) instead of discarding the whole vision result. Health import batches writes and prefetches dedupe keys; Apple Health XML import streams instead of loading 100+ MB into phone memory. API layer threads React Query cancellation signals; exports get timeouts.
11. **Long-term drift.**
    - Trends supports multi-year ranges with server-side downsampling (weekly points beyond 366 days); streaks compute over full history server-side; daily CSV export defaults to the most recent 366 days instead of permanently failing after a year of history.
    - Duplicate detection groups fuzzy variants (brand + token overlap), not only identical names; a stale-foods view (cached >1 year, never logged) allows bulk hide; one-off `log_dish` foods are prunable. External food refresh happens async on log when stale (never blocking) and surfaces "nutrition changed since you last logged this" when macros move >~10%; scan history shows barcode assignment age.
    - Travel: when device timezone ≠ America/Chicago, a banner states logging uses Chicago dates (with the current Chicago date), and the midnight rollover timer targets Chicago midnight. Slot guessing uses time windows (Snacks guessable) on the Chicago clock; resuming the PWA on a past `/add?date=` shows a "logging to yesterday" banner.

### Evaluated and not adopting (2026-12-15)

- **Attacker-scenario hardening beyond the two kept items** (loopback bind, log redaction): secret-phrase guessing economics, OAuth attack edges, consent-phishing and similar were reviewed and explicitly deprioritized by Nick — this phase is normal-usage reliability. The existing OAuth/attempt-limiter design stays as is.
- **Full offline-first rewrite:** persisted snapshot + write outbox (workstream 1) is the scope; no local database/sync engine.
- **Changing net carbs to total carbs:** net stays; Nick's goal numbers are his configuration to translate, not a spec change.
- **Demo/read-only mode (cancelled 2026-12-16):** Nick confirmed the existing Settings attribution toggle is all he needs; demo mode is dropped permanently.
- **Default-slot "replace vs. add alongside" prompt (removed 2026-12-16):** Nick always wants `+` to add directly alongside an active default meal; if he wants to replace a default he deletes/skips it first.

### Exit criteria

- Add screen matches the VeSync model: search at top, star opens favorite meals, no suggestion subsections or tabs, recents strictly last-logged-first (banana regression passes), every row shows icon + quantity + kcal, + logs exactly the shown amount (last-logged, or default serving for never-logged foods) in one tap, row tap opens the detail sheet, no row is ever icon-blank (category glyph fallback), and the icon coverage audit shows near-zero glyph rows among Nick's top 50 recents with counts/screenshots reported.
- Retry-after-timeout on log/copy/apply/meal-photo/agent-log never duplicates an entry (idempotency keys verified by test); logging into a defaulted slot prompts instead of double-counting; copy onto occupied slots warns; materialize/restore cannot double-count a slot.
- The same meal counts identical calories via food entry, `log_dish`, default, favorite, and MCP description, equal to label calories; a high-fiber day's total matches hand-summed label kcal; unknown-fiber/sodium days show partial state, not zeros; goal pills judge eaten.
- A simulated two-week absence produces unlogged days, not phantom default meals; streaks/averages exclude them; turning auto-eaten off shows the affected-day count and frozen entries carry their origin.
- Evening step-on does not replace the morning weigh-in; a reading above the old 210 lb cap is accepted when recent weights support it; past weight editable/deletable in the app.
- Trends midday averages exclude today; weight rate and intake share a window; range band on charts; Week past days headline eaten; goal form warns on jointly impossible goals; scheduled goal change is visible before it lands.
- An agent can plan tomorrow and read it back; ambiguous saved-meal names are refused with candidates; `set_goals` without `kind` preserves Nick's range.
- `1/2` portion logs half; `1,000` kcal logs 1,000; local search results appear without waiting for external sources; grocery scan queue survives sheet close.
- Killing Postgres makes health fail and the watchdog recover it; killing the tunnel is detected and alerted externally; tests refuse to run against the production database; a deploy during logging loses no entry and shows no blank screen; newest backup is verified, copied off-machine, and its age is visible; listener survives a poisoned queue entry and a dead scale address; server unreachable on the LAN; no API key in logs.
- Cold Add open on cellular does not download the full food list or precache megabytes on deploy; barcode lookup for an OFF-only product completes in seconds, not ~30.
- `npm test`, `npm run typecheck` and `npm run build` pass; server restarted after build per AGENTS.md. Nick signs off on his phone before the phase is called done.

## Phase 14 detail — Remaining reliability, ops hardening, UI polish & long-term drift (DONE, signed off 2026-12-16, `e7b0fee`)

**Status:** **DONE and signed off by Nick on 2026-12-16 (`e7b0fee`).** Phase 13 was signed off on 2026-12-16 (`9be76c9`). Phase 14 scope, in Nick's priority order (2026-12-16): his new items first (workstreams 1-4 below), then every Phase 13 item deferred rather than silently dropped (workstreams 5-8). Demo mode and the default-slot replace/add prompt were permanently cancelled by Nick on 2026-12-16 and are **not** part of Phase 14. Lazy async icon backfill for search results was considered and explicitly left **out** by Nick on 2026-12-16. Overreach trim same day (Nick agreed): offline write outbox, 30-day soft-lock/backdating guard, external uptime monitor, and fuzzy duplicate grouping are **cut**; future-scheduled goal/default UI and multi-year Trends downsampling/server streaks are **deferred** until actually needed. Automated image quality scoring was de-scoped 2026-12-16 by Nick (manual Polish queue handles bad photos). Curated generic set capped at foods Nick actually logs plus obvious generics.

### Workstreams, in order

1. **Must-fix bug + canonical weight (Nick, 2026-12-16):**
   - **Bottom tab bar disappears:** meal slot `+` opens Add, iOS swipe-back returns to Today with the bottom tab bar (Today/Add/Trends/Foods/Settings) gone and not recoverable without app restart. Fix root cause (route/layout state on back-gesture return) and regression-check every back-gesture return: Add, food detail, quantity sheet, Settings sub-screens.
   - **Canonical weigh-in = literal lowest reading of the day across all origins**, replacing first-of-day canonical and removing authority tiering in `pickCanonicalWeights` (charts, averages, trend/projection, static TDEE, adaptive expenditure, CSV export, Apple Health export, Canonical badge). Tie-break: earliest among equal lowest. Update tests and AGENTS.md; deleting the canonical promotes the next-lowest remaining reading that day.
2. **Usuals: pinned staples + frequency ranking + repeat-yesterday (Nick, 2026-12-16):** Nick eats roughly the same foods every day; make them incredibly easy to find.
   - **Pinned staples grid** at top of Add: foods Nick pins, fixed positions, drag to reorder, icon + short name + quantity/kcal, inline `+` logs last-logged amount. Pin/unpin from food detail and long-press.
   - **Frequency-ranked usuals** below pinned: ranked by log frequency (recency tiebreak), for everything not pinned; strictly-last-logged recents remain available (banana regression behavior preserved in recents list).
   - **Repeat yesterday** button (Add and/or Today slot menu): copies yesterday's same slot in one tap, with undo; occupied-slot behavior follows existing copy rules.
3. **Manual curation: name/icon overrides + dedicated screen (Nick, 2026-12-16):** manual curation of frequent foods is explicitly worth Nick's time; name and icon must be perfect, easy to change, and stick.
   - **Display-name override:** rename any food (including FatSecret/USDA/OFF-sourced) to a short display name shown everywhere (recents, Today, search, Foods, pinned/usuals). Original source name retained in food detail, searchable alongside display name, revertible. Source refresh updates macros only, never display name.
   - **Icon override:** chosen/uploaded icon overrides sourced photo everywhere until changed; survives refresh/re-logging. Candidate picker shows photos from all sources (FatSecret, OFF exact-UPC, OFF name-matched flagged, curated generic, current) plus upload; crop/zoom with live preview at actual row size.
   - **Dedicated curation screen** for batch sessions, plus per-food edit in detail. Queue = frequency-ranked over everything logged recently / all his foods, explicitly **not capped at 20**; resumable progress ("X polished") so Nick can do a few at a time over a week; save-and-next advances food to food.
4. **Automatic icon polish (Nick, 2026-12-16):** both layers — automatic polish underneath, manual overrides on top (workstream 3).
   - **Bigger thumbnails:** 56x56 px (12 px radius) on Add/recents/search rows, 48x48 px on Today meal cards; 52 px fallback if 56 feels too dominant. Icon growth uses existing row slack, no row-height growth.
   - **Presentation:** contain (not cover) on light/off-white tile, whole package visible, centered; background normalization; mild saturation/contrast/sharpening on cache.
   - **Source preference (quality scoring DE-SCOPED 2026-12-16 by Nick):** no automated image quality analysis — the manual Polish queue is the fix. Keep one cheap preference: for generic foods, the curated generic icon beats a search-matched OFF photo (exact-UPC OFF photos still win).
   - **Curated generic set:** clean stock-style images for generic foods Nick actually logs plus obvious generics (banana, egg, chicken breast, rice, oats, fruit, etc.), shipped in repo, mapped by category/name — VeSync-style instant recognition. Cap scope; not a library-building project.
5. **Trust & UI polish (from WS2, WS4, WS8):**
   - Global mutation `onError` toast; EntrySheet refetch-on-open; copy-day / apply-favorite occupied-slot warning dialogs; persisted offline read snapshot (write outbox cut 2026-12-16).
   - Stale-planned past-days Today banner; midnight–4 AM date prompt. (30-day soft-lock & backdating guard cut 2026-12-16.)
   - Grocery-scan queue persistence across sheet close; weigh-in plate expiry; settled food-scale reading stability filter (~500 ms stable + reading age); two-tap arm on remaining destructive buttons (favorite Delete, slot Remove, agent Disconnect/Revoke); empty-state action buttons; silent-failure Today banners ("No weigh-in in 3 days" / "Last scale reading N days ago"); documented password-reset CLI path.
6. **Scale, Trends, Goals & Agents (from WS5, WS6, WS7):**
   - Settings UI inputs for `scaleMinLb` / `scaleMaxLb`; manual-overwrite confirm & >5 lb sanity warning; date-windowed weight trend line & direction-toward-goal coloring.
   - Same-window weight rate combined line; maintenance band & provenance label; goal-form live implied-kcal overlap warning & clearing-goal diff; future-scheduled goal/default UI deferred until needed (2026-12-16).
   - Archived-slot restore UI in Settings; scrub any remaining stale "not future" wording in older MCP tool descriptions.
7. **Ops & Recovery Hardening (from WS9):**
   - Watchdog starts Postgres before restarting server, probes the public URL through the tunnel, and checks the tunnel service; (external uptime monitor cut 2026-12-16; watchdog + status card suffice).
   - Settings ops status card (source health including FatSecret IP-allowlist refusal, label reader, last backup age, last scale reading, server version/uptime, disk free).
   - One-command deploy script (`build → restart → health → print version`) + pre-migration DB dump.
   - Verified backups (`pg_restore --list` + size/hash logged) copied to a second off-machine location + tested `restore-db.ps1`.
   - Scale listener per-reading error isolation, dead-letter file for permanent 4xx, atomic queue writes, cached-address rediscovery fallback, heartbeat checked by watchdog, and restart-rate cap.
8. **Performance & Long-Term Drift (from WS10, WS11):**
   - `GET /foods/mine` pagination; concurrent barcode GTIN variants; meal-photo bounded concurrency (3–4) + `allSettled` degradation; batched health imports & streaming Apple Health XML; React Query cancellation signal threading.
   - Async stale-food refresh notice when macros move >10%. (Multi-year Trends downsampling/server streaks deferred until Trends feels slow; fuzzy duplicate grouping cut — curation screen covers manual fixes. Both 2026-12-16.)

### Exit criteria

- Tab bar present after meal `+` -> swipe-back and every other back-gesture return, no restart needed; canonical weigh-in is the day's lowest reading (test: evening lower reading becomes canonical, deleting it promotes next-lowest).
- Pinned staples stay in fixed positions across days; frequency usuals surface daily foods without search; repeat-yesterday copies the slot in one tap with undo.
- Renaming a FatSecret food and choosing its icon overrides everywhere, survives source refresh, original name still searchable and visible in detail; curation screen queue is frequency-ranked, uncapped, resumable across sessions.
- Thumbnails render 56x56 (Add/search) / 48x48 (Today), contain-on-light-tile, generic foods show curated clean images; before/after screenshots reported to Nick.
- All implemented workstreams verified by unit/DB tests against `calories_test` (`npm test`), `npm run typecheck`, and `npm run build`, with `scripts/restart-server.ps1` run after build and Nick's phone sign-off.

## Phase 15 detail — Icon choices that don't suck (added 2026-12-16)

**Status:** **Done 2026-12-16** — signed off (`b77577f`, 390 tests passing, live-verified on `http://127.0.0.1:3000`). Added 2026-12-16 on Nick's go-ahead after Phase 14 sign-off (`e7b0fee`, phone checks passed). Problem statement (Nick, 2026-12-16): the
Polish candidate pool is poor — few options, duplicates, crowd-sourced
hand-held/cluttered photos, wrong generic matches. "If I have to snap a
photo I will, but it has to be able to look good." Goal: every food Nick
logs regularly can get a clean, instantly recognizable icon in under a
minute, from the picker or his own camera, and the result looks deliberate
next to every other row.

### Workstreams, in order

1. **Candidate pool expansion (server):**
   - **FatSecret sibling search:** search FatSecret by food name (+ brand)
     and offer images from top similar results as candidates, labeled
     `FatSecret · <matched food name>`. Cache/surface the **large** image
     size, never the thumb, for the food's own image and siblings.
   - **OFF multi-image:** for exact UPC, offer all product images (front,
     other contributors' front shots), not first match. For name search,
     offer front images from top ~8 strong-overlap results, labeled
     `OFF · <matched product name>`, flagged as name-matched.
   - **Walmart & retailer pack shots (updated 2026-12-16, Nick-approved):**
     primary lookup via UPCitemdb trial API (trying UPC-12, leading-zero
     EAN-13, and GTIN-14 variants until a verified hit; no affiliate API —
     direct `walmart.com` search is bot-challenged from home IP), falling
     back to UPCitemdb brand+name search and finally direct `walmart.com`
     brand+name search (failing silently on bot challenge; never
     barcode-only fallback). Every hit is verified by UPC or brand+name
     before accepting or labeling exact UPC. `walmartimages.com` images
     (normalized to 400px white-bg) rank first as `Walmart`; clean
     non-Walmart retailer/manufacturer images are accepted as lower-ranked
     candidates with honest source labels (`Target`, `Amazon`, `Kroger`,
     `UPCitemdb`, etc.). Successful candidate sets are cached long-term in
     PostgreSQL (`packshot_cache`, 30 days; failures 5 min) and
     pre-populated via an idempotent, resumable top-50 barcoded-food
     prefetch pass.
   - **Dedupe + rank:** collapse identical/near-identical candidates
     (URL + perceptual hash) — explicitly including the current
     "Current cached photo" vs "FatSecret photo" pair when they are the
     same image (seen on Bananas 2026-12-16); one entry, labeled with
     both sources if needed, never two identical tiles. Rank by cheap heuristics only — dimensions,
     brightness, near-white background ratio, edge density — clean pack
     shots first, hand/clutter last. Ranking only; nothing auto-rejected
     (quality scoring stays de-scoped per Phase 14 decision).
   - Candidate cap ~12, grouped by source in picker; every candidate
     labeled with source + matched name so wrong-product picks are obvious.

2. **Snap-a-photo flow that looks good (client + server):**
   - In Polish editor and per-food Customize: **Take photo** (camera
     capture, not just library upload) with framing guide overlay:
     square crop guide, "fill the frame, plain background, good light"
     hints, tap-to-focus where supported. Library upload also offered.
   - **Crop ANY photo source, not just new uploads** (Nick clarified
     2026-12-16): the food's already-saved photo and every candidate
     photo in the picker can be opened in the crop editor — e.g. pinch/
     zoom into the exact part of a label he wants from an existing
     product shot, without re-photographing anything.
   - **Guided crop:** pinch/drag/zoom sample box (not sliders only),
     rotate 90°, live preview at actual 56px row size AND 48px Today
     size, on both light tile and dark row background. Cropping a
     candidate saves the cropped result as his manual override; the
     uncropped candidate remains available.
   - **Server normalization on save (sharp already in tree):**
     auto-trim uniform borders, center subject, pad to square on
     `#FAF8F5` tile, mild contrast/saturation/sharpen, store 360×360
     master + serve downscaled. Optional background cleanup: if corners
     are near-uniform, flood-fill replace background with tile color.
     Never destructive: original upload retained, re-crop possible.
   - Photo becomes manual override (`isManual`), survives refresh,
     shown everywhere including attributes panel and favorites.

3. **Generic icon set expansion + correctness (fruit first):**
   - **Replace/augment the 40 hand-drawn SVGs with a real icon set** if
     that gets far more coverage (Nick approved changing sets
     2026-12-16). Evaluate Fluent Emoji flat (MIT) and OpenMoji
     (CC BY-SA) food subsets; pick one style, ship assets in repo
     (zero CDN), light-tile presentation consistent with photos.
     Existing `generic:<slug>` overrides must keep resolving — map old
     slugs to new assets, never break a saved override.
   - **Fruit coverage is the priority and must be exhaustive** for
     common fruit, each its own icon (not one "berries"/"citrus"
     bucket): watermelon, cantaloupe, honeydew, pineapple, mango,
     peach, nectarine, plum, pear, kiwi, grapes (red/green if set
     allows), strawberry, blueberry, raspberry, blackberry, cherry,
     orange, clementine/mandarin, grapefruit, lemon, lime, apple
     (red/green), banana, avocado, coconut, pomegranate, fig, date,
     raisin, dried cranberry, dragon fruit, papaya, passion fruit.
     Watermelon specifically must never fall back to apple glyph.
   - Then vegetables, proteins, dairy, grains, drinks, snacks,
     condiments at similar breadth where the set allows (pickle,
     half & half, hummus, yogurt, tuna, chicken breast, cottage
     cheese, syrup, dressing included).
   - **Browse/search generic picker:** searchable grid grouped by
     category (Fruit / Vegetables / Protein / Dairy / Grains /
     Drinks / Snacks / Condiments), not a flat list; keyword aliases
     include varieties (Honeycrisp→apple, Hass→avocado,
     seedless→watermelon).
   - Tighten keyword matching: specificity order, word boundaries,
     false-friend exclusions (burger ≠ burrito/sandwich, bread ≠ chicken,
     beans ≠ hummus, berries ≠ strawberry yogurt). A wrong icon is worse
     than a glyph; when unsure, glyph.
   - Glyph fallback tile light-tile consistent with photo/generic tiles
     (currently dark, reads as broken).
   - Generic-vs-photo preference: curated generic beats search-matched
     OFF/FatSecret-sibling photos for generic foods; exact-UPC and
     Walmart pack shots still win for branded.

4. **Polish queue quality-of-life:**
   - "Current" candidate explicitly marked; duplicate candidates gone.
   - Keyboard/flow: Save & Next advances without scroll jump; progress
     persists; queue re-sorts polished to bottom.
   - Foods/Add/Today/Search all render chosen icon identically
     (no surface-specific fallback divergence).

### Exit criteria

- For Nick's top 25 logged foods, Polish offers ≥4 distinct, correctly
  labeled candidates each (or generic + photo options where no product
  image exists), ranked clean-first, zero duplicates.
- Snap-a-photo: Nick photographs one staple (e.g. half & half carton) in
  under a minute; resulting icon at 56px is centered, tile-consistent,
  and recognizable next to pack-shot rows. Before/after screenshots
  reported.
- No wrong-generic icons in Foods list for logged foods; glyph tiles
  light-consistent. Fruit test: watermelon, cantaloupe, pineapple,
  mango, peach, kiwi, cherry, avocado each resolve to their own icon
  in search, Add, and Polish browse; saved pre-Phase-15 generic
  overrides still render.
- Tests: candidate aggregation/dedupe/ranking unit tests with fixture
  responses (FatSecret siblings, OFF multi, Walmart), normalization
  pipeline test (trim/center/tile), generic matcher false-friend tests.
  `npm test` (calories_test), typecheck, build, deploy with live-commit
  assertion, live tap-through of Polish + Customize + camera flow,
  Nick's phone sign-off.

### Explicitly out

- ML image quality scoring / auto-rejection (de-scoped Phase 14).
- Generated/AI icon set (separate decision; revisit only if candidate
  pool + photo flow still leaves staples ugly).
- Lazy async icon backfill for search results (out since Phase 14).

### Icon set evaluation (2026-12-16, Muse)
All emoji sets are capped by Unicode Food & Drink (132 total, ~30 fruit):
no honeydew, nectarine, plum, raspberry, blackberry, pomegranate, fig,
date, papaya, passion fruit, dragon fruit in ANY emoji set. Melon emoji
covers cantaloupe. Non-Unicode fruit needs a handful of custom/recolored
icons regardless of set.
- Fluent Emoji Flat (Microsoft): MIT, SVG, 130/132 food. Clean flat
  style, best license. RECOMMENDED primary.
- Noto Emoji (Google): Apache 2.0, SVG, 132/132 food. Slightly more
  detailed/gradient; heavier files (128 viewBox, Illustrator cruft).
- Twemoji: CC BY 4.0 graphics (attribution), 131/132. Flat, familiar.
- OpenMoji Color: CC BY-SA 4.0 (attribution + share-alike on modified
  icons), 131/132 + extras beyond Unicode (only ~17 food extras).
  Outlined style clashes most with pack photos.
Decision: Fluent Flat primary + custom supplement for non-Unicode fruit
(honeydew = recolored melon, raspberry/blackberry, plum, nectarine,
pomegranate, fig, date, papaya, passion fruit, dragon fruit) in matching
flat style. Keep MIT notice in repo.
Update same day: 132 is only the emoji ceiling. Iconito
(github.com/iconi-to/free-food) is 120 color food icons, MIT, fills
vegetable/pantry/dish gaps emoji lacks (zucchini, kale, spinach, lettuce,
tuna, yogurt, maple syrup, tofu, quinoa, tortilla). Nick declined paid
packs (Flaticon/Icons8/itch) 2026-12-16 — no paid, repo stays public.
Final: Fluent Flat + Iconito (both MIT, ~215 distinct) + ~15 custom
for remaining fruit/veg gaps, in matching flat style.
