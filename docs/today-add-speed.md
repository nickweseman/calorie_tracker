# Today/Add speed changes: handoff (2026-12-23)

**Status: written, NOT fully tested, NOT merged, NOT deployed.** The code is one commit, `54bf7c5`, on the
branch `today-add-speed` (based on `e9aa5eb`), also pushed to GitHub. `master` has none of the code, only this document and a
pointer in `AGENTS.md`. The work was done on Nick's laptop; the app runs on the home PC.

## Do not do this on the laptop
This folder syncs through OneDrive to the PC that runs the live app. On the laptop, do not run `npm install`,
`npm run build` or `scripts/deploy.ps1` in it, and stay on `master`: any of these could change files the live app
is using.

## What the branch changes
| Change | Files |
|---|---|
| **Icon matching.** It compiled a new RegExp for every keyword of 217 icons, per food row, per redraw. `hasWord` is now a plain string search, and `matchCuratedGenericIcon` remembers results by name + brand + categories (up to 2,000). | `packages/shared/src/genericIcons.ts` |
| **Add opens from a saved copy.** Active meal slots and usuals are kept per user in `localStorage` (cleared on logout), shown on the first frame, and always refetched. Usuals also load in the background after Today opens. | `apps/web/src/lib/offlineSnapshot.ts`, `api.ts`, `queries.ts` |
| **The full food list waits.** `/api/foods/mine` loads after usuals finish, or as soon as the search box is used. | `apps/web/src/components/FoodPicker.tsx` |
| **Smaller photos.** Icons ask for `?w=192` (`240` for `lg`) instead of the 360 px master. The photo route reads the stored original only for `?original=1`. | `apps/web/src/components/FoodIcon.tsx`, `apps/api/src/routes/foods.ts` |
| **Tests and notes.** | `apps/api/test/phase15.icons.test.ts`, `phase15.db.test.ts`, `AGENTS.md` |

No database migration and no new packages.

## What was checked, and what was not
Checked on the laptop (no Node or PostgreSQL there):
- Old and new icon matching agree on 5,082 names. 60 rows: about 110 ms before, 10 ms after, 0.1 ms on repeats.
- The real Add screen in headless Edge, with a fake server (150 ms delay) and a stand-in for `react-router`: with a
  saved copy, food showed at 10 ms instead of 310 ms. With nothing saved it was about the same as before (350 vs
  337 ms). Usuals loaded before the full list. A second user did not see the first user's list.
- Typecheck: `packages/shared` and `apps/api` clean (for `apps/api`, only the `phase15*` tests were included).
  `apps/web` was checked with stand-ins for missing packages; the only errors came from those stand-ins.

Not checked: `npm test` (including the new tests), the normal `npm run typecheck`, `npm run build`, the smaller
photos in a running app, and anything on an iPhone.

## Install it (on the home PC)
Easiest: open a Claude session in this project on the home PC and say
*"Follow docs/today-add-speed.md: test the today-add-speed branch, and if everything passes, merge and deploy it."*

By hand, in PowerShell from the project folder, one line at a time. Stop if any step fails.

1. Check the starting point. This should show `master` with no changed files, and the branch at `54bf7c5`.
   ```powershell
   git status
   git log --oneline -1 today-add-speed
   ```
   If the branch is missing, get it from GitHub: `git fetch origin`, then `git branch today-add-speed origin/today-add-speed`.
2. Switch to the branch and test it. If packages are missing, run `npm install` first (home PC only).
   ```powershell
   git switch today-add-speed
   npm test
   npm run typecheck
   ```
   The database tests need `TEST_DATABASE_URL`; make sure they ran and were not skipped. `deploy.ps1` does the build
   in step 4 and stops before touching the database or server if it fails.
3. Go back to `master`. Merge only if step 2 passed.
   ```powershell
   git switch master
   git merge --no-ff today-add-speed
   ```
4. Deploy (build, database backup, migrate, restart, health and version check). It should end with `DEPLOY OK`.
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\deploy.ps1
   ```
5. On the iPhone, reload when the app offers the update. Open Today, then Add, then close and reopen the app and
   open Add again: the list should show at once. Check that photos look sharp and search still finds foods.
6. Push `master`, then update the status in `AGENTS.md`, remove its pointer to this file, and delete this file and
   the branch (here and on GitHub).

If step 2 fails, run `git switch master`; the live app is unaffected.

## Expected after installing
- The first Add open is at the old speed, because nothing is saved yet.
- Each food photo downloads once more at the new size.
- If usuals changed since the last visit, the list can reorder a moment after Add opens.

## Undo it
```powershell
git log --oneline --merges -3
git revert -m 1 <merge commit>
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\deploy.ps1
```

## Ideas not done
- `/api/foods/usuals` looks up details separately for pinned, usual and recent foods, which often overlap.
- The 217 drawn icons (about 500 KB) are not kept by the service worker, only by the browser for 7 days.

## Deploying from the laptop
Not set up as of 2026-12-23. SSH over Tailscale to the home PC would allow it.
