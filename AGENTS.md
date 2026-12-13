# AGENTS.md

Calorie Tracker: a self-hosted, phone-first calorie and macro tracker (PWA) that replaces the VeSync app
for food logging, plus logging through AI assistants (Claude, Gemini, Meta Muse) over MCP/REST and live
weights from the user's two Etekcity Bluetooth scales with no phone involved.

The spec is `SPEC.md`: read all of it before starting work, and record approved deviations there.
The work goes in phases (SPEC.md → Phases); do one phase at a time and stop for the user's check.

## Status
- **Repo set up (2026-12-13):** `SPEC.md`, this file, `CLAUDE.md`, `README.md`, `.gitignore`, and an empty
  `listener/` (Python, for the Bluetooth scale work) with a venv. No app code yet.
- **Phase 0 (Plan): DONE, approved 2026-12-13.** Fork eats, port pieces of nutrition-mcp, native
  PostgreSQL 17, home PC + Cloudflare Tunnel. Decisions: SPEC.md → "Approved decisions"; reasoning:
  `docs/phase-0-plan.md`. Label reading moved to Phase 3.
- **Phase 1 (Bluetooth feasibility): body scale DONE; food scale ON HOLD (user's decision, 2026-12-13).**
  The body scale reads stable weigh-ins on the PC; only the range check from its usual spot is left.
  The food scale can't be read from Windows and needs a Pi Zero 2 W or ESP32, which the user is NOT
  buying for now: don't propose it again or build toward Phase 8 until they bring it up. Grams are typed
  in. Details below; the PC has a Realtek Bluetooth adapter (status OK).
  - 2026-12-13 scan (`listener/scan.py`): both scales seen from the PC.
    - Body scale: advertises "Etekcity Smart Fitness Scale", manufacturer ID 1744 with a registered model
      code, so the library identifies it as **ESF-551** (fully supported). Best signal -38 dBm.
    - Food scale: advertises "Etekcity Nutrition Scale", manufacturer ID 0xA2C0 (payload = reversed MAC
      + `02 01`), service UUID **0x1910** (not the 0xFFF0 some write-ups mention). Best signal -34 dBm.
    - Signals that strong mean the scales were close to the PC; range from their usual spots is still
      unconfirmed.
  - Readers written: `listener/read_body.py` (library, ESF-551) and `listener/read_food.py` (raw GATT,
    ESN00 protocol from hertzg/metekcity: service 0x1910, notify 0x2C12; parser checked against that
    repo's known samples).
  - Food scale live test (2026-12-13): found and the BLE link connects (MTU 131), but WinRT GATT service
    discovery never completes ("services changed", then 30 s timeout), also with uncached mode and with
    discovery limited to 0x1910. Advertisements never change (weight is not broadcast). No Windows
    pairing exists. Ruled out (2026-12-13): the phone (same hang with its Bluetooth off), and pairing
    (Windows pairing returns FAILED: the scale doesn't support it; nothing was left paired). Since the
    body scale works over GATT on the same PC, the problem is specific to the food scale.
    - iPhone nRF Connect lists the services instantly: 1800, 1801, 180A (2A27 HW rev, 2A26 FW rev),
      **1910** (2C10 read, 2C11 write-without-response, 2C12 notify; matches the ESN00 layout) and a
      **TI OAD firmware-update service** (F000FFC0-0451-4000-B000-...), so the chip is a TI CC254x.
      The scale is fine; Windows' GATT client is the problem.
    - `listener/winrt_probe.py` (direct WinRT, service 1910 only, retries in CACHED/UNCACHED on
      GattServicesChanged per Microsoft's guidance): the services-changed event fires 0.3 s after
      connecting, then every lookup times out (12 s each); the scale drops the link after ~30 s.
      Conclusion: this PC (Windows BLE stack) can't read the food scale. A USB Bluetooth adapter won't
      help (same Windows stack). On Linux (Pi) `read_food.py` should work nearly unchanged.
    - While a phone is connected (nRF Connect or VeSync), the scale stops advertising entirely.
  - **Body scale: WORKS (2026-12-13).** `read_body.py` found the ESF-551, connected over GATT in ~3 s
    (HW 1.0.00, SW R0010V1004), streamed live frames at ~15/s while settling, and delivered one final
    reading (weight in kg + impedance) about 15 s after connecting. Range from its usual spot still to
    confirm.
- **Next: Phase 2 (core app).** Starts by merging eats' history into `master` and installing PostgreSQL 17.
- **API keys (2026-12-13):** USDA FDC and FatSecret Basic keys are in `.env` (git-ignored; `.env.example`
  lists the names). The FatSecret secret can't be retrieved again, so `.env` is its only copy. Both
  verified: USDA search returns 200; FatSecret issues tokens, but API calls fail with error 21 "Invalid
  IP address" until the home public IP is added to the key's allowlist in the FatSecret console. The
  restaurant-chain coverage check is still pending on that.
- Open questions are listed at the end of SPEC.md; ask only when one blocks a decision, otherwise pick a
  sensible default and note it here.

## Layout
- `SPEC.md`: the full spec (features, data model rules, phases, open questions). Source of truth.
- `listener/`: Python Bluetooth work. Phase 1 feasibility scripts now; the scale listener service
  (Phases 7-8) later. Its own `requirements.txt`. Kept apart from the app so the app's root can hold the
  forked TypeScript project.
- `docs/phase-0-plan.md`: the approved fork/architecture/hosting plan and why.
- App code: arrives with the eats merge in Phase 2 (npm workspaces: `apps/api`, `apps/web`,
  `packages/shared`). Update this section then.

## Rules from the spec (do not regress)
- **Macro order is always calories, fat, carbs, protein** — UI, REST, MCP responses, CSV, everything.
- **Food is stored per 100 g;** servings are a layer on top. Grams are the primary input. Body weight in lb.
- **Log entries snapshot nutrients** at logging time; editing a food never changes past days.
- **Goals are append-only** with an effective-from date. Default meals likewise apply from a date forward.
- **AI never invents macros** when a database match exists; any AI estimate is labeled as one. The
  "push it" flow logs exactly what was agreed in the chat, with no recalculation.
- **Every write records its origin** (web, Claude, Gemini, Muse, API, scale listener).
- **Days are local to America/Chicago.**
- No paid nutrition APIs (Nutritionix, FatSecret Premier). FatSecret Basic requires attribution.
- iPhone Safari has no `BarcodeDetector`; use a JS library (ZXing / html5-qrcode).

## Working rules
- Ask before deviating from what the user asked for in the current phase.
- **Public repo safety.** Remote `origin` → https://github.com/nickweseman/calorie_tracker (treat as PUBLIC).
  NEVER commit `.env`, databases, logs, API keys/tokens (USDA, FatSecret, Anthropic, Gemini), OAuth
  secrets, Bluetooth MAC addresses of the user's scales, the Cloudflare tunnel ID/credentials, or the
  user's personal food/weight data. Secrets go in environment variables; ship a `.env.example`.
- Bluetooth captures (`captures/`, HCI logs) are git-ignored; they contain device addresses.
- Add tests for new logic and run the test suite before calling work done (command goes here once the
  app exists).
- **Git:** branch `master` (the user prefers `master` over `main`), remote `origin` →
  https://github.com/nickweseman/calorie_tracker. Commit and push finished, tested work.

## Environment
- Windows 11 always-on PC with Bluetooth. Claude Code runs from PyCharm's terminal; uv is not installed.
- Python: native 3.12 at `C:\programs\Python\Python312\python.exe`. The WindowsApps `python.exe` stub
  shadows `python` in PATH, so always call `.\.venv\Scripts\python.exe` (PyCharm's project venv,
  `.venv/` in the repo root). Listener deps: `.\.venv\Scripts\python.exe -m pip install -r listener\requirements.txt`.
- Node.js 26 LTS at `C:\Program Files\nodejs` (npm). Bun and Docker are NOT installed; Phase 0 says
  whether either is needed.
- If `node` is not found in an open shell, prefix PATH: Git Bash
  `export PATH="/c/Program Files/nodejs:$PATH"`; PowerShell `$env:Path = "C:\Program Files\nodejs;$env:Path"`.
- Shells: Claude Code runs Git Bash (forward slashes; `&&` works). Windows PowerShell 5.1 has no `&&`; use `;`.
- Domain nickweseman.com, DNS moving to Cloudflare (relevant to hosting in Phase 5).
