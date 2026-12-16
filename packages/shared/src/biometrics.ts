/**
 * App-only waist circumference and caliper skinfold math (Phase 12).
 *
 * Waist is entered and displayed in inches, stored in cm (matching height).
 * Caliper skinfolds store raw mm per site so body fat % can always be
 * recomputed. Caliper BF% and scale BIA BF% are separate series and must never
 * be averaged together.
 */

import { round } from './nutrients.ts';

export const CALIPER_METHODS = ['suprailiac_1', 'jp3_men'] as const;
export type CaliperMethod = (typeof CALIPER_METHODS)[number];

const CM_PER_INCH = 2.54;

/** Convert centimeters to inches (1 decimal). */
export const cmToIn = (cm: number): number => round(cm / CM_PER_INCH, 1);

/** Convert inches to centimeters (1 decimal). */
export const inToCm = (inches: number): number => round(inches * CM_PER_INCH, 1);

export interface CaliperSitesInput {
  method: CaliperMethod;
  /** Age in whole years (used in Jackson-Pollock density & suprailiac formulas). */
  ageYears: number;
  suprailiacMm?: number | null | undefined;
  chestMm?: number | null | undefined;
  abdomenMm?: number | null | undefined;
  thighMm?: number | null | undefined;
}

/**
 * Compute body fat percentage from raw caliper skinfold measurements (mm).
 *
 * - `jp3_men`: Jackson & Pollock (1978) 3-site equation for men
 *   (chest + abdomen + thigh) converted to BF% via the Siri (1961) equation:
 *     density = 1.10938 - 0.0008267*sum + 0.0000016*sum^2 - 0.0002574*age
 *     bf% = (495 / density) - 450
 * - `suprailiac_1`: Single-site male suprailiac curve (Accu-Measure / JP fit),
 *   using suprailiac mm and age.
 *
 * Returns null if required sites for the chosen method are missing or <= 0.
 */
export function computeCaliperBodyFat(input: CaliperSitesInput): number | null {
  const age = Math.max(18, Math.min(90, input.ageYears));

  if (input.method === 'jp3_men') {
    const chest = input.chestMm;
    const abdomen = input.abdomenMm;
    const thigh = input.thighMm;
    if (
      chest === null ||
      chest === undefined ||
      abdomen === null ||
      abdomen === undefined ||
      thigh === null ||
      thigh === undefined ||
      chest <= 0 ||
      abdomen <= 0 ||
      thigh <= 0
    ) {
      return null;
    }
    const sum = chest + abdomen + thigh;
    const density =
      1.10938 - 0.0008267 * sum + 0.0000016 * sum * sum - 0.0002574 * age;
    if (density <= 0.9 || density >= 1.15) return null;
    const bf = 495 / density - 450;
    return round(Math.max(2, Math.min(60, bf)), 1);
  }

  // 1-site suprailiac (men)
  const s = input.suprailiacMm;
  if (s === null || s === undefined || s <= 0) return null;
  const bf = 4.7 + 0.85 * s - 0.007 * s * s + 0.1 * Math.max(0, age - 25);
  return round(Math.max(2, Math.min(60, bf)), 1);
}
