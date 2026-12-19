import {
  searchWords,
  type BulkFoodsBody,
  type FoodResponse,
  type MyFoodResponse,
} from '@eats/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useDeferredValue, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { BottomBar, BottomBarSpacer } from '../components/BottomBar.tsx';
import { DuplicatesCard } from '../components/DuplicatesCard.tsx';
import { AvoidAllergenBadge } from '../components/FoodAttributes.tsx';
import { FoodCurationEditor } from '../components/FoodCurationEditor.tsx';
import { FoodIcon } from '../components/FoodIcon.tsx';
import { SourceBadge } from '../components/SourceBadge.tsx';
import { SourceCredit } from '../components/SourceCredit.tsx';
import { FoodName, ROW } from '../components/FoodRow.tsx';
import { Sheet } from '../components/Sheet.tsx';
import { Button, Empty, ErrorNote, Spinner, StatusIcon } from '../components/ui.tsx';
import { api, ApiError } from '../lib/api.ts';
import { keys, useProfile } from '../lib/queries.ts';

const isShared = (f: MyFoodResponse) => f.source !== 'custom';

type Filter = 'all' | 'shared' | 'estimated' | 'unused';

const FILTERS: { key: Filter; label: string; keep: (f: MyFoodResponse) => boolean }[] =
  [
    { key: 'all', label: 'All', keep: (f) => !f.hidden },
    // The guesses are the ones worth a second look when a label turns up.
    { key: 'estimated', label: 'Estimated', keep: (f) => !f.hidden && f.estimated },
    // Never eaten, so safe to delete if they were a mistake.
    {
      key: 'unused',
      label: 'Unused',
      keep: (f) => !f.hidden && !isShared(f) && f.entries === 0,
    },
    // From USDA, FatSecret or Open Food Facts: can be customized, merged, or removed.
    { key: 'shared', label: 'Public', keep: (f) => !f.hidden && isShared(f) },
  ];

/** Logged this often, a guessed food is worth weighing or scanning. */
const HABIT_ENTRIES = 5;

type Sort = 'name' | 'most' | 'least';

const byName = (a: MyFoodResponse, b: MyFoodResponse) =>
  a.name.localeCompare(b.name, 'sv');

const SORTS: {
  key: Sort;
  label: string;
  compare: (a: MyFoodResponse, b: MyFoodResponse) => number;
}[] = [
  {
    key: 'most',
    label: 'Most used',
    compare: (a, b) => b.entries - a.entries || byName(a, b),
  },
  // The one-offs first -- logged once, long ago -- which is where the
  // clutter collects.
  {
    key: 'least',
    label: 'Least used',
    compare: (a, b) =>
      a.entries - b.entries ||
      (a.lastLoggedOn ?? '').localeCompare(b.lastLoggedOn ?? '') ||
      byName(a, b),
  },
  { key: 'name', label: 'Name', compare: byName },
];

/** Every word of the query somewhere in the name or brand, as on Add. */
const matches = (
  f: { name: string; originalName?: string | null; brand: string | null },
  words: string[],
) => {
  const hay = `${f.name} ${f.originalName ?? ''} ${f.brand ?? ''}`.toLowerCase();
  return words.every((w) => hay.includes(w.toLowerCase()));
};

/**
 * State that outlives the page. Leaving Foods -- to edit one, or for another
 * tab -- unmounts it, and coming back to an unfiltered list at the top is
 * what made working through the estimated ones a chore.
 *
 * Storage can be missing or throw (private windows, cleared site data); this
 * is a convenience, so a failure just means starting from the default.
 */
function useRemembered<T>(key: string, initial: T, storage: () => Storage) {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = storage().getItem(key);
      return raw === null ? initial : (JSON.parse(raw) as T);
    } catch {
      return initial;
    }
  });
  const set = (next: T) => {
    setValue(next);
    try {
      storage().setItem(key, JSON.stringify(next));
    } catch {
      // Remembered for this visit only.
    }
  };
  return [value, set] as const;
}

const SCROLL_KEY = 'eats.foods.scroll';

/**
 * The foods search can offer you, in one place to look over, correct and tidy
 * up: those you or an agent added, and the shared ones you come across.
 *
 * Shared numbers are not yours to change, so those can only be hidden or
 * merged, which only you notice.
 */
export function Foods() {
  const navigate = useNavigate();
  // Which list you were looking at is a preference, so it survives the app
  // closing; what you had typed is only worth keeping for this session.
  const [filter, setFilter] = useRemembered<Filter>(
    'eats.foods.filter',
    'all',
    () => localStorage,
  );
  const [sort, setSort] = useRemembered<Sort>(
    'eats.foods.sort.v2',
    'most',
    () => localStorage,
  );
  const [query, setQuery] = useRemembered('eats.foods.query', '', () => sessionStorage);
  const [categoryFilter, setCategoryFilter] = useState('');
  const mine = useQuery({ queryKey: keys.myFoods, queryFn: api.myFoods });
  const profile = useProfile();
  const avoidAllergens = profile.data?.avoidAllergens ?? [];

  /** Select mode: null when off, else the foods ticked so far. */
  const [selected, setSelected] = useState<Set<string> | null>(null);
  const [merging, setMerging] = useState(false);
  const [showRemoved, setShowRemoved] = useState(false);
  const [curatingFood, setCuratingFood] = useState<MyFoodResponse | null>(null);
  const curationDirtyRef = useRef(false);
  const [visibleCount, setVisibleCount] = useState(100);
  /** What the last bulk action did, said once. */
  const [notice, setNotice] = useState<string | null>(null);
  /** The row last clicked, which a shift-click ranges from. */
  const anchor = useRef<string | null>(null);
  const toggle = (id: string, range: boolean, rows: readonly MyFoodResponse[]) => {
    const next = new Set(selected);
    // The row clicked decides for the whole range: ticked, it unticks them;
    // unticked, it ticks them. So a range just selected is taken back, all or
    // part, by shift-clicking inside it.
    const on = !next.has(id);
    const from = range ? rows.findIndex((f) => f.id === anchor.current) : -1;
    const to = rows.findIndex((f) => f.id === id);
    const hit =
      from >= 0 && to >= 0
        ? rows.slice(Math.min(from, to), Math.max(from, to) + 1).map((f) => f.id)
        : [id];
    for (const x of hit) {
      if (on) next.add(x);
      else next.delete(x);
    }
    anchor.current = id;
    setSelected(next);
  };

  // Back to where you were in the list. Saved as you scroll rather than on
  // the way out: by the time a page is told it is leaving, the next page has
  // replaced it and the browser has clamped the scroll to the top, so all
  // that could be read then was 0. The listener comes off in a layout
  // effect, synchronously, so that clamp's own scroll event is never heard.
  //
  // Noted on every scroll but written down only once scrolling pauses, or on
  // the way out: storage is synchronous, and a write per scroll event was
  // work done on the main thread in the middle of every flick.
  useLayoutEffect(() => {
    let y = window.scrollY;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const save = () => {
      try {
        sessionStorage.setItem(SCROLL_KEY, String(Math.round(y)));
      } catch {
        // Not remembered.
      }
    };
    const onScroll = () => {
      y = window.scrollY;
      clearTimeout(timer);
      timer = setTimeout(save, 150);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      // The last position heard, not scrollY now, which may already be the
      // next page's 0.
      if (timer !== undefined) {
        clearTimeout(timer);
        save();
      }
    };
  }, []);

  // Restored once the list is there to scroll, before paint so it does not
  // visibly jump.
  const restored = useRef(false);
  useLayoutEffect(() => {
    if (restored.current || !mine.data) return;
    restored.current = true;
    try {
      const y = Number(sessionStorage.getItem(SCROLL_KEY));
      if (y > 0) window.scrollTo(0, y);
    } catch {
      // Starts at the top.
    }
  }, [mine.data]);

  const foods = mine.data ?? [];
  // The field answers each key at once; the list catches up after it.
  const words = searchWords(useDeferredValue(query));
  // Remembered, but nothing of the kind is left, as when all Hidden are back: the
  // list would be empty under a filter that no longer shows, so back to All.
  const remembered = FILTERS.find((f) => f.key === filter) ?? FILTERS[0]!;
  const active = mine.data && !foods.some(remembered.keep) ? FILTERS[0]! : remembered;
  const keep = active.keep;
  // Guesses go most eaten first: correcting one of those fixes the most days.
  const guessing = active.key === 'estimated';
  const order = guessing
    ? SORTS.find((x) => x.key === 'most')!
    : (SORTS.find((x) => x.key === sort) ?? SORTS[0]!);
  const guesses = foods.filter(FILTERS[1]!.keep);
  const loggedAll = foods.reduce((n, f) => n + f.entries, 0);
  const loggedGuesses = guesses.reduce((n, f) => n + f.entries, 0);
  // A nudge on the other lists, once some guess has become a habit.
  const habits = guesses
    .filter((f) => f.entries >= HABIT_ENTRIES)
    .sort((a, b) => b.entries - a.entries);
  const [nudgeSeen, setNudgeSeen] = useRemembered(
    'eats.foods.guessNudge',
    '',
    () => localStorage,
  );
  const nudgeKey = habits.map((f) => f.id).join(',');
  const nudge = !guessing && habits.length > 0 && nudgeSeen !== nudgeKey;
  const categories = useMemo(() => {
    const counts = new Map<string, number>();
    for (const f of foods) {
      if (f.hidden) continue;
      for (const cat of f.attributes?.categories ?? []) {
        counts.set(cat, (counts.get(cat) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .filter(([, count]) => count >= 2)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([c]) => c);
  }, [foods]);

  const shown = useMemo(
    () =>
      foods
        .filter((f) => {
          if (!keep(f) || !matches(f, words)) return false;
          if (categoryFilter && !(f.attributes?.categories ?? []).includes(categoryFilter)) {
            return false;
          }
          return true;
        })
        .sort(order.compare),
    [foods, keep, words, categoryFilter, order],
  );
  const picked = foods.filter((f) => selected?.has(f.id));
  const hiddenFoods = useMemo(
    () => foods.filter((f) => f.hidden).sort(byName),
    [foods],
  );
  const restoreFood = useBulk((msg) => setNotice(msg));

  return (
    <>
      <div className="mb-1 flex items-center justify-between gap-2">
        <h1 className="text-ink text-lg font-medium">Your foods</h1>
        <div className="flex items-center gap-2">
          <Button variant="ghost" onClick={() => navigate('/curation')}>
            Polish
          </Button>
          <Button variant="ghost" onClick={() => navigate('/foods/new?from=foods')}>
            New food
          </Button>
        </div>
      </div>
      <p className="text-muted mb-4 text-[13px]">
        Tap one of yours to edit it. Public foods (FatSecret, USDA, Open Food Facts) can
        be customized, merged, or removed.
      </p>

      <DuplicatesCard />

      {mine.isPending && <Spinner />}
      {mine.isError && <ErrorNote>Couldn't load your foods.</ErrorNote>}

      {mine.data && foods.length === 0 && (
        <Empty title="Nothing added yet">
          Foods you add yourself, or that an agent logs for you, are listed here.
        </Empty>
      )}

      {foods.length > 0 && (
        <>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            type="search"
            placeholder="Find one of your foods…"
            autoComplete="off"
            aria-label="Find one of your foods"
            className="bg-raised border-line text-ink placeholder:text-faint focus:border-accent mb-2 min-h-11 w-full rounded-full border px-4 focus:outline-none"
          />
          {/* Equal segments on one line, count over name, so five of them fit a
              phone without wrapping. */}
          <div
            role="group"
            aria-label="Show"
            className="bg-card mb-3 grid auto-cols-fr grid-flow-col rounded-2xl p-1"
          >
            {FILTERS.map((f) => {
              const count = foods.filter(f.keep).length;
              const on = active.key === f.key;
              // Nothing of a kind is nothing to show.
              if (f.key !== 'all' && count === 0 && !on) return null;
              return (
                <button
                  key={f.key}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setFilter(f.key)}
                  className={`flex min-h-12 min-w-0 flex-col items-center justify-center rounded-xl ${
                    on ? 'bg-accent-soft text-accent' : 'text-muted'
                  }`}
                >
                  <span className="flex items-center gap-1 text-[13px]">
                    {f.key !== 'all' && f.key !== 'unused' && (
                      <StatusIcon status={f.key} decorative />
                    )}
                    <span className="nums">{count}</span>
                  </span>
                  <span className="max-w-full truncate text-[11px]">{f.label}</span>
                </button>
              );
            })}
          </div>

          {nudge && (
            <div className="bg-card mb-3 flex items-center gap-2 rounded-2xl py-1 pr-1 pl-3">
              <StatusIcon status="estimated" decorative />
              <button
                type="button"
                onClick={() => setFilter('estimated')}
                className="text-muted min-h-11 min-w-0 flex-1 text-left text-[13px]"
              >
                <span className="text-ink">
                  {habits.length === 1
                    ? `${habits[0]!.name} is a guess`
                    : `${habits.length} guesses`}
                </span>{' '}
                you eat often. Weigh or scan {habits.length === 1 ? 'it' : 'them'}?
              </button>
              <button
                type="button"
                onClick={() => setNudgeSeen(nudgeKey)}
                aria-label="Not now"
                className="text-faint grid size-11 shrink-0 place-items-center"
              >
                <svg
                  viewBox="0 0 24 24"
                  className="size-4"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  aria-hidden
                >
                  <path d="M18 6L6 18M6 6l12 12" />
                </svg>
              </button>
            </div>
          )}

          {guessing && loggedGuesses > 0 && (
            <p className="text-muted mb-2 text-[13px]">
              Guesses are{' '}
              <span className="text-ink nums">
                {Math.max(
                  1,
                  Math.round((loggedGuesses / Math.max(loggedAll, 1)) * 100),
                )}
                %
              </span>{' '}
              of what you log. Most eaten first: correcting one near the top makes the
              most days right.
            </p>
          )}

          <div className="mb-2 flex items-center justify-between gap-2">
            <label
              className={`text-muted flex items-center gap-2 text-[13px] ${guessing ? 'invisible' : ''}`}
            >
              Sort
              <select
                value={order.key}
                onChange={(e) => setSort(e.target.value as Sort)}
                className="bg-raised border-line text-ink focus:border-accent min-h-11 rounded-full border px-3 focus:outline-none"
              >
                {SORTS.map((x) => (
                  <option key={x.key} value={x.key}>
                    {x.label}
                  </option>
                ))}
              </select>
            </label>
            {selected ? (
              <button
                type="button"
                onClick={() =>
                  setSelected(
                    picked.length === shown.length && shown.length > 0
                      ? new Set()
                      : new Set(shown.map((f) => f.id)),
                  )
                }
                className="text-accent min-h-11 px-1 text-[13px] font-medium"
              >
                {picked.length === shown.length && shown.length > 0
                  ? 'Select none'
                  : `Select all ${shown.length}`}
              </button>
            ) : (
              <Button
                variant="ghost"
                onClick={() => {
                  setNotice(null);
                  anchor.current = null;
                  setSelected(new Set());
                }}
              >
                Select
              </Button>
            )}
          </div>

          {categories.length > 0 && (
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <select
                aria-label="Filter by category"
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="bg-raised border-line text-ink focus:border-accent min-h-9 rounded-full border px-3 text-[12px] focus:outline-none"
              >
                <option value="">All categories</option>
                {categories.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
          )}

          {notice && (
            <p role="status" className="text-muted mb-2 text-[13px]">
              <span className="text-accent" aria-hidden>
                ✓{' '}
              </span>
              {notice}
            </p>
          )}

          {shown.length === 0 ? (
            <p className="text-faint py-6 text-center text-[13px]">
              None of your foods match.
            </p>
          ) : (
            <ul className="divide-line divide-y">
              {shown.slice(0, visibleCount).map((f) => (
                // Rows off screen are not laid out or painted.
                <li
                  key={f.id}
                  className="[contain-intrinsic-size:auto_49px] [content-visibility:auto]"
                >
                  <button
                    type="button"
                    aria-pressed={selected ? selected.has(f.id) : undefined}
                    // Shift-clicking would otherwise select the text between.
                    onMouseDown={(e) => {
                      if (e.shiftKey) e.preventDefault();
                    }}
                    onClick={(e) => {
                      if (selected) toggle(f.id, e.shiftKey, shown);
                      else if (e.shiftKey) {
                        setNotice(null);
                        anchor.current = f.id;
                        setSelected(new Set([f.id]));
                      } else if (isShared(f)) {
                        setNotice(null);
                        setCuratingFood(f);
                      } else navigate(`/foods/${f.id}/edit?from=foods`);
                    }}
                    className={`${ROW} gap-3`}
                  >
                    {selected && <Tick on={selected.has(f.id)} />}
                    <FoodIcon
                      size="md"
                      foodId={f.id}
                      hasPhoto={f.hasPhoto}
                      hasManualPhoto={f.hasManualPhoto}
                      photoVersion={f.photoVersion}
                      barcode={f.barcode}
                      iconOverride={f.iconOverride}
                      attributes={f.attributes}
                      name={f.name}
                      brand={f.brand}
                    />
                    <span className="min-w-0 flex-1 space-y-0.5 text-left">
                      <FoodName
                        name={f.name}
                        brand={f.brand}
                        estimated={f.estimated}
                        hidden={f.hidden}
                      />
                      {avoidAllergens.length > 0 && (
                        <span className="block pt-0.5">
                          <AvoidAllergenBadge
                            attributes={f.attributes}
                            avoidAllergens={avoidAllergens}
                          />
                        </span>
                      )}
                    </span>
                    {f.entries > 0 && (
                      <span className="text-faint nums ml-auto shrink-0 text-[13px]">
                        <span aria-hidden>{f.entries}×</span>
                        <span className="sr-only">
                          , logged {f.entries === 1 ? 'once' : `${f.entries} times`}
                        </span>
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {shown.length > visibleCount && (
            <div className="pt-3 text-center">
              <Button
                type="button"
                variant="ghost"
                onClick={() => setVisibleCount((c) => c + 100)}
              >
                Show more ({shown.length - visibleCount} remaining)
              </Button>
            </div>
          )}
          {shown.some((f) => f.source === 'fatsecret') && (
            <div className="pt-4 text-center">
              <SourceCredit source="fatsecret" />
            </div>
          )}
          {hiddenFoods.length > 0 && (
            <div className="pt-4 text-center">
              <button
                type="button"
                onClick={() => setShowRemoved(true)}
                className="text-faint active:text-muted text-[12px] underline underline-offset-4"
              >
                Restore removed foods ({hiddenFoods.length})
              </button>
            </div>
          )}
        </>
      )}

      {selected && (
        <>
          <BottomBarSpacer />
          <BottomBar>
            <SelectionBar
              picked={picked}
              onCancel={() => setSelected(null)}
              onMerge={() => setMerging(true)}
              onPolish={
                picked.length === 1
                  ? () => {
                      const target = picked[0]!;
                      setSelected(null);
                      setCuratingFood(target);
                    }
                  : undefined
              }
              onDone={(message) => {
                setNotice(message);
                setSelected(null);
              }}
            />
          </BottomBar>
        </>
      )}

      {showRemoved && (
        <Sheet title="Removed foods" onClose={() => setShowRemoved(false)}>
          <div className="space-y-3">
            <p className="text-muted text-[13px]">
              Previously removed foods are kept out of your lists and search while preserving past
              log history.
            </p>
            {hiddenFoods.length === 0 ? (
              <p className="text-faint py-4 text-center text-[13px]">No removed foods.</p>
            ) : (
              <ul className="divide-line max-h-[55dvh] divide-y overflow-y-auto">
                {hiddenFoods.map((f) => (
                  <li key={f.id} className="flex items-center justify-between gap-2 py-2.5">
                    <div className="min-w-0 flex-1">
                      <FoodName name={f.name} brand={f.brand} estimated={f.estimated} />
                      <span className="text-faint nums flex items-center gap-1.5 text-[11px]">
                        <SourceBadge source={f.source} estimated={f.estimated} />
                        <span>
                          {f.entries === 0
                            ? 'Never logged'
                            : `${f.entries} ${f.entries === 1 ? 'log' : 'logs'}`}
                        </span>
                      </span>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={restoreFood.isPending}
                      onClick={() => restoreFood.mutate({ action: 'unhide', ids: [f.id] })}
                    >
                      Restore
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Sheet>
      )}

      {curatingFood && (
        <Sheet
          key={`curate-${curatingFood.id}`}
          title="Customize name & icon"
          beforeClose={() => {
            if (curationDirtyRef.current && !window.confirm('Discard unsaved changes?')) {
              return false;
            }
            return true;
          }}
          onClose={() => {
            curationDirtyRef.current = false;
            setCuratingFood(null);
          }}
        >
          <FoodCurationEditor
            food={curatingFood}
            onDirtyChange={(d) => {
              curationDirtyRef.current = d;
            }}
            onSaved={(updated) => {
              curationDirtyRef.current = false;
              setCuratingFood(null);
              setNotice(`Saved ${updated.name}.`);
            }}
          />
          <div className="border-line mt-4 flex items-center justify-between border-t pt-3">
            <span className="text-faint text-[12px]">
              Need to merge or remove this food?
            </span>
            <button
              type="button"
              onClick={() => {
                const target = curatingFood;
                curationDirtyRef.current = false;
                setCuratingFood(null);
                anchor.current = target.id;
                setSelected(new Set([target.id]));
              }}
              className="text-muted active:text-ink text-[12px] font-medium underline underline-offset-4"
            >
              Manage…
            </button>
          </div>
        </Sheet>
      )}

      {merging && selected && (
        <MergeSheet
          picked={picked}
          candidates={foods.filter((f) => !f.hidden && !selected.has(f.id))}
          onClose={() => setMerging(false)}
          onDone={(message) => {
            setMerging(false);
            setNotice(message);
            setSelected(null);
          }}
        />
      )}
    </>
  );
}

/** The box beside a row in select mode. */
function Tick({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden
      className={`grid size-5 shrink-0 place-items-center rounded-md border text-[12px] ${
        on ? 'border-accent bg-accent text-surface' : 'border-line'
      }`}
    >
      {on && '✓'}
    </span>
  );
}

/** Everything a bulk action can change, refreshed after one. */
function useBulk(onDone: (message: string) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: BulkFoodsBody) => api.bulkFoods(body),
    onSuccess: (result, body) => {
      for (const key of [['foods'], ['recent'], ['search'], ['duplicates'], ['day']])
        void qc.invalidateQueries({ queryKey: key });
      const n = (k: number) => `${k} ${k === 1 ? 'food' : 'foods'}`;
      const skipped = result.skipped ? ` ${n(result.skipped)} left as they were.` : '';
      onDone(
        {
          hide: `${n(result.done)} removed.`,
          unhide: `${n(result.done)} restored.`,
          delete: `${n(result.done)} removed.`,
          merge: `${n(result.done)} merged; ${result.moved} ${
            result.moved === 1 ? 'entry' : 'entries'
          } moved.`,
        }[body.action] + skipped,
      );
    },
  });
}

/**
 * What to do with the foods ticked: merge them into one, hide them, or
 * delete them. Deleting takes the whole selection: foods never logged go for
 * good, and the ones on past days are hidden instead, since those days still
 * point at them -- and the confirmation says so before it happens. It is
 * armed before it fires, as deleting cannot be undone.
 */
function SelectionBar({
  picked,
  onCancel,
  onMerge,
  onPolish,
  onDone,
}: {
  picked: MyFoodResponse[];
  onCancel: () => void;
  onMerge: () => void;
  onPolish?: (() => void) | undefined;
  onDone: (message: string) => void;
}) {
  const bulk = useBulk(onDone);
  const [arming, setArming] = useState(false);
  const ids = picked.map((f) => f.id);
  const keptForHistory = picked.filter((f) => isShared(f) || f.entries > 0).length;
  const none = picked.length === 0 || bulk.isPending;
  const remove = (
    <Button
      variant="danger"
      className="flex-1"
      disabled={none}
      onClick={() => setArming(true)}
    >
      Delete
    </Button>
  );

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-[13px]">
        <span className="text-ink nums">
          {picked.length === 0
            ? 'Tap foods to select them'
            : `${picked.length} selected`}
        </span>
        <button
          type="button"
          onClick={onCancel}
          className="text-muted min-h-11 px-1 underline underline-offset-4"
        >
          Done
        </button>
      </div>
      {bulk.error instanceof ApiError && <ErrorNote>{bulk.error.message}</ErrorNote>}
      {arming ? (
        <div className="space-y-2">
          <p className="text-muted text-[13px]">
            {keptForHistory > 0
              ? 'Removed from your foods, search, and usuals. Past days that logged it keep their history.'
              : 'Permanently delete this food?'}
          </p>
          <div className="flex gap-2">
            <Button variant="ghost" className="flex-1" onClick={() => setArming(false)}>
              Keep
            </Button>
            <Button
              variant="danger"
              className="flex-1"
              disabled={bulk.isPending}
              onClick={() => bulk.mutate({ action: 'delete', ids })}
            >
              Delete {picked.length}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex gap-2">
          {onPolish && (
            <Button variant="ghost" className="flex-1" onClick={onPolish}>
              Polish
            </Button>
          )}
          <Button className="flex-1" disabled={none} onClick={onMerge}>
            Merge…
          </Button>
          {remove}
        </div>
      )}
    </div>
  );
}

/**
 * Picking the food the selection folds into, then confirming it. Any food
 * can be the target -- one of yours, or one from Open Food Facts found by
 * searching.
 */
function MergeSheet({
  picked,
  candidates,
  onClose,
  onDone,
}: {
  picked: MyFoodResponse[];
  /** Your other foods, offered before you type. */
  candidates: MyFoodResponse[];
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [target, setTarget] = useState<FoodResponse | null>(null);
  const bulk = useBulk(onDone);
  const q = query.trim();
  const pickedIds = new Set(picked.map((f) => f.id));
  const search = useQuery({
    queryKey: keys.search(q, 'local'),
    queryFn: () => api.searchFoods(q, 'local'),
    enabled: q.length >= 2,
  });
  const candidateById = useMemo(
    () => new Map(candidates.map((c) => [c.id, c])),
    [candidates],
  );
  const words = searchWords(q);
  const list: FoodResponse[] =
    q.length >= 2
      ? (search.data?.local ?? []).filter((f) => !pickedIds.has(f.id))
      : [...candidates]
          .filter((f) => matches(f, words))
          .sort((a, b) => b.entries - a.entries || byName(a, b))
          .slice(0, 30);
  const entries = picked.reduce((sum, f) => sum + f.entries, 0);
  const n = picked.length;

  return (
    <Sheet title={`Merge ${n} ${n === 1 ? 'food' : 'foods'} into…`} onClose={onClose}>
      {target ? (
        <div className="space-y-4">
          <p className="text-muted text-[13px]">
            <span className="text-ink">{picked.map((f) => f.name).join(', ')}</span>{' '}
            {n === 1 ? 'becomes' : 'become'}{' '}
            <span className="text-ink font-medium">{target.name}</span>.{' '}
            {entries > 0 &&
              `${entries} ${entries === 1 ? 'entry moves' : 'entries move'} to it, and past days keep the numbers they were logged with. `}
            This can't be undone.
          </p>
          {bulk.error instanceof ApiError && (
            <ErrorNote>{bulk.error.message}</ErrorNote>
          )}
          <div className="flex gap-2">
            <Button variant="ghost" className="flex-1" onClick={() => setTarget(null)}>
              Back
            </Button>
            <Button
              className="flex-1"
              disabled={bulk.isPending}
              onClick={() =>
                bulk.mutate({
                  action: 'merge',
                  ids: picked.map((f) => f.id),
                  targetId: target.id,
                })
              }
            >
              {bulk.isPending ? 'Merging…' : 'Merge'}
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            type="search"
            placeholder="Find the food to keep…"
            autoComplete="off"
            aria-label="Find the food to keep"
            className="bg-raised border-line text-ink placeholder:text-faint focus:border-accent min-h-11 w-full rounded-full border px-4 focus:outline-none"
          />
          {q.length >= 2 && search.isPending && <Spinner />}
          <ul className="divide-line max-h-[50dvh] divide-y overflow-y-auto">
            {list.map((f) => {
              const meta = candidateById.get(f.id);
              const logCount = meta?.entries ?? null;
              const lastLogged = meta?.lastLoggedOn ?? null;
              return (
                <li key={f.id}>
                  <button
                    type="button"
                    onClick={() => setTarget(f)}
                    className={`${ROW} flex-col !items-start gap-1 py-2.5`}
                  >
                    <FoodName name={f.name} brand={f.brand} estimated={f.estimated} />
                    <span className="text-faint nums flex flex-wrap items-center gap-1.5 text-[11px]">
                      <SourceBadge
                        source={f.source}
                        estimated={f.estimated}
                        oneOff={f.oneOff}
                      />
                      <span>{Math.round(f.kcal100g)} kcal/100g</span>
                      {logCount !== null && (
                        <span>
                          · {logCount === 0 ? 'Never logged' : `${logCount} ${logCount === 1 ? 'log' : 'logs'}`}
                        </span>
                      )}
                      {lastLogged && <span>· last {lastLogged}</span>}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          {list.length === 0 && !(q.length >= 2 && search.isPending) && (
            <p className="text-faint py-4 text-center text-[13px]">Nothing found.</p>
          )}
        </div>
      )}
    </Sheet>
  );
}
