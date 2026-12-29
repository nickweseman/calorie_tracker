import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  glanceOn,
  glanceTargets,
  glanceWeekStart,
  judgeReading,
  plausibleBand,
  quarantineCluster,
  type BandReading,
  type GlanceDay,
} from '@eats/shared';
import { sampleTime } from '../src/lib/native/health.ts';
import { uiMayCall } from '../src/routes/native.ts';

const T = { kcalMin: 2400, kcalMax: 2800, proteinG: 180, fatMaxG: 75, netCarbsMaxG: 350 };
const n = (kcal: number, proteinG = 0, fatG = 0, netCarbsG = 0) => ({ kcal, proteinG, fatG, netCarbsG });
const day = (date: string, eaten = n(0), planned = n(0)): GlanceDay => ({ date, eaten, planned });

describe('glance numbers', () => {
  // 2026-12-27 is a Sunday.
  it('weeks run Sunday to Saturday, across a year end', () => {
    assert.equal(glanceWeekStart('2026-12-27'), '2026-12-27');
    assert.equal(glanceWeekStart('2027-01-02'), '2026-12-27');
    assert.equal(glanceWeekStart('2027-01-03'), '2027-01-03');
  });

  it('subtracts what is planned, and says what is left before it', () => {
    const g = glanceOn('2026-12-27', [day('2026-12-27', n(950, 60), n(610, 45))], T);
    assert.equal(g.guideKcal, 2800);
    assert.equal(g.kcalLeft, 1240);
    assert.equal(g.kcalLeftBeforePlanned, 1850);
    assert.equal(g.proteinLeft, 75);
    assert.equal(g.proteinLeftBeforePlanned, 120);
    assert.equal(g.hasPlanned, true);
  });

  it('shares what is left of the week over the days left, including today', () => {
    // 2 x 3,200 eaten: 19,600 - 6,400 = 13,200 over 5 days.
    const g = glanceOn('2026-12-29', [day('2026-12-27', n(3200)), day('2026-12-28', n(3200))], T);
    assert.equal(g.guideKcal, 2640);
    assert.equal(g.weekSpent, false);
  });

  it('never goes above the goal range after light days or below it after a blown week', () => {
    assert.equal(glanceOn('2026-12-29', [day('2026-12-27', n(500)), day('2026-12-28', n(500))], T).guideKcal, 2800);
    const blown = glanceOn('2027-01-02', [day('2026-12-27', n(20_000))], T);
    assert.equal(blown.guideKcal, 2400);
    assert.equal(blown.weekSpent, true);
  });

  it('starts over on Sunday', () => {
    const g = glanceOn('2027-01-03', [day('2026-12-27', n(20_000))], T);
    assert.equal(g.guideKcal, 2800);
    assert.equal(g.weekSpentKcal, 0);
  });

  it('protein stops at zero; calories can go over', () => {
    const g = glanceOn('2026-12-27', [day('2026-12-27', n(3000, 200))], T);
    assert.equal(g.proteinLeft, 0);
    assert.equal(g.kcalLeft, -200);
  });

  it('reads the range out of the goal, and falls back without one', () => {
    assert.deepEqual(glanceTargets(null), { kcalMin: 2400, kcalMax: 2800, proteinG: 180, fatMaxG: null, netCarbsMaxG: null });
    const t = glanceTargets({
      kcal: { kind: 'range', min: 2400, amount: 2800 },
      proteinG: { kind: 'target', amount: 180 },
    });
    assert.equal(t.kcalMin, 2400);
    assert.equal(t.kcalMax, 2800);
  });

  it('answers the shared fixtures the Swift side is tested against', () => {
    const cases = JSON.parse(
      readFileSync(new URL('./fixtures/native/glance.json', import.meta.url), 'utf8'),
    ) as { name: string; date: string; days: GlanceDay[]; targets: typeof T; expected: unknown }[];
    assert.ok(cases.length >= 6);
    for (const c of cases) assert.deepEqual(glanceOn(c.date, c.days, c.targets), c.expected, c.name);
  });
});

describe('which readings are plausible', () => {
  const steady: BandReading[] = Array.from({ length: 10 }, (_, i) => ({
    measuredOn: `2026-12-${String(i + 11).padStart(2, '0')}`,
    weightLb: 172 + (i % 2) * 0.4,
  }));
  const today = '2026-12-20';

  it('holds what is outside the band and passes what is inside', () => {
    const band = plausibleBand(steady, [], 7, today)!;
    assert.ok(Math.abs(band.medianLb - 172.2) < 0.05);
    assert.equal(judgeReading(173, band, steady, today), 'accept');
    assert.equal(judgeReading(185, band, steady, today), 'out_of_band');
    assert.equal(judgeReading(150, band, steady, today), 'out_of_band');
  });

  it('asks about a reading more than 3 lb under the week', () => {
    const band = plausibleBand(steady, [], 7, today)!;
    assert.equal(judgeReading(168.5, band, steady, today), 'low_guard');
    assert.equal(judgeReading(169.5, band, steady, today), 'accept');
    // Two readings are not enough to call one of them wrong.
    assert.equal(judgeReading(168.5, band, steady.slice(-2), today), 'accept');
  });

  it('a claimed reading widens the band at once', () => {
    const band = plausibleBand(steady, [181], 7, today)!;
    assert.equal(judgeReading(184, band, steady, today), 'accept');
  });

  it('widens with a real trend, up to a limit', () => {
    const cutting = steady.map((r, i) => ({ ...r, weightLb: 180 - i * 0.3 }));
    const band = plausibleBand(cutting, [], 7, today)!;
    const width = (band.maxLb - band.minLb) / 2;
    assert.ok(width > 8.5 && width <= 12, String(width));
  });

  it('accepts anything when there is no history', () => {
    assert.equal(plausibleBand([], [], 7, today), null);
    assert.equal(judgeReading(200, null, [], today), 'accept');
  });

  it('three held readings within a pound suggest a wider band', () => {
    const band = plausibleBand(steady, [], 7, today)!;
    assert.equal(quarantineCluster([182, 182.4], band), null);
    assert.equal(quarantineCluster([150, 160, 182], band), null);
    const c = quarantineCluster([150, 182, 182.4, 182.9], band)!;
    assert.equal(c.count, 3);
    assert.equal(c.suggestedBandLb, 13);
  });
});

describe('when a HealthKit sample happened', () => {
  const at = (iso: string) => new Date(iso);
  it('uses the recorded time on the same day', () => {
    const t = sampleTime({ loggedOn: '2026-12-20', eatenAt: at('2026-12-20T13:10:00-06:00'), eatenAtInferred: false, slotTime: '11:00' });
    assert.equal(t.toISOString(), '2026-12-20T19:10:00.000Z');
  });
  it('a plan marked eaten at 9 PM lands at the meal, not at 9 PM', () => {
    const t = sampleTime({ loggedOn: '2026-12-20', eatenAt: at('2026-12-20T21:00:00-06:00'), eatenAtInferred: true, slotTime: '11:00' });
    assert.equal(t.toISOString(), '2026-12-20T17:00:00.000Z');
  });
  it('a backdated entry lands on its own date', () => {
    const t = sampleTime({ loggedOn: '2026-12-18', eatenAt: at('2026-12-20T21:00:00-06:00'), eatenAtInferred: false, slotTime: '15:00' });
    assert.equal(t.toISOString(), '2026-12-18T21:00:00.000Z');
  });
});

describe('what the screens inside the phone app may call', () => {
  it('allows food, meals and weigh-ins', () => {
    for (const [m, u] of [
      ['GET', '/api/auth/me'], ['GET', '/api/log/'], ['POST', '/api/log/batch'], ['DELETE', '/api/log/:id'],
      ['GET', '/api/foods/:id/photo'], ['POST', '/api/weights'], ['GET', '/api/goals'], ['PUT', '/api/default-meals/:slotId'],
    ] as const) assert.equal(uiMayCall(m, u), true, `${m} ${u}`);
  });
  it('refuses goals, the account, access tokens and pairing', () => {
    for (const [m, u] of [
      ['PUT', '/api/goals'], ['PUT', '/api/profile'], ['GET', '/api/tokens'], ['POST', '/api/tokens'],
      ['GET', '/api/connections'], ['DELETE', '/api/connections/:clientId'], ['POST', '/api/auth/login'],
      ['POST', '/api/auth/register'], ['GET', '/api/auth/reauth'], ['POST', '/api/native/pairings'],
      ['GET', '/api/native/status'], ['POST', '/api/health-sync/import-history'],
    ] as const) assert.equal(uiMayCall(m, u), false, `${m} ${u}`);
    assert.equal(uiMayCall('GET', undefined), false);
  });
});
