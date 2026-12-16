import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  aggregateReportPeriods,
  computeLoggingStreaks,
  csvCell,
  formatProgressSummary,
  gramsToInputUnit,
  inputUnitToGrams,
  rankBestWorstDays,
  toCsv,
  type DaySummaryResponse,
} from '@eats/shared';

function makeDay(
  date: string,
  kcal: number | null,
  opts?: {
    fatG?: number;
    carbsG?: number;
    netCarbsG?: number;
    proteinG?: number;
    fiberG?: number | null;
    kcalHit?: boolean | null;
    proteinHit?: boolean | null;
  },
): DaySummaryResponse {
  const logged = kcal !== null;
  return {
    date,
    kcal,
    fatG: logged ? (opts?.fatG ?? 50) : null,
    carbsG: logged ? (opts?.carbsG ?? 200) : null,
    proteinG: logged ? (opts?.proteinG ?? 180) : null,
    satFatG: null,
    transFatG: null,
    cholesterolMg: null,
    sodiumMg: null,
    fiberG: logged ? (opts?.fiberG === undefined ? 30 : opts.fiberG) : null,
    sugarsG: null,
    addedSugarsG: null,
    sugarAlcoholsG: null,
    alluloseG: null,
    vitaminDMcg: null,
    calciumMg: null,
    ironMg: null,
    potassiumMg: null,
    alcoholG: null,
    netCarbsG: logged ? (opts?.netCarbsG ?? 170) : null,
    planned: null,
    hasPlanned: false,
    hasDefaults: false,
    goal:
      opts?.kcalHit !== undefined || opts?.proteinHit !== undefined
        ? {
            effectiveFrom: '2026-01-01',
            targets: {
              kcal: { amount: 2400, kind: 'limit' },
              proteinG: { amount: 180, kind: 'target' },
            },
            remaining: {},
            hit: {
              ...(opts?.kcalHit !== undefined ? { kcal: opts.kcalHit } : {}),
              ...(opts?.proteinHit !== undefined ? { proteinG: opts.proteinHit } : {}),
            },
          }
        : null,
    plannedGoal: null,
  };
}

describe('Phase 9 reports & analytics', () => {
  it('computes current and longest logging streaks with today grace period', () => {
    const rows = [
      makeDay('2026-12-10', 2200),
      makeDay('2026-12-11', 2300),
      makeDay('2026-12-12', 2100),
      makeDay('2026-12-13', null),
      makeDay('2026-12-14', 2400),
      makeDay('2026-12-15', null), // today, not logged yet
    ];
    const streaks = computeLoggingStreaks(rows, '2026-12-15');
    assert.equal(streaks.longest, 3);
    assert.equal(streaks.current, 1);
    assert.equal(streaks.loggedDays, 4);
    assert.equal(streaks.totalDays, 6);
  });

  it('ranks best and worst days by goal adherence then calorie closeness', () => {
    const rows = [
      makeDay('2026-12-12', 2380, { kcalHit: true, proteinHit: true }),
      makeDay('2026-12-13', 2100, { kcalHit: true, proteinHit: false }),
      makeDay('2026-12-14', 3200, { kcalHit: false, proteinHit: false }),
    ];
    const { best, worst } = rankBestWorstDays(rows);
    assert.equal(best?.date, '2026-12-12');
    assert.equal(worst?.date, '2026-12-14');
  });

  it('aggregates weekly (Sun–Sat) and monthly totals and averages over logged days only', () => {
    // 2026-11-29 is Sunday, 2026-12-06 is next Sunday.
    const rows = [
      makeDay('2026-11-29', 2000, { fatG: 50, carbsG: 200, netCarbsG: 170, proteinG: 180, fiberG: 30 }),
      makeDay('2026-11-30', null),
      makeDay('2026-12-01', 2400, { fatG: 60, carbsG: 220, netCarbsG: 180, proteinG: 200, fiberG: 40 }),
      makeDay('2026-12-06', 2200, { fatG: 55, carbsG: 210, netCarbsG: 175, proteinG: 190, fiberG: 35 }),
    ];

    const weeks = aggregateReportPeriods(rows, 'week');
    assert.equal(weeks.length, 2);
    assert.equal(weeks[0]!.key, '2026-12-06');
    assert.equal(weeks[1]!.key, '2026-11-29');
    assert.equal(weeks[1]!.loggedDays, 2);
    assert.equal(weeks[1]!.averages.kcal, 2200);
    assert.equal(weeks[1]!.totals.kcal, 4400);
    assert.equal(weeks[1]!.averages.fiberG, 35);

    const months = aggregateReportPeriods(rows, 'month');
    assert.equal(months.length, 2);
    assert.equal(months[0]!.key, '2026-12');
    assert.equal(months[0]!.loggedDays, 2);
    assert.equal(months[0]!.averages.kcal, 2300);
    assert.equal(months[1]!.key, '2026-11');
    assert.equal(months[1]!.loggedDays, 1);
    assert.equal(months[1]!.averages.kcal, 2000);
  });

  it('formats shareable progress summary in canonical macro order', () => {
    const text = formatProgressSummary({
      from: '2026-12-01',
      to: '2026-12-07',
      loggedDays: 7,
      totalDays: 7,
      avgKcal: 2350,
      avgFat: 54,
      avgNetCarbs: 220,
      avgCarbs: 255,
      avgProtein: 185,
      avgFiber: 35,
      streaks: { current: 7, longest: 7, loggedDays: 7, totalDays: 7 },
      hits: [{ label: 'Calories', met: 6, judged: 7 }],
      latestWeightLb: 178.4,
    });
    assert.match(text, /2,350 kcal · 54 g fat · 220 g net carbs \(255 g tot\) · 185 g protein · 35 g fiber/);
    assert.match(text, /Weight: 178\.4 lb/);
  });

  it('serializes RFC 4180 CSV cells safely', () => {
    assert.equal(csvCell('plain'), 'plain');
    assert.equal(csvCell('a, "quoted"\nline'), '"a, ""quoted""\nline"');
    const csv = toCsv(['a', 'b'], [['hello, world', 42], [null, 'x']]);
    assert.equal(csv, 'a,b\r\n"hello, world",42\r\n,x\r\n');
  });
});

describe('Phase 9 food input unit conversions', () => {
  it('converts g, oz, lb:oz, mL water, and mL milk to grams and back', () => {
    assert.equal(inputUnitToGrams('g', 150), 150);
    assert.equal(inputUnitToGrams('oz', 4), 113.4);
    assert.equal(inputUnitToGrams('lb_oz', 1, 2), 510.3);
    assert.equal(inputUnitToGrams('ml', 240), 240);
    assert.equal(inputUnitToGrams('ml_milk', 240), 247.2);

    assert.deepEqual(gramsToInputUnit(510.3, 'lb_oz'), { primary: 1, secondaryOz: 2 });
    assert.deepEqual(gramsToInputUnit(247.2, 'ml_milk'), { primary: 240, secondaryOz: 0 });
    assert.deepEqual(gramsToInputUnit(113.4, 'oz'), { primary: 4, secondaryOz: 0 });
  });
});
