# Calorie Tracker

A self-hosted, phone-first calorie and macro tracker (PWA) built to replace the VeSync app for food
logging. Foods are weighed in grams; macros are always shown as **calories, fat, carbs, protein**.

Planned beyond VeSync:

- Logging by talking to an AI assistant (Claude, Gemini, Meta Muse) through an MCP server and REST API.
- Live body weight and food-scale grams read over Bluetooth from Etekcity scales, with no phone involved.
- US fast-food and restaurant coverage (USDA FoodData Central, FatSecret Basic, Open Food Facts).
- Pre-planned meals and default meals per slot that fill every day automatically.

See [SPEC.md](SPEC.md) for the full spec and build phases. Status: Phase 0 (plan) approved; Phase 1 (Bluetooth feasibility) in progress.

## Layout

- `SPEC.md`: the spec.
- `listener/`: Python Bluetooth scale work (Phase 1 feasibility, later the scale listener service).

## Setup (Windows 11)

```powershell
C:\programs\Python\Python312\python.exe -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r listener\requirements.txt
```

App setup instructions come once the fork is chosen in Phase 0.

## Credits

The app is a fork of [eats](https://github.com/johnste/eats) by John Sterling (MIT; see `LICENSE`),
merged with its full history on 2026-12-13. eats' original README is kept at
[docs/eats-upstream-README.md](docs/eats-upstream-README.md).
