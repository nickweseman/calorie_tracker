# Phase 0 plan (approved 2026-12-13)

Both candidate repos were cloned and read on 2026-12-13: eats at `d44794d` (147 commits) and
nutrition-mcp at `261a218` (v1.36.0, ~1010 commits). Both are MIT.

## Decision: fork eats, port selected modules from nutrition-mcp

| Criterion (spec order) | eats | nutrition-mcp |
| --- | --- | --- |
| 1. Real food model | **Yes.** Foods per 100 g, `food_servings` table, barcode, log entries snapshot macros, goals append-only by date. Missing: recipes, saved meals, more than 4 nutrients, multiple barcodes per food, source ID. | **No.** No foods table; meals are a description plus totals, foods exist only as cache payloads. |
| 2. Phone web app | **Yes.** React 19 + Vite + Tailwind PWA: Today, Add (search, barcode camera, new food), Foods, Trends, Settings. Barcode scanning uses a ZXing-WASM ponyfill that works on iPhone Safari. | **No.** Landing and login pages, a read-only dashboard, and in-chat widgets. |
| 3. Remote MCP | **Good.** Streamable HTTP (hand-rolled JSON-RPC, no SDK), OAuth 2.1 + dynamic client registration + PKCE S256, hashed tokens, rotating refresh, argon2 passphrase for scripts, rate-limited. 10 tools. | **Excellent.** Official MCP SDK v2, same OAuth features, 58 tools, MCP Apps widgets. Gemini not mentioned. |
| 4. US data + scale integration | Medium. Swedish database to remove; no source abstraction; OCR built for EU labels. | Has a USDA client (but excludes Branded, so no UPC lookup) and an OFF client. |
| 5. Hosted dependencies | **Low.** Node + Postgres. Runs as one process. | **High.** Needs Supabase (Auth, PostgREST, Storage, 9 RPCs); its README says bare Postgres isn't enough. |

nutrition-mcp is the better-engineered codebase (~69k LOC, ~2,500 tests, CI), but it is a hosted
multi-tenant product with no food entity and no app. Replacing Supabase alone would touch ~4.8k LOC
of DB code plus the auth system, and we would still have to build the food model and the whole phone
app. eats (~17k LOC) already has both and is the right size to own.

**Port from nutrition-mcp** (MIT; keep its copyright notice in `NOTICE`), as each phase needs it:
- Phase 2: USDA FDC client (`src/usda.ts`, extended to include Branded foods for UPC lookup),
  provenance labeling (`src/provenance.ts`), timezone helpers (`src/tz.ts`).
- Phase 4: planned-meal and saved-meal logic (`src/meal-items.ts`, the `plan_meal` / `confirm_planned_meal` semantics).
- Phase 6: idea of `log_meal` with item lists; the tool list as a menu; perhaps its MCP SDK approach.
- Phase 7: weight trend math (`src/weight-trend.ts`).
- Phase 9: insights / trends / patterns (`src/insights.ts`), CSV import for other apps (`src/csv.ts`),
  export (`src/export.ts`).
- Phase 10: Apple Health iOS Shortcut pattern (`docs/apple-health-shortcut.md`, `src/health-sync*.ts`).

**How the fork lands in this repo:** merge eats' history into `master` (keeps authorship and its
LICENSE), then our changes on top. We won't track upstream after that; the code will diverge quickly.

## Corrections to the spec's comparison table
- eats: 147 commits (not 135); it already has **10** MCP tools (adds `get_days`, `set_portions`,
  `find_duplicates`, `merge_foods`); multi-user via invite codes, which makes a second profile cheap.
- eats' label scanning is Tesseract OCR tuned for Swedish/EU labels, not AI.
- eats' REST API is cookie-session only; there is no OpenAPI spec (zod schemas exist for every route,
  so one can be generated).
- nutrition-mcp: ~1010 commits, 58 tools, USDA lookup excludes Branded foods.
- etekcity-esf551-ble is now v0.8.9 with model autodetection and support for ESF-551, ESF-24, ESF-17/18,
  FIT-8S, EFS-A591S and EFS-C651.

## Architecture
- **Server:** eats' Node 26 + Fastify + Drizzle API, which also serves the built PWA. One process.
- **Database:** keep **PostgreSQL**, installed natively on Windows as a service (PostgreSQL 17 via
  winget). Keeps eats' SQL and migrations working unchanged. (SQLite was considered: simpler backups,
  but it means porting 15 migrations and ~37 raw-SQL spots for no user-visible gain.)
- **Web:** eats' React PWA, reworked mobile-first for the spec's screens.
- **MCP + REST:** eats' `/mcp` and OAuth. Phase 6 adds API-key auth to REST, an OpenAPI spec generated
  from the zod schemas, and the spec's tool set. If Gemini or Muse balk at the hand-rolled MCP
  transport, switch to the official SDK then.
- **Scale listener:** Python + bleak in `listener/`, running on the same PC as a Windows scheduled task
  (the smart_home_manager pattern), posting to the app's REST API on localhost with a device token.
- **Time zone:** days computed in America/Chicago explicitly, not from the server clock.

## Schema direction (detailed in Phase 2)
- Nutrients: the US Nutrition Facts set as nullable per-100 g columns on `foods` and snapshot columns
  on `log_entries` (calories, fat, sat fat, trans fat, cholesterol, sodium, carbs, fiber, total sugars,
  added sugars, sugar alcohols, allulose, protein, vitamin D, calcium, iron, potassium; final list per
  the open question). Net carbs is derived, not stored.
- Goals: one append-only row per effective date covering any nutrient, each with target or limit.
- `foods`: add `source_id`; a separate `food_barcodes` table (many per food, reassignable);
  sources: custom, usda, fatsecret, off (drop slv).
- Every write table gets `origin` (web, claude, gemini, muse, api, scale).
- Meal slots become a user-defined table (Phase 4), planned/eaten a status on entries (Phase 4),
  recipes and saved meals new tables (Phase 9).
- Body weight stored in kg (what the scale reports), shown in lb.
- Macro order calories, fat, carbs, protein in every UI component, API response and MCP output.

## Food data sources
1. Nick's foods (local).
2. USDA FoodData Central: free key; search Foundation/SR Legacy/Survey **and Branded** (Branded carries
   GTIN/UPC, used for barcode lookup).
3. FatSecret Basic: free, 5,000 calls/day, **US dataset only** (fine), attribution required. Two catches:
   token requests must come from **IP addresses you allowlist** in the FatSecret console (home hosting
   makes this the home IP; if AT&T changes it, update the list), and it's unconfirmed that restaurant
   chains are in the Basic dataset. Verify with a free key at the start of Phase 2; if chains are
   missing, fall back to USDA Branded plus custom foods and tell Nick.
4. Open Food Facts: barcode fallback (eats already has a cached client).

All external results are cached; anything logged becomes a local food.

## Hosting recommendation: the always-on Windows PC + Cloudflare Tunnel
- $0, one machine for app, database and scale listener; FatSecret's IP allowlist is the home IP.
- `calories.nickweseman.com` (or similar) via `cloudflared` as a Windows service once DNS is on
  Cloudflare. Public HTTPS satisfies camera access and the AI clients.
- Nightly `pg_dump` scheduled task, 14+ days kept (copy to OneDrive for off-machine safety).
- Trade-off: the app is down when the PC is off or rebooting. Fly.io stays the fallback.

## What gets removed from eats
- Swedish Livsmedelsverket seeding (`apps/api/scripts/seed-slv.ts`, the `slv` source).
- Tesseract OCR (Windows binary dependency, Swedish/EU-specific). Replaced in Phase 3 by an AI vision
  label read (see Phase order).
- Swedish-flavored example prompts in MCP descriptions.

## Software to install
- Already present: Node.js 26 (eats needs ≥ 24), Python 3.12 (`.venv` with bleak and etekcity-esf551-ble).
- Phase 2: **PostgreSQL 17** (native Windows service, via winget).
- Phase 5: **cloudflared** (Cloudflare Tunnel).
- Not needed: Docker, Bun.
- Free API keys Nick creates when we reach them: USDA FDC (Phase 2), FatSecret Basic (Phase 2).
- Paid but cheap: a Claude or Gemini API key (Phase 3, label reading; a few cents per label at most).

## Phase order
As in the spec, with one change (agreed 2026-12-13): **nutrition-label reading moves from Phase 10 to
Phase 3.** The barcode section wants an unknown barcode's new-food form "prefilled from a
nutrition-label photo when available"; eats' Tesseract OCR is removed in Phase 2, so Phase 3 adds a
vision-API label read (Claude or Gemini, Nick's own key) that fills the form for review, converted to
per 100 g from the US label layout (per serving, Total Fat, Sodium in mg). Whole-meal AI photo logging
stays in Phase 10.

Phase 1 (Bluetooth feasibility) is next and doesn't depend on the fork; the eats merge happens at the
start of Phase 2.

## Open questions this plan answers by default (change if wrong)
- Hosting: home PC + Cloudflare Tunnel.
- Second profile: eats is multi-user already, so keep it possible; nothing built for Erica until asked.
- Body weight stored in kg, displayed in lb.
