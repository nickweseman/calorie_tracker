/**
 * Days are America/Chicago, whatever zone the process or the phone is in.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { addDays, DAY_ZONE, dayOfWeek, toDateKey, weekDates, weekStart } from '@eats/shared';
import { isEditableDay } from '../src/routes/mcp.ts';

const at = (iso: string) => toDateKey(new Date(iso));

describe('toDateKey (Chicago days)', () => {
  it('is in America/Chicago', () => {
    assert.equal(DAY_ZONE, 'America/Chicago');
  });

  it('puts a UTC instant just after midnight UTC on the previous Chicago day', () => {
    assert.equal(at('2026-12-14T00:05:00Z'), '2026-12-13'); // 18:05 CST
    assert.equal(at('2026-07-01T00:30:00Z'), '2026-06-30'); // 19:30 CDT
    assert.equal(at('2027-01-01T03:00:00Z'), '2026-12-31'); // across a year
  });

  it('turns the day at Chicago midnight, in standard and daylight time', () => {
    // CST is UTC-6: midnight is 06:00Z.
    assert.equal(at('2026-12-14T05:59:59Z'), '2026-12-13');
    assert.equal(at('2026-12-14T06:00:00Z'), '2026-12-14');
    // CDT is UTC-5: midnight is 05:00Z.
    assert.equal(at('2026-07-01T04:59:59Z'), '2026-06-30');
    assert.equal(at('2026-07-01T05:00:00Z'), '2026-07-01');
  });

  it('handles the spring-forward day (2026-03-08, 2:00 CST -> 3:00 CDT)', () => {
    assert.equal(at('2026-03-08T05:59:59Z'), '2026-03-07'); // 23:59:59 CST
    assert.equal(at('2026-03-08T06:00:00Z'), '2026-03-08'); // 00:00 CST
    assert.equal(at('2026-03-08T07:59:59Z'), '2026-03-08'); // 01:59:59 CST
    assert.equal(at('2026-03-08T08:00:00Z'), '2026-03-08'); // 03:00 CDT
    // That day is 23 hours long, so it ends at 05:00Z the next morning.
    assert.equal(at('2026-03-09T04:59:59Z'), '2026-03-08');
    assert.equal(at('2026-03-09T05:00:00Z'), '2026-03-09');
  });

  it('handles the fall-back day (2026-11-01, 2:00 CDT -> 1:00 CST)', () => {
    assert.equal(at('2026-11-01T04:59:59Z'), '2026-10-31'); // 23:59:59 CDT
    assert.equal(at('2026-11-01T05:00:00Z'), '2026-11-01'); // 00:00 CDT
    assert.equal(at('2026-11-01T06:30:00Z'), '2026-11-01'); // 01:30 CDT
    assert.equal(at('2026-11-01T07:30:00Z'), '2026-11-01'); // 01:30 CST again
    // 25 hours long: it ends at 06:00Z the next morning.
    assert.equal(at('2026-11-02T05:59:59Z'), '2026-11-01');
    assert.equal(at('2026-11-02T06:00:00Z'), '2026-11-02');
  });

  it('does not depend on the process time zone', () => {
    const before = process.env.TZ;
    try {
      process.env.TZ = 'Asia/Tokyo';
      assert.equal(at('2026-12-14T00:05:00Z'), '2026-12-13');
      process.env.TZ = 'UTC';
      assert.equal(at('2026-12-14T05:00:00Z'), '2026-12-13');
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  });
});

describe('addDays', () => {
  it('is plain calendar arithmetic, across DST changes and month and year ends', () => {
    assert.equal(addDays('2026-03-07', 1), '2026-03-08');
    assert.equal(addDays('2026-03-08', 1), '2026-03-09');
    assert.equal(addDays('2026-11-01', 1), '2026-11-02');
    assert.equal(addDays('2026-11-02', -1), '2026-11-01');
    assert.equal(addDays('2026-02-28', 1), '2026-03-01');
    assert.equal(addDays('2028-02-28', 1), '2028-02-29');
    assert.equal(addDays('2026-12-31', 1), '2027-01-01');
    assert.equal(addDays('2027-01-01', -1), '2026-12-31');
    assert.equal(addDays('2026-12-13', -30), '2026-11-13');
  });

  it('does not depend on the process time zone', () => {
    const before = process.env.TZ;
    try {
      process.env.TZ = 'Pacific/Kiritimati';
      assert.equal(addDays('2026-03-08', 1), '2026-03-09');
      process.env.TZ = 'Pacific/Pago_Pago';
      assert.equal(addDays('2026-11-01', -1), '2026-10-31');
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  });
});

describe('the MCP edit window on Chicago days', () => {
  it('is today and yesterday by the Chicago date, not the UTC one', () => {
    // 01:00Z on Dec 14 is still the evening of Dec 13 in Chicago.
    const today = at('2026-12-14T01:00:00Z');
    assert.equal(today, '2026-12-13');
    assert.ok(isEditableDay('2026-12-13', false, today));
    assert.ok(isEditableDay('2026-12-12', false, today));
    assert.equal(isEditableDay('2026-12-14', false, today), false);
    assert.equal(isEditableDay('2026-12-11', false, today), false);
    assert.ok(isEditableDay('2026-12-11', true, today));
    assert.equal(isEditableDay('2026-12-14', true, today), false);
  });
});

describe('Sun–Sat week helpers', () => {
  it('computes Sunday start and 7 days across month and year boundaries', () => {
    // 2026-12-13 is a Sunday.
    assert.equal(dayOfWeek('2026-12-13'), 0);
    assert.equal(weekStart('2026-12-13'), '2026-12-13');
    assert.equal(weekStart('2026-12-16'), '2026-12-13'); // Wednesday
    assert.equal(weekStart('2026-12-19'), '2026-12-13'); // Saturday
    assert.equal(weekStart('2026-12-20'), '2026-12-20'); // Next Sunday
    assert.deepEqual(weekDates('2026-12-30'), [
      '2026-12-27',
      '2026-12-28',
      '2026-12-29',
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
    ]);
  });
});
