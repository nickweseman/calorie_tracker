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
 * Dual-layer progress meter: solid bar for eaten, translucent extension for
 * planned total, plus optional min-bound tick for range goals.
 */
export function Meter({
  eatenFill,
  plannedFill,
  color,
  minMark,
  className,
}: {
  eatenFill: number;
  plannedFill?: number | undefined;
  color: string;
  /** Fraction (0..1) where a range goal's minimum sits. */
  minMark?: number | undefined;
  className: string;
}) {
  const eatenClamped = Math.max(0, Math.min(eatenFill, 1));
  const plannedClamped = Math.max(
    eatenClamped,
    Math.min(plannedFill ?? eatenFill, 1),
  );
  return (
    <span
      className={`bg-line relative block w-full overflow-hidden rounded-full ${className}`}
    >
      {plannedClamped > eatenClamped && (
        <span
          className="absolute inset-y-0 left-0 block w-full origin-left opacity-35 transition-transform duration-200 ease-(--ease-out)"
          style={{
            transform: `scaleX(${plannedClamped})`,
            background: color,
          }}
        />
      )}
      <span
        className="relative block h-full w-full origin-left transition-transform duration-200 ease-(--ease-out)"
        style={{
          transform: `scaleX(${eatenClamped})`,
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

export function goalSubtitle(goal: GoalTarget | null): string {
  if (!goal) return '\u00a0';
  if (goal.kind === 'range' && goal.min !== undefined) {
    return `${Math.round(goal.min)}–${Math.round(goal.amount)}`;
  }
  if (goal.kind === 'target') return `${Math.round(goal.amount)}+`;
  return `≤ ${Math.round(goal.amount)}`;
}

/** Compact remaining figure for one macro tile against its goal. */
function remainingChip(
  value: number,
  goal: GoalTarget | null,
): { text: string; tone: 'muted' | 'danger' | 'ok' } | null {
  if (!goal) return null;
  if (goal.kind === 'range' && goal.min !== undefined) {
    if (value > goal.amount) {
      return { text: `+${Math.round(value - goal.amount)}`, tone: 'danger' };
    }
    if (value < goal.min) {
      return { text: `${Math.round(goal.min - value)} min`, tone: 'muted' };
    }
    return { text: `${Math.round(goal.amount - value)} left`, tone: 'ok' };
  }
  if (goal.kind === 'target') {
    const left = Math.round(goal.amount - value);
    return left > 0
      ? { text: `${left} to go`, tone: 'muted' }
      : { text: 'met ✓', tone: 'ok' };
  }
  const left = Math.round(goal.amount - value);
  return left < 0
    ? { text: `+${Math.abs(left)}`, tone: 'danger' }
    : { text: `${left} left`, tone: 'muted' };
}

/**
 * One macro tile: shows planned, eaten, and remaining side by side with a
 * dual-layer meter towards its limit, target, or range.
 */
function MacroTile({
  label,
  eaten,
  planned,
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
  eaten: number;
  planned: number;
  goal: GoalTarget | null;
  scale: number;
  color: string;
  over?: boolean;
  unit?: string;
  note?: string | undefined;
  selected: boolean;
  onSelect: () => void;
}) {
  const capped = goal?.kind === 'limit' || goal?.kind === 'range';
  const over = overGiven ?? (Boolean(capped) && goal !== null && planned > goal.amount);
  const minMark =
    goal?.kind === 'range' && goal.min !== undefined && scale > 0
      ? goal.min / scale
      : undefined;
  const rem = remainingChip(planned, goal);

  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      aria-label={
        `${label}: eaten ${round(eaten)} ${unit}, planned ${round(planned)} ${unit}` +
        (goal ? `, goal ${goalSubtitle(goal)} ${unit}` : '') +
        (rem ? `, ${rem.text}` : '') +
        (note ? `, ${note}` : '')
      }
      className={`press min-w-0 rounded-xl px-1.5 py-2 text-left ${
        selected ? 'bg-raised' : ''
      }`}
    >
      <span
        className={`block truncate text-[12px] font-medium ${selected ? 'text-ink' : 'text-muted'}`}
      >
        {label}
      </span>
      <span className="figure text-faint mb-1.5 block truncate text-[10px]">
        {goalSubtitle(goal)}
      </span>
      <Meter
        eatenFill={scale > 0 ? eaten / scale : 0}
        plannedFill={scale > 0 ? planned / scale : 0}
        color={over ? 'var(--color-danger)' : color}
        minMark={minMark}
        className="mb-2 h-1.5"
      />
      <div className="figure space-y-0.5 text-[11px] leading-tight">
        <div className="flex items-baseline justify-between gap-1">
          <span className="text-faint text-[10px]">Plan</span>
          <span className={`font-semibold ${over ? 'text-danger' : 'text-ink'}`}>
            {Math.round(planned)}
          </span>
        </div>
        <div className="flex items-baseline justify-between gap-1">
          <span className="text-faint text-[10px]">Eaten</span>
          <span className="text-muted">{Math.round(eaten)}</span>
        </div>
        {rem && (
          <div className="flex items-baseline justify-between gap-1">
            <span className="text-faint text-[10px]">Left</span>
            <span
              className={`truncate text-[10px] font-medium ${
                rem.tone === 'danger'
                  ? 'text-danger'
                  : rem.tone === 'ok'
                    ? 'text-accent'
                    : 'text-muted'
              }`}
            >
              {rem.text}
            </span>
          </div>
        )}
      </div>
      {note && (
        <span className="figure text-faint mt-1 block truncate text-[10px]">{note}</span>
      )}
    </button>
  );
}

const MACROS = ['fatG', 'netCarbsG', 'proteinG'] as const;

type MacroTotalsBag = {
  kcal: number;
  fatG: number;
  carbsG: number;
  proteinG: number;
  netCarbsG: number;
} & Partial<Record<NutrientKey, number | null>>;

/**
 * Calories, fat, net carbs (with total carbs underneath) and protein, side by
 * side on one line, showing planned, eaten, and remaining for each macro.
 */
export function DaySummary({
  totals,
  eaten: eatenProp,
  planned: plannedProp,
  goal,
  maintenance,
  focus,
  onFocus,
}: {
  totals: MacroTotalsBag;
  eaten?: MacroTotalsBag | undefined;
  planned?: MacroTotalsBag | undefined;
  goal: { targets: GoalTargets } | null;
  maintenance: number | null;
  focus: MacroFocus;
  onFocus: (focus: MacroFocus) => void;
}) {
  const planned = plannedProp ?? totals;
  const eaten = eatenProp ?? totals;

  const kcalPlan = Math.round(planned.kcal);
  const kcalEaten = Math.round(eaten.kcal);
  const targets = goal?.targets ?? {};
  const left = goalRemaining(targets, planned);
  const kcalGoal = targets.kcal ?? null;
  const target = kcalGoal?.amount ?? null;
  const remaining = target === null ? null : Math.round(target - kcalPlan);
  const overGoal =
    (kcalGoal?.kind === 'limit' || kcalGoal?.kind === 'range') &&
    target !== null &&
    kcalPlan > target;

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
  const overMaintenance = maintenance !== null && kcalPlan > maintenance;
  const alarmed = maintenance === null ? overGoal : overMaintenance;

  const macroGoals: Record<(typeof MACROS)[number], GoalTarget | null> = {
    fatG: targets.fatG ?? null,
    netCarbsG: carbGoal,
    proteinG: targets.proteinG ?? null,
  };

  return (
    <div className="space-y-1.5">
      {kcalGoal && remaining !== null && (
        <p className="figure flex flex-wrap items-baseline justify-between gap-x-3 text-[12px]">
          <span className="text-faint text-[11px]">
            {kcalPlan !== kcalEaten
              ? `${kcalEaten} eaten · ${kcalPlan} planned`
              : `${kcalEaten} kcal eaten`}
          </span>
          <span className={alarmed ? 'text-danger font-medium' : 'text-muted font-medium'}>
            {kcalGoal.kind === 'range' && kcalGoal.min !== undefined
              ? kcalPlan < kcalGoal.min
                ? `${Math.round(kcalGoal.min - kcalPlan)} kcal to min`
                : kcalPlan > kcalGoal.amount
                  ? `${Math.round(kcalPlan - kcalGoal.amount)} over max`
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
            <span className={`w-full text-right text-[11px] ${overMaintenance ? 'text-danger' : 'text-faint'}`}>
              {overMaintenance
                ? `${kcalPlan - maintenance} over maintenance`
                : `${maintenance - kcalPlan} under maintenance`}
            </span>
          )}
        </p>
      )}
      <div className="-mx-1.5 grid grid-cols-4 gap-1">
        <MacroTile
          label="Calories"
          eaten={kcalEaten}
          planned={kcalPlan}
          goal={kcalGoal}
          scale={target ?? Math.max(kcalPlan, 1)}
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
              eaten={eaten[key]}
              planned={planned[key]}
              goal={g}
              scale={g?.amount ?? Math.max(...MACROS.map((k) => planned[k]), 1)}
              color={MACRO_META[key].color}
              note={
                key === 'netCarbsG' ? `tot ${Math.round(planned.carbsG)} g` : undefined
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
            const val = planned[n.key] ?? 0;
            const r = left[n.key] ?? t.amount;
            const over = (t.kind === 'limit' || t.kind === 'range') && r < 0;
            return (
              <span key={n.key} className={over ? 'text-danger' : undefined}>
                {n.label}{' '}
                {t.kind === 'range' && t.min !== undefined
                  ? val < t.min
                    ? `${formatNutrient(n.key, t.min - val)} to min`
                    : val > t.amount
                      ? `${formatNutrient(n.key, val - t.amount)} over`
                      : `in range (${formatNutrient(n.key, t.amount - val)} left)`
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
