/**
 * Goals on any nutrient (docs/data-model.md -> Goals).
 *
 * A goal row holds a map of nutrient key -> { amount, kind }. A `target` is
 * something to reach (protein, fiber): hit when eaten >= amount. A `limit` is
 * something to stay under (calories, fat, sodium): hit when eaten <= amount.
 * Goals are append-only by effective date; this file is only the math.
 */

import { NUTRIENTS, round, type NutrientKey } from './nutrients.ts';

export const GOAL_KINDS = ['target', 'limit', 'range'] as const;
export type GoalKind = (typeof GOAL_KINDS)[number];

export interface GoalTarget {
  /** Target floor (target), ceiling (limit), or upper bound (range). */
  amount: number;
  /** Lower bound when kind is 'range' (must be < amount). */
  min?: number | undefined;
  kind: GoalKind;
}

/** A goal row's targets: any nutrient, in canonical order. */
export type GoalTargets = Partial<Record<NutrientKey, GoalTarget>>;

/**
 * Nutrients that are a ceiling unless the user says otherwise. Everything
 * else (protein, fiber, vitamins, minerals) is a floor to reach.
 */
export const LIMIT_BY_DEFAULT: readonly NutrientKey[] = [
  'kcal',
  'fatG',
  'carbsG',
  'sodiumMg',
  'addedSugarsG',
  'satFatG',
  'transFatG',
  'cholesterolMg',
  'sugarsG',
  'netCarbsG',
];

export const defaultGoalKind = (key: NutrientKey): GoalKind =>
  LIMIT_BY_DEFAULT.includes(key) ? 'limit' : 'target';

/**
 * Nick's starting goal (SPEC -> Goals), inserted effective on the day an
 * account is created when it has none.
 */
export const SEED_GOAL_TARGETS = {
  kcal: { amount: 2415, kind: 'limit' },
  fatG: { amount: 55, kind: 'limit' },
  carbsG: { amount: 300, kind: 'limit' },
  proteinG: { amount: 180, kind: 'target' },
} as const satisfies GoalTargets;

/**
 * The same targets with keys in canonical order (calories, fat, carbs,
 * protein, then the rest), dropping anything that is not a known nutrient.
 * jsonb does not keep key order, so every read goes through here.
 */
export function orderTargets(
  targets: Partial<Record<string, GoalTarget>>,
): GoalTargets {
  const out: GoalTargets = {};
  for (const n of NUTRIENTS) {
    const t = targets[n.key];
    if (t) {
      out[n.key] =
        t.kind === 'range' && t.min !== undefined
          ? { min: t.min, amount: t.amount, kind: 'range' }
          : { amount: t.amount, kind: t.kind };
    }
  }
  return out;
}

/** Fill in a missing kind with the nutrient's default, in canonical order. */
export function withDefaultKinds(
  targets: Partial<
    Record<
      NutrientKey,
      { amount: number; min?: number | undefined; kind?: GoalKind | undefined }
    >
  >,
): GoalTargets {
  const out: GoalTargets = {};
  for (const n of NUTRIENTS) {
    const t = targets[n.key];
    if (!t) continue;
    const kind = t.kind ?? (t.min !== undefined ? 'range' : defaultGoalKind(n.key));
    out[n.key] =
      kind === 'range' && t.min !== undefined
        ? { min: t.min, amount: t.amount, kind: 'range' }
        : { amount: t.amount, kind };
  }
  return out;
}

const roundFor = (key: NutrientKey, v: number): number =>
  key === 'kcal' ? round(v, 0) : round(v);

/**
 * How much is left of each goal: amount - eaten, for both kinds (negative is
 * over a limit, or past a target). An unknown total counts as nothing eaten:
 * the day's total is a lower bound anyway.
 */
export function goalRemaining(
  targets: GoalTargets,
  eaten: Partial<Record<NutrientKey, number | null>>,
): Partial<Record<NutrientKey, number>> {
  const out: Partial<Record<NutrientKey, number>> = {};
  for (const n of NUTRIENTS) {
    const t = targets[n.key];
    if (t) out[n.key] = roundFor(n.key, t.amount - (eaten[n.key] ?? 0));
  }
  return out;
}

/**
 * Whether one goal was met: a target when eaten >= amount, a limit when
 * eaten <= amount, a range when min <= eaten <= amount. Null when unknown.
 */
export function goalHit(
  t: GoalTarget,
  eaten: number | null | undefined,
): boolean | null {
  if (eaten === null || eaten === undefined) return null;
  if (t.kind === 'target') return eaten >= t.amount;
  if (t.kind === 'range') return eaten >= (t.min ?? 0) && eaten <= t.amount;
  return eaten <= t.amount;
}

/** goalHit for every goal, in canonical order. */
export function goalHits(
  targets: GoalTargets,
  eaten: Partial<Record<NutrientKey, number | null>>,
): Partial<Record<NutrientKey, boolean | null>> {
  const out: Partial<Record<NutrientKey, boolean | null>> = {};
  for (const n of NUTRIENTS) {
    const t = targets[n.key];
    if (t) out[n.key] = goalHit(t, eaten[n.key]);
  }
  return out;
}

/**
 * Visual status tone for Today's goal tiles (Phase 11 — all five tiles turn
 * green when satisfied):
 *  - 'ok'    (green): range inside [min, amount] inclusive; target >= amount; limit <= amount
 *  - 'under' (amber): range < min; target < amount
 *  - 'over'  (red):   range > amount; limit > amount
 *
 * Maintenance calories never override this status.
 */
export type GoalTone = 'ok' | 'under' | 'over';

export interface GoalStatusResult {
  label: string;
  tone: GoalTone;
}

export function evaluateGoalStatus(
  value: number,
  goal: GoalTarget | null,
  unit: string,
  verbose = false,
): GoalStatusResult | null {
  if (!goal) return null;
  const u = unit === 'kcal' ? (verbose ? ' kcal' : '') : ` ${unit}`;
  if (goal.kind === 'range' && goal.min !== undefined) {
    if (value > goal.amount) {
      const over = Math.round(value - goal.amount).toLocaleString('en-US');
      return { label: `+${over}${u} over`, tone: 'over' };
    }
    if (value < goal.min) {
      const need = Math.round(goal.min - value).toLocaleString('en-US');
      return { label: `${need}${u} to min`, tone: 'under' };
    }
    const left = Math.round(goal.amount - value).toLocaleString('en-US');
    return {
      label: verbose ? `In range · ${left}${u} left` : 'In range',
      tone: 'ok',
    };
  }
  if (goal.kind === 'target') {
    const left = Math.round(goal.amount - value);
    if (value >= goal.amount || left <= 0) return { label: 'Met ✓', tone: 'ok' };
    return { label: `${left.toLocaleString('en-US')}${u} to go`, tone: 'under' };
  }
  // Limit: satisfied (green) when at or under the limit; red when over.
  if (value > goal.amount) {
    const over = Math.round(value - goal.amount).toLocaleString('en-US');
    return { label: `+${over}${u} over`, tone: 'over' };
  }
  const left = Math.round(goal.amount - value);
  return { label: `${left.toLocaleString('en-US')}${u} left`, tone: 'ok' };
}
