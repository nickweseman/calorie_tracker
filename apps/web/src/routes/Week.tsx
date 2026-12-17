import {
  addDays,
  computeWeeklyBudget,
  round,
  weekDates,
  weekStart,
  type GoalTarget,
  type GoalTone,
  type WeeklyNutrientBudget,
} from '@eats/shared';
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { useNavigate, useParams } from 'react-router';
import { AdaptiveExpenditureCard } from '../components/AdaptiveExpenditureCard.tsx';
import { goalSubtitle, MACRO_META, Meter } from '../components/Macros.tsx';
import { Card, ErrorNote, Spinner } from '../components/ui.tsx';
import { api } from '../lib/api.ts';
import { keys, useAdaptiveExpenditure } from '../lib/queries.ts';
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
): GoalTone | 'muted' {
  if (val === null || !target) return 'muted';
  if (target.kind === 'range') {
    if (val > target.amount) return 'over';
    if (val >= (target.min ?? 0)) return 'ok';
    return 'under';
  }
  if (target.kind === 'limit') {
    return val > target.amount ? 'over' : 'ok';
  }
  return val >= target.amount ? 'ok' : 'under';
}

function toneTextClass(tone: GoalTone): string {
  if (tone === 'ok') return 'text-emerald-700 dark:text-emerald-300';
  if (tone === 'over') return 'text-danger';
  return 'text-amber-700 dark:text-amber-300';
}

function tonePillClass(tone: GoalTone): string {
  if (tone === 'ok') return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300';
  if (tone === 'over') return 'bg-danger/15 text-danger';
  return 'bg-amber-500/15 text-amber-700 dark:text-amber-300';
}

function toneMeterColor(tone: GoalTone): string {
  if (tone === 'ok') return '#10b981';
  if (tone === 'over') return 'var(--color-danger)';
  return '#d97706';
}

function formatBudgetTarget(t: GoalTarget, unit: string): string {
  const u = unit === 'kcal' ? ' kcal' : ` ${unit}`;
  if (t.kind === 'range' && t.min !== undefined) {
    return `${Math.round(t.min).toLocaleString('en-US')}–${Math.round(t.amount).toLocaleString('en-US')}${u}`;
  }
  return `${Math.round(t.amount).toLocaleString('en-US')}${u}`;
}

function formatPaceLine(item: WeeklyNutrientBudget, remainingDays: number): string {
  if (remainingDays <= 0) return 'Week complete';
  const u = item.unit === 'kcal' ? ' kcal/d' : ` ${item.unit}/d`;
  if (item.perRemainingDay === null) return '';
  if (item.weeklyTarget.kind === 'range' && item.perRemainingDayMin !== null) {
    const lo = Math.max(0, Math.round(item.perRemainingDayMin)).toLocaleString('en-US');
    const hi = Math.max(0, Math.round(item.perRemainingDay)).toLocaleString('en-US');
    return `${lo}–${hi}${u} × ${remainingDays}d`;
  }
  const perDay = Math.max(0, Math.round(item.perRemainingDay)).toLocaleString('en-US');
  return `${perDay}${u} × ${remainingDays}d`;
}

/**
 * Sun–Sat weekly budget & meal planning view (Phase 12 headline).
 * Shows the weekly calorie/macro budget, remaining budget, and per-remaining-day
 * "make it up" pace alongside each day's planned & eaten totals.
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

  const adaptive = useAdaptiveExpenditure(today);

  const rows = summary.data ?? [];
  const budget = useMemo(() => computeWeeklyBudget(rows, today), [rows, today]);
  const kcalBudget = budget.nutrients.find((n) => n.key === 'kcal') ?? null;
  const macroBudgets = budget.nutrients.filter(
    (n) =>
      n.key === 'fatG' ||
      n.key === 'netCarbsG' ||
      n.key === 'carbsG' ||
      n.key === 'proteinG' ||
      n.key === 'fiberG',
  );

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
          <p className="text-faint text-[11px]">Sun – Sat weekly budget</p>
        </div>
        <StepButton label="Next week" onClick={() => goWeek(1)} d="M9 18l6-6-6-6" />
      </header>

      {summary.isPending && <Spinner />}
      {summary.isError && <ErrorNote>Couldn&apos;t load this week.</ErrorNote>}

      {summary.data && (
        <>
          <Card>
            <div className="space-y-3">
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="text-ink text-[14px] font-semibold">Weekly budget</h2>
                <span className="text-faint text-[11px]">
                  {budget.remainingDays > 0
                    ? `${budget.remainingDays} ${budget.remainingDays === 1 ? 'day' : 'days'} left`
                    : `${budget.activeDays} of 7 days logged`}
                </span>
              </div>

              {kcalBudget ? (
                <div className="bg-surface space-y-2 rounded-xl p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-faint text-[10px] uppercase tracking-wide">
                        Calories · Weekly goal {formatBudgetTarget(kcalBudget.weeklyTarget, 'kcal')}
                      </p>
                      <p className={`figure text-[22px] leading-tight font-semibold ${toneTextClass(kcalBudget.tone)}`}>
                        {Math.round(kcalBudget.projectedTotal).toLocaleString('en-US')}
                        <span className="text-faint text-[12px] font-normal"> kcal</span>
                      </p>
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${tonePillClass(kcalBudget.tone)}`}
                    >
                      {kcalBudget.statusLabel}
                    </span>
                  </div>

                  <Meter
                    eatenFill={
                      kcalBudget.weeklyTarget.amount > 0
                        ? kcalBudget.eatenTotal / kcalBudget.weeklyTarget.amount
                        : 0
                    }
                    plannedFill={
                      kcalBudget.weeklyTarget.amount > 0
                        ? kcalBudget.projectedTotal / kcalBudget.weeklyTarget.amount
                        : 0
                    }
                    color={toneMeterColor(kcalBudget.tone)}
                    minMark={
                      kcalBudget.weeklyTarget.kind === 'range' &&
                      kcalBudget.weeklyTarget.min !== undefined &&
                      kcalBudget.weeklyTarget.amount > 0
                        ? kcalBudget.weeklyTarget.min / kcalBudget.weeklyTarget.amount
                        : undefined
                    }
                    className="h-2"
                  />

                  <div className="figure flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px]">
                    <span className="text-muted">
                      Remaining:{' '}
                      <strong className="text-ink">
                        {Math.round(kcalBudget.remainingFromToday).toLocaleString('en-US')} kcal
                      </strong>
                      {kcalBudget.futurePlanned > 0 && (
                        <span className="text-faint">
                          {' '}
                          ({Math.round(kcalBudget.projectedRemaining).toLocaleString('en-US')} after planned)
                        </span>
                      )}
                    </span>
                    {budget.remainingDays > 0 && (
                      <span className={`font-semibold ${toneTextClass(kcalBudget.tone)}`}>
                        Pace: {formatPaceLine(kcalBudget, budget.remainingDays)}
                      </span>
                    )}
                  </div>
                </div>
              ) : (
                <p className="text-faint text-xs">
                  Set a daily calorie goal in Settings to see your weekly budget and pace.
                </p>
              )}

              {macroBudgets.length > 0 && (
                <div className="grid grid-cols-2 gap-2">
                  {macroBudgets.map((m) => (
                    <div key={m.key} className="bg-surface space-y-1 rounded-xl px-2.5 py-2">
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-muted text-[11px] font-medium">{m.label}</span>
                        <span
                          className={`rounded-full px-1.5 py-0.5 text-[9px] font-medium ${tonePillClass(m.tone)}`}
                        >
                          {m.statusLabel}
                        </span>
                      </div>
                      <p className={`figure text-[14px] font-semibold ${toneTextClass(m.tone)}`}>
                        {Math.round(
                          budget.remainingDays > 0 ? m.spentSoFar : m.projectedTotal,
                        ).toLocaleString('en-US')}
                        <span className="text-faint text-[10px] font-normal">
                          {' '}
                          / {formatBudgetTarget(m.weeklyTarget, m.unit)}
                        </span>
                      </p>
                      <p className="figure text-faint text-[10px]">
                        {budget.remainingDays > 0
                          ? `Pace ${formatPaceLine(m, budget.remainingDays)}`
                          : `Left ${Math.round(m.projectedRemaining)} ${m.unit}`}
                      </p>
                      {budget.remainingDays > 0 && m.futurePlanned > 0 && (
                        <p className="figure text-faint text-[10px]">
                          +{Math.round(m.futurePlanned).toLocaleString('en-US')} {m.unit} planned
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              )}

              <AdaptiveExpenditureCard estimate={adaptive} compact />
            </div>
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
              const kcalTone = macroTone(planned ? kcalPlan : null, kcalGoal);
              const kcalMinMark =
                kcalGoal?.kind === 'range' &&
                kcalGoal.min !== undefined &&
                kcalScale > 0
                  ? kcalGoal.min / kcalScale
                  : undefined;

              const isPast = row.date < today;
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
                  val: isPast
                    ? row.kcal !== null
                      ? Math.round(row.kcal)
                      : null
                    : planned
                      ? Math.round(planned.kcal)
                      : null,
                  eaten: row.kcal !== null ? Math.round(row.kcal) : null,
                  unit: '',
                  goal: kcalGoal,
                  color: MACRO_META.kcal.color,
                },
                {
                  label: 'Fat',
                  val: isPast
                    ? row.fatG !== null
                      ? Math.round(row.fatG)
                      : null
                    : planned
                      ? Math.round(planned.fatG)
                      : null,
                  eaten: row.fatG !== null ? Math.round(row.fatG) : null,
                  unit: 'g',
                  goal: fatGoal,
                  color: MACRO_META.fatG.color,
                },
                {
                  label: 'Net C',
                  val: isPast
                    ? row.netCarbsG !== null
                      ? Math.round(row.netCarbsG)
                      : null
                    : planned
                      ? Math.round(planned.netCarbsG)
                      : null,
                  eaten: row.netCarbsG !== null ? Math.round(row.netCarbsG) : null,
                  unit: 'g',
                  goal: carbGoal,
                  color: MACRO_META.netCarbsG.color,
                },
                {
                  label: 'Pro',
                  val: isPast
                    ? row.proteinG !== null
                      ? Math.round(row.proteinG)
                      : null
                    : planned
                      ? Math.round(planned.proteinG)
                      : null,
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
                      color={
                        kcalTone === 'muted'
                          ? 'var(--color-mark)'
                          : toneMeterColor(kcalTone)
                      }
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
                                  tone === 'over'
                                    ? 'text-danger'
                                    : tone === 'ok'
                                      ? 'text-emerald-700 dark:text-emerald-300'
                                      : tone === 'under'
                                        ? 'text-amber-700 dark:text-amber-300'
                                        : 'text-muted'
                                }`}
                              >
                                {c.val !== null ? round(c.val, 0) : '—'}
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
