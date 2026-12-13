import {
  formatNutrient,
  goalRemaining,
  MACRO_KEYS,
  NUTRIENTS,
  round,
  type GoalTargets,
  type NutrientKey,
} from '@eats/shared';

/**
 * Which measure the day is currently being read in terms of. Chosen in the
 * summary and applied down the whole screen, so "where is my protein coming
 * from" is answered by the list you are already looking at.
 */
export type MacroFocus = 'kcal' | 'fatG' | 'carbsG' | 'proteinG';

export const MACRO_META: Record<
  MacroFocus,
  { label: string; color: string; unit: string }
> = {
  kcal: { label: 'Calories', color: 'var(--color-mark)', unit: 'kcal' },
  fatG: { label: 'Fat', color: 'var(--color-fat)', unit: 'g' },
  carbsG: { label: 'Carbs', color: 'var(--color-carbs)', unit: 'g' },
  proteinG: { label: 'Protein', color: 'var(--color-protein)', unit: 'g' },
};

/**
 * Where a food's energy comes from, as one small strip.
 *
 * Split by calories rather than by grams: a gram of fat carries nine and a
 * gram of carbohydrate four, so grams would draw an oat as mostly carbohydrate
 * and an olive oil as mostly nothing.
 *
 * There is no legend here because the summary at the top of the same screen
 * is one -- it names all three in these colours. The label carries the
 * numbers for anyone who cannot use the colours.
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
    { key: 'fatG' as const, kcal: fatG * 9 },
    { key: 'carbsG' as const, kcal: carbsG * 4 },
    { key: 'proteinG' as const, kcal: proteinG * 4 },
  ];
  const total = parts.reduce((a, p) => a + p.kcal, 0);
  if (total <= 0) return null;

  const shares = parts.map((p) => ({ ...p, pct: Math.round((p.kcal / total) * 100) }));

  return (
    <span
      role="img"
      aria-label={shares
        .map((p) => `${p.pct}% ${MACRO_META[p.key].label.toLowerCase()}`)
        .join(', ')}
      // gap-0.5 is the 2px of surface between segments that keeps two
      // adjacent fills from reading as one.
      className={`flex h-1 gap-0.5 overflow-hidden ${className}`}
    >
      {shares
        .filter((p) => p.pct > 0)
        .map((p) => (
          <span
            key={p.key}
            className="block rounded-full"
            style={{ flexGrow: p.pct, background: MACRO_META[p.key].color }}
          />
        ))}
    </span>
  );
}

/**
 * A track and how much of it is filled. Scaled rather than given a width, so
 * a change is drawn by the compositor without laying the page out again.
 */
function Meter({
  fill,
  color,
  className,
}: {
  fill: number;
  color: string;
  className: string;
}) {
  return (
    <span className={`bg-line block w-full overflow-hidden rounded-full ${className}`}>
      <span
        className="block h-full w-full origin-left transition-transform duration-200 ease-(--ease-out)"
        style={{
          transform: `scaleX(${Math.max(0, Math.min(fill, 1))})`,
          background: color,
        }}
      />
    </span>
  );
}

/**
 * One macro: its name, how much, and a bar towards the target. Over a budget
 * the bar and figure take the warning colour; protein is a floor, so passing
 * it is fine.
 */
function MacroTile({
  label,
  value,
  target,
  scale,
  color,
  warnOver,
  over: overGiven,
  unit = 'g',
  note,
  selected,
  onSelect,
}: {
  label: string;
  value: number;
  target: number | null;
  /** What a full bar stands for: the target, or the day's largest. */
  scale: number;
  color: string;
  warnOver: boolean;
  /** Decided by the caller instead, as calories are. */
  over?: boolean;
  unit?: string;
  /** A second figure under the bar, such as net carbs. */
  note?: string | undefined;
  selected: boolean;
  onSelect: () => void;
}) {
  const over = overGiven ?? (warnOver && target !== null && value > target);
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      aria-label={
        (target === null
          ? `${label}: ${round(value)} ${unit}`
          : `${label}: ${round(value)} of ${round(target)} ${unit}`) +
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
      {/* Four to a line on a phone, so the target goes under the figure
          rather than beside it. */}
      <span
        className={`figure mt-0.5 block text-[15px] leading-tight whitespace-nowrap ${
          over ? 'text-danger' : 'text-ink'
        }`}
      >
        {Math.round(value)}
        <span className="text-faint text-[10px]"> {unit}</span>
      </span>
      <span className="figure text-faint mb-2 block truncate text-[10px]">
        {target === null ? '\u00a0' : `of ${Math.round(target)}`}
      </span>
      <Meter
        fill={scale > 0 ? value / scale : 0}
        color={over ? 'var(--color-danger)' : color}
        className="h-1.5"
      />
      {note && (
        <span className="figure text-faint mt-1 block truncate text-[10px]">{note}</span>
      )}
    </button>
  );
}

const MACROS = ['fatG', 'carbsG', 'proteinG'] as const;

/**
 * Calories, fat, carbs (with net carbs) and protein, side by side on one line, each with a bar
 * towards its goal; how much is left of the day's calories above them, and
 * of any other nutrient with a goal below them.
 *
 * A limit (calories, fat, carbs by default) warns when passed; a target
 * (protein by default) is a floor, so passing it is fine.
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
  // Worked out here rather than taken from the server, so it follows the
  // totals as entries are added or removed before the day is re-read.
  const left = goalRemaining(targets, totals);
  const kcalGoal = targets.kcal ?? null;
  const target = kcalGoal?.amount ?? null;
  const remaining = target === null ? null : Math.round(target - kcal);
  const overGoal = kcalGoal?.kind === 'limit' && target !== null && kcal > target;
  const others = NUTRIENTS.filter(
    (n) => targets[n.key] && !MACRO_KEYS.includes(n.key as never),
  );
  const overMaintenance = maintenance !== null && kcal > maintenance;

  // Passing the goal is not the failure; passing maintenance is. A day over
  // target but under maintenance still moves the weight in the right
  // direction, just more slowly, so it is reported rather than flagged.
  // Without a maintenance figure there is no second line to fall back on,
  // and over target is all that can be said.
  const alarmed = maintenance === null ? overGoal : overMaintenance;

  return (
    <div className="space-y-1">
      {remaining !== null && (
        <p className="figure flex flex-wrap justify-end gap-x-3 text-[12px]">
          <span className={alarmed ? 'text-danger' : 'text-muted'}>
            {kcalGoal?.kind === 'target'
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
          target={target}
          scale={target ?? kcal}
          color="var(--color-mark)"
          warnOver={kcalGoal?.kind !== 'target'}
          // Over goal but under maintenance is reported above, not flagged.
          over={alarmed}
          unit="kcal"
          selected={focus === 'kcal'}
          onSelect={() => onFocus('kcal')}
        />
        {MACROS.map((key) => (
          <MacroTile
            key={key}
            label={MACRO_META[key].label}
            value={totals[key]}
            target={targets[key]?.amount ?? null}
            // Without targets the bars are drawn against each other, so
            // they still say which of the three the day leaned on.
            scale={targets[key]?.amount ?? Math.max(...MACROS.map((k) => totals[k]), 1)}
            color={MACRO_META[key].color}
            warnOver={targets[key]?.kind === 'limit'}
            note={key === 'carbsG' ? `net ${Math.round(totals.netCarbsG)} g` : undefined}
            selected={focus === key}
            onSelect={() => onFocus(key)}
          />
        ))}
      </div>
      {others.length > 0 && (
        <p className="figure text-faint flex flex-wrap gap-x-3 text-[11px]">
          {others.map((n) => {
            const t = targets[n.key]!;
            const r = left[n.key] ?? t.amount;
            const over = t.kind === 'limit' && r < 0;
            return (
              <span key={n.key} className={over ? 'text-danger' : undefined}>
                {n.label}{' '}
                {t.kind === 'limit'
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
