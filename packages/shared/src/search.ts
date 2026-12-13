import { addDays, toDateKey } from './nutrition.ts';

/** Logged within this many days, a food leads search; the server agrees. */
const RECENT_DAYS = 21;

/** More words than this is a sentence, not a search; the rest are dropped. */
const MAX_WORDS = 6;

/**
 * The words a food search has to find, each somewhere in a food's name or
 * brand: trimmed, so "Lin " is "Lin", split on any run of space, and with
 * repeats dropped -- "glass glass" asks for nothing "glass" does not.
 */
export function searchWords(query: string): string[] {
  const seen = new Set<string>();
  const words: string[] = [];
  for (const w of query.trim().split(/\s+/)) {
    const key = w.toLowerCase();
    if (!w || seen.has(key)) continue;
    seen.add(key);
    words.push(w);
  }
  return words.slice(0, MAX_WORDS);
}

interface Searchable {
  name: string;
  brand: string | null;
  source: 'off' | 'custom' | 'slv';
  kcal100g: number;
  protein100g: number;
  carbs100g: number;
  fat100g: number;
  entries: number;
  hidden: boolean;
  lastLoggedOn: string | null;
}

/**
 * The server's food search (searchLocal) over foods already on the device, so
 * results are there as you type. Same matching, same order; the two must
 * agree, or rows would move when the server's answer came in.
 */
export function matchFoods<T extends Searchable>(
  foods: readonly T[],
  query: string,
  sources: { useOff: boolean; useSlv: boolean },
  limit = 20,
  /** Today, as YYYY-MM-DD: what counts as recent is measured from it. */
  today = toDateKey(),
): T[] {
  // Logged in the last three weeks, a food leads, latest first.
  const since = addDays(today, -RECENT_DAYS);
  const recent = (f: T) =>
    f.lastLoggedOn !== null && f.lastLoggedOn >= since ? f.lastLoggedOn : '';
  const words = searchWords(query).map((w) => w.toLowerCase());
  if (words.length === 0) return [];
  const start = words.join(' ');
  const shelf = { custom: 0, slv: 1, off: 2 };
  return foods
    .filter((f) => {
      if (f.hidden) return false;
      if (f.source === 'custom') return true;
      if (f.source === 'slv' && !sources.useSlv) return false;
      // Switched off, only what you have used; the server adds what you have
      // merely scanned.
      if (f.source === 'off' && !sources.useOff && f.entries === 0) return false;
      // An empty shared record is not worth offering.
      return f.kcal100g > 0 || f.protein100g > 0 || f.carbs100g > 0 || f.fat100g > 0;
    })
    .flatMap((food) => {
      const hay = ` ${food.name} ${food.brand ?? ''}`.toLowerCase();
      if (!words.every((w) => hay.includes(w))) return [];
      const starts = words.filter((w) => hay.includes(` ${w}`)).length;
      const first = food.name.toLowerCase().startsWith(start) ? 0 : 1;
      return [{ food, starts, first }];
    })
    .sort(
      (a, b) =>
        recent(b.food).localeCompare(recent(a.food)) ||
        shelf[a.food.source] - shelf[b.food.source] ||
        b.starts - a.starts ||
        a.first - b.first ||
        a.food.name.length - b.food.name.length ||
        a.food.name.localeCompare(b.food.name),
    )
    .slice(0, limit)
    .map((x) => x.food);
}
