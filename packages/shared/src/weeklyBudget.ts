/**
 * Weekly calorie and macro budget math (Phase 12).
 *
 * Computes a Sun–Sat weekly view from daily summaries so one blown day shows as
 * a smaller remaining budget and a concrete per-remaining-day pace ("make it up"
 * number), never as a failed week. No rollover between weeks; daily goals remain
 * unchanged. Planned future entries count toward the week so Nick can see
 * whether the planned week still lands on target.
 */

import { evaluateGoalStatus, type GoalTarget, type GoalTone } from './goals.ts';
import { NUTRIENTS, round, type NutrientKey } from './nutrients.ts';
import type { DaySummaryResponse } from './schemas.ts';

export const WEEKLY_BUDGET_KEYS = [
  'kcal',
  'fatG',
  'netCarbsG',
  'proteinG',
  'fiberG',
] as const;

export interface WeeklyNutrientBudget {
  key: NutrientKey;
  label: string;
  unit: string;
  weeklyTarget: GoalTarget;
  /** Eaten + planned through today (or all days if past week). */
  spentSoFar: number;
  /** Eaten-only total across the whole week. */
  eatenTotal: number;
  /** Planned entries on future days (date > today). */
  futurePlanned: number;
  /** Total across the week including planned future days. */
  projectedTotal: number;
  /** weeklyTarget.amount - spentSoFar (negative means over weekly ceiling). */
  remainingFromToday: number;
  /** For range goals: weeklyTarget.min - spentSoFar. */
  remainingMinFromToday: number | null;
  /** weeklyTarget.amount - projectedTotal (includes planned future days). */
  projectedRemaining: number;
  /** Per-day average needed over remainingDays to hit weeklyTarget.amount (null if 0 days left). */
  perRemainingDay: number | null;
  /** For range goals: per-day average needed over remainingDays to hit weeklyTarget.min. */
  perRemainingDayMin: number | null;
  /** Green / amber / red matching Phase 11 goal semantics. */
  tone: GoalTone;
  statusLabel: string;
}

export interface WeeklyBudgetSummary {
  from: string;
  to: string;
  today: string;
  /** Number of days remaining in this week to make up the budget (0–7). */
  remainingDays: number;
  /** Number of days in this week with any eaten or planned entries. */
  activeDays: number;
  nutrients: WeeklyNutrientBudget[];
}

function roundForKey(key: NutrientKey, value: number): number {
  return key === 'kcal' ? Math.round(value) : round(value, 1);
}

function dayPlannedValue(row: DaySummaryResponse, key: NutrientKey): number {
  const p = row.planned as Record<string, number | null> | null;
  if (p && typeof p[key] === 'number') return p[key]!;
  const e = row as unknown as Record<string, number | null>;
  if (typeof e[key] === 'number') return e[key]!;
  return 0;
}

function dayEatenValue(row: DaySummaryResponse, key: NutrientKey): number {
  const e = row as unknown as Record<string, number | null>;
  if (typeof e[key] === 'number') return e[key]!;
  return 0;
}

export function computeWeeklyBudget(
  rows: DaySummaryResponse[],
  today: string,
): WeeklyBudgetSummary {
  const sorted = [...rows].sort((a, b) => a.date.localeCompare(b.date));
  const from = sorted[0]?.date ?? today;
  const to = sorted[sorted.length - 1]?.date ?? today;
  const activeDays = sorted.filter((r) => r.planned !== null || r.kcal !== null).length;

  // Determine how many days remain in the week to adjust intake:
  // - Future days (date > today) are always remaining.
  // - Today is also remaining if nothing has been logged or planned on today yet.
  const todayRow = sorted.find((r) => r.date === today);
  const todayHasEntries = Boolean(
    todayRow && (todayRow.planned !== null || todayRow.kcal !== null),
  );
  const remainingDays = sorted.filter(
    (r) => r.date > today || (r.date === today && !todayHasEntries),
  ).length;

  // Collect keys to show: canonical 5 primary keys (if they have a goal) plus any
  // other nutrient present in any day's goal, in canonical order.
  const goalKeys = new Set<NutrientKey>();
  let fallbackTargets: Partial<Record<NutrientKey, GoalTarget>> = {};
  for (const r of sorted) {
    const t = r.plannedGoal?.targets ?? r.goal?.targets;
    if (t) {
      fallbackTargets = t;
      for (const k of Object.keys(t) as NutrientKey[]) goalKeys.add(k);
    }
  }

  const orderedKeys: NutrientKey[] = [];
  for (const n of NUTRIENTS) {
    if (goalKeys.has(n.key)) orderedKeys.push(n.key);
  }
  // Prioritize the 5 headline keys first if present, keeping canonical order.
  const headlineSet = new Set<NutrientKey>(WEEKLY_BUDGET_KEYS);
  const finalKeys = [
    ...orderedKeys.filter((k) => headlineSet.has(k)),
    ...orderedKeys.filter((k) => !headlineSet.has(k)),
  ];

  const nutrients: WeeklyNutrientBudget[] = [];

  for (const key of finalKeys) {
    const meta = NUTRIENTS.find((n) => n.key === key);
    if (!meta) continue;

    // Sum each day's effective goal across the 7 days (falls back to fallbackTargets
    // if an individual day lacks a goal row).
    let totalAmount = 0;
    let totalMin = 0;
    let hasMin = false;
    let kind: GoalTarget['kind'] = fallbackTargets[key]?.kind ?? 'limit';
    let daysWithGoal = 0;

    for (const r of sorted) {
      const g = r.plannedGoal?.targets?.[key] ?? r.goal?.targets?.[key] ?? fallbackTargets[key];
      if (!g) continue;
      daysWithGoal += 1;
      kind = g.kind;
      totalAmount += g.amount;
      if (g.kind === 'range' && g.min !== undefined) {
        hasMin = true;
        totalMin += g.min;
      } else {
        totalMin += g.amount;
      }
    }
    if (daysWithGoal === 0) continue;

    // If fewer than 7 rows were passed, scale is still exact for the passed rows.
    const weeklyTarget: GoalTarget =
      kind === 'range' && hasMin
        ? {
            kind: 'range',
            min: roundForKey(key, totalMin),
            amount: roundForKey(key, totalAmount),
          }
        : { kind, amount: roundForKey(key, totalAmount) };

    let spentSoFar = 0;
    let eatenTotal = 0;
    let futurePlanned = 0;

    for (const r of sorted) {
      const eatenVal = dayEatenValue(r, key);
      const plannedVal = dayPlannedValue(r, key);
      eatenTotal += eatenVal;
      if (r.date < today || (r.date === today && todayHasEntries)) {
        spentSoFar += plannedVal;
      } else if (r.date > today) {
        futurePlanned += plannedVal;
      }
    }

    const projectedTotal = spentSoFar + futurePlanned;
    const remainingFromToday = weeklyTarget.amount - spentSoFar;
    const remainingMinFromToday =
      weeklyTarget.kind === 'range' && weeklyTarget.min !== undefined
        ? weeklyTarget.min - spentSoFar
        : null;
    const projectedRemaining = weeklyTarget.amount - projectedTotal;

    const perRemainingDay =
      remainingDays > 0 ? roundForKey(key, remainingFromToday / remainingDays) : null;
    const perRemainingDayMin =
      remainingDays > 0 && remainingMinFromToday !== null
        ? roundForKey(key, remainingMinFromToday / remainingDays)
        : null;

    // Evaluate tone using Phase 11 semantics (green when satisfied/on pace, amber
    // when under target/range min, red when over limit/range max).
    let tone: GoalTone;
    let statusLabel: string;

    if (remainingDays === 0 || futurePlanned > 0) {
      // Either the week is finished (or on its final logged day) OR future days
      // have planned entries — judge the projected full week against the weekly target.
      const res = evaluateGoalStatus(
        roundForKey(key, projectedTotal),
        weeklyTarget,
        meta.unit,
        false,
      );
      tone = res?.tone ?? 'ok';
      statusLabel = res?.label ?? '';
      if (remainingDays > 0 && futurePlanned > 0) {
        if (tone === 'ok') statusLabel = 'On track';
      }
    } else {
      // Mid-week with no future planned entries yet: check whether the remaining
      // budget is still recoverable.
      if (weeklyTarget.kind === 'limit') {
        if (spentSoFar > weeklyTarget.amount) {
          const over = Math.round(spentSoFar - weeklyTarget.amount).toLocaleString('en-US');
          tone = 'over';
          statusLabel = `+${over}${meta.unit === 'kcal' ? '' : ` ${meta.unit}`} over`;
        } else {
          tone = 'ok';
          statusLabel = 'On pace';
        }
      } else if (weeklyTarget.kind === 'range' && weeklyTarget.min !== undefined) {
        if (spentSoFar > weeklyTarget.amount) {
          const over = Math.round(spentSoFar - weeklyTarget.amount).toLocaleString('en-US');
          tone = 'over';
          statusLabel = `+${over}${meta.unit === 'kcal' ? '' : ` ${meta.unit}`} over`;
        } else {
          // Even after a blown day, as long as weekly max isn't exceeded, Nick can
          // still land inside the weekly range over the remaining days.
          tone = 'ok';
          statusLabel = 'On pace';
        }
      } else {
        // Target (protein, fiber): green if already met or pace is within 1.25x daily target
        const dailyTarget = weeklyTarget.amount / Math.max(1, sorted.length);
        if (spentSoFar >= weeklyTarget.amount) {
          tone = 'ok';
          statusLabel = 'Met ✓';
        } else if (perRemainingDay !== null && perRemainingDay <= dailyTarget * 1.15) {
          tone = 'ok';
          statusLabel = 'On pace';
        } else {
          tone = 'under';
          statusLabel = 'Behind pace';
        }
      }
    }

    nutrients.push({
      key,
      label: key === 'netCarbsG' ? 'Net carbs' : meta.label,
      unit: meta.unit,
      weeklyTarget,
      spentSoFar: roundForKey(key, spentSoFar),
      eatenTotal: roundForKey(key, eatenTotal),
      futurePlanned: roundForKey(key, futurePlanned),
      projectedTotal: roundForKey(key, projectedTotal),
      remainingFromToday: roundForKey(key, remainingFromToday),
      remainingMinFromToday:
        remainingMinFromToday !== null ? roundForKey(key, remainingMinFromToday) : null,
      projectedRemaining: roundForKey(key, projectedRemaining),
      perRemainingDay,
      perRemainingDayMin,
      tone,
      statusLabel,
    });
  }

  return {
    from,
    to,
    today,
    remainingDays,
    activeDays,
    nutrients,
  };
}
