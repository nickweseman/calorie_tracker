import {
  addDays,
  kgToLb,
  lbToKg,
  originLabel,
  projectWeight,
  round,
  type WeightEntryResponse,
} from '@eats/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Button, Card, ErrorNote, StepperField } from './ui.tsx';
import { api, ApiError } from '../lib/api.ts';
import { humanDate } from '../lib/labels.ts';
import { keys, useProfile, WEIGHT_WINDOW_DAYS } from '../lib/queries.ts';

const AVERAGE_DAYS = 7;

/**
 * Weight, as the first card on Trends: the latest reading, the change over
 * the range the page is showing, the chart, the goal, and a field for
 * today's number.
 *
 * The chart follows the page's range. What is fetched does not: at least the
 * last WEIGHT_WINDOW_DAYS are always loaded, because the 7-day average needs
 * the week before the first day shown, and the projection to the goal should
 * not lurch about because you looked at a shorter range.
 */
export function WeightCard({
  from,
  to,
  today,
}: {
  from: string;
  to: string;
  today: string;
}) {
  const qc = useQueryClient();
  // The same key the app warms on start, whenever the range allows it.
  const fetchFrom = [from, addDays(today, -WEIGHT_WINDOW_DAYS)].sort()[0] as string;

  const weights = useQuery({
    queryKey: keys.weights(fetchFrom, today),
    queryFn: () => api.weights(fetchFrom, today),
    // Poll gently while visible so stepping on the Bluetooth scale shows up
    // on the phone within seconds without manually refreshing.
    refetchInterval: 15_000,
    refetchIntervalInBackground: false,
  });

  const profile = useProfile();
  const targetKg = profile.data?.targetWeightKg ?? null;
  const targetLb = targetKg === null ? null : kgToLb(targetKg);

  const all = useMemo(() => withTrend(weights.data ?? []), [weights.data]);
  const shown = all.filter((r) => r.measuredOn >= from && r.measuredOn <= to);

  // Straight off the readings rather than the plan: what the scale is
  // actually doing is the only thing that can date a goal.
  const recentRows = useMemo(
    () =>
      (weights.data ?? []).filter(
        (r) => r.measuredOn >= addDays(today, -WEIGHT_WINDOW_DAYS),
      ),
    [weights.data, today],
  );

  const projection = useMemo(() => {
    if (targetKg === null) return null;
    return projectWeight(recentRows, targetKg, today);
  }, [recentRows, targetKg, today]);

  const rateProbe = useMemo(() => {
    const anchor = targetKg ?? all.at(-1)?.weightKg ?? 0;
    return projectWeight(recentRows, anchor, today);
  }, [recentRows, targetKg, all, today]);

  const avg7dLb = useMemo(() => {
    const cutoff = addDays(today, -6);
    const slice = (weights.data ?? []).filter(
      (r) => r.measuredOn >= cutoff && r.measuredOn <= today,
    );
    if (slice.length === 0) return null;
    return kgToLb(slice.reduce((acc, r) => acc + r.weightKg, 0) / slice.length);
  }, [weights.data, today]);

  const latest = all.at(-1);
  const first = shown[0];
  const last = shown.at(-1);
  const changeLb =
    first && last && shown.length > 1 ? last.weightLb - first.weightLb : null;
  const weeklyRateLb =
    rateProbe.status !== 'insufficient' ? kgToLb(rateProbe.kgPerWeek) : null;
  const toGoalLb =
    latest && targetLb !== null ? round(latest.weightLb - targetLb, 1) : null;

  const changeColor = (() => {
    if (changeLb === null || Math.abs(changeLb) < 0.05) return 'text-muted';
    if (targetLb !== null && first) {
      const wantGain = targetLb > first.weightLb;
      const towardGoal = wantGain ? changeLb > 0 : changeLb < 0;
      return towardGoal ? 'text-accent' : 'text-fat';
    }
    return changeLb > 0 ? 'text-fat' : 'text-accent';
  })();

  return (
    <Card>
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <div>
          <div className="flex items-baseline gap-2">
            <p className="figure text-ink text-2xl font-medium">
              {latest ? round(latest.weightLb) : '–'}
              <span className="text-muted ml-1 text-sm font-normal">lb</span>
            </p>
            {(latest?.origin === 'scale' ||
              latest?.origin === 'vesync' ||
              latest?.origin === 'apple_health') && (
              <span className="bg-accent-soft text-accent rounded-full px-2 py-0.5 text-[11px] font-medium">
                {latest.origin === 'scale'
                  ? 'Scale'
                  : latest.origin === 'vesync'
                    ? 'VeSync'
                    : 'Apple Health'}
              </span>
            )}
          </div>
          <p className="text-faint text-xs">
            {latest
              ? `${
                  latest.origin === 'scale'
                    ? 'Synced'
                    : latest.origin === 'web'
                      ? 'Logged'
                      : `Via ${originLabel(latest.origin)}`
                } · ${humanDate(latest.measuredOn, today)}${
                  latest.measuredAt ? ` ${formatClock12h(latest.measuredAt)}` : ''
                }`
              : 'No weight logged yet'}
          </p>
        </div>
        {changeLb !== null && (
          <div className="text-right">
            <p className={`figure text-sm font-medium ${changeColor}`}>
              {changeLb > 0 ? '+' : ''}
              {round(changeLb)} lb
            </p>
            <p className="text-faint text-xs">over this range</p>
          </div>
        )}
      </div>

      {latest && (avg7dLb !== null || weeklyRateLb !== null || toGoalLb !== null) && (
        <div className="border-line mb-3 grid grid-cols-3 gap-2 border-y py-2.5 text-center">
          <div>
            <p className="figure text-ink text-sm font-medium">
              {avg7dLb !== null ? `${round(avg7dLb)} lb` : '–'}
            </p>
            <p className="text-faint text-[11px]">7-day avg</p>
          </div>
          <div>
            <p className="figure text-ink text-sm font-medium">
              {weeklyRateLb !== null
                ? `${weeklyRateLb > 0 ? '+' : ''}${round(weeklyRateLb, 2)} lb/wk`
                : '–'}
            </p>
            <p className="text-faint text-[11px]">30-day trend</p>
          </div>
          <div>
            <p className="figure text-ink text-sm font-medium">
              {toGoalLb === null
                ? '–'
                : Math.abs(toGoalLb) < 0.2
                  ? 'Reached'
                  : `${toGoalLb > 0 ? '' : '+'}${round(Math.abs(toGoalLb))} lb`}
            </p>
            <p className="text-faint text-[11px]">
              {toGoalLb === null
                ? 'goal'
                : Math.abs(toGoalLb) < 0.2
                  ? 'at goal'
                  : toGoalLb > 0
                    ? 'above goal'
                    : 'below goal'}
            </p>
          </div>
        </div>
      )}

      {weights.isError && <ErrorNote>Couldn't load your weight history.</ErrorNote>}

      {shown.length > 0 && (
        <>
          {/* The daily line is mostly water; the 7-day average is the
              signal, so it is the emphasised mark and the raw points recede. */}
          <div className="-ml-2 h-44 lg:h-64">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={shown} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
                <CartesianGrid stroke="var(--color-line)" vertical={false} />
                <XAxis
                  dataKey="measuredOn"
                  tickFormatter={shortDate}
                  tick={{ fill: 'var(--color-faint)', fontSize: 11 }}
                  axisLine={false}
                  tickLine={false}
                  minTickGap={28}
                />
                <YAxis
                  // Widened to include the goal, so its line is never drawn
                  // off the top or bottom of the plot.
                  domain={
                    targetLb === null
                      ? ['dataMin - 1', 'dataMax + 1']
                      : [
                          (min: number) => Math.min(min, targetLb) - 1,
                          (max: number) => Math.max(max, targetLb) + 1,
                        ]
                  }
                  tick={{ fill: 'var(--color-faint)', fontSize: 11 }}
                  axisLine={false}
                  tickLine={false}
                  width={38}
                  tickFormatter={(v: number) => String(Math.round(v))}
                />
                <Tooltip
                  wrapperStyle={{ pointerEvents: 'none', zIndex: 10 }}
                  contentStyle={{
                    background: 'var(--color-raised)',
                    border: '1px solid var(--color-line)',
                    borderRadius: 12,
                    fontSize: 13,
                    color: 'var(--color-ink)',
                  }}
                  labelFormatter={(label) => shortDate(String(label))}
                  formatter={(value, name) => [
                    `${round(Number(value))} lb`,
                    name === 'trendLb' ? '7-day average' : 'Measured',
                  ]}
                />
                {targetLb !== null && (
                  <ReferenceLine
                    y={targetLb}
                    stroke="var(--color-accent)"
                    strokeDasharray="5 4"
                    strokeWidth={2}
                  />
                )}
                <Line
                  type="monotone"
                  dataKey="weightLb"
                  stroke="var(--color-faint)"
                  strokeWidth={1}
                  dot={false}
                  isAnimationActive={false}
                />
                <Line
                  type="monotone"
                  dataKey="trendLb"
                  stroke="var(--color-accent)"
                  strokeWidth={2}
                  dot={false}
                  isAnimationActive={false}
                  connectNulls
                />
              </LineChart>
            </ResponsiveContainer>
          </div>

          <div className="text-faint mt-2 flex justify-center gap-4 text-[11px]">
            <span className="flex items-center gap-1.5">
              <span className="bg-accent inline-block h-0.5 w-4 rounded" aria-hidden />
              7-day average
            </span>
            <span className="flex items-center gap-1.5">
              <span className="bg-faint inline-block h-px w-4" aria-hidden />
              Measured
            </span>
            {targetLb !== null && (
              <span className="flex items-center gap-1.5">
                <span
                  className="border-accent inline-block w-4 border-t-2 border-dashed"
                  aria-hidden
                />
                Goal
              </span>
            )}
          </div>
        </>
      )}

      {targetLb !== null && weights.data && (
        <p className="text-muted mt-3 text-[13px]">
          <span className="text-ink font-medium">
            Goal <span className="figure">{round(targetLb)}</span> lb:
          </span>{' '}
          {projectionSentence(projection, weights.data.length)}
        </p>
      )}

      <ManualWeightForm
        weights={weights.data ?? []}
        latestLb={latest?.weightLb ?? null}
        onSaved={() => {
          void qc.invalidateQueries({ queryKey: ['weights'] });
          void qc.invalidateQueries({ queryKey: ['tdee'] });
        }}
        today={today}
      />

      <WeightHistoryList
        from={from}
        to={to}
        today={today}
        onDeleted={() => {
          void qc.invalidateQueries({ queryKey: ['weights'] });
          void qc.invalidateQueries({ queryKey: ['tdee'] });
        }}
      />
    </Card>
  );
}

function formatWeightTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

function WeightHistoryList({
  from,
  to,
  today,
  onDeleted,
}: {
  from: string;
  to: string;
  today: string;
  onDeleted: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [armedId, setArmedId] = useState<string | null>(null);

  const history = useQuery({
    queryKey: ['weights', 'all', from, to] as const,
    queryFn: () => api.weightsAll(from, to),
    refetchInterval: open ? 15_000 : false,
    refetchIntervalInBackground: false,
  });

  const del = useMutation({
    mutationFn: (id: string) => api.deleteWeightById(id),
    onSuccess: () => {
      setArmedId(null);
      onDeleted();
    },
  });

  const rows = history.data ?? [];
  if (rows.length === 0) return null;

  return (
    <div className="border-line mt-4 border-t pt-3">
      <button
        type="button"
        onClick={() => {
          setOpen((v) => !v);
          setArmedId(null);
        }}
        aria-expanded={open}
        className="text-muted flex w-full items-center justify-between text-left text-xs font-medium"
      >
        <span>
          Weigh-in history ({rows.length} {rows.length === 1 ? 'reading' : 'readings'})
        </span>
        <span className="text-accent text-[11px]">{open ? 'Hide' : 'Show'}</span>
      </button>

      {open && (
        <div className="mt-2 space-y-2">
          {del.error && (
            <ErrorNote>
              {del.error instanceof ApiError
                ? del.error.message
                : "Couldn't delete that weigh-in."}
            </ErrorNote>
          )}
          <p className="text-faint text-[11px]">
            Charts and averages use the lowest weigh-in of each day
            (Canonical). Deleting it promotes the next-lowest reading on that day.
          </p>
          <ul className="divide-line max-h-72 divide-y overflow-y-auto text-xs">
            {rows.map((r) => {
              const thatDay = rows.filter((x) => x.measuredOn === r.measuredOn).length;
              const hour = new Date(r.measuredAt).getHours();
              const id = r.id ?? `${r.measuredOn}:${r.measuredAt}`;
              const isArmed = armedId === id;
              return (
                <li
                  key={id}
                  className="flex items-center justify-between gap-2 py-2"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="figure text-ink font-semibold">
                        {round(r.weightLb, 1)} lb
                      </span>
                      <span className="bg-surface-2 text-muted rounded-full px-1.5 py-0.5 text-[10px]">
                        {r.origin === 'web' ? 'App' : originLabel(r.origin)}
                      </span>
                      {r.isCanonical && (
                        <span className="rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                          Canonical
                        </span>
                      )}
                    </div>
                    <p className="figure text-faint text-[11px]">
                      {humanDate(r.measuredOn, today)} · {formatWeightTime(r.measuredAt)}
                      {hour >= 5 && hour < 9 ? ' · Fasted window' : ''}
                      {r.isCanonical && thatDay > 1 ? ` · Lowest of ${thatDay} that day` : ''}
                    </p>
                  </div>
                  {r.id && (
                    <div className="flex shrink-0 items-center gap-1">
                      {isArmed ? (
                        <>
                          <button
                            type="button"
                            onClick={() => setArmedId(null)}
                            className="text-muted min-h-8 px-2 text-[11px]"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={del.isPending}
                            onClick={() => del.mutate(r.id!)}
                            className="bg-danger text-surface min-h-8 rounded-lg px-2.5 text-[11px] font-medium disabled:opacity-50"
                          >
                            Confirm
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setArmedId(id)}
                          className="text-faint active:text-danger min-h-8 px-2 text-[11px]"
                        >
                          Delete
                        </button>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

/**
 * Manual weight entry, inline with a changeable date (defaults to today; past
 * dates allowed, future dates blocked). Always appends a separate manual-origin
 * reading rather than overwriting scale readings (lowest-of-day canonical handles
 * multiples).
 */
function ManualWeightForm({
  today,
  weights,
  latestLb,
  onSaved,
}: {
  today: string;
  weights: WeightEntryResponse[];
  latestLb: number | null;
  onSaved: () => void;
}) {
  const [date, setDate] = useState(today);
  const [value, setValue] = useState('');
  const [confirmMsg, setConfirmMsg] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (vars: { measuredOn: string; weightLb: number }) =>
      api.addWeight({
        measuredOn: vars.measuredOn,
        weightKg: round(lbToKg(vars.weightLb), 4),
      }),
    onSuccess: () => {
      setValue('');
      setConfirmMsg(null);
      onSaved();
    },
  });

  const dateValid = /^\d{4}-\d{2}-\d{2}$/.test(date) && date <= today;
  const existingOnDate = useMemo(
    () => weights.find((r) => r.measuredOn === date) ?? null,
    [weights, date],
  );
  const existingOnDateLb = existingOnDate ? kgToLb(existingOnDate.weightKg) : null;
  const existingOnDateIsScale = existingOnDate?.origin === 'scale';

  const parsed = Number.parseFloat(value.replace(',', '.'));
  const kg = lbToKg(parsed);
  const valid = dateValid && Number.isFinite(parsed) && kg >= 20 && kg <= 400;
  const bigJump =
    valid && latestLb !== null && Math.abs(parsed - latestLb) > 5;

  return (
    <>
      <form
        className="border-line mt-4 space-y-2 border-t pt-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!valid) return;
          if (!confirmMsg && (existingOnDateIsScale || bigJump)) {
            const parts: string[] = [];
            if (existingOnDateIsScale && existingOnDateLb !== null) {
              parts.push(
                `${humanDate(date, today)} already has a scale reading (${round(existingOnDateLb)} lb). Saving adds a separate manual reading — charts use the lowest reading of the day.`,
              );
            }
            if (bigJump && latestLb !== null) {
              parts.push(
                `That's a ${round(Math.abs(parsed - latestLb), 1)} lb jump from ${round(latestLb)} lb.`,
              );
            }
            setConfirmMsg(`${parts.join(' ')} Tap Save again to confirm.`);
            return;
          }
          setConfirmMsg(null);
          save.mutate({ measuredOn: date, weightLb: parsed });
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor="manual-weight-date"
            className="text-muted shrink-0 text-[13px]"
          >
            Log weight
          </label>
          <input
            id="manual-weight-date"
            type="date"
            max={today}
            value={date}
            onChange={(e) => {
              setConfirmMsg(null);
              setDate(e.target.value || today);
            }}
            aria-label="Weight date"
            className="border-line bg-surface text-ink figure focus:border-accent min-h-9 rounded-lg border px-2.5 text-[13px] outline-none"
          />
        </div>
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1 lg:max-w-xs">
            <StepperField
              value={value}
              onChange={(next) => {
                setConfirmMsg(null);
                if (value === '' && latestLb !== null) {
                  const n = Number.parseFloat(next);
                  if (n === 0.2 || n === 50) {
                    setValue(String(round(latestLb + (n === 0.2 ? 0.2 : -0.2), 1)));
                    return;
                  }
                }
                setValue(next);
              }}
              step={0.2}
              min={50}
              max={700}
              dp={1}
              suffix="lb"
              ariaLabel="Weight in pounds"
              placeholder={
                existingOnDateLb !== null
                  ? String(round(existingOnDateLb))
                  : latestLb !== null
                    ? String(round(latestLb))
                    : 'lb'
              }
              invalid={value !== '' && !valid}
            />
          </div>
          <Button type="submit" disabled={!valid || save.isPending} className="shrink-0">
            {save.isPending ? 'Saving…' : 'Save'}
          </Button>
        </div>
      </form>
      {!dateValid && (
        <p className="mt-2">
          <ErrorNote>Choose today or a past date.</ErrorNote>
        </p>
      )}
      {confirmMsg && (
        <p className="mt-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-800 dark:text-amber-200">
          {confirmMsg}
        </p>
      )}
      {save.error instanceof ApiError && (
        <p className="mt-2">
          <ErrorNote>{save.error.message}</ErrorNote>
        </p>
      )}
    </>
  );
}

function projectionSentence(
  p: ReturnType<typeof projectWeight> | null,
  entries: number,
): string {
  if (!p || p.status === 'insufficient') {
    return entries === 0 ? 'log a few weights.' : 'need more data.';
  }

  const lbPerWeek = kgToLb(p.kgPerWeek);
  const rate = `${Math.abs(round(lbPerWeek, 2))} lb/week`;

  if (p.status === 'reached') return 'reached.';
  if (p.status === 'flat') return 'holding steady, no date yet.';
  if (p.status === 'wrong-way') {
    return `${lbPerWeek > 0 ? 'gaining' : 'losing'} ${rate} (30-day trend), heading away from it.`;
  }

  const days = p.daysToTarget ?? 0;
  if (days > 730) return `over two years at ${rate}.`;
  return `${shortDate(p.reachedOn as string)} at ${rate}, about ${humanSpan(days)} away.`;
}

function humanSpan(days: number): string {
  if (days < 14) return `${days} days`;
  if (days < 70) return `${Math.round(days / 7)} weeks`;
  return `${Math.round(days / 30.4)} months`;
}

/** Date-windowed 7-day trailing mean (calendar days [d-6, d], not last-7-entries). */
function withTrend(rows: WeightEntryResponse[]) {
  return rows.map((row) => {
    const start = addDays(row.measuredOn, -(AVERAGE_DAYS - 1));
    const window = rows.filter(
      (r) => r.measuredOn >= start && r.measuredOn <= row.measuredOn,
    );
    const trendKg =
      window.length >= 2
        ? window.reduce((a, r) => a + r.weightKg, 0) / window.length
        : null;
    return {
      ...row,
      weightLb: kgToLb(row.weightKg),
      trendLb: trendKg === null ? null : kgToLb(trendKg),
    };
  });
}

function formatClock12h(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

function shortDate(date: string): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, d).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
  });
}
