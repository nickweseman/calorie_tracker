import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { rankFoodLog, searchWords, type FoodLogRow } from '../src/lib/foodLogSearch.ts';

const row = (id: string, title: string, date: string, text = ''): FoodLogRow => ({
  id,
  type: 'entry',
  title,
  date,
  status: null,
  text,
});

describe('food log search ranking', () => {
  it('puts more matching words first, then the newest, and counts all of them', () => {
    const rows = [
      row('old', 'Test Soup', '2020-01-01', 'Lunch · with crackers'),
      row('new', 'Test Soup', '2026-01-01', 'Dinner'),
      row('none', 'Apple', '2026-02-01'),
    ];
    assert.deepEqual(rankFoodLog(rows, ['soup'], 1), { count: 2, results: [rows[1]] });
    assert.equal(rankFoodLog(rows, ['soup', 'crackers'], 5).results[0]!.id, 'old');
  });

  it('keeps the longest words when there are too many', () => {
    assert.deepEqual(searchWords('  Soup soup A '), ['soup', 'a']);
    assert.equal(searchWords('a bb ccc d e f g h i j').length, 8);
  });
});
