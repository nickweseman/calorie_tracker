import {
  addDays,
  daysBetween,
  NUTRIENTS,
  round,
  type DaySummaryResponse,
} from '@eats/shared';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import {
  Area,
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { MACRO_META } from '../components/Macros.tsx';
import { Card, Empty, ErrorNote, Field, Spinner } from '../components/ui.tsx';
import { WeightCard } from '../components/WeightCard.tsx';
import { api } from '../lib/api.ts';
import { keys, useMaintenance } from '../lib/queries.ts';
import { useToday } from '../lib/useToday.ts';

/** Past this many days, one bar per day is thinner than the gap between them. */
const BARS_UPTO = 45;

/**
 * The macro chart runs out of room three times sooner, because it draws three
 * bars per day rather than one.
 *
 * On a phone the plot is about 270px. Allowing for the gap between days that
 * leaves roughly 215px of bar: at twelve days that is 6px each, and at thirty
 * it is under 3px -- narrower than the gaps around it, which reads as noise
 * rather than as three series. Beyond this it becomes lines.
 */
const MACRO_BARS_UPTO = 12;

const PRESETS = [
  { label: '7 days', days: 7 },
  { label: '30 days', days: 30 },
  { label: '90 days', days: 90 },
] as const;

export function Trends() {
  const today = useToday();
  const [days, setDays] = useState<number | 'custom'>(30);
  const [customFrom, setCustomFrom] = useState(addDays(today, -30));
  const [customTo, setCustomTo] = useState(today);

  const from = days === 'custom' ? customFrom : addDays(today, -(days - 1));
  const to = days === 'custom' ? customTo : today;
  const valid = from <= to;

  const summary = useQuery({
    queryKey: keys.summary(from, to),
    queryFn: () => api.summary(from, to),
    enabled: valid,
  });

  const maintenance = useMaintenance();
  const rows = summary.data ?? [];
  const stats = useMemo(() => summarise(rows), [rows]);
  const span = daysBetween(from, to);
  const asBars = span <= BARS_UPTO;
  const macrosAsBars = span <= MACRO_BARS_UPTO;

  return (
    <>
      <h1 className="text-ink mb-4 text-lg font-medium">Trends</h1>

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
        <div className="mb-6">
          <WeightCard from={from} to={to} today={today} />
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
        // Side by side on a large screen, under the full-width weight chart.
        <div className="space-y-6 lg:grid lg:grid-cols-2 lg:gap-10 lg:space-y-0">
          <Card>
            {/* Averaged over days that were actually logged. Counting a blank
                day as zero would quietly drag every number down. */}
            <div className="mb-4 flex items-baseline justify-between gap-3">
              <div>
                <p className="figure text-ink text-2xl font-medium">
                  {stats.avgKcal}
                  <span className="text-muted ml-1 text-sm font-normal">kcal/day</span>
                </p>
                <p className="text-faint text-xs">
                  average over {stats.logged} logged{' '}
                  {stats.logged === 1 ? 'day' : 'days'}
                  {stats.missing > 0 && ` · ${stats.missing} not logged`}
                </p>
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
                        label: 'Maintenance',
                        color: 'var(--color-faint)',
                        dashed: true,
                      },
                    ]
                  : []),
              ]}
            />
          </Card>

          <Card>
            <h2 className="text-ink mb-1 text-[15px]">Macros</h2>
            <p className="text-muted mb-3 text-[13px]">
              Grams a day. Averages: {stats.avgFat} fat, {stats.avgNetCarbs} net carbs (tot{' '}
              {stats.avgCarbs}), {stats.avgProtein} protein
              {stats.goal &&
                ` — goals ${MACRO_KEYS.map((k) => {
                  const t =
                    k === 'netCarbsG'
                      ? (stats.goal?.targets.netCarbsG ?? stats.goal?.targets.carbsG)
                      : stats.goal?.targets[k];
                  return t
                    ? t.kind === 'range' && t.min !== undefined
                      ? `${round(t.min)}–${round(t.amount)}`
                      : `${t.kind === 'limit' ? '≤' : '≥'} ${round(t.amount)}`
                    : '–';
                }).join(', ')}`}
              .
            </p>
            <div className="-ml-2 h-52 lg:h-64">
              <ResponsiveContainer width="100%" height="100%">
                <MacroChart rows={rows} asBars={macrosAsBars} />
              </ResponsiveContainer>
            </div>
            <Legend
              items={[
                ...MACRO_KEYS.map((k) => ({
                  label: MACRO_META[k].label,
                  color: MACRO_META[k].color,
                })),
                ...(stats.goal
                  ? [{ label: 'Target', color: 'var(--color-faint)', dashed: true }]
                  : []),
              ]}
            />
          </Card>

          {stats.hits.length > 0 && (
            <Card>
              <h2 className="text-ink mb-1 text-[15px]">Goals met</h2>
              <p className="text-muted mb-3 text-[13px]">
                Days a limit was kept or a target reached, out of the days logged.
              </p>
              <dl className="nums space-y-1 text-[13px]">
                {stats.hits.map((h) => (
                  <div key={h.key} className="flex justify-between">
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
                      {h.met} of {h.judged} {h.judged === 1 ? 'day' : 'days'}
                    </dd>
                  </div>
                ))}
              </dl>
            </Card>
          )}
        </div>
      )}
    </>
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
  const goal =
    rows.find((r) => r.goal?.targets.kcal)?.goal?.targets.kcal?.amount ?? null;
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
        <ReferenceLine
          y={maintenance}
          stroke="var(--color-faint)"
          strokeDasharray="4 4"
        />
      )}
      {goal !== null && (
        <ReferenceLine
          y={goal}
          stroke="var(--color-accent)"
          strokeDasharray="5 4"
          strokeWidth={2}
        />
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
type MacroKey = (typeof MACRO_KEYS)[number];

/** "fatG" -> "fatTarget": the day's target for that macro. */
const targetKey = (k: MacroKey) =>
  k === 'netCarbsG' ? ('netCarbsTarget' as const) : (`${k.slice(0, -1)}Target` as const);

/**
 * Grams of each macro a day, with each one's target as a dashed line in the
 * same colour.
 *
 * The target is drawn per day rather than as one flat line, because goals
 * change on a date: a range that spans a change shows the step where it
 * happened, and a day before any goal was set shows none.
 */
function MacroChart({ rows, asBars }: { rows: DaySummaryResponse[]; asBars: boolean }) {
  const data = rows.map((r) => ({
    ...r,
    fatTarget: r.goal?.targets.fatG?.amount ?? null,
    netCarbsTarget:
      r.goal?.targets.netCarbsG?.amount ?? r.goal?.targets.carbsG?.amount ?? null,
    proteinTarget: r.goal?.targets.proteinG?.amount ?? null,
  }));

  const nameOf = (key: string) => {
    const eaten = MACRO_KEYS.find((k) => k === key);
    if (eaten) return MACRO_META[eaten].label;
    const target = MACRO_KEYS.find((k) => targetKey(k) === key);
    return target ? `${MACRO_META[target].label} target` : key;
  };

  return (
    // Composed rather than a plain bar chart, because the targets are lines
    // drawn over the bars.
    <ComposedChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
      {grid}
      <XAxis dataKey="date" tickFormatter={shortDate} minTickGap={24} {...axis} />
      {/* The targets are series on this chart, so the scale already
          reaches them and none is clipped off the top. */}
      <YAxis width={40} {...axis} />
      <Tooltip
        {...tooltip}
        labelFormatter={(d) => longDate(String(d))}
        formatter={(v, name) => [`${round(Number(v))} g`, nameOf(String(name))]}
      />
      {MACRO_KEYS.map((k) =>
        asBars ? (
          <Bar
            key={k}
            dataKey={k}
            fill={MACRO_META[k].color}
            radius={[2, 2, 0, 0]}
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
      {MACRO_KEYS.map((k) => (
        <Line
          key={targetKey(k)}
          // A step, not a slope: a target holds until the day it changes.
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

  return {
    logged: logged.length,
    missing: rows.length - logged.length,
    avgKcal: Math.round(mean((r) => r.kcal)),
    avgFat: round(mean((r) => r.fatG)),
    avgCarbs: round(mean((r) => r.carbsG)),
    avgNetCarbs: round(mean((r) => r.netCarbsG)),
    avgProtein: round(mean((r) => r.proteinG)),
    goalKcal:
      rows.find((r) => r.goal?.targets.kcal)?.goal?.targets.kcal?.amount ?? null,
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
