import {
  formatNutrient,
  goalRemaining,
  NUTRIENTS,
  round,
  type GoalTarget,
  type GoalTargets,
  type NutrientKey,
} from '@eats/shared';

/**
 * Which measure the day is currently being read in terms of. Chosen in the
 * summary and applied down the whole screen, so "where is my protein coming
 * from" is answered by the list you are already looking at.
 */
export type MacroFocus = 'kcal' | 'fatG' | 'netCarbsG' | 'proteinG';

export const MACRO_META: Record<
  MacroFocus,
  { label: string; color: string; unit: string }
> = {
  kcal: { label: 'Calories', color: 'var(--color-mark)', unit: 'kcal' },
  fatG: { label: 'Fat', color: 'var(--color-fat)', unit: 'g' },
  netCarbsG: { label: 'Net carbs', color: 'var(--color-carbs)', unit: 'g' },
  proteinG: { label: 'Protein', color: 'var(--color-protein)', unit: 'g' },
};

/**
 * Where a food's energy comes from, as one small strip.
 *
 * Split by calories rather than by grams: a gram of fat carries nine and a
 * gram of carbohydrate four, so grams would draw an oat as mostly carbohydrate
 * and an olive oil as mostly nothing.
 */
export function MacroSplit({
  fatG,
  carbsG,
  proteinG,
  className = '',
}: {
  fatG: number;
  carbsG: number;
  proteinG: number;
  className?: string;
}) {
  const parts = [
    { key: 'fatG' as const, label: 'fat', color: 'var(--color-fat)', kcal: fatG * 9 },
    {
      key: 'carbsG' as const,
      label: 'carbs',
      color: 'var(--color-carbs)',
      kcal: carbsG * 4,
    },
    {
      key: 'proteinG' as const,
      label: 'protein',
      color: 'var(--color-protein)',
      kcal: proteinG * 4,
    },
  ];
  const total = parts.reduce((a, p) => a + p.kcal, 0);
  if (total <= 0) return null;

  const shares = parts.map((p) => ({ ...p, pct: Math.round((p.kcal / total) * 100) }));

  return (
    <span
      role="img"
      aria-label={shares.map((p) => `${p.pct}% ${p.label}`).join(', ')}
      className={`flex h-1 gap-0.5 overflow-hidden ${className}`}
    >
      {shares
        .filter((p) => p.pct > 0)
        .map((p) => (
          <span
            key={p.key}
            className="block rounded-full"
            style={{ flexGrow: p.pct, background: p.color }}
          />
        ))}
    </span>
  );
}

/**
 * A track and how much of it is filled, with an optional min-bound tick for
 * range goals.
 */
function Meter({
  fill,
  color,
  minMark,
  className,
}: {
  fill: number;
  color: string;
  /** Fraction (0..1) where a range goal's minimum sits. */
  minMark?: number | undefined;
  className: string;
}) {
  return (
    <span className={`bg-line relative block w-full overflow-hidden rounded-full ${className}`}>
      <span
        className="block h-full w-full origin-left transition-transform duration-200 ease-(--ease-out)"
        style={{
          transform: `scaleX(${Math.max(0, Math.min(fill, 1))})`,
          background: color,
        }}
      />
      {minMark !== undefined && minMark > 0 && minMark < 1 && (
        <span
          aria-hidden
          className="bg-surface/90 pointer-events-none absolute top-0 bottom-0 w-0.5"
          style={{ left: `${minMark * 100}%` }}
        />
      )}
    </span>
  );
}

function goalSubtitle(goal: GoalTarget | null): string {
  if (!goal) return '\u00a0';
  if (goal.kind === 'range' && goal.min !== undefined) {
    return `${Math.round(goal.min)}–${Math.round(goal.amount)}`;
  }
  if (goal.kind === 'target') return `${Math.round(goal.amount)}+`;
  return `≤ ${Math.round(goal.amount)}`;
}

/**
 * One macro: its name, how much, and a bar towards its target, limit, or range.
 * Passing a limit or range ceiling turns red; passing a target floor (like
 * protein 180+) is always fine.
 */
function MacroTile({
  label,
  value,
  goal,
  scale,
  color,
  over: overGiven,
  unit = 'g',
  note,
  selected,
  onSelect,
}: {
  label: string;
  value: number;
  goal: GoalTarget | null;
  /** What a full bar stands for: the goal max/amount, or the day's largest. */
  scale: number;
  color: string;
  /** Decided by the caller instead, as calories are. */
  over?: boolean;
  unit?: string;
  /** A second figure under the bar, such as total carbs. */
  note?: string | undefined;
  selected: boolean;
  onSelect: () => void;
}) {
  const capped = goal?.kind === 'limit' || goal?.kind === 'range';
  const over = overGiven ?? (Boolean(capped) && goal !== null && value > goal.amount);
  const minMark =
    goal?.kind === 'range' && goal.min !== undefined && scale > 0
      ? goal.min / scale
      : undefined;

  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      aria-label={
        (goal === null
          ? `${label}: ${round(value)} ${unit}`
          : `${label}: ${round(value)} ${unit}, goal ${goalSubtitle(goal)} ${unit}`) +
        (note ? `, ${note}` : '')
      }
      className={`press min-w-0 rounded-xl px-2 py-2.5 text-left ${
        selected ? 'bg-raised' : ''
      }`}
    >
      <span
        className={`block truncate text-[13px] ${selected ? 'text-ink' : 'text-muted'}`}
      >
        {label}
      </span>
      <span
        className={`figure mt-0.5 block text-[15px] leading-tight whitespace-nowrap ${
          over ? 'text-danger' : 'text-ink'
        }`}
      >
        {Math.round(value)}
        <span className="text-faint text-[10px]"> {unit}</span>
      </span>
      <span className="figure text-faint mb-2 block truncate text-[10px]">
        {goalSubtitle(goal)}
      </span>
      <Meter
        fill={scale > 0 ? value / scale : 0}
        color={over ? 'var(--color-danger)' : color}
        minMark={minMark}
        className="h-1.5"
      />
      {note && (
        <span className="figure text-faint mt-1 block truncate text-[10px]">{note}</span>
      )}
    </button>
  );
}

const MACROS = ['fatG', 'netCarbsG', 'proteinG'] as const;

/**
 * Calories, fat, net carbs (with total carbs underneath) and protein, side by
 * side on one line, each with a bar towards its goal (limit, target, or range).
 */
export function DaySummary({
  totals,
  goal,
  maintenance,
  focus,
  onFocus,
}: {
  totals: {
    kcal: number;
    fatG: number;
    carbsG: number;
    proteinG: number;
    netCarbsG: number;
  } & Partial<Record<NutrientKey, number | null>>;
  goal: { targets: GoalTargets } | null;
  /** What holds your weight steady; null when it cannot be worked out. */
  maintenance: number | null;
  focus: MacroFocus;
  onFocus: (focus: MacroFocus) => void;
}) {
  const kcal = Math.round(totals.kcal);
  const targets = goal?.targets ?? {};
  const left = goalRemaining(targets, totals);
  const kcalGoal = targets.kcal ?? null;
  const target = kcalGoal?.amount ?? null;
  const remaining = target === null ? null : Math.round(target - kcal);
  const overGoal =
    (kcalGoal?.kind === 'limit' || kcalGoal?.kind === 'range') &&
    target !== null &&
    kcal > target;

  // Carbs tile tracks Net Carbs; if the user only has an older `carbsG` goal,
  // use it on the tile so nothing disappears before they edit their goals.
  const carbGoal = targets.netCarbsG ?? targets.carbsG ?? null;
  const usedCarbsFallback = !targets.netCarbsG && Boolean(targets.carbsG);
  const shownOnTiles = new Set<NutrientKey>([
    'kcal',
    'fatG',
    'netCarbsG',
    'proteinG',
    ...(usedCarbsFallback ? (['carbsG'] as const) : []),
  ]);
  const others = NUTRIENTS.filter((n) => targets[n.key] && !shownOnTiles.has(n.key));
  const overMaintenance = maintenance !== null && kcal > maintenance;
  const alarmed = maintenance === null ? overGoal : overMaintenance;

  const macroGoals: Record<(typeof MACROS)[number], GoalTarget | null> = {
    fatG: targets.fatG ?? null,
    netCarbsG: carbGoal,
    proteinG: targets.proteinG ?? null,
  };

  return (
    <div className="space-y-1">
      {kcalGoal && remaining !== null && (
        <p className="figure flex flex-wrap justify-end gap-x-3 text-[12px]">
          <span className={alarmed ? 'text-danger' : 'text-muted'}>
            {kcalGoal.kind === 'range' && kcalGoal.min !== undefined
              ? kcal < kcalGoal.min
                ? `${Math.round(kcalGoal.min - kcal)} kcal to min`
                : kcal > kcalGoal.amount
                  ? `${Math.round(kcal - kcalGoal.amount)} over max`
                  : `In range · ${remaining} left`
              : kcalGoal.kind === 'target'
                ? remaining > 0
                  ? `${remaining} kcal to go`
                  : 'Calorie target reached'
                : remaining < 0
                  ? `${Math.abs(remaining)} over goal`
                  : `${remaining} kcal left`}
          </span>
          {overGoal && maintenance !== null && (
            <span className={overMaintenance ? 'text-danger' : 'text-faint'}>
              {overMaintenance
                ? `${kcal - maintenance} over maintenance`
                : `${maintenance - kcal} under maintenance`}
            </span>
          )}
        </p>
      )}
      <div className="-mx-2 grid grid-cols-4 gap-1">
        <MacroTile
          label="Calories"
          value={kcal}
          goal={kcalGoal}
          scale={target ?? kcal}
          color="var(--color-mark)"
          over={alarmed}
          unit="kcal"
          selected={focus === 'kcal'}
          onSelect={() => onFocus('kcal')}
        />
        {MACROS.map((key) => {
          const g = macroGoals[key];
          return (
            <MacroTile
              key={key}
              label={MACRO_META[key].label}
              value={totals[key]}
              goal={g}
              scale={g?.amount ?? Math.max(...MACROS.map((k) => totals[k]), 1)}
              color={MACRO_META[key].color}
              note={
                key === 'netCarbsG' ? `tot ${Math.round(totals.carbsG)} g` : undefined
              }
              selected={focus === key}
              onSelect={() => onFocus(key)}
            />
          );
        })}
      </div>
      {others.length > 0 && (
        <p className="figure text-faint flex flex-wrap gap-x-3 text-[11px]">
          {others.map((n) => {
            const t = targets[n.key]!;
            const eaten = totals[n.key] ?? 0;
            const r = left[n.key] ?? t.amount;
            const over = (t.kind === 'limit' || t.kind === 'range') && r < 0;
            return (
              <span key={n.key} className={over ? 'text-danger' : undefined}>
                {n.label}{' '}
                {t.kind === 'range' && t.min !== undefined
                  ? eaten < t.min
                    ? `${formatNutrient(n.key, t.min - eaten)} to min`
                    : eaten > t.amount
                      ? `${formatNutrient(n.key, eaten - t.amount)} over`
                      : `in range (${formatNutrient(n.key, t.amount - eaten)} left)`
                  : t.kind === 'limit'
                    ? r < 0
                      ? `${formatNutrient(n.key, -r)} over`
                      : `${formatNutrient(n.key, r)} left`
                    : r > 0
                      ? `${formatNutrient(n.key, r)} to go`
                      : 'reached'}
              </span>
            );
          })}
        </p>
      )}
    </div>
  );
}
