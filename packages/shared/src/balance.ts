/**
 * Where a food's energy comes from, boiled down to one word: what a dot
 * beside it says at a glance. By share of calories, since a gram of fat is
 * nine and a gram of protein or carbohydrate four.
 *
 * - lean: protein carries a good part of it, and fat and carbohydrate don't
 *   swamp it. What a cut wants more of.
 * - heavy: mostly fat or mostly carbohydrate, with little protein.
 * - mixed: anything between, or too little energy to say.
 */
export type Balance = 'lean' | 'mixed' | 'heavy';

/** Protein's share of the calories at which a food counts as lean. */
const LEAN_PROTEIN = 0.3;
/** Below this protein share, a fat- or carb-led food counts as heavy. */
const HEAVY_PROTEIN = 0.15;
const HEAVY_FAT = 0.5;
const HEAVY_CARBS = 0.6;

export function balanceOf(m: {
  proteinG: number;
  carbsG: number;
  fatG: number;
}): Balance {
  const p = m.proteinG * 4;
  const c = m.carbsG * 4;
  const f = m.fatG * 9;
  const total = p + c + f;
  // Black coffee, water, a pinch of salt: nothing to judge.
  if (total < 20) return 'mixed';
  if (p / total >= LEAN_PROTEIN) return 'lean';
  if (p / total < HEAVY_PROTEIN && (f / total >= HEAVY_FAT || c / total >= HEAVY_CARBS))
    return 'heavy';
  return 'mixed';
}

/**
 * 10:1 protein-density rule for the Today entry dot: true when
 * `proteinG * 10 > kcal` (at least 10 g protein per 100 kcal).
 */
export function isHighProtein(m: { proteinG: number; kcal: number }): boolean {
  return m.proteinG * 10 > m.kcal;
}
