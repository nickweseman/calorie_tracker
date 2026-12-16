import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  cmToIn,
  computeAdaptiveExpenditure,
  computeCaliperBodyFat,
  computeWeeklyBudget,
  detectSourceConflict,
  inToCm,
  type DaySummaryResponse,
  type GoalTargets,
  type WeightEntryResponse,
} from '@eats/shared';

function makeDay(
  date: string,
  eatenKcal: number | null,
  plannedKcal: number | null,
  targets: GoalTargets,
): DaySummaryResponse {
  const mkGoal = (val: number | null) => ({
    effectiveFrom: '2026-01-01',
    targets,
    remaining: { kcal: val !== null && targets.kcal ? targets.kcal.amount - val : null },
    hit: { kcal: val !== null && targets.kcal ? val <= targets.kcal.amount : null },
  });
  return {
    date,
    kcal: eatenKcal,
    fatG: eatenKcal !== null ? Math.round((eatenKcal * 0.25) / 9) : null,
    carbsG: eatenKcal !== null ? Math.round((eatenKcal * 0.45) / 4) : null,
    netCarbsG: eatenKcal !== null ? Math.round((eatenKcal * 0.4) / 4) : null,
    proteinG: eatenKcal !== null ? Math.round((eatenKcal * 0.3) / 4) : null,
    satFatG: null,
    transFatG: null,
    cholesterolMg: null,
    sodiumMg: null,
    fiberG: eatenKcal !== null ? 30 : null,
    sugarsG: null,
    addedSugarsG: null,
    sugarAlcoholsG: null,
    alluloseG: null,
    vitaminDMcg: null,
    calciumMg: null,
    ironMg: null,
    potassiumMg: null,
    alcoholG: null,
    goal: mkGoal(eatenKcal),
    planned:
      plannedKcal !== null
        ? {
            kcal: plannedKcal,
            fatG: Math.round((plannedKcal * 0.25) / 9),
            carbsG: Math.round((plannedKcal * 0.45) / 4),
            netCarbsG: Math.round((plannedKcal * 0.4) / 4),
            proteinG: Math.round((plannedKcal * 0.3) / 4),
            satFatG: null,
            transFatG: null,
            cholesterolMg: null,
            sodiumMg: null,
            fiberG: 30,
            sugarsG: null,
            addedSugarsG: null,
            sugarAlcoholsG: null,
            alluloseG: null,
            vitaminDMcg: null,
            calciumMg: null,
            ironMg: null,
            potassiumMg: null,
            alcoholG: null,
          }
        : null,
    plannedGoal: mkGoal(plannedKcal),
    hasPlanned: plannedKcal !== null && plannedKcal !== eatenKcal,
    hasDefaults: false,
  };
}

describe('Phase 12 — Weekly budget', () => {
  const targets: GoalTargets = {
    kcal: { kind: 'range', min: 2400, amount: 2800 },
    fatG: { kind: 'limit', amount: 70 },
    netCarbsG: { kind: 'limit', amount: 250 },
    proteinG: { kind: 'target', amount: 180 },
    fiberG: { kind: 'target', amount: 30 },
  };

  it('shows smaller remaining budget and per-remaining-day make-up pace after a blown day', () => {
    // Sun–Sat: 2026-12-13 (Sun) .. 2026-12-19 (Sat), today = Wed 2026-12-16
    const rows: DaySummaryResponse[] = [
      makeDay('2026-12-13', 2600, 2600, targets),
      makeDay('2026-12-14', 2500, 2500, targets),
      makeDay('2026-12-15', 4200, 4200, targets), // blown day!
      makeDay('2026-12-16', 2500, 2500, targets), // today
      makeDay('2026-12-17', null, null, targets),
      makeDay('2026-12-18', null, null, targets),
      makeDay('2026-12-19', null, null, targets),
    ];

    const budget = computeWeeklyBudget(rows, '2026-12-16');
    assert.equal(budget.remainingDays, 3);
    const kcal = budget.nutrients.find((n) => n.key === 'kcal')!;
    assert.equal(kcal.weeklyTarget.min, 16800);
    assert.equal(kcal.weeklyTarget.amount, 19600);
    assert.equal(kcal.spentSoFar, 11800);
    assert.equal(kcal.remainingFromToday, 7800); // 19600 - 11800
    assert.equal(kcal.perRemainingDay, 2600); // 7800 / 3
    assert.equal(kcal.perRemainingDayMin, Math.round((16800 - 11800) / 3)); // 1667
    // Still recoverable inside the week -> green ('ok'), not failed!
    assert.equal(kcal.tone, 'ok');
  });

  it('includes planned future days in weekly projection and flags red if planned week exceeds max', () => {
    const rows: DaySummaryResponse[] = [
      makeDay('2026-12-13', 3000, 3000, targets),
      makeDay('2026-12-14', 3000, 3000, targets),
      makeDay('2026-12-15', 3000, 3000, targets),
      makeDay('2026-12-16', 3000, 3000, targets),
      makeDay('2026-12-17', null, 3000, targets),
      makeDay('2026-12-18', null, 3000, targets),
      makeDay('2026-12-19', null, 3000, targets),
    ];
    const budget = computeWeeklyBudget(rows, '2026-12-16');
    const kcal = budget.nutrients.find((n) => n.key === 'kcal')!;
    assert.equal(kcal.projectedTotal, 21000);
    assert.equal(kcal.tone, 'over');
  });
});

describe('Phase 12 — Biometrics (waist & caliper)', () => {
  it('converts waist inches <-> cm accurately', () => {
    assert.equal(inToCm(34), 86.4);
    assert.equal(cmToIn(86.4), 34);
  });

  it('computes Jackson-Pollock 3-site men BF% via Siri equation from raw mm', () => {
    const bf = computeCaliperBodyFat({
      method: 'jp3_men',
      ageYears: 35,
      chestMm: 12,
      abdomenMm: 20,
      thighMm: 15,
    });
    assert.ok(bf !== null && bf > 13.5 && bf < 16.0, `Expected ~14.8%, got ${bf}`);
  });

  it('computes 1-site suprailiac BF% and returns null when required sites are missing', () => {
    const bf = computeCaliperBodyFat({
      method: 'suprailiac_1',
      ageYears: 35,
      suprailiacMm: 15,
    });
    assert.ok(bf !== null && bf > 15 && bf < 19, `Expected ~16.9%, got ${bf}`);
    assert.equal(
      computeCaliperBodyFat({ method: 'jp3_men', ageYears: 35, chestMm: 12, abdomenMm: 20 }),
      null,
    );
  });
});

describe('Phase 12 — Adaptive expenditure', () => {
  const targets: GoalTargets = { kcal: { kind: 'limit', amount: 2500 } };

  function makeWeight(measuredOn: string, lb: number): WeightEntryResponse {
    return {
      measuredOn,
      weightKg: lb / 2.2046226218,
      weightLb: lb,
      origin: 'scale',
      measuredAt: `${measuredOn}T12:00:00Z`,
      stable: true,
      impedanceOhm: null,
      bodyFatPct: null,
      bodyComposition: null,
    };
  }

  it('returns insufficient status with static seed when too few days exist', () => {
    const res = computeAdaptiveExpenditure({
      days: [makeDay('2026-12-14', 2400, 2400, targets)],
      weights: [makeWeight('2026-12-14', 180)],
      today: '2026-12-15',
      staticMaintenanceKcal: 2600,
    });
    assert.equal(res.status, 'insufficient');
    assert.equal(res.estimatedKcal, 2600);
    assert.equal(res.measuredKcal, null);
  });

  it('estimates maintenance from complete eaten days and weight slope, excluding today & planned', () => {
    const days: DaySummaryResponse[] = [];
    const weights: WeightEntryResponse[] = [];
    // 21 days eating 2,500 kcal/day while losing 1.0 lb/week -> TDEE ~ 3,000 kcal/day
    for (let i = 21; i >= 1; i--) {
      const d = new Date(Date.UTC(2026, 11, 15 - i)).toISOString().slice(0, 10);
      days.push(makeDay(d, 2500, 2500, targets));
      const lb = 183 - ((21 - i) / 7) * 1.0;
      weights.push(makeWeight(d, lb));
    }
    // Partial today + future planned day must be ignored
    days.push(makeDay('2026-12-15', 600, 3500, targets));
    days.push(makeDay('2026-12-16', null, 4000, targets));

    const res = computeAdaptiveExpenditure({
      days,
      weights,
      today: '2026-12-15',
      staticMaintenanceKcal: 2600,
    });
    assert.equal(res.status, 'ready');
    assert.equal(res.completeDays, 21);
    assert.ok(res.measuredKcal !== null && Math.abs(res.measuredKcal - 3000) < 60);
    assert.ok(res.estimatedKcal !== null && res.estimatedKcal > 2850 && res.estimatedKcal < 3100);
    assert.ok(res.lowKcal !== null && res.highKcal !== null && res.lowKcal < res.estimatedKcal);
  });
});

describe('Phase 12 — Cross-source barcode conflict detection', () => {
  it('flags >15% discrepancy on calories or macros', () => {
    const res = detectSourceConflict(
      { kcal100g: 250, fat100g: 10, carbs100g: 20, protein100g: 20 },
      { kcal100g: 340, fat100g: 18, carbs100g: 22, protein100g: 21 },
    );
    assert.equal(res.hasConflict, true);
    assert.ok(res.fields.includes('kcal'));
    assert.ok(res.fields.includes('fatG'));
    assert.ok(res.maxDiffPct > 0.25);
  });

  it('ignores tiny noise differences below floor', () => {
    const res = detectSourceConflict(
      { kcal100g: 100, fat100g: 0.5, carbs100g: 20, protein100g: 4 },
      { kcal100g: 105, fat100g: 1.0, carbs100g: 21, protein100g: 4.5 },
    );
    assert.equal(res.hasConflict, false);
    assert.deepEqual(res.fields, []);
  });
});
