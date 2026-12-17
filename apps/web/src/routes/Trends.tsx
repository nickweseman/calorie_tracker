import {
  addDays,
  aggregateReportPeriods,
  computeLoggingStreaks,
  daysBetween,
  formatProgressSummary,
  kgToLb,
  NUTRIENTS,
  projectWeight,
  rankBestWorstDays,
  round,
  type DaySummaryResponse,
  type PeriodReport,
  type RankedDay,
} from '@eats/shared';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import {
  Area,
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { AdaptiveExpenditureCard } from '../components/AdaptiveExpenditureCard.tsx';
import { BiometricsCard } from '../components/BiometricsCard.tsx';
import { MACRO_META } from '../components/Macros.tsx';
import { Card, Empty, ErrorNote, Field, Spinner } from '../components/ui.tsx';
import { WeightCard } from '../components/WeightCard.tsx';
import { api } from '../lib/api.ts';
import { keys, useAdaptiveExpenditure, useMaintenance } from '../lib/queries.ts';
import { useToday } from '../lib/useToday.ts';

/** Past this many days, one bar per day is thinner than the gap between them. */
const BARS_UPTO = 45;

/**
 * The combined macro chart runs out of room three times sooner, because it
 * draws three bars per day rather than one. Single-macro charts use BARS_UPTO.
 */
const MACRO_BARS_UPTO = 12;

const PRESETS = [
  { label: '7 days', days: 7 },
  { label: '14 days', days: 14 },
  { label: '30 days', days: 30 },
  { label: '90 days', days: 90 },
] as const;

type MacroView = 'all' | 'fatG' | 'netCarbsG' | 'proteinG' | 'fiberG';
type ReportPeriod = 'daily' | 'weekly' | 'monthly';

const TRENDS_DAYS_KEY = 'bt.trends.days';
const TRENDS_FROM_KEY = 'bt.trends.customFrom';
const TRENDS_TO_KEY = 'bt.trends.customTo';

function loadTrendsDays(): number | 'custom' {
  try {
    const raw = sessionStorage.getItem(TRENDS_DAYS_KEY);
    if (raw === 'custom') return 'custom';
    const n = Number(raw);
    if (PRESETS.some((p) => p.days === n)) return n;
  } catch {
    // ignore storage errors
  }
  return 30;
}

function loadTrendsDate(key: string, fallback: string): string {
  try {
    const raw = sessionStorage.getItem(key);
    if (raw && /^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  } catch {
    // ignore storage errors
  }
  return fallback;
}

function copyTextFallback(text: string): boolean {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.top = '-9999px';
  ta.style.left = '-9999px';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  document.body.removeChild(ta);
  return ok;
}

export function Trends() {
  const navigate = useNavigate();
  const today = useToday();
  const [days, setDaysState] = useState<number | 'custom'>(loadTrendsDays);
  const [customFrom, setCustomFromState] = useState(() =>
    loadTrendsDate(TRENDS_FROM_KEY, addDays(today, -30)),
  );
  const [customTo, setCustomToState] = useState(() =>
    loadTrendsDate(TRENDS_TO_KEY, today),
  );
  const [macroView, setMacroView] = useState<MacroView>('all');
  const [reportPeriod, setReportPeriod] = useState<ReportPeriod>('weekly');
  const [shareNote, setShareNote] = useState<string | null>(null);

  const setDays = (next: number | 'custom') => {
    setDaysState(next);
    try {
      sessionStorage.setItem(TRENDS_DAYS_KEY, String(next));
    } catch {
      // ignore storage errors
    }
  };
  const setCustomFrom = (next: string) => {
    setCustomFromState(next);
    try {
      sessionStorage.setItem(TRENDS_FROM_KEY, next);
    } catch {
      // ignore storage errors
    }
  };
  const setCustomTo = (next: string) => {
    setCustomToState(next);
    try {
      sessionStorage.setItem(TRENDS_TO_KEY, next);
    } catch {
      // ignore storage errors
    }
  };

  // Dismiss any active Recharts tooltip when the user scrolls so tooltips never
  // stick over cards during scrolling.
  useEffect(() => {
    const dismissTooltips = () => {
      document.querySelectorAll('.recharts-wrapper').forEach((el) => {
        el.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));
      });
    };
    window.addEventListener('scroll', dismissTooltips, { passive: true });
    window.addEventListener('touchmove', dismissTooltips, { passive: true });
    return () => {
      window.removeEventListener('scroll', dismissTooltips);
      window.removeEventListener('touchmove', dismissTooltips);
    };
  }, []);

  const from = days === 'custom' ? customFrom : addDays(today, -(days - 1));
  const to = days === 'custom' ? customTo : today;
  const valid = from <= to;

  const summary = useQuery({
    queryKey: keys.summary(from, to),
    queryFn: () => api.summary(from, to),
    enabled: valid,
  });

  const weights = useQuery({
    queryKey: keys.weights(from, to),
    queryFn: () => api.weights(from, to),
    enabled: valid,
  });

  const healthMetrics = useQuery({
    queryKey: ['health-metrics', from, to] as const,
    queryFn: () => api.healthMetrics(from, to),
    enabled: valid,
  });

  const healthSummary = useMemo(() => {
    const list = healthMetrics.data ?? [];
    if (list.length === 0) return null;
    const avgOf = (type: string) => {
      const slice = list.filter((m) => m.type === type);
      if (slice.length === 0) return null;
      return slice.reduce((a, b) => a + b.value, 0) / slice.length;
    };
    return {
      count: list.length,
      avgSteps: avgOf('steps'),
      avgActiveKcal: avgOf('active_kcal'),
      avgSleepMin: avgOf('sleep_min'),
      avgRestingHr: avgOf('resting_hr'),
      workouts: list.filter((m) => m.type === 'workout').length,
    };
  }, [healthMetrics.data]);

  const maintenance = useMaintenance();
  const adaptive = useAdaptiveExpenditure(today);
  const rows = summary.data ?? [];
  // Phase 13 WS6: exclude partial today from averages, goal-hit counts, and
  // best/worst highlights ("through yesterday") so midday logs don't skew stats.
  const completedRows = useMemo(() => {
    const past = rows.filter((r) => r.date < today);
    return past.length > 0 ? past : rows;
  }, [rows, today]);
  const excludesToday = rows.some((r) => r.date === today) && completedRows.length < rows.length;
  const stats = useMemo(() => summarise(completedRows), [completedRows]);
  const streaks = useMemo(() => computeLoggingStreaks(rows, today), [rows, today]);
  const { best, worst } = useMemo(() => rankBestWorstDays(completedRows), [completedRows]);
  const weeklyReports = useMemo(() => aggregateReportPeriods(rows, 'week'), [rows]);
  const monthlyReports = useMemo(() => aggregateReportPeriods(rows, 'month'), [rows]);
  const loggedDaysNewest = useMemo(
    () => [...rows].filter((r) => r.kcal !== null).reverse(),
    [rows],
  );

  const span = daysBetween(from, to);
  const asBars = span <= BARS_UPTO;
  const macrosAsBars = macroView === 'all' ? span <= MACRO_BARS_UPTO : span <= BARS_UPTO;

  const handleShare = async () => {
    const latestW = weights.data?.at(-1);
    const text = formatProgressSummary({
      from,
      to,
      loggedDays: stats.logged,
      totalDays: rows.length,
      avgKcal: stats.avgKcal,
      avgFat: stats.avgFat,
      avgNetCarbs: stats.avgNetCarbs,
      avgCarbs: stats.avgCarbs,
      avgProtein: stats.avgProtein,
      avgFiber: stats.avgFiber,
      streaks,
      hits: stats.hits,
      latestWeightLb: latestW ? kgToLb(latestW.weightKg) : null,
    });
    try {
      if (navigator.share) {
        await navigator.share({ title: 'Body Tracker Progress', text });
        return;
      }
    } catch {
      // Fall back to clipboard if user cancels or share fails.
    }
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (!copied) {
      copied = copyTextFallback(text);
    }
    setShareNote(copied ? 'Copied progress summary' : 'Could not copy summary');
    window.setTimeout(() => setShareNote(null), 2500);
  };

  return (
    <>
      <div className="mb-4 flex items-center justify-between gap-2">
        <h1 className="text-ink text-lg font-medium">Trends</h1>
        {summary.data && stats.logged > 0 && (
          <button
            type="button"
            onClick={() => void handleShare()}
            className="border-line text-muted active:text-ink min-h-9 rounded-full border px-3.5 text-[12px] font-medium"
          >
            {shareNote ?? 'Share summary'}
          </button>
        )}
      </div>

      <div className="mb-4 flex flex-wrap gap-1.5">
        {PRESETS.map((p) => (
          <RangeButton
            key={p.days}
            active={days === p.days}
            onClick={() => setDays(p.days)}
          >
            {p.label}
          </RangeButton>
        ))}
        <RangeButton active={days === 'custom'} onClick={() => setDays('custom')}>
          Custom
        </RangeButton>
      </div>

      {days === 'custom' && (
        <Card className="mb-4">
          <div className="flex items-end gap-2">
            <div className="flex-1">
              <Field
                label="From"
                type="date"
                max={today}
                value={customFrom}
                onChange={(e) => setCustomFrom(e.target.value)}
              />
            </div>
            <div className="flex-1">
              <Field
                label="To"
                type="date"
                max={today}
                value={customTo}
                onChange={(e) => setCustomTo(e.target.value)}
                invalid={!valid}
              />
            </div>
          </div>
          {!valid && (
            <p className="mt-2">
              <ErrorNote>The first date has to come first.</ErrorNote>
            </p>
          )}
        </Card>
      )}

      {/* First, because it is the one with something to type: today's
          weight is a daily habit, the charts below are for looking back. */}
      {valid && (
        <div className="mb-6 space-y-4">
          <WeightCard from={from} to={to} today={today} />
          <AdaptiveExpenditureCard estimate={adaptive} />
          <BiometricsCard from={from} to={to} weights={weights.data ?? []} />
        </div>
      )}

      {valid && healthSummary && (
        <div className="mb-6">
          <Card>
            <div className="mb-2 flex items-baseline justify-between gap-2">
              <h2 className="text-ink text-sm font-semibold">Apple Health activity</h2>
              <span className="text-faint text-xs">daily avg in range</span>
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {healthSummary.avgSteps !== null && (
                <div>
                  <p className="figure text-ink text-lg font-medium">
                    {Math.round(healthSummary.avgSteps).toLocaleString('en-US')}
                  </p>
                  <p className="text-faint text-xs">steps / day</p>
                </div>
              )}
              {healthSummary.avgActiveKcal !== null && (
                <div>
                  <p className="figure text-ink text-lg font-medium">
                    {Math.round(healthSummary.avgActiveKcal).toLocaleString('en-US')}
                  </p>
                  <p className="text-faint text-xs">active kcal / day</p>
                </div>
              )}
              {healthSummary.avgSleepMin !== null && (
                <div>
                  <p className="figure text-ink text-lg font-medium">
                    {(healthSummary.avgSleepMin / 60).toFixed(1)}h
                  </p>
                  <p className="text-faint text-xs">sleep / night</p>
                </div>
              )}
              {healthSummary.avgRestingHr !== null && (
                <div>
                  <p className="figure text-ink text-lg font-medium">
                    {Math.round(healthSummary.avgRestingHr)} bpm
                  </p>
                  <p className="text-faint text-xs">resting HR</p>
                </div>
              )}
              {healthSummary.workouts > 0 && (
                <div>
                  <p className="figure text-ink text-lg font-medium">
                    {healthSummary.workouts}
                  </p>
                  <p className="text-faint text-xs">
                    workout{healthSummary.workouts === 1 ? '' : 's'}
                  </p>
                </div>
              )}
            </div>
          </Card>
        </div>
      )}

      {summary.isPending && valid && <Spinner />}
      {summary.isError && <ErrorNote>Couldn't load that range.</ErrorNote>}

      {summary.data && stats.logged === 0 && (
        <Empty title="Nothing logged in this range">
          Pick a longer range, or log a few days.
        </Empty>
      )}

      {summary.data && stats.logged > 0 && (
        <div className="space-y-6">
          {/* Side by side on a large screen, under the full-width weight chart. */}
          <div className="space-y-6 lg:grid lg:grid-cols-2 lg:gap-10 lg:space-y-0">
            <Card>
              {/* Averaged over days that were actually logged. Counting a blank
                  day as zero would quietly drag every number down. */}
              <div className="mb-4 flex items-baseline justify-between gap-3">
                <div>
                  <p className="figure text-ink text-2xl font-medium">
                    {stats.avgKcal.toLocaleString('en-US')}
                    <span className="text-muted ml-1 text-sm font-normal">kcal/day</span>
                  </p>
                  <p className="text-faint text-xs">
                    average over {stats.logged} logged{' '}
                    {stats.logged === 1 ? 'day' : 'days'}
                    {excludesToday ? ' (through yesterday)' : ''}
                    {stats.missing > 0 && ` · ${stats.missing} not logged`}
                  </p>
                  {(() => {
                    const effectiveTo = excludesToday ? addDays(today, -1) : to;
                    const wSlice = (weights.data ?? []).filter(
                      (w) => w.measuredOn >= from && w.measuredOn <= effectiveTo,
                    );
                    if (wSlice.length < 4 || stats.logged === 0) return null;
                    const firstW = wSlice[0]!;
                    const lastW = wSlice.at(-1)!;
                    const spanDays = Math.round(
                      (new Date(`${lastW.measuredOn}T00:00:00Z`).getTime() -
                        new Date(`${firstW.measuredOn}T00:00:00Z`).getTime()) /
                        86_400_000,
                    );
                    // Require at least 14 days so short-term water swings never
                    // produce noisy/contradictory weekly rates vs the 30-day trend.
                    if (spanDays < 14) return null;
                    const proj = projectWeight(wSlice, firstW.weightKg, effectiveTo);
                    if (proj.status === 'insufficient') return null;
                    const lbPerWk = kgToLb(proj.kgPerWeek);
                    const impliedDelta = Math.round((lbPerWk * 3500) / 7);
                    return (
                      <p className="text-muted figure mt-1 text-[11px]">
                        Weight trend ({spanDays}d): {lbPerWk >= 0 ? '+' : ''}
                        {round(lbPerWk, 2)} lb/wk · implied{' '}
                        {impliedDelta >= 0 ? `+${impliedDelta}` : impliedDelta} kcal/day
                      </p>
                    );
                  })()}
                </div>
              </div>

              <div className="-ml-2 h-52 lg:h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <IntakeChart rows={rows} asBars={asBars} />
                </ResponsiveContainer>
              </div>

              <Legend
                items={[
                  ...(stats.goalKcal
                    ? [{ label: 'Goal', color: 'var(--color-accent)', dashed: true }]
                    : []),
                  ...(maintenance
                    ? [
                        {
                          label: `Maintenance ~${Math.round(maintenance * 0.9)}–${Math.round(maintenance * 1.1)} kcal (Mifflin-St Jeor)`,
                          color: 'var(--color-faint)',
                          dashed: true,
                        },
                      ]
                    : []),
                ]}
              />
            </Card>

            <Card>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-ink text-[15px] font-medium">Macros</h2>
                <div
                  role="tablist"
                  aria-label="Macro chart metric"
                  className="bg-surface inline-flex rounded-full p-0.5 text-[11px]"
                >
                  {(
                    [
                      ['all', 'All'],
                      ['fatG', 'Fat'],
                      ['netCarbsG', 'Net c.'],
                      ['proteinG', 'Pro'],
                      ['fiberG', 'Fiber'],
                    ] as const
                  ).map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      role="tab"
                      aria-selected={macroView === k}
                      onClick={() => setMacroView(k)}
                      className={`min-h-7 rounded-full px-2.5 font-medium ${
                        macroView === k ? 'bg-raised text-ink shadow-sm' : 'text-muted'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <p className="text-muted mb-3 text-[13px]">
                Grams a day. Averages: {stats.avgFat} fat, {stats.avgNetCarbs} net carbs
                (tot {stats.avgCarbs}), {stats.avgProtein} protein
                {stats.avgFiber !== null ? `, ${stats.avgFiber} fiber` : ''}.
              </p>

              <div className="-ml-2 h-52 lg:h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <MacroChart
                    rows={rows}
                    asBars={macrosAsBars}
                    view={macroView}
                  />
                </ResponsiveContainer>
              </div>

              <Legend
                items={[
                  ...(macroView === 'all'
                    ? MACRO_KEYS.map((k) => ({
                        label: MACRO_META[k].label,
                        color: MACRO_META[k].color,
                      }))
                    : [
                        {
                          label: MACRO_META[macroView].label,
                          color: MACRO_META[macroView].color,
                        },
                      ]),
                  ...(stats.goal
                    ? [{ label: 'Goal', color: 'var(--color-faint)', dashed: true }]
                    : []),
                ]}
              />
            </Card>
          </div>

          <div className="space-y-6 lg:grid lg:grid-cols-2 lg:gap-10 lg:space-y-0">
            <Card>
              <h2 className="text-ink mb-3 text-[15px] font-medium">
                Streaks & highlights
              </h2>
              <dl className="bg-surface mb-4 grid grid-cols-3 gap-2 rounded-xl p-3 text-center">
                <div>
                  <dt className="text-faint text-[11px]">Current streak</dt>
                  <dd className="figure text-ink text-lg font-medium">
                    {streaks.current}
                    <span className="text-muted ml-0.5 text-xs font-normal">d</span>
                  </dd>
                </div>
                <div>
                  <dt className="text-faint text-[11px]">Best streak</dt>
                  <dd className="figure text-ink text-lg font-medium">
                    {streaks.longest}
                    <span className="text-muted ml-0.5 text-xs font-normal">d</span>
                  </dd>
                </div>
                <div>
                  <dt className="text-faint text-[11px]">Days logged</dt>
                  <dd className="figure text-ink text-lg font-medium">
                    {streaks.loggedDays}
                    <span className="text-faint text-xs font-normal">
                      /{streaks.totalDays}
                    </span>
                  </dd>
                </div>
              </dl>

              <div className="space-y-2">
                {best && (
                  <HighlightDayRow
                    badge="Best day"
                    tone="good"
                    day={best}
                    onOpen={() => navigate(best.date === today ? '/' : `/day/${best.date}`)}
                  />
                )}
                {worst && (
                  <HighlightDayRow
                    badge="Toughest day"
                    tone="muted"
                    day={worst}
                    onOpen={() =>
                      navigate(worst.date === today ? '/' : `/day/${worst.date}`)
                    }
                  />
                )}
              </div>
            </Card>

            {stats.hits.length > 0 && (
              <Card>
                <h2 className="text-ink mb-1 text-[15px] font-medium">Goals met</h2>
                <p className="text-muted mb-3 text-[13px]">
                  Days a limit was kept, a range hit, or a target reached, out of days
                  logged.
                </p>
                <dl className="nums space-y-1.5 text-[13px]">
                  {stats.hits.map((h) => {
                    const pct = Math.round((h.met / h.judged) * 100);
                    return (
                      <div key={h.key} className="flex items-center justify-between gap-2">
                        <dt className="text-muted">
                          {h.label}{' '}
                          <span className="text-faint">
                            {h.kind === 'range'
                              ? 'range'
                              : h.kind === 'limit'
                                ? 'limit'
                                : 'target'}
                          </span>
                        </dt>
                        <dd className="text-ink">
                          {h.met} of {h.judged}{' '}
                          <span className="text-faint text-xs">({pct}%)</span>
                        </dd>
                      </div>
                    );
                  })}
                </dl>
              </Card>
            )}
          </div>

          <Card>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-ink text-[15px] font-medium">Reports</h2>
              <div
                role="tablist"
                aria-label="Report period"
                className="bg-surface inline-flex rounded-full p-0.5 text-[12px]"
              >
                {(
                  [
                    ['daily', 'Daily'],
                    ['weekly', 'Weekly'],
                    ['monthly', 'Monthly'],
                  ] as const
                ).map(([p, label]) => (
                  <button
                    key={p}
                    type="button"
                    role="tab"
                    aria-selected={reportPeriod === p}
                    onClick={() => setReportPeriod(p)}
                    className={`min-h-8 rounded-full px-3 font-medium ${
                      reportPeriod === p ? 'bg-raised text-ink shadow-sm' : 'text-muted'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {reportPeriod === 'daily' && (
              <ul className="divide-line divide-y">
                {loggedDaysNewest.map((r) => {
                  let met = 0;
                  let judged = 0;
                  if (r.goal) {
                    for (const h of Object.values(r.goal.hit)) {
                      if (h === null || h === undefined) continue;
                      judged++;
                      if (h) met++;
                    }
                  }
                  return (
                    <li key={r.date}>
                      <button
                        type="button"
                        onClick={() =>
                          navigate(r.date === today ? '/' : `/day/${r.date}`)
                        }
                        className="active:bg-surface flex w-full items-center justify-between gap-3 py-2.5 text-left"
                      >
                        <div className="min-w-0">
                          <p className="text-ink text-[13px] font-medium">
                            {longDate(r.date)}
                          </p>
                          <p className="text-muted nums truncate text-[12px]">
                            {round(r.fatG ?? 0)}g fat · {round(r.netCarbsG ?? 0)}g net c. ·{' '}
                            {round(r.proteinG ?? 0)}g pro
                            {r.fiberG !== null ? ` · ${round(r.fiberG)}g fib` : ''}
                          </p>
                        </div>
                        <div className="shrink-0 text-right">
                          <p className="figure text-ink text-[13px] font-medium">
                            {Math.round(r.kcal ?? 0).toLocaleString('en-US')}{' '}
                            <span className="text-faint text-[11px] font-normal">kcal</span>
                          </p>
                          {judged > 0 && (
                            <p
                              className={`text-[11px] ${
                                met === judged ? 'text-lean' : 'text-faint'
                              }`}
                            >
                              {met}/{judged} goals
                            </p>
                          )}
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}

            {reportPeriod === 'weekly' && (
              <PeriodReportList
                reports={weeklyReports}
                formatLabel={(p) =>
                  `${shortDate(p.from)} – ${shortDate(p.to)}`
                }
              />
            )}

            {reportPeriod === 'monthly' && (
              <PeriodReportList
                reports={monthlyReports}
                formatLabel={(p) => monthLabel(p.key)}
              />
            )}
          </Card>
        </div>
      )}
    </>
  );
}

function HighlightDayRow({
  badge,
  tone,
  day,
  onOpen,
}: {
  badge: string;
  tone: 'good' | 'muted';
  day: RankedDay;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="bg-surface active:bg-raised flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left"
    >
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <span
            className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
              tone === 'good'
                ? 'bg-lean/15 text-lean'
                : 'bg-raised text-muted'
            }`}
          >
            {badge}
          </span>
          <span className="text-ink text-[13px] font-medium">
            {longDate(day.date)}
          </span>
        </div>
        <p className="text-muted nums mt-1 truncate text-[12px]">
          {day.kcal.toLocaleString('en-US')} kcal · {day.fatG}g fat · {day.netCarbsG}g
          net c. · {day.proteinG}g pro
          {day.fiberG !== null ? ` · ${day.fiberG}g fib` : ''}
        </p>
      </div>
      {day.goalsJudged > 0 && (
        <span className="text-faint nums shrink-0 text-[12px]">
          {day.goalsMet}/{day.goalsJudged}
        </span>
      )}
    </button>
  );
}

function PeriodReportList({
  reports,
  formatLabel,
}: {
  reports: PeriodReport[];
  formatLabel: (p: PeriodReport) => string;
}) {
  const nonEmpty = reports.filter((p) => p.loggedDays > 0);
  if (nonEmpty.length === 0) {
    return <p className="text-faint text-[13px]">No logged days in this range.</p>;
  }
  return (
    <ul className="divide-line divide-y">
      {nonEmpty.map((p) => {
        const pct =
          p.goalsJudged > 0 ? Math.round((p.goalsMet / p.goalsJudged) * 100) : null;
        return (
          <li key={p.key} className="py-3 first:pt-1 last:pb-1">
            <div className="flex items-baseline justify-between gap-2">
              <p className="text-ink text-[13px] font-medium">{formatLabel(p)}</p>
              <p className="text-faint nums text-[11px]">
                {p.loggedDays}/{p.daysInRange} logged
                {pct !== null ? ` · ${pct}% goals` : ''}
              </p>
            </div>
            <p className="text-ink nums mt-1 text-[13px]">
              <span className="text-faint text-[11px]">Avg/day </span>
              {p.averages.kcal.toLocaleString('en-US')} kcal · {p.averages.fatG}g fat ·{' '}
              {p.averages.netCarbsG}g net c. · {p.averages.proteinG}g pro
              {p.averages.fiberG !== null ? ` · ${p.averages.fiberG}g fib` : ''}
            </p>
            <p className="text-faint nums mt-0.5 text-[11px]">
              Total {p.totals.kcal.toLocaleString('en-US')} kcal · {p.totals.fatG}g fat ·{' '}
              {p.totals.netCarbsG}g net c. · {p.totals.proteinG}g pro
              {p.totals.fiberG !== null ? ` · ${p.totals.fiberG}g fib` : ''}
            </p>
          </li>
        );
      })}
    </ul>
  );
}

/* ------------------------------------------------------------- charts --- */

const grid = <CartesianGrid stroke="var(--color-line)" vertical={false} />;

/** Drawn at once: animating SVG paths is what made changing range stutter. */
const still = { isAnimationActive: false } as const;

const axis = {
  tick: { fill: 'var(--color-faint)', fontSize: 11 },
  axisLine: false,
  tickLine: false,
} as const;

const tooltip = {
  wrapperStyle: { pointerEvents: 'none', zIndex: 10 },
  contentStyle: {
    background: 'var(--color-raised)',
    border: '1px solid var(--color-line)',
    borderRadius: 12,
    fontSize: 13,
    color: 'var(--color-ink)',
  },
} as const;

function IntakeChart({
  rows,
  asBars,
}: {
  rows: DaySummaryResponse[];
  asBars: boolean;
}) {
  const goalTarget =
    rows.findLast((r) => r.goal?.targets.kcal)?.goal?.targets.kcal ?? null;
  const goal = goalTarget?.amount ?? null;
  const goalMin = goalTarget?.kind === 'range' ? (goalTarget.min ?? null) : null;
  const maintenance = useMaintenance();

  const marks = (
    <>
      {grid}
      <XAxis dataKey="date" tickFormatter={shortDate} minTickGap={24} {...axis} />
      {/* The scale has to reach the lines drawn on it, or a maintenance line
          above every bar is simply clipped away and never seen. */}
      <YAxis
        width={40}
        domain={[
          0,
          (max: number) => Math.ceil(Math.max(max, goal ?? 0, maintenance ?? 0) * 1.05),
        ]}
        {...axis}
      />
      <Tooltip
        {...tooltip}
        labelFormatter={(d) => longDate(String(d))}
        formatter={(v) => [`${Math.round(Number(v))} kcal`, 'Eaten']}
      />
      {maintenance !== null && (
        <>
          <ReferenceArea
            y1={Math.round(maintenance * 0.9)}
            y2={Math.round(maintenance * 1.1)}
            fill="var(--color-faint)"
            fillOpacity={0.09}
            ifOverflow="extendDomain"
          />
          <ReferenceLine
            y={maintenance}
            stroke="var(--color-faint)"
            strokeDasharray="4 4"
          />
        </>
      )}
      {goalMin !== null && goal !== null ? (
        <>
          <ReferenceArea
            y1={goalMin}
            y2={goal}
            fill="var(--color-lean)"
            fillOpacity={0.14}
            strokeOpacity={0}
          />
          <ReferenceLine
            y={goalMin}
            stroke="var(--color-lean)"
            strokeDasharray="4 4"
            strokeWidth={1.5}
          />
          <ReferenceLine
            y={goal}
            stroke="var(--color-lean)"
            strokeDasharray="4 4"
            strokeWidth={1.5}
          />
        </>
      ) : (
        goal !== null && (
          <ReferenceLine
            y={goal}
            stroke="var(--color-accent)"
            strokeDasharray="5 4"
            strokeWidth={2}
          />
        )
      )}
    </>
  );

  return asBars ? (
    <BarChart data={rows} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
      {marks}
      <Bar dataKey="kcal" fill="var(--color-mark)" radius={[4, 4, 0, 0]} {...still} />
    </BarChart>
  ) : (
    <ComposedChart data={rows} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
      {marks}
      {/* connectNulls off: a day with nothing logged is a gap, not a line
          drawn straight across it. The shaded area under it is what makes
          a long range read as an amount rather than a wire. */}
      <Area
        type="monotone"
        dataKey="kcal"
        stroke="var(--color-mark)"
        strokeWidth={2}
        fill="var(--color-mark)"
        fillOpacity={0.18}
        dot={false}
        {...still}
      />
    </ComposedChart>
  );
}

const MACRO_KEYS = ['fatG', 'netCarbsG', 'proteinG'] as const;
const ALL_CHART_MACRO_KEYS = ['fatG', 'netCarbsG', 'proteinG', 'fiberG'] as const;
type ChartMacroKey = (typeof ALL_CHART_MACRO_KEYS)[number];

const targetKey = (k: ChartMacroKey) =>
  k === 'netCarbsG'
    ? ('netCarbsTarget' as const)
    : k === 'fiberG'
      ? ('fiberTarget' as const)
      : (`${k.slice(0, -1)}Target` as const);

function MacroChart({
  rows,
  asBars,
  view,
}: {
  rows: DaySummaryResponse[];
  asBars: boolean;
  view: MacroView;
}) {
  const keysToShow: readonly ChartMacroKey[] = view === 'all' ? MACRO_KEYS : [view];
  const data = rows.map((r) => ({
    ...r,
    fatTarget: r.goal?.targets.fatG?.amount ?? null,
    netCarbsTarget:
      r.goal?.targets.netCarbsG?.amount ?? r.goal?.targets.carbsG?.amount ?? null,
    proteinTarget: r.goal?.targets.proteinG?.amount ?? null,
    fiberTarget: r.goal?.targets.fiberG?.amount ?? null,
  }));

  const nameOf = (key: string) => {
    const eaten = ALL_CHART_MACRO_KEYS.find((k) => k === key);
    if (eaten) return MACRO_META[eaten].label;
    const target = ALL_CHART_MACRO_KEYS.find((k) => targetKey(k) === key);
    return target ? `${MACRO_META[target].label} goal` : key;
  };

  return (
    <ComposedChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
      {grid}
      <XAxis dataKey="date" tickFormatter={shortDate} minTickGap={24} {...axis} />
      <YAxis width={40} {...axis} />
      <Tooltip
        {...tooltip}
        labelFormatter={(d) => longDate(String(d))}
        formatter={(v, name) => [`${round(Number(v))} g`, nameOf(String(name))]}
      />
      {keysToShow.map((k) =>
        asBars ? (
          <Bar
            key={k}
            dataKey={k}
            fill={MACRO_META[k].color}
            radius={[3, 3, 0, 0]}
            {...still}
          />
        ) : (
          <Line
            key={k}
            type="monotone"
            dataKey={k}
            stroke={MACRO_META[k].color}
            strokeWidth={2}
            dot={false}
            {...still}
          />
        ),
      )}
      {keysToShow.map((k) => (
        <Line
          key={targetKey(k)}
          type="stepAfter"
          dataKey={targetKey(k)}
          stroke={MACRO_META[k].color}
          strokeWidth={1.5}
          strokeDasharray="5 4"
          dot={false}
          activeDot={false}
          isAnimationActive={false}
        />
      ))}
    </ComposedChart>
  );
}

/* -------------------------------------------------------------- parts --- */

function RangeButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`min-h-11 rounded-full border-2 px-4 text-[13px] font-medium ${
        active ? 'border-accent bg-accent-soft text-accent' : 'border-line text-muted'
      }`}
    >
      {children}
    </button>
  );
}

/** Identity is never colour alone, so every series is named here too. */
function Legend({
  items,
}: {
  items: { label: string; color: string; dashed?: boolean }[];
}) {
  if (items.length === 0) return null;
  return (
    <div className="text-faint mt-3 flex flex-wrap justify-center gap-4 text-[11px]">
      {items.map((i) => (
        <span key={i.label} className="flex items-center gap-1.5">
          <span
            aria-hidden
            className={
              i.dashed
                ? 'inline-block w-4 border-t-2 border-dashed'
                : 'inline-block h-0.5 w-4 rounded'
            }
            style={i.dashed ? { borderColor: i.color } : { background: i.color }}
          />
          {i.label}
        </span>
      ))}
    </div>
  );
}

/** Averages over logged days only; a blank day is absent data, not a zero. */
function summarise(rows: DaySummaryResponse[]) {
  const logged = rows.filter((r) => r.kcal !== null);
  const mean = (pick: (r: DaySummaryResponse) => number | null) =>
    logged.length === 0
      ? 0
      : logged.reduce((a, r) => a + (pick(r) ?? 0), 0) / logged.length;
  const fiberDays = logged.filter((r) => r.fiberG !== null);
  const avgFiber =
    fiberDays.length === 0
      ? null
      : round(
          fiberDays.reduce((a, r) => a + (r.fiberG ?? 0), 0) / fiberDays.length,
        );

  return {
    logged: logged.length,
    missing: rows.length - logged.length,
    avgKcal: Math.round(mean((r) => r.kcal)),
    avgFat: round(mean((r) => r.fatG)),
    avgCarbs: round(mean((r) => r.carbsG)),
    avgNetCarbs: round(mean((r) => r.netCarbsG)),
    avgProtein: round(mean((r) => r.proteinG)),
    avgFiber,
    goalKcal:
      rows.findLast((r) => r.goal?.targets.kcal)?.goal?.targets.kcal?.amount ?? null,
    /** The most recent goal in the range: the one the averages answer to. */
    goal: rows.findLast((r) => r.goal)?.goal ?? null,
    hits: goalHitCounts(rows),
  };
}

/**
 * For each nutrient with a goal on some day of the range, on how many days
 * it was met out of the days it could be judged (logged, and the nutrient
 * known), in canonical order.
 */
function goalHitCounts(rows: DaySummaryResponse[]) {
  return NUTRIENTS.flatMap((n) => {
    let met = 0;
    let judged = 0;
    let kind: 'target' | 'limit' | 'range' | null = null;
    for (const r of rows) {
      const hit = r.goal?.hit[n.key];
      if (r.goal?.targets[n.key]) kind = r.goal.targets[n.key]!.kind;
      if (hit === null || hit === undefined) continue;
      judged++;
      if (hit) met++;
    }
    return judged > 0 && kind
      ? [{ key: n.key, label: n.label, kind, met, judged }]
      : [];
  });
}

function shortDate(date: string): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, d).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
  });
}

function longDate(date: string): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, d).toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
}

function monthLabel(ym: string): string {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  return new Date(y, m - 1, 1).toLocaleDateString(undefined, {
    month: 'long',
    year: 'numeric',
  });
}
