import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sittings } from '@eats/shared';

describe('sittings', () => {
  const at = (...minutes: number[]) =>
    minutes.map((m) => ({ eatenAt: new Date(m * 60_000).toISOString(), m }));
  const split = (...minutes: number[]) =>
    sittings(at(...minutes)).map((g) => g.map((e) => e.m));

  it('keeps together what was logged within 15 minutes', () => {
    assert.deepEqual(split(0, 5, 15), [[0, 5, 15]]);
    assert.deepEqual(split(0, 16), [[0], [16]]);
  });

  it('measures from the entry before', () => {
    assert.deepEqual(split(0, 10, 20, 40), [[0, 10, 20], [40]]);
  });

  it('has nothing to split in nothing', () => {
    assert.deepEqual(split(), []);
  });
});
