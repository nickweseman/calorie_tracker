import {
  addDays,
  round,
  weekDates,
  weekStart,
  type DaySummaryResponse,
  type GoalTarget,
} from '@eats/shared';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router';
import { goalSubtitle, MACRO_META, Meter } from '../components/Macros.tsx';
import { Card, ErrorNote, Spinner } from '../components/ui.tsx';
import { api } from '../lib/api.ts';
import { keys } from '../lib/queries.ts';
import { useToday } from '../lib/useToday.ts';

function shortDay(date: string): { weekday: string; dayNum: string; month: string } {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const dt = new Date(y, m - 1, d);
  return {
    weekday: dt.toLocaleDateString(undefined, { weekday: 'short' }),
    dayNum: String(d),
    month: dt.toLocaleDateString(undefined, { month: 'short' }),
  };
}

function weekLabel(from: string, to: string): string {
  const a = shortDay(from);
  const b = shortDay(to);
  return a.month === b.month
    ? `${a.month} ${a.dayNum} – ${b.dayNum}`
    : `${a.month} ${a.dayNum} – ${b.month} ${b.dayNum}`;
}

function macroTone(
  val: number | null,
  target: GoalTarget | null | undefined,
): 'ok' | 'danger' | 'muted' {
  if (val === null || !target) return 'muted';
  if (target.kind === 'range') {
    if (val > target.amount) return 'danger';
    if (val >= (target.min ?? 0)) return 'ok';
    return 'muted';
  }
  if (target.kind === 'limit') {
    return val > target.amount ? 'danger' : 'ok';
  }
  return val >= target.amount ? 'ok' : 'muted';
}

/**
 * Sun–Sat weekly meal planning view: each day's planned & eaten totals against
 * its goals, in canonical macro order (calories, fat, net carbs, protein).
 */
export function Week() {
  const params = useParams<{ date?: string }>();
  const navigate = useNavigate();
  const today = useToday();
  const anchor = params.date ?? today;
  const start = weekStart(anchor);
  const dates = weekDates(start);
  const end = dates[6]!;
  const isCurrentWeek = start === weekStart(today);

  const summary = useQuery({
    queryKey: keys.summary(start, end),
    queryFn: () => api.summary(start, end),
  });

  const rows = summary.data ?? [];
  const plannedDays = rows.filter((r) => r.planned !== null);
  const avg = (pick: (r: DaySummaryResponse) => number) =>
    plannedDays.length === 0
      ? 0
      : plannedDays.reduce((sum, r) => sum + pick(r), 0) / plannedDays.length;

  const goWeek = (deltaWeeks: number) => {
    const next = addDays(start, deltaWeeks * 7);
    navigate(next === weekStart(today) ? '/week' : `/week/${next}`);
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label="Calendar view"
          className="bg-card border-line inline-flex rounded-full border p-0.5 text-[12px]"
        >
          <button
            type="button"
            role="tab"
            aria-selected={false}
            onClick={() => navigate(anchor === today ? '/' : `/day/${anchor}`)}
            className="text-muted min-h-8 rounded-full px-3.5 font-medium"
          >
            Day
          </button>
          <button
            type="button"
            role="tab"
            aria-selected
            className="bg-accent text-surface min-h-8 rounded-full px-3.5 font-medium"
          >
            Week
          </button>
        </div>
        <div className="flex items-center gap-2">
          {!isCurrentWeek && (
            <button
              type="button"
              onClick={() => navigate('/week')}
              className="border-accent/40 bg-accent-soft text-accent min-h-8 rounded-full border px-3 text-[12px] font-medium"
            >
              This week
            </button>
          )}
          <button
            type="button"
            onClick={() => navigate('/favorites')}
            className="border-line text-muted min-h-8 rounded-full border px-3 text-[12px]"
          >
            Meals
          </button>
        </div>
      </div>

      <header className="flex items-center justify-between">
        <StepButton label="Previous week" onClick={() => goWeek(-1)} d="M15 18l-6-6 6-6" />
        <div className="text-center">
          <h1 className="text-ink text-[17px] leading-tight font-semibold">
            {weekLabel(start, end)}
          </h1>
          <p className="text-faint text-[11px]">Sun – Sat</p>
        </div>
        <StepButton label="Next week" onClick={() => goWeek(1)} d="M9 18l6-6-6-6" />
      </header>

      {summary.isPending && <Spinner />}
      {summary.isError && <ErrorNote>Couldn&apos;t load this week.</ErrorNote>}

      {summary.data && (
        <>
          <Card>
            <div className="mb-2 flex items-baseline justify-between">
              <h2 className="text-muted text-[12px] font-medium">
                Weekly average ({plannedDays.length} of 7 days planned)
              </h2>
            </div>
            <dl className="figure grid grid-cols-4 gap-2 text-center">
              {(
                [
                  ['Calories', `${Math.round(avg((r) => r.planned?.kcal ?? 0))}`, 'kcal'],
                  ['Fat', `${round(avg((r) => r.planned?.fatG ?? 0), 0)}`, 'g'],
                  ['Net carbs', `${round(avg((r) => r.planned?.netCarbsG ?? 0), 0)}`, 'g'],
                  ['Protein', `${round(avg((r) => r.planned?.proteinG ?? 0), 0)}`, 'g'],
                ] as const
              ).map(([label, value, unit]) => (
                <div key={label} className="bg-surface rounded-xl py-2">
                  <dt className="text-faint text-[10px]">{label}</dt>
                  <dd className="text-ink text-[14px] font-semibold">
                    {value}
                    <span className="text-faint text-[10px] font-normal"> {unit}</span>
                  </dd>
                </div>
              ))}
            </dl>
          </Card>

          <ul className="space-y-2">
            {rows.map((row) => {
              const { weekday, dayNum } = shortDay(row.date);
              const isToday = row.date === today;
              const isFuture = row.date > today;
              const planned = row.planned;
              const targets = row.plannedGoal?.targets ?? {};
              const kcalGoal = targets.kcal ?? null;
              const fatGoal = targets.fatG ?? null;
              const carbGoal = targets.netCarbsG ?? targets.carbsG ?? null;
              const proteinGoal = targets.proteinG ?? null;

              const kcalEaten = row.kcal ?? 0;
              const kcalPlan = planned?.kcal ?? 0;
              const kcalScale = kcalGoal?.amount ?? Math.max(kcalPlan, 1);
              const kcalOver =
                (kcalGoal?.kind === 'limit' || kcalGoal?.kind === 'range') &&
                kcalPlan > kcalGoal.amount;
              const kcalMinMark =
                kcalGoal?.kind === 'range' &&
                kcalGoal.min !== undefined &&
                kcalScale > 0
                  ? kcalGoal.min / kcalScale
                  : undefined;

              const cols: {
                label: string;
                val: number | null;
                eaten: number | null;
                unit: string;
                goal: GoalTarget | null;
                color: string;
              }[] = [
                {
                  label: 'Cal',
                  val: planned ? Math.round(planned.kcal) : null,
                  eaten: row.kcal !== null ? Math.round(row.kcal) : null,
                  unit: '',
                  goal: kcalGoal,
                  color: MACRO_META.kcal.color,
                },
                {
                  label: 'Fat',
                  val: planned ? Math.round(planned.fatG) : null,
                  eaten: row.fatG !== null ? Math.round(row.fatG) : null,
                  unit: 'g',
                  goal: fatGoal,
                  color: MACRO_META.fatG.color,
                },
                {
                  label: 'Net C',
                  val: planned ? Math.round(planned.netCarbsG) : null,
                  eaten: row.netCarbsG !== null ? Math.round(row.netCarbsG) : null,
                  unit: 'g',
                  goal: carbGoal,
                  color: MACRO_META.netCarbsG.color,
                },
                {
                  label: 'Pro',
                  val: planned ? Math.round(planned.proteinG) : null,
                  eaten: row.proteinG !== null ? Math.round(row.proteinG) : null,
                  unit: 'g',
                  goal: proteinGoal,
                  color: MACRO_META.proteinG.color,
                },
              ];

              return (
                <li key={row.date}>
                  <button
                    type="button"
                    onClick={() =>
                      navigate(isToday ? '/' : `/day/${row.date}`)
                    }
                    className={`press bg-card w-full rounded-card border px-3.5 py-2.5 text-left ${
                      isToday ? 'border-accent' : 'border-transparent'
                    }`}
                  >
                    <div className="mb-1.5 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-ink text-[14px] font-semibold">
                          {weekday} {dayNum}
                        </span>
                        {isToday && (
                          <span className="bg-accent-soft text-accent rounded-full px-2 py-0.5 text-[10px] font-medium">
                            Today
                          </span>
                        )}
                        {row.hasPlanned && (
                          <span className="bg-surface text-muted rounded-full px-2 py-0.5 text-[10px]">
                            {isFuture ? 'Planned' : 'Has planned'}
                          </span>
                        )}
                        {row.hasDefaults && (
                          <span className="text-faint text-[10px]">Defaults</span>
                        )}
                      </div>
                      {kcalGoal && (
                        <span className="figure text-faint text-[11px]">
                          {goalSubtitle(kcalGoal)} kcal
                        </span>
                      )}
                    </div>

                    <Meter
                      eatenFill={kcalScale > 0 ? kcalEaten / kcalScale : 0}
                      plannedFill={kcalScale > 0 ? kcalPlan / kcalScale : 0}
                      color={kcalOver ? 'var(--color-danger)' : 'var(--color-mark)'}
                      minMark={kcalMinMark}
                      className="mb-2 h-1.5"
                    />

                    {planned ? (
                      <div className="figure grid grid-cols-4 gap-1 text-[11px]">
                        {cols.map((c) => {
                          const tone = macroTone(c.val, c.goal);
                          return (
                            <div key={c.label}>
                              <span className="text-faint block text-[10px]">
                                {c.label}
                              </span>
                              <span
                                className={`font-semibold ${
                                  tone === 'danger'
                                    ? 'text-danger'
                                    : tone === 'ok'
                                      ? 'text-ink'
                                      : 'text-muted'
                                }`}
                              >
                                {c.val}
                                {c.unit}
                              </span>
                              {row.hasPlanned && c.eaten !== null && c.eaten !== c.val && (
                                <span className="text-faint block text-[9px]">
                                  {c.eaten}
                                  {c.unit} eaten
                                </span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="text-faint text-[12px]">Nothing planned yet</p>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}

function StepButton({
  label,
  d,
  onClick,
}: {
  label: string;
  d: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className="press text-muted grid size-11 place-items-center rounded-full"
    >
      <svg
        viewBox="0 0 24 24"
        className="size-5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <path d={d} />
      </svg>
    </button>
  );
}
