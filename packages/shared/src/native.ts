/**
 * Contract and pure rules shared with the native companion app (iPhone and
 * Watch). The Swift side has its own copy of the rules here; the fixtures in
 * apps/api/test/fixtures/native keep the two in step.
 */
import { z } from 'zod';
import type { GoalTargets } from './goals.ts';
import { addDays } from './days.ts';
import { round } from './nutrients.ts';
import { caliperMethodSchema, dateKey, entryStatusSchema, healthMetricTypeSchema } from './schemas.ts';

/* ------------------------------------------------------------- glance --- */

export const GUIDE_MIN_KCAL = 2400;
export const GUIDE_MAX_KCAL = 2800;

export interface GlanceNutrients {
  kcal: number;
  proteinG: number;
  fatG: number;
  netCarbsG: number;
}

export interface GlanceDay {
  date: string;
  /** Already eaten. */
  eaten: GlanceNutrients;
  /** Still planned, on top of eaten. */
  planned: GlanceNutrients;
}

export interface GlanceTargets {
  kcalMin: number;
  kcalMax: number;
  proteinG: number;
  fatMaxG: number | null;
  netCarbsMaxG: number | null;
}

export interface Glance {
  date: string;
  guideKcal: number;
  /** The week's calories are already spent; the guide shows its floor. */
  weekSpent: boolean;
  /** guide - eaten - planned. Negative is over. */
  kcalLeft: number;
  /** guide - eaten, for the "before planned" line. */
  kcalLeftBeforePlanned: number;
  hasPlanned: boolean;
  proteinLeft: number;
  proteinLeftBeforePlanned: number;
  fatLeft: number | null;
  netCarbsLeft: number | null;
  weekTargetKcal: number;
  weekSpentKcal: number;
}

const NOTHING: GlanceNutrients = { kcal: 0, proteinG: 0, fatG: 0, netCarbsG: 0 };

/** Targets as the glance surfaces need them, whatever kind of goal is set. */
export function glanceTargets(targets: GoalTargets | null | undefined): GlanceTargets {
  const kcal = targets?.kcal;
  return {
    kcalMin: kcal ? (kcal.kind === 'range' ? (kcal.min ?? kcal.amount) : kcal.amount) : GUIDE_MIN_KCAL,
    kcalMax: kcal ? kcal.amount : GUIDE_MAX_KCAL,
    proteinG: targets?.proteinG?.amount ?? 180,
    fatMaxG: targets?.fatG?.amount ?? null,
    netCarbsMaxG: targets?.netCarbsG?.amount ?? null,
  };
}

/** Sunday of the week a date falls in. */
export function glanceWeekStart(date: string): string {
  return addDays(date, -new Date(`${date}T12:00:00Z`).getUTCDay());
}

/**
 * The remaining numbers every glance surface shows.
 *
 * Daily guide = what is left of the week, shared over the days left in it
 * including today, kept inside the goal range. Days before today count what
 * was planned as well as eaten, as the Week screen does. A week that is
 * already spent shows the floor, never a punishing number below it.
 */
export function glanceOn(date: string, days: readonly GlanceDay[], targets: GlanceTargets): Glance {
  const start = glanceWeekStart(date);
  const byDate = new Map(days.map((d) => [d.date, d]));
  const weekTarget = targets.kcalMax * 7;
  let before = 0;
  let daysLeft = 0;
  for (let i = 0; i < 7; i++) {
    const d = addDays(start, i);
    if (d >= date) {
      daysLeft++;
      continue;
    }
    const day = byDate.get(d);
    if (day) before += day.eaten.kcal + day.planned.kcal;
  }
  const weekLeft = weekTarget - before;
  const guide = Math.round(
    Math.min(targets.kcalMax, Math.max(targets.kcalMin, weekLeft / daysLeft)),
  );
  const today = byDate.get(date);
  const eaten = today?.eaten ?? NOTHING;
  const planned = today?.planned ?? NOTHING;
  const floor0 = (n: number) => Math.max(0, Math.round(n));
  return {
    date,
    guideKcal: guide,
    weekSpent: weekLeft <= 0,
    kcalLeft: Math.round(guide - eaten.kcal - planned.kcal),
    kcalLeftBeforePlanned: Math.round(guide - eaten.kcal),
    hasPlanned: planned.kcal > 0 || planned.proteinG > 0,
    proteinLeft: floor0(targets.proteinG - eaten.proteinG - planned.proteinG),
    proteinLeftBeforePlanned: floor0(targets.proteinG - eaten.proteinG),
    fatLeft:
      targets.fatMaxG === null ? null : Math.round(targets.fatMaxG - eaten.fatG - planned.fatG),
    netCarbsLeft:
      targets.netCarbsMaxG === null
        ? null
        : Math.round(targets.netCarbsMaxG - eaten.netCarbsG - planned.netCarbsG),
    weekTargetKcal: Math.round(weekTarget),
    weekSpentKcal: Math.round(before + eaten.kcal + planned.kcal),
  };
}

/* ------------------------------------------------------- plausibility --- */

export interface BandReading {
  measuredOn: string;
  weightLb: number;
}

export interface PlausibleBand {
  medianLb: number;
  minLb: number;
  maxLb: number;
}

const median = (values: readonly number[]): number => {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};

const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

/** Least-squares slope in lb per day; 0 without at least a week to fit. */
function slopePerDay(readings: readonly BandReading[]): number {
  if (readings.length < 4) return 0;
  const xs = readings.map((r) => dayNumber(r.measuredOn));
  if (Math.max(...xs) - Math.min(...xs) < 7) return 0;
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
  const my = readings.reduce((a, r) => a + r.weightLb, 0) / readings.length;
  let num = 0;
  let den = 0;
  readings.forEach((r, i) => {
    num += (xs[i]! - mx) * (r.weightLb - my);
    den += (xs[i]! - mx) ** 2;
  });
  return den === 0 ? 0 : num / den;
}

/** However steep the trend, the band never widens by more than this. */
const MAX_TREND_WIDENING_LB = 5;

/**
 * Where the next reading should land: the median of the last 14 days of
 * daily weights, plus or minus `bandLb`, wider while the weight is moving. It
 * is plausibility, not identity: someone of the same weight passes.
 *
 * A claimed reading counts at once, on its own: without that, one real shift
 * would keep being held back until the median caught up with it.
 */
export function plausibleBand(
  daily: readonly BandReading[],
  claimedLb: readonly number[],
  bandLb: number,
  today: string,
): PlausibleBand | null {
  const recent = daily.filter((r) => r.measuredOn > addDays(today, -14) && r.measuredOn <= today);
  const pool = recent.length > 0 ? recent : daily.slice(-7);
  if (pool.length === 0) return null;
  const mid = median(pool.map((r) => r.weightLb));
  const last = pool.reduce((a, r) => (r.measuredOn > a ? r.measuredOn : a), pool[0]!.measuredOn);
  const lag = 7 + Math.max(0, dayNumber(today) - dayNumber(last));
  const month = daily.filter((r) => r.measuredOn > addDays(today, -30));
  const half = bandLb + Math.min(MAX_TREND_WIDENING_LB, Math.abs(slopePerDay(month)) * lag);
  return {
    medianLb: round(mid, 1),
    minLb: round(Math.min(mid, ...claimedLb) - half, 1),
    maxLb: round(Math.max(mid, ...claimedLb) + half, 1),
  };
}

/** A reading this far under the 7-day median is asked about before it counts. */
export const LOW_GUARD_LB = 3;

export type ReadingVerdict = 'accept' | 'out_of_band' | 'low_guard';

export function judgeReading(
  weightLb: number,
  band: PlausibleBand | null,
  daily: readonly BandReading[],
  today: string,
): ReadingVerdict {
  if (!band) return 'accept';
  if (weightLb < band.minLb || weightLb > band.maxLb) return 'out_of_band';
  const week = daily.filter((r) => r.measuredOn > addDays(today, -7) && r.measuredOn <= today);
  // The lowest reading of a day is the one that counts, so a single bad low
  // one would stand for the day. Too few readings to know better: accept.
  if (week.length >= 3 && weightLb < median(week.map((r) => r.weightLb)) - LOW_GUARD_LB) {
    return 'low_guard';
  }
  return 'accept';
}

export interface QuarantineCluster {
  count: number;
  weightLb: number;
  /** The band that would have let these in. */
  suggestedBandLb: number;
}

/** Three held readings within a pound of each other are not a passer-by. */
export function quarantineCluster(
  heldLb: readonly number[],
  band: PlausibleBand | null,
): QuarantineCluster | null {
  const s = [...heldLb].sort((a, b) => a - b);
  let best: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const group = s.slice(i).filter((w) => w - s[i]! <= 1);
    if (group.length > best.length) best = group;
  }
  if (best.length < 3) return null;
  const at = round(median(best), 1);
  return {
    count: best.length,
    weightLb: at,
    suggestedBandLb: band ? Math.min(25, Math.ceil(Math.abs(at - band.medianLb)) + 2) : 7,
  };
}

/* ------------------------------------------------------------- events --- */

const eventBase = {
  id: z.uuid(),
  /** When it happened on the phone or watch. */
  capturedAt: z.iso.datetime({ offset: true }),
};
const grams = z.number().min(0.1).max(5000);
const captureSource = z.enum(['phone', 'watch', 'widget', 'intent', 'manual']);

export const nativeEvent = z.discriminatedUnion('kind', [
  z.object({
    ...eventBase,
    kind: z.literal('food.log'),
    foodId: z.uuid(),
    grams,
    gramsEstimated: z.boolean().optional(),
    date: dateKey,
    slotId: z.uuid().optional(),
    status: entryStatusSchema.optional(),
    eatenAt: z.iso.datetime({ offset: true }).optional(),
  }),
  z.object({
    ...eventBase,
    kind: z.literal('saved_meal.log'),
    savedMealId: z.uuid(),
    date: dateKey,
    slotId: z.uuid().optional(),
  }),
  /** Repeat last meal and repeat yesterday: the source is fixed at the tap. */
  z.object({
    ...eventBase,
    kind: z.literal('meal.repeat'),
    fromDate: dateKey,
    fromSlotId: z.uuid(),
    date: dateKey,
    slotId: z.uuid(),
  }),
  /** Planned -> eaten, for a whole slot. */
  z.object({
    ...eventBase,
    kind: z.literal('slot.confirm'),
    slotId: z.uuid(),
    date: dateKey,
  }),
  z.object({
    ...eventBase,
    kind: z.literal('voice.text'),
    transcript: z.string().trim().min(1).max(1000),
    date: dateKey,
    slotId: z.uuid().optional(),
  }),
  z.object({
    ...eventBase,
    kind: z.literal('weight.manual'),
    weightLb: z.number().min(44).max(880),
    measuredAt: z.iso.datetime({ offset: true }),
    source: captureSource.default('manual'),
  }),
  z.object({
    ...eventBase,
    kind: z.literal('scale.reading'),
    weightGrams: z.number().int().min(20_000).max(400_000),
    impedanceOhm: z.number().min(50).max(2500).nullable().optional(),
    measuredAt: z.iso.datetime({ offset: true }),
    scaleModel: z.string().max(80).optional(),
  }),
  z.object({
    ...eventBase,
    kind: z.literal('biometric.log'),
    date: dateKey,
    waistCm: z.number().min(30).max(250).optional(),
    caliperMethod: caliperMethodSchema.optional(),
    caliperSuprailiacMm: z.number().min(1).max(100).optional(),
    caliperChestMm: z.number().min(1).max(100).optional(),
    caliperAbdomenMm: z.number().min(1).max(100).optional(),
    caliperThighMm: z.number().min(1).max(100).optional(),
  }),
  z.object({ ...eventBase, kind: z.literal('quarantine.claim'), readingId: z.uuid() }),
  z.object({ ...eventBase, kind: z.literal('quarantine.discard'), readingId: z.uuid() }),
  /** Takes back one earlier native event, never anything else. */
  z.object({ ...eventBase, kind: z.literal('undo'), eventId: z.uuid() }),
]);
export type NativeEvent = z.infer<typeof nativeEvent>;

/** Events are parsed one by one, so a bad one cannot hold up the rest. */
export const nativeEventsBody = z.object({
  events: z.array(z.unknown()).min(1).max(100),
  /** Answer with a fresh snapshot for this day as well. */
  snapshotDate: dateKey.optional(),
});

export type NativeEventStatus = 'applied' | 'conflict' | 'rejected' | 'cancelled' | 'retry';

export interface NativeEventResult {
  id: string;
  status: NativeEventStatus;
  /** Answered before; this is that same answer. */
  duplicate: boolean;
  message?: string;
  entryIds?: string[];
  weightId?: string | null;
  quarantineId?: string | null;
  summary?: string;
  pendingApprovals?: number;
}

/* ------------------------------------------------------------- pairing --- */

export const nativePairBody = z.object({
  code: z.string().trim().min(6).max(40),
  deviceName: z.string().trim().min(1).max(80),
  appVersion: z.string().max(60).optional(),
});

/* -------------------------------------------------------------- health --- */

export const NATIVE_OPTIONAL_WRITES = ['waist', 'sugar', 'sodium'] as const;
export const WRITER_STATES = ['unknown', 'writers_found', 'none_found', 'cannot_see'] as const;
export type WriterState = (typeof WRITER_STATES)[number];

const entityRef = {
  entityKind: z.enum(['entry', 'weight', 'default', 'waist']),
  entityId: z.uuid(),
};

export const nativeHealthAckBody = z.object({
  results: z
    .array(
      z.object({
        ...entityRef,
        revision: z.number().int().min(1),
        op: z.enum(['write', 'delete']),
        ok: z.boolean(),
        types: z.array(z.string().max(60)).max(12).default([]),
        partial: z.array(z.string().max(60)).max(12).default([]),
        measuredOn: dateKey.optional(),
        error: z.string().max(300).optional(),
      }),
    )
    .min(1)
    .max(500),
});

/** Samples that vanished from Health without this app deleting them. */
export const nativeHealthDeletedBody = z.object({
  own: z.array(z.object(entityRef)).max(2000).default([]),
  weights: z.array(z.string().min(1).max(200)).max(2000).default([]),
});

export const nativeHealthUploadBody = z.object({
  weights: z
    .array(
      z.object({
        externalId: z.string().min(1).max(200),
        weightKg: z.number().min(20).max(400),
        measuredAt: z.iso.datetime({ offset: true }),
        sourceName: z.string().max(200),
        bundleId: z.string().max(200).default(''),
      }),
    )
    .max(2000)
    .default([]),
  metrics: z
    .array(
      z.object({
        type: healthMetricTypeSchema,
        date: dateKey,
        value: z.number().min(0).max(1_000_000),
        measuredAt: z.iso.datetime({ offset: true }),
        externalId: z.string().max(200).optional(),
        sourceName: z.string().max(200).optional(),
        metadata: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .max(2000)
    .default([]),
});

export const nativeWriterBody = z.object({
  state: z.enum(['writers_found', 'none_found', 'cannot_see']),
  writers: z
    .array(
      z.object({
        name: z.string().max(200),
        bundleId: z.string().max(200),
        types: z.array(z.string().max(60)).max(20),
      }),
    )
    .max(100)
    .default([]),
});

export const nativeSettingsBody = z.object({
  /** Turn HealthKit writes on (accepting the diagnostic as shown) or off. */
  healthWrites: z.boolean().optional(),
  /** The diagnostic state Nick was looking at when accepting. */
  acceptedState: z.enum(WRITER_STATES).optional(),
  optionalWrites: z.array(z.enum(NATIVE_OPTIONAL_WRITES)).optional(),
  uploadVeto: z.array(healthMetricTypeSchema).optional(),
  bandLb: z.number().min(3).max(25).optional(),
  checklist: z.record(z.string().max(60), z.string().max(60)).optional(),
});
