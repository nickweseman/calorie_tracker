/**
 * Adaptive expenditure estimate (Phase 12) — strictly read-only displayed number.
 *
 * Estimates maintenance calories from already-logged eaten intake and weight
 * trend over a rolling ~21–28 day window:
 *   expenditure ≈ weighted avg daily eaten intake - (trend weight slope × 3,500 kcal/lb)
 *
 * Hard rules (SPEC Phase 12):
 *  - NEVER changes goals, targets, or the weekly budget.
 *  - NEVER takes activity, steps, or workouts as inputs.
 *  - Excludes partial today and future days; counts eaten intake only (never planned).
 */

import { daysBetween, kgToLb } from './nutrition.ts';
import { round } from './nutrients.ts';
import type { DaySummaryResponse, WeightEntryResponse } from './schemas.ts';

const KCAL_PER_LB = 3500;
const MIN_COMPLETE_KCAL = 400;
const WINDOW_DAYS = 28;
const DECAY_DAYS = 14;

export interface AdaptiveExpenditureResult {
  /** 'insufficient' (<5 complete days or <7d weight span), 'building' (<14 complete days), 'ready' (>=14). */
  status: 'insufficient' | 'building' | 'ready';
  /** Blended maintenance estimate (kcal/day), or staticMaintenanceKcal if insufficient. */
  estimatedKcal: number | null;
  /** Confidence interval bounds (kcal/day). */
  lowKcal: number | null;
  highKcal: number | null;
  marginKcal: number | null;
  /** Raw measured expenditure before blending with static maintenance. */
  measuredKcal: number | null;
  /** Static Mifflin-St Jeor maintenance seed, if available. */
  staticKcal: number | null;
  /** Weighted average eaten intake over complete days in the window. */
  avgIntakeKcal: number | null;
  /** Trend weight slope over the window (lb/week). */
  weightSlopeLbPerWeek: number | null;
  /** Number of complete eaten days used. */
  completeDays: number;
  /** Number of weigh-ins used. */
  weightCount: number;
  /** Span in days between first and last weigh-in in the window. */
  weightSpanDays: number;
  /** 0..1 blend weight toward measured vs static seed. */
  confidence: number;
}

export function computeAdaptiveExpenditure(opts: {
  days: DaySummaryResponse[];
  weights: WeightEntryResponse[];
  today: string;
  staticMaintenanceKcal: number | null;
}): AdaptiveExpenditureResult {
  const { days, weights, today, staticMaintenanceKcal } = opts;

  // Complete eaten days strictly before today, within the last WINDOW_DAYS days.
  const completeIntake: { date: string; kcal: number; ageDays: number }[] = [];
  for (const d of days) {
    if (d.date >= today) continue;
    const age = daysBetween(d.date, today) - 1; // 1 = yesterday -> age 0
    if (age < 0 || age >= WINDOW_DAYS) continue;
    if (d.kcal === null || d.kcal < MIN_COMPLETE_KCAL) continue;
    completeIntake.push({ date: d.date, kcal: d.kcal, ageDays: age });
  }

  // Weigh-ins within the same window (up to today morning, which reflects yesterday's intake).
  const windowWeights: { date: string; lb: number; dayIdx: number; weight: number }[] = [];
  for (const w of weights) {
    if (w.measuredOn > today) continue;
    const age = daysBetween(w.measuredOn, today) - 1;
    if (age < 0 || age > WINDOW_DAYS) continue;
    const dayIdx = WINDOW_DAYS - age;
    windowWeights.push({
      date: w.measuredOn,
      lb: kgToLb(w.weightKg),
      dayIdx,
      weight: Math.exp(-age / DECAY_DAYS),
    });
  }
  windowWeights.sort((a, b) => a.date.localeCompare(b.date));

  const completeDays = completeIntake.length;
  const weightCount = windowWeights.length;
  const weightSpanDays =
    weightCount >= 2
      ? daysBetween(windowWeights[0]!.date, windowWeights[weightCount - 1]!.date) - 1
      : 0;

  // Weighted average eaten intake.
  let intakeNum = 0;
  let intakeDen = 0;
  for (const d of completeIntake) {
    const w = Math.exp(-d.ageDays / DECAY_DAYS);
    intakeNum += d.kcal * w;
    intakeDen += w;
  }
  const avgIntakeKcal = intakeDen > 0 ? Math.round(intakeNum / intakeDen) : null;

  if (completeDays < 5 || weightCount < 3 || weightSpanDays < 7 || avgIntakeKcal === null) {
    return {
      status: 'insufficient',
      estimatedKcal: staticMaintenanceKcal,
      lowKcal: staticMaintenanceKcal !== null ? Math.round(staticMaintenanceKcal - 250) : null,
      highKcal: staticMaintenanceKcal !== null ? Math.round(staticMaintenanceKcal + 250) : null,
      marginKcal: staticMaintenanceKcal !== null ? 250 : null,
      measuredKcal: null,
      staticKcal: staticMaintenanceKcal,
      avgIntakeKcal,
      weightSlopeLbPerWeek: null,
      completeDays,
      weightCount,
      weightSpanDays,
      confidence: 0,
    };
  }

  // Weighted linear regression of lb vs dayIdx -> slope in lb/day.
  let sumW = 0;
  let sumX = 0;
  let sumY = 0;
  for (const p of windowWeights) {
    sumW += p.weight;
    sumX += p.weight * p.dayIdx;
    sumY += p.weight * p.lb;
  }
  const meanX = sumX / sumW;
  const meanY = sumY / sumW;
  let covXY = 0;
  let varX = 0;
  for (const p of windowWeights) {
    const dx = p.dayIdx - meanX;
    covXY += p.weight * dx * (p.lb - meanY);
    varX += p.weight * dx * dx;
  }
  const slopeLbPerDay = varX > 0 ? covXY / varX : 0;
  const weightSlopeLbPerWeek = round(slopeLbPerDay * 7, 2);

  // Raw measured expenditure: intake - energy stored/lost.
  const rawMeasured = avgIntakeKcal - slopeLbPerDay * KCAL_PER_LB;
  const measuredKcal = Math.round(Math.max(1000, Math.min(6000, rawMeasured)));

  // Confidence ramps smoothly over ~21 complete intake days and >=14 days of weigh-ins.
  const intakeFactor = Math.min(1, completeDays / 21);
  const weightFactor = Math.min(1, weightSpanDays / 14) * Math.min(1, weightCount / 10);
  const confidence = round(Math.max(0.15, Math.min(1, intakeFactor * weightFactor)), 2);

  const estimatedKcal =
    staticMaintenanceKcal !== null
      ? Math.round(staticMaintenanceKcal * (1 - confidence) + measuredKcal * confidence)
      : measuredKcal;

  // Confidence margin narrows from ±220 kcal at low confidence down to ±85 kcal at full confidence.
  const marginKcal = Math.round(220 - 135 * confidence);
  const status = completeDays >= 14 && weightSpanDays >= 14 ? 'ready' : 'building';

  return {
    status,
    estimatedKcal,
    lowKcal: estimatedKcal - marginKcal,
    highKcal: estimatedKcal + marginKcal,
    marginKcal,
    measuredKcal,
    staticKcal: staticMaintenanceKcal,
    avgIntakeKcal,
    weightSlopeLbPerWeek,
    completeDays,
    weightCount,
    weightSpanDays,
    confidence,
  };
}
