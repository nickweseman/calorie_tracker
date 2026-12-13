/**
 * Pure nutrition math, shared by the API and the web client so a number shown
 * next to an input matches the number the server stores.
 */

import { round, type Macros } from './nutrients.ts';
import { addDays, toDateKey } from './days.ts';

export const MEALS = ['breakfast', 'lunch', 'dinner', 'snack'] as const;
export type Meal = (typeof MEALS)[number];

export const ENTRY_STATUSES = ['planned', 'eaten'] as const;
export type EntryStatus = (typeof ENTRY_STATUSES)[number];

export const DEFAULT_OVERRIDE_MODES = ['skip', 'override'] as const;
export type DefaultOverrideMode = (typeof DEFAULT_OVERRIDE_MODES)[number];

export const SEED_MEAL_SLOTS = [
  { slug: 'breakfast', name: 'Breakfast', sortOrder: 0, defaultTime: '08:00' },
  { slug: 'lunch', name: 'Lunch', sortOrder: 1, defaultTime: '12:00' },
  { slug: 'dinner', name: 'Dinner', sortOrder: 2, defaultTime: '18:00' },
  { slug: 'snack', name: 'Snacks', sortOrder: 3, defaultTime: null },
] as const;

export const SEXES = ['male', 'female'] as const;
export type Sex = (typeof SEXES)[number];

/** Mifflin-St Jeor multipliers, from sedentary to athlete. */
export const ACTIVITY_LEVELS = {
  sedentary: 1.2,
  light: 1.375,
  moderate: 1.55,
  active: 1.725,
  very_active: 1.9,
} as const;
export type ActivityLevel = keyof typeof ACTIVITY_LEVELS;

export const ACTIVITY_LEVEL_KEYS = [
  'sedentary',
  'light',
  'moderate',
  'active',
  'very_active',
] as const satisfies readonly ActivityLevel[];

/** Energy per gram, used for both the goal split and the macro sanity check. */
export const KCAL_PER_G = { fat: 9, carbs: 4, protein: 4 } as const;

/** 1 kcal = 4.184 kJ. EU labels lead with kJ, so we convert often. */
export const KJ_PER_KCAL = 4.184;

/**
 * Whether a food carries any nutrition at all.
 *
 * Open Food Facts is crowd-sourced, and a product nobody has filled in often
 * arrives as four zeros rather than four blanks: a record that looks complete
 * and tells you nothing. Logging one adds nothing to the day, so there is no
 * point offering it. Genuinely zero foods -- water, most sugar-free drinks --
 * fall on the same side of this line, which costs nothing for the same
 * reason: logging them would also add nothing.
 */
export function hasNutrition(f: {
  kcal100g: number;
  fat100g: number;
  carbs100g: number;
  protein100g: number;
}): boolean {
  return f.kcal100g > 0 || f.fat100g > 0 || f.carbs100g > 0 || f.protein100g > 0;
}

export const kjToKcal = (kj: number): number => kj / KJ_PER_KCAL;
export const kcalToKj = (kcal: number): number => kcal * KJ_PER_KCAL;

/** International avoirdupois pound, exact: 1 lb = 0.45359237 kg. */
export const KG_PER_LB = 0.45359237;
/** Body weight is stored in kg (what the scale reports) and shown in lb. */
export const kgToLb = (kg: number): number => kg / KG_PER_LB;
export const lbToKg = (lb: number): number => lb * KG_PER_LB;

/** Exact international inch: 1 in = 2.54 cm. */
export const CM_PER_INCH = 2.54;
/** Height is stored in cm (for Mifflin-St Jeor) and shown in feet & inches. */
export function cmToFtIn(cm: number): { feet: number; inches: number } {
  const totalInches = round(cm / CM_PER_INCH, 1);
  const feet = Math.floor(totalInches / 12);
  const inches = round(totalInches - feet * 12, 1);
  if (inches >= 12) return { feet: feet + 1, inches: 0 };
  return { feet, inches };
}
export const ftInToCm = (feet: number, inches: number): number =>
  round((feet * 12 + inches) * CM_PER_INCH, 2);

/** Calories implied by the macros, per the Atwater factors. */
export function kcalFromMacros(
  m: Pick<Macros, 'fatG' | 'carbsG' | 'proteinG'>,
): number {
  return (
    m.fatG * KCAL_PER_G.fat +
    m.carbsG * KCAL_PER_G.carbs +
    m.proteinG * KCAL_PER_G.protein
  );
}

/**
 * Do the macros roughly account for the stated calories? Labels legitimately
 * disagree by a few percent (fibre, polyols, rounding), so the tolerance is
 * wide -- this is here to catch a misread digit or a mismatched column, not to
 * audit the manufacturer.
 */
export function atwaterAgrees(m: Macros, tolerance = 0.2): boolean {
  if (m.kcal <= 0) return false;
  const implied = kcalFromMacros(m);
  return Math.abs(implied - m.kcal) / m.kcal <= tolerance;
}

/** Mifflin-St Jeor resting energy expenditure, in kcal/day. */
export function bmr(input: {
  sex: Sex;
  weightKg: number;
  heightCm: number;
  ageYears: number;
}): number {
  const base = 10 * input.weightKg + 6.25 * input.heightCm - 5 * input.ageYears;
  return round(base + (input.sex === 'male' ? 5 : -161), 0);
}

export function tdee(input: {
  sex: Sex;
  weightKg: number;
  heightCm: number;
  ageYears: number;
  activityLevel: ActivityLevel;
}): number {
  return round(bmr(input) * ACTIVITY_LEVELS[input.activityLevel], 0);
}

export function ageFrom(birthDate: string, on: Date = new Date()): number {
  const b = new Date(birthDate);
  let age = on.getUTCFullYear() - b.getUTCFullYear();
  const monthDiff = on.getUTCMonth() - b.getUTCMonth();
  if (monthDiff < 0 || (monthDiff === 0 && on.getUTCDate() < b.getUTCDate())) age -= 1;
  return age;
}

/**
 * Energy in a kilogram of body fat. The textbook 7700 kcal figure: real weight
 * change is messier than the arithmetic suggests, which is why the rate below
 * is capped at what is generally considered sustainable.
 */
export const KCAL_PER_KG_FAT = 7700;

export const WEIGHT_GOALS = ['lose', 'maintain', 'gain'] as const;
export type WeightGoal = (typeof WEIGHT_GOALS)[number];

/** Beyond this, weight change comes increasingly from muscle rather than fat. */
export const MAX_KG_PER_WEEK = 1;

export interface CalorieTargetInput {
  /** Maintenance, from Mifflin-St Jeor times an activity factor. */
  tdee: number;
  goal: WeightGoal;
  /** Rate of change; ignored when maintaining. */
  kgPerWeek?: number;
  /** Resting expenditure, used as a floor. */
  bmr?: number;
}

/**
 * Daily calories for a goal.
 *
 * Floored at resting expenditure: eating below what you burn at rest is not a
 * faster route to the same place, and an app that quietly suggests it is
 * giving bad advice. A requested rate that would breach the floor produces the
 * floor instead, and `limited` says so rather than pretending the number was
 * what you asked for.
 */
export function targetCalories(input: CalorieTargetInput): {
  calories: number;
  dailyDelta: number;
  limited: boolean;
} {
  const rate = Math.min(Math.abs(input.kgPerWeek ?? 0), MAX_KG_PER_WEEK);
  const perDay = Math.round((rate * KCAL_PER_KG_FAT) / 7);

  const delta =
    input.goal === 'maintain' ? 0 : input.goal === 'lose' ? -perDay : perDay;

  const raw = input.tdee + delta;
  const floor = input.bmr ?? 0;
  const limited = input.goal === 'lose' && raw < floor;

  return {
    calories: Math.round(limited ? floor : raw),
    dailyDelta: delta,
    limited,
  };
}

/**
 * Split a calorie target into grams. Protein is anchored to bodyweight rather
 * than to a percentage, because that is how the target is actually reasoned
 * about; fat takes a share of the remainder and carbs absorb the rest.
 */
export function suggestMacroSplit(opts: {
  calories: number;
  weightKg: number;
  proteinGPerKg?: number;
  fatPercent?: number;
  /** In a deficit, protein is raised: it is what protects muscle while the
   *  calories it is competing with are scarce. */
  goal?: WeightGoal;
}): Pick<Macros, 'fatG' | 'carbsG' | 'proteinG'> {
  const perKg = opts.proteinGPerKg ?? (opts.goal === 'lose' ? 2.2 : 1.8);
  const proteinG = round(opts.weightKg * perKg, 0);
  const fatG = round((opts.calories * (opts.fatPercent ?? 0.28)) / KCAL_PER_G.fat, 0);
  const remaining =
    opts.calories - proteinG * KCAL_PER_G.protein - fatG * KCAL_PER_G.fat;
  return {
    fatG,
    carbsG: round(Math.max(0, remaining) / KCAL_PER_G.carbs, 0),
    proteinG,
  };
}

// Days are America/Chicago calendar dates; see days.ts.
export { addDays, toDateKey };

/**
 * The meal the clock says it is: breakfast until 10:00, lunch 12:00-13:30,
 * dinner 17:30-18:30, and anything between or after is a snack.
 */
export function guessMeal(now = new Date()): Meal {
  const minute = now.getHours() * 60 + now.getMinutes();
  if (minute < 10 * 60) return 'breakfast';
  if (minute >= 12 * 60 && minute < 13 * 60 + 30) return 'lunch';
  if (minute >= 17 * 60 + 30 && minute < 18 * 60 + 30) return 'dinner';
  return 'snack';
}

/** Parse "HH:MM" into minutes since midnight, or null if invalid/absent. */
export function timeToMinutes(hhmm: string | null | undefined): number | null {
  if (!hhmm) return null;
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

/**
 * Pick the most likely active meal slot for the current time of day.
 * Prefers the slot whose defaultTime is closest to `now` (falling back to the
 * first slot if none have a defaultTime set).
 */
export function guessSlot<
  T extends { id: string; defaultTime: string | null; slug?: string | null },
>(slots: readonly T[], now = new Date()): T | undefined {
  if (slots.length === 0) return undefined;
  if (slots.length === 1) return slots[0];
  const nowMin = now.getHours() * 60 + now.getMinutes();
  let best: T | undefined;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const s of slots) {
    const m = timeToMinutes(s.defaultTime);
    if (m === null) continue;
    const dist = Math.abs(nowMin - m);
    if (dist < bestDist) {
      bestDist = dist;
      best = s;
    }
  }
  return best ?? slots[0];
}

/* ------------------------------------------------------- weight projection --- */

export interface WeightPoint {
  measuredOn: string;
  weightKg: number;
}

export type ProjectionStatus =
  /** Close enough to the target that a date would be noise. */
  | 'reached'
  /** Moving the right way with a usable rate. */
  | 'on-track'
  /** Moving, but away from the target. */
  | 'wrong-way'
  /** Measuring, but the trend is too flat to divide by. */
  | 'flat'
  /** Not enough readings, or too short a span, to fit a line to. */
  | 'insufficient';

export interface WeightProjection {
  status: ProjectionStatus;
  /** Signed observed rate. Negative is losing. */
  kgPerWeek: number;
  /** The trend line's value today, not the last reading. */
  currentKg: number;
  daysToTarget: number | null;
  reachedOn: string | null;
}

/** Below this the line is noise and dividing by it invents a date. */
const FLAT_KG_PER_WEEK = 0.05;
/** Within this of the target, call it arrived. */
const ARRIVED_KG = 0.25;
/**
 * A line needs both enough readings and enough time to mean anything. A week
 * is early -- daily weight swings by more than a week's worth of real change,
 * so the first estimate will move a lot as readings accumulate -- but an early
 * rough date is more use than no date at all.
 */
const MIN_POINTS = 4;
const MIN_SPAN_DAYS = 7;

const dayNumber = (dateKey: string): number => {
  const [y, m, d] = dateKey.split('-').map(Number) as [number, number, number];
  return Math.round(Date.UTC(y, m - 1, d) / 86_400_000);
};

/**
 * When a target weight is likely to be reached, from the trend in the
 * readings rather than from whatever the plan says.
 *
 * A least-squares line over the window, extended forward. Daily weight is
 * mostly water, so the projection runs off the fitted line -- taking the last
 * reading would swing the date by weeks on a salty dinner.
 *
 * Every way this can be meaningless has its own status, because a date is a
 * confident thing to show and it should only appear when it means something.
 */
export function projectWeight(
  points: WeightPoint[],
  targetKg: number,
  today = toDateKey(),
): WeightProjection {
  const sorted = [...points].sort((a, b) => a.measuredOn.localeCompare(b.measuredOn));
  const none: WeightProjection = {
    status: 'insufficient',
    kgPerWeek: 0,
    currentKg: sorted.at(-1)?.weightKg ?? 0,
    daysToTarget: null,
    reachedOn: null,
  };
  if (sorted.length < MIN_POINTS) return none;

  const first = sorted[0] as WeightPoint;
  const last = sorted.at(-1) as WeightPoint;
  const span = dayNumber(last.measuredOn) - dayNumber(first.measuredOn);
  if (span < MIN_SPAN_DAYS) return none;

  // x in days from the first reading, so the numbers stay small.
  const base = dayNumber(first.measuredOn);
  const xs = sorted.map((p) => dayNumber(p.measuredOn) - base);
  const ys = sorted.map((p) => p.weightKg);
  const n = xs.length;
  const meanX = xs.reduce((a, b) => a + b, 0) / n;
  const meanY = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    const dx = (xs[i] as number) - meanX;
    num += dx * ((ys[i] as number) - meanY);
    den += dx * dx;
  }
  // den is only zero when every reading is on one day, which the span check
  // has already excluded.
  const slope = den === 0 ? 0 : num / den;
  const intercept = meanY - slope * meanX;

  // Read the line at today rather than at the last entry, so a gap in logging
  // does not freeze the estimate at an old value.
  const currentKg = intercept + slope * (dayNumber(today) - base);
  const kgPerWeek = slope * 7;
  const gap = targetKg - currentKg;

  if (Math.abs(gap) <= ARRIVED_KG) {
    return {
      status: 'reached',
      kgPerWeek,
      currentKg,
      daysToTarget: 0,
      reachedOn: today,
    };
  }
  if (Math.abs(kgPerWeek) < FLAT_KG_PER_WEEK) {
    return {
      status: 'flat',
      kgPerWeek,
      currentKg,
      daysToTarget: null,
      reachedOn: null,
    };
  }
  if (Math.sign(gap) !== Math.sign(slope)) {
    return {
      status: 'wrong-way',
      kgPerWeek,
      currentKg,
      daysToTarget: null,
      reachedOn: null,
    };
  }

  const days = Math.ceil(gap / slope);
  return {
    status: 'on-track',
    kgPerWeek,
    currentKg,
    daysToTarget: days,
    reachedOn: addDays(today, days),
  };
}

/** Inclusive day count between two date keys. */
export function daysBetween(from: string, to: string): number {
  const n = (k: string) => {
    const [y, m, d] = k.split('-').map(Number) as [number, number, number];
    return Math.round(Date.UTC(y, m - 1, d) / 86_400_000);
  };
  return n(to) - n(from) + 1;
}
