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
 * summary and applied down the whole screen, so "where is my protein or fiber
 * coming from" is answered by the list you are already looking at.
 */
export type MacroFocus = 'kcal' | 'fatG' | 'netCarbsG' | 'proteinG' | 'fiberG';

export const MACRO_META: Record<
  MacroFocus,
  { label: string; color: string; unit: string }
> = {
  kcal: { label: 'Calories', color: 'var(--color-mark)', unit: 'kcal' },
  fatG: { label: 'Fat', color: 'var(--color-fat)', unit: 'g' },
  netCarbsG: { label: 'Net carbs', color: 'var(--color-carbs)', unit: 'g' },
  proteinG: { label: 'Protein', color: 'var(--color-protein)', unit: 'g' },
  fiberG: { label: 'Fiber', color: 'var(--color-fiber)', unit: 'g' },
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
 * planned total, plus an optional shaded sweet-spot zone (`minMark`..`maxMark`)
 * for range goals so under / in-range / over is readable at a glance.
 */
export function Meter({
  eatenFill,
  plannedFill,
  color,
  minMark,
  maxMark,
  className,
}: {
  eatenFill: number;
  plannedFill?: number | undefined;
  color: string;
  /** Fraction (0..1) where a range goal's minimum sits. */
  minMark?: number | undefined;
  /** Fraction (0..1) where a range goal's maximum sits (defaults to 1 when minMark is set). */
  maxMark?: number | undefined;
  className: string;
}) {
  const eatenClamped = Math.max(0, Math.min(eatenFill, 1));
  const plannedClamped = Math.max(
    eatenClamped,
    Math.min(plannedFill ?? eatenFill, 1),
  );
  const hasZone = minMark !== undefined && minMark > 0 && minMark < 1;
  const zoneEnd = Math.min(1, Math.max(minMark ?? 0, maxMark ?? 1));

  return (
    <span
      className={`bg-line/80 relative block w-full overflow-hidden rounded-full ${className}`}
    >
      {hasZone && (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-y-0"
          style={{
            left: `${minMark * 100}%`,
            width: `${Math.max(0, zoneEnd - minMark) * 100}%`,
            background: 'color-mix(in oklch, var(--color-lean) 24%, transparent)',
          }}
        />
      )}
      {plannedClamped > eatenClamped && (
        <span
          className="absolute inset-y-0 left-0 block w-full origin-left opacity-40 transition-transform duration-200 ease-(--ease-out)"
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
      {hasZone && (
        <>
          <span
            aria-hidden
            className="bg-ink/60 pointer-events-none absolute top-0 bottom-0 w-0.5"
            style={{ left: `${minMark * 100}%` }}
          />
          {zoneEnd < 0.995 && (
            <span
              aria-hidden
              className="bg-ink/60 pointer-events-none absolute top-0 bottom-0 w-0.5"
              style={{ left: `${zoneEnd * 100}%` }}
            />
          )}
        </>
      )}
    </span>
  );
}

export function goalSubtitle(goal: GoalTarget | null, unit?: string): string {
  if (!goal) return 'No goal';
  const u = unit ? ` ${unit}` : '';
  if (goal.kind === 'range' && goal.min !== undefined) {
    return `${Math.round(goal.min).toLocaleString('en-US')}–${Math.round(goal.amount).toLocaleString('en-US')}${u}`;
  }
  if (goal.kind === 'target') {
    return `${Math.round(goal.amount).toLocaleString('en-US')}+${u}`;
  }
  return `≤ ${Math.round(goal.amount).toLocaleString('en-US')}${u}`;
}

type StatusTone = 'under' | 'ok' | 'over' | 'muted';

interface GoalStatus {
  label: string;
  tone: StatusTone;
}

/**
 * Evaluate a planned total against its goal (range, target, or limit).
 * - Range: clearly distinguishes under-min (warn/amber), in-range (ok/green), over-max (over/red).
 * - Target (minimum): clearly distinguishes under-target (muted) vs met (ok/green).
 * - Limit (maximum): under-limit (muted) vs over-limit (over/red).
 */
function goalStatus(
  value: number,
  goal: GoalTarget | null,
  unit: string,
  verbose = false,
): GoalStatus | null {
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
      label: verbose ? `In range · ${left}${u} left` : `In range`,
      tone: 'ok',
    };
  }
  if (goal.kind === 'target') {
    const left = Math.round(goal.amount - value);
    if (left <= 0) return { label: 'Met ✓', tone: 'ok' };
    return { label: `${left.toLocaleString('en-US')}${u} to go`, tone: 'muted' };
  }
  const left = Math.round(goal.amount - value);
  if (left < 0) {
    return { label: `+${Math.abs(left).toLocaleString('en-US')}${u} over`, tone: 'over' };
  }
  return { label: `${left.toLocaleString('en-US')}${u} left`, tone: 'muted' };
}

function statusPillClasses(tone: StatusTone): string {
  switch (tone) {
    case 'ok':
      return 'bg-lean/15 text-lean border-lean/30';
    case 'over':
      return 'bg-danger/15 text-danger border-danger/35';
    case 'under':
      return 'bg-warn/15 text-warn border-warn/30';
    case 'muted':
      return 'bg-raised text-muted border-line';
  }
}

function barColorFor(tone: StatusTone | undefined, baseColor: string, forceOver?: boolean): string {
  if (forceOver || tone === 'over') return 'var(--color-danger)';
  if (tone === 'ok') return 'var(--color-lean)';
  return baseColor;
}

/**
 * Compute track scale & range markers so range goals leave ~15% headroom on
 * the right to make exceeding the upper bound visually obvious.
 */
function meterGeometry(
  eaten: number,
  planned: number,
  goal: GoalTarget | null,
  fallbackScale: number,
) {
  if (goal?.kind === 'range' && goal.min !== undefined && goal.amount > 0) {
    const trackMax = Math.max(goal.amount * 1.15, planned, 1);
    return {
      eatenFill: eaten / trackMax,
      plannedFill: planned / trackMax,
      minMark: goal.min / trackMax,
      maxMark: goal.amount / trackMax,
    };
  }
  const trackMax = Math.max(goal?.amount ?? fallbackScale, planned, 1);
  return {
    eatenFill: eaten / trackMax,
    plannedFill: planned / trackMax,
    minMark: undefined,
    maxMark: undefined,
  };
}

/**
 * One macro card in the 2×2 grid: big bold total, clear range/target status
 * badge, dual-layer zone bar, and eaten/planned split only when they differ.
 */
function MacroCard({
  label,
  eaten,
  planned,
  goal,
  fallbackScale,
  color,
  unit = 'g',
  note,
  selected,
  onSelect,
}: {
  label: string;
  eaten: number;
  planned: number;
  goal: GoalTarget | null;
  fallbackScale: number;
  color: string;
  unit?: string;
  note?: string | undefined;
  selected: boolean;
  onSelect: () => void;
}) {
  const status = goalStatus(planned, goal, unit);
  const geom = meterGeometry(eaten, planned, goal, fallbackScale);
  const barColor = barColorFor(status?.tone, color);
  const planRounded = Math.round(planned);
  const eatenRounded = Math.round(eaten);
  const splitDiff = planRounded !== eatenRounded;

  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      aria-label={
        `${label}: ${planRounded} ${unit}` +
        (splitDiff ? ` (${eatenRounded} ${unit} eaten)` : '') +
        (goal ? `, goal ${goalSubtitle(goal, unit)}` : '') +
        (status ? `, ${status.label}` : '') +
        (note ? `, ${note}` : '')
      }
      className={`press min-w-0 rounded-2xl border p-3 text-left transition-colors ${
        selected
          ? 'border-accent/60 bg-raised'
          : 'border-line/60 bg-surface/60 active:bg-raised'
      }`}
    >
      <div className="mb-1 flex items-center justify-between gap-1.5">
        <span className="flex min-w-0 items-center gap-1.5">
          <span
            aria-hidden
            className="size-2 shrink-0 rounded-full"
            style={{ background: color }}
          />
          <span
            className={`truncate text-[12px] font-semibold ${
              selected ? 'text-ink' : 'text-muted'
            }`}
          >
            {label}
          </span>
        </span>
        {goal && (
          <span className="figure text-faint shrink-0 text-[10px]">
            {goalSubtitle(goal)}
          </span>
        )}
      </div>

      <div className="mb-2 flex items-baseline justify-between gap-1.5">
        <span
          className={`figure text-[21px] leading-none font-bold ${
            status?.tone === 'over' ? 'text-danger' : 'text-ink'
          }`}
        >
          {planRounded.toLocaleString('en-US')}
          <span className="text-faint ml-0.5 text-[11px] font-normal">{unit}</span>
        </span>
        {status && (
          <span
            className={`figure shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] leading-none font-medium ${statusPillClasses(status.tone)}`}
          >
            {status.label}
          </span>
        )}
      </div>

      <Meter
        eatenFill={geom.eatenFill}
        plannedFill={geom.plannedFill}
        color={barColor}
        minMark={geom.minMark}
        maxMark={geom.maxMark}
        className="h-2"
      />

      {(splitDiff || note) && (
        <div className="figure text-faint mt-1.5 flex items-center justify-between gap-1 text-[10px] leading-tight">
          <span className="truncate">
            {splitDiff ? `Eaten ${eatenRounded} ${unit}` : '\u00a0'}
          </span>
          {note && <span className="shrink-0">{note}</span>}
        </div>
      )}
    </button>
  );
}

const GRID_MACROS = ['fatG', 'netCarbsG', 'proteinG', 'fiberG'] as const;

type MacroTotalsBag = {
  kcal: number;
  fatG: number;
  carbsG: number;
  proteinG: number;
  netCarbsG: number;
  fiberG?: number | null | undefined;
} & Partial<Record<NutrientKey, number | null>>;

/**
 * Option B summary panel: full-width Hero Calories card on top + 2×2 grid of
 * Fat, Net Carbs (with total carbs), Protein, and Fiber underneath.
 * Canonical order: Calories, Fat, Net Carbs, Protein, Fiber.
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
  const kcalSplitDiff = kcalPlan !== kcalEaten;
  const targets = goal?.targets ?? {};
  const left = goalRemaining(targets, planned);
  const kcalGoal = targets.kcal ?? null;
  const kcalStatus = goalStatus(kcalPlan, kcalGoal, 'kcal', true);
  const overGoal =
    (kcalGoal?.kind === 'limit' || kcalGoal?.kind === 'range') &&
    kcalGoal !== null &&
    kcalPlan > kcalGoal.amount;
  const overMaintenance = maintenance !== null && kcalPlan > maintenance;
  const alarmed = maintenance === null ? overGoal : overMaintenance;
  const kcalGeom = meterGeometry(kcalEaten, kcalPlan, kcalGoal, Math.max(kcalPlan, 2000));

  const carbGoal = targets.netCarbsG ?? targets.carbsG ?? null;
  const usedCarbsFallback = !targets.netCarbsG && Boolean(targets.carbsG);
  const shownOnTiles = new Set<NutrientKey>([
    'kcal',
    'fatG',
    'netCarbsG',
    'proteinG',
    'fiberG',
    ...(usedCarbsFallback ? (['carbsG'] as const) : []),
  ]);
  const others = NUTRIENTS.filter((n) => targets[n.key] && !shownOnTiles.has(n.key));

  const macroGoals: Record<(typeof GRID_MACROS)[number], GoalTarget | null> = {
    fatG: targets.fatG ?? null,
    netCarbsG: carbGoal,
    proteinG: targets.proteinG ?? null,
    fiberG: targets.fiberG ?? null,
  };

  const maxMacroFallback = Math.max(
    planned.fatG,
    planned.netCarbsG,
    planned.proteinG,
    planned.fiberG ?? 0,
    1,
  );

  return (
    <div className="space-y-2.5">
      {/* Hero Calories card */}
      <button
        type="button"
        onClick={() => onFocus('kcal')}
        aria-pressed={focus === 'kcal'}
        aria-label={
          `Calories: ${kcalPlan} kcal` +
          (kcalSplitDiff ? ` (${kcalEaten} kcal eaten)` : '') +
          (kcalGoal ? `, goal ${goalSubtitle(kcalGoal, 'kcal')}` : '') +
          (kcalStatus ? `, ${kcalStatus.label}` : '')
        }
        className={`press block w-full rounded-2xl border p-3.5 text-left transition-colors ${
          focus === 'kcal'
            ? 'border-accent/60 bg-raised'
            : 'border-line/60 bg-surface/60 active:bg-raised'
        }`}
      >
        <div className="mb-2 flex items-start justify-between gap-2">
          <div>
            <span className="text-muted flex items-center gap-1.5 text-[11px] font-semibold tracking-wide uppercase">
              <span
                aria-hidden
                className="size-2 rounded-full"
                style={{ background: MACRO_META.kcal.color }}
              />
              Calories
            </span>
            <div className="figure mt-1 flex items-baseline gap-1.5">
              <span
                className={`text-[30px] leading-none font-bold ${
                  alarmed || kcalStatus?.tone === 'over' ? 'text-danger' : 'text-ink'
                }`}
              >
                {kcalPlan.toLocaleString('en-US')}
              </span>
              <span className="text-faint text-[13px]">kcal</span>
            </div>
          </div>

          <div className="flex flex-col items-end gap-1">
            {kcalStatus && (
              <span
                className={`figure rounded-full border px-2.5 py-1 text-[11px] leading-none font-semibold ${statusPillClasses(alarmed ? 'over' : kcalStatus.tone)}`}
              >
                {kcalStatus.label}
              </span>
            )}
            {kcalGoal && (
              <span className="figure text-faint text-[11px]">
                Goal {goalSubtitle(kcalGoal, 'kcal')}
              </span>
            )}
          </div>
        </div>

        <Meter
          eatenFill={kcalGeom.eatenFill}
          plannedFill={kcalGeom.plannedFill}
          color={barColorFor(kcalStatus?.tone, MACRO_META.kcal.color, alarmed)}
          minMark={kcalGeom.minMark}
          maxMark={kcalGeom.maxMark}
          className="h-2.5"
        />

        {(kcalSplitDiff || (overGoal && maintenance !== null)) && (
          <div className="figure mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-[11px]">
            {kcalSplitDiff && (
              <span className="text-faint">
                Eaten {kcalEaten.toLocaleString('en-US')} · Planned{' '}
                {kcalPlan.toLocaleString('en-US')}
              </span>
            )}
            {overGoal && maintenance !== null && (
              <span className={`ml-auto ${overMaintenance ? 'text-danger' : 'text-faint'}`}>
                {overMaintenance
                  ? `${(kcalPlan - maintenance).toLocaleString('en-US')} over maintenance`
                  : `${(maintenance - kcalPlan).toLocaleString('en-US')} under maintenance`}
              </span>
            )}
          </div>
        )}
      </button>

      {/* 2×2 Macro Grid: Fat, Net Carbs, Protein, Fiber */}
      <div className="grid grid-cols-2 gap-2">
        {GRID_MACROS.map((key) => {
          const g = macroGoals[key];
          const plannedVal = planned[key] ?? 0;
          const eatenVal = eaten[key] ?? 0;
          return (
            <MacroCard
              key={key}
              label={MACRO_META[key].label}
              eaten={eatenVal}
              planned={plannedVal}
              goal={g}
              fallbackScale={key === 'fiberG' ? Math.max(plannedVal, 30) : maxMacroFallback}
              color={MACRO_META[key].color}
              note={
                key === 'netCarbsG'
                  ? `tot ${Math.round(planned.carbsG)} g`
                  : undefined
              }
              selected={focus === key}
              onSelect={() => onFocus(key)}
            />
          );
        })}
      </div>

      {/* Any extra nutrient goals (sodium, added sugars, etc.) */}
      {others.length > 0 && (
        <p className="figure text-faint flex flex-wrap gap-x-3 pt-0.5 text-[11px]">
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
