/** Eaten this close together, two foods were eaten together. */
export const SITTING_MINUTES = 15;

/**
 * Entries, in the order they were eaten, split into sittings: each is within
 * the limit of the one before it. Measured from the last entry and not the
 * first, so logging slowly through one snack does not break it in two.
 */
export function sittings<T extends { eatenAt: string }>(entries: readonly T[]): T[][] {
  const out: T[][] = [];
  let last = Number.NEGATIVE_INFINITY;
  for (const e of entries) {
    const at = Date.parse(e.eatenAt);
    if (at - last <= SITTING_MINUTES * 60_000) out.at(-1)!.push(e);
    else out.push([e]);
    last = at;
  }
  return out;
}
