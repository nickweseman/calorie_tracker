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

/**
 * Search rank of each source (SPEC -> Approved decisions): your own foods,
 * then FatSecret, then USDA FoodData Central, then Open Food Facts.
 */
export const SOURCE_RANK = { custom: 0, fatsecret: 1, usda: 2, off: 3 } as const;
export type RankedSource = keyof typeof SOURCE_RANK;

/** Which shared sources a user has switched on. Missing means on. */
export interface SourceToggles {
  useOff: boolean;
  useUsda?: boolean | undefined;
  useFatsecret?: boolean | undefined;
}

/** Whether a shared source is switched on in these toggles. */
export function sourceOn(source: RankedSource, t: SourceToggles): boolean {
  if (source === 'custom') return true;
  if (source === 'off') return t.useOff;
  if (source === 'usda') return t.useUsda ?? true;
  return t.useFatsecret ?? true;
}

/** Same food, loosely: case, spacing and punctuation folded. */
export const sameFoodKey = (name: string, brand: string | null): string =>
  `${name} ${brand ?? ''}`
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** Barcodes compare without leading zeros: UPC-A 012345678905 is EAN-13 0012345678905. */
export const barcodeKey = (code: string): string => code.replace(/^0+/, '');

interface Candidate {
  name: string;
  brand: string | null;
  barcode?: string | null;
  source?: string;
  sourceId?: string;
}

/**
 * The network results of one search, de-duplicated against each other and
 * against what is held here, keeping the higher-ranked copy:
 *  - a USDA or FatSecret hit already held as a food (same source and id), or
 *    put away by this user, is dropped -- the held copy is in `local`;
 *  - within a source, the same name and brand is offered once (USDA has many
 *    near-identical branded rows);
 *  - across sources, a lower-ranked hit with the same name and brand as a
 *    higher-ranked one, or as a held food, is dropped;
 *  - an Open Food Facts hit whose barcode is held here or is a USDA hit's is
 *    dropped.
 * Order within each list is kept: it is the source's own relevance order.
 */
export function dedupeCandidates<
  U extends Candidate,
  F extends Candidate,
  O extends Candidate & { barcode: string },
>(input: {
  local: readonly {
    name: string;
    originalName?: string | null | undefined;
    brand: string | null;
    source: string;
    sourceId: string | null;
    barcode: string | null;
  }[];
  /** (source:sourceId) and barcodes this user has put away. */
  hidden?: { refs: ReadonlySet<string>; barcodes: ReadonlySet<string> };
  usda: readonly U[];
  fatsecret: readonly F[];
  off: readonly O[];
}): { usda: U[]; fatsecret: F[]; off: O[] } {
  const held = new Set(
    input.local.flatMap((f) => (f.sourceId ? [`${f.source}:${f.sourceId}`] : [])),
  );
  for (const r of input.hidden?.refs ?? []) held.add(r);
  const names = new Set<string>();
  for (const f of input.local) {
    names.add(sameFoodKey(f.name, f.brand));
    if (f.originalName) names.add(sameFoodKey(f.originalName, f.brand));
  }
  const barcodes = new Set(
    input.local.flatMap((f) => (f.barcode ? [barcodeKey(f.barcode)] : [])),
  );
  for (const b of input.hidden?.barcodes ?? []) barcodes.add(barcodeKey(b));

  const take = <C extends Candidate>(list: readonly C[], source: string): C[] => {
    const out: C[] = [];
    for (const c of list) {
      if (c.sourceId !== undefined && held.has(`${source}:${c.sourceId}`)) continue;
      const key = sameFoodKey(c.name, c.brand);
      if (names.has(key)) continue;
      if (c.barcode && barcodes.has(barcodeKey(c.barcode))) continue;
      names.add(key);
      if (c.barcode) barcodes.add(barcodeKey(c.barcode));
      out.push(c);
    }
    return out;
  };
  // In rank order, so a higher-ranked source claims a name or barcode first.
  const fatsecret = take(input.fatsecret, 'fatsecret');
  const usda = take(input.usda, 'usda');
  const off = take(input.off, 'off');
  return { usda, fatsecret, off };
}

/**
 * An amount as it should read: "150 g", or for a food with no known weight,
 * servings -- "1 serving", "1.5 servings" -- since its 100 g is nominal.
 */
export function formatAmount(grams: number, gramsUnknown = false): string {
  if (!gramsUnknown) return `${Math.round(grams * 10) / 10} g`;
  const n = Math.round((grams / 100) * 100) / 100;
  return `${n} serving${n === 1 ? '' : 's'}`;
}

interface Searchable {
  name: string;
  originalName?: string | null | undefined;
  brand: string | null;
  source: RankedSource;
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
  sources: SourceToggles,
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
  const shelf = SOURCE_RANK;
  return foods
    .filter((f) => {
      if (f.hidden) return false;
      if (f.source === 'custom') return true;
      // Switched off, only what you have used; the server adds what you have
      // merely scanned or opened.
      if (!sourceOn(f.source, sources) && f.entries === 0) return false;
      // An empty shared record is not worth offering.
      return f.kcal100g > 0 || f.protein100g > 0 || f.carbs100g > 0 || f.fat100g > 0;
    })
    .flatMap((food) => {
      const hay = ` ${food.name} ${food.originalName ?? ''} ${food.brand ?? ''}`.toLowerCase();
      if (!words.every((w) => hay.includes(w))) return [];
      const starts = words.filter((w) => hay.includes(` ${w}`)).length;
      const first =
        food.name.toLowerCase().startsWith(start) ||
        (food.originalName?.toLowerCase().startsWith(start) ?? false)
          ? 0
          : 1;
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
