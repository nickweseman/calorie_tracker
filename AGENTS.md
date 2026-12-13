# AGENTS.md

Calorie Tracker: a self-hosted, phone-first calorie and macro tracker (PWA) that replaces the VeSync app
for food logging, plus logging through AI assistants (Claude, Gemini, Meta Muse) over MCP/REST and live
body weight from the user's Etekcity Bluetooth scale with no phone involved.

The spec is `SPEC.md`: read all of it before starting work, and record approved deviations there
(SPEC.md → "Approved decisions"). The work goes in phases (SPEC.md → Phases); do one phase at a time and
stop for the user's check. The app is a fork of eats (johnste/eats, MIT), merged with its history.

## Status (as of 2026-12-13)
- **Phase 0 (Plan): DONE, approved.** Fork eats, port pieces of nutrition-mcp, native PostgreSQL 17,
  home PC + Cloudflare Tunnel. Reasoning: `docs/phase-0-plan.md`. Label reading moved to Phase 3.
- **Phase 1 (Bluetooth): body scale DONE; food scale ON HOLD (user's decision).** Details in
  "Bluetooth findings" below. Only open item: confirm the PC reaches the body scale from its usual spot.
  The food scale needs a Pi Zero 2 W or ESP32, which the user is NOT buying: don't propose it again or
  build toward Phase 8 until they bring it up. Grams are typed in.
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
- **Next — Phase 4 (Planning and default meals): NOT STARTED.**
  - Scope from `SPEC.md` (Meal planning + Default meals + Customizable meal slots):
    1. **Planned vs. eaten entries:** every entry is `planned` or `eaten`. Planned entries count toward
       the day's planned totals immediately, including on future dates.
    2. **Today / Day view:** show planned, eaten, and remaining side by side (in order: calories, fat,
       net carbs/carbs, protein), with one-tap mark planned → eaten (optionally editing grams first).
    3. **Week view:** show each day's planned/eaten totals against goals (supporting target/limit/range).
    4. **Default meals per meal slot:** customizable meal slots (Nick often eats one meal around 4 PM —
       don't lock to fixed breakfast/lunch/dinner); set a default for any slot that fills every day
       automatically with no date limit; changing a default applies from an effective date forward
       (past days keep what they had); single-day override or skip without changing the default;
       user setting for whether defaults count as eaten automatically (on by default) or stay planned
       until confirmed; copy a meal or day to any date range for one-offs.
  - **Exit criterion:** defaults fill a month of days automatically and planned totals show on future days.
  - **Current baseline:** latest migration is `0019_barcodes_and_scans.sql` (next is `0020_...`),
    280 tests passing (`npm test` connects to local Postgres 17), `npm run typecheck` and `npm run build`
    clean.
- **API keys:** USDA FDC, FatSecret Basic, and `GEMINI_API_KEY` (free tier, `gemini-3.5-flash` on
  `generativelanguage.googleapis.com`; note `gemini-2.5-flash` returns 404 for this key) are in `.env`
  and all work (a missing key just disables that feature, logged at startup). The FatSecret allowlist
  has the home IP (error 21 "Invalid IP address" means the home IP changed: update it in the FatSecret
  console). **FatSecret Basic covers the chains** (Chick-fil-A, McDonald's, Chipotle, Taco Bell found with
  full labels); some items have no gram weight (see data-model.md).
- Open questions are at the end of SPEC.md; ask only when one blocks a decision, otherwise pick a
  sensible default and note it here.

## Layout
- `SPEC.md`: the spec. `docs/phase-0-plan.md`: the fork/hosting plan. `docs/data-model.md`: the data
  rules as implemented (nutrients, net carbs, sources, goals, origin, days). **Read it before touching
  the schema, nutrition math, sources or goals.** `docs/eats-upstream-README.md`: eats' original README.
- npm workspaces (package names still `@eats/*`):
  - `packages/shared/src/`: `nutrients.ts` (THE nutrient list + math; order is the macro order),
    `goals.ts` (target/limit/range goal math & canonical ordering), `nutrition.ts` (TDEE, lb/kg, dates),
    `days.ts` (America/Chicago date keys), `origin.ts`, `schemas.ts` (zod request/response schemas),
    `search.ts`, `suggest.ts`.
  - `apps/api/src/`: `index.ts` (entry), `app.ts` (Fastify, routes, serves the built web app when
    `WEB_DIST` is set), `db/schema.ts` + `db/migrations/` (Drizzle; through `0019_barcodes_and_scans`),
    `lib/` (foods, log, sources, usda, fatsecret, off, label, oauth, tokens, dedupe),
    `routes/` (REST under `/api`, `mcp.ts` at `/mcp`, `oauth.ts`).
  - `apps/web/src/`: React 19 + Vite + Tailwind PWA (`routes/` Today, Add, NewFood, Foods, Trends,
    Settings, Login; `components/` including `BarcodeScanner.tsx`, `FoodPicker.tsx`, `Macros.tsx`,
    `DayTimeline.tsx`; `lib/scanner.ts` barcode camera via self-hosted ZXing-WASM ponyfill).
  - `apps/api/test/`: node:test (`*.db.test.ts` suites load `.env` via `process.loadEnvFile` and test
    against the local Postgres dev DB with throwaway users).
- `listener/`: Python Bluetooth scripts (Phase 1; the Phase 7 scale service later). Own `requirements.txt`.

## Rules from the spec (do not regress)
- **Macro order is always calories, fat, carbs, protein** — UI, REST, MCP responses, export, everything.
- **Food is stored per 100 g;** servings are a layer on top. Grams are the primary input. Body weight in lb.
- **Log entries snapshot nutrients** at logging time; editing a food never changes past days.
- **Goals are append-only** with an effective-from date. Default meals likewise apply from a date forward.
- **Unknown nutrients are null, never 0.**
- **AI never invents macros** when a database match exists; any AI estimate is labeled as one. The
  "push it" flow logs exactly what was agreed in the chat, with no recalculation.
- **Every write records its origin** (web, Claude, Gemini, Muse, API, scale listener).
- **Days are local to America/Chicago.**
- No paid nutrition APIs (Nutritionix, FatSecret Premier). FatSecret Basic requires attribution.
- iPhone Safari has no `BarcodeDetector`; eats uses the ZXing-WASM ponyfill (keep it).

## Working rules
- Ask before deviating from what the user asked for in the current phase.
- **Public repo safety.** Remote `origin` → https://github.com/nickweseman/calorie_tracker (treat as PUBLIC).
  NEVER commit `.env`, databases, logs, API keys/tokens (USDA, FatSecret, Anthropic, Gemini), OAuth
  secrets, Bluetooth MAC addresses of the user's scales, the Cloudflare tunnel ID/credentials, or the
  user's personal food/weight data. Secrets go in `.env`; `.env.example` lists the names.
- `captures/` (Bluetooth scans, readings) is git-ignored: device addresses and real weights.
- **Before calling work done:** `npm test`, `npm run typecheck`, `npm run build` all pass. Add node:test
  tests for new logic.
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
- **Run locally:** `npm run dev:api` (port 3000; reads root `.env`, applies migrations on start) and
  `npm run dev:web` (Vite on 5173, proxies `/api` to 3000). `.claude/launch.json` has both ("api",
  "web") for the browser preview. The root `npm run dev` uses `&` and doesn't work in cmd: run the two
  separately. Production-style: `npm run build`, then run `node --env-file-if-exists=.env apps/api/src/index.ts`
  with `WEB_DIST` pointing at `apps/web/dist` (serves everything on port 3000).
  **Important:** `@fastify/static` registers `apps/web/dist` files once at startup (`wildcard: false`),
  so **always restart the port-3000 server after every `npm run build`** or new hashed JS/CSS chunks 404.
- **Phone testing over Tailscale HTTPS (temporary until Phase 5 Cloudflare Tunnel):** Tailscale Serve
  proxies `https://nickpc-24.tail930f4f.ts.net:3000/` → `http://127.0.0.1:3000`. Note: Tailscale port 443
  proxies a separate app on `127.0.0.1:8000` — **do NOT modify or reset Tailscale port 443**.
  Nick uses the app installed as an iPhone Home Screen PWA (added via Edge; iOS runs it in Safari WebKit).
- **Accounts:** registration needs an invite code; the first is `INVITE_BOOTSTRAP_CODE` in `.env`.
- Python: native 3.12 at `C:\programs\Python\Python312\python.exe`. The WindowsApps `python.exe` stub
  shadows `python` in PATH, so always call `.\.venv\Scripts\python.exe` (repo-root venv; bleak and
  etekcity-esf551-ble installed from `listener\requirements.txt`).
- Shells: Claude Code runs Git Bash (forward slashes; `&&` works). Windows PowerShell 5.1 has no `&&`; use `;`.
- Domain nickweseman.com, DNS moving to Cloudflare (Phase 5).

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
