# Calorie Tracker

A self-hosted, phone-first calorie and macro tracker (PWA) built to replace the VeSync app for food
logging. Foods are weighed in grams; macros are always shown as **calories, fat, carbs, protein**.

Planned beyond VeSync:

- Logging by talking to an AI assistant (Claude, Gemini, Meta Muse) through an MCP server and REST API.
- Live body weight and food-scale grams read over Bluetooth from Etekcity scales, with no phone involved.
- US fast-food and restaurant coverage (USDA FoodData Central, FatSecret Basic, Open Food Facts).
- Pre-planned meals and default meals per slot that fill every day automatically.

See [SPEC.md](SPEC.md) for the full spec and build phases, [AGENTS.md](AGENTS.md) for the current status,
and [docs/data-model.md](docs/data-model.md) for the data rules. Status: Phase 2 (core app) in progress.

## Layout

- `apps/api`: Fastify + Drizzle API, MCP server and OAuth (Node 26, PostgreSQL 17).
- `apps/web`: React + Vite PWA.
- `packages/shared`: nutrient list and math, zod schemas.
- `listener/`: Python Bluetooth scale scripts.
- `docs/`: the Phase 0 plan, the data model, eats' original README.

## Setup (Windows 11)

Prerequisites: Node.js 26, PostgreSQL 17 (native Windows service), Python 3.12 for `listener/`.

```powershell
npm install
Copy-Item .env.example .env   # then fill in DATABASE_URL, SESSION_SECRET, INVITE_BOOTSTRAP_CODE, API keys
npm run db:migrate
npm run dev:api               # API on http://localhost:3000
npm run dev:web               # app on http://localhost:5173 (in a second terminal)
```

Checks: `npm test`, `npm run typecheck`, `npm run build`.

Bluetooth scripts:

```powershell
C:\programs\Python\Python312\python.exe -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r listener\requirements.txt
.\.venv\Scripts\python.exe listener\read_body.py
```

## Credits

The app is a fork of [eats](https://github.com/johnste/eats) by John Sterling (MIT; see `LICENSE`),
merged with its full history on 2026-12-13. eats' original README is kept at
[docs/eats-upstream-README.md](docs/eats-upstream-README.md).
