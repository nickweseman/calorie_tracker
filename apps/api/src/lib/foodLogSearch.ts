import { and, desc, eq, gte, ilike, lt, or, type SQL } from 'drizzle-orm';
import type { Database } from '../db/client.ts';
import { dayNotes, foods, logEntries, mealSlots } from '../db/schema.ts';

export interface FoodLogRow {
  id: string;
  type: 'entry' | 'note';
  title: string;
  date: string;
  status: string | null;
  text: string;
}

export interface FoodLogSearch {
  query: string;
  limit: number;
  /** First day to look at. The caller sets it to what the owner lets assistants read. */
  from?: string;
  /** The first day not to look at. */
  before?: string;
}

/** The newest matches read before ranking. */
const MAX_ROWS = 1000;
const MAX_WORDS = 8;

/** The words to look for, longest first when there are too many. */
export const searchWords = (query: string): string[] =>
  [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))]
    .sort((a, b) => b.length - a.length)
    .slice(0, MAX_WORDS);

/** `%`, `_` and `\` are ordinary characters in what the user typed. */
const pattern = (word: string) => `%${word.replace(/[\\%_]/g, '\\$&')}%`;

/** More matching words first, then the newest. */
export function rankFoodLog(rows: FoodLogRow[], words: string[], limit: number) {
  const scored = rows
    .map((row) => {
      const hay = `${row.title} ${row.text}`.toLowerCase();
      return { row, hits: words.filter((w) => hay.includes(w)).length };
    })
    .filter((x) => x.hits > 0)
    .sort((a, b) => b.hits - a.hits || b.row.date.localeCompare(a.row.date));
  return { count: scored.length, results: scored.slice(0, limit).map((x) => x.row) };
}

/** What was logged, by food, brand, meal or note, and the day notes. Any word may match. */
export async function searchFoodLog(db: Database, userId: string, search: FoodLogSearch) {
  const words = searchWords(search.query);
  const anyWord = (...columns: Parameters<typeof ilike>[0][]): SQL | undefined =>
    or(...words.flatMap((w) => columns.map((c) => ilike(c, pattern(w)))));
  const { from, before } = search;

  const [entries, notes] = await Promise.all([
    db
      .select({
        id: logEntries.id,
        date: logEntries.loggedOn,
        status: logEntries.status,
        grams: logEntries.grams,
        kcal: logEntries.kcal,
        note: logEntries.note,
        food: foods.name,
        brand: foods.brand,
        meal: mealSlots.name,
      })
      .from(logEntries)
      .innerJoin(foods, eq(foods.id, logEntries.foodId))
      .innerJoin(mealSlots, eq(mealSlots.id, logEntries.slotId))
      .where(
        and(
          eq(logEntries.userId, userId),
          from ? gte(logEntries.loggedOn, from) : undefined,
          before ? lt(logEntries.loggedOn, before) : undefined,
          anyWord(foods.name, foods.brand, logEntries.note, mealSlots.name),
        ),
      )
      .orderBy(desc(logEntries.loggedOn), desc(logEntries.eatenAt))
      .limit(MAX_ROWS),
    db
      .select({ date: dayNotes.date, note: dayNotes.note })
      .from(dayNotes)
      .where(
        and(
          eq(dayNotes.userId, userId),
          from ? gte(dayNotes.date, from) : undefined,
          before ? lt(dayNotes.date, before) : undefined,
          anyWord(dayNotes.note),
        ),
      )
      .orderBy(desc(dayNotes.date))
      .limit(MAX_ROWS),
  ]);

  return rankFoodLog(
    [
      ...entries.map((e): FoodLogRow => ({
        id: e.id,
        type: 'entry',
        title: e.brand ? `${e.food} (${e.brand})` : e.food,
        date: e.date,
        status: e.status === 'planned' ? 'planned' : null,
        text: [e.meal, `${Math.round(e.grams)} g`, `${Math.round(e.kcal)} kcal`, e.note]
          .filter(Boolean)
          .join(' · '),
      })),
      ...notes.map((n): FoodLogRow => ({
        id: `note:${n.date}`,
        type: 'note',
        title: `Day note, ${n.date}`,
        date: n.date,
        status: null,
        text: n.note,
      })),
    ],
    words,
    search.limit,
  );
}
