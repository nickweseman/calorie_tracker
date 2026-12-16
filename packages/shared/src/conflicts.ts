/**
 * Cross-source macro conflict detection (Phase 12 workstream 5b).
 *
 * When the same barcode exists in two sources and calories or macros differ by
 * more than a threshold (default 15%, with noise floors so tiny 0.5 g vs 1 g
 * differences don't trigger false alarms), surfaces both values so Nick can
 * pick instead of silently trusting chain order.
 */

export type ConflictField = 'kcal' | 'fatG' | 'carbsG' | 'proteinG';

export interface MacroSnapshot100g {
  kcal100g: number;
  fat100g: number;
  carbs100g: number;
  protein100g: number;
}

export interface SourceConflictResult {
  hasConflict: boolean;
  /** Maximum relative difference across flagged fields (e.g. 0.28 = 28%). */
  maxDiffPct: number;
  fields: ConflictField[];
}

const CHECKS: {
  field: ConflictField;
  prop: keyof MacroSnapshot100g;
  minAbsDiff: number;
}[] = [
  { field: 'kcal', prop: 'kcal100g', minAbsDiff: 20 },
  { field: 'fatG', prop: 'fat100g', minAbsDiff: 3 },
  { field: 'carbsG', prop: 'carbs100g', minAbsDiff: 3 },
  { field: 'proteinG', prop: 'protein100g', minAbsDiff: 3 },
];

export function detectSourceConflict(
  a: MacroSnapshot100g,
  b: MacroSnapshot100g,
  threshold = 0.15,
): SourceConflictResult {
  const fields: ConflictField[] = [];
  let maxDiffPct = 0;

  for (const { field, prop, minAbsDiff } of CHECKS) {
    const va = a[prop];
    const vb = b[prop];
    const absDiff = Math.abs(va - vb);
    if (absDiff < minAbsDiff) continue;
    const base = Math.max(Math.abs(va), Math.abs(vb), 1);
    const rel = absDiff / base;
    if (rel > threshold) {
      fields.push(field);
      if (rel > maxDiffPct) maxDiffPct = rel;
    }
  }

  return {
    hasConflict: fields.length > 0,
    maxDiffPct: Math.round(maxDiffPct * 100) / 100,
    fields,
  };
}
