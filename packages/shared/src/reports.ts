import { addDays, weekStart } from './days.ts';
import { round } from './nutrients.ts';
import type { DaySummaryResponse } from './schemas.ts';

export interface LoggingStreaks {
  /** Consecutive logged days ending at the latest day (or yesterday if today is unlogged). */
  current: number;
  /** Longest consecutive run of logged days in the range. */
  longest: number;
  loggedDays: number;
  totalDays: number;
}

/**
 * Compute current and longest logging streaks over an ordered range of day
 * summaries. A day counts as logged when `kcal !== null`.
 *
 * When `today` is the final day in `rows` and has not been logged yet (e.g.
 * early morning before breakfast), `current` checks backward from yesterday so
 * an active streak isn't prematurely shown as 0.
 */
export function computeLoggingStreaks(
  rows: readonly DaySummaryResponse[],
  today?: string,
): LoggingStreaks {
  if (rows.length === 0) {
    return { current: 0, longest: 0, loggedDays: 0, totalDays: 0 };
  }
  const sorted = [...rows].sort((a, b) => a.date.localeCompare(b.date));
  let loggedDays = 0;
  let longest = 0;
  let run = 0;

  for (let i = 0; i < sorted.length; i++) {
    const r = sorted[i]!;
    const contiguous = i === 0 || addDays(sorted[i - 1]!.date, 1) === r.date;
    if (r.kcal !== null) {
      loggedDays++;
      run = contiguous ? run + 1 : 1;
      if (run > longest) longest = run;
    } else {
      run = 0;
    }
  }

  let endIdx = sorted.length - 1;
  if (
    today &&
    sorted[endIdx]!.date === today &&
    sorted[endIdx]!.kcal === null &&
    endIdx > 0
  ) {
    endIdx--;
  }

  let current = 0;
  for (let i = endIdx; i >= 0; i--) {
    const r = sorted[i]!;
    if (r.kcal === null) break;
    if (i < endIdx && addDays(r.date, 1) !== sorted[i + 1]!.date) break;
    current++;
  }

  return { current, longest, loggedDays, totalDays: sorted.length };
}

export interface RankedDay {
  date: string;
  kcal: number;
  fatG: number;
  carbsG: number;
  netCarbsG: number;
  proteinG: number;
  fiberG: number | null;
  goalsMet: number;
  goalsJudged: number;
  /** Relative distance from calorie goal (0 = exact/in-range). */
  kcalErrorPct: number | null;
}

function kcalDistancePct(row: DaySummaryResponse): number | null {
  const kcal = row.kcal;
  const target = row.goal?.targets.kcal;
  if (kcal === null || !target) return null;
  if (target.kind === 'range' && target.min !== undefined) {
    if (kcal >= target.min && kcal <= target.amount) {
      const mid = (target.min + target.amount) / 2;
      return Math.abs(kcal - mid) / Math.max(mid, 1) * 0.1;
    }
    const edge = kcal < target.min ? target.min : target.amount;
    return Math.abs(kcal - edge) / Math.max(edge, 1);
  }
  if (target.kind === 'limit') {
    if (kcal <= target.amount) {
      return ((target.amount - kcal) / Math.max(target.amount, 1)) * 0.25;
    }
    return (kcal - target.amount) / Math.max(target.amount, 1);
  }
  // target
  if (kcal >= target.amount) return 0;
  return (target.amount - kcal) / Math.max(target.amount, 1);
}

function toRankedDay(r: DaySummaryResponse): RankedDay {
  let goalsMet = 0;
  let goalsJudged = 0;
  if (r.goal) {
    for (const hit of Object.values(r.goal.hit)) {
      if (hit === null || hit === undefined) continue;
      goalsJudged++;
      if (hit) goalsMet++;
    }
  }
  return {
    date: r.date,
    kcal: Math.round(r.kcal ?? 0),
    fatG: round(r.fatG ?? 0),
    carbsG: round(r.carbsG ?? 0),
    netCarbsG: round(r.netCarbsG ?? 0),
    proteinG: round(r.proteinG ?? 0),
    fiberG: r.fiberG === null ? null : round(r.fiberG),
    goalsMet,
    goalsJudged,
    kcalErrorPct: kcalDistancePct(r),
  };
}

/**
 * Identify the best and worst logged days in a range, ranked primarily by
 * goal-adherence ratio (`goalsMet / goalsJudged`) and secondarily by closeness
 * to the calorie goal. Returns `worst: null` when fewer than 2 days are logged.
 */
export function rankBestWorstDays(
  rows: readonly DaySummaryResponse[],
): { best: RankedDay | null; worst: RankedDay | null } {
  const logged = rows.filter((r) => r.kcal !== null).map(toRankedDay);
  if (logged.length === 0) return { best: null, worst: null };
  if (logged.length === 1) return { best: logged[0]!, worst: null };

  const compare = (a: RankedDay, b: RankedDay) => {
    const rateA = a.goalsJudged > 0 ? a.goalsMet / a.goalsJudged : -1;
    const rateB = b.goalsJudged > 0 ? b.goalsMet / b.goalsJudged : -1;
    if (rateA !== rateB) return rateB - rateA; // higher goal hit rate is better
    const errA = a.kcalErrorPct ?? Number.POSITIVE_INFINITY;
    const errB = b.kcalErrorPct ?? Number.POSITIVE_INFINITY;
    if (errA !== errB) return errA - errB; // smaller calorie error is better
    return b.date.localeCompare(a.date); // tie-break: more recent
  };

  const sorted = [...logged].sort(compare);
  return { best: sorted[0]!, worst: sorted[sorted.length - 1]! };
}

export interface PeriodReport {
  /** Week start YYYY-MM-DD (Sunday) or month YYYY-MM. */
  key: string;
  from: string;
  to: string;
  daysInRange: number;
  loggedDays: number;
  totals: {
    kcal: number;
    fatG: number;
    carbsG: number;
    netCarbsG: number;
    proteinG: number;
    fiberG: number | null;
  };
  averages: {
    kcal: number;
    fatG: number;
    carbsG: number;
    netCarbsG: number;
    proteinG: number;
    fiberG: number | null;
  };
  goalsMet: number;
  goalsJudged: number;
  /** Days where every judged goal was met. */
  perfectDays: number;
}

/**
 * Group day summaries into Sun–Sat weeks or calendar months, newest first.
 * Averages are computed strictly over logged days so blank days never drag
 * averages down.
 */
export function aggregateReportPeriods(
  rows: readonly DaySummaryResponse[],
  period: 'week' | 'month',
): PeriodReport[] {
  const groups = new Map<string, DaySummaryResponse[]>();
  for (const r of rows) {
    const key = period === 'week' ? weekStart(r.date) : r.date.slice(0, 7);
    const list = groups.get(key);
    if (list) list.push(r);
    else groups.set(key, [r]);
  }

  const reports: PeriodReport[] = [];
  for (const [key, list] of groups) {
    const sorted = [...list].sort((a, b) => a.date.localeCompare(b.date));
    const logged = sorted.filter((r) => r.kcal !== null);
    const n = logged.length;

    const sum = (pick: (r: DaySummaryResponse) => number | null) =>
      logged.reduce((a, r) => a + (pick(r) ?? 0), 0);

    const fiberKnown = logged.filter((r) => r.fiberG !== null);
    const fiberSum =
      fiberKnown.length > 0
        ? fiberKnown.reduce((a, r) => a + (r.fiberG ?? 0), 0)
        : null;

    let goalsMet = 0;
    let goalsJudged = 0;
    let perfectDays = 0;
    for (const r of logged) {
      if (!r.goal) continue;
      let dayMet = 0;
      let dayJudged = 0;
      for (const hit of Object.values(r.goal.hit)) {
        if (hit === null || hit === undefined) continue;
        dayJudged++;
        if (hit) dayMet++;
      }
      goalsMet += dayMet;
      goalsJudged += dayJudged;
      if (dayJudged > 0 && dayMet === dayJudged) perfectDays++;
    }

    const totalKcal = Math.round(sum((r) => r.kcal));
    const totalFat = round(sum((r) => r.fatG));
    const totalCarbs = round(sum((r) => r.carbsG));
    const totalNetCarbs = round(sum((r) => r.netCarbsG));
    const totalProtein = round(sum((r) => r.proteinG));

    reports.push({
      key,
      from: sorted[0]!.date,
      to: sorted[sorted.length - 1]!.date,
      daysInRange: sorted.length,
      loggedDays: n,
      totals: {
        kcal: totalKcal,
        fatG: totalFat,
        carbsG: totalCarbs,
        netCarbsG: totalNetCarbs,
        proteinG: totalProtein,
        fiberG: fiberSum === null ? null : round(fiberSum),
      },
      averages: {
        kcal: n > 0 ? Math.round(totalKcal / n) : 0,
        fatG: n > 0 ? round(totalFat / n) : 0,
        carbsG: n > 0 ? round(totalCarbs / n) : 0,
        netCarbsG: n > 0 ? round(totalNetCarbs / n) : 0,
        proteinG: n > 0 ? round(totalProtein / n) : 0,
        fiberG:
          fiberSum === null || fiberKnown.length === 0
            ? null
            : round(fiberSum / fiberKnown.length),
      },
      goalsMet,
      goalsJudged,
      perfectDays,
    });
  }

  return reports.sort((a, b) => b.key.localeCompare(a.key));
}

/**
 * Format a concise plain-text progress summary for sharing or pasting.
 * Always lists macros in canonical order: calories, fat, carbs (net/total), protein.
 */
export function formatProgressSummary(opts: {
  from: string;
  to: string;
  loggedDays: number;
  totalDays: number;
  avgKcal: number;
  avgFat: number;
  avgNetCarbs: number;
  avgCarbs: number;
  avgProtein: number;
  avgFiber: number | null;
  streaks: LoggingStreaks;
  hits: readonly { label: string; met: number; judged: number }[];
  latestWeightLb?: number | null;
  weightRateLbPerWeek?: number | null;
}): string {
  const lines: string[] = [
    `Body Tracker Progress (${opts.from} to ${opts.to})`,
    `Logged: ${opts.loggedDays}/${opts.totalDays} days · Streak: ${opts.streaks.current}d (best ${opts.streaks.longest}d)`,
    `Daily avg: ${opts.avgKcal.toLocaleString('en-US')} kcal · ${opts.avgFat} g fat · ${opts.avgNetCarbs} g net carbs (${opts.avgCarbs} g tot) · ${opts.avgProtein} g protein` +
      (opts.avgFiber !== null ? ` · ${opts.avgFiber} g fiber` : ''),
  ];

  if (opts.hits.length > 0) {
    lines.push(
      'Goals met: ' +
        opts.hits.map((h) => `${h.label} ${h.met}/${h.judged}`).join(' · '),
    );
  }

  if (opts.latestWeightLb !== undefined && opts.latestWeightLb !== null) {
    const rate =
      opts.weightRateLbPerWeek !== undefined && opts.weightRateLbPerWeek !== null
        ? ` (${opts.weightRateLbPerWeek > 0 ? '+' : ''}${round(opts.weightRateLbPerWeek, 2)} lb/wk)`
        : '';
    lines.push(`Weight: ${round(opts.latestWeightLb, 1)} lb${rate}`);
  }

  return lines.join('\n');
}

/** Escape one CSV cell per RFC 4180. */
export function csvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return '';
  const s = String(value);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/** Serialize headers and rows into an RFC 4180 CSV string with CRLF endings. */
export function toCsv(
  headers: readonly string[],
  rows: readonly (readonly (string | number | boolean | null | undefined)[])[],
): string {
  const lines = [
    headers.map(csvCell).join(','),
    ...rows.map((r) => r.map(csvCell).join(',')),
  ];
  return `${lines.join('\r\n')}\r\n`;
}
