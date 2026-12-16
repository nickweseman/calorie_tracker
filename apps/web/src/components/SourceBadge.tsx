import type { FoodSource } from '@eats/shared';

/**
 * Compact source-honesty marker (Phase 12 workstream 5a) shown on foods and
 * logged entries so crowdsourced OFF or quick-add estimates never look the
 * same as USDA, FatSecret, or your own custom foods.
 */
export function SourceBadge({
  source,
  estimated = false,
  oneOff = false,
}: {
  source?: FoodSource | undefined;
  estimated?: boolean | undefined;
  oneOff?: boolean | undefined;
}) {
  if (estimated || oneOff) {
    return (
      <span className="inline-flex shrink-0 items-center rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] leading-none font-medium text-amber-700 dark:text-amber-300">
        {oneOff ? 'Quick add' : 'Estimate'}
      </span>
    );
  }
  if (!source) return null;

  const meta: Record<FoodSource, { label: string; cls: string }> = {
    custom: {
      label: 'My Food',
      cls: 'bg-accent-soft text-accent',
    },
    fatsecret: {
      label: 'FatSecret',
      cls: 'bg-violet-500/15 text-violet-700 dark:text-violet-300',
    },
    usda: {
      label: 'USDA',
      cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
    },
    off: {
      label: 'OFF',
      cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
    },
  };

  const { label, cls } = meta[source];
  return (
    <span className={`inline-flex shrink-0 items-center rounded-full px-1.5 py-0.5 text-[10px] leading-none font-medium ${cls}`}>
      {label}
    </span>
  );
}
